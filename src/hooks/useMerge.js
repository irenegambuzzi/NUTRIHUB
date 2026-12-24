import { supabase } from '../lib/supabaseClient'
import { OFFLINE_MESSAGE, must } from '../lib/db'
import { isOffline } from '../lib/connection'
import { showToast, toastSaveError } from '../lib/feedback'
import { plainError } from '../lib/inventoryCategoryEdit'
import { mergeErrorMessage } from '../lib/merge'
import { money } from '../lib/pricing'
import { round2 } from '../lib/discounts'
import { refreshStartedStores } from '../lib/tableStore'
import { dropFiles, givePhotos, holdFiles, photosText, putPhotosOn, removePurchase } from './purchasePhotos'

// Old single expenses merged into one purchase, and split again
// (supabase/023). Their amount, category, date and payer never change;
// each takes the purchase's store while merged and gets its own back when
// split. The database checks every rule again and refuses with a plain
// message (e.g. the other phone merged them a moment ago).

const reload = () => refreshStartedStores()
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

// Runs one of the merge functions. Returns { data, error }; a refusal is
// shown as the database says it, nothing was changed then. `around(call)`:
// what goes with the request, → { data, … }. `retry`: offered when it wasn't
// the database that refused.
async function run(name, args, { around = async (call) => ({ data: await call() }), retry = null } = {}) {
  if (isOffline()) {
    showToast({ message: OFFLINE_MESSAGE, key: 'offline' })
    return { data: null, error: { message: OFFLINE_MESSAGE, offline: true } }
  }
  let done
  let error = null
  try {
    done = await around(async () => must(await supabase.rpc(name, args)))
  } catch (failed) {
    error = failed
  }
  await reload()
  if (error) {
    const message = mergeErrorMessage(plainError(error))
    toastSaveError(error, error.code === REFUSED ? null : retry, message)
    return { data: null, error: { ...error, message } }
  }
  return { ...done, error: null }
}
const REFUSED = 'P0001' // the database's own message

// A new purchase from `expenseIds` (at least two, same day and payer).
// `id` is made once per merge form, so pressing again saves it once.
// Undo splits them again.
export async function mergeExpenses({ id, expenseIds, shopId = null, total = 0 }) {
  const result = await run('merge_expenses_into_purchase', { payload: { id, expense_ids: expenseIds, shop_id: shopId || null } })
  if (result.error) return result
  showToast({
    message: `${plural(expenseIds.length, 'expense')} merged into one purchase · ${money(total)}`,
    action: { label: 'Undo', onClick: () => splitPurchase(id, expenseIds, { offerUndo: false }) },
  })
  return result
}

// Adds single expenses to an existing purchase of the same day and payer.
export async function addToPurchase({ tripId, expenseIds, total = 0 }) {
  const result = await run('merge_expenses_into_purchase', { payload: { trip_id: tripId, expense_ids: expenseIds } })
  if (result.error) return result
  showToast({
    message: `${plural(expenseIds.length, 'expense')} added to the purchase · ${money(total)}`,
    action: { label: 'Undo', onClick: () => splitPurchase(tripId, expenseIds, { offerUndo: false }) },
  })
  return result
}

// What Split needs to know first: the expenses it takes out, and whether the
// purchase goes with them (made only by merging, with nothing left).
async function readSplit(tripId, expenseIds) {
  const trip = must(await supabase.from('shopping_trips').select('*').eq('id', tripId).maybeSingle())
  let merged = supabase.from('expenses').select('id, amount').eq('trip_id', tripId).not('merged_at', 'is', null)
  if (expenseIds) merged = merged.in('id', expenseIds)
  const expenses = must(await merged)
  const byMerging = trip?.source === 'merged'
  const all = byMerging ? must(await supabase.from('expenses').select('id').eq('trip_id', tripId)) : []
  return { trip, expenses, byMerging, goes: byMerging && all.every((e) => expenses.some((own) => own.id === e.id)) }
}

// Merged expenses become single expenses again, each with the store it
// had (`expenseIds` null = all of the purchase). A purchase made only by
// merging, with nothing left, is gone, with its receipt photos (plan 9T,
// K320). Undo merges them back, and the photos come back too (then it is
// always offered: a photo never goes without a way back).
export async function splitPurchase(tripId, expenseIds = null, { offerUndo = true } = {}) {
  let before = null
  if (!isOffline()) {
    try {
      before = await readSplit(tripId, expenseIds)
    } catch (error) {
      toastSaveError(error, () => splitPurchase(tripId, expenseIds, { offerUndo }))
      return { data: null, error }
    }
  }
  const around = before?.byMerging ? (call) => removePurchase(tripId, call, { goes: before.goes, check: true }) : undefined
  const result = await run('split_merged_purchase', { trip_id: tripId, expense_ids: expenseIds }, { around })
  if (result.error) return result
  const photos = result.photos ?? []
  // (undefined: the answer got lost, but the purchase is gone.)
  const count = result.data === undefined ? before.expenses.length : Number(result.data) || 0
  if (count === 0) {
    await dropFiles(photos)
    showToast({ message: 'Nothing to split — it was already split (on another device?).' })
    return result
  }
  const undo = offerUndo || photos.length ? undoSplit(tripId, before, photos) : null
  showToast({
    message: `${plural(count, 'expense')} single again, each with its own store${photos.length ? ` · ${photosText(photos.length)} deleted with the purchase` : ''}`,
    action: undo ? { label: 'Undo', onClick: undo } : null,
  })
  return result
}

// Merges split expenses back: into the same purchase if it is still
// there, else as the same purchase again (same id and store), with the
// receipt photos (`photos`) that went with it.
function undoSplit(tripId, { expenses, trip }, photos) {
  const ids = expenses.map((e) => e.id)
  const files = holdFiles(photos)
  files.start()
  if (!ids.length || !trip) return null
  return async function undo() {
    files.stop()
    let still
    let remade = false
    try {
      still = must(await supabase.from('shopping_trips').select('id').eq('id', tripId).maybeSingle())
      // One expense alone doesn't make a purchase, but this one was one: its
      // own row comes back first, and the expense goes into it.
      if (!still && ids.length < 2 && trip.source === 'merged') {
        const out = expenses.reduce((sum, e) => sum + (Number(e.amount) || 0), 0)
        remade = true
        must(await supabase.from('shopping_trips').upsert({ ...trip, total: Math.max(0, round2(Number(trip.total) - out)) }))
        still = { id: tripId }
      }
    } catch (error) {
      return void toastSaveError(error, undo, "Couldn't undo — check your connection.")
    }
    if (!still && ids.length < 2) return void showToast({ message: 'One expense alone is not a purchase — tick it with another one and merge again.' })
    const payload = still ? { trip_id: tripId, expense_ids: ids } : { id: tripId, expense_ids: ids, shop_id: trip.shop_id }
    const { error } = await run('merge_expenses_into_purchase', { payload }, { retry: undo })
    const refused = error?.code === REFUSED
    // Refused: the row that came back has no expense, so it goes again.
    if (refused && remade) await run('split_merged_purchase', { trip_id: tripId, expense_ids: ids })
    if (!photos.length) return
    // The photos go on it if it is there, also when only the answer got lost.
    const state = error ? await givePhotos(tripId, photos) : await putPhotosOn(tripId, photos, 'The purchase is back')
    if (state === 'back') files.letGo()
    else if (state === 'gone' && (refused || !error)) await files.drop()
  }
}
