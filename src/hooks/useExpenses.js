import { useCallback } from 'react'
import { supabase } from '../lib/supabaseClient'
import { attempt, deleteWithUndo, followUp, inSteps, must } from '../lib/db'
import { SAVE_ERROR, showToast } from '../lib/feedback'
import { deleteProblem, moveProblem } from '../lib/categoryEdit'
import { DURABLE_EXPENSE_CATEGORY, TRIPS_CATEGORY_ID } from '../data/constants'
import { round2 } from '../lib/discounts'
import { saveCorrectedExpense } from './purchaseLines'
import { accountReason, accountsNow } from './useAccounts'
import { differenceText, paymentsOf, withAmount } from '../lib/accounts'
import { allExpenseStores, currentExpensesSince, expenseCategoryStore, expensesSince, groceryStore, orderStore, receiptPhotoStore, shopStore, tripItemStore, tripStore } from '../lib/stores'
import { isMissingTable } from '../lib/tableStore'
import { shopsAvailable } from '../lib/shops'
import { missingPartsColumn, noPartFields, partFields, PARTS_NOTICE } from '../lib/sharedParts'
import { forgetOwed, joinRows, owe, owedOf } from '../lib/owedPhotos'
import { dropFiles, finishOwedInTurn, givePhotos, holdFiles, inTurn, moneyTripsOf, photoRows, photosText, refreshPhotos, removePurchase, tellPhotosWaiting } from './purchasePhotos'

const refreshExpenses = () => Promise.all(allExpenseStores().map((s) => s.refresh()))
const refreshPurchases = () => Promise.all([refreshExpenses(), ...[tripStore, tripItemStore, groceryStore].filter((s) => s.isStarted()).map((s) => s.refresh())])
const refreshOrders = () => (orderStore.isStarted() ? orderStore.refresh() : null)

// The store column is only sent once stores exist in the database
// (supabase/019); `shopId` undefined leaves an expense's store alone.
const shopField = (shopId) => (shopId !== undefined && shopsAvailable(shopStore.getSnapshot()) ? { shop_id: shopId || null } : {})

// Each person's part of a Shared expense (plan 9K, supabase/029):
// `parts` undefined leaves the columns alone (before 029 they are never
// sent), null empties them, { [code]: € } writes them. A save that still
// meets a database without them says which update it needs; the form keeps
// what was typed.
const partsField = (parts) => (parts === undefined ? {} : parts ? partFields(parts) : noPartFields())
// `account` (plan 9U): the account columns, or {} / nothing while the form
// shows no account (they are never sent then).
const patchOf = ({ categoryId, amount, description, paidBy, expenseDate, shopId, parts, account }) => ({ category_id: categoryId, amount, description, paid_by: paidBy, expense_date: expenseDate, ...shopField(shopId), ...partsField(parts), ...account })
const partsMessage = (error) => (missingPartsColumn(error) ? PARTS_NOTICE : accountReason(error))

// The orders linked to these expenses ([] before supabase/019).
async function ordersLinkedTo(expenseIds) {
  const { data, error } = await supabase.from('orders').select('id, expense_id').in('expense_id', expenseIds)
  if (error) {
    if (isMissingTable(error)) return []
    throw error
  }
  return data
}

