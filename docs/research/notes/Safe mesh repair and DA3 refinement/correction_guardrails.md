# Guardrails that stop automatic mesh correction from making a scan worse

Scope: post-scan cleanup, hole filling, smoothing and completion for MONOCLE meshes built by TSDF fusion (depth camera frames, or Depth Anything 3 multi-view depth from a webcam). The app keeps recorded frames, camera poses, per-voxel weights and colour. Researched 2026-12-12. Findings older than 2025 carry their year.

Project context used below (internal, not web): measured DA2/DA3 Small depth is 36 to 68 mm off at object range even when anchored per frame against true depth, with 35 to 60% of pixels within 5% (measured on this project, see docs/FUSION-PLAN.md phase 7 notes). Any depth-consistency tolerance for webcam scans has to be set against that error, not against sensor noise.

## 1. Observation-consistency checks: accept an edit only if it agrees with what the sensors saw

### Takeaway

The best-established guardrail is free-space evidence: a voxel that some camera ray passed through on its way to a measured surface is known empty, and any fill, smoothing bulge or completion that puts surface there contradicts the data. This idea is 30 years old (Curless and Levoy 1996, Davis et al. 2002, Labatut et al. 2009, Jancosek and Pajdla 2011/2014, Kazhdan et al. 2020) and is now the conditioning signal in December 2026 learned completion papers. Published per-edit accept/reject thresholds for post-scan repair do not exist; the closest defensible numbers are COLMAP's fusion consistency defaults (2 px, 1% relative depth, 10 degrees normal) and sensor noise models.

### Cited Findings

Free-space carving and the three voxel states

