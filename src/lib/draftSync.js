import { supabase } from './supabaseClient'
import { isNetworkError, isOffline, onConnectionChange } from './connection'
import { must } from './db'
import { toastSaveError } from './feedback'
import { confirmDraftStore, draftEcho, groceryStore } from './stores'
import { DRAFT_PREFIX, TRIP_PREFIX, cardIdOfKey, cardKey, cardPrefix, draftCard, emptyDraft, isDraftKey, likePrefix, newestInCart, photoKey, readDraft, staleDraft, tripKey } from './confirmDraft'

// Keeps the "Confirm purchase" draft (lib/confirmDraft.js) in the database
// and on this device (plan 9Q). Every change shows at once, is written down
// on the device at once, and is sent a moment later (or right away: flush).
// Nothing is ever lost for lack of signal: what couldn't be sent stays here
// and goes out when the connection is back. It is apart from the offline
// queue (lib/offlineQueue.js) on purpose: a draft waiting to be sent must
// not hold back the reloads of the other lists.
//
// A change waiting to be sent (`ops`, in order):
//   { type: 'put', key, v, w, at }    one field
//   { type: 'del', prefix, upTo }     every field starting so (`upTo`: only
//                                     those last changed until then)
//   { type: 'card', id, patch }       quantity, unit, price or payer typed
//                                     on a SHOP card, not saved on it yet

const STORAGE_KEY = 'nutrihub-confirm-draft'
const SEND_AFTER = 600
const RETRY_AFTER = 15 * 1000
// How long this device waits for the echo of its own write before it
// listens to news about that field again.
const ECHO_WAIT = 10 * 1000
const BATCH = 200
const PAGE = 1000
const DELETES_AT_ONCE = 8
export const DRAFT_SAVE_ERROR = "Couldn't save what you typed for this purchase — it's kept on this device and will be sent again."

// What the "+ Add to SHOP list" form replaces of a card's draft.
const FORM_FIELDS = ['name', 'typed', 'fill', 'quantityText', 'totalText']

const covers = (op, row) => row.key.startsWith(op.prefix) && (!op.upTo || !(Date.parse(row.updated_at) > Date.parse(op.upTo)))

function readSaved() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
    return Array.isArray(saved) ? saved : []
  } catch {
    return []
  }
}
const slotOf = (op) => (op.type === 'put' ? op.key : op.type === 'del' ? `del:${op.prefix}` : `card:${op.id}`)

