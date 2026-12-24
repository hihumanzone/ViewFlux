import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import {
  MediaProxy,
  createRangeSliceStream,
  json3ToVtt,
  rewriteDash,
  rewriteHls
} from '../src/main/proxy'

async function collectText(stream: Readable): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString('utf8')
}

test('createRangeSliceStream slices arbitrary chunk boundaries inclusively', async () => {
  const source = Readable.from([Buffer.from('01234'), Buffer.from('56789'), Buffer.from('abcde')])
  const sliced = await collectText(source.pipe(createRangeSliceStream(3, 10)))
  assert.equal(sliced, '3456789a')

  const openEnded = Readable.from([Buffer.from('01234'), Buffer.from('56789'), Buffer.from('abcde')])
  const tail = await collectText(openEnded.pipe(createRangeSliceStream(11)))
  assert.equal(tail, 'bcde')
})

test('json3ToVtt converts YouTube json3 caption events into valid WebVTT', () => {
  const vtt = json3ToVtt({
    events: [
      { tStartMs: 1500, dDurationMs: 2500, segs: [{ utf8: 'Hello ' }, { utf8: 'world\n!' }] },
      { tStartMs: 5000, segs: [{ utf8: '   ' }] },
      { dDurationMs: 1000, segs: [{ utf8: 'Missing start ignored' }] }
    ]
  })
  assert.ok(vtt.startsWith('WEBVTT\n\n'))
  assert.ok(vtt.includes('00:00:01.500 --> 00:00:04.000\nHello world !\n'))
  assert.ok(!vtt.includes('Missing start ignored'))
})

test('rewriteDash rewrites BaseURL and relative SegmentURL per representation and preserves pot/v', () => {
  const mpd = [
    '<MPD>',
    '<Period>',
    '<AdaptationSet>',
    '<Representation id="1">',
    '<BaseURL>https://rr1---sn.googlevideo.com/videoplayback?itag=137&pot=abc123</BaseURL>',
    '<SegmentList>',
    '<Initialization sourceURL="init.mp4"/>',
    '<SegmentURL media="sq/1" init="sq/0"/>',
    '</SegmentList>',
    '</Representation>',
    '<Representation id="2">',
    '<SegmentURL media="/videoplayback?itag=140"/>',
    '</Representation>',
    '</AdaptationSet>',
    '</Period>',
    '</MPD>'
  ].join('\n')

  const proxyBase = 'http://127.0.0.1:45678'
  const targetUrl = new URL('https://www.youtube.com/api/manifest/dash/id/test?v=vid99')
  const out = rewriteDash(mpd, proxyBase, targetUrl)

  // Must emit valid XML-escaped `&amp;v=` rather than raw `&v=`.
  assert.ok(out.includes('&amp;v=vid99'))
  assert.ok(!out.includes('&v=vid99'))

  const decodeXml = (s: string): string => s.replace(/&amp;/g, '&')
  const matches = [...out.matchAll(/(?:<BaseURL>|(?:media|init|sourceURL)=")([^"<]+)/g)].map((m) =>
    decodeXml(m[1])
  )
  assert.equal(matches.length, 5)

  const [rep1Base, rep1InitEl, rep1Media, rep1Init, rep2Media] = matches.map((m) => new URL(m))
  assert.equal(rep1Base.searchParams.get('v'), 'vid99')
  assert.equal(rep1Media.searchParams.get('v'), 'vid99')
  assert.equal(new URL(rep1InitEl.searchParams.get('u')!).pathname, '/init.mp4')
  const innerMedia = new URL(rep1Media.searchParams.get('u')!)
  assert.equal(innerMedia.origin, 'https://rr1---sn.googlevideo.com')
  assert.equal(innerMedia.pathname, '/sq/1')
  assert.equal(innerMedia.searchParams.get('pot'), 'abc123')

  const innerInit = new URL(rep1Init.searchParams.get('u')!)
  assert.equal(innerInit.pathname, '/sq/0')
  assert.equal(innerInit.searchParams.get('pot'), 'abc123')

  // Closing </Representation> resets base back to documentBase (www.youtube.com origin).
  const innerRep2 = new URL(rep2Media.searchParams.get('u')!)
  assert.equal(innerRep2.origin, 'https://www.youtube.com')
  assert.equal(innerRep2.pathname, '/videoplayback')
})

