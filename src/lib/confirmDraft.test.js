import { describe, expect, it } from 'vitest'
import { cardIdOfKey, cardKey, cardPrefix, cardsOfPurchase, draftOfPurchase, goneKey, isDraftKey, keptText, likePrefix, lineFields, lineKey, linePrefix, newestInCart, photoKey, readDraft, retypeText, staleDraft, tripKey } from './confirmDraft'

// Plan 9Q: the rules of the "Confirm purchase" draft, without a database.
// Every name and price is made up.

const read = (entries) => readDraft(new Map(entries))

describe('the keys', () => {
  it('only keys starting "confirm_draft:" belong to the draft', () => {
    expect(isDraftKey(tripKey('date'))).toBe(true)
    expect(isDraftKey(cardKey('c1', 'name'))).toBe(true)
    for (const key of ['ai_suggestions', 'confirm_drafts', 'x:confirm_draft:p:date', undefined, null]) expect(isDraftKey(key)).toBe(false)
  })

  it('tells the card of a key, and "_" and "%" are plain letters for the database', () => {
    expect(cardIdOfKey(lineKey('c1', 'l1', 'total'))).toBe('c1')
    expect(cardIdOfKey(tripKey('shop'))).toBe(null)
    expect(likePrefix(cardPrefix('c1'))).toBe('confirm\\_draft:c:c1:%')
  })
})

describe('readDraft', () => {
  it('the purchase, a card and its name lines in their order; null = nothing typed', () => {
    const draft = read([
      [tripKey('date'), { iso: '2026-11-07' }],
      [tripKey('shop'), null],
      [photoKey('p2'), 2],
      [photoKey('p1'), 1],
      [cardKey('c1', 'name'), 'Corn Snack'],
      [lineKey('c1', 'b', 'line'), { pos: 2, unit: 'pcs' }],
      [lineKey('c1', 'a', 'line'), { pos: 1, unit: 'pcs' }],
      [lineKey('c1', 'a', 'name'), 'Paprika Waves'],
      [lineKey('c1', 'a', 'total'), { text: '1,2,3', edited: true, auto: false, per: null }],
    ])
    expect(draft.trip).toEqual({ date: { iso: '2026-11-07' }, photoIds: ['p1', 'p2'] })
    const card = draft.cards.get('c1')
    expect(card.name).toBe('Corn Snack')
    expect(card.lines.map((l) => l.key)).toEqual(['a', 'b'])
    // A wrong number is kept exactly as typed.
    expect(card.lines[0]).toMatchObject({ name: 'Paprika Waves', totalText: '1,2,3', priceEdited: true, quantityText: '1' })
  })

  it('a late write of a removed line never brings it back', () => {
    // Its own row is gone…
    expect(read([[lineKey('c1', 'a', 'name'), 'Late']]).cards.get('c1').lines).toEqual([])
    // …and even that row written late stays removed.
    expect(read([[goneKey('c1', 'a'), true], [lineKey('c1', 'a', 'line'), { pos: 1, unit: 'pcs' }], [lineKey('c1', 'a', 'name'), 'Late']]).cards.get('c1').lines).toEqual([])
  })

  it('a change of a line touches only its own fields', () => {
    const line = { name: 'A', quantityText: '1', unit: 'pcs', totalText: '2.00', autoFilled: true, autoPer: 2 }
    expect(lineFields(line, { name: 'B' })).toEqual([['name', 'B']])
    expect(lineFields(line, { totalText: '3', priceEdited: true })).toEqual([['total', { text: '3', edited: true, auto: true, per: 2 }]])
    expect(lineFields(line, { quantityText: '2', totalText: '4.00' }).map(([f]) => f)).toEqual(['quantity', 'total'])
  })
})

describe('staleDraft', () => {
  const row = (key, updated_at) => ({ key, updated_at })
  const at = (minute) => `2026-11-07T10:${String(minute).padStart(2, '0')}:00.000Z`

  it('a card bought or deleted is stale; in the cart, or only taken out of it, not', () => {
    const rows = ['in', 'out', 'bought', 'deleted'].map((id) => row(cardKey(id, 'name'), at(5)))
    const found = staleDraft({ rows, cart: [{ id: 'in', cart_added_at: at(1) }], others: [{ id: 'out', completed: false }, { id: 'bought', completed: true }] })
    expect(found).toEqual([
      { prefix: cardPrefix('bought'), upTo: at(5) },
      { prefix: cardPrefix('deleted'), upTo: at(5) },
    ])
  })

  it('the purchase itself: only when every card came after its last change; never with an empty cart', () => {
    const rows = [row(tripKey('shop'), at(3)), row(tripKey('date'), at(5))]
    const stale = (...times) => staleDraft({ rows, cart: times.map((t, i) => ({ id: `c${i}`, cart_added_at: at(t) })), others: [] })
    expect(stale(6, 7)).toEqual([{ prefix: 'confirm_draft:p:', upTo: at(5) }])
    expect(stale(4, 7)).toEqual([])
    expect(stale(5)).toEqual([])
    expect(stale()).toEqual([])
  })

  it('the newest card of a cart', () => {
    expect(newestInCart([{ cart_added_at: at(2) }, { cart_added_at: at(9) }, { cart_added_at: null }])).toBe(Date.parse(at(9)))
    expect(newestInCart([])).toBe(0)
  })
})

