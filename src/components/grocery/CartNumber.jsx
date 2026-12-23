import { useRef, useState } from 'react'
import { typedNumber } from '../../lib/cartOrder'
import { cn } from '../../lib/cn'

const box = 'shrink-0 min-w-9 h-9 px-1.5 rounded-xl border border-[var(--color-border)] text-xs font-mono font-bold text-center'

// The number of a card in the cart, the order of the receipt (plan 9R, K310).
// A tap makes it a field: another number moves the card there (too big = the
// bottom); empty, 0 or anything else changes nothing. Escape leaves it.
export function CartNumber({ number, count, name, onMove = null }) {
  const [text, setText] = useState(null)
  // Enter closes the field, and that leaves it too: only one move.
  const done = useRef(false)
  if (!onMove) return <span className={cn(box, 'inline-flex items-center justify-center text-[var(--color-text-muted)]')}>{number}</span>

  const finish = (move) => {
    if (done.current) return
    done.current = true
    setText(null)
    const to = move ? typedNumber(text, count) : null
    if (to !== null && to !== number) onMove(to)
  }
  if (text === null) {
    return (
      <button
        type="button"
        onClick={() => {
          done.current = false
          setText(String(number))
        }}
        aria-label={`Number ${number} in the cart: ${name}. Tap to move it`}
        className={cn(box, 'text-[var(--color-text)]')}
      >
        {number}
      </button>
    )
  }
  return (
    <input
      autoFocus
      inputMode="numeric"
      value={text}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(true)
        if (e.key === 'Escape') finish(false)
      }}
      aria-label={`New number for ${name}`}
      className={cn(box, 'w-12 bg-[var(--color-surface-soft)] text-[var(--color-text)]')}
    />
  )
}
