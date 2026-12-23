// @vitest-environment jsdom
// Plan 9Q (K304 B): what is typed on SHOP "Confirm purchase" is kept in the
// database, and "Reopen purchase" / "Undo" gives everything back. The real
// screen, hooks and stores of the app over the real SQL (PGlite). Realtime is
// played by hand: a trigger in this test database only records every change
// in the order it is saved, and `realtime()` hands them to every device.
// Every name and price is made up; the payers come from ACCOUNT_OPTIONS.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { PGlite } from '@electric-sql/pglite'
import fs from 'node:fs'
import path from 'node:path'
import { postgrest } from './postgrest.fixture'

vi.mock('../src/lib/supabaseClient', () => ({ supabase: {} }))
// A real database and real pauses: patient when the computer is busy.
vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 })
configure({ asyncUtilTimeout: 10000 })
const { supabase } = await import('../src/lib/supabaseClient')
const stores = await import('../src/lib/stores')
const { createTableStore, refreshStartedStores } = await import('../src/lib/tableStore')
const { DRAFT_SAVE_ERROR, confirmDraft, createDraftSync } = await import('../src/lib/draftSync')
const { DRAFT_PREFIX, cardKey, cardPrefix, goneKey, isDraftKey, likePrefix, lineKey, linePrefix, tripKey } = await import('../src/lib/confirmDraft')
const { ConfirmPurchase } = await import('../src/components/grocery/ConfirmPurchase')
const { Feedback } = await import('../src/components/ui/Feedback')
const { useGroceryList } = await import('../src/hooks/useGroceryList')
const { reopenTrip } = await import('../src/hooks/usePurchase')
const { dismissToast, getToasts, runToastAction } = await import('../src/lib/feedback')
const { setOnlineForTest } = await import('../src/lib/connection')
const { ACCOUNT_OPTIONS } = await import('../src/lib/payers')

const [P1, P2] = ACCOUNT_OPTIONS.map((o) => o.value)
const MEMBER = '2d8a40ba-d751-4c22-9662-df3b758a4749'
const AI = { note: 'not a draft' }

let db
const rows = async (sql, params) => (await db.query(sql, params)).rows

// ── The database, its realtime, and a connection that can fail ──
const channels = []
let lastSeq = 0
let answer = null // (call) => { data, error } | undefined, for a refused request
let requests = []

async function householdDatabase() {
  // Numbers, days and times as the app gets them from Supabase.
  const d = new PGlite({ parsers: { 1700: Number, 1082: String, 1184: (v) => new Date(v).toISOString() } })
  const dir = import.meta.dirname
  const run = (f) => d.exec(fs.readFileSync(path.join(dir, f), 'utf8'))
  await d.exec(`
    create role anon; create role authenticated;
    create publication supabase_realtime;
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
    alter table storage.objects enable row level security;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    insert into auth.users values ('${MEMBER}'), ('99999999-9999-9999-9999-999999999999');
    grant usage on schema public, auth, storage to anon, authenticated;
  `)
  // 006 uses columns that 007 formally adds.
  const all = fs.readdirSync(dir).filter((f) => /^0\d\d_.*\.sql$/.test(f) && !f.includes('ROLLBACK')).sort()
  const at = (f) => (f.startsWith('007') ? '005z' : f)
  for (const f of ['schema.sql', ...all.sort((a, b) => at(a).localeCompare(at(b)))]) await run(f)
  await d.exec(`
    create table rt_log (seq bigserial primary key, tbl text, op text, rec jsonb, old jsonb);
    grant select on rt_log to authenticated;
    create function rt_capture() returns trigger language plpgsql security definer as $f$
    begin
      insert into rt_log (tbl, op, rec, old)
      values (tg_table_name, tg_op, case when tg_op = 'DELETE' then null else to_jsonb(new) end,
              case when tg_op = 'INSERT' then null when tg_table_name = 'household_settings' then jsonb_build_object('key', to_jsonb(old) -> 'key') else jsonb_build_object('id', to_jsonb(old) -> 'id') end);
      return null;
    end $f$;
  `)
  for (const t of ['household_settings', 'grocery_items', 'pantry_items']) await d.exec(`create trigger rt_capture after insert or update or delete on ${t} for each row execute function rt_capture()`)
  await d.query(`select set_config('request.jwt.claim.sub', $1, false)`, [MEMBER])
  await d.exec('set role authenticated')
  return d
}

// Every change saved since the last time, to every device, in order.
async function realtime() {
  await act(async () => {
    const found = await rows('select * from rt_log where seq > $1 order by seq', [lastSeq])
    if (found.length) lastSeq = Number(found.at(-1).seq)
    for (const r of found) for (const ch of channels) for (const h of ch.handlers) if (h.table === r.tbl) h.cb({ eventType: r.op, new: r.rec ?? {}, old: r.old ?? {} })
  })
}

