import { useState } from 'react'
import { AlertTriangle, Check, Plus, X } from 'lucide-react'
import { Button } from '../ui/Button'
import { DateField } from '../ui/DateField'
import { Input, Label } from '../ui/Field'
import { DecimalHint, DecimalInput } from '../ui/DecimalInput'
import { MoneyCategorySelect } from '../ui/MoneyCategorySelect'
import { AccountSelect } from './AccountField'
import { PayerSelect } from './PayerSelect'
import { ShopPicker } from './ShopPicker'
import { cn } from '../../lib/cn'
import { moneyText } from '../../lib/decimal'
import { localDateString } from '../../lib/week'
import { ACCOUNT_OPTIONS, JOINT, PAYER_MISSING } from '../../lib/payers'
import { payerLabel } from '../../lib/sharedParts'
import { typedAmount } from '../../lib/transfers'
import {
  ACCOUNT_KINDS, VOUCHER, accountById, accountProblem, accountTransferProblem, accountsStart, amountDayProblem, dayText, euroText, firstUse, fromCents,
  hasAccountsOn, isUsed, isVoucher, kindProblem, lastCheckText, newAccountDay, ownerProblem, signedText, toCents, transferChoices, transferMainOn,
} from '../../lib/accounts'
import { addTransfer, updateTransfer } from '../../hooks/useTransfers'
import { addAccount, changeAccount, changeEntry, changeSettlement, correctionToExpense, saveCheckMatches, saveCorrection, saveExpired, settleDebt } from '../../hooks/useAccounts'
import { useShops } from '../../hooks/useShops'

// The inline forms of Money → "Accounts" (plan 9U): no popups. Each keeps
// what was typed when a save fails (the toast says why), and makes its id
// once, so pressing Save again can't save it twice.

// Under "From" and "To": why vouchers aren't there, and who has no other
// account (`codes`: the owners a debt is between; null: any).
function TransferHint({ accounts, day, groups, codes = null }) {
  if (!hasAccountsOn(accounts, day)) return null
  const without = (codes ?? []).filter((code) => !groups.some((g) => g.code === code))
  if (!without.length && !accounts.some((a) => a.kind === VOUCHER && !a.archived_at)) return null
  return (
    <Grey>
      Vouchers can't be transferred.
      {without.length > 0 && ` ${without.map(payerLabel).join(' and ')} ${without.length === 1 ? 'has' : 'have'} no account for this on that day: add one first.`}
    </Grey>
  )
}

const Grey = ({ children }) => <p className="text-[11px] text-[var(--color-text-muted)] break-words">{children}</p>

function FormCard({ title, onClose, onSubmit, dirty = false, problem = '', children, actions }) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        onSubmit?.()
      }}
      data-unsaved={dirty ? '' : undefined}
      aria-label={title}
      className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3 space-y-3"
    >
      <div className="flex justify-between items-center gap-2">
        <p className="text-xs font-bold text-[var(--color-primary)] uppercase min-w-0 break-words">{title}</p>
        <button type="button" onClick={onClose} aria-label="Close" className="w-9 h-9 shrink-0 flex items-center justify-center text-[var(--color-icon-muted)] hover:text-[var(--color-text)]">
          <X size={16} />
        </button>
      </div>
      {children}
      {problem && <p className="text-xs text-red-400">{problem}</p>}
      <div className="flex flex-wrap gap-2">{actions}</div>
    </form>
  )
}

const CancelSave = ({ onClose, busy, label, add = false, disabled = false }) => (
  <>
    <Button type="button" variant="ghost" onClick={onClose} className="flex-1 min-h-9">
      Cancel
    </Button>
    <Button type="submit" disabled={busy || disabled} className="flex-1 min-h-9">
      {add ? <Plus size={16} /> : <Check size={16} />} {busy ? 'Saving…' : label}
    </Button>
  </>
)

