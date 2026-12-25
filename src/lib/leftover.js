import { payerLabel, personalExpenses } from './sharedParts'
import { FULL_MONTH_NAMES } from './expensePeriods'
import { ACCOUNTS, JOINT } from './payers'
import { accountMoves, isStartingBalance, startCentsOf } from './transfers'
import { CORRECTION, accountById, accountsStart, adjustedLabel, movementsIn, piecesOf, toCents } from './accounts'

// The leftover from earlier months (plan 9O K164–K172). Computed from the
// rows and only shown, never saved: every later edit, delete or add of an
// old expense or income changes it at once. Pure, so every rule can be
// tested.
//
// The leftover of a period starting in month S = everything from the first
// month with data up to the month before S: all income − all expenses
// (K165). Carried on, so it is simply every row dated before the period's
// first day. A person's leftover uses the numbers of the person pills (A1,
// plan 9K): income received by that person − their own expenses − their
// parts of Shared expenses with parts (K9 scaling, K14); Shared expenses
// without parts and Shared income are in no person (K4).
//
// Plan 9P (K218, K221–K224): until accounts start (9U) every pill stands for
// one bank account (each person's own, and Joint). Transfers between them and Joint's starting balance are no
// income and no expense, but they are money: an account's leftover and
// BALANCE count its transfers in and out and its starting balance; the
// household's count every starting balance (the transfers cancel out).
//
// Plan 9U: from the day S accounts start, BALANCE is what is really in the
// accounts of that person (all accounts for "Everyone") at the end of the
// period; `bankCard` below adds the grey lines that lead there. A period
// that ends before S is counted exactly as above.

// Counted in cents, so a leftover that shows as €0.00 is exactly 0.
const centsOf = (rows) => rows.reduce((sum, row) => sum + Math.round((Number(row.amount) || 0) * 100), 0)

// The leftover in cents of `person` ('all' or one of the accounts) from
// rows that are all before the period. `partsReady`: the database has the
// part columns (supabase/029); before it a person's pill has only their
// own expenses, and so does their leftover. `transfers`: the transfers
// before the period (none before supabase/033).
export function leftoverCents(expenses, income, person, { partsReady = true, transfers = [] } = {}) {
  if (person === 'all') return centsOf(income) - centsOf(expenses) + startCentsOf(transfers)
  const own = income.filter((i) => i.received_by === person)
  const spent = partsReady ? personalExpenses(expenses, person) : expenses.filter((e) => e.paid_by === person)
  const moved = accountMoves(transfers, person)
  return centsOf(own) - centsOf(spent) + moved.inCents - moved.outCents + moved.startCents
}

// Joint's money before `day` (YYYY-MM-DD) in cents (plan 9P K233, K234):
// income received by Joint − expenses paid by Joint + transfers into Joint
// − transfers out of Joint + Joint's starting balances, every row dated
// before `day`. The sum of the Joint card's leftover, but without K166 (it
// can be ≤ 0) and for every period kind, Week included. `rows`: { expenses,
// income, transfers } (any dates; only those before `day` count).
export function jointCentsBefore({ expenses = [], income = [], transfers = [] }, day) {
  return leftoverCents(
    expenses.filter((e) => e.expense_date < day),
    income.filter((i) => i.income_date < day),
    JOINT,
    { transfers: transfers.filter((t) => t.transfer_date < day) }
  )
}

// Whose leftover the top card may show (K168, K222): both pills "Everyone"
// → the household ('all'); both on the same account (a person or
// Joint) → that account; any other combination (two different pills, a
// "Shared" pill) → null.
export function leftoverScope(incomePerson, expensesPerson) {
  if (incomePerson === 'all' && expensesPerson === 'all') return 'all'
  if (incomePerson === expensesPerson && ACCOUNTS.includes(incomePerson)) return incomePerson
  return null
}

