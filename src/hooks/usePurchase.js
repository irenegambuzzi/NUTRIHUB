import { useCallback } from 'react'
import { supabase } from '../lib/supabaseClient'
import { OFFLINE_MESSAGE, attempt, deleteWithUndo, followUp, must } from '../lib/db'
import { confirmDialog, showToast, toastSaveError } from '../lib/feedback'
import { isOffline } from '../lib/connection'
import { normalizeItem, syncShoppingForItem, updateRows } from '../lib/inventory'
import { budgetResolver } from '../lib/budgetContext'
import { confirmationPayload } from '../lib/purchase'
import { money } from '../lib/pricing'
import { allExpenseStores, groceryStore, shopStore, tripItemStore, tripStore } from '../lib/stores'
import { shopsAvailable } from '../lib/shops'
import { refreshStartedStores } from '../lib/tableStore'
import { photosGoText, purchaseUndo } from '../lib/trips'
import { reopenNotes } from '../lib/reopenUnits'
import { splitPurchase } from './useMerge'
import { dropFiles, photoRows, photosText, putPhotosOn, removePurchase } from './purchasePhotos'
import { cardIdOfLine, cardsOfPurchase, draftOfPurchase, keptText, newestInCart, retypeText } from '../lib/confirmDraft'
import { confirmDraft } from '../lib/draftSync'
import { hasAccountsOn } from '../lib/accounts'
import { purchaseChoice } from '../lib/changePurchase'
import { accountReason, accountsNow } from './useAccounts'

// Every list that a confirmation or reopen changes, reloaded afterwards.
const reloadAll = () => refreshStartedStores()

// Saves a purchase (plan 9U): with accounts on its day by the function that
// also writes which account paid each line (supabase/035), else exactly as
// before.
const confirmRpc = (payload) => supabase.rpc(hasAccountsOn(accountsNow(), payload.trip_date) ? 'confirm_purchase_accounts' : 'confirm_shopping_trip', { payload })

// The budget category for each line, from its item category (see
// lib/budgetMap.js): with no mapping chosen, Groceries, or the matching
// "Home & Appliances" one for durables, as always. `flowReady`: the
// database has supabase/021 (the trip's store is saved by the purchase).
async function expenseCategories(lines) {
  const { ctx, budgetFor } = await budgetResolver()
  const byItem = new Map(lines.map(({ item }) => [item.id, budgetFor(item)]))
  return { expenseCategoryFor: (item) => byItem.get(item.id) ?? null, flowReady: ctx.flowReady }
}

// Puts a confirmed purchase back: stock, history and expenses are undone
// in one go (reopen_shopping_trip). A SHOP purchase's items return to the
// cart; a MONEY purchase (`source` 'money') has no cart: its SHOP entries
// it took off the list are "to buy" again. Expenses merged into it are
// never deleted: they become single expenses again (the database does it).
// Parts already deleted by hand are skipped (stock never goes below 0);
// `note` says which, after it's done. From supabase/031 an item the
// purchase created stays when it also got stock or an order from
// elsewhere, and stock whose unit changed is converted (or not taken out
// at all): its lines and items are read before and after, and a toast
// names each such item (lib/reopenUnits.js; never before 031).
// The lines are read first, and must be: without them nothing is changed
// (the usual error toast with Retry). After the Reopen the purchase's own
// SHOP cards are read back from the database and shown at once, before the
// toast says they are back — whatever realtime or a held reload did on this
// device (plan 9P, report A2.9 part 1). Then only the HOME items of its
// lines get their SHOP entries checked, each on a fresh read (K200, A.5 b).
// A SHOP purchase also gets back everything typed for it (plan 9Q): its
// cards go behind the ones already in the cart, in the order of the receipt,
// and the draft of "Confirm purchase" is filled from the purchase, which is
// read before it is gone. If that fails the Reopen stays, and a toast says
// what to type again.
// The receipt photos of a MONEY purchase go with it (plan 9T, K320), or stay
// with it when it can't be undone; those of a SHOP purchase go back to the draft.
export async function reopenTrip(tripId, note = null, source = 'shop') {
  let seen = null
  const result = await attempt(
    async () => {
      seen = { ...(await readPurchaseItems(tripId)), typed: source === 'shop' ? await readTyped(tripId) : null, photos: [] }
      const undo = async () => must(await supabase.rpc('reopen_shopping_trip', { trip_id: tripId }))
      // The screen may not know yet where the purchase was made; the database does.
      if (seen.typed?.trip?.source && seen.typed.trip.source !== 'shop') [source, seen.typed] = ['money', null]
      if (source !== 'money') return undo()
      const { data, photos } = await removePurchase(tripId, undo)
      seen.photos = photos
      return data
    },
    { onFail: reloadAll }
  )
  if (!result.error) {
    const done = source === 'money' ? `Purchase undone — its expenses are deleted and HOME stock is back as before.${seen.photos.length ? ` ${photosText(seen.photos.length)} deleted.` : ''}` : 'Purchase reopened — the items are back in the cart.'
    await confirmDraft.whileFilling(async () => {
      await followUp('the cart', () => showCardsOf(seen.lines))
      showToast({ message: note ? `${done} ${note}` : done })
      if (seen.typed?.trip) await putBackTyped({ ...seen.typed, lines: seen.lines })
    })
    if (seen.photos.length) await dropFiles(seen.photos)
    for (const message of await notesAfterReopen(seen.notes)) showToast({ message })
    await reloadAll()
    await followUp('the shopping list', async () => {
      for (const id of seen.itemIds) await syncItemNow(id)
    })
  }
  return result
}

