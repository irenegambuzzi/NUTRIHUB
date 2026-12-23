import { useState } from 'react'
import { X } from 'lucide-react'
import { SearchBox } from './SearchBox'
import { anyNameIncludes, canHaveNames } from '../../lib/itemNames'
import { moreMatchesText } from '../../lib/similarItems'

// K54: "It's another name of…" opens a search of the HOME items that can
// have names (never a group row or a variant of one from an older version
// of the app, nor a durable); a tap chooses one. The same in MONEY and in
// "+ Add to SHOP list" (plan 9R, K308).
const SHOWN_ITEMS = 6
export function AnotherNameOf({ items, label, onPick }) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()
  const matching = query ? items.filter((item) => canHaveNames(item) && anyNameIncludes(item, query)).sort((a, b) => a.name.localeCompare(b.name)) : []
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="min-h-9 text-[11px] font-bold text-[var(--color-accent)]">
        It's another name of…
      </button>
    )
  }
  return (
    // Enter in the search never sends the form around it.
    <div role="group" aria-label={label} onKeyDown={(e) => e.key === 'Enter' && e.target.tagName === 'INPUT' && e.preventDefault()} className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-soft)] p-2 space-y-1.5">
      <div className="flex items-center gap-2">
        <div className="flex-1 min-w-0">
          <SearchBox value={search} onChange={setSearch} placeholder="Search your items…" />
        </div>
        <button type="button" onClick={() => setOpen(false)} aria-label="Close the search" className="w-9 h-9 flex items-center justify-center shrink-0 text-[var(--color-icon-muted)]">
          <X size={14} />
        </button>
      </div>
      {query && matching.length === 0 && <p className="text-[11px] text-[var(--color-text-muted)]">No item matches</p>}
      {matching.slice(0, SHOWN_ITEMS).map((item) => (
        <button key={item.id} type="button" onClick={() => onPick(item)} className="w-full min-h-9 px-2 rounded-lg text-left text-xs text-[var(--color-text)] break-words hover:bg-[var(--color-surface)]">
          {item.name} ({item.current_stock} {item.unit})
        </button>
      ))}
      {matching.length > SHOWN_ITEMS && <p className="text-[11px] text-[var(--color-text-muted)]">{moreMatchesText(matching.length - SHOWN_ITEMS)}</p>}
    </div>
  )
}
