-- 035: accounts in MONEY (docs/plan-oct-2026.md "9U. Accounts", K9,
-- K257–K263, K328–K340). "Paid by" stays whose cost it is; NEW is the
-- account the money left ("From account") or arrived in ("To account").
--
-- Everything counts from the START: the earliest opening_date of all
-- accounts, read from the data, never written here. A row dated before it
-- has no account. Until an account is added nothing changes at all.
--
-- New tables
--   money_accounts        one row per account: name, owner_code (a payer code,
--                         never "shared"), kind (bank | wallet | cash |
--                         voucher), is_main (one per owner), opening_date,
--                         opening_amount (EMPTY = not filled in yet; may be
--                         below 0), sort, archived_at, the last check
--                         (day, real balance, difference)
--   account_entries       corrections and expired vouchers: a signed amount
--                         on one account. A correction needs a note; expired
--                         only on a voucher account, below 0, never more than
--                         its balance
--   debt_settlements      a debt paid back: with its transfer (gone with it),
--                         or without one ("Count it as a deposit")
-- New columns (all empty in every row that exists)
--   expenses.account_id     the account that paid it
--   expenses.account_parts  [{ account_id, amount }], only when ONE expense was
--                           paid from two or more accounts; then account_id is
--                           empty
--   income.account_id       the account it arrived in
--   orders.account_id       the account of an online order (follows like paid_by)
--   transfers.from_account, transfers.to_account
--
-- An account's balance is its opening amount and the rows themselves
-- (expenses, income, transfers, account_entries); there is no payments
-- table to keep in step, so delete + Undo, Edit, Merge, Split and Reopen
-- stay right by themselves.
--
-- Triggers (before a row is saved, by ANY app version or function)
--   expenses, income      before the start: the account columns are emptied.
--                         From the start on, with no account: the main account
--                         of the payer / receiver (left empty when there is
--                         none open that day: MONEY counts those entries).
--                         account_parts: two or more different accounts, each
--                         above 0, together exactly the expense. An account not
--                         open yet that day is refused. A changed payer never
--                         changes the account here: the app does that.
--   transfers             the same; from_code / to_code become the owners of
--                         the accounts, so the counts made before stay right.
--                         A new "Starting balance" from the start on is refused
--                         (it is the opening balance now).
--   money_accounts        the first account of an owner is the main one; the
--                         owner of a used account is fixed; a used account is
--                         never removed; archive only at 0 and not the main one
--   account_entries       the rules above
--   transfers (after)     a settlement keeps the day and amount of its transfer
--
-- Functions for the app (household only, 42501; each all or nothing)
--   confirm_purchase_accounts(payload)   confirm_shopping_trip (unchanged) and
--                         then the account of each line's expense, by the
--                         line's position. The same request twice: nothing more.
--   save_order_group_accounts(payload)   save_order_group (unchanged) and the
--                         account of its orders and their expenses
--   change_purchase(payload)             034's, now also with account_id and
--                         account_parts per expense. A request WITHOUT these
--                         keys does exactly what 034 did.
--   set_main_account(account_id)         another main account
--   fill_main_accounts()                 main accounts on entries without one;
--                         gives back how many
--   correction_to_expense(payload)       a minus correction becomes an expense
--                         (and back, for Undo): both or nothing
--   save_settlement(payload)             a settlement with its transfer
-- Helpers read by the triggers: accounts_start(), main_account_on(owner, day),
-- account_first_use(account), account_balance(account, until).
--
-- transfers_codes_ok is replaced: a transfer between two DIFFERENT accounts
-- of the same owner is allowed now; the old rule stays for every other row.
-- Every function: security invoker, search_path = public, closed to public
-- and anon. No other table, function, policy or grant changes.
--
-- Running this file writes ONE row at most: the income category "Refunds",
-- when there is none of that name. No existing row changes. Safe to run twice.
--
-- Words Supabase may warn about ("destructive operation"):
--   drop     yes — the policy "household_only" of the three new tables (made
--            again right after) and the check transfers_codes_ok (made again
--            in the same step); no table, column or data
--   delete   yes — in grants and in "on delete" of the new links; one real
--            delete only INSIDE correction_to_expense (the correction that
--            became an expense, or that expense on Undo); none runs while
--            this file is run
--   truncate no
--   update   yes — in trigger definitions, in grants, and INSIDE the functions,
--            when the app calls them later; none runs while this file is run
--
-- The app is deployed before this file is run and works before it.
-- The SELECT at the end is the check: 40 rows, every one must say ok.
--
-- Run in the Supabase SQL Editor, after 034.

begin;

do $$
begin
  if to_regprocedure('public.is_household_member()') is null then
    raise exception 'Run 015_lock_to_household.sql first.';
  end if;
  if to_regprocedure('public.save_order_group(jsonb)') is null then
    raise exception 'Run 028_order_groups.sql first.';
  end if;
  if to_regclass('public.transfers') is null then
    raise exception 'Run 033_transfers.sql first.';
  end if;
  if to_regprocedure('public.change_purchase(jsonb)') is null then
    raise exception 'Run 034_change_purchase.sql first.';
  end if;
end $$;

-- ── 1. The accounts ──────────────────────────────────────────────
create table if not exists money_accounts (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  owner_code text not null,
  kind text not null default 'bank',
  is_main boolean not null default false,
  opening_date date not null,
  opening_amount numeric(12, 2),
  sort integer not null default 0,
  archived_at timestamptz,
  last_check_date date,
  last_check_amount numeric(12, 2),
  last_check_diff numeric(12, 2),
  created_at timestamptz not null default now(),
  constraint money_accounts_name_ok check (btrim(name) <> ''),
  constraint money_accounts_owner_ok check (btrim(owner_code) <> '' and owner_code <> 'shared'),
  constraint money_accounts_kind_ok check (kind in ('bank', 'wallet', 'cash', 'voucher')),
  constraint money_accounts_main_ok check (not (is_main and archived_at is not null))
);

-- One account per name, whatever the capitals; one main account per owner.
create unique index if not exists money_accounts_name_key on money_accounts (lower(btrim(name)));
create unique index if not exists money_accounts_main_key on money_accounts (owner_code) where is_main;

-- ── 2. The account of each entry ─────────────────────────────────
alter table expenses add column if not exists account_id uuid references money_accounts(id) on delete restrict;
alter table expenses add column if not exists account_parts jsonb;
alter table income add column if not exists account_id uuid references money_accounts(id) on delete restrict;
alter table orders add column if not exists account_id uuid references money_accounts(id) on delete restrict;
alter table transfers add column if not exists from_account uuid references money_accounts(id) on delete restrict;
alter table transfers add column if not exists to_account uuid references money_accounts(id) on delete restrict;

