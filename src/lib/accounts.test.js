import { describe, expect, it } from 'vitest'
import {
  accountLimits, canArchive, canDelete, firstUse, ownerProblem,
  NOT_READ_YET, VOUCHER_NO_TRANSFER, inTransfers, kindProblem, transferChoices, transferMainOn,
  accountList, accountTransferProblem, amountDayProblem, isUsed, newAccountDay,
  accountChoices, accountMovements, accountOf, accountProblem, accountTransferText, accountsStart, adjustedLabel, assignText, balancesOn, changedAccount,
  correctionMonths, debtText, debtsOf, euroText, hasAccountsOn, lastCheckText, mainAccountOn, movementsIn, paymentsOf, paymentsProblem, paymentsText,
  piecesOf, signedText, splitPayments, toCents, totalOn, withAmount, withoutAccount, withoutAccountText,
} from './accounts'
import { balanceCents, bankCard, countsInBank, leftoverCard } from './leftover'
import { personalExpenses } from './sharedParts'

const S = '2027-01-01'
const account = (id, owner_code, extra = {}) => ({ id, name: id, owner_code, kind: 'bank', is_main: false, opening_date: S, opening_amount: 0, sort: 0, archived_at: null, ...extra })
const BANK_A = account('Bank A', 'irene', { is_main: true, opening_amount: 700 })
const CASH_A = account('Cash A', 'irene', { kind: 'cash' })
const WALLET_A = account('Wallet A', 'irene', { kind: 'wallet', opening_amount: 7.5, sort: 1 })
const BANK_B = account('Bank B', 'akbar', { is_main: true })
const JOINT = account('Joint bank', 'joint', { is_main: true })
const VOUCHERS = account('Vouchers', 'joint', { kind: 'voucher', opening_amount: 80 })
const ALL = [VOUCHERS, JOINT, BANK_B, WALLET_A, CASH_A, BANK_A]
const NONE = { expenses: [], income: [], transfers: [], entries: [] }
const part = (a, amount) => ({ account_id: a.id, amount })
let next = 0
const expense = (amount, paid_by, a, expense_date = '2027-01-10', extra = {}) => ({ id: `e${++next}`, amount, paid_by, expense_date, account_id: Array.isArray(a) ? null : a?.id ?? null, account_parts: Array.isArray(a) ? a : null, ...extra })
const income = (amount, received_by, a, income_date = '2027-01-10', extra = {}) => ({ id: `i${++next}`, amount, received_by, income_date, account_id: a?.id ?? null, ...extra })
const transfer = (amount, from, to, transfer_date = '2027-01-10', extra = {}) => ({ id: `t${++next}`, amount, from_account: from?.id ?? null, to_account: to?.id ?? null, from_code: from?.owner_code ?? null, to_code: to?.owner_code ?? null, transfer_date, ...extra })
const entry = (kind, amount, a, entry_date = '2027-01-10', note = 'x') => ({ id: `x${++next}`, kind, amount, account_id: a.id, entry_date, note })

describe('the start and what a form offers', () => {
  it('S is the earliest opening date, read from the accounts; before it (or without accounts) there is no account', () => {
    expect(accountsStart([])).toBeNull()
    expect(accountsStart(undefined)).toBeNull()
    expect(accountsStart([account('x', 'irene', { opening_date: '2027-03-01' }), BANK_A])).toBe(S)
    expect([hasAccountsOn(ALL, '2026-12-31'), hasAccountsOn(ALL, S), hasAccountsOn([], S), hasAccountsOn(ALL, '')]).toEqual([false, true, false, false])
  })

  it('per owner, the main one first; archived and not open yet left out — unless the entry has it already', () => {
    const late = account('Late', 'akbar', { opening_date: '2027-02-01' })
    const old = account('Old', 'akbar', { archived_at: '2027-02-01T00:00:00Z' })
    const names = (day, keep) => accountChoices([...ALL, late, old], day, keep).map((g) => [g.code, g.accounts.map((a) => a.name)])
    expect(names('2027-01-31')).toEqual([['irene', ['Bank A', 'Cash A', 'Wallet A']], ['akbar', ['Bank B']], ['joint', ['Joint bank', 'Vouchers']]])
    expect(names('2027-02-01', ['Old'])[1]).toEqual(['akbar', ['Bank B', 'Late', 'Old']])
    expect(accountChoices(ALL, '2026-12-31')).toEqual([])
  })

  it('accountOf says what the database will save: nothing before S, what was chosen, else the main account open that day', () => {
    const late = [account('Late', 'akbar', { is_main: true, opening_date: '2027-02-01' }), BANK_A]
    expect(accountOf({ day: '2026-12-31', payer: 'irene', account_id: 'Cash A' }, ALL)).toEqual({ account_id: null, account_parts: null })
    expect(accountOf({ day: S, payer: 'akbar' }, ALL)).toEqual({ account_id: 'Bank B', account_parts: null })
    expect(accountOf({ day: S, payer: 'joint', account_id: 'Cash A' }, ALL)).toEqual({ account_id: 'Cash A', account_parts: null })
    expect(accountOf({ day: S, payer: 'joint', account_parts: [part(CASH_A, 1), part(JOINT, 2)] }, ALL).account_id).toBeNull()
    expect(accountOf({ day: S, payer: 'akbar' }, late).account_id).toBeNull()
    expect(accountOf({ day: S, payer: 'shared' }, ALL).account_id).toBeNull()
    expect(mainAccountOn(ALL, 'joint', S)).toBe(JOINT)
  })
})

