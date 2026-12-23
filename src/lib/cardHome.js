import { isDurable } from './inventory'
import { pantryItemFor } from './purchase'

// A SHOP card and its HOME item (plan 9R, K305, K306).

// The HOME item of a card, found as "Confirm purchase" finds it (its link,
// its name, or another name of the item), or null. A group row from an older
// version of the app counts as none (K138): nothing of it is changed from a
// card.
export function homeItemOf(card, pantryItems) {
  const found = pantryItemFor(card, pantryItems)
  return found && !found.is_group ? found : null
}

// The ONE place that says which category a card has: its HOME item's, on
// every screen and for the purchase, whatever an older card still holds.
// Two exceptions: a card in the Durables tree stays an expense only, with its
// own category; and a HOME item without a category (or, in old data, a
// durable one) says nothing.
export function withHomeCategory(card, home) {
  if (!home?.category_id || home.is_group || isDurable(card) || isDurable(home)) return card
  const subcategory = home.subcategory_id ?? null
  if (card.category_id === home.category_id && (card.subcategory_id ?? null) === subcategory) return card
  return { ...card, category_id: home.category_id, subcategory_id: subcategory }
}

// The open cards of a HOME item (never a Durables one, except `alsoId`).
export const cardsOfHome = (cards, home, pantryItems, alsoId = null) =>
  cards.filter((g) => !g.completed && (g.id === alsoId || !isDurable(g)) && homeItemOf(g, pantryItems)?.id === home.id)