test('rewriteHls wraps URIs, segment lines, and propagates pot query parameter', () => {
  const m3u8 = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,URI="https://rr1.googlevideo.com/audio.m3u8"',
    '#EXTINF:2.0,',
    'seg/0001.ts',
    ''
  ].join('\n')

  const proxyBase = 'http://127.0.0.1:45678'
  const targetUrl = new URL('https://manifest.googlevideo.com/api/manifest/hls_playlist/index.m3u8?pot=tok9')
  const out = rewriteHls(m3u8, proxyBase, targetUrl)

  const lines = out.split('\n')
  assert.ok(lines[1].includes('http://127.0.0.1:45678/media'))
  assert.ok(lines[3].startsWith('http://127.0.0.1:45678/media'))

  const audioUriMatch = lines[1].match(/URI="([^"]+)"/)
  assert.ok(audioUriMatch)
  const audioTarget = new URL(new URL(audioUriMatch[1]).searchParams.get('u')!)
  assert.equal(audioTarget.searchParams.get('pot'), 'tok9')

  const segTarget = new URL(new URL(lines[3]).searchParams.get('u')!)
  assert.equal(segTarget.href, 'https://manifest.googlevideo.com/api/manifest/hls_playlist/seg/0001.ts?pot=tok9')
})

test('MediaProxy serves manifests and rejects missing, malformed, and disallowed URLs', async (t) => {
  const proxy = new MediaProxy({
    getManifest: async (id) => {
      if (id === 'dash1') return '<MPD><BaseURL>https://rr1.googlevideo.com/videoplayback</BaseURL></MPD>'
      if (id === 'live1') return '#EXTM3U\n#EXTINF:2.0,\nchunk.ts\n'
      return null
    }
  })

  const baseUrl = await proxy.start()
  t.after(() => proxy.stop())

  const dashRes = await fetch(`${baseUrl}/manifest?id=dash1`)
  assert.equal(dashRes.status, 200)
  assert.equal(dashRes.headers.get('content-type'), 'application/dash+xml')
  assert.ok((await dashRes.text()).includes('<MPD>'))

  const hlsRes = await fetch(`${baseUrl}/manifest?id=live1`)
  assert.equal(hlsRes.status, 200)
  assert.equal(hlsRes.headers.get('content-type'), 'application/vnd.apple.mpegurl')

  assert.equal((await fetch(`${baseUrl}/manifest`)).status, 400)
  assert.equal((await fetch(`${baseUrl}/manifest?id=missing`)).status, 404)
  assert.equal((await fetch(`${baseUrl}/media`)).status, 400)
  assert.equal((await fetch(`${baseUrl}/media?u=not-a-valid-url`)).status, 400)
  assert.equal(
    (await fetch(`${baseUrl}/media?u=${encodeURIComponent('https://evil.example.com/secret')}`)).status,
    403
  )
  assert.equal((await fetch(`${baseUrl}/unknown`)).status, 404)
  assert.equal((await fetch(`${baseUrl}/media`, { method: 'OPTIONS' })).status, 204)
})

test('MediaProxy enforces per-session path token and rejects spoofed Host header', async (t) => {
  const proxy = new MediaProxy({
    getManifest: async () => '<MPD><BaseURL>https://rr1.googlevideo.com/videoplayback</BaseURL></MPD>'
  })
  const baseUrl = await proxy.start()
  t.after(() => proxy.stop())

  const parsed = new URL(baseUrl)
  // Missing session token prefix must fail closed.
  const noTokenRes = await fetch(`${parsed.origin}/manifest?id=dash1`)
  assert.ok(noTokenRes.status === 403 || noTokenRes.status === 404)

  // Spoofed Host header (DNS rebinding) must be rejected.
  const http = await import('node:http')
  const spoofStatus = await new Promise<number>((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: Number(parsed.port),
        path: `${parsed.pathname}/manifest?id=dash1`,
        headers: { Host: 'evil.example.com' }
      },
      (res) => {
        res.resume()
        resolve(res.statusCode ?? 0)
      }
    )
    req.on('error', reject)
    req.end()
  })
  assert.equal(spoofStatus, 403)
})

test('json3ToVtt escapes WEBVTT/arrow sequences and rolls over millisecond rounding cleanly', () => {
  const vtt = json3ToVtt({
    events: [
      { tStartMs: 59999.6, dDurationMs: 1000, segs: [{ utf8: 'a --> b' }] },
      { tStartMs: 65000, dDurationMs: 500, segs: [{ utf8: 'WEBVTT\n\nline' }] }
    ]
  })
  assert.ok(vtt.includes('00:01:00.000 --> 00:01:01.000'))
  assert.ok(!vtt.includes('a --> b'))
})

test('rewriteDash rewrites SegmentBase indexRange/initialization URLs inside BaseURL representation', () => {
  const mpd = [
    '<MPD>',
    '<Period><AdaptationSet><Representation id="1">',
    '<BaseURL>https://rr1---sn.googlevideo.com/videoplayback?itag=137</BaseURL>',
    '<SegmentBase indexRange="0-999"><Initialization sourceURL="init.seg"/></SegmentBase>',
    '</Representation></AdaptationSet></Period>',
    '</MPD>'
  ].join('\n')
  const out = rewriteDash(mpd, 'http://127.0.0.1:45678/tok', new URL('https://www.youtube.com/manifest?v=vid1'))
  assert.ok(out.includes('http://127.0.0.1:45678/tok/media?u='))
  assert.ok(out.includes('sourceURL="http://127.0.0.1:45678/tok/media?u='))
})
