// @vitest-environment jsdom
// Plan 9U: the account of a purchase after it is saved ("Change purchase ▾"
// on a purchase and on an order group), and in SHOP "Confirm purchase" with
// its draft and "Reopen purchase". The real screens, hooks and stores over
// the real SQL (PGlite). Every name, price and balance is made up.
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
const { moneyAccountStore } = await import('../src/lib/stores')
const { confirmDraft } = await import('../src/lib/draftSync')
const { ExpensesPage } = await import('../src/pages/ExpensesPage')
const { ConfirmPurchase } = await import('../src/components/grocery/ConfirmPurchase')
const { useGroceryList } = await import('../src/hooks/useGroceryList')
const { reopenTrip } = await import('../src/hooks/usePurchase')
const { setReceiptLineAmount } = await import('../src/hooks/useExpenses')
const { Feedback } = await import('../src/components/ui/Feedback')
const { dismissToast, getToasts, runToastAction } = await import('../src/lib/feedback')
const { setOnlineForTest } = await import('../src/lib/connection')
const { localDateString } = await import('../src/lib/expensePeriods')

const TODAY = localDateString()
const dayBefore = (n) => {
  const d = new Date()
  d.setDate(d.getDate() - n)
  return localDateString(d)
}
const typed = (iso) => iso.split('-').reverse().join('/')

let db
const calls = []
const rows = async (sql, params) => (await db.query(sql, params)).rows
const one = async (sql, params) => (await rows(sql, params))[0]
const reload = async () => act(async () => void (await refreshStartedStores()))
const button = (name, at = screen) => at.getByRole('button', { name })
const press = (name, at = screen) => fireEvent.click(button(name, at))
const type = (label, value, at = screen) => fireEvent.change(at.getByLabelText(label), { target: { value } })
const chosen = (label, at = screen) => at.getByLabelText(label, { selector: 'select' }).selectedOptions[0].textContent
const pick = (label, name, at = screen) => {
  const select = at.getByLabelText(label, { selector: 'select' })
  fireEvent.change(select, { target: { value: [...select.options].find((o) => o.textContent === name).value } })
}
const toastSaying = (text) => getToasts().find((t) => t.message.includes(text))
const undo = async (text) => {
  await waitFor(() => expect(toastSaying(text)?.action?.label).toBe('Undo'))
  await act(async () => void (await runToastAction(toastSaying(text).id)))
}

const ACCOUNTS = [
  ['Bank A', 'irene', 'bank', true, 700],
  ['Cash A', 'irene', 'cash', false, 20],
  ['Bank B', 'akbar', 'bank', true, 100],
  ['Joint bank', 'joint', 'bank', true, 0],
  ['Vouchers', 'joint', 'voucher', false, 80],
]
let ids = {}
async function openAccounts(start = TODAY) {
  for (const [name, owner, kind, main, amount] of ACCOUNTS) {
    ids[name] = (await one('insert into money_accounts (name, owner_code, kind, is_main, opening_date, opening_amount) values ($1, $2, $3, $4, $5, $6) returning id', [name, owner, kind, main, start, amount])).id
  }
}
const nameOf = (id) => Object.keys(ids).find((n) => ids[n] === id) ?? null
const saved = async () =>
  (await rows('select description, amount::float, paid_by, account_id, account_parts, expense_date::text as day from expenses order by description')).map((e) => ({
    what: e.description,
    payer: e.paid_by,
    from: e.account_parts ? Object.fromEntries(e.account_parts.map((p) => [nameOf(p.account_id), Number(p.amount)])) : nameOf(e.account_id),
    day: e.day,
  }))
const froms = async () => (await saved()).map((e) => [e.payer, e.from])
const balance = async (name) => Number((await one('select account_balance($1) as b', [ids[name]])).b)