// ── Devices: each has its own live rows, draft and copy kept on it ──
const devices = []
const memories = new Map()
function device(name = 'A') {
  // The outbox of each device apart (one browser here).
  const mine = memories.get(name) ?? new Map()
  memories.set(name, mine)
  const real = globalThis.localStorage
  const own = { getItem: (k) => mine.get(k) ?? null, setItem: (k, v) => void mine.set(k, String(v)), removeItem: (k) => void mine.delete(k) }
  const asDevice = (fn) => (...args) => {
    vi.stubGlobal('localStorage', own)
    try {
      return fn(...args)
    } finally {
      vi.stubGlobal('localStorage', real)
    }
  }
  const echo = { ignore: () => false }
  const store = createTableStore({
    name: `draft-${name}`,
    table: 'household_settings',
    idKey: 'key',
    query: (q) => q.like('key', likePrefix(DRAFT_PREFIX)).order('key'),
    paginate: true,
    accept: (row) => isDraftKey(row.key),
    ignore: (change) => echo.ignore(change),
  })
  const sync = asDevice(createDraftSync)({ store, client: () => supabase })
  echo.ignore = sync.ignore
  // What is written down happens inside these.
  for (const k of ['put', 'putAll', 'removeAll', 'purchased', 'clear', 'keepCard']) sync[k] = asDevice(sync[k])
  devices.push(sync)
  return { sync, store, saved: () => JSON.parse(mine.get('nutrihub-confirm-draft') ?? '[]') }
}

// ── The screen ──
function Screen({ draft, onClose = () => {}, ...props }) {
  const list = useGroceryList()
  return (
    <>
      <ConfirmPurchase
        cartItems={list.cartItems}
        pantryItems={list.pantryItems}
        categoryName={(id) => id}
        totalOf={list.totalOf}
        updatePricing={list.updatePricing}
        updatePayer={list.updatePayer}
        toggleCart={list.toggleCart}
        onClose={onClose}
        splitTrips
        partsReady={false}
        unitsReady
        namesReady
        draft={draft}
        {...props}
      />
      <Feedback />
    </>
  )
}
const confirmButton = () => screen.getByRole('button', { name: /^Confirm purchase · / })
const total = () => confirmButton().textContent.replace('Confirm purchase · ', '').trim()
const status = () => screen.getAllByRole('status')[0].textContent
const field = (label) => screen.getByLabelText(label)
const typeIn = (label, value) => fireEvent.change(field(label), { target: { value } })
const settled = async () => {
  await waitFor(() => expect(screen.queryByText('Reading what was typed for this purchase…')).toBeNull())
}
async function open(sync, props) {
  const view = render(<Screen draft={sync} {...props} />)
  await settled()
  return view
}
// Closing the screen sends everything.
async function close(view, sync) {
  view.unmount()
  await sync.flush()
  await waitFor(() => expect(sync.waiting()).toBe(0))
  await realtime()
}
// Everything on the screen: each field with its value, each choice made,
// each thing said, in order.
const everything = () => ({
  fields: [...document.querySelectorAll('input, select')].filter((el) => el.type !== 'file').map((el) => [el.getAttribute('aria-label') ?? el.id, el.type === 'checkbox' ? el.checked : el.value]),
  chosen: [...document.querySelectorAll('[aria-pressed="true"], [aria-checked="true"]')].map((el) => el.getAttribute('aria-label') ?? el.textContent),
  texts: [...document.querySelectorAll('p, li')].map((el) => el.textContent).filter((t) => t && !/^(Draft saved|Saving|Not saved)/.test(t)),
  confirm: [confirmButton().textContent, confirmButton().disabled],
})

// ── Made-up purchases ──
let minute = 0
const time = () => new Date(Date.UTC(2026, 10, 7, 9, ++minute)).toISOString()
async function homeItem(name, { unit = 'pcs', stock = 1, names = [], ...extra } = {}) {
  const row = { name, unit, current_stock: stock, min_stock: 0, category_id: 'misc', names: JSON.stringify(names.map((n) => ({ name: n, packaging_unit: null, quantity_per_pack: null, price: null, price_qty: null, price_unit: null, from_item_id: null, origin: null, added_at: '2026-10-01T10:00:00Z', added_by_trip: null, pack_by_trip: null }))), ...extra }
  const keys = Object.keys(row)
  return (await rows(`insert into pantry_items (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')}) returning *`, Object.values(row)))[0]
}
async function card(name, { quantity = 1, unit = 'pcs', price = 2, item = null, payer = P1, inCart = true } = {}) {
  const at = time()
  return (
    await rows(
      `insert into grocery_items (name, quantity, unit, price, price_qty, price_unit, category_id, pantry_item_id, in_cart, cart_added_at, created_at, payer)
       values ($1, $2, $3, $4, $2, $3, 'misc', $5, $6, $7, $8, $9) returning *`,
      [name, quantity, unit, price, item, inCart, inCart ? at : null, at, payer]
    )
  )[0]
}
const shop = async (name) => (await rows(`insert into shops (name) values ($1) returning id`, [name]))[0].id
const draftRows = async (prefix = DRAFT_PREFIX) => rows(`select key, value, updated_at from household_settings where key like $1 order by key`, [likePrefix(prefix)])
const reload = async () => act(async () => void (await refreshStartedStores()))
const line = (n, name) => `line ${n} of ${name}`
function addLine(n, cardName, { name, quantity, unit, total: price, discount }) {
  const at = line(n, cardName)
  const group = field(`Name of ${cardName}`).closest('.p-3')
  fireEvent.click(within(group).getByRole('button', { name: 'Add another name' }))
  typeIn(`Name of ${at}`, name)
  if (quantity) typeIn(`Quantity of ${at}`, quantity)
  if (unit) typeIn(`Unit of ${at}`, unit)
  if (price) typeIn(`Total for ${at}`, price)
  if (discount) {
    if (discount[0] === '€') fireEvent.click(field(`Discount for ${at} in euros`))
    typeIn(`Discount for ${at}`, discount.replace(/[€%]/, ''))
  }
}

