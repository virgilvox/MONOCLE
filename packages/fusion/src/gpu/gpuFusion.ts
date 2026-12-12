/**
 * The live fusion engine on WebGPU: the same steps as the CPU reference
 * (`fromRawDepth`, `removeDepthEdges`, `pixelConfidence`, `integrate`,
 * `raycast`, `extractSurfaceNets`) as compute kernels over one packed volume.
 *
 * The caller owns the device and should request it with the adapter's
 * maximum buffer limits: a 256^3 volume is 64 MiB, its mesh cell index
 * another 64 MiB, and 384^3 passes the default 128 MiB binding limit.
 *
 * With `colour`, the volume also keeps a colour per voxel (another 4 bytes
 * each) from frames that come with a colour image registered to the depth,
 * and meshes carry a colour per vertex.
 *
 * Nothing here waits on the GPU per frame. `integrate` and `preview` only
 * encode and submit; reads (`readVolume`, `extractMesh`, ...) are for tests
 * and for finishing a scan.
 */

import type { DepthInput } from '../camera/depthInput'
import type { Intrinsics } from '../camera/intrinsics'
import type { Mat4 } from '../math/mat4'
import type { MeshData } from '../mesh/surfaceNets'
import type { FrameColour } from '../track/handheld/handheldSession'
import {
  type FusionBackend,
  frameIntrinsics,
  type MeshRequest,
  type TurntableCrop,
} from '../session/backend'
import { type GridSpec, voxelCount } from '../volume/grid'
import type { IntegrateOptions } from '../volume/tsdfVolume'
import {
  CAMERA_BYTES,
  CROP_BYTES,
  FRAME_BYTES,
  GRID_BYTES,
  MESH_BYTES,
  packCamera,
  packCrop,
  packFrame,
  packGrid,
  packMesh,
} from './uniforms'
import { CONFIDENCE_WGSL, CONVERT_WGSL, CROP_WGSL, EDGES_WGSL } from './wgsl/frame'
import { CLEAR_VOLUME_WGSL, INTEGRATE_WGSL } from './wgsl/integrate'
import { RAYCAST_WGSL } from './wgsl/raycast'
import { SURFACE_CELLS_WGSL, SURFACE_QUADS_WGSL } from './wgsl/surfaceNets'

export interface GpuFusionOptions {
  grid: GridSpec
  /** The depth camera, at the size frames arrive in. */
  camera: Intrinsics
  depth: DepthInput
  fuse: IntegrateOptions
  /** Keep a colour per voxel from frames that come with colour. */
  colour?: boolean
}

/** See `GpuFusion.trackingLink`. */
export interface TrackingLink {
  device: GPUDevice
  camera: Intrinsics
  grid: GridSpec
  truncation: number
  /** The frame in metres, before edge removal. */
  depth: GPUBuffer
  /** The frame's colour, RGBA8 per pixel, when it came with one. */
  colourFrame: GPUBuffer
  volume: GPUBuffer
  gridUniform: GPUBuffer
  cameraUniform: GPUBuffer
  /**
   * Write a raw frame, its colour if any, and the camera uniform (at `pose`)
   * for the next submit.
   */
  upload(raw: Uint16Array, pose: Mat4, colour?: FrameColour): void
  encodePrepare(pass: GPUComputePassEncoder): void
  encodeIntegrate(pass: GPUComputePassEncoder): void
}

export interface MeshOptions extends MeshRequest {
  maxVertices?: number
  maxTriangles?: number
}

interface Preview {
  k: Intrinsics
  depth: GPUBuffer
  image: GPUTexture
  bind: GPUBindGroup
}

const S = () => GPUBufferUsage

type Kernel =
  | 'convert'
  | 'edges'
  | 'crop'
  | 'confidence'
  | 'integrate'
  | 'clear'
  | 'raycast'
  | 'cells'
  | 'quads'

const KERNELS: Record<Kernel, string> = {
  convert: CONVERT_WGSL,
  edges: EDGES_WGSL,
  crop: CROP_WGSL,
  confidence: CONFIDENCE_WGSL,
  integrate: INTEGRATE_WGSL,
  clear: CLEAR_VOLUME_WGSL,
  raycast: RAYCAST_WGSL,
  cells: SURFACE_CELLS_WGSL,
  quads: SURFACE_QUADS_WGSL,
}

