#!/bin/bash
# Build OpenNI2 for macOS on Apple Silicon with the Orbbec Astra and Astra Pro
# depth sensors. Result: ./dist, a relocatable folder the sidecar loads:
#
#   dist/libOpenNI2.dylib
#   dist/libusb-1.0.0.dylib
#   dist/OpenNI.ini
#   dist/OpenNI2/Drivers/libPS1080.dylib + PS1080.ini
#   dist/SimpleRead          (prints the centre depth, for a first check)
#
# Needs only Apple's command line tools. No Homebrew, no root: the Astra's depth
# interface has no macOS driver, so libusb claims it directly. Color on the
# Astra Pro is a separate UVC webcam and does not go through OpenNI2.
#
# The patch is based on 2urn/orbbec-astra-apple-silicon (Apache-2.0), which
# made structureio/OpenNI2 build on arm64 and open devices macOS reports on
# bus 0. On top of it: the Astra Pro's product id (2bc5:0403), and Orbbec's
# shift-to-depth branch for units whose ConstShift is 201 (from Orbbec's own
# OpenNI2 driver, as kept in clalancette/OpenNI2). See NOTICE.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
# The app's release build points this into apps/desktop/resources/openni2.
DIST="${OPENNI2_DIST:-$ROOT/dist}"
# The oldest macOS the app supports; without it a build on a newer runner
# would refuse to load on macOS 12.
export MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-12.0}"
# OpenNI2's makefiles break on paths with spaces, so build in a temp folder.
BUILD="${OPENNI2_BUILD_DIR:-${TMPDIR:-/tmp}/monocle-openni2-build}"
# TMPDIR ends in a slash on macOS; squeeze the double slash so the paths the
# linker records match the ones rewritten below.
BUILD="$(echo "$BUILD" | tr -s /)"
PREFIX="$BUILD/prefix"
# Parallel jobs. Kept low by default: this machine runs other heavy work.
JOBS="${JOBS:-2}"

LIBUSB_VER=1.0.30
LIBUSB_SHA256=fea36f34f9156400209595e300840767ab1a385ede1dc7ee893015aea9c6dbaf
OPENNI2_REPO=https://github.com/structureio/OpenNI2.git
OPENNI2_COMMIT=3b787cc8b06e4129d1c5d7daf99e04413ac42266

case "$BUILD" in
  *" "*) echo "OPENNI2_BUILD_DIR must not contain spaces: $BUILD" >&2; exit 1 ;;
esac
if [ "$(uname -s)" != "Darwin" ] || [ "$(uname -m)" != "arm64" ]; then
  echo "This script builds for macOS on Apple Silicon only." >&2; exit 1
fi
xcode-select -p >/dev/null 2>&1 || { echo "Run 'xcode-select --install' first." >&2; exit 1; }

mkdir -p "$BUILD"
cd "$BUILD"

if [ ! -f "$PREFIX/lib/libusb-1.0.0.dylib" ]; then
  echo "Building libusb $LIBUSB_VER"
  TARBALL="libusb-$LIBUSB_VER.tar.bz2"
  [ -f "$TARBALL" ] || curl -fsSLO "https://github.com/libusb/libusb/releases/download/v$LIBUSB_VER/$TARBALL"
  echo "$LIBUSB_SHA256  $TARBALL" | shasum -a 256 -c - >/dev/null
  rm -rf "libusb-$LIBUSB_VER"
  tar xjf "$TARBALL"
  (cd "libusb-$LIBUSB_VER" && ./configure --prefix="$PREFIX" --disable-static >/dev/null \
    && make -j"$JOBS" >/dev/null && make install >/dev/null)
fi

if [ ! -d OpenNI2 ]; then
  echo "Fetching OpenNI2 at ${OPENNI2_COMMIT:0:7}"
  git clone -q "$OPENNI2_REPO" OpenNI2
  git -C OpenNI2 checkout -q "$OPENNI2_COMMIT"
  git -C OpenNI2 apply "$ROOT/patches/openni2-macos-arm64-astra.patch"
fi

echo "Building OpenNI2 (a few minutes)"
make -C OpenNI2 -j"$JOBS" ALLOW_WARNINGS=1 LIBUSB_PREFIX="$PREFIX" \
  ThirdParty/PSCommon/XnLib/Source Source/DepthUtils Source/Core Source/Drivers/PS1080 \
  >"$BUILD/openni2-core.log" 2>&1 || { echo "Build failed, see $BUILD/openni2-core.log" >&2; exit 1; }
make -C OpenNI2 ALLOW_WARNINGS=1 LIBUSB_PREFIX="$PREFIX" Samples/SimpleRead \
  >"$BUILD/openni2-sample.log" 2>&1 || { echo "Build failed, see $BUILD/openni2-sample.log" >&2; exit 1; }

echo "Assembling $DIST"
OUT="$BUILD/OpenNI2/Bin/Arm64-Release"
rm -rf "$DIST"
mkdir -p "$DIST/OpenNI2/Drivers"
cp "$OUT/libOpenNI2.dylib" "$OUT/SimpleRead" "$DIST/"
cp "$OUT/OpenNI2/Drivers/libPS1080.dylib" "$DIST/OpenNI2/Drivers/"
cp "$BUILD/OpenNI2/Config/OpenNI.ini" "$DIST/"
cp "$BUILD/OpenNI2/Config/OpenNI2/Drivers/PS1080.ini" "$DIST/OpenNI2/Drivers/"
cp "$PREFIX/lib/libusb-1.0.0.dylib" "$DIST/"

# Relocatable: every library finds the others next to it.
install_name_tool -id @rpath/libusb-1.0.0.dylib "$DIST/libusb-1.0.0.dylib"
install_name_tool -id @rpath/libOpenNI2.dylib "$DIST/libOpenNI2.dylib"
# Rewrite the libusb path the driver actually records, whatever it is.
LIBUSB_REF="$(otool -L "$DIST/OpenNI2/Drivers/libPS1080.dylib" | awk '/libusb-1.0.0.dylib/ {print $1; exit}')"
install_name_tool -change "$LIBUSB_REF" @loader_path/../../libusb-1.0.0.dylib \
  "$DIST/OpenNI2/Drivers/libPS1080.dylib"
install_name_tool -change libOpenNI2.dylib @executable_path/libOpenNI2.dylib "$DIST/SimpleRead"
# Changing load paths breaks the signature. Ad hoc here; a release signs
# these again with the app's identity.
for file in "$DIST"/*.dylib "$DIST"/OpenNI2/Drivers/*.dylib "$DIST/SimpleRead"; do
  codesign -f -s - "$file" 2>/dev/null
done

# Nothing may still point into the build folder: on another Mac that path
# does not exist and the driver would fail to load.
for file in "$DIST"/*.dylib "$DIST"/OpenNI2/Drivers/*.dylib; do
  if otool -L "$file" | tail -n +2 | awk '{print $1}' | grep '^/' | grep -v '^/usr/lib/\|^/System/' | grep -q .; then
    echo "$file still links outside the bundle:" >&2
    otool -L "$file" >&2
    exit 1
  fi
done

echo "Done. With the sensor plugged in: $DIST/SimpleRead"
