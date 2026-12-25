import { useState } from 'react'
import { ChevronDown, Pencil, ShoppingCart, Trash2 } from 'lucide-react'
import { ChangePurchaseButton } from './ChangePurchase'
import { cn } from '../../lib/cn'
import { PAID_BY_OPTIONS } from '../../data/constants'
import { ShopTag } from '../ui/ShopIcon'
import { parseLocalDate } from '../../lib/week'
import { receiptOrder } from '../../lib/moneyList'
import { purchaseCouponNote } from '../../lib/discounts'
import { PartAmount, PaymentsNote, SharedPartsNote } from './SharedParts'
import { PhotoCount, PhotoCountButton } from './PurchasePhotos'

const paidByLabel = (value) => PAID_BY_OPTIONS.find((o) => o.value === value)?.label || value
const dateLabel = (date) => parseLocalDate(date).toLocaleDateString('en-GB')

const iconButton = 'text-[var(--color-icon-muted)] transition w-9 h-9 flex items-center justify-center'

// One expense or income entry inside a sorted group: what it is, when,
// who, and the amount. `extra`: more lines under it; `amountNode` instead
// of the plain amount.
function Row({ title, detail, note = '', extra = null, amount, amountNode = null, tone, before, actions }) {
  return (
    <div className="flex justify-between items-center gap-2 py-1.5 border-t first:border-t-0 border-[var(--color-border)]">
      <div className="min-w-0">
        <p className="text-[var(--color-text)] truncate">{title}</p>
        <span className="text-[10px] text-[var(--color-text-muted)] block truncate">{detail}</span>
        {note && <span className="text-[10px] font-bold text-emerald-300 block break-words">{note}</span>}
        {extra}
      </div>
      <div className="flex items-center gap-1 shrink-0">
        {before}
        {amountNode ?? <span className={`font-mono ${tone}`}>{amount}</span>}
        {actions}
      </div>
    </div>
  )
}

// `names(categoryId)` → { main, sub } category names; `shopOf(shopId)` →
// the store (shown next to the category), or nothing.
// The edit button sits before the amount and the delete button after it,
// so a tap meant for one doesn't land on the other.
// `noteOf(expense)` → a line in green under it (the discount history of an
// order's expense, "€80.00 → €56.00 (−30%)"), or ''. A Shared expense
// with parts also shows them (plan 9K); in a personal view its part reads
// "€100.00 of €268.58". `photoPanel` (with `photoCount`): the expense is all
// a sorted group shows of its purchase, so the purchase's receipt photos
// (plan 9S, K312) open under it with the small camera. `payments`: the
// account it was paid from when it isn't its payer's main one (plan 9U).
export function ExpenseRow({ expense, names, shopOf, noteOf = () => '', onEdit, onDelete, photoCount = 0, photoPanel = null, payments = '' }) {
  const [photosOpen, setPhotosOpen] = useState(false)
  const { main, sub } = names(expense.category_id)
  const shop = shopOf?.(expense.shop_id)
  const parts = [dateLabel(expense.expense_date), sub && main ? `${main} › ${sub}` : null, shop ? <ShopTag key="shop" shop={shop} /> : null, paidByLabel(expense.paid_by)].filter(Boolean)
  const row = (
    <Row
      title={expense.description || sub || main || 'Expense'}
      detail={parts.flatMap((part, i) => (i ? [' · ', part] : [part]))}
      note={noteOf(expense)}
      extra={
        <>
          <PaymentsNote text={payments} />
          <SharedPartsNote expense={expense} />
        </>
      }
      amountNode={<PartAmount expense={expense} className="text-[var(--color-text-soft)]" />}
      before={
        <>
          {photoPanel && <PhotoCountButton count={photoCount} open={photosOpen} onToggle={() => setPhotosOpen((v) => !v)} />}
          <button onClick={() => onEdit(expense)} className={`${iconButton} mr-1 hover:text-[var(--color-primary)]`} title="Edit expense" aria-label="Edit expense">
            <Pencil size={13} />
          </button>
        </>
      }
      actions={
        <button onClick={() => onDelete(expense)} className={`${iconButton} hover:text-red-400`} title="Delete expense" aria-label="Delete expense">
          <Trash2 size={13} />
        </button>
      }
    />
  )
  if (!photoPanel) return row
  return (
    <div className="border-t first:border-t-0 border-[var(--color-border)]">
      {row}
      {photosOpen && <div className="pb-2">{photoPanel}</div>}
    </div>
  )
}

