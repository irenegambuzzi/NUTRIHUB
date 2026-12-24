// @vitest-environment jsdom
// Plan 9S: receipt photos in MONEY (K312), "Delete old photos…" (K313), a
// corrected amount of a purchase (K266) and the "bought" total in SHOP
// (K311). The real pages, hooks and stores of the app over the real SQL
// (PGlite) and a Storage in memory. Every name, price and photo is made up;
// the payers come from ACCOUNT_OPTIONS.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, configure, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { householdDatabase } from './household.fixture'
import { postgrest } from './postgrest.fixture'
import { fakeStorage } from './storage.fixture'

vi.mock('../src/lib/supabaseClient', () => ({ supabase: {} }))
vi.mock('../src/components/expenses/MoneyCharts', () => ({ MoneyCharts: () => null }))
vi.setConfig({ testTimeout: 90000, hookTimeout: 90000 })
configure({ asyncUtilTimeout: 10000 })
const { supabase } = await import('../src/lib/supabaseClient')
const { refreshStartedStores } = await import('../src/lib/tableStore')
const { confirmDraft } = await import('../src/lib/draftSync')
const { GroceryPage } = await import('../src/pages/GroceryPage')
const { ExpensesPage } = await import('../src/pages/ExpensesPage')
const { ReceiptsView } = await import('../src/components/grocery/ReceiptsView')
const { Feedback } = await import('../src/components/ui/Feedback')
const { setReceiptLineAmount, useExpenses } = await import('../src/hooks/useExpenses')
const { reopenTrip } = await import('../src/hooks/usePurchase')
const { deleteOldPhotos, readAllPhotos, readPhotosAndFiles } = await import('../src/hooks/photoCleanup')
const { deleteReceiptPhotos } = await import('../src/hooks/useReceiptPhotos')
const { dismissToast, getToasts, runToastAction } = await import('../src/lib/feedback')
const { OFFLINE_MESSAGE } = await import('../src/lib/db')
const { setOnlineForTest } = await import('../src/lib/connection')
const { localDateString } = await import('../src/lib/expensePeriods')
const { ACCOUNT_OPTIONS } = await import('../src/lib/payers')

const [P1] = ACCOUNT_OPTIONS.map((o) => o.value)
const TODAY = localDateString()
const LOST = { data: null, error: { message: 'Failed to fetch' } }

let db
let api
let answer = null // (call) => { data, error } | undefined, for a request that fails
const storage = fakeStorage({ before: async (call) => answer?.(call) })
const rows = async (sql, params) => (await db.query(sql, params)).rows
const one = async (sql, params) => (await rows(sql, params))[0]
const reload = async () => act(async () => void (await refreshStartedStores()))

const button = (name, at = screen) => at.getByRole('button', { name })
const press = (name, at = screen) => fireEvent.click(button(name, at))
const type = (label, value, at = screen) => fireEvent.change(at.getByLabelText(label), { target: { value } })
const toastSaying = (text) => getToasts().find((t) => t.message.includes(text))
const undo = async (text) => {
  await waitFor(() => expect(toastSaying(text)?.action?.label).toBe('Undo'))
  await act(async () => void (await runToastAction(toastSaying(text).id)))
}
const picture = (name = 'receipt.jpg') => new File(['made-up picture'], name, { type: 'image/jpeg' })
const upload = (at) => fireEvent.change(at.querySelector('input[type="file"]:not([capture])'), { target: { files: [picture()] } })
const photos = () => rows('select id, path, trip_id, receipt_date::text from receipt_photos order by created_at, id')
// Everything photos must never change.
const numbers = async () => ({
  trips: await rows('select * from shopping_trips order by id'),
  lines: await rows('select * from shopping_trip_items order by id'),
  expenses: await rows('select * from expenses order by id'),
  stock: await rows('select id, current_stock, price from pantry_items order by id'),
  logs: await rows('select * from stock_logs order by id'),
})

