-- MineMuster: the seven kinds written only on top of their version; fixes a
-- request backs; backed raises.
--
-- This migration is new; it never edits an applied one. Phones now receive the
-- company's records of the seven kinds a person makes (shift, denied, leave,
-- inspection, opLog, exam, mrf; read_company_records, 20261130000200) and put
-- what they added on top of the company's version before they send it again
-- (onTop in src/domain/onTop.ts;
-- docs/superpowers/specs/2026-11-30-records-reach-phones-design.md, sections 4
-- to 6). What that takes of push_records:
--
--  1. The shape. A record of the seven kinds, from anyone, is in the shape the
--     phones read strictly (record_problem, 20261130000100), or is set aside
--     as 'malformed' with what is wrong. A phone passes over a row it cannot
--     read, so the server keeps none. A deletion carries no record.
--  2. On top of its version. A change made from a version other than the
--     server's, when someone else wrote the server's, is 'superseded' from a
--     supervisor too, a change that deletes the record included: the phone
--     reads the company's version, puts its change on top and sends it again.
--     Where the server's version is someone else's deletion, a change made
--     from an earlier version is 'deleted' from a supervisor too, as it is
--     for the four kinds: the phone drops it. A supervisor adding the record
--     again with no base, or changing it after their own deletion, is still
--     taken. The caller's own change on top of their own, after an answer
--     that was lost, is still taken, and says conflict.
--  3. What a request backs. A member still changes nothing of someone else's
--     exam or checklist ('not_yours') but what a maintenance request on the
--     server backs (request_backed_change): a line of an exam gains a pointer
--     at a request that names it, the date fixed that completing a request
--     that names it wrote, or both; a checklist with no request gains the one
--     sent on it.
--  4. A raise something open backs. A member raises a unit's status only as
--     far as something open on it backs: the company's open requests on it
--     (unit_status_floor), or an open Bad Order checklist of it (badOrderOpen
--     in src/domain/openItems.ts), with a hazard for out of service. What else
--     wrote the unit since makes no difference. Anything more is
--     'open_request', with the floor in the answer, as a lowering past the
--     floor is. So an older build that kept a request open after someone else
--     completed it no longer brings its red tag back.
--
-- Every new comparison with the caller's account, and every new test, takes an
-- unknown (a sender whose account was deleted, a field left out) for a
-- refusal, never for a pass.
--
-- push_records is re-created from 20261120000100_office_changes_reach_phones.sql
-- with those changes, made in five places (two for point 2), and nothing else,
-- its security settings, search path and grants as they were, and every
-- refusal still a 4xx.

-- ---- 1. Two indexes ---------------------------------------------------------------------------------------

-- Each is partial on its field as well as the kind, as the indexes of
-- 20261130000200 are: the tables keep no planner statistics, and a partial
-- index whose condition names only the kind would be taken for every lookup of
-- a record of that kind by its key. The query that uses each names the same
-- term. The planner takes no statistics from a partial index.

-- The checklists of a unit, for what backs a raise of its status.
create index records_inspection_unit on public.records (company_id, (data ->> 'equipmentId'))
  where kind = 'inspection' and data ? 'equipmentId';

-- The requests sent on an exam, for what backs a date fixed on one of its
-- lines.
create index records_mrf_exam on public.records (company_id, (data ->> 'examId'))
  where kind = 'mrf' and data ? 'examId';

-- ---- 2. What a request backs ------------------------------------------------------------------------------

-- Whether a member's change to someone else's exam or checklist adds only what
-- a maintenance request on the server backs, the way sending one and
-- completing it write it (createMrf and completeMrf in src/store/useStore.ts;
-- withMrf and withFix in src/domain/areaExam.ts). was is the record as the
-- server holds it, now_is the change. True only when:
--
--  * of an exam: nothing the person signed changes (exam_as_signed), and each
--    line that changes gains a request pointer (mrfId), a date fixed (fixed),
--    or both, where it had none, and keeps the other as it was. A pointer
--    gained names a request that is there, not deleted, and names the line
--    (examId, and findingKey row:<id> or cond:<id>). A date fixed gained is
--    the completion, {at: completedAt, by: completedBy, note: remarks} (no
--    note when it has no remarks), of a completed request that names the line
--    and is not deleted, whichever request the line points to, if any: the
--    pointer an older build sent on someone else's exam was turned down, and
--    two phones can each send a request on one line.
--  * of a checklist with no request: it gains one and nothing else, and that
--    request names it (inspectionId) and is not deleted.
--
-- Anything else is false, an unknown included: never null. It reads the
-- requests as push_records holds them, after the call's earlier changes, so a
-- request completed earlier in the same call backs its date fixed. Only
-- push_records calls it.
create function public.request_backed_change(company_id uuid, kind text, id text, was jsonb, now_is jsonb)
returns boolean
language plpgsql
stable
set search_path = pg_catalog, pg_temp
as $$
declare
  part text;
  now_line jsonb;
  was_line jsonb;
  line_key text;
  n bigint;
  request public.records;
  gained boolean := false;
