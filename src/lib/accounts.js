import { ACCOUNTS as PAYERS, ACCOUNT_OPTIONS } from './payers'
import { payerLabel } from './sharedParts'
import { FULL_MONTH_NAMES } from './expensePeriods'
import { parseLocalDate } from './week'

// Accounts in MONEY (plan 9U, supabase/035_accounts.sql). "Paid by" (Irene,
// Akbar, Joint) is whose cost an expense is; "From account" is the account
// the money really left. Each account has one owner (one of the payers) and
// each owner one main account, which a form fills in by itself.
//
// S, the start, is the earliest opening date of all accounts: a row dated
// before it has no account and nothing here counts it. An account's balance
// is its opening amount and the rows themselves, always counted in cents.
// Pure, so every rule can be tested; the database checks the same rules
// again (its triggers), and `accountOf` below says what they will save.
//
// Shapes: `accounts` are rows of money_accounts; `rows` is
// { expenses, income, transfers, entries } (entries: account_entries).

export const ACCOUNTS_FILE = 'supabase/035_accounts.sql'

export const ACCOUNT_KINDS = [
  { value: 'bank', label: 'Bank' },
  { value: 'wallet', label: 'Wallet' },
  { value: 'cash', label: 'Cash' },
  { value: 'voucher', label: 'Vouchers' },
]
export const VOUCHER = 'voucher'
export const CORRECTION = 'correction'
export const EXPIRED = 'expired'

export const toCents = (amount) => Math.round(Number(((Number(amount) || 0) * 100).toPrecision(15)))
export const fromCents = (cents) => Math.round(cents) / 100
// "€12.00", "−€3.20"; signed: "+€12.00" too, and "+€0.00" for a plus side.
export const euroText = (cents) => `${cents < 0 ? '−' : ''}€${(Math.abs(cents) / 100).toFixed(2)}`
export const signedText = (cents) => (cents > 0 ? `+${euroText(cents)}` : euroText(cents))
export const dayText = (date) => parseLocalDate(date).toLocaleDateString('en-GB')
const dayMonthText = (date) => dayText(date).slice(0, 5)

// ── The accounts ──────────────────────────────────────────────────

// S, or null while there is no account.
export const accountsStart = (accounts) => (accounts ?? []).reduce((min, a) => (min === null || a.opening_date < min ? a.opening_date : min), null)

// Whether a row of that day has an account at all (and its form shows one).
export function hasAccountsOn(accounts, day) {
  const start = accountsStart(accounts)
  return Boolean(start && day && day >= start)
}

const byOrder = (a, b) =>
  PAYERS.indexOf(a.owner_code) - PAYERS.indexOf(b.owner_code) ||
  Number(b.is_main) - Number(a.is_main) ||
  (a.sort ?? 0) - (b.sort ?? 0) ||
  String(a.name).localeCompare(String(b.name))

export const accountById = (accounts, id) => (id ? (accounts ?? []).find((a) => a.id === id) ?? null : null)
export const accountName = (accounts, id) => accountById(accounts, id)?.name ?? 'an account'
export const ownedBy = (accounts, code) => accounts.filter((a) => a.owner_code === code).sort(byOrder)

// The owner's main account, when it is open on that day (else null: the
// form asks, the database leaves it empty).
export const mainAccountOn = (accounts, code, day) => (accounts ?? []).find((a) => a.owner_code === code && a.is_main && a.opening_date <= day) ?? null
const mainIdOn = (accounts, code, day) => mainAccountOn(accounts, code, day)?.id ?? null

// What an account field offers on that day, per owner: accounts that are
// open and not archived — and `keep`, the ones the entry has already.
// → [{ code, label, accounts }]
export function accountChoices(accounts, day, keep = []) {
  return ACCOUNT_OPTIONS.map((o) => ({
    code: o.value,
    label: o.label,
    accounts: ownedBy(accounts ?? [], o.value).filter((a) => a.opening_date <= day && (!a.archived_at || keep.includes(a.id))),
  })).filter((g) => g.accounts.length)
}

// ── Vouchers never move (K341) ────────────────────────────────────

// Vouchers are spent, received or expire; they are never one side of a
// transfer or of a debt paid back.
export const isVoucher = (accounts, id) => accountById(accounts, id)?.kind === VOUCHER

