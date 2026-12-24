import { Transform } from 'node:stream'

const PLAYLIST_MAGIC = '#EXTM3U'
const SNIFF_LIMIT = 64

export interface Sniffed {
  /** Full playlist text when the body really is HLS, otherwise null. */
  playlist: string | null
  /** Bytes already consumed from the body (replayed verbatim when binary). */
  prefix: Uint8Array
  /** Reader for whatever is left of the body. */
  reader: ReadableStreamDefaultReader<Uint8Array>
}

export function isPlaylistPrefix(bytes: Uint8Array): boolean {
  let i = 0
  // RFC 8216 §4.1: a playlist starts with `#EXTM3U`, optionally behind a BOM.
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) i = 3
  while (
    i < bytes.length &&
    (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d)
  ) {
    i++
  }
  if (i + PLAYLIST_MAGIC.length > bytes.length) return false
  for (let k = 0; k < PLAYLIST_MAGIC.length; k++) {
    if (bytes[i + k] !== PLAYLIST_MAGIC.charCodeAt(k)) return false
  }
  return true
}

/**
 * Consumes at most `SNIFF_LIMIT` bytes of an upstream body to decide whether it
 * is an HLS playlist. If it is, the rest of the body is drained as text;
 * otherwise the caller replays the prefix and streams the remainder untouched.
 */
export async function sniffBody(body: ReadableStream<Uint8Array>): Promise<Sniffed> {
  const reader = body.getReader()
  try {
    const chunks: Uint8Array[] = []
    let size = 0
    while (size < SNIFF_LIMIT) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        chunks.push(value)
        size += value.byteLength
      }
    }
    const prefix = Buffer.concat(
      chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))
    )
    if (!isPlaylistPrefix(prefix)) return { playlist: null, prefix, reader }

    const decoder = new TextDecoder('utf-8')
    let text = decoder.decode(prefix, { stream: true })
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) text += decoder.decode(value, { stream: true })
    }
    return { playlist: text + decoder.decode(), prefix, reader }
  } catch (err) {
    void reader.cancel().catch(() => undefined)
    throw err
  }
}

/** Re-emits already-sniffed bytes followed by the rest of the body, unchanged. */
export async function* replay(sniffed: Sniffed): AsyncGenerator<Buffer> {
  try {
    if (sniffed.prefix.byteLength > 0) yield Buffer.from(sniffed.prefix)
    for (;;) {
      const { done, value } = await sniffed.reader.read()
      if (done) break
      if (value) yield Buffer.from(value.buffer, value.byteOffset, value.byteLength)
    }
  } finally {
    void sniffed.reader.cancel().catch(() => undefined)
  }
}

/**
 * Slices an upstream stream to the requested byte range [start, end] when
 * upstream returns 200 OK instead of honoring 206 Partial Content.
 */
export function createRangeSliceStream(start: number, end?: number): Transform {
  let bytesSeen = 0
  let ended = end !== undefined && end < start
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      if (ended) {
        callback()
        return
      }
      const chunkStart = bytesSeen
      const chunkEnd = bytesSeen + chunk.length - 1
      bytesSeen += chunk.length

      if (chunkEnd < start) {
        callback()
        return
      }
      if (end !== undefined && chunkStart > end) {
        ended = true
        this.push(null)
        callback()
        return
      }

      const sliceFrom = Math.max(0, start - chunkStart)
      const sliceTo =
        end !== undefined ? Math.min(chunk.length, end - chunkStart + 1) : chunk.length
      this.push(chunk.subarray(sliceFrom, sliceTo))

      if (end !== undefined && chunkEnd >= end) {
        ended = true
        this.push(null)
      }
      callback()
    }
  })
}