beforeAll(async () => {
  db = await householdDatabase()
  api = postgrest({ db: () => db, before: async (call) => answer?.(call) })
  const channel = () => {
    const ch = {}
    ch.on = () => ch
    ch.subscribe = () => ch
    return ch
  }
  Object.assign(supabase, { ...api, channel, removeChannel: () => {}, storage })
}, 180000)
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  cleanup()
  answer = null
  setOnlineForTest(true)
  await confirmDraft.flush()
  getToasts().forEach((t) => dismissToast(t.id))
  vi.restoreAllMocks()
  for (const table of ['receipt_photos', 'grocery_items', 'shopping_trip_items', 'expenses', 'shopping_trips', 'stock_logs', 'pantry_items']) await rows(`delete from ${table}`)
  await rows(`delete from household_settings where key like 'confirm\\_draft:%'`)
  storage.files.clear()
  await reload()
  localStorage.clear()
})
afterAll(async () => {
  confirmDraft.stop()
  await db.close()
})

// ── MONEY ──
async function money() {
  const view = render(
    <MemoryRouter>
      <ExpensesPage />
      <Feedback />
    </MemoryRouter>
  )
  await reload()
  return view
}
const form = () => screen.getByText('Add an expense').closest('.p-4')
async function addForm() {
  await waitFor(() => button('Add expense'))
  press('Add expense')
  type('Paid by', P1, within(form()))
}
async function attach(count = 1) {
  const have = within(form()).queryAllByLabelText('Remove this receipt photo').length
  for (let i = 1; i <= count; i++) {
    upload(form())
    await waitFor(() => expect(within(form()).queryAllByLabelText('Remove this receipt photo')).toHaveLength(have + i))
  }
}
const save = () => press(/^(Add expense|Save purchase) · /, within(form()))
const closed = () => waitFor(() => expect(screen.queryByText('Add an expense')).toBeNull())

