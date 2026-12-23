import { supabase } from '../lib/supabaseClient'
import { OFFLINE_MESSAGE, must } from '../lib/db'
import { isOffline } from '../lib/connection'
import { showToast } from '../lib/feedback'
import { receiptPhotoStore } from '../lib/stores'
import { listFiles, removeFiles } from '../lib/receipts'
import { looseFiles, pathsOf } from '../lib/photoCleanup'
import { filesKeptForUndo } from './useReceiptPhotos'

// Deleting old receipt photos (plan 9S, K313). Rows first, then their files
// through the Storage API (never SQL), a batch at a time; interrupted, the
// files whose row is gone have no photo any more and go with the leftover
// files of the next run. Only photos: no expense, price or stock.

const BATCH = 50
const PAGE = 1000
const batchesOf = (list) => Array.from({ length: Math.ceil(list.length / BATCH) }, (_, i) => list.slice(i * BATCH, (i + 1) * BATCH))

// True (and said) when there is no connection: nothing here is queued.
export function refusedOffline() {
  if (!isOffline()) return false
  showToast({ message: OFFLINE_MESSAGE, key: 'offline' })
  return true
}

// EVERY row, a page at a time, each page after the last id read, until a
// page is empty (the server may give fewer rows than asked). Throws when a
// page can't be read: a part of the table is never taken for all of it.
export async function readAllPhotos() {
  const all = []
  for (;;) {
    let query = supabase.from('receipt_photos').select('id, path, receipt_date')
    if (all.length) query = query.gt('id', all.at(-1).id)
    const page = must(await query.order('id').limit(PAGE))
    if (!page.length) return all
    all.push(...page)
  }
}

// What the panel shows: every photo, and the files (null when Storage
// can't be read: then no sizes). Throws when the photos can't be read.
export async function readPhotosAndFiles() {
  const [photos, files] = await Promise.all([
    readAllPhotos(),
    listFiles().catch((error) => {
      console.error(error)
      return null
    }),
  ])
  return { photos, files, loose: files ? looseFiles(files, photos, { keep: filesKeptForUndo }) : [] }
}

// Deletes the leftover files. All of it is read again first, and each batch
// is checked once more against the table just before it goes; whatever fails,
// the files not yet removed stay. → how many went, null when it failed.
async function removeLooseFiles() {
  let removed = 0
  try {
    const files = await listFiles()
    const loose = looseFiles(files, await readAllPhotos(), { keep: filesKeptForUndo })
    for (const paths of batchesOf(loose)) {
      const used = new Set(pathsOf(must(await supabase.from('receipt_photos').select('path').in('path', paths))))
      const free = paths.filter((path) => !used.has(path) && !filesKeptForUndo.has(path))
      await removeFiles(free)
      removed += free.length
    }
    return removed
  } catch (error) {
    console.error(error)
    return null
  }
}

// `photos`: the ones confirmed; `date`: they are deleted only while still
// dated before it. → { asked, deleted, sure, stopped, loose } for
// lib/photoCleanup.js resultText, or null when offline. Running it again
// finishes what an interruption left.
export async function deleteOldPhotos({ photos, date }) {
  if (refusedOffline()) return null
  const asked = photos.length
  let deleted = 0
  for (const batch of batchesOf(photos)) {
    const ids = batch.map((p) => p.id)
    let rows
    try {
      rows = must(await supabase.from('receipt_photos').delete().in('id', ids).lt('receipt_date', date).select('id, path'))
    } catch (error) {
      console.error(error)
      // The answer may be all that got lost: what is really gone counts.
      const left = await supabase.from('receipt_photos').select('id').in('id', ids).then(({ data }) => data, () => null)
      await reload()
      return { asked, deleted: deleted + (left ? ids.length - left.length : 0), sure: Boolean(left), stopped: true, loose: 0 }
    }
    deleted += rows.length
    if (receiptPhotoStore.isStarted()) receiptPhotoStore.removeLocal(rows.map((r) => r.id))
    try {
      await removeFiles(pathsOf(rows))
    } catch (error) {
      console.error(error)
      return { asked, deleted, sure: true, stopped: true, loose: 0 }
    }
  }
  return { asked, deleted, sure: true, stopped: false, loose: await removeLooseFiles() }
}

const reload = async () => {
  if (receiptPhotoStore.isStarted()) await receiptPhotoStore.refresh()
}
