import { searchWords, textHasWords } from './nameSearch'

// Searching the grocery list (SHOP): over the item's name and its other
// names only (K295: never its category), both the items still to buy and
// those in the cart. The rules of the words are in lib/nameSearch.js.
//
// An entry of an item is also found by the item's other names
// (`otherNames`, plan 9N).
export function matchesGrocerySearch(item, query, otherNames = []) {
  if (!query) return true
  const words = searchWords(query)
  return textHasWords([item.name, ...otherNames].join(' | '), words)
}

export const matchingNames = (names, query) => {
  const words = searchWords(query)
  return words.length ? names.filter((n) => textHasWords(n, words)) : []
}

// "In it: Corn Snack" when an entry was found through another name of its
// item.
export function namesHint(item, query, otherNames) {
  if (!query || textHasWords(item.name, searchWords(query))) return null
  const hit = matchingNames(otherNames, query)
  return hit.length ? `In it: ${hit.join(', ')}` : null
}

// The search in "Confirm purchase" (plan 9P, K201): capitals and accents
// don't count ("cafe" finds "Café"), a part of a word is enough, every word
// typed must be in one text. `texts` are only the texts shown on that card.
export function cardMatchesSearch(texts, query) {
  const words = searchWords(query)
  return !words.length || texts.some((text) => textHasWords(text, words))
}

export const GROCERY_LIST_LABELS = { toBuy: 'To buy', inCart: 'In the cart' }

export const listOf = (item) => (item.in_cart ? 'inCart' : 'toBuy')
