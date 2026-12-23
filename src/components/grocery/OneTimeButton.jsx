import { useState } from 'react'
import { OneTimeBadge } from '../ui/OneTimeBadge'
import { cn } from '../../lib/cn'
import { SMALL_LABEL } from '../../lib/inventoryStyles'

// The 1× label of a SHOP card as a button (plan 9R, K306): the grey "1×
// purchase" when it is on, a dashed "Make 1×" when it isn't.
export function OneTimeButton({ name, on, onChange, className = '' }) {
  const [busy, setBusy] = useState(false)
  const press = async () => {
    if (busy) return
    setBusy(true)
    await onChange(!on)
    setBusy(false)
  }
  return (
    <button
      type="button"
      onClick={press}
      disabled={busy}
      aria-pressed={on}
      aria-label={`One-time purchase (1×): ${name}`}
      title={on ? 'Bought once, not kept in stock. Tap to take the label off.' : 'Bought once, not kept in stock? Tap to mark it.'}
      className={cn('min-h-9 inline-flex items-center disabled:opacity-50', className)}
    >
      {on ? <OneTimeBadge /> : <span className={cn(SMALL_LABEL, 'border border-dashed border-[var(--color-border)] text-[var(--color-text-muted)] whitespace-nowrap')}>Make 1×</span>}
    </button>
  )
}