// What the period's transfers add to the card of `scope` (K221, K223):
//   netCents – into BALANCE, "This month" / "This range" and "Available":
//              an account's transfers in − out + its starting balance;
//              the household's starting balances
//   lines    – the grey lines, [{ key, text, amount: € }]:
//              "Transfers · {label}" (an account with a transfer in the
//              period: the net, signed) and "Starting balance · {label}"
// null for no scope.
export function periodMoves(transfers, scope) {
  if (!scope) return null
  const lines = []
  const startLine = (code, cents) => cents && lines.push({ key: `start-${code}`, text: `Starting balance · ${payerLabel(code)}`, amount: cents / 100 })
  if (scope === 'all') {
    for (const code of ACCOUNTS) startLine(code, accountMoves(transfers, code).startCents)
    return { netCents: startCentsOf(transfers), lines }
  }
  const moved = accountMoves(transfers, scope)
  if (moved.count) lines.push({ key: 'transfers', text: `Transfers · ${payerLabel(scope)}`, amount: (moved.inCents - moved.outCents) / 100 })
  startLine(scope, moved.startCents)
  return { netCents: moved.inCents - moved.outCents + moved.startCents, lines }
}

// "October 2026": the month before a month number (year × 12 + month).
export const monthBefore = (month) => `${FULL_MONTH_NAMES[(month - 1 + 12) % 12]} ${Math.floor((month - 1) / 12)}`

// What the top card shows about the leftover (K166–K172):
//   view          – the period on screen (lib/expensePeriods)
//   incomePerson, expensesPerson – the two pills
//   income, expenses – the INCOME and EXPENSES tiles (€)
//   before        – { expenses, income, transfers } dated before the
//                   period, or null while they can't be trusted (not read
//                   yet, offline, a failed read): then nothing new is shown
//   transfers     – the period's transfers ([] before supabase/033), or
//                   null while they can't be trusted: then no transfer
//                   number, no leftover line and no bar (K196)
//   partsReady    – see leftoverCents
//   bank          – null (no accounts), or what `bankCard` needs: from S on
//                   the card follows the accounts (plan 9U)
// → { line, available, moves }
//   line      – null, or { amount: €, month: "October 2026", word: "This
//               month" | "This range", breakdown: null | [{ code, label,
//               amount }] }
//   available – null, or { amount: € (leftover shown + income + the
//               period's transfers and starting balance, K223), percent
//               (whole number), over: spent more than available, counted
//               in cents (full bar, red text; K198: €100.40 of €100.00 is
//               "spent 100%" and over) }
//   moves     – null, or periodMoves (one account or the household; also
//               in Week)
export function leftoverCard({ view, incomePerson, expensesPerson, income, expenses, before, transfers = [], partsReady = true, bank = null }) {
  const none = { line: null, available: null, moves: null }
  // Other pill combinations: nothing (K168). Transfers not known: nothing.
  const scope = leftoverScope(incomePerson, expensesPerson)
  if (!view || !scope || !transfers) return none
  if (bank && countsInBank(bank.accounts, scope, bank.to)) {
    const card = bankCard({ ...bank, scope, before, partsReady, week: view.pill === 'week' })
    const line = card.leftoverCents === null ? null : { amount: card.leftoverCents / 100, month: monthBefore(view.from), word: view.pill === 'month' ? 'This month' : 'This range', breakdown: card.breakdown }
    return { line, available: line && availableOf(line, card, income, expenses), moves: { netCents: card.netCents, lines: card.lines } }
  }
  const moves = periodMoves(transfers, scope)
  // Week: no leftover, no bar (K169); its transfers still count.
  if (view.pill === 'week' || !before) return { ...none, moves }
  const options = { partsReady, transfers: before.transfers ?? [] }
  const leftover = leftoverCents(before.expenses, before.income, scope, options)
  // ≤ 0, or a period starting in or before the first month with data (no
  // row before it): no line (K166, K169, K170).
  const line =
    leftover > 0
      ? {
          amount: leftover / 100,
          month: monthBefore(view.from),
          word: view.pill === 'month' ? 'This month' : 'This range',
          // Each account; Joint only when it isn't €0.00 (K224).
          breakdown:
            scope === 'all'
              ? ACCOUNTS.map((code) => ({ code, label: payerLabel(code), cents: leftoverCents(before.expenses, before.income, code, options) }))
                  .filter((p) => p.code !== JOINT || p.cents !== 0)
                  .map(({ code, label, cents }) => ({ code, label, amount: cents / 100 }))
              : null,
        }
      : null
  return { line, available: availableOf(line, moves, income, expenses), moves }
}

