import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Plus, ShoppingCart } from 'lucide-react'
import { Card } from '../ui/Card'
import { Button } from '../ui/Button'
import { Input, Select } from '../ui/Field'
import { DecimalHint, DecimalInput } from '../ui/DecimalInput'
import { decimalProblem, firstDecimalProblem, moneyText, parseDecimal } from '../../lib/decimal'
import { CategoryFields } from '../inventory/CategoryFields'
import { CategoryChips } from '../ui/CategoryChips'
import { PriceFields } from '../inventory/PriceFields'
import { PayerPicker, UnitOptions } from './shared'
import { NameSuggestions } from './NameSuggestions'
import { normName } from '../../lib/grocery'
import { isPackageUnit } from '../../lib/newItemUnit'
import { DEFAULT_UNIT, SUGGESTED_UNITS } from '../../data/constants'
import { cn } from '../../lib/cn'
import { useCategorySuggestions } from '../../hooks/useCategorySuggestions'
import { useLastPrice } from '../../hooks/useLastPrice'
import { isDurable, roundQuantity } from '../../lib/inventory'
import { STATUS_STYLES } from '../../lib/inventoryStyles'
import { isOneTime } from '../../lib/oneTime'
import { OneTimeToggle } from '../inventory/OneTimeToggle'
import { priceUnitOptions } from '../../lib/pricing'
import { showToast } from '../../lib/feedback'
import { buildSuggestions, matchSuggestions } from '../../lib/nameSuggestions'
import { addedMessage, addedNameMessage, cardToTake, exactKey, inCartMessage, listedFor, matchHomeItems, pickLabel, shopEntryFor } from '../../lib/similarItems'
import { chosenPayer } from '../../lib/payers'
import { homeItemOf } from '../../lib/cardHome'
import { AnotherNameOf } from '../ui/AnotherNameOf'
import { AlreadyListed, CreateNewHint, SimilarItemsQuestion } from '../ui/SimilarItemsPrompt'
import { keepTypedName } from '../../hooks/itemNameActions'

const EMPTY_PRICE = { price: '', price_qty: '1', price_unit: '' }

// What a name fills in: the suggested category (see useCategorySuggestions)
// and the unit and last price of the pantry item with that name. Another
// name of an item fills in its unit; its price comes from useLastPrice.
function fieldsFromName(value, suggest, pantryByName, priceDraft = EMPTY_PRICE) {
  const pick = suggest(value)
  // No (or no longer a) suggestion: drop an earlier one instead of keeping
  // it, e.g. "Te" → Coffee & Tea, then "Test" → nothing.
  const fields = { categoryId: pick?.categoryId ?? '', subcategoryId: pick?.subcategoryId ?? '', suggested: Boolean(pick) }
  const known = pantryByName.get(normName(value))
  if (known) {
    fields.unit = known.unit
    if (normName(known.name) === normName(value) && Number(known.price) > 0 && !priceDraft.price) {
      fields.priceDraft = { price: moneyText(known.price), price_qty: String(known.price_qty || 1), price_unit: known.price_unit || known.unit }
    }
  }
  return fields
}

