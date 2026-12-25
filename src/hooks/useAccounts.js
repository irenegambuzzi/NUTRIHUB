import { useMemo } from 'react'
import { supabase } from '../lib/supabaseClient'
import { attempt, deleteWithUndo, must } from '../lib/db'
import { useOnline } from '../lib/connection'
import { showToast } from '../lib/feedback'
import { emptyStore } from '../lib/tableStore'
import { accountEntryStore, accountExpenses, accountIncome, allExpenseStores, moneyAccountStore, settlementStore, transferStore } from '../lib/stores'
import { CORRECTION, accountsStart, balancesOn, euroText, fromCents, toCents } from '../lib/accounts'

// Accounts (plan 9U, supabase/035_accounts.sql): reading them, and every
// change made in Money → "Accounts". The forms save the account of an entry
// themselves; balances are never saved, only counted from the rows.

// The accounts: `accounts` as this device has them ([] before 035 or without
// any), `ready` whether the table is there (true / false / null: not known
// yet). The app reads them once, right after the login (AccountsReader in
// App.jsx), so every form knows them before it opens and only follows.
export function useAccounts() {
  const state = moneyAccountStore.useKnownRows()
  return useMemo(() => ({ accounts: state.missing ? [] : state.rows, ready: state.missing ? false : state.loaded ? true : null }), [state])
}
export function AccountsReader() {
  moneyAccountStore.useRows()
  return null
}
export const accountsNow = () => (moneyAccountStore.getSnapshot().missing ? [] : moneyAccountStore.getSnapshot().rows)

// Every row an account's balance is made of, since accounts start:
// { expenses, income, transfers, entries, settlements } — or null while any
// of it isn't known (not read yet, offline, a failed read), or there is no
// account. `needed` false: nothing is read.
export function useAccountRows(accounts, needed = true) {
  const online = useOnline()
  const start = needed ? accountsStart(accounts) : null
  const expenses = (start ? accountExpenses(start) : emptyStore).useRows()
  const income = (start ? accountIncome(start) : emptyStore).useRows()
  const transfers = (start ? transferStore : emptyStore).useRows()
  const entries = (start ? accountEntryStore : emptyStore).useRows()
  const settlements = (start ? settlementStore : emptyStore).useRows()
  return useMemo(() => {
    if (!start || !online || ![expenses, income, transfers, entries, settlements].every((s) => s.loaded)) return null
    return { expenses: expenses.rows, income: income.rows, transfers: transfers.rows.filter((t) => t.transfer_date >= start), entries: entries.rows, settlements: settlements.rows }
  }, [start, online, expenses, income, transfers, entries, settlements])
}

// Balances on `day` for a form (a voucher account chosen): Map or null.
export function useBalances(accounts, day, needed) {
  const rows = useAccountRows(accounts, needed)
  return useMemo(() => (rows ? balancesOn(accounts, rows, day) : null), [accounts, rows, day])
}

// ── The accounts themselves ───────────────────────────────────────

const refreshAccounts = () => moneyAccountStore.refresh()
// Every row that carries an account, read again.
const refreshRows = () => Promise.all([refreshAccounts(), ...[transferStore, accountEntryStore, settlementStore, ...accountIncome.all(), ...allExpenseStores()].filter((s) => s.isStarted()).map((s) => s.refresh())])
// The database says why it refused (its messages are written to be read).
export const reason = (error) => (error?.code === 'P0001' || error?.code === '42501' ? error.message : error?.code === '23505' && /money_accounts_name_key/.test(error.message) ? 'There is an account with this name already.' : undefined)
// The same for the forms of before the accounts: only once there are any.
export const accountReason = (error) => (accountsNow().length ? reason(error) : undefined)
const save = (fn, onFail = refreshAccounts) => attempt(fn, { retry: false, messageOf: reason, onFail })

async function patchAccount(id, patch) {
  const saved = must(await supabase.from('money_accounts').update(patch).eq('id', id).select())
  moneyAccountStore.upsertLocal(saved)
  return saved[0]
}

// `id` is made once per form, so a second press can't add it twice.
export const addAccount = (id, row) =>
  save(async () => {
    const saved = must(await supabase.from('money_accounts').upsert([{ id, ...row }], { onConflict: 'id' }).select())
    moneyAccountStore.upsertLocal(saved)
    showToast({ message: `Account added · ${row.name}` })
    return saved[0]
  })

