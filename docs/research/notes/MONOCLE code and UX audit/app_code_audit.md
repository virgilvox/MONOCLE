# MONOCLE desktop app code audit (apps/desktop)

Scope: the code quality and correctness of the Electron/Vue app layer at HEAD `01c2cd1`. This builds on `research_notes/MONOCLE models sensors and M1 GPU/architecture_review.md` and doesn't repeat its findings: global cancel, missing intrinsics, hard-coded backend ids, App.vue/capture.ts/MeshViewer size, the per-frame PNG + 250 ms poll transport, and the list of untested composables. Code citations are `path:line`. Paths under `apps/desktop/src/` are shortened to `main/`, `renderer/` (meaning `renderer/src/`), and so on. Claims marked "verified" were reproduced in this session.

## 1. Ranked findings

### Takeaway

I found five confirmed bugs. The worst is that the DA3 pack installer can't currently download `config.json`: Hugging Face now answers with a relative redirect, and the installer passes that straight to `https.get` (verified). The rest are visible correctness problems in the viewers (wrong gamma in the live depth view, the live mesh dropping its vertex colors, and the camera re-framing on every live update) plus an unhandled-`error` crash path on the sidecar stdin. The design problems mostly come down to missing defense in depth (no IPC sender validation, no fuses, a temp-wide read allowlist) and avoidable per-frame CPU work.

### Cited Findings

**Confirmed bugs (highest first)**

