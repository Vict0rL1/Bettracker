-- Migration: expenses that repeat every month (subscriptions, rent).
-- Run this once in your Supabase SQL editor, after 008 (it adds two columns
-- to the expenses table). It's a no-op if you've already run the latest
-- schema.sql (or this file before).
--
-- repeats    true on the first expense of a series, "the template": the app
--            offers it again each month on the same day (the last day of a
--            shorter month). false for every other expense, and for every
--            row from before this migration.
-- repeat_of  on each later expense of a series, "an occurrence": the
--            template's id. null for every other expense. No foreign key:
--            rows sync in any order (an occurrence may reach the server
--            before its template), and deleting the template leaves its
--            occurrences as plain expenses.
--
-- The policies of 008 cover them like the rest of the row. The app keeps
-- working before this runs: it never sends these two columns until it has
-- seen them, and only hides "Repeats every month" meanwhile.

do $$
begin
  if to_regclass('public.expenses') is null then
    raise exception 'Run 008_expenses.sql before 010_recurring_expenses.sql';
  end if;
end $$;

alter table public.expenses add column if not exists repeats   boolean not null default false;
alter table public.expenses add column if not exists repeat_of uuid;
