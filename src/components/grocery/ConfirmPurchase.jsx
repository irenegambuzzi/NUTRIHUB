import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Check, CheckCircle2, Plus, Trash2, X } from 'lucide-react'
import { DateField } from '../ui/DateField'
import { Label, Select } from '../ui/Field'
import { DecimalHint, DecimalInput } from '../ui/DecimalInput'
import { DiscountField, LineDiscountNotes, PurchaseDiscountBox } from '../ui/DiscountField'
import { PackSizeField } from '../ui/PackSizeField'
import { StockUnitQuestion } from '../ui/StockUnitQuestion'
import { SharedPartsFields } from '../ui/SharedPartsFields'
import { CategoryIcon } from '../ui/CategoryIcon'
import { NoCategoryLabel } from '../ui/NoCategoryLabel'
import { CategoryButton, FixCategory } from './FixCategory'
import { OneTimeButton } from './OneTimeButton'
import { CartNumber } from './CartNumber'
import { OneTimeBadge } from '../ui/OneTimeBadge'
import { PayerPicker, UnitOptions } from './shared'
import { PhotoPicker, PhotoThumb } from './ReceiptPhoto'
import { NameField, NameLine } from './NameLines'
import { ShopPicker } from '../expenses/ShopPicker'
import { SearchBox } from '../ui/SearchBox'
import { cardMatchesSearch } from '../../lib/grocerySearch'
import { cn } from '../../lib/cn'
import { ACCOUNT_OPTIONS, chosenPayer } from '../../lib/payers'
import { confirmDialog, showToast } from '../../lib/feedback'
import { isOffline } from '../../lib/connection'
import { cardKey, draftCard, goneKey, lineFields, lineKey, linePrefix, newestInCart, photoKey, tripKey } from '../../lib/confirmDraft'
import { decimalProblem, parseDecimal } from '../../lib/decimal'
import { formatUnitPrice, money } from '../../lib/pricing'
import { cardChanges, cardStock, editPatch, editedItem, expiryOncePerItem, laterNameLine, namePriceTotal, newNameOnce, purchaseLine, purchasePricing, twiceProblems } from '../../lib/purchase'
import { cardTitle, nameChips, otherNames } from '../../lib/itemNames'
import { exactKey } from '../../lib/similarItems'
import { useLastPrice } from '../../hooks/useLastPrice'
import { durableLookalike, durableLookalikeText } from '../../lib/durable'
import { useLastBoughtNames } from '../../hooks/useLastBoughtNames'
import { entryIsOneTime } from '../../lib/oneTime'
import { findMismatches, suggestionChange } from '../../lib/receiptMatch'
import { localDateString, parseLocalDate } from '../../lib/week'
import { usePurchase } from '../../hooks/usePurchase'
import { useReceiptPhotos } from '../../hooks/useReceiptPhotos'
import { useConfirmDraft } from '../../hooks/useConfirmDraft'
import { useShops } from '../../hooks/useShops'
import { checkExpenseParts, refuseUnknownParts, useExpensePartsReady } from '../../hooks/useExpenseParts'
import { checkNewItemUnits, useNewItemUnitsReady } from '../../hooks/useNewItemUnits'
import { round2 } from '../../lib/discounts'
import { AccountField } from '../expenses/AccountField'
import { useAccountChoice } from '../../hooks/useAccountChoice'
import { MIXED, savedLines } from '../../lib/accountChoice'
import { toCents } from '../../lib/accounts'
import { SHARED, checkSplit, emptySplit, payerLabel, spreadParts } from '../../lib/sharedParts'