describe('one receipt from several accounts', () => {
  const pay = (...list) => list.map(([a, cents]) => ({ account_id: a.id, cents }))
  const perAccount = (split, lines) => {
    const out = {}
    split.forEach((s, i) => piecesOf({ ...s, amount: lines[i].cents / 100 }).forEach((p) => (out[p.account_id] = (out[p.account_id] ?? 0) + p.cents)))
    return out
  }

  it('69.72 = 60.00 + 1.88 + 7.84: whole lines keep one account, only the cut ones are split; 69.71 or 69.73: nothing', () => {
    const lines = [{ cents: 4000, payer: 'joint' }, { cents: 0, payer: 'joint' }, { cents: 2100, payer: 'joint' }, { cents: 872, payer: 'joint' }]
    const split = splitPayments(lines, pay([VOUCHERS, 6000], [BANK_A, 188], [BANK_B, 784]), ALL)
    expect(split).toEqual([
      { account_id: 'Vouchers', account_parts: null },
      { account_id: null, account_parts: null },
      { account_id: null, account_parts: [part(VOUCHERS, 20), part(BANK_A, 1)] },
      { account_id: null, account_parts: [part(BANK_A, 0.88), part(BANK_B, 7.84)] },
    ])
    expect(perAccount(split, lines)).toEqual({ Vouchers: 6000, 'Bank A': 188, 'Bank B': 784 })
    for (const last of [783, 785]) expect(splitPayments(lines, pay([VOUCHERS, 6000], [BANK_A, 188], [BANK_B, last]), ALL)).toBeNull()
  })

  it('an account first pays the lines that are its owner\'s cost, then in the order of the receipt', () => {
    const lines = [{ cents: 500, payer: 'joint' }, { cents: 300, payer: 'irene' }, { cents: 200, payer: 'akbar' }]
    expect(splitPayments(lines, pay([BANK_A, 300], [JOINT, 700]), ALL).map((s) => s.account_id)).toEqual(['Joint bank', 'Bank A', 'Joint bank'])
    expect(splitPayments(lines, pay([BANK_A, 400], [BANK_B, 600]), ALL)).toEqual([
      { account_id: null, account_parts: [part(BANK_A, 1), part(BANK_B, 4)] },
      { account_id: 'Bank A', account_parts: null },
      { account_id: 'Bank B', account_parts: null },
    ])
  })

  it('any receipt: per line and per account exact to the cent', () => {
    const random = seeded(7)
    for (let n = 0; n < 500; n++) {
      const lines = Array.from({ length: 1 + random(12) }, () => ({ cents: random(5) ? 1 + random(3000) : 0, payer: ['irene', 'akbar', 'joint'][random(3)] }))
      const total = lines.reduce((s, l) => s + l.cents, 0)
      if (!total) continue
      let left = total
      const typed = []
      for (const a of ALL.slice(0, 1 + random(ALL.length))) {
        const cents = Math.min(left, 1 + random(total))
        if (cents) typed.push({ account_id: a.id, cents })
        left -= cents
      }
      if (left) typed[0].cents += left
      const split = splitPayments(lines, typed, ALL)
      expect(perAccount(split, lines)).toEqual(Object.fromEntries(typed.map((p) => [p.account_id, p.cents])))
      split.forEach((s, i) => {
        const pieces = piecesOf({ ...s, amount: lines[i].cents / 100 })
        expect(pieces.reduce((sum, p) => sum + p.cents, 0)).toBe(lines[i].cents)
        expect(Boolean(s.account_parts)).toBe(pieces.length > 1)
        expect(pieces.every((p) => p.cents > 0) || !lines[i].cents).toBe(true)
      })
    }
  })

  it('another amount: the difference goes to the line\'s account, on a cut line to the biggest part', () => {
    const cut = expense(10, 'joint', [part(VOUCHERS, 6), part(BANK_A, 4)])
    expect(withAmount(cut, 12.5).account_parts).toEqual([part(VOUCHERS, 8.5), part(BANK_A, 4)])
    expect(withAmount(cut, 9).account_parts).toEqual([part(VOUCHERS, 5), part(BANK_A, 4)])
    expect(withAmount(cut, 3)).toEqual({ account_id: 'Bank A', account_parts: null })
    expect(withAmount(expense(10, 'joint', JOINT), 11)).toEqual({ account_id: 'Joint bank', account_parts: null })
    expect(changedAccount(cut, { amount: 12.5, ...withAmount(cut, 12.5) })).toBe('Vouchers')
    expect(changedAccount(expense(10, 'joint', JOINT), { ...expense(11, 'joint', JOINT) })).toBe('Joint bank')
  })

  it('the texts of "+ Add payment"', () => {
    expect([assignText(6652, 6972), assignText(6973, 6972), assignText(6972, 6972)]).toEqual(['€3.20 left to assign', '€0.01 too much', ''])
    const cents = (text) => toCents(Number(text.replace(',', '.')))
    const typed = (...list) => list.map(([a, text]) => ({ account_id: a?.id ?? '', text }))
    expect(paymentsProblem(typed([VOUCHERS, '60'], [BANK_A, '9,72']), 6972, cents)).toBe('')
    expect(paymentsProblem(typed([VOUCHERS, '60'], [BANK_A, '9,71']), 6972, cents)).toBe('€0.01 left to assign')
    expect(paymentsProblem(typed([VOUCHERS, '60'], [null, '9,72']), 6972, cents)).toContain('Choose the account')
    expect(paymentsProblem(typed([VOUCHERS, '60'], [VOUCHERS, '9,72']), 6972, cents)).toContain('there twice')
    expect(paymentsProblem(typed([VOUCHERS, '69,72'], [BANK_A, '0']), 6972, cents)).toContain('above 0')
  })

  it('what a purchase shows: nothing for the payer\'s main account, else its payments added up per account', () => {
    expect(paymentsText([expense(3, 'irene', BANK_A), expense(4, 'irene', BANK_A)], ALL)).toBe('')
    expect(paymentsText([expense(3, 'joint', BANK_A)], ALL)).toBe('From Bank A')
    expect(paymentsText([expense(3, 'irene', CASH_A)], ALL)).toBe('From Cash A')
    expect(paymentsText([expense(40, 'joint', VOUCHERS), expense(29.72, 'joint', [part(VOUCHERS, 20), part(BANK_A, 9.72)])], ALL)).toBe('From Vouchers €60.00 · Bank A €9.72')
    expect(paymentsText([expense(3, 'irene', null, '2026-12-01')], ALL)).toBe('')
    expect(paymentsText([expense(3, 'irene', BANK_A)], [])).toBe('')
    expect(paymentsOf([expense(3, 'irene', BANK_A), expense(4, 'irene', BANK_A)])).toEqual([{ account_id: 'Bank A', cents: 700 }])
  })
})

