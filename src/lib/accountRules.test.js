import { describe, expect, it } from 'vitest'
import { accountLine, accountToast, dateNeedsPayer, offersAccounts, purchaseChoice, purchaseState, sameAccounts, withAccounts, withDate, withPayer } from './changePurchase'
import { accountEntries, groupingPlan, joinCandidates, orderAccount, undoAccountEntries } from './orderGroups'
import { expensePatchForOrder, expenseRowForOrder } from './orders'

// The account in "Change purchase ▾", orders and order groups (plan 9U).
// Every name and amount is made up.
const S = '2027-01-01'
const account = (id, owner_code, extra = {}) => ({ id, name: id, owner_code, kind: 'bank', is_main: false, opening_date: S, opening_amount: 0, sort: 0, archived_at: null, ...extra })
const ACCOUNTS = [
  account('Bank A', 'irene', { is_main: true }),
  account('Cash A', 'irene'),
  account('Bank B', 'akbar', { is_main: true }),
  account('Joint bank', 'joint', { is_main: true }),
  account('Vouchers', 'joint', { kind: 'voucher' }),
]
const row = (id, amount, paid_by, account_id, extra = {}) => ({ id, amount, paid_by, expense_date: '2027-01-10', account_id, account_parts: null, ...extra })
const trip = { id: 't', trip_date: '2027-01-10', paid_by: 'irene' }

describe('"Change purchase ▾" with accounts', () => {
  const receipt = [row('b', 50, 'irene', 'Bank A'), row('a', 19.72, 'irene', 'Bank A')]
  const state = purchaseState({ trip, expenses: receipt, accounts: ACCOUNTS })
  const accountsOf = (s) => s.expenses.map((e) => [e.id, e.account_id, e.account_parts])

  it('without accounts (or before 035) the request is exactly the one of 034', () => {
    expect(purchaseState({ trip, expenses: receipt }).expenses[0]).not.toHaveProperty('account_id')
    const { account_id: _a, account_parts: _p, ...old } = receipt[0]
    expect(purchaseState({ trip, expenses: [old], accounts: ACCOUNTS }).expenses[0]).not.toHaveProperty('account_id')
    expect(offersAccounts(purchaseState({ trip, expenses: receipt }), ACCOUNTS)).toBe(false)
    expect(offersAccounts(state, ACCOUNTS)).toBe(true)
  })

  it('the date over the start: emptied before it, the main account from it on, else kept', () => {
    expect(accountsOf(withDate(state, '2026-12-31', ACCOUNTS))).toEqual([['a', null, null], ['b', null, null]])
    const before = purchaseState({ trip: { ...trip, trip_date: '2026-12-31' }, expenses: [row('a', 5, 'akbar', null, { expense_date: '2026-12-31' })], accounts: ACCOUNTS })
    expect(accountsOf(withDate(before, S, ACCOUNTS))).toEqual([['a', 'Bank B', null]])
    expect(sameAccounts(withDate(state, '2027-01-20', ACCOUNTS), state)).toBe(true)
  })

  it('an old Shared expense asks for its payer before it moves there', () => {
    const shared = purchaseState({ trip, expenses: [row('a', 5, 'shared', null, { expense_date: '2026-12-31' })], accounts: ACCOUNTS })
    expect(dateNeedsPayer(shared, S, ACCOUNTS)).toBe(true)
    expect(dateNeedsPayer(shared, '2026-12-30', ACCOUNTS)).toBe(false)
    expect(dateNeedsPayer(state, S, ACCOUNTS)).toBe(false)
  })

  it('another payer: the main account of that one, or the account chosen', () => {
    const main = withAccounts(withPayer(state, 'joint'), null, receipt, ACCOUNTS)
    expect(accountsOf(main)).toEqual([['a', 'Joint bank', null], ['b', 'Joint bank', null]])
    const cash = withAccounts(withPayer(state, 'joint'), [{ account_id: 'Cash A', cents: 6972 }], receipt, ACCOUNTS)
    expect(accountsOf(cash)).toEqual([['a', 'Cash A', null], ['b', 'Cash A', null]])
  })

  it('several accounts go over the lines in the order of the receipt; a cent off is refused', () => {
    const split = withAccounts(state, [{ account_id: 'Vouchers', cents: 6000 }, { account_id: 'Cash A', cents: 972 }], receipt, ACCOUNTS)
    // Cash A pays Irene's own lines first (the first of the receipt), Vouchers the rest.
    expect(accountsOf(split)).toEqual([
      ['a', 'Vouchers', null],
      ['b', null, [{ account_id: 'Cash A', amount: 9.72 }, { account_id: 'Vouchers', amount: 40.28 }]],
    ])
    expect(withAccounts(state, [{ account_id: 'Vouchers', cents: 6000 }, { account_id: 'Cash A', cents: 971 }], receipt, ACCOUNTS)).toBeNull()
  })

  it('the field starts on what paid it now', () => {
    expect(purchaseChoice(receipt, ACCOUNTS)).toEqual({ payer: 'irene', list: [] })
    expect(purchaseChoice([row('a', 5, 'irene', 'Bank A'), row('b', 6, 'joint', 'Joint bank')], ACCOUNTS)).toEqual({ payer: 'mixed', list: [] })
    expect(purchaseChoice([row('a', 5, 'joint', 'Cash A')], ACCOUNTS)).toEqual({ payer: 'joint', list: [{ account_id: 'Cash A' }] })
    expect(purchaseChoice([row('a', 5, 'joint', 'Cash A'), row('b', 6, 'joint', 'Vouchers')], ACCOUNTS)).toEqual({ payer: 'joint', list: [{ account_id: 'Cash A', text: '5.00' }, { account_id: 'Vouchers', text: '6.00' }] })
    expect(purchaseChoice([row('a', 5, 'joint', null)], ACCOUNTS)).toBeNull()
  })

  it('says it in words, singular with 1', () => {
    expect([accountLine(1), accountLine(3)]).toEqual(['The 1 expense of this purchase is paid from here.', 'The 3 expenses of this purchase are paid from here.'])
    expect(accountToast(2, [row('a', 5, 'joint', 'Cash A'), row('b', 6, 'joint', 'Vouchers')], ACCOUNTS)).toBe('From account changed for 2 expenses of this purchase · Cash A €5.00 · Vouchers €6.00')
    expect(accountToast(1, [row('a', 5, 'irene', 'Bank A')], ACCOUNTS)).toBe('From account changed for 1 expense of this purchase · the main account')
  })
})

