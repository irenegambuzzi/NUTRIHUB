import { showToast, toastSaveError } from './feedback'
import { isOffline } from './connection'

// A Supabase result's data, or its error thrown, so a multi-step write
// stops at the first failure instead of carrying on as if it worked.
export function must({ data, error }) {
  if (error) throw error
  return data
}

export const OFFLINE_MESSAGE = "You're offline — this needs a connection."

// Writes that can't wait for the connection are refused while offline
// (the few that can are queued; see offlineActions.js).
function refuseOffline() {
  showToast({ message: OFFLINE_MESSAGE, key: 'offline' })
  return { data: null, error: { message: OFFLINE_MESSAGE, offline: true } }
}

const asError = (error) => (error && typeof error === 'object' ? error : new Error(String(error)))

// Runs `fn(onFail)`. Each finished step registers how to undo itself with
// onFail(undo). If a later step throws, the registered undos run newest
// first and the error is rethrown with `rolledBack` telling whether all
// of them worked — so nothing is left half-saved.
export async function inSteps(fn) {
  const undos = []
  try {
    return await fn((undo) => undos.push(undo))
  } catch (error) {
    let rolledBack = true
    for (const undo of undos.reverse()) {
      try {
        await undo()
      } catch (undoError) {
        console.error(undoError)
        rolledBack = false
      }
    }
    throw Object.assign(asError(error), { rolledBack })
  }
}

// A write the user started. On failure it runs `onFail` (usually a reload,
// so the screen shows what's really saved) and shows the save-error toast,
// with Retry when repeating it is safe: `retry` is on and nothing was left
// half-done. Writes started from a form pass retry: false — the form stays
// open and Save can simply be pressed again. `messageOf(error)` may give
// the toast a clearer message for a known failure (e.g. a database update
// not run yet); nothing → the usual one. Returns { data, error }.
export async function attempt(fn, { retry = true, onFail, messageOf } = {}) {
  if (isOffline()) return refuseOffline()
  try {
    return { data: await fn(), error: null }
  } catch (error) {
    await settle(onFail)
    const again = retry && error?.rolledBack !== false ? () => attempt(fn, { retry, onFail, messageOf }) : null
    toastSaveError(error, again, messageOf?.(error) || undefined)
    return { data: null, error }
  }
}

// A follow-up after the main change was saved (stock history, shopping
// list, a linked expense…). If it fails the main change stays; the toast
// says what's missing and Retry repeats just this step.
export async function followUp(what, fn) {
  try {
    await fn()
    return true
  } catch (error) {
    toastSaveError(error, () => followUp(what, fn), `Saved, but couldn't update ${what} — check your connection.`)
    return false
  }
}

// Deletes right away, then shows "Deleted" with Undo (as long as every
// toast with a button, TOAST_WITH_ACTION_MS in feedback.js).
// `remove()` deletes and returns a snapshot of exactly what it removed;
// `restore(snapshot)` puts it back and must be safe to repeat (upsert).
// `message` may be worked out from the snapshot; null: nothing to tell.
// `onFail` runs after any failure (usually a reload).
export async function deleteWithUndo({ remove, restore, message = 'Deleted', onFail }) {
  if (isOffline()) return refuseOffline()
  let snapshot
  try {
    snapshot = await remove()
  } catch (error) {
    await settle(onFail)
    toastSaveError(error, () => deleteWithUndo({ remove, restore, message, onFail }))
    return { error }
  }
  const undo = async () => {
    if (isOffline()) return refuseOffline()
    try {
      await restore(snapshot)
    } catch (error) {
      await settle(onFail)
      toastSaveError(error, undo, "Couldn't undo — check your connection.")
    }
  }
  const text = typeof message === 'function' ? message(snapshot) : message
  if (text) showToast({ message: text, action: { label: 'Undo', onClick: undo } })
  return { error: null, snapshot }
}

// Runs a cleanup callback without letting its own failure hide the
// original problem.
async function settle(fn) {
  try {
    await fn?.()
  } catch (error) {
    console.error(error)
  }
}
