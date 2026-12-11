# Sensor drivers: Orbbec Astra Pro first, Kinect second

Research date: 2026-12-10. Target: MONOCLE on the dev M1 (macOS 12.7.4, Darwin 21.6, arm64) with the Python 3.12 sidecar.

Nothing was installed or built for this note. The only local checks were read-only: `ioreg` on the plugged-in Astra Pro, the toolchain version, one macOS SDK header, and `cv2.getBuildInformation()` in the existing sidecar venv.

## Evidence tags

Every claim that matters carries one of these tags.

- **[source]**: read in source code at the linked file.
- **[doc]**: stated in official vendor or Apple documentation.
- **[this Mac]**: observed on the dev machine, read only.
- **[community]**: a third-party repo's README or code. The code is real, but nobody official stands behind it and few people use it.
- **[anecdote]**: a forum post, issue, or retail listing.
- **[inference]**: my reasoning from the tagged facts. Not tested.
- **[unknown]**: no source found. Test it on the hardware.

## Bottom line

- **No vendor binary covers this case.** No Orbbec binary (OpenNI SDK, Orbbec SDK v1 or v2, pyorbbecsdk) drives the original Astra Pro (2bc5:0403) on Apple Silicon macOS. MONOCLE has to build OpenNI2 itself.
- **Where the code comes from.** Use Apache-2.0 sources:
  - structureio/OpenNI2, patched for arm64 macOS the way 2urn/orbbec-astra-apple-silicon does it;
  - Orbbec's small 2015 driver changes, preserved in clalancette/OpenNI2, ported on top.
- **No root needed on this Mac.** The depth interface is vendor class and no macOS driver holds it, so libusb can claim it without root, a kext or an entitlement.
- **Color comes from AVFoundation.** The color camera is a separate UVC device held by Apple's UVCAssistant, so read it through AVFoundation, not libuvc.
- **Registration is the biggest unknown.** It is unknown whether the stock PrimeSense driver can register Astra Pro depth to the UVC color. The fallback is software registration with MONOCLE's own one-time calibration.
- **Kinect v1 is the easy second sensor.** libfreenect has an arm64 Monterey bottle and an OpenNI2 driver, so it fits the same code path. Kinect v2 on M1 is experimental.

## 1. OpenNI2 on macOS arm64 with Orbbec devices

### 1.1 Source trees

