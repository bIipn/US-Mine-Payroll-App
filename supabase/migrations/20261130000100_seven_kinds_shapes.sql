-- MineMuster: the shape of the seven kinds, as phones read them.
--
-- This migration is new; it never edits an applied one. Phones are about to
-- receive the company's records of the seven kinds a person makes (shift,
-- denied, leave, inspection, opLog, exam, mrf), and a phone reads each one
-- strictly: problemWith(kind, data, { strict: true }) in
-- src/domain/recordShape.ts, with data.id equal to the row's id. A row a phone
-- cannot read is passed over and read again at each start, so the server must
-- keep none.
--
-- record_problem is the server's side of that reading: null when a phone reads
-- the record, else what is wrong with it, said the way push_records says a
-- problem ("Change 3 is a shift with no person or clock-in time."). Both sides
-- are held to one file of good and bad records,
-- src/domain/__tests__/fixtures/records.json (recordShape.test.ts and
-- seven_kinds_shapes.db.mjs). It reads its arguments alone (immutable), and no
-- API role may call it. push_records asks it from 20261130000300 on; the four
-- kinds every phone reads stay shared_record_problem's, and any kind but the
-- seven gives null here.
--
-- supabase/checks/record_shapes.sql lists the stored rows it would name, to be
-- fixed or deleted on the live project before this is applied. The check
-- cannot call record_problem, which is not there yet, so it holds the same
-- expression, word for word, between the same two marker lines
-- (seven_kinds_shapes.db.mjs compares them).