describe('balances, debts, corrections', () => {
  it('a bridge: 402.00 to Wallet A, 400.00 and 2.00 spent from it: back at 7.50, and nothing says it should be 0', () => {
    const rows = { ...NONE, transfers: [transfer(402, BANK_A, WALLET_A, '2027-01-15')], expenses: [expense(400, 'irene', WALLET_A, '2027-01-15'), expense(2, 'irene', WALLET_A, '2027-01-16')] }
    expect(balancesOn(ALL, rows, '2027-01-14').get('Wallet A')).toBe(750)
    expect(balancesOn(ALL, rows, '2027-01-15').get('Wallet A')).toBe(950)
    expect(balancesOn(ALL, rows, '2027-01-16').get('Wallet A')).toBe(750)
    expect(balancesOn(ALL, rows).get('Bank A')).toBe(29800)
  })

  it('no opening balance: no number (null), never 0; the total counts only accounts that have started', () => {
    const list = [account('New', 'irene', { opening_amount: null }), account('Later', 'irene', { opening_date: '2027-06-01', opening_amount: 50 }), BANK_A]
    const at = balancesOn(list, NONE, '2027-01-31')
    expect([at.get('New'), at.get('Bank A')]).toEqual([null, 70000])
    expect(totalOn(list, at, '2027-01-31')).toBe(70000)
    expect(totalOn(list, at, '2027-06-01')).toBe(75000)
  })

  it('debts: a cost paid from another\'s account, income in another\'s account, net per pair, up to today; a transfer is none; settled in part', () => {
    const rows = { expenses: [expense(50, 'joint', BANK_A)], income: [], settlements: [] }
    expect(debtsOf(ALL, rows, '2027-01-31').map(debtText)).toEqual(['Joint owes Irene €50.00'])
    expect(debtsOf(ALL, rows, '2027-01-09')).toEqual([])
    const more = {
      expenses: [...rows.expenses, expense(20, 'irene', JOINT), expense(12, 'akbar', [part(BANK_A, 5), part(BANK_B, 7)]), expense(9, 'shared', BANK_A), expense(99, 'joint', null, '2026-12-01')],
      income: [income(30, 'irene', JOINT), income(4, 'akbar', BANK_B)],
      settlements: [{ settle_date: '2027-01-20', debtor_code: 'joint', creditor_code: 'irene', amount: 25 }],
    }
    // Joint → Irene: 50 − 20 + 30 − 25.
    expect(debtsOf(ALL, more, '2027-01-31').map(debtText)).toEqual(['Joint owes Irene €35.00', 'Akbar owes Irene €5.00'])
    expect(debtsOf([], more, '2027-01-31')).toEqual([])
  })

  it('entries without an account: since S only, a starting balance is none; which ones the main accounts can fill', () => {
    const rows = {
      expenses: [expense(1, 'irene', null), expense(1, 'shared', null), expense(1, 'irene', null, '2026-12-31'), expense(1, 'irene', BANK_A)],
      income: [income(1, 'akbar', null)],
      transfers: [{ ...transfer(1, BANK_A, null), to_code: 'joint' }, { id: 't', transfer_date: '2027-01-02', from_code: null, to_code: 'joint', amount: 5 }],
    }
    expect(withoutAccount(ALL, rows)).toMatchObject({ count: 4, fillable: 3 })
    expect([withoutAccountText(1), withoutAccountText(4)]).toEqual(['1 entry has no account yet', '4 entries have no account yet'])
    expect(withoutAccount([], rows).count).toBe(0)
  })

  it('corrections per calendar month, minus and plus apart, expired vouchers not among them', () => {
    const entries = [entry('correction', -7.3, BANK_A, '2027-01-05'), entry('correction', -10, CASH_A, '2027-01-20'), entry('correction', 4, CASH_A, '2026-12-20'), entry('expired', -30, VOUCHERS, '2027-01-21')]
    expect(correctionMonths(entries, '2027-01-31').map((m) => m.text)).toEqual(['Corrections in January: 2 · −€17.30 · +€0.00', 'Corrections in December 2026: 1 · −€0.00 · +€4.00'])
    expect(correctionMonths(entries, '2027-02-01')[0].text).toBe('Corrections in February: 0 · −€0.00 · +€0.00')
    expect(correctionMonths([entries[3]], '2027-02-01')).toEqual([])
  })

  it('the movements of an account: newest first, a purchase as one line, a day to start from', () => {
    const rows = {
      expenses: [expense(5, 'joint', VOUCHERS, '2027-01-10', { trip_id: 'p', shop_id: 's' }), expense(8, 'joint', [part(VOUCHERS, 3), part(BANK_A, 5)], '2027-01-10', { trip_id: 'p', shop_id: 's' }), expense(2, 'joint', VOUCHERS, '2027-01-12', { description: 'Milk' })],
      income: [income(9, 'joint', VOUCHERS, '2027-01-11', { source: 'Refund' })],
      transfers: [transfer(4, VOUCHERS, BANK_A, '2027-01-13'), transfer(6, BANK_A, VOUCHERS, '2027-01-14', { id: 'back' })],
      entries: [entry('expired', -1, VOUCHERS, '2027-01-15', null), entry('correction', -2, BANK_A, '2027-01-15')],
      settlements: [{ transfer_id: 'back' }],
    }
    const list = accountMovements(VOUCHERS, rows, ALL, { shopName: (id) => (id ? 'Shop' : null) })
    expect(list.map((m) => [m.day, m.text, m.cents, m.count])).toEqual([
      ['2027-01-15', 'Vouchers expired', -100, 1],
      ['2027-01-14', 'Settlement from Bank A', 600, 1],
      ['2027-01-13', 'Transfer to Bank A', -400, 1],
      ['2027-01-12', 'Milk', -200, 1],
      ['2027-01-11', 'Refund', 900, 1],
      ['2027-01-10', 'Shop', -800, 2],
    ])
    expect(list.reduce((s, m) => s + m.cents, 8000)).toBe(balancesOn(ALL, rows).get('Vouchers'))
    expect(accountMovements(VOUCHERS, rows, ALL, { since: '2027-01-13' })).toHaveLength(3)
  })

  it('texts and the account form', () => {
    expect([euroText(-1730), signedText(1200), signedText(0), signedText(-5)]).toEqual(['−€17.30', '+€12.00', '€0.00', '−€0.05'])
    expect(lastCheckText(BANK_A)).toBe('')
    expect(lastCheckText({ last_check_date: '2027-01-05', last_check_diff: 0 })).toBe('Last check 05/01/2027 · matches')
    expect(lastCheckText({ last_check_date: '2027-01-05', last_check_diff: -3.2 })).toBe('Last check 05/01/2027 · corrected −€3.20')
    expect(accountTransferText(transfer(1, BANK_A, WALLET_A), ALL)).toBe('Bank A → Wallet A')
    expect(accountTransferText({ from_code: null, to_code: 'joint' }, ALL)).toBe('Starting balance → Joint')
    expect(adjustedLabel(S)).toBe('Adjusted to bank 01/01')
    const form = { name: 'Bank C', owner: 'irene', openingDate: S, dateOk: true, amountText: '', amount: NaN }
    expect(accountProblem(form, ALL)).toBe('')
    expect(accountProblem({ ...form, name: ' bank a' }, ALL)).toContain('already')
    expect(accountProblem({ ...form, name: 'Bank A' }, ALL, 'Bank A')).toBe('')
    expect(accountProblem({ ...form, name: ' ' }, ALL)).toContain('name')
    expect(accountProblem({ ...form, owner: '' }, ALL)).toContain('whose')
    expect(accountProblem({ ...form, dateOk: false }, ALL)).toContain('date')
    expect(accountProblem({ ...form, amountText: 'x' }, ALL)).toContain('number')
  })
})

