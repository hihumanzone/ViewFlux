import { randomUUID } from 'node:crypto'
import type { ContinuationEntry } from './types'

const DEFAULT_TOKEN_TTL_MS = 30 * 60 * 1000
const MAX_TOKENS = 120

interface StoredEntry {
  entry: ContinuationEntry
  expiresAt: number
}

export class TokenStore {
  private readonly continuations = new Map<string, StoredEntry>()
  private readonly inFlight = new Map<string, Promise<unknown>>()

  set(entry: ContinuationEntry): string {
    const token = randomUUID()
    this.continuations.set(token, { entry, expiresAt: Date.now() + DEFAULT_TOKEN_TTL_MS })
    this.prune()
    return token
  }

  /**
   * Executes a continuation lookup once per overlapping trigger. Tokens are
   * deleted only after a successful fetch (or kind mismatch), so transient
   * network errors can be retried cleanly by the caller.
   */
  consumeOnce<T>(
    token: string,
    runner: (entry: ContinuationEntry) => Promise<T>,
    empty: () => T,
    expectedKind?: ContinuationEntry['kind']
  ): Promise<T> {
    const pending = this.inFlight.get(token) as Promise<T> | undefined
    if (pending) return pending
    const stored = this.continuations.get(token)
    if (!stored || Date.now() >= stored.expiresAt) {
      if (stored) this.continuations.delete(token)
      return Promise.resolve(empty())
    }
    if (expectedKind && stored.entry.kind !== expectedKind) {
      return Promise.resolve(empty())
    }
    const task = runner(stored.entry)
      .then((result) => {
        this.continuations.delete(token)
        return result
      })
      .finally(() => {
        this.inFlight.delete(token)
      })
    this.inFlight.set(token, task)
    return task
  }

  clear(): void {
    this.continuations.clear()
    this.inFlight.clear()
  }

  private prune(): void {
    const now = Date.now()
    if (this.continuations.size > MAX_TOKENS) {
      for (const [k, v] of this.continuations) {
        if (now >= v.expiresAt) this.continuations.delete(k)
      }
    }
    while (this.continuations.size > MAX_TOKENS) {
      const first = this.continuations.keys().next().value
      if (!first) break
      this.continuations.delete(first)
    }
  }
}

export function pruneMap<K, V>(map: Map<K, V>, max = 100): void {
  while (map.size > max) {
    const first = map.keys().next().value
    if (!first) break
    map.delete(first)
  }
}
