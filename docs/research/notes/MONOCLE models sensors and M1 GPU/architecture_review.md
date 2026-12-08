# MONOCLE architecture review and restructuring proposal

Scope: local code analysis of the repo at HEAD `01c2cd1` (git log). Citations are `path:line` relative to the repo root. Anything not verifiable from the repo (third-party SDK facts, OS support claims) is marked as general knowledge or put under Gaps.

## 1. Real data flow per scan path; where control forks; dead and duplicated code

### Takeaway

There is no pipeline engine. Each of the four sidecar backends (`synthetic`, `depth-anything-v2-small`, `depth-anything-v2-walk`, `depth-anything-3`) is a hand-written end-to-end script, and the live path is a fifth one in `server.py`. The documented five-stage engine and the `PoseEstimator`/`poses.json` seam are not on any production path. Roughly 1,000 lines of loop-closure code (`orb_pgo.py`, `loop_closure.py`, `pose_graph.py`) can't be reached from the app, and the one switch that selects it (`loopClosure`) wouldn't turn loop closure on anyway.

### Cited Findings

**Shared front end (all camera paths)**

- The renderer polls the camera every 200 ms (`apps/desktop/src/renderer/src/composables/useCaptureLoop.ts:13,39`). The keyframe gate scores each frame (`useKeyframeGate.ts:115`, a TS variance-of-Laplacian). Kept frames are PNG-encoded on an OffscreenCanvas (`useFrameEncoder.ts:8-14`), sent as bytes over IPC (`useCaptureLoop.ts:62-66` -> `stores/capture.ts:158-162`), and written by main as `frame_NNNNN.png` in a per-session temp dir (`apps/desktop/src/main/session.ts:53-61`).
- The app never writes camera intrinsics. Every sidecar reader looks for `framesDir/intrinsics.json` (`backends/depth_anything_v2.py:181-195`, `backends/walkaround.py:298-306`, `pose/pipeline.py:62-68`), but nothing in `apps/desktop/src` creates it. A grep for `intrinsics` under `apps/desktop/src` finds only a comment in `liveDepthModel.ts:14`. `ReconstructParams.intrinsics` exists in the protocol (`packages/protocol/src/sidecar-contract.ts:129`), but main never forwards it (`apps/desktop/src/main/ipc.ts:73-82`) and the sidecar never reads it.
- Because of that, intrinsics are always guessed, and the guesses don't agree. DA2 assumes a 60 degree HFOV (`depth_anything_v2.py:46,194`). ORB VO uses focal = max(w,h), about 53 degrees (`pose/visual_odometry.py:55-71`). `live.py` uses DA2's guess (`live.py:71`), while the orb-pgo path builds K from VO features (`orb_pgo.py:263-276`).

**Live preview (renderer only)**

- `LiveDepthView` -> `useLiveDepth.ts` (370 lines) -> Web Worker `workers/depthWorker.ts` runs onnxruntime-web with `['webgpu','wasm']` providers (`depthWorker.ts:17,111`). Models are DA2-small or DA3-small ONNX from `/models/...` (`lib/liveDepthModel.ts:76,89`). Results stay in the renderer and are never passed to the sidecar.

**Quick snapshot (`quick-depth` preset -> `depth-anything-v2-small`)**

- `presets.ts:40-49` pins the backend. Capture stops after one frame (`useCaptureLoop.ts:68`).
- In `DepthAnythingV2Backend.reconstruct` (`depth_anything_v2.py:60-125`), every step happens inline: pick the sharpest frame (`:148-178`), load the ONNX session (`:198-200`), infer (`:221-239`), map normalized disparity into a fixed 0.2-0.6 m window (`:242-254`), run a bilateral denoise (`:262-284`), downsample (`:299-326`), back-project and grid-mesh (`_depth_grid`), then `write_all`.

**Object scan / walk-around (`object-scan` preset -> `depth-anything-v2-walk`, the default)**

- The preset default is `presets.ts:30-39`. The machine advisor may swap in DA3 (`lib/scanEngine.ts:24-32`, `lib/capability.ts:142-146`).
- `WalkaroundBackend.reconstruct` forks at `backends/walkaround.py:108-115`:
  - The default `_reconstruct_live` (`:117-153`) feeds every frame through `LiveWalkFusion.add_frame` (`live.py:147-179`).
  - The opt-in `_reconstruct_two_pass` (`:155-213`) runs `OrbPgoPoseEstimator.estimate_with_scale`.
- Real flow inside `LiveWalkFusion`: per frame, DA2 disparity at max 224 px (`live.py:55,66-78`), then ORB plus ratio test (`:235-246`), essential matrix and recoverPose (`:248-262`), triangulation, a one-time frozen disparity->depth affine (`:210-216`), metric translation scale (`:218-225`), and Open3D `ScalableTSDFVolume.integrate` (`:274-278`).
- `add_frame` returns `_current_mesh()` after every frame (`live.py:171,179`). That runs a full `extract_triangle_mesh()` each time (`:280-286`), so the offline walk-around does N marching-cubes extractions and throws away all but the last (`walkaround.py:132-138`).
- The `quality` setting only changes the decimation target (`walkaround.py:59,145`). Depth resolution is fixed at `mesh_max_dim=224` (`live.py:55`). The TSDF voxel is fixed at 6 mm in an arbitrary unit (`live.py:93`), while the two-pass path uses adaptive `suggest_fusion_params` (`walkaround.py:194`, `fusion/tsdf.py:87-127`).

**Two-pass / loop closure (unreachable from the app)**

