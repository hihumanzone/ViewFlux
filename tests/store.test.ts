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
    banner: null,
    subscriberCountText: '10K',
    addedAt: 1700000000000,
    folderId: null,
    isFavorite: true,
    latestVideos: [],
    lastRefreshedAt: null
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