// Changes some columns of an account; Undo puts the old values back.
export function changeAccount(account, patch, message) {
  const before = Object.fromEntries(Object.keys(patch).map((k) => [k, account[k] ?? null]))
  return save(async () => {
    const saved = await patchAccount(account.id, patch)
    showToast({ message, action: { label: 'Undo', onClick: () => save(() => patchAccount(account.id, before)) } })
    return saved
  })
}

// Only an account nothing uses (the database checks); Undo puts it back.
export const deleteAccount = (account) =>
  deleteWithUndo({
    message: `Account deleted · ${account.name}`,
    remove: async () => {
      const rows = must(await supabase.from('money_accounts').delete().eq('id', account.id).select())
      moneyAccountStore.removeLocal([account.id])
      return rows
    },
    restore: async (rows) => {
      if (rows.length) moneyAccountStore.upsertLocal(must(await supabase.from('money_accounts').upsert(rows).select()))
    },
    onFail: refreshAccounts,
  })

// Only the forms filled in later follow it; no entry changes.
export function setMainAccount(account, accounts) {
  const old = accounts.find((a) => a.owner_code === account.owner_code && a.is_main)
  const set = async (id) => {
    must(await supabase.rpc('set_main_account', { account_id: id }))
    await refreshAccounts()
  }
  return save(async () => {
    await set(account.id)
    showToast({ message: `${account.name} is the main account now — entries saved before stay as they are.`, action: old && old.id !== account.id ? { label: 'Undo', onClick: () => save(() => set(old.id)) } : null })
  })
}

// "Use the main accounts" on the entries without one.
export const fillMainAccounts = () =>
  save(async () => {
    const count = Number(must(await supabase.rpc('fill_main_accounts', {}))) || 0
    await refreshRows()
    showToast({ message: count === 1 ? '1 entry got its main account' : `${count} entries got their main account` })
    return count
  }, refreshRows)

// ── Check balance, corrections, expired vouchers (K330, K333, K334) ─

const putEntry = async (row) => {
  const saved = must(await supabase.from('account_entries').upsert([row]).select())
  accountEntryStore.upsertLocal(saved)
  return saved[0]
}
const dropEntry = async (id) => {
  must(await supabase.from('account_entries').delete().eq('id', id))
  accountEntryStore.removeLocal([id])
}
const checkOf = (a) => ({ last_check_date: a.last_check_date ?? null, last_check_amount: a.last_check_amount ?? null, last_check_diff: a.last_check_diff ?? null })
const entryName = (row) => (row.kind === CORRECTION ? 'Correction' : 'Vouchers expired')
const refreshEntries = () => Promise.all([accountEntryStore.refresh(), refreshAccounts()])

// The real balance is what the app says: only the last check is kept.
export function saveCheckMatches(account, { day, cents }) {
  return save(async () => {
    const saved = await patchAccount(account.id, { last_check_date: day, last_check_amount: fromCents(cents), last_check_diff: 0 })
    showToast({ message: `${account.name} checked · matches`, action: { label: 'Undo', onClick: () => save(() => patchAccount(account.id, checkOf(account))) } })
    return saved
  })
}

// "Save correction": the difference as a correction with its note, and the
// last check. Undo takes both away again.
export function saveCorrection(account, { id, day, realCents, diffCents, note }) {
  return save(async () => {
    const entry = await putEntry({ id, kind: CORRECTION, account_id: account.id, entry_date: day, amount: fromCents(diffCents), note: note.trim() })
    try {
      await patchAccount(account.id, { last_check_date: day, last_check_amount: fromCents(realCents), last_check_diff: fromCents(diffCents) })
    } catch (error) {
      await dropEntry(id)
      throw error
    }
    const undo = () =>
      save(async () => {
        await dropEntry(id)
        await patchAccount(account.id, checkOf(account))
      }, refreshEntries)
    showToast({ message: `Correction saved · ${account.name} · ${diffCents < 0 ? '−' : '+'}${euroText(Math.abs(diffCents))}`, action: { label: 'Undo', onClick: undo } })
    return entry
  }, refreshEntries)
}

// "Vouchers expired": `cents` above 0 leave the account.
export const saveExpired = (account, { id, day, cents, note }) =>
  save(async () => {
    const entry = await putEntry({ id, kind: 'expired', account_id: account.id, entry_date: day, amount: fromCents(-cents), note: note.trim() || null })
    showToast({ message: `Vouchers expired · ${account.name} · −${euroText(cents)}`, action: { label: 'Undo', onClick: () => save(() => dropEntry(id), refreshEntries) } })
    return entry
  }, refreshEntries)

