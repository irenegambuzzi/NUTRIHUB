import { supabase } from '../lib/supabaseClient'
import { followUp, must } from '../lib/db'
import { isOffline, onConnectionChange } from '../lib/connection'
import { TOAST_WITH_ACTION_MS, dismissToastsByKey, showToast } from '../lib/feedback'
import { forgetOwed, joinRows, owe, owedEntries, owedOf, owedPaths } from '../lib/owedPhotos'
import { removeFiles } from '../lib/receipts'
import { receiptPhotoStore } from '../lib/stores'

// The receipt photos of MONEY purchases go with their purchase (plan 9T,
// K320). One rule above all: MONEY never makes or leaves a receipt_photos row
// without a purchase, not even for a moment, because SHOP would show it.
//   - A purchase that goes: the rows go first, then the purchase (the
//     database only empties their trip_id), then the files.
//   - A purchase just saved: its rows are made afterwards, with its id.
//   - A row is always put on a purchase by an insert with its trip_id: the
//     database refuses it (23503) when the purchase is gone. So "is it still
//     there?" and "put the photo on it" are one question, never two.
// What an interruption leaves open is written down (lib/owedPhotos.js) and
// finished by itself as soon as the connection is back.

const PURCHASE_GONE = '23503'

export const refreshPhotos = () => (receiptPhotoStore.isStarted() ? receiptPhotoStore.refresh() : null)
const showRows = (rows) => (rows.length && receiptPhotoStore.isStarted() ? receiptPhotoStore.upsertLocal(rows) : null)
const hideRows = (rows) => (rows.length && receiptPhotoStore.isStarted() ? receiptPhotoStore.removeLocal(rows.map((r) => r.id)) : null)

// ── One thing at a time per purchase ──
// Undo pressed while the photos of the same purchase are still being saved
// waits for them, so none is put on it behind its back.
const turns = new Map()
export function inTurn(tripId, fn) {
  const run = (turns.get(tripId) ?? Promise.resolve()).then(fn)
  const done = run.then(
    () => {},
    () => {}
  )
  turns.set(tripId, done)
  done.then(() => turns.get(tripId) === done && turns.delete(tripId))
  return run
}

// ── Files ──
// How long a deleted photo's file is kept, so Undo can bring it back: a
// little longer than the Undo toast stays.
const KEEP_FOR_UNDO = TOAST_WITH_ACTION_MS + 2000

// The files of photos an Undo may still bring back, or of a form that is still
// open: "Delete old photos…" (hooks/photoCleanup.js) leaves them alone.
export const filesKeptForUndo = new Set()
const keep = (photos) => photos.forEach((p) => filesKeptForUndo.add(p.path))
const letGo = (photos) => photos.forEach((p) => filesKeptForUndo.delete(p.path))
export const keepFiles = keep
export const letFilesGo = letGo

// The files a cleanup must leave alone on this device.
export const keptPaths = () => new Set([...filesKeptForUndo, ...owedPaths()])

// Removes the files of photos that have no row any more. The table is asked
// first: the file of a photo that came back meanwhile, or is still going to
// (written down), is never removed.
export async function dropFiles(photos) {
  const remove = async () => {
    const paths = photos.map((p) => p.path)
    const used = new Set([...must(await supabase.from('receipt_photos').select('path').in('path', paths)).map((r) => r.path), ...owedPaths()])
    await removeFiles(paths.filter((path) => !used.has(path)))
  }
  if (photos.length) await followUp(photos.length === 1 ? 'the deleted photo file' : 'the deleted photo files', remove)
  letGo(photos)
}

// Keeps the files of photos being deleted for as long as Undo is offered:
// `start()` once they are deleted (then they go by themselves, by `drop` or
// the way given), `stop()` when Undo is pressed (`letGo()` once it is done),
// `drop()`: they go now.
export function holdFiles(photos) {
  let timer = null
  keep(photos)
  const drop = () => {
    clearTimeout(timer)
    return dropFiles(photos)
  }
  return {
    start: (then = drop) => {
      timer = setTimeout(then, KEEP_FOR_UNDO)
    },
    stop: () => clearTimeout(timer),
    letGo: () => letGo(photos),
    drop,
  }
}

