import { normalizeUnit } from './units'
import { hasPackField } from './packSize'
import { isPackageUnit } from './newItemUnit'
import { moneyText } from './decimal'
import { applyDiscount, couponTotal, lineDiscount, round2 } from './discounts'
import { lineTotal } from './pricing'

// The draft of SHOP "Confirm purchase" (plan 9Q, K304 B): everything typed
// on that screen that isn't kept anywhere else, as one row per field in
// household_settings, so it survives closing the screen and shows on every
// device. Quantity, unit, price and payer of a card stay on the card
// (grocery_items) and are never kept here too. Pure, so every rule can be
// tested; lib/draftSync.js reads and writes it.
//
//   confirm_draft:p:date|shop|coupon         the purchase
//   confirm_draft:p:account                  what paid it (plan 9U, the state of lib/accountChoice.js)
//   confirm_draft:p:photo:<photo>            one attached receipt photo
//   confirm_draft:c:<card>:<field>           one SHOP card
//   confirm_draft:c:<card>:n:<line>:<field>  one more name line of a card
//   confirm_draft:c:<card>:gone:<line>       that line was removed
//
// A row's value is { v, w }: what was typed, and which write it was (to know
// this device's own echo). `v` null = nothing typed.

export const DRAFT_PREFIX = 'confirm_draft:'
export const TRIP_PREFIX = `${DRAFT_PREFIX}p:`
export const isDraftKey = (key) => String(key ?? '').startsWith(DRAFT_PREFIX)
export const tripKey = (field) => `${TRIP_PREFIX}${field}`
export const photoKey = (photoId) => `${TRIP_PREFIX}photo:${photoId}`
export const cardPrefix = (cardId) => `${DRAFT_PREFIX}c:${cardId}:`
export const cardKey = (cardId, field) => `${cardPrefix(cardId)}${field}`
export const linePrefix = (cardId, line) => `${cardPrefix(cardId)}n:${line}:`
export const lineKey = (cardId, line, field) => `${linePrefix(cardId, line)}${field}`
export const goneKey = (cardId, line) => `${cardPrefix(cardId)}gone:${line}`

// "Starts with" for the database: "_" and "%" are plain letters here.
export const likePrefix = (prefix) => `${prefix.replace(/[\\%_]/g, (c) => `\\${c}`)}%`

// The card a key belongs to, or null for a key of the purchase.
export const cardIdOfKey = (key) => (key.startsWith(`${DRAFT_PREFIX}c:`) ? key.slice(DRAFT_PREFIX.length + 2).split(':')[0] : null)

const EMPTY_CARD = { lines: [] }
export const emptyDraft = () => ({ trip: { photoIds: [] }, cards: new Map() })

// The draft as the screen uses it, from its fields (key → what was typed).
//   trip   { date: { iso, text }, shop, coupon: { kind, text }, account, photoIds }
//   cards  card id → { later, name, discount, discard, expiryDate: { iso,
//          text }, pack, newUnit, typed, fill, quantityText, totalText,
//          lines: [draft of lib/purchase.js laterNameLine, with `discount`
//          and `pack`] }
// A name line exists only through its own `line` row and while it isn't
// marked as removed, so a late write of one of its fields never brings a
// removed line back.
export function readDraft(entries) {
  const draft = emptyDraft()
  const lines = new Map()
  const photos = []
  for (const [key, v] of entries) {
    if (v === null || v === undefined || !isDraftKey(key)) continue
    const [scope, id, field, line, part] = key.slice(DRAFT_PREFIX.length).split(':')
    if (scope === 'p') {
      if (id === 'photo') photos.push([field, v])
      else draft.trip[id] = v
      continue
    }
    if (scope !== 'c') continue
    if (!draft.cards.has(id)) draft.cards.set(id, { lines: [] })
    if (field === 'n' || field === 'gone') {
      const at = `${id}:${line}`
      lines.set(at, { ...lines.get(at), id, key: line, [field === 'gone' ? 'gone' : part]: v })
    } else draft.cards.get(id)[field] = v
  }
  draft.trip.photoIds = photos.sort((a, b) => Number(a[1]) - Number(b[1]) || a[0].localeCompare(b[0])).map(([id]) => id)
  for (const l of lines.values()) {
    if (l.gone || !l.line) continue
    draft.cards.get(l.id).lines.push({
      key: l.key,
      pos: Number(l.line.pos) || 0,
      name: l.name ?? '',
      quantityText: l.quantity ?? '1',
      unit: l.unit?.unit ?? l.line.unit,
      unitTouched: Boolean(l.unit?.touched),
      totalText: l.total?.text ?? '',
      priceEdited: Boolean(l.total?.edited),
      autoFilled: Boolean(l.total?.auto),
      autoPer: l.total?.per ?? null,
      discount: l.discount ?? null,
      pack: l.pack ?? null,
    })
  }
  for (const card of draft.cards.values()) card.lines.sort((a, b) => a.pos - b.pos || a.key.localeCompare(b.key))
  return draft
}