function Pills({ label, options, value, onChange }) {
  return (
    <div>
      <Label>{label}</Label>
      <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            aria-pressed={value === o.value}
            onClick={() => onChange(o.value)}
            className={cn('min-h-9 px-3 rounded-full text-xs font-bold border', value === o.value ? 'bg-[var(--color-accent)] border-transparent text-white' : 'border-[var(--color-border)] text-[var(--color-text)]')}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  )
}

function DayField({ value, onChange, onValidity, label = 'Date' }) {
  return (
    <div>
      <Label>{label}</Label>
      <DateField label={label} required value={value} onChange={onChange} onValidity={onValidity} />
    </div>
  )
}

function AmountField({ value, onChange, label = 'Amount (€)' }) {
  return (
    <div>
      <Label>{label}</Label>
      <DecimalInput value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} placeholder="0.00" />
      <DecimalHint value={value} />
    </div>
  )
}

function NoteField({ value, onChange, label = 'Note (optional)', placeholder }) {
  return (
    <div>
      <Label>{label}</Label>
      <Input value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} placeholder={placeholder} />
    </div>
  )
}

// An amount that may be below zero: the number keyboard of a phone has no
// minus, so there is a button for it (a typed "-" works too).
const signedStart = (amount) => ({ text: amount == null ? '' : moneyText(Math.abs(amount)), minus: Number(amount) < 0 })
const signedCents = ({ text, minus }) => {
  const n = typedAmount(text)
  return Number.isFinite(n) ? toCents(n) * (minus ? -1 : 1) : NaN
}
function SignedAmount({ value, onChange, label }) {
  const type = (text) => onChange(/^\s*[-−]/.test(text) ? { text: text.replace(/^\s*[-−]\s*/, ''), minus: true } : { ...value, text })
  return (
    <div>
      <Label>{label}</Label>
      <div className="flex gap-2">
        <button
          type="button"
          aria-pressed={value.minus}
          aria-label="Below zero"
          onClick={() => onChange({ ...value, minus: !value.minus })}
          className={cn('w-11 min-h-9 shrink-0 rounded-2xl border font-mono font-bold', value.minus ? 'bg-[var(--color-money-out)] border-transparent text-white' : 'border-[var(--color-border)] text-[var(--color-text-muted)]')}
        >
          {value.minus ? '−' : '+'}
        </button>
        <DecimalInput value={value.text} onChange={(e) => type(e.target.value)} aria-label={label} placeholder="0.00" className="flex-1 min-w-0" />
      </div>
      <DecimalHint value={value.text} />
    </div>
  )
}

// Saves once at a time; closes when it worked.
function useSave(onClose) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const run = async (found, work) => {
    if (busy) return
    setProblem(found)
    if (found) return
    setBusy(true)
    const { error } = await work()
    setBusy(false)
    if (!error) onClose()
  }
  return { busy, problem, setProblem, run }
}

// ── An account ────────────────────────────────────────────────────