describe('draftOfPurchase', () => {
  const line = (extra) => ({ grocery_item_id: 'c1', name: 'Corn Snack', quantity: 1, unit: 'pcs', list_total: 2, line_total: 2, position: 0, stock_unit: 'pcs', stock_added: 1, pantry_item_id: 'h1', ...extra })
  const card = { id: 'c1', name: 'Corn Snack', quantity: 1, unit: 'pcs', price: 2, price_qty: 1, price_unit: 'pcs', pantry_item_id: 'h1' }
  const home = { id: 'h1', name: 'Snack Box', unit: 'pcs' }
  const fill = (lines, extra = {}) => {
    let n = 0
    const out = draftOfPurchase({ trip: { trip_date: '2026-11-07' }, lines, cards: [card], pantry: [home], newId: () => `l${++n}`, ...extra })
    return { ...out, draft: readDraft(new Map([...out.trip.map(([f, v]) => [f.startsWith('photo:') ? photoKey(f.slice(6)) : tripKey(f), v]), ...out.cards.flatMap((c) => c.fields)])) }
  }

  it('lines 2…N come back with the normal price typed by hand, in receipt order', () => {
    const { draft, prices } = fill([line({ position: 2, name: 'Cheese Rings', quantity: 3, list_total: 4.47 }), line(), line({ position: 1, name: 'Paprika Waves', list_total: 1.99, item_discount_kind: 'percent', item_discount_value: 10 })])
    expect(draft.cards.get('c1').lines).toMatchObject([
      { name: 'Paprika Waves', quantityText: '1', totalText: '1.99', priceEdited: true, discount: { kind: 'percent', text: '10' } },
      { name: 'Cheese Rings', quantityText: '3', totalText: '4.47', priceEdited: true, discount: null },
    ])
    expect(prices).toEqual([])
  })

  it('the pack size only when it is certain', () => {
    const pack = (extra) => fill([line({ unit: 'pack', quantity: 2, stock_added: 12, ...extra })]).draft.cards.get('c1')?.pack ?? null
    expect(pack()).toEqual({ text: '6', unit: 'pack' })
    // Not even; counted in another unit than now; nothing recorded.
    expect(pack({ quantity: 3, stock_added: 10 })).toBe(null)
    expect(pack({ stock_unit: 'gr' })).toBe(null)
    expect(pack({ stock_added: null })).toBe(null)
  })

  it('an old purchase: what it did not record stays empty', () => {
    const { draft, trip } = fill([line({ name: null, list_total: null, stock_unit: null, stock_added: null, unit: null, quantity: null })], { trip: {} })
    expect(trip).toEqual([])
    expect(draft.cards.size).toBe(0)
  })

  it('a card changed since gets the price of the receipt, to the cent', () => {
    expect(fill([line({ list_total: 2.35 })]).prices).toEqual([{ cardId: 'c1', patch: { quantity: 1, unit: 'pcs', price: 2.35, price_qty: 1, price_unit: 'pcs' } }])
  })

  it('a card deleted since is found by the copy its line keeps', () => {
    expect(cardsOfPurchase([line({ grocery_item_id: null, grocery_snapshot: { id: 'c9' } })])).toMatchObject([{ cardId: 'c9' }])
  })
})

describe('the texts', () => {
  it('what was kept', () => {
    expect(keptText(['shop'])).toBe('The store already typed for this cart was kept — check it before you confirm.')
    expect(keptText(['date', 'shop', 'coupon'])).toBe('The date, store and coupon already typed for this cart were kept — check them before you confirm.')
  })
  it('what to type again', () => {
    const lines = [
      { grocery_item_id: 'c1', position: 0, name: 'Corn Snack' },
      { grocery_item_id: 'c1', position: 1, name: 'Cheese Rings' },
    ]
    expect(retypeText({ trip: { trip_date: '2026-11-07', shop_id: 's' }, lines })).toBe(
      "The items are back in the cart, but what was typed for this purchase couldn't be filled in again. Type again: the shopping day, the store and the lines added with \"Add another name\" (Cheese Rings)."
    )
  })
  it('a line has its own keys', () => expect(lineKey('c', 'l', 'name').startsWith(linePrefix('c', 'l'))).toBe(true))
})

describe('the coupon after a price was corrected (plan 9S, K266)', () => {
  const card = (id) => ({ id, name: id, quantity: 1, unit: 'pcs', price: 1, price_qty: 1, price_unit: 'pcs' })
  const line = (id, list, share) => ({ id: `l-${id}`, position: 1, name: id, quantity: 1, unit: 'pcs', grocery_item_id: id, grocery_snapshot: { id }, list_total: list, line_total: Math.round((list - share) * 100) / 100, coupon_share: share, stock_added: 1 })
  const coupon = (lines, total = 2) => {
    const trip = { trip_date: '2026-11-07', coupon_kind: 'percent', coupon_value: 10, coupon_total: total }
    return new Map(draftOfPurchase({ trip, lines, cards: ['a', 'b'].map(card), pantry: [], newId: () => 'x' }).trip).get('coupon')
  }
  it('10 % that still gives what was taken off comes back as 10 %', () => {
    expect(coupon([line('a', 10, 1), line('b', 10, 1)])).toEqual({ kind: 'percent', text: '10' })
  })
  it('one that does not any more comes back in €, so the total is the same', () => {
    expect(coupon([line('a', 15, 1), line('b', 10, 1)])).toEqual({ kind: 'amount', text: '2.00' })
  })
})
