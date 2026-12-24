import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { StreamRegistry } from '../streamRegistry'
import { handleCaptions } from './captions'
import { handleMedia } from './media'
import {
  isAllowedProxyOrigin,
  isValidLoopbackHost,
  type MediaProxyOptions,
  type ProxyDebugLogEntry
} from './utils'

/**
 * Localhost reverse proxy for YouTube media with per-session path auth token,
 * strict Host validation, scoped Origin headers, Range passthrough/slicing,
 * and automatic expired-URL recovery.
 */
export class MediaProxy {
  private readonly options: MediaProxyOptions
  private readonly registry: StreamRegistry
  private readonly allowedTestHost?: string
  private readonly authToken: string
  private readonly inFlightManifests = new Map<string, Promise<string | null>>()
  private server: Server | null = null
  private startPromise: Promise<string> | null = null
  private port = 0

  constructor(options: MediaProxyOptions) {
    this.options = options
    this.registry = options.streamRegistry ?? new StreamRegistry()
    this.allowedTestHost =
      options.allowedTestHost === '127.0.0.1' ? options.allowedTestHost : undefined
    this.authToken = randomBytes(18).toString('base64url')
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.port}/${this.authToken}`
  }

  async start(): Promise<string> {
    if (this.server && this.port > 0) return this.baseUrl
    if (this.startPromise) return this.startPromise

    this.startPromise = new Promise<string>((resolve, reject) => {
      const server = createServer((req, res) => {
        this.handle(req, res).catch((err) => {
          console.error('[proxy] unhandled error', err)
          if (!res.headersSent) res.writeHead(502)
          res.end()
        })
      })
      server.once('error', (err) => {
        this.server = null
        this.port = 0
        this.startPromise = null
        reject(err)
      })
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        if (address && typeof address === 'object') this.port = address.port
        this.server = server
        this.startPromise = null
        resolve(this.baseUrl)
      })
    })
    return this.startPromise
  }

  async stop(): Promise<void> {
    if (!this.server) return
    const server = this.server
    this.server = null
    this.inFlightManifests.clear()
    try {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections()
    } catch {
      /* ignore on older typings */
    }
    await new Promise<void>((resolve) => {
      const done = (): void => resolve()
      const timer = setTimeout(done, 1500)
      timer.unref?.()
      server.close(() => {
        clearTimeout(timer)
        done()
      })
    })
  }

  private setCors(req: IncomingMessage, res: ServerResponse): void {
    const allowedOrigin = isAllowedProxyOrigin(req.headers.origin)
    if (allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', allowedOrigin)
      res.setHeader('Vary', 'Origin')
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS')
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Range, Content-Type, Authorization, X-Client-Data, Accept, If-Range, If-None-Match, If-Modified-Since'
    )
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Content-Range, Content-Length, Accept-Ranges, Date, ETag, X-ViewFlux-Healed, X-ViewFlux-Recovery'
    )
  }

  private debugLog(entry: ProxyDebugLogEntry): void {
    this.options.onDebugLog?.(entry)
  }

  private getManifestCoalesced(videoId: string, force: boolean): Promise<string | null> {
    const key = `${videoId}:${force ? '1' : '0'}`
    const existing = this.inFlightManifests.get(key)
    if (existing) return existing
    const p = this.options.getManifest(videoId, force).finally(() => {
      this.inFlightManifests.delete(key)
    })
    this.inFlightManifests.set(key, p)
    return p
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (this.port > 0 && !isValidLoopbackHost(req.headers.host, this.port)) {
      res.writeHead(403)
      res.end('invalid host')
      return
    }

    this.setCors(req, res)

    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD, OPTIONS' })
      res.end('method not allowed')
      return
    }

    let url: URL
    try {
      url = new URL(req.url ?? '/', `http://127.0.0.1:${this.port}`)
    } catch {
      res.writeHead(400)
      res.end('invalid request url')
      return
    }

    const tokenPrefix = `/${this.authToken}`
    if (!url.pathname.startsWith(`${tokenPrefix}/`)) {
      res.writeHead(403)
      res.end('unauthorized proxy request')
      return
    }

    const routePath = url.pathname.slice(tokenPrefix.length)

    if (routePath === '/manifest') {
      const videoId = url.searchParams.get('id')
      if (!videoId) {
        res.writeHead(400)
        res.end('missing id')
        return
      }
      const manifest = await this.getManifestCoalesced(
        videoId,
        url.searchParams.get('refresh') === '1'
      )
      if (!manifest) {
        res.writeHead(404)
        res.end('manifest unavailable')
        return
      }
      const isHls = manifest.trimStart().startsWith('#EXTM3U')
      res.writeHead(200, {
        'Content-Type': isHls ? 'application/vnd.apple.mpegurl' : 'application/dash+xml',
        'Cache-Control': 'no-store'
      })
      res.end(req.method === 'HEAD' ? undefined : manifest)
      return
    }

    if (routePath === '/captions') {
      await handleCaptions(req, url, res, this.options, this.allowedTestHost)
      return
    }

    if (
      routePath === '/media' ||
      routePath === '/media.ts' ||
      routePath === '/media.aac' ||
      routePath === '/media.m3u8'
    ) {
      await handleMedia(req, url, res, {
        baseUrl: this.baseUrl,
        options: this.options,
        registry: this.registry,
        allowedTestHost: this.allowedTestHost,
        debugLog: (entry) => this.debugLog(entry)
      })
      return
    }

    res.writeHead(404)
    res.end('not found')
  }
}
