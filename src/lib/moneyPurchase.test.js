import { describe, expect, it, vi } from 'vitest'

vi.mock('./supabaseClient', () => ({ supabase: {} }))
const {
  addsToHome,
  budgetOf,
  closesEntry,
  defaultBudget,
  emptyRow,
  homeItemFor,
  homeNote,
  listEntryFor,
  listEntryNote,
  moneyPurchasePayload,
  pricedLines,
  purchaseTotal,
  rowLine,
  rowProblem,
  savesAsPlainExpense,
  similarAsk,
} = await import('./moneyPurchase')

const row = (patch) => ({ ...emptyRow(1), ...patch })
const pantry = [
  { id: 'milk', name: 'Milk', unit: 'btl', current_stock: 1, min_stock: 2 },
  { id: 'rice', name: 'Rice', unit: 'gr', current_stock: 500 },
  { id: 'cream', name: 'Sun cream', unit: 'pcs', current_stock: 0, one_time: true },
  { id: 'chips', name: 'Chips', unit: 'pack', is_group: true, current_stock: 0 },
  { id: 'lays', name: 'Lays', unit: 'pack', current_stock: 2, group_id: 'chips' },
  { id: 'tuc', name: 'Tuc', unit: 'pack', current_stock: 0, group_id: 'chips' },
]
const ctx = {
  expenseCategories: [
    { id: 'groceries', name: 'Groceries', parent_id: null },
    { id: 'home', name: 'Home & Appliances', parent_id: null },
    { id: 'pets', name: 'Pets', parent_id: null },
  ],
  inventoryCategories: [{ id: 'dairy', name: 'Dairy' }, { id: 'pet', name: 'Pet' }, { id: 'appliances', name: 'Home & Appliances' }],
  mapRows: [{ id: 'pet', expense_category_id: 'pets' }],
}

describe('Add to HOME', () => {
  // Plan 9S, K274 (was: on by default with a HOME category).
  it('is on by default only for a name that is in HOME, off for a new one also with a HOME category; a choice by hand wins', () => {
    const c = { ...ctx, pantryItems: pantry }
    expect(addsToHome(row({ name: 'Milk', categoryId: 'dairy' }), c)).toBe(true)
    expect(addsToHome(row({ name: 'Milk', categoryId: '' }), c)).toBe(true)
    expect(addsToHome(row({ name: 'Brie', categoryId: 'dairy' }), c)).toBe(false)
    expect(addsToHome(row({ name: '', categoryId: 'dairy' }), c)).toBe(false)
    expect(addsToHome(row({ name: 'Milk', categoryId: 'dairy', addToHome: false }), c)).toBe(false)
    expect(addsToHome(row({ name: 'Brie', categoryId: '', addToHome: true }), c)).toBe(true)
  })

  it('is always off for Home & Appliances (no stock), whatever is chosen', () => {
    expect(addsToHome(row({ categoryId: 'appliances' }))).toBe(false)
    expect(addsToHome(row({ categoryId: 'appliances', addToHome: true }))).toBe(false)
    expect(homeNote(rowLine(row({ name: 'Laptop', priceText: '900', categoryId: 'appliances' }), pantry, ctx))).toBe('Durable item (Home & Appliances) — expense only, never in HOME stock.')
  })
})

