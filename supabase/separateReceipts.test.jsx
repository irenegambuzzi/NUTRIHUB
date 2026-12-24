// @vitest-environment jsdom
// Plan 9T: receipt photos of MONEY apart from SHOP (K319–K324) and the items
// of a purchase in the order of the receipt (K325). The real pages, hooks and
// stores over the real SQL (PGlite) and a Storage in memory. (What happens
// when a request gets lost: purchasePhotos.test.js.) Every name, price and
// photo is made up; the payers come from ACCOUNT_OPTIONS.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { householdDatabase } from './household.fixture'
import { postgrest } from './postgrest.fixture'
import { fakeStorage } from './storage.fixture'

vi.mock('../src/lib/supabaseClient', () => ({ supabase: {} }))
vi.mock('../src/components/expenses/MoneyCharts', () => ({ MoneyCharts: () => null }))
vi.setConfig({ testTimeout: 90000, hookTimeout: 90000 })
configure({ asyncUtilTimeout: 10000 })
const { supabase } = await import('../src/lib/supabaseClient')
const { refreshStartedStores } = await import('../src/lib/tableStore')
const { confirmDraft } = await import('../src/lib/draftSync')
const { GroceryPage } = await import('../src/pages/GroceryPage')
const { ExpensesPage } = await import('../src/pages/ExpensesPage')
const { ReceiptsView } = await import('../src/components/grocery/ReceiptsView')
const { Feedback } = await import('../src/components/ui/Feedback')
const { dismissToast, getToasts, runToastAction } = await import('../src/lib/feedback')
const { localDateString } = await import('../src/lib/expensePeriods')
const { ACCOUNT_OPTIONS } = await import('../src/lib/payers')

const [P1] = ACCOUNT_OPTIONS.map((o) => o.value)
const TODAY = localDateString()

let db
let api
let answer = null // (call) => { data, error } | undefined, for a request that fails
const storage = fakeStorage()
const rows = async (sql, params) => (await db.query(sql, params)).rows
const one = async (sql, params) => (await rows(sql, params))[0]
const reload = async () => act(async () => void (await refreshStartedStores()))
const button = (name, at = screen) => at.getByRole('button', { name })
const press = (name, at = screen) => fireEvent.click(button(name, at))
const type = (label, value, at = screen) => fireEvent.change(at.getByLabelText(label), { target: { value } })
const toastSaying = (text) => getToasts().find((t) => t.message.includes(text))
const tapToast = async (text) => {
  await waitFor(() => expect(toastSaying(text)?.action).toBeTruthy())
  await act(async () => void (await runToastAction(toastSaying(text).id)))
}
const photos = () => rows('select trip_id, receipt_date, path from receipt_photos order by path')
const paid = async () => one('select count(*)::int as n, coalesce(sum(amount), 0)::float as total from expenses')

beforeAll(async () => {
  db = await householdDatabase()
  api = postgrest({ db: () => db, before: async (call) => answer?.(call) })
  const ch = { on: () => ch, subscribe: () => ch }
  Object.assign(supabase, { ...api, channel: () => ch, removeChannel: () => {}, storage })
}, 180000)
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  cleanup()
  answer = null
  await confirmDraft.flush()
  getToasts().forEach((t) => dismissToast(t.id))
  vi.restoreAllMocks()
  for (const table of ['receipt_photos', 'orders', 'grocery_items', 'shopping_trip_items', 'expenses', 'shopping_trips', 'stock_logs', 'pantry_items']) await rows(`delete from ${table}`)
  await rows(`delete from household_settings where key like 'confirm\\_draft:%'`)
  storage.files.clear()
  await reload()
  localStorage.clear()
})
afterAll(async () => {
  confirmDraft.stop()
  await db.close()
})