// What "From" and "To" of a transfer or of "Settle" offer: accountChoices
// without the voucher accounts, also when an old transfer has one.
export const transferChoices = (accounts, day, keep = []) =>
  accountChoices(accounts, day, keep)
    .map((g) => ({ ...g, accounts: g.accounts.filter((a) => a.kind !== VOUCHER) }))
    .filter((g) => g.accounts.length)

// The account a transfer starts on for that owner: the main one, but never
// vouchers (the first account of an owner is the main one, whatever its
// kind): then the form asks.
export function transferMainOn(accounts, code, day) {
  const main = mainAccountOn(accounts, code, day)
  return main && main.kind !== VOUCHER ? main : null
}

export const VOUCHER_NO_TRANSFER = "Vouchers can't be transferred — choose another account."

// Whether a transfer uses the account (then it can't become vouchers).
export const inTransfers = (account, transfers) => transfers.some((t) => t.from_account === account.id || t.to_account === account.id)

export const isOffered = (accounts, id, day, keep = []) => accountChoices(accounts, day, keep).some((g) => g.accounts.some((a) => a.id === id))

// ── The account of an expense ─────────────────────────────────────

// The accounts that paid an expense: [{ account_id, cents }] ([] = none).
export function piecesOf(expense) {
  if (Array.isArray(expense?.account_parts)) return expense.account_parts.map((p) => ({ account_id: p.account_id, cents: toCents(p.amount) }))
  return expense?.account_id ? [{ account_id: expense.account_id, cents: toCents(expense.amount) }] : []
}

// What the database will save (its triggers): nothing before S, what was
// chosen, else the main account of the payer.
export function accountOf({ day, payer, account_id = null, account_parts = null }, accounts) {
  if (!hasAccountsOn(accounts, day)) return { account_id: null, account_parts: null }
  if (account_parts) return { account_id: null, account_parts }
  return { account_id: account_id ?? mainIdOn(accounts, payer, day), account_parts: null }
}

// The columns for { account_id, cents } pieces of one expense.
export function accountColumns(pieces) {
  if (!pieces.length) return { account_id: null, account_parts: null }
  if (pieces.length === 1) return { account_id: pieces[0].account_id, account_parts: null }
  return { account_id: null, account_parts: pieces.map((p) => ({ account_id: p.account_id, amount: fromCents(p.cents) })) }
}

// The same accounts one after the other, each once with its sum.
export function sumPerAccount(pieces) {
  const sums = new Map()
  for (const p of pieces) sums.set(p.account_id, (sums.get(p.account_id) ?? 0) + p.cents)
  return [...sums].map(([account_id, cents]) => ({ account_id, cents }))
}

// ── One receipt paid from several accounts (K9, K340) ─────────────

// Spreads the payments over the lines of a receipt, in cents: each account
// first pays the lines that are its owner's cost, then the rest goes in the
// order of the receipt. A line from one account keeps it whole; only a cut
// line has amounts per account. Per account the lines add up to exactly
// what was typed.
//   lines    – [{ cents, payer }] in receipt order (0 = no expense)
//   payments – [{ account_id, cents }]
// → [{ account_id, account_parts }] per line, or null when the payments
//   don't add up to the receipt exactly (nothing may be saved then).
export function splitPayments(lines, payments, accounts) {
  const pay = sumPerAccount(payments.filter((p) => p.cents !== 0)).map((p) => ({ ...p, owner: accountById(accounts, p.account_id)?.owner_code }))
  const total = lines.reduce((s, l) => s + l.cents, 0)
  if (pay.some((p) => p.cents < 0) || pay.reduce((s, p) => s + p.cents, 0) !== total) return null
  const left = lines.map((l) => l.cents)
  const pieces = lines.map(() => [])
  const give = (p, wanted) => {
    lines.forEach((line, i) => {
      if (!p.cents || !left[i] || !wanted(line)) return
      const cents = Math.min(p.cents, left[i])
      p.cents -= cents
      left[i] -= cents
      pieces[i].push({ account_id: p.account_id, cents })
    })
  }
  for (const p of pay) give(p, (line) => line.payer === p.owner)
  for (const p of pay) give(p, () => true)
  return pieces.map((list) => accountColumns(sumPerAccount(list)))
}

