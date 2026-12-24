import type { IncomingMessage, ServerResponse } from 'node:http'
import { ORIGIN, REFERER, USER_AGENT } from '../http'
import { isAllowedUpstream, isYouTubeTimedTextUrl, type MediaProxyOptions } from './utils'

export interface CaptionJson {
  events?: {
    tStartMs?: number
    dDurationMs?: number
    segs?: { utf8?: string }[]
  }[]
}

const captionTranslationCache = new Map<string, string>()
const inFlightCaptions = new Map<string, Promise<string | null>>()
const MAX_TRANSLATION_CACHE_SIZE = 200
const MAX_TRANSLATION_CACHE_CHARS = 8 * 1024 * 1024
let captionTranslationCacheChars = 0

function getCachedTranslation(key: string): string | undefined {
  const hit = captionTranslationCache.get(key)
  if (hit !== undefined) {
    captionTranslationCache.delete(key)
    captionTranslationCache.set(key, hit)
  }
  return hit
}

function setCachedTranslation(key: string, vtt: string): void {
  const existing = captionTranslationCache.get(key)
  if (existing !== undefined) {
    captionTranslationCacheChars -= existing.length
    captionTranslationCache.delete(key)
  }
  while (
    captionTranslationCache.size > 0 &&
    (captionTranslationCache.size >= MAX_TRANSLATION_CACHE_SIZE ||
      captionTranslationCacheChars + vtt.length > MAX_TRANSLATION_CACHE_CHARS)
  ) {
    const oldestKey = captionTranslationCache.keys().next().value
    if (!oldestKey) break
    const oldestVal = captionTranslationCache.get(oldestKey)
    captionTranslationCacheChars -= oldestVal?.length ?? 0
    captionTranslationCache.delete(oldestKey)
  }
  captionTranslationCache.set(key, vtt)
  captionTranslationCacheChars += vtt.length
}

function escapeVttText(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/-->/g, '--&gt;')
}

function formatTimestamp(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0
  // Round total milliseconds before splitting so `.9996` rolls into the next second instead of `.1000`.
  const totalMs = Math.round(seconds * 1000)
  const ms = totalMs % 1000
  const totalSec = Math.floor(totalMs / 1000)
  const s = totalSec % 60
  const totalMin = Math.floor(totalSec / 60)
  const m = totalMin % 60
  const h = Math.floor(totalMin / 60)
  const pad = (n: number, len = 2): string => String(n).padStart(len, '0')
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms, 3)}`
}

export function json3ToVtt(json: CaptionJson): string {
  const lines: string[] = ['WEBVTT', '']
  for (const event of json.events ?? []) {
    if (event.tStartMs == null || !event.segs) continue
    const text = event.segs
      .map((seg) => seg.utf8 ?? '')
      .join('')
      .replace(/\r?\n/g, ' ')
      .trim()
    if (!text) continue
    const start = event.tStartMs / 1000
    const end = start + (event.dDurationMs ?? 2000) / 1000
    lines.push(`${formatTimestamp(start)} --> ${formatTimestamp(end)}`)
    lines.push(escapeVttText(text))
    lines.push('')
  }
  return lines.join('\n')
}

async function fetchTranslatedBatch(
  combined: string,
  targetLang: string,
  signal: AbortSignal
): Promise<string[]> {
  const encodedTarget = encodeURIComponent(targetLang)
  const endpoints = [
    `https://translate.googleapis.com/translate_a/single?client=dict-chrome-ex&sl=auto&tl=${encodedTarget}&dt=t`,
    `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodedTarget}&dt=t`
  ]

  let resp: Response | null = null
  for (const endpoint of endpoints) {
    const attempt = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'User-Agent': USER_AGENT,
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        Accept: '*/*'
      },
      body: new URLSearchParams({ q: combined }).toString(),
      signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)])
    })
    if (attempt.ok) {
      resp = attempt
      break
    }
    resp = attempt
  }

  if (!resp || !resp.ok) {
    throw new Error(`Translation returned status ${resp?.status ?? 'unknown'}`)
  }

  const data = (await resp.json()) as unknown
  const rawSegments = Array.isArray(data) && Array.isArray(data[0]) ? data[0] : []
  const translatedFull = rawSegments
    .map((s) => (Array.isArray(s) ? String(s[0] ?? '') : ''))
    .join('')
  return translatedFull.split('\n')
}