describe('round 9F: the durable lock', () => {
  // `shoes` is a durable MONEY category only by its id (Shopping main).
  const SHOPPING = '654a80a3-2e6f-4ada-b214-0486d91d869c'
  const WORK = '6faa75ea-ece5-40c9-9e44-75785f59568e'
  const c = {
    ...ctx,
    expenseCategories: [...ctx.expenseCategories, { id: SHOPPING, name: 'Shopping', parent_id: null }, { id: 'shoes', name: 'Footwear', parent_id: SHOPPING }, { id: WORK, name: 'Work', parent_id: null }],
    inventoryCategories: [...ctx.inventoryCategories, { id: 'appliances:footwear', name: 'Footwear', parent_id: 'appliances' }],
  }

  it('locks by the HOME category or by the budget category; changing the durable one to a consumable releases it', () => {
    const sandals = row({ name: 'Sandali', priceText: '20', categoryId: 'appliances', subcategoryId: 'appliances:footwear' })
    expect(rowLine(sandals, pantry, c)).toMatchObject({ home: false, lock: { source: 'home', name: 'Footwear' } })
    const byBudget = row({ name: 'Sandali', priceText: '20', categoryId: 'dairy', budgetId: 'shoes', budgetTouched: true })
    expect(rowLine(byBudget, pantry, c)).toMatchObject({ home: false, lock: { source: 'money', name: 'Footwear' } })
    expect(homeNote(rowLine(byBudget, pantry, c))).toBe('Durable item (Footwear) — expense only, never in HOME stock.')
    // Both consumable: unlocked, and Add to HOME is back to its default (off for
    // a new name, K274) or to the choice made by hand.
    expect(rowLine({ ...byBudget, budgetId: 'groceries' }, pantry, c)).toMatchObject({ home: false, lock: null })
    expect(rowLine({ ...byBudget, budgetId: 'groceries', addToHome: true }, pantry, c)).toMatchObject({ home: true, lock: null })
    expect(rowLine({ ...sandals, categoryId: 'dairy', subcategoryId: '', addToHome: true }, pantry, c)).toMatchObject({ home: true, lock: null })
    // An auto-filled durable budget locks too, while Add to HOME is off.
    expect(rowLine(row({ name: 'Zara', priceText: '30', autoBudgetId: 'shoes' }), pantry, c).lock).toEqual({ source: 'money', kind: 'durable', name: 'Footwear' })
  })

  it('a locked row is never 1× and adds nothing to HOME, whatever was ticked before', () => {
    const line = rowLine(row({ name: 'Sandali', priceText: '20', categoryId: 'appliances', subcategoryId: 'appliances:footwear', addToHome: true, oneTime: true }), pantry, c)
    const payload = moneyPurchasePayload({ id: 't', date: 'd', paidBy: 'irene', lines: [line, line], budgetFor: () => 'shoes' })
    expect(payload.items[0]).toMatchObject({ durable: true })
    expect(payload.items[0]).not.toHaveProperty('one_time')
    expect(payload.items[0]).not.toHaveProperty('add')
  })

  it('a purpose budget (Work) is filled in even with Add to HOME on, and does not lock; a pick by hand still wins', () => {
    const ink = row({ name: 'Work Printer Ink', priceText: '9', categoryId: 'dairy', autoBudgetId: WORK, addToHome: true })
    expect(budgetOf(ink, c)).toBe(WORK)
    expect(rowLine(ink, pantry, c)).toMatchObject({ home: true, lock: null })
    expect(budgetOf({ ...ink, budgetId: 'groceries', budgetTouched: true }, c)).toBe('groceries')
    // Not a purpose: with Add to HOME on the mapping decides, as before.
    expect(budgetOf(row({ name: 'Cat food', categoryId: 'pet', autoBudgetId: 'groceries', addToHome: true }), c)).toBe('pets')
  })
})

