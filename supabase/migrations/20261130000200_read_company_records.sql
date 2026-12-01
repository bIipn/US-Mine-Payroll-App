-- MineMuster: phones read every kind of record they may, within their window.
--
-- This migration is new; it never edits an applied one. Until now a phone read
-- only the four kinds every phone works from (read_shared_records,
-- 20261120000100). From here a build reads every kind its sign-in may read
-- through read_company_records, so a person who signs in again, or on a new
-- phone, gets back their own exams, requests, checklists, uses and hours, and a
-- supervisor's phone shows what the other phones sent
-- (docs/superpowers/specs/2026-11-30-records-reach-phones-design.md, section
-- 2). read_shared_records stays for the builds before this one.
--
--  1. Who reads what is what row level security says (records_select_members,
--     20261120000100): a supervisor reads every kind, payroll IDs included,
--     while the company has MineMuster; any other member reads the settings,
--     the roster without payroll IDs, the fleet, the area sheets and every
--     checklist, use, exam and request, and the shifts and turned-down punches
--     their own account sent as crew.
--  2. The window. A phone passes since, the start of its window in
--     milliseconds, until its first whole read under an epoch is done, and null
--     after it, when every record it may read comes. Within a window a record
--     of the seven kinds a person makes comes when it is a deletion, the
--     caller's account sent it first, it is open, it happened at or after
--     since (a time that is not a number counts as inside), or it was written
--     at or after since (updated_at), so that one closed since reaches a phone
--     that held it open, whatever its time. Each kind's time and when it is
--     open are recordTime and stillOpen in src/domain/keep.ts, a checklist's by
--     badOrderOpen in src/domain/openItems.ts. A request also comes when its
--     inspectionId or examId names a record the caller's account sent first.
--  3. The links. What a record that comes names comes too, to a fixed point:
--     the request a checklist's or an exam line's mrfId names, the checklist a
--     use's inspectionId names, and the uses whose inspectionId names a
--     checklist that comes. The checklist or exam a request names is not
--     followed: the phone keeps it if it has it. The set a read returns is
--     defined over the company's rows whatever their seq, and a page is that
--     set's rows after the cursor, in seq order, so a row that comes through a
--     link comes at its own seq. Within one read the cursor never passes a row
--     of the set it has not read; a row the window passed over is not sent
--     again when a later record comes to name it (a use made today under a
--     checklist from long before the window), only when the row itself
--     changes.
--  4. Three indexes for the links read backwards: the uses made under a
--     checklist, the checklists sent on a request, and the exams with a line
--     sent on a request.
--  5. A person's version, for anyone but a supervisor. A record's rev is the
--     phone's version of the whole record (revOf in src/domain/sync.ts), a
--     hash of its content, the payroll ID included: handed to crew beside the
--     data without the payroll ID, it would let them find the payroll ID by
--     trying each one against it. So anyone but a supervisor gets, for a live
--     person, 'v' and the record's count of writes (version), which says
--     nothing of what it holds and changes with every write. A phone takes the
--     company's version of a person whatever its rev, and a connected phone
--     never sends one (mergeRows in src/domain/merge.ts, sortedChanges in
--     src/domain/sync.ts). A supervisor still gets the rev, and so does a
--     deletion. read_shared_records (20261120000100), live and read by the
--     builds before this one, is made again here with the same change and
--     nothing else.
--
-- Its refusals are read_shared_records', each a 4xx.

-- ---- 1. The links, read backwards ---------------------------------------------------------------------

-- Whether a record comes through a link is asked of each row a windowed read
-- passes, so each of these lookups goes through an index. The tables keep no
-- planner statistics, so the planner takes every company for a small one and
-- would read every use, checklist or exam of the company instead.
--
-- The two btree indexes are partial on a field as well as a kind, so that no
-- lookup of a record by its key (push_records', or this read's) takes one for a
-- short cut to the company's records of that kind. The GIN index serves only
-- its own test (@>), which no such lookup makes. All three are partial, and the
-- planner takes no statistics from a partial index, so an estimate still says
-- nothing about another company.

-- The uses made under a checklist.
create index records_oplog_inspection on public.records (company_id, (data ->> 'inspectionId'))
  where kind = 'opLog' and data ? 'inspectionId';

-- The checklists sent on a request.
create index records_inspection_mrf on public.records (company_id, (data ->> 'mrfId'))
  where kind = 'inspection' and data ? 'mrfId';

-- The exams with a line, of either page, sent on a request: the ids of the
-- requests its lines name. A request's id is the phone's random one, so the
-- read looks it up in every company and keeps those of the caller's.
create index records_exam_mrf on public.records
  using gin ((pg_catalog.jsonb_path_query_array(data, '$.rows[*].mrfId')
              || pg_catalog.jsonb_path_query_array(data, '$.conditions[*].mrfId')) jsonb_path_ops)
  where kind = 'exam';

-- ---- 2. The read ---------------------------------------------------------------------------------------

