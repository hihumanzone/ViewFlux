import assert from 'node:assert/strict'
import { test } from 'node:test'
import { safeText } from '../src/shared/text'
import { isRadioItem } from '../src/main/youtube/mappers'
import {
  detectStreamFlags,
  extractVideoChapters,
  parseAgoDays,
  parseCompactCount,
  parseDescriptionChapters,
  parseDurationText,
  parsePublishedTimestamp,
  splitReleaseByline
} from '../src/main/youtube/parsers'

test('safeText extracts text shapes safely including cyclic objects', () => {
  assert.equal(safeText('plain text'), 'plain text')
  assert.equal(safeText({ simpleText: 'simple' }), 'simple')
  assert.equal(safeText({ runs: [{ text: 'part 1 ' }, { text: 'part 2' }] }), 'part 1 part 2')

  const cyclic: Record<string, unknown> = {}
  cyclic.text = cyclic
  assert.equal(safeText(cyclic), '')
})

test('parseAgoDays handles relative YouTube publish strings', () => {
  assert.equal(parseAgoDays('6 hours ago'), 0.25)
  assert.equal(parseAgoDays('Streamed live 3 days ago'), 3)
  assert.equal(parseAgoDays('2 weeks ago'), 14)
  assert.equal(parseAgoDays('4 months ago'), 120)
  assert.equal(parseAgoDays('1 year ago'), 365)
  assert.equal(parseAgoDays(null), null)
})

test('parseCompactCount and parseDurationText handle YouTube card metadata', () => {
  assert.equal(parseCompactCount('8.1M views'), 8_100_000)
  assert.equal(parseCompactCount('1.8B'), 1_800_000_000)
  assert.equal(parseCompactCount('12.5K watching'), 12_500)
  assert.equal(parseCompactCount('960 views'), 960)
  assert.equal(parseCompactCount('no views'), null)

  assert.equal(parseDurationText('47:42'), 47 * 60 + 42)
  assert.equal(parseDurationText('1:02:03'), 3723)
  assert.equal(parseDurationText('LIVE'), null)
})

test('parsePublishedTimestamp and detectStreamFlags extract dates and stream badges consistently', () => {
  const iso = '2024-04-12T10:00:00Z'
  assert.equal(parsePublishedTimestamp('3 days ago', iso), Date.parse(iso))
  assert.equal(parsePublishedTimestamp('Streamed live on Apr 12, 2024'), Date.parse('Apr 12, 2024'))
  assert.equal(parsePublishedTimestamp('Premiered 2023-11-05'), Date.parse('2023-11-05'))
  assert.equal(parsePublishedTimestamp('3 days ago'), null)

  assert.deepEqual(
    detectStreamFlags({ isLive: true, hasStartTimestamp: true, textCandidates: ['Streamed live'] }),
    { isLive: true, isPremiere: false, isStreamed: false }
  )
  assert.deepEqual(
    detectStreamFlags({ badges: [{ label: 'Premiere' }], textCandidates: ['Streamed 2 days ago'] }),
    { isLive: false, isPremiere: true, isStreamed: true }
  )
})

test('parseDescriptionChapters parses valid chapter lists and inserts Intro when first chapter > 0s', () => {
  const valid = ['0:03 Setup', '1:20 Main Topic', '04:05 Wrap Up'].join('\n')
  const chapters = parseDescriptionChapters(valid, 300)
  assert.deepEqual(chapters, [
    { title: 'Intro', start: 0, end: 3, thumbnail: null },
    { title: 'Setup', start: 3, end: 80, thumbnail: null },
    { title: 'Main Topic', start: 80, end: 245, thumbnail: null },
    { title: 'Wrap Up', start: 245, end: 300, thumbnail: null }
  ])

  assert.deepEqual(parseDescriptionChapters('0:00 Single Chapter', 120), [])
  assert.deepEqual(parseDescriptionChapters('0:00 First\n0:30 Second\n0:20 Out Of Order', 120), [])
  assert.deepEqual(parseDescriptionChapters('0:00 First\n5:00 Past End', 180), [])
})

test('extractVideoChapters prefers official player markers over description timestamps', () => {
  const info = {
    player_overlays: {
      decorated_player_bar: {
        player_bar: {
          markers_map: [
            {
              value: {
                chapters: [
                  { title: { text: 'Official One' }, time_range_start_millis: 0 },
                  { title: { text: 'Official Two' }, time_range_start_millis: 60_000 }
                ]
              }
            }
          ]
        }
      }
    }
  }
  const chapters = extractVideoChapters(info, 150, '0:00 Fallback A\n1:00 Fallback B')
  assert.equal(chapters.length, 2)
  assert.equal(chapters[0].title, 'Official One')
  assert.equal(chapters[1].title, 'Official Two')

  const fallback = extractVideoChapters({}, 150, '0:00 Fallback A\n1:00 Fallback B')
  assert.equal(fallback.length, 2)
  assert.equal(fallback[0].title, 'Fallback A')
})

test('splitReleaseByline and isRadioItem classify music releases and radio mixes', () => {
  assert.deepEqual(splitReleaseByline('Artist Name · Jun 26, 2024'), {
    artist: 'Artist Name',
    year: '2024'
  })
  assert.deepEqual(splitReleaseByline('Artist, Featured · 2024'), {
    artist: 'Artist, Featured',
    year: '2024'
  })
  assert.deepEqual(splitReleaseByline('Single · Indie Act'), {
    artist: 'Single · Indie Act',
    year: null
  })

  assert.equal(isRadioItem('RD12345', 'My Mix', 'Mix'), true)
  assert.equal(isRadioItem('PL12345', 'Saved Playlist', 'YouTube'), false)
  assert.equal(isRadioItem('PL999', 'Radio', null, 'radio'), true)
})