describe('which HOME item a row is', () => {
  it('matches an item by name (a finished 1× item too, a variant of a group row too), never a group row (K138)', () => {
    expect(homeItemFor(' milk ', pantry).id).toBe('milk')
    expect(homeItemFor('Sun cream', pantry).id).toBe('cream')
    expect(homeItemFor('tuc', pantry).id).toBe('tuc')
    expect(homeItemFor('chips', pantry)).toBeNull()
    expect(homeItemFor('Bread', pantry)).toBeNull()
  })

  it('an existing item: stock in its own unit; a finished 1× item comes back', () => {
    const milk = rowLine(row({ name: 'Milk', priceText: '2,40', quantityText: '2', unit: 'btl', categoryId: 'dairy' }), pantry)
    expect(milk).toMatchObject({ home: true, isNew: false, add: 2, total: 2.4, quantity: 2 })
    expect(milk.target.id).toBe('milk')
    const rice = rowLine(row({ name: 'Rice', priceText: '3', quantityText: '1', unit: 'kg', categoryId: 'pantry-staples' }), pantry)
    expect(rice.add).toBe(1000)
    const cream = rowLine(row({ name: 'Sun cream', priceText: '9', categoryId: 'personal-care' }), pantry)
    expect(cream.revives).toBe(true)
    expect(homeNote(cream)).toMatch(/comes back from Finished one-time items/)
  })

  it('says to check an expired item in HOME (no question here, unlike SHOP)', () => {
    const old = [{ id: 'yog', name: 'Yogurt', unit: 'pcs', current_stock: 2, expiry_date: '2020-01-01' }]
    expect(homeNote(rowLine(row({ name: 'Yogurt', priceText: '1', categoryId: 'dairy' }), old))).toBe('Adds to "Yogurt" in HOME (+1 pcs). Its stock in HOME has expired — check it there after saving.')
  })

  it('asks the pack size when the units do not convert', () => {
    const line = rowLine(row({ name: 'Rice', priceText: '3', quantityText: '2', unit: 'pack', categoryId: 'pantry-staples' }), pantry)
    expect(line).toMatchObject({ needsPackSize: true, add: null })
    expect(rowProblem(line)).toBe('Type how many gr are in 1 pack.')
    const answered = rowLine(row({ name: 'Rice', priceText: '3', quantityText: '2', unit: 'pack', categoryId: 'pantry-staples', packSizeText: '500', packUnit: 'pack' }), pantry)
    expect(answered).toMatchObject({ needsPackSize: false, add: 1000 })
  })

  it('no variant select any more (round 6D stage 5): a variant is a normal item; a group row\'s name makes a new item, never stock to the group row (K138)', () => {
    const tuc = rowLine(row({ name: 'Tuc', priceText: '1.99', unit: 'pack', categoryId: 'snacks' }), pantry)
    expect(tuc).toMatchObject({ isNew: false, add: 1 })
    expect(tuc.target.id).toBe('tuc')
    expect(tuc).not.toHaveProperty('variants')
    expect(tuc).not.toHaveProperty('needsVariant')
    expect(homeNote(tuc)).toBe('Adds to "Tuc" in HOME (+1 pack).')
    const chips = rowLine(row({ name: 'Chips', priceText: '1.99', unit: 'pack', categoryId: 'snacks', addToHome: true }), pantry)
    expect(chips).toMatchObject({ target: null, isNew: true })
    expect(rowProblem(chips)).toBe('')
    expect(homeNote(chips)).toBe('New in HOME (shown as New Item).')
    const payload = moneyPurchasePayload({ id: 't', date: '2026-10-20', paidBy: 'shared', lines: [tuc, chips], budgetFor: () => 'groceries' })
    expect(payload.items.map((i) => i.pantry_item_id)).toEqual(['tuc', null])
  })

  it('a new item: made in HOME with 1× and Min (Min 0 while 1× is on)', () => {
    const line = rowLine(row({ name: 'Balloons', priceText: '3', categoryId: 'misc', minText: '2', addToHome: true }), pantry)
    expect(line).toMatchObject({ isNew: true, add: 1, minStock: 2 })
    expect(rowLine(row({ name: 'Balloons', priceText: '3', categoryId: 'misc', minText: '2', oneTime: true, addToHome: true }), pantry).minStock).toBe(0)
    expect(rowProblem(rowLine(row({ name: 'Balloons', priceText: '3', addToHome: true }), pantry))).toBe('Pick a HOME item category, or turn Add to HOME off.')
  })
})

