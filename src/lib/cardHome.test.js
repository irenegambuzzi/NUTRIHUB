import { describe, expect, it, vi } from 'vitest'

vi.mock('./supabaseClient', () => ({ supabase: {} }))
const { cardsOfHome, homeItemOf, withHomeCategory } = await import('./cardHome')
const { DURABLE_CATEGORY_IDS } = await import('../data/constants')

// A SHOP card and its HOME item (plan 9R, K305).
const [DURABLES] = DURABLE_CATEGORY_IDS
const wine = { id: 'wine', name: 'Wine (various)', category_id: 'drinks', subcategory_id: 'drinks:wine', names: [{ name: 'Red Wine A' }, { name: 'White Wine B' }] }
const group = { id: 'old', name: 'Crisps', is_group: true, category_id: 'snacks' }
const home = [wine, group]
const card = (extra) => ({ id: 'g1', name: 'Red Wine A', pantry_item_id: null, completed: false, category_id: 'misc', subcategory_id: null, ...extra })

describe('the HOME item of a card', () => {
  it('its link, its name or another name; an old group row never', () => {
    expect(homeItemOf(card({ name: 'Anything', pantry_item_id: 'wine' }), home)).toBe(wine)
    expect(homeItemOf(card({ name: 'wine (various)' }), home)).toBe(wine)
    expect(homeItemOf(card(), home)).toBe(wine)
    expect(homeItemOf(card({ name: 'Bread' }), home)).toBeNull()
    expect(homeItemOf(card({ name: 'Crisps', pantry_item_id: 'old' }), home)).toBeNull()
  })
})

describe('which category a card has', () => {
  it('its HOME item\'s, whatever an older card holds; the same card object when they agree', () => {
    expect(withHomeCategory(card(), wine)).toMatchObject({ category_id: 'drinks', subcategory_id: 'drinks:wine' })
    const same = card({ category_id: 'drinks', subcategory_id: 'drinks:wine' })
    expect(withHomeCategory(same, wine)).toBe(same)
  })

  it('its own: no HOME item, a card in Durables, an item without a category, an old group row', () => {
    const own = card()
    expect(withHomeCategory(own, null)).toBe(own)
    expect(withHomeCategory(own, { ...wine, category_id: null })).toBe(own)
    expect(withHomeCategory(own, group)).toBe(own)
    const durable = card({ category_id: DURABLES })
    expect(withHomeCategory(durable, wine)).toBe(durable)
  })
})

describe('the open cards of a HOME item', () => {
  it('linked or by name; not bought ones, others\', nor a Durables one unless it is the card itself', () => {
    const cards = [card({ id: 'a' }), card({ id: 'b', name: 'X', pantry_item_id: 'wine' }), card({ id: 'c', completed: true }), card({ id: 'd', name: 'Bread' }), card({ id: 'e', category_id: DURABLES })]
    expect(cardsOfHome(cards, wine, home).map((g) => g.id)).toEqual(['a', 'b'])
    expect(cardsOfHome(cards, wine, home, 'e').map((g) => g.id)).toEqual(['a', 'b', 'e'])
  })
})