- `loopClosure` is read only at `walkaround.py:108`. A grep of `apps/desktop/src` and `packages/protocol` finds no sender, and `ReconstructParams` has no such field (`sidecar-contract.ts:122-141`).
- Bug: even when `loopClosure` is true, `_make_estimator` builds `OrbPgoPoseEstimator()` with defaults (`walkaround.py:215-220`), and `loop_closure` defaults to `False` (`pose/orb_pgo.py:131,146`). That path returns the greedy metric chain before loop detection runs (`orb_pgo.py:194-195`), so `_report_loops` always logs "found no revisit" (`walkaround.py:177,321-338`). Loop closure runs only when a test injects an estimator.
- The two-pass path is known to be worse on real captures. It cascaded to about 1 of 50 frames placed (`walkaround.py:102-107`, `docs/HANDOFF.md:26-32,288-293`).

**DA3 multi-view (`depth-anything-3`)**

- `MultiViewBackend.reconstruct` (`backends/multiview.py:75-140`) subsamples to 40 frames (`:50,186-195`), loads all images, then reloads the torch model on every call (`_infer_da3` -> `_load_da3_model`, `:230-278,362`; nothing is cached). Non-mesh outputs branch to `da3_outputs` (`:117-118,148-171`). Mesh output goes to `_prediction_to_views` -> `PosedDepthFrame` -> `integrate_depth_frames` + `suggest_fusion_params` -> `clean_mesh` -> `write_all` (`:120-140,506-563`).

**Live reconstruct (`liveReconstruct`)**

- The renderer calls `startLive` when the Live toggle is on and the preset is multi-view (`composables/useLiveReconstruction.ts:25,38-66`, `App.vue:107-122`).
- The sidecar `_run_live` polls `frames_dir.glob("frame_*.png")` every 250 ms (`server.py:158-161`), calls `LiveWalkFusion.add_frame`, and writes a versioned PLY per update (`:180-190`). The renderer reads each PLY back over IPC (`useLiveReconstruction.ts:68-75`).
- The live TSDF is thrown away when the scan stops. A normal Reconstruct then re-fuses the same frames from scratch with the same engine (`stores/capture.ts:165-200`, `walkaround.py:130`).

**Media import (`prepareMedia`)**

- Main gives the renderer a dialog token (`ipc.ts:85-125`). The sidecar's `prepare_media` (`media/prepare.py:30`) decodes video or a folder (`media/ingest.py:36-191`), selects keyframes by sharpness (`media/selection.py:36-133`), and writes `frame_*.png`. The store then calls the same `runReconstruction` (`stores/capture.ts:209-238`). Imported media carries no intrinsics or EXIF either.

**Where control forks instead of composing stages**

- `walkaround.py:108-115` (greedy vs two-pass), `multiview.py:117-118` (native vs mesh), `server.py:54-61` (`needs_poses` pose stage), and `_run_live` as a separate method (`server.py:112-192`).
- `architecture.md:10-15` itself says the five-stage engine "is the conceptual model, not a literal code path".

**Dead or effectively dead**

- `needs_poses` is false for every backend (`models.toml:16,28,46,60`). So `run_pose_stage`, `write_poses_json`, `load_poses`, and `make_estimator` (`pose/pipeline.py:40-119`) run only in tests (`tests/test_pose_pipeline.py`, `tests/test_reconstruct.py:254-295`). The app never sends `poseEstimator` either.
- `IdentityPoseEstimator` (`pose/identity.py`) is used only by tests.
- `MASt3RSlamPoseEstimator._run_tracker` raises `NotImplementedError` unconditionally (`pose/mast3r.py:62-75`).
- `OrbVisualOdometry.estimate` chains unit-norm translations, so its scale is inconsistent between pairs (`visual_odometry.py:147-153,193-194`), and it falls back to identity on failure (`:176-191`). In production it is used only as a feature extractor inside orb-pgo (`orb_pgo.py:171-172`), whose pose output is then discarded unless calibration fails (`:187-195`).
- `orb_pgo.py` (326), `loop_closure.py` (493), and `pose_graph.py` (166) are reachable only through the unreachable two-pass path (see above).

**Duplicated logic**

- ORB match + essential matrix + recoverPose exists three times: `live.py:235-262`, `pose/visual_odometry.py:167-194`, and `pose/loop_closure.py:248-305`. The gate thresholds are pinned separately on purpose (`pose/gates.py:47-58`), but the code isn't shared.
- Frame listing (`frame_*.png` glob) exists four times: `depth_anything_v2.py:144-145`, `pose/pipeline.py:57-59`, `multiview.py:186-188`, `server.py:159`.
- Intrinsics loading exists three times with different defaults (see above).
- Variance-of-Laplacian exists twice in Python (`depth_anything_v2.py:167-178`, `media/selection.py:36-62`) plus once in TS (`useKeyframeGate.ts:115`, justifiable).
- `_require_open3d` exists three times: `fusion/tsdf.py:17`, `fusion/cleanup.py:29`, `fusion/export.py:328`.
- Open3D mesh -> `write_all` exists twice: `walkaround.py:309-318` and `multiview.py:550-563`.
- `_intrinsics_dict` is duplicated (`walkaround.py:259-269`, `multiview.py:448`), and so is `_resize_rgb` (`walkaround.py:290-295`, `multiview.py:482-503`).
- Quality-to-triangle tables disagree: `walkaround.py:59` has high = 400k, `multiview.py:67` has high = 500k.
- OpenMP/env guard code appears three times: `__main__.py:27-28,54-57`, `live.py:103-120`, `multiview.py:249-262`.
- Device detection exists twice: `server.py:195-205` and `multiview.py:293-334`.
- The DA2 model exists in two runtimes, ONNX in the renderer (`depthWorker.ts`) and ONNX in the sidecar (`depth_anything_v2.py:198-218`), with separate weight-fetch logic (`scripts/fetch-models.mjs`, `main/index.ts:49`).

### Inferences

