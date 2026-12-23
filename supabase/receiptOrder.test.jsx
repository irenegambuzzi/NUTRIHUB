// @vitest-environment jsdom
// Plan 9R (K305–K310, K316–K318): a long receipt typed in SHOP without a trip
// through HOME. The real SHOP page, hooks and stores of the app over the real
// SQL (PGlite), realtime played by hand. Every name and price is made up; the
// payers come from ACCOUNT_OPTIONS.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { householdDatabase } from './household.fixture'
import { postgrest } from './postgrest.fixture'

vi.mock('../src/lib/supabaseClient', () => ({ supabase: {} }))
vi.setConfig({ testTimeout: 90000, hookTimeout: 90000 })
configure({ asyncUtilTimeout: 10000 })
const { supabase } = await import('../src/lib/supabaseClient')
const { createTableStore, refreshStartedStores } = await import('../src/lib/tableStore')
const { confirmDraft } = await import('../src/lib/draftSync')
const { DRAFT_PREFIX, cardKey, likePrefix, tripKey } = await import('../src/lib/confirmDraft')
const { inCartOrder } = await import('../src/lib/grocery')
const { GroceryPage } = await import('../src/pages/GroceryPage')
const { Feedback } = await import('../src/components/ui/Feedback')
const { previewPastPurchases } = await import('../src/hooks/useBudgetMap')
const { reopenTrip } = await import('../src/hooks/usePurchase')
const { syncShoppingForItem } = await import('../src/lib/inventory')
const { dismissToast, getToasts, runToastAction } = await import('../src/lib/feedback')
const { OFFLINE_MESSAGE } = await import('../src/lib/db')
const { setOnlineForTest } = await import('../src/lib/connection')
const { flush: flushQueue, getQueue } = await import('../src/lib/offlineQueue')
const { DURABLE_MONEY_CATEGORY_IDS } = await import('../src/data/constants')
const { ACCOUNT_OPTIONS } = await import('../src/lib/payers')

const [P1, P2] = ACCOUNT_OPTIONS.map((o) => o.value)
const SEPARATE = 'Add as a separate line'

let db
let answer = null
const rows = async (sql, params) => (await db.query(sql, params)).rows
const one = async (sql, params) => (await rows(sql, params))[0]
const budgetNamed = async (name) => (await one('select id from expense_categories where name = $1', [name])).id

const channels = []
let lastSeq = 0
async function realtime() {
  await act(async () => {
    const found = await rows('select * from rt_log where seq > $1 order by seq', [lastSeq])
    if (found.length) lastSeq = Number(found.at(-1).seq)
    for (const r of found) for (const ch of channels) for (const h of ch.handlers) if (h.table === r.tbl) h.cb({ eventType: r.op, new: r.rec ?? {}, old: r.old ?? {} })
  })
}
const reload = async () => act(async () => void (await refreshStartedStores()))

// ── Made-up HOME items and SHOP cards ──
let minute = 0
const time = () => new Date(Date.UTC(2026, 10, 7, 9, ++minute)).toISOString()
async function homeItem(name, { names = [], ...extra } = {}) {
  const row = { name, unit: 'pcs', current_stock: 5, min_stock: 0, category_id: 'misc', names: JSON.stringify(names.map((n) => ({ name: n, packaging_unit: null, quantity_per_pack: null, price: null, price_qty: null, price_unit: null, from_item_id: null, origin: null, added_at: '2026-10-01T10:00:00Z', added_by_trip: null, pack_by_trip: null }))), ...extra }
  const keys = Object.keys(row)
  return one(`insert into pantry_items (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')}) returning *`, Object.values(row))
}
async function card(name, { item = null, inCart = true, ...extra } = {}) {
  const at = time()
  const row = { name, quantity: 1, unit: 'pcs', price: 2, price_qty: 1, price_unit: 'pcs', category_id: 'misc', payer: P1, pantry_item_id: item, in_cart: inCart, cart_added_at: inCart ? at : null, created_at: at, ...extra }
  const keys = Object.keys(row)
  return one(`insert into grocery_items (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')}) returning *`, Object.values(row))
}
const cardRow = (id) => one('select * from grocery_items where id = $1', [id])
const itemRow = (id) => one('select * from pantry_items where id = $1', [id])
const open = () => rows('select * from grocery_items where not completed order by created_at, id')
const cartNames = async () => (await rows('select name from grocery_items where in_cart and not completed order by cart_added_at, created_at, id')).map((r) => r.name)
const memoryOf = (name) => one('select category_id, subcategory_id from category_memory where id = $1', [name.toLowerCase()])

