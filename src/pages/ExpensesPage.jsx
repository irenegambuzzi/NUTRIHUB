import { useEffect, useMemo, useState } from 'react'
import { ExpenseForm } from '../components/expenses/ExpenseForm'
import { cardCount, isShopPurchase, photosGoText } from '../lib/trips'
import { useItemNamesReady } from '../hooks/useItemNamesReady'
import { PurchaseForm } from '../components/expenses/PurchaseForm'
import { SelectExpenses } from '../components/expenses/MergeDialog'
import { ExplorerCharts, ExplorerList } from '../components/expenses/MoneyExplorer'
import { useMoneyExplorer } from '../hooks/useMoneyExplorer'
import { ClosedBar } from '../components/ui/ClosedBar'
import { ExpenseRow, TripRow } from '../components/expenses/EntryRows'
import { BulkStoreDialog } from '../components/expenses/StoreDialogs'
import { OrderGroupChangePanel, PurchaseChangePanel } from '../components/expenses/ChangePurchase'
import { useFlow } from '../hooks/useFlow'
import { ExpenseGroup, PurchaseGroup } from '../components/expenses/ExpenseGroup'
import { PurchasePhotos } from '../components/expenses/PurchasePhotos'
import { DeleteOldPhotos } from '../components/grocery/DeleteOldPhotos'
import { CategoryTotals } from '../components/expenses/CategoryTotals'
import { IncomeSection } from '../components/expenses/IncomeSection'
import { MoneySummary } from '../components/expenses/MoneySummary'
import { OrdersSection } from '../components/expenses/OrdersSection'
import { OrderGroupSheet } from '../components/expenses/OrderGroupSheet'
import { PeriodPicker } from '../components/expenses/PeriodPicker'
import { saveExpenseWithPhotos, useExpenses } from '../hooks/useExpenses'
import { useExpensePartsReady } from '../hooks/useExpenseParts'
import { useIncome } from '../hooks/useIncome'
import { useReceiptPhotos } from '../hooks/useReceiptPhotos'
import { useCategoryColors } from '../hooks/useCategoryColors'
import { useShops } from '../hooks/useShops'
import { incomeCategoryColorStore, orderStore, pantryStore, tripItemStore, tripStore } from '../lib/stores'
import { bundleTrips, categoryTree, groupPurchases, purchasePart, tripShopId } from '../lib/moneyList'
import { askUndoPurchase, reopenTrip } from '../hooks/usePurchase'
import { splitPurchase } from '../hooks/useMerge'
import { askDialog } from '../lib/feedback'
import { expenseDiscountNote, ordersByExpense } from '../lib/orders'
import { groupDiscountNote, groupMembers } from '../lib/orderGroups'
import { PersonSelector } from '../components/expenses/PersonSelector'
import { Button } from '../components/ui/Button'
import { PERSON_OPTIONS, usePersonFilter } from '../lib/personFilter'
import { defaultView, localDateString, viewRange } from '../lib/expensePeriods'
import { useFirstMoneyMonth } from '../hooks/useFirstMoneyMonth'
import { useLeftoverRows } from '../hooks/useLeftover'
import { countsInBank, jointCentsBefore, leftoverCard, leftoverScope } from '../lib/leftover'
import { useTransfers } from '../hooks/useTransfers'
import { transfersBetween } from '../lib/transfers'
import { JOINT } from '../lib/payers'
import { TransfersSection } from '../components/expenses/TransfersSection'
import { AccountsSection } from '../components/expenses/AccountsSection'
import { AccountForm } from '../components/expenses/AccountForms'
import { useAccountRows, useAccounts } from '../hooks/useAccounts'
import { paymentsText } from '../lib/accounts'
import { currentExpensesSince } from '../lib/stores'
import { sortNewestFirst } from '../lib/recency'
import { categoryTotals, sumAmounts } from '../lib/moneySummary'
import { PEOPLE, personalExpenses, realExpense, withoutPartsNote } from '../lib/sharedParts'
import { Layers, ListChecks, PieChart, Plus, Receipt, Store, X } from 'lucide-react'

const expenseDate = (expense) => expense.expense_date