// ── The top card ──────────────────────────────────────────────────

// A small repeatable random: random(n) → 0 … n−1.
function seeded(seed) {
  let x = seed
  return (n) => {
    x = (x * 1103515245 + 12345) % 2147483648
    return Math.floor((x / 2147483648) * n)
  }
}
const dayAfter = (day, n = 1) => {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}
const DAY_OF = { expenses: 'expense_date', income: 'income_date', transfers: 'transfer_date', entries: 'entry_date' }
const only = (rows, wanted) => Object.fromEntries(Object.entries(DAY_OF).map(([k, column]) => [k, rows[k].filter((r) => wanted(r[column]))]))

// The card as Money works it out: the tiles from the pills, the rest from
// leftoverCard. → { balance (cents), line, moves, available, income, expenses }
function cardOf(accounts, rows, scope, from, to, { today = '2030-01-01', pill = 'month' } = {}) {
  const period = only(rows, (d) => d >= from && d < to)
  const earned = period.income.filter((i) => scope === 'all' || i.received_by === scope).reduce((s, i) => s + toCents(i.amount), 0) / 100
  const spent = personalExpenses(period.expenses, scope).reduce((s, e) => s + toCents(e.amount), 0) / 100
  const start = accountsStart(accounts)
  const [y, m] = from.split('-').map(Number)
  const card = leftoverCard({
    view: { pill, from: y * 12 + m - 1, months: 1 }, incomePerson: scope, expensesPerson: scope, income: earned, expenses: spent,
    before: only(rows, (d) => d < from), transfers: period.transfers,
    bank: { accounts, from, to, today, rows: period, since: start ? only(rows, (d) => d >= start) : null },
  })
  return { ...card, balance: balanceCents({ ...card, income: earned, expenses: spent }), income: earned, expenses: spent }
}
const linesOf = (card) => (card.moves?.lines ?? []).map((l) => `${l.text} ${signedText(toCents(l.amount))}`)
const inAccounts = (accounts, rows, scope, day) => {
  const own = accounts.filter((a) => scope === 'all' || a.owner_code === scope)
  return totalOn(own, balancesOn(own, rows, day), day)
}

