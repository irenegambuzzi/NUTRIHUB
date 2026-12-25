import { supabase } from '../lib/supabaseClient'
import { must } from '../lib/db'
import { correctedLine, round2 } from '../lib/discounts'
import { unitPriceFromTotal } from '../lib/pricing'
import { allExpenseStores, groceryStore, tripItemStore, tripStore } from '../lib/stores'
import { withAmount } from '../lib/accounts'

// An expense's amount corrected after it was saved (plan 9S, K266): in
// "Edit expense" and in Receipts, "Check prices", by this one function. When
// the expense is part of a purchase, its purchase line and the purchase's
// total follow, so "Reopen purchase" and the last price know the new amount
// too. HOME (stock, prices) is never touched.

const MEANWHILE = 'This purchase changed meanwhile (on another device?) — try again.'
const only = (row, patch) => Object.fromEntries(Object.keys(patch).map((k) => [k, row[k] ?? null]))

// One write of inSteps. Its undo is known before it is sent: putting the old
// values back is also right when the write never arrived.
async function step(onFail, table, id, patch, before) {
  onFail(async () => must(await supabase.from(table).update(before).eq('id', id)))
  return must(await supabase.from(table).update(patch).eq('id', id).select())
}

// `expense`: its row as just read. `patch`: the columns to write, `amount`
// included. `card`: the SHOP card it came from, when the caller knows it
// (with `pack`, its HOME item, for unit conversions): its price follows.
// Runs inside inSteps (`onFail`): all of it is saved or nothing is.
// → what to show on this device once everything is saved.
// An expense paid from several accounts (plan 9U, K340) and no accounts in
// `patch`: the difference goes to its biggest part.
export async function saveCorrectedExpense(onFail, { expense, patch: typed, card = null, pack = null }) {
  const { amount } = typed
  const patch = expense.account_parts && !('account_parts' in typed) ? { ...typed, ...withAmount(expense, amount) } : typed
  const tripId = expense.trip_id ?? null
  // Read before anything is written. An expense merged into a purchase has
  // no line: only the total counts it.
  const line = tripId ? must(await supabase.from('shopping_trip_items').select('*').eq('expense_id', expense.id))[0] ?? null : null
  const trip = tripId ? must(await supabase.from('shopping_trips').select('id, total').eq('id', tripId).maybeSingle()) : null
  const linePatch = line ? correctedLine(line, amount) : null
  // An old line without a normal price: Reopen brings back the card's own
  // price, so that one is corrected, for the card's whole quantity.
  const old = Boolean(line) && line.list_total == null
  let entry = card
  if (!entry && old && line.line_kind !== 'money' && line.grocery_item_id) {
    const found = must(await supabase.from('grocery_items').select('*').eq('id', line.grocery_item_id).maybeSingle())
    if (found?.trip_id === tripId) entry = found
  }
  const price = !entry || old ? amount : unitPriceFromTotal(linePatch?.list_total ?? amount, entry, pack)
  // (No price when the units can't be converted: the card stays as it is.)
  const cardPatch = !entry || price === null ? null : old ? { price, price_qty: entry.quantity ?? 1, price_unit: entry.unit } : { price }

  const rows = await step(onFail, 'expenses', expense.id, patch, only(expense, patch))
  if (line) await step(onFail, 'shopping_trip_items', line.id, linePatch, only(line, linePatch))
  if (cardPatch) await step(onFail, 'grocery_items', entry.id, cardPatch, only(entry, cardPatch))
  let total = null
  if (trip) {
    // What the purchase's total counts for this expense now is its line.
    const before = Number(trip.total) || 0
    total = Math.max(0, round2(before + amount - Number(line ? line.line_total : expense.amount)))
    if (total !== before) {
      onFail(async () => must(await supabase.from('shopping_trips').update({ total: before }).eq('id', tripId).eq('total', total)))
      const saved = must(await supabase.from('shopping_trips').update({ total }).eq('id', tripId).eq('total', trip.total).select('id'))
      // Another device changed the total since it was read: nothing is saved.
      if (!saved.length) throw new Error(MEANWHILE)
    }
  }
  return () => {
    if (rows?.length) allExpenseStores().forEach((s) => s.upsertLocal(rows))
    if (line && tripItemStore.isStarted()) tripItemStore.patchLocal([line.id], linePatch)
    if (cardPatch && groceryStore.isStarted()) groceryStore.patchLocal([entry.id], cardPatch)
    if (trip && tripStore.isStarted()) tripStore.patchLocal([tripId], { total })
  }
}
