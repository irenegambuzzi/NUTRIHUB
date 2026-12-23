import { useEffect, useState, useSyncExternalStore } from 'react'
import { createMemoryDraft } from '../lib/draftSync'

// The draft of "Confirm purchase" on this screen (plan 9Q): live, read again
// and cleaned up each time the screen opens, and sent at once when the app
// goes to the background or the screen closes. `shared`: the household's
// draft (lib/draftSync.js confirmDraft); without it the screen keeps what is
// typed only in memory. `beforeLeaving`: what must be saved first then.
// → { draft (the actions), typed, status, ready, cardPatches }
export function useConfirmDraft(shared, beforeLeaving) {
  const [own] = useState(() => (shared ? null : createMemoryDraft()))
  const draft = shared ?? own
  const { draft: typed, status, ready, cardPatches } = useSyncExternalStore(draft.subscribe, draft.getSnapshot, draft.getSnapshot)

  useEffect(() => {
    draft.open()
    const leave = () => {
      beforeLeaving.current?.()
      draft.flush()
    }
    // An iPhone often leaves a field without telling (no blur).
    const hidden = () => document.visibilityState === 'hidden' && leave()
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', leave)
    return () => {
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', leave)
      leave()
    }
  }, [draft, beforeLeaving])

  return { draft, typed, status, ready, cardPatches }
}
