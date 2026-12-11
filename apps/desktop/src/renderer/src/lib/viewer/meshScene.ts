import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { viewport as vp } from '../../styles/theme'
import type { MeshFormat } from '../meshFormat'
import { loadMeshArtifact } from '../meshLoading'
import { shouldReframe } from '../viewerFraming'
import { aspectOf } from './aspect'
import { fitCameraTo } from './cameraFit'
import { cloudMaterial, disposeObjectTree, setWireframe, shadedMaterial } from './meshMaterials'
import { sampleMeshPoints } from './meshPoints'

export type ViewMode = 'shaded' | 'wireframe' | 'points'
export type ViewerBackground = 'dark' | 'light'

/** World-space size of one step of the toolbar's point size. */
const SIZE_UNIT = 0.0012
const BG_COLORS: Record<ViewerBackground, number> = {
  dark: vp.background,
  light: vp.backgroundLight,
}

/**
 * What the scene shows and who hears about it. The inputs are getters, read
 * whenever the scene loads or applies a setting, so a rebuild after a lost
 * context always picks up the current values.
 */
export interface MeshSceneOptions {
  /** The artifact bytes, or null for none. */
  data(): Uint8Array | null
  format(): MeshFormat
  /** False for an output that is not three.js geometry (Gaussian splat,
   * COLMAP): the scene shows nothing rather than a misleading dot cloud. */
  previewable(): boolean
  /** A live, still-forming mesh: framed once per live session, then left alone. */
  keepView(): boolean
  mode(): ViewMode
  pointSize(): number
  background(): ViewerBackground
  /** The WebGL context was lost (true), or restored and rebuilt (false). */
  onContextLost(lost: boolean): void
  /** A load started (false), or its bytes could not be parsed (true). */
  onLoadFailed(failed: boolean): void
}

/**
 * The three.js scene behind MeshViewer: renderer, camera, orbit controls, the
 * ground and grid, and the loaded artifact as shaded mesh and/or points. Plain
 * TypeScript with no Vue; the component feeds it through MeshSceneOptions and
 * tells it when an input changed.
 *
 * The constructor throws when WebGL cannot start; nothing is left behind then.
 */
export class MeshScene {
  private renderer: THREE.WebGLRenderer | null = null
  private scene: THREE.Scene | null = null
  private camera: THREE.PerspectiveCamera | null = null
  private controls: OrbitControls | null = null
  private grid: THREE.GridHelper | null = null
  private ground: THREE.Mesh | null = null
  private root: THREE.Group | null = null
  private meshContent: THREE.Object3D | null = null
  private pointsContent: THREE.Points | null = null
  private frameHandle = 0
  private contextLost = false
  // Live-session framing: whether the current live mesh has been framed yet, and
  // the recentering offset it got, reused so updates do not shift under the user.
  private framedThisSession = false
  private liveOffset: THREE.Vector3 | null = null
  private observer: ResizeObserver | null = null
  // Bumped each load(); the GLTF parse callback is async, so it checks this token
  // to ignore a result that a newer load (or a dispose) has superseded.
  private loadToken = 0

  constructor(
    /** The focusable element the canvas goes into; it also drives the keyboard controls. */
    private readonly host: HTMLElement,
    private readonly options: MeshSceneOptions,
  ) {
    try {
      this.initScene()
    } catch (error) {
      this.dispose()
      throw error
    }
  }

  /** Start the render loop. */
  start(): void {
    this.animate()
  }

  /** Stop rendering and free the renderer, the scene, and the loaded content. */
  dispose(): void {
    cancelAnimationFrame(this.frameHandle)
    this.observer?.disconnect()
    this.observer = null
    this.teardownScene()
  }