// Another amount for an expense that keeps its accounts: the difference goes
// to its account; on a cut line to the biggest part (a smaller amount than
// that part can give: then to the next biggest).
export function withAmount(expense, amount) {
  const pieces = piecesOf(expense)
  const target = toCents(amount)
  if (pieces.length < 2) return { account_id: expense?.account_id ?? null, account_parts: null }
  let diff = target - pieces.reduce((s, p) => s + p.cents, 0)
  const bySize = [...pieces].sort((a, b) => b.cents - a.cents)
  for (const p of bySize) {
    const step = diff >= 0 ? diff : Math.max(diff, -p.cents)
    p.cents += step
    diff -= step
    if (!diff) break
  }
  return accountColumns(pieces.filter((p) => p.cents > 0))
}

// The account that took the difference of another amount.
export function changedAccount(before, after) {
  const was = new Map(piecesOf(before).map((p) => [p.account_id, p.cents]))
  const moved = piecesOf(after).map((p) => ({ account_id: p.account_id, cents: p.cents - (was.get(p.account_id) ?? 0) }))
  for (const [id, cents] of was) if (!piecesOf(after).some((p) => p.account_id === id)) moved.push({ account_id: id, cents: -cents })
  return moved.filter((m) => m.cents).sort((a, b) => Math.abs(b.cents) - Math.abs(a.cents))[0]?.account_id ?? null
}

// An expense of a purchase paid from several accounts gets another amount
// (K340): which account took the difference, and where to put it right.
// '' when nothing moved.
export function differenceText(before, after, accounts) {
  const cents = toCents(after.amount) - toCents(before.amount)
  if (!cents) return ''
  return `This purchase was paid from several accounts: ${euroText(Math.abs(cents))} ${cents > 0 ? 'more' : 'less'} from ${accountName(accounts, changedAccount(before, after))}. To put it on another account: Change purchase ▾ → From account.`
}

// ── Payments typed in a form ("+ Add payment") ────────────────────
// payments: [{ account_id, text }]; the total is the receipt's, in cents.

// "€3.20 left to assign" / "€0.01 too much" / '' when it is exact.
export function assignText(paidCents, totalCents) {
  const left = totalCents - paidCents
  return left > 0 ? `${euroText(left)} left to assign` : left < 0 ? `${euroText(-left)} too much` : ''
}

export const ACCOUNT_MISSING = 'Choose the account.'

// Why the payments can't be saved ('' when they can). `centsOfText` reads a
// typed amount (NaN when it isn't one).
export function paymentsProblem(payments, totalCents, centsOfText) {
  if (payments.some((p) => !p.account_id)) return 'Choose the account of every payment.'
  if (new Set(payments.map((p) => p.account_id)).size < payments.length) return 'The same account is there twice — put it in one payment.'
  const cents = payments.map((p) => centsOfText(p.text))
  if (cents.some((c) => !(c > 0))) return 'Every payment needs an amount above 0.'
  return assignText(cents.reduce((s, c) => s + c, 0), totalCents)
}

// ── What a purchase was paid with ─────────────────────────────────

// The payments of some expenses, one per account ([] = no accounts).
export const paymentsOf = (expenses) => sumPerAccount(expenses.flatMap(piecesOf))

// Whether every expense is on the main account of its own payer.
export const onMainAccounts = (expenses, accounts) =>
  expenses.every((e) => !e.account_parts && e.account_id && accountById(accounts, e.account_id)?.is_main && accountById(accounts, e.account_id).owner_code === e.paid_by)

// "From Vouchers €60.00 · Bank A €9.72" under a purchase (the largest
// first), "From Wallet A" with one account; '' when it is just the payer's
// main account.
export function paymentsText(expenses, accounts) {
  if (!accountsStart(accounts)) return ''
  const list = paymentsOf(expenses).sort((a, b) => b.cents - a.cents)
  if (!list.length || (list.length === 1 && onMainAccounts(expenses, accounts))) return ''
  if (list.length === 1) return `From ${accountName(accounts, list[0].account_id)}`
  return `From ${list.map((p) => `${accountName(accounts, p.account_id)} ${euroText(p.cents)}`).join(' · ')}`
}

// ── Balances ──────────────────────────────────────────────────────

