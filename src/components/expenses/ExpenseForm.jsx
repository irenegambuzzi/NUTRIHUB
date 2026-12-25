import { useState } from 'react'
import { Plus, Check, X } from 'lucide-react'
import { Card } from '../ui/Card'
import { Button } from '../ui/Button'
import { DateField } from '../ui/DateField'
import { Label, Input } from '../ui/Field'
import { DecimalHint, DecimalInput } from '../ui/DecimalInput'
import { SharedPartsFields } from '../ui/SharedPartsFields'
import { moneyText, parseDecimal } from '../../lib/decimal'
import { ExpenseCategoryManager, ExpenseCategoryPicker } from './ExpenseCategoryPicker'
import { FormPhotos } from './FormPhotos'
import { ShopPicker } from './ShopPicker'
import { useFormPhotos } from '../../hooks/useFormPhotos'
import { useShops } from '../../hooks/useShops'
import { PAYER_MISSING, payerOptionsFor, startingPayer } from '../../lib/payers'
import { PayerSelect } from './PayerSelect'
import { localDateString } from '../../lib/expensePeriods'
import { categoryTree } from '../../lib/moneyList'
import { PEOPLE, SHARED, checkSplit, emptySplit, partsColumnsReady, splitFrom, staleNote, storedParts } from '../../lib/sharedParts'
import { checkExpenseParts, refuseUnknownParts } from '../../hooks/useExpenseParts'
import { AccountField } from './AccountField'
import { useAccountChoice, usePayerOn } from '../../hooks/useAccountChoice'
import { choiceOf, savedAccount } from '../../lib/accountChoice'
import { accountName, changedAccount, euroText, paymentsOf, piecesOf, toCents, withAmount } from '../../lib/accounts'