async function translateTextBatches(
  texts: string[],
  targetLang: string,
  signal: AbortSignal
): Promise<{ results: string[]; complete: boolean }> {
  if (texts.length === 0) return { results: [], complete: true }
  const results: string[] = new Array(texts.length).fill('')
  let complete = true

  const batches: { indices: number[]; batchTexts: string[] }[] = []
  let currentIndices: number[] = []
  let currentTexts: string[] = []
  let currentChars = 0

  for (let i = 0; i < texts.length; i++) {
    const t = texts[i]
    if (currentTexts.length >= 40 || currentChars + t.length > 2000) {
      if (currentTexts.length > 0) {
        batches.push({ indices: currentIndices, batchTexts: currentTexts })
        currentIndices = []
        currentTexts = []
        currentChars = 0
      }
    }
    currentIndices.push(i)
    currentTexts.push(t)
    currentChars += t.length
  }
  if (currentTexts.length > 0) {
    batches.push({ indices: currentIndices, batchTexts: currentTexts })
  }

  let cursor = 0
  const workerCount = Math.min(3, batches.length)
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < batches.length && !signal.aborted) {
        const batch = batches[cursor++]
        if (!batch) break
        try {
          const translatedLines = await fetchTranslatedBatch(
            batch.batchTexts.join('\n'),
            targetLang,
            signal
          )
          if (translatedLines.length !== batch.batchTexts.length) {
            complete = false
          }
          for (let j = 0; j < batch.indices.length; j++) {
            results[batch.indices[j]] = (translatedLines[j] ?? batch.batchTexts[j]).trim()
          }
        } catch (err) {
          complete = false
          console.warn('[proxy] batch translation failed, falling back to original texts:', err)
          for (let j = 0; j < batch.indices.length; j++) {
            results[batch.indices[j]] = batch.batchTexts[j]
          }
        }
      }
    })
  )

  return { results, complete }
}

async function translateCaptionJson(
  json: CaptionJson,
  targetLang: string,
  signal: AbortSignal
): Promise<{ json: CaptionJson; complete: boolean }> {
  const events = json.events ?? []
  const textIndices: number[] = []
  const originalTexts: string[] = []

  for (let i = 0; i < events.length; i++) {
    const event = events[i]
    if (event.tStartMs == null || !event.segs) continue
    const text = event.segs
      .map((seg) => seg.utf8 ?? '')
      .join('')
      .replace(/\r?\n/g, ' ')
      .trim()
    if (!text) continue
    textIndices.push(i)
    originalTexts.push(text)
  }

  if (originalTexts.length === 0) return { json, complete: true }

  const { results: translatedTexts, complete } = await translateTextBatches(
    originalTexts,
    targetLang,
    signal
  )

  const newEvents = events.map((e) => ({ ...e, segs: e.segs ? [...e.segs] : undefined }))
  for (let k = 0; k < textIndices.length; k++) {
    const eventIdx = textIndices[k]
    const trans = translatedTexts[k]
    if (trans) {
      newEvents[eventIdx] = {
        ...newEvents[eventIdx],
        segs: [{ utf8: trans }]
      }
    }
  }

  return { json: { events: newEvents }, complete }
}