describe('orders: one account per order or order group (K335)', () => {
  const order = (id, extra = {}) => ({ id, item_name: id, price: 5, shop_id: 'shop', order_date: '2027-01-10', paid_by: 'irene', account_id: 'Bank A', group_id: null, expense_id: `x-${id}`, created_at: id, ...extra })

  it('an order without its own is on the main account of its payer; none before the start', () => {
    expect(orderAccount(order('a', { account_id: null }), ACCOUNTS)).toBe('Bank A')
    expect(orderAccount(order('a', { order_date: '2026-12-31' }), ACCOUNTS)).toBeNull()
    expect(orderAccount(order('a'))).toBeNull()
  })

  it('its expense gets the account, and follows when it changes', () => {
    expect(expenseRowForOrder(order('a')).account_id).toBe('Bank A')
    expect(expenseRowForOrder(order('a', { account_id: null }))).not.toHaveProperty('account_id')
    expect(expensePatchForOrder(order('a'), order('a', { account_id: 'Cash A' }))).toEqual({ account_id: 'Cash A' })
    expect(expensePatchForOrder(order('a'), order('a', { price: 6 }))).toEqual({ amount: 6 })
  })

  it('only orders of the same account can be one order', () => {
    const a = order('a')
    const main = order('b', { account_id: null })
    const cash = order('c', { account_id: 'Cash A' })
    expect(joinCandidates([a, main, cash], { shopId: 'shop', orderDate: '2027-01-10', paidBy: 'irene' }, null, ACCOUNTS).map((c) => c.key)).toEqual(['a', 'b'])
    expect(joinCandidates([a, main, cash], { shopId: 'shop', orderDate: '2027-01-10', paidBy: 'irene', accountId: 'Cash A' }, null, ACCOUNTS).map((c) => c.key)).toEqual(['c'])
    expect(groupingPlan([a, cash], [a, main, cash], () => null, ACCOUNTS).problem).toBe('Only orders paid from the same account can be one order — these are paid from Bank A and Cash A.')
    expect(groupingPlan([a, main], [a, main, cash], () => null, ACCOUNTS)).toMatchObject({ newGroup: true })
    // Without accounts nothing is compared.
    expect(groupingPlan([a, cash], [a, main, cash]).newGroup).toBe(true)
  })

  it('the group moves together, and the Undo gives each order and expense its own back', () => {
    const members = [order('a'), order('b', { account_id: null, expense_id: null })]
    const entries = accountEntries(members, { place: { order_date: '2027-01-12', paid_by: 'akbar' }, accountId: 'Cash A' }, ACCOUNTS, new Map([['x-a', 'Vouchers']]))
    expect(entries).toEqual([
      { order_id: 'a', was: 'Bank A', account_id: 'Cash A', expense_was: 'Vouchers', expense_account_id: 'Cash A' },
      { order_id: 'b', was: null, account_id: 'Cash A', expense_was: null, expense_account_id: 'Cash A' },
    ])
    expect(undoAccountEntries(entries)[0]).toEqual({ order_id: 'a', was: 'Cash A', account_id: 'Bank A', expense_was: 'Cash A', expense_account_id: 'Vouchers' })
    expect(accountEntries(members, { place: { order_date: '2026-12-12', paid_by: 'akbar' }, accountId: 'Cash A' }, ACCOUNTS, new Map())[0].account_id).toBeNull()
  })
})
