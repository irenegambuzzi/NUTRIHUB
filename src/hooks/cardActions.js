import { supabase } from '../lib/supabaseClient'
import { attempt, followUp, inSteps, must } from '../lib/db'
import { confirmDialog, showToast } from '../lib/feedback'
import { budgetMapStore, expenseCategoryStore, groceryStore, inventoryCategoryStore, pantryStore } from '../lib/stores'
import { isDurable, normalizeItem, toBuyEntriesOf, updateRows } from '../lib/inventory'
import { budgetCategoryFor } from '../lib/budgetMap'
import { isDurableBudget } from '../lib/durable'
import { categoryPath } from '../lib/categoryNames'
import { cardsOfHome, homeItemOf } from '../lib/cardHome'
import { exactKey } from '../lib/similarItems'
import { otherNames } from '../lib/itemNames'
import { confirmDraft } from '../lib/draftSync'

// Changing a SHOP card where it is — on the list or in "Confirm purchase" —
// without a trip through HOME (plan 9R): its category (K305) and its 1× label
// (K306). A card with a HOME item changes the item, and each change has one
// toast with an Undo that puts every single thing back.

const pantryRows = () => pantryStore.getSnapshot().rows
const goneText = (item) => `"${item.name}" is no longer in HOME.`
const sameCategory = (row, pick) => (row.category_id ?? null) === pick.category_id && (row.subcategory_id ?? null) === pick.subcategory_id
const categoryOf = (row) => ({ category_id: row.category_id ?? null, subcategory_id: row.subcategory_id ?? null })
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

// "Food › Fruit", as the categories are called now.
function pathOf(pick) {
  const { rows } = inventoryCategoryStore.getSnapshot()
  const category = rows.find((c) => c.id === (pick.subcategory_id || pick.category_id))
  return category ? categoryPath(rows, category) : ''
}

// Whether something of this category is never HOME stock: it is in the
// Durables tree, or its budget category is a durable one.
export function isDurablePick(pick) {
  if (isDurable(pick)) return true
  const { rows: expenseCategories } = expenseCategoryStore.getSnapshot()
  try {
    const budget = budgetCategoryFor(pick, { mapRows: budgetMapStore.getSnapshot().rows, expenseCategories, inventoryCategories: inventoryCategoryStore.getSnapshot().rows })
    return isDurableBudget(budget, expenseCategories)
  } catch {
    return false
  }
}

// Why something with this HOME item can't get this category ('' when it
// can): whatever its stock is, an item of HOME is never a durable.
export function categoryRefusal(home, { categoryId, subcategoryId = null }) {
  const pick = { category_id: categoryId, subcategory_id: subcategoryId || null }
  if (!home || !isDurablePick(pick)) return ''
  const path = pathOf(pick)
  return `"${home.name}" is in HOME, so it can't go to ${path ? `"${path}"` : 'a durable category'}: durable items are never HOME stock. Nothing was changed.`
}

const readCards = async (ids) => (ids.length ? must(await supabase.from('grocery_items').select('*').in('id', ids)) : [])

// One category for these cards, only while they aren't bought.
async function writeCards(ids, pick) {
  if (!ids.length) return
  groceryStore.upsertLocal(must(await supabase.from('grocery_items').update(pick).in('id', ids).eq('completed', false).select()))
}

async function writeHome(home, fields) {
  const [row] = must(await updateRows('pantry_items', home.id, fields))
  if (!row) throw new Error(goneText(home))
  pantryStore.upsertLocal([normalizeItem(row)])
}

// Another category for a card (K305). With a HOME item it is saved on the
// item and on every open SHOP card of it; without one on the card, and its
// new HOME item takes it at Confirm. Purchases and expenses made before never
// change. `remember(names)`: keeps the pick for these names and returns how
// to take each one back (useCategorySuggestions). → { error }
export async function changeCardCategory(card, { categoryId, subcategoryId = null }, { remember = null } = {}) {
  const pick = { category_id: categoryId, subcategory_id: subcategoryId || null }
  const home = homeItemOf(card, pantryRows())
  // A card in Durables already is an expense only: another durable category
  // is its own, and never its HOME item's.
  const own = !home || (isDurable(card) && isDurable(pick))
  const refusal = own ? '' : categoryRefusal(home, { categoryId, subcategoryId })
  if (refusal) {
    showToast({ message: refusal, tone: 'error' })
    return { error: { message: refusal, refused: true } }
  }

  const result = await attempt(
    async () => {
      const open = must(await supabase.from('grocery_items').select('*').eq('completed', false))
      const cards = (own ? open.filter((g) => g.id === card.id) : cardsOfHome(open, home, pantryRows(), card.id)).filter((g) => !sameCategory(g, pick))
      let item = null
      if (!own) {
        item = must(await supabase.from('pantry_items').select('*').eq('id', home.id).maybeSingle())
        if (!item) throw new Error(goneText(home))
      }
      const changesHome = item !== null && !sameCategory(item, pick)
      if (!changesHome && !cards.length) return null
      await inSteps(async (onFail) => {
        if (changesHome) {
          await writeHome(item, pick)
          onFail(() => writeHome(item, categoryOf(item)))
        }
        await writeCards(cards.map((g) => g.id), pick)
      })
      return { item: changesHome ? item : null, cards }
    },
    { onFail: refreshBoth }
  )
  if (result.error || !result.data) return { error: result.error }
  const { item, cards } = result.data
  const names = [card.name, ...(own || exactKey(home.name) === exactKey(card.name) ? [] : [home.name])]
  const remembered = remember ? remember(names) : null
  const path = pathOf(pick)
  showToast({
    message: `“${card.name}” is now in ${path || 'the new category'}${own ? '' : exactKey(home.name) === exactKey(card.name) ? ', in HOME too' : `, like “${home.name}” in HOME`}`,
    action: { label: 'Undo', onClick: () => undoCategory({ item, cards, pick, remembered }) },
  })
  return { error: null }
}

