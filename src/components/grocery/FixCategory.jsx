import { useState } from 'react'
import { Pencil } from 'lucide-react'
import { CategoryChips } from '../ui/CategoryChips'
import { NoCategoryLabel } from '../ui/NoCategoryLabel'
import { CategoryFields } from '../inventory/CategoryFields'
import { cn } from '../../lib/cn'
import { useCategorySuggestions } from '../../hooks/useCategorySuggestions'
import { useInventoryCategories } from '../../hooks/useInventoryCategories'

// The category of a SHOP card as a button (plan 9R, K305): "Food › Fruit", or
// the grey "No category" of an entry saved without one. A tap opens
// FixCategory under it.
export function CategoryButton({ item, categoryName, open, onToggle, className = '' }) {
  const path = item.category_id && [item.category_id, item.subcategory_id].filter(Boolean).map(categoryName).join(' › ')
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={path ? `Change the category of ${item.name}: ${path}` : `Choose a category for ${item.name}`}
      aria-expanded={open}
      className={cn('min-h-9 max-w-full inline-flex items-center gap-1 text-left text-[11px] text-[var(--color-text-muted)]', className)}
    >
      {path ? (
        <>
          <span className="min-w-0 break-words underline decoration-dotted underline-offset-2">{path}</span>
          <Pencil size={10} className="shrink-0" aria-hidden="true" />
        </>
      ) : (
        <NoCategoryLabel />
      )}
    </button>
  )
}

// Another category for a SHOP card, on the card itself: a chip (or a new
// category made there) is saved at once; the two pickers with "Save
// category". What was picked is remembered for its names like in the other
// forms: only a pick other than the first chip.
export function FixCategory({ item, home = null, onUpdateCategory, onDone }) {
  const { parents, subsByParent, addCategory, addSubcategory } = useInventoryCategories()
  const { suggestions, remember } = useCategorySuggestions({ parents, subsByParent })
  const [pick, setPick] = useState({ categoryId: item.category_id ?? '', subcategoryId: item.subcategory_id ?? '' })
  const [busy, setBusy] = useState(false)
  const chips = suggestions(item.name)

  const save = async ({ categoryId, subcategoryId }) => {
    if (busy || !categoryId) return
    setBusy(true)
    // Judged on the chips of before the change, for each name.
    const keep = async (names) => {
      const undos = []
      for (const name of names) undos.push(await remember(name, categoryId, subcategoryId || null, { chips: suggestions(name) }))
      return undos.filter(Boolean)
    }
    const { error } = await onUpdateCategory(item, { categoryId, subcategoryId: subcategoryId || null }, { remember: keep })
    setBusy(false)
    if (!error) onDone?.()
  }

  return (
    <div role="group" aria-label={`Category of ${item.name}`} className="mt-1 space-y-2">
      {home && <p className="text-[11px] text-[var(--color-text-muted)]">Changes “{home.name}” in HOME and its cards on the SHOP list too.</p>}
      <CategoryChips mode="home" name={item.name} chips={chips} selected={{ categoryId: item.category_id ?? '', subcategoryId: item.subcategory_id ?? '' }} onPick={save} />
      <CategoryFields
        categoryId={pick.categoryId}
        subcategoryId={pick.subcategoryId}
        parents={parents}
        subsByParent={subsByParent}
        onAddCategory={addCategory}
        onAddSubcategory={addSubcategory}
        onChange={setPick}
        labels={false}
      />
      <div className="flex gap-2">
        <button type="button" onClick={onDone} className="flex-1 min-h-9 rounded-2xl border border-[var(--color-border)] text-xs font-bold text-[var(--color-text-soft)]">
          Cancel
        </button>
        <button type="button" onClick={() => save(pick)} disabled={busy || !pick.categoryId} className="flex-1 min-h-9 rounded-2xl bg-[var(--color-primary)] text-white text-xs font-bold disabled:opacity-40">
          {busy ? 'Saving…' : 'Save category'}
        </button>
      </div>
    </div>
  )
}