const categoryNamed = async (name) => (await one('select id from expense_categories where name = $1 and parent_id is null', [name])).id
const photoOn = async (tripId, date, name) => {
  const path = `${date}/${name}.jpg`
  storage.files.set(path, { size: 1000000, created_at: new Date().toISOString() })
  await rows('insert into receipt_photos (receipt_date, trip_id, path) values ($1, $2, $3)', [date, tripId, path])
}
// `items`: [name, price, expense category id]
async function purchase(source, date, ...items) {
  const id = crypto.randomUUID()
  const lines = []
  for (const [name, price, category = null] of items) {
    const line = { name, line_total: price, list_total: price, quantity: 1, unit: 'pcs', price, price_qty: 1, price_unit: 'pcs', payer: P1, category_id: null, expense_category_id: category, durable: true }
    if (source === 'shop') line.grocery_item_id = (await one(`insert into grocery_items (name, quantity, unit, price, price_qty, price_unit, category_id, payer, in_cart, cart_added_at) values ($1, 1, 'pcs', $2, 1, 'pcs', 'misc', $3, true, now()) returning id`, [name, price, P1])).id
    lines.push(line)
  }
  const { error } = await api.rpc('confirm_shopping_trip', { payload: { id, trip_date: date, confirmed_at: new Date().toISOString(), source, shop_id: null, paid_by: P1, photo_ids: [], items: lines } })
  expect(error).toBeNull()
  return id
}
const single = async (name, amount, extra = {}) => (await api.from('expenses').insert([{ amount, description: name, paid_by: P1, expense_date: TODAY, ...extra }]).select()).data[0]
const merge = async (payload) => expect((await api.rpc('merge_expenses_into_purchase', { payload })).error).toBeNull()

