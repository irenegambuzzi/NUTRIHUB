// @vitest-environment jsdom
// Undo of "Delete expense only" (plan 9S): the expense comes back linked to
// its purchase line, or stays deleted when its purchase is gone. The real
// pages, hooks and stores over the real SQL (PGlite). Every name and price
// is made up; the payers come from ACCOUNT_OPTIONS.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, configure, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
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
const { deleteExpenses, useExpenses } = await import('../src/hooks/useExpenses')
const { deleteTripRecord, reopenTrip } = await import('../src/hooks/usePurchase')
const { dismissToast, getToasts, runToastAction } = await import('../src/lib/feedback')
const { localDateString } = await import('../src/lib/expensePeriods')
const { ACCOUNT_OPTIONS } = await import('../src/lib/payers')

const [P1] = ACCOUNT_OPTIONS.map((o) => o.value)
const TODAY = localDateString()
const LOST = { data: null, error: { message: 'Failed to fetch' } }
const STAYS = 'its purchase was reopened, undone or deleted meanwhile'

let db
let api
let answer = null // (call) => { data, error } | undefined, for a request that fails
const rows = async (sql, params) => (await db.query(sql, params)).rows
const one = async (sql, params) => (await rows(sql, params))[0]
const reload = async () => act(async () => void (await refreshStartedStores()))
const toastSaying = (text) => getToasts().find((t) => t.message.includes(text))
const press = (name, at = screen) => fireEvent.click(at.getByRole('button', { name }))
const tapToast = (text) => act(async () => void (await runToastAction(toastSaying(text).id)))
const undo = () => tapToast('Expense deleted')
const expenseOf = (name) => one('select * from expenses where description = $1', [name])
const remove = async (...names) => {
  const ids = (await Promise.all(names.map(expenseOf))).map((e) => e.id)
  await act(async () => void (await deleteExpenses(ids, 'Expense deleted')))
}
const reopen = (id, source) => act(async () => void (await reopenTrip(id, null, source)))
const all = async () => ({
  trips: await rows('select * from shopping_trips order by id'),
  lines: await rows('select * from shopping_trip_items order by id'),
  expenses: await rows('select * from expenses order by id'),
  cards: await rows('select id, expense_id, trip_id, completed from grocery_items order by id'),
  orders: await rows('select * from orders order by id'),
})
const money = async () => one('select count(*)::int as count, coalesce(sum(amount), 0)::float as total from expenses')

beforeAll(async () => {
  db = await householdDatabase()
  api = postgrest({ db: () => db, before: async (call) => answer?.(call) })
  const channel = () => {
    const ch = {}
    ch.on = () => ch
    ch.subscribe = () => ch
    return ch
  }
  Object.assign(supabase, { ...api, channel, removeChannel: () => {}, storage: fakeStorage() })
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
  for (const table of ['orders', 'grocery_items', 'shopping_trip_items', 'expenses', 'shopping_trips', 'stock_logs', 'pantry_items']) await rows(`delete from ${table}`)
  await rows(`delete from household_settings where key like 'confirm\\_draft:%'`)
  await reload()
  localStorage.clear()
})
afterAll(async () => {
  confirmDraft.stop()
  await db.close()
})

// A MONEY purchase as the app sends it.
async function moneyPurchase(...items) {
  const id = crypto.randomUUID()
  const line = ([name, price]) => ({ name, line_total: price, list_total: price, quantity: 1, unit: 'pcs', price, price_qty: 1, price_unit: 'pcs', payer: P1, category_id: null, expense_category_id: null, durable: true })
  const { error } = await api.rpc('confirm_shopping_trip', { payload: { id, trip_date: TODAY, confirmed_at: new Date().toISOString(), source: 'money', shop_id: null, paid_by: P1, photo_ids: [], items: items.map(line) } })
  expect(error).toBeNull()
  return id
}
const card = (name, price) =>
  rows(`insert into grocery_items (name, quantity, unit, price, price_qty, price_unit, category_id, payer, in_cart, cart_added_at) values ($1, 1, 'pcs', $2, 1, 'pcs', 'misc', $3, true, now())`, [name, price, P1])