describe('the SHOP entry of a row', () => {
  const ordered = new Set(['g-ordered'])
  const milk = pantry[0]
  it('closes only an entry still "to buy", and only when stock really goes in', () => {
    const grocery = [{ id: 'g-cart', pantry_item_id: 'milk', in_cart: true, completed: false }, { id: 'g-buy', pantry_item_id: 'milk', in_cart: false, completed: false }]
    const entry = listEntryFor('Milk', milk, grocery, ordered)
    expect(entry).toMatchObject({ state: 'to-buy', entry: { id: 'g-buy' } })
    const on = rowLine(row({ name: 'Milk', priceText: '1', unit: 'btl', categoryId: 'dairy' }), pantry)
    const off = rowLine(row({ name: 'Milk', priceText: '1', unit: 'btl', categoryId: 'dairy', addToHome: false }), pantry)
    expect(closesEntry(on, entry)).toBe(true)
    expect(closesEntry(off, entry)).toBe(false)
    expect(listEntryNote(on, entry)).toBe('On your SHOP list — it will leave the list.')
    expect(listEntryNote(off, entry)).toMatch(/stays there \(Add to HOME is off\)/)
    const payload = moneyPurchasePayload({ id: 't', date: '2026-10-20', paidBy: 'irene', lines: [on, off], budgetFor: () => 'groceries', entryOf: () => entry })
    expect(payload.items[0].list_entry_id).toBe('g-buy')
    expect(payload.items[1]).not.toHaveProperty('list_entry_id')
  })

  it('never closes an entry in the cart or ordered online, and says so', () => {
    const line = rowLine(row({ name: 'Milk', priceText: '1', unit: 'btl', categoryId: 'dairy' }), pantry)
    const cart = listEntryFor('Milk', milk, [{ id: 'g-cart', pantry_item_id: 'milk', in_cart: true, completed: false }], ordered)
    const away = listEntryFor('Milk', milk, [{ id: 'g-ordered', pantry_item_id: 'milk', in_cart: false, completed: false }], ordered)
    expect([cart.state, away.state]).toEqual(['in-cart', 'ordered'])
    expect(closesEntry(line, cart) || closesEntry(line, away)).toBe(false)
    expect(listEntryNote(line, cart)).toBe("It's in the cart in SHOP — it stays there.")
    expect(listEntryNote(line, away)).toMatch(/ordered online/)
    const payload = moneyPurchasePayload({ id: 't', date: '2026-10-20', paidBy: 'irene', lines: [line], budgetFor: () => 'g', entryOf: () => cart })
    expect(payload.items[0]).not.toHaveProperty('list_entry_id')
  })

  it('finds an entry typed by hand with the same name for a new item; bought ones never count', () => {
    const grocery = [{ id: 'g-done', name: 'Balloons', pantry_item_id: null, completed: true }, { id: 'g-new', name: 'balloons ', pantry_item_id: null, in_cart: false, completed: false }]
    expect(listEntryFor('Balloons', null, grocery).entry.id).toBe('g-new')
    expect(listEntryFor('Kites', null, grocery)).toBeNull()
  })
})

describe('the budget category of a row', () => {
  it('follows the HOME category through the mapping, else Groceries; none without a HOME category', () => {
    expect(defaultBudget(row({ categoryId: 'pet' }), ctx)).toBe('pets')
    expect(defaultBudget(row({ categoryId: 'dairy' }), ctx)).toBe('groceries')
    expect(defaultBudget(row({ categoryId: 'appliances' }), ctx)).toBe('home')
    expect(defaultBudget(row({ categoryId: '' }), ctx)).toBe('')
  })
  it('a pick by hand wins', () => {
    expect(budgetOf(row({ categoryId: 'pet', budgetId: 'groceries', budgetTouched: true }), ctx)).toBe('groceries')
    expect(budgetOf(row({ categoryId: 'pet', budgetId: 'groceries' }), ctx)).toBe('pets')
  })
  it('round 6C2: a row not added to HOME shows the budget its name filled in (the first chip); a pick by hand still wins', () => {
    expect(budgetOf(row({ name: 'Ryanair', autoBudgetId: 'flights' }), ctx)).toBe('flights')
    expect(budgetOf(row({ name: 'Ryanair', autoBudgetId: 'flights', budgetId: 'other', budgetTouched: true }), ctx)).toBe('other')
    expect(budgetOf(row({ name: 'Cat food', categoryId: 'pet', addToHome: false, autoBudgetId: 'groceries' }), ctx)).toBe('groceries')
    expect(budgetOf(row({ name: '', autoBudgetId: '' }), ctx)).toBe('')
  })
  it('round 6C2: with Add to HOME on the mapping decides, as before', () => {
    expect(budgetOf(row({ name: 'Cat food', categoryId: 'pet', autoBudgetId: 'groceries', addToHome: true }), ctx)).toBe('pets')
  })
})