const show = async (page) => {
  render(
    <MemoryRouter>
      {page}
      <Feedback />
    </MemoryRouter>
  )
  await reload()
}
const purchaseRow = () => document.querySelector('[data-purchase]')
async function openPurchase() {
  fireEvent.click(await screen.findByRole('button', { name: /^Expenses \(/ }))
  await waitFor(() => expect(purchaseRow()).toBeTruthy())
  fireEvent.click(purchaseRow().querySelector('button'))
}
const cardOf = (text) => screen.getByText(text).closest('.rounded-3xl')

describe('SHOP → Receipts shows only SHOP (K319)', () => {
  it('SHOP purchases with what is merged into them, and photos without a purchase on their day; nothing of MONEY', async () => {
    const groceries = await categoryNamed('Groceries')
    const shop = await purchase('shop', '2026-11-05', ['Test tea', 2])
    await photoOn(shop, '2026-11-05', 'shop')
    const into = await single('Test extra', 1.5, { expense_date: '2026-11-05' })
    await merge({ trip_id: shop, expense_ids: [into.id] })
    const typed = await purchase('money', '2026-11-06', ['Test lamp', 30])
    await photoOn(typed, '2026-11-06', 'money')
    const [a, b] = [await single('Test one', 4, { expense_date: '2026-11-04' }), await single('Test two', 6, { expense_date: '2026-11-04' })]
    const merged = crypto.randomUUID()
    await merge({ id: merged, expense_ids: [a.id, b.id], shop_id: null })
    await photoOn(merged, '2026-11-04', 'merged')
    await single('Test groceries', 9, { category_id: groceries, expense_date: '2026-11-03' })
    await photoOn(null, '2026-11-02', 'alone')

    await show(<ReceiptsView />)
    await screen.findByText('Test tea')
    expect(screen.getByText('Test extra')).toBeTruthy()
    for (const name of ['Test lamp', 'Test one', 'Test two', 'Test groceries']) expect(screen.queryByText(name)).toBeNull()
    expect(screen.getAllByLabelText('Open the receipt photo')).toHaveLength(2)
    const day = cardOf('A receipt photo without a purchase.')
    expect(day.textContent).toContain('2 Nov 2026')
    expect(day.textContent).not.toContain('€')
    expect(within(day).queryByRole('button', { name: /Delete|Reopen|Check prices/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Undo purchase|Split/ })).toBeNull()
    expect(button('Reopen purchase')).toBeTruthy()
    expect(button('Delete record')).toBeTruthy()
    expect(button(/Check prices/)).toBeTruthy()
  })

  it('only MONEY purchases: the empty text', async () => {
    await purchase('money', TODAY, ['Test lamp', 30])
    await show(<ReceiptsView />)
    expect(await screen.findByText(/^No receipts yet — purchases you confirm in SHOP/)).toBeTruthy()
  })
})

describe('MONEY says what happens to the photos (K320)', () => {
  const askDelete = async () => {
    await openPurchase()
    fireEvent.click(within(purchaseRow()).getAllByRole('button', { name: 'Delete expense' })[0])
    return screen.findByRole('dialog')
  }

  it('"Delete expense only": counted for the last expense, not before; never "in Receipts"', async () => {
    const id = await purchase('money', TODAY, ['Test bread', 2])
    await photoOn(id, TODAY, 'a')
    await photoOn(id, TODAY, 'b')
    await show(<ExpensesPage />)
    const dialog = await askDelete()
    expect(dialog.textContent).toContain('It is the last expense of this purchase. Its 2 receipt photos are deleted too.')
    expect(dialog.textContent).toContain('takes back the stock it added to HOME. Its 2 receipt photos are deleted too.')
    expect(dialog.textContent).not.toContain('Receipts')
    fireEvent.click(within(dialog).getByText('Delete expense only'))
    press('Continue', within(dialog))
    await waitFor(async () => expect(await photos()).toEqual([]))
    await tapToast('Expense deleted · 2 receipt photos deleted')
    expect((await photos()).map((p) => p.trip_id)).toEqual([id, id])
    expect(await paid()).toEqual({ n: 1, total: 2 })
  })

  it('two expenses: deleting one leaves the photos, and says nothing of them there', async () => {
    const id = await purchase('money', TODAY, ['Test bread', 2], ['Test soap', 3])
    await photoOn(id, TODAY, 'a')
    await show(<ExpensesPage />)
    const dialog = await askDelete()
    expect(dialog.textContent).toContain('The expense is deleted; the rest of the purchase stays.')
    expect(dialog.textContent.match(/photo/g)).toHaveLength(1)
  })

  it('a SHOP purchase: as before', async () => {
    const id = await purchase('shop', TODAY, ['Test tea', 2])
    await photoOn(id, TODAY, 'a')
    await show(<ExpensesPage />)
    const dialog = await askDelete()
    expect(dialog.textContent).toContain('The purchase stays, marked incomplete in Receipts.')
    expect(dialog.textContent).not.toContain('photo')
  })

  it('Split of a merged purchase, and its Undo, from its row', async () => {
    const [a, b] = [await single('Test one', 4), await single('Test two', 6)]
    const id = crypto.randomUUID()
    await merge({ id, expense_ids: [a.id, b.id], shop_id: null })
    await photoOn(id, TODAY, 'a')
    await show(<ExpensesPage />)
    await openPurchase()
    press('Split', within(purchaseRow()))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('No expense is deleted. Its 1 receipt photo is deleted too.')
    press('Split', within(dialog))
    await waitFor(async () => expect(await photos()).toEqual([]))
    await tapToast('1 receipt photo deleted with the purchase')
    expect((await photos()).map((p) => p.trip_id)).toEqual([id])
    expect(await paid()).toEqual({ n: 2, total: 10 })
  })
})

const picture = () => new File(['made-up picture'], 'receipt.jpg', { type: 'image/jpeg' })
const upload = (at) => fireEvent.change(at.querySelector('input[type="file"]:not([capture])'), { target: { files: [picture()] } })

describe('a photo of an "Add an expense" that is not saved (K320)', () => {
  const form = () => screen.getByText('Add an expense').closest('.p-4')
  it('is nowhere in SHOP: not in Receipts, not in "Confirm purchase"', async () => {
    await rows(`insert into grocery_items (name, quantity, unit, price, price_qty, price_unit, category_id, payer, in_cart, cart_added_at) values ('Test tea', 1, 'pcs', 2, 1, 'pcs', 'misc', $1, true, now())`, [P1])
    await show(<ExpensesPage />)
    await waitFor(() => button('Add expense'))
    press('Add expense')
    type('Paid by', P1, within(form()))
    type('Name', 'Test dinner')
    type('Price', '10')
    upload(form())
    await waitFor(() => expect(within(form()).getByLabelText('Remove this receipt photo')).toBeTruthy())
    // Open, then failed: no row either way.
    expect(await photos()).toEqual([])
    answer = (call) => (call.rpc === 'confirm_shopping_trip' ? { data: null, error: { message: 'Failed to fetch' } } : undefined)
    press(/^Save purchase · /, within(form()))
    await waitFor(() => expect(toastSaying("Couldn't save")).toBeTruthy())
    expect(await photos()).toEqual([])
    answer = null
    await show(<ReceiptsView />)
    expect(await screen.findByText(/^No receipts yet/)).toBeTruthy()
    press('Cancel', within(form()))
    await waitFor(() => expect(storage.files.size).toBe(0))
    cleanup()
    localStorage.clear()
    await show(<GroceryPage />)
    fireEvent.click(await screen.findByRole('button', { name: /^Confirm purchase \(/ }))
    await screen.findByText('Shopping day')
    expect(screen.queryByLabelText('Open the receipt photo')).toBeNull()
    expect(await photos()).toEqual([])
  })

  it('saved after all, then Cancel: the purchase keeps its photo', async () => {
    await show(<ExpensesPage />)
    await waitFor(() => button('Add expense'))
    press('Add expense')
    type('Paid by', P1, within(form()))
    type('Name', 'Test dinner')
    type('Price', '10')
    upload(form())
    await waitFor(() => expect(within(form()).getByLabelText('Remove this receipt photo')).toBeTruthy())
    answer = async (call) => {
      if (call.rpc !== 'confirm_shopping_trip') return undefined
      answer = null
      await api.rpc(call.rpc, call.args)
      return { data: null, error: { message: 'Failed to fetch' } }
    }
    press(/^Save purchase · /, within(form()))
    await waitFor(() => expect(toastSaying("Couldn't save")).toBeTruthy())
    press('Cancel', within(form()))
    await waitFor(() => expect(toastSaying('That expense was saved after all — its 1 receipt photo is on it.')).toBeTruthy())
    const trip = await one('select id from shopping_trips')
    expect((await photos()).map((p) => p.trip_id)).toEqual([trip.id])
    expect(storage.files.size).toBe(1)
  })
})

describe('"Delete old photos…" of one part only (K321)', () => {
  const panel = () => within(screen.getByRole('group', { name: 'Delete old photos' }))
  let trips
  beforeEach(async () => {
    trips = { shop: await purchase('shop', '2026-05-01', ['Test tea', 2]), money: await purchase('money', '2026-05-01', ['Test lamp', 30]) }
    await photoOn(trips.shop, '2026-05-01', 'shop')
    await photoOn(null, '2026-05-02', 'alone')
    await photoOn(trips.money, '2026-05-01', 'money')
  })
  const run = async (count) => {
    press('Delete old photos…')
    await waitFor(() => expect(panel().queryByText('Counting the photos…')).toBeNull())
    expect(panel().getByText('SHOP and MONEY together: 3 photos · 3.0 MB (one shared storage limit)')).toBeTruthy()
    type('Delete photos dated before', '01/09/2026', panel())
    press(`Delete ${count} photo${count === 1 ? '' : 's'}`, panel())
    const dialog = await screen.findByRole('dialog')
    press('Delete photos', within(dialog))
    await waitFor(() => expect(panel().getByText(`${count} photo${count === 1 ? '' : 's'} deleted.`)).toBeTruthy())
    return dialog.textContent
  }

  it('SHOP: its own and those without a purchase; MONEY keeps its own', async () => {
    await show(<ReceiptsView />)
    expect(await run(2)).toContain('Delete 2 old SHOP photos?')
    expect((await photos()).map((p) => p.trip_id)).toEqual([trips.money])
    expect([...storage.files.keys()]).toEqual(['2026-05-01/money.jpg'])
  })

  it('MONEY: only its own', async () => {
    await show(<ExpensesPage />)
    expect(await run(1)).toContain('Delete 1 old MONEY photo?')
    expect((await photos()).map((p) => p.path)).toEqual(['2026-05-01/shop.jpg', '2026-05-02/alone.jpg'])
    expect([...storage.files.keys()].sort()).toEqual(['2026-05-01/shop.jpg', '2026-05-02/alone.jpg'])
  })
})

it('photos of a SHOP purchase stay on its row in MONEY, and can be added there (K322)', async () => {
  const id = await purchase('shop', TODAY, ['Test tea', 2])
  await photoOn(id, TODAY, 'a')
  await show(<ExpensesPage />)
  await openPurchase()
  const box = () => within(purchaseRow()).getByRole('group', { name: 'Receipt photos' })
  upload(box())
  await waitFor(() => expect(within(box()).getAllByLabelText('Open the receipt photo')).toHaveLength(2))
  expect((await photos()).map((p) => p.trip_id)).toEqual([id, id])
})

describe('"Edit expense" with "Receipt (optional)" (K323)', () => {
  const editor = () => screen.getByText('Edit expense').closest('.overflow-y-auto')
  const openEditor = async (name) => {
    fireEvent.click(await screen.findByRole('button', { name: /^Expenses \(/ }))
    press(/^Sort by category/)
    press('Uncategorized', within(screen.getByRole('region', { name: 'Sort by category' })))
    const row = screen.getByText(name).closest('.justify-between')
    fireEvent.click(within(row).getByRole('button', { name: 'Edit expense' }))
  }

  it('a photo on a single expense: one purchase, the same expense, the same total; then "Change purchase" and "Undo purchase" work', async () => {
    const expense = await single('Test dinner', 13.6)
    await show(<ExpensesPage />)
    await openEditor('Test dinner')
    upload(within(editor()).getByRole('group', { name: 'Receipt (optional)' }))
    await waitFor(() => expect(within(editor()).getByLabelText('Remove this receipt photo')).toBeTruthy())
    expect(await photos()).toEqual([])
    press('Save', within(editor()))
    await waitFor(() => expect(screen.queryByText('Edit expense')).toBeNull())
    const trip = await one('select * from shopping_trips')
    expect(await rows('select * from expenses')).toEqual([{ ...expense, trip_id: trip.id }])
    expect(trip).toMatchObject({ source: 'money', total: 13.6 })
    expect((await photos()).map((p) => p.trip_id)).toEqual([trip.id])
    expect(await rows('select id from pantry_items')).toEqual([])
    cleanup()

    await show(<ExpensesPage />)
    await openPurchase()
    press(/^Change purchase/, within(purchaseRow()))
    expect(purchaseRow().textContent).toContain('Paid by')
    press('Undo purchase', within(purchaseRow()))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('Its 1 receipt photo is deleted too.')
    press('Undo purchase', within(dialog))
    await waitFor(async () => expect(await paid()).toEqual({ n: 0, total: 0 }))
    await waitFor(async () => expect(await photos()).toEqual([]))
  })

  it('closed without Save: nothing changed, the file goes; Save without a photo: still a single expense', async () => {
    const expense = await single('Test dinner', 13.6)
    await show(<ExpensesPage />)
    await openEditor('Test dinner')
    upload(within(editor()).getByRole('group', { name: 'Receipt (optional)' }))
    await waitFor(() => expect(within(editor()).getByLabelText('Remove this receipt photo')).toBeTruthy())
    press('Close', within(editor()))
    await waitFor(() => expect(storage.files.size).toBe(0))
    expect(await rows('select * from expenses')).toEqual([expense])
    fireEvent.click(within(screen.getByText('Test dinner').closest('.justify-between')).getByRole('button', { name: 'Edit expense' }))
    press('Save', within(editor()))
    await waitFor(() => expect(screen.queryByText('Edit expense')).toBeNull())
    expect(await rows('select * from expenses')).toEqual([expense])
    expect(await rows('select id from shopping_trips')).toEqual([])
  })

  it('an expense of an order, or of a purchase, has no such block', async () => {
    const ordered = await single('Test order', 6)
    await api.from('orders').insert({ item_name: 'Test order', price: 6, order_date: TODAY, paid_by: P1, status: 'on_the_way', expense_id: ordered.id })
    await purchase('money', TODAY, ['Test bread', 2])
    await show(<ExpensesPage />)
    await openEditor('Test bread')
    expect(screen.queryByRole('group', { name: 'Receipt (optional)' })).toBeNull()
    press('Close', within(editor()))
    fireEvent.click(within(screen.getAllByText('Test order').at(-1).closest('.justify-between')).getByRole('button', { name: 'Edit expense' }))
    expect(screen.queryByRole('group', { name: 'Receipt (optional)' })).toBeNull()
  })
})

describe('the items of a purchase as on the receipt (K325)', () => {
  const NAMES = Array.from({ length: 24 }, (_, i) => `Thing ${String((i * 7) % 24).padStart(2, '0')}`)
  const shown = (at) => [...at.querySelectorAll('p')].map((p) => p.textContent).filter((t) => /^(Thing|Added)/.test(t))

  it('inside each category, in the list and in "Sort by"; merged ones last; also after Edit and Undo', async () => {
    const [groceries, bills] = [await categoryNamed('Groceries'), (await one(`select id from expense_categories where parent_id is null and name <> 'Groceries' order by name limit 1`)).id]
    const id = await purchase('money', TODAY, ...NAMES.map((name, i) => [name, 1 + i, i % 3 ? groceries : bills]))
    const late = await single('Added later', 5, { category_id: groceries })
    await merge({ trip_id: id, expense_ids: [late.id] })
    const inGroceries = [...NAMES.filter((_, i) => i % 3), 'Added later']
    const inOther = NAMES.filter((_, i) => i % 3 === 0)
    const check = () => {
      const list = shown(purchaseRow())
      expect(list.filter((n) => inGroceries.includes(n))).toEqual(inGroceries)
      expect(list.filter((n) => inOther.includes(n))).toEqual(inOther)
    }
    await show(<ExpensesPage />)
    await openPurchase()
    await waitFor(check)

    // Edited: the same place.
    const row = (name) => [...purchaseRow().querySelectorAll('p')].find((p) => p.textContent === name).closest('.justify-between')
    fireEvent.click(within(row(NAMES[4])).getByRole('button', { name: 'Edit expense' }))
    const editor = screen.getByText('Edit expense').closest('.overflow-y-auto')
    type('Amount (€)', '99', within(editor))
    press('Save', within(editor))
    await waitFor(() => expect(screen.queryByText('Edit expense')).toBeNull())
    check()

    // Deleted and brought back: the same place.
    fireEvent.click(within(row(NAMES[5])).getByRole('button', { name: 'Delete expense' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByText('Delete expense only'))
    press('Continue', within(dialog))
    await waitFor(() => expect(shown(purchaseRow())).not.toContain(NAMES[5]))
    await tapToast('Expense deleted')
    await waitFor(check)

    press(/^Sort by category/)
    const region = screen.getByRole('region', { name: 'Sort by category' })
    press('Groceries', within(region))
    fireEvent.click(await screen.findByRole('button', { name: /^Purchase · .* · \d+ items/ }))
    const opened = button(/^Purchase · .* · \d+ items/).parentElement
    expect(shown(opened).filter((n) => n.startsWith('Thing') || n === 'Added later').filter((n) => inGroceries.includes(n))).toEqual(inGroceries)
  })
})