- The scan-quality regression history follows directly from this layout. "Which pose engine does the default scan use" is a branch inside one backend (`walkaround.py:108`), so swapping it changed the shipped default with no seam or test to catch it (`HANDOFF.md:26-32`). A pipeline recipe with a characterization test would have made that swap explicit.
- The `poses.json` seam can't express what monocular fusion needs (the frozen affine plus disparities). `walkaround.py:29-42` explains this in its own docstring, and that's why the seam was bypassed. For RGB-D sensors the depth is already metric, so the original seam (`PosedDepthFrame`, `fusion/frames.py:16-32`) fits them exactly.
- Missing intrinsics silently degrade every path. Metric scale, back-projection, and essential-matrix pose all depend on K.

### Gaps

- I didn't run a real capture to measure how much time the per-frame `extract_triangle_mesh` costs in the offline walk-around.
- `da3_outputs.py` and `_depth_grid.py` were only skimmed.

## 2. Wrong or leaky module boundaries; files that violate the modularity rule

### Takeaway

The worst leaks are in the sidecar. `live.py` sits at the package root and calls six private functions from three other modules, the pose package imports the live engine, and "model" isn't separated from "backend". On the renderer side, `App.vue`'s script is moderate. The bigger problems are knowledge duplicated from the sidecar (hard-coded backend ids in four modules) and a 400-line three.js script inside `MeshViewer.vue`.

### Cited Findings

- `live.py` imports privates:
  - `_compose_camera_from_world` (`live.py:41`)
  - `da2._require_deps`, `_load_session`, `_load_intrinsics`, `_infer_disparity`, `_downsample` (`live.py:56-75`)
  - `tsdf_mod._require_open3d`, `_to_pinhole`, `_to_rgbd` (`live.py:117-119,275-276`)
- Layering inversion: `pose/orb_pgo.py:256-260` does `from ..live import DepthRunner`, so the pose package depends on the live fusion engine module. The DA2 "model" is a set of private helpers in a backend file (`depth_anything_v2.py:133-254`) and has no public API.
- `server.py` (205 lines) mixes RPC wiring, three copies of the worker-thread/cancel/error-mapping boilerplate (`:41-72,79-110,117-132`), the whole live polling loop including Open3D PLY writing (`:142-192`), and torch device detection (`:195-205`).
- `health` imports torch on the RPC read loop (`server.py:29,197`). With the DA3 pack installed, torch sits on PYTHONPATH (`main/index.ts:56-69`) and the health handshake timeout is 15 s (`main/sidecar.ts:30`).
- Cancel is global. `cancel` sets every registered event (`rpc.py:101-105`, `server.py:134-137`), and stopping live calls the same `cancelReconstruct` (`useLiveReconstruction.ts:83`). Stopping a live scan would cancel any concurrent reconstruct or import. The docstring assumes "a single reconstruction runs at a time" (`rpc.py:60`), but nothing enforces it.
- `BackendInfo` carries only `mono/multiview/needsPoses` (`sidecar-contract.ts:65-82`). So the renderer hard-codes backend ids and semantics in `lib/scanEngine.ts:15,35-40`, `lib/outputs.ts:10`, `lib/capability.ts:81-96,142-146`, and `lib/presets.ts:35,45,55`. Rich-output support is hard-coded as `effectiveBackend === DA3_BACKEND` (`stores/capture.ts:64-66`).
- `stores/capture.ts` (315 lines) mixes settings/overrides (`:16-134`), session lifecycle (`:139-162`), reconstruction orchestration and artifact loading (`:165-200`), import flow (`:209-238`), and save/reveal (`:248-262`).
- `App.vue` is 482 lines: script 1-155, template 157-349, style 351+. It composes the scan lifecycle (`toggleScan`/`stopScan`, `App.vue:107-128`), which is orchestration logic living in the root view.
- Section sizes of large SFCs: `MeshViewer.vue` has a 400-line script (1-401), `LiveDepthView.vue` 289 (1-289), `ReconstructPanel.vue` 129.
- Files over about 300 lines (tracked source only):
  - Python: `backends/multiview.py` 563, `pose/loop_closure.py` 493, `fusion/export.py` 381, `backends/walkaround.py` 365, `backends/depth_anything_v2.py` 343, `pose/orb_pgo.py` 326
  - TS/Vue: `MeshViewer.vue` 518, `App.vue` 482, `main/da3/pack.ts` 461, `LiveDepthView.vue` 417, `scripts/bundle-python.mjs` 406, `useLiveDepth.ts` 370, `main/sidecar.ts` 334, `ReconstructPanel.vue` 330, `stores/capture.ts` 315
  - Source: `wc -l` over `git ls-files`.
- Doc drift:
  - `docs/architecture.md:65-69` says the renderer is cross-origin isolated, but `apps/desktop/src/main/window.ts:69` says it is "Deliberately NOT cross-origin isolated".
  - `models.toml:36-41` describes the walk backend as "Two-pass object scan", which is not the default (`walkaround.py:102-115`).
  - `models.toml:47` declares the walk backend `device = "cpu"` and DA2 `device = "auto"`, but DA2 hard-codes `CPUExecutionProvider` (`depth_anything_v2.py:200`).
- Good boundaries worth keeping:
  - the supervisor (`main/sidecar.ts`), which owns the child, backoff, and timeout and has tests (`sidecar.test.ts`)
  - the protocol package (framing/client, with tests)
  - token-gated file access in main (`ipc.ts:85-125,148-172`)
  - the `PosedDepthFrame` contract (`fusion/frames.py`)
  - lazy registry metadata (`registry.py`)
  - small pure renderer libs (`lib/*.ts` with tests)

### Inferences

- The modularity rule (CLAUDE.md "No monolithic files") is broken less by raw size than by wrong responsibilities. `walkaround.py` is a backend, a fork switch, a color loader, and a writer. `depth_anything_v2.py` is a model runtime, a backend, and a denoiser. `server.py` is a transport plus a job runner plus a live engine host.
- Hard-coded backend ids in the renderer mean every new model or sensor needs edits in four or five TS files. Capability metadata should come from `listBackends`.