begin
  if pg_catalog.jsonb_typeof(was) is distinct from 'object' or pg_catalog.jsonb_typeof(now_is) is distinct from 'object' then
    return false;
  end if;

  if kind = 'inspection' then
    if coalesce(was -> 'mrfId', 'null'::jsonb) <> 'null'::jsonb
       or pg_catalog.jsonb_typeof(now_is -> 'mrfId') is distinct from 'string'
       or (now_is - 'mrfId') is distinct from (was - 'mrfId') then
      return false;
    end if;
    -- The request, looked up by its key alone: a test of the row in the
    -- lookup could lead the planner to a partial index of every request.
    select m.* into request
    from public.records m
    where m.company_id = request_backed_change.company_id
      and m.kind = 'mrf'
      and m.id = (now_is ->> 'mrfId');
    return coalesce(found and not request.deleted
                    and (request.data -> 'inspectionId') = pg_catalog.to_jsonb(request_backed_change.id), false);
  end if;

  if kind is distinct from 'exam' or public.exam_as_signed(now_is) is distinct from public.exam_as_signed(was) then
    return false;
  end if;
  -- exam_as_signed holds the lines in place: the same lines in the same order,
  -- each changed in its pointer or its date fixed at most.
  foreach part in array array['rows', 'conditions'] loop
    for now_line, n in
      select e.v, e.n
      from pg_catalog.jsonb_array_elements(
        case when pg_catalog.jsonb_typeof(now_is -> part) = 'array' then now_is -> part end) with ordinality as e(v, n)
    loop
      was_line := was -> part -> (n::integer - 1);
      continue when now_line is not distinct from was_line;
      if (now_line -> 'mrfId') is not distinct from (was_line -> 'mrfId')
         and (now_line -> 'fixed') is not distinct from (was_line -> 'fixed') then
        return false;
      end if;
      line_key := case part when 'rows' then 'row:' else 'cond:' end || (now_line ->> 'id');
      -- A pointer gained where there was none: the request it names is there
      -- and names this line of this exam (looked up by its key alone, as
      -- above).
      if (now_line -> 'mrfId') is distinct from (was_line -> 'mrfId') then
        if coalesce(was_line -> 'mrfId', 'null'::jsonb) <> 'null'::jsonb
           or pg_catalog.jsonb_typeof(now_line -> 'mrfId') is distinct from 'string' then
          return false;
        end if;
        select m.* into request
        from public.records m
        where m.company_id = request_backed_change.company_id
          and m.kind = 'mrf'
          and m.id = (now_line ->> 'mrfId');
        if not found
           or request.deleted
           or ((request.data -> 'examId') = pg_catalog.to_jsonb(request_backed_change.id)
               and (request.data -> 'findingKey') = pg_catalog.to_jsonb(line_key)) is not true then
          return false;
        end if;
        gained := true;
      end if;
      -- A date fixed gained where there was none: what completing a request
      -- that names this line wrote, through records_mrf_exam. A deleted
      -- request holds nothing ('{}'), so it names no line.
      if (now_line -> 'fixed') is distinct from (was_line -> 'fixed') then
        if coalesce(was_line -> 'fixed', 'null'::jsonb) <> 'null'::jsonb
           or not exists (
             select 1
             from public.records m
             where m.company_id = request_backed_change.company_id
               and m.kind = 'mrf'
               and m.data ? 'examId'
               and (m.data ->> 'examId') = request_backed_change.id
               and (m.data -> 'examId') = pg_catalog.to_jsonb(request_backed_change.id)
               and (m.data -> 'findingKey') = pg_catalog.to_jsonb(line_key)
               and (m.data ->> 'status') = 'completed'
               and (now_line -> 'fixed') = pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
                     'at', m.data -> 'completedAt', 'by', m.data -> 'completedBy', 'note', m.data -> 'remarks'))) then
          return false;
        end if;
        gained := true;
      end if;
    end loop;
  end loop;
  return gained;
end;
$$;

revoke all on function public.request_backed_change(uuid, text, text, jsonb, jsonb) from public, anon, authenticated, service_role;

-- ---- 3. push_records, with the five changes -------------------------------------------------------------

-- As in 20261120000100_office_changes_reach_phones.sql, with the shape of the
-- seven kinds checked after the four kinds', a change made from a version
-- before someone else's deletion answered 'deleted' from a supervisor too, the
-- stale rule for everyone, what a request backs asked before a member's change
-- to someone else's exam or checklist is answered not_yours, and a member's
-- raise of a unit's status checked with its floor.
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