// Expense categories, and adding, renaming, moving and removing them.
export function useExpenseCategories() {
  const { rows: categories } = expenseCategoryStore.useRows()

  const addCategory = useCallback(async (name, parentId = null) => {
    const { data, error } = await attempt(
      async () => must(await supabase.from('expense_categories').insert([{ name, parent_id: parentId, type: parentId ? 'sub' : 'parent' }]).select())[0],
      { retry: false }
    )
    if (!error) expenseCategoryStore.upsertLocal([data])
    return { data, error }
  }, [])

  // Same category, new name: its id (so its color, sub-categories and
  // expenses) is untouched.
  const renameCategory = useCallback(async (id, name) => {
    const { data, error } = await attempt(
      async () => must(await supabase.from('expense_categories').update({ name }).eq('id', id).select())[0],
      { retry: false, onFail: () => expenseCategoryStore.refresh() }
    )
    if (!error && data) expenseCategoryStore.upsertLocal([data])
    return { data, error }
  }, [])

  // Under another main category (parentId) or as a main category (null).
  // Only the category's own row changes: its expenses stay attached. The
  // Trips main can't go under another one (found by id; renaming is fine).
  const moveCategory = useCallback(async (id, parentId) => {
    const fixed = id === TRIPS_CATEGORY_ID ? moveProblem(categories, id, parentId, [], [TRIPS_CATEGORY_ID]) : null
    if (fixed) return { error: { message: fixed } }
    const { data, error } = await attempt(
      async () => must(await supabase.from('expense_categories').update({ parent_id: parentId, type: parentId ? 'sub' : 'parent' }).eq('id', id).select())[0],
      { retry: false, onFail: () => expenseCategoryStore.refresh() }
    )
    if (!error && data) expenseCategoryStore.upsertLocal([data])
    return { data, error }
  }, [categories])

  // Deleting a category never loses expenses: they (and those in its
  // sub-categories) move to "Other" first, which is created if missing.
  const deleteCategory = useCallback(
    async (id) => {
      const other = categories.find((c) => c.name === 'Other' && !c.parent_id)
      if (other?.id === id) return { error: { message: '"Other" holds moved expenses and can\'t be deleted.' } }
      // Confirm purchase books durable items under "Home & Appliances", so
      // it must always exist; trips find their main category by id.
      const locked = deleteProblem(categories, id, [DURABLE_EXPENSE_CATEGORY], [TRIPS_CATEGORY_ID])
      if (locked) return { error: { message: locked } }
      const ids = [id, ...categories.filter((c) => c.parent_id === id).map((c) => c.id)]
      const refreshAll = () => Promise.all([expenseCategoryStore.refresh(), refreshExpenses()])
      const result = await attempt(
        async () => {
          const target =
            other ?? must(await supabase.from('expense_categories').insert([{ name: 'Other', type: 'parent' }]).select().single())
          must(await supabase.from('expenses').update({ category_id: target.id }).in('category_id', ids))
          // Orders keep their category too (they are about to lose it).
          const moved = await supabase.from('orders').update({ category_id: target.id }).in('category_id', ids)
          if (moved.error && !isMissingTable(moved.error)) throw moved.error
          must(await supabase.from('expense_categories').delete().in('id', ids))
        },
        { retry: false, onFail: refreshAll }
      )
      if (!result.error) await Promise.all([refreshAll(), refreshOrders()])
      return result
    },
    [categories]
  )

  return { categories, addCategory, renameCategory, moveCategory, deleteCategory }
}

// Which of these deleted expenses can't come back as they were, because their
// purchase is gone (reopened, undone, or its record deleted, maybe on another device):
// the purchase itself, or the line of it that was linked to the expense.
async function withoutPurchase(rows, lines) {
  const tripIds = [...new Set(rows.map((e) => e.trip_id).filter(Boolean))]
  if (!tripIds.length && !lines.length) return []
  const trips = tripIds.length ? must(await supabase.from('shopping_trips').select('id').in('id', tripIds)) : []
  const still = lines.length ? must(await supabase.from('shopping_trip_items').select('id').in('id', lines.map((l) => l.id))) : []
  const has = (list, id) => list.some((row) => row.id === id)
  return rows.filter((e) => (e.trip_id && !has(trips, e.trip_id)) || lines.some((l) => l.expense_id === e.id && !has(still, l.id)))
}

const removeAgain = async (ids) => {
  if (ids.length) must(await supabase.from('expenses').delete().in('id', ids))
}

// A merged expense was a single one before its purchase, and is one again when
// that is gone (plan 9T, K324): the same as after Split.
const singleAgain = (expense) => ({ ...expense, trip_id: null, shop_id: expense.shop_before_merge ?? null, merged_at: null, shop_before_merge: null })

