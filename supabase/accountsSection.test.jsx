// @vitest-environment jsdom
// Plan 9U: Money → "Accounts" and the top card. The real page, hooks and
// stores of the app over the real SQL (PGlite). Everything is made up.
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
const { ExpensesPage } = await import('../src/pages/ExpensesPage')
const { Feedback } = await import('../src/components/ui/Feedback')
const { dismissToast, getToasts, runToastAction } = await import('../src/lib/feedback')
const { setOnlineForTest } = await import('../src/lib/connection')
const { localDateString } = await import('../src/lib/expensePeriods')
const { dayText } = await import('../src/lib/accounts')

const TODAY = localDateString()
const dayAt = (n) => {
  const d = new Date()
  d.setDate(d.getDate() + n)
  return localDateString(d)
}
const MONTH_START = `${TODAY.slice(0, 7)}-01`
const LONG_AGO = (() => {
  const d = new Date()
  return localDateString(new Date(d.getFullYear(), d.getMonth() - 1, 10))
})()

let db
let answer = null
const storage = fakeStorage({ before: async () => undefined })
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
const toasted = (text) => waitFor(() => expect(toastSaying(text)).toBeTruthy())
const undo = async (text) => {
  await waitFor(() => expect(toastSaying(text)?.action?.label).toBe('Undo'))
  await act(async () => void (await runToastAction(toastSaying(text).id)))
}

const ACCOUNTS = [
  ['Bank A', 'irene', 'bank', true, 700],
  ['Cash A', 'irene', 'cash', false, 20],
  ['Wallet A', 'irene', 'wallet', false, 7.5],
  ['Bank B', 'akbar', 'bank', true, 100],
  ['Joint bank', 'joint', 'bank', true, 0],
  ['Vouchers', 'joint', 'voucher', false, 80],
]
let ids = {}
async function openAccounts(start = TODAY, list = ACCOUNTS) {
  for (const [name, owner, kind, main, amount] of list) {
    ids[name] = (await one('insert into money_accounts (name, owner_code, kind, is_main, opening_date, opening_amount) values ($1, $2, $3, $4, $5, $6) returning id', [name, owner, kind, main, start, amount])).id
  }
}
const spend = (what, amount, payer, account = null, day = TODAY) =>
  rows('insert into expenses (description, amount, paid_by, expense_date, account_id) values ($1, $2, $3, $4, $5)', [what, amount, payer, day, account && ids[account]])
const earn = (amount, who, account = null, day = TODAY) => rows('insert into income (source, amount, received_by, income_date, account_id) values ($1, $2, $3, $4, $5)', ['Test pay', amount, who, day, account && ids[account]])
const balance = async (name) => Number((await one('select account_balance($1) as b', [ids[name]])).b)

beforeAll(async () => {
  db = await householdDatabase()
  const channel = () => {
    const ch = {}
    ch.on = () => ch
    ch.subscribe = () => ch
    return ch
  }
  Object.assign(supabase, { ...postgrest({ db: () => db, before: async (call) => answer?.(call) }), channel, removeChannel: () => {}, storage })
  moneyAccountStore.subscribe(() => {})
}, 180000)
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  cleanup()
  answer = null
  setOnlineForTest(true)
  getToasts().forEach((t) => dismissToast(t.id))
  vi.restoreAllMocks()
  for (const table of ['account_entries', 'debt_settlements', 'transfers', 'orders', 'order_groups', 'shopping_trip_items', 'expenses', 'income', 'shopping_trips', 'money_accounts where not is_main', 'money_accounts']) await rows(`delete from ${table}`)
  ids = {}
  await reload()
  localStorage.clear()
})
afterAll(() => db.close())

async function money() {
  render(
    <MemoryRouter>
      <ExpensesPage />
      <Feedback />
    </MemoryRouter>
  )
  await reload()
}
const section = () => within(screen.getByRole('region', { name: 'Accounts' }))
const card = (name) => section().getAllByRole('button', { name: new RegExp(`^${name}`) }).find((b) => b.className.includes('min-h-11'))
const shows = (name, text) => waitFor(() => expect(card(name).textContent).toContain(text))
const openCard = (name) => {
  if (card(name).getAttribute('aria-expanded') !== 'true') fireEvent.click(card(name))
  return within(card(name).parentElement)
}
const formOf = (title) => within(screen.getByRole('form', { name: title }))
const gone = (title) => waitFor(() => expect(screen.queryByRole('form', { name: title })).toBeNull())
const openList = () => {
  const bar = section().getByRole('button', { name: /^Transfers and corrections/ })
  if (bar.getAttribute('aria-expanded') !== 'true') fireEvent.click(bar)
}
const headings = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)

