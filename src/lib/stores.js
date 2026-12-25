import { NEW_ITEM_SINCE, RESTOCK_REASONS } from './newItems'
import { createTableStore, newestFirst, storeFamily } from './tableStore'
import { normalizeItem } from './inventory'
import { getPeriodRange } from './expensePeriods'
import { localDateString } from './week'
import { PART_COLUMNS } from './sharedParts'
import { DRAFT_PREFIX, isDraftKey, likePrefix } from './confirmDraft'

// The app's shared, live tables (see tableStore.js). The lists used
// around the house are also kept on the phone (`persist`), so they open
// without signal.

export const groceryStore = createTableStore({
  name: 'grocery_items',
  table: 'grocery_items',
  persist: 'grocery_items',
  query: (q) => q.order('created_at', { ascending: false }),
  normalize: normalizeItem,
  compare: newestFirst(),
})

export const pantryStore = createTableStore({
  name: 'pantry_items',
  table: 'pantry_items',
  persist: 'pantry_items',
  query: (q) => q.order('created_at', { ascending: false }),
  normalize: normalizeItem,
  compare: newestFirst(),
})

// The history view shows the latest 1000 changes.
const STOCK_LOG_LIMIT = 1000
export const stockLogStore = createTableStore({
  name: 'stock_logs',
  table: 'stock_logs',
  query: (q) => q.order('created_at', { ascending: false }).limit(STOCK_LOG_LIMIT),
  compare: newestFirst(),
  limit: STOCK_LOG_LIMIT,
})

// When items were bought or restocked since NEW_ITEM_SINCE: what ends an
// item's "New Item" label in HOME (see newItems.js).
export const restockLogStore = createTableStore({
  name: 'restock_logs',
  table: 'stock_logs',
  columns: 'id, item_id, reason, created_at',
  query: (q) => q.in('reason', RESTOCK_REASONS).gte('created_at', NEW_ITEM_SINCE).order('created_at').order('id'),
  paginate: true,
  accept: (row) => RESTOCK_REASONS.includes(row.reason) && row.created_at >= NEW_ITEM_SINCE,
})

