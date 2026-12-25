// @vitest-environment jsdom
// Plan 9U: accounts in MONEY. The real pages, hooks and stores of the app
// over the real SQL (PGlite). Every name, price and balance is made up.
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
const YESTERDAY = dayBefore(1)
const typed = (iso) => iso.split('-').reverse().join('/')

let db
let answer = null
const calls = []
const storage = fakeStorage({ before: async (call) => answer?.(call) })
const rows = async (sql, params) => (await db.query(sql, params)).rows
const one = async (sql, params) => (await rows(sql, params))[0]
const reload = async () => act(async () => void (await refreshStartedStores()))

const button = (name, at = screen) => at.getByRole('button', { name })
const press = (name, at = screen) => fireEvent.click(button(name, at))
const type = (label, value, at = screen) => fireEvent.change(at.getByLabelText(label), { target: { value } })
const chosen = (label, at = screen) => at.getByLabelText(label, { selector: 'select' }).selectedOptions[0].textContent
const pick = (label, name, at = screen) => {
  const select = at.getByLabelText(label, { selector: 'select' })
  const option = [...select.options].find((o) => o.textContent === name)
  fireEvent.change(select, { target: { value: option.value } })
}
const toastSaying = (text) => getToasts().find((t) => t.message.includes(text))
const undo = async (text) => {
  await waitFor(() => expect(toastSaying(text)?.action?.label).toBe('Undo'))
  await act(async () => void (await runToastAction(toastSaying(text).id)))
}

// ── The made-up household ──
const ACCOUNTS = [
  ['Bank A', 'irene', 'bank', true, 700],
  ['Cash A', 'irene', 'cash', false, 20],
  ['Wallet A', 'irene', 'wallet', false, 7.5],
  ['Bank B', 'akbar', 'bank', true, 100],
  ['Joint bank', 'joint', 'bank', true, 0],
  ['Vouchers', 'joint', 'voucher', false, 80],
]
let ids = {}
async function openAccounts(start = TODAY) {
  for (const [name, owner, kind, main, amount] of ACCOUNTS) {
    const { id } = await one('insert into money_accounts (name, owner_code, kind, is_main, opening_date, opening_amount) values ($1, $2, $3, $4, $5, $6) returning id', [name, owner, kind, main, start, amount])
    ids[name] = id
  }
}
const nameOf = (id) => Object.keys(ids).find((n) => ids[n] === id) ?? null
const saved = async () =>
  (await rows('select description, amount::float, paid_by, account_id, account_parts, trip_id, expense_date::text from expenses order by created_at, description')).map((e) => ({
    what: e.description,
    amount: e.amount,
    payer: e.paid_by,
    from: e.account_parts ? e.account_parts.map((p) => [nameOf(p.account_id), Number(p.amount)]) : nameOf(e.account_id),
  }))
const balance = async (name) => Number((await one('select account_balance($1) as b', [ids[name]])).b)

beforeAll(async () => {
  db = await householdDatabase()
  const api = postgrest({
    db: () => db,
    before: async (call) => {
      if (call.rpc) calls.push(call.rpc)
      return answer?.(call)
    },
  })
  const channel = () => {
    const ch = {}
    ch.on = () => ch
    ch.subscribe = () => ch
    return ch
  }
  Object.assign(supabase, { ...api, channel, removeChannel: () => {}, storage })
  // The app reads the accounts once after the login (App.jsx AccountsReader).
  moneyAccountStore.subscribe(() => {})
}, 180000)
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  cleanup()
  answer = null
  calls.length = 0
  setOnlineForTest(true)
  await confirmDraft.flush()
  getToasts().forEach((t) => dismissToast(t.id))
  vi.restoreAllMocks()
  for (const table of ['account_entries', 'debt_settlements', 'transfers', 'orders', 'order_groups', 'receipt_photos', 'grocery_items', 'shopping_trip_items', 'expenses', 'income', 'shopping_trips', 'stock_logs', 'pantry_items', 'money_accounts where not is_main', 'money_accounts']) await rows(`delete from ${table}`)
  await rows(`delete from household_settings where key like 'confirm\\_draft:%'`)
  ids = {}
  await reload()
  localStorage.clear()
})
afterAll(async () => {
  confirmDraft.stop()
  await db.close()
})

