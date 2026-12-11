/**
 * Which serial port a Ciclop connect request should open. Pure, so it is
 * tested without Electron; serial.ts wires it to the session.
 */

/** The fields of Electron's SerialPort this decision reads. */
export interface PortInfo {
  portId: string
  portName: string
  displayName?: string
  /** USB vendor id as a decimal string, as Electron reports it. */
  vendorId?: string
  productId?: string
}

/**
 * USB-serial chips found on Ciclop boards and their clones: the bq ZUM BT-328
 * (FTDI), Arduino Uno boards (Arduino LLC and Arduino SRL), and the CH340 and
 * CP210x bridges on cheaper copies.
 */
export const BOARD_VENDORS: Record<number, string> = {
  0x0403: 'FTDI',
  0x2341: 'Arduino',
  0x2a03: 'Arduino',
  0x1a86: 'CH340',
  0x10c4: 'CP210x',
}

export type PortChoice =
  { kind: 'pick'; portId: string } | { kind: 'ask'; ports: PortInfo[] } | { kind: 'none' }

export function isUsb(port: PortInfo): boolean {
  return port.vendorId !== undefined && port.vendorId !== ''
}

export function isLikelyBoard(port: PortInfo): boolean {
  if (!isUsb(port)) return false
  return Number(port.vendorId) in BOARD_VENDORS
}

/**
 * One likely board: open it without asking. Otherwise ask among the USB ports
 * (a Mac also lists Bluetooth and debug ports nobody means), or among every
 * port when none is USB. No ports at all: nothing to open.
 */
export function choosePort(ports: PortInfo[]): PortChoice {
  const boards = ports.filter(isLikelyBoard)
  if (boards.length === 1) return { kind: 'pick', portId: boards[0]!.portId }
  if (boards.length > 1) return { kind: 'ask', ports: boards }
  const usb = ports.filter(isUsb)
  if (usb.length > 0) return { kind: 'ask', ports: usb }
  if (ports.length > 0) return { kind: 'ask', ports }
  return { kind: 'none' }
}

/** A short label for a port in the chooser. */
export function portLabel(port: PortInfo): string {
  const vendor = isUsb(port) ? BOARD_VENDORS[Number(port.vendorId)] : undefined
  const name = port.displayName || port.portName
  return vendor && !name.includes(vendor) ? `${name} (${vendor})` : name
}

/**
 * The Chromium feature that makes Web Serial list Bluetooth serial devices.
 * Listing them starts a Bluetooth inquiry, and on macOS an app without a
 * Bluetooth usage description is killed by the privacy system the moment that
 * happens (the Ciclop Connect crash). The Ciclop is USB only, so it is off.
 */
export const BLUETOOTH_SERIAL_FEATURE = 'EnableBluetoothSerialPortProfileInSerialApi'

/** The `disable-features` value with `feature` added to what is already there. */
export function withDisabledFeature(current: string, feature: string): string {
  const features = current
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
  if (!features.includes(feature)) features.push(feature)
  return features.join(',')
}