export function ExpensesPage() {
  // Data is loaded from `since`; looking further back moves it earlier.
  const [since, setSince] = useState(currentExpensesSince)
  const { expenses, loaded: expensesLoaded, categories, updateExpense, addCategory, renameCategory, moveCategory, deleteCategory, deleteExpense } = useExpenses(since)
  // Each person's part of a Shared expense (plan 9K) once supabase/029 has
  // run: the expenses read then carry the part columns (with none loaded
  // yet, one expense is read to see).
  const partsReady = useExpensePartsReady(expenses.length ? expenses : undefined)
  const {
    income,
    loaded: incomeLoaded,
    missing: incomeMissing,
    categories: incomeCategories,
    categoriesMissing: incomeCategoriesMissing,
    addIncome,
    updateIncome,
    deleteIncome,
    addCategory: addIncomeCategory,
    renameCategory: renameIncomeCategory,
    moveCategory: moveIncomeCategory,
    deleteCategory: deleteIncomeCategory,
  } = useIncome(since)
  const styleFor = useCategoryColors(categories, { subsFollowMain: true })
  const { byId: shopById, missing: shopsMissing } = useShops()
  const shopOf = (shopId) => (shopId ? shopById.get(shopId) : undefined)
  const incomeStyleFor = useCategoryColors(incomeCategories, { store: incomeCategoryColorStore, table: 'income_category_colors' })
  // Purchases (supabase/014; with supabase/021 and 023): a SHOP trip, a
  // MONEY purchase or merged expenses — one row each in the expense list.
  const flow = useFlow()
  const { rows: trips } = tripStore.useRows()
  const { rows: tripLines } = tripItemStore.useRows()
  const { rows: orders } = orderStore.useRows()
  const tripById = useMemo(() => new Map(trips.map((t) => [t.id, t])), [trips])
  const lineByExpense = useMemo(() => new Map(tripLines.filter((l) => l.expense_id).map((l) => [l.expense_id, l])), [tripLines])
  // The HOME item a purchase line went into: its stock unit says "2 box ·
  // 30 pcs each · 60 pcs" (plan 9H).
  const { rows: pantryRows } = pantryStore.useRows()
  const pantryById = useMemo(() => new Map(pantryRows.map((p) => [p.id, p])), [pantryRows])
  // supabase/032 (plan 9N): "Add expense" may attach a row to an item as a new name (K54).
  const namesReady = useItemNamesReady(pantryRows) === true
  const orderByExpense = useMemo(() => ordersByExpense(orders), [orders])
  const discountNote = (expense) => expenseDiscountNote(expense, (id) => orderByExpense.get(id))
  const orderExpenseIds = useMemo(() => new Set(orders.map((o) => o.expense_id).filter(Boolean)), [orders])
  // The expenses of an order group (plan 9I, supabase/028) are one row,
  // like a purchase; its "Order group" sheet opens from there too.
  const orderGroupOf = (expense) => orderByExpense.get(expense.id)?.group_id ?? null
  const orderGroupExpenses = (groupId) => expenses.filter((e) => orderGroupOf(e) === groupId)
  const [groupSheet, setGroupSheet] = useState(null)
  const openGroupButton = (groupId) => (
    <button type="button" onClick={() => setGroupSheet(groupId)} className="min-h-9 inline-flex items-center gap-1.5 text-[11px] font-bold text-[var(--color-accent)]">
      <Layers size={12} /> Open the order group
    </button>
  )
  const [bulkStore, setBulkStore] = useState(false)
  const [selecting, setSelecting] = useState(false)
  const tripOf = (tripId, items) => tripById.get(tripId) ?? { id: tripId, trip_date: items[0].expense_date, shop_id: null, source: 'shop' }
  // Every loaded expense of a purchase (the whole purchase, whatever the
  // filters show).
  const tripExpenses = (tripId) => expenses.filter((e) => e.trip_id === tripId)
  // "Change purchase ▾" (plan 9P K204, K207): the inline panel of a
  // purchase row (Store · Date · Paid by of the whole purchase: every
  // expense of it, also those a filter or a person pill hides), and of an
  // order group's row (saved like its "Order group" sheet).
  const purchasePanel = (trip) => (close) => {
    const all = tripExpenses(trip.id)
    return <PurchaseChangePanel trip={trip} expenses={all} shopId={tripShopId(all, trip)} flowReady={flow.ready} onClose={close} />
  }
  // The receipt photos of the purchases (plan 9S, K312); those of a SHOP
  // purchase are also in SHOP → Receipts (plan 9T, K322). A new one gets the purchase's day and id, so the purchase
  // itself must be loaded for that.
  const { photos, addPhoto, replacePhoto, deletePhoto } = useReceiptPhotos()
  const photosByTrip = useMemo(() => {
    const byTrip = new Map()
    for (const photo of photos) if (photo.trip_id) byTrip.set(photo.trip_id, [...(byTrip.get(photo.trip_id) ?? []), photo])
    return byTrip
  }, [photos])
  const photosOf = (tripId) => photosByTrip.get(tripId) ?? []
  const photoProps = (tripId) => {
    const trip = tripById.get(tripId)
    if (!trip && !photosOf(tripId).length) return {}
    return {
      photoCount: photosOf(tripId).length,
      photoPanel: <PurchasePhotos photos={photosOf(tripId)} addPhoto={trip ? (file) => addPhoto(file, trip.trip_date, trip.id) : null} replacePhoto={replacePhoto} deletePhoto={deletePhoto} />,
    }
  }
  const groupPanel = (groupId) => (close) => <OrderGroupChangePanel groupId={groupId} onClose={close} />

  // An expense of a purchase: deleting it alone would leave the rest of
  // the purchase as it is, so undoing the purchase the way it was made is
  // offered first — Reopen (SHOP), Undo the whole purchase (MONEY), or
  // for a merged expense taking it out of the purchase (Split), which
  // never deletes it. (A personal view's copy of a Shared expense stands
  // for the expense itself.) The last expense of a purchase made in MONEY
  // takes its receipt photos with it (plan 9T, K320), which is said first.
  const removeExpense = async (row) => {
    const expense = realExpense(row)
    if (!expense.trip_id) return deleteExpense(expense.id)
    const trip = tripById.get(expense.trip_id)
    const last = tripExpenses(expense.trip_id).length <= 1 && tripLines.filter((l) => l.trip_id === expense.trip_id && l.expense_id && l.expense_id !== expense.id).length === 0
    const photosGo = trip && !isShopPurchase(trip) ? photosGoText(photosOf(trip.id)) : ''
    const goWithLast = last ? photosGo : ''
    const source = expense.merged_at ? 'merged' : trip?.source ?? 'shop'
    const name = `"${expense.description || 'This expense'}"`
    const ask = {
      shop: {
        message: `${name} was recorded when a purchase was confirmed. Deleting only the expense leaves that purchase's stock and history as they are.`,
        first: { value: 'reopen', label: 'Reopen purchase', hint: 'Undoes its stock, history and expenses; the items go back to the cart.' },
      },
      money: {
        message: `${name} is part of a purchase entered in MONEY. Deleting only the expense leaves the rest of the purchase (and its HOME stock) as it is.`,
        first: { value: 'undo', label: 'Undo the whole purchase', hint: `Deletes all its expenses and takes back the stock it added to HOME.${photosGo}` },
      },
      merged: {
        message: `${name} was merged into a purchase. Taking it out keeps it as a single expense, with the store it had before.`,
        first: { value: 'split', label: 'Take it out of the purchase (Split)', hint: trip?.source === 'merged' && goWithLast ? `The expense isn't deleted.${goWithLast}` : 'Nothing is deleted.' },
      },
    }[source]
    const onlyHint =
      source === 'shop'
        ? 'The purchase stays, marked incomplete in Receipts.'
        : last && trip && !isShopPurchase(trip)
          ? `It is the last expense of this purchase.${goWithLast}`
          : 'The expense is deleted; the rest of the purchase stays.'
    const answer = await askDialog({
      title: 'Part of a purchase',
      message: ask.message,
      fields: [
        {
          name: 'how',
          type: 'choice',
          value: ask.first.value,
          options: [ask.first, { value: 'expense', label: 'Delete expense only', hint: onlyHint }],
        },
      ],
      confirmLabel: 'Continue',
    })
    if (answer?.how === 'reopen') await reopenTrip(expense.trip_id)
    else if (answer?.how === 'undo') await reopenTrip(expense.trip_id, null, 'money')
    else if (answer?.how === 'split') await splitPurchase(expense.trip_id, [expense.id])
    else if (answer?.how === 'expense') await deleteExpense(expense.id)
  }

  // Reopen / Undo purchase / Split for a whole purchase, from its row.
  const undoPurchase = (trip) => {
    const all = tripExpenses(trip.id)
    // Reopen counts the SHOP cards that go back to the cart (K96).
    const own = tripLines.filter((l) => l.trip_id === trip.id)
    return askUndoPurchase(trip, { count: all.length, ...(own.length ? { cards: cardCount(own) + all.filter((e) => e.merged_at).length } : {}), total: purchasePart(all, all).fullTotal, photos: photosOf(trip.id) })
  }

  // What a purchase or a single expense was paid from, when it isn't just
  // its payer's main account (plan 9U). The items of a purchase don't say
  // it one by one: its own row does, for the whole receipt.
  const paymentsNote = (list) => paymentsText(list.map(realExpense), accounts)
  const paidWith = (e) => (e.trip_id || orderGroupOf(e) ? '' : paymentsNote([e]))
  const renderExpense = (e, extra = {}) => <ExpenseRow key={e.id} expense={e} names={namesOf} shopOf={shopOf} noteOf={discountNote} payments={paidWith(e)} onEdit={editExpense} onDelete={removeExpense} {...extra} />

  // The period on screen (plan 9O K159–K161): a pill and its range.
  const [view, setView] = useState(() => defaultView('month'))
  const [paidByFilter, setPaidByFilter] = usePersonFilter('money.expensePerson')
  const [receivedByFilter, setReceivedByFilter] = usePersonFilter('money.incomePerson')
  const [addingExpense, setAddingExpense] = useState(false)
  const [editingExpense, setEditingExpense] = useState(null)
  // Edit always opens the expense itself, never a personal view's part.
  const editExpense = (row) => setEditingExpense(realExpense(row))

  // A period that starts before what is loaded moves `since` back to its
  // start ("All": the first month with data).
  const showView = (next) => {
    const start = localDateString(viewRange(next, new Date()).start)
    setSince((current) => (start < current ? start : current))
    setView(next)
  }
  const { startDate, endDate } = useMemo(() => {
    const { start, end } = viewRange(view, new Date())
    return { startDate: localDateString(start), endDate: localDateString(end) }
  }, [view])
  // The first month with data, for the years of the period pickers (K160c).
  const firstMonth = useFirstMoneyMonth(expenses, income)

  // Everything is shown by main category; sub-categories only appear
  // when a main category is opened.
  const { mainCategories, subsOf, mainOf, namesOf } = useMemo(() => categoryTree(categories), [categories])

  const periodExpenses = useMemo(() => expenses.filter((e) => e.expense_date >= startDate && e.expense_date < endDate), [expenses, startDate, endDate])
  // A person's pill (A1, plan 9K): their own expenses whole, plus their
  // part of each Shared expense that has parts — a copy whose amount is
  // the part, so every total, the summary, the charts, Totals per category
  // and the € chip follow unchanged. Everyone and Shared: whole amounts.
  // Before 029: exactly as before (only that person's own expenses).
  const filteredExpenses = useMemo(
    () => (partsReady ? personalExpenses(periodExpenses, paidByFilter) : periodExpenses.filter((e) => paidByFilter === 'all' || e.paid_by === paidByFilter)),
    [periodExpenses, paidByFilter, partsReady]
  )
  // What a person's total leaves out: the Shared expenses without parts.
  const partsNote = partsReady && PEOPLE.includes(paidByFilter) ? withoutPartsNote(periodExpenses) : ''

  // The transfers (supabase/033, plan 9P K221–K231): the period's, and
  // every one (null while they can't be trusted; [] before 033).
  const { rows: transferRows, ready: transfersReady, known: knownTransfers } = useTransfers()
  const periodTransfers = useMemo(() => (knownTransfers ? transfersBetween(knownTransfers, startDate, endDate) : null), [knownTransfers, startDate, endDate])
  const shownTransfers = useMemo(() => transfersBetween(transferRows, startDate, endDate), [transferRows, startDate, endDate])

  // The accounts (supabase/035, plan 9U) and every row their balances are
  // made of; with none of them the page is exactly what it was.
  const { accounts, ready: accountsReady } = useAccounts()
  const accountRows = useAccountRows(accounts)

  // The rows dated before the period's first day (plan 9O K164–K172), read
  // with only what they need, kept live, only shown, never saved: the
  // leftover, and Joint's money before the period (plan 9P K233, K234) —
  // so they are read for every period kind, Week too (Week still shows no
  // leftover, K169). Until they are read (or offline): null. The transfers
  // before the period count too (K221–K224); until they are known: null.
  const beforeRows = useLeftoverRows(startDate, { partsReady })
  const before = useMemo(
    () => (beforeRows && knownTransfers ? { ...beforeRows, transfers: knownTransfers.filter((t) => t.transfer_date < startDate) } : null),
    [beforeRows, knownTransfers, startDate]
  )
  // Joint's money before the period's first day, in cents (K233), or null
  // while it isn't known.
  const jointBeforeCents = useMemo(() => (before ? jointCentsBefore(before, startDate) : null), [before, startDate])

  // The Expenses / Orders "Paid by" pills (one state, K2): Everyone and the
  // accounts; "Shared" only in a period with a Shared expense (plan 9P
  // K216, the K174 way). While the expenses are still loading a chosen
  // "Shared" stays on offer; when it goes while chosen, the pill becomes
  // "Everyone" as a tap on "Everyone" does (so the device remembers that).
  const sharedExpensesShown = periodExpenses.some((e) => e.paid_by === 'shared') || (!expensesLoaded && paidByFilter === 'shared')
  const expensePersonOptions = useMemo(() => (sharedExpensesShown ? PERSON_OPTIONS : PERSON_OPTIONS.filter((o) => o.value !== 'shared')), [sharedExpensesShown])
  useEffect(() => {
    if (!sharedExpensesShown && paidByFilter === 'shared') setPaidByFilter('all')
  }, [sharedExpensesShown, paidByFilter, setPaidByFilter])

  const periodIncome = useMemo(() => income.filter((i) => i.income_date >= startDate && i.income_date < endDate), [income, startDate, endDate])
  const filteredIncome = useMemo(
    () => periodIncome.filter((i) => receivedByFilter === 'all' || i.received_by === receivedByFilter),
    [periodIncome, receivedByFilter]
  )
  // Income's "Shared" pill only in a period with Shared income (plan 9O
  // K174); while the income is still loading a chosen "Shared" stays on
  // offer. When it goes while chosen, the pill becomes "Everyone" exactly
  // as a tap on "Everyone" does (so the device remembers that too).
  // "Joint" the same way, shown also with a transfer to or from Joint or a
  // Joint starting balance in the period (plan 9P K216a, K222), so both
  // pills can be on Joint: the Joint account's card. Also when Joint's money
  // before the period's first day is not €0.00 (K233, every period kind), or
  // Joint has an account (plan 9U);
  // while that isn't known a chosen "Joint" stays on offer.
  const sharedIncomeShown = periodIncome.some((i) => i.received_by === 'shared') || (!incomeLoaded && receivedByFilter === 'shared')
  const jointIncomeShown =
    periodIncome.some((i) => i.received_by === JOINT) ||
    (periodTransfers ?? []).some((t) => t.from_code === JOINT || t.to_code === JOINT) ||
    (jointBeforeCents !== null && jointBeforeCents !== 0) ||
    accounts.some((a) => a.owner_code === JOINT) ||
    ((!incomeLoaded || !periodTransfers || jointBeforeCents === null) && receivedByFilter === JOINT)
  const incomePersonOptions = useMemo(
    () => PERSON_OPTIONS.filter((o) => (o.value !== 'shared' || sharedIncomeShown) && (o.value !== JOINT || jointIncomeShown)),
    [sharedIncomeShown, jointIncomeShown]
  )
  useEffect(() => {
    if ((!sharedIncomeShown && receivedByFilter === 'shared') || (!jointIncomeShown && receivedByFilter === JOINT)) setReceivedByFilter('all')
  }, [sharedIncomeShown, jointIncomeShown, receivedByFilter, setReceivedByFilter])

  const total = sumAmounts(filteredExpenses)
  const incomeTotal = sumAmounts(filteredIncome)

  // The leftover from the months before the period (plan 9O K164–K172),
  // from `before` (above). Until those rows are read (or offline): no line
  // and no bar. Until the transfers are known: no line, no bar, no transfer
  // number.
  // From the day accounts start BALANCE is what is in them (plan 9U): their
  // rows are needed then, and until they are known nothing of it shows.
  const { line: leftoverLine, available, moves } = useMemo(() => {
    const scope = leftoverScope(receivedByFilter, paidByFilter)
    const inBank = Boolean(scope) && countsInBank(accounts, scope, endDate)
    return leftoverCard({
      view,
      incomePerson: receivedByFilter,
      expensesPerson: paidByFilter,
      income: incomeTotal,
      expenses: total,
      before,
      transfers: inBank && !accountRows ? null : periodTransfers,
      partsReady: partsReady === true,
      bank: inBank
        ? {
            accounts,
            from: startDate,
            to: endDate,
            today: localDateString(),
            rows: { expenses: periodExpenses, income: periodIncome, transfers: periodTransfers ?? [], entries: accountRows?.entries ?? [] },
            since: accountRows,
          }
        : null,
    })
  }, [view, receivedByFilter, paidByFilter, incomeTotal, total, before, periodTransfers, partsReady, accounts, accountRows, periodExpenses, periodIncome, startDate, endDate])

  // "Joint now €…" in Transfers (plan 9P K234): Joint's money before the
  // day after the period's last day — every Joint row up to and including
  // the period's end (future-dated rows of a running period count, K192),
  // in every period kind, also ≤ 0; not affected by the pills. The rows
  // before the period plus the period's own; hidden while any of them isn't
  // known (not read, offline, a failed read).
  const jointNow = useMemo(() => {
    if (!before || !expensesLoaded || !incomeLoaded) return null
    const rows = { expenses: [...before.expenses, ...periodExpenses], income: [...before.income, ...periodIncome], transfers: knownTransfers }
    return jointCentsBefore(rows, endDate) / 100
  }, [before, expensesLoaded, incomeLoaded, periodExpenses, periodIncome, knownTransfers, endDate])

  const totals = useMemo(() => categoryTotals(filteredExpenses, mainOf), [filteredExpenses, mainOf])

  // The expense charts and list share one filter state (plan 9O K148): the
  // charts and their chips stay visible, the list is inside "Expenses (N)".
  const explorer = useMoneyExplorer({ entries: filteredExpenses, dateOf: expenseDate, categoryOf: mainOf, view, scope: paidByFilter, styleFor, shopById })
  // The closed bars (K146–K151): closed each time Money opens (page state
  // only, nothing remembered), kept as they are through a new period, a
  // new pill or a saved expense; a chart tap opens "Expenses (N)" (K147).
  const [totalsOpen, setTotalsOpen] = useState(false)
  const [expensesOpen, setExpensesOpen] = useState(false)
  // "Select" opens "Expenses (N)" (K149) and starts, like it leaves, with
  // no filter — as when the list was built again.
  const startSelecting = () => {
    explorer.reset()
    setExpensesOpen(true)
    setSelecting(true)
  }
  const stopSelecting = () => {
    explorer.reset()
    setSelecting(false)
  }
  // Closing "Expenses (N)" while selecting ends Select like "Stop
  // selecting" does (K178).
  const toggleExpenses = () => {
    if (expensesOpen && selecting) stopSelecting()
    setExpensesOpen((v) => !v)
  }
  // One row per purchase (SHOP trip, MONEY purchase or merged expenses,
  // with supabase/021), and the other expenses one row per main category
  // per day. The group with the most recent entry comes first (the newest
  // day, and within a day the one entered last), and the expenses inside a
  // group are newest first too. With a category filter on, a purchase row
  // shows only that category's part "of total €80".
  const subNameOf = (main) => (categoryId) => (categoryId && categoryId !== main?.id ? categories.find((c) => c.id === categoryId)?.name : null)
  const expenseGroups = (entries) =>
    groupPurchases(entries, { mainOf, tripsOn: flow.ready, orderGroupOf }).map((g) => {
      if (g.orderGroupId) {
        const members = groupMembers(g.orderGroupId, orders)
        return (
          <PurchaseGroup
            key={g.key}
            group={g}
            trip={null}
            shop={shopOf(members[0]?.shop_id ?? g.items[0].shop_id)}
            fullTotal={purchasePart(g.items, orderGroupExpenses(g.orderGroupId)).fullTotal}
            mainOf={mainOf}
            subName={(categoryId) => (categoryId && mainOf(categoryId)?.id !== categoryId ? categories.find((c) => c.id === categoryId)?.name : null)}
            styleFor={styleFor}
            onEdit={editExpense}
            onDelete={removeExpense}
            icon={Layers}
            note={groupDiscountNote(members) || null}
            noteOf={discountNote}
            payments={paymentsNote(orderGroupExpenses(g.orderGroupId))}
            extra={openGroupButton(g.orderGroupId)}
            changePanel={groupPanel(g.orderGroupId)}
          />
        )
      }
      if (!g.tripId) {
        return (
          <ExpenseGroup
            key={g.key}
            group={g}
            color={styleFor(g.main?.id)}
            styleFor={styleFor}
            shopOf={shopOf}
            subName={subNameOf(g.main)}
            noteOf={discountNote}
            paymentsOf={paidWith}
            onEdit={editExpense}
            onDelete={removeExpense}
          />
        )
      }
      const trip = tripOf(g.tripId, g.items)
      const all = tripExpenses(g.tripId)
      return (
        <PurchaseGroup
          key={g.key}
          group={g}
          trip={trip}
          shop={shopOf(tripShopId(all.length ? all : g.items, tripById.get(g.tripId)))}
          fullTotal={purchasePart(g.items, all).fullTotal}
          payments={paymentsNote(all.length ? all : g.items)}
          mainOf={mainOf}
          subName={(categoryId) => (categoryId && mainOf(categoryId)?.id !== categoryId ? categories.find((c) => c.id === categoryId)?.name : null)}
          styleFor={styleFor}
          lineOf={(e) => lineByExpense.get(e.id) ?? null}
          itemOf={(line) => pantryById.get(line.pantry_item_id) ?? null}
          onEdit={editExpense}
          onDelete={removeExpense}
          changePanel={purchasePanel(trip)}
          {...photoProps(g.tripId)}
          onUndo={undoPurchase}
          onSplitMerged={(t) => splitPurchase(t.id)}
        />
      )
    })

  return (
    <div className="space-y-6">
      <div className="space-y-4">
        <PeriodPicker view={view} onView={showView} firstMonth={firstMonth} />

        <MoneySummary
          income={incomeTotal}
          expenses={total}
          incomePerson={receivedByFilter}
          expensesPerson={paidByFilter}
          expensesNote={partsNote}
          leftover={leftoverLine}
          available={available}
          moves={moves}
        />
      </div>

      <IncomeSection
        entries={filteredIncome}
        total={incomeTotal}
        missing={incomeMissing}
        categories={incomeCategories}
        categoriesMissing={incomeCategoriesMissing}
        styleFor={incomeStyleFor}
        view={view}
        person={receivedByFilter}
        onPerson={setReceivedByFilter}
        personOptions={incomePersonOptions}
        addIncome={addIncome}
        updateIncome={updateIncome}
        deleteIncome={deleteIncome}
        addCategory={addIncomeCategory}
        renameCategory={renameIncomeCategory}
        moveCategory={moveIncomeCategory}
        deleteCategory={deleteIncomeCategory}
      />

      {accounts.length > 0 ? (
        <AccountsSection
          accounts={accounts}
          rows={accountRows}
          from={startDate}
          to={endDate}
          transfers={transferRows}
          orders={orders}
          mainCategories={mainCategories}
          subsOf={subsOf}
          shopName={(id) => shopOf(id)?.name ?? null}
        />
      ) : (
        <TransfersSection
          rows={shownTransfers}
          allRows={transferRows}
          ready={transfersReady}
          jointNow={jointNow}
          accountForm={accountsReady === true ? (close) => <AccountForm accounts={accounts} onClose={close} /> : null}
        />
      )}

      <OrdersSection
        person={paidByFilter}
        onPerson={setPaidByFilter}
        personOptions={expensePersonOptions}
        shopById={shopById}
        categories={categories}
        mainCategories={mainCategories}
        subsOf={subsOf}
        namesOf={namesOf}
        addCategory={addCategory}
        renameCategory={renameCategory}
        moveCategory={moveCategory}
        deleteCategory={deleteCategory}
        styleFor={styleFor}
      />

      <section className="space-y-4">
        <div className="flex flex-wrap justify-between items-center gap-2">
          <h2 className="text-xl font-extrabold text-[var(--color-primary)]">Expenses</h2>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-mono font-bold text-[var(--color-accent)] bg-[var(--color-surface)] px-3 py-1.5 rounded-full border border-[var(--color-border)] shadow-sm">
              €{total.toFixed(2)}
            </span>
            {!addingExpense && !selecting && flow.ready && (
              <Button variant="ghost" onClick={startSelecting} className="px-3 py-1.5 text-xs">
                <ListChecks size={14} /> Select
              </Button>
            )}
            {!addingExpense && (
              <Button variant="ghost" onClick={() => setAddingExpense(true)} className="px-3 py-1.5 text-xs">
                <Plus size={14} /> Add expense
              </Button>
            )}
          </div>
        </div>

        <PersonSelector value={paidByFilter} onChange={setPaidByFilter} label="Paid by" options={expensePersonOptions} />

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {flow.ready && (
            <button type="button" onClick={() => setBulkStore(true)} className="min-h-9 inline-flex items-center gap-1.5 text-[11px] font-bold text-[var(--color-accent)]">
              <Store size={12} /> Set the store of several expenses…
            </button>
          )}
          <DeleteOldPhotos part="money" />
        </div>

        {addingExpense && (
          <PurchaseForm
            expenseCategories={categories}
            mainCategories={mainCategories}
            subsOf={subsOf}
            addCategory={addCategory}
            renameCategory={renameCategory}
            moveCategory={moveCategory}
            deleteCategory={deleteCategory}
            styleFor={styleFor}
            onClose={() => setAddingExpense(false)}
            partsReady={partsReady}
            namesReady={namesReady}
          />
        )}

        {/* While selecting, the charts and their chips are hidden (round 4). */}
        {!selecting && <ExplorerCharts explorer={explorer} plural="expenses" shopsMissing={shopsMissing} onPick={() => setExpensesOpen(true)} />}

        <div className="space-y-2">
          <ClosedBar icon={PieChart} label={`Totals per category (${totals.length})`} value={`€${total.toFixed(2)}`} open={totalsOpen} onToggle={() => setTotalsOpen((v) => !v)} />
          {totalsOpen && <CategoryTotals totals={totals} styleFor={styleFor} />}
        </div>

        <div className="space-y-2">
          <ClosedBar icon={Receipt} label={`Expenses ${explorer.count}`} open={expensesOpen} onToggle={toggleExpenses} />
          {expensesOpen &&
            (selecting ? (
              // In place of the two "Sort by" buttons and the list (K149). A person's pill
              // lists only their own expenses to merge (K20), as before 9K;
              // Shared ones are merged from Everyone or Shared.
              <SelectExpenses
                expenses={sortNewestFirst(filteredExpenses.filter((e) => !e.sharedPart), expenseDate)}
                orderExpenseIds={orderExpenseIds}
                names={namesOf}
                shopOf={shopOf}
                trips={trips}
                allExpenses={expenses}
                onDone={stopSelecting}
              />
            ) : (
              <ExplorerList
                explorer={explorer}
                plural="expenses"
                noun={['expense', 'expenses']}
                styleFor={styleFor}
                renderDefault={expenseGroups}
                renderEntry={renderExpense}
                renderEntries={
                  flow.ready
                    ? (items) =>
                        bundleTrips(items, orderGroupOf).map((part) =>
                          part.entry ? (
                            renderExpense(part.entry, part.entry.trip_id ? { ...photoProps(part.entry.trip_id), payments: paymentsNote(tripExpenses(part.entry.trip_id)) } : {})
                          ) : part.orderGroupId ? (
                            <TripRow
                              key={part.key}
                              part={part}
                              trip={null}
                              shop={shopOf(groupMembers(part.orderGroupId, orders)[0]?.shop_id ?? part.items[0].shop_id)}
                              fullTotal={purchasePart(part.items, orderGroupExpenses(part.orderGroupId)).fullTotal}
                              payments={paymentsNote(orderGroupExpenses(part.orderGroupId))}
                              renderEntry={renderExpense}
                              icon={Layers}
                              note={groupDiscountNote(groupMembers(part.orderGroupId, orders)) || null}
                              extra={openGroupButton(part.orderGroupId)}
                              changePanel={groupPanel(part.orderGroupId)}
                            />
                          ) : (
                            <TripRow
                              key={part.key}
                              part={part}
                              trip={tripOf(part.tripId, part.items)}
                              shop={shopOf(tripShopId(part.items, tripById.get(part.tripId)))}
                              fullTotal={purchasePart(part.items, tripExpenses(part.tripId)).fullTotal}
                              payments={paymentsNote(tripExpenses(part.tripId))}
                              renderEntry={renderExpense}
                              lineOf={(e) => lineByExpense.get(e.id) ?? null}
                              changePanel={purchasePanel(tripOf(part.tripId, part.items))}
                              {...photoProps(part.tripId)}
                            />
                          )
                        )
                    : null
                }
              />
            ))}
        </div>

        {groupSheet && <OrderGroupSheet groupId={groupSheet} shopById={shopById} onClose={() => setGroupSheet(null)} />}
        {bulkStore && <BulkStoreDialog expenses={filteredExpenses.map(realExpense)} shopOf={shopOf} names={namesOf} onClose={() => setBulkStore(false)} />}

        {editingExpense && (
          <div data-unsaved className="fixed inset-0 z-30 bg-black/60 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => setEditingExpense(null)}>
            <div
              onClick={(e) => e.stopPropagation()}
              className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-t-3xl sm:rounded-3xl w-full sm:max-w-md max-h-[90vh] overflow-y-auto p-5 space-y-4"
            >
              <div className="flex justify-between items-center">
                <p className="text-sm font-extrabold text-[var(--color-primary)]">Edit expense</p>
                <button onClick={() => setEditingExpense(null)} aria-label="Close" className="text-[var(--color-icon-muted)] hover:text-[var(--color-text)] p-1">
                  <X size={18} />
                </button>
              </div>
              <ExpenseForm
                initial={editingExpense}
                submitLabel="Save"
                categories={categories}
                mainCategories={mainCategories}
                subsOf={subsOf}
                addCategory={addCategory}
                renameCategory={renameCategory}
                moveCategory={moveCategory}
                deleteCategory={deleteCategory}
                styleFor={styleFor}
                onCancel={() => setEditingExpense(null)}
                onClose={() => setEditingExpense((now) => (now === editingExpense ? null : now))}
                onSubmit={(values, { tripId, photos: chosen }) => (chosen.length ? saveExpenseWithPhotos(editingExpense.id, values, { tripId, photos: chosen }) : updateExpense(editingExpense.id, values))}
                partsReady={partsReady}
                receipt={!editingExpense.trip_id && !orderExpenseIds.has(editingExpense.id)}
                ofOrder={orderExpenseIds.has(editingExpense.id)}
                purchaseExpenses={editingExpense.trip_id ? tripExpenses(editingExpense.trip_id) : undefined}
              />
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