describe('MONEY "Add an expense" with receipt photos (K312)', () => {
  it('two rows with two photos: one purchase, both photos on it with its day', async () => {
    await money()
    await addForm()
    type('Name', 'Test bread')
    type('Price', '2')
    press('Add item')
    type('Name of item 2', 'Test soap')
    type('Price of item 2', '3.5')
    await attach(2)
    expect(storage.files.size).toBe(2)
    expect(form().hasAttribute('data-unsaved')).toBe(true)
    save()
    await closed()
    const trip = await one('select id, source, trip_date::text, total::float from shopping_trips')
    expect(trip).toMatchObject({ source: 'money', trip_date: TODAY, total: 5.5 })
    await waitFor(async () => expect((await photos()).map((p) => [p.trip_id, p.receipt_date])).toEqual([[trip.id, TODAY], [trip.id, TODAY]]))
    expect(storage.files.size).toBe(2)
  })

  it('one expense with a photo is a purchase of one line; it needs a name', async () => {
    await money()
    await addForm()
    type('Price', '13.60')
    expect(button('Add expense · €13.60')).toBeTruthy()
    await attach()
    save()
    expect(screen.getAllByText('Type what you bought.').length).toBeGreaterThan(0)
    expect(await rows('select id from expenses')).toEqual([])
    type('Name', 'Test dinner')
    press('Save purchase · €13.60')
    await closed()
    const [expense] = await rows('select trip_id, amount::float, description from expenses')
    expect(expense).toMatchObject({ amount: 13.6, description: 'Test dinner' })
    await waitFor(async () => expect((await photos())[0]?.trip_id).toBe(expense.trip_id))
    expect(await rows('select id from pantry_items')).toEqual([])
  })

  it('the photo taken away before saving: a plain expense again', async () => {
    await money()
    await addForm()
    type('Name', 'Test dinner')
    type('Price', '10')
    await attach()
    press('Remove this receipt photo')
    await waitFor(() => expect(button('Add expense · €10.00')).toBeTruthy())
    save()
    await closed()
    expect(await rows('select trip_id, amount::float from expenses')).toEqual([{ trip_id: null, amount: 10 }])
    expect(await rows('select id from shopping_trips')).toEqual([])
    expect(await photos()).toEqual([])
  })

  it('Cancel takes the files away, and there never was a row (9T, K320); a photo alone counts as not saved yet', async () => {
    await money()
    await addForm()
    expect(form().hasAttribute('data-unsaved')).toBe(false)
    await attach(2)
    expect(form().hasAttribute('data-unsaved')).toBe(true)
    expect(storage.files.size).toBe(2)
    expect(await photos()).toEqual([])
    press('Cancel', within(form()))
    await waitFor(() => expect(storage.files.size).toBe(0))
    expect(await photos()).toEqual([])
    expect(getToasts()).toEqual([])
    expect(await rows('select id from expenses')).toEqual([])
  })

  it('a failed Save keeps the photo and everything typed; again: saved once', async () => {
    await money()
    await addForm()
    type('Name', 'Test dinner')
    type('Price', '10')
    await attach()
    answer = (call) => (call.rpc === 'confirm_shopping_trip' ? LOST : undefined)
    save()
    await waitFor(() => expect(toastSaying("Couldn't save")).toBeTruthy())
    expect(screen.getByLabelText('Name').value).toBe('Test dinner')
    expect(within(form()).getAllByLabelText('Remove this receipt photo')).toHaveLength(1)
    expect(await photos()).toEqual([])
    expect(storage.files.size).toBe(1)
    answer = null
    save()
    await closed()
    await waitFor(async () => expect(await photos()).toHaveLength(1))
    expect(await rows('select amount::float from expenses')).toEqual([{ amount: 10 }])
    expect(await rows('select id from shopping_trips')).toHaveLength(1)
  })

  // The database saved it, only the answer got lost.
  const loseAnswerOf = (matches, run) => {
    answer = async (call) => {
      if (!matches(call)) return undefined
      answer = null
      await run(call)
      return LOST
    }
  }

  it('saved but the answer lost: more photos, or none, never make it double', async () => {
    await money()
    await addForm()
    type('Name', 'Test dinner')
    type('Price', '10')
    await attach()
    loseAnswerOf((call) => call.rpc === 'confirm_shopping_trip', (call) => api.rpc(call.rpc, call.args))
    save()
    await waitFor(() => expect(toastSaying("Couldn't save")).toBeTruthy())
    expect(await rows('select id from shopping_trips')).toHaveLength(1)
    await attach()
    save()
    await closed()
    const trips = await rows('select id from shopping_trips')
    expect(trips).toHaveLength(1)
    expect(await rows('select amount::float from expenses')).toEqual([{ amount: 10 }])
    await waitFor(async () => expect((await photos()).map((p) => p.trip_id)).toEqual([trips[0].id, trips[0].id]))
  })

  it('… the same with the photo taken away in between: one plain expense', async () => {
    await money()
    await addForm()
    type('Name', 'Test dinner')
    type('Price', '10')
    await attach()
    loseAnswerOf((call) => call.rpc === 'confirm_shopping_trip', (call) => api.rpc(call.rpc, call.args))
    save()
    await waitFor(() => expect(toastSaying("Couldn't save")).toBeTruthy())
    press('Remove this receipt photo')
    await waitFor(() => expect(button('Add expense · €10.00')).toBeTruthy())
    save()
    await closed()
    expect(await rows('select id from shopping_trips')).toEqual([])
    expect(await rows('select trip_id, amount::float from expenses')).toEqual([{ trip_id: null, amount: 10 }])
  })

  it('… and a plain expense that gets a photo in between: one purchase', async () => {
    await money()
    await addForm()
    type('Name', 'Test dinner')
    type('Price', '10')
    loseAnswerOf((call) => call.table === 'expenses' && call.op === 'upsert', (call) => api.from('expenses').upsert(call.rows))
    save()
    await waitFor(() => expect(toastSaying("Couldn't save")).toBeTruthy())
    expect(await rows('select id from expenses')).toHaveLength(1)
    await attach()
    save()
    await closed()
    const [trip, ...more] = await rows('select id from shopping_trips')
    expect(more).toEqual([])
    expect(await rows('select trip_id, amount::float from expenses')).toEqual([{ trip_id: trip.id, amount: 10 }])
  })
})

// A purchase as the app sends it (`source` 'money' or 'shop' with cards).
async function purchase(items, { source = 'money', date = TODAY, ...extra } = {}) {
  const id = crypto.randomUUID()
  const line = (i) => ({ quantity: 1, unit: 'pcs', price: i.list_total ?? i.line_total, price_qty: 1, price_unit: 'pcs', payer: P1, category_id: null, expense_category_id: null, durable: true, ...i })
  const { error } = await api.rpc('confirm_shopping_trip', { payload: { id, trip_date: date, confirmed_at: new Date().toISOString(), source, shop_id: null, paid_by: P1, photo_ids: [], items: items.map(line), ...extra } })
  expect(error).toBeNull()
  return id
}
const purchaseRow = () => document.querySelector('[data-purchase]')
async function openPurchase() {
  await waitFor(() => button(/^Expenses /))
  if (!purchaseRow()) press(/^Expenses /)
  await waitFor(() => expect(purchaseRow()).toBeTruthy())
  fireEvent.click(purchaseRow().querySelector('button'))
}

