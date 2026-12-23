import { describe, expect, it, vi } from 'vitest'

vi.mock('./supabaseClient', () => ({ supabase: {} }))
const { cardToTake, listedFor } = await import('./similarItems')

// Lines of their own and "Save to cart" (plan 9R, K307, K309).
const wine = { id: 'wine', name: 'Wine (various)', names: [{ name: 'Red Wine A' }, { name: 'White Wine B' }, { name: 'Rose C' }] }
const card = (id, name, extra = {}) => ({ id, name, pantry_item_id: 'wine', in_cart: false, completed: false, auto_generated: false, ...extra })
const red = card('red', 'Red Wine A', { in_cart: true })
const white = card('white', 'White Wine B', { in_cart: true })
const found = (r) => r && [r.entry.id, r.state, r.same]
const taken = (r) => r && [r.entry.id, r.rename]

describe('already on the SHOP list?', () => {
  it('another name of the same item can be a line of its own', () => {
    expect(found(listedFor({ item: wine, typed: 'White Wine B' }, [red]))).toEqual(['red', 'in-cart', false])
  })

  it('a card with the typed name is the one shown, also when it is the second or third of the item', () => {
    const third = card('rose', 'Rosé C')
    for (const [typed, id] of [['White Wine B', 'white'], ['white wine b', 'white'], ['Rose C', 'rose']]) {
      const r = listedFor({ item: wine, typed }, [red, white, third])
      expect([r.entry.id, r.same]).toEqual([id, true])
    }
  })

  it('a word linked with "Use …" is compared as typed, and as the name it would get', () => {
    expect(found(listedFor({ item: wine, typed: 'Bubbles D', name: 'Wine (various)' }, [red]))).toEqual(['red', 'in-cart', false])
    const own = card('own', 'Wine (various)')
    expect(found(listedFor({ item: wine, typed: 'Bubbles D', name: 'Wine (various)' }, [red, own]))).toEqual(['own', 'to-buy', false])
  })

  it('a similar card without a HOME item: a line of its own is possible; ordered online: only "Add anyway"', () => {
    const radler = card('radler', 'Brand X Radler', { pantry_item_id: null })
    expect(found(listedFor({ typed: 'Radler' }, [radler]))).toEqual(['radler', 'to-buy', false])
    expect(found(listedFor({ typed: 'Radler' }, [radler], { orderedIds: new Set(['radler']) }))).toEqual(['radler', 'ordered', false])
  })

  it('nothing like it, or only bought: not on the list', () => {
    expect(listedFor({ typed: 'Bread' }, [red, white])).toBeNull()
    expect(listedFor({ item: wine, typed: 'Red Wine A' }, [{ ...red, completed: true }])).toBeNull()
  })
})

describe('"Save to cart": the card "to buy" that goes in', () => {
  const auto = card('auto', 'Wine (various)', { auto_generated: true })
  it('a card with the typed name, linked or not', () => {
    expect(taken(cardToTake({ item: wine, typed: 'red wine a' }, [card('mine', 'Red Wine A')]))).toEqual(['mine', false])
    expect(taken(cardToTake({ typed: 'Radler' }, [card('r', 'Radler', { pantry_item_id: null })]))).toEqual(['r', false])
    expect(taken(cardToTake({ item: wine, typed: 'Wine (various)' }, [auto]))).toEqual(['auto', false])
  })

  it('the automatic card of the item, under the name typed', () => {
    expect(taken(cardToTake({ item: wine, typed: 'White Wine B' }, [auto]))).toEqual(['auto', true])
  })

  it('never a card typed by hand under another name, one of another item, in the cart or ordered', () => {
    expect(cardToTake({ item: wine, typed: 'White Wine B' }, [card('own', 'Wine (various)')])).toBeNull()
    expect(cardToTake({ item: wine, typed: 'White Wine B' }, [{ ...auto, name: 'Red Wine A' }])).toBeNull()
    expect(cardToTake({ item: wine, typed: 'Bread' }, [card('bread', 'Bread', { pantry_item_id: 'other' })])).toBeNull()
    expect(cardToTake({ item: wine, typed: 'Red Wine A' }, [red])).toBeNull()
    expect(cardToTake({ item: wine, typed: 'White Wine B' }, [auto], { orderedIds: new Set(['auto']) })).toBeNull()
  })

  it('that name is in the cart already: the automatic card stays "to buy"', () => {
    expect(cardToTake({ item: wine, typed: 'White Wine B' }, [auto, white])).toBeNull()
  })
})