// One card with five names, discounts, a coupon, a pack, and a new item
// bought in a package.
async function bigCart(tag) {
  const box = await homeItem(`Snack Box ${tag}`, { names: [`Corn Snack ${tag}`, `Paprika Waves ${tag}`] })
  const cards = [await card(`Corn Snack ${tag}`, { quantity: 2, price: 3.1, item: box.id }), await card(`Olive Jar ${tag}`, { unit: 'pack', quantity: 2, price: 7.35 }), await card(`Lemon ${tag}`, { price: 0.35 })]
  const store = await shop(`Corner ${tag}`)
  await reload()
  return { box, cards, store }
}
async function typeBig(tag, { store }) {
  const main = `Corn Snack ${tag}`
  typeIn('Shopping day', '05/11/2026')
  typeIn('Bought at', store)
  typeIn(`Discount for ${main}`, '10')
  addLine(2, main, { name: `Paprika Waves ${tag}`, quantity: '1', total: '1.99' })
  addLine(3, main, { name: `Cheese Rings ${tag}`, quantity: '3', total: '4,47', discount: '€0.5' })
  addLine(4, main, { name: `Party Mix ${tag}`, quantity: '2', unit: 'pack', total: '9.59', discount: '15%' })
  typeIn(`pcs per pack for ${line(4, main)}`, '6')
  addLine(5, main, { name: `Salted Stars ${tag}`, total: '0.89' })
  const question = screen.getByRole('radiogroup', { name: new RegExp(`Olive Jar ${tag}`) })
  fireEvent.click(within(question).getByRole('radio', { name: 'pcs' }))
  typeIn(`pcs per pack for Olive Jar ${tag}`, '4')
  typeIn('Purchase discount', '7')
}

beforeAll(async () => {
  db = await householdDatabase()
  const api = postgrest({
    db: () => db,
    before: async (call) => {
      requests.push(call)
      return answer?.(call)
    },
  })
  const channel = () => {
    const ch = { handlers: [] }
    ch.on = (_type, filter, cb) => (ch.handlers.push({ table: filter?.table, cb }), ch)
    ch.subscribe = () => (channels.push(ch), ch)
    return ch
  }
  Object.assign(supabase, { ...api, channel, storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: 'about:blank' }, error: null }) }) } })
  await rows(`insert into household_settings (key, value) values ('ai_suggestions', $1), ('confirm_drafts_of_someone_else', $1) on conflict (key) do update set value = excluded.value`, [AI])
}, 180000)

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  cleanup()
  answer = null
  requests = []
  setOnlineForTest(true)
  devices.splice(0).forEach((sync) => sync.stop())
  memories.clear()
  await confirmDraft.flush()
  getToasts().forEach((t) => dismissToast(t.id))
  vi.restoreAllMocks()
  // Other settings were never touched, whatever the case did.
  expect(await rows(`select key, value from household_settings where key not like 'confirm\\_draft:%' order by key`)).toEqual([
    { key: 'ai_suggestions', value: AI },
    { key: 'confirm_drafts_of_someone_else', value: AI },
  ])
  // An empty cart and no draft for the next case.
  await rows(`update grocery_items set completed = true, in_cart = false where not completed`)
  await rows(`delete from household_settings where key like 'confirm\\_draft:%'`)
  await realtime()
  await reload()
})
afterAll(async () => {
  confirmDraft.stop()
  await db.close()
})

