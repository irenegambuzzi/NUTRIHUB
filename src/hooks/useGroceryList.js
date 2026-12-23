import { useCallback, useMemo } from 'react'
import { payerTotals as payerTotalsOf } from '../lib/payers'
import { inCartOrder, normName, PRIORITY, sortGroceryItems } from '../lib/grocery'
import { pantryItemFor } from '../lib/purchase'
import { withHomeCategory } from '../lib/cardHome'
import { isDurable, restockReason } from '../lib/inventory'
import { lineTotal } from '../lib/pricing'
import { useGroceryItems } from './useGroceryItems'
import { usePantryItems } from './usePantryItems'
import { useBudget } from './useBudget'
import { orderStore } from '../lib/stores'
import { addOtherNames } from '../lib/itemNames'
import { changeCardCategory, changeCardOneTime } from './cardActions'

// Reason order for each sort (lib/grocery.js); budget planning always
// uses PRIORITY.
export { PRIORITY }

// What an entry's HOME item is found by.
const homeKey = (g) => `${g.pantry_item_id ?? ''}|${g.name}`

// The grocery list as the page shows it: each entry's reason and line
// total, the totals and budget plan, and the cart. Tapping an item only
// puts it in the cart; the purchase itself is confirmed separately
// (ConfirmPurchase).
//
// An entry ordered online (an order on the way linked to it, supabase/021)
// is not "to buy": it is left out of the list, totals and budget, and
// shown apart (`onTheWay`). `openOrderOf(entry)` gives its order.
//
// An entry with a HOME item has the item's category here, whatever an older
// one still holds (lib/cardHome.js withHomeCategory, plan 9R K305): this is
// the only place that says so, for every screen that shows or buys it.
export function useGroceryList() {
  const grocery = useGroceryItems()
  const { items: storedItems, toggleCart } = grocery
  const { items: pantryItems, updateItem } = usePantryItems()
  // The HOME item of an entry, found as "Confirm purchase" finds it (an old
  // group row only through a link). Looked up once per link and name.
  const homes = useMemo(() => new Map(storedItems.map((g) => [homeKey(g), pantryItemFor(g, pantryItems)])), [storedItems, pantryItems])
  const pantryFor = useCallback((g) => (homes.has(homeKey(g)) ? homes.get(homeKey(g)) : pantryItemFor(g, pantryItems)), [homes, pantryItems])
  const allItems = useMemo(() => storedItems.map((g) => withHomeCategory(g, pantryFor(g))), [storedItems, pantryFor])
  const { rows: orders } = orderStore.useRows()
  const openOrders = useMemo(() => new Map(orders.filter((o) => o.status === 'on_the_way' && o.grocery_item_id).map((o) => [o.grocery_item_id, o])), [orders])
  const openOrderOf = useCallback((g) => openOrders.get(g.id) ?? null, [openOrders])
  const items = useMemo(() => allItems.filter((i) => !openOrders.has(i.id)), [allItems, openOrders])
  const onTheWay = useMemo(() => allItems.filter((i) => openOrders.has(i.id)), [allItems, openOrders])
  // Everything in the cart, an entry ordered meanwhile on the other phone
  // included: the confirm screen warns about that one. Oldest in the cart
  // first.
  const cartItems = useMemo(() => inCartOrder(allItems), [allItems])
  const { groceryBudget, saveGroceryBudget } = useBudget()

  // By name, never a group row from an older app version (see
  // pantryItemFor). Another name of an item counts too, after every item's
  // own name.
  const pantryByName = useMemo(() => {
    const plain = pantryItems.filter((p) => !p.is_group)
    return addOtherNames(new Map(plain.map((p) => [normName(p.name), p])), plain)
  }, [pantryItems])

  // Why each entry is on the list, worked out live from its pantry item
  // (the card's colour and place).
  const reasonOf = useMemo(() => {
    const cache = new Map()
    for (const g of items) {
      const p = pantryFor(g)
      cache.set(g.id, isDurable(g) ? 'durable' : p ? restockReason(p) || 'stocked' : 'new')
    }
    return (g) => cache.get(g.id) || 'new'
  }, [items, pantryFor])

  // What each line really costs: unit price × quantity bought. null when
  // the units can't be converted; sums and the budget leave those out.
  const totalOf = useCallback((g) => lineTotal(g, pantryFor(g)), [pantryFor])
  const costOf = useCallback((g) => totalOf(g) ?? 0, [totalOf])

  const sortItems = useCallback((list, mode) => sortGroceryItems(list, mode, { reasonOf, costOf }), [reasonOf, costOf])

  // Durable purchases (Home & Appliances) get their own section and stay
  // out of the grocery totals and budget.
  const groceryItems = useMemo(() => items.filter((i) => !isDurable(i)), [items])
  const durableItems = useMemo(() => items.filter(isDurable), [items])

  const listTotal = groceryItems.reduce((sum, i) => sum + costOf(i), 0)
  // What's in the cart counts as bought for the budget.
  const boughtTotal = groceryItems.filter((i) => i.in_cart).reduce((sum, i) => sum + costOf(i), 0)
  // Durables in the cart: only told next to it, never in the budget (K311).
  const durablesBought = durableItems.filter((i) => i.in_cart).reduce((sum, i) => sum + costOf(i), 0)
  // Per account (plan 9P K225), plus "No payer yet" for the cards not
  // chosen yet ('shared' or empty), shown only when above €0.00.
  const payerTotals = payerTotalsOf(groceryItems, costOf)
  const unpricedCount = groceryItems.filter((i) => !i.in_cart && !(Number(i.price) > 0)).length
  const unknownTotalCount = groceryItems.filter((i) => totalOf(i) === null).length

  // Budget planning ignores the chosen sort: open items are taken by need
  // (Out → Low → Expired → New; cheaper first within the same need, so
  // more essentials fit) and each one is kept if it still fits in what's
  // left of the budget after what's already been bought.
  const budgetActive = groceryBudget != null
  const overBudget = budgetActive && listTotal > groceryBudget
  const budgetPlan = useMemo(() => {
    if (!budgetActive) return null
    const open = groceryItems
      .filter((i) => !i.in_cart)
      .sort((a, b) => PRIORITY.indexOf(reasonOf(a)) - PRIORITY.indexOf(reasonOf(b)) || costOf(a) - costOf(b))
    let remaining = groceryBudget - boughtTotal
    const marks = new Map()
    for (const g of open) {
      const cost = totalOf(g)
      if (cost === null) marks.set(g.id, 'unknown')
      else if (cost <= remaining) {
        remaining -= cost
        marks.set(g.id, 'fits')
      } else marks.set(g.id, 'over')
    }
    // Display order while a budget is set: what fits first, then the rest,
    // each in priority order; checked-off items last.
    const order = ['fits', 'unknown', 'over'].flatMap((mark) => open.filter((g) => marks.get(g.id) === mark))
    return { marks, order, remaining }
  }, [budgetActive, groceryBudget, boughtTotal, groceryItems, reasonOf, totalOf, costOf])

  const setOneTime = useCallback((g, on, options) => changeCardOneTime(g, on, { ...options, updateItem }), [updateItem])

  return {
    ...grocery,
    updateCategory: changeCardCategory,
    setOneTime,
    items,
    onTheWay,
    openOrderOf,
    pantryItems,
    pantryByName,
    pantryFor,
    reasonOf,
    totalOf,
    costOf,
    sortItems,
    groceryItems,
    durableItems,
    listTotal,
    boughtTotal,
    durablesBought,
    payerTotals,
    unpricedCount,
    unknownTotalCount,
    groceryBudget,
    saveGroceryBudget,
    budgetActive,
    overBudget,
    budgetPlan,
    cartItems,
    cartTotal: boughtTotal,
    checkOff: toggleCart,
  }
}
