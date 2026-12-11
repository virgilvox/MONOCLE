# Depth Anything 3: correct usage for small-object multi-view reconstruction

Research date: 2026-12-11. Sources are the upstream repo at `main` (latest commit 3d835ec1, 2026-07-27), the Hugging Face model cards and `config.json` files, arXiv 2511.10647v1, and GitHub issues. All code quotes come from raw files on `raw.githubusercontent.com/ByteDance-Seed/Depth-Anything-3/main/...`. Nothing was executed and no weights were downloaded.

Shorthand used below:

- `API` = https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/src/depth_anything_3/api.py
- `NET` = https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/src/depth_anything_3/model/da3.py
- `INPROC` = https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/src/depth_anything_3/utils/io/input_processor.py
- `GLB` = https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/src/depth_anything_3/utils/export/glb.py
- `PAPER` = https://arxiv.org/html/2511.10647 (v1, 13 Nov 2025)
- `README` = https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/README.md
- `APIDOC` = https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/docs/API.md
- `ISSUE n` = https://github.com/ByteDance-Seed/Depth-Anything-3/issues/n

Items marked **[inferred]** are my reading of the code, not a documented statement. Items marked **[unverified]** could not be confirmed from primary sources.

---

## 1. `inference()` signature and arguments

From `API`:

```python
def inference(
    self,
    image: list[np.ndarray | Image.Image | str],
    extrinsics: np.ndarray | None = None,        # (N,4,4) world-to-camera
    intrinsics: np.ndarray | None = None,        # (N,3,3) pixels, ORIGINAL image resolution
    align_to_input_ext_scale: bool = True,
    infer_gs: bool = False,
    use_ray_pose: bool = False,
    ref_view_strategy: str = "saddle_balanced",
    render_exts=None, render_ixts=None, render_hw=None,   # gs_video only
    process_res: int = 504,
    process_res_method: str = "upper_bound_resize",
    export_dir: str | None = None,
    export_format: str = "mini_npz",
    export_feat_layers=None,
    conf_thresh_percentile: float = 40.0,        # GLB and COLMAP export only
    num_max_points: int = 1_000_000,             # GLB only
    show_cameras: bool = True,                   # GLB only
    feat_vis_fps: int = 15,
    export_kwargs: Optional[dict] = {},          # mutable default, mutated in place
) -> Prediction
```

Argument behaviour, from code:

- `image`: paths, PIL, or ndarray. ndarray is passed to `Image.fromarray(img).convert("RGB")` with the comment "Assume HxWxC uint8/RGB" (`INPROC` `_load_image`). A BGR array from `cv2.imread` is silently accepted as RGB. An RGBA image is converted with `.convert("RGB")`, which discards alpha, so transparent pixels become whatever RGB lies under them (often black). **[inferred]**
- `process_res` / `process_res_method` (`INPROC`):
  - `upper_bound_*`: longest side resized to `process_res`; `lower_bound_*`: shortest side resized to `process_res`.
  - `*_resize`: each side then rounded to the nearest multiple of 14 by a second small resize. fx and fy are scaled independently, so aspect ratio changes slightly. Example: 1920x1080 at 504 gives 504x280 (not 504x283.5). 640x480 and 1600x1200 give an exact 504x378.
  - `*_crop`: each side floored to a multiple of 14 by center crop; cx, cy shifted.
  - Mixed input sizes in one batch: all images are center-cropped to the smallest H and W with a warning (`_unify_batch_shapes`).
  - Patch size is 14; output H and W are always multiples of 14 (`ISSUE 121`: 640 input gives 644).
  - Paper training resolutions: base 504x504, with 504x378, 504x336, 504x280, 336x504, 896x504, 756x504, 672x504 (`PAPER` section 3.3 implementation). So `process_res` above about 896 on the long side is outside the training distribution. **[inferred]**