// The purchase's lines (required: a failed read throws), with their HOME
// items and own history rows for the notes (`notes`, null when the lines
// have no HOME item or those can't be read: then only the notes are left
// out), read just before Reopen (the lines go with it).
async function readPurchaseItems(tripId) {
  const lines = must(await supabase.from('shopping_trip_items').select('*').eq('trip_id', tripId))
  const itemIds = [...new Set(lines.map((l) => l.pantry_item_id).filter(Boolean))]
  return { lines, itemIds, notes: itemIds.length ? await readNotesBefore(lines, itemIds) : null }
}

// What was typed for the whole purchase: its own row (day, store, coupon),
// its receipt photos and, with accounts (plan 9U), what paid it when that
// wasn't just the main account. Required, like the lines.
async function readTyped(tripId) {
  const trip = must(await supabase.from('shopping_trips').select('*').eq('id', tripId).maybeSingle())
  const photos = must(await supabase.from('receipt_photos').select('id').eq('trip_id', tripId))
  const accounts = accountsNow()
  if (!hasAccountsOn(accounts, trip?.trip_date)) return { trip, photoIds: photos.map((p) => p.id) }
  const paid = purchaseChoice(must(await supabase.from('expenses').select('*').eq('trip_id', tripId)), accounts)
  return { trip, photoIds: photos.map((p) => p.id), account: paid?.list.length ? paid : null }
}

// After the Reopen of a SHOP purchase: the order of its cards, then its
// draft. What is already typed for the cart (another day, store or coupon,
// anything on the other cards) stays, and is told.
async function putBackTyped(purchase) {
  await followUp('the order of the cart', () => orderCards(purchase.lines))
  try {
    const cart = must(await supabase.from('grocery_items').select('*').eq('in_cart', true).eq('completed', false)).map(normalizeItem)
    const itemIds = [...new Set([...purchase.lines, ...cart].map((l) => l.pantry_item_id).filter(Boolean))]
    const pantry = itemIds.length ? must(await supabase.from('pantry_items').select('*').in('id', itemIds)).map(normalizeItem) : []
    const { trip, cards, prices } = draftOfPurchase({ ...purchase, cards: cart, pantry, newId: () => crypto.randomUUID() })
    // A card changed since: the receipt's quantity and price, to the cent.
    for (const { cardId, patch } of prices) {
      must(await updateRows('grocery_items', cardId, patch))
      groceryStore.patchLocal([cardId], patch)
    }
    const kept = await confirmDraft.fill({ trip, cards }, cart)
    if (kept.length) showToast({ message: keptText(kept) })
  } catch (error) {
    console.error(error)
    showToast({ message: retypeText(purchase), tone: 'error' })
  }
}

