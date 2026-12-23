import { describe, expect, it, vi } from 'vitest'

vi.mock('./supabaseClient', () => ({ supabase: {} }))
const { CART_SPACING_MS, moveInCartWrites, nextCartTime, placeOf, putBackWrites, typedNumber } = await import('./cartOrder')
const { inCartOrder } = await import('./grocery')
const { newestInCart, staleDraft, tripKey } = await import('./confirmDraft')

// The order of the cart (plan 9R, K310, K318).
const START = Date.parse('2026-11-07T09:00:00.000Z')
const iso = (ms) => new Date(ms).toISOString()
const cartOf = (n, gap = 60000) => Array.from({ length: n }, (_, i) => ({ id: `c${i + 1}`, in_cart: true, created_at: '2026-11-01T00:00:00Z', cart_added_at: iso(START + i * gap) }))
const ids = (cart) => inCartOrder(cart).map((g) => g.id)
const apply = (cart, writes) => inCartOrder(cart.map((g) => ({ ...g, ...writes.find((w) => w.id === g.id) })))
const move = (cart, id, number) => apply(cart, moveInCartWrites(cart, id, number))
const moved = (list, id, number) => {
  const rest = list.filter((x) => x !== id)
  return [...rest.slice(0, number - 1), id, ...rest.slice(number - 1)]
}

describe('a card goes into the cart at the bottom', () => {
  it('now, or 1 ms after the newest card when another device\'s clock is ahead', () => {
    const cart = cartOf(3)
    expect(nextCartTime(cart, START + 10 * 60000)).toBe(iso(START + 10 * 60000))
    expect(nextCartTime(cart, START)).toBe(iso(START + 2 * 60000 + 1))
    expect(nextCartTime([], START)).toBe(iso(START))
  })
})

describe('a typed number', () => {
  it('too big = the bottom; empty, 0 and anything that isn\'t a whole number = no change', () => {
    expect(typedNumber('5', 12)).toBe(5)
    expect(typedNumber(' 7 ', 12)).toBe(7)
    expect(typedNumber('99', 12)).toBe(12)
    for (const text of ['', '  ', '0', '00', '-3', '2.5', '2,5', 'x', null]) expect(typedNumber(text, 12)).toBeNull()
  })
})

describe('moving a card', () => {
  it('12 → 5: the others move up one, and only that card is written', () => {
    const cart = cartOf(14)
    const writes = moveInCartWrites(cart, 'c12', 5)
    expect(writes.map((w) => w.id)).toEqual(['c12'])
    expect(ids(apply(cart, writes))).toEqual(moved(ids(cart), 'c12', 5))
  })

  it('to its own number, or for a card not in the cart: nothing', () => {
    expect(moveInCartWrites(cartOf(3), 'c2', 2)).toEqual([])
    expect(moveInCartWrites(cartOf(3), 'gone', 1)).toEqual([])
  })

  for (const [name, gap] of [['minutes apart', 60000], ['1 ms apart (after a Reopen)', 1], ['all at the same time', 0]]) {
    it(`any card to any place, cards ${name}: the right order, and never a time after the newest card`, () => {
      const cart = inCartOrder(cartOf(6, gap))
      const newest = newestInCart(cart)
      for (const { id } of cart) {
        for (let number = 1; number <= 6; number++) {
          const after = move(cart, id, number)
          expect(ids(after)).toEqual(moved(ids(cart), id, number))
          expect(newestInCart(after)).toBeLessThanOrEqual(newest)
        }
      }
    })
  }

  it('the whole cart is spaced again 1 second apart, back from its newest card', () => {
    const cart = cartOf(5, 1)
    const after = move(cart, 'c5', 2)
    expect(after.map((g) => Date.parse(g.cart_added_at) - (START + 4))).toEqual([-4, -3, -2, -1, 0].map((n) => n * CART_SPACING_MS))
  })

  it('many moves one after the other never make the day, store and coupon typed for the purchase look old', () => {
    let cart = cartOf(6, 1)
    const typedAt = iso(newestInCart(cart))
    const rows = [{ key: tripKey('shop'), updated_at: typedAt }]
    for (let i = 0; i < 200; i++) cart = move(cart, cart[i % 6].id, ((i * 5) % 6) + 1)
    expect(staleDraft({ rows, cart, others: [] })).toEqual([])
  })
})

describe('Undo of taking a card out of the cart', () => {
  it('its old time and place', () => {
    const cart = cartOf(5)
    const place = placeOf(cart, 'c3')
    const rest = cart.filter((g) => g.id !== 'c3')
    expect(putBackWrites(rest, cart[2], place)).toEqual([{ id: 'c3', cart_added_at: cart[2].cart_added_at }])
  })

  it('the cart was put in another order meanwhile: between its old neighbours', () => {
    const cart = cartOf(5)
    const card = cart[2]
    const place = placeOf(cart, 'c3')
    // c2 and c4 are at the bottom now: … c1, c5, c2, c4.
    const rest = ['c1', 'c5', 'c2', 'c4'].map((id, i) => ({ ...cart.find((g) => g.id === id), cart_added_at: iso(START + 3600000 + i) }))
    const back = inCartOrder([...rest, card].map((g) => ({ ...g, ...putBackWrites(rest, card, place).find((w) => w.id === g.id) })))
    expect(back.map((g) => g.id)).toEqual(['c1', 'c5', 'c2', 'c3', 'c4'])
  })

  it('its neighbours are gone: next to the nearest one left; alone: its old time', () => {
    const cart = cartOf(5)
    const place = placeOf(cart, 'c3')
    const rest = [cart[0], cart[4]]
    const back = [...rest, { ...cart[2], ...putBackWrites(rest, cart[2], place)[0] }]
    expect(ids(back)).toEqual(['c1', 'c3', 'c5'])
    expect(putBackWrites([], cart[2], place)).toEqual([{ id: 'c3', cart_added_at: cart[2].cart_added_at }])
  })
})
