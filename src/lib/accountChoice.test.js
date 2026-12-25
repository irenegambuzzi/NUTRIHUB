import { describe, expect, it } from 'vitest'
import { MIXED, addPayment, choiceOf, pickAccount, removePayment, resolveChoice, savedAccount, savedLines, typeAmount } from './accountChoice'
import { ACCOUNT_MISSING } from './accounts'

// The "From account" of a form (plan 9U). Every name and amount is made up.
const S = '2027-01-01'
const account = (id, owner_code, extra = {}) => ({ id, name: id, owner_code, kind: 'bank', is_main: false, opening_date: S, opening_amount: 0, sort: 0, archived_at: null, ...extra })
const ACCOUNTS = [
  account('Bank A', 'irene', { is_main: true }),
  account('Cash A', 'irene', { kind: 'cash' }),
  account('Bank B', 'akbar', { is_main: true }),
  account('Joint bank', 'joint', { is_main: true }),
  account('Vouchers', 'joint', { kind: 'voucher' }),
  account('Old', 'irene', { archived_at: '2027-02-01T00:00:00Z' }),
]
const see = (state, more = {}) => resolveChoice(state, { accounts: ACCOUNTS, day: '2027-01-10', payer: 'irene', totalCents: 6972, ...more })
const ids = (now) => now.list.map((r) => r.account_id)

describe('what the field shows', () => {
  it('nothing before accounts start or without any: nothing is saved either', () => {
    for (const more of [{ day: '2026-12-31' }, { accounts: [] }, { day: '' }]) {
      const now = see(null, more)
      expect(now.shown).toBe(false)
      expect(savedAccount(now, ACCOUNTS)).toEqual({})
      expect(savedLines(now, [{ cents: 1, payer: 'irene' }], ACCOUNTS)).toEqual({ lines: [{}], payments: null })
    }
  })

  it("starts on the payer's main account and follows the payer; no payer yet: it asks", () => {
    expect(ids(see(null))).toEqual(['Bank A'])
    expect(ids(see(null, { payer: 'akbar' }))).toEqual(['Bank B'])
    expect(see(null, { payer: '' })).toMatchObject({ list: [{ account_id: '' }], problem: ACCOUNT_MISSING })
    expect(savedAccount(see(null), ACCOUNTS)).toEqual({ account_id: 'Bank A', account_parts: null })
  })

  it('another payer moves a chosen account to their main one; back again shows the choice', () => {
    const state = pickAccount(see(null), 0, 'Cash A', 'irene')
    expect(ids(see(state))).toEqual(['Cash A'])
    expect(ids(see(state, { payer: 'joint' }))).toEqual(['Joint bank'])
    expect(ids(see(state))).toEqual(['Cash A'])
  })

  it('an account chosen before the payer stays', () => {
    const state = pickAccount(see(null, { payer: '' }), 0, 'Cash A', '')
    expect(ids(see(state))).toEqual(['Cash A'])
  })

  it('several accounts and another payer: empty, to be chosen again', () => {
    const state = choiceOf({ amount: 69.72, account_parts: [{ account_id: 'Vouchers', amount: 60 }, { account_id: 'Bank A', amount: 9.72 }] }, 'irene')
    expect(ids(see(state))).toEqual(['Vouchers', 'Bank A'])
    expect(see(state).problem).toBe('')
    expect(see(state, { payer: 'akbar' })).toMatchObject({ many: false, list: [{ account_id: '' }], problem: ACCOUNT_MISSING })
  })

  it('an archived account is only there for an entry that has it', () => {
    const state = choiceOf({ amount: 5, account_id: 'Old' }, 'irene')
    expect(ids(see(state))).toEqual(['Bank A'])
    expect(ids(see(state, { keep: ['Old'] }))).toEqual(['Old'])
  })

  it('mixed payers: each on their own main account until one is chosen', () => {
    const now = see(null, { payer: MIXED, each: true })
    expect(now).toMatchObject({ each: true, list: [], problem: '' })
    expect(savedLines(now, [{ cents: 100, payer: 'irene' }, { cents: 200, payer: 'joint' }], ACCOUNTS)).toEqual({ lines: [{}, {}], payments: null })
    const one = see(pickAccount(now, 0, 'Cash A', MIXED), { payer: MIXED, each: true })
    expect(one).toMatchObject({ each: false })
    expect(ids(one)).toEqual(['Cash A'])
    expect(see(pickAccount(one, 0, '', MIXED), { payer: MIXED, each: true })).toMatchObject({ each: true, list: [] })
  })
})