// The cards of a reopened purchase go into the cart in the order of the
// receipt, after every card already there (the database gives them all the
// same time).
const AT_ONCE = 8
async function orderCards(lines) {
  const ids = cardsOfPurchase(lines).map((card) => card.cardId)
  const cart = must(await supabase.from('grocery_items').select('id, cart_added_at').eq('in_cart', true).eq('completed', false))
  const start = Math.max(Date.now(), newestInCart(cart.filter((g) => !ids.includes(g.id))) + 1)
  const times = ids.map((id, i) => ({ id, cart_added_at: new Date(start + i).toISOString() }))
  for (let from = 0; from < times.length; from += AT_ONCE) {
    await Promise.all(
      times.slice(from, from + AT_ONCE).map(async ({ id, cart_added_at }) => {
        must(await supabase.from('grocery_items').update({ cart_added_at }).eq('id', id).eq('in_cart', true))
        groceryStore.patchLocal([id], { cart_added_at })
      })
    )
  }
}

async function readNotesBefore(lines, ids) {
  try {
    const before = must(await supabase.from('pantry_items').select('*').in('id', ids))
    const logIds = lines.flatMap((l) => l.log_ids ?? [])
    const logs = logIds.length ? must(await supabase.from('stock_logs').select('id, unit, reason').in('id', logIds)) : []
    return { lines, ids, before, logs }
  } catch (error) {
    console.error(error)
    return null
  }
}

// The SHOP cards of these purchase lines, read from the database and put
// on this device's list at once. Throws if they can't be read.
async function showCardsOf(lines) {
  const ids = [...new Set(lines.map(cardIdOfLine).filter(Boolean))]
  if (!ids.length) return
  groceryStore.upsertLocal(must(await supabase.from('grocery_items').select('*').in('id', ids)))
}

// One HOME item's SHOP entries brought in step with its stock, judged on
// the item as it is now in the database (not on a copy read earlier); an
// item deleted meanwhile is skipped.
async function syncItemNow(id) {
  const item = must(await supabase.from('pantry_items').select('*').eq('id', id).maybeSingle())
  if (item) await syncShoppingForItem(normalizeItem(item))
}

// "Confirm purchase" checks the database cart before anything is sent (plan
// 9P, K214): the cards in the cart there that this screen doesn't show
// (`shownIds`: every card on it, in this trip or not) are read, put on this
// device's list and returned as `unseen`; nothing is confirmed then. [] when
// the screen shows them all. `cart`: the cards in the cart there, with the
// category each has now. Throws if the cart can't be read.
async function readCart(shownIds) {
  const shown = new Set(shownIds)
  const cart = must(await supabase.from('grocery_items').select('id, category_id, subcategory_id').eq('in_cart', true).eq('completed', false))
  const missing = cart.map((r) => r.id).filter((id) => !shown.has(id))
  if (!missing.length) return { cart, unseen: [] }
  const unseen = must(await supabase.from('grocery_items').select('*').in('id', missing))
  groceryStore.upsertLocal(unseen)
  return { cart, unseen }
}

export const unseenCartCards = async (shownIds) => (await readCart(shownIds)).unseen

async function notesAfterReopen(seen) {
  if (!seen) return []
  try {
    const after = must(await supabase.from('pantry_items').select('*').in('id', seen.ids))
    return reopenNotes({ ...seen, after })
  } catch (error) {
    console.error(error)
    return []
  }
}