export function changeEntry(before, patch) {
  const put = async (values) => {
    const saved = must(await supabase.from('account_entries').update(values).eq('id', before.id).select())
    accountEntryStore.upsertLocal(saved)
    return saved[0]
  }
  const old = Object.fromEntries(Object.keys(patch).map((k) => [k, before[k] ?? null]))
  return save(async () => {
    const saved = await put(patch)
    showToast({ message: `${entryName(before)} changed`, action: { label: 'Undo', onClick: () => save(() => put(old), refreshEntries) } })
    return saved
  }, refreshEntries)
}

export const deleteEntry = (row) =>
  deleteWithUndo({
    message: `${entryName(row)} deleted`,
    remove: async () => {
      const rows = must(await supabase.from('account_entries').delete().eq('id', row.id).select())
      accountEntryStore.removeLocal([row.id])
      return rows
    },
    restore: async (rows) => {
      for (const r of rows) await putEntry(r)
    },
    onFail: refreshEntries,
  })

// "Turn into expense": the minus correction goes and the expense comes, in
// one step in the database, so the balance never changes. Undo: the same
// step back.
export function correctionToExpense(entry, expense) {
  const send = async (payload) => {
    const answer = must(await supabase.rpc('correction_to_expense', { payload }))
    if (answer.expense) allExpenseStores().forEach((s) => s.upsertLocal([answer.expense]))
    else allExpenseStores().forEach((s) => s.removeLocal([expense.id]))
    if (answer.entry) accountEntryStore.upsertLocal([answer.entry])
    else accountEntryStore.removeLocal([entry.id])
    return answer
  }
  const refresh = () => Promise.all([refreshEntries(), ...allExpenseStores().map((s) => s.refresh())])
  return save(async () => {
    const answer = await send({ entry_id: entry.id, expense })
    showToast({ message: `The correction is an expense now · ${euroText(-toCents(entry.amount))}`, action: { label: 'Undo', onClick: () => save(() => send({ undo: true, expense_id: expense.id, entry }), refresh) } })
    return answer
  }, refresh)
}

// ── Debts paid back ───────────────────────────────────────────────

const refreshSettled = () => Promise.all([settlementStore.refresh(), transferStore.refresh()])
const putSettlement = async (payload) => {
  const answer = must(await supabase.rpc('save_settlement', { payload }))
  settlementStore.upsertLocal([answer.settlement])
  if (answer.transfer) transferStore.upsertLocal([answer.transfer])
  return answer
}
const dropSettlement = async ({ settlement, transfer }) => {
  if (transfer) must(await supabase.from('transfers').delete().eq('id', transfer.id))
  else must(await supabase.from('debt_settlements').delete().eq('id', settlement.id))
  settlementStore.removeLocal([settlement.id])
  if (transfer) transferStore.removeLocal([transfer.id])
}

// "Settle": the money moves (a transfer with accounts), or the debt counts
// as a deposit (`transfer` null).
export const settleDebt = (payload) =>
  save(async () => {
    const answer = await putSettlement(payload)
    const s = answer.settlement
    showToast({
      message: `${answer.transfer ? 'Settled' : 'Counted as a deposit'} · ${euroText(toCents(s.amount))}`,
      action: { label: 'Undo', onClick: () => save(() => dropSettlement(answer), refreshSettled) },
    })
    return answer
  }, refreshSettled)

// Deleting a settlement brings the debt back; Undo brings both back.
export const deleteSettlement = (settlement, transfer = null) =>
  deleteWithUndo({
    message: transfer ? 'Settlement and its transfer deleted — the debt is back' : 'Settlement deleted — the debt is back',
    remove: async () => {
      await dropSettlement({ settlement, transfer })
      return { settlement, transfer }
    },
    restore: (payload) => putSettlement(payload),
    onFail: refreshSettled,
  })

export function changeSettlement(before, patch) {
  const put = async (values) => {
    const saved = must(await supabase.from('debt_settlements').update(values).eq('id', before.id).select())
    settlementStore.upsertLocal(saved)
    return saved[0]
  }
  const old = Object.fromEntries(Object.keys(patch).map((k) => [k, before[k] ?? null]))
  return save(async () => {
    const saved = await put(patch)
    showToast({ message: 'Settlement changed', action: { label: 'Undo', onClick: () => save(() => put(old), refreshSettled) } })
    return saved
  }, refreshSettled)
}