// ── The page ──
async function shop() {
  const view = render(
    <MemoryRouter>
      <GroceryPage />
      <Feedback />
    </MemoryRouter>
  )
  await reload()
  return view
}
const button = (name, at = screen) => at.getByRole('button', { name })
const press = (name, at = screen) => fireEvent.click(button(name, at))
const type = (label, value, at = screen) => fireEvent.change(at.getByLabelText(label), { target: { value } })
const confirmButton = () => button(/^Confirm purchase · /)
async function openConfirm() {
  press(/^Confirm purchase \(/)
  await waitFor(() => expect(screen.queryByText('Reading what was typed for this purchase…')).toBeNull())
  await screen.findByText('Shopping day')
}
const closeConfirm = async () => {
  press('Back to the cart')
  await act(() => confirmDraft.flush())
  await realtime()
}
// One card on "Confirm purchase", and all of them in the order shown.
const shownCards = () => [...document.querySelectorAll('[data-card]')]
const cardBox = (id) => within(document.querySelector(`[data-card="${id}"]`))
const toastSaying = (text) => getToasts().find((t) => t.message.includes(text))
const undo = async (text) => {
  await waitFor(() => expect(toastSaying(text)?.action?.label).toBe('Undo'))
  await act(async () => void (await runToastAction(toastSaying(text).id)))
  await realtime()
}
async function setCategory(at, name, categoryId, subcategoryId = '') {
  press(new RegExp(`^(Change the category of|Choose a category for) ${name}`), at)
  const box = within(at.getByRole('group', { name: `Category of ${name}` }))
  type('Item category', categoryId, box)
  if (subcategoryId) type('Sub-category', subcategoryId, box)
  press('Save category', box)
}
async function confirm() {
  expect(confirmButton().disabled).toBe(false)
  fireEvent.click(confirmButton())
  await waitFor(() => expect(screen.queryByText('Shopping day')).toBeNull())
  await act(() => confirmDraft.flush())
  await realtime()
  await reload()
  return (await one('select id from shopping_trips order by created_at desc limit 1')).id
}
const purchase = async (tripId) => ({
  trip: await one('select trip_date::text, total::float, shop_id, coupon_kind, coupon_value::float from shopping_trips where id = $1', [tripId]),
  lines: await rows('select position, name, quantity::float, line_total::float, stock_added::float, pantry_item_id from shopping_trip_items where trip_id = $1 order by position', [tripId]),
  expenses: await rows('select description, amount::float, paid_by, category_id from expenses where trip_id = $1 order by description', [tripId]),
})
const allPast = async () => ({
  trips: await rows('select * from shopping_trips order by id'),
  lines: await rows('select * from shopping_trip_items order by id'),
  expenses: await rows('select * from expenses order by id'),
})

const openForm = () => press('Add to SHOP list')
async function saveToCart(name, { total, quantity, payer } = {}) {
  type('Item name', name)
  if (quantity) type('Quantity', quantity)
  if (total) type('Unit price (€)', total)
  if (payer) press(ACCOUNT_OPTIONS.find((o) => o.value === payer).label, within(screen.getByLabelText('Item name').closest('form')))
  press('Save to cart')
}
const formEmpty = () => waitFor(() => expect(screen.getByLabelText('Item name').value).toBe(''))

beforeAll(async () => {
  db = await householdDatabase()
  const api = postgrest({ db: () => db, before: async (call) => answer?.(call) })
  const channel = () => {
    const ch = { handlers: [] }
    ch.on = (_type, filter, cb) => (ch.handlers.push({ table: filter?.table, cb }), ch)
    ch.subscribe = () => (channels.push(ch), ch)
    return ch
  }
  Object.assign(supabase, { ...api, channel, storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: 'about:blank' }, error: null }) }) } })
}, 180000)
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  cleanup()
  answer = null
  setOnlineForTest(true)
  await confirmDraft.flush()
  getToasts().forEach((t) => dismissToast(t.id))
  vi.restoreAllMocks()
  await rows('delete from grocery_items where not completed')
  await rows(`delete from household_settings where key like 'confirm\\_draft:%'`)
  await realtime()
  await reload()
  localStorage.clear()
})
afterAll(async () => {
  confirmDraft.stop()
  await db.close()
})

