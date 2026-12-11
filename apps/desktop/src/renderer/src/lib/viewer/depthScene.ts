import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { viewport as vp } from '../../styles/theme'
import { aspectOf } from './aspect'
import { DEPTH_FRAGMENT_SHADER, DEPTH_VERTEX_SHADER, pointGrid } from './depthCloud'

// Point grid density. Fixed and independent of quality so the geometry is never
// rebuilt; the shader samples the depth texture by uv regardless of its size.
const GRID = 192
const Z_SCALE = 1.2
const POINT_SIZE = 4.0

/**
 * Where the scene gets its frames. The getters are read when the loop runs and
 * when a texture is built, so they always see the depth source's latest buffers.
 */
export interface DepthSceneOptions {
  /** True while the view is showing; the render loop runs only then. */
  active(): boolean
  /** Bumped each time new depth or color is written into the buffers. */
  revision(): number
  /** The depth buffer, `depthSize()` square. Replaced when its size changes. */
  depthData(): Float32Array<ArrayBuffer>
  depthSize(): number
  /** The color buffer, RGBA and `colorSize` square, fixed for the session. */
  colorData: Uint8Array<ArrayBuffer>
  colorSize: number
}

/**
 * The three.js scene behind LiveDepthView: a static grid of points displaced by
 * the depth texture and colored by the camera texture. Per frame it only flags
 * the two textures for upload when the source's revision moved. Plain
 * TypeScript with no Vue; the component tells it when the view is shown and
 * when the depth size changes.
 *
 * The constructor throws when WebGL cannot start; nothing is left behind then.
 */
export class DepthScene {
  private renderer: THREE.WebGLRenderer | null = null
  private scene: THREE.Scene | null = null
  private camera: THREE.PerspectiveCamera | null = null
  private controls: OrbitControls | null = null
  private points: THREE.Points | null = null
  private material: THREE.ShaderMaterial | null = null
  private depthTexture: THREE.DataTexture | null = null
  private colorTexture: THREE.DataTexture | null = null
  private observer: ResizeObserver | null = null
  private frameHandle = 0
  private lastRevision = -1
  private contextLost = false

  constructor(
    private readonly host: HTMLElement,
    private readonly options: DepthSceneOptions,
  ) {
    try {
      this.initScene()
    } catch (error) {
      this.dispose()
      throw error
    }
  }

  /**
   * Start the render loop if the view is active, the context is live, and it is
   * not already running. The loop stops itself when the view hides, so call
   * this again when it shows.
   */
  ensureRenderLoop(): void {
    if (this.frameHandle === 0 && this.options.active() && !this.contextLost) {
      this.frameHandle = requestAnimationFrame(this.animate)
    }
  }

  /** The depth buffer changed size (the quality changed): rebuild its texture.
   * The grid stays put; only the texture is rebuilt. */
  rebuildDepthTexture(): void {
    if (!this.material) return
    this.buildDepthTexture()
    this.material.uniforms.depthMap!.value = this.depthTexture
  }

  /** Stop rendering and free the textures, the point grid, and the renderer. */
  dispose(): void {
    cancelAnimationFrame(this.frameHandle)
    this.frameHandle = 0
    this.observer?.disconnect()
    this.disposeScene()
    this.controls?.dispose()
    if (this.renderer) {
      this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost)
      this.renderer.domElement.removeEventListener('webglcontextrestored', this.onContextRestored)
      this.renderer.dispose()
      this.renderer.domElement.remove()
    }
    this.renderer = this.scene = this.camera = this.controls = null
  }

  private initScene(): void {
    const el = this.host
    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color(vp.background)

    this.camera = new THREE.PerspectiveCamera(50, aspectOf(el), 0.01, 100)
    this.camera.position.set(0, 0, 2.4)

    const renderer = (this.renderer = new THREE.WebGLRenderer({ antialias: true }))
    renderer.setPixelRatio(window.devicePixelRatio)
    renderer.setSize(el.clientWidth, el.clientHeight)
    el.appendChild(renderer.domElement)

    this.controls = new OrbitControls(this.camera, renderer.domElement)
    this.controls.enableDamping = true

    renderer.domElement.addEventListener('webglcontextlost', this.onContextLost)
    renderer.domElement.addEventListener('webglcontextrestored', this.onContextRestored)

    this.buildTextures()
    this.buildGrid()

    this.observer = new ResizeObserver(this.onResize)
    this.observer.observe(el)
  }

  private readonly animate = (): void => {
    // Stop the loop when hidden or after a context loss; ensureRenderLoop resumes.
    if (!this.options.active() || this.contextLost) {
      this.frameHandle = 0
      return
    }
    this.frameHandle = requestAnimationFrame(this.animate)
    const revision = this.options.revision()
    if (revision !== this.lastRevision) {
      this.lastRevision = revision
      if (this.depthTexture) this.depthTexture.needsUpdate = true
      if (this.colorTexture) this.colorTexture.needsUpdate = true
    }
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
    event.preventDefault()
    this.contextLost = true
    cancelAnimationFrame(this.frameHandle)
    this.frameHandle = 0
  }

  private readonly onContextRestored = (): void => {
    // The GL resources are gone; rebuild the textures, material, and point grid,
    // then resume, mirroring MeshScene's recovery.
    this.disposeScene()
    this.buildTextures()
    this.buildGrid()
    this.contextLost = false
    this.ensureRenderLoop()
  }

  private buildTextures(): void {
    this.buildDepthTexture()

    const { colorData, colorSize } = this.options
    const colorTexture = (this.colorTexture = new THREE.DataTexture(
      colorData,
      colorSize,
      colorSize,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    ))
    colorTexture.minFilter = THREE.LinearFilter
    colorTexture.magFilter = THREE.LinearFilter
    colorTexture.colorSpace = THREE.SRGBColorSpace
    colorTexture.needsUpdate = true
  }

  private buildDepthTexture(): void {
    this.depthTexture?.dispose()
    const size = this.options.depthSize()
    const depthTexture = (this.depthTexture = new THREE.DataTexture(
      this.options.depthData(),
      size,
      size,
      THREE.RedFormat,
      THREE.FloatType,
    ))
    // Nearest filtering avoids depending on OES_texture_float_linear for the
    // float depth map, which vertex texture fetch cannot assume.
    depthTexture.minFilter = THREE.NearestFilter
    depthTexture.magFilter = THREE.NearestFilter
    depthTexture.needsUpdate = true
  }

  private buildGrid(): void {
    if (!this.scene) return
    const { positions, uvs } = pointGrid(GRID)
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        depthMap: { value: this.depthTexture },
        colorMap: { value: this.colorTexture },
        zScale: { value: Z_SCALE },
        pointSize: { value: POINT_SIZE * window.devicePixelRatio },
      },
      vertexShader: DEPTH_VERTEX_SHADER,
      fragmentShader: DEPTH_FRAGMENT_SHADER,
    })

    this.points = new THREE.Points(geometry, this.material)
    this.scene.add(this.points)
  }

  private disposeScene(): void {
    if (this.points) {
      this.scene?.remove(this.points)
      this.points.geometry.dispose()
    }
    this.material?.dispose()
    this.depthTexture?.dispose()
    this.colorTexture?.dispose()
    this.points = this.material = this.depthTexture = this.colorTexture = null
  }
}