export class GpuFusion implements FusionBackend {
  readonly grid: GridSpec
  readonly camera: Intrinsics
  private readonly fuse: IntegrateOptions
  private readonly device: GPUDevice
  private readonly pipelines: Record<Kernel, GPUComputePipeline>
  private readonly raw: GPUBuffer
  private readonly depthA: GPUBuffer
  private readonly depthB: GPUBuffer
  private readonly confidence: GPUBuffer
  private readonly volume: GPUBuffer
  private readonly colourFrame: GPUBuffer
  /** A colour per voxel, or one word when the volume keeps none. */
  private readonly colourVolume: GPUBuffer
  readonly keepsColour: boolean
  private readonly cameraUniform: GPUBuffer
  private readonly gridUniform: GPUBuffer
  private readonly frameUniform: GPUBuffer
  private readonly previewCamera: GPUBuffer
  private readonly rayUniform: GPUBuffer
  private readonly cropUniform: GPUBuffer
  private readonly frameBinds: Record<
    'convert' | 'edges' | 'crop' | 'confidence' | 'integrate',
    GPUBindGroup
  >
  private readonly clearBind: GPUBindGroup
  private preview: Preview | null = null
  private mesh: { cellVertex: GPUBuffer; counters: GPUBuffer } | null = null

  static async create(device: GPUDevice, options: GpuFusionOptions): Promise<GpuFusion> {
    const names = Object.keys(KERNELS) as Kernel[]
    const compiled = await Promise.all(
      names.map((label) =>
        device.createComputePipelineAsync({
          label,
          layout: 'auto',
          compute: {
            module: device.createShaderModule({ label, code: KERNELS[label] }),
            entryPoint: 'main',
          },
        }),
      ),
    )
    const pipelines = Object.fromEntries(names.map((name, i) => [name, compiled[i]]))
    return new GpuFusion(device, options, pipelines as Record<Kernel, GPUComputePipeline>)
  }