create index if not exists expenses_account_idx on expenses (account_id) where account_id is not null;
create index if not exists income_account_idx on income (account_id) where account_id is not null;
create index if not exists orders_account_idx on orders (account_id) where account_id is not null;
create index if not exists transfers_from_account_idx on transfers (from_account) where from_account is not null;
create index if not exists transfers_to_account_idx on transfers (to_account) where to_account is not null;

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.expenses'::regclass and conname = 'expenses_account_ok') then
    alter table expenses add constraint expenses_account_ok
      check (account_parts is null or (account_id is null and jsonb_typeof(account_parts) = 'array'));
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.transfers'::regclass and conname = 'transfers_accounts_ok') then
    alter table transfers add constraint transfers_accounts_ok
      check (from_account is null or to_account is null or from_account <> to_account);
  end if;
  -- Between two accounts of the same owner: allowed when both are named.
  if not exists (select 1 from pg_constraint where conrelid = 'public.transfers'::regclass and conname = 'transfers_codes_ok'
                 and pg_get_constraintdef(oid) like '%from_account%') then
    alter table transfers drop constraint if exists transfers_codes_ok;
    alter table transfers add constraint transfers_codes_ok
      check (btrim(to_code) <> '' and (from_code is null or (btrim(from_code) <> ''
             and (from_code <> to_code or (from_account is not null and to_account is not null)))));
  end if;
end $$;

-- ── 3. Corrections and expired vouchers; debts paid back ─────────
create table if not exists account_entries (
  id uuid primary key default gen_random_uuid(),
  kind text not null,
  account_id uuid not null references money_accounts(id) on delete restrict,
  entry_date date not null,
  amount numeric(12, 2) not null,
  note text,
  created_at timestamptz not null default now(),
  constraint account_entries_kind_ok check (kind in ('correction', 'expired')),
  constraint account_entries_amount_ok check (amount <> 0 and (kind <> 'expired' or amount < 0)),
  constraint account_entries_note_ok check (kind <> 'correction' or btrim(coalesce(note, '')) <> '')
);
create index if not exists account_entries_account_idx on account_entries (account_id, entry_date);

create table if not exists debt_settlements (
  id uuid primary key default gen_random_uuid(),
  settle_date date not null,
  debtor_code text not null,
  creditor_code text not null,
  amount numeric(12, 2) not null,
  transfer_id uuid references transfers(id) on delete cascade,
  note text,
  created_at timestamptz not null default now(),
  constraint debt_settlements_amount_ok check (amount > 0),
  constraint debt_settlements_codes_ok check (btrim(debtor_code) <> '' and btrim(creditor_code) <> '' and debtor_code <> creditor_code)
);
create unique index if not exists debt_settlements_transfer_key on debt_settlements (transfer_id) where transfer_id is not null;

-- Locked to the household, live sync on (the three new tables only).
do $$
declare
  t text;