- Curless and Levoy (1996) label every voxel as unseen, empty, or near-surface. Holes appear where unseen regions meet empty ones. Voxels along each line of sight between the sensor and an observed surface are marked empty ("space carving"). [Stanford, VRIP hole filling section](https://graphics.stanford.edu/papers/volrange/paper_2_levels/gamma-corrected/node4.html)
- Their hole filler extracts a second surface along the empty-to-unseen boundary, in addition to the zero crossing. Many fill patches land in crevices the sensor cannot reach. The unseen/empty transition is discontinuous, so fills are aliased and need filtering. [Stanford, VRIP](https://graphics.stanford.edu/papers/volrange/paper_2_levels/gamma-corrected/node4.html); [VRIP discussion](https://graphics.stanford.edu/papers/volrange/paper_2_levels/gamma-corrected/node7.html)
- A virtual backdrop behind the object (outside the grid) carves extra free space without adding geometry. On the dragon scan, extraneous hole-fill triangles "nearly vanish" with backdrop carving. [VRIP results](https://graphics.stanford.edu/papers/volrange/paper_2_levels/gamma-corrected/node6.html); [SIGGRAPH slides](https://www.cs.hunter.cuny.edu/~ioannis/siggraph_slides_vrip.pdf)
- Davis, Marschner, Garr and Levoy (3DPVT 2002) diffuse the signed distance field into unobserved volume until the zero set closes holes, optionally constrained by known-empty space along scanner sightlines. [Stanford abstract](https://graphics.stanford.edu/papers/holefill-3dpvt02/)
- The authors' slides say the line-of-sight constraint marks seen space as empty and helps enforce correct topology. A course presentation on the paper reports that without the constraint, diffusion seals concave structures and changes topology, and that the constraint itself creates artificial contours at acute scan angles. [Davis et al. slides](https://swap.stanford.edu/was/20151211033644mp_/http:/graphics.stanford.EDU/papers/holefill-3dpvt02/3dpvt2002_5.pdf); [JHU presentation](https://www.cs.jhu.edu/~misha/Fall05/gray.11.21.05.pdf)
- The 2001 tech report claims manifold, non-self-intersecting output with computation kept near holes. The reference implementation (Volfill) is described by its maintainers as not production quality. [TR 2001-07](https://graphics.stanford.edu/papers/holefill-tr-2001-07/); [Volfill](https://www.graphics.stanford.edu/software/volfill/)

Visibility-consistent surface reconstruction

- Labatut, Pons and Keriven (CGF 2009) label Delaunay tetrahedra inside/outside by an energy that scores agreement with soft visibility constraints from lines of sight plus a surface quality term, minimised as an s-t cut. It is robust to noise, undersampling and outliers, avoids the shrinking bias of earlier graph-cut methods, but is interpolatory. [HAL](https://hal-enpc.archives-ouvertes.fr/hal-00712261); [Eurographics DL](https://diglib.eg.org/handle/10.2312/CGF.v28i8pp2275-2290)
- Jancosek and Pajdla (CVPR 2011; 2014 journal) model free space from visibility and put the surface at the free/full interface. Weakly supported surfaces (transparent, reflective, textureless) "reveal themselves through occlusion". The 2011 version changes only the t-edge weights of the Labatut s-t cut. [PMC 2014 article](https://pmc.ncbi.nlm.nih.gov/articles/PMC4897344); [CVPR 2011 record](https://mlanthology.org/cvpr/2011/jancosek2011cvpr-multi); [thesis](https://core.ac.uk/download/47181045.pdf)
- Kazhdan, Chuang, Rusinkiewicz and Hoppe (SGP 2020) add a constraint envelope to Screened Poisson: Dirichlet conditions force the implicit function to zero outside the envelope. The envelope can be a visual hull (silhouettes) and/or a depth hull from RGB-D scans. Plain Screened Poisson produces unwanted surfaces in missing-data regions; the envelope suppresses them. [Princeton project page](https://gfx.cs.princeton.edu/pubs/Kazhdan_2020_PSR/index.php); [Hoppe project page](https://hhoppe.com/proj/envelope/); [PDF](https://www.hhoppe.com/envelope.pdf)

Depth / reprojection consistency thresholds in shipping tools

- COLMAP stereo fusion accepts a pixel into a fused point only if it agrees across views within defaults of max_reproj_error 2.0 px, max_depth_error 0.01 (relative depth difference between measured and projected depth), max_normal_error 10 degrees. Sources are a mirrored copy of fusion.h and a community parameter wiki, not the official manual. [fusion.h mirror](https://huggingface.co/camenduru/ceres-solver/blob/main/include/colmap/mvs/fusion.h); [colmap-parameters wiki](https://github.com/mwtarnowski/colmap-parameters/wiki/StereoFusion)
- COLMAP FAQ: Poisson "typically requires an almost outlier-free input point cloud" and often produces bad surfaces with outliers or large holes; Delaunay meshing is more robust to outliers but less smooth. It mentions visibility-based filtering that removes faces violating free-space constraints. [COLMAP FAQ](https://colmap.github.io/faq.html)
- Open3D Poisson returns a per-vertex density; "A low density value means that the vertex is only supported by a low number of points". Poisson "will also create triangles in areas of low point density" and extrapolates. The docs' example trims vertices below the 0.01 quantile of density, with no recommended absolute threshold. [Open3D surface reconstruction](https://www.open3d.org/docs/release/tutorial/geometry/surface_reconstruction.html)

Sensor noise as the tolerance scale

- Nguyen, Izadi and Lovell (3DIMPVT 2012) measured Kinect lateral and axial noise against distance and surface angle. Lateral noise grows roughly linearly with distance; axial noise grows quadratically with depth. Sources disagree on whether they used Kinect v1 or v2. [3DIMPVT record](https://computer.org/csdl/proceedings-article/3dimpvt/2012/4873a524/12OmNAlvHUP); [TU Wien thesis summary](https://www.cg.tuwien.ac.at/research/publications/2017/koeppel-2016-baa/koeppel-2016-baa-thesis.pdf)
- A 2015 object-modelling paper using this model sets lateral sigma 0.002 and a 60 degree incidence cutoff, weights each observation by angle and distance to depth discontinuities, averages "good" observations across overlapping keyframes and removes inconsistent ones (no numeric rejection threshold given). [arXiv 1505.05643 (2015)](https://ar5iv.labs.arxiv.org/html/1505.05643)
- A Kinect v2 study reports data quality deteriorating quickly above 60 degrees incidence. [Bonn ICAR 2015](https://www.ais.uni-bonn.de/~rodriguez/publications/icar_2015/2015_kinect2.pdf)
- Artec Studio's outlier removal uses a standard-deviation multiplier: 2 for noisier surfaces, 3 for less noisy ones. [Artec Studio 20 data processing](https://docs.artec3d.com/as/20/en/process.html)

Consistency checks in 2026 learned completion

- Complete3D (arXiv, 2 Dec 2026) labels each location observed-surface, observed-free, or unknown from occupancy and free-space masks, and applies preservation losses only in the observed domain. Its appendix lists two ways a consistency check is fooled: depth or pose errors place points on the wrong surface or carve free space through an object (worst for thin structures), and the teacher model produces doubled surfaces that pass scan-consistency filtering. [Complete3D](https://arxiv.org/html/2612.03578v1)
- GenComplete (Chi, Meng, Hladky, Dai, Niessner; arXiv 6 Dec 2026) conditions a pretrained 3D generative prior on the scan's occupied, free and unknown space plus posed RGB images. [GenComplete abstract](https://arxiv.org/abs/2612.09978)

Pose-moving methods (patent rule flag)

- Open3D colour map optimisation (Zhou and Koltun 2014 method) "optimizes 6-dimensional pose of every cameras" by default; non-rigid mode adds image warping. This moves camera poses against the fused mesh and must be opt-in under the owner's rule. [Open3D colour map optimisation](https://www.open3d.org/docs/release/tutorial/pipelines/color_map_optimization.html)

### Inferences

- MONOCLE can run the core check with known poses only, so it stays inside the patent rule: raycast the corrected mesh into each recorded frame at its recorded pose and compare against recorded depth. A corrected surface point that renders in front of a valid recorded depth by more than k sigma(z) sits in space a camera saw through: reject. A point that renders behind recorded depth is merely occluded and is not evidence against it. Nothing here estimates or moves a pose.
- The asymmetry matters: front-violations are proof of error, behind-violations are not. Most published checks (COLMAP fusion) are symmetric because they test agreement between measurements; an edit test should be one-sided for added geometry and two-sided only for geometry that was observed.
- The TSDF only stores reliable free space near the surface (within truncation). Far free space, which is what catches a fill that bulges across a doorway or bridges a handle, needs either the depth-raycast test above or a coarse separate "carved" occupancy grid (Curless-Levoy style, plus a backdrop such as the turntable plane for Ciclop scans). This is inference about Open3D's truncated storage; verify against the sidecar's VoxelBlockGrid configuration.
- Tolerances should be per source. Depth camera: k = 3 times the axial noise at that depth and angle, with frames above 60 degrees incidence excluded from the vote. DA3 webcam: tolerance at least the measured 36 to 68 mm error band, which means depth consistency can only veto gross violations on webcam scans; silhouettes (masks the app already computes) are the more trustworthy free-space evidence there, as in Kazhdan's visual-hull envelope.
- Use a vote, not a single frame: require violations in at least two or three frames from distinct viewpoints before rejecting, so one bad depth frame cannot veto a correct fill. Complete3D's finding that pose errors "carve free space through an object" says the converse too: a wrong pose can make a correct surface look like a violation, so thin features need a stricter vote.
- Kazhdan's envelope constraint maps directly to MONOCLE: build a depth hull or visual hull from recorded frames and clamp Poisson or diffusion fills to it. Open3D's Poisson does not expose envelope constraints; the original PoissonRecon code does (verify its current licence before bundling).

### Gaps

- No paper or tool found that publishes an accept/reject threshold specifically for post-scan repair edits checked against recorded depth. Thresholds above are borrowed from fusion and evaluation.
- The axial noise coefficients of Nguyen et al. 2012 could not be confirmed from an accessible source. A search tool recalled sigma_z = 0.0012 + 0.0019 (z - 0.4)^2 m for angles under 60 degrees; treat as unverified until checked in the original paper.
- No published noise model was found for the Orbbec Astra Pro specifically; the owner's sensor needs its own measurement.
- Photo-consistency as an acceptance test (comparing rendered colour against recorded frames) was not covered by any source found in this pass beyond its use in mesh refinement; no thresholds found.

## 2. Observed versus inferred regions: marking and showing what was measured

### Takeaway

Research has converged on a three-way label (observed surface, observed free space, unknown) and on reporting accuracy separately for observed and unobserved regions; unobserved error runs roughly 1.5 to 2 times observed error in the best December 2026 numbers. Products mostly do not separate the layers: fills are merged into one mesh and the only way back is a global reset or undo. Skanect's colour tools are the clearest shipping example of tracking a per-face "observed" flag.

### Cited Findings

- Complete3D reports Chamfer, precision and recall separately for observed and unobserved regions (8 input views, 10 cm threshold, common visibility mask). ScanNet++: observed CD 0.0565 m vs unobserved 0.0934 m (image-estimated points); 0.0427 vs 0.0831 with a point-cloud prior. Replica: 0.0549 vs 0.0806; 0.0389 vs 0.0706. Unobserved precision/recall sit 3 to 15 points below observed. [Complete3D, Table 2](https://arxiv.org/html/2612.03578v1)
- Complete3D's limitation: several room layouts can fit the visible geometry, so "a plausible completion can differ from the room that was captured". [Complete3D, Appendix C](https://arxiv.org/html/2612.03578v1)
- GenComplete's abstract states the completion of unscanned regions "is plausible but may not match the real scene". It reports Chamfer reductions of 39% (laser), 29% (mobile RGB-D) and 34% (feed-forward RGB reconstructions) against the best baseline; the abstract gives no observed/unobserved split. [GenComplete](https://arxiv.org/abs/2612.09978)
- Zakeri et al. (WACV 2026) predict an SDF plus an uncertainty field from the partial mesh and render the uncertainty as a colour map: low values in confident regions, high values in unobserved ones. [WACV 2026 paper](https://openaccess.thecvf.com/content/WACV2026/papers/Zakeri_Latent_Uncertainty-Aware_Multi-View_SDF_Scan_Completion_WACV_2026_paper.pdf)
- Open3D colours Poisson output by per-vertex density (violet low, yellow high) as its documented way of showing which surface had little point support. [Open3D surface reconstruction](https://www.open3d.org/docs/release/tutorial/geometry/surface_reconstruction.html)
- Skanect tracks which polygons received a colour frame: "Inpaint Colorless" fills colour on polygons that "did not receive a color frame", "Remove Colorless" deletes them. Its only general undo is Mesh > Reset, which returns the mesh to its original state. [Structure support](https://support.structure.io/article/388-what-do-all-of-these-settings-do)
- RealityCapture builds watertight meshes, so fills sit in the same mesh; a staff reply says "this fillings have to be removed in post processing" using Select Marginal Triangles (manually or by threshold) and filtering the selection. [Unreal forums](https://forums.unrealengine.com/t/avoiding-unwanted-filling-in-3d-building-models/1567219)
- Artec Studio's processing algorithms process the selected scans and "replace the original data with the results"; Undo restores the original if the result is bad. No preview mode is described in the docs read. [Artec Studio 20](https://docs.artec3d.com/as/20/en/process.html)
- A US patent describes attaching uncertainty values to mesh nodes, faces or edges and visualising them with colour scaled to the uncertainty, alongside texture. [USPTO 11335059](https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/11335059)

### Inferences

- MONOCLE already has the inputs for an honest per-face label: per-voxel TSDF weight (how much evidence), plus the edit history. A practical scheme: "measured" (weight above a floor), "weakly measured" (low weight), "filled" (created by hole fill or diffusion), "inferred" (created by a learned or symmetry prior). Store it as a per-face attribute and as separate mesh layers so export can include or drop each.
- Show it with both colour and pattern (e.g. hatching or desaturation for filled faces) so it reads in screenshots and for colour-blind users; let the user export "measured only" for inspection or measurement use, matching Javelin's point (section 5) that fills are inappropriate for inspection.
- Report accuracy claims per region in any in-app quality summary, the way Complete3D does, rather than a single global number that lets fills inflate completeness.

### Gaps

- No documentation found for Polycam, itSeez3D or RealityScan showing filled regions in a distinct colour or layer. Searches for Polycam and itSeez3D hole-fill docs returned nothing usable.
- No user study found on whether confidence colouring changes how people trust or edit scans.

## 3. Automatic acceptance metrics and defensible thresholds

### Takeaway

Benchmarks report accuracy (reconstruction to truth), completeness (truth to reconstruction) and their F-score at a distance threshold, always scaled to the scene: ETH3D 1 to 10 cm for rooms and buildings, Complete3D 10 cm for rooms. For an edit check without ground truth, the raw TSDF mesh restricted to measured regions plays the role of truth, and the voxel size or sensor noise sets the threshold. Smoothing must also be checked for shrinkage and detail loss, which product docs warn about but do not quantify.

### Cited Findings

- Tanks and Temples defines precision P(d) as the share of reconstructed points within d of ground truth, recall R(d) as the share of ground-truth points within d of the reconstruction, and F(d) as their harmonic mean; F goes to zero if either does. The reconstruction must first be aligned exactly to ground truth (their Open3D script does this). Per-scene threshold values are in the evaluation code, not the tutorial. [Tanks and Temples tutorial](https://tanksandtemples.org/tutorial/)
- ETH3D (Schoeps et al., CVPR 2017) scores accuracy, completeness and F1 against laser-scan truth at several thresholds; papers report 1, 2, 5 and 10 cm. [Schoeps et al. 2017](https://openaccess.thecvf.com/content_cvpr_2017/papers/Schops_A_Multi-View_Stereo_CVPR_2017_paper.pdf); [PHI-MVS](https://arxiv.org/pdf/2104.06165)
- At 2 cm on ETH3D indoor, COLMAP scores about 91.95 accuracy, 59.65 completeness, 70.41 F1 (aggregator figures; may be stale). [Wizwand leaderboard mirror](https://www.wizwand.com/sota/multi-view-stereo-on-eth3d-high-resolution-multi-view-indoor)
- DTU (Aanaes et al., IJCV 2016) evaluates accuracy and completeness against structured-light scans and ships observability masks with its evaluation code, so unobserved truth is not counted against completeness. [IJCV 2016](https://link.springer.com/content/pdf/10.1007/s11263-016-0902-9.pdf); [DTU dataset page](https://roboimagedata.compute.dtu.dk/?p=36)
- Open3D defines watertight as edge-manifold, vertex-manifold and not self-intersecting, with checks for each. [Open3D mesh](https://www.open3d.org/docs/release/tutorial/geometry/mesh.html)
- Open3D: "The problem with the average and Laplacian filter is that they lead to a shrinkage of the triangle mesh"; Taubin filtering (two Laplacian passes with different lambda) prevents it. [Open3D mesh](https://www.open3d.org/docs/release/tutorial/geometry/mesh.html)
- Skanect: higher smoothing improves the chance of a watertight result but "the more detail will be lost"; the article recommends Low or Medium. [Structure support](https://support.structure.io/article/388-what-do-all-of-these-settings-do)
- Shining3D EinScan: with optimisation set to High, "some details in the data may be lost". [EinScan Libre mesh docs](https://docs.shining3d.com/einscan-libre/1.0.6/en-us/s-generate-mesh/)
- COMPC (ICLR 2025) reports its 2D diffusion priors render thin occluded parts as thicker plausible structures; Complete3D reports thin structures are most at risk from free-space carving errors. Both are evidence that thin features need their own check. [COMPC](https://proceedings.iclr.cc/paper_files/paper/2025/file/804f1fac094d7b751410b50066da3a63-Paper-Conference.pdf); [Complete3D](https://arxiv.org/html/2612.03578v1)
- Davis et al. report topology changes (sealed concavities) from unconstrained diffusion fills (2002). [JHU presentation](https://www.cs.jhu.edu/~misha/Fall05/gray.11.21.05.pdf)
- Complete3D's evaluation uses a 10 cm precision/recall threshold for room-scale scenes. [Complete3D](https://arxiv.org/html/2612.03578v1)

### Inferences

Proposed acceptance gates for MONOCLE (object scale, voxel size v; these are design suggestions built from the sources above, not published values):

- Observed-region fidelity: one-sided distance from raw mesh vertices with TSDF weight above the floor to the corrected mesh. Accept if the 95th percentile is at most 0.5 v and the maximum (Hausdorff) is at most 1 v. Cleanup and fill should leave measured surface where it was.
- Free-space violations: zero corrected-mesh points that render in front of recorded depth by more than 3 sigma(z) in two or more frames (section 1). For webcam DA3 scans substitute silhouette violations: corrected mesh must project inside the recorded object masks.
- Silhouette IoU: per recorded view, IoU of the rendered corrected mesh against the recorded mask should not drop compared with the raw mesh. Report the worst view, not the mean.
- Volume and area: report percentage change. Smoothing that shrinks volume by more than about 1% on a closed object, or any fill that adds area larger than the hole's own patch, should block auto-apply and fall back to preview.
- Normals: report the share of observed-region faces whose normal moved more than 10 degrees (COLMAP's normal tolerance); a high share means detail was smoothed away.
- Topology: compare connected components and Euler characteristic (genus) before and after; a change in genus means a handle or through-hole was closed or opened and needs user confirmation.
- Report all of these in the result panel next to the before/after toggle; F-score at v and 2 v against the raw measured surface is the single summary number that matches benchmark practice.

### Gaps

- DTU's commonly cited 20 mm outlier cutoff could not be confirmed from the sources retrieved.
- No source found that gives silhouette IoU thresholds for accepting a reconstruction or edit.
- No published shrinkage tolerance for smoothing of scanned meshes was found.
- Tanks and Temples per-scene threshold values were not retrieved (they live in the evaluation repository).

## 4. Learned or prior-based completion (symmetry, completion networks, diffusion inpainting, image-to-3D)

### Takeaway

High risk, and the evidence supports saying so. Every completion paper read reports plausible-but-wrong output in unseen regions: class substitution, invented or thickened thin parts, lost fine detail, and run-to-run variation. None measures how often wrong geometry is invented on real scans. Unobserved-region error is roughly 1.5 to 2 times observed-region error even in the strongest December 2026 method. None of the strong models has a verified path to an M1 on macOS 12 within a one-minute job budget, and the main image-to-3D candidates either need Linux plus NVIDIA (TRELLIS) or carry territory-restricted licences (Hunyuan3D). Completion should be opt-in, layered, labelled and never fused back into measured geometry.

### Cited Findings

Failure evidence

- DiffComplete (NeurIPS 2023): errors attributed to generating shapes from frequently seen training patterns and to noisy input. [DiffComplete supplement](https://papers.nips.cc/paper_files/paper/2023/file/ef7bd1f9cbf8a5ab7ddcaccd50699c90-Supplemental-Conference.pdf); [arXiv](https://arxiv.org/pdf/2306.16329)
- SC-Diff (2024): on highly incomplete inputs it completes the shape as another class (table and sofa instead of lamp and cabinet). [SC-Diff](https://arxiv.org/html/2403.12470)
- BridgeShape (2025): misses fine details on very sparse input, fails on a lamp pendant, predicts a sofa for a container. [BridgeShape](https://arxiv.org/html/2506.23205)
- COMPC (ICLR 2025): 2D diffusion priors imagine thin occluded parts as thicker structures. [COMPC](https://proceedings.iclr.cc/paper_files/paper/2025/file/804f1fac094d7b751410b50066da3a63-Paper-Conference.pdf)
- Amodal3R (ICCV 2025; TRELLIS fine-tune for occluded inputs): evaluated with FID/KID/CLIP/P-FID and set-level COV/MMD only, with no accuracy split by visible versus hidden regions, so hidden-region accuracy is shown only qualitatively. Authors state completions on complex or out-of-distribution objects "may fail or lead to unrealistic structures"; trained on 20,627 synthetic assets, mostly furniture; completion is not controllable; sampling gives different completions for the same input. Inference under 10 s per object on an unspecified GPU; weights load from TRELLIS-image-large; no code licence stated in the paper. [Amodal3R](https://arxiv.org/html/2503.13439v1); [HF model page](https://huggingface.co/Sm0kyWu/Amodal3R)
- Complete3D (Dec 2026): unobserved Chamfer 1.5 to 2 times observed (numbers in section 2); doubled surfaces pass scan-consistency filters; about 2.6 to 2.7 minutes per scene on one NVIDIA L40S; trained on four GPUs; no code licence found. [Complete3D](https://arxiv.org/html/2612.03578v1)
- GenComplete (Dec 2026): "plausible but may not match the real scene"; no code linked at time of reading. [GenComplete](https://arxiv.org/abs/2612.09978)

Symmetry priors

- Thrun and Wegbreit (ICCV 2005) detect a hierarchy of symmetries in a partial point cloud and use them to complete unseen surface. Kroemer et al. (2012) report shapes that symmetry-based completion cannot handle but extrusion can. Sung et al. (SIGGRAPH Asia 2015) fall back to database patches when no symmetric counterpart exists. Rumezhak et al. (2022) give a learning-free mirror-symmetry method benchmarked on real scans. [Kroemer et al. 2012](https://www.ias.informatik.tu-darmstadt.de/publications/Kroemer_Humanoids_2012.pdf); [Sung et al. 2015](https://geometry.stanford.edu/lgl_2024/papers/skag-dspsc-15/skag-dspsc-15.pdf); [Rumezhak et al. 2022](https://ar5iv.arxiv.org/html/2201.01858)
- Symmetry completion is patented in the US: US7961934B2, "Probable reconstruction of surfaces in occluded regions by computed symmetry". Expiry was not checked. [Google Patents](https://patents.google.com/patent/US7961934)

Licences and M1 / macOS 12 feasibility

- TRELLIS: models and most code MIT (some submodules such as diffoctreerast and modified FlexiCubes may differ). Requires an NVIDIA GPU with at least 16 GB, CUDA 11.8/12.2, tested only on Linux; no macOS or Apple Silicon mention. [TRELLIS GitHub](https://github.com/microsoft/TRELLIS)
- Hunyuan3D 2.0/2.1: Tencent community licence whose Territory excludes the EU, UK and South Korea; sources conflict on commercial scope. Repo claims macOS support; third-party notes say macOS is CPU/MPS only for shape, texture generation depends on CUDA-only modules, 16 GB for the standard configuration, 24 GB+ for full quality. Community forks add MPS patches for 2.1. [Hunyuan3D-2 GitHub](https://github.com/Tencent/Hunyuan3D-2); [licence](https://huggingface.co/tencent/Hunyuan3D-2/blob/main/LICENSE); [DeepWiki deployment notes](https://deepwiki.com/Tencent/Hunyuan3D-2/8.2-deployment-options); [hunyuan3d-2.1-mac fork](https://raw.githubusercontent.com/VladimirTalyzin/hunyuan3d-2.1-mac/main/README.md)

### Inferences

- None of these can be a default for MONOCLE. TRELLIS and Amodal3R need CUDA on Linux; Hunyuan3D's territory clause is not AGPL-compatible and excludes EU users; Complete3D and GenComplete have no released code or weights found. Running any of them on the owner's M1 now would also break the one-minute job limit.
- Feed-forward image-to-3D is conditioned on images, not on MONOCLE's TSDF free space, so its output can contradict observed free space and must pass the section 1 checks before display. Its scale and pose also have to be registered to the scan; if that registration is done by ICP against the fused model, it is a pose-against-model step and opt-in under the patent rule. Registering the generated object (not the cameras) is a gray area worth flagging to the owner.
- Safest use if ever offered: an opt-in "suggest unseen side" layer, drawn in a distinct style, clipped to unknown space (never overwriting measured or observed-free voxels), with the number of faces and area it adds shown, and excluded from measurement and default export. Mirror-symmetry fill is cheaper and deterministic but still invents geometry and should follow the same rules; check the US7961934 status before shipping it.

### Gaps

- No measured rate of invented geometry on real object scans was found for any method; papers give per-example failure figures, not frequencies.
- No confirmation that Hunyuan3D shape generation runs on macOS 12.7 (versus 13+) with torch MPS.
- Licences for TripoSR, SF3D/SPAR3D and TRELLIS.2 were not retrieved in this pass.
- Expiry of US7961934B2 not checked.

## 5. User-facing patterns in scanning products and what goes wrong

### Takeaway

Products offer the same three knobs: an all-holes watertight switch, a size-limited small-hole fill, and a manual per-hole tool sorted by perimeter. Defaults lean conservative for small holes (EinScan 10 mm perimeter) but watertight modes fill everything. Undo exists but previews and before/after toggles are rarely documented, and several tools overwrite original data. The recurring complaints are fills that invent geometry (sky bridging, back of building closed), auto-repair that destroys parts of a model, and smoothing that erases detail. Vendor and community advice converges on "do not fill big holes, rescan".

### Cited Findings

Artec Studio

- Fusion offers "With radius smaller" (fills holes at or below a set max radius in mm), "All (watertight)", and "By relative radius" (recommended for combined scanners). No default radius values in the docs. [Artec Studio 20](https://docs.artec3d.com/as/20/en/process.html)
- Algorithms replace the original data with results; Undo restores it; each Eraser action creates a history entry. No preview step documented. [Artec Studio 20](https://docs.artec3d.com/as/20/en/process.html)
- Reseller guidance (2022): watertight output "may not be representative of the original part"; radius-limited fill avoids "too much extraneous data"; hole filling is usually inappropriate for inspection. The Fix Holes workbench lists holes by perimeter for per-hole filling. [Javelin Technologies (2022)](https://www.javelin-tech.com/blog/2022/04/3d-scanning-tech-tip-hole-filling-options-in-artec-studio/); [University of Melbourne guide](https://ms-kb.msd.unimelb.edu.au/next-lab/3d-scanning/guides/artec-eva-3d-scanner/fill-holes)
- Studio 14 added bridges: bridge curved edges first, then fill flat remainders. [Hawk Ridge Systems](https://hawkridgesys.com/blog/how-to-fill-holes-with-bridges-in-artec-studio)

Skanect / Structure

- Watertight has four smoothing levels; more smoothing, more detail lost. Fill Holes offers Watertight, Opened Hull (for rooms), Closed Hull, and a "Limit" for the largest hole to fill. Remove Parts deletes parts smaller than a percentage of the largest. Undo is a single Mesh > Reset. [Structure support](https://support.structure.io/article/388-what-do-all-of-these-settings-do)
- Users report stray interior geometry from scanning artefacts that the filler treats as hollow pockets. [Skanect group thread](https://groups.google.com/g/skanect/c/OJtiJd9PiBo)

Shining3D EinScan (for comparison)

- Unwatertight keeps the model "the way it is scanned"; watertight fills all holes. Fill Small Hole defaults to perimeter of 10 mm or less and is hidden in watertight mode; Marker Hole Filling fills holes left by markers; High optimisation can lose detail. No preview or undo described. [EinScan Libre docs](https://docs.shining3d.com/einscan-libre/1.0.6/en-us/s-generate-mesh/)

Revopoint Revo Scan / Revo Studio

- Revo Scan auto-fills small holes; a manual tool detects holes and fills chosen ones; forum users describe flat versus curvature ("tangent") fill types. [Revopoint blog](https://revopoint3d.com/blogs/blog/post-processing-your-mesh-in-revo-scan); [forum: hole filling curve](https://forum.revopoint3d.com/t/hole-filling-options-curve/19126)
- Forum advice on large holes: fill only makes the scan watertight, "Bigger holes should not be closed"; rescan from three angles and merge instead. [Revopoint forum](https://forum.revopoint3d.com/t/filling-in-bigger-holes/26726)

RealityCapture / RealityScan

- Reconstruction is watertight by design; a user's model had sky linking across images and the back of a building filled. Staff answer: remove fills in post with Select Marginal Triangles; changing MaxEdgesCount did not stop automatic filling. [Unreal forums](https://forums.unrealengine.com/t/avoiding-unwanted-filling-in-3d-building-models/1567219)
- Close Holes fills only surface-bound holes, on the whole model or a selection; Check Topology counts holes first. [RealityScan help](https://rshelp.capturingreality.com/en-US/tools/closeholes.htm); [RealityCapture help](https://rchelp.capturingreality.com/en-US/tools/closeholes.htm)

Meshmixer

- Inspector targets holes, non-manifold areas and small disconnected parts; Auto Repair All fixes each issue in sequence; fill modes Minimal, Flat, Smooth (Smooth MVC gives a continuous fill). [Autodesk Meshmixer help (2019)](https://help.autodesk.com/cloudhelp/2019/ENU/MSHMXR/files/GUID-83BC663B-FA1C-46D3-8C2F-82EB6892DFC3.htm); [Formlabs guide](https://formlabs.com/blog/best-stl-file-repair-software-tools/)
- Users: Inspector "removed big part of the model whenever I try", Make Solid "ends up destroying geometry"; on hard cases the repair algorithms fail. Prusa warns auto-repair recalculates all triangles, problematic or not. Experts advise isolating good regions and repairing parts separately. [Autodesk forum](https://forums.autodesk.com/t5/meshmixer/fixing-broken-stl-model/td-p/10077447); [Prusa blog](https://blog.prusa3d.com/repair-3d-models-errors_7529/)
- A mesh-kernel vendor notes automated filling can smooth over real details and produce an inaccurate model (vendor marketing context). [3D Printing Industry / MachineWorks](https://3dprintingindustry.com/news/machineworks-polygonica-software-new-advanced-automated-hole-filling-features-131287/)

### Inferences

- MONOCLE's defaults should match the conservative end of the market and go one step further: small-hole fill on (limit tied to voxel size and checked against free space), watertight off unless the user picks a print export, large holes reported with a "rescan this area" prompt instead of filled. That mirrors Revopoint's and Javelin's advice and avoids RealityCapture's sky-bridging complaint.
- Non-destructive by construction: keep the raw TSDF mesh immutable, store each correction as a step with its parameters, metrics and per-face labels, and offer a before/after toggle and per-step enable sliders. None of the documented products describe a preview; Artec and Skanect overwrite and rely on undo or full reset.
- Meshmixer's "recalculates all triangles" failure is the argument for local edits only: every correction should touch only faces near the defect, so the observed-region fidelity gate in section 3 can pass trivially for untouched areas.

### Gaps

- No official Polycam or itSeez3D documentation on hole filling, defaults, preview or undo was found.
- No systematic review or survey counting how often automatic fills go wrong; evidence is forum anecdotes.
- Revo Studio's own manual was not found; Revopoint details come from Revo Scan docs and forum posts.