- `extrinsics` + `intrinsics`: pose conditioning. See section 8. Both must be given together: passing only `intrinsics` has no effect on the network (the camera token is built only `if extrinsics is not None`, `NET` `forward`), and `_align_to_input_extrinsics_intrinsics` returns early when `extrinsics is None`, so predicted intrinsics are returned unchanged. This matches `ISSUE 229` ("providing camera intrinsic parameters does not seem to change the pose estimation results").
- `align_to_input_ext_scale` (default True): when poses are given, output `extrinsics` are replaced by your input (sliced to 3x4) and `depth /= scale` where `scale` comes from a Sim(3) Umeyama fit of predicted vs input camera centers. When False, output extrinsics are your input poses Umeyama-aligned into the prediction frame and depth keeps the model's scale. Umeyama runs in both cases; RANSAC is used only with 10 or more views (`ransac=len(extrinsics) >= ransac_view_thresh`, `ransac_view_thresh=10`). Two views fail (`ISSUE 241`, `ISSUE 88`).
- `use_ray_pose` (default False): pose from the ray head (RANSAC homography on the ray map, slower, more accurate) instead of the camera-token head. See section 4.
- `ref_view_strategy` (default `"saddle_balanced"`): options `first`, `middle`, `saddle_balanced`, `saddle_sim_range`. Applied only when N >= 3 and only when no camera token is given (`vision_transformer.py`: `x.shape[1] >= THRESH_FOR_REF_SELECTION and kwargs.get("cam_token", None) is None`). The paper used `first` for all experiments; the benchmark default is still `first` (`constants.py` `EVAL_REF_VIEW_STRATEGY = "first"`). Source: https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/docs/funcs/ref_view_strategy.md
- `infer_gs`: Gaussian head; only `da3-giant` and `da3nested-giant-large` have `gs_head` (HF configs). Required for `gs_ply` and `gs_video`.
- `export_format`: dash-joined list from `mini_npz`, `npz`, `glb`, `ply`(per README), `gs_ply`, `gs_video`, `feat_vis`, `depth_vis`, `colmap`. `colmap` requires `image` to be file paths.
- `conf_thresh_percentile` (40.0): only consumed by GLB and COLMAP export. It is not applied to `prediction.depth`. See section 3.
- Precision: `forward` wraps the model in `torch.autocast(dtype=bfloat16 if torch.cuda.is_bf16_supported() else float16)`; the camera encoder and all heads run with autocast disabled (fp32) (`NET` `forward`). On non-CUDA devices the backbone autocasts to fp16. **[inferred]** What `torch.cuda.is_bf16_supported()` returns on a machine without CUDA depends on the torch version. **[unverified]**

CLI defaults mirror these (`process_res=504`, `use_ray_pose` off, `ref_view_strategy` saddle_balanced) and the CLI default model is `depth-anything/DA3NESTED-GIANT-LARGE-1.1` (`utils/constants.py` `DEFAULT_MODEL`). Gradio app: "low_res" (default) maps to `upper_bound_resize`, "high_res" to `lower_bound_resize` (504 on the short side, e.g. 896x504 for 16:9), confidence slider default 10 (percent), filter black/white background off (`app/modules/model_inference.py`, `app/modules/ui_components.py`).

---

## 2. Output fields and conventions

`Prediction` (https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/src/depth_anything_3/specs.py): `depth (N,H,W)`, `conf (N,H,W)`, `extrinsics (N,3,4)`, `intrinsics (N,3,3)`, `processed_images (N,H,W,3) uint8`, `sky`, `is_metric`, `scale_factor`, `gaussians`, `aux`.

