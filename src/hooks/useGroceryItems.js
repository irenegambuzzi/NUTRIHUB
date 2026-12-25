import { useCallback, useMemo } from 'react'
import { supabase } from '../lib/supabaseClient'
import { DEFAULT_UNIT } from '../data/constants'
import { insertRows, updateRows } from '../lib/inventory'
import { budgetResolver } from '../lib/budgetContext'
import { attempt, deleteWithUndo, followUp, inSteps, must } from '../lib/db'
import { groceryStore } from '../lib/stores'
import { localDateString } from '../lib/week'
import { isOffline } from '../lib/connection'
import { queueCart, queueQuantity, setCart, takeToCart } from '../lib/offlineActions'
import { inCartOrder } from '../lib/grocery'
import { moveInCartWrites, nextCartTime, placeOf, putBackWrites } from '../lib/cartOrder'
import { showToast } from '../lib/feedback'
import { accountOf, withAmount } from '../lib/accounts'
import { accountsNow } from './useAccounts'

async function createExpense(item, amount, when = new Date()) {
  // The budget category from the item category (see lib/budgetMap.js).
  const categoryId = (await budgetResolver()).budgetFor(item)
  // Dated today in local time: the database default (current_date) is UTC.
  const data = must(
    await supabase
      .from('expenses')
      // The card's own payer, never a default of the app's (plan 9P K217).
      .insert([{ category_id: categoryId, amount, description: item.name, paid_by: item.payer, expense_date: localDateString(when) }])
      .select()
      .single()
  )
  return data.id
}

// Another amount for the expense of a card: one paid from several accounts
// gets the difference on its biggest part (plan 9U, K340).
async function setExpenseAmount(id, amount) {
  const was = accountsNow().length ? must(await supabase.from('expenses').select('*').eq('id', id).maybeSingle()) : null
  must(await supabase.from('expenses').update({ amount, ...(was?.account_parts ? withAmount(was, amount) : {}) }).eq('id', id))
}

// Another payer for these expenses. With accounts (plan 9U) each one also
// moves to that payer's main account on its day.
async function setExpensesPayer(ids, payer) {
  const accounts = accountsNow()
  if (!accounts.length) return must(await supabase.from('expenses').update({ paid_by: payer }).in('id', ids))
  const rows = must(await supabase.from('expenses').select('id, expense_date').in('id', ids))
  const accountFor = (row) => accountOf({ day: row.expense_date, payer }, accounts).account_id
  for (const account of new Set(rows.map(accountFor))) {
    const same = rows.filter((row) => accountFor(row) === account).map((row) => row.id)
    must(await supabase.from('expenses').update({ paid_by: payer, account_id: account, account_parts: null }).in('id', same))
  }
}

const patchLocal = (id, fields) => groceryStore.patchLocal([id], fields)

const deleteExpense = async (id) => must(await supabase.from('expenses').delete().eq('id', id))

const setGroceryFields = async (id, fields) => must(await supabase.from('grocery_items').update(fields).eq('id', id))

// Puts back the fields a patch changed, from the row as it was before.
async function restoreFields(before, patch, table = 'pantry_items') {
  const original = Object.fromEntries(Object.keys(patch).map((k) => [k, before[k] ?? null]))
  must(await updateRows(table, before.id, original))
}

// The cart as this device has it now, in order.
const cartNow = () => inCartOrder(groceryStore.getSnapshot().rows.filter((g) => !g.completed))

// Saves another place in the cart for these cards ([{ id, cart_added_at }]),
// only while they are in it and not bought. They move on screen at once;
// when one can't be saved, every card is where it was and the list is read
// again, so the screen shows what the database has.
const AT_ONCE = 8
async function saveCartTimes(writes) {
  const old = new Map(groceryStore.getSnapshot().rows.map((g) => [g.id, g.cart_added_at ?? null]))
  writes.forEach(({ id, cart_added_at }) => patchLocal(id, { cart_added_at }))
  let gone = false
  try {
    for (let from = 0; from < writes.length; from += AT_ONCE) {
      const results = await Promise.all(
        writes.slice(from, from + AT_ONCE).map(({ id, cart_added_at }) => supabase.from('grocery_items').update({ cart_added_at }).eq('id', id).eq('in_cart', true).eq('completed', false).select())
      )
      if (results.some((result) => !must(result).length)) gone = true
    }
  } catch (error) {
    writes.forEach(({ id }) => patchLocal(id, { cart_added_at: old.get(id) ?? null }))
    throw error
  }
  // One left the cart meanwhile, on another device.
  if (gone) await groceryStore.refresh()
}