  /** Replace the shown content with the current artifact. */
  load(): void {
    if (!this.scene || !this.camera || !this.controls) return
    this.disposeContent()
    this.options.onLoadFailed(false)
    if (!this.options.previewable()) return
    const data = this.options.data()
    if (!data) return
    const token = (this.loadToken += 1)

    loadMeshArtifact(data, this.options.format(), {
      makeMeshMaterial: (geometry) => shadedMaterial(geometry),
      makePointsMaterial: (geometry) => cloudMaterial(geometry, this.pointWorldSize()),
      onLoad: (content) => {
        // Ignore a result a newer load or a dispose has superseded.
        if (token !== this.loadToken || !this.scene) return
        this.meshContent = content.mesh
        this.pointsContent = content.points
        this.mount()
      },
      onError: () => {
        if (token !== this.loadToken) return
        this.meshContent = null
        this.pointsContent = null
        this.options.onLoadFailed(true)
      },
    })
  }

  /** A live session started or ended: frame the next mesh afresh. */
  forgetLiveFraming(): void {
    this.framedThisSession = false
    this.liveOffset = null
  }

  /** Frame the content again, as on first load. */
  resetView(): void {
    if (!this.root) return
    this.frame(this.root)
    this.liveOffset = this.root.position.clone()
  }

  /** Show the current view mode: shaded, wireframe, or points. */
  applyMode(): void {
    const mode = this.options.mode()
    if (mode === 'points') {
      this.ensurePoints()
      if (this.meshContent) this.meshContent.visible = false
      if (this.pointsContent) this.pointsContent.visible = true
    } else {
      const wireframe = mode === 'wireframe'
      if (this.meshContent) {
        this.meshContent.visible = true
        setWireframe(this.meshContent, wireframe)
        if (this.pointsContent) this.pointsContent.visible = false
      } else if (this.pointsContent) {
        // Point-cloud-only artifact: always show the points.
        this.pointsContent.visible = true
      }
    }
  }

  /** Resize the points to the current point size. */
  applyPointSize(): void {
    if (!this.pointsContent) return
    const material = this.pointsContent.material as THREE.PointsMaterial
    material.size = this.pointWorldSize()
  }

  /** Paint the current background; the grid and ground show only on dark. */
  applyBackground(): void {
    if (!this.scene || !this.renderer) return
    const background = this.options.background()
    this.scene.background = new THREE.Color(BG_COLORS[background])
    if (this.grid) this.grid.visible = background === 'dark'
    if (this.ground) this.ground.visible = background === 'dark'
  }

  private pointWorldSize(): number {
    return this.options.pointSize() * SIZE_UNIT
  }

  private initScene(): void {
    const el = this.host
    const scene = (this.scene = new THREE.Scene())

    const camera = (this.camera = new THREE.PerspectiveCamera(50, aspectOf(el), 0.001, 100))
    camera.position.set(0.15, 0.12, 0.25)

    const renderer = (this.renderer = new THREE.WebGLRenderer({ antialias: true }))
    renderer.setPixelRatio(window.devicePixelRatio)
    renderer.setSize(el.clientWidth, el.clientHeight)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    el.appendChild(renderer.domElement)
    renderer.domElement.addEventListener('webglcontextlost', this.onContextLost)
    renderer.domElement.addEventListener('webglcontextrestored', this.onContextRestored)

    const key = new THREE.DirectionalLight(0xffffff, 2.4)
    key.position.set(1, 1.6, 1)
    const fill = new THREE.DirectionalLight(0x9aa4ad, 0.7)
    fill.position.set(-1, -0.4, -0.8)
    scene.add(key, fill, new THREE.AmbientLight(0xffffff, 0.45))

    // A recessed ground plane under a measured grid, so the subject sits on a
    // surface rather than floating in a void.
    const ground = (this.ground = new THREE.Mesh(
      new THREE.CircleGeometry(0.45, 64),
      new THREE.MeshBasicMaterial({
        color: vp.ground,
        transparent: true,
        opacity: 0.55,
        side: THREE.DoubleSide,
      }),
    ))
    ground.rotation.x = -Math.PI / 2
    ground.position.y = -0.001
    scene.add(ground)

    this.grid = new THREE.GridHelper(0.4, 8, vp.gridMajor, vp.gridMinor)
    scene.add(this.grid)

    const controls = (this.controls = new OrbitControls(camera, renderer.domElement))
    controls.enableDamping = true
    // Let the focusable canvas host drive the controls from the keyboard: arrow
    // keys pan the view for people navigating without a mouse. dispose() (in
    // teardownScene) detaches these listeners.
    controls.listenToKeyEvents(el)

    if (!this.observer) {
      this.observer = new ResizeObserver(this.onResize)
      this.observer.observe(el)
    }
    this.applyBackground()
  }