// ── What was interrupted ──
// "Edit expense" was making a single expense a purchase (K323): the last write
// links the expense to it. Not linked → everything before it goes again, the
// photos first. → whether the expense is a purchase now.
async function finishConversion({ tripId, expenseId }) {
  const expense = must(await supabase.from('expenses').select('id, trip_id').eq('id', expenseId).maybeSingle())
  if (expense?.trip_id === tripId) return true
  must(await supabase.from('receipt_photos').delete().eq('trip_id', tripId))
  must(await supabase.from('shopping_trips').delete().eq('id', tripId))
  return false
}

// Finishes what is written down for a purchase: its photos are on it ('back'),
// or it isn't there, and nothing is left of them but their files ('gone').
// 'unknown': no answer; it is tried again by itself. Called in turn.
export async function finishOwedInTurn(tripId) {
  const entry = owedOf(tripId)
  if (!entry) return 'back'
  try {
    let state = 'back'
    if (entry.expenseId && !(await finishConversion(entry))) state = 'gone'
    else if (entry.rows.length) {
      // A row that is there already stays as it is.
      const { data, error } = await supabase.from('receipt_photos').upsert(entry.rows, { onConflict: 'id', ignoreDuplicates: true }).select()
      if (error?.code === PURCHASE_GONE) state = 'gone'
      else {
        must({ data, error })
        showRows(data)
        if (data.length < entry.rows.length) await refreshPhotos()
      }
    }
    forgetOwed(tripId)
    dismissToastsByKey(`photos:${tripId}`)
    return state
  } catch (error) {
    console.error(error)
    owe({ ...entry, failed: true })
    tryLater()
    return 'unknown'
  }
}

const finishOwed = (tripId) => inTurn(tripId, () => finishOwedInTurn(tripId))

// Something being done by another tab is left alone this long.
const RUNNING_MS = 2 * 60 * 1000
const WAITS = [5000, 15000, 60000]
let timer = null
let tries = 0
function tryLater() {
  timer ??= setTimeout(() => {
    timer = null
    settleOwedPhotos()
  }, WAITS[Math.min(tries++, WAITS.length - 1)])
}

// Only with a login: without one the database shows nothing, which is not the
// same as "it isn't there".
let allowed = () => true
export const setOwedPhotosGate = (fn) => {
  allowed = fn
}

// Finishes everything written down on this device: when the app opens, when
// the connection is back, and a little after something was interrupted.
export async function settleOwedPhotos() {
  if (isOffline() || !allowed()) return
  const running = (entry) => !entry.failed && Date.now() - entry.at < RUNNING_MS
  for (const { tripId } of owedEntries()) {
    await inTurn(tripId, async () => {
      const entry = owedOf(tripId)
      if (!entry) return
      if (running(entry)) return tryLater()
      // Files an Undo or an open form still needs stay: those remove them.
      if ((await finishOwedInTurn(tripId)) === 'gone') await dropFiles(entry.rows.filter((p) => !filesKeptForUndo.has(p.path)))
    })
  }
  if (!owedEntries().length) tries = 0
}

export function startOwedPhotos() {
  onConnectionChange(settleOwedPhotos)
}

// ── Photos on a purchase ──
// The rows of a form's photos on the purchase `tripId`, with its day.
export const photoRows = (photos, tripId, date) =>
  photos.map(({ id, path, content_type, file_name }) => ({ id, trip_id: tripId, receipt_date: date, path, content_type, file_name }))

export const photosText = (count) => `${count} receipt photo${count === 1 ? '' : 's'}`

