import { byCartOrder } from './grocery'
import { newestInCart } from './confirmDraft'

// The order of the cart (plan 9R, K310, K318). It is kept in
// grocery_items.cart_added_at alone, so every device shows the same one, and
// it is the order of the receipt. Everything here is pure; the times are
// compared to the millisecond, like byCartOrder does.
//
// One rule for every change of the order: no card ever gets a time after the
// newest one in the cart now. The shopping day, store and coupon typed for
// the purchase are thrown away once EVERY card is newer than them
// (confirmDraft staleDraft), so times may only be moved back.

// How far apart the cards are put when the whole cart is spaced again, and
// how far before the first card a card goes that becomes number 1.
export const CART_SPACING_MS = 1000

const timeOf = (g) => Date.parse(g.cart_added_at)
const iso = (ms) => new Date(ms).toISOString()

// The time of a card going into the cart now, at the bottom: now, or just
// after the newest card there (the clock of another device may be ahead).
export const nextCartTime = (cart, now = Date.now()) => iso(Math.max(now, newestInCart(cart) + 1))

// Puts `card` at `index` among `rest` (the other cards, in order).
// → [{ id, cart_added_at }]: as few cards as possible get another time; the
// whole cart is spaced again, back from its newest card, only when there is
// no room between the two neighbours (after a Reopen they are 1 ms apart).
export function placeInCart(rest, card, index) {
  const at = Math.max(0, Math.min(index, rest.length))
  if (!rest.length) return [{ id: card.id, cart_added_at: card.cart_added_at || iso(Date.now()) }]
  const times = rest.map(timeOf)
  const newest = Math.max(newestInCart([...rest, card]), 0) || Date.now()
  const between = (a, b) => (b - a >= 2 ? a + Math.floor((b - a) / 2) : NaN)
  const one = (time) => (Number.isFinite(time) ? [{ id: card.id, cart_added_at: iso(time) }] : null)

  let writes = null
  if (at === 0) writes = one(times[0] - CART_SPACING_MS)
  else if (at < rest.length) writes = one(between(times[at - 1], times[at]))
  else if (times[at - 1] < newest) writes = one(newest)
  else {
    // The last place: the newest time, and the card that had it steps back.
    const back = at > 1 ? between(times[at - 2], newest) : newest - CART_SPACING_MS
    if (times[at - 1] === newest && Number.isFinite(back)) writes = [{ id: rest[at - 1].id, cart_added_at: iso(back) }, ...one(newest)]
  }
  if (writes) return writes

  const order = [...rest.slice(0, at), card, ...rest.slice(at)]
  return order
    .map((g, i) => ({ g, time: newest - (order.length - 1 - i) * CART_SPACING_MS }))
    .filter(({ g, time }) => g.id === card.id || timeOf(g) !== time)
    .map(({ g, time }) => ({ id: g.id, cart_added_at: iso(time) }))
}

// A number typed on a card of a cart with `count` cards → the number it
// gets, or null for no change: empty, 0 and anything that isn't a whole
// number. Too big means the bottom.
export function typedNumber(text, count) {
  const typed = String(text ?? '').trim()
  if (!/^\d+$/.test(typed)) return null
  const number = Number(typed)
  return number > 0 ? Math.min(number, count) : null
}

// What moving `cardId` to `number` (1 = first) writes; [] when it is there
// already or isn't in the cart any more. `cart`: the cards in cart order.
export function moveInCartWrites(cart, cardId, number) {
  const from = cart.findIndex((g) => g.id === cardId)
  if (from < 0 || from === number - 1) return []
  return placeInCart(cart.filter((g) => g.id !== cardId), cart[from], number - 1)
}

// Where a card was, noted when it leaves the cart: the cards before and
// after it, the nearest first.
export function placeOf(cart, cardId) {
  const at = cart.findIndex((g) => g.id === cardId)
  return at < 0 ? { before: [], after: [] } : { before: cart.slice(0, at).reverse().map((g) => g.id), after: cart.slice(at + 1).map((g) => g.id) }
}

// Undo of taking `card` (as it was, with its time) out of the cart: with its
// old time it is back in its old place, unless the cart was put in another
// order meanwhile: then it goes between its old neighbours again (after the
// nearest one before it, else before the nearest one after it).
export function putBackWrites(cart, card, { before, after }) {
  const rest = cart.filter((g) => g.id !== card.id)
  const nearest = (ids) => rest.findIndex((g) => g.id === ids.find((id) => rest.some((r) => r.id === id)))
  const [previous, next] = [nearest(before), nearest(after)]
  const fits = card.cart_added_at && (previous < 0 || byCartOrder(rest[previous], card) < 0) && (next < 0 || byCartOrder(card, rest[next]) < 0)
  if (fits) return [{ id: card.id, cart_added_at: card.cart_added_at }]
  return placeInCart(rest, card, previous >= 0 ? previous + 1 : next >= 0 ? next : rest.length)
}
