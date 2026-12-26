import { useMemo, useState } from 'react'
import { AlertTriangle, ArrowLeftRight, Archive, ChevronDown, Pencil, Plus, Trash2 } from 'lucide-react'
import { Button } from '../ui/Button'
import { ClosedBar } from '../ui/ClosedBar'
import { cn } from '../../lib/cn'
import { useOnline } from '../../lib/connection'
import { ACCOUNT_OPTIONS } from '../../lib/payers'
import { localDateString } from '../../lib/week'
import { payerLabel } from '../../lib/sharedParts'
import { isStartingBalance } from '../../lib/transfers'
import {
  ACCOUNT_KINDS, CORRECTION, EXPIRED, VOUCHER, accountList, accountMovements, accountName, accountTransferText, accountsStart, balancesOn, correctionMonths, dayText, debtText, debtsOf,
  euroText, isUsed, lastCheckText, ownedBy, signedText, toCents, totalOn, withoutAccount, withoutAccountText,
} from '../../lib/accounts'
import { deleteTransfer } from '../../hooks/useTransfers'
import { changeAccount, deleteAccount, deleteEntry, deleteSettlement, fillMainAccounts, setMainAccount } from '../../hooks/useAccounts'
import { TransferForm } from './TransfersSection'
import { AccountForm, AccountTransferForm, CheckBalanceForm, CorrectionForm, DepositForm, ExpiredForm, SettleForm, TurnIntoExpenseForm } from './AccountForms'

