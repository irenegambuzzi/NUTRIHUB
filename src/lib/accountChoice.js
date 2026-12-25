import { ACCOUNT_MISSING, accountChoices, assignText, fromCents, hasAccountsOn, mainAccountOn, paymentsProblem, piecesOf, splitPayments, toCents } from './accounts'
import { moneyText } from './decimal'
import { typedAmount } from './transfers'

// The "From account" / "To account" of a form (plan 9U): which account, or
// (with "+ Add payment") how much from which. Pure, so every rule can be
// tested; components/expenses/AccountField.jsx shows it.
//
// The state a form keeps is null (nothing chosen: the main account of the
// payer) or { payer, list }: what was chosen, and for which payer (MIXED:
// a SHOP purchase whose cards have different payers) —
//   list  []                             each payer's own main account (a SHOP
//                                        purchase with mixed payers)
//         [{ account_id }]               one account
//         [{ account_id, text, auto }]   several, each with its typed amount;
//                                        an `auto` row takes what is left
// Another payer moves the account to that payer's main one; several
// accounts have to be chosen again.

export const EACH = 'Each payer\'s main account'
export const MIXED = 'mixed'

// The state an entry being edited starts with.
export function choiceOf(entry, payer) {
  const pieces = piecesOf(entry)
  if (!pieces.length) return null
  return { payer, list: pieces.length === 1 ? [{ account_id: pieces[0].account_id }] : pieces.map((p) => ({ account_id: p.account_id, text: moneyText(fromCents(p.cents)) })) }
}

const centsOfText = (text) => {
  const n = typedAmount(text)
  return Number.isFinite(n) ? toCents(n) : NaN
}

// What the form shows and saves now.
//   day, payer – as the form has them ('' = not chosen yet: an account chosen
//                before the payer stays)
//   each       – mixed payers: "Each payer's main account" is on offer
//   totalCents – what is paid (for several payments)
//   keep       – accounts always on offer (the entry's own)
// → { shown, groups, list, many, each, problem }; list rows are
//   { account_id ('' = "Choose…"), text, cents, auto }
export function resolveChoice(state, { accounts, day, payer = '', each = false, totalCents = 0, keep = [] }) {
  const groups = hasAccountsOn(accounts, day) ? accountChoices(accounts, day, keep) : []
  if (!groups.length) return { shown: false, groups: [], list: [], many: false, each: false, problem: '' }
  const offered = new Set(groups.flatMap((g) => g.accounts.map((a) => a.id)))
  const main = (payer && mainAccountOn(accounts, payer, day)?.id) || ''
  const first = each ? [] : [{ account_id: main }]
  let rows
  if (!state) rows = first
  else if (state.payer && state.payer !== payer) rows = state.list.length > 1 ? [{ account_id: '' }] : first
  else if (!state.list.length) rows = first
  else if (state.list.length === 1) rows = offered.has(state.list[0].account_id) || !state.list[0].account_id ? state.list : first
  else rows = state.list.map((r) => (offered.has(r.account_id) ? r : { ...r, account_id: '' }))

  const many = rows.length > 1
  const typed = rows.map((r) => (r.auto ? 0 : centsOfText(r.text) || 0))
  const left = totalCents - typed.reduce((s, c) => s + c, 0)
  const list = rows.map((r, i) => {
    if (!many) return { account_id: r.account_id, text: '', cents: totalCents, auto: false }
    if (!r.auto) return { account_id: r.account_id, text: r.text ?? '', cents: typed[i], auto: false }
    return { account_id: r.account_id, text: moneyText(fromCents(Math.max(left, 0))), cents: Math.max(left, 0), auto: true }
  })
  const problem = many ? paymentsProblem(list, totalCents, centsOfText) : list.length && !list[0].account_id ? ACCOUNT_MISSING : ''
  return { shown: true, groups, list, many, each: each && !list.length, problem, assign: many ? assignText(list.reduce((s, r) => s + r.cents, 0), totalCents) : '' }
}

// The rows to keep in the state (an auto row stays auto, its amount follows).
const kept = (list) => list.map(({ account_id, text, auto }) => (auto ? { account_id, auto } : { account_id, text }))

// The next state after each step in the field. `now` is resolveChoice's.
export const pickAccount = (now, index, accountId, payer) => {
  if (!accountId && !now.many) return { payer, list: [] }
  const list = now.list.length ? now.list : [{ account_id: '' }]
  return { payer, list: kept(list.map((r, i) => (i === index ? { ...r, account_id: accountId } : r))) }
}
export const typeAmount = (now, index, text, payer) => ({ payer, list: kept(now.list.map((r, i) => (i === index ? { ...r, text, auto: false } : r))) })
// "+ Add payment": the rows there keep their amounts, the new one takes what
// is left and follows it until it is typed.
export function addPayment(now, totalCents, payer) {
  const list = now.many ? now.list : [{ account_id: now.list[0]?.account_id ?? '', text: moneyText(fromCents(totalCents)) }]
  return { payer, list: [...kept(list.map((r) => ({ ...r, auto: false }))), { account_id: '', auto: true }] }
}
export const removePayment = (now, index, payer) => {
  const list = now.list.filter((_, i) => i !== index)
  return { payer, list: list.length > 1 ? kept(list) : [{ account_id: list[0]?.account_id ?? '' }] }
}

// The payments as cents per account ([] for "each payer's main account").
export const chosenPayments = (now) => now.list.map((r) => ({ account_id: r.account_id, cents: r.cents }))

// The account columns to save for one expense; {} when the form shows no
// account (nothing is sent: before 035, without accounts, before the start).
export function savedAccount(now, accounts) {
  if (!now.shown || !now.list.length) return {}
  if (!now.many) return { account_id: now.list[0].account_id, account_parts: null }
  const total = now.list.reduce((s, r) => s + r.cents, 0)
  return splitPayments([{ cents: total }], chosenPayments(now), accounts)[0]
}

// The account columns per line of a purchase ([{ cents, payer }] in receipt
// order), and the payments the database checks them against.
// → { lines: [{} | columns], payments: null | [{ account_id, amount }] }
export function savedLines(now, lines, accounts) {
  if (!now.shown || !now.list.length) return { lines: lines.map(() => ({})), payments: null }
  if (!now.many) return { lines: lines.map(() => ({ account_id: now.list[0].account_id, account_parts: null })), payments: null }
  const payments = chosenPayments(now)
  const split = splitPayments(lines, payments, accounts)
  if (!split) throw new Error('The payments must add up to the receipt exactly.')
  return { lines: split, payments: payments.map((p) => ({ account_id: p.account_id, amount: fromCents(p.cents) })) }
}