// "+ Add account" / "Edit". The owner can change while nothing uses the
// account (K342; after that another owner is a new account, K332), the first
// day as long as it isn't after its first entry: the database checks both.
// To edit one: `rows` and `orders`, what uses the accounts (rows from
// hooks/useAccounts useAccountRows; null: not known now).
export function AccountForm({ initial = null, accounts, rows = null, orders = [], onClose }) {
  const [id] = useState(() => initial?.id ?? crypto.randomUUID())
  const [name, setName] = useState(initial?.name ?? '')
  const [owner, setOwner] = useState(initial?.owner_code ?? '')
  const [kind, setKind] = useState(initial?.kind ?? 'bank')
  const [day, setDay] = useState(() => initial?.opening_date ?? newAccountDay(accounts, localDateString()))
  const [dateOk, setDateOk] = useState(true)
  const [opening, setOpening] = useState(() => signedStart(initial?.opening_amount))
  const [place, setPlace] = useState(String(initial?.sort ?? Math.max(0, ...accounts.map((a) => a.sort ?? 0)) + 1))
  const { busy, problem, setProblem, run } = useSave(onClose)
  const cents = signedCents(opening)
  const used = initial && rows ? isUsed(initial, rows, orders) : null
  const first = used ? firstUse(initial, rows, orders) : null
  const changed = (set) => (value) => {
    set(value)
    setProblem('')
  }

  const save = () => {
    const sort = Number(place)
    const found = accountProblem({ name, owner, openingDate: day, dateOk, amountText: opening.text, amount: cents }, accounts, initial?.id) || (initial ? ownerProblem(initial, owner, accounts, used) || kindProblem(initial, kind, rows) : '') || (Number.isInteger(sort) && sort >= 0 ? '' : 'The place in the list is a whole number, like 2.')
    const row = { name: name.trim(), owner_code: owner, kind, opening_date: day, opening_amount: opening.text.trim() ? fromCents(cents) : null, sort }
    run(found, () => (initial ? changeAccount(initial, row, `${row.name} changed`) : addAccount(id, row)))
  }

  return (
    <FormCard title={initial ? `Edit ${initial.name}` : 'Add account'} onClose={onClose} onSubmit={save} dirty={Boolean(name)} problem={problem} actions={<CancelSave onClose={onClose} busy={busy} label={initial ? 'Save' : 'Add account'} add={!initial} />}>
      <div>
        <Label>Name</Label>
        <Input value={name} onChange={(e) => changed(setName)(e.target.value)} aria-label="Name" placeholder="e.g. Bank, Cash, Vouchers" />
      </div>
      {initial && used !== false ? (
        <div>
          <Label>Whose account</Label>
          <p className="text-sm text-[var(--color-text)]">{payerLabel(initial.owner_code)}</p>
          <Grey>
            {used === null
              ? 'What uses this account is not read yet: only then its owner can change.'
              : `Entries use it, so its owner can't change any more: for another owner add a new account${initial.kind === VOUCHER ? '' : ' and transfer the rest'}.`}
          </Grey>
        </div>
      ) : (
        <Pills label="Whose account" options={ACCOUNT_OPTIONS} value={owner} onChange={changed(setOwner)} />
      )}
      <Pills label="Kind" options={ACCOUNT_KINDS} value={kind} onChange={changed(setKind)} />
      <div>
        <DayField label="Starts on" value={day} onChange={changed(setDay)} onValidity={setDateOk} />
        <Grey>Only entries from this day on can use it.{first && ` The first one is of ${dayText(first)}: it can't start later than that.`}</Grey>
      </div>
      <div>
        <SignedAmount label="Opening balance (€)" value={opening} onChange={changed(setOpening)} />
        <Grey>What was in it at the start of {initial && day ? dayText(day) : 'that day'}. Leave it empty if you don't know it yet.</Grey>
        {initial && day && dateOk && day !== initial.opening_date && (
          <p role="status" className="mt-1 text-[11px] text-amber-300 flex items-start gap-1.5">
            <AlertTriangle size={12} className="mt-0.5 shrink-0" /> The start changes from {dayText(initial.opening_date)} to {dayText(day)}: check that this is what was in it at the start of {dayText(day)}.
          </p>
        )}
      </div>
      <div>
        <Label>Place in the list</Label>
        <Input inputMode="numeric" value={place} onChange={(e) => changed(setPlace)(e.target.value)} aria-label="Place in the list" className="w-24" />
        <Grey>The main account always comes first.</Grey>
      </div>
    </FormCard>
  )
}

