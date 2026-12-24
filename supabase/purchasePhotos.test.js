// @vitest-environment jsdom
// Plan 9T (K320, K323): a MONEY purchase and its receipt photos go, come and
// come back together, whatever request of the way gets lost. Every action runs
// once for each of its requests, with that request (or only its answer) lost,
// alone or with everything after it. The real hooks over the real SQL
// (PGlite); a trigger of this test catches every photo that is without a
// purchase, even for a moment. Every name, price and photo is made up.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { householdDatabase } from './household.fixture'
import { postgrest } from './postgrest.fixture'
import { fakeStorage } from './storage.fixture'

vi.mock('../src/lib/supabaseClient', () => ({ supabase: {} }))
vi.setConfig({ testTimeout: 180000, hookTimeout: 180000 })
const { supabase } = await import('../src/lib/supabaseClient')
const { deleteExpenses, saveExpenseWithPhotos } = await import('../src/hooks/useExpenses')
const { recordMoneyPurchase, reopenTrip } = await import('../src/hooks/usePurchase')
const { splitPurchase } = await import('../src/hooks/useMerge')
const { settleOwedPhotos } = await import('../src/hooks/purchasePhotos')
const { owedEntries } = await import('../src/lib/owedPhotos')
const { dismissToast, getToasts, runToastAction } = await import('../src/lib/feedback')
const { ACCOUNT_OPTIONS } = await import('../src/lib/payers')

const [P1] = ACCOUNT_OPTIONS.map((o) => o.value)
const DAY = '2026-11-07'
const LOST = { data: null, error: { message: 'Failed to fetch' } }

let db
let api
const rows = async (sql, params) => (await db.query(sql, params)).rows
const one = async (sql, params) => (await rows(sql, params))[0]

// ── The connection ──
// `at`: which request (from 1) is lost; `answer`: it arrives, only its answer
// doesn't; `rest`: everything after it is lost too.
let cut = null
let count = 0
async function send(run) {
  count += 1
  const lost = cut && (count === cut.at || (cut.rest && count > cut.at))
  if (!lost) return run()
  if (cut.answer && count === cut.at) await run()
  return LOST
}
const storage = fakeStorage()
const wrapped = {
  from: (table) => {
    const builder = api.from(table)
    const { then } = builder
    builder.then = (resolve, reject) => send(() => new Promise((ok, no) => then(ok, no))).then(resolve, reject)
    return builder
  },
  rpc: (name, args) => send(() => api.rpc(name, args)),
  storage: { from: () => ({ ...storage.from(), remove: (paths) => send(() => storage.from().remove(paths)) }) },
}

beforeAll(async () => {
  db = await householdDatabase()
  api = postgrest({ db: () => db })
  await db.exec(`
    reset role;
    create table alone_log (id uuid);
    grant all on alone_log to authenticated;
    create function log_alone() returns trigger language plpgsql as $f$
    begin
      if new.trip_id is null then insert into alone_log values (new.id); end if;
      return null;
    end $f$;
    create trigger log_alone after insert or update on receipt_photos for each row execute function log_alone();
    set role authenticated;
  `)
  const ch = { on: () => ch, subscribe: () => ch }
  Object.assign(supabase, { ...wrapped, channel: () => ch, removeChannel: () => {} })
}, 180000)
const clean = async () => {
  cut = null
  getToasts().forEach((t) => dismissToast(t.id))
  localStorage.clear()
  for (const table of ['receipt_photos', 'orders', 'grocery_items', 'shopping_trip_items', 'expenses', 'shopping_trips', 'stock_logs', 'pantry_items', 'alone_log']) await rows(`delete from ${table}`)
  storage.files.clear()
}
beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}))
afterEach(async () => {
  await clean()
  vi.restoreAllMocks()
})
afterAll(() => db.close())