export const draftCard = (draft, cardId) => draft.cards.get(cardId) ?? EMPTY_CARD

// The fields of a name line a change touches, as [field, value] to save:
// what belongs together (a total and how it was filled in) is one field.
export function lineFields(line, patch) {
  const next = { ...line, ...patch }
  const has = (...names) => names.some((n) => n in patch)
  return [
    ...(has('name') ? [['name', next.name]] : []),
    ...(has('quantityText') ? [['quantity', next.quantityText]] : []),
    ...(has('unit', 'unitTouched') ? [['unit', { unit: next.unit, touched: Boolean(next.unitTouched) }]] : []),
    ...(has('totalText', 'priceEdited', 'autoFilled', 'autoPer') ? [['total', { text: next.totalText, edited: Boolean(next.priceEdited), auto: Boolean(next.autoFilled), per: next.autoPer ?? null }]] : []),
    ...(has('discount') ? [['discount', next.discount]] : []),
    ...(has('pack') ? [['pack', next.pack]] : []),
  ]
}

const time = (at) => {
  const t = Date.parse(at)
  return Number.isFinite(t) ? t : 0
}

// The newest moment a card of this cart went into it (ms, 0 for none). What
// is typed for the whole purchase is never dated before it, so a device
// whose clock is behind can't make a fresh draft look old.
export const newestInCart = (cart) => cart.reduce((max, g) => Math.max(max, time(g.cart_added_at)), 0)

// What is left over from an earlier purchase, as [{ prefix, upTo }] (`upTo`:
// the newest row seen, so anything written meanwhile stays). `rows`: the
// draft as read from the database; `cart`: the cards in the cart there;
// `others`: the other cards of the draft found there (id, completed).
// - a card that was bought or deleted; one only out of the cart keeps it;
// - the purchase's own fields, when every card in the cart went in after
//   they were last changed (e.g. bought with an older app version).
export function staleDraft({ rows, cart, others }) {
  const inCart = new Set(cart.map((g) => g.id))
  const waiting = new Set(others.filter((g) => !g.completed).map((g) => g.id))
  const newest = new Map()
  for (const row of rows) {
    const cardId = cardIdOfKey(row.key)
    const prefix = cardId === null ? TRIP_PREFIX : cardPrefix(cardId)
    const seen = newest.get(prefix)
    if (!seen || time(row.updated_at) > time(seen.upTo)) newest.set(prefix, { prefix, cardId, upTo: row.updated_at })
  }
  return [...newest.values()]
    .filter(({ cardId, upTo }) => (cardId === null ? cart.length > 0 && cart.every((g) => time(g.cart_added_at) > time(upTo)) : !inCart.has(cardId) && !waiting.has(cardId)))
    .map(({ prefix, upTo }) => ({ prefix, upTo }))
}

// ── Reopen / Undo of a SHOP purchase ──