### Gaps

- The template-level complexity of `ScanPresetPicker.vue`/`AdvancedControls.vue` wasn't reviewed.

## 3. Compute device selection (auto/cpu/mps/cuda) and where CoreML/MLX/WebGPU would fit

### Takeaway

Device selection only affects torch, which means only DA3. The default and snapshot paths run DA2 through onnxruntime pinned to CPU, so the "Compute device" lever does nothing for them. The only GPU-accelerated inference that actually works on the owner's macOS 12 M1 is the renderer's onnxruntime-web WebGPU live preview.

### Cited Findings

- The protocol defines `ReconstructDevice = 'auto'|'cpu'|'mps'|'cuda'` (`sidecar-contract.ts:105-111`). The store sends it (`stores/capture.ts:31,178`) and main forwards it (`ipc.ts:80`).
- Only `MultiViewBackend` reads it: `_select_device` (`multiview.py:281-290`) and `_resolve_device`/`_auto_device`, which falls back CUDA -> MPS -> CPU (`:293-334`).
- DA2 sidecar inference: `ort.InferenceSession(model_path, providers=["CPUExecutionProvider"])` (`depth_anything_v2.py:198-200`). The same session powers walk-around and live via `DepthRunner` (`live.py:59-60`).
- `health.torchDevice` comes from `detect_device()` (`server.py:28-30,195-205`). The renderer's advisor ranks methods by it (`lib/capability.ts:76-78,142-146`), although the default path doesn't use torch.
- The renderer live preview uses `onnxruntime-web/webgpu` with providers `['webgpu','wasm']` (`depthWorker.ts:17,111`).
- macOS 12 constraints in the docs:
  - torch/DA3 "is NOT usable on this macOS 12 box in a shipped build: it needs torch, whose arm64-macOS wheels are macOS 14+" (`docs/HANDOFF.md:107-110,204,210`)
  - "no Metal/MPS PyTorch acceleration (MPS support starts at macOS 14+)" (`docs/SLAM.md:95-96`)
  - onnxruntime pinned `<1.20` for a macOS 11 floor (`sidecar/pyproject.toml:14-18`)
- The release gate rejects wheels tagged macosx_13+, with the torch stack allow-listed (`docs/HANDOFF.md:40-44`).

### Inferences

- **CoreML** belongs in the sidecar as an onnxruntime execution provider choice for every ONNX model (DA2 now, future depth models). The fix is a single `ComputeContext.resolve(runtime="onnx", request=...)` that returns a providers list (for example `["CoreMLExecutionProvider","CPUExecutionProvider"]` on macOS, `CUDAExecutionProvider` or `DmlExecutionProvider` elsewhere). That makes the existing device lever meaningful for the default path without torch.
- **MLX** would be a separate model runtime (`runtime="mlx"`). By general knowledge MLX requires macOS 13.5+, so it doesn't help the owner's macOS 12 machine. It would be an optional runtime later, the same as torch.
- **WebGPU** already works on the target hardware, in the renderer. It fits as a "renderer depth provider": the live path could attach renderer-computed depth to each staged frame instead of the sidecar recomputing it on CPU. The cost is two inference stacks, so pick one owner per path (see Q5).
- The `ReconstructDevice` enum should become a capability list reported per backend and runtime (for example `{runtime:"onnx", providers:["coreml","cpu"]}`, `{runtime:"torch", devices:["cpu"]}`), so the UI never offers a lever that does nothing.

### Gaps

- Not verified in this pass:
  - whether the pinned `onnxruntime>=1.19,<1.20` macOS arm64 PyPI wheel includes `CoreMLExecutionProvider` and runs DA2-small through it on macOS 12
  - whether DA2's dynamic or large ops fall back to CPU under CoreML EP
- The repo's claim that torch MPS needs macOS 14 conflicts with my general knowledge that PyTorch's MPS backend historically supported macOS 12.3+. The real constraint may be that current torch wheels target macOS 14 (as HANDOFF says), not MPS itself. Pinning an older torch (2.2.x, by general knowledge the last with macOS 11-13 arm64 wheels) might give DA3 MPS on macOS 12. This needs checking against PyPI wheel tags and DA3's minimum torch.

## 4. A source/device adapter layer for webcam, media import, and RGB-D sensors (Kinect v1/v2, Orbbec)

### Takeaway

Today a "source" is implicit: a directory of `frame_*.png` with no manifest, no timestamps, no intrinsics, and no depth channel. RGB-D needs a session manifest plus a `FrameSource` abstraction that yields frames carrying optional metric depth, intrinsics, a depth-to-color registration flag, and timestamps. Sensor capture should live in the Python sidecar, not in Electron native addons. PNG on disk should stay as the recording format but stop being the live transport.

### Cited Findings

- The current implicit contract is the `frame_*.png` glob (four copies, see Q1) plus an optional `intrinsics.json` that nobody writes (Q1). Media import writes the same layout (`media/prepare.py:80`).
- The fusion contract already fits RGB-D: depth in meters (0 = invalid), pinhole intrinsics, a camera-from-world pose, and optional aligned uint8 RGB (`fusion/frames.py:16-32`). It's consumed by `integrate_depth_frames` (`fusion/tsdf.py:32-84`) and by `LiveWalkFusion._integrate` (`live.py:274-278`).
- Roadmap item 4 proposes `backends/posed_depth.py` that globs `frame_*.png` plus sibling metric `depth_*.png` (16-bit mm), loads `poses.json`, and fuses through `integrate_depth_frames` (`docs/roadmap.md:59-67`).
- HANDOFF flags the driver as the risk ("OpenNI2/Orbbec SDK on macOS 12 arm64") and suggests "record-then-import" first (`docs/HANDOFF.md:294-297,331-335`).
- The live transport today: renderer PNG encode -> IPC -> main `writeFile` -> sidecar polls the directory every 250 ms -> PIL decode (`useFrameEncoder.ts`, `session.ts:53-61`, `server.py:158-161`, `live.py:149-152`).