// The last step of shopping: everything in the cart with quantity, unit,
// price, line total and payer (all still editable), the shopping day, and
// an optional receipt photo. Questions about single items (pack size,
// expired stock) are answered here. Nothing is saved to the pantry,
// history or expenses until "Confirm purchase" — then all of it at once,
// with exactly the values on screen.
// Nothing typed is lost before that (plan 9Q): quantity, unit, price and
// payer are saved on the grocery entries, everything else in the draft of
// the purchase (`draft`, lib/draftSync.js confirmDraft: live on every
// device; without it only in memory, on this screen).
//
// One confirmation is one shopping trip, at one store (chosen once, for
// every item). With `splitTrips` (supabase/021) items can be left out of
// this trip: they stay in the cart, to confirm as another trip (e.g. the
// second store). An entry ordered online and on the way (`openOrderOf`)
// is never bought here: it says so, with "Cancel the order…"
// (`onCancelOrder`) or "Take out of the cart".
// Discounts (lib/discounts.js): the total typed on a line is its normal
// price (the grocery entry and HOME keep it as the last price); each line
// may have its own discount in % or €, and with two items or more the
// "Purchase discount" is spread over them. The expense is what was paid.
// `durableBudgetOf(item)`: the entry's budget category (from its HOME
// category's mapping) is a durable one — then, like a Durables entry, it
// is an expense only (plan 9F).
// Lines paid by Shared (plan 9K, with supabase/029): what each person
// paid of them is typed once ("What each one paid"), and spread over those
// lines by what each really pays (lib/sharedParts.js). Lines paid by one
// person are untouched. `partsReady`: whether 029 has run (found by itself
// when not given; null while it can't be told). Confirm with Shared lines
// while it isn't known asks first (`checkParts`, K18): 029 there → the box
// shows and nothing is saved yet; not there → confirmed as before; no
// answer → nothing is saved (the usual offline message).
// A line that makes a NEW HOME item in a package (plan 9L) asks "Count it
// at home in" once supabase/030 is known (`unitsReady`, found by itself
// when not given; null while it can't be told). Confirm with such a line
// while it isn't known asks first (`checkUnits`), the same way as the parts.
// A line that has a price but whose total can't be worked out from it
// (K9, "?") blocks Confirm until its total is typed; a line without any
// price doesn't.
// One item, many names (plan 9N, with supabase/032: `namesReady`, from
// useItemNamesReady; false shows and sends exactly what it always did): a
// card of a normal HOME item, or of a new one, has a name on its own line
// and "+ Add another name" for more lines of that item, each with its own
// name, quantity, price and discount (lib/purchase.js laterNameLine). Lines
// 2…N exist only in the draft (K52) and are paid like line 1 (K92).
// Expired stock is asked about once per item (K71). `homeCategories` ({
// parents, subsByParent }) lets a new name that looks durable be pointed out.
// Line 1 under another name takes that name's last price (K98) until its
// total is typed by hand; a new name is used once per
// purchase (K101).
// Search (plan 9P, K201–K203): "Search this purchase…" above the first card
// hides the cards whose shown texts (title, the small card name under it,
// the names typed on its lines) don't match. Which cards show is worked out
// only when the search text changes, never while typing in a card. Hidden
// cards stay mounted (half-typed numbers and their blocks keep working) and
// every count, total and what is sent still includes them.
// Confirm first checks the database cart (K214): cards in the cart there
// that this screen didn't show are put on it and named above the button,
// and nothing is confirmed until it is pressed again.
// Plan 9R: each card has its number in the cart (`moveInCart`, K310: another
// number moves it, and the screen goes along), its category (`updateCategory`,
// K305) and its 1× label (`setOneTime`, K306) can be changed here, and lines
// without a price are named above the button without locking it (K316).
// "From account" (plan 9U) is chosen here only, never on a card: the payer's
// main account, "Each payer's main account" when the cards have different
// payers, another one, or several with "+ Add payment". It is part of the
// draft like the store.
export function ConfirmPurchase({ cartItems, pantryItems, categoryName, totalOf, updatePricing, updatePayer, updateCategory = null, setOneTime = null, moveInCart = null, toggleCart, onClose, openOrderOf = () => null, onCancelOrder = () => {}, splitTrips = false, durableBudgetOf = () => false, partsReady, checkParts = checkExpenseParts, unitsReady, checkUnits = checkNewItemUnits, namesReady = false, homeCategories = null, draft: sharedDraft = null }) {
  const { confirmPurchase } = usePurchase()
  const partsFound = useExpensePartsReady()
  const unitsFound = useNewItemUnitsReady()
  const { photos, addPhoto, deletePhoto } = useReceiptPhotos()
  // One id per purchase: pressing Confirm again after a dropped connection
  // can't save it twice.
  const [tripId] = useState(() => crypto.randomUUID())
  const [today] = useState(localDateString)
  // What is typed (lib/confirmDraft.js readDraft), and the cards with what
  // couldn't be saved on them yet. `leaving`: what the screen still has to
  // save when it closes or the app goes to the background.
  const leaving = useRef(null)
  const { draft, typed, status, ready: draftReady, cardPatches } = useConfirmDraft(sharedDraft, leaving)
  const cards = useMemo(() => (cardPatches.size ? cartItems.map((item) => ({ ...item, ...cardPatches.get(item.id) })) : cartItems), [cartItems, cardPatches])
  const draftOf = (cardId) => draftCard(typed, cardId)
  // The fields of the purchase are never dated before the newest card in the
  // cart (lib/confirmDraft.js newestInCart).
  const putTrip = (key, value) => draft.put(key, value, newestInCart(cartItems))
  const putCard = (cardId, field, value) => {
    if (JSON.stringify(draftOf(cardId)[field] ?? null) !== JSON.stringify(value)) draft.put(cardKey(cardId, field), value)
  }
  const date = typed.trip.date?.iso || today
  // Typed dates that aren't real dates yet (the shopping day, or the new
  // expiry date of an item, by key): confirming waits until they are fixed.
  const [badDates, setBadDates] = useState(() => new Set())
  const reportDate = useCallback(
    (key, ok) =>
      setBadDates((prev) => {
        if (prev.has(key) === !ok) return prev
        const next = new Set(prev)
        if (ok) next.delete(key)
        else next.add(key)
        return next
      }),
    []
  )
  // Quantities, totals and pack sizes typed as something that isn't a
  // number (by item id): confirming waits until they are fixed.
  const [badNumbers, setBadNumbers] = useState(() => new Set())
  const reportNumber = useCallback(
    (key, ok) =>
      setBadNumbers((prev) => {
        if (prev.has(key) === !ok) return prev
        const next = new Set(prev)
        if (ok) next.delete(key)
        else next.add(key)
        return next
      }),
    []
  )
  const reportTripDate = useCallback((ok) => reportDate('trip', ok), [reportDate])
  // A store deleted since it was chosen counts as none.
  const { ready: shopsReady, byId: shopById } = useShops()
  const shopId = typed.trip.shop && !(shopsReady && !shopById.has(typed.trip.shop)) ? typed.trip.shop : ''
  // Items kept in the cart for another trip.
  const inTrip = (item) => !(splitTrips && draftOf(item.id).later) && !openOrderOf(item)
  // What was typed for each card and each of its lines 2…N (by card id, or
  // `card id:line key`), as lib/purchase.js takes it: the answers to their
  // questions and their discounts; and the coupon of the whole purchase.
  const answers = {}
  const discounts = {}
  for (const { id } of cards) {
    const { discard, expiryDate, pack, newUnit, discount, lines: later } = draftOf(id)
    answers[id] = { discard, expiryDate: expiryDate?.iso || null, pack, newUnit }
    if (discount) discounts[id] = discount
    for (const line of later) {
      answers[`${id}:${line.key}`] = { pack: line.pack }
      if (line.discount) discounts[`${id}:${line.key}`] = line.discount
    }
  }
  const coupon = typed.trip.coupon ?? { kind: 'amount', text: '' }
  const [split, setSplit] = useState(emptySplit)
  const { photoIds } = typed.trip
  const [busy, setBusy] = useState(false)
  // What the check at Confirm found while it wasn't known.
  const [checked, setChecked] = useState(null)
  const ready = partsReady ?? partsFound ?? checked
  // The same for supabase/030 (the new item's unit).
  const [unitsChecked, setUnitsChecked] = useState(null)
  const unitsKnown = unitsReady ?? unitsFound ?? unitsChecked
  // Edits by item id ({ quantity, unit, total, payer }), shown until the
  // card itself has them. Also kept in a ref, so Confirm pressed while a
  // field is still focused sees the last digit. They are saved on the card
  // when its field is left, a moment after the typing stops, and when the
  // screen closes.
  const [edits, setEdits] = useState({})
  const editsRef = useRef(edits)
  const saveTimer = useRef(null)
  const settled = useRef(new Set())
  const written = useRef([])
  const savesRunning = useRef(new Map())
  const boughtIds = useRef(new Set())
  const edit = (itemId, patch) => {
    settled.current.delete(itemId)
    editsRef.current = { ...editsRef.current, [itemId]: { ...editsRef.current[itemId], ...patch } }
    setEdits(editsRef.current)
    clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => leaving.current?.(), SAVE_CARD_AFTER)
  }

  // Once a card has what was typed here, a later change of it comes from
  // another device: the last one counts, so it is shown instead. (An echo of
  // what this screen saved a moment ago is no such change.)
  useEffect(() => {
    written.current = written.current.filter((w) => w.until > Date.now())
    let next = editsRef.current
    for (const card of cards) {
      if (!next[card.id]) continue
      if (!Object.keys(editPatch(card, next[card.id])).length) settled.current.add(card.id)
      else if (settled.current.has(card.id) && !written.current.some((w) => w.id === card.id && Object.entries(w.patch).every(([k, v]) => card[k] === v))) {
        settled.current.delete(card.id)
        next = { ...next }
        delete next[card.id]
      }
    }
    if (next === editsRef.current) return
    editsRef.current = next
    setEdits(next)
  }, [cards])

  // Saves `patch` on a card, one save at a time per card. Without signal, or
  // when it fails, it is kept on this device and sent later.
  const saveCard = (item, patch, total) => {
    const id = item.id
    if (!Object.keys(patch).length) return
    written.current.push(ownWrite(id, patch))
    if (isOffline() || draft.hasCard(id)) return draft.keepCard(id, patch)
    const text = JSON.stringify(patch)
    const before = savesRunning.current.get(id)
    if (before?.text === text) return
    const run = async () => {
      const result = await updatePricing(item, patch, total)
      if (result?.error) draft.keepCard(id, patch)
    }
    const running = { text, done: before ? before.done.then(run) : run() }
    savesRunning.current.set(id, running)
    running.done.finally(() => savesRunning.current.get(id) === running && savesRunning.current.delete(id))
  }
  const savePayer = async (targets, payer) => {
    const list = [targets].flat()
    list.forEach(({ id }) => written.current.push(ownWrite(id, { payer })))
    const keep = () => list.forEach(({ id }) => draft.keepCard(id, { payer }))
    if (isOffline() || list.some(({ id }) => draft.hasCard(id))) return keep()
    const result = await updatePayer(targets, payer)
    if (result?.error) keep()
  }
  // Every edit a card doesn't have yet (never a card just bought), written
  // down on this device first: the app may be closed the next moment.
  const saveCards = () => {
    clearTimeout(saveTimer.current)
    for (const card of cards) {
      const change = editsRef.current[card.id]
      const patch = change && !boughtIds.current.has(card.id) ? editPatch(card, change) : {}
      if (!Object.keys(patch).length) continue
      written.current.push(ownWrite(card.id, patch))
      draft.keepCard(card.id, patch)
    }
  }
  useEffect(() => {
    leaving.current = saveCards
  })

  // K98: line 1's total set from the price of its name is kept in the draft
  // (`fill`: the total, the price it comes from and the card's own price
  // before it, to go back to), never on the card before Confirm (K103). A
  // total typed by hand (`typed`) is never filled again.
  const priceFields = (item) => ({ price: item.price ?? null, price_qty: item.price_qty ?? null, price_unit: item.price_unit ?? null })
  const [openingPrice] = useState(() => new Map(cartItems.map((item) => [item.id, priceFields(item)])))
  const fillPrice = (id, { total, last, name }) => {
    const { typed: byHand, fill } = draftOf(id)
    if (byHand) return
    const card = cards.find((i) => i.id === id)
    const { price, quantity, unit } = last
    putCard(id, 'fill', { name, total, last: { price, quantity, unit }, opening: fill?.opening ?? openingPrice.get(id) ?? priceFields(card) })
  }
  // Back to the price of the opening: the card's own when it still has it,
  // else that price for the quantity and unit of now.
  const restorePrice = (item) => {
    const { typed: byHand, fill } = draftOf(item.id)
    if (byHand || !fill) return
    const card = cards.find((i) => i.id === item.id) ?? item
    const same = Object.entries(fill.opening).every(([k, v]) => (card[k] ?? null) === v)
    putCard(item.id, 'fill', null)
    const back = !same && totalOf({ ...item, ...fill.opening }) !== null
    if (back || editsRef.current[item.id]) edit(item.id, { total: null, basis: back ? fill.opening : null })
  }
  const typePrice = (id) => {
    putCard(id, 'typed', true)
    putCard(id, 'fill', null)
  }
  // The edits with a filled-in total of line 1.
  const withFill = (allEdits, id) => (draftOf(id).fill ? { ...allEdits[id], total: draftOf(id).fill.total } : allEdits[id])

  // The search: its text, the cards it shows (null: every card) and the
  // cards that were on the screen when it was worked out. A card that comes
  // into the cart after that (e.g. from another device) is always shown
  // (K200: never confirmed without being seen).
  const [search, setSearch] = useState('')
  const [shownIds, setShownIds] = useState(null)
  const [searchedIds, setSearchedIds] = useState(() => new Set())
  // Cards the database cart had that this screen didn't show, found by the
  // last press of Confirm (K214).
  const [unseen, setUnseen] = useState([])
  // Retry after a failed cart check presses Confirm again — only while this
  // screen is still open.
  const confirmRef = useRef(null)
  useEffect(() => () => (confirmRef.current = null), [])

  const itemsFor = (allEdits) => cards.map((item) => editedItem(item, withFill(allEdits, item.id)))
  const lineFor = (item) => purchaseLine(item, pantryItems, answers[item.id], { durableBudget: durableBudgetOf(item), unitsReady: unitsKnown, typedName: namesReady ? draftOf(item.id).name ?? item.name : undefined })
  // The lines of this trip: each card's own line, then its name lines.
  const tripLinesOf = (cards) => {
    const flat = cards
      .filter((l) => inTrip(l.item))
      .flatMap((first) => [first, ...(first.takesNames ? draftOf(first.item.id).lines.map((line) => laterNameLine(first, line, pantryItems, answers[`${first.item.id}:${line.key}`])) : [])])
    return namesReady ? newNameOnce(expiryOncePerItem(flat)) : flat
  }
  const allLines = itemsFor(edits).map(lineFor)
  const lines = tripLinesOf(allLines)
  const shown = new Map(lines.map((l) => [l.item.id, l]))
  const lineOf = new Map(allLines.map((l) => [l.item.id, shown.get(l.item.id) ?? l]))
  const items = lines.map((l) => l.item)
  const pricing = purchasePricing(items, totalOf, discounts, coupon)
  const total = pricing.priced.paidTotal
  // The same new name twice: the later lines must count it like the first.
  const twiceTexts = twiceProblems(lines)
  const twice = new Map(lines.map((l, i) => [l.item.id, twiceTexts[i]]))
  const open = lines.filter((l) => !l.ready || twice.get(l.item.id)).length
  const unknown = items.filter((i) => totalOf(i) === null).length
  // Cards (not lines) left for another trip.
  const leftInCart = allLines.filter((l) => !inTrip(l.item)).length
  // Who paid (plan 9P K217, K225): only the three accounts count as
  // chosen; a card on "Shared" (the database's default) or empty is "not
  // chosen yet". Confirm waits until every card in this trip has one.
  const tripCards = allLines.filter((l) => inTrip(l.item))
  const noPayerCount = tripCards.filter((l) => !chosenPayer(l.item.payer)).length
  // The payer of the whole trip, lit in "Paid by (everything)" only when
  // every card in it has that one.
  const payers = new Set(tripCards.map((l) => chosenPayer(l.item.payer)))
  const tripPayer = payers.size === 1 ? [...payers][0] || null : null
  const account = useAccountChoice({
    value: typed.trip.account,
    onValue: (next) => putTrip(tripKey('account'), next),
    day: date,
    payer: payers.size > 1 ? MIXED : tripPayer ?? '',
    each: payers.size > 1,
    totalCents: toCents(total),
  })
  // The Shared lines (plan 9K): none any more — a card's "Shared" means
  // "not chosen yet" (K225), so the parts box never shows here.
  const sharedOf = () => []
  const sharedTotalOf = (shared, priced) => round2(shared.reduce((sum, i) => sum + priced.byItem.get(i.id).paid, 0))
  const sharedItems = sharedOf(items, pricing)
  const sharedTotal = sharedTotalOf(sharedItems, pricing)
  const splitOn = ready === true && sharedTotal > 0
  const splitCheck = splitOn ? checkSplit(split, sharedTotal) : null
  const [splitWasOn, setSplitWasOn] = useState(splitOn)
  if (splitWasOn !== splitOn) {
    setSplitWasOn(splitOn)
    if (!splitOn) setSplit(emptySplit())
  }
  const attached = photos.filter((p) => photoIds.includes(p.id))
  // The receipt compared with the cart, once receipts can be read
  // automatically (lib/receiptMatch.js); empty for now.
  const mismatches = findMismatches(attached.flatMap((p) => p.parsed?.lines ?? []), cartItems)

  // Every card on the screen (its line as shown), and what each one shows.
  const screenCards = allLines.map((line) => lineOf.get(line.item.id))
  const takesNamesHere = (line) => line.takesNames && inTrip(line.item)
  const titleOf = (line) => (namesReady && !openOrderOf(line.item) ? cardTitle(line.item, line.takesNames ? line.pantry : null) : { title: line.item.name, subtitle: '' })
  const laterLinesOf = (line) => (takesNamesHere(line) ? lines.filter((l) => l.item.cardId === line.item.id) : [])
  // K201: only the texts shown on the card — its title, the small card
  // name under it, and the names typed on line 1 and lines 2…N.
  const searchTextsOf = (line) => {
    const { title, subtitle } = titleOf(line)
    const id = line.item.id
    const typed = takesNamesHere(line) ? [draftOf(id).name ?? line.item.name, ...draftOf(id).lines.map((l) => l.name)] : []
    return [title, subtitle, ...typed]
  }
  // Bought without a price (K316): the normal price, before any discount, is
  // 0 or empty. A line "?" is told apart below, and locks.
  const unpriced = lines.filter((l) => totalOf(l.item) === 0)
  const lineName = (l) => l.naming?.name || l.item.name || 'a line without a name'
  const listRef = useRef(null)
  // The card to go to once it is on the screen: { id, field } (`field`: what
  // gets the focus there, or null).
  const [goTo, setGoTo] = useState(null)
  const cardOf = (id) => [...(listRef.current?.children ?? [])].find((el) => el.dataset.card === id)
  useEffect(() => {
    if (!goTo) return
    const el = cardOf(goTo.id)
    const input = goTo.field && [...(el?.querySelectorAll('input') ?? [])].find((i) => i.getAttribute('aria-label') === goTo.field)
    ;(input || el)?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
    input?.focus({ preventScroll: true })
  }, [goTo])
  const goToPrice = (l) => {
    const id = l.item.cardId ?? l.item.id
    const cardName = cards.find((g) => g.id === id)?.name
    const number = l.item.cardId ? draftOf(id).lines.findIndex((d) => `${id}:${d.key}` === l.item.id) + 2 : 0
    // Hidden by the search: shown from now on.
    if (shownIds && !shownIds.has(id)) setShownIds(new Set([...shownIds, id]))
    setGoTo({ id, field: number ? `Total for line ${number} of ${cardName}` : `Total for ${cardName}` })
  }
  // Its new place is shown at once; when it can't be saved it is back in the
  // old one, and the usual message says so.
  const moveCard = moveInCart
    ? (id, number) => {
        const moving = moveInCart(id, number)
        setGoTo({ id, field: null })
        return moving
      }
    : null
  const changeSearch = (text) => {
    setSearch(text)
    setShownIds(text.trim() ? new Set(screenCards.filter((line) => cardMatchesSearch(searchTextsOf(line), text)).map((line) => line.item.id)) : null)
    setSearchedIds(new Set(screenCards.map((line) => line.item.id)))
  }
  const isShown = (line) => !shownIds || shownIds.has(line.item.id) || !searchedIds.has(line.item.id)
  const shownCount = screenCards.filter(isShown).length
  // Hidden cards that still need something before Confirm: the amber rule
  // of the card (in this trip), or a number typed wrong on any of its lines.
  const hasBadNumber = (id) => [...badNumbers].some((key) => key === id || String(key).startsWith(`${id}:`))
  const needsSomething = (line) =>
    (inTrip(line.item) && cardNeedsAnswer({ line, twice: twice.get(line.item.id) ?? '', total: totalOf(line.item), answer: answers[line.item.id] ?? {}, later: laterLinesOf(line) })) ||
    hasBadNumber(line.item.id)
  const hiddenNeeding = shownIds ? screenCards.filter((line) => !isShown(line) && needsSomething(line)).length : 0
  const showAll = () => changeSearch('')
  const unseenNames = unseen.map((row) => {
    const line = screenCards.find((l) => l.item.id === row.id)
    return line ? titleOf(line).title : row.name
  })

  // A new name line starts at 1, in the card's unit of now, with no name
  // (K51); it never changes another line.
  const addNameLine = (card) => {
    const pos = Math.max(0, ...draftOf(card.id).lines.map((l) => l.pos)) + 1
    draft.put(lineKey(card.id, crypto.randomUUID(), 'line'), { pos, unit: card.unit })
  }
  const changeNameLine = (cardId, key, patch) => {
    const line = draftOf(cardId).lines.find((l) => l.key === key)
    if (line) draft.putAll(lineFields(line, patch).map(([field, value]) => [lineKey(cardId, key, field), value]))
  }
  const removeNameLine = (cardId, key) => draft.removeAll([linePrefix(cardId, key)], [[goneKey(cardId, key), true]])
  const durableTextOf = (name) => {
    const path = homeCategories ? durableLookalike(name, homeCategories) : ''
    return path ? durableLookalikeText(name, path) : ''
  }

  const attach = async (file) => {
    setBusy(true)
    const { data } = await addPhoto(file, date)
    if (data) putTrip(photoKey(data.id), Date.now())
    setBusy(false)
  }

  // "Clear draft": only what this screen keeps for the purchase; the cards
  // stay in the cart as they are, and the photos stay in Receipts.
  const [clears, setClears] = useState(0)
  const hasDraft = Boolean(typed.trip.date || typed.trip.shop || typed.trip.coupon || typed.trip.account || photoIds.length) || cards.some(({ id }) => hasFields(draftOf(id)))
  const clearDraft = async () => {
    const ok = await confirmDialog({ title: 'Clear this draft?', message: account.now.shown ? CLEAR_TEXT.map((t) => t.replace(' and coupon ', ', coupon and payments ')) : CLEAR_TEXT, confirmLabel: 'Clear draft' })
    if (!ok) return
    draft.clear(cards.map((item) => item.id))
    setClears((n) => n + 1)
  }

  const confirm = async () => {
    if (!draftReady) return
    setUnseen([])
    const latest = editsRef.current
    const confirmedLines = tripLinesOf(itemsFor(latest).map(lineFor))
    const confirmed = confirmedLines.map((l) => l.item)
    if (confirmedLines.length === 0 || confirmedLines.some((l) => !l.ready) || twiceProblems(confirmedLines).some(Boolean)) return
    // Never a line without a payer, nor one on "Shared" (K217, K225).
    if (confirmed.some((i) => !chosenPayer(i.payer))) return
    const confirmedPricing = purchasePricing(confirmed, totalOf, discounts, coupon)
    if (confirmedPricing.priced.problem) return
    if (confirmed.some((i) => totalOf(i) === null)) return
    // What isn't known yet is read first (029: the parts; 030: the new
    // item's unit). Found → its fields show and nothing is saved yet; truly
    // not there → saved as before; no answer → nothing is saved.
    const askParts = ready === null && sharedOf(confirmed, confirmedPricing).length > 0
    const askUnits = unitsKnown === null && confirmedLines.some((l) => l.asksStockUnit)
    if (askParts || askUnits) {
      setBusy(true)
      const [parts, units] = await Promise.all([askParts ? checkParts() : false, askUnits ? checkUnits() : false])
      setBusy(false)
      if (parts === null || units === null) return refuseUnknownParts()
      if (askParts) setChecked(parts)
      if (askUnits) setUnitsChecked(units)
      if (parts || units) return
    }
    const confirmedShared = splitOn ? sharedOf(confirmed, confirmedPricing) : []
    const confirmedSplit = confirmedShared.length ? checkSplit(split, sharedTotalOf(confirmedShared, confirmedPricing)) : null
    if (confirmedSplit?.problem) return
    const spread = confirmedSplit?.parts ? spreadParts(confirmedShared.map((i) => confirmedPricing.byItem.get(i.id).paid), confirmedSplit.parts) : []
    const partsByItem = spread.length ? new Map(confirmedShared.map((i, k) => [i.id, spread[k]])) : null
    const ids = new Set(confirmed.map((i) => i.id))
    const edited = new Map(itemsFor(latest).map((item) => [item.id, item]))
    const patches = cartItems.filter((item) => ids.has(item.id)).map((item) => ({ id: item.id, patch: cardChanges(item, edited.get(item.id)) })).filter((p) => Object.keys(p.patch).length)
    const confirmedPayers = new Set(confirmed.map((i) => i.payer))
    const paid = confirmed.map((i) => ({ cents: toCents(confirmedPricing.byItem.get(i.id)?.paid), payer: i.payer }))
    const paidFrom = account.at({ totalCents: paid.reduce((s, l) => s + l.cents, 0), payer: confirmedPayers.size > 1 ? MIXED : [...confirmedPayers][0], each: confirmedPayers.size > 1 })
    if (paidFrom.problem) return
    setBusy(true)
    // A save of a card still running must not land after the purchase.
    clearTimeout(saveTimer.current)
    if (savesRunning.current.size) await Promise.all([...savesRunning.current.values()].map((save) => save.done))
    const { error, unseen: found } = await confirmPurchase({
      id: tripId,
      date,
      lines: confirmedLines,
      answers,
      totalOf,
      photoIds,
      patches,
      shopId: shopId || null,
      paidBy: confirmedPayers.size === 1 ? [...confirmedPayers][0] : null,
      pricing: confirmedPricing,
      partsByItem,
      paidFrom: paidFrom.shown ? savedLines(paidFrom, paid, account.accounts) : null,
      // K214: every card on the screen, in this trip or not.
      shownIds: cartItems.map((item) => item.id),
      again: () => confirmRef.current?.(),
    })
    setBusy(false)
    if (found?.length) {
      // They are on the list now, so on this screen: shown, never hidden
      // by the search, and nothing is confirmed yet.
      setUnseen(found)
      changeSearch('')
      return
    }
    if (error) return
    boughtIds.current = new Set(cards.filter((item) => ids.has(item.id)).map((item) => item.id))
    draft.purchased({ bought: [...boughtIds.current], kept: cards.filter((item) => !ids.has(item.id)).map((item) => item.id) })
    if (leftInCart > 0) showToast({ message: `${leftInCart} item${leftInCart === 1 ? '' : 's'} stay in the cart — confirm ${leftInCart === 1 ? 'it' : 'them'} as another trip (e.g. the other store).` })
    onClose()
  }
  useEffect(() => {
    confirmRef.current = confirm
  })

  const purchaseLineFor = (line, number) => (
    <PurchaseLine
      key={`${line.item.id}:${clears}`}
      line={line}
      number={<CartNumber number={number} count={cards.length} name={line.item.name} onMove={moveCard && ((to) => moveCard(line.item.id, to))} />}
      card={cards.find((item) => item.id === line.item.id)}
      typed={draftOf(line.item.id)}
      onText={(field, text) => putCard(line.item.id, field, text)}
      onTypePrice={() => typePrice(line.item.id)}
      onSave={(patch, total) => saveCard(line.item, patch, total)}
      namesReady={namesReady}
      names={
        line.takesNames && inTrip(line.item)
          ? {
              typed: draftOf(line.item.id).name ?? line.item.name,
              onType: (name) => putCard(line.item.id, 'name', name),
              later: lines.filter((l) => l.item.cardId === line.item.id).map((l) => ({ line: l, draft: draftOf(line.item.id).lines.find((d) => l.item.id === `${line.item.id}:${d.key}`) })),
              onAdd: () => addNameLine(line.item),
              onDraft: (key, patch) => changeNameLine(line.item.id, key, patch),
              onRemove: (key) => removeNameLine(line.item.id, key),
              discountOf: (id) => discounts[id] ?? { kind: 'percent', text: '' },
              pricedOf: (id) => pricing.byItem.get(id) ?? null,
              durableTextOf,
              onFillPrice: (fill) => fillPrice(line.item.id, fill),
              onRestorePrice: () => restorePrice(line.item),
            }
          : null
      }
      twice={twice.get(line.item.id) ?? ''}
      ordered={openOrderOf(line.item)}
      onCancelOrder={onCancelOrder}
      inTrip={inTrip(line.item)}
      onToggleTrip={splitTrips ? () => putCard(line.item.id, 'later', draftOf(line.item.id).later ? null : true) : null}
      answer={answers[line.item.id] ?? {}}
      total={totalOf(line.item)}
      discount={discounts[line.item.id] ?? { kind: 'percent', text: '' }}
      priced={pricing.byItem.get(line.item.id) ?? null}
      onDiscount={(next) => putCard(line.item.id, 'discount', next)}
      categoryName={categoryName}
      onAnswer={(patch) => Object.entries(patch).forEach(([field, value]) => putCard(line.item.id, field, value))}
      onDateValidity={(ok) => reportDate(line.item.id, ok)}
      onNumberValidity={reportNumber}
      onEdit={(patch) => edit(line.item.id, patch)}
      onPayer={(payer) => savePayer(line.item, payer)}
      onUpdateCategory={updateCategory}
      onOneTime={setOneTime && !line.durable && !line.oldGroup ? (on) => setOneTime(line.item, on, { lineNames: draftOf(line.item.id).lines.map((l) => l.name) }) : null}
      onRemove={() => toggleCart(cartItems.find((i) => i.id === line.item.id))}
    />
  )

  return (
    <div data-unsaved onBlur={draft.leaveField} className="fixed inset-0 z-40 bg-[var(--color-bg)] flex flex-col pt-[env(safe-area-inset-top)]">
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-[var(--color-border)]">
        <div>
          <p className="text-sm font-extrabold text-[var(--color-primary)]">Confirm purchase</p>
          <p className="text-[11px] text-[var(--color-text-muted)]">Check everything — nothing is added to the pantry or expenses until you confirm.</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Back to the cart" className="p-2 text-[var(--color-text-muted)] hover:text-[var(--color-text)]">
          <X size={20} />
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-4 max-w-2xl w-full mx-auto">
        {/* Right above "Shopping day", where it is seen on every width (K317). */}
        <div className="flex items-center gap-3 flex-wrap text-[11px]">
          <span role="status" className={cn('inline-flex items-center gap-1.5 font-bold', status === 'saved' ? 'text-emerald-400' : 'text-amber-300')}>
            {status === 'saved' ? <CheckCircle2 size={14} aria-hidden="true" /> : <AlertTriangle size={14} aria-hidden="true" />}
            {DRAFT_STATUS[status]}
          </span>
          {hasDraft && (
            <button type="button" onClick={clearDraft} className="min-h-9 font-bold underline text-[var(--color-text-soft)]">
              Clear draft
            </button>
          )}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor="trip-date">Shopping day</Label>
            <DateField
              id="trip-date"
              label="Shopping day"
              required
              value={date}
              onChange={(iso) => putTrip(tripKey('date'), { iso })}
              draftText={typed.trip.date?.text ?? ''}
              onDraftText={(text) => putTrip(tripKey('date'), { ...typed.trip.date, text })}
              onValidity={reportTripDate}
            />
          </div>
          <div>
            <Label>Paid by (everything)</Label>
            {/* The accounts only (K216); sets every card in this trip, also
                the ones hidden by the search (K203). */}
            <div role="group" aria-label="Paid by (everything)" className="flex gap-1 flex-wrap">
              {ACCOUNT_OPTIONS.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  aria-pressed={tripPayer === o.value}
                  onClick={() => {
                    const trip = cards.filter(inTrip)
                    trip.forEach((i) => edit(i.id, { payer: o.value }))
                    savePayer(trip, o.value)
                  }}
                  className={cn(
                    'px-2.5 py-1.5 rounded-full text-[11px] font-bold border',
                    tripPayer === o.value ? 'bg-[var(--color-accent)] border-transparent text-white' : 'border-[var(--color-border)] text-[var(--color-text)]'
                  )}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
        </div>
        <AccountField choice={account} several />

        {splitOn && (
          <SharedPartsFields
            split={split}
            onChange={setSplit}
            total={sharedTotal}
            check={splitCheck}
            caption={`What each one paid of the ${sharedItems.length} ${payerLabel(SHARED)} item${sharedItems.length === 1 ? '' : 's'} (${money(sharedTotal)}).`}
          />
        )}

        <ShopPicker value={shopId} onChange={(id) => putTrip(tripKey('shop'), id || null)} label={splitTrips ? 'Store (for this whole trip)' : undefined} />
        {splitTrips && (
          <p className="text-[11px] text-[var(--color-text-muted)] -mt-2">
            Shopped at two stores? Untick what you bought at the other one: it stays in the cart for a second trip.
          </p>
        )}

        <div className="space-y-1">
          <SearchBox value={search} onChange={changeSearch} placeholder="Search this purchase…" bigClear />
          {shownIds && (
            <p className="text-[11px] text-[var(--color-text-muted)]">
              {shownCount} of {screenCards.length} shown — the total counts all {screenCards.length}.
            </p>
          )}
        </div>

        <section ref={listRef} className="space-y-2">
          {/* Hidden by the search, never unmounted (K202). The number counts
              every card in the cart, hidden or not. */}
          {screenCards.map((line, i) => (
            <div key={line.item.id} data-card={line.item.id} hidden={!isShown(line)}>
              {purchaseLineFor(line, i + 1)}
            </div>
          ))}
          {allLines.length === 0 && <p className="text-xs text-[var(--color-text-muted)] text-center py-6">The cart is empty.</p>}
        </section>

        {lines.length > 1 && <PurchaseDiscountBox coupon={coupon} onChange={(next) => putTrip(tripKey('coupon'), next)} priced={pricing.priced} names={lines.map((l) => l.naming?.name || l.item.name)} />}

        <section className="space-y-2">
          <p className="text-xs font-bold text-[var(--color-primary)] uppercase">Receipt (optional)</p>
          <div className="flex items-center gap-2 flex-wrap">
            {attached.map((photo) => (
              <div key={photo.id} className="relative">
                <PhotoThumb photo={photo} onOpen={() => {}} />
                <button
                  type="button"
                  onClick={async () => {
                    putTrip(photoKey(photo.id), null)
                    await deletePhoto(photo)
                  }}
                  aria-label="Remove this receipt photo"
                  className="absolute -top-1.5 -right-1.5 p-1 rounded-full bg-[var(--color-surface)] border border-[var(--color-border)] text-[var(--color-icon-muted)]"
                >
                  <X size={10} />
                </button>
              </div>
            ))}
            <PhotoPicker onFile={attach} compact={attached.length > 0} disabled={busy} />
          </div>
          <ReceiptMismatches mismatches={mismatches} />
        </section>
      </div>

      <div className="border-t border-[var(--color-border)] bg-[var(--color-surface)] px-4 pt-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]">
        <div className="max-w-2xl mx-auto space-y-2">
          <div className="flex items-baseline justify-between">
            <span className="text-xs text-[var(--color-text-muted)]">
              {lines.length} item{lines.length === 1 ? '' : 's'} · {parseLocalDate(date).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}
              {unknown > 0 && ` · ${unknown} without a total`}
              {leftInCart > 0 && ` · ${leftInCart} stay in the cart`}
            </span>
            <span className="text-lg font-mono font-extrabold text-[var(--color-accent)]">{money(total)}</span>
          </div>
          {!draftReady && <p className="text-[11px] text-[var(--color-text-muted)]">Reading what was typed for this purchase…</p>}
          {badDates.size > 0 && (
            <p className="text-[11px] text-amber-300 flex items-center gap-1.5">
              <AlertTriangle size={12} /> Fix the date (DD/MM/YYYY) above to confirm.
            </p>
          )}
          {badNumbers.size > 0 && (
            <p className="text-[11px] text-amber-300 flex items-center gap-1.5">
              <AlertTriangle size={12} /> Fix the numbers in red above to confirm.
            </p>
          )}
          {pricing.priced.problem && (
            <p className="text-[11px] text-amber-300 flex items-center gap-1.5">
              <AlertTriangle size={12} /> {pricing.priced.problem}
            </p>
          )}
          {unknown > 0 && (
            <p className="text-[11px] text-amber-300 flex items-center gap-1.5">
              <AlertTriangle size={12} /> {NO_TOTAL_TEXT}
            </p>
          )}
          {noPayerCount > 0 && (
            <p className="text-[11px] text-amber-300 flex items-center gap-1.5">
              <AlertTriangle size={12} />{' '}
              {noPayerCount === tripCards.length
                ? 'Choose who paid: tap a name under "Paid by (everything)".'
                : `Choose who paid for ${noPayerCount} item${noPayerCount === 1 ? '' : 's'}: tap a name under "Paid by (everything)" or on each card.`}
            </p>
          )}
          {open > 0 && (
            <p className="text-[11px] text-amber-300 flex items-center gap-1.5">
              <AlertTriangle size={12} /> Answer the {open === 1 ? 'question' : `${open} questions`} above to confirm.
            </p>
          )}
          {splitCheck?.problem && (
            <p className="text-[11px] text-amber-300 flex items-center gap-1.5">
              <AlertTriangle size={12} /> {splitCheck.problem}
            </p>
          )}
          {account.now.problem && noPayerCount === 0 && (
            <p className="text-[11px] text-amber-300 flex items-center gap-1.5">
              <AlertTriangle size={12} /> From account: {account.now.problem}
            </p>
          )}
          {hiddenNeeding > 0 && (
            <div className="flex items-center gap-2 flex-wrap">
              <p className="text-[11px] text-amber-300 flex items-center gap-1.5">
                <AlertTriangle size={12} /> {hiddenNeeding === 1 ? '1 of them is hidden by the search.' : `${hiddenNeeding} of them are hidden by the search.`}
              </p>
              <button type="button" onClick={showAll} className="min-h-9 px-3 rounded-xl border border-[var(--color-border)] text-[11px] font-bold text-[var(--color-text)]">
                Show all
              </button>
            </div>
          )}
          {unseen.length > 0 && (
            <p className="text-[11px] text-amber-300 flex items-start gap-1.5">
              <AlertTriangle size={12} className="mt-0.5 shrink-0" />
              {unseen.length === 1
                ? `1 item in the cart was not shown here: ${unseenNames[0]}. It is shown now — check it and press Confirm again.`
                : `${unseen.length} items in the cart were not shown here: ${unseenNames.join(', ')}. They are shown now — check them and press Confirm again.`}
            </p>
          )}
          {unpriced.length > 0 && (
            <div role="group" aria-label="Items without a price" className="text-[11px] text-amber-300 max-h-28 overflow-y-auto">
              <p className="flex items-center gap-1.5">
                <AlertTriangle size={12} className="shrink-0" /> {unpriced.length === 1 ? '1 item has no price' : `${unpriced.length} items have no price`} — tap to go to it:
              </p>
              <div className="flex flex-wrap gap-x-3">
                {unpriced.map((l) => (
                  <button key={l.item.id} type="button" onClick={() => goToPrice(l)} className="min-h-9 max-w-full text-left font-bold underline break-words">
                    {lineName(l)}
                  </button>
                ))}
              </div>
            </div>
          )}
          <button
            type="button"
            onClick={confirm}
            disabled={busy || !draftReady || noPayerCount > 0 || open > 0 || unknown > 0 || badDates.size > 0 || badNumbers.size > 0 || Boolean(pricing.priced.problem) || Boolean(splitCheck?.problem) || Boolean(account.now.problem) || lines.length === 0}
            className="w-full py-3 rounded-2xl bg-[var(--color-primary)] text-white font-bold flex items-center justify-center gap-2 disabled:opacity-40"
          >
            <Check size={18} /> {busy ? 'Saving…' : `Confirm purchase · ${money(total)}`}
          </button>
        </div>
      </div>
    </div>
  )
}