async function sortUncategorized() {
  fireEvent.click(await screen.findByRole('button', { name: /^Expenses \(/ }))
  press(/^Sort by category/)
  press('Uncategorized', within(screen.getByRole('region', { name: 'Sort by category' })))
}

describe('the photos of a purchase in MONEY (K312)', () => {
  it('added, opened large, deleted and brought back; no other number changes', async () => {
    const id = await purchase([{ name: 'Test bread', line_total: 2 }, { name: 'Test soap', line_total: 3 }])
    const before = await numbers()
    await money()
    await openPurchase()
    const box = () => within(purchaseRow()).getByRole('group', { name: 'Receipt photos' })
    upload(box())
    await waitFor(() => expect(within(box()).getAllByLabelText('Open the receipt photo')).toHaveLength(1))
    expect((await photos())[0]).toMatchObject({ trip_id: id, receipt_date: TODAY })
    // Closed: the small camera with the number.
    expect(within(purchaseRow()).queryByLabelText('1 receipt photo')).toBeNull()
    fireEvent.click(purchaseRow().querySelector('button'))
    expect(within(purchaseRow()).getByLabelText('1 receipt photo')).toBeTruthy()
    fireEvent.click(purchaseRow().querySelector('button'))
    // Large: replace and delete, but no "Change day" nor "Check prices".
    fireEvent.click(within(box()).getByLabelText('Open the receipt photo'))
    expect(button('Replace')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Change day' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Check prices' })).toBeNull()
    press('Delete')
    await waitFor(async () => expect(await photos()).toEqual([]))
    await undo('Receipt photo deleted')
    expect((await photos())[0].trip_id).toBe(id)
    expect(await numbers()).toEqual(before)
  })

  it('"Undo purchase" says how many photos go, and they do, files too (9T, K320)', async () => {
    const id = await purchase([{ name: 'Test bread', line_total: 2 }])
    await rows(`insert into receipt_photos (receipt_date, trip_id, path) values ($1, $2, 'x/made-up.jpg')`, [TODAY, id])
    storage.files.set('x/made-up.jpg', { size: 1, created_at: new Date().toISOString() })
    await money()
    await openPurchase()
    press('Undo purchase', within(purchaseRow()))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('Its 1 receipt photo is deleted too.')
    press('Undo purchase', within(dialog))
    await waitFor(() => expect(toastSaying('Purchase undone')?.message).toContain('1 receipt photo deleted.'))
    expect(await rows('select id from expenses')).toEqual([])
    expect(await photos()).toEqual([])
    await waitFor(() => expect(storage.files.size).toBe(0))
  })

  it('without photos the messages are as before', async () => {
    const id = await purchase([{ name: 'Test bread', line_total: 2 }])
    await act(async () => void (await reopenTrip(id, null, 'money')))
    expect(getToasts().map((t) => t.message)).toContain('Purchase undone — its expenses are deleted and HOME stock is back as before.')
  })

  it('"Sort by": a purchase of one expense opens its photos with the camera; a plain expense has no camera', async () => {
    await purchase([{ name: 'Test bread', line_total: 2 }])
    await rows(`insert into expenses (amount, description, paid_by, expense_date) values (4, 'Test plain', $1, $2)`, [P1, TODAY])
    await money()
    await sortUncategorized()
    expect(screen.getByText('Test plain')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Receipt photos' })).toHaveLength(1)
    press('Receipt photos')
    upload(screen.getByRole('group', { name: 'Receipt photos' }))
    await waitFor(() => expect(button('1 receipt photo')).toBeTruthy())
  })

  it('"Sort by": a purchase of more expenses shows the camera while closed and its photos when opened', async () => {
    const id = await purchase([{ name: 'Test bread', line_total: 2 }, { name: 'Test soap', line_total: 3 }])
    await rows(`insert into receipt_photos (receipt_date, trip_id, path) values ($1, $2, 'x/made-up.jpg')`, [TODAY, id])
    await money()
    await sortUncategorized()
    expect(screen.getByLabelText('1 receipt photo')).toBeTruthy()
    press(/^Purchase · .* · 2 items/)
    expect(within(screen.getByRole('group', { name: 'Receipt photos' })).getAllByLabelText('Open the receipt photo')).toHaveLength(1)
    // Not once more on its expenses.
    expect(screen.queryByRole('button', { name: '1 receipt photo' })).toBeNull()
  })
})

