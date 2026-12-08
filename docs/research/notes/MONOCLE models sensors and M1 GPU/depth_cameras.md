# Consumer depth cameras and RGB-D scanning pipelines for MONOCLE (late 2026)

Context: Electron + Python 3.12 (Open3D, OpenCV, numpy). Primary machine is an M1 MacBook on macOS 12.7.4 (Monterey, arm64). Builds also ship for Windows and Linux (x64 and arm64). Research date: 2026-12-07.

Status labels used below:

- **Confirmed**: a vendor wheel, Homebrew bottle, or official doc states the platform.
- **Claimed**: a community project or forum says it works; not vendor-backed.
- **Broken / unsupported**: the vendor omits the platform, or the package requirements exclude macOS 12.

## Kinect v1 (Xbox 360): libfreenect

### Takeaway

Kinect v1 is the easiest legacy sensor on Apple Silicon. Homebrew ships libfreenect 0.7.5 with arm64 bottles that include Monterey, so it installs cleanly on the M1/macOS 12 target. Python bindings are not in the Homebrew bottle, so the project would have to build the bundled Cython wrapper itself.

### Cited Findings

- Homebrew `libfreenect` is at 0.7.5 stable, with arm64 bottles for Monterey, Ventura, Sonoma, Sequoia, Tahoe and "Golden Gate", plus Linux arm64 and x86_64 bottles. The only runtime dependency is libusb 1.0.30. License is Apache-2.0 OR GPL-2.0-only. | Source: [Homebrew formula](https://formulae.brew.sh/formula/libfreenect)
- The formula logs about 578 installs per year and shows no recent build errors, so it is maintained but niche. | Source: [Homebrew formula](https://formulae.brew.sh/formula/libfreenect)
- FreenectTD, a TouchDesigner plugin, lists an Apple Silicon Mac as a requirement and uses libfreenect for v1. The author warns it may have bugs or stability issues. | Source: [FreenectTD](https://github.com/stosumarte/FreenectTD)
- An HKU (Utrecht arts school) guide says Kinect "usually doesn't work on mac in Touchdesigner" and recommends FreenectTD as the workaround on M1. That gives depth registration for v1 and v2, but no skeleton tracking. | Source: [HKU bookstack](https://bookstack.hku.nl/books/3d-depth-cameras-motion-tracking/page/macos-kinect-touchdesigner-mac-m1)
- A Skanect user reported a Kinect 360 showing no picture on an M1 MacBook Pro. | Source: [Skanect group](https://groups.google.com/g/skanect/c/fAT9kI8cJME)

### Inferences

- The Monterey arm64 bottle makes v1 **confirmed installable** on the M1/12.7.4 machine. Whether it actually streams depth is backed only by community reports (FreenectTD). The Skanect report points to app-level trouble rather than a driver failure, but that is not proven.
- Python: libfreenect ships a Cython `freenect` module in its source tree (`wrappers/python`). The Homebrew bottle does not install it. MONOCLE would need to build it against the brew lib, or write a small ctypes or cffi shim over `libfreenect_sync` (`freenect_sync_get_depth` / `freenect_sync_get_video`), which is the simplest route.
- Power: v1 needs its own AC adapter and a USB Y-splitter (the "Kinect for Windows" power supply). Original Xbox 360 S consoles used a proprietary port.

### Gaps

- No source in this pass confirms the Python wrapper builds against Python 3.12 or numpy 2. This needs a local test.
- Spec figures from background knowledge, not sourced here: depth is 640x480 at 30 fps from structured light (11-bit), with a useful range of about 0.8 to 4 m (near mode about 0.4 m on Kinect for Windows), and the device is USB 2.0. Verify these against the OpenKinect wiki before quoting them in the report.

## Kinect v2 (Xbox One): libfreenect2

### Takeaway

On Apple Silicon, upstream libfreenect2 is unmaintained and unconfirmed. An open "Does this project support m1?" issue has gone about two years without an answer. Community forks claim it works, including Kinect4Metal, which reports about 30 fps with Metal versus 8 to 15 fps on CPU. They have essentially zero adoption, and none ship Python bindings. Treat v2 on Mac as experimental. It is fine on Windows (Microsoft SDK 2.0) and on Linux (libfreenect2 with CUDA, OpenCL or CPU).

### Cited Findings

- libfreenect2 issue #1183, "Does this project support m1?", is open and unanswered after almost two years. | Source: [ecosyste.ms issue index](https://issues.ecosyste.ms/hosts/GitHub/repositories/OpenKinect%2Flibfreenect2/issues)
- libfreenect2 requires a USB 3.0 controller and does not support USB 2. Intel and NEC USB 3 host controllers are known to work, and ASMedia controllers are known not to. Protonect can fall back to OpenCL (`Protonect cl`) or CPU (`Protonect cpu`). The CPU depth processor "should always produce some output, although slow". | Source: [libfreenect2 README via issue search summary](https://issues.ecosyste.ms/hosts/GitHub/repositories/OpenKinect%2Flibfreenect2/issues); [fork README](https://github.com/katmtz/libfreenect2/blob/master/README.md)
- An older Homebrew recipe for libfreenect2 on OS X disabled OpenCL. It predates Apple Silicon. | Source: [OpenKinect group](https://groups.google.com/g/openkinect/c/yq01TpMfTbA)
- Kinect4Metal (RESMP-DEV) is a libfreenect2-derived macOS driver for Apple Silicon:
  - Depth decoding uses Metal compute shaders and RGB JPEG decoding uses VideoToolbox.
  - It builds a universal binary and needs macOS 11+, Xcode 13+ and USB 3.0.
  - Its self-reported benchmarks are about 30 fps on Metal, 15 to 20 fps on the legacy OpenCL path and 8 to 15 fps on CPU.
  - It exposes C++ and Swift APIs, with no Python bindings, under the MIT license.
  - Its README notes macOS Privacy & Security USB prompts and the USB device entitlement needed by signed apps.
  - The repo showed 1 star and 0 forks when fetched.

  | Source: [Kinect4Metal](https://github.com/RESMP-DEV/kinect4metal)

- FreenectTD uses libfreenect2 for v2 on Apple Silicon and outputs a point cloud and IR for v2. It is labeled experimental. | Source: [FreenectTD](https://github.com/stosumarte/FreenectTD); [HKU guide](https://bookstack.hku.nl/books/3d-depth-cameras-motion-tracking/page/macos-kinect-touchdesigner-mac-m1)
- A user on libfreenect2 issue #1170 hit "No data visible on macOS libfreenect2 (but at first it worked)". The issue is closed. | Source: [ecosyste.ms issue index](https://issues.ecosyste.ms/hosts/GitHub/repositories/OpenKinect%2Flibfreenect2/issues)

### Inferences

- Status on M1 / macOS 12: **claimed** through forks, with no confirmed upstream support. Apple deprecated OpenCL, but it still runs on M1 under macOS 12, so `Protonect cl` is plausible. CPU decoding at about 8 fps (Kinect4Metal's figure for M1) is too slow for live fusion but workable for capture-then-process.
- Apple Silicon Macs use Apple's own USB/Thunderbolt controllers, not Intel, NEC or ASMedia, so libfreenect2's controller compatibility list does not cover them. That plus isochronous transfer behaviour through libusb on macOS is the likely root of the flaky reports.
- A v2 also needs the official Microsoft "Kinect Adapter for Windows" (power brick plus USB 3 breakout). Generic third-party adapters exist, but this pass found no source rating them.
- Python bindings (pylibfreenect2) target old libfreenect2 and old Python. They should not be relied on for Python 3.12. MONOCLE would need its own pybind11 or ctypes shim, or a subprocess that streams frames.

### Gaps

- The pylibfreenect2 maintenance status and Python 3.12 compatibility were not verified in this pass.
- Kinect4Metal's legitimacy and maturity are unverified: 800 commits but 1 star. Treat its benchmarks as unverified claims.
- Spec figures from background knowledge, not sourced here: v2 depth is 512x424 time-of-flight at 30 fps, range about 0.5 to 4.5 m, and colour is 1920x1080.

## Azure Kinect and the Orbbec Femto line

### Takeaway

Microsoft ended Azure Kinect DK production in August 2023, with sales through October 2023. The Azure Kinect Sensor SDK never supported macOS. The official successor is the Orbbec Femto Bolt, which uses the same depth module, alongside the Femto Mega and Mega I. Orbbec's K4A wrapper is Windows and Linux only, but the Femto devices are on the Orbbec SDK v2 device list, and v2 ships macOS arm64 wheels. On a Mac, drive a Femto through pyorbbecsdk, not K4A. An original Azure Kinect DK has no macOS path at all.

### Cited Findings

- Microsoft announced the end of Azure Kinect DK production in August 2023, with sales ending in October 2023. Technology transferred to partners, with Orbbec's Femto Bolt as the replacement. | Source: [Microsoft Tech Community](https://techcommunity.microsoft.com/t5/mixed-reality-blog/microsoft-s-azure-kinect-developer-kit-technology-transfers-to/ba-p/3899122); [Wikipedia](https://en.wikipedia.org/wiki/Azure_Kinect); [WinBuzzer](https://winbuzzer.com/2023/08/18/microsoft-and-orbbec-introduce-femto-bolt-to-replace-azure-kinect-developer-kit-xcxwbn/)
- Orbbec says Femto cameras "utilize the same depth camera module as the Azure Kinect Developer Kit". Its K4A wrapper lets Azure Kinect software run on Orbbec cameras. | Source: [search summary of Microsoft/Orbbec coverage](https://jetsonhacks.com/2024/07/07/orbbec-femto-bolt-a-microsoft-azure-kinect-replacement/amp/)
- OrbbecSDK-K4A-Wrapper is a fork of the Azure Kinect Sensor SDK, reimplemented on Orbbec SDK (the v2-main branch is based on SDK v2):
  - Devices: Femto Bolt (firmware 1.1.2+), Femto Mega (1.3.0+) and Femto Mega I (2.0.4+).
  - Platforms: Windows 10+, Linux x64 (Ubuntu 18.04, 20.04, 22.04) and Jetson arm64. macOS is not listed.
  - It does not support the original K4A device and does not mention Python bindings.

  | Source: [OrbbecSDK-K4A-Wrapper](https://github.com/orbbec/OrbbecSDK-K4A-Wrapper)

- The OrbbecSDK_v2 device table includes Femto Bolt, Femto Mega and Femto Mega I. | Source: [OrbbecSDK_v2](https://github.com/orbbec/OrbbecSDK_v2)

### Inferences

- An original Azure Kinect DK on Mac is **unsupported**: no SDK and no community driver found. On Windows and Linux x64 the archived Microsoft SDK still works with `pyk4a`, but this pass did not verify that against Python 3.12.
- A Femto Bolt on Mac through pyorbbecsdk is **claimed** by the vendor's general macOS support, but there is no Femto-specific macOS test report.

### Gaps

- No source confirms Femto Bolt streaming on macOS specifically, or on macOS 12.
- Femto Bolt specs (1 MP ToF with NFOV and WFOV modes like Azure Kinect) were not fetched.

## Orbbec: OpenNI2, SDK v1 vs v2, pyorbbecsdk, Mac model support

### Takeaway

Orbbec SDK v2 (OrbbecSDK_v2, Python package `pyorbbecsdk2`) is the current line, and it publishes macOS wheels. The latest, 2.1.3 from October 30, 2026, includes a `macosx_11_0_universal2` wheel for CPython 3.12, which installs on M1 under macOS 12.7.4. Orbbec only claims macOS testing on an M2 with macOS 13.2. v2 supports UVC-protocol devices: Astra 2, Gemini 2 / 2 L / 330 / 335 / 336, and Femto Bolt / Mega / Mega I. Classic Astra, Astra Pro and Astra Mini on OpenNI-protocol firmware (1.x) are not supported by v2. They need the legacy OpenNI2 SDK or SDK v1, which is a much weaker path on Apple Silicon. Orbbec is converting some OpenNI devices to UVC firmware.

### Cited Findings

- `pyorbbecsdk2` 2.1.3 was released on Oct 30, 2026:
  - Every CPython from 3.8 to 3.14 gets Windows x86-64, manylinux_2_27 x86_64 and manylinux_2_27 aarch64 wheels.
  - The CPython 3.12 macOS wheel is `macosx_11_0_universal2`.
  - CPython 3.14's macOS wheel is `macosx_26_0_arm64`.

  | Source: [PyPI pyorbbecsdk2](https://pypi.org/project/pyorbbecsdk2/)

- The OrbbecSDK_v2 README lists macOS as "tested on M2 chip, OS version 13.2". Other listed platforms are Windows 10+ (x86/x64), Ubuntu 20.04, 22.04 and 24.04 x64, Linux ARM64 (Jetson) and Android 13. | Source: [OrbbecSDK_v2](https://github.com/orbbec/OrbbecSDK_v2)
- OrbbecSDK_v2 device table (minimum / recommended firmware):

  | Device       | Minimum | Recommended |
  | ------------ | ------- | ----------- |
  | Astra 2      | 2.8.20  | 2.8.20      |
  | Gemini 2     | 1.4.92  | 1.4.98      |
  | Gemini 2 L   | 1.4.53  | 1.5.2       |
  | Gemini 330   | 1.2.20  | 1.8.10      |
  | Gemini 335   | 1.2.20  | 1.8.10      |
  | Gemini 336   | 1.2.20  | 1.8.10      |
  | Femto Bolt   | 1.1.2   | 1.1.3       |
  | Femto Mega   | 1.3.0   | 1.3.1       |
  | Femto Mega I | 2.0.4   | 2.0.5       |

  | Source: [OrbbecSDK_v2](https://github.com/orbbec/OrbbecSDK_v2)

- OpenNI-protocol devices are not supported by SDK v2. From SDK v2.5.5 (October 2025), Orbbec began moving OpenNI-protocol devices to UVC firmware. Astra Mini Pro and Astra Mini S Pro are already done. Gemini E, UW and EW, and DaBai Max, Max Pro and DW/DCW are planned. Firmware major version 2 means UVC and needs SDK v2. Major version 1 means OpenNI and needs the OpenNI SDK or SDK v1. | Source: [OrbbecSDK_v2](https://github.com/orbbec/OrbbecSDK_v2)
- The pyorbbecsdk docs say the v2 Python wrapper "no longer supports Orbbec's traditional OpenNI protocol devices". A docs mirror lists macOS 13.2+ on Apple Silicon (M1 and later) as supported. | Source: [pyorbbecsdk docs](https://orbbec.github.io/pyorbbecsdk/source/1_overview/Introduction.html); [docs mirror](https://gongye2.github.io/improve_pyorbbecsdk_readme/source/1_overview/Introduction.html)
- The PyPI description lists Windows, Linux and Arm64 Ubuntu as supported and omits macOS, even though macOS wheels are published. This is a documentation inconsistency. | Source: [PyPI pyorbbecsdk2 2.0.18](https://pypi.org/project/pyorbbecsdk2/2.0.18/)
- The OrbbecSDK_v2 README has no macOS-specific notes on sudo or metadata. Its sudo and metadata guidance covers Linux udev rules and Windows metadata registration only. | Source: [OrbbecSDK_v2](https://github.com/orbbec/OrbbecSDK_v2)
- v2.6.2 is cited as the first version with LiDAR support, meaning Orbbec's own LiDAR products. | Source: [OrbbecSDK_v2](https://github.com/orbbec/OrbbecSDK_v2)

### Inferences

- On the M1/macOS 12.7.4 target, `pip install pyorbbecsdk2` for Python 3.12 should resolve, because the wheel floor is macOS 11.0. Orbbec only claims testing on 13.2, so the status is **installable but unverified** on 12.
- On macOS the SDK probably needs elevated USB access or runs into the kernel UVC driver claiming the device. Orbbec documents no macOS workaround, so this is a risk to test early.
- Which Orbbec models can be targeted on Mac:
  - Astra 2, Gemini 2 / 330 / 335 / 336 and Femto Bolt / Mega: yes, through SDK v2 (vendor-claimed).
  - Classic Astra, Astra S and Astra Pro on OpenNI firmware: only through OpenNI2. Orbbec's OpenNI2 macOS builds are old x86_64 builds. This pass found no arm64 OpenNI2 build, so treat it as likely broken on Apple Silicon without Rosetta and a self-built OpenNI2.
- The Gemini 335/336 is active stereo with an IR projector, like RealSense D4xx. It suits object scanning at short range better than ToF Femto devices, which have multipath and edge artifacts on small objects.

### Gaps

- The pyorbbecsdk "Support Platforms" and "Install" pages returned 404 when fetched, so the exact macOS install steps (sudo, permissions) are unconfirmed.
- No report found of Orbbec on macOS 12 specifically, or on M1 rather than M2.

## Intel RealSense (D405 / D435 / D455): librealsense and pyrealsense2 on macOS arm64

### Takeaway

Intel does not publish macOS wheels for `pyrealsense2`. The community `pyrealsense2-macosx` 2.56.5 wheels need macOS 15+, so they will not install on macOS 12.7.4. Homebrew librealsense 2.59.2 has arm64 bottles only for Sequoia and newer, with no Monterey bottle. conda-forge ships osx-arm64 builds (2.57.7, Python 3.10 to 3.14), but their macOS floor was not confirmed. On macOS 12, RealSense means building from source. RealSense on macOS is historically fragile: it needs `sudo` for USB access and has frame drops. It remains first-class on Windows and Linux.

### Cited Findings

- `pyrealsense2-macosx` (by cansik) 2.56.5, released Feb 16, 2026, ships eight wheels. All are macOS 15.0+ ARM64, for CPython 3.9 to 3.14 including free-threaded builds. The page lists no USB, sudo or limitation notes. | Source: [PyPI pyrealsense2-macosx](https://pypi.org/project/pyrealsense2-macosx/)
- Its README suggests installing it alongside the official package using a platform marker, so Windows and Linux still get Intel's build. | Source: [cansik/pyrealsense2-macosx](https://www.github.com/cansik/pyrealsense2-macosx)
- An older option, `pyrealsense2-mac` (yugasun), has a 2.54.1 wheel for Python 3.10 tagged macosx_13 universal2. | Source: [yugasun/pyrealsense2-mac](https://github.com/yugasun/pyrealsense2-mac)
- conda-forge has osx-arm64 builds of pyrealsense2 2.57.7 for Python 3.10 to 3.14. | Source: [conda-forge files](https://anaconda.org/channels/conda-forge/packages/pyrealsense2/files)
- Homebrew `librealsense` is at 2.59.2. Its arm64 bottles cover only Golden Gate, Tahoe and Sequoia, with no Monterey. Runtime dependencies are glfw and libusb. | Source: [Homebrew librealsense](https://formulae.brew.sh/formula/librealsense)
- A cansik gist documents building librealsense and pyrealsense2 on Apple Silicon by hand. | Source: [cansik gist](https://gist.github.com/cansik/e403925353bb72c38892b06d4aa8a52c)

### Inferences

- On M1 with macOS 12.7.4, the status is **broken for prebuilt pip wheels** and **possible from source**: brew's build-from-source path, or cmake with `-DBUILD_PYTHON_BINDINGS=ON -DFORCE_RSUSB_BACKEND=ON`. On macOS 15+ it is pip-installable from community wheels.
- The packaging guidance for MONOCLE is a platform-marker dependency: `pyrealsense2; sys_platform != "darwin"` plus `pyrealsense2-macosx; sys_platform == "darwin"`. It only helps once the Mac floor is macOS 15.
- Model fit for object scanning: the D405 is the close-range model (about 7 cm to 50 cm), best for small objects. The D435 and D455 are better at room and body scale. These ranges are background knowledge and were not sourced in this pass.

### Gaps

- The minimum macOS version of the conda-forge osx-arm64 build was not checked.
- Intel's current maintenance status of RealSense (the 2025 spin-out) and its official macOS stance were not checked.

## iPhone/iPad LiDAR and TrueDepth, and stereo (OAK-D)

### Takeaway

Two paths need no host driver work on macOS 12: Record3D and OAK-D. Record3D is an iOS app with a pip-installable, cross-platform Python library that streams RGB-D over USB, with confidence maps and camera pose. That means posed frames, so ARKit supplies the tracking. OAK-D / DepthAI 3.13.0 ships official macOS 11.0+ arm64 wheels for CPython 3.9 to 3.15. Both work on M1 under macOS 12 per their packaging.

### Cited Findings

- The Record3D Python library (`record3d` on PyPI, LGPL-2.1) receives RGBD streams from iOS devices with TrueDepth and/or LiDAR over a USB cable once "USB Streaming mode" is enabled in the app.
  - It supports macOS, Linux and Windows.
  - It needs CMake 3.13+ to build, iTunes on macOS and Windows, and libusbmuxd on Linux.
  - Confidence-map streaming and camera position streaming were added in 2022, with breaking changes.

  | Source: [marek-simonik/record3d](https://github.com/marek-simonik/record3d); [PyPI record3d](https://pypi.org/project/record3d/)

- The repo's issues include reports of occasional USB streaming lag and a question about depth appearing capped at about 1 m over USB. | Source: [record3d issues index](https://issues.ecosyste.ms/hosts/GitHub/repositories/marek-simonik%2Frecord3d/issues)
- A third-party project, `apple-lidar-stream`, combines Record3D with Open3D to visualize point clouds live. | Source: [kentaroy47/apple-lidar-stream](https://www.github.com/kentaroy47/apple-lidar-stream)
- `depthai` 3.13.0, released Dec 3, 2026, has macOS 11.0+ ARM64 and macOS 11.0+ x86-64 wheels for CPython 3.9 to 3.15, including a free-threaded 3.15 build. | Source: [PyPI depthai](https://pypi.org/project/depthai/)
- Early M1 users had no prebuilt wheels and built depthai from source or used Rosetta. That is now superseded by the official arm64 wheels. | Source: [Luxonis forum](https://discuss.luxonis.com/d/69-running-depthai-on-apple-m1-based-macs/13)

### Inferences

- Record3D on Mac: **confirmed** by the vendor. The iOS app is a paid upgrade for USB streaming, which is background knowledge and unconfirmed in this pass. iPhone LiDAR depth is low resolution (about 256x192), so it is a natural input for Prompt Depth Anything (see the reconstruction section).
- The macOS "iTunes" requirement means Apple's usbmuxd. That is built into macOS (Finder handles device sync since 10.15), so nothing extra is needed on the Mac. Windows needs iTunes or Apple Devices installed.
- OAK-D on Mac: **confirmed** by the vendor wheel, including the M1/macOS 12 floor. DepthAI computes stereo depth on the device, so the Mac GPU does not matter.
- Apple's own options: on the iPhone, ARKit's `sceneDepth` and AVFoundation depth give LiDAR depth. On the Mac there is no first-party API for receiving iPhone depth. Continuity Camera supplies only RGB. Background knowledge, not sourced here.

### Gaps

- Not verified in this pass: the Record3D per-frame API. The demo is believed to expose `session.get_rgb_frame()`, `get_depth_frame()`, `get_confidence_frame()`, `get_intrinsic_mat()` and `get_camera_pose()`, but this should be confirmed in `demo-main.py`. Also not verified: the depth resolution and whether Wi-Fi streaming (the app's WebRTC mode) is reachable from Python.

## OpenCV VideoCapture with the OpenNI2 backend

### Takeaway

The prebuilt `opencv-python` and `opencv-contrib-python` pip wheels are not built with OpenNI2. `cv2.CAP_OPENNI2` exists as a constant but will not open a device. Using it requires a custom OpenCV build with `WITH_OPENNI2=ON` plus a working OpenNI2 runtime, and that runtime has no maintained arm64 macOS build. This path is not viable for MONOCLE.

### Cited Findings

- OpenCV forum: pip-installed OpenCV "won't have kinect support", because prebuilt libs lack it. Check with `cv2.getBuildInformation()` under Video I/O, and rebuild with `-D WITH_OPENNI2=ON`. | Source: [OpenCV forum](https://forum.opencv.org/t/cv2-videocapture-cv2-cap-openni2-support-kinectv2/5611)
- Even with OpenNI2 compiled in, users report "Couldn't start IR stream" failures. | Source: [OpenCV forum: Is OpenNI2 still supported?](https://forum.opencv.org/t/is-openni2-still-supported/233)
- opencv-python supports custom local builds when a dependency is not enabled in the prebuilt wheels. | Source: [opencv-python README mirror](https://github.com/ic/opencv-python)

### Inferences

- Skip OpenNI2 entirely. Its device coverage (old Astra, PrimeSense Carmine, Kinect v1 via a freenect bridge) is better served by libfreenect for Kinect v1 and Orbbec SDK v2 for new Orbbec devices.

### Gaps

- No official opencv-python statement on OpenNI2 was found. The evidence is forum answers from OpenCV maintainers or regulars.

## RGB-D reconstruction approach

### Takeaway

Use Open3D's tensor pipeline: `o3d.t.geometry.VoxelBlockGrid` for TSDF integration, plus tensor RGB-D odometry and ICP for tracking, all on CPU. On macOS, Open3D has no GPU compute backend for tensors. Devices are CPU, CUDA (NVIDIA only) and the experimental SYCL backend from 0.19, which is tested only on Linux with Intel GPUs. Metal is used only for rendering. KinectFusion-style frame-to-model tracking plus TSDF is still the right core for object scans. Where the sensor gives poses (Record3D/ARKit), skip odometry and integrate directly. Prompt Depth Anything is the most relevant learned step: it uses low-resolution sensor depth as a prompt to produce high-resolution metric depth.

### Cited Findings

- Open3D 0.19 introduced an experimental SYCL backend for cross-platform GPU support. It is tested on Linux with Intel integrated and discrete GPUs, and supports a single GPU (`SYCL:0`) plus CPU. | Source: [Open3D SYCL docs](https://www.open3d.org/docs/latest/sycl.html); [Phoronix](https://phoronix.com/news/intel-open3d-0.19-released)
- The SYCL docs' support matrix has CPU, CUDA and SYCL columns. There is no Metal compute backend. | Source: [Open3D SYCL docs](https://www.open3d.org/docs/release/sycl.html); [CPU/CUDA/SYCL hashmap docs](https://www.open3d.org/docs/latest/nns_hashmap_cpu_cuda_sycl.html)
- `VoxelBlockGrid` exposes `.cpu()`, `.cuda(device_id)` and `.to(device)`. SYCL integration kernels exist in the C++ tree. | Source: [VoxelBlockGrid Python API](https://www.open3d.org/docs/latest/python_api/open3d.t.geometry.VoxelBlockGrid.html); [SYCL kernel source](https://www.open3d.org/docs/latest/cpp_api/_voxel_block_grid_s_y_c_l_8cpp.html)
- Open3D uses Metal for rendering on macOS. A Gaussian splat design note lists a `GaussianSplatMetalBackend` for macOS Metal compute, which is visualization only. | Source: [Open3D Gaussian splat design note](https://www.open3d.org/docs/latest/cpp_api/md__root__open3_d_cpp_open3d_visualization_rendering_gaussian_splat__gaussian_splat_design.html)
- Prompt Depth Anything (Lin et al., CVPR 2025):
  - It uses a low-cost LiDAR, like an iPhone's, as a prompt to Depth Anything, fusing it at multiple scales in the DPT decoder.
  - It outputs metric depth at up to 4K.
  - It reports state of the art on ARKitScenes and ScanNet++, with gains for 3D reconstruction.
  - Training uses simulated LiDAR on synthetic data plus pseudo-ground truth on real data.
  - The extended "PromptDepthAnything++" adds pattern-agnostic prompting.
  - Code is at github.com/DepthAnything/PromptDA.

  | Source: [CVPR 2025 open access](https://openaccess.thecvf.com/content/CVPR2025/html/Lin_Prompting_Depth_Anything_for_4K_Resolution_Accurate_Metric_Depth_Estimation_CVPR_2025_paper.html); [arXiv 2412.14015](https://arxiv.org/abs/2412.14015v1); [arXiv v3 (PromptDA++)](https://arxiv.org/html/2412.14015v3)

### Inferences

- **Open3D GPU on M1: confirmed none** for tensor compute. Fusion runs on CPU. On an M1, CPU `VoxelBlockGrid` integration at 640x480 with a voxel size of about 3 to 5 mm should support near-real-time preview at reduced frame rates. Capture-then-fuse is safer: record frames, then run the offline pipeline. These are performance expectations, not measured.
- Recommended pipeline:
  1. Capture RGB-D plus intrinsics from the SDK. Align depth to colour with the SDK's own registration (Orbbec `AlignFilter`, RealSense `rs.align`, libfreenect registered depth mode, or Record3D, which is already aligned).
  2. Filter depth: bilateral or temporal filtering, plus confidence masking (Record3D confidence, ToF amplitude).
  3. Track. If posed (Record3D/ARKit), use the poses directly with an optional ICP refinement. If unposed, use frame-to-model tensor odometry (`o3d.t.pipelines.odometry.rgbd_odometry_multi_scale`, hybrid loss) against a raycast of the TSDF, which is the KinectFusion style.
  4. Integrate into a `VoxelBlockGrid`, then extract the mesh with marching cubes and the point cloud.
  5. Optionally, for longer scans, run Open3D's offline reconstruction system: fragments, then global registration, pose-graph optimization, and integration. That is the loop-closure behaviour BundleFusion and ElasticFusion were built for.
- ElasticFusion and BundleFusion are CUDA-bound research code and do not port to macOS. Use them as design references only. Their own repos were not checked in this pass.
- Learned improvements that fit MONOCLE without a GPU-only dependency:
  - Prompt Depth Anything, with sensor depth as the prompt. Best for iPhone LiDAR and noisy ToF.
  - Fusing monocular relative depth with sensor metric depth through a per-frame scale and shift least-squares fit on valid sensor pixels. This reuses the existing monocular models to fill holes.

  Both run as preprocessing before TSDF. On M1 they would run through PyTorch MPS or ONNX/CoreML. The memory notes say onnxruntime has a minos-14 problem on macOS 12, so check runtime availability.

### Gaps

- Not fetched: Open3D's minimum macOS version for current arm64 wheels. MONOCLE already ships Open3D, so this is likely known locally.
- No benchmark found for CPU `VoxelBlockGrid` throughput on M1.
- Not checked in this pass: PromptDA model sizes and licenses, and whether it runs under MPS.

## Recommendation and driver-abstraction design

### Takeaway

Support order, weighted toward M1 on macOS 12 working on day one while still covering Windows and Linux:

1. **Orbbec SDK v2 (`pyorbbecsdk2`)**. Its Python 3.12 wheels cover all of MONOCLE's targets (macOS universal2 11.0+, Windows x64, Linux x64 and aarch64). It covers new hardware: Gemini 335/336, Astra 2, and Femto Bolt as the Azure Kinect replacement.
2. **Record3D (iPhone/iPad LiDAR)**. Pip-installable, cross-platform, gives posed RGB-D, and needs no special USB driver on Mac.
3. **Kinect v1 through libfreenect**. Brew arm64 Monterey bottle and Linux bottles, cheap used hardware. Needs a thin ctypes binding.
4. **OAK-D through depthai**, as an easy add since official macOS 11+ arm64 wheels exist.
5. **RealSense**. Windows and Linux first. On Mac, only from macOS 15 with community wheels, or a source build.
6. **Kinect v2**. Windows (MS SDK) and Linux (libfreenect2) only, with Mac marked experimental.
7. **Azure Kinect DK**. Windows and Linux only, through pyk4a.

Skip OpenNI2 and OpenCV `CAP_OPENNI2`.

### Cited Findings

- Packaging facts behind the order: pyorbbecsdk2 wheels for Python 3.12 include macOS 11.0 universal2, win_amd64 and manylinux aarch64/x86_64. | Source: [PyPI pyorbbecsdk2](https://pypi.org/project/pyorbbecsdk2/)
- depthai has macOS 11.0+ arm64 wheels. | Source: [PyPI depthai](https://pypi.org/project/depthai/)
- Record3D supports macOS, Linux and Windows. | Source: [record3d](https://github.com/marek-simonik/record3d)
- libfreenect has a Monterey arm64 bottle. | Source: [Homebrew libfreenect](https://formulae.brew.sh/formula/libfreenect)
- pyrealsense2-macosx needs macOS 15+. | Source: [PyPI](https://pypi.org/project/pyrealsense2-macosx/)
- librealsense has no Monterey bottle. | Source: [Homebrew librealsense](https://formulae.brew.sh/formula/librealsense)
- libfreenect2 has an unanswered M1 issue. | Source: [issues index](https://issues.ecosyste.ms/hosts/GitHub/repositories/OpenKinect%2Flibfreenect2/issues)
- The K4A wrapper has no macOS support. | Source: [OrbbecSDK-K4A-Wrapper](https://github.com/orbbec/OrbbecSDK-K4A-Wrapper)

### Inferences

Proposed driver abstraction, in the Python sidecar and split into small modules to match the repo's rules:

- `depth/frame.py` holds the data types only:
  - `Intrinsics(width, height, fx, fy, cx, cy, distortion: Optional[array], model: str)`
  - `RGBDFrame(color: HxWx3 uint8, depth: HxW float32 metres (or uint16 + depth_scale), intrinsics_color, intrinsics_depth, T_depth_to_color: 4x4, aligned: bool, timestamp_ns: int, pose: Optional[4x4 world_from_camera], confidence: Optional[HxW], device_id, sensor_kind)`

  Always normalize depth to metres in float32 at the boundary. Each SDK uses its own unit: Kinect v1 raw 11-bit disparity, Orbbec and RealSense uint16 with a depth scale, Record3D float metres.

- `depth/source.py` defines a `DepthSource` protocol:
  - `enumerate() -> list[DeviceInfo]` (classmethod)
  - `open(config)`, `start()`, `read(timeout) -> RGBDFrame | None`, `stop()`, `close()`
  - `capabilities` (resolutions, has_pose, has_ir, has_imu, supports_hw_align)
- `depth/adapters/` has one file per backend: `orbbec.py`, `record3d.py`, `freenect.py`, `realsense.py`, `depthai.py`, `freenect2.py`, `k4a.py`, and `webcam_mono.py`. The existing monocular path becomes just another source, so the reconstruction code has a single input type.
  - Each adapter imports its SDK lazily and reports "unavailable: reason" instead of crashing when the wheel or native lib is missing. That matters given the per-platform wheel gaps above.
  - `registry.py` builds the list of available backends at runtime.
- Alignment policy: prefer hardware or SDK registration (depth aligned to colour). Fall back to software reprojection using `T_depth_to_color` and both intrinsics, in a shared `depth/align.py`.
- Run SDK reads in a capture process. Native SDK crashes, including the libusb faults common on macOS, then cannot take down the Electron app's main Python worker. Hand frames over shared memory or a ring buffer.
- Test with a `RecordedSource` that replays saved frame sequences (npz or a TUM/Redwood-style folder). That lets the fusion pipeline be tested in CI with no hardware. The same format doubles as the capture-then-fuse storage.
- Packaging: platform markers in requirements, and optional extras per backend, e.g. `monocle[orbbec]`.

### Gaps

- No hands-on confirmation for any device on M1 with macOS 12.7.4. The first engineering step should be a smoke test on the actual machine: pyorbbecsdk2 enumerate and stream, Record3D stream, and a libfreenect sync grab.
- Device pricing and availability in late 2026 (used Kinects, Gemini 335 and Femto Bolt list prices) was not researched.