describe('the category of a card (K305)', () => {
  it('on "Confirm purchase": HOME item, every open card, expense and snapshot; the past stays, and "Apply the mapping" has nothing to move', async () => {
    const before = await card('Older A1', { price: 1 })
    await shop()
    await openConfirm()
    await confirm()
    const past = await allPast()
    expect(past.expenses.length).toBeGreaterThan(0)
    expect((await cardRow(before.id)).completed).toBe(true)

    const item = await homeItem('Shampoo Shelf A1', { names: ['Mint Shampoo A1'] })
    // Two older cards with another category than the item, and one alike.
    const [a, b, c] = [await card('Mint Shampoo A1', { item: item.id, category_id: 'snacks' }), await card('Shampoo Shelf A1', { item: item.id, inCart: false, category_id: 'pet' }), await card('Mint shampoo A1', { category_id: 'misc' })]
    await reload()
    await openConfirm()
    // The item's category is the one shown.
    expect(cardBox(a.id).getByRole('button', { name: /^Change the category of/ }).textContent).toBe('Miscellaneous / Seasonal')
    type('Discount for Mint Shampoo A1', '50')
    await setCategory(cardBox(a.id), 'Mint Shampoo A1', 'toiletries')
    await waitFor(() => expect(toastSaying('is now in Toiletries')).toBeTruthy())
    await realtime()
    expect((await itemRow(item.id)).category_id).toBe('toiletries')
    for (const g of [a, b, c]) expect((await cardRow(g.id)).category_id).toBe('toiletries')
    await waitFor(async () => expect(await memoryOf('Mint Shampoo A1')).toMatchObject({ category_id: 'toiletries' }))
    expect(await memoryOf('Shampoo Shelf A1')).toMatchObject({ category_id: 'toiletries' })

    // Undo: each its own old one, and nothing remembered.
    await undo('is now in Toiletries')
    expect((await itemRow(item.id)).category_id).toBe('misc')
    expect(await Promise.all([a, b, c].map(async (g) => (await cardRow(g.id)).category_id))).toEqual(['snacks', 'pet', 'misc'])
    expect(await memoryOf('Mint Shampoo A1')).toBeUndefined()
    expect(await memoryOf('Shampoo Shelf A1')).toBeUndefined()

    await setCategory(cardBox(a.id), 'Mint Shampoo A1', 'toiletries')
    await waitFor(async () => expect((await itemRow(item.id)).category_id).toBe('toiletries'))
    await realtime()
    // An older card again, as another device could leave it.
    await rows(`update grocery_items set category_id = 'snacks' where id = $1`, [c.id])
    await realtime()
    // What was typed for the card is still there.
    expect(screen.getByLabelText('Discount for Mint Shampoo A1').value).toBe('50')
    const tripId = await confirm()
    const toiletries = await budgetNamed('Toiletries')
    expect((await purchase(tripId)).expenses.map((e) => e.category_id)).toEqual([toiletries, toiletries])
    expect((await rows(`select grocery_snapshot ->> 'category_id' as c from shopping_trip_items where trip_id = $1`, [tripId])).map((r) => r.c)).toEqual(['toiletries', 'toiletries'])
    const { changes } = await previewPastPurchases()
    const mine = new Set((await rows('select id from expenses where trip_id = $1', [tripId])).map((r) => r.id))
    expect(changes.filter((ch) => mine.has(ch.expense.id))).toEqual([])
    const now = await allPast()
    for (const table of ['trips', 'lines', 'expenses']) expect(now[table].filter((r) => past[table].some((p) => p.id === r.id))).toEqual(past[table])
  })

  it('the cards can\'t be saved: the HOME item is back as it was, and Retry does it all', async () => {
    const item = await homeItem('Floor Wax A5')
    const c = await card('Floor Wax A5', { item: item.id })
    await shop()
    await openConfirm()
    answer = (call) => (call.table === 'grocery_items' && call.op === 'update' ? { data: null, error: { message: 'refused' } } : undefined)
    await setCategory(cardBox(c.id), 'Floor Wax A5', 'cleaning')
    await waitFor(() => expect(getToasts().some((t) => t.action?.label === 'Retry')).toBe(true))
    expect([(await itemRow(item.id)).category_id, (await cardRow(c.id)).category_id]).toEqual(['misc', 'misc'])
    answer = null
    await act(async () => void (await runToastAction(getToasts().find((t) => t.action?.label === 'Retry').id)))
    expect([(await itemRow(item.id)).category_id, (await cardRow(c.id)).category_id]).toEqual(['cleaning', 'cleaning'])
  })

  it('without a HOME item: on the card, then on its new HOME item', async () => {
    const c = await card('Bubble Bath A2', { category_id: null })
    await shop()
    await openConfirm()
    await setCategory(cardBox(c.id), 'Bubble Bath A2', 'toiletries')
    await waitFor(async () => expect((await cardRow(c.id)).category_id).toBe('toiletries'))
    await realtime()
    await confirm()
    expect(await one(`select category_id from pantry_items where name = 'Bubble Bath A2'`)).toMatchObject({ category_id: 'toiletries' })
  })

  it('on the List view: a tap on the category never puts the card in the cart; an older card shows and is filtered by the HOME category', async () => {
    const item = await homeItem('Sponge A3', { category_id: 'cleaning' })
    const c = await card('Sponge A3', { item: item.id, inCart: false, category_id: 'snacks' })
    await shop()
    const category = await screen.findByRole('button', { name: 'Change the category of Sponge A3: Cleaning Supplies' })
    expect(screen.queryByRole('button', { name: 'Snacks' })).toBeNull()
    press('Cleaning Supplies')
    fireEvent.click(category)
    expect(screen.getByRole('group', { name: 'Category of Sponge A3' })).toBeTruthy()
    await realtime()
    expect((await cardRow(c.id)).in_cart).toBe(false)
    // In Shop mode the tile stays one big tap.
    press('Shop')
    expect(screen.queryByRole('button', { name: /Change the category/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /One-time purchase/ })).toBeNull()
  })

  it('a card with a HOME item never goes to Durables, nor to a category whose budget is a durable one; one without may, as an expense only', async () => {
    const item = await homeItem('Blender Cup A4', { current_stock: 0 })
    const [a, b] = [await card('Blender Cup A4', { item: item.id }), await card('Toaster A4')]
    // A budget category the app knows as durable, chosen for "Pet Supplies".
    await rows(`insert into expense_categories (id, name) values ($1, 'Durable Things A4')`, [DURABLE_MONEY_CATEGORY_IDS[0]])
    await rows(`insert into category_budget_map (id, expense_category_id) values ('pet', $1)`, [DURABLE_MONEY_CATEGORY_IDS[0]])
    await shop()
    await openConfirm()
    for (const category of ['appliances', 'pet']) {
      await setCategory(cardBox(a.id), 'Blender Cup A4', category)
      await waitFor(() => expect(toastSaying('never HOME stock. Nothing was changed.')).toBeTruthy())
      getToasts().forEach((t) => dismissToast(t.id))
      press('Cancel', cardBox(a.id))
    }
    expect([(await itemRow(item.id)).category_id, (await cardRow(a.id)).category_id]).toEqual(['misc', 'misc'])
    await setCategory(cardBox(b.id), 'Toaster A4', 'appliances', 'appliances:kitchen')
    await waitFor(() => expect(cardBox(b.id).getByText(/expense only/)).toBeTruthy())
    expect(cardBox(b.id).queryByRole('button', { name: /One-time purchase/ })).toBeNull()
    await rows(`delete from category_budget_map where id = 'pet'`)
    await rows('delete from expense_categories where id = $1', [DURABLE_MONEY_CATEGORY_IDS[0]])
    await realtime()
    await reload()
    await confirm()
    expect(await rows(`select id from pantry_items where name = 'Toaster A4'`)).toEqual([])
  })
})