// Everything that changes a balance: [{ account_id, day, cents }].
export function movementsIn({ expenses = [], income = [], transfers = [], entries = [] }) {
  const out = []
  for (const e of expenses) for (const p of piecesOf(e)) out.push({ account_id: p.account_id, day: e.expense_date, cents: -p.cents })
  for (const i of income) if (i.account_id) out.push({ account_id: i.account_id, day: i.income_date, cents: toCents(i.amount) })
  for (const t of transfers) {
    if (t.from_account) out.push({ account_id: t.from_account, day: t.transfer_date, cents: -toCents(t.amount) })
    if (t.to_account) out.push({ account_id: t.to_account, day: t.transfer_date, cents: toCents(t.amount) })
  }
  for (const x of entries) out.push({ account_id: x.account_id, day: x.entry_date, cents: toCents(x.amount) })
  return out
}

// Each account's balance at the end of `day` (every row when null), in
// cents: a Map id → cents, or null for one without its opening balance.
export function balancesOn(accounts, rows, day = null) {
  const moved = new Map()
  for (const m of movementsIn(rows)) if (day === null || m.day <= day) moved.set(m.account_id, (moved.get(m.account_id) ?? 0) + m.cents)
  return new Map(accounts.map((a) => [a.id, a.opening_amount == null ? null : toCents(a.opening_amount) + (moved.get(a.id) ?? 0)]))
}

// Everything in the accounts that have started, in cents.
export const totalOn = (accounts, balances, day) => accounts.filter((a) => a.opening_date <= day).reduce((s, a) => s + (balances.get(a.id) ?? 0), 0)

// ── Debts (plan 9U) ─────────────────────────────────────────

// Who owes whom, counted since S up to `today`, one net line per pair: a
// cost of Y paid from an account of X → Y owes X; income of Y that arrived
// in an account of X → X owes Y; less what was paid back. A plain transfer
// is neither. → [{ debtor, creditor, cents }], cents above 0.
export function debtsOf(accounts, { expenses = [], income = [], settlements = [] }, today) {
  const start = accountsStart(accounts)
  if (!start) return []
  const counts = (day) => day >= start && day <= today
  const owed = new Map()
  const owes = (debtor, creditor, cents) => {
    if (debtor === creditor || !PAYERS.includes(debtor) || !PAYERS.includes(creditor)) return
    const [a, b] = PAYERS.indexOf(debtor) < PAYERS.indexOf(creditor) ? [debtor, creditor] : [creditor, debtor]
    const key = `${a}|${b}`
    owed.set(key, (owed.get(key) ?? 0) + (a === debtor ? cents : -cents))
  }
  const owner = (id) => accountById(accounts, id)?.owner_code
  for (const e of expenses) if (counts(e.expense_date)) for (const p of piecesOf(e)) owes(e.paid_by, owner(p.account_id), p.cents)
  for (const i of income) if (i.account_id && counts(i.income_date)) owes(owner(i.account_id), i.received_by, toCents(i.amount))
  for (const s of settlements) if (counts(s.settle_date)) owes(s.debtor_code, s.creditor_code, -toCents(s.amount))
  return [...owed].filter(([, cents]) => cents).map(([key, cents]) => {
    const [a, b] = key.split('|')
    return cents > 0 ? { debtor: a, creditor: b, cents } : { debtor: b, creditor: a, cents: -cents }
  })
}
export const debtText = (d) => `${payerLabel(d.debtor)} owes ${payerLabel(d.creditor)} ${euroText(d.cents)}`

// ── Entries without an account (K339) ─────────────────────────────