// ── Delete old photos ──
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
async function photo(n, date, { folder = date, size = 100000, hours = 100, row = true, file = true } = {}) {
  const path = `${folder}/${uuid(n)}.jpg`
  if (row) await rows('insert into receipt_photos (id, receipt_date, path) values ($1, $2, $3)', [uuid(n), date, path])
  if (file) storage.files.set(path, { size, created_at: new Date(Date.now() - hours * 3600 * 1000).toISOString() })
  return path
}
const left = async () => (await photos()).map((p) => p.id)

describe('SHOP → Receipts "Delete old photos…" (K313)', () => {
  const panel = () => within(screen.getByRole('group', { name: 'Delete old photos' }))
  async function openPanel(date) {
    render(
      <>
        <ReceiptsView />
        <Feedback />
      </>
    )
    press('Delete old photos…')
    await waitFor(() => expect(panel().queryByText('Counting the photos…')).toBeNull())
    type('Delete photos dated before', date, panel())
  }

  it('shows how many and how large, asks, deletes only the ones before the day (by their day, not their folder)', async () => {
    await purchase([{ name: 'Test bread', line_total: 2 }])
    const before = await numbers()
    const old = await photo(1, '2026-08-30', { folder: '2026-11-02', size: 1200000 })
    const old2 = await photo(2, '2026-08-31', { size: 800000 })
    const onDay = await photo(3, '2026-09-01', { size: 500000 })
    const later = await photo(4, '2026-10-05', { folder: '2026-08-01', size: 500000 })
    await openPanel('01/09/2026')
    expect(panel().getByText('SHOP photos now: 4 photos · 3.0 MB')).toBeTruthy()
    expect(panel().getByText('Before 01/09/2026: 2 photos · 2.0 MB')).toBeTruthy()
    press('Delete 2 photos', panel())
    const dialog = await screen.findByRole('dialog')
    for (const text of ['2 photos · 2.0 MB', '01/09/2026', "can't be undone", 'expenses, prices and stock stay']) expect(dialog.textContent).toContain(text)
    press('Delete photos', within(dialog))
    await waitFor(() => expect(panel().getByText('2 photos deleted.')).toBeTruthy())
    expect(await left()).toEqual(expect.arrayContaining([uuid(3), uuid(4)]))
    expect(await left()).toHaveLength(2)
    expect([...storage.files.keys()].sort()).toEqual([onDay, later].sort())
    expect([old, old2].some((p) => storage.files.has(p))).toBe(false)
    expect(await numbers()).toEqual(before)
  })

  it('nothing before the day: says so, no delete button; an unknown size is not guessed', async () => {
    await photo(1, '2026-10-05', { file: false })
    await openPanel('01/09/2026')
    expect(panel().getByText('SHOP photos now: 1 photo')).toBeTruthy()
    expect(panel().getByText('No SHOP photos before 01/09/2026.')).toBeTruthy()
    expect(panel().queryByRole('button', { name: /^Delete \d/ })).toBeNull()
  })

  it('offline: the usual message, nothing opens', () => {
    render(<ReceiptsView />)
    setOnlineForTest(false)
    press('Delete old photos…')
    expect(toastSaying(OFFLINE_MESSAGE)).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Delete old photos' })).toBeNull()
  })

  it('more than 1000 photos are all read and all deleted', async () => {
    await rows(`insert into receipt_photos (id, receipt_date, path) select ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, date '2026-01-01' + (n % 100), 'x/' || n from generate_series(1, 2300) n`)
    await photo(3000, '2026-10-05')
    const all = await readAllPhotos()
    expect(new Set(all.map((p) => p.id)).size).toBe(2301)
    const old = all.filter((p) => p.receipt_date < '2026-09-01')
    expect(await deleteOldPhotos({ photos: old, date: '2026-09-01' })).toMatchObject({ asked: 2300, deleted: 2300, stopped: false })
    expect(await left()).toEqual([uuid(3000)])
  })

  it('interrupted: tells how many went; run again it finishes, files too', async () => {
    for (let n = 1; n <= 120; n++) await photo(n, '2026-05-05')
    const old = await readAllPhotos()
    // The rows of the second batch go, but the answer and its files do not.
    let deletes = 0
    answer = async (call) => {
      if (call.table !== 'receipt_photos' || call.op !== 'delete' || ++deletes !== 2) return undefined
      const ids = call.where.find((w) => w.column === 'id').value
      await rows('delete from receipt_photos where id = any($1)', [ids])
      return LOST
    }
    expect(await deleteOldPhotos({ photos: old, date: '2026-09-01' })).toEqual({ asked: 120, deleted: 100, sure: true, stopped: true, loose: 0 })
    expect(storage.files.size).toBe(70)
    answer = null
    const again = await readPhotosAndFiles('shop')
    expect(again.photos).toHaveLength(20)
    expect(again.loose).toHaveLength(50)
    expect(await deleteOldPhotos({ photos: again.photos, date: '2026-09-01' })).toEqual({ asked: 20, deleted: 20, sure: true, stopped: false, loose: 50 })
    expect(storage.files.size).toBe(0)
  })

  it('Storage fails after the rows are gone: said, and the files go with the next run', async () => {
    await photo(1, '2026-05-05')
    answer = (call) => (call.storage === 'remove' ? LOST : undefined)
    expect(await deleteOldPhotos({ photos: await readAllPhotos(), date: '2026-09-01' })).toMatchObject({ deleted: 1, stopped: true })
    answer = null
    await openPanel('01/09/2026')
    press(/^Remove leftover files \(1 leftover file/, panel())
    press('Remove files', within(await screen.findByRole('dialog')))
    await waitFor(() => expect(panel().getByText('1 leftover file removed.')).toBeTruthy())
    expect(storage.files.size).toBe(0)
  })

  it('a photo moved to a later day meanwhile stays', async () => {
    await photo(1, '2026-05-05')
    const old = await readAllPhotos()
    await rows(`update receipt_photos set receipt_date = '2026-10-10'`)
    expect(await deleteOldPhotos({ photos: old, date: '2026-09-01' })).toMatchObject({ deleted: 0 })
    expect(await left()).toEqual([uuid(1)])
    expect(storage.files.size).toBe(1)
  })

  describe('files without a photo', () => {
    it('older than 24 hours: removed; an hour old, or just deleted with Undo still offered: not', async () => {
      const loose = await photo(1, '2026-05-05', { row: false })
      const young = await photo(2, TODAY, { row: false, hours: 1 })
      await photo(3, '2026-10-05')
      const { data } = await api.from('receipt_photos').select().eq('id', uuid(3))
      await act(async () => void (await deleteReceiptPhotos(data)))
      expect(await deleteOldPhotos({ photos: [], date: '2026-01-01' })).toMatchObject({ loose: 1 })
      expect(storage.files.has(loose)).toBe(false)
      expect(storage.files.has(young)).toBe(true)
      expect(storage.files.has(data[0].path)).toBe(true)
    })

    it('the table can not be read to the end: none is removed', async () => {
      await photo(1, '2026-05-05', { row: false })
      await photo(2, '2026-10-05')
      // The first page comes, the next one fails.
      answer = (call) => (call.table === 'receipt_photos' && call.op === 'select' && call.where.some((w) => w.sign === '>') ? LOST : undefined)
      expect(await deleteOldPhotos({ photos: [], date: '2026-01-01' })).toMatchObject({ loose: null })
      expect(storage.files.size).toBe(2)
    })

    it('the last check by path fails, or finds a photo: not removed', async () => {
      const path = await photo(1, '2026-05-05', { row: false })
      const lastCheck = (call) => call.table === 'receipt_photos' && call.where?.some((w) => w.column === 'path')
      answer = (call) => (lastCheck(call) ? LOST : undefined)
      expect(await deleteOldPhotos({ photos: [], date: '2026-01-01' })).toMatchObject({ loose: null })
      answer = (call) => (lastCheck(call) ? { data: [{ path }], error: null } : undefined)
      expect(await deleteOldPhotos({ photos: [], date: '2026-01-01' })).toMatchObject({ loose: 0 })
      expect(storage.files.has(path)).toBe(true)
    })
  })
})

// ── A corrected amount ──
const card = async (name, price, extra = {}) => {
  const row = { name, quantity: 1, unit: 'pcs', price, price_qty: 1, price_unit: 'pcs', category_id: 'misc', payer: P1, in_cart: true, cart_added_at: new Date().toISOString(), ...extra }
  const keys = Object.keys(row)
  return one(`insert into grocery_items (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')}) returning *`, Object.values(row))
}
async function shop(view = 'list') {
  localStorage.clear()
  render(
    <MemoryRouter>
      <GroceryPage />
      <Feedback />
    </MemoryRouter>
  )
  await reload()
  if (view === 'shop') fireEvent.click(await screen.findByRole('button', { name: /^Shop/ }))
}
const confirmButton = () => button(/^Confirm purchase · /)
async function openConfirm() {
  fireEvent.click(await screen.findByRole('button', { name: /^Confirm purchase \(/ }))
  await screen.findByText('Shopping day')
  await waitFor(() => expect(screen.queryByText('Reading what was typed for this purchase…')).toBeNull())
}
// Confirms the cart after `fill` typed the discounts. → the trip's id
async function buy(fill = () => {}) {
  await shop()
  await openConfirm()
  fill()
  fireEvent.click(confirmButton())
  await waitFor(() => expect(screen.queryByText('Shopping day')).toBeNull())
  await act(() => confirmDraft.flush())
  cleanup()
  return (await one('select id from shopping_trips')).id
}
const expenseOf = (name) => one('select * from expenses where description = $1', [name])
const lineOf = (name) => one('select line_total::float, list_total::float, item_discount_kind, item_discount_value::float, coupon_share::float from shopping_trip_items where name = $1', [name])
const totalNow = async () => (await one('select total::float from shopping_trips')).total
async function edit(name, amount, more = {}) {
  const e = await expenseOf(name)
  const { result } = renderHook(() => useExpenses())
  let saved
  await act(async () => {
    saved = await result.current.updateExpense(e.id, { categoryId: e.category_id, amount, description: e.description, paidBy: e.paid_by, expenseDate: e.expense_date, ...more })
  })
  return saved
}
// "Reopen purchase", then what "Confirm purchase" says it costs.
async function reopenedTotal(tripId) {
  await act(async () => void (await reopenTrip(tripId)))
  await shop()
  await openConfirm()
  return confirmButton().textContent.replace('Confirm purchase · ', '').trim()
}

describe('"Edit expense" corrects its purchase (K266)', () => {
  it('no discount: expense, line and total; HOME untouched; Reopen brings back the new price', async () => {
    const item = await one(`insert into pantry_items (name, unit, current_stock, category_id) values ('Test tea', 'pcs', 1, 'misc') returning id`)
    await card('Test tea', 2, { pantry_item_id: item.id })
    await card('Test rice', 3)
    const id = await buy()
    const home = await rows('select * from pantry_items order by id')
    expect((await edit('Test tea', 2.75)).error).toBeNull()
    expect(Number((await expenseOf('Test tea')).amount)).toBe(2.75)
    expect(await lineOf('Test tea')).toMatchObject({ line_total: 2.75, list_total: 2.75 })
    expect(await totalNow()).toBe(5.75)
    expect(await rows('select * from pantry_items order by id')).toEqual(home)
    expect(await reopenedTotal(id)).toBe('€5.75')
  })

  it.each([
    ['30 %', '30', false],
    ['€0.50', '0.5', true],
  ])('own discount of %s and a coupon of 10 %: the rule stays true, Reopen gives the same total', async (_name, text, euros) => {
    await card('Test tea', 4)
    await card('Test rice', 6)
    const id = await buy(() => {
      if (euros) press('Discount for Test tea in euros')
      type('Discount for Test tea', text)
      press('Purchase discount in percent')
      type('Purchase discount', '10')
    })
    const before = await lineOf('Test tea')
    const total = await totalNow()
    expect((await edit('Test tea', 5.01)).error).toBeNull()
    const line = await lineOf('Test tea')
    expect(line).toMatchObject({ line_total: 5.01, coupon_share: before.coupon_share, item_discount_kind: before.item_discount_kind, item_discount_value: before.item_discount_value })
    expect(await totalNow()).toBeCloseTo(total - before.line_total + 5.01, 5)
    const expected = `€${(total - before.line_total + 5.01).toFixed(2)}`
    expect(await reopenedTotal(id)).toBe(expected)
  })

  it('a merged expense has no line: only the total', async () => {
    await purchase([{ name: 'Test bread', line_total: 2 }])
    const extra = await one(`insert into expenses (amount, description, paid_by, expense_date) values (4, 'Test merged', $1, $2) returning id`, [P1, TODAY])
    const trip = await one('select id from shopping_trips')
    const merged = await api.rpc('merge_expenses_into_purchase', { payload: { trip_id: trip.id, expense_ids: [extra.id] } })
    expect(merged.error).toBeNull()
    const lines = await rows('select * from shopping_trip_items')
    expect((await edit('Test merged', 4.5)).error).toBeNull()
    expect(await totalNow()).toBe(6.5)
    expect(await rows('select * from shopping_trip_items')).toEqual(lines)
  })

  it('an old line without a normal price keeps none, and Reopen still brings back the new price', async () => {
    await card('Test tea', 2, { quantity: 2 })
    const id = await buy()
    await rows('update shopping_trip_items set list_total = null')
    expect((await edit('Test tea', 5)).error).toBeNull()
    expect(await lineOf('Test tea')).toMatchObject({ line_total: 5, list_total: null })
    expect(await reopenedTotal(id)).toBe('€5.00')
  })

  it('only the name, day or payer changed: the purchase and its line are not touched', async () => {
    await purchase([{ name: 'Test bread', line_total: 2 }])
    const before = await numbers()
    expect((await edit('Test bread', 2, { description: 'Test loaf' })).error).toBeNull()
    const after = await numbers()
    expect([after.trips, after.lines]).toEqual([before.trips, before.lines])
    expect(after.expenses[0].description).toBe('Test loaf')
  })

  it.each([['shopping_trip_items'], ['shopping_trips']])('the write to %s fails: everything is back as it was', async (table) => {
    await purchase([{ name: 'Test bread', line_total: 2 }, { name: 'Test soap', line_total: 3 }])
    const before = await numbers()
    let failed = false
    answer = (call) => {
      if (failed || call.table !== table || call.op !== 'update') return undefined
      failed = true
      return LOST
    }
    expect((await edit('Test bread', 9)).error).toBeTruthy()
    expect(failed).toBe(true)
    const after = await numbers()
    expect(after.trips).toEqual(before.trips)
    expect(after.lines).toEqual(before.lines)
    expect(after.expenses.map((e) => e.amount)).toEqual(before.expenses.map((e) => e.amount))
  })

  it('"Check prices" in Receipts uses the same rule', async () => {
    await purchase([{ name: 'Test bread', line_total: 8, list_total: 10, item_discount_kind: 'percent', item_discount_value: 20 }])
    await act(async () => void (await setReceiptLineAmount(await expenseOf('Test bread'), 4)))
    expect(await lineOf('Test bread')).toMatchObject({ line_total: 4, list_total: 5, item_discount_value: 20 })
    expect(await totalNow()).toBe(4)
  })
})

// ── The "bought" total ──
describe('the "bought" total in SHOP (K311)', () => {
  const inList = () => screen.getByText(/^List total/).textContent
  const inShop = async () => {
    cleanup()
    await shop('shop')
    return (await screen.findByText('In the cart', { selector: 'p' })).nextSibling.textContent
  }
  const DURABLE = { category_id: 'appliances' }

  it('with durables: the sum, the same as "In the cart"; the list total and the budget count only groceries', async () => {
    await card('Test tea', 8.88)
    await card('Test lamp', 12.50, DURABLE)
    await card('Test rice', 5, { in_cart: false, cart_added_at: null })
    await shop()
    expect(inList()).toBe('List total €13.88 · bought €8.88 + durables €12.50 = €21.38')
    expect(await inShop()).toBe('€21.38')
  })

  it('without durables in the cart: as before', async () => {
    await card('Test tea', 8.88)
    await card('Test lamp', 12.50, { ...DURABLE, in_cart: false, cart_added_at: null })
    await shop()
    expect(inList()).toBe('List total €8.88 · bought €8.88')
    expect(await inShop()).toBe('€8.88')
  })

  it('only durables: still shown', async () => {
    await card('Test lamp', 12.50, DURABLE)
    await shop()
    expect(inList()).toBe('List total €0.00 · bought €0.00 + durables €12.50 = €12.50')
    expect(await inShop()).toBe('€12.50')
  })
})