create function public.record_problem(kind text, id text, data jsonb)
returns text
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
select
-- ---- The shape of the seven kinds: the same text in record_problem and in supabase/checks/record_shapes.sql ----
-- What is wrong with a record of the seven kinds for a phone to read it, or
-- null when it reads: problemWith's strict checks, in its order and grouped as
-- it groups them, and an id that is the row's. Any other kind gives null.
--
-- How each of problemWith's tests is written, for x the value of a field (SQL
-- null when the field is left out; JSON null is a value, and passes none):
--   text, a list, an object,   jsonb_typeof(x) = 'string', 'array', 'object'
--   true or false              or 'boolean'
--   a number                   x > bound.low and x < bound.high: a JSON number
--                              nearer zero than 2^1024 - 2^970, from which on
--                              JSON.parse reads one as Infinity; jsonb of any
--                              other type is never between two numbers
--   one of some words          (parent ->> 'field') in (...): ->> gives the
--                              text of a string, and no other JSON value prints
--                              as any of the words
--   when it is there           x is null or ...
--   a list of ...              no element that is not ..., by
--                              jsonb_array_elements of the list, or of null
--                              (so of nothing) when it is not a list
-- A test that can come to null (a field left out) is taken "is not true", so
-- null fails it.
case when kind in ('shift', 'denied', 'leave', 'inspection', 'opLog', 'exam', 'mrf') then (
  select case
    when pg_catalog.jsonb_typeof(data) is distinct from 'object' then 'is not an object'
    when pg_catalog.jsonb_typeof(data -> 'id') is distinct from 'string' or (data ->> 'id') is distinct from id then
      'holds a record whose id is not the change''s'

    -- A shift. Each punch is an object with a time, and with a position, a
    -- word for why it has none and whether the app set it, each when there.
    when kind = 'shift' then case
      when (pg_catalog.jsonb_typeof(data -> 'employeeId') = 'string'
            and pg_catalog.jsonb_typeof(data -> 'clockIn') = 'object'
            and data -> 'clockIn' -> 'at' > bound.low and data -> 'clockIn' -> 'at' < bound.high) is not true then
        'is a shift with no person or clock-in time'
      when exists (
             select 1
             from (values (data -> 'clockIn'), (data -> 'clockOut')) as p(punch)
             where p.punch is not null
               and (pg_catalog.jsonb_typeof(p.punch) = 'object'
                    and p.punch -> 'at' > bound.low and p.punch -> 'at' < bound.high
                    and (p.punch -> 'geo' is null
                         or (pg_catalog.jsonb_typeof(p.punch -> 'geo') = 'object'
                             and pg_catalog.jsonb_typeof(p.punch -> 'geo' -> 'inside') = 'boolean'
                             and (p.punch -> 'geo' -> 'distanceM' is null
                                  or (p.punch -> 'geo' -> 'distanceM' > bound.low and p.punch -> 'geo' -> 'distanceM' < bound.high))))
                    and (p.punch -> 'auto' is null or pg_catalog.jsonb_typeof(p.punch -> 'auto') = 'boolean')
                    and (p.punch -> 'noLocation' is null or (p.punch ->> 'noLocation') in ('off', 'approximate', 'no_fix'))) is not true) then
        'is a shift whose clock-in or clock-out is not the shape the app writes'
      when (pg_catalog.jsonb_typeof(data -> 'lunches') = 'array' and pg_catalog.jsonb_typeof(data -> 'breaks') = 'array') is not true
           or exists (
             select 1
             from pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(data -> 'lunches') = 'array' then data -> 'lunches' end) as l(lunch)
             where (pg_catalog.jsonb_typeof(l.lunch) = 'object' and l.lunch -> 'start' is not null) is not true
                or exists (
                  select 1
                  from (values (l.lunch -> 'start'), (l.lunch -> 'end')) as p(punch)
                  where p.punch is not null
                    and (pg_catalog.jsonb_typeof(p.punch) = 'object'
                         and p.punch -> 'at' > bound.low and p.punch -> 'at' < bound.high
                         and (p.punch -> 'geo' is null
                              or (pg_catalog.jsonb_typeof(p.punch -> 'geo') = 'object'
                                  and pg_catalog.jsonb_typeof(p.punch -> 'geo' -> 'inside') = 'boolean'
                                  and (p.punch -> 'geo' -> 'distanceM' is null
                                       or (p.punch -> 'geo' -> 'distanceM' > bound.low and p.punch -> 'geo' -> 'distanceM' < bound.high))))
                         and (p.punch -> 'auto' is null or pg_catalog.jsonb_typeof(p.punch -> 'auto') = 'boolean')
                         and (p.punch -> 'noLocation' is null or (p.punch ->> 'noLocation') in ('off', 'approximate', 'no_fix'))) is not true))
           or exists (
             select 1
             from pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(data -> 'breaks') = 'array' then data -> 'breaks' end) as b(rest)
             where (pg_catalog.jsonb_typeof(b.rest) = 'object'
                    and b.rest -> 'start' > bound.low and b.rest -> 'start' < bound.high
                    and (b.rest -> 'end' is null or (b.rest -> 'end' > bound.low and b.rest -> 'end' < bound.high))) is not true) then
        'is a shift whose lunches or breaks are not the shape the app writes'
      when (data -> 'mealNote' is null or (data ->> 'mealNote') in ('forgot_punch', 'worked_through', 'waived_short_shift')) is not true then
        'is a shift with a meal note the app does not have'
      when (data -> 'edits' is null or pg_catalog.jsonb_typeof(data -> 'edits') = 'array') is not true
           or exists (
             select 1
             from pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(data -> 'edits') = 'array' then data -> 'edits' end) as x(edit)
             where (pg_catalog.jsonb_typeof(x.edit) = 'object'
                    and x.edit -> 'at' > bound.low and x.edit -> 'at' < bound.high
                    and pg_catalog.jsonb_typeof(x.edit -> 'byEmployeeId') = 'string'
                    and (x.edit ->> 'field') in ('clockIn', 'clockOut', 'lunchStart', 'lunchEnd')
                    and (x.edit -> 'from' is null or (x.edit -> 'from' > bound.low and x.edit -> 'from' < bound.high))
                    and (x.edit -> 'to' is null or (x.edit -> 'to' > bound.low and x.edit -> 'to' < bound.high))
                    and pg_catalog.jsonb_typeof(x.edit -> 'reason') = 'string') is not true) then
        'is a shift whose corrections are not the shape the app writes'
    end

    -- A turned-down punch.
    when kind = 'denied' then case
      when (pg_catalog.jsonb_typeof(data -> 'employeeId') = 'string'
            and data -> 'at' > bound.low and data -> 'at' < bound.high) is not true then
        'is a turned-down punch with no person or time'
      when ((data ->> 'action') in ('clock_in', 'end_lunch') and (data ->> 'reason') in ('outside', 'weak_gps', 'mocked')) is not true then
        'is a turned-down punch with no punch or reason the app has'
      when (data -> 'geo' is null
            or (pg_catalog.jsonb_typeof(data -> 'geo') = 'object'
                and pg_catalog.jsonb_typeof(data -> 'geo' -> 'inside') = 'boolean'
                and (data -> 'geo' -> 'distanceM' is null
                     or (data -> 'geo' -> 'distanceM' > bound.low and data -> 'geo' -> 'distanceM' < bound.high)))) is not true then
        'is a turned-down punch whose location is not the shape the app writes'
    end

    -- Paid leave.
    when kind = 'leave' then case
      when (pg_catalog.jsonb_typeof(data -> 'employeeId') = 'string'
            and data -> 'day' > bound.low and data -> 'day' < bound.high
            and data -> 'hours' > bound.low and data -> 'hours' < bound.high
            and (data ->> 'type') in ('holiday', 'pto', 'sick')) is not true then
        'is paid leave with no person, day, type or hours'
      when (pg_catalog.jsonb_typeof(data -> 'enteredBy') = 'string'
            and data -> 'at' > bound.low and data -> 'at' < bound.high
            and (data -> 'note' is null or pg_catalog.jsonb_typeof(data -> 'note') = 'string')) is not true then
        'is paid leave whose note, or who entered it and when, is not the shape the app writes'
    end

    -- An equipment checklist.
    when kind = 'inspection' then case
      when (pg_catalog.jsonb_typeof(data -> 'employeeId') = 'string'
            and pg_catalog.jsonb_typeof(data -> 'equipmentId') = 'string'
            and data -> 'submittedAt' > bound.low and data -> 'submittedAt' < bound.high
            and pg_catalog.jsonb_typeof(data -> 'answers') = 'array') is not true then
        'is an equipment checklist with no person, unit, time signed or answers'
      when pg_catalog.jsonb_typeof(data -> 'answers') is distinct from 'array'
           or exists (
             select 1
             from pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(data -> 'answers') = 'array' then data -> 'answers' end) as a(answer)
             where (pg_catalog.jsonb_typeof(a.answer) = 'object'
                    and pg_catalog.jsonb_typeof(a.answer -> 'itemId') = 'string'
                    and (a.answer ->> 'answer') in ('ok', 'bo', 'na')
                    and (a.answer -> 'note' is null or pg_catalog.jsonb_typeof(a.answer -> 'note') = 'string')
                    and (a.answer -> 'hazard' is null or pg_catalog.jsonb_typeof(a.answer -> 'hazard') = 'boolean')) is not true) then
        'is an equipment checklist with an answer that is not the shape the app writes'
      when (data -> 'meter' > bound.low and data -> 'meter' < bound.high) is not true then
        'is an equipment checklist with no equipment hours'
      when (data -> 'startedAt' > bound.low and data -> 'startedAt' < bound.high) is not true then
        'is an equipment checklist with no time started'
      when ((data ->> 'result') in ('pass', 'defect', 'bad_order')) is not true then
        'is an equipment checklist with no result the app has'
      when (pg_catalog.jsonb_typeof(data -> 'templateId') = 'string'
            and (data -> 'templateVersion' is null
                 or (data -> 'templateVersion' > bound.low and data -> 'templateVersion' < bound.high))) is not true then
        'is an equipment checklist with no checklist it was made on'
      when ((data -> 'fuelGal' is null or (data -> 'fuelGal' > bound.low and data -> 'fuelGal' < bound.high))
            and (data -> 'comments' is null or pg_catalog.jsonb_typeof(data -> 'comments') = 'string')
            and (data -> 'mrfId' is null or pg_catalog.jsonb_typeof(data -> 'mrfId') = 'string')
            and (data -> 'decision' is null or (data ->> 'decision') in ('operate', 'parked'))) is not true then
        'is an equipment checklist whose fuel, comments, request or decision is not the shape the app writes'
    end

    -- An equipment use.
    when kind = 'opLog' then case
      when (pg_catalog.jsonb_typeof(data -> 'employeeId') = 'string'
            and pg_catalog.jsonb_typeof(data -> 'equipmentId') = 'string'
            and data -> 'startAt' > bound.low and data -> 'startAt' < bound.high) is not true then
        'is an equipment use with no person, unit or start time'
      when (data -> 'startMeter' > bound.low and data -> 'startMeter' < bound.high) is not true then
        'is an equipment use with no equipment hours at the start'
      when (pg_catalog.jsonb_typeof(data -> 'inspectionId') = 'string'
            and (data -> 'endAt' is null or (data -> 'endAt' > bound.low and data -> 'endAt' < bound.high))
            and (data -> 'endMeter' is null or (data -> 'endMeter' > bound.low and data -> 'endMeter' < bound.high))
            and (data -> 'fuelGal' is null or (data -> 'fuelGal' > bound.low and data -> 'fuelGal' < bound.high))
            and (data -> 'notes' is null or pg_catalog.jsonb_typeof(data -> 'notes') = 'string')
            and (data -> 'parkedSafely' is null or pg_catalog.jsonb_typeof(data -> 'parkedSafely') = 'boolean')) is not true then
        'is an equipment use whose checklist or end of use is not the shape the app writes'
    end

    -- A pre shift exam. A line of either page has a note, a danger mark, the
    -- date it was fixed and the request it was sent on, each when there.
    when kind = 'exam' then case
      when (pg_catalog.jsonb_typeof(data -> 'employeeId') = 'string'
            and data -> 'submittedAt' > bound.low and data -> 'submittedAt' < bound.high
            and pg_catalog.jsonb_typeof(data -> 'rows') = 'array'
            and pg_catalog.jsonb_typeof(data -> 'conditions') = 'array') is not true then
        'is a pre shift exam with no person, time signed or lines'
      -- Text with a character in it that String.prototype.trim does not take off.
      when (pg_catalog.jsonb_typeof(data -> 'shift') = 'string'
            and (data ->> 'shift') ~ '[^\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]') is not true then
        'is a pre shift exam with no shift'
      when pg_catalog.jsonb_typeof(data -> 'area') is distinct from 'string' then
        'is a pre shift exam with no area'
      when (data -> 'startedAt' > bound.low and data -> 'startedAt' < bound.high) is not true then
        'is a pre shift exam with no time started'
      when pg_catalog.jsonb_typeof(data -> 'rows') is distinct from 'array'
           or exists (
             select 1
             from pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(data -> 'rows') = 'array' then data -> 'rows' end) as w(line)
             where (pg_catalog.jsonb_typeof(w.line) = 'object'
                    and pg_catalog.jsonb_typeof(w.line -> 'id') = 'string'
                    and pg_catalog.jsonb_typeof(w.line -> 'label') = 'string'
                    and (w.line ->> 'guarding') in ('ok', 'bo', 'na')
                    and (w.line ->> 'electrical') in ('ok', 'bo', 'na')
                    and (w.line ->> 'access') in ('ok', 'bo', 'na')
                    and (w.line -> 'other' is null or pg_catalog.jsonb_typeof(w.line -> 'other') = 'boolean')
                    and (w.line -> 'note' is null or pg_catalog.jsonb_typeof(w.line -> 'note') = 'string')
                    and (w.line -> 'danger' is null or pg_catalog.jsonb_typeof(w.line -> 'danger') = 'boolean')
                    and (w.line -> 'fixed' is null
                         or (pg_catalog.jsonb_typeof(w.line -> 'fixed') = 'object'
                             and w.line -> 'fixed' -> 'at' > bound.low and w.line -> 'fixed' -> 'at' < bound.high
                             and pg_catalog.jsonb_typeof(w.line -> 'fixed' -> 'by') = 'string'
                             and (w.line -> 'fixed' -> 'note' is null or pg_catalog.jsonb_typeof(w.line -> 'fixed' -> 'note') = 'string')))
                    and (w.line -> 'mrfId' is null or pg_catalog.jsonb_typeof(w.line -> 'mrfId') = 'string')) is not true) then
        'is a pre shift exam with a line of the area sheet that is not the shape the app writes'
      when pg_catalog.jsonb_typeof(data -> 'conditions') is distinct from 'array'
           or exists (
             select 1
             from pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(data -> 'conditions') = 'array' then data -> 'conditions' end) as c(line)
             where (pg_catalog.jsonb_typeof(c.line) = 'object'
                    and pg_catalog.jsonb_typeof(c.line -> 'id') = 'string'
                    and (c.line ->> 'answer') in ('ok', 'bo', 'na')
                    and (c.line -> 'note' is null or pg_catalog.jsonb_typeof(c.line -> 'note') = 'string')
                    and (c.line -> 'danger' is null or pg_catalog.jsonb_typeof(c.line -> 'danger') = 'boolean')
                    and (c.line -> 'fixed' is null
                         or (pg_catalog.jsonb_typeof(c.line -> 'fixed') = 'object'
                             and c.line -> 'fixed' -> 'at' > bound.low and c.line -> 'fixed' -> 'at' < bound.high
                             and pg_catalog.jsonb_typeof(c.line -> 'fixed' -> 'by') = 'string'
                             and (c.line -> 'fixed' -> 'note' is null or pg_catalog.jsonb_typeof(c.line -> 'fixed' -> 'note') = 'string')))
                    and (c.line -> 'mrfId' is null or pg_catalog.jsonb_typeof(c.line -> 'mrfId') = 'string')) is not true) then
        'is a pre shift exam with a line of the conditions page that is not the shape the app writes'
      when (pg_catalog.jsonb_typeof(data -> 'sheetId') = 'string'
            and (data -> 'single' is null or pg_catalog.jsonb_typeof(data -> 'single') = 'boolean')) is not true then
        'is a pre shift exam whose area sheet is not the shape the app writes'
    end

    -- A maintenance request.
    when kind = 'mrf' then case
      when (data -> 'number' > bound.low and data -> 'number' < bound.high
            and data -> 'createdAt' > bound.low and data -> 'createdAt' < bound.high
            and pg_catalog.jsonb_typeof(data -> 'status') = 'string'
            and pg_catalog.jsonb_typeof(data -> 'requestedBy') = 'string') is not true then
        'is a maintenance request with no number, date, status or person'
      -- A whole number from 1 to 9,999,999 as JSON.parse reads it: the double
      -- nearest the number, as a cast of its text to float8 gives. Only a number
      -- from 0.5 to 10,000,000 can read as one, and those cast without fail.
      when (case when data -> 'number' >= '0.5'::jsonb and data -> 'number' <= '10000000'::jsonb then
                   pg_catalog.trunc((data ->> 'number')::float8) = (data ->> 'number')::float8
                   and (data ->> 'number')::float8 between 1 and 9999999
            end) is not true then
        'is a maintenance request whose number is not a whole number from 1 to 9,999,999'
      when ((data ->> 'status') in ('open', 'in_progress', 'completed')) is not true then
        'is a maintenance request with a status the app does not have'
      when ((data ->> 'priority') in ('safety', 'high', 'routine')) is not true then
        'is a maintenance request with a priority the app does not have'
      when pg_catalog.jsonb_typeof(data -> 'history') is distinct from 'array'
           or exists (
             select 1
             from pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(data -> 'history') = 'array' then data -> 'history' end) as h(event)
             where (pg_catalog.jsonb_typeof(h.event) = 'object'
                    and h.event -> 'at' > bound.low and h.event -> 'at' < bound.high
                    and pg_catalog.jsonb_typeof(h.event -> 'by') = 'string'
                    and (h.event ->> 'status') in ('open', 'in_progress', 'completed')
                    and (h.event -> 'note' is null or pg_catalog.jsonb_typeof(h.event -> 'note') = 'string')
                    and (h.event -> 'assignedTo' is null or pg_catalog.jsonb_typeof(h.event -> 'assignedTo') = 'string')) is not true) then
        'is a maintenance request whose history is not the shape the app writes'
      when pg_catalog.jsonb_typeof(data -> 'items') is distinct from 'array'
           or exists (
             select 1
             from pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(data -> 'items') = 'array' then data -> 'items' end) as i(item)
             where (pg_catalog.jsonb_typeof(i.item) = 'object'
                    and pg_catalog.jsonb_typeof(i.item -> 'label') = 'string'
                    and (i.item -> 'note' is null or pg_catalog.jsonb_typeof(i.item -> 'note') = 'string')
                    and (i.item -> 'cfr' is null or pg_catalog.jsonb_typeof(i.item -> 'cfr') = 'string')) is not true) then
        'is a maintenance request with a line it was sent for that is not the shape the app writes'
      when (pg_catalog.jsonb_typeof(data -> 'description') = 'string'
            and pg_catalog.jsonb_typeof(data -> 'taggedOut') = 'boolean'
            and (data -> 'location' is null or pg_catalog.jsonb_typeof(data -> 'location') = 'string')
            and (data -> 'meter' is null or (data -> 'meter' > bound.low and data -> 'meter' < bound.high))) is not true then
        'is a maintenance request whose problem, location, equipment hours or red tag is not the shape the app writes'
      when exists (
             select 1
             from (values ('equipmentId'), ('inspectionId'), ('examId'), ('findingKey'), ('assignedTo'), ('completedBy'), ('remarks')) as k(field)
             where (data -> k.field is null or pg_catalog.jsonb_typeof(data -> k.field) = 'string') is not true)
           or (data -> 'completedAt' is null or (data -> 'completedAt' > bound.low and data -> 'completedAt' < bound.high)) is not true
           or (data -> 'timeSpent' is null or (data -> 'timeSpent' > bound.low and data -> 'timeSpent' < bound.high)) is not true then
        'is a maintenance request whose unit, checklist, exam line, assignment or completion is not the shape the app writes'
    end
  end
  from (select ((pg_catalog.power(2::numeric, 970::numeric) - pg_catalog.power(2::numeric, 1024::numeric))::text)::jsonb,
               ((pg_catalog.power(2::numeric, 1024::numeric) - pg_catalog.power(2::numeric, 970::numeric))::text)::jsonb) as bound(low, high)
) end
-- ---- End of the shape of the seven kinds ----
$$;

revoke all on function public.record_problem(text, text, jsonb) from public, anon, authenticated, service_role;
