import { supabase } from '../lib/supabaseClient'
import { OFFLINE_MESSAGE, must } from '../lib/db'
import { isOffline } from '../lib/connection'
import { showToast, toastSaveError } from '../lib/feedback'
import { refreshStartedStores } from '../lib/tableStore'
import { allExpenseStores, groceryStore, receiptPhotoStore, tripStore } from '../lib/stores'
import { CHANGED_MEANWHILE, purchaseState, refusalText, refusedByDatabase, undoPayload } from '../lib/changePurchase'
import { PART_COLUMNS } from '../lib/sharedParts'
import { accountsNow } from './useAccounts'

// "Change purchase ▾" → Date / Paid by / From account (plan 9P, K205–K209, K237): one call
// to change_purchase (supabase/034), which writes every expense of the
// purchase (merged ones too), the purchase, its receipt photos and its SHOP
// cards together or not at all, and refuses when the purchase changed
// meanwhile (on another device). It needs a connection: nothing is queued.
// Amounts, stock, HOME items, history, purchase lines and orders are never
// touched. The store keeps its own path (usePurchase.setTripShop).

// The purchase as it is in the database now, in the request's shape (lib/
// changePurchase.js): the app's "was". null when the purchase is gone.
// Throws if it can't be read. `receipt` (plan 9U): its expenses in the order
// of the receipt, for spreading payments over them.
export async function readPurchase(tripId) {
  return (await readWithReceipt(tripId))?.state ?? null
}

export async function readWithReceipt(tripId) {
  const [trip] = must(await supabase.from('shopping_trips').select('*').eq('id', tripId))
  if (!trip) return null
  const expenses = must(await supabase.from('expenses').select('*').eq('trip_id', tripId))
  const photos = must(await supabase.from('receipt_photos').select('*').eq('trip_id', tripId))
  const cards = must(await supabase.from('grocery_items').select('*').eq('trip_id', tripId))
  const accounts = accountsNow()
  const lines = accounts.length ? must(await supabase.from('shopping_trip_items').select('expense_id, position').eq('trip_id', tripId)) : []
  return { state: purchaseState({ trip, expenses, photos, cards, accounts }), receipt: receiptOrder(expenses, lines) }
}

// The expenses by their line on the receipt; merged ones (no line) last.
export function receiptOrder(expenses, lines = []) {
  const place = new Map(lines.map((l) => [l.expense_id, l.position]))
  const at = (e) => place.get(e.id) ?? Infinity
  return [...expenses].sort((a, b) => (at(a) === at(b) ? 0 : at(a) - at(b)) || String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')) || String(a.id).localeCompare(String(b.id)))
}

// What was written, shown on this device at once (every list that has
// those rows); then every list is read again in the background, so an
// expense moved into another month lands in the right one (and in the
// leftover's rows).
function showLocally({ trip_id: tripId, now }) {
  for (const e of now.expenses) {
    const patch = { expense_date: e.expense_date, paid_by: e.paid_by, ...Object.fromEntries(PART_COLUMNS.map((c) => [c, e[c]])), ...('account_id' in e ? { account_id: e.account_id, account_parts: e.account_parts } : {}) }
    allExpenseStores().forEach((s) => s.patchLocal([e.id], patch))
  }
  if (tripStore.isStarted()) tripStore.patchLocal([tripId], { trip_date: now.trip.trip_date, paid_by: now.trip.paid_by })
  if (receiptPhotoStore.isStarted()) for (const p of now.photos) receiptPhotoStore.patchLocal([p.id], { receipt_date: p.receipt_date })
  if (groceryStore.isStarted()) for (const c of now.cards) groceryStore.patchLocal([c.id], { payer: c.payer })
  refreshStartedStores().catch((error) => console.error(error))
}

// One request. → { error } (null when saved, or when it already was so).
async function send(payload) {
  const { error } = await supabase.rpc('change_purchase', { payload })
  if (error) return { error }
  showLocally(payload)
  return { error: null }
}

// Offline: said at once, nothing sent or queued.
function refuseOffline() {
  showToast({ message: OFFLINE_MESSAGE, key: 'offline' })
  return { error: { message: OFFLINE_MESSAGE, offline: true } }
}

// A change from the panel, then a toast with Undo (20 s) that sends the
// old values back, row by row. → { error, refusal }:
//   refusal   the database's reason, for the panel's red line (the 034
//             notice, the guard text, …); the lists are read again
//   error     without refusal: offline, or a failed connection (the
//             toast "Couldn't save — check your connection." with Retry =
//             `again`, which presses Save again while the panel is open)
export async function changePurchase(payload, { message, again = null }) {
  if (isOffline()) return refuseOffline()
  const { error } = await send(payload)
  if (error) {
    if (refusedByDatabase(error)) {
      refreshStartedStores().catch((e) => console.error(e))
      return { error, refusal: refusalText(error) }
    }
    toastSaveError(error, again)
    return { error }
  }
  showToast({ message, action: { label: 'Undo', onClick: () => undoChange(payload) } })
  return { error: null }
}

// The toast's Undo: the same call with the old values (`was` and `now`
// swapped). Refused when the purchase changed meanwhile (the guard text);
// a failed connection offers Retry.
export async function undoChange(payload) {
  if (isOffline()) return refuseOffline()
  const back = undoPayload(payload)
  const { error } = await send(back)
  if (!error) return { error: null }
  if (refusedByDatabase(error)) {
    refreshStartedStores().catch((e) => console.error(e))
    toastSaveError(error, null, refusalText(error))
  } else {
    toastSaveError(error, () => undoChange(payload), "Couldn't undo — check your connection.")
  }
  return { error }
}

// The purchase is gone (deleted or reopened meanwhile): said like the guard.
export const GONE = { error: { message: CHANGED_MEANWHILE }, refusal: CHANGED_MEANWHILE }