const file = (path) => storage.files.set(path, { size: 1, created_at: new Date().toISOString() })
const formPhoto = () => {
  const id = crypto.randomUUID()
  file(`${DAY}/${id}.jpg`)
  return { id, path: `${DAY}/${id}.jpg`, content_type: 'image/jpeg', file_name: 'receipt.jpg', receipt_date: DAY }
}
const photoOn = async (tripId) => {
  const { id, path } = formPhoto()
  await rows('insert into receipt_photos (id, receipt_date, trip_id, path) values ($1, $2, $3, $4)', [id, DAY, tripId, path])
}
const line = ([name, price]) => ({ name, line_total: price, list_total: price, quantity: 1, unit: 'pcs', price, price_qty: 1, price_unit: 'pcs', payer: P1, category_id: null, expense_category_id: null, durable: true })
const payloadOf = (id, source, ...items) => ({ id, trip_date: DAY, confirmed_at: `${DAY}T10:00:00Z`, source, shop_id: null, paid_by: P1, photo_ids: [], items: items.map(line) })
async function purchase(source, ...items) {
  const id = crypto.randomUUID()
  const payload = payloadOf(id, source, ...items)
  if (source === 'shop') {
    for (const item of payload.items) {
      item.grocery_item_id = (await one(`insert into grocery_items (name, quantity, unit, price, price_qty, price_unit, category_id, payer, in_cart, cart_added_at) values ($1, 1, 'pcs', $2, 1, 'pcs', 'misc', $3, true, now()) returning id`, [item.name, item.price, P1])).id
    }
  }
  expect((await api.rpc('confirm_shopping_trip', { payload })).error).toBeNull()
  await photoOn(id)
  await photoOn(id)
  return id
}
const single = async (name, amount, extra = {}) => {
  const row = { amount, description: name, paid_by: P1, expense_date: DAY, ...extra }
  const { data } = await api.from('expenses').insert([row]).select()
  return data[0]
}
async function mergedPurchase(...items) {
  const ids = []
  for (const [name, amount] of items) ids.push((await single(name, amount)).id)
  const id = crypto.randomUUID()
  expect((await api.rpc('merge_expenses_into_purchase', { payload: { id, expense_ids: ids, shop_id: null } })).error).toBeNull()
  await photoOn(id)
  await photoOn(id)
  return id
}

const all = async () => ({
  trips: await rows('select * from shopping_trips order by id'),
  lines: await rows('select * from shopping_trip_items order by id'),
  expenses: await rows('select * from expenses order by id'),
  photos: await rows('select * from receipt_photos order by id'),
})
const settle = async () => {
  cut = null
  await vi.waitFor(async () => {
    await settleOwedPhotos()
    expect(owedEntries()).toEqual([])
  })
}
const never = async () => expect(await rows('select * from alone_log')).toEqual([])
const filesOfRows = async () => {
  for (const { path } of await rows('select path from receipt_photos')) expect(storage.files.has(path), 'a photo lost its file').toBe(true)
}

// Runs `test(cutHere)` for every request `run` makes, in the four ways.
async function everyCut({ start, run, check }) {
  let context = await start()
  count = 0
  await run(context)
  const requests = count
  expect(requests).toBeGreaterThan(1)
  await clean()
  for (let at = 1; at <= requests; at++) {
    for (const answer of [false, true]) {
      for (const rest of [false, true]) {
        const way = `request ${at} of ${requests}${answer ? ', only its answer' : ''}${rest ? ', and all after it' : ''}`
        context = await start()
        count = 0
        cut = { at, answer, rest }
        await run(context)
        try {
          await never()
          await settle()
          await never()
          await filesOfRows()
          await check(context)
          await never()
          await filesOfRows()
        } catch (error) {
          error.message = `${way}: ${error.message}`
          throw error
        }
        await clean()
      }
    }
  }
}
const act = (text, label) => {
  const toast = getToasts().findLast((t) => t.message.includes(text) && t.action?.label === label)
  return toast ? runToastAction(toast.id) : null
}

describe('a MONEY purchase undone (K320)', () => {
  it('the purchase with all its photos, or neither', async () => {
    await everyCut({
      start: async () => {
        const id = await purchase('money', ['Test bread', 2], ['Test soap', 3])
        return { id, before: await all() }
      },
      run: ({ id }) => reopenTrip(id, null, 'money'),
      check: async ({ id, before }) => {
        const now = await all()
        if (now.trips.length) {
          expect(now).toEqual(before)
          await reopenTrip(id, null, 'money')
        }
        expect(await all()).toEqual({ trips: [], lines: [], expenses: [], photos: [] })
      },
    })
  })

  it('the files go at once, and the message says how many', async () => {
    const id = await purchase('money', ['Test bread', 2])
    await reopenTrip(id, null, 'money')
    expect(getToasts().map((t) => t.message)).toContain('Purchase undone — its expenses are deleted and HOME stock is back as before. 2 receipt photos deleted.')
    expect(storage.files.size).toBe(0)
  })

  it('a SHOP purchase reopened: its photos stay, without the purchase, as always', async () => {
    const id = await purchase('shop', ['Test bread', 2])
    await reopenTrip(id)
    expect((await rows('select trip_id from receipt_photos')).map((p) => p.trip_id)).toEqual([null, null])
    expect(storage.files.size).toBe(2)
  })
})

