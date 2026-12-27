import { runInNewContext } from 'node:vm'
import type { Innertube } from 'youtubei.js'
import { emitPlayerDebugLog } from '../debugLogger'
import { poTokenService } from './pot'

/**
 * Primary desktop InnerTube client profile paired with PO Token support.
 * `retrieve_player: true` lets youtubei.js decipher `n`/`sig` stream parameters
 * inside a restricted `node:vm` context with no access to `process`, `require`, or `fs`.
 */
export const CLIENT = 'VISIONOS' as const

let ytInstance: Innertube | null = null
let initPromise: Promise<Innertube> | null = null
let clientGeneration = 0
const resetListeners = new Set<() => void>()

export function getClientGeneration(): number {
  return clientGeneration
}

export function onClientReset(listener: () => void): () => void {
  resetListeners.add(listener)
  return () => resetListeners.delete(listener)
}

export async function resetClient(): Promise<void> {
  clientGeneration++
  ytInstance = null
  initPromise = null
  for (const listener of resetListeners) {
    try {
      listener()
    } catch {
      /* ignore listener errors during reset */
    }
  }
}

export function getSessionVisitorData(): string | null {
  return ytInstance?.session?.context?.client?.visitorData ?? null
}

export async function getClient(): Promise<Innertube> {
  if (ytInstance) return ytInstance
  if (!initPromise) {
    const startGen = clientGeneration
    initPromise = (async () => {
      const { Innertube, Log, Parser, Platform } = await import('youtubei.js')
      Log.setLevel(Log.Level.NONE)
      Parser.setParserErrorHandler((err) => {
        if (process.env.NODE_ENV !== 'production') {
          emitPlayerDebugLog({
            level: 'debug',
            subsystem: 'MANIFEST',
            action: 'PARSER_NODE_SKIPPED',
            message: err instanceof Error ? err.message : 'Skipped unparseable InnerTube node'
          })
        }
      })

      // Execute decipher JS inside a fresh VM realm (no Node globals, hard timeout).
      Platform.shim.eval = (async (data: { output: string }) => {
        return runInNewContext(`(function(){\n${data.output}\n})()`, Object.create(null), {
          timeout: 2000
        })
      }) as typeof Platform.shim.eval

      // Never seed Innertube's session integrity dimensions with a fake
      // cold-start placeholder token — only pass an authentic PO token.
      const sessionTokenInfo = await poTokenService.resolveSessionTokenInfo()
      const sessionToken =
        sessionTokenInfo.source !== 'coldstart' ? (sessionTokenInfo.token ?? undefined) : undefined
      const visitorData = poTokenService.getVisitorData() ?? undefined

      const yt = await Innertube.create({
        retrieve_player: true,
        lang: 'en',
        location: 'US',
        po_token: sessionToken,
        visitor_data: visitorData
      })

      poTokenService.setChallengeFetcher(async () => {
        const challenge = await yt.getAttestationChallenge('ENGAGEMENT_TYPE_UNBOUND')
        if (!challenge.bg_challenge) {
          throw new Error('No bg_challenge in attestation response')
        }
        const bg = challenge.bg_challenge as {
          interpreter_url?: { private_do_not_access_or_else_trusted_resource_url_wrapped_value?: string }
          interpreter_hash?: string
          program?: string
          global_name?: string
        }
        const interpreterUrl =
          bg.interpreter_url?.private_do_not_access_or_else_trusted_resource_url_wrapped_value
        if (!interpreterUrl) {
          throw new Error('No interpreter_url in bg_challenge')
        }
        return {
          interpreterUrl,
          interpreterHash: bg.interpreter_hash ?? '',
          program: bg.program ?? '',
          globalName: bg.global_name ?? ''
        }
      })

      if (clientGeneration !== startGen) {
        return getClient()
      }
      ytInstance = yt
      return yt
    })().catch((err) => {
      if (clientGeneration === startGen) initPromise = null
      throw err
    })
  }
  return initPromise
}
