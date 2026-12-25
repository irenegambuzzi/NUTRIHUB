import { useAccountChoice, usePayerOn } from './useAccountChoice'
import { savedAccount } from '../lib/accountChoice'
import { accountName } from '../lib/accounts'
import { orderAccount } from '../lib/orderGroups'

// The one account of an order group (plan 9U, K335), for its sheet and for
// "Change purchase ▾" on its row. `picked`: the payer chosen in the form.
// → { payer, options (what "Paid by" offers on that day), account (for
//   AccountField), accountId (undefined while there are no accounts: nothing
//   of them is sent), changed, name }
export function useGroupAccount({ group, members, orderDate, picked, payerOptions, totalCents = 0 }) {
  const { payer, options } = usePayerOn(orderDate, picked, payerOptions)
  const first = members[0]
  const own = members.find((o) => o.account_id)?.account_id ?? null
  const account = useAccountChoice({
    start: own ? { payer: group.paid_by, list: [{ account_id: own }] } : null,
    day: orderDate,
    payer,
    totalCents,
    entry: own ? { account_id: own, amount: totalCents / 100 } : null,
  })
  const { accounts, now } = account
  const accountId = accounts.length ? savedAccount(now, accounts).account_id ?? null : undefined
  const before = first ? orderAccount(first, accounts) : null
  return { payer, options, account, accountId, changed: accountId !== undefined && accountId !== before, name: accountId ? accountName(accounts, accountId) : '' }
}
