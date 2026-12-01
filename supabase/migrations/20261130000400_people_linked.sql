-- MineMuster: roster rows name their person; crew read their leave.
--
-- This migration is new; it never edits an applied one. Until now the server
-- went by the account that sent a record, never by the person the record is
-- about (supabase/README.md, "Whose a record is"). So a crew member could not
-- be given their own paid leave, which a supervisor enters, or their own time
-- that a supervisor's account sent, and the server could not tell that an
-- assigned maintenance request was worked from the sign-in of the person it is
-- assigned to (docs/superpowers/specs/2026-11-30-records-reach-phones-design.md,
-- section 10). Both need a roster row to say which person in the app it is for.
--
--  1. roster.employee_id is the app's id of the person a row is for: one row
--     for a person in a company, written by supervisors, and only ever the id
--     of a person the company has (a live employee record). It is filled here
--     where the name leaves no doubt.
--  2. roster.person_from is from when the row's account reads the time and
--     leave about that person: set to the claim's time at every claim, and
--     here for rows already claimed, and cleared by a supervisor to show the
--     earlier hours. Someone who signs up under a coworker's name, which
--     passcode sign-up allows until a supervisor notices, thus reads nothing
--     of that coworker's past.
--  3. read_company_records also gives a member the leave, shifts and
--     turned-down punches about their row's person that first reached the
--     server at or after person_from, and the deletion of one; of the shifts,
--     one another crew account sent only once it is closed (open, it is that
--     account's to punch on, and the member's phone would take it for their
--     own), and one a supervisor's account sent open or closed. Its window
--     takes a record about the caller's person (employeeId; requestedBy for a
--     request) for the caller's own, as the phone does, and so does its link
--     from a request to the checklist or exam it was made from. A supervisor
--     reads every kind as before.
--  4. push_records takes a member's work on an assigned request (its status,
--     its completion, its history) only when the request is assigned to the
--     caller's row's person, and what it writes of a completion only in that
--     person's name. Otherwise 'not_yours'. A supervisor works any request as
--     before.
--
-- Every rule this adds takes an unknown for a refusal, never for a pass: a row
-- linked to nobody matches no record and works no request, a record that
-- names nobody is nobody's, and a record whose sending account was deleted
-- (created_by null) is still nobody's by its account.
--
-- read_company_records is re-created from 20261130000200_read_company_records.sql
-- and push_records from 20261130000300_seven_kinds_on_top.sql, each with the
-- changes named above it and nothing else, its security settings, search path
-- and grants as they were, and every refusal still a 4xx.
--
-- The rows already there are filled with the last-supervisor guard off for the
-- two statements that fill them, which change no role, active or account
-- (section 3), so a company whose only supervisor can no longer sign in does
-- not roll the migration back. It ends by telling PostgREST to reload its
-- schema (section 6).

-- ---- 1. The columns -----------------------------------------------------------------------------------------

-- The person a row is for, by the id the person's employee record has on the
-- phones, and from when the row's account reads the time and leave about that
-- person: null for everything, as it is before anyone holds the row.
alter table public.roster add column employee_id text;
alter table public.roster add column person_from timestamptz;

-- Like every column of the roster, they keep no planner statistics (migration
-- 20261116002200): an estimate says nothing about another company's rows.
alter table public.roster alter column employee_id set statistics 0;
alter table public.roster alter column person_from set statistics 0;

-- An id in the format of a record's (records_id_format, 20261117000100).
alter table public.roster add constraint roster_employee_id_format check (
  employee_id is null
  or (pg_catalog.char_length(employee_id) between 1 and 120 and employee_id !~ '[\x01-\x1f\x7f-\x9f]')
);

-- One row for a person in a company. Its condition names its key, as every
-- partial index here does. It is there to keep the rule, and no lookup of
-- this migration goes through it.
create unique index roster_one_row_per_person on public.roster (company_id, employee_id) where employee_id is not null;

-- ---- 2. What is written -------------------------------------------------------------------------------------

-- At every claim, whoever makes it, the row's account reads about its person
-- from then on, whatever the column held before: a row let go and claimed by
-- another account starts again. It runs after roster_before_write (triggers
-- of one kind run in the order of their names), which has settled claimed_at
-- by then; were it ever to run first, a claim with no time yet is being made
-- now, never from the start. It reads no table, and tells a writer nothing.
create function public.roster_person_from()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if new.user_id is not null and (tg_op = 'INSERT' or new.user_id is distinct from old.user_id) then
    new.person_from := coalesce(new.claimed_at, pg_catalog.now());
  end if;
  return new;
end;
$$;

revoke all on function public.roster_person_from() from public, anon, authenticated, service_role;

create trigger roster_person_from
  before insert or update on public.roster
  for each row execute function public.roster_person_from();

-- A row's person, when it is written, is a person the company has: a live
-- employee record of the row's company. A row that keeps its person is not
-- asked again, so a row whose person was since taken off the phones can still
-- be renamed or taken off the roster.
--
-- Asked after the row is written, not before: row level security turns a
-- write away after the "before" triggers and before the "after" ones, so
-- someone the roster's policies refuse (crew, another company's supervisor, an
-- account in no company) gets that refusal whether or not the company has the
-- person, and learns nothing from the answer. Security definer so that it
-- reads the company's people whoever is writing: a supervisor reads the
-- records only while the company has MineMuster.
create function public.roster_person_link()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if new.employee_id is not null
     and (tg_op = 'INSERT' or new.employee_id is distinct from old.employee_id)
     and not exists (
       select 1
       from public.records p
       where p.company_id = new.company_id
         and p.kind = 'employee'
         and p.id = new.employee_id
         and not p.deleted
     ) then
    raise exception using
      errcode = '22023',
      message = 'No such person in this company.',
      hint = 'Link a roster row to a person the company has in the app.';
  end if;
  return null;
