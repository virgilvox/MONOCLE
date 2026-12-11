import { createHash, type Hash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { rm, stat } from 'node:fs/promises'
import { get as httpsGet } from 'node:https'
import { integrityError, resumeOffset, type DownloadedFile, type PinnedFile } from './integrity'

/**
 * The resumable, hashing downloader behind the DA3 pack's weights. Each file is
 * checked against its pin (size and sha256) while it streams, and a partial
 * file left by a dropped connection resumes with an HTTP Range request. The
 * pure rules (pins, resume offsets) live in integrity.ts; this module is the
 * network and filesystem side. Node builtins only, like pack.ts.
 */

const DOWNLOAD_ATTEMPTS = 3

/** The server ignored our Range request, so a resume must restart from zero. */
class RangeNotSupportedError extends Error {
  constructor(url: string) {
    super(`server ignored the Range request for ${url}`)
  }
}

/** The destination's current size, or null when it does not exist yet. */
async function sizeOnDisk(path: string): Promise<number | null> {
  try {
    const info = await stat(path)
    return info.isFile() ? info.size : null
  } catch {
    return null
  }
}

/** Feed an existing partial file through the hash so a resume stays one pass. */
function hashFileInto(path: string, hash: Hash): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const stream = createReadStream(path)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', resolve)
    stream.on('error', reject)
  })
}

/**
 * Download a pinned file, verifying size and sha256, with up to three attempts.
 * A partial file left by a failed attempt resumes with an HTTP Range request
 * (the hash is rebuilt from the partial bytes first, so the digest still covers
 * the whole file); a server that ignores Range triggers a clean restart instead.
 * A file that fails verification is deleted so the next attempt starts over.
 */
export async function downloadPinnedFile(
  url: string,
  dest: string,
  pin: PinnedFile,
  signal: AbortSignal,
  onProgress: (bytesOnDisk: number) => void,
): Promise<DownloadedFile> {
  let failures = 0
  for (;;) {
    const offset = resumeOffset(await sizeOnDisk(dest), pin.sizeBytes)
    try {
      const hash = createHash('sha256')
      if (offset > 0) await hashFileInto(dest, hash)
      await streamToFile(url, dest, offset, hash, signal, onProgress)
      const size = (await sizeOnDisk(dest)) ?? 0
      const sha256 = hash.digest('hex')
      const problem = integrityError(pin, size, sha256)
      if (problem) {
        await rm(dest, { force: true })
        throw new Error(`corrupt download from ${url}: ${problem}`)
      }
      return { name: pin.name, sizeBytes: size, sha256 }
    } catch (error) {
      if (signal.aborted) throw error
      if (error instanceof RangeNotSupportedError) {
        // Restart clean without consuming an attempt: with no partial file left,
        // the next pass sends no Range header, so this cannot loop.
        await rm(dest, { force: true })
        continue
      }
      failures += 1
      if (failures >= DOWNLOAD_ATTEMPTS) throw error
    }
  }
}

/**
 * Resolve a redirect `Location` against the URL that returned it. HTTP allows a
 * relative reference there (RFC 9110 section 10.2.2), and Hugging Face now
 * answers small files with `307 Location: /api/resolve-cache/...`. Passing that
 * straight to `https.get` fails with ERR_INVALID_URL. Only https targets are
 * followed, so a redirect cannot downgrade the transport.
 */
export function resolveRedirect(from: string, location: string): string {
  const next = new URL(location, from)
  if (next.protocol !== 'https:') {
    throw new Error(`refusing a non-https redirect from ${from} to ${next.href}`)
  }
  return next.href
}

/**
 * One streaming request: write the body to `dest` (appending past a resume
 * offset), feed every byte to `hash`, and report cumulative bytes on disk. The
 * offset is preserved across redirects; past the redirects, a resume expects
 * 206 Partial Content and treats a plain 200 as "Range unsupported".
 */
function streamToFile(
  url: string,
  dest: string,
  offset: number,
  hash: Hash,
  signal: AbortSignal,
  onProgress: (bytesOnDisk: number) => void,
  depth = 0,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new Error('cancelled'))
    if (depth > 5) return reject(new Error(`too many redirects for ${url}`))
    const headers = offset > 0 ? { Range: `bytes=${offset}-` } : undefined
    const req = httpsGet(url, { signal, headers }, (res) => {
      const { statusCode = 0, headers: resHeaders } = res
      if (statusCode >= 300 && statusCode < 400 && resHeaders.location) {
        res.resume()
        let next: string
        try {
          next = resolveRedirect(url, resHeaders.location)
        } catch (error) {
          reject(error)
          return
        }
        resolve(streamToFile(next, dest, offset, hash, signal, onProgress, depth + 1))
        return
      }
      if (offset > 0 && statusCode === 200) {
        res.destroy()
        reject(new RangeNotSupportedError(url))
        return
      }
      if (statusCode !== (offset > 0 ? 206 : 200)) {
        res.resume()
        reject(new Error(`download failed (${statusCode}) for ${url}`))
        return
      }
      let written = offset
      const file = createWriteStream(dest, offset > 0 ? { flags: 'a' } : undefined)
      res.on('data', (chunk: Buffer) => {
        hash.update(chunk)
        written += chunk.length
        onProgress(written)
      })
      res.pipe(file)
      file.on('finish', () => file.close(() => resolve()))
      file.on('error', (error) => {
        res.destroy()
        reject(error)
      })
      // A connection dropped mid-body errors on the response, not the request.
      // Close the file so its flushed length is what the resume offset sees.
      res.on('error', (error) => {
        file.destroy()
        reject(error)
      })
    })
    req.on('error', reject)
  })
}
