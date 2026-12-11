import { describe, expect, it, vi } from 'vitest'
import { pipProgressMessage, runPip } from './pip'

describe('pipProgressMessage', () => {
  it('keeps the lines that say what pip is doing', () => {
    expect(pipProgressMessage('Collecting torch==2.4.1')).toBe('Collecting torch==2.4.1')
    expect(pipProgressMessage('  Downloading torch-2.4.1.whl (60 MB)\r')).toBe(
      'Downloading torch-2.4.1.whl (60 MB)',
    )
    expect(pipProgressMessage('Building wheel for pycolmap')).toBe('Building wheel for pycolmap')
    expect(pipProgressMessage('Installing collected packages: torch, numpy')).toBe(
      'Installing collected packages: torch, numpy',
    )
  })

  it('drops everything else', () => {
    expect(pipProgressMessage('')).toBeNull()
    expect(pipProgressMessage('Requirement already satisfied: numpy')).toBeNull()
    expect(pipProgressMessage('Successfully installed torch')).toBeNull()
    // The verb must be a whole word at the start of the line.
    expect(pipProgressMessage('Collectingtorch')).toBeNull()
    expect(pipProgressMessage('ERROR: Downloading failed')).toBeNull()
  })

  it('caps a long line at 120 characters', () => {
    const line = `Downloading https://files.example/${'x'.repeat(200)}.whl`
    expect(pipProgressMessage(line)).toHaveLength(120)
  })
})

describe('runPip', () => {
  it('rejects as cancelled without starting when already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const onProgress = vi.fn()
    await expect(
      runPip('/no/such/python', ['install'], {
        cwd: process.cwd(),
        signal: controller.signal,
        onProgress,
      }),
    ).rejects.toThrow('cancelled')
    expect(onProgress).not.toHaveBeenCalled()
  })

  it('names the exit code when pip fails', async () => {
    // Node refuses `-m`, so it stands in for an interpreter whose pip fails.
    await expect(
      runPip(process.execPath, ['install'], {
        cwd: process.cwd(),
        signal: new AbortController().signal,
        onProgress: vi.fn(),
      }),
    ).rejects.toThrow(/pip exited with code \d+/)
  })
})