  private constructor(
    device: GPUDevice,
    options: GpuFusionOptions,
    pipelines: GpuFusion['pipelines'],
  ) {
    this.device = device
    this.grid = options.grid
    this.camera = options.camera
    this.fuse = options.fuse
    this.keepsColour = options.colour === true
    this.pipelines = pipelines
    const pixels = options.camera.width * options.camera.height
    const buffer = (label: string, size: number, usage: number) =>
      device.createBuffer({ label, size: Math.max(16, Math.ceil(size / 4) * 4), usage })
    this.raw = buffer('raw depth', pixels * 2, S().STORAGE | S().COPY_DST)
    this.depthA = buffer('depth', pixels * 4, S().STORAGE | S().COPY_SRC)
    this.depthB = buffer('depth, edges removed', pixels * 4, S().STORAGE | S().COPY_SRC)
    this.confidence = buffer('confidence', pixels * 4, S().STORAGE | S().COPY_SRC)
    this.volume = buffer('volume', voxelCount(options.grid) * 4, S().STORAGE | S().COPY_SRC)
    this.colourFrame = buffer('colour frame', pixels * 4, S().STORAGE | S().COPY_DST)
    this.colourVolume = buffer(
      'colour volume',
      this.keepsColour ? voxelCount(options.grid) * 4 : 4,
      S().STORAGE | S().COPY_SRC,
    )
    this.cameraUniform = buffer('camera', CAMERA_BYTES, S().UNIFORM | S().COPY_DST)
    this.gridUniform = buffer('grid', GRID_BYTES, S().UNIFORM | S().COPY_DST)
    this.frameUniform = buffer('frame', FRAME_BYTES, S().UNIFORM | S().COPY_DST)
    this.previewCamera = buffer('preview camera', CAMERA_BYTES, S().UNIFORM | S().COPY_DST)
    this.rayUniform = buffer('ray', 16, S().UNIFORM | S().COPY_DST)
    this.cropUniform = buffer('crop', CROP_BYTES, S().UNIFORM | S().COPY_DST)
    device.queue.writeBuffer(this.gridUniform, 0, packGrid(options.grid))
    device.queue.writeBuffer(this.frameUniform, 0, packFrame(options.depth, options.fuse))
    const rp = new ArrayBuffer(16)
    new Float32Array(rp)[0] = options.fuse.truncation
    new Uint32Array(rp)[1] = 4096
    device.queue.writeBuffer(this.rayUniform, 0, rp)

    const bind = (pipeline: GPUComputePipeline, resources: GPUBindingResource[]) =>
      device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: resources.map((resource, binding) => ({ binding, resource })),
      })
    const b = (buf: GPUBuffer): GPUBindingResource => ({ buffer: buf })
    const cam = b(this.cameraUniform)
    const frame = b(this.frameUniform)
    this.frameBinds = {
      convert: bind(pipelines.convert, [cam, frame, b(this.raw), b(this.depthA)]),
      edges: bind(pipelines.edges, [cam, frame, b(this.depthA), b(this.depthB)]),
      crop: bind(pipelines.crop, [cam, b(this.cropUniform), b(this.depthB)]),
      confidence: bind(pipelines.confidence, [cam, frame, b(this.depthB), b(this.confidence)]),
      integrate: bind(pipelines.integrate, [
        cam,
        b(this.gridUniform),
        frame,
        b(this.depthB),
        b(this.confidence),
        b(this.volume),
        b(this.colourFrame),
        b(this.colourVolume),
      ]),
    }
    this.clearBind = bind(pipelines.clear, [
      b(this.gridUniform),
      b(this.volume),
      b(this.colourVolume),
    ])
    this.reset()
  }

  /** Empty the volume. */
  reset(): void {
    const encoder = this.device.createCommandEncoder({ label: 'reset' })
    const pass = encoder.beginComputePass()
    pass.setPipeline(this.pipelines.clear)
    pass.setBindGroup(0, this.clearBind)
    pass.dispatchWorkgroups(...this.voxelGroups())
    pass.end()
    this.device.queue.submit([encoder.finish()])
  }

  /**
   * Fuse one raw frame (`camera.width * camera.height` values in the input's
   * units) seen from `pose`, camera to volume. With `crop`, pixels outside
   * the turntable's cylinder are dropped after edge removal. `colour`, for a
   * volume that keeps it, is the frame's RGBA registered to the depth.
   */
  integrate(
    raw: Uint16Array,
    pose: Mat4,
    crop?: TurntableCrop,
    k?: Intrinsics,
    colour?: FrameColour,
  ): void {
    this.upload(raw, pose, k, colour)
    if (crop) {
      this.device.queue.writeBuffer(this.cropUniform, 0, packCrop(crop.axis, crop.cylinder))
    }
    const encoder = this.device.createCommandEncoder({ label: 'integrate' })
    const pass = encoder.beginComputePass({ label: 'frame and integrate' })
    this.encodePrepare(pass, Boolean(crop))
    this.encodeIntegrate(pass)
    pass.end()
    this.device.queue.submit([encoder.finish()])
  }

  /**
   * The buffers and passes the GPU tracker shares with this engine, so a
   * tracked frame is converted once and fused at the pose the GPU solved for
   * without a trip through the CPU. Internal to the package.
   */
  trackingLink(): TrackingLink {
    return {
      device: this.device,
      camera: this.camera,
      grid: this.grid,
      truncation: this.fuse.truncation,
      depth: this.depthA,
      colourFrame: this.colourFrame,
      volume: this.volume,
      gridUniform: this.gridUniform,
      cameraUniform: this.cameraUniform,
      upload: (raw, pose, colour) => this.upload(raw, pose, undefined, colour),
      encodePrepare: (pass) => this.encodePrepare(pass, false),
      encodeIntegrate: (pass) => this.encodeIntegrate(pass),
    }
  }

  private upload(raw: Uint16Array, pose: Mat4, k?: Intrinsics, colour?: FrameColour): void {
    const { width, height } = this.camera
    if (raw.length !== width * height) {
      throw new Error(`depth frame has ${raw.length} values, expected ${width}x${height}`)
    }
    if (colour && colour.length !== width * height * 4) {
      throw new Error(`colour frame is ${colour.length} bytes, expected ${width}x${height} RGBA`)
    }
    this.writeRaw(raw)
    if (colour) {
      const bytes = colour.buffer as ArrayBuffer
      this.device.queue.writeBuffer(
        this.colourFrame,
        0,
        bytes,
        colour.byteOffset,
        colour.byteLength,
      )
    }
    // A frame's colour is fused only where the volume keeps colour; the
    // tracker reads the colour frame either way.
    const fusesColour = colour !== undefined && this.keepsColour
    this.device.queue.writeBuffer(
      this.cameraUniform,
      0,
      packCamera(frameIntrinsics(this.camera, k), pose, fusesColour),
    )
  }

  /** Convert, remove edges, optionally crop, and grade each pixel's confidence. */
  private encodePrepare(pass: GPUComputePassEncoder, crop: boolean): void {
    const { width, height } = this.camera
    const pixelGroups: [number, number] = [Math.ceil(width / 8), Math.ceil(height / 8)]
    const steps = crop
      ? (['convert', 'edges', 'crop', 'confidence'] as const)
      : (['convert', 'edges', 'confidence'] as const)
    for (const step of steps) {
      pass.setPipeline(this.pipelines[step])
      pass.setBindGroup(0, this.frameBinds[step])
      pass.dispatchWorkgroups(...pixelGroups)
    }
  }

  private encodeIntegrate(pass: GPUComputePassEncoder): void {
    pass.setPipeline(this.pipelines.integrate)
    pass.setBindGroup(0, this.frameBinds.integrate)
    pass.dispatchWorkgroups(...this.voxelGroups())
  }

  /**
   * Render the fused surface from `pose` with pinhole `k` into the preview
   * texture (rgba8unorm, `k.width` x `k.height`), returned for display.
   */
  renderPreview(pose: Mat4, k: Intrinsics): GPUTexture {
    const preview = this.previewFor(k)
    this.device.queue.writeBuffer(this.previewCamera, 0, packCamera(k, pose))
    const encoder = this.device.createCommandEncoder({ label: 'preview' })
    const pass = encoder.beginComputePass({ label: 'raycast' })
    pass.setPipeline(this.pipelines.raycast)
    pass.setBindGroup(0, preview.bind)
    pass.dispatchWorkgroups(Math.ceil(k.width / 8), Math.ceil(k.height / 8))
    pass.end()
    this.device.queue.submit([encoder.finish()])
    return preview.image
  }

  /** Depth of the last preview, metres along the camera axis, 0 where nothing was hit. */
  async readPreviewDepth(): Promise<Float32Array> {
    if (!this.preview) return new Float32Array(0)
    const { k, depth } = this.preview
    return new Float32Array(await this.read(depth, k.width * k.height * 4))
  }

  /** The last frame after conversion and edge removal, and its confidence. */
  async readFrame(): Promise<{ depth: Float32Array; confidence: Float32Array }> {
    const bytes = this.camera.width * this.camera.height * 4
    const [depth, confidence] = await Promise.all([
      this.read(this.depthB, bytes),
      this.read(this.confidence, bytes),
    ])
    return { depth: new Float32Array(depth), confidence: new Float32Array(confidence) }
  }

  /** The volume as f32 distance (normalised) and weight, in `TsdfVolume`'s layout. */
  async readVolume(): Promise<{ tsdf: Float32Array; weight: Float32Array }> {
    const n = voxelCount(this.grid)
    const packed = new Uint32Array(await this.read(this.volume, n * 4))
    const tsdf = new Float32Array(n)
    const weight = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      tsdf[i] = halfToFloat(packed[i] & 0xffff)
      weight[i] = halfToFloat(packed[i] >>> 16)
    }
    return { tsdf, weight }
  }

  /**
   * The colour volume: per voxel pack4x8unorm(r, g, b, observations / 255),
   * 0 where no colour was seen. Empty when the volume keeps no colour.
   */
  async readColour(): Promise<Uint32Array> {
    if (!this.keepsColour) return new Uint32Array(0)
    return new Uint32Array(await this.read(this.colourVolume, voxelCount(this.grid) * 4))
  }

  /**
   * Mesh the volume on the GPU and read back only the mesh. A volume that
   * keeps colour gives each vertex the colour of its cell's corners, weighted
   * by how often each was seen; a vertex no colour reached is mid grey.
   */
  async extractMesh(options: MeshOptions = {}): Promise<MeshData> {
    const maxVertices = options.maxVertices ?? 1 << 21
    const maxTriangles = options.maxTriangles ?? 1 << 22
    const n = voxelCount(this.grid)
    if (!this.mesh) {
      this.mesh = {
        cellVertex: this.device.createBuffer({
          label: 'cell vertex',
          size: n * 4,
          usage: S().STORAGE | S().COPY_DST,
        }),
        counters: this.device.createBuffer({
          label: 'mesh counters',
          size: 16,
          usage: S().STORAGE | S().COPY_SRC | S().COPY_DST,
        }),
      }
    }
    const { cellVertex, counters } = this.mesh
    const meshUniform = this.device.createBuffer({
      size: MESH_BYTES,
      usage: S().UNIFORM | S().COPY_DST,
    })
    this.device.queue.writeBuffer(
      meshUniform,
      0,
      packMesh(options.minWeight ?? 0, options.crop, maxVertices, maxTriangles),
    )
    const vertices = this.device.createBuffer({
      size: maxVertices * 16,
      usage: S().STORAGE | S().COPY_SRC,
    })
    const vertexCell = this.device.createBuffer({ size: maxVertices * 4, usage: S().STORAGE })
    const vertexColour = this.device.createBuffer({
      size: maxVertices * 4,
      usage: S().STORAGE | S().COPY_SRC,
    })
    const triangles = this.device.createBuffer({
      size: maxTriangles * 12,
      usage: S().STORAGE | S().COPY_SRC,
    })
    const common = [this.gridUniform, meshUniform, this.volume, counters, cellVertex].map(
      (buffer) => ({ buffer }),
    )
    const bind = (pipeline: GPUComputePipeline, extra: GPUBuffer[]) =>
      this.device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [...common, ...extra.map((buffer) => ({ buffer }))].map((resource, binding) => ({
          binding,
          resource,
        })),
      })
    const encoder = this.device.createCommandEncoder({ label: 'mesh' })
    encoder.clearBuffer(counters)
    encoder.clearBuffer(cellVertex)
    const pass = encoder.beginComputePass({ label: 'surface nets' })
    pass.setPipeline(this.pipelines.cells)
    pass.setBindGroup(
      0,
      bind(this.pipelines.cells, [vertices, vertexCell, this.colourVolume, vertexColour]),
    )
    pass.dispatchWorkgroups(...this.voxelGroups())
    pass.setPipeline(this.pipelines.quads)
    pass.setBindGroup(0, bind(this.pipelines.quads, [vertexCell, triangles]))
    const groups = Math.ceil(maxVertices / 256)
    pass.dispatchWorkgroups(Math.min(groups, 65535), Math.ceil(groups / 65535))
    pass.end()
    this.device.queue.submit([encoder.finish()])

    const count = new Uint32Array(await this.read(counters, 16))
    if (count[0] > maxVertices || count[1] > maxTriangles) {
      // A cut-short mesh has holes and triangles naming vertices it lost.
      for (const buffer of [meshUniform, vertices, vertexCell, vertexColour, triangles]) {
        buffer.destroy()
      }
      throw new Error(
        `the surface needs ${count[0]} vertices and ${count[1]} triangles, ` +
          `more than the ${maxVertices} and ${maxTriangles} reserved`,
      )
    }
    const vertexCount = count[0]
    const triangleCount = count[1]
    const [v, t, c] = await Promise.all([
      this.read(vertices, Math.max(16, vertexCount * 16)),
      this.read(triangles, Math.max(12, triangleCount * 12)),
      this.keepsColour ? this.read(vertexColour, Math.max(4, vertexCount * 4)) : null,
    ])
    const packed = new Float32Array(v)
    const positions = new Float32Array(vertexCount * 3)
    for (let i = 0; i < vertexCount; i++) {
      positions[i * 3] = packed[i * 4]
      positions[i * 3 + 1] = packed[i * 4 + 1]
      positions[i * 3 + 2] = packed[i * 4 + 2]
    }
    const indices = new Uint32Array(t).slice(0, triangleCount * 3)
    for (const buffer of [meshUniform, vertices, vertexCell, vertexColour, triangles]) {
      buffer.destroy()
    }
    return c
      ? { positions, indices, colors: vertexColours(new Uint32Array(c), vertexCount) }
      : {
          positions,
          indices,
        }
  }

  destroy(): void {
    for (const buffer of [
      this.raw,
      this.depthA,
      this.depthB,
      this.confidence,
      this.volume,
      this.colourFrame,
      this.colourVolume,
      this.cameraUniform,
      this.gridUniform,
      this.frameUniform,
      this.previewCamera,
      this.rayUniform,
      this.cropUniform,
    ]) {
      buffer.destroy()
    }
    this.preview?.depth.destroy()
    this.preview?.image.destroy()
    this.mesh?.cellVertex.destroy()
    this.mesh?.counters.destroy()
  }

  private voxelGroups(): [number, number, number] {
    const [nx, ny, nz] = this.grid.dims
    return [Math.ceil(nx / 4), Math.ceil(ny / 4), Math.ceil(nz / 4)]
  }

  private writeRaw(raw: Uint16Array): void {
    // writeBuffer needs a multiple of 4 bytes; pad an odd pixel count.
    const data =
      raw.length % 2 === 0
        ? raw
        : Uint16Array.from({ length: raw.length + 1 }, (_, i) => raw[i] ?? 0)
    this.device.queue.writeBuffer(this.raw, 0, data.buffer, data.byteOffset, data.byteLength)
  }

  private previewFor(k: Intrinsics): Preview {
    if (this.preview && this.preview.k.width === k.width && this.preview.k.height === k.height) {
      this.preview.k = k
      return this.preview
    }
    this.preview?.depth.destroy()
    this.preview?.image.destroy()
    const depth = this.device.createBuffer({
      label: 'preview depth',
      size: k.width * k.height * 4,
      usage: S().STORAGE | S().COPY_SRC,
    })
    const image = this.device.createTexture({
      label: 'preview image',
      size: [k.width, k.height],
      format: 'rgba8unorm',
      usage:
        GPUTextureUsage.STORAGE_BINDING |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC,
    })
    const bind = this.device.createBindGroup({
      layout: this.pipelines.raycast.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.previewCamera } },
        { binding: 1, resource: { buffer: this.gridUniform } },
        { binding: 2, resource: { buffer: this.rayUniform } },
        { binding: 3, resource: { buffer: this.volume } },
        { binding: 4, resource: { buffer: depth } },
        { binding: 5, resource: image.createView() },
      ],
    })
    this.preview = { k, depth, image, bind }
    return this.preview
  }

  private async read(source: GPUBuffer, bytes: number): Promise<ArrayBuffer> {
    const size = Math.ceil(bytes / 4) * 4
    const staging = this.device.createBuffer({
      size,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    })
    const encoder = this.device.createCommandEncoder({ label: 'read back' })
    encoder.copyBufferToBuffer(source, 0, staging, 0, size)
    this.device.queue.submit([encoder.finish()])
    await staging.mapAsync(GPUMapMode.READ)
    const copy = staging.getMappedRange().slice(0, bytes)
    staging.unmap()
    staging.destroy()
    return copy
  }
}

/** Mid grey, for a vertex no colour reached. */
const NO_COLOUR = 128

/** RGB per vertex from the cells kernel's packed colours (0 = none seen). */
function vertexColours(packed: Uint32Array, count: number): Uint8Array {
  const rgb = new Uint8Array(count * 3)
  for (let i = 0; i < count; i++) {
    const p = packed[i]
    const seen = p !== 0
    rgb[i * 3] = seen ? p & 0xff : NO_COLOUR
    rgb[i * 3 + 1] = seen ? (p >>> 8) & 0xff : NO_COLOUR
    rgb[i * 3 + 2] = seen ? (p >>> 16) & 0xff : NO_COLOUR
  }
  return rgb
}

/** IEEE half to number, for reading the packed volume back. */
export function halfToFloat(h: number): number {
  const sign = h & 0x8000 ? -1 : 1
  const exponent = (h >> 10) & 0x1f
  const fraction = h & 0x3ff
  if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024)
  if (exponent === 31) return fraction ? NaN : sign * Infinity
  return sign * 2 ** (exponent - 15) * (1 + fraction / 1024)
}
