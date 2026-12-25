import { useEffect, useState } from 'react'
import { useAccounts } from './useAccounts'
import { resolveChoice } from '../lib/accountChoice'
import { hasAccountsOn, piecesOf } from '../lib/accounts'
import { ACCOUNT_OPTIONS } from '../lib/payers'
import { SHARED } from '../lib/sharedParts'

// The "From account" / "To account" of a form (plan 9U), for
// components/expenses/AccountField.jsx. Not shown (`now.shown` false) before
// supabase/035, without any account, or on a day before accounts start: the
// form then saves exactly what it always did.
//   start       – what the field says until it is touched (worked out again
//                 on every render, e.g. after another amount)
//   value/onValue – kept elsewhere instead (the draft of "Confirm purchase")
//   entry       – the entry being edited: its accounts stay on offer
export function useAccountChoice({ start = null, value, onValue = null, day, payer, each = false, totalCents = 0, entry = null }) {
  const { accounts } = useAccounts()
  const [own, setOwn] = useState(undefined)
  const typed = onValue ? value : own
  const keep = piecesOf(entry).map((p) => p.account_id)
  const set = onValue ?? setOwn
  // An account chosen before the payer belongs to the payer chosen then.
  useEffect(() => {
    if (typed && !typed.payer && payer) set({ ...typed, payer })
  })
  // `at`: the same for other amounts or payers (what is really saved).
  const at = (more) => resolveChoice(typed ?? start, { accounts, day, payer, each, totalCents, keep, ...more })
  return {
    accounts,
    now: at({}),
    at,
    set,
    touched: Boolean(typed),
    payer,
    each,
    totalCents,
    entry,
  }
}

// Since accounts start every entry is one person's or Joint's (plan 9U): an
// old Shared one moved there has to choose. → the payer and the options the
// form uses on that day.
export function usePayerOn(day, payer, options) {
  const { accounts } = useAccounts()
  const dated = hasAccountsOn(accounts, day)
  return { payer: dated && payer === SHARED ? '' : payer, options: dated ? ACCOUNT_OPTIONS : options }
}
