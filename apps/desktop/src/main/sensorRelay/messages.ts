/**
 * Messages between main and the relay's utility process (over its parent
 * port). Frames do not use this channel; they go straight to the renderer's
 * worker on the port sent with `start`.
 */

import type { FrameTags, RelayEvent } from '../../shared/sensorRelay'
import type { HelperLaunch } from './helper'

export type RelayCommand =
  /** Sent with one transferred MessagePort: where frames go. */
  | { type: 'start'; launch: HelperLaunch; recordDir?: string }
  | { type: 'tags'; tags: FrameTags }
  | { type: 'stop' }

export type RelayReport = { type: 'event'; event: RelayEvent }