describe('Split of merged expenses (K320)', () => {
  const start = async () => ({ id: await mergedPurchase(['Test one', 4], ['Test two', 6]) })
  const paid = async () => (await one('select count(*)::int as n, sum(amount)::float as total from expenses'))

  it('the purchase with its photos, or single expenses and no photo', async () => {
    await everyCut({
      start,
      run: ({ id }) => splitPurchase(id),
      check: async ({ id }) => {
        expect(await paid()).toEqual({ n: 2, total: 10 })
        const now = await all()
        expect(now.photos).toHaveLength(now.trips.length * 2)
        expect(now.expenses.map((e) => e.trip_id)).toEqual(now.trips.length ? [id, id] : [null, null])
      },
    })
  })

  it('Undo, whatever gets lost: the purchase, its expenses and its photos', async () => {
    await everyCut({
      start: async () => {
        const { id } = await start()
        await splitPurchase(id)
        expect((await all()).photos).toEqual([])
        expect(getToasts().at(-1).message).toContain('2 receipt photos deleted with the purchase')
        return { id }
      },
      run: () => act('single again', 'Undo'),
      check: async ({ id }) => {
        if (!(await all()).trips.length) await act('', 'Retry')
        await settle()
        const now = await all()
        expect(await paid()).toEqual({ n: 2, total: 10 })
        expect(now.expenses.map((e) => e.trip_id)).toEqual([id, id])
        expect(now.photos.map((p) => p.trip_id)).toEqual([id, id])
      },
    })
  })

  it('one of the two taken out: the photos stay; the last one: they go, and Undo brings both back', async () => {
    const { id } = await start()
    const [a, b] = (await all()).expenses
    await splitPurchase(id, [a.id])
    expect((await all()).photos).toHaveLength(2)
    await splitPurchase(id, [b.id])
    expect(await all()).toMatchObject({ trips: [], photos: [] })
    await act('2 receipt photos deleted', 'Undo')
    const now = await all()
    expect(now.trips.map((t) => [t.id, t.source])).toEqual([[id, 'merged']])
    expect(now.photos).toHaveLength(2)
    expect(now.expenses.find((e) => e.id === b.id).trip_id).toBe(id)
    await never()
  })
})

describe('"Delete expense only" (K320, K324)', () => {
  const remove = async (name) => deleteExpenses([(await one('select id from expenses where description = $1', [name])).id], 'Expense deleted')

  it('the last expense takes the photos; Undo brings all back, whatever got lost while deleting', async () => {
    await everyCut({
      start: async () => {
        await purchase('money', ['Test bread', 2])
        return { before: await all() }
      },
      run: () => remove('Test bread').catch(() => {}),
      check: async ({ before }) => {
        const now = await all()
        // Not deleted (as far as it is known): Retry finishes it.
        if (now.expenses.length) expect(now).toEqual(before)
        if (!getToasts().some((t) => t.message.includes('Expense deleted'))) await (act('', 'Retry') ?? remove('Test bread'))
        await act('Expense deleted', 'Undo')
        await settle()
        expect(await all()).toEqual(before)
      },
    })
  })

  it('… and whatever gets lost during Undo', async () => {
    await everyCut({
      start: async () => {
        await purchase('money', ['Test bread', 2])
        const before = await all()
        await remove('Test bread')
        expect((await all()).photos).toEqual([])
        expect(getToasts().at(-1).message).toBe('Expense deleted · 2 receipt photos deleted')
        return { before }
      },
      run: () => act('Expense deleted', 'Undo'),
      check: async ({ before }) => {
        if (getToasts().some((t) => t.action?.label === 'Retry')) await act('', 'Retry')
        await settle()
        expect(await all()).toEqual(before)
      },
    })
  })

  it('another expense is left, or a SHOP purchase: the photos stay', async () => {
    await purchase('money', ['Test bread', 2], ['Test soap', 3])
    await remove('Test bread')
    expect((await all()).photos).toHaveLength(2)
    await clean()
    await purchase('shop', ['Test bread', 2])
    await remove('Test bread')
    expect((await all()).photos).toHaveLength(2)
  })

  it('merged, and the purchase undone before Undo: back once, as a single expense with its own store', async () => {
    const id = await purchase('money', ['Test bread', 2])
    const own = await single('Test merged', 4)
    expect((await api.rpc('merge_expenses_into_purchase', { payload: { trip_id: id, expense_ids: [own.id] } })).error).toBeNull()
    await remove('Test merged')
    await reopenTrip(id, null, 'money')
    await act('Expense deleted', 'Undo')
    expect(getToasts().some((t) => t.message.startsWith('"Test merged" is back as a single expense'))).toBe(true)
    expect((await all()).expenses).toEqual([own])
    await never()
  })
})

