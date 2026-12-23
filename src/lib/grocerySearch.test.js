import { describe, expect, it } from 'vitest'
import { cardMatchesSearch, namesHint } from './grocerySearch'

// Plan 9S: the words typed may be in different names of one card (this
// replaces "every word in one text" of K201). Every name is made up.
describe('"Confirm purchase": title, small name and typed names read together', () => {
  const card = ['Wine (various)', 'Chardonnay Test Hill', null].filter(Boolean)
  it('words in different names find the card, in any order; accents and capitals ignored', () => {
    expect(cardMatchesSearch(card, 'wine chardonnay')).toBe(true)
    expect(cardMatchesSearch(card, 'HILL  wíne')).toBe(true)
  })
  it('a word that is nowhere: not found', () => {
    expect(cardMatchesSearch(card, 'wine merlot')).toBe(false)
    expect(cardMatchesSearch([], 'wine')).toBe(false)
  })
  it('one word never runs across two names', () => {
    expect(cardMatchesSearch(['Rice', 'Cream'], 'ricecream')).toBe(false)
    expect(cardMatchesSearch(['Rice', 'Cream'], 'cecr')).toBe(false)
  })
  it('nothing typed: every card', () => {
    expect(cardMatchesSearch(card, '  ')).toBe(true)
  })
})

describe('"In it: …"', () => {
  const names = ['Chardonnay Test Hill', 'Merlot Test Hill', 'Rosso Casa']
  it('the name that holds every word, as before', () => {
    expect(namesHint({ name: 'Wine (various)' }, 'merlot hill', names)).toBe('In it: Merlot Test Hill')
  })
  it('none holds them all: the names with a word the item\'s own name lacks', () => {
    expect(namesHint({ name: 'Wine (various)' }, 'wine chardonnay', names)).toBe('In it: Chardonnay Test Hill')
    expect(namesHint({ name: 'Wine (various)' }, 'wine hill', names)).toBe('In it: Chardonnay Test Hill, Merlot Test Hill')
  })
  it('nothing when the item\'s own name has every word, or nothing is typed', () => {
    expect(namesHint({ name: 'Wine (various)' }, 'wine var', names)).toBeNull()
    expect(namesHint({ name: 'Wine (various)' }, '', names)).toBeNull()
  })
})