async function money() {
  const view = render(
    <MemoryRouter>
      <ExpensesPage />
      <Feedback />
    </MemoryRouter>
  )
  await reload()
  return view
}
const form = () => within(screen.getByText('Add an expense').closest('.p-4'))
async function addForm(payer = 'irene') {
  await waitFor(() => button('Add expense'))
  press('Add expense')
  type('Paid by', payer, form())
}
const saveForm = () => press(/^(Add expense|Save purchase) · /, form())
const closed = () => waitFor(() => expect(screen.queryByText('Add an expense')).toBeNull())
const item = (n, name, price) => {
  if (n > 1) press('Add item')
  type(n > 1 ? `Name of item ${n}` : /^Name( of item 1)?$/, name)
  type(n > 1 ? `Price of item ${n}` : /^Price( of item 1)?$/, price)
}

describe('the forms before there is an account', () => {
  it('table there but empty: no account field anywhere, the same request as before', async () => {
    await money()
    await addForm()
    expect(form().queryByLabelText('From account')).toBeNull()
    item(1, 'Test bread', '2')
    item(2, 'Test soap', '3')
    saveForm()
    await closed()
    expect(calls).toContain('confirm_shopping_trip')
    expect(calls).not.toContain('confirm_purchase_accounts')
    expect((await saved()).map((e) => e.from)).toEqual([null, null])
  })

  it('a day before accounts start: not shown, nothing saved', async () => {
    await openAccounts()
    await money()
    await addForm()
    expect(chosen('From account', form())).toBe('Bank A')
    type('Date', typed(YESTERDAY), form())
    await waitFor(() => expect(form().queryByLabelText('From account')).toBeNull())
    item(1, 'Test bread', '2')
    saveForm()
    await closed()
    expect((await saved())[0]).toMatchObject({ amount: 2, from: null })
  })
})