end;
$$;

revoke all on function public.roster_person_link() from public, anon, authenticated, service_role;

create trigger roster_person_link
  after insert or update on public.roster
  for each row execute function public.roster_person_link();

-- Supervisors write both, under the roster's existing policies
-- (roster_insert_supervisors, roster_update_supervisors). A member reads them
-- on every row of the company, as the rest of the roster, and writes neither.
grant insert (employee_id, person_from) on table public.roster to authenticated;
grant update (employee_id, person_from) on table public.roster to authenticated;

-- ---- 3. The rows there are ----------------------------------------------------------------------------------

-- The two updates below change no role, no active and no account (user_id),
-- so they cannot leave a company without a supervisor who can sign in. Yet
-- roster_keeps_a_supervisor_on_update (latest in 20261116001700) asks that of
-- every company whose supervisor's row a statement touches, and refuses
-- (23514) a company whose only active supervisor's account Supabase Auth
-- soft-deleted or banned: one such company would roll this whole migration
-- back. So the guard is off for these two statements alone, and on again right
-- after them, within this migration's transaction.
alter table public.roster disable trigger roster_keeps_a_supervisor_on_update;

-- The link, where the name leaves no doubt: exactly one live person of the
-- company has the row's name, written the same, and no other row of the
-- company has it. Every other row is left for a supervisor to link.
update public.roster ro
set employee_id = one.id
from (
  select p.company_id, p.data ->> 'firstName' as first_name, p.data ->> 'lastName' as last_name, pg_catalog.min(p.id) as id
  from public.records p
  where p.kind = 'employee' and not p.deleted
  group by p.company_id, p.data ->> 'firstName', p.data ->> 'lastName'
  having pg_catalog.count(*) = 1
) one
where one.company_id = ro.company_id
  and one.first_name = ro.first_name
  and one.last_name = ro.last_name
  and not exists (
    select 1
    from public.roster other
    where other.company_id = ro.company_id
      and other.id <> ro.id
      and other.first_name = ro.first_name
      and other.last_name = ro.last_name
  );

-- Rows already claimed: from their claim.
update public.roster set person_from = claimed_at where user_id is not null;

alter table public.roster enable trigger roster_keeps_a_supervisor_on_update;

-- ---- 4. The read, by the person as well as the account --------------------------------------------------------

-- As in 20261130000200_read_company_records.sql, with the caller's roster row
-- read once (the person it names, and from when), and three changes to what
-- comes:
--
--  * Who reads what, still one rule and an allow-list that ends in false: a
--    member also reads the leave, shifts and turned-down punches about their
--    row's person that first reached the server (created_at) at or after
--    person_from. Of a deleted row, which holds nothing, the person is the one
--    its last version before the deletion named: the highest version in
--    record_history that is not a deletion, read through that table's primary
--    key (company_id, kind, id, version), so only that record's own versions.
--    Of the shifts, one that another crew account sent first (not
--    created_by_supervisor) comes only once it has a clockOut: open, it is
--    that account's to punch on, and the member's phone would take it for
--    their own, turn their clock-in down and hold their clock-out on it. A
--    deletion holds no shift, and comes as before.
--    The rule's guard is "is not true": a rule that came out null would be a
--    refusal, where "not" left it null.
--  * The link from a request to the checklist or exam it was made from
--    (inspectionId, examId) holds when that record is about the caller's
--    person, not only when the caller's account sent it first.
--  * The window takes a record about the caller's person (employeeId, or
--    requestedBy for a request) for the caller's own, whoever sent it, so it
--    comes whatever its age, and brings what it names as before.
--
-- A row linked to nobody (employee_id null) matches no record by its person,
-- and a record that names nobody matches no row: each comparison with the
-- person is "=", which is null for either, never "is not distinct from". A
-- caller with no row there has no person and no date, and reads by neither.
-- Nothing changes for a supervisor's who-reads-what; the window's own-by-person
-- holds for a supervisor's phone too, which keeps its own person's records.
--
-- A row still comes only at its own seq, in seq order: only "comes" changes,
-- and the page is still read through records_seq with nothing sorted.
create or replace function public.read_company_records(company_id uuid, after bigint, max integer, since bigint)
returns table (kind text, id text, rev text, seq bigint, deleted boolean, data jsonb)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
set enable_sort = off
as $$
#variable_conflict use_column
declare
  caller uuid := auth.uid();
  supervisor boolean;
  -- The person the caller's roster row names, or null, and from when its account reads the time and leave
  -- about that person.
  my_person text;
  my_from timestamptz;
  page integer := least(greatest(coalesce(read_company_records.max, 200), 1), 500);
  since_at timestamptz;
  given integer := 0;
  candidate record;