const text = (n) => String(Number(n))
const sameWord = (a, b) => String(a ?? '').trim() === String(b ?? '').trim()

// The card a purchase line was bought from; a card deleted since comes back
// with the id of the copy the line keeps.
export const cardIdOfLine = (line) => line.grocery_item_id ?? line.grocery_snapshot?.id ?? null

// The cards of a purchase in receipt order: [{ cardId, lines }].
export function cardsOfPurchase(lines) {
  const cards = new Map()
  for (const line of [...lines].sort((a, b) => (a.position ?? 0) - (b.position ?? 0))) {
    const id = cardIdOfLine(line)
    if (id) cards.set(id, [...(cards.get(id) ?? []), line])
  }
  return [...cards].map(([cardId, own]) => ({ cardId, lines: own }))
}

// How many home units were in one package of a line, as text, or null when
// it can't be told for certain. An empty text never comes from here.
function perPackage(line) {
  const quantity = Number(line.quantity)
  const added = Number(line.stock_added)
  if (!(quantity > 0) || !(added > 0)) return null
  const per = Math.round((added / quantity) * 100) / 100
  return Math.abs(per * quantity - added) < 1e-9 ? text(per) : null
}

// The coupon to type again: { kind, text } or null. One in % that no longer
// gives what this purchase took off (a line's price was corrected after it
// was saved, plan 9S K266: the parts of the coupon stay) comes back in €, so
// the total is the same to the cent.
function couponToType(trip, lines) {
  if (!(Number(trip?.coupon_value) > 0) || !trip.coupon_kind) return null
  const coupon = { kind: trip.coupon_kind, value: Number(trip.coupon_value) }
  const taken = round2(Number(trip.coupon_total) || 0)
  if (coupon.kind === 'percent' && taken > 0 && lines.every((l) => l.list_total != null)) {
    const costs = lines.map((l) => applyDiscount(Number(l.list_total), lineDiscount(l)))
    if (couponTotal(costs, coupon) !== taken) return { kind: 'amount', text: moneyText(taken) }
  }
  return { kind: coupon.kind, text: text(coupon.value) }
}