beforeAll(async () => {
  db = await householdDatabase()
  const channel = () => {
    const ch = {}
    ch.on = () => ch
    ch.subscribe = () => ch
    return ch
  }
  Object.assign(supabase, {
    ...postgrest({ db: () => db, before: async (call) => void (call.rpc && calls.push(call)) }),
    channel,
    removeChannel: () => {},
    storage: fakeStorage({ before: async () => undefined }),
  })
  moneyAccountStore.subscribe(() => {})
}, 180000)
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  cleanup()
  calls.length = 0
  setOnlineForTest(true)
  await confirmDraft.clear([])
  getToasts().forEach((t) => dismissToast(t.id))
  vi.restoreAllMocks()
  for (const table of ['orders', 'order_groups', 'receipt_photos', 'grocery_items', 'shopping_trip_items', 'expenses', 'shopping_trips', 'stock_logs', 'pantry_items', 'money_accounts where not is_main', 'money_accounts']) await rows(`delete from ${table}`)
  await rows(`delete from household_settings where key like 'confirm\\_draft:%'`)
  ids = {}
  await reload()
  localStorage.clear()
})
afterAll(async () => {
  confirmDraft.stop()
  await db.close()
})

// A purchase of three lines (their order on the receipt: 40, 20, 9.72).
async function purchase({ day = TODAY, payer = 'joint', payers = [payer, payer, payer] } = {}) {
  const trip = (await one(`insert into shopping_trips (id, trip_date, source, paid_by) values (gen_random_uuid(), $1, 'money', $2) returning id`, [day, payers[0]])).id
  for (const [i, [what, amount]] of [['Test bread', 40], ['Test milk', 20], ['Test soap', 9.72]].entries()) {
    const { id } = await one('insert into expenses (description, amount, paid_by, expense_date, trip_id) values ($1, $2, $3, $4, $5) returning id', [what, amount, payers[i], day, trip])
    await rows('insert into shopping_trip_items (trip_id, position, name, grocery_snapshot, line_total, expense_id) values ($1, $2, $3, $4, $5, $6)', [trip, i, what, '{}', amount, id])
  }
  return trip
}
async function openChange(selector = '[data-purchase]') {
  render(
    <MemoryRouter>
      <ExpensesPage />
      <Feedback />
    </MemoryRouter>
  )
  await reload()
  if (button(/^Expenses \(/).getAttribute('aria-expanded') !== 'true') press(/^Expenses \(/)
  await waitFor(() => expect(document.querySelector(selector)).toBeTruthy())
  fireEvent.click(document.querySelector(`${selector} > button`))
  press('Change purchase')
}
const again = () => press('Change purchase')
const panel = () => within(screen.getByRole('region', { name: 'Change purchase' }))
const choose = async (name) => {
  press(name, within(panel().getByRole('group', { name: 'What to change' })))
  // The purchase is read first, as the app's "was".
  await act(() => new Promise((r) => setTimeout(r, 60)))
}
const save = () => press('Save for the whole purchase', panel())
const saveDone = () => waitFor(() => expect(screen.queryByRole('region', { name: 'Change purchase' })).toBeNull())

describe('"Change purchase ▾" → From account', () => {
  it('one account, then several with their amounts, each with Undo exactly back', async () => {
    await openAccounts()
    await purchase()
    expect(await froms()).toEqual([['joint', 'Joint bank'], ['joint', 'Joint bank'], ['joint', 'Joint bank']])
    await openChange()
    await choose('From account')
    expect(chosen('From account', panel())).toBe('Joint bank')
    pick('From account', 'Vouchers', panel())
    save()
    await saveDone()
    expect(await froms()).toEqual([['joint', 'Vouchers'], ['joint', 'Vouchers'], ['joint', 'Vouchers']])
    expect(await balance('Vouchers')).toBe(10.28)
    await waitFor(() => expect(screen.getByText('From Vouchers')).toBeTruthy())

    again()
    await choose('From account')
    press('Add payment', panel())
    type('Amount of payment 1', '60', panel())
    pick('From account 2', 'Cash A', panel())
    type('Amount of payment 2', '1,88', panel())
    expect(panel().getByText('€7.84 left to assign')).toBeTruthy()
    save()
    expect(panel().getAllByText('€7.84 left to assign').length).toBeGreaterThan(1)
    press('Add payment', panel())
    pick('From account 3', 'Joint bank', panel())
    save()
    await saveDone()
    expect([await balance('Vouchers'), await balance('Cash A'), await balance('Joint bank')]).toEqual([20, 18.12, -7.84])
    expect((await rows('select id from shopping_trips')).length).toBe(1)
    await waitFor(() => expect(screen.getByText('From Vouchers €60.00 · Joint bank €7.84 · Cash A €1.88')).toBeTruthy())
    await undo('Joint bank €7.84')
    expect(await froms()).toEqual([['joint', 'Vouchers'], ['joint', 'Vouchers'], ['joint', 'Vouchers']])
  })

  it('a price corrected in "Check prices" (K340): the difference stays on its account, and a toast names it', async () => {
    await openAccounts()
    await purchase()
    await rows(`update expenses set account_id = $1 where description = 'Test bread'`, [ids.Vouchers])
    await reload()
    const bread = await one(`select * from expenses where description = 'Test bread'`)
    await act(async () => void (await setReceiptLineAmount(bread, 42)))
    expect([await balance('Vouchers'), await balance('Joint bank')]).toEqual([38, -29.72])
    expect(toastSaying('€2.00 more from Vouchers. To put it on another account: Change purchase ▾ → From account.')).toBeTruthy()
    // A purchase from one account: nothing to say.
    getToasts().forEach((t) => dismissToast(t.id))
    await rows('update expenses set account_id = $1', [ids['Joint bank']])
    await act(async () => void (await setReceiptLineAmount(await one(`select * from expenses where description = 'Test bread'`), 40)))
    expect(getToasts()).toEqual([])
  })

  it('opened and saved without a change: nothing is sent', async () => {
    await openAccounts()
    await purchase()
    await openChange()
    await choose('From account')
    save()
    await saveDone()
    expect(calls.filter((c) => c.rpc === 'change_purchase')).toEqual([])
  })

  it('mixed payers: "Each payer\'s main account"; one account for all, and back', async () => {
    await openAccounts()
    await purchase({ payers: ['irene', 'joint', 'joint'] })
    await openChange()
    await choose('From account')
    expect(chosen('From account', panel())).toBe("Each payer's main account")
    pick('From account', 'Cash A', panel())
    save()
    await saveDone()
    expect((await froms()).map((f) => f[1])).toEqual(['Cash A', 'Cash A', 'Cash A'])
    again()
    await choose('From account')
    pick('From account', "Each payer's main account", panel())
    save()
    await saveDone()
    expect(await froms()).toEqual([['irene', 'Bank A'], ['joint', 'Joint bank'], ['joint', 'Joint bank']])
  })

  it('Paid by also shows the account: it follows the new payer, several have to be chosen again', async () => {
    await openAccounts()
    await purchase()
    await openChange()
    await choose('Paid by')
    expect(chosen('From account', panel())).toBe('Joint bank')
    type('Paid by', 'akbar', panel())
    expect(chosen('From account', panel())).toBe('Bank B')
    save()
    await saveDone()
    expect((await froms())[0]).toEqual(['akbar', 'Bank B'])
    await undo('Paid by changed')
    expect((await froms())[0]).toEqual(['joint', 'Joint bank'])

    // Now paid from two accounts: another payer asks again.
    again()
    await choose('From account')
    press('Add payment', panel())
    type('Amount of payment 1', '9,72', panel())
    pick('From account 2', 'Vouchers', panel())
    save()
    await saveDone()
    const two = await saved()
    again()
    await choose('Paid by')
    type('Paid by', 'irene', panel())
    expect(chosen('From account', panel())).toBe('Choose…')
    save()
    expect(await saved()).toEqual(two)
    pick('From account', 'Cash A', panel())
    save()
    await saveDone()
    expect((await froms())[0]).toEqual(['irene', 'Cash A'])
    await undo('Paid by changed')
    expect(await saved()).toEqual(two)
  })

  it('a day before the start empties the accounts, Undo brings them back; the choice is gone there', async () => {
    await openAccounts()
    await purchase()
    await openChange()
    await choose('From account')
    pick('From account', 'Vouchers', panel())
    save()
    await saveDone()
    again()
    await choose('Date')
    type('Date', typed(dayBefore(1)), panel())
    save()
    await saveDone()
    expect((await saved()).map((e) => [e.day, e.from])).toEqual(Array(3).fill([dayBefore(1), null]))
    again()
    await waitFor(() => expect(panel().queryByRole('button', { name: 'From account' })).toBeNull())
    await undo('Date changed')
    expect((await saved()).map((e) => [e.day, e.from])).toEqual(Array(3).fill([TODAY, 'Vouchers']))
  })

  it('an old purchase moved over the start gets the main accounts; an old Shared one asks for its payer', async () => {
    await openAccounts()
    await purchase({ day: dayBefore(1), payers: ['irene', 'joint', 'akbar'] })
    await openChange()
    expect(panel().queryByRole('button', { name: 'From account' })).toBeNull()
    await choose('Date')
    type('Date', typed(TODAY), panel())
    save()
    await saveDone()
    expect(await froms()).toEqual([['irene', 'Bank A'], ['joint', 'Joint bank'], ['akbar', 'Bank B']])
    await undo('Date changed')
    expect((await saved()).map((e) => e.from)).toEqual([null, null, null])
    await rows(`update expenses set paid_by = 'shared' where description = 'Test bread'`)
    await reload()
    again()
    await choose('Date')
    type('Date', typed(TODAY), panel())
    save()
    expect(panel().getByText(/^Choose who paid first/)).toBeTruthy()
    expect((await saved())[0].day).toBe(dayBefore(1))
  })
})

describe('an order group: one account (K335)', () => {
  async function group() {
    const shop = (await one(`insert into shops (name) values ('Test store ' || gen_random_uuid()) returning id`)).id
    const { id } = await one(`insert into order_groups (id, order_date, paid_by, shop_id) values (gen_random_uuid(), $1, 'irene', $2) returning id`, [TODAY, shop])
    for (const [what, price] of [['Test lamp', 30], ['Test cable', 5]]) {
      const expense = await one(`insert into expenses (description, amount, paid_by, expense_date, shop_id) values ($1, $2, 'irene', $3, $4) returning id`, [what, price, TODAY, shop])
      await rows(`insert into orders (item_name, quantity, unit, price, order_date, status, paid_by, group_id, expense_id, account_id, shop_id) values ($1, 1, 'pcs', $2, $3, 'on_the_way', 'irene', $4, $5, $6, $7)`, [what, price, TODAY, id, expense.id, ids['Bank A'], shop])
    }
  }
  const orderAccounts = async () => (await rows('select account_id from orders order by item_name')).map((o) => nameOf(o.account_id))

  it('From account changes every order and expense, without "+ Add payment"; Undo', async () => {
    await openAccounts()
    await group()
    await openChange('[data-order-group]')
    await choose('From account')
    expect(chosen('From account', panel())).toBe('Bank A')
    expect(panel().queryByRole('button', { name: 'Add payment' })).toBeNull()
    pick('From account', 'Cash A', panel())
    expect(panel().getByText(/\(from Cash A\)/)).toBeTruthy()
    save()
    await saveDone()
    expect(await froms()).toEqual([['irene', 'Cash A'], ['irene', 'Cash A']])
    expect(await orderAccounts()).toEqual(['Cash A', 'Cash A'])
    await undo('Order group saved')
    expect(await froms()).toEqual([['irene', 'Bank A'], ['irene', 'Bank A']])
    expect(await orderAccounts()).toEqual(['Bank A', 'Bank A'])
  })

  it('Paid by moves it to the new payer\'s main account; a day before the start empties it; Undo', async () => {
    await openAccounts()
    await group()
    await openChange('[data-order-group]')
    await choose('Paid by')
    type('Paid by', 'akbar', panel())
    expect(chosen('From account', panel())).toBe('Bank B')
    save()
    await saveDone()
    expect(await froms()).toEqual([['akbar', 'Bank B'], ['akbar', 'Bank B']])
    await undo('Order group saved')
    expect(await froms()).toEqual([['irene', 'Bank A'], ['irene', 'Bank A']])
    again()
    await choose('Date')
    type('Order date', typed(dayBefore(1)), panel())
    save()
    await saveDone()
    expect((await saved()).map((e) => [e.day, e.from])).toEqual(Array(2).fill([dayBefore(1), null]))
    expect(await orderAccounts()).toEqual([null, null])
  })
})

describe('SHOP "Confirm purchase"', () => {
  function Screen({ onClose = () => {} }) {
    const list = useGroceryList()
    return (
      <>
        <ConfirmPurchase cartItems={list.cartItems} pantryItems={list.pantryItems} categoryName={(id) => id} totalOf={list.totalOf} updatePricing={list.updatePricing} updatePayer={list.updatePayer} toggleCart={list.toggleCart} onClose={onClose} splitTrips partsReady unitsReady namesReady draft={confirmDraft} />
        <Feedback />
      </>
    )
  }
  const card = async (name, price, payer) =>
    one(`insert into grocery_items (name, quantity, unit, price, price_qty, price_unit, category_id, in_cart, cart_added_at, payer) values ($1, 1, 'pcs', $2, 1, 'pcs', 'misc', true, now(), $3) returning id`, [name, price, payer])
  const openConfirm = async () => {
    render(<Screen />)
    await reload()
    await waitFor(() => expect(screen.queryByText('Reading what was typed for this purchase…')).toBeNull())
  }
  const confirm = () => screen.getByRole('button', { name: /^Confirm purchase · / })
  const confirmed = async () => {
    fireEvent.click(confirm())
    await waitFor(async () => expect(await rows('select id from shopping_trips')).toHaveLength(1))
    await waitFor(async () => expect((await saved()).length).toBeGreaterThan(0))
  }

  it('mixed payers and nothing chosen: each payer\'s main account', async () => {
    await openAccounts()
    await card('Test bread', 4, 'irene')
    await card('Test soap', 6, 'joint')
    await openConfirm()
    expect(chosen('From account')).toBe("Each payer's main account")
    await confirmed()
    expect(await froms()).toEqual([['irene', 'Bank A'], ['joint', 'Joint bank']])
  })

  it('several payments: kept in the draft, exact when confirmed, given back by Reopen, asked again when the total changed', async () => {
    await openAccounts()
    await card('Test bread', 40, 'joint')
    await card('Test soap', 29.72, 'joint')
    await openConfirm()
    expect(chosen('From account')).toBe('Joint bank')
    pick('From account', 'Vouchers')
    press('Add payment')
    type('Amount of payment 1', '60')
    pick('From account 2', 'Cash A')
    type('Amount of payment 2', '9,71')
    expect(confirm().disabled).toBe(true)
    type('Amount of payment 2', '9,72')
    expect(confirm().disabled).toBe(false)

    // Closed and opened again (from the database, like another device).
    const fields = () => [chosen('From account 1'), screen.getByLabelText('Amount of payment 1').value, chosen('From account 2'), screen.getByLabelText('Amount of payment 2').value]
    const before = fields()
    cleanup()
    await confirmDraft.flush()
    await waitFor(async () => expect(await rows(`select key from household_settings where key like 'confirm\\_draft:%account'`)).toHaveLength(1))
    await openConfirm()
    expect(fields()).toEqual(before)

    await confirmed()
    expect([await balance('Vouchers'), await balance('Cash A')]).toEqual([20, 10.28])
    const trip = (await one('select id from shopping_trips')).id
    cleanup()
    await act(async () => void (await reopenTrip(trip)))
    expect(await saved()).toEqual([])
    expect([await balance('Vouchers'), await balance('Cash A')]).toEqual([80, 20])
    await openConfirm()
    await waitFor(() => expect(screen.getByLabelText('Amount of payment 1')).toBeTruthy())
    expect(fields().map((v) => v.replace(/\.00$/, ''))).toEqual(['Vouchers', '60', 'Cash A', '9.72'])

    // Another total: has to be put right first.
    type('Total for Test soap', '30,72')
    await waitFor(() => expect(screen.getAllByText('€1.00 left to assign').length).toBeGreaterThan(0))
    expect(confirm().disabled).toBe(true)
    type('Amount of payment 2', '10,72')
    await waitFor(() => expect(confirm().disabled).toBe(false))
    await confirmed()
    expect([await balance('Vouchers'), await balance('Cash A')]).toEqual([20, 9.28])
  })

  it('without accounts: the field is not there and the old request is sent', async () => {
    await card('Test bread', 4, 'irene')
    await openConfirm()
    expect(screen.queryByLabelText('From account')).toBeNull()
    await confirmed()
    expect(calls.map((c) => c.rpc)).toContain('confirm_shopping_trip')
    expect(calls.map((c) => c.rpc)).not.toContain('confirm_purchase_accounts')
  })
})