// Puts deleted expenses back, each linked to its purchase line again: without
// that link "Reopen purchase" would leave the expense in MONEY, and the next
// Confirm would count it twice. An expense and its link come back together or
// not at all, so this can be repeated. → { gone, single }: the expenses whose
// purchase is gone, also when that happens while this runs: they stay deleted
// (`gone`), or come back as single ones (`single`: those merged into it).
async function putBackExpenses(rows, lines) {
  const without = await withoutPurchase(rows, lines)
  const gone = without.filter((e) => !e.merged_at)
  const single = without.filter((e) => e.merged_at)
  // One of them may be there from an Undo that failed halfway.
  await removeAgain(gone.map((e) => e.id))
  const back = [...rows.filter((e) => !without.includes(e)), ...single.map(singleAgain)]
  const own = lines.filter((l) => back.some((e) => e.id === l.expense_id))
  if (!back.length) return { gone, single }
  try {
    await inSteps(async (onFail) => {
      onFail(() => removeAgain([...new Set(own.map((l) => l.expense_id))]))
      must(await supabase.from('expenses').upsert(back))
      for (const line of own) {
        const linked = must(await supabase.from('shopping_trip_items').update({ expense_id: line.expense_id }).eq('id', line.id).select('id'))
        if (!linked.length) throw new Error('This purchase changed meanwhile (on another device?).')
      }
    })
  } catch (error) {
    // The purchase went since it was looked up: once more, without it.
    if (error.rolledBack && (await withoutPurchase(back, own)).length) return putBackExpenses(rows, lines)
    throw error
  }
  if (tripItemStore.isStarted()) for (const line of own) tripItemStore.patchLocal([line.id], { expense_id: line.expense_id })
  return { gone, single }
}

const staysDeletedText = (gone) =>
  gone.length === 1
    ? `"${gone[0].description || 'This expense'}" was not brought back: its purchase was reopened, undone or deleted meanwhile. Check MONEY before adding it again.`
    : `${gone.length} expenses were not brought back: their purchase was reopened, undone or deleted meanwhile. Check MONEY before adding them again.`

const singleText = (single) =>
  single.length === 1
    ? `"${single[0].description || 'This expense'}" is back as a single expense: its purchase is gone meanwhile.`
    : `${single.length} expenses are back as single expenses: their purchase is gone meanwhile.`

// The photos of the MONEY purchases these expenses were in, read before they
// go. ([] for SHOP purchases: their photos stay, as always.)
async function photosOfMoney(tripIds) {
  const money = [...(await moneyTripsOf(tripIds))]
  return money.length ? must(await supabase.from('receipt_photos').select('*').in('trip_id', money)) : []
}

// The last expense of a MONEY purchase takes its receipt photos with it (plan
// 9T, K320); as long as another one is left they stay. `photos`: as read
// before. → the ones deleted.
async function deletePhotosOfEmpty(photos) {
  const deleted = []
  for (const tripId of new Set(photos.map((p) => p.trip_id))) {
    await inTurn(tripId, async () => {
      if (must(await supabase.from('expenses').select('id').eq('trip_id', tripId)).length) return
      const went = must(await supabase.from('receipt_photos').delete().eq('trip_id', tripId).select())
      deleted.push(...joinRows(photos.filter((p) => p.trip_id === tripId), went))
    })
  }
  if (deleted.length && receiptPhotoStore.isStarted()) receiptPhotoStore.removeLocal(deleted.map((p) => p.id))
  return deleted
}