// The expense fields, for adding an expense by hand or editing one
// (`initial`), plus the category manager they open. onSubmit resolves to
// { error }; on failure the form keeps what was typed.
// Paid by Shared, with supabase/029 (`partsReady`, plan 9K): what each
// person paid, under "Paid by". Required when the expense becomes Shared
// or already had parts; an old Shared expense without parts may stay
// without them, but once one part is typed they must add up (K11). Another
// payer clears them. `parts` is sent only with 029: { [code]: € }, or
// null for none. `partsReady` null: not known yet (K18) — saving Shared
// then asks first (`checkParts`, one small read): 029 there → the fields
// show and nothing is saved yet; not there → saved as before; no answer →
// nothing is saved (the usual offline message).
// `receipt` (plan 9T, K323): "Receipt (optional)" for a single expense being
// edited. onSubmit(values, { tripId, photos }): with photos it becomes a
// purchase of one line, `tripId`.
// "From account" (plan 9U): an expense keeps its account; when only the
// amount changes, the difference goes to that account (or its biggest part),
// and an expense of a purchase paid from several accounts says so
// (`purchaseExpenses`: every expense of it, K340). `ofOrder`: the expense of
// an online order has one account, without "+ Add payment" (K335).
export function ExpenseForm({
  initial,
  submitLabel = 'Add expense',
  onSubmit,
  onCancel,
  categories,
  mainCategories,
  subsOf,
  addCategory,
  renameCategory,
  moveCategory,
  deleteCategory,
  styleFor,
  onClose,
  partsReady = false,
  checkParts = checkExpenseParts,
  receipt = false,
  ofOrder = false,
  purchaseExpenses = [],
}) {
  const initialMain = initial ? categoryTree(categories).mainOf(initial.category_id) : null
  const [mainId, setMainId] = useState(initialMain?.id ?? '')
  const [subId, setSubId] = useState(initial && initial.category_id !== initialMain?.id ? initial.category_id ?? '' : '')
  const [managingCategories, setManagingCategories] = useState(false)
  const [amount, setAmount] = useState(initial ? moneyText(initial.amount) : '')
  const [description, setDescription] = useState(initial?.description ?? '')
  // The accounts, plus "Shared" only for an expense that is Shared (it
  // keeps it, plan 9P K216); no default payer (K217).
  const payerOptions = payerOptionsFor(initial?.paid_by)
  const [paidBy, setPaidBy] = useState(() => startingPayer(initial?.paid_by))
  const keptParts = initial?.paid_by === SHARED ? storedParts(initial) : null
  const [split, setSplit] = useState(() => (keptParts ? splitFrom(keptParts) : emptySplit()))
  const [triedParts, setTriedParts] = useState(false)
  // What the check at Save found while `partsReady` wasn't known; an
  // expense being edited tells by itself (it was read with all columns).
  const [checked, setChecked] = useState(null)
  const ready = partsReady ?? checked ?? (initial && partsColumnsReady([initial]) ? true : null)
  const [expenseDate, setExpenseDate] = useState(initial?.expense_date ?? localDateString())
  const [shopId, setShopId] = useState(initial?.shop_id ?? '')
  const [dateOk, setDateOk] = useState(true)
  const [dateError, setDateError] = useState('')
  // Stores are only saved once the database has them (supabase/019).
  const { ready: shopsReady } = useShops()
  // One id per form: Save pressed again can't make two purchases.
  const [tripId] = useState(() => crypto.randomUUID())
  const photos = useFormPhotos({ tripId, expenseId: initial?.id })
  const [busy, setBusy] = useState(false)

  // The parts must add up to the amount as typed now; the amber "Parts were
  // for …" of an amount changed elsewhere (K9) shows while they don't.
  const { payer, options } = usePayerOn(expenseDate, paidBy, payerOptions)
  const splitOn = ready === true && payer === SHARED
  const amountValue = Math.round(parseDecimal(amount) * 100) / 100
  const corrected = piecesOf(initial).length ? { ...initial, amount: amountValue || initial.amount, ...withAmount(initial, amountValue || initial.amount) } : null
  const account = useAccountChoice({ start: corrected && choiceOf(corrected, initial.paid_by), day: expenseDate, payer, totalCents: toCents(amountValue), entry: initial })
  const difference = corrected && !account.touched && payer === initial.paid_by && paymentsOf(purchaseExpenses).length > 1 ? toCents(corrected.amount) - toCents(initial.amount) : 0
  const splitCheck = splitOn ? checkSplit(split, amountValue, { required: !(initial?.paid_by === SHARED && !keptParts) }) : null

  const choosePayer = (value) => {
    setPaidBy(value)
    if (value !== SHARED) setSplit(emptySplit())
    else if (keptParts) setSplit(splitFrom(keptParts))
  }

  const handleAddExpense = async (e) => {
    e.preventDefault()
    if (busy || photos.uploading) return
    const value = parseDecimal(amount)
    if (!(value > 0)) return setDateError(amount.trim() ? 'Enter an amount above 0, like 13,60.' : 'Enter the amount.')
    if (!dateOk) return setDateError('Fix the date first (DD/MM/YYYY).')
    if (!payer) return setDateError(PAYER_MISSING)
    setTriedParts(true)
    if (splitCheck?.problem || account.now.problem) return
    if (payer === SHARED && ready === null) {
      const found = await checkParts()
      if (found === null) return refuseUnknownParts()
      setChecked(found)
      if (found) return
    }
    const values = {
      categoryId: subId || mainId || null,
      amount: value,
      description,
      paidBy: payer,
      expenseDate,
      ...(shopsReady ? { shopId: shopId || null } : {}),
      ...(ready ? { parts: splitCheck?.parts ?? null } : {}),
      account: savedAccount(account.now, account.accounts),
    }
    setBusy(true)
    const { error } = await photos.saving(expenseDate, (list) => onSubmit(values, { tripId, photos: list }))
    setBusy(false)
    // On failure the toast explains and the form keeps what was typed.
    if (error) return
    if (!initial) {
      setAmount('')
      setDescription('')
      setShopId('')
    }
    onClose?.()
  }

  const pickCategory = ({ mainId: main, subId: sub }) => {
    setMainId(main)
    setSubId(sub)
  }

  return (
    <>
      {managingCategories && (
        <ExpenseCategoryManager
          value={{ mainId, subId }}
          onChange={pickCategory}
          categories={categories}
          styleFor={styleFor}
          addCategory={addCategory}
          renameCategory={renameCategory}
          moveCategory={moveCategory}
          deleteCategory={deleteCategory}
          onClose={() => setManagingCategories(false)}
        />
      )}

      <form onSubmit={handleAddExpense} data-unsaved={amount || description ? '' : undefined}>
        <Card className={initial ? 'space-y-3 border-0 shadow-none p-0 bg-transparent' : 'space-y-3'}>
          <div className="flex justify-between items-center">
            {!initial && <p className="text-xs font-bold text-[var(--color-primary)] uppercase">Add an expense</p>}
            {!initial && onClose && (
              <button type="button" onClick={onClose} aria-label="Close" className="text-[var(--color-icon-muted)] hover:text-[var(--color-text)] p-1">
                <X size={16} />
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label>Amount (€)</Label>
              <DecimalInput value={amount} onChange={(e) => { setAmount(e.target.value); setDateError('') }} aria-label="Amount (€)" placeholder="0.00" required />
              <DecimalHint value={amount} />
            </div>
            <div>
              <Label>Date</Label>
              <DateField label="Date" required value={expenseDate} onChange={(v) => { setExpenseDate(v); setDateError('') }} onValidity={setDateOk} />
            </div>
          </div>

          <ExpenseCategoryPicker value={{ mainId, subId }} onChange={pickCategory} mainCategories={mainCategories} subsOf={subsOf} onManage={() => setManagingCategories(true)} />

          <ShopPicker value={shopId} onChange={setShopId} />

          <div>
            <Label>Description</Label>
            <Input placeholder="e.g. Cigarettes, dinner out…" value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>

          <div>
            <Label>Paid by</Label>
            <PayerSelect value={payer} onChange={(v) => { choosePayer(v); setDateError('') }} options={options} label="Paid by" />
          </div>
          <AccountField choice={account} several={!ofOrder} showProblem={triedParts} />
          {difference !== 0 && account.now.shown && (
            <p className="text-[11px] text-amber-300">
              This purchase was paid from several accounts: {euroText(Math.abs(difference))} {difference > 0 ? 'more' : 'less'} from {accountName(account.accounts, changedAccount(initial, corrected))}. To put it on another account: Change purchase ▾ → From account.
            </p>
          )}
          {splitOn && (
            <SharedPartsFields
              split={split}
              onChange={setSplit}
              total={amountValue}
              check={splitCheck}
              showProblem={triedParts || PEOPLE.some((code) => split.texts[code].trim())}
              note={keptParts && splitCheck?.problem ? staleNote(initial) : ''}
            />
          )}

          {(receipt || photos.photos.length > 0) && <FormPhotos photos={photos} date={expenseDate || localDateString()} busy={busy} />}

          {dateError && <p className="text-xs text-red-400">{dateError}</p>}

          <div className="flex gap-2">
            {onCancel && (
              <Button type="button" variant="ghost" onClick={onCancel} className="flex-1">
                Cancel
              </Button>
            )}
            <Button type="submit" disabled={busy || photos.uploading} className="flex-1">
              {initial ? <Check size={16} /> : <Plus size={16} />} {busy ? 'Saving…' : submitLabel}
            </Button>
          </div>
        </Card>
      </form>
    </>
  )
}
