import { describe, expect, it } from 'vitest'
import {
  BLUETOOTH_SERIAL_FEATURE,
  choosePort,
  portLabel,
  withDisabledFeature,
  type PortInfo,
} from './serialPorts'

const bluetooth: PortInfo = { portId: 'bt', portName: 'cu.Bluetooth-Incoming-Port' }
const ftdi: PortInfo = {
  portId: 'ftdi',
  portName: 'cu.usbserial-A1',
  displayName: 'FT231X USB UART',
  vendorId: String(0x0403),
  productId: String(0x6015),
}
const uno: PortInfo = { portId: 'uno', portName: 'cu.usbmodem1', vendorId: '9025' }
const unknownUsb: PortInfo = { portId: 'x', portName: 'cu.usbserial-9', vendorId: '4660' }

describe('choosePort', () => {
  it('opens the one likely board without asking', () => {
    expect(choosePort([bluetooth, ftdi])).toEqual({ kind: 'pick', portId: 'ftdi' })
  })

  it('asks when several boards are plugged in', () => {
    expect(choosePort([ftdi, uno, bluetooth])).toEqual({ kind: 'ask', ports: [ftdi, uno] })
  })

  it('offers unknown USB ports before Bluetooth ones', () => {
    expect(choosePort([bluetooth, unknownUsb])).toEqual({ kind: 'ask', ports: [unknownUsb] })
    expect(choosePort([bluetooth])).toEqual({ kind: 'ask', ports: [bluetooth] })
  })

  it('has nothing to open with no ports', () => {
    expect(choosePort([])).toEqual({ kind: 'none' })
  })
})

describe('portLabel', () => {
  it('names the chip when the port name does not', () => {
    expect(portLabel(uno)).toBe('cu.usbmodem1 (Arduino)')
    expect(portLabel(ftdi)).toBe('FT231X USB UART (FTDI)')
    expect(portLabel(bluetooth)).toBe('cu.Bluetooth-Incoming-Port')
  })
})

describe('withDisabledFeature', () => {
  it('adds the feature to an empty switch', () => {
    expect(withDisabledFeature('', BLUETOOTH_SERIAL_FEATURE)).toBe(BLUETOOTH_SERIAL_FEATURE)
  })

  it('keeps features already disabled and does not repeat one', () => {
    expect(withDisabledFeature('A, B', 'C')).toBe('A,B,C')
    expect(withDisabledFeature('A,C', 'C')).toBe('A,C')
  })
})