describe('the "Accounts" section', () => {
  it('the list of the period: old transfers too, a settlement with its transfer or as a deposit, corrections, expired; newest first', () => {
    const old = { id: 'old', amount: 5, from_code: 'irene', to_code: 'joint', transfer_date: '2026-12-20' }
    const plain = transfer(300, BANK_A, JOINT, '2027-01-05')
    const paid = transfer(20, JOINT, BANK_A, '2027-01-20')
    const settled = { id: 's1', transfer_id: paid.id, settle_date: '2027-01-20', amount: 20, debtor_code: 'joint', creditor_code: 'irene' }
    const deposit = { id: 's2', transfer_id: null, settle_date: '2027-01-21', amount: 30, debtor_code: 'joint', creditor_code: 'irene' }
    const rows = { transfers: [old, plain, paid], settlements: [settled, deposit], entries: [entry('correction', -2, CASH_A, '2027-01-10'), entry('expired', -16, VOUCHERS, '2027-02-01')] }
    expect(accountList(rows, S, '2027-02-01').map((x) => [x.kind, x.cents])).toEqual([['deposit', 3000], ['settlement', 2000], ['correction', -200], ['transfer', 30000]])
    expect(accountList(rows, S, '2027-02-01')[1].settlement).toBe(settled)
    expect(accountList(rows, '2026-12-01', S).map((x) => x.row.id)).toEqual(['old'])
    expect(accountList({}, S, '2027-02-01')).toEqual([])
  })

  it('used: any row or order with the account, also part of one', () => {
    const rows = { ...NONE, expenses: [expense(3, 'joint', [part(CASH_A, 1), part(JOINT, 2)])] }
    expect([isUsed(CASH_A, rows), isUsed(WALLET_A, rows), isUsed(WALLET_A, rows, [{ account_id: WALLET_A.id }])]).toEqual([true, false, true])
  })

  it('vouchers are never a side of a transfer or a settlement (K341)', () => {
    const names = (list, keep) => transferChoices(list, S, keep).map((g) => [g.code, g.accounts.map((a) => a.name)])
    expect(names(ALL)).toEqual([['irene', ['Bank A', 'Cash A', 'Wallet A']], ['akbar', ['Bank B']], ['joint', ['Joint bank']]])
    // Also when an old transfer has them, and with nothing else to offer.
    expect(names(ALL, ['Vouchers'])[2]).toEqual(['joint', ['Joint bank']])
    const only = [BANK_A, { ...VOUCHERS, is_main: true }]
    expect(names(only)).toEqual([['irene', ['Bank A']]])
    // An expense and an income still offer them.
    expect(accountChoices(only, S).map((g) => g.code)).toEqual(['irene', 'joint'])
    expect([transferMainOn(only, 'joint', S), transferMainOn(only, 'irene', S), transferMainOn(ALL, 'joint', S)]).toEqual([null, BANK_A, JOINT])
    const values = { from: 'Bank A', to: 'Joint bank', amountText: '5', amount: 5, date: S, dateOk: true }
    const why = (changes) => accountTransferProblem({ ...values, ...changes }, { today: S, accounts: ALL })
    expect([why({}), why({ from: 'Vouchers' }), why({ to: 'Vouchers' })]).toEqual(['', VOUCHER_NO_TRANSFER, VOUCHER_NO_TRANSFER])
    expect([inTransfers(BANK_A, [transfer(1, BANK_A, JOINT)]), inTransfers(JOINT, [transfer(1, BANK_A, JOINT)]), inTransfers(CASH_A, [transfer(1, BANK_A, JOINT)])]).toEqual([true, true, false])
  })

  it('an account in a transfer can\'t become vouchers (K341)', () => {
    const rows = { ...NONE, transfers: [transfer(1, BANK_A, JOINT)] }
    expect(kindProblem(JOINT, 'voucher', rows)).toContain("can't become vouchers")
    expect([kindProblem(CASH_A, 'voucher', rows), kindProblem(JOINT, 'cash', rows), kindProblem(VOUCHERS, 'voucher', null), kindProblem(JOINT, 'voucher', null)]).toEqual(['', '', '', NOT_READ_YET])
  })

  it('"Use the main accounts" never puts a transfer on vouchers (K341)', () => {
    const accounts = [BANK_A, { ...VOUCHERS, is_main: true }]
    const bare = transfer(5, null, null, '2027-01-10', { from_code: 'irene', to_code: 'joint' })
    expect(withoutAccount(accounts, { ...NONE, transfers: [bare] })).toMatchObject({ count: 1, intoVouchers: 1 })
    expect(withoutAccount(ALL, { ...NONE, transfers: [bare] })).toMatchObject({ count: 1, fillable: 1, intoVouchers: 0 })
    expect(withoutAccount(accounts, { ...NONE, expenses: [expense(5, 'joint', null)] })).toMatchObject({ fillable: 1, intoVouchers: 0 })
  })

  it('the first day an account is used: any row, part of one, or an order (K342)', () => {
    const rows = { ...NONE, expenses: [expense(3, 'joint', [part(CASH_A, 1), part(JOINT, 2)], '2027-01-12')], transfers: [transfer(1, BANK_A, JOINT, '2027-01-08')] }
    expect([firstUse(JOINT, rows), firstUse(CASH_A, rows), firstUse(WALLET_A, rows)]).toEqual(['2027-01-08', '2027-01-12', null])
    expect(firstUse(JOINT, rows, [{ account_id: JOINT.id, order_date: '2027-01-03' }])).toBe('2027-01-03')
  })

  it('the owner changes only while nothing uses the account, and never leaves the others without a main one (K342)', () => {
    expect(ownerProblem(CASH_A, 'irene', ALL, true)).toBe('')
    expect(ownerProblem(CASH_A, 'joint', ALL, false)).toBe('')
    expect(ownerProblem(CASH_A, 'joint', ALL, null)).toBe(NOT_READ_YET)
    expect(ownerProblem(CASH_A, 'joint', ALL, true)).toContain("can't change any more")
    expect(ownerProblem(BANK_A, 'joint', ALL, false)).toBe('"Bank A" is the main account: first make another account the main one.')
    expect(ownerProblem(JOINT, 'irene', ALL, false)).toContain('first add another account of Joint (not vouchers)')
    expect(ownerProblem(BANK_B, 'joint', ALL, false)).toBe('')
  })

  it('what can\'t be done with an account says why (K342)', () => {
    const limits = (a, used, balance, list = ALL) => accountLimits(a, list, { used, balance })
    expect([canDelete(CASH_A, ALL, false), canDelete(CASH_A, ALL, true), canDelete(CASH_A, ALL, null), canDelete(BANK_A, ALL, false), canDelete(BANK_B, ALL, false)]).toEqual([true, false, false, false, true])
    expect([canArchive(CASH_A, 0), canArchive(CASH_A, 1), canArchive(CASH_A, null), canArchive(BANK_A, 0)]).toEqual([true, false, false, false])
    expect(limits(CASH_A, false, 0)).toEqual([])
    expect(limits(CASH_A, true, 0)).toEqual(["Entries use it, so it can't be deleted, only archived."])
    expect(limits(CASH_A, false, 5)).toEqual(['It can be archived once its balance is €0.00.'])
    expect(limits(CASH_A, false, null)).toEqual(['To archive it, first set its opening balance.'])
    expect(limits(BANK_A, false, 0)).toEqual(['To archive or delete it, first make another account the main one.'])
    expect(limits(BANK_A, true, 0)[1]).toBe('To archive it, first make another account the main one.')
    expect(limits(BANK_B, false, 0)).toEqual(['To archive it, first add another account of Akbar (not vouchers) and make it the main one.'])
    expect(limits(VOUCHERS, false, 0)).toEqual(["Vouchers can't become the main account."])
    expect(limits({ ...CASH_A, archived_at: 'x' }, true, 0)).toEqual(["Entries use it, so it can't be deleted."])
    expect(limits(CASH_A, null, null)).toHaveLength(1)
  })

  it('a new account starts with the others in their first month, later today', () => {
    expect(newAccountDay([], '2026-12-25')).toBe('2026-12-25')
    expect([newAccountDay(ALL, '2026-12-25'), newAccountDay(ALL, '2027-01-20'), newAccountDay(ALL, '2027-03-01')]).toEqual([S, S, '2027-03-01'])
  })

  it('what stops a transfer, a settlement or expired vouchers', () => {
    const ok = { from: 'a', to: 'b', amountText: '5', amount: 5, date: S, dateOk: true }
    const why = (changes, limits) => accountTransferProblem({ ...ok, ...changes }, { today: S, ...limits })
    expect(why({})).toBe('')
    expect(why({ from: '' })).toBe('Choose the account the money left.')
    expect(why({ to: '' })).toBe('Choose the account the money went to.')
    expect(why({ to: 'a' })).toBe('"From" and "To" must be different.')
    expect(why({ amountText: ' ' })).toBe('Enter the amount.')
    expect(why({ amount: 0 })).toContain('above 0')
    expect(why({ amount: NaN })).toContain('above 0')
    expect([why({}, { limitCents: 499 }), why({}, { limitCents: 500 })]).toEqual(['The debt is only €4.99.', ''])
    expect(why({ dateOk: false })).toBe('Fix the date first (DD/MM/YYYY).')
    expect(why({ date: '2027-01-02' })).toBe('This day is after today.')
    expect(amountDayProblem(ok, { today: S, limitCents: 0, limitText: 'Vouchers has only' })).toBe('Vouchers has only €0.00.')
  })
})