// `store`: the live rows; `client()`: the database.
export function createDraftSync({ store, client }) {
  const writer = crypto.randomUUID().slice(0, 8)
  let writes = 0
  let ops = new Map(readSaved().map((op) => [slotOf(op), op]))
  // This device's newest write of a field, until its echo was seen.
  const awaiting = new Map()
  // Prefixes this device deleted, with its write count then: an older echo
  // of its own must not put a field back.
  const cleared = []
  let held = null
  let sending = null
  let timer = null
  let problem = '' // '' | 'offline' | 'refused'
  let told = false
  let opening = true
  let filling = 0
  let canSend = () => true
  const listeners = new Set()
  let snapshot = null

  const save = () => {
    try {
      if (ops.size) localStorage.setItem(STORAGE_KEY, JSON.stringify([...ops.values()]))
      else localStorage.removeItem(STORAGE_KEY)
    } catch {
      // Storage full or blocked: kept until the app closes.
    }
  }

  // What is typed (key → value): `from` with everything still waiting put on
  // top.
  function withWaiting(from) {
    let rows = new Map(from.map((row) => [row.key, row]))
    for (const op of ops.values()) {
      if (op.type === 'put') rows.set(op.key, { key: op.key, value: { v: op.v }, updated_at: op.at })
      else if (op.type === 'del') rows = new Map([...rows].filter(([, row]) => !covers(op, row)))
    }
    return new Map([...rows].map(([key, row]) => [key, row.value?.v ?? null]))
  }

  // The same for the rows of this device, with what is being typed right now
  // exactly as typed (`held`, until that input is left).
  function entries() {
    const out = withWaiting(store.getSnapshot().rows)
    if (held && document.activeElement === held.el) held.values.forEach((v, key) => out.set(key, v))
    return out
  }

  // Every row of the draft whose key starts with `prefix`, from the database.
  async function readRows(prefix) {
    const all = []
    for (;;) {
      const page = must(await client().from('household_settings').select('key, value, updated_at').like('key', likePrefix(prefix)).order('key').range(all.length, all.length + PAGE - 1))
      all.push(...page)
      if (page.length < PAGE) return all
    }
  }

  const status = () => (!ops.size ? 'saved' : isOffline() || problem === 'offline' ? 'offline' : problem === 'refused' ? 'refused' : 'saving')

  function notify() {
    snapshot = null
    listeners.forEach((l) => l())
  }
  const getSnapshot = () => {
    snapshot ??= {
      draft: readDraft(entries()),
      status: status(),
      // Read from the database and cleaned up since the screen opened;
      // without signal the copy on this device has to do.
      ready: !filling && (isOffline() || (!opening && store.isFresh())),
      cardPatches: new Map([...ops.values()].filter((op) => op.type === 'card').map((op) => [op.id, op.patch])),
    }
    return snapshot
  }

  function changed() {
    save()
    notify()
    clearTimeout(timer)
    timer = setTimeout(flush, SEND_AFTER)
  }

  // `after` (ms): never dated before this moment (confirmDraft newestInCart).
  function putOp(key, v, after = 0) {
    ops.delete(key)
    ops.set(key, { type: 'put', key, v, w: `${writer}:${++writes}`, at: new Date(Math.max(Date.now(), after)).toISOString() })
  }
  function delOp(prefix, upTo = null) {
    ops.delete(`del:${prefix}`)
    ops.set(`del:${prefix}`, { type: 'del', prefix, upTo })
    if (upTo) return
    for (const [slot, op] of ops) if (op.type === 'put' && op.key.startsWith(prefix)) ops.delete(slot)
    for (const key of [...awaiting.keys()]) if (key.startsWith(prefix)) awaiting.delete(key)
    cleared.push({ prefix, writes })
  }

  const put = (key, v, after) => putAll([[key, v]], after)
  function putAll(fields, after = 0) {
    for (const [key, v] of fields) putOp(key, v, after)
    const el = typeof document === 'undefined' ? null : document.activeElement
    if (!el || !/^(input|textarea)$/i.test(el.tagName)) held = null
    else {
      if (held?.el !== el) held = { el, values: new Map() }
      fields.forEach(([key, v]) => held.values.set(key, v))
    }
    changed()
  }
  function removeAll(prefixes, fields = []) {
    prefixes.forEach((prefix) => delOp(prefix))
    held = null
    putAll(fields)
  }

  // Realtime news this device passes over: other settings; anything about a
  // field that comes before the echo of its own newest write (it is older,
  // whoever wrote it: the news comes in the order it was saved); and its own
  // writes from before it deleted the field.
  function ignore({ eventType, new: next, old }) {
    const key = next?.key ?? old?.key
    if (!isDraftKey(key)) return true
    const w = eventType === 'DELETE' ? null : next?.value?.w
    const [by, count] = String(w ?? '').split(':')
    if (by === writer && cleared.some((c) => key.startsWith(c.prefix) && Number(count) <= c.writes)) return true
    const mine = awaiting.get(key)
    if (mine && !(mine.until && Date.now() > mine.until)) {
      if (w !== mine.w) return true
      awaiting.delete(key)
      return false
    }
    awaiting.delete(key)
    return false
  }

  async function sendPuts(batch) {
    batch.forEach((op) => awaiting.set(op.key, { w: op.w }))
    const rows = batch.map((op) => ({ key: op.key, value: { v: op.v, w: op.w }, updated_at: op.at }))
    try {
      must(await client().from('household_settings').upsert(rows, { onConflict: 'key' }))
      // Shown from the store from now on; not when the echo came first (it
      // may have been followed by another device's change already).
      const fresh = rows.filter((row) => awaiting.get(row.key)?.w === row.value.w)
      if (fresh.length && store.isStarted()) store.upsertLocal(fresh)
    } finally {
      const until = Date.now() + ECHO_WAIT
      batch.forEach((op) => awaiting.has(op.key) && awaiting.set(op.key, { ...awaiting.get(op.key), until }))
    }
  }

  async function sendDelete(op) {
    const query = client().from('household_settings').delete().like('key', likePrefix(op.prefix))
    must(await (op.upTo ? query.lte('updated_at', op.upTo) : query))
    if (store.isStarted()) store.removeLocal(store.getSnapshot().rows.filter((row) => covers(op, row)).map((row) => row.key))
  }

  async function sendCard(op) {
    // Only while not bought yet.
    const rows = must(await client().from('grocery_items').update(op.patch).eq('id', op.id).eq('completed', false).select())
    if (rows.length && groceryStore.isStarted()) groceryStore.upsertLocal(rows)
  }

  // The first changes waiting that can go together: fields in one request,
  // deletes a few at a time, cards one by one.
  function nextBatch() {
    const waiting = [...ops.values()]
    const { type } = waiting[0]
    const end = waiting.findIndex((op) => op.type !== type)
    const most = { put: BATCH, del: DELETES_AT_ONCE, card: 1 }[type]
    return { type, batch: waiting.slice(0, Math.min(end < 0 ? waiting.length : end, most)) }
  }

  // Sends everything waiting, in order; resolves when it is sent or can't be.
  function flush() {
    clearTimeout(timer)
    if (sending) return sending
    if (!ops.size || isOffline() || !canSend()) {
      notify()
      return Promise.resolve()
    }
    sending = (async () => {
      try {
        while (ops.size && !isOffline()) {
          const { type, batch } = nextBatch()
          if (type === 'put') await sendPuts(batch)
          else await Promise.all(batch.map(type === 'del' ? sendDelete : sendCard))
          // Changed again meanwhile: the newer one is still to be sent.
          for (const op of batch) if (ops.get(slotOf(op)) === op) ops.delete(slotOf(op))
          problem = ''
          told = false
          save()
          notify()
        }
      } catch (error) {
        problem = isNetworkError(error) ? 'offline' : 'refused'
        // No signal is told by the line under the title; anything else once.
        if (problem === 'refused' && !told) {
          told = true
          toastSaveError(error, null, DRAFT_SAVE_ERROR)
        }
        timer = setTimeout(flush, RETRY_AFTER)
      } finally {
        sending = null
        notify()
      }
    })()
    return sending
  }

  // Deletes what is left over from an earlier purchase, judged only on what
  // the database says now (confirmDraft staleDraft).
  async function sweep() {
    const rows = await readRows(DRAFT_PREFIX)
    if (!rows.length) return
    const cart = must(await client().from('grocery_items').select('id, cart_added_at').eq('in_cart', true).eq('completed', false))
    const inCart = new Set(cart.map((g) => g.id))
    const elsewhere = [...new Set(rows.map((row) => cardIdOfKey(row.key)).filter((id) => id && !inCart.has(id)))]
    const others = elsewhere.length ? must(await client().from('grocery_items').select('id, completed').in('id', elsewhere)) : []
    const waiting = [...ops.values()].filter((op) => op.type === 'put').map((op) => op.key)
    const stale = staleDraft({ rows, cart, others }).filter(({ prefix }) => !waiting.some((key) => key.startsWith(prefix)))
    if (!stale.length) return
    stale.forEach(({ prefix, upTo }) => delOp(prefix, upTo))
    save()
    notify()
    await flush()
  }

  // Once the rows were really read from the database (never judged on the
  // copy kept on the device), the draft is cleaned up and can be used.
  let settling = false
  async function settle() {
    if (!opening || settling || isOffline() || !store.isFresh()) return
    settling = true
    try {
      await sweep()
    } catch (error) {
      // Left as it is; tried again the next time the screen opens.
      console.error(error)
    }
    settling = false
    opening = false
    notify()
  }

  // The screen opens: the draft is read again, then cleaned up.
  async function open() {
    opening = true
    notify()
    flush()
    await store.refresh()
    await settle()
  }

  // The purchase was saved: its own fields and those of the cards bought go;
  // a card that stays in the cart keeps its fields, but is in the next trip.
  const purchased = ({ bought, kept }) => {
    bought.forEach((id) => ops.delete(`card:${id}`))
    removeAll([TRIP_PREFIX, ...bought.map(cardPrefix), ...kept.map((id) => `${cardPrefix(id)}later`)])
    return flush()
  }

  // "Clear draft": nothing on the cards themselves changes.
  const clear = (cardIds) => {
    removeAll([TRIP_PREFIX, ...cardIds.map(cardPrefix)])
    return flush()
  }

  // A reopened purchase (confirmDraft draftOfPurchase): its cards start from
  // it alone; what is already typed for the whole cart stays. → the fields
  // of the purchase that were kept (date, shop, coupon).
  async function fill({ trip, cards }, cart) {
    await flush()
    await sweep()
    const now = withWaiting(await readRows(TRIP_PREFIX))
    const kept = []
    const fields = []
    for (const [field, value] of trip) {
      const isPhoto = field.startsWith('photo:')
      const key = isPhoto ? photoKey(field.slice(6)) : tripKey(field)
      const there = now.get(key) ?? null
      if (there === null) fields.push([key, value])
      else if (!isPhoto && JSON.stringify(there) !== JSON.stringify(value)) kept.push(field)
    }
    held = null
    cards.forEach(({ cardId }) => delOp(cardPrefix(cardId)))
    for (const [key, v] of [...fields, ...cards.flatMap((card) => card.fields)]) putOp(key, v, newestInCart(cart))
    save()
    notify()
    await flush()
    return kept
  }

  // "Save to cart" on a card already on the list (plan 9R, K309): what was
  // typed in the form is on the card now (`saved`: its columns), so what the
  // draft still has for these parts of it goes, like a change of those
  // columns that couldn't be sent yet. Everything else typed for it stays.
  function replaced(cardId, saved) {
    const slot = `card:${cardId}`
    const waiting = ops.get(slot)
    if (waiting) {
      const patch = Object.fromEntries(Object.entries(waiting.patch).filter(([column]) => !saved.includes(column)))
      if (Object.keys(patch).length) ops.set(slot, { ...waiting, patch })
      else ops.delete(slot)
    }
    removeAll(FORM_FIELDS.map((field) => cardKey(cardId, field)))
    return flush()
  }

  // The names typed on lines 2…N of a card, also while "Confirm purchase" is
  // closed. Throws when they can't be read.
  async function namesOfCard(cardId) {
    const typed = readDraft(withWaiting(await readRows(cardPrefix(cardId))))
    return draftCard(typed, cardId).lines.map((line) => line.name.trim()).filter(Boolean)
  }

  // While a reopened purchase is being put back, nothing can be confirmed.
  async function whileFilling(work) {
    filling++
    notify()
    try {
      return await work()
    } finally {
      filling--
      notify()
    }
  }

  return {
    subscribe(listener) {
      listeners.add(listener)
      const stop = store.subscribe(() => {
        notify()
        settle()
      })
      return () => {
        listeners.delete(listener)
        stop()
      }
    },
    getSnapshot,
    put,
    putAll,
    removeAll,
    flush,
    open,
    sweep,
    purchased,
    clear,
    fill,
    replaced,
    namesOfCard,
    whileFilling,
    ignore,
    // The field being typed in was left: news about it shows again.
    leaveField() {
      held = null
      notify()
      return flush()
    },
    hasCard: (id) => ops.has(`card:${id}`),
    keepCard(id, patch) {
      const slot = `card:${id}`
      ops.set(slot, { type: 'card', id, patch: { ...ops.get(slot)?.patch, ...patch } })
      changed()
    },
    waiting: () => ops.size,
    setGate(fn) {
      canSend = fn
    },
    online: () => {
      problem = ''
      notify()
      if (!isOffline()) flush()
    },
    stop() {
      clearTimeout(timer)
    },
  }
}