// Puts photos on a purchase if it is there (`rows` whole, with its trip_id).
// → 'back' | 'gone' | 'unknown' (tried again by itself, see above).
export function givePhotos(tripId, rows, { expenseId = null } = {}) {
  return inTurn(tripId, () => {
    owe({ tripId, rows, expenseId })
    return finishOwedInTurn(tripId)
  })
}

// "…isn't on it yet", with Retry. One toast per purchase; it goes by itself
// when the photos are there.
export function tellPhotosWaiting(tripId, rows, saved) {
  const retry = async () => {
    const state = await finishOwed(tripId)
    if (state === 'unknown') tellPhotosWaiting(tripId, rows, saved)
    else if (state === 'gone') await dropFiles(rows)
  }
  showToast({
    message: `${saved}, but its ${photosText(rows.length)} ${rows.length === 1 ? "isn't" : "aren't"} on it yet — check your connection.`,
    tone: 'error',
    key: `photos:${tripId}`,
    action: { label: 'Retry', onClick: retry },
  })
}

// The photos of a purchase that has just been saved or brought back: with a
// message when they aren't on it yet, and without files when it went again
// meanwhile.
export async function putPhotosOn(tripId, rows, saved) {
  if (!rows.length) return 'back'
  const state = await givePhotos(tripId, rows)
  if (state === 'unknown') tellPhotosWaiting(tripId, rows, saved)
  return state
}

// Undoes a purchase together with its photos. `run()` is the request that
// deletes it. The rows go first; whatever fails afterwards, they come back
// when the purchase is still there. `check`: the purchase may turn out to
// stay (Split): then its photos stay too. `goes` false: it is expected to
// stay, so the photos are only taken away if it went all the same.
//   → { data, photos: the rows deleted with it }; `data` undefined when the
//     answer got lost but the purchase is gone. Throws when it wasn't undone.
export function removePurchase(tripId, run, { goes = true, check = false } = {}) {
  return inTurn(tripId, async () => {
    // Also what an earlier try took away and couldn't put back yet.
    const rows = joinRows(owedOf(tripId)?.rows ?? [], must(await supabase.from('receipt_photos').select('*').eq('trip_id', tripId)))
    if (!rows.length) return { data: await run(), photos: [] }
    if (!goes) return { data: await run(), photos: await sweep(rows) }

    owe({ tripId, rows })
    let photos = rows
    let data
    try {
      const deleted = must(await supabase.from('receipt_photos').delete().eq('trip_id', tripId).select())
      photos = joinRows(rows, deleted)
      if (photos.length > rows.length) owe({ tripId, rows: photos })
      hideRows(photos)
      data = await run()
    } catch (error) {
      if ((await finishOwedInTurn(tripId)) !== 'gone') throw error
      return { data: undefined, photos }
    }
    if (check) {
      const still = await supabase.from('shopping_trips').select('id').eq('id', tripId)
      // (No answer: written down, so they come back if it is there.)
      if (still.error || still.data.length) {
        if (!still.error && (await finishOwedInTurn(tripId)) === 'back') return { data, photos: [] }
        if (still.error) {
          owe({ tripId, rows: photos, failed: true })
          tryLater()
        }
        return { data, photos }
      }
    }
    forgetOwed(tripId)
    return { data, photos }
  })
}

// The purchase went although it was expected to stay (another device took the
// rest out at the same moment): its photos have no purchase now.
async function sweep(rows) {
  try {
    const left = must(await supabase.from('receipt_photos').delete().in('id', rows.map((r) => r.id)).is('trip_id', null).select())
    hideRows(left)
    return rows.filter((row) => left.some((l) => l.id === row.id))
  } catch (error) {
    console.error(error)
    return []
  }
}

// Which of these purchases were made in MONEY (typed there, or merged).
export async function moneyTripsOf(tripIds) {
  const ids = [...new Set(tripIds.filter(Boolean))]
  if (!ids.length) return new Set()
  return new Set(must(await supabase.from('shopping_trips').select('id, source').in('id', ids)).filter((t) => t.source && t.source !== 'shop').map((t) => t.id))
}