describe('the payload for confirm_shopping_trip', () => {
  it('one expense per row; Add to HOME off = expense only (durable); the typed price is the price for the quantity', () => {
    const lines = [
      rowLine(row({ name: 'Cat food', priceText: '20', categoryId: 'pet', addToHome: false }), pantry),
      rowLine(row({ name: 'Milk', priceText: '2,40', quantityText: '2', unit: 'btl', categoryId: 'dairy' }), pantry),
      rowLine(row({ name: 'Balloons', priceText: '3', categoryId: 'misc', oneTime: true, addToHome: true }), pantry),
    ]
    const payload = moneyPurchasePayload({ id: 'trip-1', date: '2026-10-14', at: 'now', shopId: 'conad', paidBy: 'irene', lines, budgetFor: (l) => budgetOf(l.row, ctx) })
    expect(payload).toMatchObject({ id: 'trip-1', source: 'money', trip_date: '2026-10-14', shop_id: 'conad', paid_by: 'irene', photo_ids: [] })
    expect(payload.items).toEqual([
      { name: 'Cat food', category_id: null, subcategory_id: null, quantity: 1, unit: 'pcs', price: 20, price_qty: 1, price_unit: 'pcs', line_total: 20, payer: 'irene', expense_category_id: 'pets', durable: true },
      { name: 'Milk', category_id: 'dairy', subcategory_id: null, quantity: 2, unit: 'btl', price: 2.4, price_qty: 2, price_unit: 'btl', line_total: 2.4, payer: 'irene', expense_category_id: 'groceries', durable: false, pantry_item_id: 'milk', add: 2 },
      { name: 'Balloons', category_id: 'misc', subcategory_id: null, quantity: 1, unit: 'pcs', price: 3, price_qty: 1, price_unit: 'pcs', line_total: 3, payer: 'irene', expense_category_id: 'groceries', durable: false, pantry_item_id: null, add: 1, one_time: true, min_stock: 0 },
    ])
    expect(purchaseTotal(lines)).toBe(25.4)
  })

  it('keeps a pack size given for an existing item', () => {
    const line = rowLine(row({ name: 'Rice', priceText: '3', quantityText: '2', unit: 'pack', categoryId: 'pantry-staples', packSizeText: '500', packUnit: 'pack' }), pantry)
    const [item] = moneyPurchasePayload({ id: 't', date: 'd', paidBy: 'shared', lines: [line], budgetFor: () => 'g' }).items
    expect(item).toMatchObject({ add: 1000, packaging_unit: 'pack', quantity_per_pack: 500 })
  })
})