export function IncomeRow({ entry, names, onEdit, onDelete }) {
  const { main, sub } = names(entry.category_id)
  return (
    <Row
      title={entry.source || sub || main || 'Income'}
      detail={[dateLabel(entry.income_date), sub && main ? `${main} › ${sub}` : main, paidByLabel(entry.received_by)].filter(Boolean).join(' · ')}
      amount={`+€${Number(entry.amount).toFixed(2)}`}
      tone="font-bold text-[var(--color-money-in)]"
      actions={
        <>
          <button onClick={() => onEdit(entry)} className={`${iconButton} hover:text-[var(--color-primary)]`} title="Edit income" aria-label="Edit income">
            <Pencil size={13} />
          </button>
          <button onClick={() => onDelete(entry.id)} className={`${iconButton} hover:text-red-400`} title="Delete income" aria-label="Delete income">
            <Trash2 size={13} />
          </button>
        </>
      }
    />
  )
}

// The expenses of one purchase (SHOP, MONEY or merged) inside a sorted
// group: one line ("Conad · 16/10 · 3 items"), opened to see and edit each
// expense, with "Change purchase ▾" (plan 9P K204: `changePanel(close)` →
// its inline panel, shown under the button while open). `fullTotal`: the
// whole purchase, when the group shows only a part of it. The expenses of
// an order group (plan 9I) use the same line, with no trip: `icon`, `note`
// ("(order discount −€3.23)") and `extra` (its own button). `photoCount`,
// `photoPanel`: its receipt photos (plan 9S, K312), as on PurchaseGroup.
// `lineOf(expense)` → its purchase line: the order of the receipt (plan 9T, K325).
// `payments`: the accounts the whole of it was paid from (plan 9U), or ''.
export function TripRow({ part, trip, shop, renderEntry, lineOf = () => null, changePanel = null, photoCount = 0, photoPanel = null, fullTotal = null, icon: Icon = ShoppingCart, note = null, extra = null, payments = '' }) {
  const [open, setOpen] = useState(false)
  const [changing, setChanging] = useState(false)
  const date = trip?.trip_date ?? part.items[0].expense_date
  const payers = [...new Set(part.items.map((e) => paidByLabel(e.paid_by)))]
  const rowNote = note ?? purchaseCouponNote(trip)
  return (
    <div className="border-t first:border-t-0 border-[var(--color-border)]">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="w-full flex justify-between items-center gap-2 py-1.5 text-left">
        <span className="min-w-0">
          <span className="flex items-center gap-1.5 text-[var(--color-text)] min-w-0">
            <Icon size={11} className="shrink-0 text-[var(--color-primary)]" />
            <span className="truncate">
              {shop?.name ?? 'Purchase'} · {dateLabel(date).slice(0, 5)} · {part.items.length} items
            </span>
            {!open && <PhotoCount count={photoCount} />}
          </span>
          <span className="text-[10px] text-[var(--color-text-muted)] block truncate">
            {dateLabel(date)} · {payers.join(', ')}
            {rowNote && ` · ${rowNote}`}
          </span>
          <PaymentsNote text={payments} />
        </span>
        <span className="flex items-center gap-1.5 shrink-0">
          <span className="text-right">
            <span className="font-mono text-[var(--color-text-soft)] block">€{part.total.toFixed(2)}</span>
            {fullTotal != null && Math.abs(fullTotal - part.total) > 0.004 && <span className="text-[10px] text-[var(--color-text-muted)] block">of total €{fullTotal.toFixed(2)}</span>}
          </span>
          <ChevronDown size={13} className={cn('text-[var(--color-icon-muted)] transition-transform', open && 'rotate-180')} />
        </span>
      </button>
      {open && (
        <div className="pl-2 mb-1.5 border-l-2 border-[var(--color-border)]">
          {(trip ? receiptOrder(part.items, lineOf) : part.items).map((e) => renderEntry(e))}
          {photoPanel}
          <div className="flex flex-wrap gap-x-4">
            {extra}
            {changePanel && <ChangePurchaseButton open={changing} onToggle={() => setChanging((v) => !v)} />}
          </div>
          {changePanel && changing && changePanel(() => setChanging(false))}
        </div>
      )}
    </div>
  )
}
