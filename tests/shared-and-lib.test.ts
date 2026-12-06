import assert from 'node:assert/strict'
import { test } from 'node:test'
import { audioItagFromUrl, isAudioItagUrl, languageName } from '../src/shared/media'
import { normalizeSubtitleStyle, subtitleCssVars } from '../src/shared/subtitles'
import { formatDuration, formatVideoPublished } from '../src/renderer/src/lib/format'
import { parse as parseRoute } from '../src/renderer/src/lib/router'
import { parseTimeString, resolveYouTubeUrl } from '../src/renderer/src/lib/youtubeUrl'

test('subtitle helpers normalize out-of-range styles cleanly and generate CSS variables', () => {
  const normalized = normalizeSubtitleStyle({ size: 0.1, color: '', background: 'invalid' as never })
  assert.deepEqual(normalized, {
    size: 0.6,
    color: '#ffffff',
    background: 'solid'
  })

  const snapped = normalizeSubtitleStyle({ size: 0.6500000000000001, color: '#fde047', background: 'none' })
  assert.equal(snapped.size, 0.65)
  assert.deepEqual(subtitleCssVars(snapped, 1000), {
    '--subtitle-font-size': '22px',
    '--subtitle-color': '#fde047',
    '--subtitle-background': 'transparent',
    '--subtitle-shadow': 'none'
  })
})

test('media itag and language helpers identify audio streams accurately', () => {
  assert.equal(isAudioItagUrl('https://rr1.googlevideo.com/videoplayback/itag/140/source/youtube'), true)
  assert.equal(isAudioItagUrl('https://rr1.googlevideo.com/videoplayback?itag=234'), true)
  assert.equal(isAudioItagUrl('https://rr1.googlevideo.com/videoplayback/sgovp/itag/140/'), false)
  assert.equal(audioItagFromUrl('https://rr1.googlevideo.com/videoplayback?itag=234'), 234)
  assert.equal(audioItagFromUrl('https://rr1.googlevideo.com/videoplayback?itag=137'), null)

  assert.equal(languageName('en'), 'English')
  assert.equal(languageName('es-419'), 'Spanish (Latin America)')
  assert.equal(languageName('fr-CA'), 'French')
  assert.equal(languageName('zz-aa'), 'zz-AA')
})

test('resolveYouTubeUrl and parseTimeString support links, playlists, handles, and timestamps', () => {
  assert.equal(parseTimeString('90'), 90)
  assert.equal(parseTimeString('1h2m3s'), 3723)
  assert.equal(parseTimeString('not-a-time'), null)

  assert.equal(
    resolveYouTubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLabc&t=1m30s'),
    '#/watch/dQw4w9WgXcQ?list=yt:PLabc&t=90'
  )
  assert.equal(
    resolveYouTubeUrl('<https://youtu.be/dQw4w9WgXcQ?t=45>.'),
    '#/watch/dQw4w9WgXcQ?t=45'
  )
  assert.equal(resolveYouTubeUrl('https://www.youtube.com/shorts/abcDEF123'), '#/watch/abcDEF123')
  assert.equal(resolveYouTubeUrl('https://www.youtube.com/playlist?list=PLxyz'), '#/ytpl/PLxyz')
  assert.equal(resolveYouTubeUrl('https://www.youtube.com/@mkbhd/streams'), '#/channel/%40mkbhd?tab=live')
  assert.deepEqual(parseRoute('#/channel/%40mkbhd?tab=live'), {
    name: 'channel',
    channelId: '@mkbhd',
    tab: 'live'
  })
  assert.equal(resolveYouTubeUrl('https://vimeo.com/123456'), null)
})

test('formatters and hash router handle standard and fallback routes', () => {
  assert.equal(formatDuration(65), '1:05')
  assert.equal(formatDuration(3661), '1:01:01')

  assert.equal(formatVideoPublished({ isLive: true, published: '1 hour ago' }), 'Live')
  assert.equal(
    formatVideoPublished({ publishTimestamp: Date.now() - 3 * 24 * 60 * 60 * 1000 }),
    '3 days ago'
  )

  assert.deepEqual(parseRoute('#/watch/vid1?list=yt:PL9&t=42'), {
    name: 'watch',
    videoId: 'vid1',
    listId: 'yt:PL9',
    time: 42
  })
  assert.deepEqual(parseRoute('#/channel/@handle?tab=live'), {
    name: 'channel',
    channelId: '@handle',
    tab: 'live'
  })
  assert.deepEqual(parseRoute('#/search?q=lofi&f=playlists'), {
    name: 'search',
    query: 'lofi',
    filter: 'playlists'
  })
  assert.deepEqual(parseRoute('#/unknown-route'), {
    name: 'search',
    query: '',
    filter: 'all'
  })
})