// Rows since S that no account counts: { count, fillable } — fillable: the
// ones "Use the main accounts" can fill; intoVouchers: the transfers it would
// put on a main account that is vouchers. A "Starting balance" of before the
// accounts is no such entry.
export function withoutAccount(accounts, { expenses = [], income = [], transfers = [] }) {
  const start = accountsStart(accounts)
  if (!start) return { count: 0, fillable: 0, intoVouchers: 0, rows: [] }
  const main = (code, day) => Boolean(mainAccountOn(accounts, code, day))
  // The database would fill this side with vouchers (K341).
  const vouchers = (code, day) => mainAccountOn(accounts, code, day)?.kind === VOUCHER
  const rows = [
    ...expenses.filter((e) => e.expense_date >= start && !piecesOf(e).length).map((row) => ({ kind: 'expense', row, day: row.expense_date, fillable: main(row.paid_by, row.expense_date) })),
    ...income.filter((i) => i.income_date >= start && !i.account_id).map((row) => ({ kind: 'income', row, day: row.income_date, fillable: main(row.received_by, row.income_date) })),
    ...transfers
      .filter((t) => t.transfer_date >= start && t.from_code && (!t.from_account || !t.to_account))
      .map((row) => ({ kind: 'transfer', row, day: row.transfer_date, fillable: (!row.from_account && main(row.from_code, row.transfer_date)) || (!row.to_account && main(row.to_code, row.transfer_date)) })),
  ].sort((a, b) => b.day.localeCompare(a.day))
  const intoVouchers = rows.filter(({ kind, row, day }) => kind === 'transfer' && ((!row.from_account && vouchers(row.from_code, day)) || (!row.to_account && vouchers(row.to_code, day)))).length
  return { count: rows.length, fillable: rows.filter((r) => r.fillable).length, intoVouchers, rows }
}
export const withoutAccountText = (n) => `${n} ${n === 1 ? 'entry has' : 'entries have'} no account yet`

// ── Corrections (K334) ────────────────────────────────────────────

const monthText = (month, today) => {
  const [year, m] = month.split('-').map(Number)
  return `${FULL_MONTH_NAMES[m - 1]}${String(today).startsWith(String(year)) ? '' : ` ${year}`}`
}

// Corrections per calendar month, minus and plus apart, newest first; this
// month always, once there is any. [{ month, count, minus, plus, text }]
export function correctionMonths(entries, today) {
  const months = new Map()
  for (const x of entries) {
    if (x.kind !== CORRECTION) continue
    const key = x.entry_date.slice(0, 7)
    const m = months.get(key) ?? { count: 0, minus: 0, plus: 0 }
    const cents = toCents(x.amount)
    months.set(key, { count: m.count + 1, minus: m.minus + Math.min(cents, 0), plus: m.plus + Math.max(cents, 0) })
  }
  if (!months.size) return []
  const now = today.slice(0, 7)
  if (!months.has(now)) months.set(now, { count: 0, minus: 0, plus: 0 })
  return [...months]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([month, m]) => ({ month, ...m, text: `Corrections in ${monthText(month, today)}: ${m.count} · −€${(-m.minus / 100).toFixed(2)} · +€${(m.plus / 100).toFixed(2)}` }))
}

// ── The movements of one account (K336) ───────────────────────────

// Newest first: [{ key, kind, day, text, cents, note, count }]. The expenses
// of one purchase are one line (`count` of them). `since`: only from that
// day on. `shopName(id)` names a purchase.
export function accountMovements(account, { expenses = [], income = [], transfers = [], entries = [], settlements = [] }, accounts, { since = null, shopName = () => null } = {}) {
  const out = []
  const purchases = new Map()
  const settled = new Set(settlements.map((s) => s.transfer_id).filter(Boolean))
  for (const e of expenses) {
    const cents = piecesOf(e).filter((p) => p.account_id === account.id).reduce((s, p) => s + p.cents, 0)
    if (!cents) continue
    const line = { key: `e-${e.id}`, kind: 'expense', day: e.expense_date, at: e.created_at, text: e.description || shopName(e.shop_id) || 'Expense', cents: -cents, count: 1, payer: e.paid_by }
    if (!e.trip_id) {
      out.push(line)
      continue
    }
    const key = `${e.trip_id}|${e.expense_date}`
    const kept = purchases.get(key)
    if (kept) Object.assign(kept, { cents: kept.cents - cents, count: kept.count + 1, payer: kept.payer === e.paid_by ? kept.payer : null, text: shopName(e.shop_id) ?? kept.shop ?? 'Purchase' })
    else {
      purchases.set(key, { ...line, key: `p-${key}`, shop: shopName(e.shop_id) })
      out.push(purchases.get(key))
    }
  }
  for (const i of income) if (i.account_id === account.id) out.push({ key: `i-${i.id}`, kind: 'income', day: i.income_date, at: i.created_at, text: i.source || 'Income', cents: toCents(i.amount), count: 1, payer: i.received_by })
  for (const t of transfers) {
    const inside = t.to_account === account.id
    if (!inside && t.from_account !== account.id) continue
    const other = inside ? t.from_account : t.to_account
    const word = settled.has(t.id) ? 'Settlement' : 'Transfer'
    out.push({ key: `t-${t.id}`, kind: 'transfer', day: t.transfer_date, at: t.created_at, text: `${word} ${inside ? 'from' : 'to'} ${accountById(accounts, other)?.name ?? payerLabel(inside ? t.from_code : t.to_code)}`, cents: inside ? toCents(t.amount) : -toCents(t.amount), count: 1, note: t.note })
  }
  for (const x of entries) if (x.account_id === account.id) out.push({ key: `x-${x.id}`, kind: x.kind, day: x.entry_date, at: x.created_at, text: x.kind === CORRECTION ? 'Correction' : 'Vouchers expired', cents: toCents(x.amount), count: 1, note: x.note })
  return out
    .filter((m) => !since || m.day >= since)
    .sort((a, b) => b.day.localeCompare(a.day) || String(b.at ?? '').localeCompare(String(a.at ?? '')))
}