// "Available €{a} · spent {p}%" (K172, K223): a = the leftover shown +
// income + the period's transfers and starting balance (and, plan 9U, its
// other grey lines). null when there is nothing available.
function availableOf(line, moves, income, expenses) {
  const availableCents = (line ? Math.round(line.amount * 100) : 0) + Math.round((Number(income) || 0) * 100) + moves.netCents
  if (availableCents <= 0) return null
  const spentCents = Math.round((Number(expenses) || 0) * 100)
  const percent = Math.round((spentCents / availableCents) * 100)
  return { amount: availableCents / 100, percent, over: spentCents > availableCents }
}

// The card's BALANCE in cents (K167, K221): the leftover shown + income −
// expenses + the period's transfers and starting balance.
export const balanceCents = ({ line, moves, income, expenses }) =>
  (line ? Math.round(line.amount * 100) : 0) + Math.round((Number(income) || 0) * 100) - Math.round((Number(expenses) || 0) * 100) + (moves?.netCents ?? 0)

// ── The card from the accounts (plan 9U, K337, K338) ──────────────

const inScope = (scope) => (account) => scope === 'all' || account.owner_code === scope

// Whether a period ending before `to` (the day after its last) is counted
// from the accounts: it reaches S, there is an account in this scope, and
// every one of them that isn't archived has its opening balance.
export function countsInBank(accounts, scope, to) {
  const start = accountsStart(accounts)
  if (!start || to <= start) return false
  const own = accounts.filter(inScope(scope))
  return own.length > 0 && !own.some((a) => !a.archived_at && a.opening_amount == null)
}

