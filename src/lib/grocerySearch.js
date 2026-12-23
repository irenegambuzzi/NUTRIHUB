import { fold, searchWords, textHasWords } from './nameSearch'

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
// item. When no single name holds every word typed, the other names that
// hold a word the entry's own name doesn't have (plan 9S).
export function namesHint(item, query, otherNames) {
  const words = searchWords(query)
  if (!words.length || textHasWords(item.name, words)) return null
  const whole = matchingNames(otherNames, query)
  const missing = words.filter((word) => !fold(item.name).includes(word))
  const hit = whole.length ? whole : otherNames.filter((n) => missing.some((word) => fold(n).includes(word)))
  return hit.length ? `In it: ${hit.join(', ')}` : null
}

// The search in "Confirm purchase" (plan 9P K201, changed by 9S): capitals
// and accents don't count ("cafe" finds "Café"), a part of a word is enough,
// and every word typed must be in one of the texts, not all in the same one
// ("wine chardonnay" finds "Wine (various)" with "Chardonnay …" under it). A
// word never runs across two texts. `texts` are only those shown on that card.
export function cardMatchesSearch(texts, query) {
  const folded = texts.map(fold)
  return searchWords(query).every((word) => folded.some((text) => text.includes(word)))
}

export const GROCERY_LIST_LABELS = { toBuy: 'To buy', inCart: 'In the cart' }

export const listOf = (item) => (item.in_cart ? 'inCart' : 'toBuy')