| Tree                                                                                                             | What it is                                                                                                                                      | Orbbec PIDs                                                                                                                                                                                             | arm64 macOS                                                                                                                                                       | Last activity                                                                                                          | License                                                                                      |
| ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| [OpenNI/OpenNI2](https://github.com/OpenNI/OpenNI2)                                                              | PrimeSense original, frozen after the 2013 Apple acquisition ([history](https://github.com/clalancette/OpenNI2/tree/clalancette-devel#history)) | none                                                                                                                                                                                                    | no                                                                                                                                                                | 2013                                                                                                                   | Apache-2.0                                                                                   |
| [structureio/OpenNI2](https://github.com/structureio/OpenNI2)                                                    | Occipital's continuation. `master` at 3b787cc (2019-04-04), `develop` at b333a3b (2016-11-01) [source]                                          | none: PS1080 list is only 1D27:0500/0600/0601/0609 ([XnDeviceEnumeration.cpp](https://github.com/structureio/OpenNI2/blob/master/Source/Drivers/PS1080/Sensor/XnDeviceEnumeration.cpp)) [source]        | no arm64 platform (see 1.3)                                                                                                                                       | 2019                                                                                                                   | Apache-2.0 ([NOTICE](https://github.com/structureio/OpenNI2/blob/master/NOTICE))             |
| orbbec/OpenNI2, branch `orbbec-dev`                                                                              | Orbbec's own fork that added the Astra driver                                                                                                   | yes                                                                                                                                                                                                     | unknown                                                                                                                                                           | stopped about Sept 2015 ([clalancette history](https://github.com/clalancette/OpenNI2/tree/clalancette-devel#history)) | Apache-2.0 headers                                                                           |
| [clalancette/OpenNI2](https://github.com/clalancette/OpenNI2/tree/clalancette-devel), branch `clalancette-devel` | 2020 consolidation of the forks with a CMake build. Has an `orbbec` driver target                                                               | 2BC5:0401 to 040c and 04ff, **including 0403** ([XnDeviceEnumeration.cpp](https://github.com/clalancette/OpenNI2/blob/clalancette-devel/Source/Drivers/orbbec/Sensor/XnDeviceEnumeration.cpp)) [source] | Linux only as written: CMake requires udev and GLUT ([CMakeLists.txt](https://github.com/clalancette/OpenNI2/blob/clalancette-devel/CMakeLists.txt)) [source]     | 2020-12-28                                                                                                             | Apache-2.0                                                                                   |
| [NXROBO/scorpio](https://github.com/NXROBO/scorpio/tree/master/src/scorpio_driver/camera/OpenNI2)                | Vendored copy of an Orbbec-era OpenNI 2.3.0 tree with `Source/Drivers/orbbec`                                                                   | same list, including 0403 [source]                                                                                                                                                                      | not built for macOS                                                                                                                                               | 2019                                                                                                                   | Apache-2.0 headers                                                                           |
| [2urn/orbbec-astra-apple-silicon](https://github.com/2urn/orbbec-astra-apple-silicon)                            | Patch and build script for structureio 3b787cc on Apple Silicon                                                                                 | adds only 2BC5:0401                                                                                                                                                                                     | **yes, tested** on original Astra, fw 5.8.22, macOS 27, clang 21. Says other Astra models "might work with a one-line change but haven't been tested" [community] | created 2026-11-21, 1 star                                                                                             | Apache-2.0                                                                                   |
| [bugparty/openni2-astra-pro-driver](https://github.com/bugparty/openni2-astra-pro-driver)                        | From-scratch OpenNI2 driver for 0403 on libusb, reverse engineered from Orbbec's `liborbbec.so`                                                 | 0403                                                                                                                                                                                                    | Linux only                                                                                                                                                        | 2026-05                                                                                                                | **no license file**, so all rights reserved. Read for protocol notes only. Do not copy code. |

**What Orbbec's open driver changed relative to PS1080.** clalancette's tree builds the `orbbec` driver from the PS1080 sources plus five Orbbec files ([CMakeLists.txt](https://github.com/clalancette/OpenNI2/blob/clalancette-devel/CMakeLists.txt)). Diffing those five against PS1080 shows these changes [source]:

1. **USB IDs.** The 2BC5 product IDs above are added.
2. **Shift-to-depth.** When the device reports `nConstShift == 201`, the projector sits to the right of the CMOS. The code then mirrors the shift (`nShiftValue = 1603 - nShiftValue`) and uses `ConstShift - 1` ([orbbec XnShiftToDepth.cpp](https://github.com/clalancette/OpenNI2/blob/clalancette-devel/Source/Drivers/orbbec/DDK/XnShiftToDepth.cpp)). Stock PS1080 has no such branch. A unit that reports 201 would get wrong depth from the stock driver. [inference]
3. **SXGA depth presets.** For firmware 5.8 and later, 1280x1024 depth presets are added ([orbbec XnHostProtocol.cpp](https://github.com/clalancette/OpenNI2/blob/clalancette-devel/Source/Drivers/orbbec/Sensor/XnHostProtocol.cpp)).
4. **Protocol choice for newer firmware.** Firmware 5.9 and later is treated with the 5.8 protocol ("Trying to use 5.8 protocol"). Stock PS1080 has a separate 5.9 protocol path, so its behaviour differs for 5.9+ firmware.
5. **Config file name.** The driver reads `orbbec.ini` instead of `PS1080.ini`, and `FRAME_SYNC_MAX_FRAME_TIME_DIFF` is 38000 instead of 3000 ([orbbec XnSensor.cpp](https://github.com/clalancette/OpenNI2/blob/clalancette-devel/Source/Drivers/orbbec/Sensor/XnSensor.cpp)).

**What the open driver does not have.** It lacks the later Orbbec extensions such as `OBEXTENSION_ID_CAM_PARAMS`. Those exist only in the closed `liborbbec`; the open tree's `OniCProperties.h` has no `OBEXTENSION` IDs ([clalancette OniCProperties.h](https://github.com/clalancette/OpenNI2/blob/clalancette-devel/Include/OniCProperties.h)) [source].

**Orbbec's GitHub fork is gone.** `orbbec/OpenNI2` returns 404 from the GitHub API today [source: GitHub API, 2026-12-10]. A forum post said the Astra driver lived on `orbbec-dev` and that `master` lacked it ([Orbbec forum](https://3dclub.orbbec3d.com/t/mainstream-openni-support-for-orbbec-cameras/114)) [anecdote]. Two more caveats:

- Orbbec staff said the SDK binaries carried fixes that were never pushed ([forum](https://3dclub.orbbec3d.com/t/put-newer-openni-version-on-github/389)) [anecdote].
- A TurtleBot thread reported more depth noise from the open driver than from Orbbec's binary, because a filter was missing ([ros-sig-turtlebot](https://groups.google.com/g/ros-sig-turtlebot/c/vLPk39gCF5E)) [anecdote].

The Orbbec forum blocked automated fetches, so those two posts were read only through search snippets.

### 1.2 Prebuilt Orbbec "OpenNI SDK" packages

- **Orbbec's OpenNI SDK page lists no macOS package** ([page](https://www.orbbec.com/developers/openni-sdk/)) [doc]:
  - OpenNI SDK 2.3.0.86 (beta6 build) for Windows and for Linux;
  - an Android build (labelled 2.3.0.86, file path says 2.3.0.85);
  - OpenNI SDK for ROS2 1.0.2;
  - "Orbbec Camera Driver for Windows 4.3.0.22 (needed only for OpenNI and Astra SDK cameras)".
  - Its device line reads "Supports Astra Series, Astra Mini (S), Astra Mini Pro, Astra Stereo S U3, Astra Embedded S, Gemini E". It does not name the Astra Pro.
- **OpenCV's docs on those builds** ([OpenCV tutorial source](https://github.com/opencv/opencv/blob/5.x/doc/tutorials/app/orbbec_astra_openni.markdown)) [doc]:
  - "2.3.0.86_202210111154_4c8f5aa4_beta6 does not work correctly with modern Linux";
  - the "last know good configuration is version 2.3.0.63", from the Orbbec forum.
- **The ROS drivers vendor `libOpenNI2.so` + `liborbbec.so` + `orbbec.ini`** for Linux x64, arm (32-bit) and arm64 only. Sources: [ros_astra_camera redist](https://github.com/orbbec/ros_astra_camera/tree/main/include/openni2_redist) and [ros2_astra_camera redist](https://github.com/orbbec/ros2_astra_camera/tree/master/astra_camera/openni2_redist) [source].
- **Orbbec SDK v1 has no macOS binaries.**
  - Its `lib/` holds `arm32`, `arm64`, `linux_x64`, `win_x64` and `win_x86`.
  - Releases v1.10.27, v1.10.35 and v1.10.37 ship no macOS archives ([releases](https://github.com/orbbec/OrbbecSDK/releases)) [source].
- **The old Astra SDK did ship macOS builds, x86_64 only.** They included a `liborbbec.dylib` OpenNI2 driver.
  - Forum threads report "Couldn't load library liborbbec.dylib" on OS X.
  - Another reports an Astra Pro depth window staying black on OS X 10.13 with SDK 0.5.0 ([forum](https://3dclub.orbbec3d.com/t/cant-run-samples-on-os-x/98), [forum](https://3dclub.orbbec3d.com/t/v0-5-0-sdk-samples-including-depth-only-on-osx-10-13-show-a-black-window-for-astra-pro/1373)) [anecdote].
  - An x86_64 dylib cannot load into the arm64 sidecar. It would need a separate Rosetta process.
- **Conclusion:** I found no arm64 macOS build of any Orbbec OpenNI driver. [unknown beyond the sources above]

### 1.3 Building on arm64 macOS: steps and patches

**The proven recipe.** This is [2urn's build.sh](https://github.com/2urn/orbbec-astra-apple-silicon/blob/main/build.sh) and [patch](https://github.com/2urn/orbbec-astra-apple-silicon/blob/main/patches/openni2-apple-silicon-astra.patch) [community]:

1. **Build libusb 1.0.30 from the release tarball.** The script checks a pinned SHA-256 and builds a shared library only, into a private prefix. No Homebrew.
2. **Check out structureio/OpenNI2 at 3b787cc and apply four changes:**
   - `XnDeviceEnumeration.cpp`: add `{ 0x2BC5, 0x0401 }`. For MONOCLE add `0x0403` as well.
   - `XnLinuxUSB.cpp`: drop the `nBus == 0` rejection in `xnUSBOpenDeviceByPath`.
     - This is needed on this Mac. The Astra Pro's `locationID` is `0x00132200` [this Mac].
     - libusb on Darwin sets `bus_number = location >> 24`, which is 0 here ([darwin_usb.c](https://github.com/libusb/libusb/blob/master/libusb/os/darwin_usb.c)) [source].
     - OpenNI2 builds its device path as `VID/PID@bus/address` and rejects bus 0 ([XnLinuxUSB.cpp](https://github.com/structureio/OpenNI2/blob/master/ThirdParty/PSCommon/XnLib/Source/Linux/XnLinuxUSB.cpp)) [source].
   - `CommonDefs.mak`: map `uname -m` = `arm64` to a new `Platform.Arm64` that sets `-arch arm64 -O2 -std=c++11 -Wno-error` and adds the libusb include and lib paths.
     - Without this, `findstring arm` matches `arm64` and pulls in `Platform.Arm` ([CommonDefs.mak](https://github.com/structureio/OpenNI2/blob/master/ThirdParty/PSCommon/BuildSystem/CommonDefs.mak)) [source].
     - That file hardcodes `-march=armv7-a -mtune=cortex-a9 -mfpu=neon -mfloat-abi=softfp` ([Platform.Arm](https://github.com/structureio/OpenNI2/blob/master/ThirdParty/PSCommon/BuildSystem/Platform.Arm)) [source].
   - `glh_linear.h`: add standard headers. This is only for NiViewer, which MONOCLE does not need.
3. **Build only XnLib, DepthUtils, Core and Drivers/PS1080**, with `ALLOW_WARNINGS=1`.
4. **Assemble the output folder:** `libOpenNI2.dylib`, `OpenNI2/Drivers/libPS1080.dylib`, `OpenNI.ini`, `OpenNI2/Drivers/PS1080.ini` and `libusb-1.0.0.dylib`.
5. **Fix the install names with `install_name_tool`.** The makefile sets each dylib's install name to its bare file name ([CommonCppMakefile](https://github.com/structureio/OpenNI2/blob/master/ThirdParty/PSCommon/BuildSystem/CommonCppMakefile)) [source]. So:
   - set `libOpenNI2` to `@rpath/libOpenNI2.dylib`;
   - point the driver's libusb reference at `@loader_path/../../libusb-1.0.0.dylib`.
6. **Re-sign every changed Mach-O.** The script signs ad hoc; MONOCLE needs Developer ID (section 6.2).
7. **Color input format (original Astra only).** The script sets `[Image] InputFormat=5` in `PS1080.ini`, because the original Astra's OpenNI color stream fails otherwise. The Astra Pro has no OpenNI color stream, so this does not apply.

**Changes MONOCLE needs on top of 2urn for the Astra Pro:**

- **Port the Orbbec driver changes from 1.1:** the shift-to-depth branch for ConstShift 201, the firmware 5.9 to 5.8 protocol mapping, and the SXGA presets. Either:
  - patch the PS1080 sources; or
  - port clalancette's CMake to macOS and build its `orbbec` target. That means dropping the udev requirement and adding `-framework CoreFoundation -framework IOKit` as the original makefile does for Darwin ([XnLib Makefile](https://github.com/structureio/OpenNI2/blob/master/ThirdParty/PSCommon/XnLib/Source/Makefile)) [source]. [inference]
- **Leave the depth input format at its macOS default.**
  - On non-ARM platforms PS1080 defaults to `XN_IO_DEPTH_FORMAT_UNCOMPRESSED_11_BIT` (packed 11-bit) ([XnSensorDepthStream.h](https://github.com/structureio/OpenNI2/blob/master/Source/Drivers/PS1080/Sensor/XnSensorDepthStream.h)) [source].
  - bugparty found their Astra Pro firmware always emits packed 11-bit, whatever format is requested ([depth-format-firmware-quirk.md](https://github.com/bugparty/openni2-astra-pro-driver/blob/main/docs/depth-format-firmware-quirk.md)) [community].
  - So do not set `InputFormat=1` (PS compression). It decodes to garbage on that firmware.
- **Request VGA explicitly.** The PS1080 default depth resolution off-ARM is QVGA ([XnSensorDepthStream.h](https://github.com/structureio/OpenNI2/blob/master/Source/Drivers/PS1080/Sensor/XnSensorDepthStream.h)) [source].
- **Toolchain.** This Mac has Apple clang 14.0.0 [this Mac], while 2urn built with clang 21. Whether clang 14 needs further fixes is [unknown].
- **One build per platform.** On Linux, use clalancette's CMake as is. On Windows, use the Visual Studio projects or CMake.

### 1.4 USB access on macOS: no kext, no root

**What `ioreg` shows on this Mac** [this Mac]:

- **Depth device.** `ASTRA Pro` (2bc5:0403, bcdDevice 0x0001, high speed USB 2.0) is a composite device with two interfaces:
  - Interface 0, `ORBBEC Depth Sensor`: class 255 (vendor), 2 endpoints, **no driver attached**.
  - Interface 1, `ORBBEC Audio Device`: bound to `AppleUSBAudioDevice`. macOS will list the Astra Pro microphone as an audio input.
- **Color device.** `Astra Pro HD Camera` (2bc5:0501, bcdDevice 0x2702) has interfaces 0 and 1 bound to `UVCAssistant`.
- **Topology.** Both devices sit behind M1 port, then Dell dock hub, then Dell dock hub, then a generic USB 2.0 hub.

**What the code does:**

- **OpenNI2 claims only interface 0.** It opens the device with `libusb_open`, then calls `libusb_claim_interface(handle, 0)`. The `libusb_set_configuration` and `libusb_set_interface_alt_setting` calls are commented out ([XnLinuxUSB.cpp](https://github.com/structureio/OpenNI2/blob/master/ThirdParty/PSCommon/XnLib/Source/Linux/XnLinuxUSB.cpp)) [source].
- **libusb tolerates the audio driver.** When another driver holds the device, `USBDeviceOpenSeize` returns exclusive access and libusb carries on ("it is possible to perform some actions on a device that is not open so do not return an error") ([darwin_usb.c](https://github.com/libusb/libusb/blob/master/libusb/os/darwin_usb.c)) [source].
- **Detaching a driver is what needs privilege.** Only then does libusb require `com.apple.vm.device-access` or root ("USB device capture requires either an entitlement (com.apple.vm.device-access) or root privilege") [source].

**What that means:**

- **Depth through libusb needs no root, no kext and no entitlement here.** Interface 0 has no driver, so nothing has to be detached. [inference] 2urn reports its build "doesn't need Homebrew or administrator rights" [community].
- **Color through libuvc would need root or an entitlement**, because UVCAssistant would have to be detached. This matches libusb's code above and community reports of root being required on macOS 12 ([Apple forums 685707](https://developer.apple.com/forums/thread/685707)) [anecdote].
  - Use AVFoundation instead. The sidecar's OpenCV 4.10 build info shows `AVFoundation: YES` and no OpenNI2 entry [this Mac].
  - For contrast, Orbbec SDK v1's README says "On MacOS, sudo privileges are required" ([OrbbecSDK README](https://github.com/orbbec/OrbbecSDK)) [doc].
- **No USB entitlement is needed.** `com.apple.security.device.usb` is an App Sandbox entitlement ("allow your sandboxed app to interact with USB devices") ([Apple](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.device.usb)) [doc]. MONOCLE is not sandboxed.
- **No hotplug on macOS.** OpenNI2 defines `XN_USE_UDEV` only for Linux x86 and Linux Arm, and hotplug events come only from udev [source]. On macOS the device list is built when `initialize()` runs, so a replug needs a shutdown and a fresh initialize.
- **One process at a time.** Claiming the interface is exclusive. 2urn notes "only one program can use the camera at a time" [community].

### 1.5 How OpenNI2 finds its drivers and config

All of this is from [OniContext.cpp](https://github.com/structureio/OpenNI2/blob/master/Source/Core/OniContext.cpp) and [XnSensor.cpp](https://github.com/structureio/OpenNI2/blob/master/Source/Drivers/PS1080/Sensor/XnSensor.cpp) [source].

1. **`OpenNI.ini` sits next to the library.** `Context::initialize` finds its own library path with `dladdr`, through `xnOSGetModulePathForProcAddress`. It then reads `OpenNI.ini` from that same folder. The keys it reads are:
   - `[Log]`: `LogPath`, `Verbosity`, `LogToConsole`, `LogToFile`
   - `[Device]`: `Override`
   - `[Drivers]`: `Repository`, a path relative to the library folder or absolute
   - structureio does not read a `List` key. Orbbec's 2.3 ini documents one ([orbbec OpenNI.ini](https://github.com/orbbec/ros_astra_camera/blob/main/include/openni2_redist/x64/OpenNI.ini)).
2. **The drivers folder.** It defaults to `OpenNI2/Drivers` under the library folder.
3. **Loading.** `loadLibraries` globs `lib*.dylib` in that folder and briefly changes the process's working directory into it. It then `dlopen`s each file with `RTLD_NOW` ([XnLinuxSharedLibs.cpp](https://github.com/structureio/OpenNI2/blob/master/ThirdParty/PSCommon/XnLib/Source/Linux/XnLinuxSharedLibs.cpp)) and keeps every file that exports the driver API.
   - Ship exactly the drivers you want.
   - bugparty saw duplicate devices when two drivers matched the same camera ([CLAUDE.md in that repo](https://github.com/bugparty/openni2-astra-pro-driver/blob/main/CLAUDE.md)) [community].
4. **The driver's own ini.** The PS1080 driver finds `PS1080.ini` next to its own dylib, also via the module path. The Orbbec open driver uses `orbbec.ini` the same way.
5. **Useful ini keys.** These are from [PS1080.ini](https://github.com/structureio/OpenNI2/blob/master/Config/OpenNI2/Drivers/PS1080.ini):
   - `[Device]`: `Mirror`, `HostTimestamps`, `HighResTimestamps`, `UsbInterface` (2 = bulk, the default off Windows)
   - `[Depth]`: `Resolution`, `FPS`, `InputFormat`, `Registration`, `RegistrationType`, `HoleFilter`, `CloseRange`, `Mirror`, `MinDepthValue`, `MaxDepthValue`
   - `[IR]`: the same shape as `[Depth]`

The working-directory change matters for MONOCLE: it is process wide. The `openni` Python package changes the working directory as well (section 4.1).

## 2. Orbbec SDK support for the original Astra Pro (PID 0x0403)

Neither Orbbec SDK supports the original Astra Pro on macOS.

- **Orbbec SDK v1** ([README](https://github.com/orbbec/OrbbecSDK)) [doc]:
  - The table lists Astra 2, Astra+, Astra Pro Plus, Astra Mini Pro and Astra Mini S Pro, plus Gemini, Femto and DaBai models. The original Astra Pro is not listed.
  - The README says v1 "is compatible with Orbbec's original OpenNI protocol devices through built-in code".
  - The macOS row reads "supported hardware products: Gemini 2, Gemini 2 L, Astra 2, Gemini 2 XL, Femto Mega, Gemini 330 series". That list contains no OpenNI-protocol device.
  - Recent releases ship no macOS binaries (1.2).
  - The binary library's license forbids "modifying, decompiling, or reverse engineering" and use "for products other than those of Orbbec" ([LICENSE.txt](https://github.com/orbbec/OrbbecSDK/blob/main/LICENSE.txt)) [doc].
- **Orbbec SDK v2** ([README](https://github.com/orbbec/OrbbecSDK_v2)) [doc]:
  - It "no longer supports Orbbec's legacy OpenNI protocol devices".
  - The table lists Astra 2, Astra mini Pro and Astra mini S Pro. Astra+ and Astra Pro Plus are "not supported". The original Astra Pro is not listed.
  - "Firmware version v1.x.x (major version 1) indicates an OpenNI protocol device."
  - macOS is "tested on M2 chip, OS version 13.2". The license is MIT.
- **pyorbbecsdk and pyorbbecsdk2.** The device support table in [Introduction.md](https://github.com/orbbec/pyorbbecsdk/blob/v2-main/docs/_sources/source/1_overview/Introduction.md.txt) matches the SDK tables:
  - Astra 2: maintenance on v1, recommended on v2.
  - Astra+ and Astra Pro Plus: maintenance on v1, not supported on v2.
  - Astra Mini Pro and Mini S Pro: maintenance on v1, recommended on v2.
  - No original Astra Pro row [doc].
  - pyorbbecsdk2 2.1.3 ships macOS arm64 and universal2 wheels; pyorbbecsdk 1.3.2 ships `macosx_13_0_universal2` and x86_64 wheels ([PyPI JSON](https://pypi.org/pypi/pyorbbecsdk2/json), [PyPI JSON](https://pypi.org/pypi/pyorbbecsdk/json)) [source]. This does not matter, since neither lists the device.
- **OpenNI to SDK v2 migration guide.** It covers only the Astra Mini Pro and Mini S Pro firmware upgrade to UVC ([guide](https://orbbec.github.io/OrbbecSDK_v2/docs/tutorial/opennisdk_to_orbbecsdkv2.html)) [doc]. Its property mapping is still useful (section 3.5).
- **How Orbbec's own code classes the device.** OrbbecSDK_ROS2 puts 0x0403 in its `isOpenNIDevice` PID list ([utils.cpp](https://github.com/orbbec/OrbbecSDK_ROS2/blob/v2-main/orbbec_camera/src/utils.cpp)) [source]. Orbbec's code therefore treats it as an OpenNI-protocol device, the class that SDK v2 dropped. [inference]

## 3. Astra Pro specifics

### 3.1 Identity on this Mac

|                | Depth sensor                                                                | Color camera                         |
| -------------- | --------------------------------------------------------------------------- | ------------------------------------ |
| VID:PID        | 2bc5:0403                                                                   | 2bc5:0501                            |
| Product string | `ASTRA Pro`                                                                 | `Astra Pro HD Camera`                |
| bcdDevice      | 0x0001                                                                      | 0x2702                               |
| Speed          | high speed (USB 2.0)                                                        | high speed (USB 2.0)                 |
| Interfaces     | 0: vendor class 255, no driver. 1: USB audio, held by `AppleUSBAudioDevice` | 0 and 1: UVC, held by `UVCAssistant` |
| locationID     | 0x00132200                                                                  | 0x00132100                           |

All rows are [this Mac]. The firmware version is [unknown] until a driver opens the device.

### 3.2 Depth and IR modes

- **Orbbec's series-level specs** ([Astra series](https://www.orbbec.com/products/structured-light-camera/astra-series/)) [doc]:
  - depth "Up to 640X480@30fps";
  - depth FOV "H58.4° V45.5°";
  - RGB "640X480@30fps" with FOV "H63.1° V49.4°" for models other than the Pro Plus;
  - wavelength 850 nm, USB 2.0, power "<2.4W";
  - Data Output "Point Cloud, Depth Map, IR or RGB".
  - The page does not break out the original Astra Pro.
- **Orbbec's ROS1 launch for Astra Pro** ([astra_pro.launch](https://github.com/orbbec/ros_astra_camera/blob/main/launch/astra_pro.launch)) [source]:
  - depth 640x480 at 30, format Y11;
  - IR 640x480 at 30, format Y10;
  - color via UVC with `uvc_vendor_id 0x2bc5`, `uvc_product_id 0x0501`, `uvc_camera_format mjpeg`, 640x480 at 30;
  - `depth_align` false.
  - ROS2 uses the same defaults ([astra_pro.launch.xml](https://github.com/orbbec/ros2_astra_camera/blob/master/astra_camera/launch/astra_pro.launch.xml)).
- **The IR stream is readable.** Orbbec's driver publishes IR for the Astra Pro. ROS1 disables IR only when IR and an OpenNI color stream are both requested, which cannot happen with UVC color ([ob_camera_node.cpp](https://github.com/orbbec/ros_astra_camera/blob/main/src/ob_camera_node.cpp)) [source].
  - The IR image shows the projected speckle. There is no flood illuminator, so the laser must be on to see an IR image [community: bugparty CLAUDE.md].
- **Mode counts reported with Orbbec's closed driver:**
  - 8 depth modes in 1 mm and 100 µm units, including 1280x1024 at 7 fps;
  - 14 IR modes in GRAY16 and GRAY8, at QVGA, VGA, 640x400 and SXGA [community: bugparty].
- **With PS1080 or the open Orbbec driver, the firmware reports the mode list at runtime.** Enumerate it with `getSensorInfo().getSupportedVideoModes()`; do not hardcode. [source + inference]
  - Depth and IR concurrently: Orbbec's driver does it. With the stock driver it is [unknown].
- **UVC color modes for the original Astra Pro are not documented by Orbbec.** A retailer claims 1280x720 at 30 ([digitec](https://www.digitec.ch/en/s1/product/orbbec-3d-astra-pro-robotics-module-15864896)) [anecdote]. Query AVFoundation on the device. [unknown]

### 3.3 Range and accuracy

- **Official figures** ([Astra series](https://www.orbbec.com/products/structured-light-camera/astra-series/)) [doc]: range "0.6-8m", "Precision: ±3mm @ 1m". A community wiki gives "Optimal 0.6 - 5.0 m" for the Astra ([astra-wiki](https://astra-wiki.readthedocs.io/en/latest/about.html)) [community].
- **Expected error versus distance** [inference]:
  - Structured light follows `σZ ≈ Z² / (f·b) · σd`.
  - Inputs:
    - **f ≈ 570 px at VGA.** This is ZPD / (2 × ZPPS) = 130 mm / (2 × 0.113967 mm). ZPD and ZPPS appear in the comments of Orbbec's [orbbec.ini](https://github.com/orbbec/ros_astra_camera/blob/main/include/openni2_redist/x64/OpenNI2/Drivers/orbbec.ini) and in bugparty's captured constants.
    - **b = 75 mm.** The same ini has `dEmitterDcmosDistance=7.5`, in cm.
    - **σd = 1/8 px.** OpenNI's shift format is 9.3 fixed point, `PIXEL_FORMAT_SHIFT_9_3` ([openni2.py](https://github.com/severin-lemaignan/openni-python/blob/master/openni/openni2.py)).
  - That gives one quantization step of about 1.1 mm at 0.6 m, 2.9 mm at 1 m and 11.7 mm at 2 m. The 1 m figure agrees with Orbbec's ±3 mm.
  - Read the real ZPD, ZPPS and baseline from the device instead (3.5).
- **Temperature.** Vila et al. 2021 studied an "Orbbec Astra" ([Sensors 21(6):2073](https://pmc.ncbi.nlm.nih.gov/articles/PMC7999897)) [doc: peer-reviewed]:
  - The disparity error drifts about -0.29 px per °C.
  - In a room that swung 13 °C, uncorrected readings at a true 2100 mm ranged from 1660 mm to 2740 mm (RMSE 255 mm). After their correction the RMSE was 62 mm.
  - They note a warm-up effect.
  - For MONOCLE: warm the sensor up and keep the room steady before a scan. [inference]
- **Near range.** Orbbec staff say the laser shuts off when an object comes too close, as eye protection ("proximity sensor") ([forum](https://3dclub.orbbec3d.com/t/depth-sensor-switching-off/1386)) [anecdote]. See 3.8.

### 3.4 Depth-to-color registration

- **Color does not come through OpenNI on this model.**
  - Orbbec's ROS1 driver returns early from `startStream` when `pid == ASTRA_PRO_DEPTH_PID && stream_index == COLOR` ([ob_camera_node.cpp](https://github.com/orbbec/ros_astra_camera/blob/main/src/ob_camera_node.cpp), [constants.h](https://github.com/orbbec/ros_astra_camera/blob/main/include/astra_camera/constants.h)) [source].
  - OpenCV's tutorial says the color "is not available through OpenNI API and is only provided via the regular camera interface" ([tutorial source](https://github.com/opencv/opencv/blob/5.x/doc/tutorials/app/orbbec_astra_openni.markdown)) [doc].
- **Orbbec's closed driver does hardware D2C** [source]:
  - It calls `setImageRegistrationMode(IMAGE_REGISTRATION_DEPTH_TO_COLOR)`, and before that checks `isImageRegistrationModeSupported`.
  - It then sets `XN_MODULE_PROPERTY_D2C_RESOLUTION` (0x1080FFC6) to `RGBResolution4_3` or `RGBResolution16_9` to match the color aspect ([ob_camera_node.cpp](https://github.com/orbbec/ros_astra_camera/blob/main/src/ob_camera_node.cpp)).
  - ROS2 documents `depth_registration` as "Enables hardware depth to color alignment" ([README](https://github.com/orbbec/ros2_astra_camera/blob/master/README.MD)).
  - The v2 migration guide maps it to `OB_PROP_DEPTH_ALIGN_HARDWARE_BOOL` ([guide](https://orbbec.github.io/OrbbecSDK_v2/docs/tutorial/opennisdk_to_orbbecsdkv2.html)) [doc].
- **Stock PS1080 registration** ([XnSensorDepthStream.cpp](https://github.com/structureio/OpenNI2/blob/master/Source/Drivers/PS1080/Sensor/XnSensorDepthStream.cpp)) [source]:
  - It registers either in firmware (a firmware parameter, `RegistrationType` 1) or in software (`ApplyRegistration`).
  - Software registration uses per-resolution tables fetched with `XnHostProtocolAlgorithmParams(..., XN_HOST_PROTOCOL_ALGORITHM_REGISTRATION, ...)` for QQVGA, QVGA and VGA.
  - `XN_STREAM_PROPERTY_PIXEL_REGISTRATION` (0x10801001) maps one depth pixel to color coordinates.
  - Whether the Astra Pro's stored tables target its UVC module, and whether its firmware honours hardware registration under the stock driver, is [unknown]. This is the first registration test.
- **Fallback: software registration in MONOCLE.**
  - Back-project depth with the depth intrinsics, transform by R and t, and project with the color K. This produces exactly what the sidecar's `RgbdFrame` wants: color plus registered metric depth plus color K ([session.py](../../../../sidecar/monocle_sidecar/rgbd/session.py)).
  - R, t and the color K come from either:
    - Orbbec's factory parameters, readable only through the closed driver (3.5); or
    - a MONOCLE calibration with the printed ChArUco board that is already an open item. [inference]
  - Calibrating the IR camera needs ambient IR with the projector covered, or a pattern detector that tolerates the speckle. [inference]

### 3.5 Factory intrinsics and extrinsics

**How Orbbec's ROS drivers read them** ([ob_camera_info.cpp](https://github.com/orbbec/ros_astra_camera/blob/main/src/ob_camera_info.cpp)) [source]:

- For 0x0403, `getCameraParams()` takes the default branch: `device_->getProperty(openni::OBEXTENSION_ID_CAM_PARAMS, (uint8_t*)&params, &data_size)` into one `OBCameraParams`.
- DaBai DCW2, Max and Gemini UW instead read an `OBCameraParamList` and pick the entry whose depth and color sizes match the stream.

**The `OBCameraParams` struct** ([OniCTypes.h](https://github.com/orbbec/ros_astra_camera/blob/main/include/openni2/OniCTypes.h)) [source]:

```c
typedef struct OBCameraParams {
    float l_intr_p[4]; // depth (left):  fx, fy, cx, cy
    float r_intr_p[4]; // color (right): fx, fy, cx, cy
    float r2l_r[9];    // rotation, row major
    float r2l_t[3];    // translation
    float l_k[5];      // depth distortion
    float r_k[5];      // color distortion
} OBCameraParams;
```

**Distortion order.** The header comment says `[k1,k2,p1,p2,k3]`. The ROS code that fills and consumes the arrays treats them as `[k1,k2,k3,p1,p2]`: `OBCameraParamsToCameraInfo` builds `D = [r_k0, r_k1, r_k3, r_k4, r_k2]` [source]. Trust the code, and check the order on hardware.

**Translation units and direction are [unknown].**

- ROS publishes the translation into TF unscaled, then inverts the transform ([ob_camera_node.cpp](https://github.com/orbbec/ros_astra_camera/blob/main/src/ob_camera_node.cpp)) [source].
- The name `r2l` suggests color to depth. [inference]

**Property IDs** (Orbbec closed driver headers: [OniCProperties.h](https://github.com/orbbec/ros_astra_camera/blob/main/include/openni2/OniCProperties.h) and [PS1080.h](https://github.com/orbbec/ros_astra_camera/blob/main/include/openni2/PS1080.h). Stock ones: [PS1080.h](https://github.com/structureio/OpenNI2/blob/master/Include/PS1080.h)) [source]:

| ID                                   | Name                                                           | Where it works                                  |
| ------------------------------------ | -------------------------------------------------------------- | ----------------------------------------------- |
| 5                                    | `ONI_DEVICE_PROPERTY_IMAGE_REGISTRATION`                       | standard OpenNI                                 |
| 11, 12                               | `OBEXTENSION_ID_IR_GAIN`, `OBEXTENSION_ID_IR_EXP`              | Orbbec closed driver only                       |
| 13                                   | `OBEXTENSION_ID_LDP_EN`                                        | Orbbec closed driver only                       |
| 14                                   | `OBEXTENSION_ID_CAM_PARAMS`                                    | Orbbec closed driver only                       |
| 15                                   | `OBEXTENSION_ID_LASER_EN`                                      | Orbbec closed driver only                       |
| 16, 17                               | `OBEXTENSION_ID_SERIALNUMBER`, `OBEXTENSION_ID_DEVICETYPE`     | Orbbec closed driver only                       |
| 0x1080F002                           | `XN_MODULE_PROPERTY_MIRROR`                                    | PS1080 and Orbbec                               |
| 0x1080E007                           | `XN_MODULE_PROPERTY_EMITTER_STATE`                             | PS1080 and Orbbec                               |
| 0x1080FF77                           | `XN_MODULE_PROPERTY_HOST_TIMESTAMPS`                           | PS1080 and Orbbec                               |
| 0x1080FFBE                           | `XN_MODULE_PROPERTY_LDP_ENABLE`                                | Orbbec closed driver                            |
| 0x1080FFC6                           | `XN_MODULE_PROPERTY_D2C_RESOLUTION`                            | Orbbec closed driver                            |
| 0x10810027                           | `XN_MODULE_PROPERTY_WATCH_DOG_MODE`                            | Orbbec closed driver; ROS sets it to 0 at start |
| 0x10801007 / 0x1080100A / 0x1080100B | `CONST_SHIFT` / `PARAM_COEFF` / `SHIFT_SCALE` (stream)         | PS1080 and Orbbec                               |
| 0x1080100C / 0x1080100D              | `ZERO_PLANE_DISTANCE` / `ZERO_PLANE_PIXEL_SIZE` (stream)       | PS1080 and Orbbec                               |
| 0x1080100E / 0x1080100F              | `EMITTER_DCMOS_DISTANCE` / `DCMOS_RCMOS_DISTANCE` (stream)     | PS1080 and Orbbec                               |
| 0x10801010 / 0x10801011              | `S2D_TABLE` / `D2S_TABLE` (stream)                             | PS1080 and Orbbec                               |
| 0x10801001                           | `PIXEL_REGISTRATION` (stream)                                  | PS1080 and Orbbec                               |
| 1, 2                                 | `ONI_STREAM_PROPERTY_HORIZONTAL_FOV`, `VERTICAL_FOV` (radians) | standard OpenNI                                 |

**With the stock or open driver** [inference]:

- **Depth intrinsics.** Use fx = (W/2) / tan(HFOV/2), or fx = ZPD / (ZPPS × 1280/W). Assume the principal point is at the image center unless calibration says otherwise.
- **`CONST_SHIFT` matters.** Reading it tells you whether the Orbbec ConstShift 201 branch (1.1) applies to this unit. bugparty captured `nConstShift=200` on their Astra Pro [community].
- **Color intrinsics and extrinsics.** The device does not expose them without the closed driver. Calibrate.

### 3.6 Mirroring defaults

- **Stock and Orbbec ini files both say mirroring is off.** "Mirroring. 0 - Off (default), 1 - On" appears in [PS1080.ini](https://github.com/structureio/OpenNI2/blob/master/Config/OpenNI2/Drivers/PS1080.ini) and [orbbec.ini](https://github.com/orbbec/ros_astra_camera/blob/main/include/openni2_redist/x64/OpenNI2/Drivers/orbbec.ini) [source].
- **Orbbec's ROS driver still sets it explicitly.** It calls `setMirroringEnabled(false)` on every stream start, exposes `set_{color,depth,ir,uvc}_mirror` services, and has `uvc_flip` / `flip_color` parameters that default to false ([ob_camera_node.cpp](https://github.com/orbbec/ros_astra_camera/blob/main/src/ob_camera_node.cpp), [uvc_camera_driver.cpp](https://github.com/orbbec/ros_astra_camera/blob/main/src/uvc_camera_driver.cpp)) [source].
- **What MONOCLE should do.** Set depth and IR mirroring explicitly. Check the UVC color handedness against depth with a physical test, because OpenNI does not control it. [unknown] Any mirrored preview in the renderer is separate from the data.

### 3.7 Timestamp sync between UVC color and depth

- **No hardware sync.** These are two separate USB devices.
  - Orbbec's ROS1 driver stamps both depth and UVC color with `ros::Time::now()` when each frame arrives ([ob_camera_node.cpp](https://github.com/orbbec/ros_astra_camera/blob/main/src/ob_camera_node.cpp), [uvc_camera_driver.cpp](https://github.com/orbbec/ros_astra_camera/blob/main/src/uvc_camera_driver.cpp)) [source].
  - Its `color_depth_synchronization` option uses OpenNI frame sync, which can only pair OpenNI streams. [inference]
- **OpenNI frame timestamps** [source]:
  - They come from the firmware clock by default, in microseconds (`HighResTimestamps` defaults to 1).
  - `HostTimestamps=1` switches to the host clock. Both modes are measured from a "time-zero" at the first frame ([XnDataProcessor.cpp](https://github.com/structureio/OpenNI2/blob/master/Source/Drivers/PS1080/Sensor/XnDataProcessor.cpp), [XnSensor.cpp](https://github.com/structureio/OpenNI2/blob/master/Source/Drivers/PS1080/Sensor/XnSensor.cpp)).
  - So neither can be compared directly with AVFoundation times.
- **OpenCV's recommended approach** ([tutorial source](https://github.com/opencv/opencv/blob/5.x/doc/tutorials/app/orbbec_astra_openni.markdown)) [doc]:
  - read each stream on its own thread;
  - timestamp each frame;
  - "if they differ more than a half of the frame period then one of the frames is dropped", otherwise pair them.
- **Plan for MONOCLE** [inference]:
  - Stamp both streams on arrival with one monotonic host clock.
  - Pair within 16 ms at 30 fps.
  - For turntable scans, slow rotation keeps the residual blur small.

### 3.8 Laser, emitter and LDP

- **Orbbec closed driver** [source]:
  - `set_laser` calls `setProperty(OBEXTENSION_ID_LASER_EN, on)` and `setProperty(XN_MODULE_PROPERTY_EMITTER_STATE, on)`.
  - The getter is commented out with "Laser is read only" ([ros_service.cpp](https://github.com/orbbec/ros_astra_camera/blob/main/src/ros_service.cpp)).
  - bugparty found that set works and get does not [community].
- **Stock PS1080** has `XN_MODULE_PROPERTY_EMITTER_STATE`, and OpenNI 2.3's NiViewer added "IR emitter on/off ... for PS1080" ([CHANGES.txt in an Orbbec-era tree](https://github.com/NXROBO/scorpio/blob/master/src/scorpio_driver/camera/OpenNI2/CHANGES.txt)) [source]. Whether Astra Pro firmware obeys it is [unknown].
- **LDP (laser protection)**:
  - Orbbec exposes `XN_MODULE_PROPERTY_LDP_ENABLE` and `OBEXTENSION_ID_LDP_EN`. ROS defaults `enable_ldp` to true ([ob_camera_node.cpp](https://github.com/orbbec/ros_astra_camera/blob/main/src/ob_camera_node.cpp)) [source].
  - One user reported that disabling it had no effect on an Astra S ([forum](https://3dclub.orbbec3d.com/t/depth-sensor-switching-off/1386)) [anecdote].
  - Stock PS1080 has no LDP control, so expect the firmware default (enabled). [inference]
- **Practical effect.** Keep objects beyond the near limit, about 0.6 m. [inference]

## 4. Python access

### 4.1 The `openni` PyPI package (PrimeSense ctypes bindings)

- **Status** [source]:
  - Version 2.3.0 was uploaded 2019-01-30 as a `py2-none-any` wheel plus an sdist. The license is MIT ([PyPI JSON](https://pypi.org/pypi/openni/json)).
  - The repo [severin-lemaignan/openni-python](https://github.com/severin-lemaignan/openni-python) was last pushed 2020-01-13. Its classifiers stop at Python 3.3.
  - The older name, `primesense` 2.2.0.30-5, dates from 2013.
- **Python 3.12** [inference]:
  - The package is pure Python over `ctypes`. `setup.py` imports setuptools and falls back to distutils only if setuptools is missing.
  - On Python 3, pip skips the py2-tagged wheel and installs the sdist, which needs no compiler.
  - 2urn uses it on Python 3.9 [community].
  - Python 3.12 is untested but low risk. Vendor the two modules (`openni2.py`, `_openni2.py`) rather than depending on PyPI.
- **How it finds libOpenNI2** ([openni2.py](https://github.com/severin-lemaignan/openni-python/blob/master/openni/openni2.py)) [source]:
  1. `initialize(dll_directories=...)` takes explicit folders. The defaults are `$OPENNI2_REDIST64` or `$OPENNI2_REDIST`, then `"."`. On Linux it also tries `/lib`, `/usr/lib`, `/usr/local/lib` and `/lib64`.
  2. The file name is `libOpenNI2.dylib` on macOS, `libOpenNI2.so` on Linux and `OpenNI2.dll` on Windows.
  3. For each folder it changes the working directory into it, calls `ctypes.CDLL(fullpath)`, calls `oniInitialize`, then changes back.
  4. MONOCLE should pass the bundled folder explicitly.
- **API surface** [source]:
  - `Device.get_property` and `set_property` take raw property IDs with a ctypes type, so every ID in 3.5 is reachable.
  - Also available: `set_image_registration_mode`, `VideoStream.set_mirroring_enabled`, `get_buffer_as_uint16`, `read_frame`, `register_new_frame_listener` and `wait_for_any_stream`.
- **OpenCV is not an alternative here.** OpenCV's built-in OpenNI2 capture is absent from the pip wheels. The sidecar's cv2 4.10 build info has no OpenNI2 line [this Mac], and 2urn says the same [community].

### 4.2 Alternatives: a small capture helper

**Run capture in its own process, not inside the sidecar** [inference]. Reasons:

- OpenNI2 and `openni` both change the process's working directory during initialize (1.5, 4.1).
- A native driver crash should not take the sidecar down.
- The USB claim is exclusive per process.
- The project already learned on this M1 to keep heavy work separate.

**Two ways to build it:**

1. **A Python subprocess** using the bundled interpreter and the vendored `openni` modules. No new Mach-O beyond the OpenNI2 dylibs. This is the lowest effort.
2. **A small C helper** linked to the OpenNI2 C API (`oniInitialize`, `oniGetDeviceList`, `oniDeviceOpen`, `oniDeviceCreateStream`, `oniStreamStart`, `oniWaitForAnyStream`, `oniStreamReadFrame`). It writes frames to stdout or to shared memory. It adds one more binary to sign per platform.

**Transport.** 640 × 480 × 2 bytes × 30 fps is 18.4 MB/s, which a pipe handles easily. Use a length-prefixed header carrying width, height, format, device timestamp and host monotonic time. If shared memory is used, macOS caps POSIX shm names at 31 characters (`PSHMNAMLEN 31` in the SDK's `sys/posix_shm.h`) [this Mac].

### 4.3 How others combine Astra Pro depth with UVC color

- **Orbbec ROS1 and ROS2** ([ros_astra_camera](https://github.com/orbbec/ros_astra_camera), [ros2_astra_camera](https://github.com/orbbec/ros2_astra_camera)) [source]:
  - OpenNI2 (closed `liborbbec`) for depth and IR, plus libuvc for color (0x2bc5:0x0501, MJPEG).
  - Optional hardware D2C via the registration mode and `D2C_RESOLUTION`.
  - Intrinsics and extrinsics from `OBEXTENSION_ID_CAM_PARAMS`.
  - Host-time stamps on arrival.
  - On Linux this needs udev rules, and libuvc built from source.
- **OpenCV's sample** ([tutorial source](https://github.com/opencv/opencv/blob/5.x/doc/tutorials/app/orbbec_astra_openni.markdown)) [doc]:
  - One OpenNI2 `VideoCapture` for depth, plus one regular `VideoCapture` for color.
  - Two threads, pairing by timestamp.
  - `CAP_PROP_OPENNI_REGISTRATION` for alignment.
- **REVO (research SLAM)** matches 0x2bc5:0x0403 and 0x0501 and runs OpenNI2 plus libuvc ([OrbbecAstraEngineUVC.cpp](https://github.com/fabianschenk/REVO/blob/master/orbbec_astra_pro/OrbbecAstraEngineUVC.cpp)) [source].
- **2urn** covers only the original Astra, whose color is an OpenNI stream [community].

## 5. Kinect

These findings come from a parallel research pass. Spot checks confirmed the Homebrew bottle list, the libfreenect2 last-commit date and the repo metadata ([libfreenect.json](https://formulae.brew.sh/api/formula/libfreenect.json); libfreenect2 master last commit 2020-03-01) [source].

### 5.1 Kinect v1 (Xbox 360 models 1414 and 1473, Kinect for Windows) via libfreenect

**Verified:**

- **Status.** v0.7.5 (2024-01-06) is the last tag and the master HEAD ([tags](https://github.com/OpenKinect/libfreenect/tags)). PR #703 (2026-11: WinUSB, firmware) is unmerged ([PR 703](https://github.com/OpenKinect/libfreenect/pull/703)).
- **Homebrew.** `libfreenect` 0.7.5 is licensed "Apache-2.0 OR GPL-2.0-only", depends only on libusb, and has an `arm64_monterey` bottle among others ([formula JSON](https://formulae.brew.sh/api/formula/libfreenect.json)) [source].
  - The formula builds with `-DBUILD_OPENNI2_DRIVER=ON`, so it also installs an OpenNI2 driver ([libfreenect.rb](https://github.com/Homebrew/homebrew-core/blob/HEAD/Formula/lib/libfreenect.rb)).
  - It does not build the Python wrapper.
- **USB IDs:** camera 045e:02ae, motor 02b0, audio 02ad. Kinect for Windows: camera 02bf, audio 02be, 02c3 or 02bb ([freenect_internal.h](https://github.com/OpenKinect/libfreenect/blob/master/src/freenect_internal.h)).
- **Depth formats** ([libfreenect.h](https://github.com/OpenKinect/libfreenect/blob/master/include/libfreenect.h)):
  - `FREENECT_DEPTH_11BIT` (raw);
  - `FREENECT_DEPTH_MM` (millimetres, unregistered);
  - `FREENECT_DEPTH_REGISTERED` (millimetres, aligned to 640x480 RGB, 0 means no data).
  - Flags include `FREENECT_MIRROR_DEPTH`, `FREENECT_MIRROR_VIDEO` and `FREENECT_NEAR_MODE` (Kinect for Windows only).
- **Registration is read from the device.** It uses the same PrimeSense opcodes as OpenNI's PS1080 ([cameras.c](https://github.com/OpenKinect/libfreenect/blob/master/src/cameras.c)):
  - opcode 0x16 with ParamID 0x40 (registration), 0x41 (padding) and 0x00 (const shift);
  - opcode 0x04 for zero-plane info.
  - `freenect_camera_to_world` and `freenect_map_rgb_to_depth` are exported ([libfreenect_registration.h](https://github.com/OpenKinect/libfreenect/blob/master/include/libfreenect_registration.h)).
- **OpenNI2 bridge.** `libFreenectDriver.dylib` supports `DEPTH_TO_COLOR` registration and exposes the PrimeSense stream properties: ZPD, ZPPS, S2D/D2S and const shift ([driver README](https://github.com/OpenKinect/libfreenect/blob/master/OpenNI2-FreenectDriver/README.md)).
  - If MONOCLE ships OpenNI2 for the Astra, Kinect v1 can use the same code path by adding this dylib to the drivers folder.
- **Model 1473 and Kinect for Windows.**
  - Motor and LED go through the audio device. The README says "Newer Kinect models may require audio firmware for motor and LED support", and that the firmware "may not be legal to redistribute" ([README](https://github.com/OpenKinect/libfreenect/blob/master/README.md)).
  - Depth and RGB do not need it.
- **Range.** Default 800 to 4000 mm; near mode 500 to 3000 mm on Kinect for Windows only ([Microsoft](<https://learn.microsoft.com/en-us/previous-versions/microsoft-robotics/hh438998(v=msdn.10)>)) [doc].
- **Python.**
  - The in-tree Cython wrapper's `setup.py` imports `distutils` and hardcodes `/usr/local` ([setup.py](https://github.com/OpenKinect/libfreenect/blob/master/wrappers/python/setup.py)).
  - Open issues #692 and #700 cover Python 3.12 and numpy 2 build failures ([692](https://github.com/OpenKinect/libfreenect/issues/692), [700](https://github.com/OpenKinect/libfreenect/issues/700)).
  - The PyPI `freenect` 0.1.0 package is a third-party sdist ([PyPI](https://pypi.org/pypi/freenect/json)).
  - The simplest route is ctypes over `libfreenect_sync`: `freenect_sync_get_depth_with_res(..., FREENECT_DEPTH_REGISTERED)` and `freenect_sync_get_video_with_res` ([libfreenect_sync.h](https://github.com/OpenKinect/libfreenect/blob/master/wrappers/c_sync/libfreenect_sync.h)). Or go through OpenNI2 as above.

**Anecdotes:**

- On M1, "freenect-glview works well" after a native build; Python failed only on an architecture mismatch ([#659](https://github.com/OpenKinect/libfreenect/issues/659)).
- FreenectTD reports v1 and v2 on Apple Silicon from macOS 12.4 ([FreenectTD](https://github.com/stosumarte/FreenectTD)). Its fork adds a 1 ms poll delay because macOS 26 resets the v1 after 6 to 10 seconds ([commit](https://github.com/stosumarte/libfreenect/commit/a16495f11a)). That is not relevant to Monterey.

### 5.2 Kinect v2 via libfreenect2

**Verified:**

- **Upstream is dormant.** The last master commit was 2020-03-01 and the last tag is v0.2.1. There is no Homebrew formula (formulae.brew.sh returns 404) [source].
- **Hardware needs.** USB 3 is required: "USB 2 is not supported", and ASMedia controllers do not work ([README](https://github.com/OpenKinect/libfreenect2/blob/master/README.md)). The sensor also needs its own power adapter.
- **Depth pipelines:** CPU, OpenGL, OpenCL, CUDA, and KDE variants of OpenCL and CUDA. JPEG uses VideoToolbox on macOS, TurboJPEG elsewhere. `LIBFREENECT2_PIPELINE` selects the pipeline ([libfreenect2.cpp](https://github.com/OpenKinect/libfreenect2/blob/master/src/libfreenect2.cpp)).
- **Frames:** depth 512x424 float millimetres, IR 512x424, color 1920x1080 ([frame_listener.hpp](https://github.com/OpenKinect/libfreenect2/blob/master/include/libfreenect2/frame_listener.hpp)).
- **Registration** ([registration.h](https://github.com/OpenKinect/libfreenect2/blob/master/include/libfreenect2/registration.h)):
  - `Registration(IrCameraParams, ColorCameraParams)` with `apply`, `undistortDepth`, `getPointXYZ` and `getPointXYZRGB`.
  - Both parameter sets come from the device.
- **Apple Silicon problems (open PRs):**
  - VideoToolbox JPEG hard-crashes on Apple Silicon. Building with `ENABLE_VIDEOTOOLBOX=OFF` (TurboJPEG) is reported stable ([PR 1208](https://github.com/OpenKinect/libfreenect2/pull/1208)).
  - A Metal pipeline is proposed ([PR 1210](https://github.com/OpenKinect/libfreenect2/pull/1210)).
- **Fork:** [hbmartin/libfreenect2-metal](https://github.com/hbmartin/libfreenect2-metal) (Apache-2.0 OR GPL-2.0).
  - Metal is the default pipeline and VideoToolbox is off on Apple Silicon.
  - Its Metal shaders need full Xcode.
  - Its API differs from upstream.
  - Its minimum macOS version is not documented.

**Anecdotes:**

- Under Rosetta, `start()` fails with `LIBUSB_ERROR_TIMEOUT` ([#1211](https://github.com/OpenKinect/libfreenect2/issues/1211)).
- FreenectTD runs v2 through the Metal fork and says v2 "needs most of a USB 3 controller".
- No report confirms native upstream libfreenect2 streaming on Monterey arm64.
- CPU pipeline speed on M1 is [unknown].

**Python:**

- `pylibfreenect2` (MIT): PyPI still has only 0.1.4 from 2020. GitHub master needs Python 3.10 or later, Cython 3 and numpy 2, with no macOS CI ([repo](https://github.com/r9y9/pylibfreenect2)).
- `pylibfreenect3` binds the Metal fork and is not on PyPI ([repo](https://github.com/hbmartin/pylibfreenect3)).

### 5.3 Kinect verdict

- **Kinect v1 is low risk on this Mac.** The arm64 Monterey bottle exists, registration is read from the device, and it fits the same OpenNI2 path.
- **Kinect v2 is experimental.** Use the Metal fork, or upstream with TurboJPEG plus the CPU or OpenCL pipeline. Test native USB 3 streaming on M1 first.

## 6. Licensing and shipping

### 6.1 Licenses

MONOCLE's repo license is MIT. The owner has said AGPL dependencies are acceptable.

| Component                                                     | License                                                                                                                                                                                                                                                  | Bundle in MONOCLE?                                                          |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| OpenNI2 (structureio, clalancette, Orbbec 2015 driver code)   | Apache-2.0. NOTICE also credits the Independent JPEG Group ([NOTICE](https://github.com/structureio/OpenNI2/blob/master/NOTICE))                                                                                                                         | Yes. Keep the LICENSE and NOTICE.                                           |
| 2urn patches and scripts                                      | Apache-2.0 ([repo](https://github.com/2urn/orbbec-astra-apple-silicon))                                                                                                                                                                                  | Yes, with attribution.                                                      |
| libusb                                                        | LGPL-2.1-or-later ([Homebrew](https://formulae.brew.sh/api/formula/libusb.json), [COPYING](https://github.com/libusb/libusb/blob/master/COPYING))                                                                                                        | Yes, as a separate replaceable dylib, with license text and a source offer. |
| `openni` Python bindings                                      | MIT ([LICENSE](https://github.com/severin-lemaignan/openni-python/blob/master/LICENSE))                                                                                                                                                                  | Yes, vendored.                                                              |
| bugparty Astra Pro driver                                     | none stated                                                                                                                                                                                                                                              | No. Reference only.                                                         |
| Orbbec closed `liborbbec` (OpenNI SDK, ROS redist)            | Unclear. The ros_astra_camera repo is tagged Apache-2.0, but its sources say "PROPRIETARY RIGHTS of Orbbec ... governed by the license agreement" ([constants.h](https://github.com/orbbec/ros_astra_camera/blob/main/include/astra_camera/constants.h)) | No. There is no macOS build anyway.                                         |
| Orbbec SDK v1 binary                                          | Proprietary: no modification or reverse engineering, Orbbec products only, license may change ([LICENSE.txt](https://github.com/orbbec/OrbbecSDK/blob/main/LICENSE.txt))                                                                                 | No. It does not cover this device.                                          |
| Orbbec SDK v2 / pyorbbecsdk2                                  | MIT                                                                                                                                                                                                                                                      | Possible for newer Orbbec cameras, but not for the Astra Pro.               |
| libfreenect, libfreenect2                                     | Apache-2.0 OR GPL-2.0 ([libfreenect README](https://github.com/OpenKinect/libfreenect/blob/master/README.md#license))                                                                                                                                    | Yes, under Apache-2.0.                                                      |
| Kinect audio firmware (1473 and Kinect for Windows motor/LED) | Microsoft, "may not be legal to redistribute"                                                                                                                                                                                                            | No. Depth and RGB do not need it.                                           |

### 6.2 macOS signing and notarization for bundled dylibs and dlopen'ed drivers

**What Apple requires:**

- **Signing.** Notarization requires a Developer ID Application signature on every Mach-O, with the hardened runtime and a secure timestamp. Verify with codesign's deep, strict verification ([Resolving common notarization issues](https://developer.apple.com/documentation/security/resolving-common-notarization-issues)) [doc].
- **Library validation.** By default it only allows code "signed by Apple or signed with the same Team ID as the main executable". `com.apple.security.cs.disable-library-validation` relaxes that, and "Gatekeeper runs extra security checks on programs that have it disabled" ([Apple](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.cs.disable-library-validation)) [doc].
  - MONOCLE already sets it, and passes it to the interpreter through `entitlementsInherit` ([entitlements.mac.plist](../../../../apps/desktop/build/entitlements.mac.plist), [electron-builder.yml](../../../../apps/desktop/electron-builder.yml)) [source].
  - If MONOCLE signs the OpenNI2 dylibs with its own Team ID, library validation would pass even without that exception. [inference]
- **Placement.** Apple says code belongs in `Contents/MacOS`, `Frameworks`, `PlugIns` or `Helpers`, and that misplaced code "might cause problems during notarization" ([Placing content in a bundle](https://developer.apple.com/documentation/bundleresources/placing-content-in-a-bundle)) [doc].
  - MONOCLE already ships its interpreter and native wheels under `Contents/Resources/python` through `extraResources`, and notarizes that today [source: electron-builder.yml].
  - Put `libOpenNI2.dylib`, `OpenNI2/Drivers/*.dylib` and `libusb-1.0.0.dylib` beside the Python bundle under Resources, so electron-builder signs them with the rest. The `.ini` files are plain resources. [inference]

**Steps for MONOCLE:**

1. Rewrite install names before signing (`@rpath`, `@loader_path`). Editing load commands invalidates a signature, which is why 2urn re-signs afterward [community].
2. Sign each dylib with Developer ID, the hardened runtime and a timestamp. No entitlements are needed on dylibs.
3. Let electron-builder sign the app last.
4. If a C helper is added, sign it as an executable with the inherited entitlements.

**Privacy and entitlements:**

- USB needs no TCC prompt and no entitlement outside the sandbox [doc, 1.4].
- The UVC color goes through the camera permission MONOCLE already declares (`NSCameraUsageDescription`, `com.apple.security.device.camera`) [source].

### 6.3 Windows

- **OpenNI2 does not use libusb on Windows.** Its USB layer talks to the PrimeSense kernel driver (`psdrv3.sys`) through `DeviceIoControl`, and the stock `psdrv3.inf` matches only VID 1D27 ([XnUSBWin32.cpp](https://github.com/structureio/OpenNI2/blob/master/ThirdParty/PSCommon/XnLib/Source/Win32/XnUSBWin32.cpp), [psdrv3.inf](https://github.com/structureio/OpenNI2/blob/master/ThirdParty/PSCommon/XnLib/Driver/Win32/Bin/psdrv3.inf)) [source].
- **The user installs Orbbec's driver.** Orbbec ships "Orbbec Camera Driver for Windows 4.3.0.22 (needed only for OpenNI and Astra SDK cameras)" ([page](https://www.orbbec.com/developers/openni-sdk/)) [doc]. This is a one-time admin install.
- **Unknown:** whether a self-built open driver talks to Orbbec's kernel driver. Orbbec's own Windows OpenNI SDK does. Fallback: point users to Orbbec's Windows OpenNI SDK, and do not redistribute it.
- **Color** is a standard UVC camera through Media Foundation, with no driver.
- **Kinect:**
  - v1 needs libusbK through Zadig.
  - v2 needs UsbDk or libusbK, never both.
  - (libfreenect and libfreenect2 READMEs.)

### 6.4 Linux

- **udev rule for the depth sensor.** Orbbec's rules give `SUBSYSTEM=="usb", ATTR{idProduct}=="0403", ATTR{idVendor}=="2bc5", MODE:="0666", OWNER:="root", GROUP:="video", SYMLINK+="astra_pro"` ([56-orbbec-usb.rules](https://github.com/orbbec/ros_astra_camera/blob/main/56-orbbec-usb.rules)) [source].
  - A similar rule exists for 0501. That one is only needed for libuvc; V4L2 color works for users in the `video` group. [inference]
- **Installing the rule.** An AppImage cannot install udev rules by itself. Ship the rule file plus a one-time `pkexec` helper or documented steps. [inference]
- **Hotplug.** OpenNI2 on Linux links libudev for hotplug [source].
- **Closed-driver quirk.** Orbbec's README warns that a failed start leaves a semaphore file in `/dev/shm` that blocks the next start ([README](https://github.com/orbbec/ros_astra_camera/blob/main/README.md)) [source]. Whether the open driver does the same is [unknown].
- **Kinect:** `51-kinect.rules` for v1 and `90-kinect2.rules` for v2 ([v1 rules](https://github.com/OpenKinect/libfreenect/blob/master/platform/linux/udev/51-kinect.rules), [v2 rules](https://github.com/OpenKinect/libfreenect2/blob/master/platform/linux/udev/90-kinect2.rules)).

## 7. Recommended path for the Astra Pro on this Mac

1. **Spike, no app changes.**
   - Run 2urn's recipe with `0x0403` added to the PS1080 list, in a scratch folder outside the repo.
   - Open the device, list the depth and IR video modes, and read firmware version, `CONST_SHIFT`, ZPD, ZPPS, `EMITTER_DCMOS_DISTANCE` and the FOVs.
   - Stream VGA depth and compare against a tape measure at 0.6, 1.0 and 1.5 m.
2. **Correctness port.** Bring over the Orbbec 2015 driver changes (1.1): ConstShift 201, firmware 5.9 handling, SXGA presets. Keep the Apache-2.0 headers and NOTICE. Prefer a small CMake build MONOCLE controls, so the same tree also builds on Linux and Windows.
3. **Capture helper process.**
   - Launch the bundled Python with the vendored `openni` modules.
   - Call `initialize()` with the bundled folder.
   - Set VGA at 30 fps, mirroring off and the depth unit to 1 mm.
   - Stream frames over a pipe with device and host-monotonic timestamps.
4. **Color.**
   - Open "Astra Pro HD Camera" through AVFoundation, either in the sidecar with OpenCV's AVFoundation backend or in the renderer with `getUserMedia`. Match on the device name, not an index.
   - Stamp each frame with the same monotonic clock as depth, and pair within half a frame.
5. **Registration.**
   - Try `IMAGE_REGISTRATION_DEPTH_TO_COLOR` first, with hardware and then software `RegistrationType`.
   - If the result is not aligned with the UVC image, do software registration from a ChArUco calibration: depth intrinsics from the device, color intrinsics and R, t from the board.
   - Produce `RgbdFrame(rgb, depth_m, k)` for the existing RGB-D pipeline.
6. **Packaging.** Ship the dylibs under Resources, rewrite install names, sign everything with Developer ID, and notarize. Add the licenses to the app's third-party notices.

## 8. Hardware tests to run first, in this order

1. **Enumeration and open through the dock chain.** Bus 0 must be accepted. If streaming stutters, retry with the camera plugged straight into the Mac.
2. **Depth correctness.** Check `CONST_SHIFT` (200 or 201), the firmware version and its protocol path, and tape-measure error at three distances. Bad values mean the Orbbec shift-to-depth port is needed.
3. **Depth stream stability at VGA 30 fps.** Run for 10 minutes. Also try SXGA if it is listed.
4. **Registration.** Does `IMAGE_REGISTRATION_DEPTH_TO_COLOR` align with the UVC color at 640x480? Check `PIXEL_REGISTRATION` on a few points.
5. **IR stream readable, alone and alongside depth.**
6. **Emitter on and off through `XN_MODULE_PROPERTY_EMITTER_STATE`.** Find the near-range laser cutoff distance.
7. **UVC color.** List the formats and frame rates, and check handedness against depth.
8. **Warm-up drift.** Log the median depth of a flat wall every minute for 20 minutes from cold.
9. **Signing.** A notarized build loads `libPS1080.dylib` through `dlopen` from Resources, and Gatekeeper accepts it.
10. **Kinect v1, if available:** `libFreenectDriver.dylib` in the same drivers folder.

## 9. Still unknown

- Whether the stock PS1080 driver plus the PID works on 0403 firmware without the Orbbec changes. Nobody has published a test; 2urn tested only 0401.
- The Astra Pro firmware version, and whether it reports 5.9 or later.
- Whether firmware registration targets the UVC module.
- The units and direction of `r2l_t`, and how to read factory parameters without the closed driver.
- The original Astra Pro's UVC color modes.
- Whether clang 14 builds the patched tree without more fixes.
- Whether the open driver works with Orbbec's Windows kernel driver.