describe('one row = one normal expense', () => {
  it('a single row that is only an expense is saved as a plain expense (no name needed, as before)', () => {
    const plain = [rowLine(row({ name: '', priceText: '13,60' }), pantry)]
    expect(savesAsPlainExpense(plain)).toBe(true)
    expect(rowProblem(plain[0], { plain: true })).toBe('')
    expect(savesAsPlainExpense([rowLine(row({ name: 'Milk', priceText: '1', categoryId: 'dairy' }), pantry)])).toBe(false)
    expect(savesAsPlainExpense([rowLine(row({ priceText: '1' }), pantry), rowLine(row({ priceText: '2' }), pantry)])).toBe(false)
  })

  it('refuses what can\'t be saved, with the reason', () => {
    expect(rowProblem(rowLine(row({ name: '', priceText: '2' }), pantry))).toBe('Type what you bought.')
    expect(rowProblem(rowLine(row({ name: 'Bread', priceText: '' }), pantry))).toBe('Enter the price.')
    expect(rowProblem(rowLine(row({ name: 'Bread', priceText: '0' }), pantry))).toBe('Enter a price above 0.')
    expect(rowProblem(rowLine(row({ name: 'Bread', priceText: '2a' }), pantry))).toBe('Fix the numbers in red.')
    expect(rowProblem(rowLine(row({ name: 'Bread', priceText: '2', quantityText: '0' }), pantry))).toBe('Enter a quantity above 0.')
    // Free, but into HOME: stock only.
    expect(rowProblem(rowLine(row({ name: 'Milk', priceText: '0', unit: 'btl', categoryId: 'dairy' }), pantry))).toBe('')
  })
})