describe('the draft survives closing the screen and loading the app again', () => {
  it('one card with 5 names, discounts, a coupon, a pack and a new item: closed, opened, reloaded, on another device → every field and the total the same', async () => {
    const cart = await bigCart('K1')
    const a = device('A')
    const view = await open(a.sync)
    await typeBig('K1', cart)
    const before = everything()
    expect(before.fields.filter(([label]) => /^Name of/.test(label))).toHaveLength(7)
    expect(confirmButton().disabled).toBe(false)
    await waitFor(() => expect(status()).toBe('Draft saved on all devices'))
    await realtime()
    expect(everything()).toEqual(before)
    await close(view, a.sync)

    const again = await open(a.sync)
    expect(everything()).toEqual(before)
    // Long enough for the last prices to be looked up: nothing changes.
    await act(() => new Promise((r) => setTimeout(r, 700)))
    expect(everything()).toEqual(before)
    await close(again, a.sync)

    // The app loaded again, and another device.
    for (const name of ['A', 'B']) {
      const view = await open(device(name).sync)
      expect(everything()).toEqual(before)
      view.unmount()
    }
  })

  it('half-typed and wrong numbers and dates stay as typed and still lock Confirm; quantity and total typed just before closing are on the card', async () => {
    const [x, y] = [await card('Pear K2', { price: 1.5 }), await card('Plum K2', { price: 0.8 })]
    await reload()
    const a = device()
    const view = await open(a.sync)
    typeIn('Quantity of Pear K2', '1,2,3')
    typeIn('Shopping day', '05/1')
    typeIn('Quantity of Plum K2', '3')
    typeIn('Total for Plum K2', '2.55')
    // No blur, as on an iPhone.
    await close(view, a.sync)
    expect((await rows('select quantity, price, price_qty from grocery_items where id = $1', [y.id]))[0]).toMatchObject({ quantity: 3, price: 2.55, price_qty: 3 })
    expect((await rows('select quantity from grocery_items where id = $1', [x.id]))[0].quantity).toBe(1)

    await open(device('B').sync)
    expect(field('Quantity of Pear K2').value).toBe('1,2,3')
    expect(field('Shopping day').value).toBe('05/1')
    expect(field('Total for Plum K2').value).toBe('2.55')
    expect(confirmButton().disabled).toBe(true)
    expect(screen.getByText('Fix the numbers in red above to confirm.', { exact: false })).toBeTruthy()
    expect(screen.getByText('Fix the date (DD/MM/YYYY) above to confirm.', { exact: false })).toBeTruthy()
    typeIn('Quantity of Pear K2', '2')
    typeIn('Shopping day', '05/11/2026')
    expect(confirmButton().disabled).toBe(false)
  })

  it('the app going to the background saves at once, without leaving the field', async () => {
    const c = await card('Fig K3')
    await reload()
    const a = device()
    await open(a.sync)
    typeIn('Name of Fig K3', 'Black Fig K3')
    typeIn('Total for Fig K3', '4.20')
    act(() => void window.dispatchEvent(new Event('pagehide')))
    await act(() => a.sync.flush())
    expect((await rows('select price from grocery_items where id = $1', [c.id]))[0].price).toBe(4.2)
    expect((await draftRows(cardKey(c.id, 'name')))[0].value.v).toBe('Black Fig K3')
  })

  it('a total typed by hand never changes when the screen opens again, whatever its name last cost', async () => {
    const jam = await homeItem('Jam Shelf K4', { names: ['Plum Jam K4', 'Fig Jam K4'] })
    await rows(`insert into orders (item_name, quantity, unit, price, order_date, status) values ('Fig Jam K4', 1, 'pcs', 5.55, '2026-10-20', 'arrived'), ('Rose Jam K4', 1, 'pcs', 6.66, '2026-10-20', 'arrived')`)
    await card('Plum Jam K4', { price: 2, item: jam.id })
    await reload()
    const a = device()
    const view = await open(a.sync)
    // A name with a last price fills it in; typed by hand it stays.
    typeIn('Name of Plum Jam K4', 'Fig Jam K4')
    await waitFor(() => expect(field('Total for Plum Jam K4').value).toBe('5.55'))
    typeIn('Total for Plum Jam K4', '3.33')
    addLine(2, 'Plum Jam K4', { name: 'Rose Jam K4', total: '4.44' })
    const before = everything()
    await close(view, a.sync)
    await open(device('B').sync)
    await act(() => new Promise((r) => setTimeout(r, 900)))
    expect(everything()).toEqual(before)
    expect(field('Total for Plum Jam K4').value).toBe('3.33')
    expect(field(`Total for ${line(2, 'Plum Jam K4')}`).value).toBe('4.44')
  })

  it('a total filled in from the last price stays too, and is not on the card before Confirm', async () => {
    const tea = await homeItem('Tea Shelf K5', { names: ['Mint Tea K5', 'Rose Tea K5'] })
    await rows(`insert into orders (item_name, quantity, unit, price, order_date, status) values ('Rose Tea K5', 1, 'pcs', 3.21, '2026-10-20', 'arrived')`)
    const c = await card('Mint Tea K5', { price: 2, item: tea.id })
    await reload()
    const a = device()
    const view = await open(a.sync)
    typeIn('Name of Mint Tea K5', 'Rose Tea K5')
    await waitFor(() => expect(field('Total for Mint Tea K5').value).toBe('3.21'))
    await close(view, a.sync)
    expect((await rows('select price from grocery_items where id = $1', [c.id]))[0].price).toBe(2)
    // Its last price can't be read now: the total is not emptied.
    answer = (call) => (call.table === 'shopping_trip_items' ? { data: null, error: { message: 'Failed to fetch' } } : undefined)
    await open(device('B').sync)
    await act(() => new Promise((r) => setTimeout(r, 700)))
    expect(field('Total for Mint Tea K5').value).toBe('3.21')
    // Back to the card's own name: its own price again.
    typeIn('Name of Mint Tea K5', 'Mint Tea K5')
    await waitFor(() => expect(field('Total for Mint Tea K5').value).toBe('2.00'))
  })
})

