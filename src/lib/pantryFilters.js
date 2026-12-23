import { expiryState, shownStatus, stockFill } from './inventory'
import { otherNames } from './itemNames'
import { nameSearchRank } from './nameSearch'

// Sorting, searching and filtering the pantry list.

const STATUS_ORDER = { out: 0, low: 1, ok: 2 }

const byName = (a, b) => a.name.trim().localeCompare(b.name.trim(), undefined, { sensitivity: 'base' })

// Sorting works the same for one category or for "All" (every item
// together, regardless of category).
export const SORTS = {
  az: { label: 'A–Z', fn: byName },
  za: { label: 'Z–A', fn: (a, b) => byName(b, a) },
  stockDesc: { label: 'Stock: highest first', fn: (a, b) => Number(b.current_stock) - Number(a.current_stock) || byName(a, b) },
  stockAsc: { label: 'Stock: lowest first', fn: (a, b) => Number(a.current_stock) - Number(b.current_stock) || byName(a, b) },
  restock: {
    label: 'Needs restock first',
    fn: (a, b) => STATUS_ORDER[shownStatus(a)] - STATUS_ORDER[shownStatus(b)] || stockFill(a) - stockFill(b),
  },
  expiry: { label: 'Expiry date', fn: (a, b) => (a.expiry_date ?? '9999').localeCompare(b.expiry_date ?? '9999') },
  recent: { label: 'Newest', fn: (a, b) => b.created_at.localeCompare(a.created_at) },
}

// 0 = exact name, 1 = name starts with, 2 = name contains, 3 = found through
// an other name or through words scattered in a name, -1 = no match. Only the
// item's names are searched (K295), by the rules of lib/nameSearch.js.
export const searchRank = (item, query) => nameSearchRank(item.name, otherNames(item).map((element) => element.name), query)

export function matchesExpiry(item, filter) {
  const state = expiryState(item)
  if (filter === 'all') return true
  if (filter === 'month') return state === 'week' || state === 'month'
  return state === filter
}

// A one-time item is never Low or Out (see oneTime.js).
export function matchesStatus(item, filter) {
  const status = shownStatus(item)
  if (filter === 'all') return true
  if (filter === 'attention') return status !== 'ok'
  return status === filter
}