async function fetchTimedText(
  target: URL,
  options: MediaProxyOptions,
  allowedTestHost: string | undefined,
  signal: AbortSignal
): Promise<Response> {
  const baseHeaders: Record<string, string> = {
    'User-Agent': USER_AGENT,
    Referer: REFERER,
    Origin: ORIGIN,
    'Accept-Encoding': 'identity'
  }
  const visitorData = options.getVisitorData?.()
  if (visitorData) baseHeaders['X-Goog-Visitor-Id'] = visitorData

  let cookieHeader: string | null = null
  if (options.getCookies && isYouTubeTimedTextUrl(target)) {
    try {
      cookieHeader = await options.getCookies()
    } catch {
      cookieHeader = null
    }
  }

  let current = target
  for (let hop = 0; hop <= 5; hop++) {
    const headers: Record<string, string> = { ...baseHeaders }
    // Attach session cookies strictly to YouTube's timedtext endpoint only.
    if (cookieHeader && isYouTubeTimedTextUrl(current)) {
      headers.Cookie = cookieHeader
    }
    const resp = await fetch(current, {
      headers,
      redirect: 'manual',
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)])
    })
    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers.get('location')
      await resp.body?.cancel().catch(() => undefined)
      if (!location) return resp
      const next = new URL(location, current)
      if (!isAllowedUpstream(next, allowedTestHost)) {
        throw new Error('Caption redirect target not allowed')
      }
      current = next
      continue
    }
    return resp
  }
  throw new Error('Too many caption redirects')
}

export async function handleCaptions(
  req: IncomingMessage,
  url: URL,
  res: ServerResponse,
  options: MediaProxyOptions,
  allowedTestHost?: string
): Promise<void> {
  const raw = url.searchParams.get('u')
  const tlang = url.searchParams.get('tlang')
  if (!raw) {
    res.writeHead(400)
    res.end('missing u')
    return
  }
  let target: URL
  try {
    target = new URL(raw)
  } catch {
    res.writeHead(400)
    res.end('invalid url')
    return
  }
  if (!isAllowedUpstream(target, allowedTestHost)) {
    res.writeHead(403)
    res.end('host not allowed')
    return
  }

  const cacheKey = JSON.stringify([target.toString(), tlang ?? ''])
  const cachedVtt = getCachedTranslation(cacheKey)
  if (cachedVtt) {
    res.writeHead(200, {
      'Content-Type': 'text/vtt; charset=utf-8',
      'Cache-Control': 'no-store'
    })
    res.end(req.method === 'HEAD' ? undefined : cachedVtt)
    return
  }

  if (req.method === 'HEAD') {
    res.writeHead(200, {
      'Content-Type': 'text/vtt; charset=utf-8',
      'Cache-Control': 'no-store'
    })
    res.end()
    return
  }

  const controller = new AbortController()
  res.once('close', () => {
    if (!res.writableEnded) controller.abort()
  })

  try {
    target.searchParams.set('fmt', 'json3')

    let pending = inFlightCaptions.get(cacheKey)
    if (!pending) {
      pending = (async () => {
        const upstream = await fetchTimedText(target, options, allowedTestHost, controller.signal)
        if (!upstream.ok) {
          await upstream.body?.cancel().catch(() => undefined)
          return null
        }
        let json = (await upstream.json()) as CaptionJson
        let cacheable = true
        if (tlang) {
          const translated = await translateCaptionJson(json, tlang, controller.signal)
          json = translated.json
          cacheable = translated.complete && !controller.signal.aborted
        }
        const vtt = json3ToVtt(json)
        if (cacheable) {
          setCachedTranslation(cacheKey, vtt)
        }
        return vtt
      })().finally(() => {
        inFlightCaptions.delete(cacheKey)
      })
      inFlightCaptions.set(cacheKey, pending)
    }

    const vtt = await pending
    if (res.writableEnded || res.destroyed) return
    if (vtt === null) {
      if (!res.headersSent) {
        res.writeHead(404)
        res.end('captions unavailable')
      }
      return
    }
    if (!res.headersSent) {
      res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(vtt)
    }
  } catch (err) {
    if (controller.signal.aborted || res.destroyed) return
    console.error('[proxy] caption fetch failed', err)
    if (!res.headersSent) {
      res.writeHead(502)
      res.end('caption error')
    }
  }
}
