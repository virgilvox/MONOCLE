/**
 * Messages between main and the relay's utility process (over its parent
 * port). Frames do not use this channel; they go straight to the renderer's
 * worker on the port sent with `start`.
 */

import type { FrameTags, RecordingSummary, RelayEvent } from '../../shared/sensorRelay'
import type { HelperLaunch } from './helper'

export type RelayCommand =
  /** Sent with one transferred MessagePort: where frames go. */
  | { type: 'start'; launch: HelperLaunch; recordDir?: string }
  | { type: 'tags'; tags: FrameTags }
  /** Record from now into `dir`; answered by a reply with the same id. */
  | { type: 'record'; id: number; dir: string }
  /** Stop recording; answered by a reply carrying the summary. */
  | { type: 'endRecording'; id: number }
  | { type: 'stop' }

/** A command that waits for its reply, before the host gives it an id. */
export type RelayQuestion =
  | { type: 'record'; dir: string }
  | { type: 'endRecording' }

export type RelayReport =
  | { type: 'event'; event: RelayEvent }
  /** The answer to the command with this id: a value, or why it failed. */
  | { type: 'reply'; id: number; value?: RecordingSummary | null; error?: string }