-- The records a member of the company may read, in seq order after the cursor
-- the phone saved, at most 500 a call (200 when max is null), a deletion as the
-- table holds it. A page shorter than max is not the end; only an empty page
-- is. One cursor serves every kind: push_records holds the company's counter
-- row until it commits, so what a reader sees is always a prefix in seq order.
--
-- Both reads are one statement: the rows after the cursor, read through
-- records_seq one at a time, whether each comes worked out as it is read
-- (comes), and the loop stops when the page is full. Who reads what is the
-- first test of comes, one rule for both reads; with no window it is the only
-- one. The statement has only the company and the cursor in its WHERE, so
-- nothing in the rest can lead the planner to another index.
--
-- Nothing here needs a sort, and the function turns sorting off. With no
-- planner statistics the planner takes a company of thousands of records for
-- one of about fifty, and would read every one of them after the cursor and
-- sort them, for every page, rather than read records_seq in order and stop
-- at the page's end.
--
-- A caller who is not a member of the company is refused as push_records
-- refuses one. A supervisor of a company that does not have MineMuster is told
-- so (PT402), so the phone says it rather than take nothing for "caught up"; a
-- crew member of one reads as before (records_open_company_ids).
create function public.read_company_records(company_id uuid, after bigint, max integer, since bigint)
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

  -- Null with no window.
  since_at := pg_catalog.to_timestamp(read_company_records.since / 1000.0);
  for candidate in
    select r.kind, r.id,
           -- A live person, for anyone but a supervisor: its count of writes, not the hash of what it holds (5 above).
           case when r.kind = 'employee' and not supervisor and not r.deleted then 'v' || r.version else r.rev end as rev,
           r.seq, r.deleted,
           case when r.kind = 'employee' and not supervisor then r.data - 'payrollId' else r.data end as data,
           case
             -- Who reads what, the one rule of both reads: a supervisor, every kind; anyone else, the kinds named
             -- here, and of the shifts and turned-down punches only those their own account sent as crew. A kind
             -- not named, or a row whose sending account is gone (created_by null), is not theirs. Never null.
             when not (case
                         when supervisor then true
                         when r.kind in ('settings', 'employee', 'equipment', 'areaSheet', 'inspection', 'opLog', 'exam', 'mrf') then true
                         when r.kind in ('shift', 'denied') then r.created_by is not distinct from caller and not r.created_by_supervisor
                         else false
                       end) then false
             -- No window: every record the caller may read.
             when read_company_records.since is null then true
             -- The four kinds every phone works from, and every deletion.
             when r.kind in ('settings', 'employee', 'equipment', 'areaSheet') or r.deleted then true
             -- A request made from a checklist or an exam the caller's account sent first.
             when r.kind = 'mrf'
                  and ((select i.created_by from public.records i
                        where i.company_id = r.company_id and i.kind = 'inspection' and i.id = (r.data ->> 'inspectionId')) = caller
                       or (select e.created_by from public.records e
                           where e.company_id = r.company_id and e.kind = 'exam' and e.id = (r.data ->> 'examId')) = caller) then true
             -- The record itself, or one whose coming brings it, comes by the window: the caller's account sent it
             -- first, it was written or happened at or after since, or it is open.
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

-- ---- 3. The read of the four kinds, a person's version kept back ----------------------------------------

-- As in 20261120000100_office_changes_reach_phones.sql, with one change: a
-- live person's version, for anyone but a supervisor, is its count of writes
-- (5 above), as read_company_records gives it.
create or replace function public.read_shared_records(company_id uuid, after bigint, max integer)
returns table (kind text, id text, rev text, seq bigint, deleted boolean, data jsonb)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
#variable_conflict use_column
declare
  supervisor boolean;
begin
  if (select auth.uid()) is null then
    raise exception using errcode = '42501', message = 'Sign in first.';
  end if;
  if read_shared_records.company_id is null or not public.is_member(read_shared_records.company_id) then
    raise exception using errcode = 'PT404', message = 'No such company.';
  end if;
  supervisor := public.is_supervisor(read_shared_records.company_id);
  if not (read_shared_records.company_id = any ((select public.records_open_company_ids())::uuid[])) then
    if supervisor then
      raise exception using errcode = 'PT402', message = 'MineMuster is not active for this company.';
    end if;
    return;
  end if;
  return query
    select r.kind, r.id,
           case when r.kind = 'employee' and not supervisor and not r.deleted then 'v' || r.version else r.rev end,
           r.seq, r.deleted,
           case when r.kind = 'employee' and not supervisor then r.data - 'payrollId' else r.data end
    from public.records r
    where r.company_id = read_shared_records.company_id
      and r.kind in ('settings', 'employee', 'equipment', 'areaSheet')
      and r.seq > coalesce(read_shared_records.after, 0)
    order by r.seq
    limit least(greatest(coalesce(read_shared_records.max, 200), 1), 500);
end;
$$;

revoke all on function public.read_shared_records(uuid, bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.read_shared_records(uuid, bigint, integer) to authenticated;