describe('two devices', () => {
  const two = async () => {
    const [a, b] = [device('A'), device('B')]
    for (const d of [a, b]) {
      d.sync.subscribe(() => {})
      await d.sync.open()
    }
    return [a, b]
  }
  const seen = (d, id) => d.sync.getSnapshot().draft.cards.get(id)

  it('different fields are both kept; the same field: the last one, on both', async () => {
    const { id } = await card('Bread K6')
    const [a, b] = await two()
    a.sync.put(cardKey(id, 'name'), 'Rye Bread')
    b.sync.put(cardKey(id, 'discount'), { kind: 'percent', text: '5' })
    await Promise.all([a.sync.flush(), b.sync.flush()])
    await realtime()
    for (const d of [a, b]) expect(seen(d, id)).toMatchObject({ name: 'Rye Bread', discount: { kind: 'percent', text: '5' } })
    a.sync.put(cardKey(id, 'name'), 'First')
    await a.sync.flush()
    b.sync.put(cardKey(id, 'name'), 'Last')
    await b.sync.flush()
    await realtime()
    for (const d of [a, b]) expect(seen(d, id).name).toBe('Last')
  })

  it('a removed line never comes back, however late the other device writes', async () => {
    const { id } = await card('Cake K7')
    const [a, b] = await two()
    a.sync.putAll([
      [lineKey(id, 'l1', 'line'), { pos: 1, unit: 'pcs' }],
      [lineKey(id, 'l1', 'name'), 'Sponge'],
    ])
    await a.sync.flush()
    await realtime()
    expect(seen(b, id).lines).toHaveLength(1)
    // B is still typing in it while A removes it.
    b.sync.put(lineKey(id, 'l1', 'name'), 'Sponge cake')
    a.sync.removeAll([linePrefix(id, 'l1')], [[goneKey(id, 'l1'), true]])
    await a.sync.flush()
    b.sync.put(lineKey(id, 'l1', 'line'), { pos: 1, unit: 'pcs' })
    await b.sync.flush()
    await realtime()
    for (const d of [a, b]) expect(seen(d, id).lines).toEqual([])
    const c = device('C')
    c.sync.subscribe(() => {})
    await c.sync.open()
    expect(seen(c, id).lines).toEqual([])
  })

  it('the echo of an older write never changes a field being typed', async () => {
    const { id } = await card('Rice K8')
    const [a, b] = await two()
    const key = cardKey(id, 'name')
    a.sync.put(key, 'Ri')
    await a.sync.flush()
    // Its echo is still on the way while more is typed.
    a.sync.put(key, 'Rice wh')
    await realtime()
    expect(seen(a, id).name).toBe('Rice wh')
    await a.sync.flush()
    a.sync.put(key, 'Rice white')
    await a.sync.flush()
    await realtime()
    for (const d of [a, b]) expect(seen(d, id).name).toBe('Rice white')
  })

  it('the other device sees each change on the open screen, and the search goes on as it was', async () => {
    const nuts = await homeItem('Nut Drawer K9', { names: ['Salty Nuts K9'] })
    const c = await card('Salty Nuts K9', { price: 2, item: nuts.id })
    await card('Lime K9', { price: 0.4 })
    await reload()
    const [a, b] = await two()
    await open(b.sync)
    typeIn('Search this purchase…', 'salty')
    expect(screen.getByText('1 of 2 shown — the total counts all 2.')).toBeTruthy()
    a.sync.putAll([
      [tripKey('coupon'), { kind: 'amount', text: '1' }],
      [cardKey(c.id, 'name'), 'Sweet Nuts K9'],
      [lineKey(c.id, 'l1', 'line'), { pos: 1, unit: 'pcs' }],
      [lineKey(c.id, 'l1', 'name'), 'Smoky Nuts K9'],
      [lineKey(c.id, 'l1', 'total'), { text: '3.00', edited: true, auto: false, per: null }],
    ])
    await a.sync.flush()
    await realtime()
    expect(field('Name of Salty Nuts K9').value).toBe('Sweet Nuts K9')
    expect(field(`Total for ${line(2, 'Salty Nuts K9')}`).value).toBe('3.00')
    expect(field('Purchase discount').value).toBe('1')
    expect(total()).toBe('€4.40')
    // Still the same card shown; a new search text looks at the new names.
    expect(screen.getByText('1 of 2 shown — the total counts all 2.')).toBeTruthy()
    typeIn('Search this purchase…', 'smoky')
    expect(screen.getByText('1 of 2 shown — the total counts all 2.')).toBeTruthy()
    // A quantity and total typed on the other device, too.
    await rows('update grocery_items set price = 9, price_qty = 1 where id = $1', [c.id])
    await realtime()
    expect(field('Total for Salty Nuts K9').value).toBe('9.00')
  })

  it('a field that is focused keeps what is typed there until it is left, then shows the last one', async () => {
    const c = await card('Salt K10')
    await reload()
    const [a, b] = await two()
    await open(b.sync)
    const input = field('Name of Salt K10')
    act(() => input.focus())
    fireEvent.change(input, { target: { value: 'Sea sa' } })
    await act(() => b.sync.flush())
    await realtime()
    a.sync.put(cardKey(c.id, 'name'), 'Rock salt')
    await a.sync.flush()
    await realtime()
    expect(input.value).toBe('Sea sa')
    act(() => input.blur())
    await waitFor(() => expect(input.value).toBe('Rock salt'))
  })
})