describe('discounts in the purchase form', () => {
  const discounted = (patch, coupon = null, more = []) => pricedLines([rowLine(row(patch), pantry), ...more.map((p) => rowLine(row(p), pantry))], coupon)

  it('Sneakers €80 −30% → the expense is €56; the normal price €80 is what the item keeps', () => {
    const { lines, priced } = discounted({ name: 'Test sneakers', priceText: '80', discountKind: 'percent', discountText: '30', addToHome: false })
    expect(lines[0].paid).toBe(56)
    expect(purchaseTotal(lines)).toBe(56)
    const [item] = moneyPurchasePayload({ id: 't', date: 'd', paidBy: 'irene', lines, budgetFor: () => 'g', priced }).items
    expect(item).toMatchObject({ price: 80, price_qty: 1, line_total: 56, list_total: 80, item_discount_kind: 'percent', item_discount_value: 30 })
    expect(item.coupon_share).toBeUndefined()
  })

  it('Jacket €120 −€25 → €95', () => {
    const { lines } = discounted({ name: 'Jacket', priceText: '120', discountKind: 'amount', discountText: '25', addToHome: false })
    expect(lines[0].paid).toBe(95)
  })

  it('a discount larger than the price (or above 100%) is refused with the reason, and nothing can be saved', () => {
    const big = discounted({ name: 'Jacket', priceText: '20', discountKind: 'amount', discountText: '25', addToHome: false }).lines[0]
    expect(rowProblem(big)).toBe('The discount (€25) is bigger than the price (€20).')
    const over = discounted({ name: 'Jacket', priceText: '20', discountKind: 'percent', discountText: '120', addToHome: false }).lines[0]
    expect(rowProblem(over)).toBe("A discount can't be more than 100%.")
  })

  it('100% off with Add to HOME off pays nothing, so it is refused; with Add to HOME on it is stock only', () => {
    const off = discounted({ name: 'Gift', priceText: '10', discountKind: 'percent', discountText: '100', addToHome: false }).lines[0]
    expect(rowProblem(off)).toMatch(/Nothing is paid/)
    const on = discounted({ name: 'Milk', priceText: '10', unit: 'btl', categoryId: 'dairy', discountKind: 'percent', discountText: '100' }).lines[0]
    expect(rowProblem(on)).toBe('')
    expect(on.paid).toBe(0)
  })

  it('€200 = Groceries €120 + Groceries €60 + Pets €20, coupon −€50 → €90 + €45 + €15 = €150, sent as shares', () => {
    const { lines, priced } = discounted(
      { name: 'Pasta set', priceText: '120', categoryId: 'dairy' },
      { kind: 'amount', text: '50' },
      [
        { name: 'Cheese', priceText: '60', categoryId: 'dairy' },
        { name: 'Cat food', priceText: '20', categoryId: 'pet', addToHome: false },
      ]
    )
    expect(lines.map((l) => l.paid)).toEqual([90, 45, 15])
    expect(purchaseTotal(lines)).toBe(150)
    const payload = moneyPurchasePayload({ id: 't', date: 'd', paidBy: 'irene', lines, budgetFor: (l) => budgetOf(l.row, ctx), priced })
    expect(payload).toMatchObject({ coupon_kind: 'amount', coupon_value: 50, coupon_total: 50 })
    expect(payload.items.map((i) => [i.price, i.list_total, i.line_total, i.coupon_share])).toEqual([
      [120, 120, 90, 30],
      [60, 60, 45, 15],
      [20, 20, 15, 5],
    ])
  })

  it('item discounts first, then the coupon over what is left', () => {
    const { lines } = discounted(
      { name: 'Pasta set', priceText: '10', addToHome: false },
      { kind: 'amount', text: '5' },
      [{ name: 'Sun lotion', priceText: '12', discountKind: 'percent', discountText: '30', addToHome: false }, { name: 'Dinner', priceText: '20', addToHome: false }]
    )
    expect(lines.map((l) => l.paid)).toEqual([8.7, 7.31, 17.39])
    expect(purchaseTotal(lines)).toBe(33.4)
  })

  it('a coupon needs two items or more: with one row it is ignored (the row has its own discount)', () => {
    const { lines, priced } = discounted({ name: 'Jacket', priceText: '100', addToHome: false }, { kind: 'amount', text: '10' })
    expect(lines[0].paid).toBe(100)
    expect(priced.couponTotal).toBe(0)
  })

  it('a single expense with a discount is saved as a one-line purchase, so its history has a line; without one it stays plain', () => {
    const withDiscount = discounted({ name: 'Sneakers', priceText: '80', discountKind: 'percent', discountText: '30', addToHome: false }).lines
    expect(savesAsPlainExpense(withDiscount)).toBe(false)
    const plain = discounted({ name: 'Sneakers', priceText: '80', addToHome: false }).lines
    expect(savesAsPlainExpense(plain)).toBe(true)
  })

  it('the HOME item keeps the NORMAL price: Nutella €6.00 −50% records €3.00 but sends price 6', () => {
    const { lines, priced } = discounted({ name: 'Nutella', priceText: '6', categoryId: 'dairy', discountKind: 'percent', discountText: '50' })
    const [item] = moneyPurchasePayload({ id: 't', date: 'd', paidBy: 'irene', lines, budgetFor: () => 'g', priced }).items
    expect(item).toMatchObject({ price: 6, price_qty: 1, line_total: 3, list_total: 6 })
  })

  it('with a coupon too: Nutella recorded €4.50, price still 6', () => {
    const { lines, priced } = discounted(
      { name: 'Nutella', priceText: '6', categoryId: 'dairy', discountKind: 'percent', discountText: '50' },
      { kind: 'amount', text: '1,5' },
      [{ name: 'Bread', priceText: '3', categoryId: 'dairy' }]
    )
    // after the item discount: 3 + 3 = 6; coupon 1.50 → 0.75 each; Nutella pays 2.25
    expect(lines[0].paid).toBe(2.25)
    expect(moneyPurchasePayload({ id: 't', date: 'd', paidBy: 'irene', lines, budgetFor: () => 'g', priced }).items[0]).toMatchObject({ price: 6, line_total: 2.25, list_total: 6, coupon_share: 0.75 })
  })

  it('a purchase without any discount sends its normal price too, and no HOME category while Add to HOME is off (K274)', () => {
    const { lines, priced } = discounted({ name: 'Cat food', priceText: '20', categoryId: 'pet', addToHome: false })
    const [item] = moneyPurchasePayload({ id: 't', date: 'd', paidBy: 'irene', lines, budgetFor: () => 'pets', priced }).items
    expect(item).toEqual({ name: 'Cat food', category_id: null, subcategory_id: null, quantity: 1, unit: 'pcs', price: 20, price_qty: 1, price_unit: 'pcs', line_total: 20, list_total: 20, payer: 'irene', expense_category_id: 'pets', durable: true })
  })
})

