/**
 * The Ciclop scanner: the board connection, what the board is doing (angle,
 * lasers, motor), and the scanner's saved settings and calibration. Board
 * commands go through these actions so the panel always shows the truth.
 */

import type { CiclopCalibration, CiclopScanOptions } from '@monoclejs/protocol'
import { defineStore } from 'pinia'
import { computed, markRaw, reactive, ref, shallowRef, watch } from 'vue'
import type { SerialPortOption } from '../../../shared/ipc'
import { BoardError, CiclopBoard, DEFAULT_TIMING, type LineTransport } from '../lib/ciclop/board'
import type { DepthAxisCalibration } from '../lib/ciclop/depthTurntable'
import { FakeHorus } from '../lib/ciclop/fakeHorus'
import type { LaserIndex } from '../lib/ciclop/protocol'
import {
  CICLOP_SETTINGS_KEY,
  decodeCiclopSettings,
  encodeCiclopSettings,
  laserIndices,
  type CiclopSettings,
} from '../lib/ciclop/settings'
import { isNoPortChosen, requestBoardPort, WebSerialTransport } from '../lib/ciclop/webSerial'

export type BoardStatus = 'disconnected' | 'connecting' | 'connected'

/** Turntable speed and acceleration, deg/s and deg/s2: Horus's scan defaults. */
const SPEED = 200
const ACCELERATION = 200

function readSettings(): CiclopSettings {
  try {
    return decodeCiclopSettings(window.localStorage.getItem(CICLOP_SETTINGS_KEY))
  } catch {
    return decodeCiclopSettings(null)
  }
}

