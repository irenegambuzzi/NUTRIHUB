import { PGlite } from '@electric-sql/pglite'
import fs from 'node:fs'
import path from 'node:path'

// The household's database for a test: every SQL file of this folder, in
// order, in PGlite, with a member logged in. Realtime is played by hand: a
// trigger only of this test database records every change of the live tables
// in `rt_log`, in the order it is saved.
export const MEMBER = '2d8a40ba-d751-4c22-9662-df3b758a4749'

export async function householdDatabase() {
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