describe('without signal, and when it is refused', () => {
  it('stays on the screen and on this device (also when the app is loaded again), says so without a toast, and goes out once online', async () => {
    const c = await card('Honey K11', { price: 4 })
    await reload()
    const a = device('A')
    const view = await open(a.sync)
    act(() => setOnlineForTest(false))
    typeIn('Name of Honey K11', 'Acacia Honey K11')
    typeIn('Discount for Honey K11', '20')
    typeIn('Total for Honey K11', '5')
    fireEvent.blur(field('Total for Honey K11'))
    expect(status()).toBe('Not saved yet — offline')
    expect(total()).toBe('€4.00')
    view.unmount()
    expect(getToasts()).toEqual([])
    expect(await draftRows()).toEqual([])
    expect(a.saved().map((op) => op.type)).toContain('card')
    a.sync.stop()

    // The app loaded again, still without signal.
    const again = device('A')
    await open(again.sync)
    expect(field('Name of Honey K11').value).toBe('Acacia Honey K11')
    expect(field('Total for Honey K11').value).toBe('5.00')
    expect(total()).toBe('€4.00')
    act(() => setOnlineForTest(true))
    act(() => again.sync.online())
    await waitFor(() => expect(status()).toBe('Draft saved on all devices'))
    expect((await rows('select price from grocery_items where id = $1', [c.id]))[0].price).toBe(5)
    expect((await draftRows(cardPrefix(c.id))).map((r) => r.value.v)).toContain('Acacia Honey K11')
    expect(getToasts()).toEqual([])
  })

  it('a draft that waits never holds back the reload of the other lists', async () => {
    const c = await card('Oat K12')
    await reload()
    const a = device()
    a.sync.subscribe(() => {})
    await a.sync.open()
    answer = (call) => (call.table === 'household_settings' && call.op === 'upsert' ? { data: null, error: { message: 'Failed to fetch' } } : undefined)
    a.sync.put(cardKey(c.id, 'name'), 'Oats')
    await a.sync.flush()
    expect(a.sync.getSnapshot().status).toBe('offline')
    await rows(`update grocery_items set name = 'Oat bag K12' where id = $1`, [c.id])
    await reload()
    expect(stores.groceryStore.getSnapshot().rows.find((g) => g.id === c.id).name).toBe('Oat bag K12')
    expect(getToasts()).toEqual([])
  })

  it('refused: one clear toast, however often it is tried again; kept, and sent later', async () => {
    const c = await card('Nut K13')
    const a = device()
    a.sync.subscribe(() => {})
    await a.sync.open()
    answer = (call) => (call.table === 'household_settings' && call.op === 'upsert' ? { data: null, error: { message: 'permission denied', code: '42501' } } : undefined)
    a.sync.put(cardKey(c.id, 'name'), 'Walnut')
    for (let i = 0; i < 3; i++) await a.sync.flush()
    expect(getToasts().map((t) => t.message)).toEqual([DRAFT_SAVE_ERROR])
    getToasts().forEach((t) => dismissToast(t.id))
    await a.sync.flush()
    expect(getToasts()).toEqual([])
    expect(a.sync.getSnapshot()).toMatchObject({ status: 'refused' })
    expect(a.sync.getSnapshot().draft.cards.get(c.id).name).toBe('Walnut')
    answer = null
    await a.sync.flush()
    expect((await draftRows()).map((r) => r.value.v)).toEqual(['Walnut'])
  })
})

describe('what is left over from an earlier purchase', () => {
  const old = '2026-11-01T08:00:00Z'
  const put = (key, v, at = old) => rows(`insert into household_settings (key, value, updated_at) values ($1, $2, $3)`, [key, { v, w: 'x:1' }, at])

  it('is deleted when the screen opens: a bought or deleted card, and the store of a purchase made before every card came in; a card out of the cart keeps its own', async () => {
    const inCart = await card('Kiwi K14')
    const out = await card('Date K14', { inCart: false })
    const bought = await card('Leek K14')
    await rows('update grocery_items set completed = true, in_cart = false where id = $1', [bought.id])
    for (const id of [inCart.id, out.id, bought.id, crypto.randomUUID()]) await put(cardKey(id, 'name'), 'typed before')
    await put(tripKey('shop'), crypto.randomUUID())
    await reload()
    await open(device().sync)
    expect((await draftRows()).map((r) => r.key).sort()).toEqual([cardKey(inCart.id, 'name'), cardKey(out.id, 'name')].sort())
    // Out of the cart: not on the screen, not counted; back in: as typed.
    expect(screen.queryByLabelText('Name of Date K14')).toBeNull()
    await rows('update grocery_items set in_cart = true where id = $1', [out.id])
    await realtime()
    expect(field('Name of Date K14').value).toBe('typed before')
  })

  it('stays when one card was already in the cart then, or when the database could not be read', async () => {
    const c = await card('Mango K15')
    await put(tripKey('coupon'), { kind: 'amount', text: '1' }, new Date(Date.parse(c.cart_added_at) + 1000).toISOString())
    await card('Melon K15')
    await put(cardKey(crypto.randomUUID(), 'name'), 'left over')
    answer = (call) => (call.table === 'household_settings' && call.op === 'select' ? { data: null, error: { message: 'Failed to fetch' } } : undefined)
    const a = device()
    a.sync.subscribe(() => {})
    await a.sync.open()
    expect(a.sync.getSnapshot().ready).toBe(false)
    expect(await draftRows()).toHaveLength(2)
    answer = null
    await a.sync.open()
    await waitFor(() => expect(a.sync.getSnapshot().ready).toBe(true))
    expect((await draftRows()).map((r) => r.key)).toEqual([tripKey('coupon')])
  })
})

describe('"Clear draft"', () => {
  it('asks, then takes away what was typed on all devices; the cards stay in the cart with their price', async () => {
    const cart = await bigCart('K16')
    const a = device('A')
    await open(a.sync)
    expect(screen.queryByRole('button', { name: 'Clear draft' })).toBeNull()
    const clean = everything()
    await typeBig('K16', cart)
    fireEvent.click(screen.getByRole('button', { name: 'Clear draft' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('Receipt photos stay in Receipts.')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear draft' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Clear draft' })).toBeNull())
    await act(() => a.sync.flush())
    expect(everything()).toEqual(clean)
    expect(await draftRows()).toEqual([])
    expect((await rows('select name from grocery_items where in_cart and not completed')).length).toBe(3)
  })
})