// What the card of `scope` shows for the period [from, to) when it reaches
// S, so that the leftover + income − expenses + the lines is exactly what
// is in the accounts at the end of the period:
//   accounts – every account; rows – { expenses, income, transfers, entries }
//              of the period (other days are left out here)
//   since    – the same for every day since S, or null while not read
//   before   – the rows dated before `from` (see leftoverCard), only needed
//              for a period that starts before S
//   today    – for "Includes dated after today"
//   week     – no leftover, no opening balance (K169)
// → { leftoverCents (null: not shown), breakdown, netCents, lines }
export function bankCard({ accounts, scope, from, to, today, rows, since, before, partsReady = true, week = false }) {
  const start = accountsStart(accounts)
  const mine = inScope(scope)
  const own = accounts.filter(mine)
  const crossing = from < start
  const first = crossing ? start : from
  const during = (day) => day >= first && day < to
  const earlier = (day) => day >= from && day < start

  // The part of the period before S, counted as before.
  const old = crossing ? periodMoves(rows.transfers.filter((t) => earlier(t.transfer_date)), scope) : { netCents: 0, lines: [] }
  const lines = []
  const add = (key, text, cents) => {
    const kept = lines.find((l) => l.key === key)
    if (kept) kept.cents += cents
    else lines.push({ key, text, cents })
  }
  for (const l of old.lines) add(l.key, l.text, Math.round(l.amount * 100))

  // From S on: what the tiles count, against what the accounts did.
  const ownerOf = (id) => accountById(accounts, id)?.owner_code ?? null
  const by = {}
  const count = (kind, code, cents) => {
    if (cents) by[`${kind}|${code}`] = (by[`${kind}|${code}`] ?? 0) + cents
  }
  let moved = 0
  let missing = 0
  for (const e of rows.expenses) {
    if (!during(e.expense_date)) continue
    const shown = scope === 'all' ? [e] : partsReady ? personalExpenses([e], scope) : [e].filter((x) => x.paid_by === scope)
    const tile = shown.reduce((s, x) => s + toCents(x.amount), 0)
    const pieces = piecesOf(e).map((p) => ({ ...p, owner: ownerOf(p.account_id) })).filter((p) => p.owner)
    const left = pieces.filter((p) => scope === 'all' || p.owner === scope).reduce((s, p) => s + p.cents, 0)
    if (scope === 'all' || !pieces.length || !ACCOUNTS.includes(e.paid_by)) missing += tile - left
    else if (e.paid_by === scope) for (const p of pieces) count('by', p.owner, p.owner === scope ? 0 : p.cents)
    else count('for', e.paid_by, -left)
  }
  for (const i of rows.income) {
    if (!during(i.income_date)) continue
    const cents = toCents(i.amount)
    const owner = ownerOf(i.account_id)
    const tile = scope === 'all' || i.received_by === scope ? cents : 0
    const came = owner && (scope === 'all' || owner === scope) ? cents : 0
    if (scope === 'all' || !owner || !ACCOUNTS.includes(i.received_by)) missing += came - tile
    else if (i.received_by === scope) count('gotBy', owner, came - tile)
    else count('gotFor', i.received_by, came)
  }
  for (const t of rows.transfers) {
    // A "Starting balance" from S on is in no account (it is their opening).
    if (!during(t.transfer_date) || isStartingBalance(t)) continue
    const cents = toCents(t.amount)
    const side = (code) => (scope !== 'all' && code === scope ? cents : 0)
    const [out, into] = [ownerOf(t.from_account), ownerOf(t.to_account)]
    const codes = side(t.to_code) - side(t.from_code)
    const real = scope === 'all' ? (into ? cents : 0) - (out ? cents : 0) : side(into) - side(out)
    moved += codes
    missing += real - codes
  }
  if (moved) add('transfers', `Transfers · ${payerLabel(scope)}`, moved)
  for (const [kind, word] of [['for', 'Paid for'], ['by', 'Paid by'], ['gotFor', 'Received for'], ['gotBy', 'Received by']])
    for (const code of ACCOUNTS) if (by[`${kind}|${code}`]) add(`${kind}-${code}`, `${word} ${payerLabel(code)}`, by[`${kind}|${code}`])
  for (const x of rows.entries) {
    if (!during(x.entry_date) || !own.some((a) => a.id === x.account_id)) continue
    add(x.kind === CORRECTION ? 'corrections' : 'expired', x.kind === CORRECTION ? 'Corrections' : 'Expired vouchers', toCents(x.amount))
  }

  // The leftover: what was in the accounts before the period.
  const options = (transfers) => ({ partsReady, transfers })
  const opened = (list) => list.filter((a) => a.opening_date <= first).reduce((s, a) => s + toCents(a.opening_amount), 0)
  let leftover = null
  let perOwner = null
  if (!week && !crossing && since) {
    const inside = movementsIn(since).filter((m) => m.day < from)
    const at = (list) => opened(list) + inside.filter((m) => list.some((a) => a.id === m.account_id)).reduce((s, m) => s + m.cents, 0)
    leftover = at(own)
    perOwner = (code) => at(own.filter((a) => a.owner_code === code))
  } else if (!week && crossing && before) {
    const past = before.transfers ?? []
    leftover = leftoverCents(before.expenses, before.income, scope, options(past))
    perOwner = (code) => leftoverCents(before.expenses, before.income, code, options(past))
    // What was counted up to the day before S, against what the bank says.
    const counted = leftoverCents(
      [...before.expenses, ...rows.expenses.filter((e) => earlier(e.expense_date))],
      [...before.income, ...rows.income.filter((i) => earlier(i.income_date))],
      scope,
      options([...past, ...rows.transfers.filter((t) => earlier(t.transfer_date))])
    )
    add('adjusted', adjustedLabel(start), opened(own) - counted)
  }
  // An account that opened inside the period.
  if (leftover !== null) for (const a of own) if (a.opening_date > first && a.opening_date < to) add(`opening-${a.id}`, `Opening balance · ${a.name}`, toCents(a.opening_amount))
  if (missing) add('missing', 'Entries without an account', missing)

  const shown = lines.filter((l) => l.cents)
  const netCents = shown.reduce((s, l) => s + l.cents, 0)
  // Inside BALANCE already, not in Accounts yet: only told.
  const later = movementsIn(rows)
    .filter((m) => m.day > today && during(m.day) && own.some((a) => a.id === m.account_id))
    .reduce((s, m) => s + m.cents, 0)
  if (later) shown.push({ key: 'later', text: 'Includes dated after today', cents: later })
  return {
    leftoverCents: leftover,
    breakdown:
      scope === 'all' && perOwner
        ? ACCOUNTS.map((code) => ({ code, label: payerLabel(code), cents: perOwner(code) }))
            .filter((p) => p.code !== JOINT || p.cents !== 0)
            .map(({ code, label, cents }) => ({ code, label, amount: cents / 100 }))
        : null,
    netCents,
    lines: shown.map(({ key, text, cents }) => ({ key, text, amount: cents / 100 })),
  }
}