- **Resolution**: depth, conf, intrinsics and processed_images are all at the processed resolution (multiple of 14), not the original. To use original-resolution images, scale `K[0,:] *= W0/w`, `K[1,:] *= H0/h` and resize depth with nearest neighbour, as the benchmark does (`bench/datasets/hiroom.py` `_prep_unposed`, `bench/datasets/dtu.py` `_prep_unposed`). With `*_crop` methods you must also undo the crop offset.
- **When you pass intrinsics**, `prediction.intrinsics` is your K after the same resize/crop transform (processed resolution), not your original K (`API` `_align_to_input_extrinsics_intrinsics`: `prediction.intrinsics = intrinsics.numpy()` where `intrinsics` is the preprocessed tensor).
- **Extrinsics**: world-to-camera, OpenCV axes (x right, y down, z forward), shape (N,3,4). README: "opencv w2c or colmap format". Camera-head path: `output.extrinsics = affine_inverse(c2w)`. Ray path: `get_extrinsic_from_camray` returns c2w (R, mean ray origin), then `affine_inverse` gives w2c; the inline comment `# w2c -> c2w` is wrong (`ISSUE 140`).
- **World frame (unposed)**: the reference view chosen by `ref_view_strategy` gets the reference camera token, so the world frame is that view's camera, which with the default `saddle_balanced` is not necessarily input view 0. **[inferred from `vision_transformer.py` reorder logic]** The GLB exporter then re-expresses everything relative to `extrinsics[0]` anyway.
- **World frame (posed)**: inputs are normalized so view 0 is identity and median camera distance is 1 (`API` `_normalize_extrinsics`), but outputs are returned in your original frame when `align_to_input_ext_scale=True`.
- **Depth type**: z-depth, not ray distance. Maintainer: "The predicted depth refers to the distance along the Z-axis" (`ISSUE 127`). The GLB unprojection confirms it: `rays = K_inv @ pix; Xc = rays * depth` (`GLB` `_depths_to_world_points_with_colors`). Ray directions in the ray map are not unit length.
- **Intrinsics from camera head**: principal point is hard-coded to the image center; fx, fy come from two predicted FOVs (`model/utils/transform.py` `pose_encoding_to_extri_intri`: `intrinsics[..., 0, 2] = W / 2`). The ray head estimates a principal point. Users report predicted fx/fy ratios tracking the image aspect ratio (`ISSUE 51`, `ISSUE 179`, both open).
- **Confidence**: `expp1` activation, `conf = 1 + exp(x)` (`model/dualdpt.py`), so values are >= 1 and unbounded. It is a relative score; only percentiles are meaningful (`ISSUE 214`). DA3METRIC-LARGE returns no confidence (`ISSUE 103`, `ISSUE 147`).
- **Units / scale per model**:
  - DA3-SMALL/BASE/LARGE/GIANT (any-view): relative depth; depth and camera translation share one arbitrary scale. Training normalizes GT by "the mean l2 norm of the valid reprojected point maps" (`PAPER` 3.3), so outputs sit near unit scale. **[inferred]**
  - DA3METRIC-LARGE: "focal-normalized" canonical depth. `metric_depth = focal * net_output / 300` with focal in pixels (`README` FAQ, maintainer in `ISSUE 72`). No extrinsics or intrinsics are returned (`ISSUE 222`, config has no `cam_dec`). Because `net_output` is at processed resolution, the focal must be the processed-resolution focal; using the original-resolution focal inflates depth by the resize factor. **[inferred]** This explains `ISSUE 191` (metric result changes with `process_res`).
  - DA3MONO-LARGE: relative depth (direct depth, not disparity per README). Whether it is scale-only or affine-invariant is not stated. **[unverified]**
  - DA3NESTED-GIANT-LARGE(-1.1): meters. The any-view giant predicts depth, poses and intrinsics; the metric branch is converted with `depth * mean(fx,fy)/300` using the giant's predicted intrinsics; a single least-squares scale is fit over pixels with `conf >= median conf`, non-sky, metric depth > 0.01 and depth > 0.001; depth and translations are multiplied by it (`NET` `_apply_depth_alignment`; `utils/alignment.py` `apply_metric_scaling`). `prediction.scale_factor` holds it.
  - With known poses, the final scale comes from your poses (`depth /= scale`), which overrides the nested metric scale. **[inferred]**
- **Sky handling (nested only)**: pixels with metric-branch `sky >= 0.3` get depth set to the 99th percentile of non-sky depth (capped at 200) and conf set to 1.0, which is the minimum possible conf (`NET` `_handle_sky_regions`). The comment says "high confidence"; with `expp1` it is actually the lowest. **[inferred]** `prediction.sky` is not returned for nested (`ISSUE 228`). The alignment step asserts `non_sky_mask.sum() > 10` and crashes if almost everything is classified as sky.

