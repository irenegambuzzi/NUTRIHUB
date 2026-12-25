import { AlertTriangle, Plus, X } from 'lucide-react'
import { Label, Select } from '../ui/Field'
import { DecimalHint, DecimalInput } from '../ui/DecimalInput'
import { EACH, addPayment, pickAccount, removePayment, typeAmount } from '../../lib/accountChoice'
import { VOUCHER, accountById, euroText, piecesOf } from '../../lib/accounts'
import { useBalances } from '../../hooks/useAccounts'
import { localDateString } from '../../lib/week'

// The accounts, per owner (the main one first). "Choose…" while none is
// chosen; with mixed payers "Each payer's main account" instead.
export function AccountSelect({ groups, value, onChange, label, emptyLabel = null, className }) {
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} className={className}>
      {emptyLabel ? (
        <option value="">{emptyLabel}</option>
      ) : (
        value === '' && (
          <option value="" disabled>
            Choose…
          </option>
        )
      )}
      {groups.map((g) => (
        <optgroup key={g.code} label={g.label}>
          {g.accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </optgroup>
      ))}
    </Select>
  )
}

// "From account" / "To account" (plan 9U), the same in every form: which
// account the money left (or came into). `choice`: hooks/useAccountChoice.js.
// `several`: "+ Add payment", for one receipt paid from more accounts; an
// online order has one account only (K335).
export function AccountField({ choice, label = 'From account', several = false, showProblem = false }) {
  const { now, set, payer, each, totalCents, accounts, entry } = choice
  if (!now.shown) return null
  return (
    <div role="group" aria-label={label} className="space-y-1.5">
      <Label>{label}</Label>
      {now.many ? (
        now.list.map((row, i) => (
          <div key={i}>
            <div className="flex items-center gap-2">
              <AccountSelect groups={now.groups} value={row.account_id} onChange={(id) => set(pickAccount(now, i, id, payer))} label={`${label} ${i + 1}`} className="flex-1 min-w-0" />
              <DecimalInput value={row.text} onChange={(e) => set(typeAmount(now, i, e.target.value, payer))} aria-label={`Amount of payment ${i + 1}`} placeholder="0.00" className="w-24 shrink-0 text-right font-mono" />
              <button type="button" onClick={() => set(removePayment(now, i, payer))} aria-label={`Remove payment ${i + 1}`} className="w-9 h-9 shrink-0 flex items-center justify-center text-[var(--color-icon-muted)] hover:text-rose-400">
                <X size={16} />
              </button>
            </div>
            <DecimalHint value={row.text} />
          </div>
        ))
      ) : (
        <AccountSelect groups={now.groups} value={now.list[0]?.account_id ?? ''} onChange={(id) => set(pickAccount(now, 0, id, payer))} label={label} emptyLabel={each ? EACH : null} />
      )}
      {several && (
        <button type="button" onClick={() => set(addPayment(now, totalCents, payer))} className="min-h-9 inline-flex items-center gap-1.5 text-xs font-bold text-[var(--color-accent)]">
          <Plus size={14} /> Add payment
        </button>
      )}
      {(now.assign || (showProblem && now.problem)) && (
        <p role="status" className="text-[11px] text-amber-300 flex items-start gap-1.5">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" /> {now.assign || now.problem}
        </p>
      )}
      {now.list.some((r) => accountById(accounts, r.account_id)?.kind === VOUCHER) && <VoucherWarning accounts={accounts} list={now.list} entry={entry} />}
    </div>
  )
}

// More vouchers than there are: only a warning (the balance is worked out
// when a voucher account is chosen, never before).
function VoucherWarning({ accounts, list, entry }) {
  const balances = useBalances(accounts, localDateString(), true)
  if (!balances) return null
  // What the entry being edited took already is not spent twice.
  const own = new Map(piecesOf(entry).map((p) => [p.account_id, p.cents]))
  return list
    .filter((r) => accountById(accounts, r.account_id)?.kind === VOUCHER && balances.get(r.account_id) != null)
    .map((r) => ({ ...r, left: balances.get(r.account_id) + (own.get(r.account_id) ?? 0) }))
    .filter((r) => r.cents > r.left)
    .map((r) => (
      <p key={r.account_id} className="text-[11px] text-amber-300">
        {accountById(accounts, r.account_id).name} has {euroText(r.left)} left — this is {euroText(r.cents - r.left)} more.
      </p>
    ))
}