// Money → "Accounts" (plan 9U, K329), between Income and Orders, in place of
// "Transfers" once there is an account: what is in each account today (not
// in the period on screen), who owes whom, the corrections, and what moved
// between the accounts in the period. Everything is inline, one form at a
// time, and every change has Undo.
//   accounts  – every account
//   rows      – hooks/useAccounts useAccountRows (null: not known now)
//   from, to  – the period on screen, [from, to)
//   transfers – every transfer (those of before the accounts start too)
//   orders    – every order (one may use an account)
export function AccountsSection({ accounts, rows, from, to, transfers, orders = [], mainCategories, subsOf, shopName = () => null }) {
  const online = useOnline()
  const today = localDateString()
  // The one open form: { kind, id }.
  const [form, setForm] = useState(null)
  const [openId, setOpenId] = useState(null)
  const [monthsOpen, setMonthsOpen] = useState(false)
  const [listOpen, setListOpen] = useState(false)
  const [archivedOpen, setArchivedOpen] = useState(false)
  const close = () => setForm(null)
  const isOpen = (kind, id = null) => form?.kind === kind && form.id === id
  const open = (kind, id = null) => setForm({ kind, id })

  const start = accountsStart(accounts)
  const balances = useMemo(() => (rows ? balancesOn(accounts, rows, today) : null), [accounts, rows, today])
  const debts = useMemo(() => (rows ? debtsOf(accounts, rows, today) : []), [accounts, rows, today])
  const months = useMemo(() => correctionMonths(rows?.entries ?? [], today), [rows, today])
  const missing = useMemo(() => withoutAccount(accounts, rows ?? {}), [accounts, rows])
  const list = useMemo(() => accountList({ transfers, entries: rows?.entries, settlements: rows?.settlements }, from, to), [transfers, rows, from, to])
  const active = accounts.filter((a) => !a.archived_at)
  const archived = accounts.filter((a) => a.archived_at)
  const noOpening = active.filter((a) => a.opening_amount == null)
  const debtCents = (s) => debts.find((d) => d.debtor === s.debtor_code && d.creditor === s.creditor_code)?.cents ?? 0

  const accountRow = (account) => (
    <AccountRow
      key={account.id}
      account={account}
      accounts={accounts}
      balance={balances?.get(account.id) ?? null}
      known={Boolean(balances)}
      today={today}
      open={openId === account.id}
      onToggle={() => {
        setOpenId((now) => (now === account.id ? null : account.id))
        close()
      }}
      rows={rows}
      used={!rows || isUsed(account, rows, orders)}
      shopName={shopName}
      isOpen={isOpen}
      onForm={open}
      onClose={close}
    />
  )

  return (
    <section aria-label="Accounts" className="space-y-4">
      <div className="flex flex-wrap justify-between items-center gap-2">
        <h2 className="text-xl font-extrabold text-[var(--color-primary)]">Accounts</h2>
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" onClick={() => open('transfer')} className="min-h-9 px-3 py-1.5 text-xs">
            <Plus size={14} /> Add transfer
          </Button>
          <Button variant="ghost" onClick={() => open('account')} className="min-h-9 px-3 py-1.5 text-xs">
            <Plus size={14} /> Add account
          </Button>
        </div>
      </div>

      {isOpen('transfer') && <AccountTransferForm accounts={accounts} onClose={close} />}
      {isOpen('account') && <AccountForm accounts={accounts} onClose={close} />}

      {today < start && <p className="text-xs text-[var(--color-text-muted)]">Accounts start on {dayText(start)}. Until then everything is counted as before.</p>}
      {!rows && <p className="text-xs text-[var(--color-text-muted)]">{online ? 'Reading the balances…' : 'The balances need a connection.'}</p>}

      <div className="space-y-3">
        {ACCOUNT_OPTIONS.map((o) => {
          const own = ownedBy(active, o.value)
          if (!own.length) return null
          return (
            <div key={o.value} role="group" aria-label={`Accounts of ${o.label}`} className="space-y-1.5">
              <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] px-1">{o.label}</p>
              {own.map(accountRow)}
            </div>
          )
        })}
        {balances && today >= start && (
          <p className="flex justify-between items-baseline gap-2 px-3 text-xs font-bold text-[var(--color-text)]">
            <span className="min-w-0 break-words">
              All accounts today
              {noOpening.length > 0 && <span className="block text-[10px] font-normal text-[var(--color-text-muted)]">without {noOpening.map((a) => a.name).join(', ')}</span>}
            </span>
            <Money cents={totalOn(accounts, balances, today)} className="text-sm" />
          </p>
        )}
      </div>

      {debts.map((debt) => {
        const id = `${debt.debtor}|${debt.creditor}`
        return (
          <div key={id} className="space-y-2">
            <div className="rounded-2xl border border-amber-400/60 bg-amber-500/10 px-3 py-1.5 flex justify-between items-center gap-2">
              <p className="text-xs font-bold text-[var(--color-text)] min-w-0 break-words">{debtText(debt)}</p>
              <Button variant="ghost" onClick={() => open('settle', id)} className="min-h-9 px-3 py-1.5 text-xs shrink-0">
                Settle
              </Button>
            </div>
            {isOpen('settle', id) && <SettleForm key={debt.cents} debt={debt} accounts={accounts} onClose={close} />}
          </div>
        )
      })}

      {missing.count > 0 && <WithoutAccount missing={missing} />}

      {months.length > 0 && (
        <div className="text-xs text-[var(--color-text-soft)]">
          <button type="button" onClick={() => setMonthsOpen((v) => !v)} aria-expanded={monthsOpen} className="min-h-9 w-full flex justify-between items-center gap-2 px-1 text-left">
            <span className="min-w-0 break-words">{months[0].text}</span>
            {months.length > 1 && <ChevronDown size={14} className={cn('shrink-0 transition-transform', monthsOpen && 'rotate-180')} />}
          </button>
          {monthsOpen && months.slice(1).map((m) => (
            <p key={m.month} className="px-1 py-1 break-words">
              {m.text}
            </p>
          ))}
        </div>
      )}

      <div className="space-y-2">
        <ClosedBar icon={ArrowLeftRight} label={`Transfers and corrections (${list.length})`} open={listOpen} onToggle={() => setListOpen((v) => !v)} />
        {listOpen && list.length === 0 && <p className="text-xs text-[var(--color-text-muted)] px-1">Nothing in this period.</p>}
        {listOpen &&
          list.map((x) => (
            <div key={x.key} className="space-y-2">
              <ListRow x={x} accounts={accounts} onEdit={() => open('edit', x.key)} onExpense={() => open('expense', x.key)} />
              {isOpen('expense', x.key) && <TurnIntoExpenseForm entry={x.row} accounts={accounts} mainCategories={mainCategories} subsOf={subsOf} onClose={close} />}
              {isOpen('edit', x.key) &&
                (x.kind === CORRECTION ? (
                  <CorrectionForm entry={x.row} onClose={close} />
                ) : x.kind === EXPIRED ? (
                  <ExpiredForm account={accounts.find((a) => a.id === x.row.account_id)} balance={balances?.get(x.row.account_id) ?? 0} initial={x.row} onClose={close} />
                ) : x.kind === 'deposit' ? (
                  <DepositForm settlement={x.row} limitCents={debtCents(x.row) + x.cents} onClose={close} />
                ) : isStartingBalance(x.row) ? (
                  <TransferForm initial={x.row} allRows={transfers} onClose={close} />
                ) : (
                  <AccountTransferForm initial={x.row} accounts={accounts} settlement={x.settlement} limitCents={x.settlement ? debtCents(x.settlement) + x.cents : null} onClose={close} />
                ))}
            </div>
          ))}
      </div>

      {archived.length > 0 && (
        <div className="space-y-2">
          <ClosedBar icon={Archive} label={`Archived accounts (${archived.length})`} open={archivedOpen} onToggle={() => setArchivedOpen((v) => !v)} />
          {archivedOpen && archived.map(accountRow)}
        </div>
      )}
    </section>
  )
}

