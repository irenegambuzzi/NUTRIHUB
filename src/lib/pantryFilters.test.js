import { describe, expect, it, vi } from 'vitest'

vi.mock('./supabaseClient', () => ({ supabase: {} }))
const { searchRank } = await import('./pantryFilters')
const { fold, nameSearchRank, searchWords } = await import('./nameSearch')

const item = (name, names = [], extra = {}) => ({ id: name, name, names: names.map((n) => ({ name: n })), ...extra })

describe('fold and words (K281)', () => {
  it('accents and capitals go, the typing splits on spaces', () => {
    expect(fold('Crème BRÛLÉE')).toBe('creme brulee')
    expect(searchWords('  Truffle   SAUCE ')).toEqual(['truffle', 'sauce'])
    expect(searchWords('   ')).toEqual([])
  })
})

describe('searchRank: the rank of an item for a typing (K295)', () => {
  it('0 exact, 1 starts with, 2 holds it as text, 3 other name or scattered words, -1 none', () => {
    const sauce = item('Truffle Sauce')
    expect(searchRank(sauce, 'truffle sauce')).toBe(0)
    expect(searchRank(sauce, '  TRUFFLE  sauce ')).toBe(0)
    expect(searchRank(sauce, 'truffle s')).toBe(1)
    expect(searchRank(item('Spicy truffle sauce'), 'truffle sauce')).toBe(2)
    expect(searchRank(item('Truffle Cream Sauce'), 'truffle sauce')).toBe(3)
    expect(searchRank(item('Ricotta', ['Salsa tartufo']), 'tartufo salsa')).toBe(3)
    expect(searchRank(item('Truffle Oil Spray'), 'truffle sauce')).toBe(-1)
  })

  it('only names count: not the category, the sub-category, the notes or the lot', () => {
    const rice = item('Basmati', [], { category_id: 'c-pantry', subcategory_id: 'c-grains', notes: 'from Asia', batch_lot: 'L42' })
    for (const typed of ['pantry', 'grains', 'asia', 'l42']) expect(searchRank(rice, typed)).toBe(-1)
    expect(searchRank(rice, 'basmati')).toBe(0)
  })

  it('the words may be spread over all the names of one item, never run across two', () => {
    const it2 = item('Camembert Truffle Cream', ['Crema al tartufo', 'Sauce piccante'])
    expect(searchRank(it2, 'truffle sauce')).toBe(3)
    expect(searchRank(it2, 'sauce piccante')).toBe(3)
    expect(searchRank(it2, 'creamcrema')).toBe(-1)
    expect(searchRank(it2, 'truffle oil')).toBe(-1)
  })

  it('umbrella items: the general word in the name, the brand in another name', () => {
    const wine = item('Wine (various)', [
      'Falanghina - Antë Hirpinia',
      'Falanghina IGP',
      'Falanghina IGP white wine',
      'Lambrusco wine',
      'Chardonnay - Filolama',
      'Inzolia Terre Sicilia',
      'Passerina - Casal Farneto',
    ])
    const cleaner = item('All-purpose Cleaner (various)', ['All-purpose cleaner - Carress tuttofare', "MULTIPURPOSE La Casa Caddy's Ammoniaca Marsiglia"])
    expect(searchRank(wine, 'wine chardonnay')).toBe(3)
    expect(searchRank(cleaner, 'cleaner marsiglia')).toBe(3)
    expect(searchRank(wine, 'cleaner marsiglia')).toBe(-1)
    expect(searchRank(cleaner, 'wine chardonnay')).toBe(-1)
  })

  it('"truffle sauce" in HOME finds exactly the four sauces, not the other truffle items', () => {
    const items = [
      item('Spicy truffle sauce'),
      item('White truffle sauce'),
      item('Truffle Cream Sauce'),
      item('Ricotta Truffle Pepper Sauce - Salsa ricotta tartufo e pepe'),
      item('Camembert Truffle Cream - Crema camembert al tartufo', [], { category_id: 'sauces' }),
      item('Truffle Oil Spray', [], { subcategory_id: 'sauces' }),
      item('Truffle Risotto'),
      item('Truffle Tagliolini pasta'),
    ]
    const found = items
      .map((i) => ({ i, rank: searchRank(i, 'truffle sauce') }))
      .filter((r) => r.rank >= 0)
      .sort((a, b) => a.rank - b.rank)
      .map((r) => r.i.name)
    expect(found).toEqual(['Spicy truffle sauce', 'White truffle sauce', 'Truffle Cream Sauce', 'Ricotta Truffle Pepper Sauce - Salsa ricotta tartufo e pepe'])
  })
})

describe('nameSearchRank', () => {
  it('nothing typed is no match (the callers show everything without calling it)', () => {
    expect(nameSearchRank('Milk', [], '')).toBe(-1)
    expect(nameSearchRank('Milk', [], '   ')).toBe(-1)
  })
})
