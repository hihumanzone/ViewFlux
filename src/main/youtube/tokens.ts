import { randomUUID } from 'node:crypto'
import type { ContinuationEntry } from './types'

export class TokenStore {
  private readonly continuations = new Map<string, ContinuationEntry>()
  private readonly inFlight = new Map<string, Promise<unknown>>()

  set(entry: ContinuationEntry): string {
    const token = randomUUID()
    this.continuations.set(token, entry)
    this.prune()
    return token
  }

  get(token: string): ContinuationEntry | undefined {
    return this.continuations.get(token)
  }

  delete(token: string): boolean {
    return this.continuations.delete(token)
  }

  /**
   * Executes a continuation lookup at most once for duplicate overlapping triggers
   * (e.g. rapid IntersectionObserver fires), sharing the in-flight promise and
   * invalidating the token once settled.
   */
  consumeOnce<T>(
    token: string,
    runner: (entry: ContinuationEntry) => Promise<T>,
    empty: () => T
  ): Promise<T> {
    const pending = this.inFlight.get(token) as Promise<T> | undefined
    if (pending) return pending
    const entry = this.continuations.get(token)
    if (!entry) return Promise.resolve(empty())
    const task = runner(entry).finally(() => {
      this.continuations.delete(token)
      this.inFlight.delete(token)
    })
    this.inFlight.set(token, task)
    return task
  }

  private prune(): void {
    while (this.continuations.size > 60) {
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