begin
  if caller is null then
    raise exception using errcode = '42501', message = 'Sign in first.';
  end if;
  if read_company_records.company_id is null or not public.is_member(read_company_records.company_id) then
    raise exception using errcode = 'PT404', message = 'No such company.';
  end if;
  supervisor := public.is_supervisor(read_company_records.company_id);
  if not (read_company_records.company_id = any ((select public.records_open_company_ids())::uuid[])) then
    if supervisor then
      raise exception using errcode = 'PT402', message = 'MineMuster is not active for this company.';
    end if;
    return;
  end if;

  -- The caller's row in the company, the one an account holds there (roster_one_row_per_account). A row
  -- linked to nobody leaves my_person null, which is no record's person. A row with no date reads all of its
  -- person's; with no row at all, both stay null and nothing comes by the person.
  select ro.employee_id, coalesce(ro.person_from, '-infinity'::timestamptz) into my_person, my_from
  from public.roster ro
  where ro.company_id = read_company_records.company_id
    and ro.user_id = caller
    and ro.active;

  -- Null with no window.
  since_at := pg_catalog.to_timestamp(read_company_records.since / 1000.0);
  for candidate in
    select r.kind, r.id,
           -- A live person, for anyone but a supervisor: its count of writes, not the hash of what it holds
           -- (20261130000200, 5).
           case when r.kind = 'employee' and not supervisor and not r.deleted then 'v' || r.version else r.rev end as rev,
           r.seq, r.deleted,
           case when r.kind = 'employee' and not supervisor then r.data - 'payrollId' else r.data end as data,
           case
             -- Who reads what, the one rule of both reads: a supervisor, every kind; anyone else, the kinds named
             -- here; of the shifts and turned-down punches those their own account sent as crew; and of those and
             -- the leave, what is about their row's person and first reached the server at or after my_from. A
             -- deleted row holds nothing, so its person is the one its last version before the deletion named. A
             -- kind not named, a row whose sending account is gone (created_by null) and that is not about their
             -- person, a record that names nobody and a row linked to nobody are not theirs: anything but true
             -- is a refusal. A caller whose row names nobody is asked no further (my_person is not null comes
             -- first), so no version of a deleted row is looked up for an account linked to nobody.
             when (case
                     when supervisor then true
                     when r.kind in ('settings', 'employee', 'equipment', 'areaSheet', 'inspection', 'opLog', 'exam', 'mrf') then true
                     when r.kind in ('shift', 'denied') and r.created_by is not distinct from caller and not r.created_by_supervisor then true
                     when r.kind in ('shift', 'denied', 'leave') then
                       my_person is not null
                       and r.created_at >= my_from
                       and case
                             when r.deleted then (
                               select h.data ->> 'employeeId'
                               from public.record_history h
                               where h.company_id = r.company_id and h.kind = r.kind and h.id = r.id and not h.deleted
                               order by h.version desc
                               limit 1)
                             else r.data ->> 'employeeId'
                           end = my_person
                       -- Of a shift another crew account sent first, only a closed one: an open one is the sender's to
                       -- punch on, and the reader's phone would take it for their own. A deletion holds no shift.
                       and (r.kind <> 'shift' or r.deleted or r.created_by_supervisor
                            or coalesce(pg_catalog.jsonb_typeof(r.data -> 'clockOut'), 'null') <> 'null')
                     else false
                   end) is not true then false
             -- No window: every record the caller may read.
             when read_company_records.since is null then true
             -- The four kinds every phone works from, and every deletion.
             when r.kind in ('settings', 'employee', 'equipment', 'areaSheet') or r.deleted then true
             -- A request made from a checklist or an exam that is the caller's own: their account sent it first, or
             -- it is about their row's person. Each is looked up by its key alone, and judged in what is selected.
             when r.kind = 'mrf'
                  and ((select i.created_by = caller or (i.data ->> 'employeeId') = my_person from public.records i
                        where i.company_id = r.company_id and i.kind = 'inspection' and i.id = (r.data ->> 'inspectionId'))
                       or (select e.created_by = caller or (e.data ->> 'employeeId') = my_person from public.records e
                           where e.company_id = r.company_id and e.kind = 'exam' and e.id = (r.data ->> 'examId'))) then true
             -- The record itself, or one whose coming brings it, comes by the window: it is the caller's own (their
             -- account sent it first, or it is about their row's person), it was written or happened at or after
             -- since, or it is open.
             else exists (
               select 1
               from (
                 select r.kind, r.data, r.created_by, r.updated_at
                 union all
                 -- A use's: the checklist it names,
                 select n.kind, n.data, n.created_by, n.updated_at
                 from public.records n
                 where r.kind = 'opLog'
                   and n.company_id = r.company_id and n.kind = 'inspection' and n.id = (r.data ->> 'inspectionId') and not n.deleted
                 union all
                 -- and the uses made under that checklist.
                 select n.kind, n.data, n.created_by, n.updated_at
                 from public.records n
                 where r.kind = 'opLog'
                   and exists (
                     select 1 from public.records i
                     where i.company_id = r.company_id and i.kind = 'inspection' and i.id = (r.data ->> 'inspectionId') and not i.deleted)
                   and n.company_id = r.company_id and n.kind = 'opLog' and n.data ? 'inspectionId'
                   and (n.data ->> 'inspectionId') = (r.data ->> 'inspectionId')
                 union all
                 -- A checklist's: the uses made under it.
                 select n.kind, n.data, n.created_by, n.updated_at
                 from public.records n
                 where r.kind = 'inspection'
                   and n.company_id = r.company_id and n.kind = 'opLog' and n.data ? 'inspectionId' and (n.data ->> 'inspectionId') = r.id
                 union all
                 -- A request's: the checklists sent on it,
                 select n.kind, n.data, n.created_by, n.updated_at
                 from public.records n
                 where r.kind = 'mrf'
                   and n.company_id = r.company_id and n.kind = 'inspection' and n.data ? 'mrfId' and (n.data ->> 'mrfId') = r.id
                 union all
                 -- the uses made under those (planned on their own, offset 0, so each checklist's go through their index),
                 select u.kind, u.data, u.created_by, u.updated_at
                 from public.records n
                 cross join lateral (
                   select o.kind, o.data, o.created_by, o.updated_at
                   from public.records o
                   where o.company_id = n.company_id and o.kind = 'opLog' and o.data ? 'inspectionId' and (o.data ->> 'inspectionId') = n.id
                   offset 0
                 ) u
                 where r.kind = 'mrf'
                   and n.company_id = r.company_id and n.kind = 'inspection' and n.data ? 'mrfId' and (n.data ->> 'mrfId') = r.id
                 union all
                 -- and the exams with a line sent on it (looked up by the request alone, offset 0, so through their index).
                 select n.kind, n.data, n.created_by, n.updated_at
                 from (
                   select e.company_id, e.kind, e.data, e.created_by, e.updated_at
                   from public.records e
                   where r.kind = 'mrf' and e.kind = 'exam'
                     and (pg_catalog.jsonb_path_query_array(e.data, '$.rows[*].mrfId')
                          || pg_catalog.jsonb_path_query_array(e.data, '$.conditions[*].mrfId')) @> pg_catalog.jsonb_build_array(r.id)
                   offset 0
                 ) n
                 where n.company_id = r.company_id
               ) x
               where x.created_by = caller
                  -- About the caller's row's person: who a request was asked for by, who any other record is by.
                  or case x.kind when 'mrf' then x.data ->> 'requestedBy' else x.data ->> 'employeeId' end = my_person
                  or x.updated_at >= since_at
                  -- Its time, or null when that is not a number.
                  or coalesce(
                       case x.kind
                         when 'shift' then
                           case when pg_catalog.jsonb_typeof(x.data -> 'clockIn' -> 'at') = 'number' then (x.data -> 'clockIn' ->> 'at')::numeric end
                         when 'denied' then
                           case when pg_catalog.jsonb_typeof(x.data -> 'at') = 'number' then (x.data ->> 'at')::numeric end
                         when 'leave' then
                           case when pg_catalog.jsonb_typeof(x.data -> 'day') = 'number' then (x.data ->> 'day')::numeric end
                         when 'opLog' then
                           case when pg_catalog.jsonb_typeof(x.data -> 'startAt') = 'number' then (x.data ->> 'startAt')::numeric end
                         when 'mrf' then greatest(
                           case when pg_catalog.jsonb_typeof(x.data -> 'createdAt') = 'number' then (x.data ->> 'createdAt')::numeric end,
                           case when pg_catalog.jsonb_typeof(x.data -> 'completedAt') = 'number' then (x.data ->> 'completedAt')::numeric end)
                         -- A checklist or an exam: when it was signed.
                         else
                           case when pg_catalog.jsonb_typeof(x.data -> 'submittedAt') = 'number' then (x.data ->> 'submittedAt')::numeric end
                       end >= read_company_records.since,
                       true)
                  -- Open.
                  or case x.kind
                       when 'shift' then coalesce(pg_catalog.jsonb_typeof(x.data -> 'clockOut'), 'null') = 'null'
                       when 'opLog' then coalesce(pg_catalog.jsonb_typeof(x.data -> 'endAt'), 'null') = 'null'
                       when 'mrf' then (x.data ->> 'status') is distinct from 'completed'
                       -- A Bad Order line, of either page, with no date fixed.
                       when 'exam' then
                         exists (
                           select 1
                           from pg_catalog.jsonb_array_elements(
                             case when pg_catalog.jsonb_typeof(x.data -> 'rows') = 'array' then x.data -> 'rows' end) as w(line)
                           where 'bo' in (w.line ->> 'guarding', w.line ->> 'electrical', w.line ->> 'access')
                             and coalesce(w.line -> 'fixed', 'null') in ('null', 'false', '0', '""'))
                         or exists (
                           select 1
                           from pg_catalog.jsonb_array_elements(
                             case when pg_catalog.jsonb_typeof(x.data -> 'conditions') = 'array' then x.data -> 'conditions' end) as c(line)
                           where (c.line ->> 'answer') = 'bo'
                             and coalesce(c.line -> 'fixed', 'null') in ('null', 'false', '0', '""'))
                       -- A Bad Order, unless the request its mrfId names is completed with a date (looked up by its key).
                       when 'inspection' then
                         exists (
                           select 1
                           from pg_catalog.jsonb_array_elements(
                             case when pg_catalog.jsonb_typeof(x.data -> 'answers') = 'array' then x.data -> 'answers' end) as a(answer)
                           where (a.answer ->> 'answer') = 'bo')
                         and not coalesce((
                           select (m.data ->> 'status') = 'completed'
                                  and coalesce(pg_catalog.jsonb_typeof(m.data -> 'completedAt'), 'null') <> 'null'
                           from public.records m
                           where m.company_id = read_company_records.company_id and m.kind = 'mrf' and m.id = (x.data ->> 'mrfId')), false)
                       else false
                     end)
           end as comes
    from public.records r
    where r.company_id = read_company_records.company_id
      and r.seq > coalesce(read_company_records.after, 0)
    order by r.seq
  loop
    continue when candidate.comes is not true;
    kind := candidate.kind;
    id := candidate.id;
    rev := candidate.rev;
    seq := candidate.seq;
    deleted := candidate.deleted;
    data := candidate.data;
    return next;
    given := given + 1;
    exit when given >= page;
  end loop;
end;
$$;

revoke all on function public.read_company_records(uuid, bigint, integer, bigint) from public, anon, authenticated, service_role;
grant execute on function public.read_company_records(uuid, bigint, integer, bigint) to authenticated;

-- ---- 5. push_records: an assigned request is worked from the assignee's own sign-in ---------------------------

-- As in 20261130000300_seven_kinds_on_top.sql, with the person the caller's
-- roster row names read once, and one more test in step 8: a member's change
-- to a maintenance request that member_change_refusal lets through is the work
-- on a request assigned to someone (its status, what completing it writes, its
-- history added to). It is now taken only when the request is assigned to the
-- caller's row's person, and, where it completes the request or writes who
-- completed it, only in that person's name. Anything else is 'not_yours': a
-- sign-in linked to nobody, or to someone else, a completion in another name
-- or in none. A phone holds a change answered so and shows it
-- (readPushAnswer in src/domain/serverAnswers.ts), and sends it again once the
-- record changes. A supervisor's work on any request is taken as before.
create or replace function public.push_records(company_id uuid, changes jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
#variable_conflict use_column
declare
  -- The bounds (see the top of this file and migration 20261117000100).
  max_record_size constant integer := 1048576;
  max_record_text constant integer := 262144;
  max_call_text constant bigint := 8388608;
  max_day_versions constant integer := 20000;
  max_day_text constant bigint := 67108864;
  -- Kinds every phone of a build starts with a copy of.
  seeded constant text[] := array['settings', 'employee', 'equipment', 'areaSheet'];

  caller uuid := auth.uid();
  supervisor boolean;
  -- The person the caller's roster row names (roster.employee_id), or null.
  my_person text;
  today date := (pg_catalog.now() at time zone 'UTC')::date;
  item jsonb;
  pos bigint;

  -- One change, and what becomes of it.
  c_kind text;
  c_id text;
  c_key text;
  c_rev text;
  c_base text;
  c_record jsonb;
  c_text integer;
  removing boolean;
  list text;
  reason text;
  problem text;
  unit_floor text;
  conflict boolean;
  entry jsonb;

  stored public.records;
  mine_rev text;
  mine_base text;
  mine_found boolean;
  own boolean;

  -- The call as a whole.
  next_seq bigint;
  counted boolean := false;
  spent public.record_usage;
  metered boolean := false;
  call_text bigint := 0;
  holding text;
  seen jsonb := '{}'::jsonb;
  accepted jsonb := '[]'::jsonb;
  ignored jsonb := '[]'::jsonb;
  deferred jsonb := '[]'::jsonb;
begin
  if caller is null then
    raise exception using errcode = '42501', message = 'Sign in first.';
  end if;
  if push_records.company_id is null or not public.is_member(push_records.company_id) then
    raise exception using errcode = 'PT404', message = 'No such company.';
  end if;
  supervisor := public.is_supervisor(push_records.company_id);
  -- The caller's row in the company, the one an account holds there (roster_one_row_per_account). A row linked
  -- to nobody, or no row, leaves it null, which is nobody a request is assigned to.
  select ro.employee_id into my_person
  from public.roster ro
  where ro.company_id = push_records.company_id
    and ro.user_id = caller
    and ro.active;

  if push_records.changes is null or pg_catalog.jsonb_typeof(push_records.changes) <> 'array' then
    raise exception using errcode = '22023', message = 'Changes are sent as a list.';
  end if;
  if pg_catalog.jsonb_array_length(push_records.changes) > 200 then
    raise exception using
      errcode = '22023',
      message = 'Send at most 200 changes at a time.',
      hint = 'Send the rest in another call.';
  end if;

  for item, pos in
    select e.change, e.n
    from pg_catalog.jsonb_array_elements(push_records.changes) with ordinality as e(change, n)
    order by e.n
  loop
    list := 'ignored';
    reason := null;
    problem := null;
    unit_floor := null;
    conflict := false;
    entry := null;
    c_key := case when pg_catalog.jsonb_typeof(item -> 'key') = 'string' then item ->> 'key' end;
    c_rev := case when pg_catalog.jsonb_typeof(item -> 'rev') = 'string' then item ->> 'rev' end;

    <<decide>>
    loop
      if holding is not null then
        list := 'deferred';
        reason := holding;
        exit decide;
      end if;

      -- 1. The shape of the change.
      reason := 'malformed';
      if pg_catalog.jsonb_typeof(item) is distinct from 'object' then
        problem := 'is not an object';
      elsif pg_catalog.jsonb_typeof(item -> 'kind') is distinct from 'string'
         or (item ->> 'kind') not in ('settings', 'employee', 'equipment', 'areaSheet', 'shift', 'denied',
                                      'leave', 'inspection', 'opLog', 'exam', 'mrf') then
        reason := 'unknown_kind';
        problem := 'has a kind the server does not keep';
      elsif pg_catalog.jsonb_typeof(item -> 'id') is distinct from 'string'
         or pg_catalog.char_length(item ->> 'id') not between 1 and 120
         or (item ->> 'id') ~ '[\x01-\x1f\x7f-\x9f]' then
        problem := 'needs an id of 1 to 120 characters with no control characters';
      elsif c_key is null or c_key <> (item ->> 'kind') || ':' || (item ->> 'id') then
        problem := 'has a key that is not its kind and id';
      elsif (item ->> 'kind') = 'settings' and (item ->> 'id') <> 'company' then
        problem := 'is settings with an id other than company';
      elsif c_rev is null
         or pg_catalog.char_length(c_rev) not between 1 and 64
         or c_rev ~ '[\x01-\x1f\x7f-\x9f]' then
        problem := 'needs a rev of 1 to 64 characters with no control characters';
      elsif coalesce(pg_catalog.jsonb_typeof(item -> 'base'), 'null') <> 'null'
         and (pg_catalog.jsonb_typeof(item -> 'base') <> 'string'
              or pg_catalog.char_length(item ->> 'base') not between 1 and 64
              or (item ->> 'base') ~ '[\x01-\x1f\x7f-\x9f]') then
        problem := 'has a base that is not a rev';
      elsif c_rev = 'deleted' and coalesce(pg_catalog.jsonb_typeof(item -> 'record'), 'null') <> 'null' then
        problem := 'is a deletion that carries a record';
      elsif c_rev <> 'deleted' and pg_catalog.jsonb_typeof(item -> 'record') is distinct from 'object' then
        problem := 'needs a record that is a JSON object';
      end if;
      if problem is not null then
        problem := pg_catalog.format('Change %s %s.', pos, problem);
        exit decide;
      end if;
      reason := null;

      c_kind := item ->> 'kind';
      c_id := item ->> 'id';
      c_base := case when pg_catalog.jsonb_typeof(item -> 'base') = 'string' then item ->> 'base' end;
      removing := c_rev = 'deleted';
      c_record := case when removing then null else item -> 'record' end;

      -- 2. The same record again in this call.
      if seen ? c_key then
        if (seen -> c_key ->> 'rev') = c_rev then
          list := seen -> c_key ->> 'list';
          entry := seen -> c_key -> 'entry';
        else
          reason := 'duplicate';
        end if;
        exit decide;
      end if;

      -- 3 and 4. Size, without writing the record out as text; what never
      -- leaves a phone.
      if not removing then
        if pg_catalog.pg_column_size(c_record) > max_record_size then
          reason := 'too_large';
          exit decide;
        end if;
        if pg_catalog.jsonb_path_exists(c_record, 'strict $.** ? (@.type() == "number" && (@ > 1.8e308 || @ < -1.8e308 || (@ != 0 && @ < 4.9e-324 && @ > -4.9e-324)))') then
          reason := 'malformed';
          problem := pg_catalog.format('Change %s holds a number no phone sends.', pos);
          exit decide;
        end if;
        if pg_catalog.jsonb_path_exists(c_record, 'strict $.** ? (@.type() == "object").keyvalue() ? (@.key like_regex "^(payrates?|passwordhash|salt|(hourly)?rate)$" flag "i")')
           or (c_kind = 'settings' and exists (
             select 1
             from pg_catalog.jsonb_object_keys(c_record) as k(field)
             where k.field not in ('company', 'site', 'workweekStartsOn', 'allowSectionAllOk')
           )) then
          reason := 'private';
          exit decide;
        end if;
      end if;

      -- 4, again: the four kinds every phone reads in the shape the phones read
      -- them (readRecord in src/domain/receive.ts), from anyone, the office
      -- dashboard included. A phone passes over a row it cannot read.
      if c_kind = any (seeded) and not removing then
        problem := public.shared_record_problem(c_kind, c_id, c_record);
        if problem is not null then
          reason := 'malformed';
          problem := pg_catalog.format('Change %s %s.', pos, problem);
          exit decide;
        end if;
      end if;

      -- And the seven kinds a person makes, in the shape the phones read them
      -- strictly (record_problem; problemWith in src/domain/recordShape.ts).
      if c_kind in ('shift', 'denied', 'leave', 'inspection', 'opLog', 'exam', 'mrf') and not removing then
        problem := public.record_problem(c_kind, c_id, c_record);
        if problem is not null then
          reason := 'malformed';
          problem := pg_catalog.format('Change %s %s.', pos, problem);
          exit decide;
        end if;
      end if;

      -- 5. What only a supervisor sends.
      if not supervisor and (removing or c_kind in ('settings', 'employee', 'areaSheet', 'leave')) then
        reason := 'supervisor_only';
        exit decide;
      end if;

      c_text := 0;
      if not removing then
        c_text := pg_catalog.octet_length(c_record::text);
        if c_text > max_record_text then
          reason := 'too_large';
          exit decide;
        end if;
      end if;

      -- 6. This call's share.
      if call_text + c_text > max_call_text then
        holding := 'call_size';
        list := 'deferred';
        reason := holding;
        exit decide;
      end if;
      call_text := call_text + c_text;

      -- 7. The company's counter first, then the record, both held to commit.
      if not counted then
        insert into public.record_counters (company_id) values (push_records.company_id)
        on conflict (company_id) do nothing;
        select rc.seq into next_seq
        from public.record_counters rc
        where rc.company_id = push_records.company_id
        for update;
        counted := true;
      end if;

      select r.* into stored
      from public.records r
      where r.company_id = push_records.company_id
        and r.kind = c_kind
        and r.id = c_id
      for update;

      if not found then
        if removing then
          -- A supervisor deleting a record the server does not have.
          list := 'accepted';
          exit decide;
        end if;
        if not supervisor and (c_kind = 'equipment' or (c_kind = 'mrf' and not public.request_is_open_and_unassigned(c_record))) then
          reason := 'supervisor_only';
          exit decide;
        end if;
      else
        if stored.rev = c_rev then
          list := 'accepted';
          exit decide;
        end if;

        -- The caller's own latest change to it, sent again.
        select h.rev, h.base into mine_rev, mine_base
        from public.record_history h
        where h.company_id = push_records.company_id
          and h.kind = c_kind
          and h.id = c_id
          and h."by" = caller
        order by h.version desc
        limit 1;
        mine_found := found;
        if mine_found and mine_rev = c_rev and mine_base is not distinct from c_base then
          list := 'accepted';
          exit decide;
        end if;

        -- A version name names one content: a change of the four kinds that
        -- names an earlier version of the record with other content is refused,
        -- so a phone that matches a version by its name never takes the wrong one.
        if c_kind = any (seeded) and not removing and exists (
             select 1
             from public.record_history h
             where h.company_id = push_records.company_id
               and h.kind = c_kind
               and h.id = c_id
               and h.rev = c_rev
               and h.data is distinct from c_record) then
          reason := 'malformed';
          problem := pg_catalog.format('Change %s names a version that held other content.', pos);
          exit decide;
        end if;

        if stored.deleted then
          -- A change made from a copy the phone had before the record was taken
          -- out: of the four kinds from anyone, and of the seven kinds from
          -- anyone but the account that took it out. A phone that took the
          -- deletion has no base for the record, so a supervisor adding it again
          -- is still taken.
          if not supervisor
             or (c_base is not null and (c_kind = any (seeded) or stored.updated_by is distinct from caller)) then
            reason := 'deleted';
            exit decide;
          end if;
        elsif not removing and c_base is null
              and (c_kind = any (seeded) or stored.updated_by is distinct from caller) then
          reason := case
            when c_kind = any (seeded) then 'copy'
            when stored.created_by is distinct from caller then 'taken'
            else 'superseded'
          end;
          exit decide;
        -- The four kinds every phone reads are written only on top of the
        -- version a change was made from, from anyone, a deletion too: a phone
        -- takes the company's version before it sends its own.
        elsif c_kind = any (seeded) and c_base is distinct from stored.rev then
          reason := 'superseded';
          exit decide;
        -- The seven kinds too, from anyone, once someone else wrote the
        -- server's version: the phone puts its change on top of the company's
        -- version (onTop) and sends it again.
        elsif c_base is distinct from stored.rev and stored.updated_by is distinct from caller then
          reason := 'superseded';
          exit decide;
        end if;

        -- 8. What a member may change.
        if not supervisor then
          own := stored.created_by is not distinct from caller and not stored.created_by_supervisor;
          reason := public.member_change_refusal(c_kind, stored.data, c_record, own);
          -- Someone else's exam or checklist: a request pointer or a date
          -- fixed that a request on the server backs is taken.
          if reason = 'not_yours' and not own and c_kind in ('exam', 'inspection')
             and public.request_backed_change(push_records.company_id, c_kind, c_id, stored.data, c_record) then
            reason := null;
          end if;
          -- The work on a request assigned to someone (all member_change_refusal lets through of a request that
          -- changes) is taken only from the sign-in of the person it is assigned to, and where it completes the
          -- request, or writes who completed it, only in that person's name. A row linked to nobody, a
          -- completion in another name or in none: anything but true is a refusal.
          if reason is null and c_kind = 'mrf' and c_record is distinct from stored.data
             and ((stored.data -> 'assignedTo') = pg_catalog.to_jsonb(my_person)
                  and case
                        when (c_record ->> 'status') = 'completed'
                             or (c_record -> 'completedBy') is distinct from (stored.data -> 'completedBy') then
                          (c_record -> 'completedBy') = pg_catalog.to_jsonb(my_person)
                        else true
                      end) is not true then
            reason := 'not_yours';
          end if;
          if reason is not null then
            exit decide;
          end if;
        end if;
      end if;

      -- 7, end: a unit's status is never better than the company's open
      -- maintenance requests on it, as the server holds them, after this call's
      -- earlier changes: an open request that red-tagged it keeps it out of
      -- service, any other open request keeps it marked for a defect. A member
      -- raises it only as far as something open on it backs, whatever else
      -- wrote the unit since: those requests, or an open Bad Order checklist of
      -- the unit (badOrderOpen in src/domain/openItems.ts: a Bad Order whose
      -- request is not completed with a date), with a hazard for out of
      -- service. Either refusal is 'open_request', with the floor.
      if c_kind = 'equipment' and not removing then
        unit_floor := public.unit_status_floor(push_records.company_id, c_id);
        if not supervisor
           and (case c_record ->> 'status' when 'out_of_service' then 2 when 'defect' then 1 else 0 end)
               > greatest(case stored.data ->> 'status' when 'out_of_service' then 2 when 'defect' then 1 else 0 end,
                          case unit_floor when 'out_of_service' then 2 when 'defect' then 1 else 0 end)
           and not exists (
             select 1
             from public.records i
             where i.company_id = push_records.company_id
               and i.kind = 'inspection'
               and i.data ? 'equipmentId'
               and (i.data ->> 'equipmentId') = c_id
               and not i.deleted
               and ((i.data ->> 'result') = 'bad_order'
                    or ((i.data ->> 'result') = 'defect' and (c_record ->> 'status') = 'defect'))
               and exists (
                 select 1
                 from pg_catalog.jsonb_array_elements(
                   case when pg_catalog.jsonb_typeof(i.data -> 'answers') = 'array' then i.data -> 'answers' end) as a(answer)
                 where (a.answer ->> 'answer') = 'bo')
               and not coalesce((
                 select (m.data ->> 'status') = 'completed'
                        and coalesce(pg_catalog.jsonb_typeof(m.data -> 'completedAt'), 'null') <> 'null'
                 from public.records m
                 where m.company_id = push_records.company_id and m.kind = 'mrf' and m.id = (i.data ->> 'mrfId')), false)) then
          reason := 'open_request';
          exit decide;
        end if;
        if (case c_record ->> 'status' when 'out_of_service' then 2 when 'defect' then 1 else 0 end)
           < (case unit_floor when 'out_of_service' then 2 when 'defect' then 1 else 0 end) then
          reason := 'open_request';
          exit decide;
        end if;
      end if;

      -- 6, again: today's share for this account, counted only for what is written.
      if not metered then
        insert into public.record_usage (user_id, day) values (caller, today)
        on conflict (user_id) do nothing;
        select u.* into spent from public.record_usage u where u.user_id = caller for update;
        if spent.day is distinct from today then
          spent.day := today;
          spent.versions := 0;
          spent.bytes := 0;
        end if;
        metered := true;
      end if;
      if spent.versions + 1 > max_day_versions or spent.bytes + c_text > max_day_text then
        holding := 'daily_limit';
        list := 'deferred';
        reason := holding;
        exit decide;
      end if;

      -- 9. Written.
      next_seq := next_seq + 1;
      spent.versions := spent.versions + 1;
      spent.bytes := spent.bytes + c_text;
      list := 'accepted';

      if stored is null or stored.company_id is null then
        insert into public.records (company_id, kind, id, rev, data, seq, created_by, created_by_supervisor, updated_by)
        values (push_records.company_id, c_kind, c_id, c_rev, c_record, next_seq, caller, supervisor, caller)
        on conflict (company_id, kind, id) do nothing;
        if not found then
          raise exception using errcode = '40001', message = 'Another phone was sending the same record. Try again.';
        end if;
        insert into public.record_history (company_id, kind, id, version, rev, base, data, deleted, seq, by)
        values (push_records.company_id, c_kind, c_id, 1, c_rev, c_base, c_record, false, next_seq, caller);
        -- The phone had seen a version of it, and the server has none.
        conflict := c_base is not null;
        exit decide;
      end if;

      update public.records r
      set rev = c_rev,
          data = coalesce(c_record, '{}'::jsonb),
          deleted = removing,
          version = stored.version + 1,
          seq = next_seq,
          updated_by = caller,
          updated_at = pg_catalog.now()
      where r.company_id = push_records.company_id
        and r.kind = c_kind
        and r.id = c_id;

      insert into public.record_history (company_id, kind, id, version, rev, base, data, deleted, seq, by)
      values (push_records.company_id, c_kind, c_id, stored.version + 1, c_rev, c_base, c_record, removing, next_seq, caller);

      -- Made from a version other than the one the server had.
      conflict := c_base is distinct from stored.rev;
      exit decide;
    end loop;

    if entry is null then
      entry := pg_catalog.jsonb_build_object('key', c_key, 'rev', c_rev);
      if list <> 'accepted' then
        entry := entry || pg_catalog.jsonb_build_object('reason', reason);
      end if;
      if problem is not null then
        entry := entry || pg_catalog.jsonb_build_object('problem', problem);
      end if;
      if conflict then
        entry := entry || pg_catalog.jsonb_build_object('conflict', true);
      end if;
      if reason = 'open_request' then
        entry := entry || pg_catalog.jsonb_build_object('floor', unit_floor);
      end if;
    end if;

    if list = 'accepted' then
      accepted := accepted || pg_catalog.jsonb_build_array(entry);
    elsif list = 'ignored' then
      ignored := ignored || pg_catalog.jsonb_build_array(entry);
    else
      deferred := deferred || pg_catalog.jsonb_build_array(entry);
    end if;
    if c_key is not null and reason is distinct from 'malformed' and reason is distinct from 'unknown_kind' and not seen ? c_key then
      seen := seen || pg_catalog.jsonb_build_object(c_key, pg_catalog.jsonb_build_object('rev', c_rev, 'list', list, 'entry', entry));
    end if;
    stored := null;
  end loop;

  if counted then
    update public.record_counters rc set seq = next_seq where rc.company_id = push_records.company_id;
  end if;
  if metered then
    update public.record_usage u
    set day = spent.day, versions = spent.versions, bytes = spent.bytes
    where u.user_id = caller;
  end if;

  return pg_catalog.jsonb_build_object('accepted', accepted, 'ignored', ignored)
    || case when pg_catalog.jsonb_array_length(deferred) > 0 then pg_catalog.jsonb_build_object('deferred', deferred) else '{}'::jsonb end;
end;
$$;

revoke all on function public.push_records(uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.push_records(uuid, jsonb) to authenticated;

-- ---- 6. PostgREST ---------------------------------------------------------------------------------------------

-- PostgREST serves the roster's two new columns once it reloads its schema
-- cache. Told here, it reloads when this migration commits.
notify pgrst, 'reload schema';