---

## 3. How the official code turns predictions into a point cloud

### GLB (`GLB` `export_to_glb`)

```python
def get_conf_thresh(prediction, sky_mask, conf_thresh, conf_thresh_percentile=10.0, ensure_thresh_percentile=90.0):
    if sky_mask is not None and (~sky_mask).sum() > 10:
        conf_pixels = prediction.conf[~sky_mask]
    else:
        conf_pixels = prediction.conf
    lower = np.percentile(conf_pixels, conf_thresh_percentile)
    upper = np.percentile(conf_pixels, ensure_thresh_percentile)
    conf_thresh = min(max(conf_thresh, lower), upper)
    return conf_thresh
```

- Defaults in `export_to_glb`: `conf_thresh=1.05`, `conf_thresh_percentile=40.0`, `ensure_thresh_percentile=90.0`. The effective threshold is `clamp(1.05, p40, p90)` over all views pooled. Because conf >= 1 and 1.05 is near the floor, this is in practice the 40th percentile: the GLB drops about 40 percent of all pixels. The Gradio UI uses 10 percent.
- Background filters (off by default):
  ```python
  if filter_black_bg:
      prediction.conf[(prediction.processed_images < 16).all(axis=-1)] = 1.0
  if filter_white_bg:
      prediction.conf[(prediction.processed_images >= 240).all(axis=-1)] = 1.0
  ```
  These mutate `prediction.conf` in place.
- Sky: `if getattr(prediction, "sky_mask", None) is not None: set_sky_depth(...)`. `Prediction` has a field named `sky`, not `sky_mask`, so this branch never runs through the API. **[inferred]**
- Per-pixel validity: `np.isfinite(d) & (d > 0) & (conf >= conf_thr)`.
- No depth-edge or normal-based filtering exists. Flying pixels at silhouettes are removed only insofar as they have low confidence.
- Downsampling: uniform random choice to `num_max_points` (1M).
- Frame: points are transformed by `A = T_center @ diag(1,-1,-1,1) @ w2c[0]`: world re-expressed in camera 0, Y and Z flipped to glTF, then recentred on the point median. GLB coordinates are therefore not in `prediction.extrinsics` world coordinates; `A` is stored in `scene.metadata["hf_alignment"]`.

### COLMAP (https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/src/depth_anything_3/utils/export/colmap.py)

- Threshold is a raw percentile over all pixels: `conf_thresh = np.percentile(prediction.conf, conf_thresh_percentile)`.
- Every surviving pixel becomes a 3D point with a one-observation track: tens of millions of points for a few hundred images (`ISSUE 117`).
- Bug: `intrinsic = prediction.intrinsics[fidx]; intrinsic[:1] *= orig_w / w` scales `prediction.intrinsics` in place, so any later use of the same `Prediction` (gs_video, your own code) sees original-resolution intrinsics paired with processed-resolution depth (`ISSUE 174`, open).
- `process_res_method == "crop"` check never matches `upper_bound_crop`, so crop methods hit the `ValueError` branch. **[inferred]**

### Benchmark fusion (what the paper numbers are based on)

- TSDF datasets (HiRoom, ETH3D, 7Scenes, ScanNet++): depth upsampled to original resolution with `cv2.INTER_NEAREST`, intrinsics scaled by the W and H ratios, GT validity masks applied, scale from RANSAC Umeyama on poses, then Open3D `ScalableTSDFVolume` with `depth_scale=1.0`. **No confidence filtering** (`bench/utils.py` `fuse_depth_to_tsdf`, `bench/datasets/hiroom.py`). Parameters (`utils/constants.py`):
  - HiRoom, 7Scenes: voxel 4/512 m (7.8 mm), sdf_trunc 0.04 m, no depth truncation.
  - ETH3D: voxel 0.039 m, trunc 0.2 m.
  - ScanNet++: voxel 0.02 m, trunc 0.15 m, max depth 5 m.