// What a purchase left in the database, without ids and times.
async function purchase(tripId) {
  const [trip] = await rows('select trip_date::text, total::float, shop_id, paid_by, coupon_kind, coupon_value::float, coupon_total::float from shopping_trips where id = $1', [tripId])
  const lines = await rows(
    `select position, name, quantity::float, unit, list_total::float, line_total::float, item_discount_kind, item_discount_value::float, coupon_share::float, stock_added::float, stock_unit, pantry_item_id is not null as home
     from shopping_trip_items where trip_id = $1 order by position`,
    [tripId]
  )
  const expenses = await rows('select description, amount::float, paid_by, shop_id, expense_date::text from expenses where trip_id = $1 order by description, amount', [tripId])
  return { trip, lines, expenses }
}
const stockOf = (tag) => rows(`select name, unit, current_stock::float, (select array_agg(n ->> 'name' order by n ->> 'name') from jsonb_array_elements(names) n) as names from pantry_items where name like $1 order by name`, [`%${tag}`])
const lastTrip = async () => (await rows('select id from shopping_trips order by created_at desc limit 1'))[0].id
async function pressConfirm() {
  const closed = vi.fn()
  cleanup()
  await open(confirmDraft, { onClose: closed })
  const shown = total()
  expect(confirmButton().disabled).toBe(false)
  fireEvent.click(confirmButton())
  await waitFor(() => expect(closed).toHaveBeenCalled())
  cleanup()
  await confirmDraft.flush()
  await realtime()
  await reload()
  return { shown, tripId: await lastTrip() }
}

describe('Confirm', () => {
  it('two trips: "Not in this trip" stays in the cart with what was typed on it, the first store and coupon are not carried over', async () => {
    const [first, second] = [await shop('First K17'), await shop('Second K17')]
    const [a1, a2, b1] = [await card('Apple K17', { price: 2 }), await card('Pear K17', { price: 3 }), await card('Cloth K17', { price: 6 })]
    await reload()
    const view = await open(confirmDraft)
    typeIn('Bought at', first)
    typeIn('Purchase discount', '1')
    typeIn('Discount for Cloth K17', '50')
    const box = field('Name of Cloth K17').closest('.p-3')
    fireEvent.click(within(box).getByRole('checkbox'))
    expect(total()).toBe('€4.00')
    await close(view, confirmDraft)
    const one = await pressConfirm()
    expect(one.shown).toBe('€4.00')
    const saved = await purchase(one.tripId)
    expect(saved.trip).toMatchObject({ total: 4, shop_id: first })
    expect(saved.lines.map((l) => l.name)).toEqual([a1.name, a2.name])
    // Only the card left keeps its draft, without the mark.
    expect((await draftRows()).map((r) => [r.key, r.value.v])).toEqual([[cardKey(b1.id, 'discount'), { kind: 'percent', text: '50' }]])

    await open(confirmDraft)
    expect(field('Bought at').value).toBe('')
    expect(within(field('Name of Cloth K17').closest('.p-3')).getByRole('checkbox').checked).toBe(true)
    typeIn('Bought at', second)
    await act(() => confirmDraft.flush())
    const two = await pressConfirm()
    expect((await purchase(two.tripId)).trip).toMatchObject({ total: 3, shop_id: second, coupon_kind: null })
    expect(await draftRows()).toEqual([])
  })

  it('refused: the draft stays whole', async () => {
    await card('Soap K18', { price: 2 })
    await reload()
    await open(confirmDraft)
    typeIn('Discount for Soap K18', '10')
    await act(() => confirmDraft.flush())
    const before = await draftRows()
    const shown = everything()
    answer = (call) => (call.rpc === 'confirm_shopping_trip' ? { data: null, error: { message: 'refused' } } : undefined)
    fireEvent.click(confirmButton())
    await waitFor(() => expect(getToasts().some((t) => t.tone === 'error')).toBe(true))
    await waitFor(() => expect(confirmButton().disabled).toBe(false))
    expect(await draftRows()).toEqual(before)
    expect(everything().fields).toEqual(shown.fields)
  })
})

