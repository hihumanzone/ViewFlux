import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Store } from '../src/main/store'
import type { HistoryEntry, PlaylistVideo } from '../src/shared/types'

function createTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'viewflux-store-test-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function makeVideo(videoId: string, title: string): PlaylistVideo {
  return {
    videoId,
    title,
    author: 'Test Author',
    authorId: 'UCtest',
    authorAvatar: null,
    duration: 120,
    thumbnail: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
    addedAt: 1700000000000,
    viewCount: 1000,
    published: '2 days ago',
    publishTimestamp: null
  }
}

test('Store persists windowMaximized, history metadata, and deduplicated playlists across restarts', async (t) => {
  const dir = createTempDir(t)
  const store1 = new Store({ userDataDir: dir })
  await store1.ready()

  assert.equal(store1.getWindowMaximized(), false)
  store1.setWindowMaximized(true)

  const historyEntry: HistoryEntry = {
    videoId: 'vid1',
    title: 'Sample Video',
    author: 'Channel One',
    authorId: 'UC123',
    authorAvatar: 'https://yt3.ggpht.com/avatar.jpg',
    duration: 240,
    position: 10,
    watchedAt: 1700000001000,
    thumbnail: 'https://i.ytimg.com/vi/vid1/mqdefault.jpg',
    viewCount: 4200,
    published: '1 day ago',
    publishTimestamp: 1699900000000,
    isLive: false,
    isPremiere: false
  }
  store1.addHistory(historyEntry)
  store1.updateHistoryPosition('vid1', 55)

  const playlist = store1.createPlaylistWithVideos('  Road Trip  ', [
    makeVideo('vid1', 'First'),
    makeVideo('vid2', 'Second'),
    makeVideo('vid1', 'Duplicate Should Be Dropped'),
    makeVideo('vid3', 'Third')
  ])
  assert.equal(playlist.name, 'Road Trip')
  assert.deepEqual(
    playlist.videos.map((v) => v.videoId),
    ['vid1', 'vid2', 'vid3']
  )

  await store1.flush()

  const persisted = JSON.parse(readFileSync(join(dir, 'viewflux-data.json'), 'utf8'))
  assert.equal(persisted.windowMaximized, true)

  const store2 = new Store({ userDataDir: dir })
  await store2.ready()
  assert.equal(store2.getWindowMaximized(), true)
  assert.equal(store2.getHistory()[0]?.position, 55)
  assert.deepEqual(
    store2.getPlaylists()[0]?.videos.map((v) => v.videoId),
    ['vid1', 'vid2', 'vid3']
  )
})

test('Store recovers from backup when primary JSON is corrupted and round-trips export/import', async (t) => {
  const dir = createTempDir(t)
  const store1 = new Store({ userDataDir: dir })
  await store1.ready()

  store1.saveChannel({
    channelId: 'UC999',
    title: 'Saved Channel',
    handle: '@saved',
    avatar: null,
    savedAt: 1700000000000,
    folderId: null,
    labels: [],
    isFavorite: true
  })
  store1.createPlaylistWithVideos('', [makeVideo('v9', 'Fallback Title Test')])
  await store1.flush()

  assert.equal(store1.getPlaylists()[0]?.name, 'Untitled playlist')
  const exported = store1.exportData()

  // Simulate crash corrupting primary file while backup retains last good state.
  writeFileSync(join(dir, 'viewflux-data.json.bak'), readFileSync(join(dir, 'viewflux-data.json'), 'utf8'))
  writeFileSync(join(dir, 'viewflux-data.json'), '{corrupted-json')

  const recovered = new Store({ userDataDir: dir })
  await recovered.ready()
  assert.equal(recovered.getSavedChannels().length, 1)
  assert.equal(recovered.getSavedChannels()[0]?.channelId, 'UC999')
  assert.equal(recovered.getPlaylists()[0]?.name, 'Untitled playlist')
  await recovered.flush()

  // Import round-trip into a brand-new empty store.
  const importDir = createTempDir(t)
  const targetStore = new Store({ userDataDir: importDir })
  await targetStore.ready()
  const badResult = await targetStore.importData('not json')
  assert.equal(badResult.success, false)

  const okResult = await targetStore.importData(exported)
  assert.equal(okResult.success, true)
  assert.equal(okResult.stats?.savedChannels, 1)
  assert.equal(okResult.stats?.playlists, 1)
})

test('Store honors saveSearchHistory=false, maxWatchHistory=0, and validates backup preview/merge/replace', async (t) => {
  const dir = createTempDir(t)
  const store = new Store({ userDataDir: dir })
  await store.ready()

  // Search history toggle off should block recording new entries.
  const current = store.getSettings()
  store.saveSettings({ ...current, saveSearchHistory: false, maxWatchHistory: 0 })
  store.addSearchHistory('should not be saved')
  assert.equal(store.getSearchHistory().length, 0)

  // maxWatchHistory=0 means disable retention rather than silently coercing to 500.
  store.addHistory({
    videoId: 'zero1',
    title: 'Zero Limit Video',
    author: 'Author',
    authorId: null,
    authorAvatar: null,
    duration: 60,
    position: 0,
    watchedAt: 1700000000000,
    thumbnail: 'https://i.ytimg.com/vi/zero1/mqdefault.jpg',
    viewCount: null,
    published: null,
    publishTimestamp: null,
    isLive: false,
    isPremiere: false
  })
  assert.equal(store.getHistory().length, 0)

  // Reject non-ViewFlux, array, and empty JSON backups cleanly.
  assert.equal(store.previewImportData('[]').valid, false)
  assert.equal(store.previewImportData('{}').valid, false)
  assert.equal(
    store.previewImportData(JSON.stringify({ app: 'OtherApp', data: { playlists: [] } })).valid,
    false
  )

  // Seed one local playlist, then merge a backup containing a second playlist.
  store.createPlaylistWithVideos('Existing', [makeVideo('e1', 'Existing Video')])
  const incoming = JSON.stringify({
    app: 'ViewFlux',
    schemaVersion: 1,
    data: {
      playlists: [
        {
          id: 'pl-incoming',
          kind: 'local',
          name: 'Incoming',
          createdAt: 1700000000000,
          videos: [makeVideo('i1', 'Incoming Video')]
        }
      ],
      savedChannels: [],
      history: []
    }
  })

  const preview = store.previewImportData(incoming)
  assert.equal(preview.valid, true)
  assert.equal(preview.schemaVersion, 1)
  assert.equal(preview.stats?.playlists, 1)

  const merged = await store.importData(incoming, 'merge')
  assert.equal(merged.success, true)
  assert.equal(store.getPlaylists().length, 2)

  const replaced = await store.importData(incoming, 'replace')
  assert.equal(replaced.success, true)
  assert.equal(store.getPlaylists().length, 1)
  assert.equal(store.getPlaylists()[0]?.name, 'Incoming')
})