describe('plan 9S, K274: "Add to HOME" until it is touched', () => {
  const home = [...pantry, { id: 'snack', name: 'Snack Box', unit: 'pcs', current_stock: 3, category_id: 'misc', names: [{ name: 'Corn Bites' }] }]
  const c = { ...ctx, expenseCategories: [...ctx.expenseCategories, { id: '654a80a3-2e6f-4ada-b214-0486d91d869c', name: 'Shopping', parent_id: null }] }
  const line = (patch, options) => rowLine(row({ priceText: '3', ...patch }), home, c, options)

  it('on for an item of HOME, another name of one, and a finished one-time item', () => {
    expect(line({ name: 'milk' }).home).toBe(true)
    expect(line({ name: 'corn bites' })).toMatchObject({ home: true, isNew: false, target: { id: 'snack' } })
    expect(line({ name: 'Sun cream' })).toMatchObject({ home: true, revives: true })
  })
  it('off for a new name, also with a suggested category; a choice by hand wins both ways', () => {
    expect(line({ name: 'Brie', categoryId: 'dairy', suggested: true })).toMatchObject({ home: false, isNew: false })
    expect(line({ name: 'Brie', categoryId: 'dairy', addToHome: true })).toMatchObject({ home: true, isNew: true })
    expect(line({ name: 'Milk', categoryId: 'dairy', addToHome: false }).home).toBe(false)
  })
  it('off: no HOME category is sent; the budget may still come from the hidden one, unless the name has its own', () => {
    const cat = row({ name: 'Cat food', priceText: '3', categoryId: 'pet', subcategoryId: 'pet:x' })
    const lines = [rowLine(cat, home, c)]
    const all = { ...c, pantryItems: home }
    const [item] = moneyPurchasePayload({ id: 't', date: 'd', paidBy: 'x', lines, budgetFor: (l) => budgetOf(l.row, all) }).items
    expect(item).toMatchObject({ category_id: null, subcategory_id: null, durable: true, expense_category_id: 'pets' })
    expect(budgetOf({ ...cat, autoBudgetId: 'groceries' }, all)).toBe('groceries')
    expect(budgetOf({ ...cat, autoBudgetId: 'groceries', addToHome: true }, all)).toBe('pets')
  })
  it('the locks stay, whatever was chosen', () => {
    for (const addToHome of [null, true]) {
      expect(line({ name: 'Milk', categoryId: 'appliances', addToHome })).toMatchObject({ home: false, lock: { source: 'home' } })
      expect(line({ name: 'Milk', categoryId: 'dairy', budgetId: '654a80a3-2e6f-4ada-b214-0486d91d869c', budgetTouched: true, addToHome })).toMatchObject({ home: false, lock: { source: 'money' } })
    }
  })
  it('a similar name: only a hint while untouched, a question when on, nothing when turned off or locked', () => {
    const ask = (patch) => similarAsk(line({ name: 'Sun creem', ...patch }), home)
    expect(ask({})).toMatchObject({ optional: true })
    expect(ask({}).similar[0].item.id).toBe('cream')
    expect(ask({ addToHome: true })).toMatchObject({ optional: false })
    expect(ask({ addToHome: false })).toBeNull()
    expect(ask({ categoryId: 'appliances' })).toBeNull()
    expect(ask({ similarAnswer: 'sun creem', addToHome: true })).toBeNull()
  })
  it('"It is another name of…" turns it on', () => {
    expect(line({ name: 'Popped Maize', attachedTo: 'snack' }, { namesReady: true })).toMatchObject({ home: true, attached: { id: 'snack' }, add: 1 })
  })
  it('a photo makes a single expense a purchase (K312); its row is made after the purchase, so no id is sent (9T, K320)', () => {
    const lines = [line({ name: 'Dinner' })]
    expect(savesAsPlainExpense(lines, 0)).toBe(true)
    expect(savesAsPlainExpense(lines, 1)).toBe(false)
    expect(moneyPurchasePayload({ id: 't', date: 'd', paidBy: 'x', lines, budgetFor: () => null }).photo_ids).toEqual([])
  })
})