describe('"Reopen purchase" and "Undo" of a SHOP purchase', () => {
  it('Confirm → Reopen → Confirm again: the screen, total, stock, expenses, names and order as the first time', async () => {
    const cart = await bigCart('K19')
    const view = await open(confirmDraft)
    await typeBig('K19', cart)
    const typed = everything()
    await close(view, confirmDraft)
    const first = await pressConfirm()
    const saved = await purchase(first.tripId)
    const stock = await stockOf('K19')
    expect(first.shown).toBe(`€${saved.trip.total.toFixed(2)}`)
    expect(saved.lines).toHaveLength(7)
    expect(saved.trip.coupon_total).toBe(7)
    expect(await draftRows()).toEqual([])

    // Another card is in the cart meanwhile: the reopened ones go behind it.
    const other = await card('Early K19', { price: 1 })
    expect((await reopenTrip(first.tripId)).error).toBeNull()
    await realtime()
    expect(getToasts().filter((t) => t.tone === 'error')).toEqual([])
    const order = (await rows('select name from grocery_items where in_cart and not completed order by cart_added_at')).map((r) => r.name)
    expect(order).toEqual(['Early K19', ...cart.cards.map((c) => c.name)])
    expect(new Set((await rows('select cart_added_at from grocery_items where in_cart and not completed')).map((r) => String(new Date(r.cart_added_at).getTime()))).size).toBe(4)
    await rows('delete from grocery_items where id = $1', [other.id])
    await realtime()

    await open(confirmDraft)
    expect(total()).toBe(first.shown)
    const back = everything()
    const typedIn = ({ fields }) => fields.filter(([label]) => !/^Total for/.test(label))
    expect(typedIn(back)).toEqual(typedIn(typed))
    expect(back.fields.filter(([l]) => /^Total for/.test(l)).map(([l, v]) => [l, Number(v.replace(',', '.'))])).toEqual(typed.fields.filter(([l]) => /^Total for/.test(l)).map(([l, v]) => [l, Number(v.replace(',', '.'))]))
    // The names of last time have a last price now: no total moves.
    await act(() => new Promise((r) => setTimeout(r, 700)))
    expect(everything()).toEqual(back)

    const second = await pressConfirm()
    expect(second.tripId).not.toBe(first.tripId)
    expect(await purchase(second.tripId)).toEqual(saved)
    expect(await stockOf('K19')).toEqual(stock)
    expect(await draftRows()).toEqual([])
  })

  it('"Undo" in the toast does the same', async () => {
    const c = await card('Tuna K20', { price: 3 })
    await reload()
    const view = await open(confirmDraft)
    typeIn('Discount for Tuna K20', '10')
    typeIn('Name of Tuna K20', 'Tuna in oil K20')
    await close(view, confirmDraft)
    await pressConfirm()
    const undo = getToasts().find((t) => t.action?.label === 'Undo')
    await act(async () => void (await runToastAction(undo.id)))
    await realtime()
    await open(confirmDraft)
    expect(field('Name of Tuna K20').value).toBe('Tuna in oil K20')
    expect(field('Discount for Tuna K20').value).toBe('10')
    expect(total()).toBe('€2.70')
    expect((await draftRows(cardPrefix(c.id))).length).toBeGreaterThan(0)
  })

  it('what is already typed for the cart stays, on the other card and for the purchase, and is told', async () => {
    const [shopA, shopB] = [await shop('Old K21'), await shop('New K21')]
    await card('Beans K21', { price: 2 })
    await reload()
    const view = await open(confirmDraft)
    typeIn('Bought at', shopA)
    typeIn('Discount for Beans K21', '50')
    await close(view, confirmDraft)
    const { tripId } = await pressConfirm()
    const other = await card('Corn K21', { price: 1 })
    await realtime()
    const next = await open(confirmDraft)
    typeIn('Bought at', shopB)
    typeIn('Discount for Corn K21', '30')
    await close(next, confirmDraft)
    expect((await reopenTrip(tripId)).error).toBeNull()
    await realtime()
    expect(getToasts().map((t) => t.message)).toContain('The store already typed for this cart was kept — check it before you confirm.')
    await open(confirmDraft)
    expect(field('Bought at').value).toBe(shopB)
    expect(field('Discount for Corn K21').value).toBe('30')
    expect(field('Discount for Beans K21').value).toBe('50')
    expect((await draftRows(cardPrefix(other.id))).map((r) => r.value.v)).toEqual([{ kind: 'percent', text: '30' }])
  })

  it('the draft cannot be filled in: the Reopen stays, and a toast says what to type again', async () => {
    const cart = await bigCart('K22')
    const view = await open(confirmDraft)
    await typeBig('K22', cart)
    await close(view, confirmDraft)
    const { tripId } = await pressConfirm()
    answer = (call) => (call.table === 'household_settings' && call.op === 'select' ? { data: null, error: { message: 'refused' } } : undefined)
    expect((await reopenTrip(tripId)).error).toBeNull()
    expect(await rows('select id from shopping_trips where id = $1', [tripId])).toEqual([])
    const said = getToasts().filter((t) => t.tone === 'error').map((t) => t.message)
    expect(said.find((m) => m.includes("couldn't be filled in again"))).toBe(
      `The items are back in the cart, but what was typed for this purchase couldn't be filled in again. Type again: the shopping day, the store, the coupon, the discounts and the lines added with "Add another name" (Paprika Waves K22, Cheese Rings K22, Party Mix K22, Salted Stars K22).`
    )
    expect((await rows('select id from grocery_items where in_cart and not completed')).length).toBe(3)
  })

  it('a MONEY purchase is undone as before: no draft is read or written', async () => {
    const c = await card('Rope K23', { price: 2 })
    await reload()
    const { tripId } = await pressConfirm()
    requests = []
    expect((await reopenTrip(tripId, null, 'money')).error).toBeNull()
    expect(requests.filter((r) => r.table === 'household_settings' && r.op !== 'select')).toEqual([])
    expect(requests.filter((r) => ['shopping_trips', 'receipt_photos'].includes(r.table) && r.single)).toEqual([])
    expect(await draftRows(cardPrefix(c.id))).toEqual([])
  })

  it('attached receipt photos come back too', async () => {
    await card('Peas K24', { price: 2 })
    await card('Leaf K24', { price: 1, payer: P2 })
    const photo = (await rows(`insert into receipt_photos (receipt_date, path) values ('2026-11-07', 'x/made-up.jpg') returning id`))[0].id
    await reload()
    const view = await open(confirmDraft)
    act(() => confirmDraft.put(`${DRAFT_PREFIX}p:photo:${photo}`, 1))
    await waitFor(() => expect(screen.getByLabelText('Remove this receipt photo')).toBeTruthy())
    await close(view, confirmDraft)
    const { tripId } = await pressConfirm()
    expect((await rows('select trip_id from receipt_photos where id = $1', [photo]))[0].trip_id).toBe(tripId)
    expect((await reopenTrip(tripId)).error).toBeNull()
    await realtime()
    await reload()
    await open(confirmDraft)
    expect(screen.getByLabelText('Remove this receipt photo')).toBeTruthy()
  })
})
