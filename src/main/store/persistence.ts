import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { AppData } from '../../shared/types'
import { adoptData } from './collections'
import { SCHEMA_VERSION, defaultData } from './defaults'

export interface StorePaths {
  userDataDir: string
  appDataDir?: string
}

export interface LoadResult {
  data: AppData
  recovered: boolean
}

export async function loadStoreData(paths: StorePaths): Promise<LoadResult> {
  const primaryFile = join(paths.userDataDir, 'viewflux-data.json')
  const legacyFile = join(paths.userDataDir, 'libretube-data.json')
  const backupFile = `${primaryFile}.bak`
  const legacyCandidates = paths.appDataDir
    ? [
        join(paths.appDataDir, 'libretube-desktop', 'viewflux-data.json'),
        join(paths.appDataDir, 'libretube-desktop', 'libretube-data.json')
      ]
    : []

  const candidatePaths = [primaryFile, legacyFile, ...legacyCandidates]
  let raw: string | null = null
  let readFromFallback = false
  for (const p of candidatePaths) {
    try {
      raw = await fs.readFile(p, 'utf8')
      if (p !== primaryFile) readFromFallback = true
      break
    } catch {
      /* try next candidate */
    }
  }

  if (raw !== null) {
    try {
      return { data: adoptData(JSON.parse(raw) as Partial<AppData>), recovered: readFromFallback }
    } catch (err) {
      console.error('[store] data file is unreadable, trying backup', err)
    }
  }

  // Try backup on either primary parse error OR missing/unreadable primary file.
  try {
    const bakRaw = await fs.readFile(backupFile, 'utf8')
    const adopted = adoptData(JSON.parse(bakRaw) as Partial<AppData>)
    console.warn('[store] recovered from backup')
    return { data: adopted, recovered: true }
  } catch (backupErr) {
    if (raw !== null) {
      console.error('[store] no usable backup, starting fresh', backupErr)
    }
    return { data: defaultData(), recovered: false }
  }
}

export async function writeStoreAtomic(
  file: string,
  backupFile: string,
  data: AppData,
  shouldBackup: boolean
): Promise<boolean> {
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
  let fh: fs.FileHandle | null = null
  try {
    const serialized = JSON.stringify({ version: SCHEMA_VERSION, ...data })
    fh = await fs.open(tmp, 'w')
    await fh.writeFile(serialized, 'utf8')
    await fh.sync()
    await fh.close()
    fh = null

    let backedUp = false
    if (shouldBackup) {
      try {
        await fs.copyFile(file, backupFile)
        backedUp = true
      } catch {
        /* ignore if primary does not exist yet */
      }
    }

    try {
      await fs.rename(tmp, file)
    } catch (renameErr: unknown) {
      const code = (renameErr as { code?: string })?.code
      if (code === 'EPERM' || code === 'EEXIST' || code === 'EBUSY') {
        await fs.unlink(file).catch(() => undefined)
        await fs.rename(tmp, file)
      } else {
        throw renameErr
      }
    }
    return backedUp
  } catch (err) {
    if (fh) await fh.close().catch(() => undefined)
    await fs.unlink(tmp).catch(() => undefined)
    throw err
  }
}
