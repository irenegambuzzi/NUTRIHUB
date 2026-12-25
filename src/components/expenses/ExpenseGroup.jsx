import { NoCategoryLabel } from '../ui/NoCategoryLabel'
import { useState } from 'react'
import { ChevronDown, Pencil, RotateCcw, ShoppingCart, Split, Trash2 } from 'lucide-react'
import { ChangePurchaseButton } from './ChangePurchase'
import { PhotoCount } from './PurchasePhotos'
import { PAID_BY_OPTIONS } from '../../data/constants'
import { parseLocalDate } from '../../lib/week'
import { ShopTag } from '../ui/ShopIcon'
import { cn } from '../../lib/cn'
import { purchaseSections, receiptOrder } from '../../lib/moneyList'
import { purchaseUndo } from '../../lib/trips'
import { lineHistory, purchaseCouponNote } from '../../lib/discounts'
import { purchasedQuantityLabel } from '../../lib/packSize'
import { wholeAmount } from '../../lib/sharedParts'
import { PartAmount, PaymentsNote, SharedPartsNote } from './SharedParts'

const paidByLabel = (value) => PAID_BY_OPTIONS.find((o) => o.value === value)?.label || value

// A main category's expenses for one day. Collapsed: one line with the
// total. Opened: the expenses grouped by sub-category. `shopOf(shopId)` →
// the store of an expense (shown in the header when they all share one).
// `noteOf(expense)` → the discount history of an order's expense (green,
// under it; also in the header when the group is that one expense).
// A purchase has its own row (PurchaseGroup, below).
// In a personal view a Shared expense counts with that person's part
// (plan 9K): the total then says "of €…" (the whole amounts).
// `paymentsOf(expense)` → the account it was paid from when it isn't its
// payer's main one (plan 9U), or ''.
export function ExpenseGroup({ group, color, styleFor, subName, shopOf, noteOf = () => '', paymentsOf = () => '', onEdit, onDelete }) {
  const [open, setOpen] = useState(false)
  const { date, main, items, total } = group
  const whole = Math.round(items.reduce((sum, e) => sum + wholeAmount(e), 0) * 100) / 100
  const payers = [...new Set(items.map((e) => paidByLabel(e.paid_by)))]
  const single = items.length === 1 ? items[0] : null
  const singleNote = single ? noteOf(single) : ''
  const subtitle = single?.description || `${items.length} expense${items.length === 1 ? '' : 's'}`
  const stores = new Set(items.map((e) => e.shop_id ?? null))
  const sharedShop = stores.size === 1 ? shopOf?.([...stores][0]) : null

  // Sub-category sections (expenses filed directly under the main category
  // have no header), the one with the most recent expense first. `items`
  // arrive newest first, so a section is placed where its newest one is.
  const sections = []
  for (const e of items) {
    const name = subName(e.category_id)
    let section = sections.find((s) => s.name === name)
    if (!section) sections.push((section = { name, categoryId: e.category_id, items: [], total: 0 }))
    section.items.push(e)
    section.total += Number(e.amount || 0)
  }

  return (
    <div className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-2xl shadow-sm text-xs overflow-hidden">
      <button onClick={() => setOpen((v) => !v)} aria-expanded={open} className="w-full p-3 flex justify-between items-center gap-3 text-left">
        <div className="flex items-center gap-3 min-w-0">
          <span data-dot="main" className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: color.hex }} />
          <div className="min-w-0">
            <p className="font-bold text-[var(--color-text)]">{main?.name || 'Uncategorized'}</p>
            <span className="text-[10px] text-[var(--color-text-muted)] block truncate">
              {parseLocalDate(date).toLocaleDateString('en-GB')} · {subtitle}
              {sharedShop && (
                <>
                  {' · '}
                  <ShopTag shop={sharedShop} />
                </>
              )}{' '}
              · {payers.join(', ')}
            </span>
            {single && !open && <PaymentsNote text={paymentsOf(single)} />}
            {singleNote && <span className="text-[10px] font-bold text-emerald-300 block break-words">{singleNote}</span>}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-right">
            <span className="font-mono font-bold text-[var(--color-accent)] block">€{total.toFixed(2)}</span>
            {Math.abs(whole - total) > 0.004 && <span className="text-[10px] text-[var(--color-text-muted)] block">of €{whole.toFixed(2)}</span>}
          </span>
          <ChevronDown size={14} className={cn('text-[var(--color-icon-muted)] transition-transform', open && 'rotate-180')} />
        </div>
      </button>

      {open && (
        <div className="border-t border-[var(--color-border)] px-3 pb-2">
          {sections.map((section) => (
            <div key={section.name ?? '_main'} className="pt-2">
              {section.name && (
                <p className="flex justify-between text-[10px] font-bold uppercase text-[var(--color-text-muted)] mb-1">
                  <span className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 flex items-center justify-center shrink-0">
                      <span data-dot="sub" className="w-[5px] h-[5px] rounded-full" style={{ background: styleFor(section.categoryId).hex }} />
                    </span>
                    {section.name}
                  </span>
                  <span className="font-mono">€{section.total.toFixed(2)}</span>
                </p>
              )}
              {section.items.map((e) => (
                <div key={e.id} className="flex justify-between items-center gap-2 py-1 pl-2 border-l-2 border-[var(--color-border)]">
                  <div className="min-w-0">
                    <p className="text-[var(--color-text)] truncate">{e.description || section.name || main?.name || 'Expense'}</p>
                    <span className="text-[10px] text-[var(--color-text-muted)]">
                      {!e.category_id && <NoCategoryLabel className="mr-1" />}
                      {paidByLabel(e.paid_by)}
                      {shopOf?.(e.shop_id) && (
                        <>
                          {' · '}
                          <ShopTag shop={shopOf(e.shop_id)} />
                        </>
                      )}
                    </span>
                    <PaymentsNote text={paymentsOf(e)} />
                    {noteOf(e) && <span className="text-[10px] font-bold text-emerald-300 block break-words">{noteOf(e)}</span>}
                    <SharedPartsNote expense={e} />
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      onClick={() => onEdit(e)}
                      className="text-[var(--color-icon-muted)] hover:text-[var(--color-primary)] transition w-9 h-9 -my-1.5 flex items-center justify-center"
                      title="Edit expense"
                      aria-label="Edit expense"
                    >
                      <Pencil size={13} />
                    </button>
                    <PartAmount expense={e} className="text-[var(--color-text-soft)]" />
                    <button
                      onClick={() => onDelete(e)}
                      className="text-[var(--color-icon-muted)] hover:text-red-400 transition"
                      title="Delete expense"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

const shortDate = (date) => parseLocalDate(date).toLocaleDateString('en-GB')

// One purchase (a SHOP trip, a MONEY purchase or merged expenses — they
// look and work the same). Collapsed: store · date · total, one dot per
// main category in it, payers. Opened: the items by main category with a
// subtotal each, in the order of the receipt (plan 9T, K325); every item with
// its sub-category (small dot), quantity, amount, and edit / delete as for any expense; then "Change purchase ▾"
// (plan 9P K204) and Reopen / Undo purchase / Split by its source.
//   group        { date, items, total } — the expenses shown (with a
//                category filter on, only that category's part)
//   fullTotal    the whole purchase, when only a part is shown
//   mainOf(categoryId), subName(categoryId), styleFor(categoryId)
//   lineOf(expense) → its purchase line (quantity, unit), if any
//   itemOf(line) → the HOME item it went into (for its stock unit), if any
//   changePanel(close) → the inline panel of "Change purchase ▾"
//                (components/expenses/ChangePurchase.jsx), shown under the
//                buttons while open; no button without it
//   photoCount, photoPanel → its receipt photos (plan 9S, K312): a small
//                camera with their number while closed, the panel
//                (PurchasePhotos.jsx) when opened; an order group has none
//   onUndo(trip, items) → Reopen / Undo purchase / Split
//   onSplitMerged(trip) → only the merged expenses out (SHOP/MONEY purchase)
// The expenses of an order group (plan 9I) use the same row, with no trip:
// `icon` (instead of the cart), `note` (instead of the coupon, e.g.
// "(order discount −€3.23)"), `noteOf(expense)` (each item's line instead
// of its purchase line's history) and `extra` (its own button); its
// "Change purchase ▾" saves like the "Order group" sheet (K207).
// `payments`: what the whole purchase was paid from, per account ("From
// Vouchers €60.00 · Bank A €9.72", plan 9U), or '' for the main account.
export function PurchaseGroup({
  group,
  trip,
  shop,
  fullTotal = null,
  mainOf,
  subName,
  styleFor,
  lineOf = () => null,
  itemOf = () => null,
  onEdit,
  onDelete,
  changePanel = null,
  onUndo = null,
  onSplitMerged = null,
  photoCount = 0,
  photoPanel = null,
  icon: Icon = ShoppingCart,
  note = null,
  noteOf = null,
  extra = null,
  payments = '',
}) {
  const [open, setOpen] = useState(false)
  const [changing, setChanging] = useState(false)
  const { items, total } = group
  const date = trip?.trip_date ?? group.date
  // An order group has no receipt: newest first, as it comes.
  const sections = purchaseSections(trip ? receiptOrder(items, lineOf) : items, mainOf)
  const payers = [...new Set(items.map((e) => paidByLabel(e.paid_by)))]
  const undo = purchaseUndo(trip?.source)
  const hasMerged = items.some((e) => e.merged_at)
  const partial = fullTotal != null && Math.abs(fullTotal - total) > 0.004
  const couponNote = note ?? purchaseCouponNote(trip)

  return (
    <div {...(trip ? { 'data-purchase': '' } : { 'data-order-group': '' })} className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-2xl shadow-sm text-xs overflow-hidden">
      <button onClick={() => setOpen((v) => !v)} aria-expanded={open} className="w-full p-3 flex justify-between items-center gap-3 text-left">
        <div className="flex items-center gap-3 min-w-0">
          <Icon size={14} className="shrink-0 text-[var(--color-primary)]" />
          <div className="min-w-0">
            <p className="font-bold text-[var(--color-text)] truncate">
              {shop?.name ?? 'Purchase'} · {shortDate(date)}
            </p>
            <span className="text-[10px] text-[var(--color-text-muted)] flex items-center gap-1 min-w-0">
              {sections.map((section) => (
                <span key={section.key} data-dot="main" title={section.name} className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: styleFor(section.main?.id).hex }} />
              ))}
              <span className="truncate ml-0.5">
                {items.length} item{items.length === 1 ? '' : 's'} · {payers.join(', ')}
              </span>
              {!open && <PhotoCount count={photoCount} />}
            </span>
            <PaymentsNote text={payments} />
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-right">
            <span className="font-mono font-bold text-[var(--color-accent)] block">€{total.toFixed(2)}</span>
            {couponNote && <span className="text-[10px] text-emerald-300 block">{couponNote}</span>}
            {partial && <span className="text-[10px] text-[var(--color-text-muted)] block">of total €{fullTotal.toFixed(2)}</span>}
          </span>
          <ChevronDown size={14} className={cn('text-[var(--color-icon-muted)] transition-transform', open && 'rotate-180')} />
        </div>
      </button>

      {open && (
        <div className="border-t border-[var(--color-border)] px-3 pb-2">
          {sections.map((section) => (
            <div key={section.key} className="pt-2">
              <p className="flex justify-between text-[10px] font-bold uppercase text-[var(--color-text-muted)] mb-1">
                <span className="flex items-center gap-1.5">
                  <span data-dot="main" className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: styleFor(section.main?.id).hex }} />
                  {section.name}
                </span>
                <span className="font-mono">€{section.total.toFixed(2)}</span>
              </p>
              {section.items.map((e) => {
                const sub = subName(e.category_id)
                const line = lineOf(e)
                const quantity = purchasedQuantityLabel(line, line ? itemOf(line) : null)
                const history = noteOf ? noteOf(e) : lineHistory(line)
                return (
                  <div key={e.id} className="flex justify-between items-center gap-2 py-1 pl-2 border-l-2 border-[var(--color-border)]">
                    <div className="min-w-0">
                      <p className="text-[var(--color-text)] truncate">{e.description || sub || section.name || 'Expense'}</p>
                      <span className="text-[10px] text-[var(--color-text-muted)] flex items-center gap-1 min-w-0">
                        {sub && (
                          <>
                            <span className="w-2.5 h-2.5 flex items-center justify-center shrink-0">
                              <span data-dot="sub" className="w-[5px] h-[5px] rounded-full" style={{ background: styleFor(e.category_id).hex }} />
                            </span>
                            <span className="truncate">{sub}</span>
                            <span>·</span>
                          </>
                        )}
                        {quantity && (
                          <>
                            <span className="shrink-0">{quantity}</span>
                            <span>·</span>
                          </>
                        )}
                        {!e.category_id && <NoCategoryLabel className="shrink-0" />}
                        <span className="shrink-0">{paidByLabel(e.paid_by)}</span>
                        {e.merged_at && <span className="shrink-0">· merged</span>}
                      </span>
                      {history && <span className="text-[10px] font-bold text-emerald-300 block">{history}</span>}
                      <SharedPartsNote expense={e} />
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        onClick={() => onEdit(e)}
                        className="text-[var(--color-icon-muted)] hover:text-[var(--color-primary)] transition w-9 h-9 -my-1.5 flex items-center justify-center"
                        title="Edit expense"
                        aria-label="Edit expense"
                      >
                        <Pencil size={13} />
                      </button>
                      <PartAmount expense={e} className="text-[var(--color-text-soft)]" />
                      <button onClick={() => onDelete(e)} className="text-[var(--color-icon-muted)] hover:text-red-400 transition" title="Delete expense" aria-label="Delete expense">
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          ))}
          {photoPanel}
          <div className="mt-2 flex flex-wrap gap-x-4">
            {extra}
            {changePanel && <ChangePurchaseButton open={changing} onToggle={() => setChanging((v) => !v)} />}
            {trip && onUndo && (
              <button type="button" onClick={() => onUndo(trip, items)} className="min-h-9 inline-flex items-center gap-1.5 text-[11px] font-bold text-[var(--color-text-muted)]">
                {undo.kind === 'split' ? <Split size={12} /> : <RotateCcw size={12} />} {undo.label}
              </button>
            )}
            {trip && onSplitMerged && hasMerged && undo.kind !== 'split' && (
              <button type="button" onClick={() => onSplitMerged(trip)} className="min-h-9 inline-flex items-center gap-1.5 text-[11px] font-bold text-[var(--color-text-muted)]">
                <Split size={12} /> Split merged expenses
              </button>
            )}
          </div>
          {changePanel && changing && changePanel(() => setChanging(false))}
        </div>
      )}
    </div>
  )
}
