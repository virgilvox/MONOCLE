import { rmSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { StagedKind } from '../shared/ipc'

/** File name prefix per staged kind; the sidecar's core/project.py lists them. */
const STAGED_PREFIX: Record<StagedKind, string> = {
  frame: 'frame',
  background: 'background',
}

/** Whether an untrusted value from the renderer names a staged kind. */
export function isStagedKind(value: unknown): value is StagedKind {
  return typeof value === 'string' && Object.hasOwn(STAGED_PREFIX, value)
}

/** The directories a capture session owns on disk. */
export interface SessionDirs {
  framesDir: string
  outputDir: string
  /** Cached stage outputs; deleted with the session like everything else. */
  cacheDir: string
}

/** A newly created session, plus its id, for the renderer to reference. */
export interface CreatedSession extends SessionDirs {
  sessionId: string
}

interface SessionState extends SessionDirs {
  root: string
  /** Images staged so far, per kind. */
  counts: Record<StagedKind, number>
}

/**
 * Owns capture sessions in the main process. Each session gets a private temp
 * directory with `frames/` and `output/` subdirs. The renderer streams encoded
 * keyframes in over IPC; we write them as zero-padded PNGs so the sidecar
 * backends can read them in capture order.
 */
export class SessionManager {
  /**
   * @param keepOnQuit leave capture folders on disk at quit instead of deleting
   *   them. Off by default; set MONOCLE_KEEP_SESSIONS=1 to record real captures
   *   for the evaluation harness (sidecar/monocle_eval, `score-capture`).
   */
  constructor(private readonly keepOnQuit = false) {}

  private readonly sessions = new Map<string, SessionState>()
  // Every root ever created, kept past endSession so cleanupAll can remove the
  // temp directories at quit even after their sessions were forgotten.
  private readonly roots = new Set<string>()

  /** Create a fresh session with its own frames and output directories. */
  async createSession(): Promise<CreatedSession> {
    const root = await mkdtemp(join(tmpdir(), 'monocle-scan-'))
    const framesDir = join(root, 'frames')
    const outputDir = join(root, 'output')
    await mkdir(framesDir, { recursive: true })
    await mkdir(outputDir, { recursive: true })

    const sessionId = root
    this.roots.add(root)
    const cacheDir = join(root, 'cache')
    this.sessions.set(sessionId, {
      root,
      framesDir,
      outputDir,
      cacheDir,
      counts: { frame: 0, background: 0 },
    })
    return { sessionId, framesDir, outputDir, cacheDir }
  }

  /**
   * Write one encoded image to the session's frames directory as
   * `frame_00000.png` (padded to five digits, incrementing per session), or
   * `background_00000.png` for the empty scene of a turn-the-object scan.
   * Returns the new count of that kind.
   */
  async stageFrame(
    sessionId: string,
    data: Uint8Array,
    kind: StagedKind = 'frame',
  ): Promise<number> {
    const state = this.require(sessionId)
    // Reserve the index synchronously, before the await, so overlapping calls
    // never collide on the same filename or overwrite each other's frame.
    const index = state.counts[kind]++
    const name = `${STAGED_PREFIX[kind]}_${String(index).padStart(5, '0')}.png`
    // Write under a name the sidecar does not list, then rename, so the live
    // loop polling this folder never decodes a half-written frame.
    const partial = join(state.framesDir, `.${name}.part`)
    await writeFile(partial, data)
    await rename(partial, join(state.framesDir, name))
    return index + 1
  }

  /**
   * Resolve a session's directories for the reconstruct step. Reconstruction
   * usually runs after the scan has ended, so this falls back to deriving the
   * directories from the id (which is the session root) when the session is no
   * longer tracked. The staged files persist on disk until cleanup.
   */
  resolve(sessionId: string): SessionDirs {
    const state = this.sessions.get(sessionId)
    if (state) {
      return { framesDir: state.framesDir, outputDir: state.outputDir, cacheDir: state.cacheDir }
    }
    return {
      framesDir: join(sessionId, 'frames'),
      outputDir: join(sessionId, 'output'),
      cacheDir: join(sessionId, 'cache'),
    }
  }

  /**
   * Forget a session. Files are left on disk so a later reconstruct can still
   * read them; pass `cleanup` to delete the temp directory too.
   */
  async endSession(sessionId: string, cleanup = false): Promise<void> {
    const state = this.sessions.get(sessionId)
    this.sessions.delete(sessionId)
    if (cleanup && state) {
      this.roots.delete(state.root)
      await rm(state.root, { recursive: true, force: true })
    }
  }

  /**
   * Remove every temp directory this manager created. Called from the app's
   * `will-quit` handler; synchronous so the removal completes before the process
   * exits (a returned promise would not be awaited during shutdown). Returns the
   * folders it left in place, which is all of them when keepOnQuit is set.
   */
  cleanupAll(): string[] {
    const kept = this.keepOnQuit ? [...this.roots] : []
    if (!this.keepOnQuit) {
      for (const root of this.roots) {
        rmSync(root, { recursive: true, force: true })
      }
    }
    this.roots.clear()
    this.sessions.clear()
    return kept
  }

  private require(sessionId: string): SessionState {
    const state = this.sessions.get(sessionId)
    if (!state) throw new Error(`unknown session: ${sessionId}`)
    return state
  }
}