  private teardownScene(): void {
    this.disposeContent()
    this.controls?.dispose()
    if (this.renderer) {
      this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost)
      this.renderer.domElement.removeEventListener('webglcontextrestored', this.onContextRestored)
      this.renderer.dispose()
      this.renderer.domElement.remove()
    }
    if (this.ground) {
      this.ground.geometry.dispose()
      ;(this.ground.material as THREE.Material).dispose()
    }
    this.renderer = this.scene = this.camera = this.controls = null
    this.grid = this.ground = this.root = null
  }

  private readonly animate = (): void => {
    this.frameHandle = requestAnimationFrame(this.animate)
    if (this.contextLost) return
    this.controls?.update()
    if (this.renderer && this.scene && this.camera) this.renderer.render(this.scene, this.camera)
  }

  private readonly onResize = (): void => {
    if (!this.renderer || !this.camera) return
    this.camera.aspect = aspectOf(this.host)
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(this.host.clientWidth, this.host.clientHeight)
  }

  private readonly onContextLost = (event: Event): void => {
    // Keep the drawing buffer from being recreated until we rebuild deliberately.
    event.preventDefault()
    this.contextLost = true
    this.options.onContextLost(true)
    cancelAnimationFrame(this.frameHandle)
  }

  private readonly onContextRestored = (): void => {
    // Rebuild the renderer and scene, then reload the current artifact.
    this.teardownScene()
    this.initScene()
    this.contextLost = false
    this.options.onContextLost(false)
    this.load()
    this.animate()
  }

  /** Add the loaded representations to a fresh root, frame it, and apply the mode. */
  private mount(): void {
    if (!this.scene) return
    const root = (this.root = new THREE.Group())
    if (this.meshContent) root.add(this.meshContent)
    if (this.pointsContent) root.add(this.pointsContent)
    if (
      shouldReframe({
        keepView: this.options.keepView(),
        framedThisSession: this.framedThisSession,
      })
    ) {
      this.frame(root)
      this.framedThisSession = true
      this.liveOffset = root.position.clone()
    } else if (this.liveOffset) {
      root.position.copy(this.liveOffset)
    }
    this.scene.add(root)
    this.applyMode()
    this.applyPointSize()
  }

  /**
   * Build the point cloud for a shaded artifact lazily, the first time the user
   * asks for Points. Sampling every vertex is costly on a high-detail mesh, so
   * doing it eagerly on load froze the viewport even for users who never leave
   * shaded mode. Once built it is cached on `root` for the rest of the session.
   */
  private ensurePoints(): void {
    if (this.pointsContent || !this.meshContent || !this.root) return
    this.pointsContent = sampleMeshPoints(this.meshContent, this.root, this.pointWorldSize())
    this.root.add(this.pointsContent)
    this.applyPointSize()
  }

  private frame(object: THREE.Object3D): void {
    if (!this.camera || !this.controls) return
    fitCameraTo(object, this.camera, this.controls)
  }

  private disposeContent(): void {
    if (!this.scene || !this.root) return
    this.scene.remove(this.root)
    disposeObjectTree(this.root)
    this.root = this.meshContent = this.pointsContent = null
  }
}