describe('"+ Add payment"', () => {
  // 60.00 + 1.88 + 7.84 = 69.72 (plan 9U, K9).
  const three = () => {
    let state = addPayment(see(pickAccount(see(null), 0, 'Vouchers', 'irene')), 6972, 'irene')
    state = typeAmount(see(state), 0, '60', 'irene')
    state = pickAccount(see(state), 1, 'Cash A', 'irene')
    state = typeAmount(see(state), 1, '1,88', 'irene')
    state = addPayment(see(state), 6972, 'irene')
    return pickAccount(see(state), 2, 'Bank A', 'irene')
  }

  it('the new row takes what is left and follows it until it is typed', () => {
    const now = see(three())
    expect(now.list.map((r) => [r.account_id, r.text, r.cents])).toEqual([['Vouchers', '60', 6000], ['Cash A', '1,88', 188], ['Bank A', '7.84', 784]])
    expect([now.many, now.problem, now.assign]).toEqual([true, '', ''])
    expect(see(three(), { totalCents: 7000 }).list[2].cents).toBe(812)
  })

  it('a cent too little or too much is said and is a problem', () => {
    const typed = typeAmount(see(three()), 2, '7,84', 'irene')
    expect(see(typed).problem).toBe('')
    expect(see(typed, { totalCents: 6973 })).toMatchObject({ assign: '€0.01 left to assign', problem: '€0.01 left to assign' })
    expect(see(typed, { totalCents: 6971 })).toMatchObject({ assign: '€0.01 too much', problem: '€0.01 too much' })
  })

  it('the same account twice, no account or no amount: refused', () => {
    expect(see(pickAccount(see(three()), 2, 'Vouchers', 'irene')).problem).toMatch(/twice/)
    expect(see(addPayment(see(null), 6972, 'irene')).problem).toMatch(/account of every payment/)
    expect(see(typeAmount(see(three()), 0, 'abc', 'irene')).problem).toMatch(/above 0/)
  })

  it('removing down to one row is one account again', () => {
    let state = removePayment(see(three()), 2, 'irene')
    expect(ids(see(state))).toEqual(['Vouchers', 'Cash A'])
    state = removePayment(see(state), 0, 'irene')
    expect(state).toEqual({ payer: 'irene', list: [{ account_id: 'Cash A' }] })
  })

  it('one expense gets its parts; a receipt its lines and the payments to check', () => {
    const now = see(three())
    expect(savedAccount(now, ACCOUNTS)).toEqual({ account_id: null, account_parts: [{ account_id: 'Vouchers', amount: 60 }, { account_id: 'Cash A', amount: 1.88 }, { account_id: 'Bank A', amount: 7.84 }] })
    const lines = [{ cents: 5000, payer: 'irene' }, { cents: 1972, payer: 'irene' }]
    const saved = savedLines(now, lines, ACCOUNTS)
    expect(saved.payments).toEqual([{ account_id: 'Vouchers', amount: 60 }, { account_id: 'Cash A', amount: 1.88 }, { account_id: 'Bank A', amount: 7.84 }])
    expect(saved.lines.map((l, i) => (l.account_parts ?? []).reduce((s, p) => s + Math.round(p.amount * 100), 0) || (l.account_id ? lines[i].cents : 0))).toEqual([5000, 1972])
    expect(() => savedLines(now, [{ cents: 1, payer: 'irene' }], ACCOUNTS)).toThrow(/add up/)
  })
})