// ── Forms of the "Accounts" section ───────────────────────────────

// "Last check 05/01/2027 · matches" / "· €3.20 less than the app".
export function lastCheckText(account) {
  if (!account.last_check_date) return ''
  const diff = toCents(account.last_check_diff)
  return `Last check ${dayText(account.last_check_date)} · ${diff === 0 ? 'matches' : `corrected ${signedText(diff)}`}`
}

// Why a new or changed account can't be saved ('' when it can).
export function accountProblem({ name, owner, openingDate, dateOk, amountText, amount }, accounts, editingId = null) {
  if (!String(name ?? '').trim()) return 'Give the account a name.'
  if (accounts.some((a) => a.id !== editingId && a.name.trim().toLowerCase() === name.trim().toLowerCase())) return 'There is an account with this name already.'
  if (!PAYERS.includes(owner)) return 'Choose whose account it is.'
  if (!dateOk || !openingDate) return 'Fix the date first (DD/MM/YYYY).'
  if (String(amountText ?? '').trim() && !Number.isFinite(amount)) return 'The opening balance is a number, like 120,50 or -15.'
  return ''
}

export const NOT_READ_YET = 'What uses this account is not read yet — try again in a moment.'

// Why an account can't become vouchers ('' when it can): what is in a
// transfer stays transferable (K341). `rows`: null while not known.
export function kindProblem(account, kind, rows) {
  if (kind !== VOUCHER || account.kind === VOUCHER) return ''
  if (!rows) return NOT_READ_YET
  return inTransfers(account, rows.transfers) ? `"${account.name}" is used in a transfer, and vouchers can't be transferred, so it can't become vouchers.` : ''
}

// "Bank A → Wallet A" with the accounts, or the payers where a side has none.
export function accountTransferText(t, accounts) {
  const side = (id, code) => accountById(accounts, id)?.name ?? (code ? payerLabel(code) : 'Starting balance')
  return `${side(t.from_account, t.from_code)} → ${side(t.to_account, t.to_code)}`
}

export const adjustedLabel = (start) => `Adjusted to bank ${dayMonthText(start)}`

// ── The list of the "Accounts" section ────────────────────────────

// What happened between the accounts in [from, to), newest first: transfers
// (those of before accounts start too), debts paid back, corrections and
// expired vouchers. → [{ key, kind, day, cents, row, settlement }]; kind:
// transfer | settlement (with its transfer) | deposit | correction | expired
export function accountList({ transfers = [], entries = [], settlements = [] }, from, to) {
  const within = (day) => day >= from && day < to
  const settledBy = new Map(settlements.filter((s) => s.transfer_id).map((s) => [s.transfer_id, s]))
  return [
    ...transfers.map((row) => ({ key: `t-${row.id}`, kind: settledBy.has(row.id) ? 'settlement' : 'transfer', day: row.transfer_date, cents: toCents(row.amount), row, settlement: settledBy.get(row.id) ?? null })),
    ...settlements.filter((s) => !s.transfer_id).map((row) => ({ key: `s-${row.id}`, kind: 'deposit', day: row.settle_date, cents: toCents(row.amount), row, settlement: row })),
    ...entries.map((row) => ({ key: `x-${row.id}`, kind: row.kind, day: row.entry_date, cents: toCents(row.amount), row, settlement: null })),
  ]
    .filter((x) => within(x.day))
    .sort((a, b) => b.day.localeCompare(a.day) || String(b.row.created_at ?? '').localeCompare(String(a.row.created_at ?? '')))
}

