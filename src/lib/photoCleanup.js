// "Delete old photos…" in SHOP → Receipts and in MONEY (plan 9S, K313; 9T,
// K321): which photos go, how large they are, and which files in Storage have
// no photo any more.
// `files` is what Storage lists (lib/receipts.js listFiles): path → { size,
// createdAt }. A photo's folder is the day it was uploaded, which may differ
// from its `receipt_date`, so photos and files are matched by path only.

// 850 KB, 12.3 MB, 1.2 GB ('' when it isn't known).
export function sizeText(bytes) {
  if (bytes === null) return ''
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`
  return `${bytes === 0 ? 0 : Math.max(1, Math.round(bytes / 1000))} KB`
}

// The photos of one part: 'money' = on a purchase made in MONEY (typed there,
// or merged), 'shop' = on one confirmed in SHOP, or on none. `trips`: every
// purchase ({ id, source }). A photo whose purchase isn't among them is in
// neither: it is never deleted by mistake.
export function photosOfPart(photos, trips, part) {
  const sources = new Map(trips.map((t) => [t.id, t.source ?? 'shop']))
  const partOf = (photo) => {
    if (!photo.trip_id) return 'shop'
    const source = sources.get(photo.trip_id)
    return source && (source === 'shop' ? 'shop' : 'money')
  }
  return photos.filter((photo) => partOf(photo) === part)
}

// The photos dated BEFORE `date` (that day itself stays).
export const photosBefore = (photos, date) => (date ? photos.filter((p) => p.receipt_date < date) : [])

// Together, or null when any of them isn't known (never a guess).
export function totalSize(paths, files) {
  if (!files) return null
  let sum = 0
  for (const path of paths) {
    const size = files.get(path)?.size ?? null
    if (size === null) return null
    sum += size
  }
  return sum
}

export const pathsOf = (photos) => photos.map((p) => p.path)

// "12 photos · 20.3 MB", or only "12 photos" when the size isn't known.
export function countText(count, bytes, noun = 'photo') {
  const size = count ? sizeText(bytes) : ''
  return `${count} ${noun}${count === 1 ? '' : 's'}${size ? ` · ${size}` : ''}`
}

// Files that have no photo: left behind when the app was closed before a
// deleted photo's file was removed, or when deleting was interrupted. Only
// the app's own names (day/uuid.ext), older than 24 hours (a younger one may
// still be getting its row), and never one Undo may still bring back
// (`keep`). `photos` must be EVERY row of the table.
const DAY_MS = 24 * 60 * 60 * 1000
const APP_FILE = /^\d{4}-\d{2}-\d{2}\/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.[a-z0-9]+$/i
export function looseFiles(files, photos, { now = Date.now(), keep = new Set() } = {}) {
  const used = new Set(pathsOf(photos))
  return [...files]
    .filter(([path, { createdAt }]) => APP_FILE.test(path) && !used.has(path) && !keep.has(path) && createdAt && now - Date.parse(createdAt) > DAY_MS)
    .map(([path]) => path)
}

// What the panel says afterwards. `asked`: how many photos were to go;
// `deleted`: how many did; `sure`: false when the last answer got lost and
// couldn't be checked; `stopped`: interrupted; `loose`: leftover files
// removed, null when they were left alone because something failed.
export function resultText({ asked, deleted, sure = true, stopped = false, loose = 0 }) {
  const photos = `${asked} photo${asked === 1 ? '' : 's'}`
  if (stopped && deleted < asked) return `Interrupted: ${sure ? '' : 'at least '}${deleted} of ${photos} deleted. Run it again to delete the rest.`
  const parts = []
  if (asked) parts.push(`${deleted} photo${deleted === 1 ? '' : 's'} deleted.`)
  if (stopped) parts.push('Some of their files are still there. Run it again to remove them.')
  else if (loose === null) parts.push(`Leftover files were ${asked ? 'not removed' : 'not all removed'}: not everything could be checked. Run it again later.`)
  else if (loose > 0) parts.push(`${loose} leftover file${loose === 1 ? '' : 's'} removed.`)
  else if (!asked) parts.push('No leftover files to remove.')
  return parts.join(' ')
}