### Inferences

- **Where sensor capture lives: the sidecar.**
  - Kinect v1 (libfreenect), Kinect v2 (libfreenect2), and Orbbec (OpenNI2 / Orbbec SDK v2 with `pyorbbecsdk`) all have C APIs with Python bindings (general knowledge, not verified here).
  - Running them in the sidecar puts depth next to Open3D fusion with zero copies, avoids rebuilding Node native addons for every Electron ABI (Electron 33 here), and keeps the supervisor's crash isolation: a wedged USB driver kills the sidecar, not the UI.
  - Electron-side addons would only make sense for a live 3D preview needing under 10 ms latency, and the current live path already tolerates about 250 ms polling.
- **Webcam stays in the renderer** (getUserMedia, macOS camera TCC permission handled in `main/permissions.ts`). It becomes one `SourceKind` whose frames arrive by staging.
- **Proposed source contract** (sidecar, Python):
  ```python
  @dataclass(frozen=True)
  class CameraModel:            # one per stream
      fx: float; fy: float; cx: float; cy: float; width: int; height: int
      distortion: tuple[float, ...] | None = None
      origin: Literal["factory", "calibrated", "exif", "estimated", "guessed"] = "guessed"

  @dataclass(frozen=True)
  class SourceInfo:
      id: str; kind: Literal["session", "video", "image_folder", "rgbd_recording", "rgbd_live"]
      color: CameraModel | None
      depth: CameraModel | None          # None for RGB-only sources
      depth_registered_to_color: bool    # True when depth is already in color pixel space
      depth_unit_m: float | None         # e.g. 0.001 for uint16 mm
      hw_timestamps: bool

  @dataclass
  class Frame:
      index: int
      t_ns: int | None                   # hardware or capture timestamp
      rgb: np.ndarray | None             # HxWx3 uint8, loaded lazily for file sources
      depth_m: np.ndarray | None         # HxW float32 meters, 0 = invalid
      pose_cfw: np.ndarray | None = None # filled by a tracker or a multi-view model

  class FrameSource(Protocol):
      def info(self) -> SourceInfo: ...
      def frames(self, should_cancel: ShouldCancel) -> Iterator[Frame]: ...   # finite or live
      def close(self) -> None: ...
  ```
  Implementations: `SessionDirSource` (today's layout plus manifest), `VideoSource`/`ImageFolderSource` (wrapping `media/ingest.py`), `RgbdRecordingSource` (manifest + `depth_*.png` uint16), and later `OpenNI2Source`, `OrbbecSource`, `Freenect2Source` behind optional extras.
- **Session format v2.** Add `session.json` (source info, camera models, depth unit, per-frame timestamps) next to `color/000000.png` and `depth/000000.png` (uint16 mm, lossless).
  - Keep PNG on disk as the recording format. Recordings are what make record-then-import, golden-capture regression tests, and Linux-capture/mac-fuse possible.
  - Stop using the directory poll as the live transport. For a sidecar-owned sensor, frames go straight from the driver thread into the pipeline in-process, and only a downsampled preview crosses to the app.
  - For webcam live, PNG encoding plus a 4 Hz poll is acceptable at 5 fps keyframes. If it ever matters, switch to raw RGBA over a local socket or shared memory, or JPEG at high quality. PNG encode on OffscreenCanvas is the expensive step.
  - The renderer should also write an estimated intrinsics entry (from track settings or a one-time calibration) so `origin` is honest.
- **Pipeline consequence.** With a metric-depth source, the monocular scale machinery (`metric_scale.py` affine calibration, `live.py:210-225`) must be skipped. Tracking should switch to RGB-D odometry or frame-to-model ICP; Open3D has `pipelines.odometry.compute_rgbd_odometry` (general knowledge). That makes the "tracker" a pluggable stage chosen by `SourceInfo.depth is not None`, not a backend fork.

### Gaps

- Not verified: macOS 12 arm64 availability of libfreenect2, OpenNI2, and Orbbec SDK v2 builds and wheels, and whether USB depth access from a child Python process needs any TCC permission. The HANDOFF already lists this as the main risk (`docs/HANDOFF.md:296,332`).
- The exact Orbbec model is unknown (`docs/HANDOFF.md:297,333`).
- Kinect v1/v2 depth-color registration and intrinsics retrieval APIs weren't checked.

## 5. Is the Electron + Python split still right? Should heavy inference move?

### Takeaway

Keep the split. Python is where every piece of the real engine lives (Open3D TSDF, OpenCV, DA3/torch, pycolmap, sensor SDK bindings), and the supervisor and protocol are among the healthiest code in the repo. Do move per-frame depth acceleration: add an ONNX CoreML provider in the sidecar first, and optionally let the renderer's working WebGPU depth feed the live path. A native Swift/Metal helper only pays off as an optional Apple Object Capture backend speaking the same JSON-RPC, not as a rewrite.

### Cited Findings

- The engine's dependencies are all Python: Open3D (`fusion/tsdf.py`, `live.py:117-130`), OpenCV (`live.py:120`, `loop_closure.py`), torch/DA3 (`multiview.py:230-278`), pycolmap/plyfile/moviepy for DA3 outputs (`pyproject.toml:72-89`), and lib3mf/trimesh for export (`fusion/export.py`).
- Costs of Python:
  - wheel-floor whack-a-mole on macOS 12 (`pyproject.toml:14-24`, `docs/HANDOFF.md:35-44`)
  - OpenMP coexistence hacks in three places (`__main__.py:20-57`, `live.py:103-120`, `multiview.py:249-262`)
  - a large installer, "~680 MB, down from ~2.6 GB" (`docs/HANDOFF.md:56`)
  - fd-1 redirection to protect the RPC stream (`__main__.py:30-32`)
- Strengths of the current process split: restart with backoff, kill grace, a 15-minute timeout, and recovery (`main/sidecar.ts:30-41,182-205`), all with tests (`main/sidecar.test.ts`), and `PROTOCOL_VERSION` drift protection (`sidecar-contract.ts:7`).
- The renderer already runs DA2-small and DA3-small ONNX on WebGPU (`depthWorker.ts:17,111`, `lib/liveDepthModel.ts:76,89`). Per HANDOFF that path works in dev and shipped builds on the M1 (`docs/HANDOFF.md:111`).
- `architecture.md:82` already lists "Apple Object Capture is a possible optional macOS engine."

### Inferences

- **Option A, keep Python and add providers (recommended).**
  - Pros: smallest change, keeps every engine dependency, sensors fit naturally, and the CoreML EP gives GPU/ANE depth on macOS 12 without torch.
  - Cons: bundling pain persists, and CoreML EP coverage of DA2 ops needs checking.
- **Option B, move per-frame depth to the renderer (WebGPU).**
  - Pros: already proven on the target, zero new native deps, and the live preview and live reconstruct could share one inference.
  - Cons: depth must then travel renderer -> sidecar as float data (no longer just PNG), there are two model-fetch stacks to keep in sync, offline batch jobs and media import would need the renderer awake and busy, and it can't serve sensor or DA3 paths.
  - Best used narrowly: an optional `depth` attachment on staged webcam frames for the live path.
- **Option C, native Swift/Metal helper.**
  - Pros: full Metal/ANE access, and Object Capture (`PhotogrammetrySession`, by general knowledge macOS 12+ on Apple Silicon) is a real-metric photogrammetry engine that would beat monocular fusion for object scans on exactly the owner's hardware.
  - Cons: a third language and toolchain, macOS only, separate signing and notarization, and it duplicates fusion/export.
  - Fits as a separate supervised child implementing the same `reconstruct` contract, registered as another backend, not as a restructuring driver.
- **Not recommended:** moving TSDF fusion or meshing into the renderer. There's no mature WebGPU TSDF plus marching cubes plus cleanup stack comparable to Open3D. The repo already tried and removed a TS engine (`architecture.md:10-15`, `docs/roadmap.md:71-74`).

### Gaps

- No measured numbers in the repo compare DA2 per-frame latency on sidecar CPU vs renderer WebGPU vs CoreML EP on the M1. That benchmark should drive the A/B choice.
- Object Capture's macOS 12 availability and hardware requirements are from general knowledge, not verified here.

## 6. Test coverage gaps around the core paths

### Takeaway

The default Object-scan path (`LiveWalkFusion` via `WalkaroundBackend._reconstruct_live`) never runs in CI. CI installs only `pytest numpy pillow`, so every test needing cv2, Open3D, or onnxruntime skips. The one live-engine test explicitly doesn't assert that a mesh forms. There's no real-capture regression fixture, which is exactly the kind of test that would have caught the e8edf63 and 77174c9-era regressions.

### Cited Findings

- CI: `python -m pip install pytest numpy pillow` then `pytest tests -q` (`.github/workflows/ci.yml:40-47`, step name "heavy extras skip gracefully").
- These skip without cv2/open3d/onnxruntime:
  - `tests/test_live.py:27-29`
  - `tests/test_walkaround.py:123,193-195`
  - `tests/test_walkaround_integration.py:251-253`
  - `tests/test_orb_pgo.py:80-81`
  - `tests/test_fusion_export.py:140,159`
  - plus 15 test files that use `importorskip` (grep)
- `test_live.py:1-11` says: "It does not assert a mesh forms ... returning None throughout is the correct, honest outcome." It feeds independent random-noise frames (`:19-24,38-43`).
- `tests/test_live_reconstruct_rpc.py:1-7` fakes `_run_live`. Only the RPC seam is covered, not the polling loop or PLY versioning.
- Renderer tests exist for pure libs and the capture store (`lib/*.test.ts`, `stores/capture.test.ts`, `composables/useStageTabs.test.ts`). None exist for:
  - `useCaptureLoop.ts`
  - `useKeyframeGate.ts`
  - `useLiveReconstruction.ts` (session-token race logic at `:20-24,56-65`)
  - `useLiveDepth.ts` / `depthWorker.ts`
  - `MeshViewer.vue`
  - `main/ipc.ts` (the path-guard and token logic at `:62-72,110-135,148-172`)
- No test covers:
  - the walk backend's `loopClosure` param path (which is how the bug in Q1 survives)
  - intrinsics consistency between DA2 and VO
  - global-cancel interaction between live and reconstruct (`rpc.py:101-105`)

### Inferences

- First priority is a "walk" CI job that installs the `walk` extra (`pyproject.toml:40-52`) with the DA2 ONNX cached, and runs a characterization test on a small committed real capture (10-20 frames of a textured object). Assert the placed-frame ratio, a single connected body, a bbox range, and a triangle-count range. Every restructuring step below must keep it green.
- Contract tests for each new interface (`FrameSource`, `DepthModel`, `Tracker`, `Fuser`) with fakes, so pipelines compose and run in the numpy-only job.
- An RGB-D fixture (synthetic rendered depth from a known mesh plus known poses) lets the sensor pipeline be tested without hardware.

### Gaps

- I didn't run the suites, so pass/skip counts per environment are inferred from code, not observed.

## 7. Proposal: target layout, key interfaces, ordered migration plan

### Takeaway

Turn the sidecar into a small stage library plus declarative pipelines: Source -> (DepthModel | sensor depth) -> Tracker or MultiViewModel -> Fuser -> Cleanup -> Exporter. Each current backend becomes a recipe with the same backend id, so the protocol and UI keep working. The renderer gets its backend and source knowledge from the sidecar, and scan orchestration moves out of `App.vue`. Do it in about 14 small steps, each kept green by a real-capture characterization test.

### Cited Findings

- Existing pieces that become stages without rewriting:
  - `PosedDepthFrame` and `integrate_depth_frames` (`fusion/frames.py`, `fusion/tsdf.py`)
  - `clean_mesh` (`fusion/cleanup.py:39`)
  - `write_all` (`fusion/export.py:28`)
  - `metric_scale`/`scale_align` (pure, tested: `tests/test_metric_scale.py`, `tests/test_scale_align.py`)
  - `media/ingest`/`selection`
  - `pose_graph`/`loop_closure` (pure cores, tested)
  - the lazy registry (`registry.py`)
- The architecture doc already states the intended principle: "A scanning method is a set of backends, not a new codebase" (`docs/architecture.md:3-6`).

### Inferences

**Target directory layout**

```
sidecar/monocle_sidecar/
  __main__.py                 # unchanged entry; env + OpenMP pin in one place (core/runtime_env.py)
  rpc/                        # transport only: framing.py, server.py (dispatch), jobs.py (per-job cancel, one worker per job)
  handlers/                   # one module per RPC method: health.py, backends.py, reconstruct.py, media.py, live.py, sources.py
  core/
    types.py                  # CameraModel, SourceInfo, Frame, DepthMap, Mesh handle, ReconstructResult builder
    session.py                # session.json v2 read/write; legacy frame_*.png adapter; the ONE intrinsics loader
    compute.py                # ComputeContext: resolve(runtime, request) -> onnx providers / torch device
    deps.py                   # require_open3d/cv2/onnxruntime/torch with one hint table
    cancel.py                 # Cancelled, ShouldCancel, check()
  sources/                    # FrameSource impls: session_dir.py, video.py, image_folder.py, rgbd_recording.py,
                              #   openni2.py, orbbec.py, freenect2.py (extras; lazy)
  models/
    depth/da2_onnx.py         # public DepthModel (today's private helpers from depth_anything_v2.py)
    depth/base.py             # DepthModel protocol, DepthKind
    multiview/da3_torch.py    # cached model; today's multiview._load_da3_model/_infer_da3/_prediction_to_views
  geometry/
    two_view.py               # the single ORB match + essential + recoverPose + triangulate (3 copies today)
    metric_scale.py, scale_align.py, intrinsics.py, sharpness.py
  tracking/
    base.py                   # Tracker (online) and BatchPoseSolver protocols
    mono_metric_vo.py         # LiveWalkFusion's tracking half (greedy, frozen affine)
    rgbd_odometry.py          # metric-depth sources: Open3D RGB-D odometry / ICP
    loop/                     # loop_closure.py, pose_graph.py, refine.py (opt-in post-pass on a placed track)
  fusion/
    tsdf_volume.py            # incremental TsdfVolume (integrate, extract) used by batch AND live
    cleanup.py
  outputs/
    mesh_export.py            # write_all + o3d->arrays + quality table (one copy)
    formats/ (stl, ply, glb, threemf, obj, usdz), da3_native.py
  pipelines/
    base.py                   # Pipeline runner: progress, cancel, stage timing
    snapshot.py, mono_walk.py, da3_multiview.py, rgbd_scan.py, synthetic.py
  pipelines.toml              # replaces models.toml: id, label, license, accepts (source kinds), outputs, runtimes
apps/desktop/src/
  main/  sidecar/ (supervisor), sessions/ (session v2 writer incl. intrinsics), packs/ (generalize da3/ to model packs),
         ipc/ (one file per domain: session, reconstruct, media, packs, files)
  renderer/src/
    features/capture/ (CameraView, useCaptureLoop, useKeyframeGate, encoder)
    features/live-depth/ (LiveDepthView, useLiveDepth, worker)
    features/viewer/ (MeshViewer split: scene.ts, loaders.ts, controls.ts, MeshViewer.vue)
    features/scan/ (useScanSession: begin/stop/live/reconstruct orchestration out of App.vue)
    stores/ scanSettings.ts, scanSession.ts, scanResult.ts (split capture.ts), engine.ts, da3.ts->packs.ts
    lib/ pure helpers; backend labels/capabilities come from listBackends, not constants
packages/protocol/src/ sidecar-contract.ts + sources.ts (SourceInfo, listSources) + pipelines.ts (PipelineInfo)
```

**Key interfaces (sketches)**

```python
class DepthModel(Protocol):
    id: str
    kind: Literal["relative_disparity", "relative_depth", "metric"]
    def load(self, ctx: ComputeContext) -> None: ...          # cached per process
    def infer(self, rgb: np.ndarray) -> np.ndarray: ...       # HxW float32 at the rgb resolution

class Tracker(Protocol):                                     # online, one frame at a time
    def track(self, frame: Frame) -> TrackResult: ...         # pose_cfw | None, placed flag, diagnostics

class MultiViewModel(Protocol):                              # DA3-style: frames -> depth + pose jointly
    def infer(self, frames: Sequence[Frame]) -> list[Frame]: ...

class Fuser(Protocol):
    def integrate(self, frame: Frame) -> None: ...            # requires depth_m + pose_cfw
    def extract(self) -> "o3d.geometry.TriangleMesh": ...      # called once offline, throttled live

class Exporter(Protocol):
    def write(self, mesh_or_cloud, out_dir: Path, output: str, color: bool) -> dict: ...

@dataclass
class Pipeline:
    source: FrameSource
    depth: DepthModel | None          # None when the source supplies metric depth
    scale: ScaleStrategy | None       # mono only: frozen-affine calibration
    tracker: Tracker | None           # None when a MultiViewModel supplies poses
    multiview: MultiViewModel | None
    fuser: Fuser
    exporter: Exporter
    def run(self, notify: Notify, should_cancel: ShouldCancel) -> dict: ...
```

```ts
// packages/protocol
export interface PipelineInfo extends BackendInfo {
  accepts: SourceKind[] // 'webcam' | 'media' | 'rgbd'
  outputs: ReconstructOutput[]
  runtimes: { runtime: 'onnx' | 'torch' | 'native'; devices: string[] }[]
  live: boolean
}
export interface SourceInfo {
  id: string
  kind: SourceKind
  label: string
  hasDepth: boolean
  hwTimestamps: boolean
}
// new methods: listSources, startSource/stopSource (sensor live), and per-job cancel: cancel({ jobId })
```

Recipes, with the same ids as today:

- `depth-anything-v2-small` = SessionDir -> sharpest frame -> DA2 -> window scale -> grid mesh -> export
- `depth-anything-v2-walk` = SessionDir -> DA2 -> frozen-affine scale -> MonoMetricVO -> TsdfVolume -> clean -> export
- `depth-anything-3` = SessionDir -> DA3 -> TsdfVolume (adaptive params) -> clean -> export | native
- new `rgbd-scan` = RgbdRecording/Live sensor -> RGB-D odometry -> TsdfVolume (metric voxel) -> clean -> export

The live method becomes the walk recipe run with a live source and a throttled `extract()`, not a separate engine in `server.py`.

**Ordered migration plan (each step small, shippable, test-guarded)**

1. **Safety net.** Add a CI job with the `walk` extra and cached DA2 ONNX. Add a 10-20 frame real-capture fixture plus a characterization test of `WalkaroundBackend.reconstruct` (placed ratio, single body, bbox and triangle ranges). No production change.
2. **Fix the found bugs and doc drift.**
   - `loopClosure` should construct `OrbPgoPoseEstimator(loop_closure=True)` (`walkaround.py:215-220`), or remove the param.
   - Fix `models.toml:36-41,47`, `architecture.md:65-69`, and the `models.toml` DA2 `device` field.
3. **One session reader.** Add `core/session.py` with `list_frames()` and `load_camera()` (one default-intrinsics rule, `origin="guessed"`). Replace the four globs and three intrinsics loaders. Main writes an `intrinsics.json`/`session.json` with an estimated K from the track resolution.
4. **Public DA2 model.** Move the `depth_anything_v2.py:133-254` helpers into `models/depth/da2_onnx.py` with a process-wide cached session. `live.DepthRunner` and the snapshot backend call it, which removes the private imports at `live.py:56-75`.
5. **ComputeContext.** Route the DA2 providers through it and make `device` meaningful for ONNX (try CoreML EP on macOS with CPU fallback, logged). Report actual providers in `health` instead of importing torch on the read loop (`server.py:28-30`). Benchmark on the M1.
6. **geometry/two_view.py.** Unify the three ORB/essential implementations. Thresholds stay in `pose/gates.py`.
7. **fusion/tsdf_volume.py.** Add an incremental volume class used by `integrate_depth_frames` and `LiveWalkFusion`. Stop extracting the mesh per frame in offline mode (`live.py:171,179,280-286`). Add `outputs/mesh_export.py` to dedupe `walkaround.py:309-318` and `multiview.py:550-563` and the quality tables.
8. **Split LiveWalkFusion** into `tracking/mono_metric_vo.py` (pose plus frozen affine) and the fuser. Re-express `WalkaroundBackend._reconstruct_live` and `_run_live` as the same pipeline. The characterization test must not move.
9. **rpc/jobs.py.** Per-job cancel ids and one handler module per method. Collapse the three copies of the thread/cancel/error boilerplate in `server.py`.
10. **Retire or repair dead seams.**
    - Delete `needs_poses`/`run_pose_stage`/`poses.json` and `IdentityPoseEstimator`, or keep `poses.json` only as an import format for external pose sources.
    - Park `mast3r.py` behind a docs note.
    - Move `orb_pgo`/`loop_closure`/`pose_graph` under `tracking/loop/` as an opt-in refine pass on the greedy placed track (HANDOFF "Next focus" suggests exactly this: `docs/HANDOFF.md:323-330`).
11. **Protocol v2 metadata.** Add `PipelineInfo` (`accepts`, `outputs`, `runtimes`), bump `PROTOCOL_VERSION`. The renderer derives labels, rich-output support, and device options from `listBackends`. Delete the hard-coded ids in `scanEngine.ts`, `outputs.ts`, `capability.ts`, and `presets.ts`, keeping presets as outcome-to-recipe mappings.
12. **Renderer split.**
    - Add a `features/scan/useScanSession` that owns begin/stop/live/reconstruct (out of `App.vue:107-145`).
    - Split `stores/capture.ts` into settings, session, and result.
    - Split the `MeshViewer.vue` script into scene, loader, and control modules.
    - Add tests for `useCaptureLoop`, `useLiveReconstruction`, and `main/ipc.ts` guards.
13. **RGB-D, record-then-import.** Add session v2 with `depth/*.png` uint16 mm, `sources/rgbd_recording.py`, `tracking/rgbd_odometry.py`, and the `rgbd-scan` pipeline, tested on a synthetic rendered-depth fixture. A tiny standalone recorder script (Linux-capable) produces the recordings.
14. **RGB-D live.** Sensor sources in the sidecar behind extras (`sensors-openni2`, `sensors-orbbec`, `sensors-freenect2`), with `listSources`/`startSource`, a downsampled preview stream to the app, and the same pipeline with a live source. Optional later: a renderer-WebGPU depth attachment for webcam live, a CoreML or other depth model upgrade, and an Object Capture native backend.

### Gaps

- The step order assumes the CoreML EP works for DA2 on the pinned onnxruntime. If it doesn't, step 5 shrinks to plumbing, and Option B (renderer WebGPU depth) becomes the acceleration route for the live path.
- No assessment yet of which "better AI models" to add (metric depth models such as Depth Pro, Metric3D, UniDepth, or newer DA versions). That's out of scope for this structural review. The `DepthModel.kind` field is what lets a metric model skip the scale stage.
