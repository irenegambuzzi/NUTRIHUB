// Receipt photos of a MONEY purchase that are between two states (plan 9T,
// K320): taken off a purchase that is being undone, or not on a purchase just
// saved yet. The app can't delete a purchase and its photos in one request, so
// they are written down here first, on this device: whatever is interrupted
// (no connection, the app closed) is finished later by hooks/purchasePhotos.js.
//   { tripId, rows, expenseId, at, failed }
//     rows       the receipt_photos rows that belong to this purchase if it is
//                there, else to nothing
//     expenseId  "Edit expense" was making this expense a purchase (K323)
//     at         when it began; `failed`: it was interrupted
const KEY = 'nutrihub-owed-photos'

export function owedEntries() {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) || '[]')
    return Array.isArray(all) ? all : []
  } catch {
    return []
  }
}

function write(entries) {
  try {
    if (entries.length) localStorage.setItem(KEY, JSON.stringify(entries))
    else localStorage.removeItem(KEY)
  } catch {
    // Storage full or blocked: what is running still finishes by itself.
  }
}

export const owedOf = (tripId) => owedEntries().find((e) => e.tripId === tripId) ?? null
export const forgetOwed = (tripId) => write(owedEntries().filter((e) => e.tripId !== tripId))
export const owedPaths = () => owedEntries().flatMap((e) => e.rows.map((r) => r.path))

// The rows of both lists, each once.
export const joinRows = (a, b) => [...new Map([...a, ...b].map((row) => [row.id, row])).values()]

// Writes an entry down (one per purchase: rows already there are kept).
export function owe({ tripId, rows = [], expenseId = null, failed = false }) {
  const before = owedOf(tripId)
  const entry = { tripId, rows: joinRows(before?.rows ?? [], rows), expenseId: expenseId ?? before?.expenseId ?? null, at: Date.now(), failed }
  write([...owedEntries().filter((e) => e.tripId !== tripId), entry])
  return entry
}