describe('the top card since S', () => {
  it('Irene in January: 700 + 1600 − 900 − 300 − 50 = 1050 = Bank A 1030 + Cash A 20', () => {
    const rows = {
      ...NONE,
      income: [income(1600, 'irene', BANK_A)],
      expenses: [expense(870, 'irene', BANK_A), expense(30, 'irene', CASH_A), expense(50, 'joint', BANK_A)],
      transfers: [transfer(300, BANK_A, JOINT), transfer(50, BANK_A, CASH_A)],
    }
    const list = ALL.filter((a) => a !== WALLET_A)
    const card = cardOf(list, rows, 'irene', S, '2027-02-01')
    expect(card.line).toMatchObject({ amount: 700, month: 'December 2026', word: 'This month' })
    expect(linesOf(card)).toEqual(['Transfers · Irene −€300.00', 'Paid for Joint −€50.00'])
    expect(card.balance).toBe(105000)
    const at = balancesOn(list, rows, '2027-01-31')
    expect([at.get('Bank A'), at.get('Cash A')]).toEqual([103000, 2000])
    // The other side of the same cost: Joint's card.
    const joint = cardOf(list, rows, 'joint', S, '2027-02-01')
    expect(linesOf(joint)).toEqual(['Transfers · Joint +€300.00', 'Paid by Irene +€50.00'])
    expect(joint.balance).toBe(inAccounts(list, rows, 'joint', '2027-01-31'))
    expect(linesOf(cardOf(list, rows, 'all', S, '2027-02-01'))).toEqual([])
    expect(card.available).toEqual({ amount: 1950, percent: 46, over: false })
  })

  it('income in another\'s account, corrections, expired vouchers, an account opened inside the period; the breakdown per person', () => {
    const late = account('Late', 'akbar', { opening_date: '2027-01-20', opening_amount: 15 })
    const list = [...ALL, late]
    const rows = { ...NONE, income: [income(100, 'akbar', BANK_A)], entries: [entry('correction', -3, BANK_A), entry('correction', 1, BANK_A), entry('expired', -30, VOUCHERS)] }
    expect(linesOf(cardOf(list, rows, 'irene', S, '2027-02-01'))).toEqual(['Received for Akbar +€100.00', 'Corrections −€2.00'])
    expect(linesOf(cardOf(list, rows, 'akbar', S, '2027-02-01'))).toEqual(['Received by Irene −€100.00', 'Opening balance · Late +€15.00'])
    const all = cardOf(list, rows, 'all', S, '2027-02-01')
    expect(linesOf(all)).toEqual(['Corrections −€2.00', 'Expired vouchers −€30.00', 'Opening balance · Late +€15.00'])
    expect(all.line.breakdown.map((p) => [p.label, p.amount])).toEqual([['Irene', 707.5], ['Akbar', 0], ['Joint', 80]])
  })

  it('a leftover of 0 or below is counted and shown since S (K337); before S it stays hidden (K166)', () => {
    const list = [account('Bank A', 'irene', { is_main: true, opening_amount: -20 })]
    expect(cardOf(list, NONE, 'irene', S, '2027-02-01')).toMatchObject({ balance: -2000, line: { amount: -20 }, available: null })
    expect(cardOf([account('Bank A', 'irene')], NONE, 'irene', S, '2027-02-01').line.amount).toBe(0)
    const old = { ...NONE, expenses: [expense(5, 'irene', null, '2026-11-03')] }
    expect(cardOf(list, old, 'irene', '2026-12-01', S).line).toBeNull()
    expect(cardOf(list, old, 'irene', '2026-12-01', '2027-02-01').line.amount).toBe(-5)
  })

  it('a period across S: the leftover of before, then "Adjusted to bank 01/01"', () => {
    const rows = {
      ...NONE,
      income: [income(1000, 'irene', null, '2026-11-05'), income(200, 'irene', null, '2026-12-05'), income(100, 'irene', BANK_A)],
      expenses: [expense(400, 'irene', null, '2026-12-06')],
      transfers: [{ id: 'a', transfer_date: '2026-12-07', from_code: 'irene', to_code: 'joint', amount: 50, from_account: null, to_account: null }],
    }
    const card = cardOf(ALL, rows, 'irene', '2026-12-01', '2027-02-01', { pill: 'custom' })
    // Counted before S: 1000 + 200 − 400 − 50 = 750; the bank says 707.50.
    expect(card.line).toMatchObject({ amount: 1000, word: 'This range' })
    expect(linesOf(card)).toEqual(['Transfers · Irene −€50.00', 'Adjusted to bank 01/01 −€42.50'])
    expect(card.balance).toBe(80750)
  })

  it('exactly as before: a period that ends before S, no accounts, or an account without its opening balance', () => {
    const rows = { ...NONE, income: [income(1000, 'irene', null, '2026-11-05'), income(50, 'irene', null, '2027-01-05')], expenses: [expense(400, 'irene', null, '2026-12-06')] }
    const pick = ({ line, moves, available }) => ({ line, moves, available })
    const plain = (scope, from, to) => pick(cardOf([], rows, scope, from, to))
    const open = [account('Bank A', 'irene', { is_main: true, opening_amount: null }), BANK_B]
    for (const scope of ['all', 'irene', 'akbar', 'joint']) expect(pick(cardOf(ALL, rows, scope, '2026-12-01', S))).toEqual(plain(scope, '2026-12-01', S))
    for (const scope of ['all', 'irene', 'joint']) expect(pick(cardOf(open, rows, scope, S, '2027-02-01'))).toEqual(plain(scope, S, '2027-02-01'))
    expect(countsInBank(open, 'akbar', '2027-02-01')).toBe(true)
    expect(countsInBank([{ ...open[0], archived_at: 'x' }, BANK_A], 'irene', '2027-02-01')).toBe(true)
  })

  it('Week: no leftover (K169), the other lines stay; dated after today: told, not added twice', () => {
    const rows = { ...NONE, expenses: [expense(50, 'joint', BANK_A, '2027-01-12'), expense(10, 'irene', BANK_A, '2027-01-15')] }
    const week = cardOf(ALL, rows, 'irene', '2027-01-11', '2027-01-18', { pill: 'week' })
    expect(week).toMatchObject({ line: null, available: null, balance: -6000 })
    const month = cardOf(ALL, rows, 'irene', S, '2027-02-01', { today: '2027-01-13' })
    expect(linesOf(month)).toEqual(['Paid for Joint −€50.00', 'Includes dated after today −€10.00'])
    expect(month.balance - -1000).toBe(inAccounts(ALL, rows, 'irene', '2027-01-13'))
  })

  it('not read yet: no leftover and no bar, never a guess', () => {
    const bank = { accounts: ALL, from: S, to: '2027-02-01', today: S, rows: NONE, since: null }
    expect(bankCard({ ...bank, scope: 'irene', before: null }).leftoverCents).toBeNull()
    expect(bankCard({ ...bank, scope: 'irene', from: '2026-12-01', before: null })).toMatchObject({ leftoverCents: null, netCents: 0, lines: [] })
  })

  it('random households: BALANCE of each person is the sum of their accounts at the end of the period, and Everyone\'s of all accounts, to the cent', () => {
    const PAYERS = ['irene', 'akbar', 'joint']
    let checked = 0
    for (let seed = 1; seed <= 120; seed++) {
      const random = seeded(seed * 7919)
      const amount = (max = 30000) => (1 + random(max)) / 100
      const pick = (list) => list[random(list.length)]
      const day = () => dayAfter('2026-11-20', random(130))
      // Each payer one to three accounts, some opened later, some archived.
      const accounts = PAYERS.flatMap((owner) =>
        Array.from({ length: 1 + random(3) }, (_, i) =>
          account(`${owner} ${i}`, owner, { is_main: i === 0, kind: i === 2 ? 'voucher' : 'bank', opening_date: i ? dayAfter(S, random(60)) : S, opening_amount: (random(60000) - 20000) / 100, archived_at: i === 1 && random(3) === 0 ? 'x' : null })
        )
      )
      const openOn = (d) => accounts.filter((a) => a.opening_date <= d)
      const chosen = (d, payer) => (hasAccountsOn(accounts, d) && random(2) ? pick(openOn(d)).id : accountOf({ day: d, payer }, accounts).account_id)
      const rows = { expenses: [], income: [], transfers: [], entries: [] }
      for (let n = 0; n < 60; n++) {
        const d = day()
        const payer = pick(PAYERS)
        const since = d >= S
        const e = { id: `e${n}`, expense_date: d, amount: amount(), paid_by: payer, account_id: chosen(d, payer), account_parts: null, part_irene: null, part_akbar: null }
        if (since && random(4) === 0 && openOn(d).length > 2) {
          const list = openOn(d).slice(0, 2 + random(2))
          const cents = list.map(() => 1 + random(4000))
          Object.assign(e, { account_id: null, account_parts: list.map((a, i) => ({ account_id: a.id, amount: cents[i] / 100 })), amount: cents.reduce((s, c) => s + c, 0) / 100 })
        }
        // An old Shared expense with parts; since S one saved by an old app version has no account.
        if (random(8) === 0) {
          const first = 1 + random(toCents(e.amount))
          Object.assign(e, { paid_by: 'shared', account_id: null, account_parts: null, part_irene: Math.min(first, toCents(e.amount)) / 100, part_akbar: (toCents(e.amount) - Math.min(first, toCents(e.amount))) / 100 })
        }
        if (since && random(15) === 0) Object.assign(e, { account_id: null, account_parts: null })
        rows.expenses.push(e)
      }
      for (let n = 0; n < 20; n++) {
        const d = day()
        const who = pick(PAYERS)
        rows.income.push({ id: `i${n}`, income_date: d, amount: amount(90000), received_by: who, account_id: random(12) ? chosen(d, who) : null })
      }
      for (let n = 0; n < 20; n++) {
        const d = day()
        if (d < S) {
          const from = pick(PAYERS)
          const start = random(6) === 0
          rows.transfers.push({ id: `t${n}`, transfer_date: d, amount: amount(), from_code: start ? null : from, to_code: start ? 'joint' : pick(PAYERS.filter((p) => p !== from)), from_account: null, to_account: null })
          continue
        }
        const [a, b] = [pick(openOn(d)), pick(openOn(d))]
        if (a === b) continue
        // Settlements are transfers like these. Sometimes a side has no account yet.
        rows.transfers.push({ ...transfer(amount(), a, b, d), ...(random(10) === 0 && a.owner_code !== b.owner_code ? { to_account: null } : {}) })
      }
      for (let n = 0; n < 8; n++) {
        const d = dayAfter(S, random(80))
        const a = pick(openOn(d))
        rows.entries.push(random(2) ? entry('correction', (random(4000) - 2000 || 1) / 100, a, d) : entry('expired', -amount(500), a, d))
      }
      const periods = [['2027-01-01', '2027-02-01'], ['2027-02-01', '2027-03-01'], ['2027-01-15', '2027-03-20'], ['2026-12-01', '2027-02-01'], ['2026-11-01', '2027-04-01'], ['2026-12-10', '2027-01-02'], ['2027-03-01', '2027-04-01']]
      for (const [from, to] of periods)
        for (const scope of ['all', ...PAYERS]) {
          const card = cardOf(accounts, rows, scope, from, to)
          expect(card.balance, `seed ${seed} ${scope} ${from}–${to}`).toBe(inAccounts(accounts, rows, scope, dayAfter(to, -1)))
          if (scope === 'all') expect(card.line.breakdown.reduce((s, p) => s + toCents(p.amount), 0) === toCents(card.line.amount) || from < S).toBe(true)
          checked += 1
        }
      // Every cent that moved is in exactly one account's list.
      const settled = balancesOn(accounts, rows)
      for (const a of accounts) expect(accountMovements(a, rows, accounts).reduce((s, m) => s + m.cents, toCents(a.opening_amount))).toBe(settled.get(a.id))
      expect(movementsIn(rows).every((m) => m.day >= S)).toBe(true)
    }
    expect(checked).toBe(120 * 7 * 4)
  }, 60000)
})
