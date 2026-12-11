import { describe, expect, it } from 'vitest'
import { BoardError, CiclopBoard, type BoardTiming } from './board'
import { FakeHorus } from './fakeHorus'
import { checkBanner, command } from './protocol'

const FAST: BoardTiming = { bannerMs: 50, replyMs: 200, motorSettleMs: 0 }

describe('protocol', () => {
  it('reads the Horus banner and spots old or foreign firmware', () => {
    expect(checkBanner("Horus 0.2 ['$' for help]")).toEqual({ kind: 'ok', version: '0.2' })
    expect(checkBanner("Horus 0.1 ['$' for help]")).toEqual({ kind: 'old', version: '0.1' })
    expect(checkBanner("Grbl 0.9j ['$' for help]")).toEqual({ kind: 'unknown' })
  })

  it('writes numbers the firmware can read', () => {
    expect(command.moveTo(0.45 * 3)).toBe('G1X1.35')
    expect(command.moveTo(-90)).toBe('G1X-90')
    expect(command.speed(200)).toBe('G1F200')
    expect(command.laserOn(1)).toBe('M71T2')
    expect(() => command.moveTo(Number.NaN)).toThrow()
  })
})

describe('CiclopBoard', () => {
  it('connects on the reboot banner and zeroes the turntable', async () => {
    const fake = new FakeHorus()
    const board = await CiclopBoard.connect(fake, FAST)
    expect(board.firmware).toBe('0.2')
    expect(fake.sent).toEqual(['G50'])
  })

  it('asks for the banner with a soft reset when the board did not reboot', async () => {
    const fake = new FakeHorus({ bannerOnOpen: false })
    const board = await CiclopBoard.connect(fake, FAST)
    expect(board.firmware).toBe('0.2')
  })

  it('refuses old Horus firmware and boards that are not Horus', async () => {
    await expect(
      CiclopBoard.connect(new FakeHorus({ banner: "Horus 0.1 ['$' for help]" }), FAST),
    ).rejects.toMatchObject({ kind: 'firmware' })
    await expect(
      CiclopBoard.connect(new FakeHorus({ banner: "Grbl 0.9j ['$' for help]" }), FAST),
    ).rejects.toThrow(/Not a Horus board/)
  })

  it('moves with only the words the firmware implements', async () => {
    const fake = new FakeHorus()
    const board = await CiclopBoard.connect(fake, FAST)
    await board.moveBy(10)
    await board.moveBy(10)
    expect(fake.angle).toBe(20)
    expect(board.position).toBe(20)
    // The motor comes on once. No dwell: Horus answers a move after it ends,
    // and refuses G4.
    expect(fake.sent.slice(1)).toEqual(['M17', 'G1X10', 'G1X20'])
  })

  it('has a fake that refuses what the real firmware refuses', async () => {
    const fake = new FakeHorus()
    const board = await CiclopBoard.connect(fake, FAST)
    for (const word of ['G4P0', 'G28', 'M3']) {
      await expect(board.send(word)).rejects.toMatchObject({ kind: 'refused' })
    }
  })

  it('switches lasers and parks safely', async () => {
    const fake = new FakeHorus()
    const board = await CiclopBoard.connect(fake, FAST)
    await board.setLaser(1, true)
    expect(fake.lasers).toEqual([false, true])
    await board.moveBy(5)
    await board.close()
    expect(fake.lasers).toEqual([false, false])
    expect(fake.motor).toBe(false)
    expect(fake.closed).toBe(true)
    await expect(board.moveBy(5)).rejects.toMatchObject({ kind: 'closed' })
  })

  it('reports a refused command and keeps working after it', async () => {
    const fake = new FakeHorus({ refuse: ['M71T1'] })
    const board = await CiclopBoard.connect(fake, FAST)
    await expect(board.setLaser(0, true)).rejects.toBeInstanceOf(BoardError)
    await board.setLaser(1, true)
    expect(fake.lasers[1]).toBe(true)
  })

  it('sends commands strictly in order when called together', async () => {
    const fake = new FakeHorus()
    const board = await CiclopBoard.connect(fake, FAST)
    await Promise.all([board.setLaser(0, true), board.setLaser(1, true), board.lasersOff()])
    expect(fake.sent.slice(1)).toEqual(['M71T1', 'M71T2', 'M70T1', 'M70T2'])
  })

  it('waits for a move that answers only once the platform stops', async () => {
    const fake = new FakeHorus({ delayMs: (line) => (line.startsWith('G1X') ? 120 : 0) })
    const board = await CiclopBoard.connect(fake, FAST)
    await board.moveTo(90)
    expect(board.position).toBe(90)
    expect(fake.angle).toBe(90)
  })

  it('reports a command the board never answers, and keeps working after it', async () => {
    const fake = new FakeHorus({ silent: ['M71T1'] })
    const board = await CiclopBoard.connect(fake, FAST)
    const error = await board.setLaser(0, true).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(BoardError)
    expect((error as BoardError).kind).toBe('no-reply')
    expect(board.lasers[0]).toBe(false)
    await board.setLaser(1, true)
    expect(fake.lasers[1]).toBe(true)
  })

  it('treats an alarm as a refusal', async () => {
    const fake = new FakeHorus({ alarm: ['G1X45'] })
    const board = await CiclopBoard.connect(fake, FAST)
    const error = await board.moveTo(45).catch((e: unknown) => e)
    expect((error as BoardError).kind).toBe('refused')
    expect(board.position).toBe(0)
  })

  it('skips status lines and stray banners before an answer', async () => {
    const fake = new FakeHorus({ noise: "Horus 0.2 ['$' for help]" })
    const board = await CiclopBoard.connect(fake, FAST)
    await board.setLaser(0, true)
    expect(fake.lasers[0]).toBe(true)
  })

  it('says so when no board answers at all', async () => {
    const fake = new FakeHorus({ bannerOnOpen: false, banner: '' })
    const error = await CiclopBoard.connect(fake, FAST).catch((e: unknown) => e)
    expect((error as BoardError).kind).toBe('no-reply')
  })

  it('refuses commands after it is closed, having parked first', async () => {
    const fake = new FakeHorus()
    const board = await CiclopBoard.connect(fake, FAST)
    await board.setLaser(0, true)
    await board.close()
    expect(fake.lasers[0]).toBe(false)
    const error = await board.setLaser(0, true).catch((e: unknown) => e)
    expect((error as BoardError).kind).toBe('closed')
  })
})