// "Check balance" (K330): the real balance against the app's. A difference
// can be looked for first (nothing is saved) or corrected, with its reason.
export function CheckBalanceForm({ account, balance, onClose }) {
  const [id] = useState(() => crypto.randomUUID())
  const [real, setReal] = useState({ text: '', minus: balance < 0 })
  const [note, setNote] = useState('')
  const [compared, setCompared] = useState(false)
  const { busy, problem, setProblem, run } = useSave(onClose)
  const day = localDateString()
  const cents = signedCents(real)
  const diff = compared ? cents - balance : 0

  const submit = () => {
    if (!Number.isFinite(cents)) return setProblem('Type the real balance, like 120,50.')
    if (cents === balance) return run('', () => saveCheckMatches(account, { day, cents }))
    if (!compared) return setCompared(true)
    if (note.trim()) run('', () => saveCorrection(account, { id, day, realCents: cents, diffCents: diff, note }))
  }

  return (
    <FormCard
      title={`Check balance · ${account.name}`}
      onClose={onClose}
      onSubmit={submit}
      dirty={Boolean(real.text)}
      problem={problem}
      actions={
        diff ? (
          <>
            <Button type="button" variant="ghost" onClick={onClose} className="flex-1 min-h-9">
              Look for it first
            </Button>
            <Button type="submit" disabled={busy || !note.trim()} className="flex-1 min-h-9">
              {busy ? 'Saving…' : 'Save correction'}
            </Button>
          </>
        ) : (
          <CancelSave onClose={onClose} busy={busy} label="Check" />
        )
      }
    >
      <SignedAmount
        label="Real balance now (€)"
        value={real}
        onChange={(v) => {
          setReal(v)
          setCompared(false)
          setProblem('')
        }}
      />
      {diff !== 0 && (
        <>
          <div role="status" className="rounded-2xl border border-amber-400/60 bg-amber-500/10 p-2.5 text-[11px] text-amber-200 space-y-1">
            <p className="font-bold">
              Difference {signedText(diff)}: the app has {euroText(balance)}, really there is {euroText(cents)}.
            </p>
            <p>{lastCheckText(account) || `Never checked since ${dayText(account.opening_date)}`}. The movements since then are listed below.</p>
          </div>
          <NoteField label="Why (needed for a correction)" value={note} onChange={setNote} placeholder="e.g. Cash spent and not written down" />
        </>
      )}
    </FormCard>
  )
}

// "Vouchers expired" (K333), new or edited: part of the balance or all of it.
export function ExpiredForm({ account, balance, initial = null, onClose }) {
  const [id] = useState(() => crypto.randomUUID())
  const [amountText, setAmountText] = useState(initial ? moneyText(-initial.amount) : '')
  const [day, setDay] = useState(initial?.entry_date ?? localDateString())
  const [dateOk, setDateOk] = useState(true)
  const [note, setNote] = useState(initial?.note ?? '')
  const { busy, problem, run } = useSave(onClose)
  const most = Math.max(0, balance - (initial ? toCents(initial.amount) : 0))
  const amount = typedAmount(amountText)

  const save = () => {
    const found = amountDayProblem({ amountText, amount, date: day, dateOk }, { today: localDateString(), limitCents: most, limitText: `${account.name} has only` })
    const cents = toCents(amount)
    run(found, () => (initial ? changeEntry(initial, { amount: fromCents(-cents), entry_date: day, note: note.trim() || null }) : saveExpired(account, { id, day, cents, note })))
  }
  return (
    <FormCard title={initial ? 'Edit expired vouchers' : `Vouchers expired · ${account.name}`} onClose={onClose} onSubmit={save} dirty={Boolean(amountText)} problem={problem} actions={<CancelSave onClose={onClose} busy={busy} label="Save" />}>
      <Grey>{account.name} has {euroText(most)}. Expired vouchers are no expense and no correction.</Grey>
      <AmountField value={amountText} onChange={setAmountText} />
      <DayField value={day} onChange={setDay} onValidity={setDateOk} />
      <NoteField value={note} onChange={setNote} />
    </FormCard>
  )
}