// Undo of taking a card out of the cart (K309): back in its old place, with
// its old time, also without signal. A card deleted meanwhile (the list only
// had it for a need that is gone) comes back as it was.
async function putBackInCart(card, place) {
  const writes = putBackWrites(cartNow(), card, place)
  const at = writes.find((w) => w.id === card.id).cart_added_at
  if (isOffline()) return queueCart({ ...card, cart_added_at: null }, true, at)
  return attempt(
    async () => {
      const rows = must(await setCart(card.id, true, at))
      if (rows.length) groceryStore.upsertLocal(rows)
      else {
        const found = must(await supabase.from('grocery_items').select('*').eq('id', card.id).maybeSingle())
        const back = found ?? { ...card, in_cart: true, cart_added_at: at }
        if (!found) must(await supabase.from('grocery_items').upsert([back]))
        groceryStore.upsertLocal([back])
      }
      const others = writes.filter((w) => w.id !== card.id)
      if (others.length) await saveCartTimes(others)
    },
    { onFail: groceryStore.refresh }
  )
}

export const TAKEN_MEANWHILE = (name) => `“${name}” is not "to buy" any more (changed on another device?). The list was loaded again — check it, then save again.`

// The grocery list: everything not bought yet (bought items stay in the
// table for receipts, but leave the list).
export function useGroceryItems() {
  const { rows } = groceryStore.useRows()
  const items = useMemo(() => rows.filter((i) => !i.completed), [rows])
  const fetchItems = groceryStore.refresh

  const addItem = useCallback(
    async ({
      name,
      categoryId,
      subcategoryId = null,
      price,
      priceQty = null,
      priceUnit = null,
      quantity = 1,
      unit = DEFAULT_UNIT,
      // 'shared' = "not chosen yet" on a SHOP card (plan 9P K225).
      payer = 'shared',
      pantryItemId = null,
      oneTime = false,
      // "Save to cart": straight into the cart, at the bottom.
      toCart = false,
    }) =>
      attempt(
        async () => {
          const rows = must(
            await insertRows('grocery_items', [
              {
                name,
                category_id: categoryId,
                subcategory_id: subcategoryId,
                price: price || 0,
                price_qty: priceQty,
                price_unit: priceUnit,
                quantity,
                unit,
                payer,
                completed: false,
                pantry_item_id: pantryItemId,
                // A new item not in HOME yet, bought once: Confirm purchase
                // makes its HOME item one-time too (supabase/023).
                ...(oneTime ? { one_time: true } : {}),
                ...(toCart ? { in_cart: true, cart_added_at: nextCartTime(cartNow()) } : {}),
              },
            ])
          )
          groceryStore.upsertLocal(rows)
          return rows[0]
        },
        { retry: false }
      ),
    []
  )

  // "Save to cart" for something already "to buy" (K309): that card goes
  // into the cart, at the bottom, with `patch` (what was typed). Another
  // device was first: nothing changes, the list is read again and it says so.
  // → { data: the card, error }
  const putCardInCart = useCallback(async (card, patch) => {
    const result = await attempt(
      async () => {
        const rows = must(await takeToCart(card.id, { ...patch, cart_added_at: nextCartTime(cartNow()) }))
        if (rows.length) groceryStore.upsertLocal(rows)
        else await groceryStore.refresh()
        return rows[0] ?? null
      },
      { retry: false, onFail: groceryStore.refresh }
    )
    if (result.error || result.data) return result
    const message = TAKEN_MEANWHILE(card.name)
    showToast({ message, tone: 'error' })
    return { data: null, error: { message, changed: true } }
  }, [])

  // Tapping an item puts it in the cart or takes it out — nothing else
  // changes (no stock, history or expense) until the purchase is
  // confirmed. Shared live by every device; kept and sent later offline.
  // The tap time goes along as the cart time, only when it goes into the
  // cart: an entry another device put in the cart first keeps its time.
  // Taking it out offers Undo, back in its old place (plan 9R, K309); put in
  // again without it, it goes to the bottom.
  const toggleCart = useCallback(async (item) => {
    const inCart = !item.in_cart
    const cart = cartNow()
    const card = groceryStore.getSnapshot().rows.find((g) => g.id === item.id) ?? item
    const place = placeOf(cart, item.id)
    const at = nextCartTime(cart)
    const sayOut = () => !inCart && showToast({ message: `“${item.name}” taken out of the cart`, action: { label: 'Undo', onClick: () => putBackInCart(card, place) } })
    if (isOffline()) {
      const result = queueCart(item, inCart, at)
      sayOut()
      return result
    }
    const { error } = await attempt(
      async () => {
        const rows = must(await setCart(item.id, inCart, at))
        // Already in the cart on the other phone: nothing changed here.
        if (rows.length) groceryStore.upsertLocal(rows)
        else await groceryStore.refresh()
      },
      { onFail: groceryStore.refresh }
    )
    if (!error) sayOut()
    return { error }
  }, [])

  // Another number on a card of "Confirm purchase" (K310): it goes there and
  // the others make room. Worked out from the cart as it is now, also when
  // Retry repeats it. Needs a connection.
  const moveInCart = useCallback(
    (cardId, number) =>
      attempt(
        async () => {
          const writes = moveInCartWrites(cartNow(), cardId, number)
          if (writes.length) await saveCartTimes(writes)
        },
        { onFail: groceryStore.refresh }
      ),
    []
  )

  // Price (amount + basis) and quantity edits. If the item was already
  // checked off, its expense follows the new line total — created,
  // updated or removed as needed — together with the edit.
  const updatePricing = useCallback(
    (item, patch, total) =>
      // No signal: a quantity change to an open entry is kept and sent later.
      isOffline() && !item.completed && Object.keys(patch).join() === 'quantity'
        ? queueQuantity(item, patch.quantity)
        : attempt(
        () =>
          inSteps(async (onFail) => {
            must(await updateRows('grocery_items', item.id, patch))
            onFail(() => restoreFields(item, patch, 'grocery_items'))

            let expenseId = item.expense_id ?? null
            if (item.completed) {
              if (total > 0 && expenseId) {
                await setExpenseAmount(expenseId, total)
              } else if (total > 0) {
                expenseId = await createExpense(item, total)
                onFail(() => deleteExpense(expenseId))
                await setGroceryFields(item.id, { expense_id: expenseId })
              } else if (expenseId) {
                await setGroceryFields(item.id, { expense_id: null })
                onFail(() => setGroceryFields(item.id, { expense_id: item.expense_id }))
                await deleteExpense(expenseId)
                expenseId = null
              }
            }
            patchLocal(item.id, { ...patch, expense_id: expenseId })
          }),
        { retry: false, onFail: fetchItems }
      ),
    [fetchItems]
  )

  // One payer for many items at once (e.g. every Out/Low/Expired entry).
  // Their expenses follow as a follow-up.
  const updatePayer = useCallback(
    async (targets, payer) => {
      const list = Array.isArray(targets) ? targets : [targets]
      if (list.length === 0) return { error: null }
      const ids = list.map((i) => i.id)
      const result = await attempt(
        async () => {
          must(await updateRows('grocery_items', ids, { payer }))
          groceryStore.patchLocal(ids, { payer })
        },
        { onFail: fetchItems }
      )
      const expenseIds = list.map((i) => i.expense_id).filter(Boolean)
      if (!result.error && expenseIds.length) {
        await followUp('who paid the expenses', () => setExpensesPayer(expenseIds, payer))
      }
      return result
    },
    [fetchItems]
  )

  // Deletes right away; Undo puts the exact rows back.
  const removeWithUndo = useCallback(
    (query, message) =>
      deleteWithUndo({
        message,
        remove: async () => {
          const rows = must(await query(supabase.from('grocery_items').delete()).select())
          const ids = rows.map((r) => r.id)
          groceryStore.removeLocal(ids)
          return rows
        },
        restore: async (rows) => {
          must(await supabase.from('grocery_items').upsert(rows))
          await fetchItems()
        },
        onFail: fetchItems,
      }),
    [fetchItems]
  )

  const deleteItem = useCallback(
    (item) => removeWithUndo((q) => q.eq('id', item.id), `Removed "${item.name}"`),
    [removeWithUndo]
  )

  return { items, addItem, putCardInCart, toggleCart, moveInCart, updatePricing, updatePayer, deleteItem }
}