- DTU (object scale): not TSDF. Depth is upsampled to mask resolution (nearest), pixels outside the object mask are zeroed, then MVSNet/GeoMVSNet-style geometric-consistency fusion keeps points reprojected within `DTU_DIST_THRESH = 0.2` in at least `DTU_NUM_CONSIST = 4` views (`bench/datasets/dtu.py`, `constants.py`). The paper says "We adopt the RMBG 2.0 [BiRefNet] to remove meaningless background pixels" (`PAPER` 6.3). In other words the paper's object-scale numbers are for unmasked images in, then the foreground mask applied to predicted depth before fusion.
- Inference in the benchmark uses default `process_res=504`, `upper_bound_resize`, at most 100 frames per scene (`bench/evaluator.py`, `docs/BENCHMARK.md`).

---

## 4. Pose quality, view count, reference view

- Ray head vs camera head, README FAQ for DA3NESTED-GIANT-LARGE, AUC@3:

  | head                             | HiRoom | ETH3D | DTU  | 7Scenes | ScanNet++ |
  | -------------------------------- | ------ | ----- | ---- | ------- | --------- |
  | `ray_head` (`use_ray_pose=True`) | 84.4   | 52.6  | 93.9 | 29.5    | 89.4      |
  | `cam_head` (default)             | 80.3   | 48.4  | 94.1 | 28.5    | 85.0      |

  README: ray head is "generally slightly slower, but more accurate". DTU, the only object dataset, is the one case where the camera head is marginally better. The paper's Table 2 DA3-Giant numbers equal the `cam_head` row, so the paper reports camera-head poses. **[inferred from matching numbers]**

- The paper ablation (Table 6, ViT-L, no camera token) shows depth+ray beats depth+cam by about 2x on AUC3 and that adding a cam head gives no further gain; the cam head exists for speed (`PAPER` 7.2.1).
- View count:
  - Training: for 504x504, number of views sampled uniformly from [2, 18] (`PAPER` 3.3).
  - Benchmark: up to 100 views, DTU uses 49 (recon) and 64 (pose).
  - No official recommended count for object captures was found. **[unverified]**
- Memory and speed, `PAPER` Table 8 (A100 80 GB, 504x336, 32-image scene, per-image speed):

  | model      | max images | speed     |
  | ---------- | ---------- | --------- |
  | DA3-Giant  | 900-1000   | 37.6 FPS  |
  | DA3-Large  | 1500-1600  | 78.37 FPS |
  | DA3-Base   | 2100-2200  | 126.5 FPS |
  | DA3-Small  | 4000-4100  | 160.5 FPS |
  | VGGT (ref) | 400-500    | 34.1 FPS  |

  These assume fused attention. Where SDPA falls back to the math kernel, the full attention matrix is materialized: `ISSUE 269` measured 8.30 GiB for scores alone with ViT-B, 14 views at 378x504 (about 973 tokens per view) on a T4. Global attention memory is quadratic in N x tokens-per-view.

- Reference view: see section 1. `saddle_balanced` is the current default; the paper used `first`; `middle` is suggested for ordered video. Not applied when poses are given.

---

## 5. Checkpoint choice and paper numbers

Licenses: BASE and SMALL Apache 2.0; LARGE, GIANT, NESTED CC BY-NC 4.0 (README table, HF cards). The `DA3-LARGE-1.1` HF card front matter says `apache-2.0` while the README says CC BY-NC (`ISSUE 259`, open). METRIC and MONO are Apache 2.0.

`-1.1` checkpoints: "retrained after fixing a training bug; prefer these refreshed checkpoints ... much better performance for street scenes" (`README`). There is no `DA3-BASE-1.1` or `DA3-SMALL-1.1`. `ISSUE 285` reports `DA3-GIANT` and `DA3-GIANT-1.1` `model.safetensors` have the same SHA-256; not confirmed by maintainers. **[unverified]**

`PAPER` Table 2, pose AUC@3 / AUC@30:

| model     | params | HiRoom      | ETH3D       | DTU         | 7Scenes     | ScanNet++   |
| --------- | ------ | ----------- | ----------- | ----------- | ----------- | ----------- |
| DA3-Giant | 1.10B  | 80.3 / 95.9 | 48.4 / 91.2 | 94.1 / 99.4 | 28.5 / 86.8 | 85.0 / 98.1 |
| DA3-Large | 0.36B  | 58.7 / 94.2 | 32.2 / 86.9 | 70.2 / 96.7 | 29.2 / 86.6 | 60.2 / 94.7 |
| DA3-Base  | 0.11B  | 19.0 / 83.2 | 15.1 / 74.6 | 60.1 / 95.9 | 20.1 / 82.9 | 25.1 / 83.4 |
| DA3-Small | 0.03B  | 9.49 / 75.2 | 8.59 / 62.1 | 30.6 / 91.2 | 14.0 / 78.7 | 10.9 / 71.9 |
| VGGT      | 1.19B  | 49.1 / 88.0 | 26.3 / 80.8 | 79.2 / 99.8 | 23.9 / 85.0 | 62.6 / 95.1 |

`PAPER` Table 3, reconstruction (F1 up; DTU is Chamfer mm, down), without / with GT pose:

| model     | HiRoom      | ETH3D       | DTU (mm)    | 7Scenes     | ScanNet++   |
| --------- | ----------- | ----------- | ----------- | ----------- | ----------- |
| DA3-Giant | 85.1 / 95.6 | 79.0 / 87.1 | 1.85 / 1.85 | 53.5 / 56.5 | 77.0 / 79.3 |
| DA3-Large | 69.5 / 87.1 | 65.8 / 75.2 | 2.08 / 1.23 | 56.3 / 49.2 | 67.9 / 75.7 |
| DA3-Base  | 25.9 / 71.4 | 49.5 / 66.7 | 2.87 / 2.36 | 49.9 / 50.6 | 47.2 / 67.8 |
| DA3-Small | 18.3 / 52.2 | 41.6 / 63.4 | 5.83 / 2.49 | 41.0 / 46.8 | 32.3 / 53.8 |
| VGGT      | 56.7 / 70.2 | 57.2 / 66.7 | 2.05 / 1.44 | 47.9 / 51.4 | 66.4 / 70.7 |

For object scale (DTU): Giant has much better unposed pose (AUC3 94.1 vs 70.2 for Large and 60.1 for Base), and the best unposed Chamfer (1.85 mm). With GT poses, Large is best on DTU (1.23 mm) and Giant does not improve at all (1.85 to 1.85). Base is roughly 1.5x worse than Giant unposed. The paper notes "with pose conditioning, performance gains from scaling model size are smaller than in pose-free models" (`PAPER` 7.1).

Expected DA3-GIANT benchmark output (`docs/BENCHMARK.md`): DTU-64 AUC3 0.9408, DTU Overall 1.7927 mm unposed and 1.7488 mm posed.

Monocular δ1 (`PAPER` Table 4/10): DA3 (any-view, single image) KITTI 95.3, NYU 97.4, ETH3D 98.6; DA3MONO student ETH3D 98.8. Metric (Table 11): DA3-metric ETH3D δ1 0.917, AbsRel 0.104.

Metric training data is driving and indoor (Taskonomy, DIML, DDAD, Argoverse, Lyft, PandaSet, Waymo, ScanNet++, ARKitScenes, Map-free, DSEC, DrivingStereo, Cityscapes) (`PAPER` 4.4). No tabletop data is listed. A user measured relative error "well over 100%" for objects at 0.25 m and under 10 percent at 0.73 m (`ISSUE 244`, community, unverified).

---

## 6. Known issues and pitfalls