describe('"From account" in the forms', () => {
  beforeEach(() => openAccounts())

  it("follows the payer, offers every owner's accounts, and saves what is chosen", async () => {
    await money()
    await addForm('')
    const field = () => form().getByLabelText('From account', { selector: 'select' })
    expect(chosen('From account', form())).toBe('Choose…')
    type('Paid by', 'akbar', form())
    expect(chosen('From account', form())).toBe('Bank B')
    type('Paid by', 'joint', form())
    expect(chosen('From account', form())).toBe('Joint bank')
    expect([...field().querySelectorAll('optgroup')].map((g) => [g.label, [...g.children].map((o) => o.textContent)])).toEqual([
      ['Irene', ['Bank A', 'Cash A', 'Wallet A']],
      ['Akbar', ['Bank B']],
      ['Joint', ['Joint bank', 'Vouchers']],
    ])
    // A cost of Joint from an account of Irene.
    pick('From account', 'Bank A', form())
    item(1, 'Test dinner', '50')
    saveForm()
    await closed()
    expect(await saved()).toEqual([{ what: 'Test dinner', amount: 50, payer: 'joint', from: 'Bank A' }])
    expect(await balance('Bank A')).toBe(650)
  })

  it('69.72 from three accounts is one purchase; a cent off can not be saved', async () => {
    await money()
    await addForm('joint')
    item(1, 'Test bread', '40.00')
    item(2, 'Test soap', '29.72')
    pick('From account', 'Vouchers', form())
    press('Add payment', form())
    type('Amount of payment 1', '60,00', form())
    expect(form().getByLabelText('Amount of payment 2').value).toBe('9.72')
    pick('From account 2', 'Cash A', form())
    type('Amount of payment 2', '1,88', form())
    expect(form().getByText('€7.84 left to assign')).toBeTruthy()
    press('Add payment', form())
    pick('From account 3', 'Joint bank', form())
    expect(form().getByLabelText('Amount of payment 3').value).toBe('7.84')
    for (const [cents, text] of [['7,83', '€0.01 left to assign'], ['7,85', '€0.01 too much']]) {
      type('Amount of payment 3', cents, form())
      expect(form().getAllByText(text).length).toBeGreaterThan(0)
      saveForm()
      expect(await saved()).toEqual([])
    }
    type('Amount of payment 3', '7,84', form())
    saveForm()
    await closed()
    expect(await rows('select id from shopping_trips')).toHaveLength(1)
    expect((await saved()).reduce((s, e) => s + e.amount, 0)).toBeCloseTo(69.72)
    expect([await balance('Vouchers'), await balance('Cash A'), await balance('Joint bank')]).toEqual([20, 18.12, -7.84])
    // The toast's Undo takes all of it back.
    await undo('Purchase saved')
    expect(await saved()).toEqual([])
    expect(await balance('Vouchers')).toBe(80)
  })

  it('more vouchers than there are: a warning, still saved', async () => {
    await money()
    await addForm('joint')
    item(1, 'Test lunch', '95')
    pick('From account', 'Vouchers', form())
    await waitFor(() => expect(form().getByText('Vouchers has €80.00 left — this is €15.00 more.')).toBeTruthy())
    saveForm()
    await closed()
    expect(await balance('Vouchers')).toBe(-15)
  })

  const editOf = async (what) => {
    if (button(/^Expenses \(/).getAttribute('aria-expanded') !== 'true') press(/^Expenses \(/)
    for (const b of screen.queryAllByRole('button', { expanded: false })) if (b.textContent.includes(what) || /items?/.test(b.textContent)) fireEvent.click(b)
    await waitFor(() => expect(screen.getAllByLabelText(/^Edit expense/).length).toBeGreaterThan(0))
    const edits = screen.getAllByLabelText(/^Edit expense/)
    fireEvent.click(edits.find((b) => b.closest('div')?.parentElement?.textContent.includes(what)) ?? edits[0])
    return within((await screen.findByText('Edit expense')).closest('.p-5'))
  }

  it('Edit expense: another payer moves the account, another day before the start empties it', async () => {
    await rows(`insert into expenses (description, amount, paid_by, expense_date) values ('Test taxi', 12, 'irene', $1)`, [TODAY])
    await money()
    const edit = await editOf('Test taxi')
    expect(chosen('From account', edit)).toBe('Bank A')
    type('Paid by', 'akbar', edit)
    expect(chosen('From account', edit)).toBe('Bank B')
    press('Save', edit)
    await waitFor(async () => expect(await saved()).toEqual([{ what: 'Test taxi', amount: 12, payer: 'akbar', from: 'Bank B' }]))
    await waitFor(() => expect(screen.queryByText('Edit expense')).toBeNull())
    const again = await editOf('Test taxi')
    type('Date', typed(YESTERDAY), again)
    await waitFor(() => expect(again.queryByLabelText('From account')).toBeNull())
    press('Save', again)
    await waitFor(async () => expect((await saved())[0].from).toBeNull())
  })

  it('an old Shared expense moved to the start or after has to choose its payer', async () => {
    await rows(`insert into expenses (description, amount, paid_by, part_irene, part_akbar, expense_date) values ('Test gift', 12, 'shared', 6, 6, $1)`, [YESTERDAY])
    await money()
    const edit = await editOf('Test gift')
    expect(chosen('Paid by', edit)).toBe('Shared')
    type('Date', typed(TODAY), edit)
    await waitFor(() => expect(chosen('Paid by', edit)).toBe('Choose…'))
    press('Save', edit)
    expect(edit.getByText('Choose who paid.')).toBeTruthy()
    type('Paid by', 'joint', edit)
    press('Save', edit)
    await waitFor(async () => expect(await saved()).toEqual([{ what: 'Test gift', amount: 12, payer: 'joint', from: 'Joint bank' }]))
  })

  it('income has "To account"', async () => {
    await money()
    press('Add income')
    const card = within(screen.getAllByText('Add income').find((e) => e.tagName === 'P').closest('.p-4'))
    type('Amount (€)', '100', card)
    type('Received by', 'irene', card)
    expect(chosen('To account', card)).toBe('Bank A')
    pick('To account', 'Wallet A', card)
    press('Add income', card)
    await waitFor(async () => expect(await rows('select account_id from income')).toEqual([{ account_id: ids['Wallet A'] }]))
    expect(await balance('Wallet A')).toBe(107.5)
  })
})
