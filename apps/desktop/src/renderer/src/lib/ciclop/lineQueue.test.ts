import { describe, expect, it } from 'vitest'
import { LineQueue } from './lineQueue'

describe('LineQueue', () => {
  it('splits chunks into lines whatever the chunk boundaries', async () => {
    const queue = new LineQueue()
    queue.push('o')
    queue.push('k\r\nHorus 0.2 [')
    queue.push("'$' for help]\r\n\r\n")
    expect(await queue.next(10)).toBe('ok')
    expect(await queue.next(10)).toBe("Horus 0.2 ['$' for help]")
    expect(await queue.next(10)).toBeNull()
  })

  it('hands a line to a reader already waiting', async () => {
    const queue = new LineQueue()
    const waiting = queue.next(1000)
    queue.push('ok\n')
    expect(await waiting).toBe('ok')
  })

  it('forgets unread lines on clear and wakes readers on close', async () => {
    const queue = new LineQueue()
    queue.push('stale\n')
    queue.clear()
    const waiting = queue.next(1000)
    queue.close()
    expect(await waiting).toBeNull()
  })
})