// The cart confirmed on the real SHOP page. → the trip's id
async function buy() {
  localStorage.clear()
  render(
    <MemoryRouter>
      <GroceryPage />
      <Feedback />
    </MemoryRouter>
  )
  await reload()
  fireEvent.click(await screen.findByRole('button', { name: /^Confirm purchase \(/ }))
  await screen.findByText('Shopping day')
  await waitFor(() => expect(screen.queryByText('Reading what was typed for this purchase…')).toBeNull())
  press(/^Confirm purchase · /)
  await waitFor(() => expect(screen.queryByText('Shopping day')).toBeNull())
  await act(() => confirmDraft.flush())
  cleanup()
  return (await one('select id from shopping_trips')).id
}
const shopPurchase = async () => {
  await card('Test tea', 2)
  await card('Test rice', 3.5)
  return buy()
}
const single = (name, amount) => rows(`insert into expenses (amount, description, paid_by, expense_date) values ($1, $2, $3, $4)`, [amount, name, P1, TODAY])

describe('Undo of "Delete expense only": back in its purchase', () => {
  it('SHOP: everything as before; Reopen leaves no expense, Confirm again gives the same total and number', async () => {
    const id = await shopPurchase()
    const before = await all()
    const paid = await money()
    await remove('Test tea')
    expect((await one(`select expense_id from shopping_trip_items where name = 'Test tea'`)).expense_id).toBeNull()
    await undo()
    expect(await all()).toEqual(before)
    await reopen(id)
    expect(await money()).toEqual({ count: 0, total: 0 })
    await buy()
    expect(await money()).toEqual(paid)
    expect((await one('select total::float from shopping_trips')).total).toBe(5.5)
  })

  it('MONEY, from the page: "Undo purchase" leaves no expense', async () => {
    const id = await moneyPurchase(['Test bread', 2], ['Test soap', 3])
    const before = await all()
    render(
      <MemoryRouter>
        <ExpensesPage />
        <Feedback />
      </MemoryRouter>
    )
    await reload()
    fireEvent.click(await screen.findByRole('button', { name: /^Expenses \(/ }))
    await waitFor(() => expect(document.querySelector('[data-purchase]')).toBeTruthy())
    const row = () => within(document.querySelector('[data-purchase]'))
    fireEvent.click(document.querySelector('[data-purchase] button'))
    fireEvent.click(row().getAllByRole('button', { name: 'Delete expense' })[0])
    const dialog = within(await screen.findByRole('dialog'))
    fireEvent.click(dialog.getByText('Delete expense only'))
    press('Continue', dialog)
    await waitFor(() => expect(toastSaying('Expense deleted')).toBeTruthy())
    expect((await money()).count).toBe(1)
    await undo()
    expect(await all()).toEqual(before)
    await reopen(id, 'money')
    expect(await money()).toEqual({ count: 0, total: 0 })
  })

  it('"Incomplete" in Receipts comes with the delete and goes with Undo', async () => {
    await moneyPurchase(['Test bread', 2], ['Test soap', 3])
    render(<ReceiptsView />)
    await reload()
    await screen.findByText('Test bread')
    expect(screen.queryByText(/^Incomplete/)).toBeNull()
    await remove('Test bread')
    expect(screen.getByText(/^Incomplete/)).toBeTruthy()
    await undo()
    expect(screen.queryByText(/^Incomplete/)).toBeNull()
  })

  it('"Edit expense" after Undo corrects the purchase line and the total', async () => {
    await moneyPurchase(['Test bread', 2], ['Test soap', 3])
    await remove('Test bread')
    await undo()
    const e = await expenseOf('Test bread')
    const { result } = renderHook(() => useExpenses())
    await act(async () => void (await result.current.updateExpense(e.id, { categoryId: e.category_id, amount: 2.75, description: e.description, paidBy: e.paid_by, expenseDate: e.expense_date })))
    expect(await one(`select line_total::float, list_total::float from shopping_trip_items where name = 'Test bread'`)).toEqual({ line_total: 2.75, list_total: 2.75 })
    expect((await one('select total::float from shopping_trips')).total).toBe(5.75)
  })
})

describe('the purchase is gone before Undo is pressed', () => {
  it('SHOP, reopened: stays deleted and says so, without Retry; Confirm again counts it once', async () => {
    const id = await shopPurchase()
    const paid = await money()
    await remove('Test tea')
    await reopen(id)
    await undo()
    expect(await money()).toEqual({ count: 0, total: 0 })
    expect(toastSaying(STAYS).message).toContain('"Test tea" was not brought back')
    expect(toastSaying(STAYS).action).toBeNull()
    expect(toastSaying("Couldn't undo")).toBeUndefined()
    await buy()
    expect(await money()).toEqual(paid)
  })

  it('SHOP, reopened and confirmed again: still counted once', async () => {
    const id = await shopPurchase()
    const paid = await money()
    await remove('Test tea')
    await reopen(id)
    await buy()
    await undo()
    expect(await money()).toEqual(paid)
    expect(toastSaying(STAYS)).toBeTruthy()
  })

  it.each([
    ['"Undo purchase"', (id) => reopen(id, 'money'), 0],
    ['"Delete record"', async (id) => act(async () => void (await deleteTripRecord({ id }))), 1],
    ['another device', (id) => rows('select reopen_shopping_trip($1)', [id]), 0],
  ])('MONEY, %s: stays deleted, the others of the same Undo come back', async (_name, end, others) => {
    const id = await moneyPurchase(['Test bread', 2], ['Test soap', 3])
    await single('Test plain', 4)
    await remove('Test bread', 'Test plain')
    await end(id)
    await undo()
    expect(await expenseOf('Test bread')).toBeUndefined()
    expect(await expenseOf('Test plain')).toBeTruthy()
    expect((await money()).count).toBe(others + 1)
    expect(toastSaying(STAYS).action).toBeNull()
  })

  // The other device is just faster: between two requests of the Undo.
  it.each([
    ['before the expense is saved', (call) => call.table === 'expenses' && call.op === 'upsert'],
    ['before it is linked', (call) => call.table === 'shopping_trip_items' && call.op === 'update'],
  ])('undone while Undo runs, %s: nothing is left behind', async (_name, matches) => {
    const id = await moneyPurchase(['Test bread', 2], ['Test soap', 3])
    await single('Test plain', 4)
    await remove('Test bread', 'Test plain')
    answer = async (call) => {
      if (!matches(call)) return undefined
      answer = null
      await rows('select reopen_shopping_trip($1)', [id])
      return undefined
    }
    await undo()
    expect((await rows('select description from expenses')).map((e) => e.description)).toEqual(['Test plain'])
    expect(toastSaying(STAYS).action).toBeNull()
  })
})

describe('Undo that fails halfway', () => {
  const failLink = () => {
    answer = (call) => (call.table === 'shopping_trip_items' && call.op === 'update' ? LOST : undefined)
  }

  it('the link fails: the expense is not left without it, and Retry finishes', async () => {
    await moneyPurchase(['Test bread', 2], ['Test soap', 3])
    const before = await all()
    await remove('Test bread')
    failLink()
    await undo()
    expect(await expenseOf('Test bread')).toBeUndefined()
    answer = null
    await tapToast("Couldn't undo")
    expect(await all()).toEqual(before)
  })

  it('the connection goes altogether, then the purchase is undone elsewhere: Retry cleans up', async () => {
    const id = await moneyPurchase(['Test bread', 2], ['Test soap', 3])
    await remove('Test bread')
    let lost = false
    answer = (call) => {
      if (call.table === 'shopping_trip_items' && call.op === 'update') lost = true
      return lost ? LOST : undefined
    }
    await undo()
    expect(await expenseOf('Test bread')).toBeTruthy()
    answer = null
    await rows('select reopen_shopping_trip($1)', [id])
    await tapToast("Couldn't undo")
    expect(await money()).toEqual({ count: 0, total: 0 })
    expect(toastSaying(STAYS).action).toBeNull()
  })
})

describe('as before', () => {
  it('a single expense, and one of an order with its link', async () => {
    await single('Test plain', 4)
    await single('Test order', 6)
    const ordered = await expenseOf('Test order')
    const { error } = await api.from('orders').insert({ item_name: 'Test order', price: 6, order_date: TODAY, paid_by: P1, status: 'on_the_way', expense_id: ordered.id })
    expect(error).toBeNull()
    const before = await all()
    for (const name of ['Test plain', 'Test order']) {
      await remove(name)
      expect(await expenseOf(name)).toBeUndefined()
      await undo()
    }
    expect(await all()).toEqual(before)
  })

  it('a merged expense: back in the purchase, and single again after "Undo purchase"', async () => {
    const id = await moneyPurchase(['Test bread', 2])
    await single('Test merged', 4)
    const { error } = await api.rpc('merge_expenses_into_purchase', { payload: { trip_id: id, expense_ids: [(await expenseOf('Test merged')).id] } })
    expect(error).toBeNull()
    const before = await all()
    await remove('Test merged')
    await undo()
    expect(await all()).toEqual(before)
    await reopen(id, 'money')
    expect(await rows('select description, trip_id from expenses')).toEqual([{ description: 'Test merged', trip_id: null }])
  })
})

it('the four headings of MONEY let their buttons go to the next line', async () => {
  render(
    <MemoryRouter>
      <ExpensesPage />
    </MemoryRouter>
  )
  await reload()
  for (const name of ['Income', 'Transfers', 'Orders', 'Expenses']) {
    expect(screen.getByRole('heading', { name }).parentElement.classList.contains('flex-wrap')).toBe(true)
  }
})
