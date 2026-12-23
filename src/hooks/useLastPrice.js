import { useEffect, useMemo, useState } from 'react'
import { lastPriceFor, readTripLines } from '../lib/lastPrice'
import { normName } from '../lib/grocery'
import { orderStore, pantryStore } from '../lib/stores'
import { TYPING_PAUSE_MS } from './useTypingPause'

// The last normal price and purchase unit for a typed name (see
// lib/lastPrice.js), or null. HOME items and orders come from the phone's
// copy at once; earlier purchase lines are asked from the database a moment
// after the typing stops.
// `wait: true` ("Confirm purchase", plan 9Q): undefined instead of null while
// it isn't known yet — the purchase lines are still being asked for, or they
// couldn't be read — so a filled-in price isn't emptied meanwhile.
export function useLastPrice(name, { wait = false } = {}) {
  const key = normName(name)
  const { rows: pantryItems } = pantryStore.useRows()
  const { rows: orders } = orderStore.useRows()
  const [trip, setTrip] = useState({ key: '', lines: [], known: false })

  useEffect(() => {
    if (!key) return undefined
    let stale = false
    const timer = setTimeout(async () => {
      const lines = await readTripLines(name)
      if (!stale) setTrip({ key, lines: lines ?? [], known: lines !== null })
    }, TYPING_PAUSE_MS)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [key, name])

  return useMemo(() => {
    if (!key) return null
    const read = trip.key === key
    const last = lastPriceFor(name, { tripLines: read ? trip.lines : [], orders, pantryItems })
    return last === null && wait && !(read && trip.known) ? undefined : last
  }, [key, name, trip, orders, pantryItems, wait])
}
