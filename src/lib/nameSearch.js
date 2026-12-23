// The one way every item-name search reads what was typed (K295, K281):
// capitals and accents don't count ("cafe" finds "Café"), the typing is
// split into words, and EVERY word must be somewhere in the names of the item
// taken together (its own name and all its other names), in any order, a part
// of a word being enough; the words may come from different names, but one
// word never runs across two of them. Only names are searched: never a
// category, a note or a lot.

// Unicode NFD, combining marks off, lower case.
export const fold = (text) =>
  String(text ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()

// The folded words of a typing; [] for nothing (or only spaces) typed.
export const searchWords = (query) => fold(query).split(/\s+/).filter(Boolean)

// Whether one text holds every word.
export const textHasWords = (text, words) => {
  if (!words.length) return false
  const folded = fold(text)
  return words.every((word) => folded.includes(word))
}

// How well an item's names match the typing: 0 = the name is exactly what
// was typed, 1 = it starts with it, 2 = it holds it as one piece of text,
// 3 = found through another name or through words scattered in a name,
// -1 = no match. A rank only orders the results; whether there is a match
// is decided by the words. `name`: the item's own name; `others`: its
// other names (texts).
export function nameSearchRank(name, others, query) {
  const words = searchWords(query)
  if (!words.length) return -1
  const typed = words.join(' ')
  const own = fold(name).trim().replace(/\s+/g, ' ')
  if (own === typed) return 0
  if (own.startsWith(typed)) return 1
  if (own.includes(typed)) return 2
  return textHasWords([name, ...others].join(' | '), words) ? 3 : -1
}