// Everything back as it was, each card its own old category; what got yet
// another category meanwhile, or was bought, stays.
function undoCategory({ item, cards, pick, remembered }) {
  return attempt(
    async () => {
      if (item) {
        const now = must(await supabase.from('pantry_items').select('*').eq('id', item.id).maybeSingle())
        if (now && sameCategory(now, pick)) await writeHome(item, categoryOf(item))
      }
      const still = new Set((await readCards(cards.map((g) => g.id))).filter((g) => !g.completed && sameCategory(g, pick)).map((g) => g.id))
      const groups = new Map()
      for (const g of cards.filter((g) => still.has(g.id))) {
        const old = categoryOf(g)
        const key = JSON.stringify(old)
        groups.set(key, { old, ids: [...(groups.get(key)?.ids ?? []), g.id] })
      }
      for (const { old, ids } of groups.values()) await writeCards(ids, old)
      for (const forget of (await remembered) ?? []) await forget()
    },
    { onFail: refreshBoth }
  )
}

const refreshBoth = async () => {
  await pantryStore.refresh()
  await groceryStore.refresh()
}

// ── 1× ──

const ASK_TEXT = (names) => `It applies to all its names: ${names.join(', ')}.`

// The 1× label on or off a card (K306). Without a HOME item it is the card's
// own. With one it is the item's, saved by `updateItem` (usePantryItems):
// its cards still "to buy" leave the SHOP list, this one too; a card in the
// cart or ordered online never does. An item with other names, or a card with
// more name lines, asks first. `lineNames`: the names typed on the lines of
// this card on "Confirm purchase"; null = read them from its draft.
export async function changeCardOneTime(card, on, { lineNames = null, updateItem }) {
  const home = homeItemOf(card, pantryRows())
  const read = await attempt(
    async () => {
      const typed = lineNames ?? (await confirmDraft.namesOfCard(card.id))
      const before = home ? await toBuyOf(home, card) : []
      return { typed, before }
    },
    { retry: false }
  )
  if (read.error) return { error: read.error }
  const { typed, before } = read.data
  const title = home?.name ?? card.name
  const names = unique([title, ...(home ? otherNames(home).map((element) => element.name) : []), ...typed])
  if (names.length > 1) {
    const ok = await confirmDialog({
      title: on ? `Make "${title}" a one-time purchase (1×)?` : `Take the 1× label off "${title}"?`,
      message: [ASK_TEXT(names), ...(on && home ? ['Its cards still "to buy" leave the SHOP list; what is in the cart or ordered online stays.'] : [])],
      confirmLabel: on ? 'Make it 1×' : 'Take 1× off',
    })
    if (!ok) return { error: null, cancelled: true }
  }
  return home ? changeHome(home, on, before, updateItem) : changeCard(card, on)
}

const unique = (names) => {
  const seen = new Set()
  return names
    .map((name) => String(name ?? '').trim())
    .filter((name) => {
      const key = exactKey(name)
      if (!key || seen.has(key)) return false
      seen.add(key)
      return true
    })
}

// The item's cards still "to buy": also one without a link that has another
// name of the item, as "Confirm purchase" would find it.
async function toBuyOf(home, card) {
  const listed = await toBuyEntriesOf(home)
  if (card.in_cart || listed.some((g) => g.id === card.id)) return listed
  return [...listed, ...(await readCards([card.id])).filter((g) => !g.completed && !g.in_cart)]
}

const labelText = (name, on) => (on ? `“${name}” is a one-time purchase (1×) now` : `“${name}” is not a one-time purchase any more`)

async function changeCard(card, on) {
  const write = async (oneTime) => {
    const rows = must(await supabase.from('grocery_items').update({ one_time: oneTime }).eq('id', card.id).eq('completed', false).select())
    if (rows.length) groceryStore.upsertLocal(rows)
    else await groceryStore.refresh()
  }
  const { error } = await attempt(() => write(on), { onFail: groceryStore.refresh })
  if (error) return { error }
  showToast({ message: labelText(card.name, on), action: { label: 'Undo', onClick: () => attempt(() => write(!on), { onFail: groceryStore.refresh }) } })
  return { error: null }
}

async function changeHome(home, on, before, updateItem) {
  // `takeOff`: these cards leave the list without a toast of their own.
  const { data, error, removed = [] } = await updateItem(home, { one_time: on }, { takeOff: on ? before : [] })
  if (error) return { error }
  // Not 1× any more: a card the list added for it goes again with Undo.
  let added = []
  if (!on) {
    await followUp('the shopping list', async () => {
      added = (await toBuyEntriesOf(data)).filter((g) => g.auto_generated && !before.some((b) => b.id === g.id))
      if (added.length) groceryStore.upsertLocal(added)
    })
  }
  const undo = () =>
    attempt(
      async () => {
        await writeHome(home, { one_time: !on })
        if (removed.length) {
          must(await supabase.from('grocery_items').upsert(removed))
          groceryStore.upsertLocal(removed)
        }
        if (added.length) {
          const gone = must(await supabase.from('grocery_items').delete().in('id', added.map((g) => g.id)).not('in_cart', 'is', true).eq('completed', false).select())
          groceryStore.removeLocal(gone.map((g) => g.id))
        }
      },
      { onFail: refreshBoth }
    )
  showToast({
    message: `${labelText(home.name, on)}${removed.length ? ` — ${count(removed.length, 'card')} taken off the SHOP list` : ''}`,
    action: { label: 'Undo', onClick: undo },
  })
  return { error: null }
}