begin
  foreach t in array array['money_accounts', 'account_entries', 'debt_settlements'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "household_only" on public.%I', t);
    execute format('create policy "household_only" on public.%I for all to authenticated using (public.is_household_member()) with check (public.is_household_member())', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ── 4. Helpers (read only; row level security decides what is seen) ─
-- The day accounts start; empty while there is none.
create or replace function accounts_start()
returns date
language sql
stable
security invoker
set search_path = public
as $$ select min(a.opening_date) from money_accounts a $$;

-- The owner's main account, when it is open on that day.
create or replace function main_account_on(owner text, day date)
returns uuid
language sql
stable
security invoker
set search_path = public
as $$ select a.id from money_accounts a where a.owner_code = owner and a.is_main and a.opening_date <= day $$;

-- The first day anything uses an account; empty = never used.
create or replace function account_first_use(account uuid)
returns date
language sql
stable
security invoker
set search_path = public
as $$
  select min(u.day) from (
    select min(e.expense_date) as day from expenses e where e.account_id = account
    union all select min(e.expense_date) from expenses e
      where e.account_parts is not null and e.account_parts @> jsonb_build_array(jsonb_build_object('account_id', account))
    union all select min(i.income_date) from income i where i.account_id = account
    union all select min(o.order_date) from orders o where o.account_id = account
    union all select min(t.transfer_date) from transfers t where t.from_account = account or t.to_account = account
    union all select min(x.entry_date) from account_entries x where x.account_id = account
  ) u
$$;

-- An account's balance with every entry up to that day (all of them when
-- no day is given); empty while its opening balance is.
create or replace function account_balance(account uuid, until date default null)
returns numeric
language sql
stable
security invoker
set search_path = public
as $$
  select a.opening_amount
    + coalesce((select sum(round(i.amount, 2)) from income i where i.account_id = a.id and (until is null or i.income_date <= until)), 0)
    - coalesce((select sum(round(e.amount, 2)) from expenses e where e.account_id = a.id and (until is null or e.expense_date <= until)), 0)
    - coalesce((select sum((p->>'amount')::numeric) from expenses e cross join lateral jsonb_array_elements(e.account_parts) p
                where e.account_parts is not null and p->>'account_id' = a.id::text and (until is null or e.expense_date <= until)), 0)
    + coalesce((select sum(t.amount) from transfers t where t.to_account = a.id and (until is null or t.transfer_date <= until)), 0)
    - coalesce((select sum(t.amount) from transfers t where t.from_account = a.id and (until is null or t.transfer_date <= until)), 0)
    + coalesce((select sum(x.amount) from account_entries x where x.account_id = a.id and (until is null or x.entry_date <= until)), 0)
  from money_accounts a where a.id = account
$$;

-- ── 5. Triggers ──────────────────────────────────────────────────
create or replace function expenses_set_account()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_start date := accounts_start();
  v_ids uuid[];
  v_count integer;
  v_sum numeric;
  v_ok boolean;
  v_name text;
  v_opens date;
begin
  if jsonb_typeof(new.account_parts) = 'null' then
    new.account_parts := null;
  end if;
  -- No accounts yet, or a day before they start: exactly as before.
  if v_start is null or new.expense_date < v_start then
    new.account_id := null;
    new.account_parts := null;
    return new;
  end if;

  if new.account_parts is null then
    if new.account_id is null then
      new.account_id := main_account_on(new.paid_by, new.expense_date);
      return new;
    end if;
    v_ids := array[new.account_id];
  else
    if new.account_id is not null then
      raise exception 'An expense has one account, or an amount per account, not both. Nothing was changed.';
    end if;
    if jsonb_typeof(new.account_parts) <> 'array' then
      raise exception 'The amounts per account are not readable. Nothing was changed.';
    end if;
    select array_agg(distinct x.account_id), count(*), coalesce(sum(x.amount), 0),
           coalesce(bool_and(x.account_id is not null and x.amount is not null and x.amount > 0 and x.amount = round(x.amount, 2)), false)
    into v_ids, v_count, v_sum, v_ok
    from jsonb_to_recordset(new.account_parts) as x(account_id uuid, amount numeric);
    if v_count < 2 or not v_ok or cardinality(v_ids) <> v_count then
      raise exception 'An expense paid from several accounts needs two or more different accounts, each with an amount above 0. Nothing was changed.';
    end if;
    if v_sum <> round(new.amount, 2) then
      raise exception 'The amounts per account (€%) must add up to the expense (€%) exactly. Nothing was changed.', to_char(v_sum, 'FM9999999990.00'), to_char(round(new.amount, 2), 'FM9999999990.00');
    end if;
  end if;

  -- Every account is there (held, so it can't be removed meanwhile) and open.
  perform 1 from money_accounts a where a.id = any(v_ids) for key share;
  if (select count(*) from money_accounts a where a.id = any(v_ids)) <> cardinality(v_ids) then
    raise exception 'The chosen account was removed meanwhile — pick another one. Nothing was changed.';
  end if;
  select a.name, a.opening_date into v_name, v_opens from money_accounts a
  where a.id = any(v_ids) and a.opening_date > new.expense_date order by a.opening_date desc limit 1;
  if found then
    raise exception '"%" starts on % — pick another account for %. Nothing was changed.', v_name, to_char(v_opens, 'DD/MM/YYYY'), to_char(new.expense_date, 'DD/MM/YYYY');
  end if;
  return new;
end $$;

create or replace function income_set_account()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_start date := accounts_start();
  v_name text;
  v_opens date;
begin
  if v_start is null or new.income_date < v_start then
    new.account_id := null;
    return new;
  end if;
  if new.account_id is null then
    new.account_id := main_account_on(new.received_by, new.income_date);
    return new;
  end if;
  select a.name, a.opening_date into v_name, v_opens from money_accounts a where a.id = new.account_id;
  if not found then
    raise exception 'The chosen account was removed meanwhile — pick another one. Nothing was changed.';
  end if;
  if v_opens > new.income_date then
    raise exception '"%" starts on % — pick another account for %. Nothing was changed.', v_name, to_char(v_opens, 'DD/MM/YYYY'), to_char(new.income_date, 'DD/MM/YYYY');
  end if;
  return new;
end $$;

create or replace function transfers_set_account()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_start date := accounts_start();
  v_from money_accounts;
  v_to money_accounts;
  v_late money_accounts;
begin
  if v_start is null or new.transfer_date < v_start then
    new.from_account := null;
    new.to_account := null;
    if v_start is not null and new.from_code = new.to_code then
      raise exception 'Before % a transfer goes between two different people. Nothing was changed.', to_char(v_start, 'DD/MM/YYYY');
    end if;
    return new;
  end if;

  -- An older app version changes only the payer: the account follows it.
  if tg_op = 'UPDATE' then
    if new.from_code is distinct from old.from_code and new.from_account is not distinct from old.from_account then
      new.from_account := null;
    end if;
    if new.to_code is distinct from old.to_code and new.to_account is not distinct from old.to_account then
      new.to_account := null;
    end if;
  end if;

  -- Money from no one: a "Starting balance". Accounts have their opening
  -- balance; one saved before stays as it is and counts in no account.
  if new.from_code is null and new.from_account is null then
    if tg_op = 'INSERT' or old.from_code is not null or old.transfer_date < v_start then
      raise exception 'Since % a starting balance is the opening balance of an account (Money → Accounts). Nothing was changed.', to_char(v_start, 'DD/MM/YYYY');
    end if;
    new.to_account := null;
    return new;
  end if;

  if new.from_account is null then
    new.from_account := main_account_on(new.from_code, new.transfer_date);
  end if;
  if new.to_account is null then
    new.to_account := main_account_on(new.to_code, new.transfer_date);
  end if;
  if new.from_account is not null then
    select * into v_from from money_accounts a where a.id = new.from_account;
    if not found then
      raise exception 'The chosen account was removed meanwhile — pick another one. Nothing was changed.';
    end if;
    new.from_code := v_from.owner_code;
  end if;
  if new.to_account is not null then
    select * into v_to from money_accounts a where a.id = new.to_account;
    if not found then
      raise exception 'The chosen account was removed meanwhile — pick another one. Nothing was changed.';
    end if;
    new.to_code := v_to.owner_code;
  end if;
  if new.from_account = new.to_account then
    raise exception 'A transfer goes between two different accounts. Nothing was changed.';
  end if;
  v_late := case when v_from.opening_date > new.transfer_date then v_from when v_to.opening_date > new.transfer_date then v_to end;
  if v_late.id is not null then
    raise exception '"%" starts on % — pick another account for %. Nothing was changed.', v_late.name, to_char(v_late.opening_date, 'DD/MM/YYYY'), to_char(new.transfer_date, 'DD/MM/YYYY');
  end if;
  return new;
end $$;

-- A settlement is its transfer: the same day and amount, between the same two.
create or replace function transfers_keep_settlement()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  s debt_settlements;
begin
  select * into s from debt_settlements d where d.transfer_id = new.id;
  if not found then
    return null;
  end if;
  if new.from_account is null or new.to_account is null or new.from_code <> s.debtor_code or new.to_code <> s.creditor_code then
    raise exception 'This transfer settles a debt: it stays between the same two people, from the day accounts start. Delete it to settle in another way. Nothing was changed.';
  end if;
  update debt_settlements d set settle_date = new.transfer_date, amount = new.amount
  where d.id = s.id and (d.settle_date, d.amount) is distinct from (new.transfer_date, new.amount);
  return null;
end $$;

create or replace function money_accounts_guard()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_used date;
begin
  if tg_op = 'INSERT' then
    new.name := btrim(new.name);
    -- The first account of an owner is the main one, and only that.
    new.is_main := new.archived_at is null
      and not exists (select 1 from money_accounts a where a.owner_code = new.owner_code and a.is_main and a.id <> new.id);
    return new;
  end if;

  v_used := account_first_use(old.id);
  if tg_op = 'DELETE' then
    if v_used is not null then
      raise exception '"%" is used by entries, so it can''t be deleted — archive it instead. Nothing was changed.', old.name;
    end if;
    if old.is_main and exists (select 1 from money_accounts a where a.owner_code = old.owner_code and a.id <> old.id) then
      raise exception '"%" is the main account — make another one the main account first. Nothing was changed.', old.name;
    end if;
    return old;
  end if;

  new.name := btrim(new.name);
  if new.owner_code <> old.owner_code then
    if v_used is not null then
      raise exception 'The owner of "%" can''t change any more: entries use it. Add a new account and transfer the rest. Nothing was changed.', old.name;
    end if;
    if old.is_main and exists (select 1 from money_accounts a where a.owner_code = old.owner_code and a.id <> old.id) then
      raise exception '"%" is the main account — make another one the main account first. Nothing was changed.', old.name;
    end if;
    new.is_main := new.archived_at is null
      and not exists (select 1 from money_accounts a where a.owner_code = new.owner_code and a.is_main and a.id <> new.id);
  end if;
  if new.opening_date > v_used then
    raise exception '"%" has entries since %, so it can''t start later. Nothing was changed.', old.name, to_char(v_used, 'DD/MM/YYYY');
  end if;
  if old.kind = 'voucher' and new.kind <> 'voucher' and exists (select 1 from account_entries x where x.account_id = old.id and x.kind = 'expired') then
    raise exception '"%" has expired vouchers, so it stays a voucher account. Nothing was changed.', old.name;
  end if;
  if new.archived_at is not null and old.archived_at is null then
    if old.is_main then
      raise exception '"%" is the main account — make another one the main account first. Nothing was changed.', old.name;
    end if;
    if account_balance(old.id) is distinct from 0 then
      raise exception '"%" can be archived only when its balance is €0.00 — transfer the rest first. Nothing was changed.', old.name;
    end if;
  end if;
  return new;
end $$;

create or replace function account_entries_guard()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  a money_accounts;
  v_balance numeric;
begin
  select * into a from money_accounts m where m.id = new.account_id for key share;
  if not found then
    raise exception 'The account was removed meanwhile. Nothing was changed.';
  end if;
  if new.entry_date < a.opening_date then
    raise exception '"%" starts on % — pick a later day. Nothing was changed.', a.name, to_char(a.opening_date, 'DD/MM/YYYY');
  end if;
  if new.kind = 'expired' then
    if a.kind <> 'voucher' then
      raise exception '"%" is not a voucher account. Nothing was changed.', a.name;
    end if;
    -- What was there that day, without this entry itself.
    v_balance := account_balance(a.id, new.entry_date);
    if v_balance is null then
      raise exception 'Set the opening balance of "%" first. Nothing was changed.', a.name;
    end if;
    if tg_op = 'UPDATE' then
      if old.account_id = new.account_id and old.entry_date <= new.entry_date then
        v_balance := v_balance - old.amount;
      end if;
    end if;
    if -new.amount > v_balance then
      raise exception '"%" has €% on % — more can''t expire. Nothing was changed.', a.name, to_char(greatest(v_balance, 0), 'FM9999999990.00'), to_char(new.entry_date, 'DD/MM/YYYY');
    end if;
  end if;
  return new;
end $$;

create or replace trigger expenses_set_account
  before insert or update of expense_date, amount, paid_by, account_id, account_parts on expenses
  for each row execute function expenses_set_account();
create or replace trigger income_set_account
  before insert or update of income_date, received_by, account_id on income
  for each row execute function income_set_account();
create or replace trigger transfers_set_account
  before insert or update of transfer_date, from_code, to_code, from_account, to_account on transfers
  for each row execute function transfers_set_account();
create or replace trigger transfers_keep_settlement
  after update on transfers
  for each row execute function transfers_keep_settlement();
create or replace trigger money_accounts_guard
  before insert or update or delete on money_accounts
  for each row execute function money_accounts_guard();
create or replace trigger account_entries_guard
  before insert or update of kind, account_id, entry_date, amount on account_entries
  for each row execute function account_entries_guard();

-- ── 6. Confirm a purchase with its accounts ──────────────────────
-- The payload of confirm_shopping_trip; a line of `items` may also carry
--   account_id      the account that paid it, or
--   account_parts   [{ account_id, amount }] when it is split over accounts
-- and the payload
--   payments        [{ account_id, amount }]: what was typed per account; the
--                   lines must add up to it exactly, else nothing is saved.
-- A line without an account gets its payer's main account (the trigger).
create or replace function confirm_purchase_accounts(payload jsonb)
returns shopping_trips
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_id uuid := (payload->>'id')::uuid;
  v_trip shopping_trips;
  v_start date;
  v_typed numeric;
begin
  -- Only for the household's account (see is_household_member).
  if not is_household_member() then
    raise exception 'Not allowed: log in with the household account.' using errcode = '42501';
  end if;
  -- The same request twice at once: the second waits, then finds it saved.
  perform pg_advisory_xact_lock(hashtextextended('confirm_purchase_accounts:' || v_id::text, 0));
  select * into v_trip from shopping_trips t where t.id = v_id;
  if found then
    return v_trip;
  end if;

  v_trip := confirm_shopping_trip(payload);

  update expenses e set account_id = x.account_id, account_parts = x.account_parts
  from (
    select i.expense_id, nullif(l.v->>'account_id', '')::uuid as account_id,
           case when jsonb_typeof(l.v->'account_parts') = 'array' then l.v->'account_parts' end as account_parts
    from jsonb_array_elements(payload->'items') with ordinality l(v, n)
    join shopping_trip_items i on i.trip_id = v_trip.id and i.position = l.n and i.expense_id is not null
  ) x
  where e.id = x.expense_id and e.trip_id = v_trip.id and (x.account_id is not null or x.account_parts is not null);

  v_start := accounts_start();
  if v_start is not null and v_trip.trip_date >= v_start and jsonb_typeof(payload->'payments') = 'array' and jsonb_array_length(payload->'payments') > 0 then
    if exists (
      select 1
      from (
        select p.account_id, sum(p.amount) as amount from (
          select e.account_id, round(e.amount, 2) as amount from expenses e where e.trip_id = v_trip.id and e.account_parts is null
          union all
          select x.account_id, x.amount from expenses e cross join lateral jsonb_to_recordset(e.account_parts) as x(account_id uuid, amount numeric)
          where e.trip_id = v_trip.id and e.account_parts is not null
        ) p group by p.account_id
      ) paid
      full join (
        select y.account_id, sum(y.amount) as amount from jsonb_to_recordset(payload->'payments') as y(account_id uuid, amount numeric) group by y.account_id
      ) typed on typed.account_id = paid.account_id
      where paid.amount is distinct from typed.amount
    ) then
      select coalesce(sum(y.amount), 0) into v_typed from jsonb_to_recordset(payload->'payments') as y(account_id uuid, amount numeric);
      raise exception 'The payments (€%) must add up to the receipt (€%) exactly. Nothing was saved.', to_char(v_typed, 'FM9999999990.00'), to_char(round(v_trip.total, 2), 'FM9999999990.00');
    end if;
  end if;
  return v_trip;
end $$;

-- ── 7. An order group with its account ───────────────────────────
-- The payload of save_order_group and
--   accounts   [{ order_id, was, account_id, expense_was, expense_account_id }]
-- one per order: the account of the order and of its expense, as the app
-- saw them (`was`, `expense_was`) and as they become. Undo sends the old
-- ones, order by order. Without `accounts`: save_order_group, unchanged.
create or replace function save_order_group_accounts(payload jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_accounts jsonb := case when jsonb_typeof(payload->'accounts') = 'array' then payload->'accounts' else '[]'::jsonb end;
  v_date date := nullif(payload->>'order_date', '')::date;
  v_result jsonb;
  v_ids uuid[];
  v_changed uuid[] := '{}';
  v_more uuid[];
  v_bad text;
begin
  -- Only for the household's account (see is_household_member).
  if not is_household_member() then
    raise exception 'Not allowed: log in with the household account.' using errcode = '42501';
  end if;
  select coalesce(array_agg(x.order_id), '{}') into v_ids from jsonb_to_recordset(v_accounts) as x(order_id uuid);
  perform 1 from orders o where o.id = any(v_ids) order by o.id for update;
  perform 1 from expenses e where e.id in (select o.expense_id from orders o where o.id = any(v_ids)) order by e.id for update;

  -- Another device chose another account meanwhile: nothing is overwritten.
  select string_agg(format('"%s"', o.item_name), ', ') into v_bad
  from jsonb_to_recordset(v_accounts) as x(order_id uuid, was uuid, account_id uuid, expense_was uuid, expense_account_id uuid)
  join orders o on o.id = x.order_id
  left join expenses e on e.id = o.expense_id
  where (o.account_id is distinct from x.was and o.account_id is distinct from x.account_id)
     or (e.id is not null and e.account_id is distinct from x.expense_was and e.account_id is distinct from x.expense_account_id);
  if v_bad is not null then
    raise exception '% changed meanwhile (on the other phone?) — open Orders again. Nothing was changed.', v_bad;
  end if;

  -- An expense whose day moves with the group gets the day and the account
  -- together (the account may not be open on the other day).
  with moved as (
    update expenses e set expense_date = v_date, account_id = x.expense_account_id, account_parts = null
    from jsonb_to_recordset(v_accounts) as x(order_id uuid, expense_account_id uuid)
    join orders o on o.id = x.order_id
    where e.id = o.expense_id and v_date is not null and o.order_date <> v_date
      and exists (select 1 from jsonb_array_elements(coalesce(payload->'orders', '[]'::jsonb)) s where s->>'id' = o.id::text)
    returning e.id
  )
  select coalesce(array_agg(m.id), '{}') into v_changed from moved m;

  v_result := save_order_group(payload);

  update orders o set account_id = x.account_id
  from jsonb_to_recordset(v_accounts) as x(order_id uuid, account_id uuid)
  where o.id = x.order_id and o.account_id is distinct from x.account_id;

  with moved as (
    update expenses e set account_id = x.expense_account_id, account_parts = null
    from jsonb_to_recordset(v_accounts) as x(order_id uuid, expense_account_id uuid)
    join orders o on o.id = x.order_id
    where e.id = o.expense_id and e.account_id is distinct from x.expense_account_id
    returning e.id
  )
  select coalesce(array_agg(m.id), '{}') into v_more from moved m;
  v_changed := v_changed || v_more || array(select (z->>'id')::uuid from jsonb_array_elements(v_result->'expenses') z);

  return v_result || jsonb_build_object(
    'orders', coalesce((select jsonb_agg(to_jsonb(o) order by o.created_at, o.id) from orders o
                        where o.id in (select (z->>'id')::uuid from jsonb_array_elements(v_result->'orders') z)), '[]'::jsonb),
    'expenses', coalesce((select jsonb_agg(to_jsonb(e)) from expenses e where e.id = any(v_changed)), '[]'::jsonb)
  );
end $$;

-- ── 8. change_purchase (034) with the accounts ───────────────────
-- The request, the guard and the writes of 034; each expense of `was` and
-- `now` may also carry account_id and account_parts. Whether they count is
-- one answer for the whole request: an expense of `now` has the key
-- account_id. Without it nothing here reads or writes an account.
create or replace function change_purchase(payload jsonb)
returns shopping_trips
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_id uuid := nullif(payload->>'trip_id', '')::uuid;
  v_now jsonb := coalesce(payload->'now', '{}'::jsonb);
  v_trip shopping_trips;
  v_side text;
  v_same boolean;
  -- 035: the request knows accounts.
  v_accounts boolean := exists (select 1 from jsonb_array_elements(coalesce(payload->'now'->'expenses', '[]'::jsonb)) x where x ? 'account_id');
begin
  -- Only for the household's account (see is_household_member).
  if not is_household_member() then
    raise exception 'Not allowed: log in with the household account.' using errcode = '42501';
  end if;

  -- The purchase and every row this call may write, held until the end.
  select * into v_trip from shopping_trips t where t.id = v_id for update;
  if not found then
    raise exception 'This purchase changed meanwhile (on another device?) — open it again. Nothing was changed.';
  end if;
  perform 1 from expenses e where e.trip_id = v_id for update;
  perform 1 from receipt_photos p where p.trip_id = v_id for update;
  perform 1 from grocery_items g where g.trip_id = v_id for update;

  -- The rows as they are, compared first with `now` (already so: nothing
  -- to do), then with `was` (what the app saw).
  foreach v_side in array array['now', 'was'] loop
    v_same :=
      v_trip.trip_date is not distinct from (payload->v_side->'trip'->>'trip_date')::date
      and v_trip.paid_by is not distinct from (payload->v_side->'trip'->>'paid_by')
      and not exists (
        select 1
        from (select e.id, e.expense_date, e.paid_by, e.part_irene, e.part_akbar, e.account_id, e.account_parts from expenses e where e.trip_id = v_id) cur
        full join jsonb_to_recordset(coalesce(payload->v_side->'expenses', '[]'::jsonb))
          as x(id uuid, expense_date date, paid_by text, part_irene numeric, part_akbar numeric, account_id uuid, account_parts jsonb) on x.id = cur.id
        where cur.id is null or x.id is null
           or (cur.expense_date, cur.paid_by, cur.part_irene, cur.part_akbar) is distinct from (x.expense_date, x.paid_by, x.part_irene, x.part_akbar)
           or (v_accounts and (cur.account_id is distinct from x.account_id or cur.account_parts is distinct from nullif(x.account_parts, 'null'::jsonb)))
      )
      and not exists (
        select 1
        from (select p.id, p.receipt_date from receipt_photos p where p.trip_id = v_id) cur
        full join jsonb_to_recordset(coalesce(payload->v_side->'photos', '[]'::jsonb)) as x(id uuid, receipt_date date) on x.id = cur.id
        where cur.id is null or x.id is null or cur.receipt_date is distinct from x.receipt_date
      )
      and not exists (
        select 1
        from (select g.id, g.payer from grocery_items g where g.trip_id = v_id) cur
        full join jsonb_to_recordset(coalesce(payload->v_side->'cards', '[]'::jsonb)) as x(id uuid, payer text) on x.id = cur.id
        where cur.id is null or x.id is null or cur.payer is distinct from x.payer
      );
    if v_side = 'now' and v_same then
      return v_trip;
    end if;
    if v_side = 'was' and not v_same then
      raise exception 'This purchase changed meanwhile (on another device?) — open it again. Nothing was changed.';
    end if;
  end loop;

  -- `now` names exactly the rows of the purchase.
  if exists (
       select 1 from (select e.id from expenses e where e.trip_id = v_id) cur
       full join jsonb_to_recordset(coalesce(v_now->'expenses', '[]'::jsonb)) as x(id uuid) on x.id = cur.id
       where cur.id is null or x.id is null)
     or exists (
       select 1 from (select p.id from receipt_photos p where p.trip_id = v_id) cur
       full join jsonb_to_recordset(coalesce(v_now->'photos', '[]'::jsonb)) as x(id uuid) on x.id = cur.id
       where cur.id is null or x.id is null)
     or exists (
       select 1 from (select g.id from grocery_items g where g.trip_id = v_id) cur
       full join jsonb_to_recordset(coalesce(v_now->'cards', '[]'::jsonb)) as x(id uuid) on x.id = cur.id
       where cur.id is null or x.id is null) then
    raise exception 'This purchase changed meanwhile (on another device?) — open it again. Nothing was changed.';
  end if;
  if (v_now->'trip'->>'trip_date') is null then
    raise exception 'A purchase needs a date. Nothing was changed.';
  end if;
  -- Each person's part only on a Shared expense, and there both (9K).
  if exists (
       select 1 from jsonb_to_recordset(coalesce(v_now->'expenses', '[]'::jsonb)) as x(id uuid, paid_by text, part_irene numeric, part_akbar numeric)
       where case when x.paid_by = 'shared'
                  then x.part_irene is null or x.part_akbar is null or x.part_irene < 0 or x.part_akbar < 0
                  else x.part_irene is not null or x.part_akbar is not null end) then
    raise exception 'A Shared expense needs both parts (each 0 or more); any other payer has none. Nothing was changed.';
  end if;

  -- The rows whose values change (day, payer and account in one step, so
  -- the trigger sees them together); then the purchase.
  update expenses e set
    expense_date = x.expense_date, paid_by = x.paid_by, part_irene = x.part_irene, part_akbar = x.part_akbar,
    account_id = case when v_accounts then x.account_id else e.account_id end,
    account_parts = case when v_accounts then nullif(x.account_parts, 'null'::jsonb) else e.account_parts end
  from jsonb_to_recordset(v_now->'expenses') as x(id uuid, expense_date date, paid_by text, part_irene numeric, part_akbar numeric, account_id uuid, account_parts jsonb)
  where e.id = x.id and e.trip_id = v_id
    and ((e.expense_date, e.paid_by, e.part_irene, e.part_akbar) is distinct from (x.expense_date, x.paid_by, x.part_irene, x.part_akbar)
         or (v_accounts and (e.account_id is distinct from x.account_id or e.account_parts is distinct from nullif(x.account_parts, 'null'::jsonb))));

  update receipt_photos p set receipt_date = x.receipt_date
  from jsonb_to_recordset(coalesce(v_now->'photos', '[]'::jsonb)) as x(id uuid, receipt_date date)
  where p.id = x.id and p.trip_id = v_id and p.receipt_date is distinct from x.receipt_date;

  update grocery_items g set payer = x.payer
  from jsonb_to_recordset(coalesce(v_now->'cards', '[]'::jsonb)) as x(id uuid, payer text)
  where g.id = x.id and g.trip_id = v_id and g.payer is distinct from x.payer;

  update shopping_trips t set
    trip_date = (v_now->'trip'->>'trip_date')::date,
    paid_by = v_now->'trip'->>'paid_by'
  where t.id = v_id
  returning * into v_trip;
  return v_trip;
end $$;

-- ── 9. The main account; entries without one ─────────────────────
-- Only the forms filled in later follow it: no entry changes.
create or replace function set_main_account(account_id uuid)
returns money_accounts
language plpgsql
security invoker
set search_path = public
as $$
declare
  a money_accounts;
begin
  -- Only for the household's account (see is_household_member).
  if not is_household_member() then
    raise exception 'Not allowed: log in with the household account.' using errcode = '42501';
  end if;
  select * into a from money_accounts m where m.id = set_main_account.account_id;
  if not found then
    raise exception 'That account was removed meanwhile. Nothing was changed.';
  end if;
  perform 1 from money_accounts m where m.owner_code = a.owner_code order by m.id for update;
  select * into a from money_accounts m where m.id = a.id;
  if a.archived_at is not null then
    raise exception '"%" is archived. Nothing was changed.', a.name;
  end if;
  if not a.is_main then
    update money_accounts m set is_main = false where m.owner_code = a.owner_code and m.is_main;
    update money_accounts m set is_main = true where m.id = a.id returning * into a;
  end if;
  return a;
end $$;

create or replace function fill_main_accounts()
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_start date;
  v_count integer;
  v_all integer := 0;
begin
  -- Only for the household's account (see is_household_member).
  if not is_household_member() then
    raise exception 'Not allowed: log in with the household account.' using errcode = '42501';
  end if;
  v_start := accounts_start();
  if v_start is null then
    return 0;
  end if;
  update expenses e set account_id = m.id
  from money_accounts m
  where m.is_main and m.owner_code = e.paid_by and m.opening_date <= e.expense_date
    and e.expense_date >= v_start and e.account_id is null and e.account_parts is null;
  get diagnostics v_count = row_count;
  v_all := v_all + v_count;
  update income i set account_id = m.id
  from money_accounts m
  where m.is_main and m.owner_code = i.received_by and m.opening_date <= i.income_date
    and i.income_date >= v_start and i.account_id is null;
  get diagnostics v_count = row_count;
  v_all := v_all + v_count;
  update transfers t set
    from_account = coalesce(t.from_account, main_account_on(t.from_code, t.transfer_date)),
    to_account = coalesce(t.to_account, main_account_on(t.to_code, t.transfer_date))
  where t.transfer_date >= v_start and t.from_code is not null
    and ((t.from_account is null and main_account_on(t.from_code, t.transfer_date) is not null)
      or (t.to_account is null and main_account_on(t.to_code, t.transfer_date) is not null));
  get diagnostics v_count = row_count;
  return v_all + v_count;
end $$;

-- ── 10. A correction becomes an expense; a debt is paid back ─────
-- { entry_id, expense: { id, category_id, amount, description, paid_by,
--   expense_date, shop_id, travel_id, part_irene, part_akbar } }
--   the minus correction goes, the expense comes on the same account with
--   the same amount: the balance stays.
-- { undo: true, expense_id, entry: { the correction as it was } }  back.
create or replace function correction_to_expense(payload jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_undo boolean := coalesce((payload->>'undo')::boolean, false);
  v_entry account_entries;
  v_expense expenses;
  x expenses;
begin
  -- Only for the household's account (see is_household_member).
  if not is_household_member() then
    raise exception 'Not allowed: log in with the household account.' using errcode = '42501';
  end if;
  if not v_undo then
    x := jsonb_populate_record(null::expenses, coalesce(payload->'expense', '{}'::jsonb));
    select * into v_entry from account_entries c where c.id = (payload->>'entry_id')::uuid for update;
    if not found then
      -- The same request sent again: done already.
      select * into v_expense from expenses e where e.id = x.id;
      if found then
        return jsonb_build_object('expense', to_jsonb(v_expense), 'entry', null);
      end if;
      raise exception 'This correction changed meanwhile (on another device?) — open Accounts again. Nothing was changed.';
    end if;
    if v_entry.kind <> 'correction' or v_entry.amount > 0 then
      raise exception 'Only a minus correction can become an expense. Nothing was changed.';
    end if;
    if round(x.amount, 2) is distinct from -v_entry.amount then
      raise exception 'The expense must be €%, like the correction, so the balance stays the same. Nothing was changed.', to_char(-v_entry.amount, 'FM9999999990.00');
    end if;
    delete from account_entries c where c.id = v_entry.id;
    insert into expenses (id, category_id, amount, description, paid_by, expense_date, shop_id, travel_id, part_irene, part_akbar, account_id)
    values (coalesce(x.id, gen_random_uuid()), x.category_id, -v_entry.amount, x.description, x.paid_by, x.expense_date, x.shop_id, x.travel_id, x.part_irene, x.part_akbar, v_entry.account_id)
    returning * into v_expense;
    if v_expense.account_id is distinct from v_entry.account_id then
      raise exception 'The expense must be on a day since the account started. Nothing was changed.';
    end if;
    return jsonb_build_object('expense', to_jsonb(v_expense), 'entry', null);
  end if;

  v_entry := jsonb_populate_record(null::account_entries, coalesce(payload->'entry', '{}'::jsonb));
  select * into v_expense from expenses e where e.id = (payload->>'expense_id')::uuid for update;
  if not found then
    if exists (select 1 from account_entries c where c.id = v_entry.id) then
      return jsonb_build_object('expense', null, 'entry', (select to_jsonb(c) from account_entries c where c.id = v_entry.id));
    end if;
    raise exception 'This expense changed meanwhile (on another device?) — open Money again. Nothing was changed.';
  end if;
  if round(v_expense.amount, 2) is distinct from -v_entry.amount or v_expense.account_id is distinct from v_entry.account_id or v_expense.trip_id is not null then
    raise exception 'This expense changed meanwhile (on another device?) — open Money again. Nothing was changed.';
  end if;
  delete from expenses e where e.id = v_expense.id;
  insert into account_entries (id, kind, account_id, entry_date, amount, note, created_at)
  values (v_entry.id, 'correction', v_entry.account_id, v_entry.entry_date, v_entry.amount, v_entry.note, coalesce(v_entry.created_at, now()))
  returning * into v_entry;
  return jsonb_build_object('expense', null, 'entry', to_jsonb(v_entry));
end $$;

-- { settlement: { id, settle_date, debtor_code, creditor_code, amount, note },
--   transfer: { id, from_account, to_account } or null }
--   null = "Count it as a deposit": no money moves. Also the Undo of a
--   deleted one (both come back). The same request twice: nothing more.
create or replace function save_settlement(payload jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  s debt_settlements := jsonb_populate_record(null::debt_settlements, coalesce(payload->'settlement', '{}'::jsonb));
  t transfers := jsonb_populate_record(null::transfers, case when jsonb_typeof(payload->'transfer') = 'object' then payload->'transfer' else '{}'::jsonb end);
begin
  -- Only for the household's account (see is_household_member).
  if not is_household_member() then
    raise exception 'Not allowed: log in with the household account.' using errcode = '42501';
  end if;
  if s.id is null then
    raise exception 'The settlement has no id.';
  end if;
  if accounts_start() is null or s.settle_date < accounts_start() then
    raise exception 'A debt is settled from the day accounts start. Nothing was changed.';
  end if;
  if t.id is not null then
    insert into transfers (id, transfer_date, from_code, to_code, amount, note, from_account, to_account, created_at)
    values (t.id, s.settle_date, s.debtor_code, s.creditor_code, s.amount, coalesce(t.note, s.note), t.from_account, t.to_account, coalesce(t.created_at, now()))
    on conflict (id) do nothing;
  end if;
  insert into debt_settlements (id, settle_date, debtor_code, creditor_code, amount, transfer_id, note, created_at)
  values (s.id, s.settle_date, s.debtor_code, s.creditor_code, s.amount, t.id, s.note, coalesce(s.created_at, now()))
  on conflict (id) do nothing;
  select * into s from debt_settlements d where d.id = s.id;
  if t.id is not null then
    select * into t from transfers z where z.id = t.id;
    if t.from_code <> s.debtor_code or t.to_code <> s.creditor_code or t.from_account is null or t.to_account is null then
      raise exception 'A settlement goes from an account of the one who owes to an account of the other. Nothing was changed.';
    end if;
  end if;
  return jsonb_build_object('settlement', to_jsonb(s), 'transfer', case when t.id is not null then to_jsonb(t) end);
end $$;

-- ── 11. Who may run them ─────────────────────────────────────────
do $$
declare
  f text;
begin
  foreach f in array array[
    'accounts_start()', 'main_account_on(text, date)', 'account_first_use(uuid)', 'account_balance(uuid, date)',
    'expenses_set_account()', 'income_set_account()', 'transfers_set_account()', 'transfers_keep_settlement()', 'money_accounts_guard()', 'account_entries_guard()',
    'confirm_purchase_accounts(jsonb)', 'save_order_group_accounts(jsonb)', 'change_purchase(jsonb)', 'set_main_account(uuid)', 'fill_main_accounts()',
    'correction_to_expense(jsonb)', 'save_settlement(jsonb)'
  ] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

-- ── 12. "Refunds": money that came back is income (K328) ─────────
insert into income_categories (name, type)
select 'Refunds', 'parent'
where not exists (select 1 from income_categories c where lower(btrim(c.name)) = 'refunds');

commit;

-- ── Check: every row must say ok ─────────────────────────────────
with
tables(n, t) as (values (1, 'money_accounts'), (2, 'account_entries'), (3, 'debt_settlements')),
cols(n, t, c, type) as (values
  (13, 'expenses', 'account_id', 'uuid'), (14, 'expenses', 'account_parts', 'jsonb'), (15, 'income', 'account_id', 'uuid'),
  (16, 'orders', 'account_id', 'uuid'), (17, 'transfers', 'from_account', 'uuid'), (18, 'transfers', 'to_account', 'uuid')),
trg(n, t, g) as (values
  (22, 'expenses', 'expenses_set_account'), (23, 'income', 'income_set_account'), (24, 'transfers', 'transfers_set_account'),
  (25, 'transfers', 'transfers_keep_settlement'), (26, 'money_accounts', 'money_accounts_guard'), (27, 'account_entries', 'account_entries_guard')),
rpc(n, f) as (values
  (28, 'confirm_purchase_accounts(jsonb)'), (29, 'save_order_group_accounts(jsonb)'), (30, 'change_purchase(jsonb)'), (31, 'set_main_account(uuid)'),
  (32, 'fill_main_accounts()'), (33, 'correction_to_expense(jsonb)'), (34, 'save_settlement(jsonb)')),
helper(f) as (values ('accounts_start()'), ('main_account_on(text, date)'), ('account_first_use(uuid)'), ('account_balance(uuid, date)'),
  ('expenses_set_account()'), ('income_set_account()'), ('transfers_set_account()'), ('transfers_keep_settlement()'), ('money_accounts_guard()'), ('account_entries_guard()')),
fn as (
  select p.oid, p.prosecdef, p.proconfig, p.prosrc, p.proacl from pg_proc p
  where p.oid in (select to_regprocedure('public.' || f) from rpc union all select to_regprocedure('public.' || f) from helper)
)
select n, object, status, detail from (
  select n, 'table ' || t as object,
    case when to_regclass('public.' || t) is not null then 'ok' else 'missing' end as status, '' as detail
  from tables

  union all
  select 3 + n, t || ': row level security on, one policy household_only',
    case when (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.' || t))
              and (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = t) = 1
              and exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = t and p.policyname = 'household_only' and p.cmd = 'ALL'
                          and p.roles = array['authenticated']::name[] and p.qual like '%is_household_member()%' and p.with_check like '%is_household_member()%')
         then 'ok' else 'CHECK' end, ''
  from tables

  union all
  select 6 + n, t || ': anon has no rights, authenticated has all four',
    case when not has_table_privilege('anon', 'public.' || t, 'select, insert, update, delete')
              and has_table_privilege('authenticated', 'public.' || t, 'select') and has_table_privilege('authenticated', 'public.' || t, 'insert')
              and has_table_privilege('authenticated', 'public.' || t, 'update') and has_table_privilege('authenticated', 'public.' || t, 'delete')
         then 'ok' else 'CHECK' end, ''
  from tables

  union all
  select 9 + n, t || ': live sync (supabase_realtime)',
    case when exists (select 1 from pg_publication_tables p where p.pubname = 'supabase_realtime' and p.schemaname = 'public' and p.tablename = t) then 'ok' else 'missing' end, ''
  from tables

  union all
  select w.n, 'column ' || w.t || '.' || w.c,
    case when i.column_name is null then 'missing' when i.data_type = w.type and i.is_nullable = 'YES' then 'ok' else 'CHECK' end, coalesce(i.data_type, '')
  from cols w left join information_schema.columns i on i.table_schema = 'public' and i.table_name = w.t and i.column_name = w.c

  union all
  select 19, 'constraint expenses_account_ok',
    case when exists (select 1 from pg_constraint where conrelid = 'public.expenses'::regclass and conname = 'expenses_account_ok') then 'ok' else 'missing' end, ''
  union all
  select 20, 'constraint transfers_codes_ok (two accounts of one owner allowed)',
    case when exists (select 1 from pg_constraint where conrelid = 'public.transfers'::regclass and conname = 'transfers_codes_ok' and pg_get_constraintdef(oid) like '%from_account%') then 'ok' else 'CHECK' end, ''
  union all
  select 21, 'constraint transfers_accounts_ok (never the same account)',
    case when exists (select 1 from pg_constraint where conrelid = 'public.transfers'::regclass and conname = 'transfers_accounts_ok') then 'ok' else 'missing' end, ''

  union all
  select n, 'trigger ' || g || ' on ' || t,
    case when exists (select 1 from pg_trigger x where x.tgrelid = to_regclass('public.' || t) and x.tgname = g and x.tgenabled <> 'D') then 'ok' else 'missing' end, ''
  from trg

  union all
  select n, 'function ' || f || ': household check (42501)',
    case when to_regprocedure('public.' || f) is null then 'missing'
         when exists (select 1 from fn where oid = to_regprocedure('public.' || f) and position('is_household_member()' in prosrc) > 0 and position('42501' in prosrc) > 0) then 'ok' else 'CHECK' end, ''
  from rpc

  union all
  select 35, 'all 17 functions: security invoker, search_path = public',
    case when (select count(*) from fn where not prosecdef and proconfig @> array['search_path=public']) = 17 then 'ok' else 'CHECK' end, (select count(*)::text from fn)
  union all
  select 36, 'all 17 functions: public and anon cannot run them, authenticated can',
    case when (select count(*) from fn where proacl is not null and not exists (select 1 from aclexplode(fn.proacl) a where a.grantee = 0)
                 and not has_function_privilege('anon', oid, 'execute') and has_function_privilege('authenticated', oid, 'execute')) = 17 then 'ok' else 'CHECK' end, ''
  union all
  select 37, 'one change_purchase only',
    case when (select count(*) from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname = 'change_purchase') = 1 then 'ok' else 'CHECK' end, ''
  union all
  select 38, 'income category "Refunds"',
    case when exists (select 1 from income_categories c where lower(btrim(c.name)) = 'refunds') then 'ok' else 'missing' end, ''
  union all
  select 39, 'accounts saved (0 the first time)', 'ok', (select count(*)::text from money_accounts)
  union all
  select 40, 'entries with an account (0 the first time)', 'ok',
    ((select count(*) from expenses where account_id is not null or account_parts is not null) + (select count(*) from income where account_id is not null)
     + (select count(*) from transfers where from_account is not null or to_account is not null))::text
) as checks
order by n;

-- End of 035