describe('before there is an account', () => {
  it('before 035: Transfers exactly as it was, no "Add account"', async () => {
    answer = ({ table }) => (['money_accounts', 'account_entries', 'debt_settlements'].includes(table) ? { data: null, error: { code: 'PGRST205', message: 'Could not find the table' } } : undefined)
    await money()
    expect(headings()).toEqual(['Income', 'Transfers', 'Orders', 'Expenses'])
    expect(button('Add transfer')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Add account' })).toBeNull()
    expect(screen.queryByText(/account/i)).toBeNull()
  })

  it('the table is empty: Transfers, and "Add account" makes it "Accounts"', async () => {
    await money()
    expect(headings()).toEqual(['Income', 'Transfers', 'Orders', 'Expenses'])
    await waitFor(() => button('Add account'))
    press('Add account')
    const add = formOf('Add account')
    fireEvent.submit(screen.getByRole('form', { name: 'Add account' }))
    expect(await rows('select id from money_accounts')).toEqual([])
    type('Name', 'Bank A', add)
    press('Irene', add)
    type('Opening balance (€)', '700,50', add)
    press('Add account', add)
    await waitFor(() => expect(headings()).toEqual(['Income', 'Accounts', 'Orders', 'Expenses']))
    await shows('Bank A', '€700.50')
    expect(await rows('select name, owner_code, kind, is_main, opening_amount from money_accounts')).toEqual([{ name: 'Bank A', owner_code: 'irene', kind: 'bank', is_main: true, opening_amount: 700.5 }])
    expect(screen.queryByText(/Joint now/)).toBeNull()
  })
})

describe('the accounts', () => {
  it('balances of today, the main ones, the total; what is dated later is not counted yet', async () => {
    await openAccounts()
    await spend('Test food', 50, 'irene')
    await spend('Test later', 5, 'irene', null, dayAt(1))
    await earn(30, 'akbar')
    await money()
    await shows('Bank A', '€650.00')
    expect(card('Bank A').textContent).toContain('Main')
    expect(card('Cash A').textContent).not.toContain('Main')
    await shows('Bank B', '€130.00')
    expect(section().getAllByRole('group', { name: /^Accounts of/ }).map((g) => g.getAttribute('aria-label'))).toEqual(['Accounts of Irene', 'Accounts of Akbar', 'Accounts of Joint'])
    // 650 + 20 + 7.50 + 130 + 0 + 80
    expect(section().getByText('All accounts today').parentElement.textContent).toContain('€887.50')
    const bank = openCard('Bank A')
    expect(bank.getByText(/not counted yet/).textContent).toContain(dayText(dayAt(1)))
  })

  it('without an opening balance: no number, and it can be set', async () => {
    await openAccounts(TODAY, [['Bank A', 'irene', 'bank', true, null], ['Cash A', 'irene', 'cash', false, -20]])
    await money()
    await shows('Bank A', 'Set the opening balance')
    await shows('Cash A', '−€20.00')
    expect(card('Bank A').textContent).not.toContain('€')
    expect(section().getByText('without Bank A')).toBeTruthy()
    press('Set the opening balance', openCard('Bank A'))
    type('Opening balance (€)', '12', formOf('Edit Bank A'))
    press('Save', formOf('Edit Bank A'))
    await shows('Bank A', '€12.00')
    await undo('Bank A changed')
    await shows('Bank A', 'Set the opening balance')
  })

  it('accounts that start on a later day: told, nothing counted, the card as before', async () => {
    await openAccounts(dayAt(60))
    await rows(`insert into expenses (description, amount, paid_by, expense_date) values ('Test food', 50, 'irene', $1)`, [TODAY])
    await money()
    expect(section().getByText(`Accounts start on ${dayText(dayAt(60))}. Until then everything is counted as before.`)).toBeTruthy()
    expect(card('Bank A').textContent).toContain(`starts on ${dayText(dayAt(60))}`)
    expect(section().queryByText('All accounts today')).toBeNull()
    expect(openCard('Bank A').queryByRole('button', { name: 'Check balance' })).toBeNull()
    expect(screen.queryByText(/Adjusted to bank/)).toBeNull()
  })

  it('another main account only changes the forms to come; Undo', async () => {
    await openAccounts()
    await spend('Test food', 50, 'irene')
    await money()
    press('Make main account', openCard('Cash A'))
    await waitFor(() => expect(card('Cash A').textContent).toContain('Main'))
    expect(card('Bank A').textContent).not.toContain('Main')
    expect(await balance('Bank A')).toBe(650)
    await undo('Cash A is the main account now')
    await waitFor(() => expect(card('Bank A').textContent).toContain('Main'))
  })

  it('archive only at €0.00 and not the main one; delete only when never used', async () => {
    await openAccounts()
    await spend('Test snack', 20, 'irene', 'Cash A')
    await money()
    await shows('Cash A', '€0.00')
    expect(openCard('Bank A').queryByRole('button', { name: 'Archive' })).toBeNull()
    expect(openCard('Wallet A').queryByRole('button', { name: 'Archive' })).toBeNull()
    const cash = openCard('Cash A')
    expect(cash.queryByRole('button', { name: 'Delete' })).toBeNull()
    press('Archive', cash)
    await toasted('Cash A archived')
    await waitFor(() => expect(section().queryByRole('button', { name: /^Cash A/ })).toBeNull())
    press('Archived accounts (1)')
    press('Bring back', openCard('Cash A'))
    await toasted('Cash A is back')
    press('Delete', openCard('Wallet A'))
    await waitFor(() => expect(section().queryByRole('button', { name: /^Wallet A/ })).toBeNull())
    await undo('Account deleted · Wallet A')
    await shows('Wallet A', '€7.50')
  })

  it('entries without an account are counted, and get the main accounts', async () => {
    await rows(`insert into expenses (description, amount, paid_by, expense_date) values ('Test food', 50, 'irene', $1)`, [TODAY])
    await openAccounts()
    await money()
    await waitFor(() => expect(section().getByText('1 entry has no account yet')).toBeTruthy())
    await shows('Bank A', '€700.00')
    press('Use the main accounts')
    await shows('Bank A', '€650.00')
    await waitFor(() => expect(section().queryByText(/no account yet/)).toBeNull())
  })

  it('offline: no guessed balance', async () => {
    await openAccounts()
    await money()
    await shows('Bank A', '€700.00')
    act(() => setOnlineForTest(false))
    expect(card('Bank A').textContent).not.toContain('€')
    expect(section().getByText('The balances need a connection.')).toBeTruthy()
  })

  it('every button is at least 36 px high', async () => {
    await openAccounts()
    await spend('Test dinner', 50, 'joint', 'Bank A')
    await rows(`insert into account_entries (kind, account_id, entry_date, amount, note) values ('correction', $1, $2, -3, 'Test reason')`, [ids['Cash A'], TODAY])
    await money()
    await waitFor(() => button('Settle'))
    openCard('Vouchers')
    press('Settle')
    openList()
    const small = [...screen.getByRole('region', { name: 'Accounts' }).querySelectorAll('button')].filter((b) => !/\b(min-h-9|min-h-11|h-9|min-h-10|h-10|h-11)\b/.test(b.className))
    expect(small.map((b) => b.textContent || b.getAttribute('aria-label'))).toEqual([])
  })
})

describe('transfers', () => {
  beforeEach(() => openAccounts())

  it('the bridge: Bank A → Wallet A 402, spent 400 + 2, the wallet is back at 7.50', async () => {
    await money()
    press('Add transfer')
    const add = formOf('Add transfer')
    pick('From', 'Bank A', add)
    pick('To', 'Wallet A', add)
    type('Amount (€)', '402', add)
    press('Save transfer', add)
    await gone('Add transfer')
    await shows('Wallet A', '€409.50')
    await shows('Bank A', '€298.00')
    await spend('Test family support', 400, 'irene', 'Wallet A')
    await spend('Test bank fee', 2, 'irene', 'Wallet A')
    await reload()
    await shows('Wallet A', '€7.50')
    // A balance that isn't zero is normal: nothing warns about it.
    expect(section().queryByText(/should be/i)).toBeNull()
    expect(section().queryByText(/owes/)).toBeNull()
    openList()
    expect(section().getByText('Bank A → Wallet A')).toBeTruthy()
    // Between accounts of the same person: no line in the top card.
    expect(screen.queryByText(/^Transfers · /)).toBeNull()
    press('Edit transfer')
    type('Amount (€)', '400', formOf('Edit transfer'))
    press('Save transfer', formOf('Edit transfer'))
    await shows('Wallet A', '€5.50')
    await undo('Transfer changed')
    await shows('Wallet A', '€7.50')
    press('Delete transfer')
    await shows('Wallet A', '−€394.50')
    await undo('deleted')
    await shows('Wallet A', '€7.50')
  })

  it('the same account twice is refused in the form', async () => {
    await money()
    press('Add transfer')
    const add = formOf('Add transfer')
    pick('From', 'Bank A', add)
    pick('To', 'Bank A', add)
    type('Amount (€)', '5', add)
    press('Save transfer', add)
    expect(add.getByText('"From" and "To" must be different.')).toBeTruthy()
    expect(await rows('select id from transfers')).toEqual([])
  })
})

describe('vouchers never move (K341)', () => {
  const offered = (label, at) => [...at.getByLabelText(label, { selector: 'select' }).options].filter((o) => o.value).map((o) => o.textContent)
  const VOUCHERS_FIRST = [
    ['Bank A', 'irene', 'bank', true, 700],
    ['Vouchers', 'joint', 'voucher', true, 80],
  ]

  it('"Add transfer" and "Edit transfer" don\'t offer them; the expense and income forms do', async () => {
    await openAccounts()
    await rows(`insert into transfers (transfer_date, from_code, to_code, amount) values ($1, 'irene', 'joint', 300)`, [TODAY])
    await money()
    press('Add transfer')
    for (const side of ['From', 'To']) expect(offered(side, formOf('Add transfer'))).toEqual(['Bank A', 'Cash A', 'Wallet A', 'Bank B', 'Joint bank'])
    expect(formOf('Add transfer').getByText("Vouchers can't be transferred.")).toBeTruthy()
    openList()
    press('Edit transfer')
    for (const side of ['From', 'To']) expect(offered(side, formOf('Edit transfer'))).not.toContain('Vouchers')
    press('Add expense')
    await waitFor(() => expect(offered('From account', screen)).toContain('Vouchers'))
    press('Add income')
    await waitFor(() => expect(offered('To account', screen)).toContain('Vouchers'))
  })

  it('an old transfer with vouchers: Save says why, and another account puts it right', async () => {
    await openAccounts()
    await rows(`insert into transfers (transfer_date, from_code, to_code, from_account, to_account, amount) values ($1, 'joint', 'irene', $2, $3, 5)`, [TODAY, ids.Vouchers, ids['Bank A']])
    await money()
    await shows('Vouchers', '€75.00')
    openList()
    press('Edit transfer')
    const edit = () => formOf('Edit transfer')
    expect(chosen('From', edit())).toBe('Choose…')
    press('Save transfer', edit())
    expect(edit().getByText("Vouchers can't be transferred — choose another account.")).toBeTruthy()
    pick('From', 'Joint bank', edit())
    press('Save transfer', edit())
    await shows('Vouchers', '€80.00')
    expect(await balance('Joint bank')).toBe(-5)
  })

  it('vouchers as the only and main account: Settle asks, says what is missing, and a deposit still works', async () => {
    await openAccounts(TODAY, VOUCHERS_FIRST)
    await spend('Test dinner', 50, 'joint', 'Bank A')
    await money()
    await waitFor(() => button('Settle'))
    press('Settle')
    const form = () => formOf('Joint pays Irene back')
    expect([chosen('From', form()), chosen('To', form())]).toEqual(['Choose…', 'Bank A'])
    expect(offered('From', form())).toEqual([])
    expect(form().getByText(/Joint has no account for this on that day: add one first/)).toBeTruthy()
    press('Settle', form())
    expect(form().getByText('Choose the account the money left.')).toBeTruthy()
    expect(await rows('select id from transfers')).toEqual([])
    press('Count it as a deposit', form())
    press('Settle', form())
    await waitFor(() => expect(section().queryByText(/owes/)).toBeNull())
    expect(await balance('Vouchers')).toBe(80)
  })

  it('vouchers as the main account with another one: Settle and "Edit settlement" ask, never take the vouchers; the other one can become the main one', async () => {
    await openAccounts(TODAY, [...VOUCHERS_FIRST, ['Joint bank', 'joint', 'bank', false, 0]])
    await spend('Test dinner', 50, 'joint', 'Bank A')
    await money()
    await waitFor(() => button('Settle'))
    press('Settle')
    const form = () => formOf('Joint pays Irene back')
    expect(chosen('From', form())).toBe('Choose…')
    pick('From', 'Joint bank', form())
    press('Settle', form())
    await waitFor(() => expect(section().queryByText(/owes/)).toBeNull())
    expect([await balance('Joint bank'), await balance('Vouchers')]).toEqual([-50, 80])
    openList()
    press('Edit settlement')
    expect(offered('From', formOf('Edit settlement'))).toEqual(['Joint bank'])
    press('Make main account', openCard('Joint bank'))
    await waitFor(() => expect(card('Joint bank').textContent).toContain('Main'))
    // The vouchers can't become it again, except by Undo.
    expect(openCard('Vouchers').queryByRole('button', { name: 'Make main account' })).toBeNull()
    await undo('Joint bank is the main account now')
    await waitFor(() => expect(card('Vouchers').textContent).toContain('Main'))
  })

  it('an account in a transfer can\'t become vouchers; one that isn\'t can', async () => {
    await openAccounts()
    await rows(`insert into transfers (transfer_date, from_code, to_code, amount) values ($1, 'irene', 'joint', 300)`, [TODAY])
    await money()
    await shows('Joint bank', '€300.00')
    press('Edit', openCard('Joint bank'))
    press('Vouchers', formOf('Edit Joint bank'))
    press('Save', formOf('Edit Joint bank'))
    expect(formOf('Edit Joint bank').getByText(/so it can't become vouchers/)).toBeTruthy()
    expect(await one('select kind from money_accounts where id = $1', [ids['Joint bank']])).toEqual({ kind: 'bank' })
    press('Edit', openCard('Wallet A'))
    press('Vouchers', formOf('Edit Wallet A'))
    press('Save', formOf('Edit Wallet A'))
    await gone('Edit Wallet A')
    expect(await one('select kind from money_accounts where id = $1', [ids['Wallet A']])).toEqual({ kind: 'voucher' })
  })

  it('"Use the main accounts" waits while it would put a transfer on vouchers', async () => {
    await rows(`insert into transfers (transfer_date, from_code, to_code, amount) values ($1, 'irene', 'joint', 300)`, [TODAY])
    await openAccounts(TODAY, [...VOUCHERS_FIRST, ['Joint bank', 'joint', 'bank', false, 0]])
    await money()
    await waitFor(() => expect(section().getByText('1 entry has no account yet')).toBeTruthy())
    expect(section().queryByRole('button', { name: 'Use the main accounts' })).toBeNull()
    expect(section().getByText(/first make another account the main one/)).toBeTruthy()
    press('Make main account', openCard('Joint bank'))
    await waitFor(() => button('Use the main accounts'))
    press('Use the main accounts')
    await shows('Joint bank', '€300.00')
    expect(await balance('Vouchers')).toBe(80)
  })
})

describe('debts', () => {
  beforeEach(async () => {
    await openAccounts()
    await spend('Test dinner', 50, 'joint', 'Bank A')
  })
  const settleForm = () => formOf('Joint pays Irene back')

  it('a cost of Joint from an account of Irene: settled in two parts, deleted, Undo', async () => {
    await money()
    await waitFor(() => expect(section().getByText('Joint owes Irene €50.00')).toBeTruthy())
    press('Settle')
    expect([chosen('From', settleForm()), chosen('To', settleForm())]).toEqual(['Joint bank', 'Bank A'])
    expect(settleForm().getByLabelText('Amount (€)').value).toBe('50.00')
    type('Amount (€)', '50,01', settleForm())
    press('Settle', settleForm())
    expect(settleForm().getByText('The debt is only €50.00.')).toBeTruthy()
    type('Amount (€)', '30', settleForm())
    press('Settle', settleForm())
    await waitFor(() => expect(section().getByText('Joint owes Irene €20.00')).toBeTruthy())
    expect([await balance('Joint bank'), await balance('Bank A')]).toEqual([-30, 680])
    // The rest counts as a deposit: nothing moves.
    press('Settle')
    press('Count it as a deposit', settleForm())
    press('Settle', settleForm())
    await waitFor(() => expect(section().queryByText(/owes/)).toBeNull())
    expect([await balance('Joint bank'), await balance('Bank A')]).toEqual([-30, 680])
    openList()
    expect(section().getByText('Counted as a deposit')).toBeTruthy()
    // Deleting the transfer that settled brings the debt back; Undo both.
    const row = section().getByText('Debt paid back').closest('.p-3')
    press('Delete settlement', within(row))
    await waitFor(() => expect(section().getByText('Joint owes Irene €30.00')).toBeTruthy())
    expect(await balance('Bank A')).toBe(650)
    await undo('the debt is back')
    await waitFor(() => expect(section().queryByText(/owes/)).toBeNull())
    expect(await balance('Bank A')).toBe(680)
  })

  it('a settlement edited: not over the debt, and the debt follows', async () => {
    await money()
    await waitFor(() => button('Settle'))
    press('Settle')
    press('Settle', settleForm())
    await waitFor(() => expect(section().queryByText(/owes/)).toBeNull())
    openList()
    press('Edit settlement')
    const edit = () => formOf('Edit settlement')
    type('Amount (€)', '60', edit())
    press('Save transfer', edit())
    expect(edit().getByText('The debt is only €50.00.')).toBeTruthy()
    type('Amount (€)', '10', edit())
    press('Save transfer', edit())
    await waitFor(() => expect(section().getByText('Joint owes Irene €40.00')).toBeTruthy())
    await undo('Transfer changed')
    await waitFor(() => expect(section().queryByText(/owes/)).toBeNull())
  })

  it('a plain monthly transfer pays nothing back; only Joint can count a debt as a deposit', async () => {
    await rows(`insert into transfers (transfer_date, from_code, to_code, amount) values ($1, 'irene', 'joint', 300)`, [TODAY])
    await spend('Test taxi', 8, 'akbar', 'Bank A')
    await money()
    await waitFor(() => expect(section().getByText('Joint owes Irene €50.00')).toBeTruthy())
    expect(section().getByText('Akbar owes Irene €8.00')).toBeTruthy()
    press('Settle', within(section().getByText('Akbar owes Irene €8.00').parentElement))
    expect(formOf('Akbar pays Irene back').queryByRole('button', { name: 'Count it as a deposit' })).toBeNull()
  })
})

describe('Check balance, corrections and expired vouchers', () => {
  beforeEach(() => openAccounts())
  const check = () => formOf('Check balance · Cash A')

  it('the same: "matches"; different: its reason is needed, "Look for it first" saves nothing', async () => {
    await money()
    press('Check balance', openCard('Cash A'))
    type('Real balance now (€)', '20', check())
    press('Check', check())
    await waitFor(() => expect(card('Cash A').textContent).toMatch(/matches/))
    press('Check balance', openCard('Cash A'))
    type('Real balance now (€)', '2,70', check())
    press('Check', check())
    expect(check().getByText('Difference −€17.30: the app has €20.00, really there is €2.70.')).toBeTruthy()
    expect(button('Save correction', check()).disabled).toBe(true)
    press('Look for it first', check())
    expect(await rows('select id from account_entries')).toEqual([])
    press('Check balance', openCard('Cash A'))
    type('Real balance now (€)', '2,70', check())
    press('Check', check())
    type('Why (needed for a correction)', '   ', check())
    expect(button('Save correction', check()).disabled).toBe(true)
    type('Why (needed for a correction)', 'Test coins lost', check())
    press('Save correction', check())
    await shows('Cash A', '€2.70')
    expect(section().getByText(/^Corrections in \w+: 1 · −€17\.30 · \+€0\.00$/)).toBeTruthy()
    // No expense, no income.
    expect(await rows('select id from expenses')).toEqual([])
    expect(screen.getByText('Corrections').textContent).toContain('−€17.30')
    openList()
    expect(section().getByText('CORRECTION')).toBeTruthy()
    expect(section().getAllByText(/Test coins lost/).length).toBeGreaterThan(0)
    await undo('Correction saved')
    await shows('Cash A', '€20.00')
    expect(card('Cash A').textContent).toMatch(/matches/)
  })

  it('"Turn into expense": the balance stays; Undo brings the correction back', async () => {
    await rows(`insert into account_entries (kind, account_id, entry_date, amount, note) values ('correction', $1, $2, -17.3, 'Test coins lost'), ('correction', $1, $2, 1, 'Test coins found')`, [ids['Cash A'], TODAY])
    await money()
    await shows('Cash A', '€3.70')
    expect(section().getByText(/: 2 · −€17\.30 · \+€1\.00$/)).toBeTruthy()
    openList()
    expect(section().getAllByRole('button', { name: 'Turn into expense' })).toHaveLength(1)
    press('Turn into expense')
    const form = formOf('Turn into expense')
    expect(form.getByLabelText('Description').value).toBe('Test coins lost')
    press('Save expense', form)
    await toasted('The correction is an expense now')
    expect(await rows('select amount, paid_by, account_id from expenses')).toEqual([{ amount: 17.3, paid_by: 'irene', account_id: ids['Cash A'] }])
    expect(await rows('select amount from account_entries')).toEqual([{ amount: 1 }])
    await shows('Cash A', '€3.70')
    await undo('The correction is an expense now')
    expect(await rows('select id from expenses')).toEqual([])
    expect(await rows('select id from account_entries')).toHaveLength(2)
    await shows('Cash A', '€3.70')
  })

  it('"Vouchers expired": only for vouchers, never more than there are, no correction', async () => {
    await money()
    expect(openCard('Cash A').queryByRole('button', { name: 'Vouchers expired' })).toBeNull()
    await shows('Vouchers', '€80.00')
    press('Vouchers expired', openCard('Vouchers'))
    const form = () => formOf('Vouchers expired · Vouchers')
    type('Amount (€)', '80,01', form())
    press('Save', form())
    expect(form().getByText('Vouchers has only €80.00.')).toBeTruthy()
    type('Amount (€)', '16', form())
    press('Save', form())
    await shows('Vouchers', '€64.00')
    expect(section().queryByText(/^Corrections in/)).toBeNull()
    openList()
    expect(section().getByText('EXPIRED')).toBeTruthy()
    expect(screen.getByText('Expired vouchers').textContent).toContain('−€16.00')
    await undo('Vouchers expired · Vouchers')
    await shows('Vouchers', '€80.00')
  })
})

describe('editing what is in the list', () => {
  beforeEach(() => openAccounts())

  it('a correction keeps its reason; expired vouchers their limit; a deposit the debt as its limit; each with Undo', async () => {
    await spend('Test dinner', 50, 'joint', 'Bank A')
    await rows(`insert into account_entries (kind, account_id, entry_date, amount, note) values ('correction', $1, $3, -3, 'Test reason'), ('expired', $2, $3, -16, null)`, [ids['Cash A'], ids.Vouchers, TODAY])
    await rows(`insert into debt_settlements (settle_date, debtor_code, creditor_code, amount) values ($1, 'joint', 'irene', 10)`, [TODAY])
    await money()
    await shows('Cash A', '€17.00')
    openList()
    press('Edit correction')
    type('Why', ' ', formOf('Edit correction'))
    expect(button('Save', formOf('Edit correction')).disabled).toBe(true)
    type('Why', 'Test other reason', formOf('Edit correction'))
    press('Below zero', formOf('Edit correction'))
    press('Save', formOf('Edit correction'))
    await shows('Cash A', '€23.00')
    await undo('Correction changed')
    await shows('Cash A', '€17.00')
    press('Edit expired vouchers')
    type('Amount (€)', '81', formOf('Edit expired vouchers'))
    press('Save', formOf('Edit expired vouchers'))
    expect(formOf('Edit expired vouchers').getByText('Vouchers has only €80.00.')).toBeTruthy()
    type('Amount (€)', '80', formOf('Edit expired vouchers'))
    press('Save', formOf('Edit expired vouchers'))
    await shows('Vouchers', '€0.00')
    press('Delete expired vouchers')
    await shows('Vouchers', '€80.00')
    await undo('Vouchers expired deleted')
    await shows('Vouchers', '€0.00')
    expect(section().getByText('Joint owes Irene €40.00')).toBeTruthy()
    press('Edit settlement')
    type('Amount (€)', '50,01', formOf('Edit settlement'))
    press('Save', formOf('Edit settlement'))
    expect(formOf('Edit settlement').getByText('The debt is only €50.00.')).toBeTruthy()
    type('Amount (€)', '50', formOf('Edit settlement'))
    press('Save', formOf('Edit settlement'))
    await waitFor(() => expect(section().queryByText(/owes/)).toBeNull())
    await undo('Settlement changed')
    await waitFor(() => expect(section().getByText('Joint owes Irene €40.00')).toBeTruthy())
  })

  it('an account edited: its name, opening balance and place; the same name twice is refused', async () => {
    await money()
    press('Edit', openCard('Wallet A'))
    const edit = () => formOf('Edit Wallet A')
    type('Name', 'cash a', edit())
    press('Save', edit())
    expect(edit().getByText(/name already/)).toBeTruthy()
    type('Name', 'Wallet Z', edit())
    type('Opening balance (€)', '-9,50', edit())
    press('Save', edit())
    await shows('Wallet Z', '−€9.50')
    await undo('Wallet Z changed')
    await shows('Wallet A', '€7.50')
  })
})

describe('an account edited: owner and start (K342)', () => {
  const edit = (name) => formOf(`Edit ${name}`)
  const saved = (name) => one('select name, owner_code, kind, is_main, opening_date::text as day, opening_amount, sort from money_accounts where id = $1', [ids[name]])
  const inForm = (name) => {
    press('Edit', openCard(name))
    return edit(name)
  }
  const starts = (day, at) => type('Starts on', dayText(day), at)

  it('not used yet: another owner, the start and everything else in one save; Undo puts every old value back', async () => {
    await openAccounts()
    await money()
    const before = await saved('Wallet A')
    const form = inForm('Wallet A')
    press('Akbar', form)
    press('Cash', form)
    type('Name', 'Wallet Z', form)
    type('Opening balance (€)', '9', form)
    type('Place in the list', '4', form)
    starts(dayAt(-3), form)
    press('Save', form)
    await gone('Edit Wallet A')
    expect(await saved('Wallet A')).toEqual({ name: 'Wallet Z', owner_code: 'akbar', kind: 'cash', is_main: false, day: dayAt(-3), opening_amount: 9, sort: 4 })
    await waitFor(() => expect(within(section().getByRole('group', { name: 'Accounts of Akbar' })).getByText('Wallet Z')).toBeTruthy())
    await undo('Wallet Z changed')
    expect(await saved('Wallet A')).toEqual(before)
  })

  it('the only account of its owner is the main one there and back', async () => {
    await openAccounts(TODAY, [['Bank A', 'irene', 'bank', true, 700], ['Bank B', 'akbar', 'bank', true, 100]])
    await money()
    const form = inForm('Bank B')
    press('Irene', form)
    press('Save', form)
    await gone('Edit Bank B')
    expect(await saved('Bank B')).toMatchObject({ owner_code: 'irene', is_main: false })
    await undo('Bank B changed')
    expect(await saved('Bank B')).toMatchObject({ owner_code: 'akbar', is_main: true })
  })

  it('a main account with others stays with its owner until another one is the main one', async () => {
    await openAccounts()
    await money()
    const form = inForm('Bank A')
    press('Akbar', form)
    press('Save', form)
    expect(form.getByText('"Bank A" is the main account: first make another account the main one.')).toBeTruthy()
    expect(await saved('Bank A')).toMatchObject({ owner_code: 'irene' })
  })

  it('used: the owner is only a text with its reason; the rest can still change', async () => {
    await openAccounts()
    await spend('Test snack', 2, 'irene', 'Cash A')
    await money()
    await shows('Cash A', '€18.00')
    const form = inForm('Cash A')
    expect(form.queryByRole('group', { name: 'Whose account' })).toBeNull()
    expect(form.getByText(/Entries use it, so its owner can't change any more/)).toBeTruthy()
    type('Opening balance (€)', '30', form)
    press('Save', form)
    await shows('Cash A', '€28.00')
    expect(await saved('Cash A')).toMatchObject({ owner_code: 'irene' })
  })

  it('used on another device meanwhile: the database refuses the owner and its message shows', async () => {
    await openAccounts()
    await money()
    await shows('Cash A', '€20.00')
    const form = inForm('Cash A')
    press('Akbar', form)
    await spend('Test snack', 2, 'irene', 'Cash A')
    press('Save', form)
    await toasted('The owner of "Cash A" can\'t change any more')
    expect(await saved('Cash A')).toMatchObject({ owner_code: 'irene' })
  })

  it('the start: later while nothing is before it, up to the first entry; later than that is refused with the message of the database', async () => {
    await openAccounts(dayAt(-10))
    await spend('Test snack', 2, 'irene', 'Cash A', dayAt(-4))
    await money()
    await shows('Cash A', '€18.00')
    let form = inForm('Cash A')
    expect(form.getByText(new RegExp(`The first one is of ${dayText(dayAt(-4))}`))).toBeTruthy()
    expect(form.queryByRole('status')).toBeNull()
    starts(dayAt(-3), form)
    expect(form.getByRole('status').textContent).toContain(`check that this is what was in it at the start of ${dayText(dayAt(-3))}`)
    press('Save', form)
    await toasted(`"Cash A" has entries since ${dayText(dayAt(-4))}, so it can't start later.`)
    expect(await saved('Cash A')).toMatchObject({ day: dayAt(-10) })
    form = edit('Cash A')
    starts(dayAt(-4), form)
    press('Save', form)
    await gone('Edit Cash A')
    expect(await saved('Cash A')).toMatchObject({ day: dayAt(-4) })
    await undo('Cash A changed')
    expect(await saved('Cash A')).toMatchObject({ day: dayAt(-10) })
  })

  it('an earlier start: the entries in between show at once without an account, and "Use the main accounts" fills them', async () => {
    await spend('Test old food', 40, 'irene', null, dayAt(-5))
    await spend('Test older food', 7, 'irene', null, dayAt(-9))
    await openAccounts()
    await money()
    await shows('Bank A', '€700.00')
    expect(section().queryByText(/no account yet/)).toBeNull()
    const form = inForm('Bank A')
    starts(dayAt(-6), form)
    press('Save', form)
    await waitFor(() => expect(section().getByText('1 entry has no account yet')).toBeTruthy())
    press('Use the main accounts')
    await shows('Bank A', '€660.00')
    await waitFor(() => expect(section().queryByText(/no account yet/)).toBeNull())
    expect(await rows('select description from expenses where account_id is not null')).toEqual([{ description: 'Test old food' }])
  })

  it('an earlier start undone before anything is filled: as it was', async () => {
    await spend('Test old food', 40, 'irene', null, dayAt(-5))
    await openAccounts()
    await money()
    const form = inForm('Bank A')
    starts(dayAt(-6), form)
    press('Save', form)
    await waitFor(() => expect(section().getByText('1 entry has no account yet')).toBeTruthy())
    await undo('Bank A changed')
    await waitFor(() => expect(section().queryByText(/no account yet/)).toBeNull())
    expect(await saved('Bank A')).toMatchObject({ day: TODAY })
    await shows('Bank A', '€700.00')
  })

  it('an account that can\'t be deleted or archived says why', async () => {
    await openAccounts()
    await spend('Test snack', 2, 'irene', 'Cash A')
    await money()
    await shows('Cash A', '€18.00')
    const cash = openCard('Cash A')
    expect(cash.getByText("Entries use it, so it can't be deleted, only archived. It can be archived once its balance is €0.00.")).toBeTruthy()
    expect(openCard('Bank A').getByText('To archive or delete it, first make another account the main one.')).toBeTruthy()
  })
})

describe('the top card', () => {
  const top = () => screen.getByText('Balance').closest('.grid').textContent
  const persons = (name) => screen.getAllByRole('button', { name }).filter((b) => b.hasAttribute('aria-pressed') && !b.closest('form')).forEach((b) => fireEvent.click(b))

  it('the example of Irene: 700 + 1,600 − 900 − 300 − 50 = 1,050 = Bank A 1,030 + Cash A 20', async () => {
    await openAccounts(MONTH_START, [['Bank A', 'irene', 'bank', true, 680], ['Cash A', 'irene', 'cash', false, 20], ['Bank B', 'akbar', 'bank', true, 100], ['Joint bank', 'joint', 'bank', true, 0]])
    await earn(1600, 'irene', null, MONTH_START)
    await spend('Test food', 900, 'irene', null, MONTH_START)
    await spend('Test dinner', 50, 'joint', 'Bank A', MONTH_START)
    await rows(`insert into transfers (transfer_date, from_code, to_code, amount) values ($1, 'irene', 'joint', 300)`, [MONTH_START])
    await money()
    // Everyone: 800 + 1600 − 950 = every account together.
    await waitFor(() => expect(top()).toContain('+€1450.00'))
    persons('Irene')
    await waitFor(() => expect(top()).toContain('+€1050.00'))
    expect(top()).toContain('+€700.00')
    expect(top()).toContain('Transfers · Irene −€300.00')
    expect(top()).toContain('Paid for Joint −€50.00')
    await shows('Bank A', '€1030.00')
    await shows('Cash A', '€20.00')
    persons('Joint')
    await waitFor(() => expect(top()).toContain('Paid by Irene +€50.00'))
    expect(top()).toContain('+€300.00')
  })

  it('a period over the start: the old leftover and "Adjusted to bank"', async () => {
    await rows(`insert into income (source, amount, received_by, income_date) values ('Test pay', 500, 'irene', $1)`, [LONG_AGO])
    await openAccounts(TODAY === MONTH_START ? dayAt(1) : TODAY, [['Bank A', 'irene', 'bank', true, 480]])
    await money()
    persons('Irene')
    await waitFor(() => expect(top()).toContain('Adjusted to bank'))
    expect(top()).toContain('+€500.00')
    expect(top()).toContain('−€20.00')
    expect(top()).toContain('+€480.00')
  })

  it('a negative balance counts; dated after today is told', async () => {
    await openAccounts(MONTH_START, [['Bank A', 'irene', 'bank', true, -30]])
    const later = dayAt(1)
    if (later.slice(0, 7) !== TODAY.slice(0, 7)) return
    await spend('Test later', 5, 'irene', null, later)
    await money()
    persons('Irene')
    await waitFor(() => expect(top()).toContain('−€35.00'))
    expect(top()).toContain('−€30.00')
    expect(top()).toContain('Includes dated after today −€5.00')
    await shows('Bank A', '−€30.00')
  })

  it('offline: nothing guessed', async () => {
    await openAccounts(MONTH_START)
    await money()
    await waitFor(() => expect(top()).toContain('+€907.50'))
    act(() => setOnlineForTest(false))
    expect(top()).not.toContain('Leftover')
  })
})

describe('what a purchase was paid from', () => {
  it('only when it is not just the main account, summed per account', async () => {
    await openAccounts()
    const trip = (await one(`insert into shopping_trips (id, trip_date, source) values (gen_random_uuid(), $1, 'money') returning id`, [TODAY])).id
    const other = (await one(`insert into shopping_trips (id, trip_date, source) values (gen_random_uuid(), $1, 'money') returning id`, [TODAY])).id
    const add = (what, amount, id, account, parts = null) => rows('insert into expenses (description, amount, paid_by, expense_date, trip_id, account_id, account_parts) values ($1, $2, $3, $4, $5, $6, $7)', [what, amount, 'joint', TODAY, id, account && ids[account], parts && JSON.stringify(parts)])
    await add('Test bread', 60, trip, 'Vouchers')
    await add('Test soap', 9.72, trip, null, [{ account_id: ids['Cash A'], amount: 1.88 }, { account_id: ids['Joint bank'], amount: 7.84 }])
    await add('Test milk', 3, other, 'Joint bank')
    await spend('Test taxi', 8, 'irene', 'Cash A')
    await money()
    press(/^Expenses \(/)
    await waitFor(() => expect(screen.getAllByText(/^From /).map((n) => n.textContent).sort()).toEqual(['From Cash A', 'From Vouchers €60.00 · Joint bank €7.84 · Cash A €1.88']))
  })
})