// Asks, then undoes a purchase the way its source needs (lib/trips.js
// purchaseUndo): Reopen (SHOP), Undo purchase (MONEY) or Split (merged
// expenses, never deleted). `count` / `total`: what it holds now; `gone`:
// the parts already deleted by hand (goneSummary). `cards`: how many SHOP
// cards go back to the cart (plan 9N, K96: name lines of one card are one
// card; `count` when not known). `photos`: its receipt photos, which go with
// it on Undo purchase and Split (plan 9T, K320).
export async function askUndoPurchase(trip, { count, total, gone = null, cards = count, photos = [] }) {
  const { kind } = purchaseUndo(trip.source)
  const things = `${count} item${count === 1 ? '' : 's'} (${money(total)})`
  if (kind === 'split') {
    const ok = await confirmDialog({
      title: 'Split this purchase?',
      message: `Its ${count} expense${count === 1 ? '' : 's'} (${money(total)}) become single expenses again, each with the store it had before. ${photos.length ? `No expense is deleted.${photosGoText(photos)}` : 'Nothing is deleted.'}`,
      confirmLabel: 'Split',
    })
    return ok ? splitPurchase(trip.id) : null
  }
  if (kind === 'undo') {
    const ok = await confirmDialog({
      title: 'Undo this purchase?',
      message: `The expenses of its ${things} are deleted, and the stock it added to HOME is taken back (an item it created is removed again, unless it also got stock or an order from elsewhere). Expenses merged into it stay, as single expenses.${photosGoText(photos)}${gone ? ` ${gone}` : ''}`,
      confirmLabel: 'Undo purchase',
    })
    return ok ? reopenTrip(trip.id, gone, 'money') : null
  }
  const ok = await confirmDialog({
    title: 'Reopen this purchase?',
    message: `The ${cards} item${cards === 1 ? ' ' : 's '}(${money(total)}) go${cards === 1 ? 'es' : ''} back to the cart, and the stock, history and expenses from this purchase are undone.${gone ? ` ${gone}` : ''}`,
    confirmLabel: 'Reopen',
  })
  return ok ? reopenTrip(trip.id, gone) : null
}

// A purchase typed in MONEY (the purchase form, lib/moneyPurchase.js):
// every line's expense, stock and new HOME item at once, by the same
// confirm_shopping_trip as a SHOP purchase, or nothing. `payload.id` is
// made once per form, so pressing Save again can't save it twice. Then
// "Undo" for a few seconds (= reopen). `restocked`: the HOME items whose
// stock goes up, to update their SHOP entries afterwards.
// `afterFailure`: Save failed before in this form, and that try may have
// been saved after all (the answer was lost). The form may have been one
// plain expense then (a photo added since makes it a purchase): that expense
// goes first, so nothing is there twice. A purchase that was already saved is
// returned as it is.
// `photos`: the form's receipt photos (hooks/useFormPhotos.js). Their rows are
// made once the purchase is there, with its id and day (plan 9T, K320): it stays
// when that fails, and the photos follow.
export async function recordMoneyPurchase({ payload, restocked = [], afterFailure = false, photos = [] }) {
  const result = await attempt(
    async () => {
      if (afterFailure) must(await supabase.from('expenses').delete().eq('id', payload.id).is('trip_id', null))
      return must(await confirmRpc(payload))
    },
    { retry: false, onFail: reloadAll, messageOf: accountReason }
  )
  if (result.error) return result
  const count = payload.items.length
  showToast({
    message: `Purchase saved · ${count} item${count === 1 ? '' : 's'} · ${money(result.data?.total ?? 0)}`,
    action: { label: 'Undo', onClick: () => reopenTrip(payload.id, null, 'money') },
  })
  // Not waited for: the form can close. Undone at once: the files go too.
  putPhotosOn(payload.id, photoRows(photos, payload.id, result.data?.trip_date ?? payload.trip_date), 'Purchase saved').then((state) => state === 'gone' && dropFiles(photos))
  afterSave(new Set(restocked))
  return result
}

// The category each card is bought with, on the card itself before anything
// is confirmed (plan 9R, K305): the purchase line keeps a copy of the card,
// and "Apply the mapping to past purchases" goes by that copy. A card still
// holding another one in the database (`cart`, as just read: an older card,
// or a HOME item changed since) would move the right expense to the wrong
// budget category later.
async function saveCategories(lines, cart) {
  const stored = new Map(cart.filter((row) => 'category_id' in row).map((row) => [row.id, row]))
  for (const { item } of lines) {
    const row = item.cardId ? null : stored.get(item.id)
    const patch = { category_id: item.category_id ?? null, subcategory_id: item.subcategory_id ?? null }
    if (!row || ((row.category_id ?? null) === patch.category_id && (row.subcategory_id ?? null) === patch.subcategory_id)) continue
    must(await updateRows('grocery_items', item.id, patch))
    groceryStore.patchLocal([item.id], patch)
  }
}