// Whether anything uses the account (then it can only be archived).
export const isUsed = (account, rows, orders = []) => movementsIn(rows).some((m) => m.account_id === account.id) || orders.some((o) => o.account_id === account.id)

// The first day anything uses the account (null: nothing does): it can't
// start later than that.
export function firstUse(account, rows, orders = []) {
  const days = [...movementsIn(rows), ...orders.map((o) => ({ account_id: o.account_id, day: o.order_date }))].filter((m) => m.account_id === account.id && m.day).map((m) => m.day)
  return days.length ? days.sort()[0] : null
}

// ── What can't be done with an account, and why (K342) ────────────

const othersOf = (account, accounts) => accounts.filter((a) => a.owner_code === account.owner_code && a.id !== account.id)
// How another account of the same owner becomes the main one.
const otherMainFirst = (account, accounts) =>
  othersOf(account, accounts).some((a) => !a.archived_at && a.kind !== VOUCHER)
    ? 'first make another account the main one'
    : `first add another account of ${payerLabel(account.owner_code)} (not vouchers) and make it the main one`

// Only an account nothing uses, and no main account that leaves others
// behind. `used`: null while not known.
export const canDelete = (account, accounts, used) => used === false && !(account.is_main && othersOf(account, accounts).length)
export const canArchive = (account, balance) => !account.is_main && !account.archived_at && balance === 0

// Why the owner can't change to `owner` ('' when it can).
export function ownerProblem(account, owner, accounts, used) {
  if (owner === account.owner_code) return ''
  if (used === null) return NOT_READ_YET
  if (used) return `Entries use "${account.name}", so its owner can't change any more.`
  return account.is_main && othersOf(account, accounts).length ? `"${account.name}" is the main account: ${otherMainFirst(account, accounts)}.` : ''
}

// The reasons under an opened account: what has no button, and why.
export function accountLimits(account, accounts, { used, balance }) {
  if (used === null) return ['Archive and Delete show here once its entries are read.']
  const out = []
  const removable = canDelete(account, accounts, used)
  if (used) out.push(account.archived_at ? "Entries use it, so it can't be deleted." : "Entries use it, so it can't be deleted, only archived.")
  if (!account.archived_at) {
    if (account.is_main) out.push(`To archive ${used || removable ? 'it' : 'or delete it'}, ${otherMainFirst(account, accounts)}.`)
    else if (balance === null) out.push('To archive it, first set its opening balance.')
    else if (balance !== 0) out.push('It can be archived once its balance is €0.00.')
    if (account.kind === VOUCHER && !account.is_main) out.push("Vouchers can't become the main account.")
  }
  return out
}

// The day a new account starts on in its form: the day all accounts start,
// for a month after it (they are added together); later, today.
export function newAccountDay(accounts, today) {
  const start = accountsStart(accounts)
  if (!start) return today
  const soon = parseLocalDate(start)
  soon.setDate(soon.getDate() + 31)
  return parseLocalDate(today) <= soon ? start : today
}

// Why a transfer between two accounts can't be saved ('' when it can).
// `limitCents`: the most a settlement may be (its debt), or null. On a day
// before accounts start `from` and `to` are payers, never vouchers.
export function accountTransferProblem({ from, to, amountText, amount, date, dateOk }, { today, limitCents = null, accounts = [] }) {
  if (isVoucher(accounts, from) || isVoucher(accounts, to)) return VOUCHER_NO_TRANSFER
  if (!from) return 'Choose the account the money left.'
  if (!to) return 'Choose the account the money went to.'
  if (from === to) return '"From" and "To" must be different.'
  return amountDayProblem({ amountText, amount, date, dateOk }, { today, limitCents })
}
export function amountDayProblem({ amountText, amount, date, dateOk }, { today, limitCents = null, limitText = 'The debt is only' }) {
  if (!String(amountText ?? '').trim()) return 'Enter the amount.'
  if (!(amount > 0)) return 'Enter an amount above 0, like 300 or 19,52.'
  if (limitCents !== null && toCents(amount) > limitCents) return `${limitText} ${euroText(limitCents)}.`
  if (!dateOk || !date) return 'Fix the date first (DD/MM/YYYY).'
  if (date > today) return 'This day is after today.'
  return ''
}