// A correction, edited: its amount with the sign, the day and the reason.
export function CorrectionForm({ entry, onClose }) {
  const [amount, setAmount] = useState(() => signedStart(entry.amount))
  const [day, setDay] = useState(entry.entry_date)
  const [dateOk, setDateOk] = useState(true)
  const [note, setNote] = useState(entry.note ?? '')
  const { busy, problem, run } = useSave(onClose)
  const cents = signedCents(amount)
  const save = () => {
    const found = amountDayProblem({ amountText: amount.text, amount: Math.abs(cents), date: day, dateOk }, { today: localDateString() }) || (note.trim() ? '' : 'Write why: a correction needs its reason.')
    run(found, () => changeEntry(entry, { amount: fromCents(cents), entry_date: day, note: note.trim() }))
  }
  return (
    <FormCard title="Edit correction" onClose={onClose} onSubmit={save} dirty problem={problem} actions={<CancelSave onClose={onClose} busy={busy} label="Save" disabled={!note.trim()} />}>
      <SignedAmount label="Amount (€)" value={amount} onChange={setAmount} />
      <DayField value={day} onChange={setDay} onValidity={setDateOk} />
      <NoteField label="Why" value={note} onChange={setNote} />
    </FormCard>
  )
}

// "Turn into expense" (K334): the minus correction was a real expense after
// all. The amount and the account stay, so the balance doesn't change.
export function TurnIntoExpenseForm({ entry, accounts, mainCategories, subsOf, onClose }) {
  const account = accountById(accounts, entry.account_id)
  const [id] = useState(() => crypto.randomUUID())
  const [description, setDescription] = useState(entry.note ?? '')
  const [categoryId, setCategoryId] = useState('')
  const [paidBy, setPaidBy] = useState(account?.owner_code ?? '')
  const [shopId, setShopId] = useState('')
  const [day, setDay] = useState(entry.entry_date)
  const [dateOk, setDateOk] = useState(true)
  const { ready: shopsReady } = useShops()
  const { busy, problem, run } = useSave(onClose)
  const amount = Math.abs(Number(entry.amount))

  const save = () => {
    const found = !paidBy ? PAYER_MISSING : !dateOk || !day ? 'Fix the date first (DD/MM/YYYY).' : ''
    run(found, () => correctionToExpense(entry, { id, amount, description: description.trim(), category_id: categoryId || null, paid_by: paidBy, expense_date: day, ...(shopsReady ? { shop_id: shopId || null } : {}) }))
  }
  return (
    <FormCard title="Turn into expense" onClose={onClose} onSubmit={save} dirty problem={problem} actions={<CancelSave onClose={onClose} busy={busy} label="Save expense" />}>
      <Grey>
        {euroText(toCents(amount))} from {account?.name}. The correction goes away and the balance stays the same.
      </Grey>
      <NoteField label="Description" value={description} onChange={setDescription} />
      <div>
        <Label>Budget category</Label>
        <MoneyCategorySelect value={categoryId} onChange={(next) => setCategoryId(next ?? '')} mainCategories={mainCategories} subsOf={subsOf} />
      </div>
      <ShopPicker value={shopId} onChange={setShopId} />
      <div>
        <Label>Paid by</Label>
        <PayerSelect value={paidBy} onChange={setPaidBy} options={ACCOUNT_OPTIONS} label="Paid by" />
      </div>
      <DayField value={day} onChange={setDay} onValidity={setDateOk} />
    </FormCard>
  )
}

// ── Transfers and debts ───────────────────────────────────────────