// Confirming the cart: everything (stock, history, expenses dated by the
// shopping day, new pantry items, items marked bought, receipt photos
// linked) is saved at once by confirm_shopping_trip, or nothing is.
// `id` is made once per confirm screen, so pressing again after a failed
// connection can't save the purchase twice. Then "Undo" for a few seconds.
// `patches` ([{ id, patch }]) are the edits made on the confirm screen:
// saved to the grocery entries first, so the entries and everything the
// confirmation writes use the same values as `lines` and `totalOf`.
// `shopId`: the store of the whole trip (optional) and `paidBy` who paid
// for all of it (null when mixed). With supabase/021 both are saved with
// the purchase, on the trip and its expenses; before it, the store is put
// on the expenses once the purchase is saved.
// `partsByItem`: each person's part of the Shared lines (plan 9K), or null.
// `paidFrom`: which account paid each line (plan 9U), or null.
// `shownIds` (the confirm screen: every card it shows): the database cart
// is checked first (K214). Cards there that the screen didn't show → they
// are put on the list, `unseen` returns them and nothing is sent. The check
// can't be made (offline, a failed read) → nothing is sent, with the usual
// messages; Retry runs `again` (pressing Confirm again).
export async function confirmCart({ id, date, lines, answers, totalOf, photoIds, patches = [], shopId = null, paidBy = null, pricing = null, partsByItem = null, paidFrom = null, shownIds = null, again = null }) {
  let cart = []
  if (shownIds) {
    if (isOffline()) {
      showToast({ message: OFFLINE_MESSAGE, key: 'offline' })
      return { data: null, error: { message: OFFLINE_MESSAGE, offline: true } }
    }
    try {
      const read = await readCart(shownIds)
      if (read.unseen.length) return { data: null, error: null, unseen: read.unseen }
      cart = read.cart
    } catch (error) {
      toastSaveError(error, again)
      return { data: null, error }
    }
  }
  let flowReady = false
  const result = await attempt(
    async () => {
      await saveCategories(lines, cart)
      for (const { id: itemId, patch } of patches) {
        must(await updateRows('grocery_items', itemId, patch))
        groceryStore.patchLocal([itemId], patch)
      }
      const categories = await expenseCategories(lines)
      flowReady = categories.flowReady
      const payload = confirmationPayload({ id, date, at: new Date().toISOString(), lines, answers, totalOf, expenseCategoryFor: categories.expenseCategoryFor, photoIds, shopId, paidBy, pricing, partsByItem, paidFrom })
      return must(await confirmRpc(payload))
    },
    { retry: false, onFail: reloadAll, messageOf: accountReason }
  )
  if (result.error) return result
  // Undo is offered the moment the purchase is saved — never held up by
  // the reloads and list updates that follow (they run in the background).
  showToast({
    message: `Purchase confirmed · ${lines.length} item${lines.length === 1 ? '' : 's'} · ${money(result.data?.total ?? 0)}`,
    action: { label: 'Undo', onClick: () => reopenTrip(id) },
  })
  afterConfirm(lines, shopId && !flowReady ? { tripId: id, shopId } : null)
  return result
}

// Puts the store on the expenses the purchase made. The purchase stays
// saved if this fails; the toast offers Retry.
function saveShop({ tripId, shopId }) {
  if (!shopsAvailable(shopStore.getSnapshot())) return Promise.resolve(false)
  return followUp('the store', async () => must(await supabase.from('expenses').update({ shop_id: shopId }).eq('trip_id', tripId)))
}

// Save the store, reload the lists, then give items still low after the
// purchase their automatic list entry. Failures show their own toast.
function afterConfirm(lines, shop) {
  afterSave(new Set(lines.map((l) => l.pantry?.id).filter(Boolean)), shop)
}

// Each restocked item is judged on a fresh read of it (A.5 b): a copy read
// earlier may be from before an Undo tapped meanwhile.
function afterSave(restocked, shop = null) {
  Promise.resolve(shop ? saveShop(shop) : null)
    .then(() => reloadAll())
    .then(() =>
      followUp('the shopping list', async () => {
        for (const id of restocked) await syncItemNow(id)
      })
    )
    .catch((error) => console.error(error))
}

