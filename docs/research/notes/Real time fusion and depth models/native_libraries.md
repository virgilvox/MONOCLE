# Native libraries MONOCLE could adopt for tracking, fusion, registration, meshing and texturing

Scope: open-source native libraries (C++, Rust, Python bindings) that could replace MONOCLE's hand-written ORB tracking, essential matrices, bundle adjustment, pose graphs, TSDF wrapper, silhouette carving and mesh cleanup. Checked 2026-12-11.

How the evidence was gathered:

- **PyPI wheel data.** Wheel tags and dates come from the PyPI JSON API (`https://pypi.org/pypi/<name>/json`). "cp312 mac min" is the lowest macOS in the platform tag of any CPython 3.12 (or abi3 or pure) arm64 or universal2 wheel of the latest release.
- **Repository data.** Repo activity, licenses and release assets come from the GitHub REST API.
- **Load floor ("minos").** The platform tag alone can be wrong. For each candidate wheel I also downloaded the cp312 macOS arm64 wheel, unpacked it, and ran `otool -arch arm64 -l` on every bundled .so and .dylib. The highest `LC_BUILD_VERSION minos` found is reported as "max minos". This is the real load floor: a dylib built for macOS 14 will not dlopen on macOS 12, whatever the wheel tag says.
- **What minos cannot catch.** A library can have a low minos and still reference a symbol that is missing on macOS 12. The opencv 4.11 DeskView case recorded in `sidecar/pyproject.toml` was like this. Treat minos 11 as necessary, not sufficient.
- **Local benchmarks.** These were run on the owner's machine: Apple M1, macOS 12.7.4, the repo's sidecar venv (Open3D 0.19.0, opencv-contrib-python 4.10.0.84), `OMP_NUM_THREADS=8`. The frames are synthetic 640x480 RGB-D images ray cast from a box, a sphere and a cube, so no real sensor noise. They are labelled "Local measurement" below. Treat them as order-of-magnitude figures, not tuned benchmarks.

## Real-time RGB-D tracking and fusion (Open3D tensor, OpenCV kinfu, InfiniTAM, ElasticFusion, BundleFusion, BAD SLAM, nvblox, voxblox, vdbfusion, Kimera, RTAB-Map): which run in real time on an M1 without CUDA?

### Takeaway

No library ships prebuilt and runs a full KinectFusion loop (tracking, fusion, raycast) at 30 fps on an M1 without CUDA. The two obvious candidates fail on macOS arm64:

- **Open3D tensor odometry and `t.pipelines.slam` error out.** Bilateral filtering and RGB to gray conversion exist only through Intel IPP, CUDA NPP or SYCL. Still true on Open3D main and in 0.20.
- **OpenCV kinfu, large_kinfu and colored_kinfu are compiled out** of the PyPI wheels as patented code.

Recommendation: keep Open3D, but only its pieces that work on Apple Silicon:

- `VoxelBlockGrid` or legacy `ScalableTSDFVolume` for fusion (measured 23 ms and 47 ms per 640x480 frame on M1).
- Tracking from `cv2.rgbd.RgbdICPOdometry` (42 ms per frame on M1), or point-cloud ICP from the registration section.
- `cv2.bilateralFilter` for depth smoothing (under 2 ms).

That gives roughly 10 to 15 Hz at 640x480 and more at half resolution. RTAB-Map (BSD-3) is the one maintained, CUDA-free RGB-D SLAM with loop closure. Its current macOS builds target macOS 15+ and it has no Python wheel, so it would be a compiled helper binary. Do not adopt the CUDA-only or non-commercial systems: ElasticFusion, BundleFusion, InfiniTAM, BAD SLAM, nvblox and MASt3R-SLAM.

### Cited Findings

**Open3D tensor pipelines**

