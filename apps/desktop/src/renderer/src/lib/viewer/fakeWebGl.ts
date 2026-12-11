/**
 * Test doubles for the browser pieces the viewer scenes use: the WebGL renderer
 * and its canvas, orbit controls, the animation frame clock, ResizeObserver,
 * and the host element. Node has no WebGL, so the scene tests swap these in
 * with vi.mock and installBrowserFakes. Only tests import this module.
 *
 * It must not import three: the tests mock three with a factory that imports
 * this module, and the fakes need nothing from it.
 */
import { vi } from 'vitest'

type Listener = (event: Event) => void

/** A canvas that keeps its listeners so a test can fire context events at it. */
export class FakeCanvas {
  readonly listeners = new Map<string, Set<Listener>>()
  removed = false

  addEventListener(type: string, listener: Listener): void {
    const set = this.listeners.get(type) ?? new Set<Listener>()
    set.add(listener)
    this.listeners.set(type, set)
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener)
  }

  listenerCount(): number {
    let count = 0
    for (const set of this.listeners.values()) count += set.size
    return count
  }

  /** Fire an event; the returned event says whether a listener prevented it. */
  fire(type: string): { defaultPrevented: boolean } {
    const event = {
      type,
      defaultPrevented: false,
      preventDefault() {
        event.defaultPrevented = true
      },
    }
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(event as unknown as Event)
    }
    return event
  }

  remove(): void {
    this.removed = true
  }
}

/** Stands in for THREE.WebGLRenderer. */
export class FakeRenderer {
  /** Every renderer built since installBrowserFakes, oldest first. */
  static created: FakeRenderer[] = []
  /** Make the next construction throw, as a machine without WebGL does. */
  static failNext = false

  readonly domElement = new FakeCanvas()
  outputColorSpace = ''
  renders = 0
  lastScene: unknown = null
  lastCamera: unknown = null
  disposed = false

  constructor() {
    if (FakeRenderer.failNext) {
      FakeRenderer.failNext = false
      throw new Error('WebGL unavailable')
    }
    FakeRenderer.created.push(this)
  }

  setPixelRatio(): void {}
  setSize(): void {}

  render(scene: unknown, camera: unknown): void {
    this.renders += 1
    this.lastScene = scene
    this.lastCamera = camera
  }

  dispose(): void {
    this.disposed = true
  }
}

/** Stands in for OrbitControls. */
export class FakeOrbitControls {
  /** Every controls instance built since installBrowserFakes, oldest first. */
  static created: FakeOrbitControls[] = []

  enableDamping = false
  readonly target = { set: (): void => {} }
  keyHost: unknown = null
  disposed = false

  constructor() {
    FakeOrbitControls.created.push(this)
  }

  update(): boolean {
    return false
  }

  listenToKeyEvents(host: unknown): void {
    this.keyHost = host
  }

  dispose(): void {
    this.disposed = true
  }
}

/** A host element: a size, and the children appended to it. */
export interface FakeHost {
  clientWidth: number
  clientHeight: number
  children: unknown[]
  appendChild(child: unknown): void
}

export function fakeHost(): FakeHost {
  const children: unknown[] = []
  return {
    clientWidth: 400,
    clientHeight: 300,
    children,
    appendChild: (child) => {
      children.push(child)
    },
  }
}

export interface FakeObserver {
  observed: unknown[]
  disconnected: boolean
}

export interface BrowserFakes {
  /** Run the frame callbacks queued so far, as one animation frame. */
  frame(): void
  /** Frame callbacks queued and not cancelled. */
  pendingFrames(): number
  /** Every ResizeObserver built, oldest first. */
  observers: FakeObserver[]
}

/**
 * Stub requestAnimationFrame, cancelAnimationFrame, ResizeObserver and
 * window.devicePixelRatio, and forget earlier renderers and controls. Undo
 * with vi.unstubAllGlobals().
 */
export function installBrowserFakes(): BrowserFakes {
  let nextId = 1
  const queue = new Map<number, FrameRequestCallback>()
  const observers: FakeObserver[] = []
  FakeRenderer.created = []
  FakeRenderer.failNext = false
  FakeOrbitControls.created = []

  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = nextId
    nextId += 1
    queue.set(id, callback)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    queue.delete(id)
  })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      readonly observed: unknown[] = []
      disconnected = false
      constructor() {
        observers.push(this)
      }
      observe(el: unknown): void {
        this.observed.push(el)
      }
      disconnect(): void {
        this.disconnected = true
      }
    },
  )
  vi.stubGlobal('window', { devicePixelRatio: 2 })

  return {
    frame() {
      const due = [...queue.values()]
      queue.clear()
      for (const callback of due) callback(0)
    },
    pendingFrames: () => queue.size,
    observers,
  }
}