// Deletes right away; Undo puts the expenses back exactly and re-links
// the purchase lines, grocery entries and orders that pointed to them (the
// database unlinks them), with the receipt photos that went with the last
// expense of a MONEY purchase. An expense whose purchase is gone by then stays
// deleted, or is single again when it was merged into it, and a toast says so.
export function deleteExpenses(ids, message = ids.length === 1 ? 'Expense deleted' : `${ids.length} expenses deleted`) {
  const refreshAll = () => Promise.all([refreshPurchases(), refreshOrders(), refreshPhotos()])
  // What was there before the first try: a try whose answer got lost did
  // delete them, and the next one then finds nothing to put in the snapshot.
  let seen = null
  let undone = false
  return deleteWithUndo({
    message: ({ photos }) => `${message}${photos.length ? ` · ${photosText(photos.length)} deleted` : ''}`,
    remove: async () => {
      const again = Boolean(seen)
      if (!seen) {
        const before = must(await supabase.from('expenses').select('*').in('id', ids))
        seen = {
          rows: before,
          lines: must(await supabase.from('shopping_trip_items').select('id, expense_id').in('expense_id', ids)),
          links: must(await supabase.from('grocery_items').select('id, expense_id').in('expense_id', ids)),
          orderLinks: await ordersLinkedTo(ids),
          photos: await photosOfMoney(before.map((e) => e.trip_id)),
        }
      }
      const { lines, links, orderLinks } = seen
      const deleted = must(await supabase.from('expenses').delete().in('id', ids).select())
      const rows = again && !deleted.length ? seen.rows : deleted
      allExpenseStores().forEach((s) => s.removeLocal(ids))
      if (lines.length && tripItemStore.isStarted()) tripItemStore.patchLocal(lines.map((l) => l.id), { expense_id: null })
      if (orderLinks.length) await refreshOrders()
      const snapshot = { rows, lines, links, orderLinks, photos: [], photosUnsure: false, files: null }
      // The expense is deleted by now: a failure here only leaves the photos,
      // and Retry repeats just this (never after Undo).
      if (seen.photos.length) {
        snapshot.photosUnsure = true
        await followUp('the receipt photos', async () => {
          if (undone) return
          snapshot.photos = await deletePhotosOfEmpty(seen.photos)
          snapshot.photosUnsure = false
          if (!snapshot.photos.length) return
          snapshot.files = holdFiles(snapshot.photos)
          snapshot.files.start()
        })
      }
      return snapshot
    },
    restore: async ({ rows, lines, links, orderLinks, photos, photosUnsure, files }) => {
      undone = true
      files?.stop()
      const { gone, single } = await putBackExpenses(rows, lines)
      const isBack = (link) => !gone.some((e) => e.id === link.expense_id)
      for (const link of links.filter(isBack)) must(await supabase.from('grocery_items').update({ expense_id: link.expense_id }).eq('id', link.id))
      for (const link of orderLinks.filter(isBack)) must(await supabase.from('orders').update({ expense_id: link.expense_id }).eq('id', link.id))
      const lost = await putBackPhotos(photosUnsure ? seen.photos : photos)
      if (lost.length) await dropFiles(lost)
      files?.letGo()
      if (gone.length) showToast({ message: staysDeletedText(gone), tone: 'error' })
      if (single.length) showToast({ message: `${singleText(single)}${lost.length ? ` Its ${photosText(lost.length)} can't come back without it.` : ''}` })
      await refreshAll()
    },
    onFail: refreshAll,
  })
}

// The photos back on their purchases; one already there stays as it is. → the
// ones whose purchase is gone.
async function putBackPhotos(photos) {
  const lost = []
  for (const tripId of new Set(photos.map((p) => p.trip_id))) {
    const own = photos.filter((p) => p.trip_id === tripId)
    const state = await givePhotos(tripId, own)
    if (state === 'gone') lost.push(...own)
    else if (state === 'unknown') tellPhotosWaiting(tripId, own, 'The expense is back')
  }
  return lost
}

// Expenses from `since` on (by default the start of this week, month and
// year: what the Expenses page opens on), plus the categories.
export function useExpenses(since = currentExpensesSince()) {
  const { rows: expenses, loaded } = expensesSince(since).useRows()
  const { categories, addCategory, renameCategory, moveCategory, deleteCategory } = useExpenseCategories()

  const addExpense = useCallback(
    ({ categoryId, amount, description, paidBy, expenseDate, shopId, account }) =>
      attempt(
        async () => {
          const rows = must(
            await supabase
              .from('expenses')
              .insert([{ category_id: categoryId, amount, description, paid_by: paidBy, expense_date: expenseDate, ...shopField(shopId), ...account }])
              .select()
          )
          allExpenseStores().forEach((s) => s.upsertLocal(rows))
        },
        { retry: false, messageOf: accountReason }
      ),
    []
  )

  // Saves every field of an existing expense in place (same row, same id).
  // (With receipt photos on a single one: saveExpenseWithPhotos, below.)
  // A new amount of an expense that is part of a purchase corrects the
  // purchase too, all together or not at all (hooks/purchaseLines.js);
  // anything else changed leaves the purchase and its lines alone. What the
  // amount was is read now, never taken from the form.
  const updateExpense = useCallback(
    (id, values) =>
      attempt(
        () =>
          inSteps(async (onFail) => {
            const patch = patchOf(values)
            const { amount } = values
            const expense = must(await supabase.from('expenses').select('*').eq('id', id).maybeSingle())
            if (expense?.trip_id && round2(Number(expense.amount)) !== round2(amount)) {
              const show = await saveCorrectedExpense(onFail, { expense, patch: { ...patch, amount: round2(amount) } })
              return show()
            }
            const rows = must(await supabase.from('expenses').update(patch).eq('id', id).select())
            allExpenseStores().forEach((s) => s.upsertLocal(rows))
          }),
        { retry: false, onFail: refreshPurchases, messageOf: partsMessage }
      ),
    []
  )

  const deleteExpense = useCallback((id) => deleteExpenses([id]), [])

  return { expenses, loaded, categories, addExpense, updateExpense, addCategory, renameCategory, moveCategory, deleteCategory, deleteExpense, deleteExpenses }
}

// Only what the form really changed ('' is the same as no name), so nothing
// else of the expense is written.
const changedOnly = (row, patch) => Object.fromEntries(Object.entries(patch).filter(([key, value]) => (key === 'account_parts' ? JSON.stringify(row[key] ?? null) !== JSON.stringify(value ?? null) : (row[key] ?? '') !== (value ?? '') && !(key === 'amount' && Number(row.amount) === round2(Number(value))))))

// "Edit expense" with receipt photos on a single expense (plan 9T, K323): a
// photo belongs to a purchase, so the expense becomes a MONEY purchase of one
// line. It stays the same row (id, created_at, Shared parts…); only what was
// changed in the form is written with it. HOME and SHOP aren't touched, and
// the line keeps no quantity, because none was ever typed.
// The purchase, its line and its photos are written first and the link of the
// expense last, in one update with its values: until then nothing shows, and
// whatever fails before it is taken away again, now or as soon as there is a
// connection (hooks/purchasePhotos.js). `tripId`: made once per form, so
// pressing Save again never makes a second purchase.
export function saveExpenseWithPhotos(id, values, { tripId, photos }) {
  return attempt(() => inTurn(tripId, () => convertExpense(id, values, tripId, photos)), {
    retry: false,
    onFail: () => Promise.all([refreshPurchases(), refreshPhotos()]),
    messageOf: (error) => partsMessage(error) ?? (error.plain ? error.message : undefined),
  })
}

const refusal = (message) => Object.assign(new Error(message), { plain: true })

async function convertExpense(id, values, tripId, photos) {
  // A try of this form that was interrupted is finished or taken away first.
  if (owedOf(tripId) && (await finishOwedInTurn(tripId)) === 'unknown') throw new Error(SAVE_ERROR)
  const expense = must(await supabase.from('expenses').select('*').eq('id', id).maybeSingle())
  if (!expense) throw refusal('This expense was deleted meanwhile (on another device?).')
  const patch = changedOnly(expense, patchOf(values))
  const now = { ...expense, ...patch }
  const rows = photoRows(photos, tripId, now.expense_date)

  if (expense.trip_id === tripId) {
    // An earlier try was saved after all: only what is new since.
    return inSteps(async (onFail) => {
      const show = Object.keys(patch).length ? await saveCorrectedExpense(onFail, { expense, patch: { ...patch, amount: round2(Number(now.amount)) } }) : null
      must(await supabase.from('receipt_photos').upsert(rows, { onConflict: 'id', ignoreDuplicates: true }).select())
      show?.()
      await Promise.all([refreshPurchases(), refreshPhotos()])
    })
  }
  if (expense.trip_id) throw refusal('This expense is part of a purchase now (changed on another device?) — open it again. Nothing was changed.')
  if ((await ordersLinkedTo([id])).length) throw refusal('This expense belongs to an online order — open it again. Nothing was changed.')

  owe({ tripId, expenseId: id })
  const trip = { id: tripId, trip_date: now.expense_date, shop_id: now.shop_id ?? null, paid_by: now.paid_by, total: Number(now.amount), source: 'money' }
  const line = { trip_id: tripId, position: 1, grocery_snapshot: {}, name: (now.description ?? '').trim(), line_kind: 'money', line_total: Number(now.amount), list_total: Number(now.amount), expense_id: id }
  try {
    const trips = must(await supabase.from('shopping_trips').insert([trip]).select())
    const lines = must(await supabase.from('shopping_trip_items').insert([line]).select())
    const saved = must(await supabase.from('receipt_photos').insert(rows).select())
    // Only while it is still the single expense just read.
    const linked = must(await supabase.from('expenses').update({ ...patch, trip_id: tripId }).eq('id', id).eq('amount', expense.amount).is('trip_id', null).select())
    if (!linked.length) throw refusal('This expense changed meanwhile (on another device?) — open it again. Nothing was changed.')
    forgetOwed(tripId)
    for (const [store, list] of [[tripStore, trips], [tripItemStore, lines], [receiptPhotoStore, saved]]) if (store.isStarted()) store.upsertLocal(list)
    allExpenseStores().forEach((s) => s.upsertLocal(linked))
  } catch (error) {
    // The answer may be all that got lost: then everything is there.
    if ((await finishOwedInTurn(tripId)) !== 'back') throw error
    await Promise.all([refreshPurchases(), refreshPhotos()])
  }
}

// A receipt line's price, edited while checking a receipt: the expense
// takes the new amount, its purchase line and the purchase's total follow,
// and, if the grocery entry it came from is still on the list, that entry's
// unit price too (its normal price, before discounts). `pack` is the entry's
// pantry item, for unit conversions. All are saved together, or none
// (hooks/purchaseLines.js, the same as "Edit expense"). Paid from several
// accounts (plan 9U, K340): a toast says which one took the difference.
export async function setReceiptLineAmount(expense, amount, groceryItem = null, pack = null) {
  let now = expense
  const result = await attempt(
    () =>
      inSteps(async (onFail) => {
        now = expense.trip_id ? must(await supabase.from('expenses').select('*').eq('id', expense.id).maybeSingle()) ?? expense : expense
        const show = await saveCorrectedExpense(onFail, { expense: now, patch: { amount }, card: groceryItem, pack })
        show()
      }),
    { retry: false, onFail: refreshPurchases }
  )
  const accounts = accountsNow()
  if (!result.error && accounts.length && now.trip_id && (now.account_id || now.account_parts)) {
    // Only told: the price is saved already, whatever this answers.
    const { data } = await supabase.from('expenses').select('id, amount, account_id, account_parts').eq('trip_id', now.trip_id)
    const message = data && paymentsOf(data).length > 1 ? differenceText(now, { ...now, amount, ...withAmount(now, amount) }, accounts) : ''
    if (message) showToast({ message })
  }
  return result
}


// Several expenses (e.g. old ones, from before stores) get one store, or
// none. Only their store changes. Undo puts back each one's own store.
export async function setExpensesShop(ids, shopId) {
  const result = await attempt(
    async () => {
      const before = must(await supabase.from('expenses').select('id, shop_id').in('id', ids))
      const rows = must(await supabase.from('expenses').update({ shop_id: shopId || null }).in('id', ids).select())
      allExpenseStores().forEach((s) => s.upsertLocal(rows))
      return before
    },
    { onFail: refreshExpenses }
  )
  if (result.error) return result
  const before = result.data
  const undo = () =>
    attempt(
      async () => {
        for (const shop of new Set(before.map((e) => e.shop_id ?? null))) {
          const same = before.filter((e) => (e.shop_id ?? null) === shop).map((e) => e.id)
          must(await supabase.from('expenses').update({ shop_id: shop }).in('id', same))
        }
        await refreshExpenses()
      },
      { onFail: refreshExpenses }
    )
  showToast({ message: `Store set for ${ids.length} expense${ids.length === 1 ? '' : 's'}`, action: { label: 'Undo', onClick: undo } })
  return result
}

// One plain expense from the purchase form (a single row that is only an
// expense): saved exactly like the old "Add expense". `id` is made once per
// form, so pressing Save again can't save it twice. Undo deletes it again.
// `parts`: each person's part of a Shared expense (plan 9K), or nothing.
// `afterFailure`: Save failed before in this form, maybe as a purchase (with
// a photo removed since) that was saved after all: undone first, so nothing
// is there twice (the database does nothing when there is no such purchase).
export async function addExpenseOnce({ id, categoryId, amount, description, paidBy, expenseDate, shopId, parts, account, afterFailure = false }) {
  const result = await attempt(
    async () => {
      if (afterFailure) await removePurchase(id, async () => must(await supabase.rpc('reopen_shopping_trip', { trip_id: id })))
      const row = { id, category_id: categoryId, amount, description, paid_by: paidBy, expense_date: expenseDate, ...shopField(shopId), ...(parts ? partFields(parts) : {}), ...account }
      const rows = must(await supabase.from('expenses').upsert([row], { onConflict: 'id', ignoreDuplicates: true }).select())
      allExpenseStores().forEach((s) => s.upsertLocal(rows))
    },
    { retry: false, messageOf: partsMessage }
  )
  if (result.error) return result
  const undo = () =>
    attempt(
      async () => {
        must(await supabase.from('expenses').delete().eq('id', id))
        allExpenseStores().forEach((s) => s.removeLocal([id]))
      },
      { onFail: refreshExpenses }
    )
  showToast({ message: `Expense saved · €${Number(amount).toFixed(2)}`, action: { label: 'Undo', onClick: undo } })
  return result
}