- **Resolution mismatch**: outputs are at processed resolution. Pairing processed depth with original K (or the reverse) scales geometry by the resize factor in x and y but not z. fx and fy rescale independently under `*_resize`, so a single uniform scale factor is wrong. See section 2.
- **Metric focal at wrong resolution**: DA3METRIC needs focal at the processed resolution (`ISSUE 191`, `ISSUE 72`).
- **Plain or masked backgrounds**:
  - Maintainer: "our training data contains objaverse dataset, and the background is unsupervised, causing the model to learn invalid depth within this context. You can filter these regions by checking the confidence level." (`ISSUE 33`)
  - Maintainer for a fixed multi-camera object rig: "If matting is available, try setting the background to black. This setup is more consistent with our training conditions for object scenes." and "Use the camera pose as a condition." (`ISSUE 14`)
  - Contradicting report: NESTED-GIANT-LARGE "degrades significantly on no-background samples (e.x. pure black or white background), which affects camera pose estimation" (`ISSUE 232`, open, no maintainer reply; a second user reports the same on NeRF-synthetic white backgrounds).
  - Net: background masking helps the depth of the object but can hurt pose estimation, because the background is where much of the pose signal lives. Untested combination worth trying: black background plus known poses. **[inferred]**
  - The nested sky head may label uniform backgrounds as sky, which forces those pixels to a far constant depth with minimum confidence. **[unverified]**
- **Turntable (object rotates, background and lighting static)**: no official guidance found. DA3 assumes a static scene; "it doesn't handle moving objects natively" (`ISSUE 173`, community). A static background tells the model the camera did not move while the object says it did. Options consistent with the maintainer advice in `ISSUE 14`: mask the background, and/or pass the known orbit poses expressed in the object frame. Do not pass identical extrinsics for every frame (fixed camera); Umeyama then has no baseline (`ISSUE 88` comment). Static lighting moving across the object also violates the multi-view photo consistency the model learned. **[inferred]**
- **Small objects / portrait images**: maintainer says the model "was mainly trained on landscape images, which leads to a performance drop on portrait (vertical) images" (`ISSUE 14`), although training resolutions include 336x504 portrait. Boundary spikes with DA3MONO-LARGE (`ISSUE 279`, open).
- **Known poses making things worse**: almost always a convention error. Needs world-to-camera OpenCV (`ISSUE 169`, `ISSUE 158`, `ISSUE 192`, `ISSUE 46`). Partial poses not supported (`ISSUE 3`). Two views crash Umeyama (`ISSUE 241`). "SVD did not converge" with some posed ScanNet scenes (`ISSUE 245`).
- **Shape mismatch**: input extrinsics are (N,4,4), outputs (N,3,4) (`ISSUE 31`).
- **Gaussian head**:
  - GS breaks when extrinsics are given unless the first input pose is identity (`ISSUE 46`, community workaround).
  - GS not rescaled by the nested metric alignment (`ISSUE 242`).
  - GS means reportedly treat z-depth as ray distance (`ISSUE 247`, community analysis).
  - The code comment in `NET` `_process_gs_head`: "even with provided GT camera poses, we instead use the predicted camera poses for better alignment."