// A whole purchase moves to another store (or to none): every expense of
// it and the purchase itself. Undo puts each expense's own store back.
// (A merged expense keeps the store it had before merging for Split.)
export async function setTripShop(tripId, shopId, { flowReady = true } = {}) {
  const result = await attempt(
    async () => {
      const before = must(await supabase.from('expenses').select('id, shop_id').eq('trip_id', tripId))
      const rows = must(await supabase.from('expenses').update({ shop_id: shopId || null }).eq('trip_id', tripId).select())
      if (flowReady) must(await supabase.from('shopping_trips').update({ shop_id: shopId || null }).eq('id', tripId))
      allExpenseStores().forEach((s) => s.upsertLocal(rows))
      if (tripStore.isStarted()) tripStore.patchLocal([tripId], { shop_id: shopId || null })
      return before
    },
    { onFail: reloadAll }
  )
  if (result.error) return result
  const before = result.data
  const undo = () =>
    attempt(
      async () => {
        for (const shop of new Set(before.map((e) => e.shop_id ?? null))) {
          const ids = before.filter((e) => (e.shop_id ?? null) === shop).map((e) => e.id)
          must(await supabase.from('expenses').update({ shop_id: shop }).in('id', ids))
        }
        if (flowReady) {
          const common = new Set(before.map((e) => e.shop_id ?? null))
          must(await supabase.from('shopping_trips').update({ shop_id: common.size === 1 ? [...common][0] : null }).eq('id', tripId))
        }
        await reloadAll()
      },
      { onFail: reloadAll }
    )
  showToast({ message: `Store changed for ${before.length} expense${before.length === 1 ? '' : 's'} of this purchase`, action: { label: 'Undo', onClick: undo } })
  return result
}

// Deletes only the record of a purchase (Receipts), with Undo: its stock,
// history and expenses stay as they are. Its grocery entries, expenses and
// receipt photos are unlinked from it (the database does that), and Undo
// links them again. Expenses merged into it are split off first (each gets
// its own store back, supabase/023); Undo merges them in again.
export function deleteTripRecord(trip) {
  return deleteWithUndo({
    message: 'Purchase record deleted',
    remove: async () => {
      const [before] = must(await supabase.from('shopping_trips').select('*').eq('id', trip.id))
      const merged = must(await supabase.from('expenses').select('id, amount').eq('trip_id', trip.id).not('merged_at', 'is', null))
      if (merged.length) must(await supabase.rpc('split_merged_purchase', { trip_id: trip.id, expense_ids: null }))
      const linked = async (table) => must(await supabase.from(table).select('id').eq('trip_id', trip.id)).map((r) => r.id)
      const groceryIds = await linked('grocery_items')
      const expenseIds = await linked('expenses')
      const photoIds = await linked('receipt_photos')
      const items = must(await supabase.from('shopping_trip_items').select('*').eq('trip_id', trip.id))
      must(await supabase.from('shopping_trips').delete().eq('id', trip.id))
      tripStore.removeLocal([trip.id])
      tripItemStore.removeLocal(items.map((i) => i.id))
      if (merged.length) await reloadAll()
      const mergedTotal = merged.reduce((sum, e) => sum + (Number(e.amount) || 0), 0)
      const row = before ? { ...before, total: Math.round(Math.max(0, Number(before.total) - mergedTotal) * 100) / 100 } : null
      return { row, items, groceryIds, expenseIds, photoIds, mergedIds: merged.map((e) => e.id) }
    },
    restore: async ({ row, items, groceryIds, expenseIds, photoIds, mergedIds = [] }) => {
      if (row) must(await supabase.from('shopping_trips').upsert(row))
      if (items.length) must(await supabase.from('shopping_trip_items').upsert(items))
      for (const [table, ids] of [
        ['grocery_items', groceryIds],
        ['expenses', expenseIds],
        ['receipt_photos', photoIds],
      ]) {
        if (ids.length) must(await supabase.from(table).update({ trip_id: trip.id }).in('id', ids))
      }
      if (row && mergedIds.length) must(await supabase.rpc('merge_expenses_into_purchase', { payload: { trip_id: trip.id, expense_ids: mergedIds } }))
      await reloadAll()
    },
    onFail: reloadAll,
  })
}

export function usePurchase() {
  const confirmPurchase = useCallback((purchase) => confirmCart(purchase), [])
  return { confirmPurchase, reopenTrip }
}