export const inventoryCategoryStore = createTableStore({
  name: 'inventory_categories',
  table: 'inventory_categories',
  persist: 'inventory_categories',
  query: (q) => q.order('sort_order').order('name'),
  compare: (a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.name.localeCompare(b.name),
})

// Categories chosen by hand for item names (supabase/011), shared by both
// phones and tried before the keyword list.
export const categoryMemoryStore = createTableStore({
  name: 'category_memory',
  table: 'category_memory',
  persist: 'category_memory',
  compare: (a, b) => a.id.localeCompare(b.id),
})

// The order of the shop for shopping mode (supabase/012).
export const shopOrderStore = createTableStore({
  name: 'shop_order',
  table: 'shop_order',
  persist: 'shop_order',
})

// Receipt photos (supabase/013), newest day first; loaded with Receipts and
// MONEY. Read in pages: there may be more than one request returns.
export const receiptPhotoStore = createTableStore({
  name: 'receipt_photos',
  table: 'receipt_photos',
  query: (q) => q.order('receipt_date', { ascending: false }).order('id'),
  paginate: true,
  compare: newestFirst('receipt_date'),
})

// Confirmed purchases (supabase/014), newest first, with what each did
// per item and their expenses; loaded with Receipts and MONEY. Read in pages:
// a long receipt has many lines, and one request returns 1000 rows at most.
export const tripStore = createTableStore({
  name: 'shopping_trips',
  table: 'shopping_trips',
  query: (q) => q.order('trip_date', { ascending: false }).order('id'),
  paginate: true,
  compare: newestFirst('trip_date'),
})

export const tripItemStore = createTableStore({
  name: 'shopping_trip_items',
  table: 'shopping_trip_items',
  query: (q) => q.order('position').order('id'),
  paginate: true,
  compare: (a, b) => (a.position ?? 0) - (b.position ?? 0),
})

export const tripExpenseStore = createTableStore({
  name: 'trip_expenses',
  table: 'expenses',
  query: (q) => q.not('trip_id', 'is', null).order('id'),
  paginate: true,
  accept: (row) => row.trip_id != null,
})

export const expenseCategoryStore = createTableStore({
  name: 'expense_categories',
  table: 'expense_categories',
  persist: 'expense_categories',
  query: (q) => q.order('name'),
  compare: (a, b) => a.name.localeCompare(b.name),
})

// The Expenses page opens on this week, month or year, so it loads the
// expenses from the earliest of those (a week can start in December);
// looking further back loads from there (see `since` in useExpenses).
export function currentExpensesSince(now = new Date()) {
  const starts = ['week', 'month', 'year'].map((p) => getPeriodRange(p, now).start)
  return localDateString(new Date(Math.min(...starts)))
}

export const expensesSince = storeFamily((since) =>
  createTableStore({
    name: 'expenses',
    table: 'expenses',
    query: (q) => q.gte('expense_date', since).order('expense_date', { ascending: false }).order('id'),
    paginate: true,
    accept: (row) => row.expense_date >= since,
    compare: newestFirst('expense_date'),
  })
)

// Income (supabase/016), loaded from the same day as the expenses shown.
export const incomeSince = storeFamily((since) =>
  createTableStore({
    name: 'income',
    table: 'income',
    query: (q) => q.gte('income_date', since).order('income_date', { ascending: false }).order('id'),
    paginate: true,
    optional: true,
    accept: (row) => row.income_date >= since,
    compare: newestFirst('income_date'),
  })
)

// The money before a day, only what the leftover needs (plan 9O K164–
// K172): every row dated before the first day of the period on screen,
// with just its date, amount and person. Kept live like every store, so
// a later edit, delete or add of an old entry changes the leftover at
// once. Key "YYYY-MM-DD|1": the period's first day, and whether the part
// columns are there (supabase/029; before it they are not read).
export const expensesBefore = storeFamily((key) => {
  const [before, parts] = key.split('|')
  return createTableStore({
    name: 'expenses',
    table: 'expenses',
    columns: ['id', 'expense_date', 'amount', 'paid_by', ...(parts === '1' ? PART_COLUMNS : [])].join(', '),
    query: (q) => q.lt('expense_date', before).order('expense_date').order('id'),
    paginate: true,
    accept: (row) => row.expense_date < before,
  })
})

export const incomeBefore = storeFamily((before) =>
  createTableStore({
    name: 'income',
    table: 'income',
    columns: 'id, income_date, amount, received_by',
    query: (q) => q.lt('income_date', before).order('income_date').order('id'),
    paginate: true,
    optional: true,
    accept: (row) => row.income_date < before,
  })
)

// Transfers between the household's accounts and Joint's starting balance
// (supabase/033, plan 9P K210, K218). Every row (a few a month): the
// period's ones and those before it (the leftover) both come from here.
// Live like every store; not kept on the device. Until 033 has been run the
// table is missing: nothing counts transfers and the Transfers section
// says so.
export const transferStore = createTableStore({
  name: 'transfers',
  table: 'transfers',
  query: (q) => q.order('transfer_date', { ascending: false }).order('id'),
  paginate: true,
  optional: true,
  compare: newestFirst('transfer_date'),
})

// Accounts (supabase/035, plan 9U): the accounts (kept on the device, so the
// forms know them at once), the corrections and expired vouchers, and the
// debts paid back. Every row of each. Until 035 has been run the tables are
// missing and nothing of it shows.
export const moneyAccountStore = createTableStore({
  name: 'money_accounts',
  table: 'money_accounts',
  persist: 'money_accounts',
  optional: true,
  query: (q) => q.order('sort').order('id'),
  compare: (a, b) => (a.sort ?? 0) - (b.sort ?? 0) || String(a.name).localeCompare(String(b.name)),
})

export const accountEntryStore = createTableStore({
  name: 'account_entries',
  table: 'account_entries',
  query: (q) => q.order('entry_date', { ascending: false }).order('id'),
  paginate: true,
  optional: true,
  compare: newestFirst('entry_date'),
})

export const settlementStore = createTableStore({
  name: 'debt_settlements',
  table: 'debt_settlements',
  query: (q) => q.order('settle_date', { ascending: false }).order('id'),
  paginate: true,
  optional: true,
  compare: newestFirst('settle_date'),
})

// Every expense and income entry since the day accounts start (the key), with
// what the balances, the debts and an account's movements need. Only made
// once there is an account: the columns are there then.
export const accountExpenses = storeFamily((start) =>
  createTableStore({
    name: 'expenses',
    table: 'expenses',
    columns: ['id', 'expense_date', 'amount', 'paid_by', ...PART_COLUMNS, 'account_id', 'account_parts', 'description', 'trip_id', 'shop_id', 'created_at'].join(', '),
    query: (q) => q.gte('expense_date', start).order('expense_date').order('id'),
    paginate: true,
    accept: (row) => row.expense_date >= start,
  })
)

export const accountIncome = storeFamily((start) =>
  createTableStore({
    name: 'income',
    table: 'income',
    columns: 'id, income_date, amount, received_by, account_id, source, created_at',
    query: (q) => q.gte('income_date', start).order('income_date').order('id'),
    paginate: true,
    accept: (row) => row.income_date >= start,
  })
)

export const allIncomeStores = () => [...incomeSince.all(), ...incomeBefore.all(), ...accountIncome.all(), incomeUsageStore].filter((s) => s.isStarted())

// The saved color of each expense category (supabase/016).
export const categoryColorStore = createTableStore({
  name: 'expense_category_colors',
  table: 'expense_category_colors',
  persist: 'expense_category_colors',
  optional: true,
  compare: (a, b) => a.category_id.localeCompare(b.category_id),
})

// Income categories and their colors (supabase/017); until it has been
// run these are missing and income keeps its old Salary / Other type.
export const incomeCategoryStore = createTableStore({
  name: 'income_categories',
  table: 'income_categories',
  persist: 'income_categories',
  optional: true,
  query: (q) => q.order('name'),
  compare: (a, b) => a.name.localeCompare(b.name),
})

export const incomeCategoryColorStore = createTableStore({
  name: 'income_category_colors',
  table: 'income_category_colors',
  persist: 'income_category_colors',
  optional: true,
  compare: (a, b) => a.category_id.localeCompare(b.category_id),
})

// Which category each income entry is in, for the category manager's
// usage counts (all years); loaded when the manager opens.
export const incomeUsageStore = createTableStore({
  name: 'income',
  table: 'income',
  columns: 'id, category_id',
  optional: true,
})

// Just which category each expense is in, for the category manager's
// usage counts (all years); loaded when the manager opens.
export const expenseUsageStore = createTableStore({
  name: 'expenses',
  table: 'expenses',
  columns: 'id, category_id',
})

// Stores ("Bought at", supabase/019); until it has been run these are
// missing and the Money page says so where they would be used.
export const shopStore = createTableStore({
  name: 'shops',
  table: 'shops',
  persist: 'shops',
  optional: true,
  query: (q) => q.order('name'),
  compare: (a, b) => a.name.localeCompare(b.name),
})

// Just which store each expense that has one is in, for the "most used"
// stores and the store manager's counts (all years). Only started where
// stores are known to exist: before supabase/019 the column isn't there.
export const shopUsageStore = createTableStore({
  name: 'expenses',
  table: 'expenses',
  columns: 'id, shop_id',
  query: (q) => q.not('shop_id', 'is', null).order('id'),
  paginate: true,
  accept: (row) => row.shop_id != null,
})

// Online orders (supabase/019), newest first; all of them are loaded (an
// order stays until it is deleted) and kept on the phone, so the
// reminders work without signal.
export const orderStore = createTableStore({
  name: 'orders',
  table: 'orders',
  persist: 'orders',
  optional: true,
  query: (q) => q.order('order_date', { ascending: false }).order('id'),
  paginate: true,
  compare: newestFirst('order_date'),
})

// Order groups (supabase/028): online orders that were one order at the
// store, with one discount for the whole order. Until 028 has been run the
// table is missing and nothing of it shows. Not kept on the phone: the
// orders (which are) carry what the cards show.
export const orderGroupStore = createTableStore({
  name: 'order_groups',
  table: 'order_groups',
  optional: true,
  compare: (a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')) || String(a.id).localeCompare(String(b.id)),
})

// Item category → budget category chosen by hand (supabase/021). Until it
// has been run the table is missing: purchases are booked as before and
// the new features say they need the update.
export const budgetMapStore = createTableStore({
  name: 'category_budget_map',
  table: 'category_budget_map',
  persist: 'category_budget_map',
  optional: true,
  compare: (a, b) => a.id.localeCompare(b.id),
})

// What is typed on SHOP "Confirm purchase" (plan 9Q): one row of
// household_settings per field, told apart by `key`. Only the rows of the
// draft are ever read here, never another setting. `draftEcho.ignore` is set
// by lib/draftSync.js: realtime news older than what this device wrote.
export const draftEcho = { ignore: () => false }
export const confirmDraftStore = createTableStore({
  name: 'confirm_draft',
  table: 'household_settings',
  persist: 'confirm_draft',
  idKey: 'key',
  query: (q) => q.like('key', likePrefix(DRAFT_PREFIX)).order('key'),
  paginate: true,
  accept: (row) => isDraftKey(row.key),
  ignore: (change) => draftEcho.ignore(change),
})

// Every expense store in use, so a write can update all of them.
export const allExpenseStores = () =>
  [...expensesSince.all(), ...expensesBefore.all(), ...accountExpenses.all(), expenseUsageStore, shopUsageStore, tripExpenseStore].filter((s) => s.isStarted())

export const recipeStore = createTableStore({
  name: 'recipes',
  table: 'recipes',
  persist: 'recipes',
  query: (q) => q.order('created_at', { ascending: false }),
  compare: newestFirst(),
})

export const profileStore = createTableStore({
  name: 'profiles',
  table: 'profiles',
  persist: 'profiles',
  query: (q) => q.order('id'),
  compare: (a, b) => a.id.localeCompare(b.id),
})

// The first row is the household budget.
export const budgetStore = createTableStore({
  name: 'budget_settings',
  table: 'budget_settings',
  persist: 'budget_settings',
  query: (q) => q.order('created_at'),
  compare: (a, b) => String(a.created_at).localeCompare(String(b.created_at)),
})

// One week of meal plans (both people), keyed by its week_start values
// joined with ",".
export const mealPlanWeek = storeFamily((keys) => {
  const weekKeys = keys.split(',')
  return createTableStore({
    name: 'meal_plan_entries',
    table: 'meal_plan_entries',
    persist: `meal_plan_entries:${keys}`,
    query: (q) => q.in('week_start', weekKeys),
    accept: (row) => weekKeys.includes(row.week_start),
  })
})