// A card's typed quantity or total is saved this long after the last key.
const SAVE_CARD_AFTER = 800
// What this screen saved on a card, for as long as its echo may still come.
const OWN_ECHO_MS = 10 * 1000
const ownWrite = (id, patch) => ({ id, patch, until: Date.now() + OWN_ECHO_MS })

const DRAFT_STATUS = {
  saved: 'Draft saved on all devices',
  saving: 'Saving…',
  offline: 'Not saved yet — offline',
  refused: 'Not saved yet — trying again',
}
const CLEAR_TEXT = [
  'The names, extra lines, discounts, answers, store, shopping day and coupon typed here are removed on all devices.',
  'The items stay in the cart with their quantity, price and payer. Receipt photos stay in Receipts.',
]
const hasFields = ({ lines, ...fields }) => lines.length > 0 || Object.keys(fields).length > 0

const NO_TOTAL_TEXT = "The total can't be worked out from the price's unit — type the total paid."

// What makes a card amber: a question on it still to answer, or a line of
// it not ready (`later`: its lines 2…N). Also used to tell when a card
// hidden by the search still needs something.
function cardNeedsAnswer({ line, twice, total, answer, later }) {
  return (
    line.needsPackSize ||
    Boolean(line.oldGroup) ||
    line.needsStockUnit ||
    Boolean(twice) ||
    total === null ||
    (line.expiredStock > 0 && typeof answer.discard !== 'boolean') ||
    Boolean(line.naming?.problem) ||
    later.some((l) => !l.ready)
  )
}

