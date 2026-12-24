import { isAudioItagUrl } from '../../shared/media'
import { decodeXmlEntities, encodeXmlEntities, isGoogleMediaHost } from './utils'

/**
 * Rewrites an HLS playlist (master or variant) so all HTTP(S) URI references
 * route through our local reverse proxy.
 */
export function rewriteHls(
  content: string,
  proxyBase: string,
  targetUrl: URL,
  videoId?: string
): string {
  const lines = content.split(/\r?\n/)
  const out: string[] = []
  const isAudioPlaylist = isAudioItagUrl(targetUrl.href)

  const wrap = (rawUri: string, forceAudio = false): string => {
    const trimmed = rawUri.trim()
    if (
      !trimmed ||
      trimmed.startsWith(proxyBase) ||
      trimmed.startsWith('data:') ||
      trimmed.startsWith('skd:') ||
      trimmed.startsWith('urn:')
    ) {
      return trimmed
    }
    try {
      const resolved = new URL(trimmed, targetUrl)
      if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') {
        return trimmed
      }
      const potParam = targetUrl.searchParams.get('pot')
      if (potParam && !resolved.searchParams.has('pot') && isGoogleMediaHost(resolved.hostname)) {
        resolved.searchParams.set('pot', potParam)
      }
      const resolvedStr = resolved.toString()
      const isSegment =
        resolved.pathname.includes('/sq/') ||
        resolved.pathname.includes('/file/seg.ts') ||
        resolved.pathname.includes('/seg.ts') ||
        resolved.pathname.includes('/govp/') ||
        resolved.pathname.includes('/goap/')
      const isAudio = forceAudio || isAudioPlaylist || isAudioItagUrl(resolvedStr)

      let ext = ''
      if (resolved.pathname.endsWith('.m3u8') && !isSegment) {
        ext = '.m3u8'
      } else if (isAudio) {
        ext = '.aac'
      } else {
        ext = '.ts'
      }
      const vParam = videoId || targetUrl.searchParams.get('v') || targetUrl.searchParams.get('id')
      const vQuery = vParam ? `&v=${encodeURIComponent(vParam)}` : ''
      return `${proxyBase}/media${ext}?u=${encodeURIComponent(resolvedStr)}${vQuery}`
    } catch {
      return trimmed
    }
  }

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) {
      out.push(line)
      continue
    }

    if (trimmed.startsWith('#')) {
      if (trimmed.includes('URI=')) {
        const isAudioTag = trimmed.includes('TYPE=AUDIO')
        const rewrittenTag = line.replace(/URI=(["'])(.*?)\1/g, (_match, quote, uri) => {
          return `URI=${quote}${wrap(uri, isAudioTag)}${quote}`
        })
        out.push(rewrittenTag)
      } else {
        out.push(line)
      }
      continue
    }

    out.push(wrap(trimmed))
  }

  return out.join('\n')
}

/**
 * Rewrites a DASH MPD so every media reference routes through the local proxy,
 * resolving nested `<BaseURL>` scopes across `<Period>`, `<AdaptationSet>`, and
 * `<Representation>` and properly decoding/re-encoding XML entities.
 */
export function rewriteDash(
  content: string,
  proxyBase: string,
  targetUrl: URL,
  videoId?: string
): string {
  const documentBase = targetUrl.toString()
  const baseStack: string[] = [documentBase]
  const currentBase = (): string => baseStack[baseStack.length - 1] ?? documentBase
  const setCurrentBase = (next: string): void => {
    baseStack[baseStack.length - 1] = next
  }

  const wrap = (rawEscaped: string): string => {
    const trimmed = decodeXmlEntities(rawEscaped.trim())
    if (!trimmed || trimmed.startsWith(proxyBase)) {
      return rawEscaped
    }
    let resolved: URL
    try {
      resolved = new URL(trimmed, currentBase())
      if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') {
        return rawEscaped
      }
      let potParam = targetUrl.searchParams.get('pot')
      if (!potParam) {
        try {
          potParam = new URL(currentBase()).searchParams.get('pot')
        } catch {
          /* ignore */
        }
      }
      if (potParam && isGoogleMediaHost(resolved.hostname) && !resolved.searchParams.has('pot')) {
        resolved.searchParams.set('pot', potParam)
      }
    } catch {
      return rawEscaped
    }
    const vParam = videoId || targetUrl.searchParams.get('v') || targetUrl.searchParams.get('id')
    const vQuery = vParam ? `&v=${encodeURIComponent(vParam)}` : ''
    return encodeXmlEntities(`${proxyBase}/media?u=${encodeURIComponent(resolved.toString())}${vQuery}`)
  }

  return content.replace(
    /<BaseURL(\b[^>]*)>([\s\S]*?)<\/BaseURL>|<(Period|AdaptationSet|Representation)\b[^>]*>|<\/(Period|AdaptationSet|Representation)>|<(?:SegmentURL|Initialization|SegmentTemplate|SegmentBase)\b[^>]*\/?>/g,
    (
      match,
      baseAttrs: string | undefined,
      baseUrl: string | undefined,
      openScope: string | undefined,
      closeScope: string | undefined
    ) => {
      if (baseUrl !== undefined) {
        const inner = decodeXmlEntities(baseUrl.trim())
        if (inner) {
          try {
            setCurrentBase(new URL(inner, currentBase()).toString())
          } catch {
            /* keep previous base */
          }
        }
        return `<BaseURL${baseAttrs ?? ''}>${wrap(baseUrl)}</BaseURL>`
      }
      if (openScope) {
        baseStack.push(currentBase())
        return match
      }
      if (closeScope) {
        if (baseStack.length > 1) baseStack.pop()
        return match
      }
      return match.replace(
        /\b(media|init|index|sourceURL|initialization)="([^"]*)"/g,
        (_m, attr: string, value: string) => {
          if (value.includes('$')) return `${attr}="${value}"`
          return `${attr}="${wrap(value)}"`
        }
      )
    }
  )
}