function Money({ cents, className, signed = false }) {
  return <span className={cn('font-mono font-bold shrink-0', cents < 0 ? 'text-[var(--color-money-out)]' : 'text-[var(--color-text)]', className)}>{signed ? signedText(cents) : euroText(cents)}</span>
}

const Tag = ({ children, className }) => <span className={cn('px-2 py-0.5 rounded-full text-[10px] font-bold border shrink-0', className)}>{children}</span>

// One account: its balance today; tapped, what can be done with it and what
// moved in it since the last check (or all of it).
function AccountRow({ account, accounts, balance, known, today, open, onToggle, rows, used, shopName, isOpen, onForm, onClose }) {
  const [all, setAll] = useState(false)
  const started = account.opening_date <= today
  const unset = account.opening_amount == null
  const since = all ? null : account.last_check_date
  const moves = open && rows ? accountMovements(account, rows, accounts, { since, shopName }) : []
  const canArchive = !account.is_main && balance === 0
  const only = !accounts.some((a) => a.owner_code === account.owner_code && a.id !== account.id)
  const action = 'min-h-9 px-3 py-1.5 text-xs'
  return (
    <div className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] shadow-sm text-xs">
      <button type="button" onClick={onToggle} aria-expanded={open} className="w-full min-h-11 p-3 flex justify-between items-center gap-3 text-left">
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="font-bold text-[var(--color-text)] break-words">{account.name}</span>
            {account.is_main && <Tag className="border-[var(--color-primary)]/40 text-[var(--color-primary)]">Main</Tag>}
            {account.archived_at && <Tag className="border-[var(--color-border)] text-[var(--color-text-muted)]">Archived</Tag>}
          </span>
          <span className="block text-[10px] text-[var(--color-text-muted)]">
            {ACCOUNT_KINDS.find((k) => k.value === account.kind)?.label}
            {!started ? ` · starts on ${dayText(account.opening_date)}` : lastCheckText(account) ? ` · ${lastCheckText(account)}` : ''}
          </span>
        </span>
        <span className="flex items-center gap-2 shrink-0">
          {unset ? <span className="text-[11px] font-bold text-amber-300">Set the opening balance</span> : started && known ? <Money cents={balance} className="text-sm" /> : !started ? <Money cents={toCents(account.opening_amount)} /> : null}
          <ChevronDown size={14} className={cn('text-[var(--color-icon-muted)] transition-transform', open && 'rotate-180')} />
        </span>
      </button>

      {open && (
        <div className="px-3 pb-3 space-y-3">
          <div className="flex flex-wrap gap-2">
            {started && !unset && known && !account.archived_at && (
              <Button className={action} onClick={() => onForm('check', account.id)}>
                Check balance
              </Button>
            )}
            <Button variant="ghost" className={action} onClick={() => onForm('account', account.id)}>
              {unset ? 'Set the opening balance' : 'Edit'}
            </Button>
            {account.kind === VOUCHER && started && !unset && known && (
              <Button variant="ghost" className={action} onClick={() => onForm('expired', account.id)}>
                Vouchers expired
              </Button>
            )}
            {!account.is_main && !account.archived_at && account.kind !== VOUCHER && (
              <Button variant="ghost" className={action} onClick={() => setMainAccount(account, accounts)}>
                Make main account
              </Button>
            )}
            {account.archived_at ? (
              <Button variant="ghost" className={action} onClick={() => changeAccount(account, { archived_at: null }, `${account.name} is back`)}>
                Bring back
              </Button>
            ) : (
              canArchive && (
                <Button variant="ghost" className={action} onClick={() => changeAccount(account, { archived_at: new Date().toISOString() }, `${account.name} archived`)}>
                  Archive
                </Button>
              )
            )}
            {!used && (!account.is_main || only) && (
              <Button variant="danger" className={action} onClick={() => deleteAccount(account)}>
                <Trash2 size={13} /> Delete
              </Button>
            )}
          </div>
          {used && known && !canArchive && !account.archived_at && (
            <p className="text-[10px] text-[var(--color-text-muted)]">{account.is_main ? 'To archive it, first make another account the main one.' : 'It can be archived once its balance is €0.00.'}</p>
          )}

          {isOpen('check', account.id) && <CheckBalanceForm account={account} balance={balance} onClose={onClose} />}
          {isOpen('account', account.id) && <AccountForm initial={account} accounts={accounts} rows={rows} onClose={onClose} />}
          {isOpen('expired', account.id) && <ExpiredForm account={account} balance={balance ?? 0} onClose={onClose} />}

          {rows && (
            <div role="group" aria-label={`Movements of ${account.name}`} className="space-y-1">
              <div className="flex flex-wrap justify-between items-center gap-x-3">
                <p className="text-[10px] font-bold uppercase text-[var(--color-text-muted)]">{since ? `Since the last check (${dayText(since)})` : `Since ${dayText(account.opening_date)}`}</p>
                {account.last_check_date && (
                  <button type="button" onClick={() => setAll((v) => !v)} className="min-h-9 text-[11px] font-bold text-[var(--color-accent)]">
                    {all ? 'Only since the last check' : 'Show all'}
                  </button>
                )}
              </div>
              {moves.length === 0 && <p className="text-[11px] text-[var(--color-text-muted)]">No movements.</p>}
              {moves.map((m) => (
                <div key={m.key} className="flex justify-between items-baseline gap-3 py-1 border-t border-[var(--color-border)]">
                  <span className="min-w-0">
                    <span className="block text-[var(--color-text)] break-words">
                      {m.text}
                      {m.count > 1 ? ` (${m.count})` : ''}
                    </span>
                    <span className="block text-[10px] text-[var(--color-text-muted)] break-words">
                      {dayText(m.day)}
                      {m.payer && m.payer !== account.owner_code ? ` · for ${payerLabel(m.payer)}` : ''}
                      {m.day > today ? ' · not counted yet' : ''}
                      {m.note ? ` · ${m.note}` : ''}
                    </span>
                  </span>
                  <Money cents={m.cents} signed />
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// Entries since the start that no account counts (K339).
function WithoutAccount({ missing }) {
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  const fill = async () => {
    if (busy) return
    setBusy(true)
    await fillMainAccounts()
    setBusy(false)
  }
  return (
    <div className="rounded-2xl border border-amber-400/60 bg-amber-500/10 px-3 py-2 text-xs space-y-1">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="min-h-9 w-full flex items-center gap-1.5 text-left font-bold text-[var(--color-text)]">
        <AlertTriangle size={14} className="shrink-0 text-amber-300" /> {withoutAccountText(missing.count)}
      </button>
      {open && missing.rows.map(({ kind, row, day }) => (
        <p key={`${kind}-${row.id}`} className="text-[11px] text-[var(--color-text-soft)] break-words">
          {dayText(day)} · {kind === 'expense' ? row.description || 'Expense' : kind === 'income' ? row.source || 'Income' : 'Transfer'} · {euroText(toCents(row.amount))}
        </p>
      ))}
      {missing.intoVouchers > 0 ? (
        <p className="text-[11px] text-[var(--color-text-muted)]">
          The main account of one of these transfers is vouchers, and vouchers can't be transferred: first make another account the main one, or edit the transfer and choose.
        </p>
      ) : missing.fillable > 0 ? (
        <Button variant="ghost" disabled={busy} onClick={fill} className="min-h-9 px-3 py-1.5 text-xs">
          {busy ? 'Saving…' : 'Use the main accounts'}
        </Button>
      ) : (
        <p className="text-[11px] text-[var(--color-text-muted)]">Their payer has no main account on that day: edit each one and choose.</p>
      )}
    </div>
  )
}

function ListRow({ x, accounts, onEdit, onExpense }) {
  const { kind, row, cents, day } = x
  const correction = kind === CORRECTION
  const entry = correction || kind === EXPIRED
  const what = correction ? 'correction' : kind === EXPIRED ? 'expired vouchers' : kind === 'transfer' ? 'transfer' : 'settlement'
  const text = entry ? accountName(accounts, row.account_id) : kind === 'deposit' ? `${payerLabel(row.creditor_code)} → ${payerLabel(row.debtor_code)}` : accountTransferText(row, accounts)
  const remove = () => (entry ? deleteEntry(row) : kind === 'transfer' ? deleteTransfer(row.id) : deleteSettlement(x.settlement, kind === 'deposit' ? null : row))
  const icon = 'w-9 h-9 flex items-center justify-center text-[var(--color-icon-muted)] transition'
  return (
    <div className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-2xl shadow-sm text-xs p-3 flex justify-between items-center gap-3">
      <div className="min-w-0 space-y-0.5">
        <p className="flex flex-wrap items-center gap-1.5">
          {correction && <Tag className="bg-amber-400 border-transparent text-black">CORRECTION</Tag>}
          {kind === EXPIRED && <Tag className="bg-[var(--color-surface-soft)] border-[var(--color-border)] text-[var(--color-text)]">EXPIRED</Tag>}
          {(kind === 'settlement' || kind === 'deposit') && <Tag className="border-[var(--color-primary)]/40 text-[var(--color-primary)]">{kind === 'deposit' ? 'Counted as a deposit' : 'Debt paid back'}</Tag>}
          <span className="font-bold text-[var(--color-text)] break-words min-w-0">{text}</span>
        </p>
        <span className="text-[10px] text-[var(--color-text-muted)] block">{dayText(day)}</span>
        {row.note && <span className={cn('block break-words', correction ? 'text-[11px] text-[var(--color-text-soft)]' : 'text-[10px] text-[var(--color-text-muted)]')}>{row.note}</span>}
        {correction && cents < 0 && (
          <button type="button" onClick={onExpense} className="min-h-9 text-[11px] font-bold text-[var(--color-accent)]">
            Turn into expense
          </button>
        )}
      </div>
      <div className="flex items-center gap-1 shrink-0">
        <Money cents={cents} signed={entry} className="mr-1" />
        <button type="button" onClick={onEdit} title={`Edit ${what}`} aria-label={`Edit ${what}`} className={cn(icon, 'hover:text-[var(--color-primary)]')}>
          <Pencil size={13} />
        </button>
        <button type="button" onClick={remove} title={`Delete ${what}`} aria-label={`Delete ${what}`} className={cn(icon, 'hover:text-red-400')}>
          <Trash2 size={13} />
        </button>
      </div>
    </div>
  )
}