// What the draft is filled with after a Reopen: { trip, cards, prices }.
//   trip    [[field, value]] — date, shop, coupon, account, photo:<id>
//   cards   [{ cardId, fields: [[key, value]] }], in receipt order
//   prices  [{ cardId, patch }] — a card whose own quantity and price no
//           longer give the normal price of its line on the receipt
// `lines`: the purchase's lines read before the Reopen, `trip` / `photoIds`
// its own row and photos; `cards` / `pantry`: the SHOP cards and HOME items
// as they are after it; `newId`: makes the id of a name line. What an old
// purchase didn't record stays empty, never guessed. Expired stock is asked
// again.
// `account`: what paid it when that wasn't just the main account (plan 9U).
export function draftOfPurchase({ trip, lines, photoIds = [], cards, pantry, newId, account = null }) {
  const cardById = new Map(cards.map((g) => [g.id, g]))
  const itemById = new Map(pantry.map((p) => [p.id, p]))
  const prices = []
  const filled = cardsOfPurchase(lines).map(({ cardId, lines: own }) => {
    const card = cardById.get(cardId)
    const [first, ...later] = own
    const fields = []
    const put = (key, value) => value !== null && fields.push([key, value])
    if (!card) return { cardId, fields }
    // Its HOME item now; none: the card makes a new one again, counted at
    // home as this purchase counted it.
    const item = itemById.get(first.pantry_item_id) ?? itemById.get(card.pantry_item_id) ?? null
    const homeUnit = item ? item.unit : first.stock_unit ?? null
    const packOf = (line) => {
      if (!homeUnit || !line.unit || line.stock_unit !== homeUnit || !hasPackField({ unit: homeUnit }, line.unit)) return null
      const per = perPackage(line)
      return per === null ? null : { text: per, unit: normalizeUnit(line.unit) }
    }
    const discountOf = (line) => {
      const d = lineDiscount(line)
      return d && { kind: d.kind, text: text(d.value) }
    }

    if (first.name && !sameWord(first.name, card.name)) {
      put(cardKey(cardId, 'name'), first.name)
      // Its price is the receipt's: another name's last price never goes over it.
      if (first.list_total != null) put(cardKey(cardId, 'typed'), true)
    }
    put(cardKey(cardId, 'discount'), discountOf(first))
    if (item) put(cardKey(cardId, 'pack'), packOf(first))
    else if (first.stock_unit && isPackageUnit(first.unit)) {
      const unit = normalizeUnit(first.unit)
      const per = first.stock_unit === unit ? '' : perPackage(first)
      if (per !== null) put(cardKey(cardId, 'newUnit'), { unit, stockUnit: first.stock_unit, text: per })
    }
    if (first.list_total != null) {
      const list = Number(first.list_total)
      const quantity = Number(first.quantity) || Number(card.quantity) || 1
      const unit = first.unit || card.unit
      const same = Number(card.quantity) === quantity && normalizeUnit(card.unit) === normalizeUnit(unit) && lineTotal(card, item ?? undefined) === list
      if (!same) prices.push({ cardId, patch: { quantity, unit, price: list, price_qty: quantity, price_unit: unit } })
    }

    later.forEach((line, i) => {
      const id = newId()
      const at = (field) => lineKey(cardId, id, field)
      put(at('line'), { pos: i + 1, unit: line.unit || card.unit })
      put(at('name'), line.name ?? '')
      if (Number(line.quantity) > 0) put(at('quantity'), text(line.quantity))
      put(at('total'), { text: line.list_total == null ? '' : moneyText(line.list_total), edited: true, auto: false, per: null })
      put(at('unit'), { unit: line.unit || card.unit, touched: true })
      put(at('discount'), discountOf(line))
      put(at('pack'), packOf(line))
    })
    return { cardId, fields }
  })
  const coupon = couponToType(trip, lines)
  return {
    trip: [
      ...(trip?.trip_date ? [['date', { iso: trip.trip_date }]] : []),
      ...(trip?.shop_id ? [['shop', trip.shop_id]] : []),
      ...(coupon ? [['coupon', coupon]] : []),
      ...(account ? [['account', account]] : []),
      ...photoIds.map((id, i) => [`photo:${id}`, i + 1]),
    ],
    cards: filled,
    prices,
  }
}

const TRIP_WORDS = { date: 'date', shop: 'store', coupon: 'coupon', account: 'account' }
const listed = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`)

// Already typed for the cart, so not replaced by the reopened purchase.
export const keptText = (fields) => {
  const words = fields.map((f) => TRIP_WORDS[f]).filter(Boolean)
  return `The ${listed(words)} already typed for this cart ${words.length === 1 ? 'was' : 'were'} kept — check ${words.length === 1 ? 'it' : 'them'} before you confirm.`
}

// The details couldn't be filled in: what this purchase had, to type again.
export function retypeText({ trip, lines, photoIds = [], account = null }) {
  const more = cardsOfPurchase(lines).flatMap(({ lines: own }) => own.slice(1)).map((l) => l.name).filter(Boolean)
  const parts = [
    trip?.trip_date ? 'the shopping day' : '',
    trip?.shop_id ? 'the store' : '',
    Number(trip?.coupon_value) > 0 ? 'the coupon' : '',
    account ? 'the account it was paid from' : '',
    photoIds.length ? 'the receipt photo' : '',
    lines.some(lineDiscount) ? 'the discounts' : '',
    more.length ? `the lines added with "Add another name" (${more.join(', ')})` : '',
  ].filter(Boolean)
  return `The items are back in the cart, but what was typed for this purchase couldn't be filled in again. ${parts.length ? `Type again: ${listed(parts)}.` : 'Check each item before you confirm.'}`
}