- **Export side effects**: `export_to_colmap` mutates `prediction.intrinsics` (`ISSUE 174`); `export_to_glb` with background filters mutates `prediction.conf`; `export_kwargs={}` is a mutable default that `inference()` writes into, so GLB settings from one call leak into later calls in the same process. **[inferred]**
- **fp16**: `torch.quantile` in the nested alignment and sky code fails under fp16 weights; DA3-blender monkeypatches both to fp32 (https://github.com/xy-gao/DA3-blender/blob/main/operators.py `_patch_nested_alignment_fp16`, `_patch_nested_sky_fp16`). On Turing, bf16 is emulated and pushes SDPA to the math kernel and OOM (`ISSUE 269`).
- **MPS / Apple**:
  - float64 positional embedding broke MPS; fixed by PR `ISSUE 26` (current `head_utils.py` uses float32).
  - xformers and gsplat are CUDA-only dependencies; macOS fixes are in open PRs (`ISSUE 262`, `ISSUE 233`).
  - CPU preprocessing is faster than MPS preprocessing (`ISSUE 123`).
  - Gradio app hard-codes `"cuda" if available else "cpu"`, so it never uses MPS (`app/modules/model_inference.py`).
- **Benchmark pose metric bug**: relative pose computed as `inv(T_i1) @ T_i2` on w2c matrices (`ISSUE 284`, `ISSUE 287`, open). This affects only the repo's own AUC evaluation, not inference.

---

## 7. Feeding DA3 into TSDF fusion or Gaussian splatting

- **Official TSDF recipe** (section 3): nearest-neighbour depth upsampling to original resolution, intrinsics scaled per axis, Open3D ScalableTSDFVolume, `depth_scale=1.0`, voxel about 7.8 mm and trunc about 5 voxels for room-scale metric scenes, external validity masks, no confidence masking. For object scale the repo uses consistency fusion (0.2 threshold, 4 views) with object masks instead of TSDF.
- **Repo Gaussian head**: GS-DPT trained on DL3DV with the backbone frozen, pose-adaptive (`PAPER` 5.2). `gs_ply` export defaults: `prune_by_depth_percent=0.9`, `prune_border_gs=True`, `save_sh_dc_only=True`, `gs_views_interval=1` (`utils/export/gs.py`). The paper's NVS evaluation used 12 context views at 270x480 (`PAPER` Table 5).
- **Community**:
  - DA3-blender: optional YOLO segmentation masks, `min_confidence` 0.5 default, an edge filter toggle on by default, fp16 option with patches (https://github.com/xy-gao/DA3-blender/blob/main/operators.py).
  - ComfyUI-DepthAnythingV3 has multi-view and streaming nodes (https://github.com/PozzettiAndrea/ComfyUI-DepthAnythingV3).
  - Training 3DGS from `export_to_colmap` output is unreliable: too many points and reported crashes (`ISSUE 117`).
  - DA3-Streaming (sliding window plus Sim(3) loop closure) is the official path for long sequences (https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/da3_streaming/README.md).
- No community TSDF example with documented object-scale settings was found. **[unverified]**

---

## 8. Do known intrinsics or poses help?

- **Mechanism**:
  - Poses and intrinsics are encoded as a per-view camera token from (translation, quaternion, fov_h, fov_w) of c2w poses normalized to view 0 with median distance 1 (`model/cam_enc.py`, `model/utils/transform.py` `extri_intri_to_pose_encoding`, `API` `_normalize_extrinsics`).
  - Only the FOV enters the token, so your principal point does not condition the network. It is still used for unprojection because `prediction.intrinsics` becomes your K. **[inferred]**
  - Intrinsics without extrinsics are ignored (section 1).
- **Evidence**:
  - Table 3 "w/ p." (GT poses used for both conditioning and fusion) improves Giant on HiRoom (85.1 to 95.6), ETH3D (79.0 to 87.1), ScanNet++ (77.0 to 79.3), not on DTU (1.85 to 1.85); Large improves DTU (2.08 to 1.23).
  - Table 7 (f, g) isolates conditioning with GT-pose fusion on ViT-L: HiRoom F1 65.8 to 73.8, ETH3D 63.2 to 70.9, DTU CD 3.65 to 2.14 mm, ScanNet++ 62.8 to 65.7, but 7Scenes 58.4 to 46.0. The text says conditioning "consistently" helps, which the 7Scenes column contradicts as extracted from the HTML table. **[unverified: possible column misread]**
  - User report: "inputting the COLMAP intrinsics and extrinsics into the model greatly improves the geometric consistency" (`ISSUE 14`).
- **How to do it right**:
  - Pass both arrays, (N,4,4) world-to-camera OpenCV plus (N,3,3) K at the original image resolution (the input processor rescales K).
  - Use at least 3 distinct, non-collinear camera centers (10 or more enables RANSAC in the scale fit).
  - Keep `align_to_input_ext_scale=True` so depth comes back in your pose units.
  - Expect reference-view selection to be skipped.
  - For the Gaussian head, also make the first pose identity (`ISSUE 46`).

---

## Not verified

- Behaviour of `torch.cuda.is_bf16_supported()` on non-CUDA hosts in the torch versions used with DA3.
- Whether the nested sky head marks plain studio backgrounds as sky.
- Whether DA3-GIANT-1.1 really equals DA3-GIANT (`ISSUE 285`).
- Recommended view count for object captures (no official number).
- Paper Table 7 7Scenes direction.
- Whether DA3MONO-LARGE output is scale-only or affine-invariant.