1. **DA3 pack install always fails on `config.json` (relative redirect).**
   - `streamToFile` passes `resHeaders.location` straight into `httpsGet` (`main/da3/pack.ts:422-427`).
   - Verified: `curl -I` on the pinned `.../resolve/f4a6c9b.../config.json` returns `HTTP/2 307` with `location: /api/resolve-cache/models/depth-anything/DA3-BASE/...`, a relative path. The same `https.get` redirect logic in Node 22 rejects with `ERR_INVALID_URL Invalid URL`. Script at `redir.mjs`.
   - `model.safetensors` gets an absolute CDN redirect, so only the small file breaks. `config.json` is downloaded first (`pack.ts:50-59,310`), so it fails 3 times (`DOWNLOAD_ATTEMPTS`, `:69,395-396`), and `install()` wipes the tree (`:237`) and rejects.
   - `pack.test.ts` has no redirect or network test (a grep for `redirect|location|https` finds nothing).
   - Fix: `new URL(location, url).toString()`, the standard relative-reference resolution. HTTP allows relative `Location` values ([RFC 9110 sec 10.2.2](https://www.rfc-editor.org/rfc/rfc9110#section-10.2.2), not fetched this session).
2. **The live depth point cloud renders with the wrong gamma (too dark).**
   - The color `DataTexture` is tagged `SRGBColorSpace` (`renderer/components/LiveDepthView.vue:188`), so sampling decodes it to linear.
   - The custom `ShaderMaterial` fragment shader then writes `gl_FragColor` with no `#include <colorspace_fragment>` (`LiveDepthView.vue:85-91`), so linear values reach an sRGB output.
   - The three.js manual: "Custom materials based on ShaderMaterial and RawShaderMaterial have to implement their own output color space conversion". A missing conversion makes "the entire scene ... appear darker" ([three.js color management](https://threejs.org/manual/en/color-management); [forum on ordering tonemapping_fragment then colorspace_fragment](https://discourse.threejs.org/t/tone-mapping-color-issues-with-custom-shadermaterial/77261)).
3. **The live reconstruct mesh loses its vertex colors in the viewer.**
   - The sidecar writes the live PLY with `write_vertex_colors=True` (`sidecar/monocle_sidecar/server.py:181`).
   - The viewer parses a faced PLY into `new THREE.Mesh(geometry, makeMeshMaterial())` (`renderer/lib/meshLoading.ts:61-66`), and `meshMaterial()` is a flat `MeshStandardMaterial` with no `vertexColors: true` (`MeshViewer.vue:359-366`). The color attribute is loaded and then ignored.
   - Points mode does read colors (`MeshViewer.vue:269-280`). That makes shaded vs points inconsistent.
4. **The 3D preview re-frames the camera on every live mesh update.**
   - Each `meshUpdate` replaces `liveMeshData` (`useLiveReconstruction.ts:68-75`), which triggers `load()` (`MeshViewer.vue:85`) -> `mount()` -> `frame(root)`. `frame` resets `camera.position`, `near/far`, and `controls.target` (`MeshViewer.vue:225-234,338-353`).
   - During a live scan the user can't orbit: every update snaps the view back.
   - The fix is to frame only on the first load of a session, or when the `previewHasResult` source changes, not on data refreshes.
5. **An unhandled `'error'` on the sidecar stdin can crash the main process.**
   - `childTransport.send` calls `child.stdin?.write(data)` (`main/sidecar.ts:308-310`), and no `'error'` listener is attached to `child.stdin` anywhere (grep `stdin` in `src/main`).
   - A write after the Python process has died (for example `cancelReconstruct`'s `notify` racing an exit, `sidecar.ts:216-220`) gets EPIPE on the stream. An EventEmitter `'error'` with no listener is thrown ([Node events: error events](https://nodejs.org/api/events.html#error-events), not fetched this session). In Electron's main process that surfaces as an uncaught exception dialog.
   - The `try/catch` in `RpcClient.request` (`packages/protocol/src/client.ts:60-66`) doesn't help, because the error is asynchronous.
   - I didn't reproduce this. The trigger needs a write in the window between the child's death and the `exit` event.

Lower-severity bugs:

6. **A double-click on Start leaks a capture interval and a session.**
   - The Start button is disabled only on `!cameraActive` (`CaptureControls.vue:46`).
   - `toggleScan` awaits `capture.beginScan()` before `scanning` flips (`App.vue:103-120`, `stores/capture.ts:139-148`).
   - A second click in that window runs a second `beginScan` (a second temp session) and a second `startLoop`. `startLoop` overwrites `captureTimer` without clearing the old one (`useCaptureLoop.ts:38-40`), so `stopLoop` can never clear the first interval.
   - Impact is limited, because the shared `grabbing` flag and the `scanning` check gate the orphaned timer (`useCaptureLoop.ts:51`).
7. **Live mesh updates have no ordering or session guard.**
   - `onMeshUpdate` awaits `readArtifact` and assigns whatever resolves last (`useLiveReconstruction.ts:68-75`), so an older, larger PLY can overwrite a newer one.
   - The subscription isn't tied to the `liveSession` token (`:48-50`). Late notes from a cancelled session, which the sidecar only observes between fusion steps (`:20-23`), land in the next session's preview.
   - `MeshUpdateNote` carries `frameCount`, which works as a monotonic guard. Drop any note whose `frameCount` is lower than the one shown.
8. **The timeout check is a string match.**
   - `requestOrRecover` treats any error whose message contains "timed out" as a wedge and kills the sidecar (`sidecar.ts:186-196`). A Python-side error such as an HTTP read "timed out" inside DA3 would also restart the engine.
   - The user-cancel check in the renderer has the same pattern: `/cancel/i.test(message)` (`stores/capture.ts:196,230`, `useLiveReconstruction.ts:64`). A real failure whose text mentions "cancel" is silently swallowed.
   - Use a timeout sentinel class and the RpcError `code` instead.
9. **The live depth worker squashes 16:9 frames to a square.**
   - `createImageBitmap(video, {resizeWidth: size, resizeHeight: size})` (`useLiveDepth.ts:242-246`) and the square grid (`LiveDepthView.vue:217-226`) both drop the aspect ratio.
   - Depth Anything V2's reference preprocessing uses `keep_aspect_ratio=True, ensure_multiple_of=14, resize_method='lower_bound'` ([DA2 dpt.py](https://raw.githubusercontent.com/DepthAnything/Depth-Anything-V2/main/depth_anything_v2/dpt.py)). The preview is fed geometrically distorted input and displayed distorted.
   - With a 16:9 camera at 308 px, the aspect-correct input would be about 546x308 (multiples of 14).

**Design problems (highest first)**

10. **No IPC sender validation.**
    - None of the roughly 25 `ipcMain.handle` handlers check `event.senderFrame` (`main/ipc.ts:33-195`, `main/updater.ts:64-74`).
    - The Electron security checklist item 17 says: "You should always validate incoming IPC messages `sender` property" ([Electron security](https://www.electronjs.org/docs/latest/tutorial/security)).
    - With `will-navigate` blocked (`window.ts:42-45`) and the sandbox on, the risk is low but nonzero: iframes and subframes still get the preload's `ipcRenderer`.
    - A one-line `assertTrustedSender(event)` comparing `new URL(event.senderFrame.url).protocol === 'app:'` (or the dev origin) closes it. The checklist also says to check URLs with a URL parser, not `startsWith` (item 13), which is what `window.ts:43` uses.
11. **No Electron fuses are flipped.**
    - `electron-builder.yml` has no `electronFuses` block, so `runAsNode`, `nodeOptions`, and `nodeCliInspect` stay enabled, and `embeddedAsarIntegrityValidation` and `onlyLoadAppFromAsar` stay disabled.
    - Electron recommends disabling the first three and enabling the last two for most apps ([Electron fuses](https://www.electronjs.org/docs/latest/tutorial/fuses)). `grantFileProtocolExtraPrivileges` can also be turned off, since the app serves from `app://` (`main/index.ts:20-25,90-104`).
    - Because the app spawns Python with `spawn`, not `child_process.fork` (`sidecar.ts:91`), disabling `runAsNode` is safe.
12. **The read/export allowlist is the whole OS temp directory.**
    - `assertUnderTmp` allows any path under `os.tmpdir()` (`main/paths.ts:11-17`), and it guards `ReadArtifact`, `ExportArtifact`, and session ids (`ipc.ts:67,131,151,170`).
    - On macOS, `$TMPDIR` is shared by every process of the user, so a compromised renderer could read other apps' temp files. Session ids are raw temp paths, so `resolve()` will also build dirs for any temp directory (`session.ts:69-73`).
    - `SessionManager.roots` already knows every legitimate root (`session.ts:32,43`). Check membership against it, and hand the renderer opaque ids, the same pattern the media token already uses (`ipc.ts:29-31,105-107`).
13. **`Reveal` accepts any absolute path, which works as an existence oracle** (`ipc.ts:188-195`). Restrict it to paths this process saved (`savedPath` already comes back from `ExportArtifact`, `ipc.ts:164`).
14. **No runtime validation of renderer payloads.**
    - Handlers trust TS types: `backend`, `quality`, `device`, `output`, `maxFrames`, and `defaultName` go to the sidecar or dialogs unchecked (`ipc.ts:73-82,118-122,139-142`). `stageFrame` accepts any size (`session.ts:53-60`).
    - The sidecar may reject bad values. Validating at the trust boundary is cheap (a small schema per channel in `shared/ipc.ts`).
15. **Weak WebGPU detection in the depth worker.**
    - `const hasWebGPU = 'gpu' in navigator` (`workers/depthWorker.ts:107`) picks the fp16 model and `['webgpu','wasm']`. `navigator.gpu` can exist while `requestAdapter()` resolves `null` (blocklisted GPU, headless) ([MDN GPU.requestAdapter](https://developer.mozilla.org/en-US/docs/Web/API/GPU/requestAdapter), not fetched this session).
    - ort then silently falls back to wasm with the fp16 model, which is the exact "unreliable fp16-on-wasm" failure `main/window.ts:69-77` describes.
    - `composables/useGpu.ts:45-53` already does the right check (`requestAdapter() !== null`) but runs on the main thread and isn't passed to the worker.
    - Fix: in the worker, `await navigator.gpu?.requestAdapter()`, and also check `adapter.features.has('shader-f16')` before choosing fp16.
16. **Per-frame CPU readback for the live color texture.**
    - Every video frame does `drawImage(video)` + `getImageData` 256x256 on the main thread, copies into `colorData`, and bumps a Vue ref (`useLiveDepth.ts:232-237`). Then `LiveDepthView` re-uploads the texture (`:258-262`).
    - `THREE.VideoTexture` samples the `<video>` directly on the GPU with no readback ([three.js VideoTexture docs](https://threejs.org/docs/#api/en/textures/VideoTexture), not fetched this session).
    - It also takes the color path out of Vue reactivity (`revision` changes about 30 times a second).
17. **The depth inference path leaves ort's GPU features unused.**
    - The session is created with only `executionProviders` and `externalData` (`depthWorker.ts:140-144`). Preprocessing is a CPU loop over `getImageData` (`:175-186`), and output reads back to CPU (`:196-209`).
    - ort-web documents `preferredOutputLocation: 'gpu-buffer'`, IO binding via `Tensor.fromGpuBuffer`, and `enableGraphCapture`, which requires static shapes with all kernels on the WebGPU EP ([ort WebGPU EP](https://onnxruntime.ai/docs/tutorials/web/ep-webgpu.html)).
    - Readback is unavoidable today because the viewer is a WebGL `WebGLRenderer` (`LiveDepthView.vue:103`), which can't consume a WebGPU buffer.
    - The input shape is static per quality tier (`useLiveDepth.ts:22-26`), so `enableGraphCapture` is the cheapest win to try. It only helps if every DA2 op lands on WebGPU, so measure first.
18. **Exposure/focus "lock" is applied blindly, at the wrong time, and probably not at all on macOS.**
    - `applyConstraints({advanced:[{exposureMode:'manual'},{focusMode:'manual'}]})` runs right after `getUserMedia` (`composables/useCamera.ts:43,63-76`). It doesn't check `track.getCapabilities()`, doesn't wait for auto-exposure to converge, isn't re-applied at scan start, and failures are swallowed with no UI signal.
    - The Image Capture implementation status lists Chrome support for `exposureMode` (Chrome 60) and `focusMode` (Chrome 76) but doesn't break out macOS ([w3c/mediacapture-image status](https://github.com/w3c/mediacapture-image/blob/main/implementation-status.md)). A 2022 report says manual exposure worked in Chrome on Windows, Linux, and Android but not macOS ([webrtcHacks](https://webrtchacks.com/?p=3807)). On the owner's Mac, expect a silent no-op.
    - Sensible practice: query `getCapabilities()`, let auto-exposure settle, read `getSettings().exposureTime`, apply `exposureMode:'manual'` with that value when the scan starts, and show whether the lock took.
19. **Camera constraints allow browser crop/scale.**
    - The capture constraints ask only for `ideal` 1280x720 (`useCamera.ts:33-37`).
    - `resizeMode` "crop-and-scale" lets the UA produce a resolution "downscaled and/or cropped from a higher camera resolution", while "none" means the resolution "is offered by the camera, its driver, or the OS" ([W3C mediacapture-main](https://w3c.github.io/mediacapture-main/#dom-mediatrackconstraintset-resizemode)).
    - For a scanner that will eventually write intrinsics (the architecture review's Q1), a silent crop changes the effective FOV. Request `resizeMode: 'none'`, record `getSettings()` width/height, and write them with the session.
20. **The MeshViewer render loop runs continuously, even when hidden.**
    - `animate()` reschedules `requestAnimationFrame` every frame forever (`MeshViewer.vue:162-167`), with no `active` gate. `LiveDepthView` has a gate, and its own comment explains why: "an ungated loop would drive the GPU continuously in the background" (`LiveDepthView.vue:138-149`).
    - The three.js manual recommends rendering on demand, requesting a frame from OrbitControls' `change` event (which keeps firing during damping) and from resize or content changes ([three.js rendering on demand](https://threejs.org/manual/en/rendering-on-demand)).
    - For a static mesh viewer this is the standard pattern, and it matters on a laptop.
21. **The keyframe capture path polls instead of following frames.**
    - A fixed 200 ms `setInterval` (`useCaptureLoop.ts:13,39`) calls `createImageBitmap(video)` (`CameraView.vue:21-25`), which can grab the same decoded frame twice or land mid-exposure.
    - The live depth path already uses `requestVideoFrameCallback` (`useLiveDepth.ts:262-268`). That callback gives per-frame `mediaTime` and `presentedFrames`, which also produce real timestamps for the session manifest the architecture review proposes.
    - The encoder's comment says "We render off the main thread with an OffscreenCanvas" (`useFrameEncoder.ts:4-6`). The `drawImage` actually runs on the main thread. Only `convertToBlob` is async. A worker that receives the transferred `ImageBitmap` would make the comment true.
    - Transport cost is already fine: bytes go over IPC as a `Uint8Array` via structured clone, not base64 (`stores/capture.ts:158-162` -> `session.ts:53-60`).
22. **Electron 33 is past end of life.**
    - Electron supports the latest three stable majors. 33 shipped in October 2024, so it has long stopped getting Chromium security patches as of December 2026 ([Electron timelines](https://www.electronjs.org/docs/latest/tutorial/electron-timelines), not fetched this session).
    - This matters more than usual here, because the renderer runs WebGPU and onnxruntime-web, both GPU-process attack surface.
    - Constraint: the macOS 11-12 floor. Electron 38 dropped macOS 11 support (general knowledge, not verified). Pick the newest major that still supports the owner's macOS 12.
23. **The DA3 pip install isn't hash-pinned.**
    - Weights are sha256-pinned (`pack.ts:48-59,365-386`), which is good. But `pip install --target ... sidecar[multiview]` and `depth-anything-3==0.1.1` run without `--require-hashes` or a constraints file (`pack.ts:204-226`), so torch and friends resolve to whatever matches the extra's ranges on the day of install.
    - pip's documented answer is hash-checking mode with a fully pinned requirements file ([pip secure installs](https://pip.pypa.io/en/stable/topics/secure-installs/), not fetched this session).
    - It's also a reproducibility issue: two users installing a month apart get different torch builds.
24. **Install/remove of DA3 kills in-flight work.**
    - `Da3Install` and `Da3Remove` call `supervisor.restart()` unconditionally (`ipc.ts:175-186`), which kills any running reconstruct or live session. The rejection reaches the user as "transport closed".
    - Gate it on the supervisor being idle, or defer the restart.

**Nitpicks**

25. `ref<Uint8Array>` for `meshData` and `liveMeshData` (`stores/capture.ts:41`, `useLiveReconstruction.ts:17`) isn't a proxy hazard: Vue's `targetTypeMap` returns `INVALID` for typed arrays, and `createReactiveObject` returns them unwrapped ([vue core reactive.ts](https://raw.githubusercontent.com/vuejs/core/main/packages/reactivity/src/reactive.ts)). `shallowRef` would state the intent and skip the `toReactive` check. `useLiveDepth` already uses `shallowRef` (`:58`).
26. `engine.logs` rebuilds a 200-element array on every log line (`stores/engine.ts:33-35`). Sidecar stderr is forwarded per chunk (`sidecar.ts:99-101`), so a chatty torch import churns the array. Use a ring buffer or `shallowRef` plus `triggerRef`.
27. `varianceOfLaplacian` pushes about 25k numbers into a `number[]` per evaluated frame (`useKeyframeGate.ts:81-89`). A two-pass sum over the `Float32Array` (or Welford) needs no allocation.
28. `buildPoints` builds `number[]` arrays over every vertex (`MeshViewer.vue:259-284`). For a 400k-triangle mesh, preallocate `Float32Array(count*3)`.
29. `loadMeshArtifact` copies the buffer again with `bytes.buffer.slice` (`lib/meshLoading.ts:42-45`). The IPC result already owns its buffer, so the copy is only needed when `byteOffset != 0`.
30. Large artifacts travel main -> renderer as one IPC buffer (`ipc.ts:167-172`). A read-only `app://artifact/<opaque-id>` route through the existing `protocol.handle` (`index.ts:90-104`) would let `GLTFLoader.load(url)` stream it, and keeps paths out of the renderer.
31. `will-quit` calls `void supervisor.stop()` (`index.ts:112-115`). The 2 s SIGKILL fallback in `killChild` (`sidecar.ts:239-242`) can't fire after the process exits, so a Python child ignoring SIGTERM in a native op could be orphaned. Consider `event.preventDefault()`, then await the exit with a short timeout, then `app.exit()`.
32. `autoInstallOnAppQuit = true` (`updater.ts:34`) sits beside a comment saying it "never ... installs on its own" (`updater.ts:20-22`). After a user-requested download, quitting installs. That's fine, but the comment should say so.
33. The worker assumes output dims equal input dims (`depthWorker.ts:199-209` copies `plane` values regardless of `width*height`). A model whose output resolution differs would be silently mis-sampled. Assert `width*height === plane`.
34. The keyframe gate returns `reason:'too-blurry'` when the 2D context is unavailable (`useKeyframeGate.ts:104-106`), which misreports an internal failure as user guidance.

### Inferences

- Bug 1 means the shipped "Install DA3" button fails for every user today, independent of platform support. It's the single most urgent fix, and a test with a fake server returning a relative 307 would lock it down.
- Bugs 2 to 4 all live in the two viewers, which have zero tests (the architecture review already notes MeshViewer is untested). Extracting the pure parts (material choice per format and attributes, a "should reframe" decision, the shader source) into `lib/` would make them unit-testable in the existing `environment: 'node'` vitest setup (`vitest.config.ts`).
- The security posture is above average for Electron: sandbox, contextIsolation, no nodeIntegration, CSP, a custom protocol with containment, a denied window.open, navigation blocking, a permission handler, and dialog tokens. The gaps are the checklist items that take one line each (sender validation, fuses), plus the over-broad temp allowlist.

### Gaps

- I didn't run the app, so bugs 2 to 4 are established by reading code against three.js r169 semantics, not by screenshot.
- I didn't confirm Electron 33's Chromium behavior for `exposureMode` on macOS 12 with the owner's camera. The current macOS support status in Chromium isn't documented in any source I found (the newest is 2023).
- I didn't measure the time split of the live depth loop (preprocess vs inference vs readback vs texture upload), so the payoff ranking of items 16 and 17 is an estimate.
- Whether the IncomingMessage in Electron 33's Node 20 emits `'error'` on a premature socket close mid-body (affecting `pack.ts:454-457` resume behavior) wasn't checked.

## 2. Error handling and cancellation, end to end

### Takeaway

Failures are mostly caught and humanized (`lib/errors.ts`), but cancellation and error classification are stringly typed throughout. The renderer has no notion of which job a cancel or error belongs to.

### Cited Findings

- Error classification is by message substring: `includes('timed out')` (`sidecar.ts:187`), `/cancel/i` (`stores/capture.ts:196,230`, `useLiveReconstruction.ts:64`), and `/cancel|abort/i` (`lib/errors.ts:54-56`). The humanizer then strips Electron's `Error invoking remote method` wrapper with a regex (`lib/errors.ts:10-24`). That wrapper format is Electron-internal and not a stable contract.
- Electron's `ipcRenderer.invoke` serializes only the error message across the boundary, which is why codes are lost (general knowledge of Electron's invoke behavior, not verified this session). Returning `{ok:false, code, message}` results instead of throwing preserves `RpcError.code` (`packages/protocol/src/client.ts:21-30`).
- After a reconstruct timeout, main kills and restarts the sidecar (`sidecar.ts:192-196`). Other in-flight requests reject with "transport closed" (`client.ts:52`), which the renderer shows as a generic failure (`errors.ts:44-45`).
- `importMedia` chains straight into `runReconstruction` (`stores/capture.ts:236`). A cancel pressed between the two (the import finished, the reconstruct not yet sent) is lost.
- DA3 install cancellation is solid: an AbortController threads through pip and the HTTP stream, and the partial tree is removed (`pack.ts:191-192,234-238,247-249,267-270,420`).

### Inferences

- A per-job id, plus a typed error union in `shared/ipc.ts`, removes all the regexes. That pairs with the per-job sidecar cancel the architecture review proposes (its step 9).

### Gaps

- I didn't check how the sidecar labels a cancel (message text vs code) on the Python side.

## 3. Tests: what exists and what meaningful paths are missing (beyond the architecture review's list)

### Takeaway

App tests cover pure libs, the capture store's settings logic, and main-process units (session, sidecar supervisor, DA3 integrity/pack/support, python resolution). Nothing covers the network path that is actually broken, and nothing covers the viewers or the worker protocol.

### Cited Findings

- Test files: 19 under `apps/desktop/src` (`git ls-files | grep test.ts`), run in `environment: 'node'` (`vitest.config.ts`).
- `stores/capture.test.ts` covers only overrides, recommendation gating, and device/output (its `describe` blocks at `:9,98,130,187`). `beginScan`, `endScan`, `runReconstruction`, `importMedia`, and the cancel/error mapping have no tests.
- `sidecar.test.ts` mocks `stdin = { write: vi.fn() }` (`:22`), so the EPIPE path (bug 5) can't appear.
- No test for `paths.ts`/`assertUnderTmp`, for `registerAppProtocol` traversal containment (`index.ts:90-104`), or for `window.ts` navigation and open handlers.

### Inferences

Highest-value additions, in order:

1. A `downloadPinnedFile` test against a local HTTP server with a relative 307, a 200-ignoring-Range, a mid-body drop, and a hash mismatch.
2. Transport `send` after the child exits must not throw.
3. A `useLiveDepth` worker-protocol test with a fake Worker (inFlight never sticks, restart budget, recycle size check).
4. `useCaptureLoop` double start and stop during encode.
5. Live mesh-update ordering.
6. IPC guard tests for `assertUnderTmp` and a future sender check.

### Gaps

- I didn't run the suites, so pass/fail state is unknown.