// The "Add to SHOP list" form, the same on the List view and in Shop mode.
// `initialName` starts it filled in. The category is suggested from the name, or
// left empty for the user to pick; a pick by hand is remembered for that
// name on both phones.
// While typing, the names of the HOME items, their other names and the open SHOP cards that match are listed under the name;
// tapping one fills the name as if it had been typed. One is never picked by
// itself: Enter and the buttons use the name as typed.
// "Save" and "Save & add another" run the similar-name safety net first
// (plan 9G): `homeItems` every HOME item, `openEntries` the open entries
// (ordered online too, `orderedIds`).
// When it ends — saved, or "OK" with nothing saved — "Save" closes the
// form (`onAdded`), "Save & add another" empties it for the next item,
// keeping "Paid by". "Go to card" (`onGoToCard(entry)`) closes it without
// saving and shows the card already on the list.
// "Save to cart" (`onTakeToCart` given; plan 9R, K309) asks the same questions
// and puts the card straight into the cart, at the bottom, so a receipt can be
// typed line by line in its own order; the form is emptied for the next line.
// Something already "to buy" goes in itself (lib/similarItems.js cardToTake)
// with what was typed: `onTakeToCart(card, patch, saved)`.
// A name other than that of the card already on the list can be a line of its
// own ("Add as a separate line", K307), and with `namesReady` a new word can be
// said to be another name of a HOME item ("It's another name of…", K308).
// `onChangeCategory` / `categoryRefusal` (hooks/cardActions.js): a category
// picked by hand for something in HOME is the item's (K305).
export function AddItemForm({ parents, subsByParent, categoryName, pantryByName, homeItems = [], openEntries = [], orderedIds = new Set(), onAdd, onTakeToCart = null, onChangeCategory = null, categoryRefusal = () => '', namesReady = false, onAddCategory, onAddSubcategory, initialName = '', onAdded, onGoToCard = null }) {
  const { suggest, suggestions, remember } = useCategorySuggestions({ parents, subsByParent })
  const [initial] = useState(() => (initialName ? fieldsFromName(initialName, suggest, pantryByName) : {}))
  const [name, setName] = useState(initialName)
  const [categoryId, setCategoryId] = useState(initial.categoryId ?? '')
  const [subcategoryId, setSubcategoryId] = useState(initial.subcategoryId ?? '')
  const [categoryTouched, setCategoryTouched] = useState(false)
  const [categoryError, setCategoryError] = useState('')
  const [suggested, setSuggested] = useState(initial.suggested ?? false)
  const [priceDraft, setPriceDraft] = useState(initial.priceDraft ?? EMPTY_PRICE)
  const [quantity, setQuantity] = useState('1')
  const [unit, setUnit] = useState(initial.unit ?? DEFAULT_UNIT)
  // Optional (plan 9P K227): no pill lit at the start; saved as "not chosen
  // yet" ('shared', K225) and asked at "Confirm purchase".
  const [payer, setPayer] = useState('shared')
  // One-time purchase (1×), for something not in HOME yet: Confirm
  // purchase makes its new HOME item one-time too.
  const [oneTime, setOneTime] = useState(false)
  // The safety net's open question ({ kind: 'similar', options } or {
  // kind: 'listed', found, item }) and the name "Create new" was pressed
  // for (its exactKey).
  const [question, setQuestion] = useState(null)
  const [createNewKey, setCreateNewKey] = useState(null)
  // "It's another name of…": the HOME item chosen for the name typed, until
  // the name changes or "Not this item"; and what choosing it turned off.
  const [attachedId, setAttachedId] = useState(null)
  const [oneTimeNote, setOneTimeNote] = useState('')
  const attached = attachedId ? homeItems.find((p) => p.id === attachedId) ?? null : null
  // Which button started the save: 'save' closes the form, 'another' and
  // 'cart' keep it open.
  const mode = useRef('save')
  const [saving, setSaving] = useState(false)
  const nameRef = useRef(null)
  // The names offered under the field: HOME items (durables are not HOME
  // stock) and open SHOP cards.
  // Shown while typing, hidden once one is tapped.
  const [listOpen, setListOpen] = useState(false)
  const suggestionList = useMemo(() => buildSuggestions(homeItems.filter((p) => !isDurable(p)), openEntries), [homeItems, openEntries])
  const matches = listOpen && !question ? matchSuggestions(suggestionList, name) : []
  // Bought before: the last normal price and the unit it was bought in fill
  // in until the price or unit is changed by hand (the store never is).
  const [priceEdited, setPriceEdited] = useState(false)
  const [autoFilled, setAutoFilled] = useState(false)
  const last = useLastPrice(name)
  const lastKey = last ? `${last.price}|${last.quantity}|${last.unit}` : ''
  useEffect(() => {
    if (priceEdited) return
    if (last) {
      setPriceDraft({ price: moneyText(last.price), price_qty: String(last.quantity), price_unit: last.unit })
      setUnit(last.unit)
      setAutoFilled(true)
    } else if (autoFilled) {
      setPriceDraft(EMPTY_PRICE)
      setAutoFilled(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastKey, priceEdited])
  const chips = suggestions(name)

  // Suggest category/subcategory from the name until the user picks one.
  const handleNameChange = (value) => {
    setName(value)
    setQuestion(null)
    setListOpen(true)
    setAttachedId(null)
    setOneTimeNote('')
    if (categoryTouched) return
    const fields = fieldsFromName(value, suggest, pantryByName, priceDraft)
    setCategoryId(fields.categoryId)
    setSubcategoryId(fields.subcategoryId)
    setSuggested(fields.suggested)
    if (fields.categoryId) setCategoryError('')
    if (fields.unit) setUnit(fields.unit)
    if (fields.priceDraft) setPriceDraft(fields.priceDraft)
  }

  // The name typed is another name of `item`: its category and unit, until
  // either was changed by hand. It is saved as a name of the item only once
  // the card is.
  const attach = (item) => {
    setAttachedId(item.id)
    setQuestion(null)
    setListOpen(false)
    if (!categoryTouched) {
      setCategoryId(item.category_id ?? '')
      setSubcategoryId(item.subcategory_id ?? '')
      setSuggested(false)
      setCategoryError('')
    }
    if (!priceEdited && !autoFilled) setUnit(item.unit)
    setOneTimeNote(oneTime ? `1× is off now: "${item.name}" is kept in stock in HOME.` : '')
    setOneTime(false)
  }

  const suggestedUnits = SUGGESTED_UNITS[categoryId] || []
  const formQuantity = roundQuantity(quantity, unit) || 1
  const formPack = attached ?? pantryByName.get(normName(name))
  const formPriceUnits = priceUnitOptions({ unit }, formPack)
  const formPriceUnit = formPriceUnits.includes(priceDraft.price_unit) ? priceDraft.price_unit : unit

  // Checks in this order: a durable (its category in the Durables tree)
  // skips the HOME check; the same name as a HOME item uses it; a similar
  // name asks and nothing is added; then: already on the list? An item
  // chosen with "It's another name of…" needs only the last one.
  // `how`: the button pressed (every button asks the same questions).
  const handleAdd = (e, how = 'save') => {
    e?.preventDefault()
    if (!name.trim() || saving) return
    if (firstDecimalProblem(quantity, priceDraft.price, priceDraft.price_qty)) return
    mode.current = how
    setListOpen(false)
    setCategoryError('')
    if (attached) return listCheck(attached, { name: name.trim(), word: name.trim() })
    if (exactKey(name) !== createNewKey && !isDurable({ category_id: categoryId })) {
      const { exact, exactVia, similar, more } = matchHomeItems(name, homeItems)
      // Another name of an item links the item; the entry keeps the name typed.
      if (exact) return listCheck(exact, exactVia ? { name: name.trim() } : {})
      if (similar.length) {
        const options = similar.map(({ item, via }) => ({ item, via, label: pickLabel(item, shopEntryFor({ item, name: item.name }, openEntries, { orderedIds })?.state, via) }))
        return setQuestion({ kind: 'similar', options, more })
      }
    }
    listCheck(null)
  }

  const toCart = () => mode.current === 'cart'
  const typedName = name.trim()
  const listCheck = (item, pick = {}) => {
    const take = toCart() ? cardToTake({ item, typed: typedName }, openEntries, { orderedIds }) : null
    if (take) return takeCard(take, item, pick)
    const found = listedFor({ item, typed: typedName, name: pick.name ?? item?.name ?? typedName }, openEntries, { orderedIds })
    if (found) return setQuestion({ kind: 'listed', found, item, pick })
    save(item, pick)
  }

  // A category picked by hand that something in HOME can't have: said under
  // the field, and nothing is saved.
  const refused = (home) => {
    const text = home && categoryTouched && categoryId ? categoryRefusal(home, { categoryId, subcategoryId: subcategoryId || null }) : ''
    if (!text) return false
    setQuestion(null)
    setCategoryError(text)
    return true
  }

  // After the card is saved: a category picked by hand is remembered, and for
  // something in HOME it is the item's too (with its own toast and Undo).
  const keepCategory = async (card, home) => {
    if (!categoryTouched || !categoryId) return
    const pick = { categoryId, subcategoryId: subcategoryId || null }
    const keep = (names) => Promise.all(names.map((n) => remember(n, pick.categoryId, pick.subcategoryId, { chips: suggestions(n) }))).then((undos) => undos.filter(Boolean))
    const differs = (row) => (row.category_id ?? null) !== pick.categoryId || (row.subcategory_id ?? null) !== pick.subcategoryId
    if (card && onChangeCategory && !isDurable({ category_id: categoryId }) && (home ? differs(home) || differs(card) : differs(card))) await onChangeCategory(card, pick, { remember: (names) => keep([...new Set([typedName, ...names])]) })
    else keep([typedName])
  }

  // `item`: the HOME item used (the same name, or "Use …"): the entry takes
  // its name, and its category unless one was picked by hand. A group row
  // from an older version of the app is never linked from here (K138).
  // `pick`: { name } the entry's name when it isn't the item's own (one of
  // its other names, or the word typed for a separate line), { word } what was
  // typed before "Use …" (K58): saved as another name of the item once the
  // entry is.
  // ("Add anyway" next to an order online saves here too: a new card to
  // buy with what the form says.)
  const save = async (item = null, pick = {}) => {
    const known = item ? (item.is_group ? null : item) : pantryByName.get(normName(name))
    // Durables picked by hand for something new on the list: an expense only.
    if (!isDurable({ category_id: categoryId }) && refused(known)) return
    const fromItem = item && !categoryTouched && item.category_id
    const pickedCategory = fromItem ? item.category_id : categoryId
    const pickedSub = fromItem ? item.subcategory_id || '' : subcategoryId
    setSaving(true)
    const entryName = pick.name ?? item?.name ?? typedName
    const { data, error } = await onAdd({
      name: entryName,
      categoryId: pickedCategory || null,
      subcategoryId: pickedCategory ? pickedSub || null : null,
      price: parseDecimal(priceDraft.price) || 0,
      priceQty: parseDecimal(priceDraft.price) > 0 ? parseDecimal(priceDraft.price_qty) || 1 : null,
      priceUnit: parseDecimal(priceDraft.price) > 0 ? formPriceUnit : null,
      quantity: formQuantity,
      unit,
      payer,
      pantryItemId: known?.id ?? null,
      oneTime: !known && oneTime && !isDurable({ category_id: pickedCategory }),
      ...(toCart() ? { toCart: true } : {}),
    })
    setSaving(false)
    // On failure the toast explains and the form keeps what was typed.
    if (error) return
    keepCategory(data, known ?? null)
    // Every save says what was added (also "Save & add another" and "Add
    // anyway"): with its HOME stock when it is a HOME item, else its name.
    const home = item ?? known
    if (toCart()) sayInCart(entryName)
    else showToast({ message: home ? addedMessage({ ...home, name: entryName }) : addedNameMessage(name) })
    if (pick.word) keepTypedName(pick.word, item.id)
    done()
  }

  // One toast for a whole receipt: the last line put in the cart.
  const sayInCart = (entryName) => showToast({ message: inCartMessage(entryName), key: 'saved-to-cart' })

  // "Save to cart" for a card that is "to buy" already: what was typed wins
  // (quantity, unit, price, payer), what was left empty stays the card's.
  const takeCard = async ({ entry, rename }, item, pick) => {
    const home = homeItemOf(entry, homeItems) ?? (item?.is_group ? null : item)
    if (refused(home)) return
    const price = parseDecimal(priceDraft.price)
    setSaving(true)
    const { data, error } = await onTakeToCart(entry, {
      quantity: formQuantity,
      unit,
      ...(price > 0 ? { price, price_qty: parseDecimal(priceDraft.price_qty) || 1, price_unit: formPriceUnit } : {}),
      ...(chosenPayer(payer) ? { payer } : {}),
      ...(rename ? { name: typedName } : {}),
      ...(!entry.pantry_item_id && home ? { pantry_item_id: home.id } : {}),
      ...(!home && oneTime ? { one_time: true } : {}),
      ...(!home && !entry.category_id && !categoryTouched && categoryId ? { category_id: categoryId, subcategory_id: subcategoryId || null } : {}),
      // Typed by hand now: the list never takes it away by itself any more.
      ...(entry.auto_generated ? { auto_generated: false } : {}),
    })
    setSaving(false)
    // Not saved, or another device was first: the toast says so and the form
    // keeps what was typed.
    if (error) return setQuestion(null)
    keepCategory(data ?? entry, home)
    sayInCart(rename ? typedName : entry.name)
    if (pick.word && item) keepTypedName(pick.word, item.id)
    done()
  }

  // Saved, or "OK" with nothing saved: "Save" closes the form; "Save &
  // add another" and "Save to cart" empty every field but "Paid by" for the
  // next item.
  const done = () => {
    setQuestion(null)
    setCreateNewKey(null)
    setName('')
    setCategoryId('')
    setSubcategoryId('')
    setCategoryError('')
    setPriceDraft(EMPTY_PRICE)
    setQuantity('1')
    setUnit(DEFAULT_UNIT)
    setCategoryTouched(false)
    setSuggested(false)
    setOneTime(false)
    setPriceEdited(false)
    setAutoFilled(false)
    setListOpen(false)
    setAttachedId(null)
    setOneTimeNote('')
    if (mode.current === 'save') return onAdded?.()
    nameRef.current?.focus()
  }

  // Any normal HOME item but a 1× one, for a word that isn't a name in HOME
  // yet (a name belongs to one item only, K59) nor a durable.
  const attachable = homeItems.filter((p) => !isOneTime(p))
  const canAttach = namesReady && Boolean(exactKey(name)) && !isDurable({ category_id: categoryId }) && !matchHomeItems(name, homeItems).exact

  return (
    <form onSubmit={handleAdd} data-unsaved={name.trim() ? '' : undefined}>
      <Card className="space-y-3 rounded-3xl">
        <Input ref={nameRef} placeholder="Item name (e.g. Olive oil)" aria-label="Item name" autoComplete="off" value={name} onChange={(e) => handleNameChange(e.target.value)} />
        <NameSuggestions
          matches={matches}
          onPick={(s) => {
            handleNameChange(s.name)
            setListOpen(false)
          }}
          categoryName={categoryName}
          listed={openEntries}
        />
        {question?.kind === 'similar' && (
          <SimilarItemsQuestion
            name={name}
            options={question.options}
            more={question.more}
            busy={saving}
            onPick={(item, via) => listCheck(item, { name: via, word: name.trim() })}
            onCreateNew={() => {
              setCreateNewKey(exactKey(name))
              setQuestion(null)
            }}
          />
        )}
        {question?.kind === 'listed' && (
          <AlreadyListed
            found={question.found}
            busy={saving}
            onOk={done}
            // Nothing typed here is used: the card is changed on the list.
            onGoToCard={() => (onGoToCard ? onGoToCard(question.found.entry) : onAdded?.())}
            onAddAnyway={() => save(question.item, question.pick)}
            // Under the name typed, which becomes a name of the item (K58).
            onAddSeparate={question.found.same ? null : () => save(question.item, question.item ? { name: typedName, word: typedName } : {})}
          />
        )}
        {attached ? (
          <div className="flex flex-wrap items-center gap-x-3">
            <p className="text-[11px] text-[var(--color-text-soft)]">Another name of <b>{attached.name}</b>: it will be remembered.</p>
            <button type="button" onClick={() => handleNameChange(name)} className="min-h-9 text-[11px] font-bold text-[var(--color-accent)]">
              Not this item
            </button>
          </div>
        ) : (
          canAttach && <AnotherNameOf items={attachable} label="Which HOME item?" onPick={attach} />
        )}
        {oneTimeNote && <p className="text-[11px] text-[var(--color-text-muted)]">{oneTimeNote}</p>}
        {createNewKey && !question && <CreateNewHint />}
        <CategoryChips
          mode="home"
          name={name}
          chips={chips}
          selected={{ categoryId, subcategoryId }}
          onPick={(pick) => {
            setCategoryId(pick.categoryId)
            setSubcategoryId(pick.subcategoryId ?? '')
            setCategoryTouched(true)
            setSuggested(false)
            setCategoryError('')
          }}
        />
        <CategoryFields
          categoryId={categoryId}
          subcategoryId={subcategoryId}
          parents={parents}
          subsByParent={subsByParent}
          onAddCategory={onAddCategory}
          onAddSubcategory={onAddSubcategory}
          onChange={(pick) => {
            setCategoryId(pick.categoryId)
            setSubcategoryId(pick.subcategoryId)
            setCategoryTouched(true)
            setSuggested(false)
            setCategoryError('')
          }}
          suggested={suggested}
          error={categoryError}
          labels={false}
        />
        <div className="grid grid-cols-2 gap-2">
          <DecimalInput
            placeholder="Qty to buy"
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
            onBlur={() => !decimalProblem(quantity) && setQuantity(String(roundQuantity(quantity, unit) || 1))}
            aria-label="Quantity"
          />
          <Select
            value={unit}
            onChange={(e) => {
              setUnit(e.target.value)
              setPriceEdited(true)
            }}
            aria-label="Unit"
          >
            <UnitOptions />
          </Select>
        </div>
        <DecimalHint value={quantity} className="-mt-2" />
        <PriceFields
          value={{ ...priceDraft, price_unit: formPriceUnit }}
          onChange={(patch) => {
            setPriceEdited(true)
            setPriceDraft((d) => ({ ...d, ...patch }))
          }}
          unitOptions={formPriceUnits}
          plainSingleUnit
          line={{ quantity: formQuantity, unit }}
          pack={formPack}
        />
        {/* The usual units are stock units; a package (pack, box, case…) is
            how it is bought, so it never gets the warning here (plan 9L K7). */}
        {suggestedUnits.length > 0 && !suggestedUnits.includes(unit) && !isPackageUnit(unit) && (
          <p className={cn('text-[11px] flex items-center gap-1.5 -mt-1', STATUS_STYLES.low.text)}>
            <AlertTriangle size={12} /> "{unit}" is unusual for {categoryName(categoryId)} (usually {suggestedUnits.join(', ')}).
          </p>
        )}
        {/* A durable is never HOME stock, so never 1× either (plan 9F).
            Without a category, Confirm purchase would put it into HOME. */}
        {!categoryId && <p className="text-[11px] text-[var(--color-text-muted)] -mt-1">Is this a consumable? Durable items don't go into HOME stock.</p>}
        {formPack ? (
          isOneTime(formPack) && <p className="text-[11px] text-[var(--color-text-muted)]">"{formPack.name}" is a one-time purchase (1×) in HOME — change it there.</p>
        ) : (
          !isDurable({ category_id: categoryId }) && <OneTimeToggle checked={oneTime} onChange={setOneTime} />
        )}
        <div className="flex items-center gap-2">
          <span className="text-xs text-[var(--color-text-muted)]">Paid by</span>
          <PayerPicker value={payer} onChange={setPayer} />
        </div>
        <div className="flex gap-2">
          <Button type="submit" disabled={saving} className="flex-1 rounded-2xl">
            <Plus size={16} /> Save
          </Button>
          <Button type="button" variant="ghost" disabled={saving} onClick={(e) => handleAdd(e, 'another')} className="flex-[1.6] rounded-2xl px-3">
            Save & add another
          </Button>
        </div>
        {onTakeToCart && (
          <Button type="button" variant="ghost" disabled={saving} onClick={(e) => handleAdd(e, 'cart')} className="w-full min-h-9 rounded-2xl px-3">
            <ShoppingCart size={16} /> Save to cart
          </Button>
        )}
      </Card>
    </form>
  )
}