export const useCiclopStore = defineStore('ciclop', () => {
  const status = ref<BoardStatus>('disconnected')
  const firmware = ref<string | null>(null)
  const position = ref(0)
  const lasers = reactive<[boolean, boolean]>([false, false])
  const motorOn = ref(false)
  const error = ref<string | null>(null)
  const busy = ref(false)
  const simulated = ref(false)
  // Ports to choose between, when main could not tell which is the board.
  const portChoices = ref<SerialPortOption[] | null>(null)
  const board = shallowRef<CiclopBoard | null>(null)

  const settings = reactive<CiclopSettings>(readSettings())
  watch(
    settings,
    (value) => {
      try {
        window.localStorage.setItem(CICLOP_SETTINGS_KEY, encodeCiclopSettings(value))
      } catch {
        // Storage full or blocked: the session keeps its settings.
      }
    },
    { deep: true },
  )

  const connected = computed(() => status.value === 'connected')
  /** The camera was turned since the calibration: its camera and platform
   * describe another image, so it is not used until the user recalibrates or
   * turns the camera back. */
  const calibrationStale = computed(
    () =>
      settings.calibration !== null &&
      settings.calibrationRotation !== null &&
      settings.calibrationRotation !== settings.rotation,
  )
  const calibrated = computed(
    () =>
      settings.calibration !== null &&
      settings.calibration.source !== 'nominal' &&
      !calibrationStale.value,
  )
  /** What a laser scan sends to the sidecar. Plain data: IPC cannot clone a
   * reactive proxy. */
  const scanOptions = computed<CiclopScanOptions>(() => ({
    calibration: plainCalibration(),
    lasers: laserIndices(settings.lasers),
  }))

  function plainCalibration(): CiclopCalibration | null {
    return settings.calibration && !calibrationStale.value
      ? (JSON.parse(JSON.stringify(settings.calibration)) as CiclopCalibration)
      : null
  }

  let stopChooser: (() => void) | null = null

  /** Find the board on USB and open it. */
  async function connect(): Promise<void> {
    if (status.value !== 'disconnected') return
    status.value = 'connecting'
    error.value = null
    stopChooser = window.api.serial.onChoose((ports) => (portChoices.value = ports))
    try {
      const port = await requestBoardPort()
      const transport = await WebSerialTransport.open(port, onUnplugged)
      await connectWith(transport)
    } catch (cause) {
      status.value = 'disconnected'
      error.value = isNoPortChosen(cause) ? 'No scanner was chosen.' : describe(cause)
    } finally {
      stopChooser?.()
      stopChooser = null
      portChoices.value = null
    }
  }

  /** A board that exists only in software, to try the Ciclop flow without one. */
  async function connectSimulated(): Promise<void> {
    if (status.value !== 'disconnected') return
    status.value = 'connecting'
    error.value = null
    try {
      await connectWith(new FakeHorus())
      simulated.value = true
    } catch (cause) {
      status.value = 'disconnected'
      error.value = describe(cause)
    }
  }

  async function connectWith(transport: LineTransport): Promise<void> {
    status.value = 'connecting'
    try {
      const opened = await CiclopBoard.connect(transport, DEFAULT_TIMING)
      await opened.setSpeed(SPEED)
      await opened.setAcceleration(ACCELERATION)
      board.value = markRaw(opened)
      firmware.value = opened.firmware
      position.value = 0
      lasers[0] = false
      lasers[1] = false
      motorOn.value = false
      status.value = 'connected'
    } catch (cause) {
      await transport.close().catch(() => undefined)
      status.value = 'disconnected'
      throw cause
    }
  }

  /** The user picked a port in the chooser (null: cancelled). */
  async function choosePort(portId: string | null): Promise<void> {
    portChoices.value = null
    await window.api.serial.choose(portId)
  }

  function onUnplugged(): void {
    board.value = null
    status.value = 'disconnected'
    simulated.value = false
    error.value = 'The scanner was unplugged.'
  }

  async function disconnect(): Promise<void> {
    const open = board.value
    board.value = null
    status.value = 'disconnected'
    simulated.value = false
    lasers[0] = false
    lasers[1] = false
    motorOn.value = false
    await open?.close()
  }

  function requireBoard(): CiclopBoard {
    if (!board.value) throw new BoardError('Connect the scanner first.', 'closed')
    return board.value
  }

  /** Run one board action, reporting a failure in the panel. */
  async function act(action: (b: CiclopBoard) => Promise<void>): Promise<void> {
    const open = requireBoard()
    try {
      await action(open)
    } finally {
      position.value = open.position
      lasers[0] = open.lasers[0]
      lasers[1] = open.lasers[1]
      motorOn.value = open.motorEnabled
    }
  }

  async function moveTo(angle: number): Promise<void> {
    await act((b) => b.moveTo(angle))
  }

  async function setLaser(laser: LaserIndex, on: boolean): Promise<void> {
    await act((b) => b.setLaser(laser, on))
  }

  /** Call the current angle zero (each run starts from where it is). */
  async function zero(): Promise<void> {
    await act((b) => b.resetOrigin())
  }

  async function park(): Promise<void> {
    if (!board.value) return
    await act((b) => b.park())
  }

  /** Jog from the panel: one move at a time, errors shown, not thrown. */
  async function jog(degrees: number): Promise<void> {
    await panelAction(() => moveTo(position.value + degrees))
  }

  async function toggleLaser(laser: LaserIndex): Promise<void> {
    await panelAction(() => setLaser(laser, !lasers[laser]))
  }

  async function panelAction(action: () => Promise<void>): Promise<void> {
    if (busy.value || !board.value) return
    busy.value = true
    error.value = null
    try {
      await action()
    } catch (cause) {
      error.value = describe(cause)
    } finally {
      busy.value = false
    }
  }

  function setCalibration(calibration: CiclopCalibration | null): void {
    settings.calibration = calibration
    settings.calibratedAt = calibration ? new Date().toISOString() : null
    settings.calibrationRotation = calibration ? settings.rotation : null
  }

  /** Keep (or forget) the depth camera's turntable axis. */
  function setDepthAxis(axis: DepthAxisCalibration | null): void {
    settings.depthAxis = axis
  }

  return {
    status,
    firmware,
    position,
    lasers,
    motorOn,
    error,
    busy,
    simulated,
    portChoices,
    settings,
    connected,
    calibrated,
    calibrationStale,
    scanOptions,
    connect,
    connectSimulated,
    connectWith,
    choosePort,
    disconnect,
    requireBoard,
    moveTo,
    setLaser,
    zero,
    park,
    jog,
    toggleLaser,
    setCalibration,
    setDepthAxis,
    plainCalibration,
  }
})

function describe(cause: unknown): string {
  if (cause instanceof Error) return cause.message
  return String(cause)
}