// Any account to any other one, of the same person too. On a day before
// accounts start it is a transfer between two people, as it always was.
// `settlement`: this transfer pays a debt back; `limitCents` its most.
export function AccountTransferForm({ initial = null, accounts, settlement = null, limitCents = null, onClose }) {
  const [id] = useState(() => initial?.id ?? crypto.randomUUID())
  const [day, setDay] = useState(initial?.transfer_date ?? localDateString())
  const [dateOk, setDateOk] = useState(true)
  const [sides, setSides] = useState({ from: { account: initial?.from_account ?? '', code: initial?.from_code ?? '' }, to: { account: initial?.to_account ?? '', code: initial?.to_code ?? '' } })
  const [amountText, setAmountText] = useState(initial ? moneyText(initial.amount) : '')
  const [note, setNote] = useState(initial?.note ?? '')
  const { busy, problem, setProblem, run } = useSave(onClose)
  const dated = hasAccountsOn(accounts, day)
  const groups = transferChoices(accounts, day, [initial?.from_account, initial?.to_account].filter(Boolean))
  const offered = new Set(groups.flatMap((g) => g.accounts.map((a) => a.id)))
  // An old transfer moved over the start gets the main accounts of its two.
  const accountOn = ({ account, code }) => (offered.has(account) ? account : (!account && code && transferMainOn(accounts, code, day)?.id) || '')
  const values = dated ? { from: accountOn(sides.from), to: accountOn(sides.to) } : { from: sides.from.code, to: sides.to.code }
  // Vouchers in an old transfer aren't on offer any more: Save says why.
  const checked = (side) => (dated && isVoucher(accounts, sides[side].account) ? sides[side].account : values[side])
  const amount = typedAmount(amountText)
  const choose = (side, value) => {
    setSides((s) => ({ ...s, [side]: dated ? { account: value, code: accountById(accounts, value)?.owner_code ?? '' } : { account: '', code: value } }))
    setProblem('')
  }
  const only = (code) => (settlement ? groups.filter((g) => g.code === code) : groups)

  const save = () => {
    const found = accountTransferProblem({ from: checked('from'), to: checked('to'), amountText, amount, date: day, dateOk }, { today: localDateString(), limitCents, accounts })
    const codeOf = (value) => (dated ? accountById(accounts, value)?.owner_code : value)
    const row = { transfer_date: day, from_code: codeOf(values.from), to_code: codeOf(values.to), from_account: dated ? values.from : null, to_account: dated ? values.to : null, amount, note: note.trim() || null }
    run(found, () => (initial ? updateTransfer(initial, row) : addTransfer(id, row)))
  }

  return (
    <FormCard title={settlement ? 'Edit settlement' : initial ? 'Edit transfer' : 'Add transfer'} onClose={onClose} onSubmit={save} dirty={Boolean(amountText || note)} problem={problem} actions={<CancelSave onClose={onClose} busy={busy} label="Save transfer" add={!initial} />}>
      <DayField value={day} onChange={(v) => { setDay(v); setProblem('') }} onValidity={setDateOk} />
      {dated ? (
        <>
          <div>
            <Label>From</Label>
            <AccountSelect groups={only(settlement?.debtor_code)} value={values.from} onChange={(v) => choose('from', v)} label="From" />
          </div>
          <div>
            <Label>To</Label>
            <AccountSelect groups={only(settlement?.creditor_code)} value={values.to} onChange={(v) => choose('to', v)} label="To" />
          </div>
          <TransferHint accounts={accounts} day={day} groups={groups} codes={settlement && [settlement.debtor_code, settlement.creditor_code]} />
        </>
      ) : (
        <>
          <Grey>Accounts start on {dayText(accountsStart(accounts))}: before that day a transfer is between two people.</Grey>
          <Pills label="From" options={ACCOUNT_OPTIONS} value={values.from} onChange={(v) => choose('from', v)} />
          <Pills label="To" options={ACCOUNT_OPTIONS} value={values.to} onChange={(v) => choose('to', v)} />
        </>
      )}
      <AmountField value={amountText} onChange={(v) => { setAmountText(v); setProblem('') }} />
      <NoteField value={note} onChange={setNote} placeholder="e.g. Deposit for the groceries" />
    </FormCard>
  )
}

const MOVE = 'move'
const DEPOSIT = 'deposit'