describe('the 1× label of a card (K306)', () => {
  it('a new card on "Confirm purchase": on, Undo, on again → its new HOME item is 1×', async () => {
    const c = await card('Party Hat B1')
    await shop()
    await openConfirm()
    const label = () => cardBox(c.id).getByRole('button', { name: 'One-time purchase (1×): Party Hat B1' })
    fireEvent.click(label())
    await waitFor(async () => expect((await cardRow(c.id)).one_time).toBe(true))
    await undo('is a one-time purchase (1×) now')
    expect((await cardRow(c.id)).one_time).toBe(false)
    await waitFor(() => expect(label().getAttribute('aria-pressed')).toBe('false'))
    fireEvent.click(label())
    await waitFor(() => expect(label().getAttribute('aria-pressed')).toBe('true'))
    const tripId = await confirm()
    expect(await one(`select one_time from pantry_items where name = 'Party Hat B1'`)).toEqual({ one_time: true })
    expect(await one(`select grocery_snapshot ->> 'one_time' as o from shopping_trip_items where trip_id = $1`, [tripId])).toEqual({ o: 'true' })
  })

  it('a HOME item: its cards "to buy" leave the list, the ones in the cart stay; one toast, and Undo gives label and cards back', async () => {
    const item = await homeItem('Candle B2', { current_stock: 0, min_stock: 1 })
    const [inCart, hand, auto] = [await card('Candle B2', { item: item.id }), await card('Candle b2', { inCart: false, price: 7 }), await card('Candle B2', { item: item.id, inCart: false, auto_generated: true })]
    const before = await open()
    await shop()
    await openConfirm()
    fireEvent.click(cardBox(inCart.id).getByRole('button', { name: /^One-time purchase/ }))
    await waitFor(() => expect(toastSaying('2 cards taken off the SHOP list')).toBeTruthy())
    expect(getToasts()).toHaveLength(1)
    expect((await itemRow(item.id)).one_time).toBe(true)
    expect((await open()).map((g) => g.id)).toEqual([inCart.id])
    await undo('taken off the SHOP list')
    expect((await itemRow(item.id)).one_time).toBe(false)
    expect(await open()).toEqual(before)
    expect([hand, auto].every((g) => before.some((r) => r.id === g.id))).toBe(true)
  })

  it('tapped on a card "to buy" itself, also one found by another name: that card leaves too, after asking about all names', async () => {
    const item = await homeItem('Glow Sticks B3', { names: ['Neon Sticks B3'] })
    const c = await card('Neon Sticks B3', { inCart: false })
    await shop()
    fireEvent.click(await screen.findByRole('button', { name: 'One-time purchase (1×): Neon Sticks B3' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('It applies to all its names: Glow Sticks B3, Neon Sticks B3.')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make it 1×' }))
    await waitFor(() => expect(toastSaying('1 card taken off the SHOP list')).toBeTruthy())
    expect(await open()).toEqual([])
    await undo('taken off the SHOP list')
    expect((await open()).map((g) => g.id)).toEqual([c.id])
    expect((await itemRow(item.id)).one_time).toBe(false)
  })

  it('off again: the card the list adds for a Low item goes with Undo; a new card with more name lines asks first, from the List too', async () => {
    const item = await homeItem('Glue B4', { current_stock: 0, min_stock: 2, one_time: true })
    const [glue, set] = [await card('Glue B4', { item: item.id, inCart: false }), await card('Craft Set B4')]
    await rows('delete from grocery_items where id = $1', [glue.id])
    const inCart = await card('Glue B4', { item: item.id })
    await confirmDraft.putAll([[`${cardKey(set.id, 'n')}:l1:line`, { pos: 1, unit: 'pcs' }], [`${cardKey(set.id, 'n')}:l1:name`, 'Paper Set B4']])
    await confirmDraft.flush()
    await shop()
    fireEvent.click(await screen.findByRole('button', { name: 'One-time purchase (1×): Glue B4' }))
    await waitFor(() => expect(toastSaying('is not a one-time purchase any more')).toBeTruthy())
    await undo('is not a one-time purchase any more')
    expect((await itemRow(item.id)).one_time).toBe(true)
    expect((await open()).map((g) => g.id).sort()).toEqual([set.id, inCart.id].sort())

    fireEvent.click(screen.getByRole('button', { name: 'One-time purchase (1×): Craft Set B4' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('Craft Set B4, Paper Set B4')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await act(() => new Promise((r) => setTimeout(r, 50)))
    expect((await cardRow(set.id)).one_time).toBe(false)
  })
})

describe('lines of their own (K307, K308)', () => {
  it('5 cards with 5 other names of one item: Confirm → Reopen → Confirm again: stock, expenses, names, total and order the same', async () => {
    const names = ['Red C1', 'White C1', 'Rose C1', 'Sparkling C1', 'Sweet C1']
    const item = await homeItem('Wine Rack C1', { names, current_stock: 2, expiry_date: '2026-01-01' })
    for (const [i, name] of names.entries()) await card(name, { item: item.id, quantity: i + 1, price: i + 1, price_qty: i + 1 })
    await shop()
    await openConfirm()
    // Asked once for the item, not once per card.
    expect(screen.getAllByRole('radio', { name: 'Throw them away' })).toHaveLength(1)
    fireEvent.click(screen.getByRole('radio', { name: 'Keep them' }))
    const first = await confirm()
    const saved = await purchase(first)
    expect(saved.lines.map((l) => [l.name, l.quantity, l.pantry_item_id])).toEqual(names.map((n, i) => [n, i + 1, item.id]))
    expect(saved.expenses.map((e) => [e.description, e.amount]).sort()).toEqual(names.map((n, i) => [n, i + 1]).sort())
    expect(Number((await itemRow(item.id)).current_stock)).toBe(17)

    await act(async () => void (await reopenTrip(first)))
    await realtime()
    expect(Number((await itemRow(item.id)).current_stock)).toBe(2)
    expect(await cartNames()).toEqual(names)
    await openConfirm()
    fireEvent.click(screen.getByRole('radio', { name: 'Keep them' }))
    const second = await confirm()
    expect(await purchase(second)).toEqual(saved)
    expect(Number((await itemRow(item.id)).current_stock)).toBe(17)
  })

  it('two names of one item, and the name of its second or third card is never added twice', async () => {
    const item = await homeItem('Wine Shelf C2', { names: ['Red Wine C2', 'White Wine C2', 'Rose Wine C2'] })
    const red = await card('Red Wine C2', { item: item.id })
    await shop()
    openForm()
    for (const name of ['White Wine C2', 'Rose Wine C2']) {
      type('Item name', name)
      press('Save & add another')
      expect(screen.getByRole('group', { name: 'Already on your SHOP list' }).textContent).toMatch(/(Red|White) Wine C2/)
      press(SEPARATE)
      await formEmpty()
      await realtime()
    }
    const cards = await open()
    expect(cards.map((g) => [g.name, g.pantry_item_id])).toEqual([['Red Wine C2', item.id], ['White Wine C2', item.id], ['Rose Wine C2', item.id]])
    for (const name of ['White Wine C2', 'rose wine c2', 'Red Wine C2']) {
      type('Item name', name)
      press('Save & add another')
      expect(screen.getByRole('group', { name: 'Already on your SHOP list' }).textContent.toLowerCase()).toContain(name.toLowerCase())
      expect(screen.queryByRole('button', { name: SEPARATE })).toBeNull()
      press('OK')
    }
    expect(await open()).toHaveLength(3)
    // The automatic sync keeps cards typed by hand and those in the cart.
    await rows('update pantry_items set current_stock = 0, min_stock = 1 where id = $1', [item.id])
    await syncShoppingForItem(await itemRow(item.id))
    expect((await open()).map((g) => g.id)).toEqual(cards.map((g) => g.id))
    expect(cards.some((g) => g.id === red.id)).toBe(true)
  })

  it('a new word with "Use …", and "Radler" next to "Brand X Radler" without a HOME item', async () => {
    const item = await homeItem('Olive Mix C3')
    await card('Olive Mix C3', { item: item.id })
    await card('Brand X Radler C3')
    await shop()
    openForm()
    type('Item name', 'Olive Mix Deluxe C3')
    press('Save & add another')
    press(/^Use Olive Mix C3/)
    press(SEPARATE)
    await formEmpty()
    type('Item name', 'Radler C3')
    press('Save & add another')
    press(SEPARATE)
    await formEmpty()
    await waitFor(async () => expect((await itemRow(item.id)).names.map((n) => n.name)).toEqual(['Olive Mix Deluxe C3']))
    expect((await open()).map((g) => [g.name, g.pantry_item_id])).toEqual([['Olive Mix C3', item.id], ['Brand X Radler C3', null], ['Olive Mix Deluxe C3', item.id], ['Radler C3', null]])
  })

  it('"It\'s another name of…": the typed name, linked, remembered after saving; 1× items are not offered, and 1× goes off with a sentence', async () => {
    const item = await homeItem('Cheese Board C4', { category_id: 'dairy' })
    await homeItem('Cheese Knife C4', { one_time: true })
    await shop()
    openForm()
    type('Item name', 'Gouda C4')
    fireEvent.click(within(screen.getByLabelText('Item name').closest('form')).getByRole('checkbox'))
    const pickBoard = () => {
      press("It's another name of…")
      type('Search your items…', 'cheese')
      const box = within(screen.getByRole('group', { name: 'Which HOME item?' }))
      expect(box.queryByRole('button', { name: /Cheese Knife C4/ })).toBeNull()
      press(/^Cheese Board C4/, box)
    }
    pickBoard()
    expect(screen.getByText('1× is off now: "Cheese Board C4" is kept in stock in HOME.')).toBeTruthy()
    press('Not this item')
    expect(screen.queryByText(/^Another name of/)).toBeNull()
    pickBoard()
    press('Save to cart')
    await formEmpty()
    await waitFor(async () => expect((await itemRow(item.id)).names.map((n) => n.name)).toEqual(['Gouda C4']))
    expect(await open()).toMatchObject([{ name: 'Gouda C4', pantry_item_id: item.id, in_cart: true, category_id: 'dairy', one_time: false }])
  })
})

describe('"Save to cart" (K309)', () => {
  it('10 lines, one of them an older automatic card: the order typed, no card twice', async () => {
    const item = await homeItem('Tea Box D1', { names: ['Green Tea D1'], current_stock: 0, min_stock: 1 })
    const auto = await card('Tea Box D1', { item: item.id, inCart: false, auto_generated: true, payer: P2, price: 9 })
    const names = ['Apple', 'Bread', 'Carrot', 'Green Tea', 'Dates', 'Eggs', 'Flour', 'Grapes', 'Honey', 'Icing'].map((n) => `${n} D1`)
    await shop()
    openForm()
    for (const [i, name] of names.entries()) {
      await saveToCart(name, { quantity: '2', total: name.startsWith('Green') ? undefined : String(i + 1), payer: i === 0 ? P1 : undefined })
      // Similar names may ask: these are new.
      const createNew = screen.queryByRole('button', { name: /^Create new/ })
      if (createNew) {
        fireEvent.click(createNew)
        press('Save to cart')
      }
      await formEmpty()
    }
    expect(await cartNames()).toEqual(names)
    expect(await open()).toHaveLength(10)
    // The automatic card itself: the typed name and quantity, its own price
    // (none was typed), and the payer chosen in the form.
    expect(await cardRow(auto.id)).toMatchObject({ name: 'Green Tea D1', in_cart: true, quantity: 2, price: 9, payer: P1 })
    expect(getToasts().filter((t) => t.message.includes('is in the cart'))).toHaveLength(1)
  })

  it('a card "to buy" typed by hand under another name asks; the answer goes into the cart; its own name takes it, without what the draft would write over', async () => {
    const item = await homeItem('Rice Bag D2', { names: ['Basmati D2'] })
    const hand = await card('Rice Bag D2', { item: item.id, inCart: false, payer: P2 })
    await confirmDraft.putAll([['name', 'Old name'], ['typed', true], ['quantityText', '1,2,3'], ['discount', { kind: 'percent', text: '5' }]].map(([f, v]) => [cardKey(hand.id, f), v]))
    await confirmDraft.flush()
    await shop()
    openForm()
    await saveToCart('Basmati D2', { total: '3' })
    press(SEPARATE)
    await formEmpty()
    await saveToCart('Rice Bag D2', { total: '4', quantity: '2' })
    await formEmpty()
    expect(await cartNames()).toEqual(['Basmati D2', 'Rice Bag D2'])
    expect(await cardRow(hand.id)).toMatchObject({ quantity: 2, price: 4, payer: P2 })
    await waitFor(async () => expect((await rows('select key from household_settings where key like $1', [likePrefix(DRAFT_PREFIX)])).map((r) => r.key)).toEqual([cardKey(hand.id, 'discount')]))
  })

  it('another device was first: nothing changes, it says so, and the form keeps what was typed; offline: the usual message', async () => {
    const c = await card('Salt D3', { inCart: false })
    await shop()
    openForm()
    await rows('update grocery_items set in_cart = true, price = 5 where id = $1', [c.id])
    await saveToCart('Salt D3', { total: '1' })
    await waitFor(() => expect(toastSaying('changed on another device')).toBeTruthy())
    expect(screen.getByLabelText('Item name').value).toBe('Salt D3')
    expect(await cardRow(c.id)).toMatchObject({ price: 5 })
    setOnlineForTest(false)
    await saveToCart('Pepper D3')
    await waitFor(() => expect(toastSaying(OFFLINE_MESSAGE)).toBeTruthy())
    expect(await open()).toHaveLength(1)
  })
})

describe('the order of the cart (K310, K318)', () => {
  const setNumber = async (id, text) => {
    fireEvent.click(cardBox(id).getByRole('button', { name: /^Number \d+ in the cart/ }))
    const input = cardBox(id).getByLabelText(/^New number for/)
    fireEvent.change(input, { target: { value: text } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await act(() => new Promise((r) => setTimeout(r, 0)))
  }
  const shownOrder = () => shownCards().map((el) => el.dataset.card)

  it('12 → 5: every device the same order; right after a Reopen too; and the day, store and coupon typed are still there', async () => {
    // Another device: its own live list.
    const second = createTableStore({ name: 'second-device', table: 'grocery_items', query: (q) => q.order('created_at') })
    second.subscribe(() => {})
    await second.refresh()
    const seenThere = () => inCartOrder(second.getSnapshot().rows.filter((g) => !g.completed)).map((g) => g.id)
    const store = (await one(`insert into shops (name) values ('Corner E1') returning id`)).id
    const cards = []
    for (let i = 1; i <= 13; i++) cards.push((await card(`Item ${i} E1`)).id)
    await shop()
    await openConfirm()
    const expected = [...cards]
    expected.splice(4, 0, expected.splice(11, 1)[0])
    type('Discount for Item 12 E1', '10')
    await setNumber(cards[11], '5')
    await waitFor(() => expect(shownOrder()).toEqual(expected))
    await waitFor(async () => expect(await cartNames()).toEqual(expected.map((id) => `Item ${cards.indexOf(id) + 1} E1`)))
    await realtime()
    expect(seenThere()).toEqual(expected)
    expect(screen.getByLabelText('Discount for Item 12 E1').value).toBe('10')
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled()

    const first = await confirm()
    expect((await purchase(first)).lines.map((l) => l.name)).toEqual(expected.map((id) => `Item ${cards.indexOf(id) + 1} E1`))
    await act(async () => void (await reopenTrip(first)))
    await realtime()
    // 1 ms apart now: moving one spaces the whole cart again.
    await openConfirm()
    type('Shopping day', '05/11/2026')
    type('Bought at', store)
    type('Purchase discount', '3')
    await act(() => confirmDraft.flush())
    const again = [...expected]
    again.splice(4, 0, again.splice(11, 1)[0])
    await setNumber(expected[11], '5')
    await waitFor(async () => expect(await cartNames()).toEqual(again.map((id) => `Item ${cards.indexOf(id) + 1} E1`)))
    await realtime()
    expect(seenThere()).toEqual(again)
    await closeConfirm()
    await openConfirm()
    expect(shownOrder()).toEqual(again)
    expect([screen.getByLabelText('Shopping day').value, screen.getByLabelText('Bought at').value, screen.getByLabelText('Purchase discount').value]).toEqual(['05/11/2026', store, '3'])
    expect(await rows('select key from household_settings where key = any($1)', [['date', 'shop', 'coupon'].map(tripKey)])).toHaveLength(3)
    expect(screen.getByLabelText('Discount for Item 12 E1').value).toBe('10')
  })

  it('too big = the bottom; empty, 0 or a word = no change; the number counts hidden cards; what can\'t be saved goes back, with Retry', async () => {
    const [a, b, c] = [await card('Ant E2'), await card('Bee E2'), await card('Cow E2')]
    await shop()
    await openConfirm()
    for (const text of ['', '0', 'x']) await setNumber(a.id, text)
    expect(shownOrder()).toEqual([a.id, b.id, c.id])
    type('Search this purchase…', 'cow')
    expect(cardBox(c.id).getByRole('button', { name: /^Number 3 in the cart/ })).toBeTruthy()
    type('Search this purchase…', '')
    await setNumber(a.id, '99')
    await waitFor(async () => expect(await cartNames()).toEqual(['Bee E2', 'Cow E2', 'Ant E2']))
    await realtime()

    answer = (call) => (call.table === 'grocery_items' && call.op === 'update' ? { data: null, error: { message: 'refused' } } : undefined)
    await setNumber(a.id, '1')
    await waitFor(() => expect(getToasts().some((t) => t.action?.label === 'Retry')).toBe(true))
    expect(shownOrder()).toEqual([b.id, c.id, a.id])
    answer = null
    await act(async () => void (await runToastAction(getToasts().find((t) => t.action?.label === 'Retry').id)))
    await realtime()
    expect(await cartNames()).toEqual(['Ant E2', 'Bee E2', 'Cow E2'])
    expect(shownOrder()).toEqual([a.id, b.id, c.id])

    setOnlineForTest(false)
    await setNumber(a.id, '3')
    await waitFor(() => expect(toastSaying(OFFLINE_MESSAGE)).toBeTruthy())
    expect(shownOrder()).toEqual([a.id, b.id, c.id])
  })

  it('out of the cart, then Undo: its old place and time, with its draft; without Undo it goes to the bottom', async () => {
    const [a, b, c] = [await card('Fig E3'), await card('Gum E3'), await card('Ham E3')]
    await shop()
    await openConfirm()
    type('Discount for Gum E3', '25')
    fireEvent.click(cardBox(b.id).getByRole('button', { name: 'Take Gum E3 out of the cart' }))
    await waitFor(async () => expect(await cartNames()).toEqual(['Fig E3', 'Ham E3']))
    await realtime()
    await undo('“Gum E3” taken out of the cart')
    expect(await cartNames()).toEqual(['Fig E3', 'Gum E3', 'Ham E3'])
    expect((await cardRow(b.id)).cart_added_at).toBe(b.cart_added_at)
    expect(screen.getByLabelText('Discount for Gum E3').value).toBe('25')
    expect(shownOrder()).toEqual([a.id, b.id, c.id])
    await closeConfirm()

    // From the List view, twice, without Undo.
    const tile = () => screen.getByText('Gum E3').closest('button')
    fireEvent.click(tile())
    await waitFor(async () => expect((await cardRow(b.id)).in_cart).toBe(false))
    await realtime()
    fireEvent.click(tile())
    await waitFor(async () => expect(await cartNames()).toEqual(['Fig E3', 'Ham E3', 'Gum E3']))
  })

  it('the same without signal: sent later with its old time; an automatic card the list deleted meanwhile comes back', async () => {
    const item = await homeItem('Milk Crate E4')
    const [a, b, c] = [await card('Ink E4'), await card('Milk Crate E4', { item: item.id, auto_generated: true }), await card('Jam E4')]
    await shop()
    await openConfirm()
    setOnlineForTest(false)
    fireEvent.click(cardBox(b.id).getByRole('button', { name: /out of the cart$/ }))
    await waitFor(() => expect(shownOrder()).toEqual([a.id, c.id]))
    await act(async () => void (await runToastAction(toastSaying('taken out of the cart').id)))
    expect(shownOrder()).toEqual([a.id, b.id, c.id])
    setOnlineForTest(true)
    await act(async () => void (await flushQueue()))
    await waitFor(() => expect(getQueue()).toHaveLength(0))
    expect((await cardRow(b.id)).cart_added_at).toBe(b.cart_added_at)
    await reload()

    fireEvent.click(cardBox(b.id).getByRole('button', { name: /out of the cart$/ }))
    await waitFor(async () => expect((await cardRow(b.id)).in_cart).toBe(false))
    await syncShoppingForItem(await itemRow(item.id))
    expect(await cardRow(b.id)).toBeUndefined()
    await realtime()
    await undo('taken out of the cart')
    expect(await cardRow(b.id)).toEqual(b)
    expect(shownOrder()).toEqual([a.id, b.id, c.id])
  })
})

describe('"Confirm purchase": prices and the draft line (K316, K317)', () => {
  it('names what has no price, goes to it also when the search hides it, and never locks; free by a discount is no such line', async () => {
    const [plain, free, zero] = [await card('Lamp Oil F1'), await card('Free Gift F1', { price: 3 }), await card('Nuts F1', { price: 0 })]
    const later = await card('Not Now F1', { price: 0 })
    await shop()
    await openConfirm()
    fireEvent.click(cardBox(later.id).getByRole('checkbox'))
    type('Discount for Free Gift F1', '100')
    const warning = () => screen.queryByRole('group', { name: 'Items without a price' })
    expect(warning().textContent).toContain('1 item has no price')
    expect(within(warning()).getAllByRole('button').map((b) => b.textContent)).toEqual(['Nuts F1'])
    // A name line without a price counts too.
    fireEvent.click(cardBox(plain.id).getByRole('button', { name: 'Add another name' }))
    type('Name of line 2 of Lamp Oil F1', 'Wick F1')
    expect(warning().textContent).toContain('2 items have no price')
    expect(confirmButton().disabled).toBe(false)

    type('Search this purchase…', 'free')
    expect(document.querySelector(`[data-card="${zero.id}"]`).hidden).toBe(true)
    fireEvent.click(within(warning()).getByRole('button', { name: 'Nuts F1' }))
    expect(document.querySelector(`[data-card="${zero.id}"]`).hidden).toBe(false)
    expect(document.querySelector(`[data-card="${plain.id}"]`).hidden).toBe(true)
    expect(document.activeElement).toBe(screen.getByLabelText('Total for Nuts F1'))
    fireEvent.click(within(warning()).getByRole('button', { name: 'Wick F1' }))
    expect(document.activeElement).toBe(screen.getByLabelText('Total for line 2 of Lamp Oil F1'))
    type('Total for line 2 of Lamp Oil F1', '1')
    type('Total for Nuts F1', '2')
    expect(warning()).toBeNull()
    expect(free.id).toBeTruthy()
  })

  it('"Draft saved on all devices" is right above "Shopping day", green when saved and amber when not', async () => {
    await card('Mop F2')
    await shop()
    await openConfirm()
    const status = () => screen.getByText(/^(Draft saved on all devices|Saving…|Not saved yet)/)
    await waitFor(() => expect(status().textContent).toBe('Draft saved on all devices'))
    expect(status().className).toContain('emerald')
    const day = screen.getByText('Shopping day')
    expect(status().compareDocumentPosition(day) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(status().closest('.overflow-y-auto').contains(day)).toBe(true)
    setOnlineForTest(false)
    type('Discount for Mop F2', '5')
    await waitFor(() => expect(status().textContent).toBe('Not saved yet — offline'))
    expect(status().className).toContain('amber')
    expect(button('Clear draft')).toBeTruthy()
  })
})