- Open3D latest is 0.20.0 (GitHub release 2026-09-16, PyPI 2026-09-16), MIT license, repo active (last commit 2026-11-14). [GitHub release](https://github.com/isl-org/Open3D/releases/tag/v0.20.0); [PyPI](https://pypi.org/project/open3d/)
- The 0.20 release changes platforms and backends:
  - macOS x86_64 is dropped ("macOS distributions are arm64-only").
  - OpenMP is replaced by TBB.
  - SYCL (Intel GPU) gains VoxelBlockGrid TSDF, odometry and ICP.
  - The only Metal mention is for Gaussian splat rendering. There is no Metal compute backend.
  - [Open3D v0.20.0 release notes](https://github.com/isl-org/Open3D/releases/tag/v0.20.0)
- On current Open3D main, `Image::FilterBilateral` dispatches only to CUDA NPP, SYCL, or IPP on CPU. Any other case raises "FilterBilateral with data type {} on device {} is not implemented!". There is no plain CPU fallback. [Open3D Image.cpp on main](https://github.com/isl-org/Open3D/blob/main/cpp/open3d/t/geometry/Image.cpp)
- The 0.20.0 release notes do not mention FilterBilateral or IPP on ARM. [Open3D v0.20.0 release notes](https://github.com/isl-org/Open3D/releases/tag/v0.20.0)
- Local measurement, Open3D 0.19.0 on an M1 with macOS 12.7.4. Each failure is raised from Image.cpp:
  - `t.geometry.Image.filter_bilateral` on float32 CPU fails: "not implemented".
  - `t.pipelines.odometry.rgbd_odometry_multi_scale` fails for PointToPlane (FilterBilateral) and for Hybrid ("RGBToGray with data type UInt8 on device CPU:0 is not implemented").
  - `t.pipelines.slam.Model.track_frame_to_model` fails (FilterBilateral).
- Local measurement, same M1, 640x480 synthetic frames:
  - `t.geometry.VoxelBlockGrid` integrate (8 mm voxels, color): median 22.6 ms per frame.
  - `VoxelBlockGrid.ray_cast` (depth and color): median 300 ms.
  - Mesh extraction: 100 ms for 278k triangles.
  - Legacy `ScalableTSDFVolume` integrate (8 mm, RGB8): median 46.6 ms.
- Open3D wheels (PyPI file lists):
  - 0.19.0: tag `macosx_10_15_universal2`, max minos 11.0.
  - 0.20.0: tag `macosx_11_0_arm64`, max minos 11.0, plus win_amd64, manylinux x86_64 and aarch64.
  - [PyPI open3d](https://pypi.org/project/open3d/#files)
  - The repo still pins below 0.20: "Open3D 0.20.0's ScalableTSDFVolume fuses nothing on macOS 12". [sidecar/pyproject.toml in this repo](../../../../sidecar/pyproject.toml)
- `open3d-cpu` 0.20.0 ships only Linux x86_64 cp312 wheels on PyPI. The release notes say the 3.11 to 3.14 CPU wheels were held back by PyPI storage limits. [PyPI open3d-cpu](https://pypi.org/project/open3d-cpu/); [Open3D v0.20.0 release notes](https://github.com/isl-org/Open3D/releases/tag/v0.20.0)

**OpenCV contrib rgbd**

- The kinfu family is guarded in source: `KinFu::create` throws "This algorithm is patented and is excluded in this configuration; Set OPENCV_ENABLE_NONFREE CMake option and rebuild the library". [opencv_contrib kinfu.cpp](https://github.com/opencv/opencv_contrib/blob/4.x/modules/rgbd/src/kinfu.cpp)
- Local measurement: in opencv-contrib-python 4.10.0.84 on M1, `cv2.kinfu.KinFu_create`, `cv2.large_kinfu.LargeKinfu_create` and `cv2.colored_kinfu.ColoredKinFu_create` all raise that error. The modules exist and `cv2.ocl.haveOpenCL()` returns True.
- Local measurement: `cv2.rgbd.RgbdICPOdometry` works in the same wheel at a median 42.4 ms per 640x480 pair, and `cv2.bilateralFilter` on a float32 640x480 depth map takes 1.84 ms.
- opencv-contrib-python wheel floors (PyPI):
  - Latest is 5.1.0.95 (2026-11-17), with cp312 macOS arm64 wheels only for `macosx_15_0`.
  - The newest release with a cp312 macOS arm64 wheel at or below macOS 12 is still 4.10.0.84 (2024-06-18), tag `macosx_11_0_arm64`, max minos 11.0.
  - [PyPI opencv-contrib-python](https://pypi.org/project/opencv-contrib-python/#history)

**Research and CUDA systems**

- InfiniTAM v3: last commit 2018-09-10, no releases. The license is a proprietary Oxford University Innovation licence ("The Software is and remains the property of Isis Innovation Limited"). The README lists CPU and CUDA backends. [GitHub victorprad/InfiniTAM](https://github.com/victorprad/InfiniTAM)
- ElasticFusion:
  - License: a custom Imperial College "Software License Agreement", a non-transferable licence rather than an OSI licence.
  - The README asks for "A very fast nVidia GPU (3.5TFLOPS+)" and is tested on Ubuntu 22.04 with CUDA 11.5.
  - Last commit 2025-08-03.
  - [GitHub mp3guy/ElasticFusion](https://github.com/mp3guy/ElasticFusion)
- BundleFusion: CC BY-NC-SA 4.0, needs NVIDIA CUDA 7.0, last commit 2018-05-02. [GitHub niessner/BundleFusion](https://github.com/niessner/BundleFusion)
- BAD SLAM: BSD-3-Clause. The README says "Supported platforms are Linux and Windows. The software requires an NVidia graphics card with CUDA compute capability 5.3 or later". Last commit 2022-05-11. [GitHub ETH3D/badslam](https://github.com/ETH3D/badslam)
- nvblox: Apache-2.0 (LICENSE.md), release v0.0.10 (2026-05-07), last commit 2026-10-23. The README describes it as "taking full advantage of CUDA and NVIDIA hardware" and does not mention macOS. [GitHub nvidia-isaac/nvblox](https://github.com/nvidia-isaac/nvblox)
- voxblox: BSD-3-Clause, "CPU-only" with "Tight ROS integration", last commit 2021-11-22. [GitHub ethz-asl/voxblox](https://github.com/ethz-asl/voxblox)
- vdbfusion: MIT, last PyPI release 0.1.6 (2022-03-23), no cp312 wheels on PyPI, last commit 2025-01-22. [PyPI vdbfusion](https://pypi.org/project/vdbfusion/); [GitHub PRBonn/vdbfusion](https://github.com/PRBonn/vdbfusion)
- Kimera: BSD-2-Clause, ROS-based, last commit 2021-01-30. Kimera-VIO's last commit was 2025-02-10. [GitHub MIT-SPARK/Kimera](https://github.com/MIT-SPARK/Kimera); [GitHub MIT-SPARK/Kimera-VIO](https://github.com/MIT-SPARK/Kimera-VIO)
- MASt3R-SLAM is CC BY-NC-SA 4.0. [MASt3R-SLAM LICENSE](https://github.com/rmurai0610/MASt3R-SLAM)

**RTAB-Map**

- License: BSD-style. Latest release 0.24.2 (2026-10-25), commits through 2026-12-07.
- The 0.24.2 desktop assets are macOS dmgs for "Sequoia" and "Tahoe" Apple Silicon only, plus win64 and win64 CUDA builds. None targets macOS 12.
- [GitHub introlab/rtabmap releases](https://github.com/introlab/rtabmap/releases)
- The rtabmap repository top level has no python package directory, and rtabmap is not on PyPI (the PyPI JSON API returns 404). [GitHub introlab/rtabmap](https://github.com/introlab/rtabmap); [PyPI rtabmap 404](https://pypi.org/pypi/rtabmap/json)

### Inferences

- On macOS arm64 the Open3D tensor tracking path is unusable as shipped. That matches why MONOCLE skipped it.
- Two ways to fix it. Neither has been tried:
  - Build Open3D from source with a small CPU FilterBilateral and RGBToGray fallback (a few dozen lines of C++). MONOCLE would then own a custom Open3D wheel for three OSes.
  - Call the lower-level `t.pipelines.odometry.compute_odometry_result_point_to_plane` on vertex and normal maps that were prefiltered with `cv2.bilateralFilter`.
- A Python loop of VBG integrate (23 ms) plus `RgbdICPOdometry` (42 ms) budgets about 65 ms per 640x480 frame on M1: about 15 Hz, before raycasting. At 320x240 both stages should scale down roughly with pixel count, which puts 30 Hz in reach. That half-resolution figure is extrapolated, not measured.
- VBG `ray_cast` at 300 ms on CPU is too slow for frame-to-model tracking at frame rate. Frame-to-frame tracking plus periodic frame-to-model correction is the realistic CPU design. My raycast call may not have been tuned.
- OpenCV kinfu could only be had through a custom OpenCV build with NONFREE on. That would also have to keep the macOS 11 deployment target and avoid the 4.11+ ffmpeg problem. It inherits the patent flag OpenCV attaches to it. Not recommended.
- OpenCL on macOS is deprecated by Apple (general knowledge, not re-verified in this run). Do not plan GPU fusion around it.
- RTAB-Map is the strongest "real SLAM with loop closure" option without CUDA. Adopting it means compiling it, plus OpenCV and its other dependencies, for macOS 12, Windows and Linux, and driving it as a helper process.

### Gaps

- No measured frame rate for RTAB-Map, InfiniTAM CPU or OpenCV kinfu (nonfree build) on M1 was found.
- I could not confirm whether RTAB-Map can be built for macOS 12; its published dmgs target 15+.
- Whether `compute_odometry_result_point_to_plane`, `create_vertex_map` and `create_normal_map` all run on the CPU device on macOS arm64 was not tested.
- InfiniTAM's full licence text was only read in its opening lines. The "non-commercial" reading should be confirmed against the full LICENSE.

## Point cloud registration: small_gicp, KISS-ICP, fast_gicp, TEASER++, probreg, Open3D (FGR, RANSAC, colored ICP), PCL. Speed comparisons.

### Takeaway

Keep Open3D's legacy registration (already bundled, works on M1) for pairwise ICP, colored ICP, FGR and RANSAC. Add KISS-ICP if you want a maintained odometry front end: its 1.3.0 wheels genuinely load on macOS 11+ and cover Windows, Linux x64 and Linux aarch64. small_gicp is the fastest maintained GICP and MIT licensed, but its macOS wheels need macOS 14 (1.0.0 has a misleading `macosx_11_0` tag). On macOS 12 it has to be built from source, which is easy since it is header-only. TEASER++ and probreg have no usable wheels. PCL has no maintained Python bindings.

### Cited Findings

**small_gicp, KISS-ICP, fast_gicp**

- small_gicp:
  - MIT, latest PyPI 1.0.1 (2026-06-13), commits through 2026-12-06.
  - Algorithms: ICP, point-to-plane ICP, GICP, VGICP. CPU only ("GPU-based implementations are not included").
  - Header-only C++17 with optional OpenMP and TBB.
  - [GitHub koide3/small_gicp](https://github.com/koide3/small_gicp)
- small_gicp speed (KITTI 00; the only CPU named is an AMD 5995WX). Single-thread `small_gicp::GICP` is "about 2.4x faster than `pcl::GICP`" and "about 1.9x faster than `fast_gicp::GICP`". Accuracy is on par with fast_gicp (APE 6.096 vs 6.118). [small_gicp BENCHMARK.md](https://github.com/koide3/small_gicp/blob/master/BENCHMARK.md)
- small_gicp wheels:
  - 1.0.1 cp312 macOS wheels are `macosx_14_0_arm64`, plus win_amd64 and manylinux x86_64 and aarch64. [PyPI small_gicp](https://pypi.org/project/small_gicp/#files)
  - 1.0.0 (2024-08-09) is tagged `macosx_11_0_arm64`, but local otool inspection shows its bundled `small_gicp.dylibs/libomp.dylib` has minos 14.0. It will not load on macOS 12 despite the tag. [PyPI small_gicp 1.0.0](https://pypi.org/project/small_gicp/1.0.0/#files)
- KISS-ICP:
  - MIT, latest 1.3.0 (2026-04-26).
  - cp312 wheels: `macosx_11_0_arm64` (max minos 11.0, locally verified), win_amd64, manylinux x86_64 and aarch64.
  - [PyPI kiss-icp](https://pypi.org/project/kiss-icp/#files); [GitHub PRBonn/kiss-icp](https://github.com/PRBonn/kiss-icp)
- KISS-ICP speed and design. The authors' blog says it runs faster than sensor frame rate, "roughly at 40 Hz", without naming hardware. It is a point-to-point ICP designed for LiDAR odometry. [Stachniss lab blog](https://medium.com/stachnisslab/kiss-icp-in-defense-of-point-to-point-icp-accurate-and-robust-3d-point-cloud-registration-bd8a21cae3d8); [arXiv 2209.15397](https://arxiv.org/abs/2209.15397)
- fast_gicp: BSD-3-Clause, no releases, last commit 2025-04-24. Not on PyPI (`pygicp` and `fast-gicp` both 404). [GitHub koide3/fast_gicp](https://github.com/koide3/fast_gicp)

**TEASER++, probreg, PCL**

- TEASER++:
  - MIT, C++ with Python and MATLAB bindings, last commit 2025-12-09. Last tagged release is v2.0 (2020-08-12).
  - Not on PyPI (`teaserpp-python` 404), so it is built from source. The README has a macOS Homebrew build example.
  - [GitHub MIT-SPARK/TEASER-plusplus](https://github.com/MIT-SPARK/TEASER-plusplus)
- probreg: MIT, last PyPI release 0.3.8 (2024-05-11) with no cp312 binary wheels for any OS. GPU only via CuPy (CUDA). Last commit 2026-07-21. [PyPI probreg](https://pypi.org/project/probreg/); [GitHub neka-nat/probreg](https://github.com/neka-nat/probreg)
- PCL: BSD, release 1.15.1 (2025-08-26), active. The Python bindings on PyPI are abandoned: `python-pcl` last 0.3.0a1 (2019), `pclpy` last 0.11.0 (2018), no cp312 wheels. [GitHub PointCloudLibrary/pcl](https://github.com/PointCloudLibrary/pcl); [PyPI python-pcl](https://pypi.org/project/python-pcl/); [PyPI pclpy](https://pypi.org/project/pclpy/)

**Open3D registration on M1**

- Local measurement, M1 with Open3D 0.19.0. Synthetic object-scale cloud of 50,570 points at 3 mm, known small rigid offset:
  - Legacy point-to-plane ICP (30 iterations): 71 ms.
  - Legacy colored ICP: 298 ms.
  - Tensor point-to-plane ICP on CPU: 617 ms.
  - Tensor colored ICP on CPU: 959 ms.
  - All reached fitness 1.0.
- Local measurement, same setup, FPFH at 6 mm (13,450 points), times excluding feature computation:
  - FGR: 341 ms.
  - RANSAC (100k iterations, 0.999 confidence): 2.26 s.
  - Legacy RGB-D odometry (hybrid, 640x480): 324 ms per pair.
- The 0.20 release notes add symmetric ICP to the legacy and tensor pipelines. [Open3D v0.20.0 release notes](https://github.com/isl-org/Open3D/releases/tag/v0.20.0)

### Inferences

- On Apple Silicon CPU the legacy Open3D ICP is 8x faster than the tensor ICP in this test. Keep the legacy API for registration even if fusion moves to VoxelBlockGrid.
- small_gicp is the best speed upgrade for frame-to-frame or frame-to-model alignment. Because it is header-only (Eigen, bundled nanoflann and Sophus), a project-built wheel with `MACOSX_DEPLOYMENT_TARGET=11.0` and TBB, or no threading at all instead of libomp, would remove the macOS 14 floor. That is moderate work.
- KISS-ICP's adaptive threshold and motion model are tuned for LiDAR scans. For handheld RGB-D object scans it would need tuning (voxel size, max range), and colored ICP or GICP will likely beat it on small objects. Its value is a wheel that loads everywhere today.
- TEASER++ is only worth building if FPFH plus RANSAC or FGR proves unreliable for loop closures and turntable re-alignment. The 2.26 s RANSAC is acceptable post-capture, not live.

### Gaps

- No published head-to-head timing of small_gicp vs Open3D vs KISS-ICP on RGB-D (not LiDAR) data, or on Apple Silicon, was found.
- small_gicp and KISS-ICP were not benchmarked locally on the M1: they were not installed in the sidecar env, and I did not install third-party packages.

## Visual odometry, SLAM and SfM: ORB-SLAM3, pySLAM, stella_vslam, COLMAP/pycolmap/GLOMAP, OpenMVG, Theia, PoseLib, GTSAM, Ceres/pyceres, g2o, symforce, kornia, kornia-rs. Which give macOS arm64 wheels that load on macOS 12?

### Takeaway

Use the loadable wheels to replace the hand-written solvers:

- PoseLib 2.0.5 for essential and absolute pose with LO-RANSAC.
- pyceres 2.5 (Ceres) or GTSAM 4.3.0 for bundle adjustment and pose graphs.
- pycolmap 3.11.1 for full SfM.

Each of those has a cp312 macOS arm64 wheel with real minos 11.0. pycolmap 3.12+ and 4.x, pyceres 2.6 and every symforce wheel need macOS 14. GTSAM has no Windows wheel. For post-capture SfM on webcam or turntable photos, COLMAP 4.x (which absorbed GLOMAP as its "global" mapper) is the engine to target. On macOS 12 that means either pinning pycolmap 3.11.1 or shipping a COLMAP helper binary built for macOS 12. ORB-SLAM3 (GPL, stale), pySLAM (GPL, research framework, script install) and stella_vslam (BSD-2, source build) have no wheels.

### Cited Findings

**COLMAP, pycolmap and GLOMAP**

- COLMAP:
  - "New BSD" license. Releases 4.0.1 (2026-03-15) through 4.2.1 (2026-09-29). Commits through 2026-12-08.
  - The release list also publishes ONNX model assets ("LoMa" detector, descriptor and matcher, FlexGlue) and an onnxruntime 1.32.0 dependency bundle, including osx-arm64.
  - [GitHub colmap/colmap releases](https://github.com/colmap/colmap/releases); [COLMAP LICENSE](https://github.com/colmap/colmap)
- GLOMAP is archived. Its README says the project "has been fully migrated to COLMAP" as the "global" mapper, and claims GLOMAP is "typically 1-2 orders of magnitude faster, with on-par or superior reconstruction quality". BSD-3-Clause. [GitHub colmap/glomap](https://github.com/colmap/glomap)
- The standalone `colmap/pycolmap` repo is archived (last commit 2024-02-05). pycolmap now ships from the COLMAP repo. [GitHub colmap/pycolmap](https://github.com/colmap/pycolmap)
- pycolmap wheels (PyPI files plus local otool):
  - 4.2.1 (2026-09-29): cp312 `macosx_14_0_arm64`, win_amd64, manylinux x86_64, no Linux aarch64. Max minos 14.0.
  - 3.12.6: `macosx_14_0_arm64`, max minos 14.0.
  - 3.11.1 (2024-12-06) is the newest with `macosx_11_0_arm64` and max minos 11.0.
  - A separate `pycolmap-cuda12` 4.2.1 ships Linux x86_64 only.
  - [PyPI pycolmap](https://pypi.org/project/pycolmap/#history); [PyPI pycolmap-cuda12](https://pypi.org/project/pycolmap-cuda12/)
- COLMAP install docs:
  - macOS: `brew install colmap`.
  - Windows: prebuilt binaries with GUI and CLI.
  - Linux: distribution packages "do not come with CUDA or HIP/ROCm support". The HIP backend "accelerates dense reconstruction (`patch_match_stereo`)".
  - [COLMAP installation](https://colmap.github.io/install.html)

**Solvers and optimisation**

- PoseLib: BSD-3-Clause, wheel 2.0.5 (2025-08-27), commits through 2026-10-07. cp312 `macosx_11_0_arm64` (max minos 11.0), win_amd64, manylinux x86_64, no Linux aarch64. [PyPI poselib](https://pypi.org/project/poselib/#files); [GitHub PoseLib/PoseLib](https://github.com/PoseLib/PoseLib)
- GTSAM:
  - Simplified BSD, release 4.3.0 (2026-09-18 GitHub, 2026-09-19 PyPI), nightly `gtsam-develop` wheels daily.
  - cp312 `macosx_10_15_universal2` (max minos 11.0, local otool), manylinux x86_64 and aarch64. No win_amd64 wheel.
  - [PyPI gtsam](https://pypi.org/project/gtsam/#files); [GitHub borglab/gtsam](https://github.com/borglab/gtsam)
- Ceres and pyceres:
  - Ceres: BSD-style, commits through 2026-12-11. The GitHub API lists a "2.2.0" release object published 2026-11-27 (looks like a re-published release; not verified).
  - pyceres: Apache-2.0 on PyPI. 2.6 (2025-11-05) cp312 macOS wheels are `macosx_14_0_arm64`. 2.5 (2025-08-13) is `macosx_11_0_arm64` with max minos 11.0. Both have win_amd64 and manylinux x86_64; no aarch64.
  - [PyPI pyceres](https://pypi.org/project/pyceres/#history); [GitHub ceres-solver](https://github.com/ceres-solver/ceres-solver)
- g2o: C++ active (commits through 2026-09-26, release tag 20241228_git). The PyPI `g2o-python` 0.0.12 dates from 2023-05-22 with no cp312 wheels. [GitHub RainerKuemmerle/g2o](https://github.com/RainerKuemmerle/g2o); [PyPI g2o-python](https://pypi.org/project/g2o-python/)
- symforce: Apache-2.0, 0.12.0 (2026-08-19). cp312 macOS wheels are `macosx_14_0_arm64` only, with Linux x86_64 and aarch64; no Windows wheel and no macOS 12 release. [PyPI symforce](https://pypi.org/project/symforce/#files)

**kornia and kornia-rs**

- kornia: Apache-2.0, 0.9.2 (2026-11-16), pure Python on PyTorch. [PyPI kornia](https://pypi.org/project/kornia/)
- kornia-rs: Apache-2.0, 0.2.0 (2026-09-26), commits through 2026-12-11. cp312 `macosx_11_0_arm64` (max minos 11.0), win_amd64, manylinux x86_64 and aarch64. [PyPI kornia-rs](https://pypi.org/project/kornia-rs/#files); [GitHub kornia/kornia-rs](https://github.com/kornia/kornia-rs)

**Full SLAM and SfM systems**

- ORB-SLAM3: GPLv3. Last commit 2022-02-10, last release v1.0 (2021-12-22). Tested on "Ubuntu 16.04 and 18.04". [GitHub UZ-SLAMLab/ORB_SLAM3](https://github.com/UZ-SLAMLab/ORB_SLAM3)
- A third-party `pyorbslam3` 0.1.4 appeared on PyPI 2026-12-08: GPL-3.0-or-later, Linux x86_64 wheels only. [PyPI pyorbslam3](https://pypi.org/project/pyorbslam3/)
- pySLAM:
  - GPL-3.0, active (commit 2026-11-29). Installed by `./install_all.sh` into conda or venv; no pip-only install.
  - macOS "tested under Sequoia 15.1.1 and Xcode 16.1". Supports RGB-D, loop closure (DBoW2/3, VLAD, NetVLAD and others), g2o or GTSAM back ends, and TSDF output.
  - Calls itself "a research framework and a work in progress". Gaussian splatting "need[s] CUDA".
  - [GitHub luigifreda/pyslam](https://github.com/luigifreda/pyslam)
- stella_vslam: "2-clause BSD license" (versions before 0.3 are ORB-SLAM2-derived GPL). Monocular, stereo and RGB-D. Active (commit 2026-08-26). No releases and not on PyPI. [GitHub stella-cv/stella_vslam](https://github.com/stella-cv/stella_vslam)
- OpenMVG: MPL-2.0, last release v2.1 (2023-12-28), commits through 2026-11-07. [GitHub openMVG/openMVG](https://github.com/openMVG/openMVG)
- Theia: BSD-style (UC Regents), last commit 2019-07-16, last release v0.8 (2018). Abandoned. [GitHub sweeneychris/TheiaSfM](https://github.com/sweeneychris/TheiaSfM)

### Inferences

- The concrete replacements for hand-written code, all loading on macOS 12 today:
  - Essential matrix plus RANSAC: `poselib.estimate_relative_pose`.
  - PnP: `poselib.estimate_absolute_pose`.
  - Bundle adjustment and pose graph: pyceres 2.5 or GTSAM 4.3.0.
  - Incremental or global SfM: pycolmap 3.11.1.
- GTSAM's missing Windows wheel makes pyceres (plus pycolmap's own BA) the safer cross-platform pick. Open3D's legacy pose graph is already bundled for simple loop closure.
- Pinning pycolmap to 3.11.1 forgoes COLMAP 4's global mapper, which is the fast path for turntable and webcam photo sets. To get it on macOS 12, build COLMAP 4.x (CLI or pycolmap) with `MACOSX_DEPLOYMENT_TARGET=12.0`, or raise the macOS floor for that feature only.
- ORB-SLAM3 and pySLAM licensing (GPL-3) is compatible with an AGPL app. Packaging is the blocker: pySLAM pulls in torch, many submodules and a conda-style install.

### Gaps

- Whether the Homebrew COLMAP bottle runs on macOS 12 was not determined, and no minimum macOS for it was found.
- No measured COLMAP global mapper or pycolmap timing on Apple Silicon for turntable-sized sets (30 to 200 images) was found.
- What kornia-rs 0.2.0 offers for 3D vision (ICP, PnP, undistortion) was not checked in detail.

## Depth sensor SDKs: OpenNI2, Orbbec SDK v2 and pyorbbecsdk, librealsense and pyrealsense2 on macOS arm64, libfreenect and libfreenect2.

### Takeaway

For the owner's Astra Pro there is no maintained vendor SDK on macOS:

- Orbbec SDK v2 does not list the Astra Pro.
- Orbbec's OpenNI SDK 2.3.0.86 publishes no macOS build.
- Upstream OpenNI2 has been dormant since 2019.

MONOCLE's own patched OpenNI2 build is therefore the right path for the Astra Pro (640x480 depth at 30 fps measured, color read as a separate UVC webcam, so no hardware depth and color sync). Add `pyorbbecsdk2` for newer Orbbec cameras: Apache-2.0, a universal2 wheel with a real macOS 11 floor, Windows and Linux x64 and aarch64. For RealSense, the official `pyrealsense2` covers Windows and Linux only. On macOS the community `pyrealsense2-macosx` 2.54.2 wheel has a macOS 12 floor but needs sudo for USB on macOS 12+. libfreenect and libfreenect2 are effectively abandoned.

### Cited Findings

**OpenNI2 and the Astra Pro**

- MONOCLE builds OpenNI2 for macOS on Apple Silicon with the PS1080 driver, patched for Astra (`2bc5:0401`) and Astra Pro (`2bc5:0403`). Measured on an Astra Pro (firmware 5.8.22), M1, macOS 12: "no root, no kext; 640x480 depth at 30 fps". "Color is the separate UVC camera, read like any webcam." [sidecar/native/openni2/README.md in this repo](../../../../sidecar/native/openni2/README.md)
- structureio (occipital) OpenNI2: Apache-2.0, last commit 2019-04-04, last release 2015. [GitHub structureio/OpenNI2](https://github.com/structureio/OpenNI2)
- Orbbec OpenNI_SDK: latest release v2.3.0.86-beta6 (GitHub release 2025-01-13; binaries dated 2022-10-11). Assets for arm32, Linux x64, arm64, Windows x64 and Android only; no macOS. [GitHub orbbec/OpenNI_SDK releases](https://github.com/orbbec/OpenNI_SDK/releases)
- PyPI `openni` 2.3.0 (2019) is a pure-Python ctypes wrapper. `primesense` 2.2.0.30 dates from 2013. [PyPI openni](https://pypi.org/project/openni/); [PyPI primesense](https://pypi.org/project/primesense/)

**Orbbec SDK v2 and v1**

- Orbbec SDK v2:
  - MIT. Latest v2.10.6 (2026-09-30) with macOS tarballs and a macOS arm64 viewer.
  - README: macOS "tested on M2 chip, OS version 13.2".
  - The v2 device table lists Gemini 2/3xx, Femto Bolt and Mega, Astra 2, Astra mini Pro and Astra mini S Pro, but not the Astra Pro. Astra+ and Astra Pro Plus are marked "not supported".
  - Devices on the OpenNI protocol (firmware v1.x) need "either the OpenNI SDK or Orbbec SDK v1".
  - [GitHub orbbec/OrbbecSDK_v2](https://github.com/orbbec/OrbbecSDK_v2); [OrbbecSDK_v2 releases](https://github.com/orbbec/OrbbecSDK_v2/releases)
- Orbbec SDK v1:
  - MIT, latest v1.10.37 (2026-08-29).
  - macOS support is "M series chip, 11.0 and above". The listed macOS hardware is Gemini 2, Gemini 2 L, Astra 2, Gemini 2 XL, Femto Mega and the Gemini 330 series.
  - It is "compatible with Orbbec's original OpenNI protocol devices through built-in code". Astra Pro Plus is at "limited maintenance". Plain Astra Pro is not named.
  - [GitHub orbbec/OrbbecSDK](https://github.com/orbbec/OrbbecSDK)
- pyorbbecsdk:
  - Apache-2.0. PyPI name `pyorbbecsdk2`, 2.1.3 (2026-10-30).
  - cp312 `macosx_11_0_universal2` wheel; local otool shows max minos 11.0, including the bundled `libOrbbecSDK.dylib`.
  - Also win_amd64 and manylinux x86_64 and aarch64.
  - The older PyPI name `pyorbbecsdk` stops at 1.3.2 (2024) with no macOS cp312 wheel.
  - [PyPI pyorbbecsdk2](https://pypi.org/project/pyorbbecsdk2/#files); [GitHub orbbec/pyorbbecsdk](https://github.com/orbbec/pyorbbecsdk)
- The opencv-contrib-python 4.10.0.84 macOS arm64 wheel bundles `cv2/libOrbbecSDK.1.9.dylib` (local otool inspection; minos 11.0). That is the Orbbec SDK v1 behind OpenCV's obsensor video backend. [PyPI opencv-contrib-python 4.10.0.84](https://pypi.org/project/opencv-contrib-python/4.10.0.84/#files)

**RealSense**

- librealsense (now `realsenseai/librealsense`): Apache-2.0, v2.59.2 (2026-11-15), active.
  - Official `pyrealsense2` 2.59.2 cp312 wheels: win_amd64 and manylinux x86_64 and aarch64, no macOS.
  - Community `pyrealsense2-macosx`: 2.56.5 needs `macosx_15_0_arm64`. 2.54.2 (2024-01-19) is `macosx_12_0_universal2` with max minos 12.0.
  - [GitHub realsenseai/librealsense](https://github.com/realsenseai/librealsense); [PyPI pyrealsense2](https://pypi.org/project/pyrealsense2/#files); [PyPI pyrealsense2-macosx](https://pypi.org/project/pyrealsense2-macosx/#history)
- librealsense's macOS install notes: on macOS 12 (Monterey) and later, "most librealsense tools that use libusb must be run with elevated privileges" (sudo). The pyrealsense2-macosx maintainer notes the same since 2.50.0. [librealsense macOS installation](https://docs.ros.org/en/humble/p/librealsense2/doc/installation_osx.html); [GitHub cansik/pyrealsense2-macosx](https://github.com/cansik/pyrealsense2-macosx)

**Kinect (libfreenect, libfreenect2)**

- libfreenect (Kinect v1): dual Apache v2 / GPL v2, last release v0.6.4 (2022-09-20), last commit 2024-01-06. [GitHub OpenKinect/libfreenect](https://github.com/OpenKinect/libfreenect)
- libfreenect2 (Kinect v2): OpenGL, OpenCL, CUDA and CPU depth processing, VideoToolbox JPEG decoding on macOS. Last release v0.2.1 (2021-08-06), last commit 2020-03-01. `pylibfreenect2` last released 2020 with no cp312 wheels. [GitHub OpenKinect/libfreenect2](https://github.com/OpenKinect/libfreenect2); [PyPI pylibfreenect2](https://pypi.org/project/pylibfreenect2/)
- Azure Kinect Sensor SDK is archived (v1.4.2, 2024-06-21). Orbbec maintains a K4A wrapper (MIT, v2.0.12, 2026-05-12) for Femto devices. [GitHub microsoft/Azure-Kinect-Sensor-SDK](https://github.com/microsoft/Azure-Kinect-Sensor-SDK); [GitHub orbbec/OrbbecSDK-K4A-Wrapper](https://github.com/orbbec/OrbbecSDK-K4A-Wrapper)

### Inferences

- The Astra Pro's color is a separate UVC device, so depth and color timestamps come from two clocks. MONOCLE has to pair frames by host-time nearest neighbour and calibrate depth-to-color extrinsics itself. No SDK provides D2C alignment for this unit on macOS.
- pyorbbecsdk2 is the low-effort way to support current Orbbec hardware (Gemini 2/330, Femto, Astra 2) on all three OSes. Its wheel passes the macOS 12 minos check.
- The bundled `libOrbbecSDK.1.9.dylib` inside cv2 4.10 may mean `cv2.VideoCapture(index, cv2.CAP_OBSENSOR)` opens some Orbbec devices on macOS without any extra install. Untested, especially for the OpenNI-protocol Astra Pro.
- RealSense on macOS needs sudo, which a desktop app should not require. Treat RealSense as a Windows and Linux feature, or document it as best effort on macOS.

### Gaps

- No frame-rate or sync-feature table was found for Orbbec SDK v2 on macOS. The README does not describe D2C alignment beyond linking a distortion guide.
- Whether `CAP_OBSENSOR` in cv2 4.10 on macOS sees an Astra Pro was not tested.
- RealSense frame rates on Apple Silicon were not found from a primary source.

## Meshing, finishing and texturing: PoissonRecon, Open3D Poisson, PyMeshLab, Manifold, meshoptimizer, CGAL, libigl, trimesh, fast-simplification, mvs-texturing, OpenMVS, Open3D color map optimization.

### Takeaway

For finishing, these wheels all load on macOS 12 and cover Windows and Linux:

- manifold3d 4.0.0 (Apache-2.0) for watertight booleans and repair.
- fast-simplification 0.2.0 or pyfqmr 0.5.0 (MIT) for decimation.
- pymeshfix 0.18.1 for hole filling.
- xatlas 0.0.11 (MIT) for UV atlases.
- trimesh (MIT) as glue.

Keep Open3D Poisson, or ship Kazhdan's newer PoissonRecon (MIT, v18.76, actively maintained) as a helper binary. Avoid PyMeshLab on macOS 12: every recent macOS wheel carries a `macosx_11_0` tag but bundles Homebrew dylibs built for macOS 14 or 15, and it is GPL-3. The CGAL Python bindings are GPL and stale (October 2024). For texturing a reconstructed mesh from posed photos, use OpenMVS `TextureMesh` (AGPL-3.0, prebuilt macOS arm64 zip in v2.4.0) or mvs-texturing (BSD-3, source build), each as a helper binary. Open3D color map optimization is the in-process fallback.

### Cited Findings

**Poisson, Manifold and PyMeshLab**

- PoissonRecon: MIT, README titled "Adaptive Multigrid Solvers (Version 18.76)", commits through 2026-11-15. Ships a Win64 binary zip; no Python package. [GitHub mkazhdan/PoissonRecon](https://github.com/mkazhdan/PoissonRecon)
- manifold3d: Apache-2.0, 4.0.0 released 2026-12-09. cp312 `macosx_10_14_universal2` (max minos 11.0), win_amd64, manylinux x86_64 and aarch64. [PyPI manifold3d](https://pypi.org/project/manifold3d/#files); [GitHub elalish/manifold](https://github.com/elalish/manifold)
- PyMeshLab tags vs real floors:
  - GPL-3.0, 2025.7.post1 (2026-01-30), tagged `macosx_11_0_arm64`.
  - Local otool shows 26 bundled dylibs with minos 15.0, including libtbb, libomp, libpng, libjpeg, libgmp, boost and glib.
  - 2025.7 and 2023.12.post2/.post3 carry bundled `libgmpxx` at minos 14.0.
  - No macOS arm64 release checked loads cleanly on macOS 12.
  - [PyPI pymeshlab](https://pypi.org/project/pymeshlab/#history); [GitHub cnr-isti-vclab/PyMeshLab](https://github.com/cnr-isti-vclab/PyMeshLab)

**Decimation, repair, UVs and glue**

- meshoptimizer: MIT, C/C++ v1.3 (2026-09-25), very active. The PyPI `meshoptimizer` package is at 0.2.30a0 with no cp312 macOS wheel. [GitHub zeux/meshoptimizer](https://github.com/zeux/meshoptimizer); [PyPI meshoptimizer](https://pypi.org/project/meshoptimizer/)
- fast-simplification: MIT, 0.2.0 (2026-08-12), max minos 11.0, plus win_amd64 and manylinux x86_64 and aarch64. pyfqmr: MIT, 0.5.0 (2025-08-23), same platform coverage, max minos 11.0. [PyPI fast-simplification](https://pypi.org/project/fast-simplification/#files); [PyPI pyfqmr](https://pypi.org/project/pyfqmr/#files)
- pymeshfix 0.18.1 (2026-04-23): max minos 11.0, all three OSes plus aarch64. The PyPI license field is empty. [PyPI pymeshfix](https://pypi.org/project/pymeshfix/#files)
- libigl:
  - Python wheel 2.6.3 (2026-09-01), max minos 11.0, all OSes plus aarch64. C++ release v2.6.4 (2026-09-15).
  - The GitHub API reports the repository license as GPL-3.0. [GitHub libigl/libigl](https://github.com/libigl/libigl); [PyPI libigl](https://pypi.org/project/libigl/#files)
- CGAL:
  - "Since release 4.0, CGAL is available under the GPL (v3+) and the LGPL v3+". "the Kernel and Support libraries are under the LGPL" and most algorithms are GPL. A commercial license is available from GeometryFactory. [CGAL license](https://www.cgal.org/license.html)
  - The C++ library is at v6.1.4 (2026-12-08). [GitHub CGAL/cgal](https://github.com/CGAL/cgal)
  - The PyPI `cgal` bindings are 6.0.1.post202410241521 (2024-10-25), max minos 11.0, win_amd64 and Linux x86_64, no aarch64. [PyPI cgal](https://pypi.org/project/cgal/#files)
- trimesh: MIT, pure Python, 5.2.4 (2026-12-10). xatlas Python: MIT, 0.0.11 (2025-07-04), max minos 11.0, no Linux aarch64 wheel; the upstream C++ repo's last commit is 2022-07-25. point-cloud-utils 0.34.0: max minos 11.0, no aarch64. [PyPI trimesh](https://pypi.org/project/trimesh/); [PyPI xatlas](https://pypi.org/project/xatlas/#files); [GitHub jpcy/xatlas](https://github.com/jpcy/xatlas); [PyPI point-cloud-utils](https://pypi.org/project/point-cloud-utils/#files)

**Texturing (mvs-texturing, OpenMVS)**

- mvs-texturing: BSD-3-Clause, last commit 2026-03-11, no releases. CMake build that downloads and compiles MVE and other dependencies. [GitHub nmoehrle/mvs-texturing](https://github.com/nmoehrle/mvs-texturing)
- OpenMVS:
  - AGPL-3.0, v2.4.0 (2026-01-20) ships `OpenMVS_macOS_arm64.zip`, Ubuntu x64, Windows x64 and Windows x64 CUDA builds. Commits through 2026-12-11.
  - Features include "mesh refinement" and "mesh texturing". `MvsScalablePipeline.py` splits scenes too large for memory.
  - [GitHub cdcseacave/openMVS](https://github.com/cdcseacave/openMVS); [OpenMVS releases](https://github.com/cdcseacave/openMVS/releases)

### Inferences

- MONOCLE's release gate should check the real Mach-O minos of every bundled dylib (`otool -l` / `vtool -show-build`), not just wheel tags. small_gicp 1.0.0 and all checked PyMeshLab macOS arm64 releases pass a tag check but would fail to load on macOS 12.
- OpenMVS's AGPL is acceptable under MONOCLE's license policy. The prebuilt macOS arm64 zip is the quickest route to TextureMesh and RefineMesh, but its macOS floor must be checked with otool before shipping.
- mvs-texturing is the permissive alternative, but it has to be built per OS.
- PoissonRecon as a CLI helper gives the newest screened Poisson with envelope constraints. Open3D's built-in Poisson is older but already bundled.

### Gaps

- The minimum macOS of the OpenMVS v2.4.0 macOS arm64 zip was not inspected.
- The pymeshfix license and the libigl license split (GitHub reports GPL-3.0; libigl has historically described itself as MPL2 with GPL-only modules) were not confirmed from the projects' own license text in this run.
- No comparative texture-quality or timing data for mvs-texturing vs OpenMVS TextureMesh vs Open3D color map optimization was found.

## Photogrammetry engines for post-capture webcam or turntable photos: COLMAP plus OpenMVS, Meshroom/AliceVision, Apple Object Capture.

### Takeaway

Cross-platform engine: COLMAP 4.x (BSD-3) for SfM, with its global mapper and ONNX learned features, plus OpenMVS (AGPL-3.0) for densification, meshing, refinement and texturing. Both ship as helper binaries. COLMAP's own dense stereo wants CUDA or HIP, so on Apple Silicon OpenMVS's CPU dense path does that stage. Meshroom/AliceVision ships no macOS build. Apple Object Capture (`PhotogrammetrySession`) can be driven from a small Swift CLI helper spawned by Electron:

- The class exists from macOS 12.0.
- `isSupported` and Apple's command-line sample are documented for macOS 13.0+.
- On macOS 12 it should be treated as best effort behind a runtime check.
  No independent quality or speed benchmark comparing these engines was found.

### Cited Findings

**Apple Object Capture**

- `PhotogrammetrySession` platforms per Apple's documentation JSON: macOS 12.0, iOS and iPadOS 17.0, Mac Catalyst 15.0. Abstract: "Manages the creation of a 3D model from a set of images." [Apple PhotogrammetrySession](https://developer.apple.com/documentation/realitykit/photogrammetrysession)
- `PhotogrammetrySession.isSupported` ("Returns true if the current hardware supports Object Capture") is listed from macOS 13.0. [Apple isSupported](https://developer.apple.com/documentation/realitykit/photogrammetrysession/issupported)
- Apple's "Creating a photogrammetry command-line app" sample lists macOS 13.0 and Xcode 15.2. [Apple sample](https://developer.apple.com/documentation/realitykit/creating-a-photogrammetry-command-line-app)
- Detail levels: higher levels "take longer and need more memory". `.full` produces five texture maps, while preview, reduced and medium produce one texture set. A `.custom` level is listed in later docs. [Apple Request.Detail](https://developer.apple.com/documentation/realitykit/photogrammetrysession/request/detail)
- A third-party open-source Swift CLI around PhotogrammetrySession exists. [GitHub sfomuseum/swift-photogrammetry-render-cli](https://github.com/sfomuseum/swift-photogrammetry-render-cli)
- Third-party tools state "macOS Monterey 12.0.1 or above" on Apple Silicon. [food4rhino Object Capture plugin](https://www.food4rhino.com/en/app/object-capture-photos); [GitHub Bill-Haku/ObjectCapturer](https://www.github.com/Bill-Haku/ObjectCapturer)
- Unity's package docs say a Mac on Monterey with a "high-power" GPU is required. [Unity Object Capture docs](https://docs.unity3d.com/Packages/com.unity.xr.object-capture@1.0/manual/index.html)

**Meshroom and AliceVision**

- Meshroom and AliceVision: MPL-2.0. AliceVision v3.4.0 (2026-12-09) and the Meshroom nightly publish Linux and Windows assets only; no macOS. [Meshroom COPYING](https://github.com/alicevision/Meshroom); [AliceVision releases](https://github.com/alicevision/AliceVision/releases); [Meshroom releases](https://github.com/alicevision/Meshroom/releases)
- A 2026 roundup says Meshroom has "no official macOS release" and recommends NVIDIA CUDA. [3DMag, Free Photogrammetry Software Worth Using in 2026](https://www.3dmag.com/3d-scanners/free-photogrammetry-software-worth-using-2026/)

**COLMAP and OpenMVS**

- COLMAP dense: HIP "accelerates dense reconstruction (`patch_match_stereo`)", and packaged Linux builds lack CUDA and HIP. [COLMAP installation](https://colmap.github.io/install.html)
- OpenMVS ships prebuilt macOS arm64, Windows and Ubuntu binaries (v2.4.0). [OpenMVS releases](https://github.com/cdcseacave/openMVS/releases)

### Inferences

- A Swift helper is a normal pattern:
  - A signed command-line binary inside the app bundle takes an image folder and output path, prints progress as JSON lines, and is spawned by Electron or the Python sidecar.
  - No Swift is needed in the renderer.
  - Object Capture is a system framework, so there is no extra license fee or redistribution. The Apple SDK terms still apply (not separately verified).
- On macOS 12 the helper cannot call `isSupported` (13.0+). It would have to attempt session creation and handle failure.
- Object Capture also limits the output to Apple's formats (USDZ, and OBJ on newer OS versions, per general knowledge). Plan conversion through trimesh or Open3D.
- For turntable captures, all engines benefit from background masking. COLMAP 4 plus OpenMVS can take masks, and MONOCLE already has silhouette code.

### Gaps

- Apple's hardware minimums for Object Capture on macOS 12 (Intel GPU or RAM requirements) were not confirmed from an Apple primary source.
- No independent benchmark of Object Capture vs COLMAP plus OpenMVS vs Meshroom on quality or speed was found. A local test on the owner's M1 with a Ciclop turntable set would answer it.
- Whether `PhotogrammetrySession` on macOS 12.7 accepts masks or depth input, and which output formats it writes there, was not verified.

## Real-time visualization and debugging aids worth adopting

### Takeaway

Adopt Rerun for pipeline debugging. Its Python SDK (`rerun-sdk` 0.46.1, released the day of this check) has a real macOS 11 floor and wheels for every target. Its web viewer is an MIT npm package that can be embedded in the Electron renderer to show live poses, depth, point clouds and meshes. Polyscope (MIT) and viser (MIT, pure Python) are lighter alternatives for developer-only tooling.

### Cited Findings

- rerun:
  - GitHub reports Apache-2.0, very active (release 0.46.1 on 2026-12-11).
  - `rerun-sdk` 0.46.1 cp312 `macosx_11_0_arm64` (max minos 11.0 locally verified), win_amd64, manylinux x86_64 and aarch64. The macOS wheel is 159 MB.
  - [GitHub rerun-io/rerun](https://github.com/rerun-io/rerun); [PyPI rerun-sdk](https://pypi.org/project/rerun-sdk/#files)
- `@rerun-io/web-viewer` on npm is MIT-licensed and lets you "embed the Rerun web viewer within your app" via `WebViewer().start(rrdUrl, parentElement)`. [npm @rerun-io/web-viewer](https://npmjs.com/package/@rerun-io/web-viewer)
- Polyscope: MIT, 2.6.1, max minos 11.0, all OSes plus aarch64. viser: MIT, 1.1.1, pure Python. [PyPI polyscope](https://pypi.org/project/polyscope/#files); [PyPI viser](https://pypi.org/project/viser/)

### Inferences

- The 159 MB rerun-sdk wheel includes the native viewer. For the shipped app, log to an `.rrd` stream or gRPC from the sidecar and render with the npm web viewer in Electron, which avoids bundling the native viewer.
- Alternatively, ship rerun-sdk only in developer builds.

### Gaps

- Whether the npm web viewer version must match the SDK version exactly, and its WebGPU or WebGL requirements under Electron 33, were not checked.

## Packaging: which can be pip-installed as prebuilt wheels into a relocatable Python 3.12 on all three OSes, which need compiling, and which are better as helper binaries

### Takeaway

All tiers judge macOS 12 by real Mach-O minos, not wheel tags.

Tier 1. Prebuilt cp312 wheels that load on macOS 12 and exist for Windows x64 and Linux x64:

- open3d 0.19 (0.20 loads but has the repo's TSDF regression)
- opencv-contrib-python 4.10.0.84
- kiss-icp 1.3.0
- poselib 2.0.5
- pyceres 2.5
- pycolmap 3.11.1
- kornia-rs 0.2.0
- pyorbbecsdk2 2.1.3
- manifold3d 4.0.0
- fast-simplification 0.2.0
- pyfqmr 0.5.0
- pymeshfix 0.18.1
- libigl 2.6.3
- xatlas 0.0.11
- cgal 6.0.1
- point-cloud-utils 0.34.0
- rerun-sdk 0.46.1
- polyscope 2.6.1
- trimesh, viser and kornia (pure Python)

GTSAM 4.3.0 loads on macOS 12 and Linux but has no Windows wheel.

Tier 2. Need a project-built wheel to reach macOS 12:

- small_gicp (header-only, easy)
- pycolmap 4.x or COLMAP 4 (moderate to hard)
- Open3D with a CPU bilateral filter (hard, large build)
- symforce
- PyMeshLab (hard, GPL, Qt)
- TEASER++ (moderate)

Tier 3. Better as separate helper binaries:

- OpenMVS (AGPL)
- PoissonRecon
- mvs-texturing
- COLMAP 4 CLI
- RTAB-Map
- an Apple Object Capture Swift CLI
- MONOCLE's existing OpenNI2 build

Avoid as abandoned or non-commercial:

- InfiniTAM, ElasticFusion, BundleFusion, MASt3R-SLAM (license)
- Theia, voxblox, Kimera, vdbfusion, pclpy and python-pcl, g2o-python, libfreenect2 (abandoned)
- BAD SLAM and nvblox (CUDA only)

### Cited Findings

- Load-floor findings from local otool inspection of each cp312 macOS arm64 wheel downloaded from PyPI on 2026-12-11 (format: package version: tag, max minos):
  - open3d 0.19.0: `macosx_10_15_universal2`, 11.0
  - open3d 0.20.0: `macosx_11_0_arm64`, 11.0
  - small_gicp 1.0.0: `macosx_11_0_arm64`, 14.0 (bundled libomp)
  - small_gicp 1.0.1: `macosx_14_0_arm64`, 14.0
  - kiss-icp 1.3.0: 11.0
  - pycolmap 3.11.1: 11.0
  - pycolmap 3.12.6: 14.0
  - pycolmap 4.2.1: 14.0
  - poselib 2.0.5: 11.0
  - gtsam 4.3.0: 11.0
  - pyceres 2.5: 11.0
  - kornia-rs 0.2.0: 11.0
  - pyorbbecsdk2 2.1.3: 11.0
  - pymeshlab 2025.7.post1: 15.0
  - manifold3d 4.0.0: 11.0
  - fast-simplification 0.2.0: 11.0
  - pyfqmr 0.5.0: 11.0
  - libigl 2.6.3: 11.0
  - pymeshfix 0.18.1: 11.0
  - rerun-sdk 0.46.1: 11.0
  - cgal 6.0.1: 11.0
  - xatlas 0.0.11: 11.0
  - point-cloud-utils 0.34.0: 11.0
  - polyscope 2.6.1: 11.0
  - pyrealsense2-macosx 2.54.2: `macosx_12_0_universal2`, 12.0
  - opencv-contrib-python 4.10.0.84: 11.0
  - onnxruntime 1.19.2: 11.0
  - Sources: [PyPI](https://pypi.org/) file listings for each package, linked in the sections above.
- Latest releases whose cp312 macOS wheels require macOS 13+ (PyPI):
  - opencv-contrib-python 5.1.0.95 (15.0)
  - onnxruntime 1.32.0 (14.0)
  - small_gicp 1.0.1 (14.0)
  - pycolmap 4.2.1 (14.0)
  - pyceres 2.6 (14.0)
  - symforce 0.12.0 (14.0)
  - pyrealsense2-macosx 2.56.5 (15.0)
  - [PyPI onnxruntime](https://pypi.org/project/onnxruntime/#files); [PyPI opencv-contrib-python](https://pypi.org/project/opencv-contrib-python/#files)
- Linux aarch64 coverage (cp312 wheels, PyPI):
  - Present for open3d 0.20, kiss-icp, small_gicp 1.0.1, gtsam, symforce, kornia-rs, pyorbbecsdk2, pyrealsense2, manifold3d, fast-simplification, pyfqmr, libigl, pymeshfix, rerun-sdk, polyscope.
  - Absent for pycolmap, poselib, pyceres, cgal, lib3mf, point-cloud-utils, xatlas.
  - [PyPI](https://pypi.org/)
- Windows x64 gaps (cp312, PyPI): gtsam 4.3.0 and symforce 0.12.0 have no win_amd64 wheel. [PyPI gtsam](https://pypi.org/project/gtsam/#files); [PyPI symforce](https://pypi.org/project/symforce/#files)

### Inferences

- License fit:
  - The permissive Tier 1 set (MIT, BSD, Apache) adds no license friction.
  - GPL-3 components (pymeshfix if GPL, libigl's GPL modules, CGAL algorithms, PyMeshLab, ORB-SLAM3, pySLAM) and AGPL OpenMVS are compatible with an AGPL app. GPLv3 and AGPLv3 explicitly allow combination; this is general license knowledge, not re-verified here.
  - They would block any future non-AGPL relicensing.
  - The CC BY-NC-SA and custom non-commercial licenses (BundleFusion, MASt3R-SLAM, InfiniTAM, ElasticFusion) are incompatible with open distribution for any use and should be excluded.
- A per-stage adoption plan that stays inside today's macOS 12 constraint:
  - Sensors: own OpenNI2 build for the Astra Pro, plus pyorbbecsdk2.
  - Fusion: Open3D VoxelBlockGrid on CPU, with cv2 bilateral prefiltering.
  - Tracking: cv2.rgbd ICP odometry or legacy Open3D ICP now. Move to a self-built small_gicp later.
  - Geometry solvers: PoseLib.
  - BA and pose graph: pyceres 2.5, plus Open3D pose graph.
  - SfM: pycolmap 3.11.1 now, with a COLMAP 4 helper later.
  - Finishing: manifold3d, fast-simplification, pymeshfix, xatlas.
  - Texturing: OpenMVS TextureMesh helper.
  - Debugging: Rerun.
- Raising the macOS floor to 14 would unlock pycolmap 4.x (global mapper and learned features), small_gicp 1.0.1, pyceres 2.6, onnxruntime 1.32 and opencv 5.x as stock wheels. The repo's memory notes say the owner's machine is macOS 12, so that trade-off is a product decision.

### Gaps

- minos inspection does not detect missing weak symbols (the opencv 4.11 DeskView case). Each Tier 1 wheel should still be import-tested on a macOS 12 machine before adoption. I did not import-test the third-party wheels.
- Windows and Linux runtime behaviour (DLL dependencies, glibc floor of manylinux tags) was not checked for each wheel.