// "Settle": all of the debt or part of it. The money moves between
// two accounts, or — only when Joint owes — it counts as a deposit.
export function SettleForm({ debt, accounts, onClose }) {
  const [ids] = useState(() => ({ settlement: crypto.randomUUID(), transfer: crypto.randomUUID() }))
  const [how, setHow] = useState(MOVE)
  const [amountText, setAmountText] = useState(moneyText(fromCents(debt.cents)))
  const [day, setDay] = useState(localDateString())
  const [dateOk, setDateOk] = useState(true)
  const [from, setFrom] = useState(null)
  const [to, setTo] = useState(null)
  const [note, setNote] = useState('')
  const { busy, problem, setProblem, run } = useSave(onClose)
  const groups = transferChoices(accounts, day)
  const offered = new Set(groups.flatMap((g) => g.accounts.map((a) => a.id)))
  const mainOf = (code) => transferMainOn(accounts, code, day)?.id ?? ''
  const sideOf = (picked, code) => (picked === null ? mainOf(code) : offered.has(picked) ? picked : '')
  const sides = { from: sideOf(from, debt.debtor), to: sideOf(to, debt.creditor) }
  const amount = typedAmount(amountText)

  const save = () => {
    const typed = { amountText, amount, date: day, dateOk }
    const limits = { today: localDateString(), limitCents: debt.cents, accounts }
    const found =
      (how === MOVE ? accountTransferProblem({ ...sides, ...typed }, limits) : amountDayProblem(typed, limits)) || (hasAccountsOn(accounts, day) ? '' : `A debt is settled from the day accounts start (${dayText(accountsStart(accounts))}).`)
    run(found, () =>
      settleDebt({
        settlement: { id: ids.settlement, settle_date: day, debtor_code: debt.debtor, creditor_code: debt.creditor, amount, note: note.trim() || null },
        transfer: how === MOVE ? { id: ids.transfer, from_account: sides.from, to_account: sides.to } : null,
      })
    )
  }
  return (
    <FormCard title={`${payerLabel(debt.debtor)} pays ${payerLabel(debt.creditor)} back`} onClose={onClose} onSubmit={save} problem={problem} actions={<CancelSave onClose={onClose} busy={busy} label="Settle" />}>
      {debt.debtor === JOINT && (
        <Pills
          label="How"
          options={[
            { value: MOVE, label: 'The money moves' },
            { value: DEPOSIT, label: 'Count it as a deposit' },
          ]}
          value={how}
          onChange={(v) => { setHow(v); setProblem('') }}
        />
      )}
      {how === MOVE ? (
        <>
          <div>
            <Label>From</Label>
            <AccountSelect groups={groups.filter((g) => g.code === debt.debtor)} value={sides.from} onChange={setFrom} label="From" />
          </div>
          <div>
            <Label>To</Label>
            <AccountSelect groups={groups.filter((g) => g.code === debt.creditor)} value={sides.to} onChange={setTo} label="To" />
          </div>
          <TransferHint accounts={accounts} day={day} groups={groups} codes={[debt.debtor, debt.creditor]} />
        </>
      ) : (
        <Grey>No money moves: what {payerLabel(debt.creditor)} paid stays in {payerLabel(JOINT)}, as a deposit.</Grey>
      )}
      <AmountField value={amountText} onChange={(v) => { setAmountText(v); setProblem('') }} />
      <DayField value={day} onChange={(v) => { setDay(v); setProblem('') }} onValidity={setDateOk} />
      <NoteField value={note} onChange={setNote} />
    </FormCard>
  )
}

// A debt counted as a deposit, edited (one with a transfer: the transfer).
export function DepositForm({ settlement, limitCents, onClose }) {
  const [amountText, setAmountText] = useState(moneyText(settlement.amount))
  const [day, setDay] = useState(settlement.settle_date)
  const [dateOk, setDateOk] = useState(true)
  const [note, setNote] = useState(settlement.note ?? '')
  const { busy, problem, run } = useSave(onClose)
  const amount = typedAmount(amountText)
  const save = () => run(amountDayProblem({ amountText, amount, date: day, dateOk }, { today: localDateString(), limitCents }), () => changeSettlement(settlement, { settle_date: day, amount, note: note.trim() || null }))
  return (
    <FormCard title="Edit settlement" onClose={onClose} onSubmit={save} dirty problem={problem} actions={<CancelSave onClose={onClose} busy={busy} label="Save" />}>
      <AmountField value={amountText} onChange={setAmountText} />
      <DayField value={day} onChange={setDay} onValidity={setDateOk} />
      <NoteField value={note} onChange={setNote} />
    </FormCard>
  )
}