// The same draft kept only in memory, for a screen shown without one.
export function createMemoryDraft() {
  const fields = new Map()
  const patches = new Map()
  const listeners = new Set()
  let snapshot = null
  const notify = () => {
    snapshot = null
    listeners.forEach((l) => l())
  }
  const remove = (prefixes) => {
    for (const key of [...fields.keys()]) if (prefixes.some((prefix) => key.startsWith(prefix))) fields.delete(key)
  }
  const putAll = (list) => {
    list.forEach(([key, v]) => fields.set(key, v))
    notify()
  }
  const drop = async (prefixes) => {
    remove(prefixes)
    notify()
  }
  return {
    subscribe: (l) => (listeners.add(l), () => listeners.delete(l)),
    getSnapshot: () => (snapshot ??= { draft: fields.size ? readDraft(fields) : emptyDraft(), status: 'saved', ready: true, cardPatches: new Map(patches) }),
    put: (key, v) => putAll([[key, v]]),
    putAll,
    removeAll: (prefixes, list = []) => {
      remove(prefixes)
      putAll(list)
    },
    flush: async () => {},
    open: async () => {},
    leaveField: async () => {},
    purchased: ({ bought, kept }) => drop([TRIP_PREFIX, ...bought.map(cardPrefix), ...kept.map((id) => `${cardPrefix(id)}later`)]),
    clear: (cardIds) => drop([TRIP_PREFIX, ...cardIds.map(cardPrefix)]),
    hasCard: (id) => patches.has(id),
    keepCard: (id, patch) => {
      patches.set(id, { ...patches.get(id), ...patch })
      notify()
    },
  }
}

export const confirmDraft = createDraftSync({ store: confirmDraftStore, client: () => supabase })
draftEcho.ignore = confirmDraft.ignore
onConnectionChange(confirmDraft.online)
