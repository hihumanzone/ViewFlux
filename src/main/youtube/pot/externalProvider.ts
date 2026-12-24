export interface ExternalPotResponse {
  po_token?: string
  poToken?: string
  token?: string
  error?: string
}

const MAX_TOTAL_BUDGET_MS = 5_000
const PER_ATTEMPT_TIMEOUT_MS = 2_500
const MAX_TOKEN_LENGTH = 4_096

function normalizeBaseUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    parsed.search = ''
    parsed.hash = ''
    return parsed.toString().replace(/\/+$/, '')
  } catch {
    return null
  }
}

function extractToken(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null
  const record = data as ExternalPotResponse
  const token = record.po_token ?? record.poToken ?? record.token
  if (typeof token !== 'string') return null
  const trimmed = token.trim()
  if (!trimmed || trimmed.length > MAX_TOKEN_LENGTH) return null
  return trimmed
}

export class ExternalPoProvider {
  private readonly baseUrl: string
  private readonly normalizedBaseUrl: string | null
  private preferredEndpoint: { url: string; method: 'POST' | 'GET' } | null = null

  constructor(baseUrl: string = 'http://127.0.0.1:4416') {
    this.baseUrl = baseUrl
    this.normalizedBaseUrl = normalizeBaseUrl(baseUrl)
  }

  get url(): string {
    return this.normalizedBaseUrl ?? this.baseUrl.replace(/\/+$/, '')
  }

  async ping(): Promise<boolean> {
    if (!this.normalizedBaseUrl) return false
    try {
      const res = await fetch(`${this.normalizedBaseUrl}/ping`, {
        signal: AbortSignal.timeout(2000)
      })
      return res.ok
    } catch {
      return false
    }
  }

  async getPoToken(contentBinding: string): Promise<string | null> {
    if (!this.normalizedBaseUrl) return null
    const deadline = Date.now() + MAX_TOTAL_BUDGET_MS

    const candidates: { url: string; method: 'POST' | 'GET' }[] = []
    if (this.preferredEndpoint) {
      candidates.push(this.preferredEndpoint)
    }
    for (const path of ['/get_pot', '/token', '/']) {
      const url = `${this.normalizedBaseUrl}${path}`
      for (const method of ['POST', 'GET'] as const) {
        if (this.preferredEndpoint?.url === url && this.preferredEndpoint.method === method) continue
        candidates.push({ url, method })
      }
    }

    for (const candidate of candidates) {
      const remaining = deadline - Date.now()
      if (remaining <= 200) break
      const timeoutMs = Math.min(PER_ATTEMPT_TIMEOUT_MS, remaining)

      try {
        let res: Response
        if (candidate.method === 'POST') {
          res = await fetch(candidate.url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              content_binding: contentBinding,
              video_id: contentBinding
            }),
            signal: AbortSignal.timeout(timeoutMs)
          })
        } else {
          const getUrl = new URL(candidate.url)
          getUrl.searchParams.set('content_binding', contentBinding)
          getUrl.searchParams.set('video_id', contentBinding)
          res = await fetch(getUrl.toString(), {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: AbortSignal.timeout(timeoutMs)
          })
        }

        if (!res.ok) {
          void res.body?.cancel().catch(() => undefined)
          continue
        }
        const token = extractToken(await res.json())
        if (token) {
          this.preferredEndpoint = candidate
          return token
        }
      } catch {
        // Move to next candidate within overall budget
      }
    }
    return null
  }
}