// One item: quantity, unit and line total to correct, payer, remove, and
// its questions. Every change goes to the screen's edits at once (that's
// what Confirm uses) and is also saved to the grocery entry when the field
// is left, so the other phone sees it.
// `card`: the item as it is on the SHOP list now; `typed`: what the draft
// keeps for it (lib/confirmDraft.js); `onText`: a quantity or total typed as
// something that isn't a number is kept there exactly as typed.
// `ordered`: the order on the way for this entry (it can't be bought
// here); `inTrip` / `onToggleTrip`: whether it is part of this trip.
// `names` (plan 9N, null when the card can't have name lines): the name
// typed on this line and the card's other lines (`later`: { line, draft }),
// with what changes them.
// `number`: its number in the cart; `onUpdateCategory` / `onOneTime`: null
// when they can only be read.
function PurchaseLine({ line, number = null, card, typed, onText, onTypePrice, onSave, onPayer, twice = '', answer, total, discount, priced, onDiscount, categoryName, onAnswer, onDateValidity, onEdit, onUpdateCategory = null, onOneTime = null, onRemove, ordered = null, onCancelOrder, inTrip = true, onToggleTrip = null, onNumberValidity = () => {}, namesReady = false, names = null }) {
  const { item, pantry, add, expired, expiredStock, stockUnit } = line
  // K53: the HOME item's name, with the card's own name under it.
  const { title, subtitle } = namesReady ? cardTitle(item, line.takesNames ? pantry : null) : { title: item.name, subtitle: '' }
  const home = line.target ?? { name: item.name }
  const recent = useLastBoughtNames(line.target?.id ?? null, Boolean(names) && otherNames(line.target).length > 0)
  const typedOn = names ? [names.typed, ...names.later.map((l) => l.draft.name)] : []
  const chipsFor = (index) => nameChips(home, recent, typedOn.filter((_, i) => i !== index))
  const several = Boolean(names?.later.length)
  const stock = several ? cardStock([line, ...names.later.map((l) => l.line)]) : null
  const [quantityHere, setQuantityText] = useState(null)
  const [totalHere, setTotalText] = useState(null)
  const quantityText = quantityHere ?? typed.quantityText ?? null
  const totalText = totalHere ?? typed.totalText ?? null
  // What was changed on this device: only that looks up line 1's price
  // (FirstLinePrice), never opening the screen again.
  const [named, setNamed] = useState(false)
  const [counted, setCounted] = useState(false)
  const [fixing, setFixing] = useState(false)

  // A typed number that isn't one is kept as typed (and refused when
  // confirming), never swapped for the old value.
  const numbersBad = Boolean(decimalProblem(quantityText) || decimalProblem(totalText) || decimalProblem(answer.pack?.text) || decimalProblem(stockUnit?.pack?.text))
  useEffect(() => {
    onNumberValidity(item.id, !numbersBad)
    return () => onNumberValidity(item.id, true)
  }, [item.id, numbersBad, onNumberValidity])

  const keepText = (field, text) => {
    const bad = Boolean(decimalProblem(text))
    onText(field, bad ? text : null)
    return bad
  }

  // A total typed by hand stays when the quantity changes.
  const changeQuantity = (text) => {
    setCounted(true)
    setQuantityText(text)
    if (keepText('quantityText', text)) return onEdit({ quantity: card.quantity })
    const quantity = parseDecimal(text)
    if (quantity > 0) onEdit({ quantity, ...(typed.typed && total !== null ? { total } : {}) })
  }

  // A total typed here becomes the price for exactly this quantity.
  const changeTotal = (text) => {
    onTypePrice()
    setTotalText(text)
    if (keepText('totalText', text)) return onEdit({ total: null })
    const amount = Math.round(parseDecimal(text) * 100) / 100
    if (amount >= 0) onEdit({ total: amount })
  }

  // A new unit keeps the line total (the price is now for this unit).
  const changeUnit = (unit) => {
    setCounted(true)
    onEdit(total === null ? { unit } : { unit, total })
    const patch = total === null ? { unit } : { unit, price: total, price_qty: Number(item.quantity) || 1, price_unit: unit }
    onSave(patch, total)
  }

  // Text that isn't a number stays in the draft; the rest goes on the card.
  const saveToEntry = () => {
    if (quantityHere === null && totalHere === null) return
    setQuantityText(null)
    setTotalText(null)
    onSave({ quantity: item.quantity, unit: item.unit, price: item.price ?? 0, price_qty: item.price_qty ?? null, price_unit: item.price_unit ?? null }, total)
  }

  const unitPrice = formatUnitPrice(item)
  const oneTime = !line.durable && entryIsOneTime(item, pantry)
  const needsAnswer = cardNeedsAnswer({ line, twice, total, answer, later: names ? names.later.map((l) => l.line) : [] })

  if (ordered) {
    return (
      <div className="rounded-2xl border border-amber-400/60 bg-amber-500/10 p-3 space-y-2">
        <div className="flex items-center gap-2">
          {number}
          <p className="text-sm font-bold text-[var(--color-text)] min-w-0 break-words">{item.name}</p>
        </div>
        <p className="text-[11px] text-amber-200 flex items-start gap-1.5">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" />
          Already ordered on {parseLocalDate(ordered.order_date).toLocaleDateString('en-GB')}
          {ordered.expected_date ? `, expected ${parseLocalDate(ordered.expected_date).toLocaleDateString('en-GB')}` : ''}. It isn't part of this trip, so it isn't recorded twice.
        </p>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={onRemove} className="min-h-9 px-3 rounded-xl border border-[var(--color-border)] text-[11px] font-bold text-[var(--color-text)]">
            Take out of the cart
          </button>
          <button type="button" onClick={() => onCancelOrder(ordered)} className="min-h-9 px-3 rounded-xl border border-[var(--color-border)] text-[11px] font-bold text-[var(--color-text-muted)]">
            Cancel the order…
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className={cn('rounded-2xl border p-3 space-y-2 bg-[var(--color-surface)]', needsAnswer && inTrip ? 'border-amber-400/60' : 'border-[var(--color-border)]', !inTrip && 'opacity-60')}>
      {onToggleTrip && (
        <label className="flex items-center gap-2 text-[11px] font-bold text-[var(--color-text-soft)] cursor-pointer">
          <input type="checkbox" checked={inTrip} onChange={onToggleTrip} className="w-4 h-4 accent-[var(--color-primary)]" />
          {inTrip ? 'In this trip' : 'Not in this trip — stays in the cart'}
        </label>
      )}
      <div className="flex items-start gap-2">
        {number}
        <CategoryIcon category={item.category_id} size={16} className="mt-0.5 text-[var(--color-text-muted)]" />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-bold text-[var(--color-text)] flex items-center gap-1.5 min-w-0">
            <span className="truncate">{title}</span>
            {oneTime && !onOneTime && <OneTimeBadge className="shrink-0" />}
            {!item.category_id && !pantry && !onUpdateCategory && <NoCategoryLabel className="shrink-0" />}
          </p>
          {subtitle && <p className="text-[10px] text-[var(--color-text-muted)] break-words">{subtitle}</p>}
          {(onUpdateCategory || onOneTime) && (
            <div className="flex flex-wrap items-center gap-x-3">
              {onUpdateCategory && <CategoryButton item={item} categoryName={categoryName} open={fixing} onToggle={() => setFixing((v) => !v)} />}
              {onOneTime && <OneTimeButton name={item.name} on={oneTime} onChange={onOneTime} />}
            </div>
          )}
          <p className="text-[10px] text-[var(--color-text-muted)]">
            {[!onUpdateCategory && item.category_id && categoryName(item.category_id), unitPrice, line.oldGroup ? '' : pantry ? `restocks "${pantry.name}"` : line.durable ? 'expense only' : 'new in the pantry'].filter(Boolean).join(' · ')}
          </p>
        </div>
        <button type="button" onClick={onRemove} aria-label={`Take ${item.name} out of the cart`} className="p-1 text-[var(--color-icon-muted)] hover:text-rose-400">
          <Trash2 size={14} />
        </button>
      </div>

      {!item.category_id && !pantry && !line.durable && <p className="text-[11px] text-[var(--color-text-muted)]">Is this a consumable? Durable items don't go into HOME stock.</p>}
      {fixing && <FixCategory item={item} home={pantry} onUpdateCategory={onUpdateCategory} onDone={() => setFixing(false)} />}

      {names && <FirstLinePrice item={item} typed={names.typed} naming={line.naming} named={named} counted={counted} fill={typed.fill} priceTyped={Boolean(typed.typed)} onFill={names.onFillPrice} onRestore={names.onRestorePrice} />}
      {names && (
        <NameField
          value={names.typed}
          placeholder={item.name}
          onChange={(name) => {
            setNamed(true)
            names.onType(name)
          }}
          label={`Name of ${item.name}`}
          chipsLabel={`Names for ${item.name}`}
          naming={line.naming}
          chips={chipsFor(0)}
          durableText={line.naming?.kind === 'new' ? names.durableTextOf(line.naming.name) : ''}
        />
      )}

      <div className="flex items-center gap-2 flex-wrap">
        <div className="flex items-center gap-1">
          <DecimalInput
            value={quantityText ?? String(item.quantity)}
            onChange={(e) => changeQuantity(e.target.value)}
            onBlur={saveToEntry}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            aria-label={`Quantity of ${item.name}`}
            className="w-20 text-sm p-2 text-right"
          />
          <Select value={item.unit} onChange={(e) => changeUnit(e.target.value)} aria-label={`Unit of ${item.name}`} className="w-auto text-xs p-2">
            <UnitOptions />
          </Select>
        </div>
        <div className="flex items-center gap-1">
          <span className="text-xs text-[var(--color-text-muted)]">€</span>
          <DecimalInput
            value={totalText ?? (total === null ? '' : total.toFixed(2))}
            placeholder={total === null ? '?' : '0.00'}
            onChange={(e) => changeTotal(e.target.value)}
            onBlur={saveToEntry}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            aria-label={`Total for ${item.name}`}
            className="w-24 text-sm p-2 text-right font-mono"
          />
        </div>
        <div className="ml-auto">
          <PayerPicker
            value={item.payer}
            label={`Paid by for ${item.name}`}
            onChange={(value) => {
              onEdit({ payer: value })
              onPayer(value)
            }}
            size="sm"
          />
        </div>
      </div>
      <DecimalHint value={[quantityText, totalText].find((t) => decimalProblem(t)) ?? ''} />
      <DiscountField kind={discount.kind} text={discount.text} onChange={onDiscount} label={`Discount for ${item.name}`} problem={priced?.problem ?? ''} />
      <LineDiscountNotes priced={priced} />
      {pantry && add > 0 && item.unit !== pantry.unit && !line.pack && (
        <p className="text-[10px] text-[var(--color-text-muted)]">
          = {add} {pantry.unit} added to the stock
        </p>
      )}
      {total === null && <p className="text-[10px] text-amber-300">{NO_TOTAL_TEXT}</p>}

      {line.groupProblem && <p className="text-[11px] text-amber-300">{line.groupProblem}</p>}

      {stockUnit && <StockUnitQuestion question={stockUnit} onChange={(newUnit) => onAnswer({ newUnit })} name={item.name} />}
      {twice && <p className="text-[11px] text-amber-300">{twice}</p>}

      {line.pack && (
        <PackSizeField pack={line.pack} onChange={(text) => onAnswer({ pack: { text, unit: line.pack.unit } })} ariaLabel={`${line.pack.stockUnit} per ${line.pack.unit} for ${item.name}`} />
      )}

      {expired && (
        <div className="rounded-xl bg-purple-500/10 border border-purple-400/30 p-2 space-y-1.5">
          {expiredStock > 0 ? (
            <>
              <p className="text-[11px] text-purple-200">
                The {expiredStock} {pantry.unit} of "{pantry.name}" in the pantry have expired.
              </p>
              <div className="flex gap-1.5 flex-wrap" role="radiogroup">
                {[
                  [true, `Throw them away`],
                  [false, 'Keep them'],
                ].map(([value, label]) => (
                  <button
                    key={label}
                    type="button"
                    role="radio"
                    aria-checked={answer.discard === value}
                    onClick={() => onAnswer({ discard: value })}
                    className={cn(
                      'px-3 py-1.5 rounded-full text-[11px] font-bold border',
                      answer.discard === value ? 'bg-[var(--color-primary)] border-transparent text-white' : 'border-[var(--color-border)] text-[var(--color-text)]'
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <p className="text-[11px] text-purple-200">"{pantry.name}" had expired.</p>
          )}
          <div className="space-y-1 text-[11px] text-[var(--color-text-muted)]">
            <span>New expiry date (optional)</span>
            <DateField
              label="New expiry date"
              value={answer.expiryDate ?? ''}
              onChange={(iso) => onAnswer({ expiryDate: iso ? { iso } : null })}
              draftText={typed.expiryDate?.text ?? ''}
              onDraftText={(text) => onAnswer({ expiryDate: { ...typed.expiryDate, text } })}
              onValidity={onDateValidity}
            />
          </div>
        </div>
      )}

      {names &&
        names.later.map(({ line: later, draft }, i) => (
          <NameLine
            key={later.item.id}
            line={later}
            draft={draft}
            number={i + 2}
            cardName={item.name}
            chips={chipsFor(i + 1)}
            durableText={later.naming?.kind === 'new' ? names.durableTextOf(later.naming.name) : ''}
            priced={names.pricedOf(later.item.id)}
            discount={names.discountOf(later.item.id)}
            onDiscount={(next) => names.onDraft(draft.key, { discount: next })}
            onDraft={(patch) => names.onDraft(draft.key, patch)}
            onRemove={() => names.onRemove(draft.key)}
            onPack={(text) => names.onDraft(draft.key, { pack: { text, unit: later.pack.unit } })}
            onNumberValidity={onNumberValidity}
          />
        ))}
      {names && (
        <button type="button" onClick={names.onAdd} className="min-h-9 inline-flex items-center gap-1.5 text-xs font-bold text-[var(--color-accent)]">
          <Plus size={14} /> Add another name
        </button>
      )}
      {stock && (
        <p className="text-[11px] font-bold text-[var(--color-text-soft)]">
          = {stock.total} {stock.unit} added to the stock
        </p>
      )}
    </div>
  )
}

// K98: line 1 changed to a name with a last price (report F) takes that
// price for its own quantity and unit, never changing them; a price that
// can't be converted, or a name without one, leaves the total as it is.
// Back on the card's name (or the item's own name without a price) the
// total is the one of the opening. A total typed by hand ends it. Shows
// nothing. It acts only on a change made on this device (`named`: the name
// typed here, `counted`: the quantity or unit), and never while the last
// price isn't known yet: opening the screen again changes no price. After a
// new quantity alone the price it was filled from (`fill`) still counts.
function FirstLinePrice({ item, typed, naming, named: namedHere, counted, fill, priceTyped, onFill, onRestore }) {
  const onCard = exactKey(typed.trim() || item.name) === exactKey(item.name)
  const named = !onCard && ['own', 'known', 'new'].includes(naming?.kind)
  const found = useLastPrice(named ? naming.name : '', { wait: true })
  const kept = named && fill && exactKey(fill.name) === exactKey(naming.name) ? fill.last : undefined
  const last = namedHere ? found ?? (found === undefined ? kept : null) : kept ?? found
  const filled = named && last ? namePriceTotal(last, item.quantity, item.unit) : null
  const waiting = priceTyped || !(namedHere || counted) || (named && last === undefined)
  const action = waiting ? '' : onCard ? 'restore' : filled !== null ? `fill:${filled}` : named && naming.kind === 'own' ? 'restore' : ''
  useEffect(() => {
    if (action === 'restore') onRestore()
    else if (action.startsWith('fill:')) onFill({ total: filled, last, name: naming.name })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action, item.quantity, item.unit])
  return null
}

// Differences between the receipt and the cart, with a suggestion each —
// shown once receipts are read automatically. Nothing is applied without
// the user's approval.
function ReceiptMismatches({ mismatches, onApprove }) {
  if (!mismatches.length) return null
  return (
    <div className="rounded-2xl border border-amber-400/40 p-3 space-y-2">
      <p className="text-xs font-bold text-amber-200">The receipt and the cart differ</p>
      {mismatches.map((m, i) => (
        <div key={i} className="flex items-center gap-2 text-[11px]">
          <span className="flex-1 text-[var(--color-text-soft)]">
            {m.kind === 'not-in-cart' ? `"${m.receipt.description}" is on the receipt but not in the cart` : m.kind === 'not-on-receipt' ? 'In the cart but not on the receipt' : `Different ${m.kind}`}
          </span>
          {onApprove && (
            <button type="button" onClick={() => onApprove(suggestionChange(m))} className="px-2 py-1 rounded-full bg-[var(--color-primary)] text-white font-bold">
              {m.suggestion.action === 'add' ? 'Add' : m.suggestion.action === 'remove' ? 'Remove' : 'Adjust'}
            </button>
          )}
        </div>
      ))}
    </div>
  )
}