describe('"Add an expense" saved with photos (K320)', () => {
  it('one purchase with its photos, or nothing; Save again never makes it double', async () => {
    const save = ({ id, photos }, afterFailure = false) => recordMoneyPurchase({ payload: payloadOf(id, 'money', ['Test dinner', 10]), photos, afterFailure })
    await everyCut({
      start: async () => ({ id: crypto.randomUUID(), photos: [formPhoto(), formPhoto()] }),
      run: async (context) => {
        context.result = await save(context)
        // The photos follow on their own.
        await vi.waitFor(() => expect(owedEntries().every((e) => e.failed)).toBe(true))
      },
      check: async (context) => {
        if (context.result.error) {
          expect((await all()).photos).toEqual([])
          expect((await save(context, true)).error).toBeNull()
          await settle()
        }
        const now = await all()
        expect(now.trips.map((t) => t.id)).toEqual([context.id])
        expect(now.expenses.map((e) => e.amount)).toEqual([10])
        expect(now.photos.map((p) => [p.trip_id, p.receipt_date])).toEqual([[context.id, DAY], [context.id, DAY]])
      },
    })
  })

  it('the photos fail: the purchase stays, and Retry puts them on it', async () => {
    const id = crypto.randomUUID()
    count = 0
    cut = { at: 2, rest: true }
    await recordMoneyPurchase({ payload: payloadOf(id, 'money', ['Test dinner', 10]), photos: [formPhoto()] })
    await vi.waitFor(() => expect(getToasts().some((t) => t.message === "Purchase saved, but its 1 receipt photo isn't on it yet — check your connection.")).toBe(true))
    expect((await all()).trips).toHaveLength(1)
    cut = null
    await act("isn't on it yet", 'Retry')
    expect((await all()).photos.map((p) => p.trip_id)).toEqual([id])
  })
})

describe('"Edit expense" with a photo (K323)', () => {
  const valuesOf = (e, changed = {}) => ({ categoryId: e.category_id, amount: e.amount, description: e.description ?? '', paidBy: e.paid_by, expenseDate: e.expense_date, ...changed })

  it('a purchase of one line with the same expense, or the single expense as it was', async () => {
    await everyCut({
      start: async () => ({ expense: await single('Test dinner', 13.6), tripId: crypto.randomUUID(), photos: [formPhoto(), formPhoto()] }),
      run: async (context) => {
        context.result = await saveExpenseWithPhotos(context.expense.id, valuesOf(context.expense), context)
      },
      check: async (context) => {
        const { expense, tripId } = context
        const whole = async () => {
          const now = await all()
          expect(now.expenses).toEqual([{ ...expense, trip_id: tripId }])
          expect(now.trips).toMatchObject([{ id: tripId, source: 'money', total: 13.6, trip_date: DAY, paid_by: P1 }])
          expect(now.lines).toMatchObject([{ trip_id: tripId, expense_id: expense.id, line_kind: 'money', line_total: 13.6, name: 'Test dinner', quantity: null, unit: null, grocery_snapshot: {}, pantry_item_id: null }])
          expect(now.photos.map((p) => p.trip_id)).toEqual([tripId, tripId])
        }
        const now = await all()
        if (now.expenses[0].trip_id) await whole()
        else expect(now).toEqual({ trips: [], lines: [], expenses: [expense], photos: [] })
        if (context.result.error) expect((await saveExpenseWithPhotos(expense.id, valuesOf(expense), context)).error).toBeNull()
        await whole()
      },
    })
  })

  it('no description, no store, Shared with parts: every value stays; "Undo purchase" works afterwards', async () => {
    const expense = await single(null, 21, { paid_by: 'shared' })
    const tripId = crypto.randomUUID()
    expect((await saveExpenseWithPhotos(expense.id, valuesOf(expense), { tripId, photos: [formPhoto()] })).error).toBeNull()
    expect((await all()).expenses).toEqual([{ ...expense, trip_id: tripId }])
    await reopenTrip(tripId, null, 'money')
    expect(await all()).toEqual({ trips: [], lines: [], expenses: [], photos: [] })
    await never()
  })

  it('changed in the form at the same time: the line and the total follow', async () => {
    const expense = await single('Test dinner', 10)
    const tripId = crypto.randomUUID()
    await saveExpenseWithPhotos(expense.id, valuesOf(expense, { amount: 12.5, description: 'Test lunch' }), { tripId, photos: [formPhoto()] })
    const now = await all()
    expect(now.expenses).toEqual([{ ...expense, amount: 12.5, description: 'Test lunch', trip_id: tripId }])
    expect([now.trips[0].total, now.lines[0].line_total, now.lines[0].name]).toEqual([12.5, 12.5, 'Test lunch'])
  })

  it('of an order, or in a purchase meanwhile: refused, nothing changed', async () => {
    const expense = await single('Test order', 6)
    await api.from('orders').insert({ item_name: 'Test order', price: 6, order_date: DAY, paid_by: P1, status: 'on_the_way', expense_id: expense.id })
    const before = await all()
    const { error } = await saveExpenseWithPhotos(expense.id, valuesOf(expense), { tripId: crypto.randomUUID(), photos: [formPhoto()] })
    expect(error).toBeTruthy()
    expect(getToasts().at(-1).message).toContain('belongs to an online order')
    expect(await all()).toEqual(before)
  })
})
