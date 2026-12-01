// What push_records takes of the seven kinds a person makes once phones receive them and put what they added
// on top of the company's version (migration 20261130000300; sections 5 and 6 of
// docs/superpowers/specs/2026-11-30-records-reach-phones-design.md):
//
//  * a record of the seven kinds in the shape the phones read it (record_problem), from anyone;
//  * a change made from a version someone else replaced, set aside as superseded, a supervisor's too, while
//    the caller's own change on top of their own, after an answer that was lost, is still taken; and one made from
//    a version before someone else's deletion answered deleted, a supervisor's too, while a record added again
//    with no base, or changed after the caller's own deletion, is still taken;
//  * a request pointer or a date fixed on someone else's exam or checklist, taken when a request on the
//    server backs it (request_backed_change), and nothing else;
//  * a crew member's raise of a unit's status, taken only when an open request or an open Bad Order checklist
//    on the unit backs it, otherwise answered open_request with the floor.
//
// A rule that asks who sent a record takes an account that was deleted for nobody, and refuses.
//
// Made-up people, units and areas; the companies are "Test Pit A" to "Test Pit F". The records are in the
// shapes the app writes (sampleRecord). The bad records are the phones' own
// (src/domain/__tests__/fixtures/records.json), and so are the changes put on top of the company's version
// (src/domain/__tests__/fixtures/onTop.json).

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { auto_explain } from '@electric-sql/pglite/contrib/auto_explain';
import { newMember, sampleRecord, secondSupervisor, startCompany, startDatabase } from './harness.mjs';

// The records fixture is read as text and handed to PostgreSQL as text: some of its numbers sit at the edge of
// what JSON.parse reads, and the server must see each as written.
const RECORDS_TEXT = readFileSync(new URL('../../src/domain/__tests__/fixtures/records.json', import.meta.url), 'utf8');
const ON_TOP = JSON.parse(readFileSync(new URL('../../src/domain/__tests__/fixtures/onTop.json', import.meta.url), 'utf8'));
const DELETED = 'deleted';
const T = 1795000000000; // a morning in November 2026
const HOUR = 3_600_000;

// The people the fixtures name, by the id their records carry. Ana Diaz and Riley J Quinn are supervisors.
const PEOPLE = [
  ['emp_ana', 'Ana', 'Diaz'],
  ['emp_riley', 'Riley J', 'Quinn'],
  ['emp_sam', 'Sam', 'Ortiz'],
  ['emp_bo', 'Bo', 'Lark'],
  ['emp_avery', 'Avery', 'Quill'],
  ['emp_lee', 'Lee', 'Park'],
];
const SUPERVISORS = new Set(['emp_ana', 'emp_riley']);

let db;
let a; // Test Pit A

before(async () => {
  db = await startDatabase();
  a = await crewOf(db, 'Test Pit A');
});
after(async () => {
  await db?.close();
});

// ---- Helpers ----------------------------------------------------------------------------------------

/** A record's version, as a phone makes it: 20 hex characters of a hash. */
const revOf = (record) => createHash('sha256').update(JSON.stringify(record)).digest('hex').slice(0, 20);

let made = 0;
const newId = (prefix) => `${prefix}_${(made += 1).toString(36)}`;

/** A change as changesToSend makes it: a null record is a deletion; base is the version the change was made from. */
function change(kind, id, record, base) {
  return { key: `${kind}:${id}`, kind, id, rev: record === null ? DELETED : revOf(record), ...(base ? { base } : null), record };
}

/** The accepted entry of a change. */
const ok = (c, extra = {}) => ({ key: c.key, rev: c.rev, ...extra });

/**
 * A company of the people the fixtures name: Ana Diaz starts it, Riley J Quinn is a second supervisor, and Sam
 * Ortiz, Bo Lark, Avery Quill and Lee Park are crew, each with an account of their own. `as` maps the id their
 * records carry (emp_ana, ...) to the account. Each has a person in the app that their roster row names, unless
 * `linked` is false.
 */
async function crewOf(database, name, { linked = true } = {}) {
  const company = await startCompany(database, {
    name,
    state: 'NV',
    supervisor: ['Ana', 'Diaz'],
    roster: PEOPLE.filter(([person]) => !SUPERVISORS.has(person)).map(([, first, last]) => ({ first, last })),
  });
  const as = { emp_ana: company.owner, emp_riley: await secondSupervisor(database, company, 'Riley J', 'Quinn') };
  for (const [person, first, last] of PEOPLE) if (!as[person]) as[person] = await newMember(database, company, first, last);
  if (!linked) return { ...company, as };
  // An assigned request is worked only from the sign-in of the person it is assigned to (migration
  // 20261130000400), so each roster row names its person.
  const people = PEOPLE.map(([person, firstName, lastName]) =>
    change('employee', person, { id: person, firstName, lastName, role: SUPERVISORS.has(person) ? 'supervisor' : 'employee', active: true }),
  );
  const sent = await database.as(company.owner).call('push_records', { company_id: company.id, changes: JSON.stringify(people) });
  assert.equal(sent.accepted.length, people.length, JSON.stringify(sent));
  for (const [person, first, last] of PEOPLE) {
    assert.equal(await database.as(company.owner).affected('update public.roster set employee_id = $2 where id = $1', [company.rows[`${first} ${last}`], person]), 1, person);
  }
  return { ...company, as };
}

function push(account, companyId, changes) {
  return db.as(account).call('push_records', { company_id: companyId, changes: JSON.stringify(changes) });
}

async function stored(companyId, kind, id) {
  const [row] = await db.adminRows('select * from public.records where company_id = $1 and kind = $2 and id = $3', [companyId, kind, id]);
  return row;
}

function versions(companyId, kind, id) {
  return db.adminRows('select * from public.record_history where company_id = $1 and kind = $2 and id = $3 order by version', [companyId, kind, id]);
}

async function snapshot(companyId) {
  return {
    records: await db.adminRows('select * from public.records where company_id = $1 order by kind, id', [companyId]),
    history: await db.adminRows('select * from public.record_history where company_id = $1 order by kind, id, version', [companyId]),
  };
}

/** Sends changes in one call and checks every one was taken. Returns what it was given. */
async function taken(account, companyId, changes) {
  const list = Array.isArray(changes) ? changes : [changes];
  const result = await push(account, companyId, list);
  assert.deepEqual(result.ignored, [], `set aside: ${JSON.stringify(result.ignored)}`);
  assert.equal(result.accepted.length, list.length);
  return changes;
}

/** Sends one change and checks it was set aside for `reason`, and that nothing was written. Returns its entry. */
async function setAside(account, companyId, c, reason, what = c.key) {
  const before = await snapshot(companyId);
  const result = await push(account, companyId, [c]);
  assert.deepEqual(result.accepted, [], `${what} was taken`);
  assert.equal(result.ignored.length, 1, what);
  const [entry] = result.ignored;
  assert.deepEqual({ key: entry.key, rev: entry.rev, reason: entry.reason }, { key: c.key, rev: c.rev, reason }, what);
  assert.deepEqual(await snapshot(companyId), before, `${what}: nothing is written`);
  return entry;
}

// ---- Records, in the shapes the app writes ------------------------------------------------------------

/** A unit of the fleet, in the shape the phones read (as office_changes.db.mjs writes one). */
const unitOf = (id, extra = {}) => ({ id, unit: 'T-14', category: 'haul_truck', make: 'Made-up', model: 'HX 40', status: 'ready', meter: 1200, meterUnit: 'hrs', ...extra });

/** A shift still open. */
const shiftOf = (id, employeeId, extra = {}) =>
  sampleRecord('shift', id, { employeeId, clockIn: { at: T }, clockOut: undefined, lunches: [], breaks: [], mealNote: undefined, edits: undefined, ...extra });

/** An equipment use not ended, under a checklist. */
const useOf = (id, employeeId, equipmentId, inspectionId) =>
  sampleRecord('opLog', id, { employeeId, equipmentId, inspectionId, startAt: T, startMeter: 1200, endAt: undefined, endMeter: undefined, fuelGal: undefined, notes: undefined, parkedSafely: undefined });

/**
 * An equipment checklist of a unit, as inspectionResult has it: 'pass', 'defect' (a Bad Order) or 'bad_order'
 * (a Bad Order marked a hazard, which takes the unit out of service). Sent on no request, and nothing decided.
 */
const checklistOf = (id, employeeId, equipmentId, result, extra = {}) =>
  sampleRecord('inspection', id, {
    employeeId,
    equipmentId,
    answers:
      result === 'pass'
        ? [{ itemId: 'line-1', answer: 'ok' }, { itemId: 'line-2', answer: 'ok' }]
        : [{ itemId: 'line-1', answer: 'ok' }, { itemId: 'line-2', answer: 'bo', note: 'Left headlight out.', hazard: result === 'bad_order' }],
    result,
    mrfId: undefined,
    decision: undefined,
    ...extra,
  });

/** A pre shift exam of Area A with four Bad Order lines and nothing fixed or sent on a request. */
const examOf = (id, employeeId) =>
  sampleRecord('exam', id, {
    employeeId,
    rows: [
      { id: 'row-1', label: 'Line one', guarding: 'ok', electrical: 'ok', access: 'ok' },
      { id: 'row-2', label: 'Line two', guarding: 'bo', electrical: 'ok', access: 'ok', note: 'Guard off the belt.' },
      { id: 'row-3', label: 'Line three', guarding: 'ok', electrical: 'bo', access: 'ok', note: 'Loose cable.', danger: true },
    ],
    conditions: [
      { id: 'cond-1', answer: 'ok' },
      { id: 'cond-2', answer: 'bo', note: 'Spill on the walkway.' },
      { id: 'cond-3', answer: 'bo', note: 'Handrail loose.' },
    ],
  });

/** The exam with the line a finding key names (`row:<id>` or `cond:<id>`) changed; a field given as undefined is taken off. */
function withLine(exam, key, patch) {
  const [page, id] = key.startsWith('row:') ? ['rows', key.slice(4)] : ['conditions', key.slice(5)];
  const copy = structuredClone(exam);
  const line = copy[page].find((l) => l.id === id);
  assert.ok(line, `the exam has ${key}`);
  for (const [field, value] of Object.entries(patch)) {
    if (value === undefined) delete line[field];
    else line[field] = value;
  }
  return copy;
}

/** A maintenance request as createMrf makes it, open and assigned to nobody, about what `on` names. */
const requestOf = (id, by, on = {}) =>
  sampleRecord('mrf', id, {
    requestedBy: by,
    createdAt: T,
    location: undefined,
    equipmentId: undefined,
    description: 'Guard off the belt.',
    priority: 'routine',
    items: [],
    meter: undefined,
    taggedOut: false,
    inspectionId: undefined,
    assignedTo: undefined,
    completedAt: undefined,
    timeSpent: undefined,
    completedBy: undefined,
    remarks: undefined,
    status: 'open',
    history: [{ at: T, by, status: 'open' }],
    ...on,
  });

/** The request assigned to someone by a supervisor. */
const assigned = (request, to, by = 'emp_ana') => ({ ...request, assignedTo: to, history: [...request.history, { at: T + HOUR, by, status: 'open', assignedTo: to }] });

/** The request completed, as completeMrf writes it. */
const completed = (request, by, remarks = 'Guard back on.', at = T + 5 * HOUR) => ({
  ...request,
  status: 'completed',
  completedAt: at,
  completedBy: by,
  timeSpent: 50,
  remarks,
  history: [...request.history, { at, by, status: 'completed', note: remarks }],
});

/** The date fixed that completing a request writes on the line it was sent on. */
const fixOf = (request) => ({ at: request.completedAt, by: request.completedBy, note: request.remarks });

/**
 * Sam's exam, and a request Bo sent on one of its lines with the line pointed at it, assigned to Lee. Returns
 * the latest change of the exam and of the request.
 */
async function examOnRequest(company, key, { point = true, assign = true } = {}) {
  const examId = newId('ex');
  let exam = await taken(company.as.emp_sam, company.id, change('exam', examId, examOf(examId, 'emp_sam')));
  const requestId = newId('mrf');
  let request = await taken(company.as.emp_bo, company.id, change('mrf', requestId, requestOf(requestId, 'emp_bo', { examId, findingKey: key })));
  if (point) exam = await taken(company.as.emp_bo, company.id, change('exam', examId, withLine(exam.record, key, { mrfId: requestId }), exam.rev));
  if (assign) request = await taken(company.as.emp_ana, company.id, change('mrf', requestId, assigned(request.record, 'emp_lee'), request.rev));
  return { exam, request };
}

// ---- The shape ------------------------------------------------------------------------------------------

describe('the shape of the seven kinds', () => {
  /** push_records as an account, with a change of each case of a fixture category, made in SQL from the fixture's text. */
  async function pushCases(account, category) {
    const [{ result }] = await db.as(account).rows(
      `select public.push_records(company_id => $1, changes => (
         select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                  'key', (e.value ->> 'kind') || ':' || (e.value ->> 'id'), 'kind', e.value -> 'kind', 'id', e.value -> 'id',
                  'rev', 'case-' || e.n, 'record', e.value -> 'data') order by e.n)
         from pg_catalog.jsonb_array_elements($2::text::jsonb -> $3::text) with ordinality as e(value, n))) as result`,
      [a.id, RECORDS_TEXT, category],
    );
    return result;
  }

  /** What record_problem says of each case of a fixture category, in order. */
  function problemsOf(category) {
    return db.adminRows(
      `select e.n::int as n, (e.value ->> 'kind') || ':' || (e.value ->> 'id') as key,
              public.record_problem(e.value ->> 'kind', e.value ->> 'id', e.value -> 'data') as problem
       from pg_catalog.jsonb_array_elements($1::text::jsonb -> $2::text) with ordinality as e(value, n)
       order by e.n`,
      [RECORDS_TEXT, category],
    );
  }

  it('sets aside a malformed record of the seven kinds from anyone, and writes nothing', async () => {
    // The bad cases, and the ones an older phone sent without a field the app always writes, which a phone reading
    // strictly passes over too.
    for (const category of ['bad', 'lenientOnly']) {
      const cases = await problemsOf(category);
      assert.ok(cases.length > 0 && cases.length <= 200, `${cases.length} ${category} cases fit one call`);
      for (const c of cases) assert.notEqual(c.problem, null, `${c.key} has a problem`);
      for (const account of [a.as.emp_ana, a.as.emp_sam]) {
        const before = await snapshot(a.id);
        assert.deepEqual(await pushCases(account, category), {
          accepted: [],
          ignored: cases.map((c) => ({ key: c.key, rev: `case-${c.n}`, reason: 'malformed', problem: `Change ${c.n} ${c.problem}.` })),
        });
        assert.deepEqual(await snapshot(a.id), before, `${category}: nothing is written`);
      }
    }
  });

  it('checks a record of the seven kinds changed on the server as well as a new one, and takes one in the shape', async () => {
    const id = newId('sh');
    const opened = await taken(a.as.emp_sam, a.id, change('shift', id, shiftOf(id, 'emp_sam')));
    const lunches = { lunches: [{ start: { at: T + 4 * HOUR } }], breaks: [] };
    for (const [account, record] of [
      [a.as.emp_sam, shiftOf(id, 'emp_sam', { lunches: null })],
      [a.as.emp_sam, shiftOf(id, 'emp_sam', { clockOut: { at: 'five' } })],
      [a.as.emp_ana, { ...shiftOf(id, 'emp_sam', lunches), id: 'sh_someone_else' }],
      [a.as.emp_ana, (({ employeeId, ...rest }) => rest)(shiftOf(id, 'emp_sam'))],
    ]) {
      const entry = await setAside(account, a.id, change('shift', id, record, opened.rev), 'malformed');
      assert.match(entry.problem, /^Change 1 (is a shift|holds a record whose id is not the change's)/);
    }
    // A deletion carries no record, and is not a shape to check.
    await taken(a.as.emp_ana, a.id, change('shift', id, null, opened.rev));
  });
});

// ---- Versions ---------------------------------------------------------------------------------------------

describe('a change made from an older version', () => {
  /** Of each of the seven kinds: who makes it, the record they send (v1), and a change of it each by Riley and by Ana. */
  function eachKind() {
    const unit = newId('eq');
    const closed = (by, at, reason) => (r) => ({ ...r, clockOut: { at }, edits: [{ at: at + 12 * HOUR, byEmployeeId: by, field: 'clockOut', to: at, reason }] });
    const fixedBy = (fix) => (r) => withLine(r, 'row:row-2', { fixed: fix });
    return [
      { kind: 'shift', maker: 'emp_sam', of: (id) => shiftOf(id, 'emp_sam'), riley: closed('emp_riley', T + 9 * HOUR, 'Forgot to clock out.'), ana: closed('emp_ana', T + 10 * HOUR, 'Stayed late.') },
      { kind: 'denied', maker: 'emp_sam', of: (id) => sampleRecord('denied', id, { employeeId: 'emp_sam' }), riley: (r) => ({ ...r, reason: 'weak_gps' }), ana: (r) => ({ ...r, reason: 'mocked' }) },
      { kind: 'leave', maker: 'emp_ana', of: (id) => sampleRecord('leave', id, { employeeId: 'emp_bo', enteredBy: 'emp_ana' }), riley: (r) => ({ ...r, hours: 400 }), ana: (r) => ({ ...r, note: 'Half day' }) },
      { kind: 'inspection', maker: 'emp_sam', of: (id) => checklistOf(id, 'emp_sam', unit, 'defect'), riley: (r) => ({ ...r, decision: 'parked' }), ana: (r) => ({ ...r, decision: 'operate' }) },
      { kind: 'opLog', maker: 'emp_sam', of: (id) => useOf(id, 'emp_sam', unit, 'in_x'), riley: (r) => ({ ...r, endAt: T + 5 * HOUR, endMeter: 1205 }), ana: (r) => ({ ...r, endAt: T + 6 * HOUR, endMeter: 1206 }) },
      { kind: 'exam', maker: 'emp_sam', of: (id) => examOf(id, 'emp_sam'), riley: fixedBy({ at: T + 3 * HOUR, by: 'emp_riley', note: 'Guard back on.' }), ana: fixedBy({ at: T + 4 * HOUR, by: 'emp_ana' }) },
      { kind: 'mrf', maker: 'emp_sam', of: (id) => requestOf(id, 'emp_sam'), riley: (r) => assigned(r, 'emp_lee', 'emp_riley'), ana: (r) => assigned(r, 'emp_bo') },
    ];
  }

  it("sets aside a supervisor's change made from an older version when someone else wrote the server's", async () => {
    // Of each kind, the record as its maker sent it (v1), a change Riley made to it (v2), and a change Ana made
    // from v1.
    for (const { kind, maker, of, riley, ana } of eachKind()) {
      const id = newId(kind);
      const first = of(id);
      const v1 = await taken(a.as[maker], a.id, change(kind, id, first));
      const v2 = await taken(a.as.emp_riley, a.id, change(kind, id, riley(first), v1.rev));
      await setAside(a.as.emp_ana, a.id, change(kind, id, ana(first), v1.rev), 'superseded', `${kind}: a change from v1`);
      // A deletion made from v1 too, and one made from no version at all.
      await setAside(a.as.emp_ana, a.id, change(kind, id, null, v1.rev), 'superseded', `${kind}: a deletion from v1`);
      await setAside(a.as.emp_ana, a.id, change(kind, id, null), 'superseded', `${kind}: a deletion from no version`);
      const row = await stored(a.id, kind, id);
      assert.deepEqual([row.rev, row.data, row.updated_by], [v2.rev, v2.record, a.as.emp_riley], kind);
      // Made from the server's version, it is taken.
      await taken(a.as.emp_ana, a.id, change(kind, id, ana(v2.record), v2.rev));
    }
  });

  it("sets aside a crew member's change to their own checklist or equipment use made from a version someone else replaced, and writes nothing", async () => {
    // Sam's own checklist and use (v1), what a supervisor adds to each (v2: a request pointer, a note), and Sam's
    // change made from v1, which would write over it. Each is a change a crew member may make to their own record.
    const unit = newId('eq');
    const cases = [
      { kind: 'inspection', of: (id) => checklistOf(id, 'emp_sam', unit, 'defect'), office: (r) => ({ ...r, mrfId: newId('mrf') }), own: (r) => ({ ...r, decision: 'parked' }) },
      { kind: 'opLog', of: (id) => useOf(id, 'emp_sam', unit, newId('in')), office: (r) => ({ ...r, notes: 'Mirror loose.' }), own: (r) => ({ ...r, endAt: T + 8 * HOUR, endMeter: 1208 }) },
    ];
    for (const { kind, of, office, own } of cases) {
      const id = newId(kind);
      const v1 = await taken(a.as.emp_sam, a.id, change(kind, id, of(id)));
      const v2 = await taken(a.as.emp_riley, a.id, change(kind, id, office(v1.record), v1.rev));
      await setAside(a.as.emp_sam, a.id, change(kind, id, own(v1.record), v1.rev), 'superseded', `${kind}: Sam's change from v1`);
      // Made from the server's version, it is taken.
      await taken(a.as.emp_sam, a.id, change(kind, id, own(v2.record), v2.rev));
    }
  });

  it("answers deleted to a supervisor's change made from a version before someone else deleted the record, and writes nothing", async () => {
    // Of each kind, the record as its maker sent it (v1), Riley's deletion of it, and a change Ana made from v1 before
    // the deletion reached her phone, which drops it (section 4: a record deleted).
    for (const { kind, maker, of, ana } of eachKind()) {
      const id = newId(kind);
      const first = of(id);
      const v1 = await taken(a.as[maker], a.id, change(kind, id, first));
      await taken(a.as.emp_riley, a.id, change(kind, id, null, v1.rev));
      await setAside(a.as.emp_ana, a.id, change(kind, id, ana(first), v1.rev), 'deleted', `${kind}: a change from v1`);
      const row = await stored(a.id, kind, id);
      assert.deepEqual([row.deleted, row.updated_by], [true, a.as.emp_riley], kind);
    }
  });

  it("still takes a supervisor's record added again with no base after someone else's deletion", async () => {
    // A phone that took the deletion has no copy of the record left, so adding it again carries no base.
    for (const { kind, maker, of, ana } of eachKind()) {
      const id = newId(kind);
      const first = of(id);
      const v1 = await taken(a.as[maker], a.id, change(kind, id, first));
      await taken(a.as.emp_riley, a.id, change(kind, id, null, v1.rev));
      const back = change(kind, id, ana(first));
      assert.deepEqual(await push(a.as.emp_ana, a.id, [back]), { accepted: [ok(back, { conflict: true })], ignored: [] }, kind);
      const row = await stored(a.id, kind, id);
      assert.deepEqual([row.deleted, row.data, row.updated_by], [false, back.record, a.as.emp_ana], kind);
    }
  });

  it("still takes a supervisor's change made from a version before their own deletion", async () => {
    for (const { kind, maker, of, ana } of eachKind()) {
      const id = newId(kind);
      const first = of(id);
      const v1 = await taken(a.as[maker], a.id, change(kind, id, first));
      await taken(a.as.emp_ana, a.id, change(kind, id, null, v1.rev));
      const again = change(kind, id, ana(first), v1.rev);
      assert.deepEqual(await push(a.as.emp_ana, a.id, [again]), { accepted: [ok(again, { conflict: true })], ignored: [] }, kind);
      const row = await stored(a.id, kind, id);
      assert.deepEqual([row.deleted, row.data, row.updated_by], [false, again.record, a.as.emp_ana], kind);
    }
  });

  it("still takes the caller's own change on top of their own after a lost answer", async () => {
    // Ana assigns Sam's request, and her phone never hears the answer; her next change is made from the version
    // before it, and the server's version is her own.
    const id = newId('mrf');
    const opened = await taken(a.as.emp_sam, a.id, change('mrf', id, requestOf(id, 'emp_sam')));
    const forLee = assigned(opened.record, 'emp_lee');
    await taken(a.as.emp_ana, a.id, change('mrf', id, forLee, opened.rev));
    const reworded = change('mrf', id, { ...forLee, description: 'Guard off the belt, east side.' }, opened.rev);
    assert.deepEqual(await push(a.as.emp_ana, a.id, [reworded]), { accepted: [ok(reworded, { conflict: true })], ignored: [] });
    assert.deepEqual((await stored(a.id, 'mrf', id)).data, reworded.record);

    // Sam's own shift: a lunch whose answer was lost, then a clock-out made from the version before it.
    const shift = newId('sh');
    const clockedIn = await taken(a.as.emp_sam, a.id, change('shift', shift, shiftOf(shift, 'emp_sam')));
    const lunch = shiftOf(shift, 'emp_sam', { lunches: [{ start: { at: T + 4 * HOUR }, end: { at: T + 4.5 * HOUR, auto: true } }] });
    await taken(a.as.emp_sam, a.id, change('shift', shift, lunch, clockedIn.rev));
    const out = change('shift', shift, { ...lunch, clockOut: { at: T + 9 * HOUR } }, clockedIn.rev);
    assert.deepEqual(await push(a.as.emp_sam, a.id, [out]), { accepted: [ok(out, { conflict: true })], ignored: [] });
    assert.deepEqual((await versions(a.id, 'shift', shift)).map((v) => [v.rev, v.base]), [
      [clockedIn.rev, null],
      [revOf(lunch), clockedIn.rev],
      [out.rev, clockedIn.rev],
    ]);
  });
});

// ---- Someone else's exam or checklist ------------------------------------------------------------------

describe("a request pointer or a date fixed on someone else's exam or checklist", () => {
  it("takes a date fixed on someone else's exam line that a request completed earlier in the call backs", async () => {
    const lee = a.as.emp_lee;

    // Lee completes the request on Sam's line, and records its date fixed, in one call: the completion first.
    const first = await examOnRequest(a, 'row:row-2');
    const done = change('mrf', first.request.id, completed(first.request.record, 'emp_lee'), first.request.rev);
    const fixed = change('exam', first.exam.id, withLine(first.exam.record, 'row:row-2', { fixed: fixOf(done.record) }), first.exam.rev);
    assert.deepEqual(await push(lee, a.id, [done, fixed]), { accepted: [ok(done), ok(fixed)], ignored: [] });
    const row = await stored(a.id, 'exam', first.exam.id);
    assert.deepEqual([row.data, row.created_by, row.updated_by], [fixed.record, a.as.emp_sam, lee]);

    // The other way round: the date fixed comes while the request is still open, and is set aside; sent again after
    // the completion, it is taken. A condition's line, this time.
    const second = await examOnRequest(a, 'cond:cond-2');
    const done2 = change('mrf', second.request.id, completed(second.request.record, 'emp_lee', 'Spill cleaned up.'), second.request.rev);
    const fixed2 = change('exam', second.exam.id, withLine(second.exam.record, 'cond:cond-2', { fixed: fixOf(done2.record) }), second.exam.rev);
    assert.deepEqual(await push(lee, a.id, [fixed2, done2]), { accepted: [ok(done2)], ignored: [{ key: fixed2.key, rev: fixed2.rev, reason: 'not_yours' }] });
    await taken(lee, a.id, fixed2);
    assert.deepEqual((await stored(a.id, 'exam', second.exam.id)).data, fixed2.record);

    // A completion made from an older version is set aside first, and the date fixed with it. Put on top of the
    // company's version and sent again, both are taken (the phone's round; plan Task 12a).
    const third = await examOnRequest(a, 'row:row-3');
    const started = await taken(a.as.emp_riley, a.id, change('mrf', third.request.id, { ...third.request.record, status: 'in_progress', history: [...third.request.record.history, { at: T + 2 * HOUR, by: 'emp_riley', status: 'in_progress', note: 'Parts ordered' }] }, third.request.rev));
    const stale = change('mrf', third.request.id, completed(third.request.record, 'emp_lee', 'Cable tied back.'), third.request.rev);
    const fixed3 = change('exam', third.exam.id, withLine(third.exam.record, 'row:row-3', { fixed: fixOf(stale.record) }), third.exam.rev);
    assert.deepEqual(await push(lee, a.id, [stale, fixed3]), {
      accepted: [],
      ignored: [
        { key: stale.key, rev: stale.rev, reason: 'superseded' },
        { key: fixed3.key, rev: fixed3.rev, reason: 'not_yours' },
      ],
    });
    const onTop = change('mrf', third.request.id, completed(started.record, 'emp_lee', 'Cable tied back.'), started.rev);
    assert.deepEqual(fixOf(onTop.record), fixOf(stale.record));
    assert.deepEqual(await push(lee, a.id, [onTop, fixed3]), { accepted: [ok(onTop), ok(fixed3)], ignored: [] });
    assert.deepEqual((await stored(a.id, 'exam', third.exam.id)).data, fixed3.record);
  });

  it('takes a line gaining its request and its date fixed in one change', async () => {
    // Lee sends a request on a line of Sam's exam; Ana assigns it to Lee, who completes it. Lee's phone sends the
    // exam once, with the line's request and its date fixed both on it.
    const examId = newId('ex');
    const exam = await taken(a.as.emp_sam, a.id, change('exam', examId, examOf(examId, 'emp_sam')));
    const requestId = newId('mrf');
    const sent = await taken(a.as.emp_lee, a.id, change('mrf', requestId, requestOf(requestId, 'emp_lee', { examId, findingKey: 'cond:cond-3', description: 'Handrail loose.' })));
    const forLee = await taken(a.as.emp_ana, a.id, change('mrf', requestId, assigned(sent.record, 'emp_lee'), sent.rev));
    const done = await taken(a.as.emp_lee, a.id, change('mrf', requestId, completed(forLee.record, 'emp_lee', 'Handrail bolted.'), forLee.rev));
    const both = change('exam', examId, withLine(exam.record, 'cond:cond-3', { mrfId: requestId, fixed: fixOf(done.record) }), exam.rev);
    await taken(a.as.emp_lee, a.id, both);
    assert.deepEqual((await stored(a.id, 'exam', examId)).data, both.record);

    // And one change gaining a request on one line and a date fixed on another, each backed.
    const other = await examOnRequest(a, 'row:row-2');
    const otherDone = await taken(a.as.emp_lee, a.id, change('mrf', other.request.id, completed(other.request.record, 'emp_lee'), other.request.rev));
    const forRow3 = newId('mrf');
    await taken(a.as.emp_bo, a.id, change('mrf', forRow3, requestOf(forRow3, 'emp_bo', { examId: other.exam.id, findingKey: 'row:row-3' })));
    const twoLines = withLine(withLine(other.exam.record, 'row:row-2', { fixed: fixOf(otherDone.record) }), 'row:row-3', { mrfId: forRow3 });
    await taken(a.as.emp_lee, a.id, change('exam', other.exam.id, twoLines, other.exam.rev));
  });

  it('refuses a date fixed that differs from the completion, or whose request is open, or names another line', async () => {
    const lee = a.as.emp_lee;
    const ana = a.as.emp_ana;
    // Sam's exam: row-2 on a request Lee completed; row-3 on a request still open, then started; cond-2 on a request
    // Ana completed that names another line, as Sam, who made the exam, pointed it.
    const { exam: pointed, request: r2 } = await examOnRequest(a, 'row:row-2');
    const examId = pointed.id;
    const done2 = await taken(lee, a.id, change('mrf', r2.id, completed(r2.record, 'emp_lee'), r2.rev));
    const r3 = newId('mrf');
    const sent3 = await taken(a.as.emp_bo, a.id, change('mrf', r3, requestOf(r3, 'emp_bo', { examId, findingKey: 'row:row-3' })));
    const elsewhere = newId('mrf');
    const sentElsewhere = await taken(a.as.emp_bo, a.id, change('mrf', elsewhere, requestOf(elsewhere, 'emp_bo', { examId, findingKey: 'row:row-2' })));
    const doneElsewhere = await taken(ana, a.id, change('mrf', elsewhere, completed(sentElsewhere.record, 'emp_ana', 'Spill cleaned up.'), sentElsewhere.rev));
    let exam = await taken(a.as.emp_sam, a.id, change('exam', examId, withLine(withLine(pointed.record, 'row:row-3', { mrfId: r3 }), 'cond:cond-2', { mrfId: elsewhere }), pointed.rev));

    const tries = (record) => change('exam', examId, record, exam.rev);
    const right = fixOf(done2.record);
    for (const [what, record] of [
      ['a date other than the completion', withLine(exam.record, 'row:row-2', { fixed: { ...right, at: right.at + 60_000 } })],
      ['someone other than who completed it', withLine(exam.record, 'row:row-2', { fixed: { ...right, by: 'emp_lee_2' } })],
      ['a note other than its remarks', withLine(exam.record, 'row:row-2', { fixed: { ...right, note: 'Fixed.' } })],
      ['no note', withLine(exam.record, 'row:row-2', { fixed: { at: right.at, by: right.by } })],
      ['a request still open', withLine(exam.record, 'row:row-3', { fixed: { at: T + 6 * HOUR, by: 'emp_lee', note: 'Cable tied back.' } })],
      ['a request that names another line', withLine(exam.record, 'cond:cond-2', { fixed: fixOf(doneElsewhere.record) })],
      ["another line's completion", withLine(exam.record, 'row:row-3', { fixed: right })],
    ]) {
      await setAside(lee, a.id, tries(record), 'not_yours', what);
    }

    // Started, and not completed: still open.
    const started3 = await taken(ana, a.id, change('mrf', r3, { ...assigned(sent3.record, 'emp_lee'), status: 'in_progress' }, sent3.rev));
    await setAside(lee, a.id, tries(withLine(exam.record, 'row:row-3', { fixed: { at: T + 6 * HOUR, by: 'emp_lee', note: 'Cable tied back.' } })), 'not_yours', 'a request in progress');
    // Completed, then put back in progress by a supervisor with what completing it wrote still on it: not completed.
    const undone = await taken(ana, a.id, change('mrf', r2.id, { ...done2.record, status: 'in_progress' }, done2.rev));
    await setAside(lee, a.id, tries(withLine(exam.record, 'row:row-2', { fixed: right })), 'not_yours', 'a completion taken back');
    await taken(ana, a.id, change('mrf', r2.id, done2.record, undone.rev));
    // A request on the line of the same name of another exam, and one deleted, back nothing either.
    const otherExam = newId('ex');
    await taken(a.as.emp_sam, a.id, change('exam', otherExam, examOf(otherExam, 'emp_sam')));
    const r4 = newId('mrf');
    const sent4 = await taken(a.as.emp_bo, a.id, change('mrf', r4, requestOf(r4, 'emp_bo', { examId: otherExam, findingKey: 'cond:cond-3' })));
    const done4 = await taken(ana, a.id, change('mrf', r4, completed(sent4.record, 'emp_ana', 'Handrail bolted.'), sent4.rev));
    await setAside(lee, a.id, tries(withLine(exam.record, 'cond:cond-3', { mrfId: r4, fixed: fixOf(done4.record) })), 'not_yours', 'a request of another exam');
    await setAside(lee, a.id, tries(withLine(exam.record, 'cond:cond-3', { mrfId: r4 })), 'not_yours', 'a pointer at a request of another exam');
    const done3 = await taken(lee, a.id, change('mrf', r3, completed(started3.record, 'emp_lee', 'Cable tied back.'), started3.rev));
    await taken(ana, a.id, change('mrf', r3, null, done3.rev));
    await setAside(lee, a.id, tries(withLine(exam.record, 'row:row-3', { fixed: fixOf(done3.record) })), 'not_yours', 'a request deleted');

    // The right date fixed is taken, and the first date stands: another, or none, is not.
    exam = await taken(lee, a.id, tries(withLine(exam.record, 'row:row-2', { fixed: right })));
    await setAside(lee, a.id, tries(withLine(exam.record, 'row:row-2', { fixed: fixOf(doneElsewhere.record) })), 'not_yours', 'a second date fixed');
    await setAside(lee, a.id, tries(withLine(exam.record, 'row:row-2', { fixed: undefined })), 'not_yours', 'a date fixed taken off');

    // A line its maker recorded fixed by hand before the request on it was completed keeps that date: the
    // completion's does not go in its place.
    const byHand = await examOnRequest(a, 'cond:cond-3');
    const fixedByHand = await taken(a.as.emp_sam, a.id, change('exam', byHand.exam.id, withLine(byHand.exam.record, 'cond:cond-3', { fixed: { at: T + 2 * HOUR, by: 'emp_sam', note: 'Handrail tightened.' } }), byHand.exam.rev));
    const doneLater = await taken(lee, a.id, change('mrf', byHand.request.id, completed(byHand.request.record, 'emp_lee', 'Handrail bolted.'), byHand.request.rev));
    await setAside(lee, a.id, change('exam', byHand.exam.id, withLine(fixedByHand.record, 'cond:cond-3', { fixed: fixOf(doneLater.record) }), fixedByHand.rev), 'not_yours', 'a completion in place of a date fixed by hand');
  });

  it("takes a request pointer on someone else's exam line or checklist when the request names it, only where there was none", async () => {
    const bo = a.as.emp_bo;
    // Sam's exam, with requests Bo sent on row-2 (twice) and row-3.
    const examId = newId('ex');
    const signed = await taken(a.as.emp_sam, a.id, change('exam', examId, examOf(examId, 'emp_sam')));
    const [r2, r2again, r3, gone, nowhere] = [newId('mrf'), newId('mrf'), newId('mrf'), newId('mrf'), newId('mrf')];
    await taken(bo, a.id, [
      change('mrf', r2, requestOf(r2, 'emp_bo', { examId, findingKey: 'row:row-2' })),
      change('mrf', r2again, requestOf(r2again, 'emp_bo', { examId, findingKey: 'row:row-2' })),
      change('mrf', r3, requestOf(r3, 'emp_bo', { examId, findingKey: 'row:row-3' })),
    ]);
    const goneSent = await taken(bo, a.id, change('mrf', gone, requestOf(gone, 'emp_bo', { examId, findingKey: 'row:row-3' })));
    await taken(a.as.emp_ana, a.id, change('mrf', gone, null, goneSent.rev));

    const exam = await taken(bo, a.id, change('exam', examId, withLine(signed.record, 'row:row-2', { mrfId: r2 }), signed.rev));
    const tries = (record) => change('exam', examId, record, exam.rev);
    for (const [what, record] of [
      ['another request in place of the one there', withLine(exam.record, 'row:row-2', { mrfId: r2again })],
      ['the request taken off', withLine(exam.record, 'row:row-2', { mrfId: undefined })],
      ['a request on another line', withLine(exam.record, 'row:row-3', { mrfId: r2 })],
      ['a request the server does not have', withLine(exam.record, 'row:row-3', { mrfId: nowhere })],
      ['a request deleted', withLine(exam.record, 'row:row-3', { mrfId: gone })],
      ['a request and a changed note', withLine(exam.record, 'row:row-3', { mrfId: r3, note: 'Loose cable, two places.' })],
      ['a request and a danger taken off', withLine(exam.record, 'row:row-3', { mrfId: r3, danger: undefined })],
      ['a request and another line changed', withLine(withLine(exam.record, 'row:row-3', { mrfId: r3 }), 'cond:cond-1', { answer: 'na' })],
    ]) {
      await setAside(a.as.emp_lee, a.id, tries(record), 'not_yours', what);
    }
    await taken(a.as.emp_lee, a.id, tries(withLine(exam.record, 'row:row-3', { mrfId: r3 })));

    // Avery's checklist with a Bad Order: Lee sends a request on it, and points it at the request.
    const unit = newId('eq');
    const card = newId('in');
    const checked = await taken(a.as.emp_avery, a.id, change('inspection', card, checklistOf(card, 'emp_avery', unit, 'bad_order')));
    const otherCard = newId('in');
    await taken(a.as.emp_sam, a.id, change('inspection', otherCard, checklistOf(otherCard, 'emp_sam', unit, 'defect')));
    const [forCard, forCardAgain, forOther, deleted] = [newId('mrf'), newId('mrf'), newId('mrf'), newId('mrf')];
    await taken(a.as.emp_lee, a.id, [
      change('mrf', forCard, requestOf(forCard, 'emp_lee', { inspectionId: card, equipmentId: unit, taggedOut: true, priority: 'safety' })),
      change('mrf', forCardAgain, requestOf(forCardAgain, 'emp_lee', { inspectionId: card, equipmentId: unit })),
      change('mrf', forOther, requestOf(forOther, 'emp_lee', { inspectionId: otherCard, equipmentId: unit })),
    ]);
    const deletedSent = await taken(a.as.emp_lee, a.id, change('mrf', deleted, requestOf(deleted, 'emp_lee', { inspectionId: card, equipmentId: unit })));
    await taken(a.as.emp_ana, a.id, change('mrf', deleted, null, deletedSent.rev));

    const triesCard = (record) => change('inspection', card, record, checked.rev);
    for (const [what, record] of [
      ['a request on another checklist', { ...checked.record, mrfId: forOther }],
      ['a request the server does not have', { ...checked.record, mrfId: nowhere }],
      ['a request deleted', { ...checked.record, mrfId: deleted }],
      ['a request and a decision', { ...checked.record, mrfId: forCard, decision: 'parked' }],
      ['a request and other comments', { ...checked.record, mrfId: forCard, comments: 'Headlight out.' }],
    ]) {
      await setAside(a.as.emp_lee, a.id, triesCard(record), 'not_yours', what);
    }
    const pointedCard = await taken(a.as.emp_lee, a.id, triesCard({ ...checked.record, mrfId: forCard }));
    assert.deepEqual((await stored(a.id, 'inspection', card)).data, pointedCard.record);
    for (const [what, record] of [
      ['another request in place of the one there', { ...checked.record, mrfId: forCardAgain }],
      ['the request taken off', checked.record],
    ]) {
      await setAside(a.as.emp_lee, a.id, change('inspection', card, record, pointedCard.rev), 'not_yours', what);
    }
  });

  it('takes a date fixed on a line with no pointer when a completed request that names the line backs it', async () => {
    // Bo sent a request on row-2 of Sam's exam from an older build, whose pointer on the line the server turned down:
    // the request names the line, and the line names no request. Ana assigns it to Lee, who completes it, and Lee's
    // phone writes the date fixed on the line.
    const examId = newId('ex');
    const exam = await taken(a.as.emp_sam, a.id, change('exam', examId, examOf(examId, 'emp_sam')));
    const forRow = newId('mrf');
    const sent = await taken(a.as.emp_bo, a.id, change('mrf', forRow, requestOf(forRow, 'emp_bo', { examId, findingKey: 'row:row-2' })));
    const forLee = await taken(a.as.emp_ana, a.id, change('mrf', forRow, assigned(sent.record, 'emp_lee'), sent.rev));
    const done = await taken(a.as.emp_lee, a.id, change('mrf', forRow, completed(forLee.record, 'emp_lee'), forLee.rev));
    const fixed = await taken(a.as.emp_lee, a.id, change('exam', examId, withLine(exam.record, 'row:row-2', { fixed: fixOf(done.record) }), exam.rev));
    const row = await stored(a.id, 'exam', examId);
    assert.deepEqual([row.data, row.updated_by], [fixed.record, a.as.emp_lee]);

    // A line that points at another request on it, still open: the completed one backs the date fixed, whichever
    // request the line points to. Sam, who made the exam, pointed cond-2 at Bo's; Avery sent the other.
    const [openOne, doneOne] = [newId('mrf'), newId('mrf')];
    await taken(a.as.emp_bo, a.id, change('mrf', openOne, requestOf(openOne, 'emp_bo', { examId, findingKey: 'cond:cond-2', description: 'Spill on the walkway.' })));
    const second = await taken(a.as.emp_avery, a.id, change('mrf', doneOne, requestOf(doneOne, 'emp_avery', { examId, findingKey: 'cond:cond-2', description: 'Spill on the walkway.' })));
    const pointed = await taken(a.as.emp_sam, a.id, change('exam', examId, withLine(fixed.record, 'cond:cond-2', { mrfId: openOne }), fixed.rev));
    const forLeeToo = await taken(a.as.emp_ana, a.id, change('mrf', doneOne, assigned(second.record, 'emp_lee'), second.rev));
    const doneToo = await taken(a.as.emp_lee, a.id, change('mrf', doneOne, completed(forLeeToo.record, 'emp_lee', 'Spill cleaned up.'), forLeeToo.rev));
    await taken(a.as.emp_lee, a.id, change('exam', examId, withLine(pointed.record, 'cond:cond-2', { fixed: fixOf(doneToo.record) }), pointed.rev));
    assert.deepEqual((await stored(a.id, 'exam', examId)).data.conditions.find((line) => line.id === 'cond-2'), {
      id: 'cond-2',
      answer: 'bo',
      note: 'Spill on the walkway.',
      mrfId: openOne,
      fixed: fixOf(doneToo.record),
    });
  });

  it('refuses a date fixed that no completed request naming the line matches', async () => {
    // Sam's exam with no pointers: row-2 named by a request still open, row-3 by one Lee completed.
    const examId = newId('ex');
    const exam = await taken(a.as.emp_sam, a.id, change('exam', examId, examOf(examId, 'emp_sam')));
    const [openOne, doneOne] = [newId('mrf'), newId('mrf')];
    await taken(a.as.emp_bo, a.id, change('mrf', openOne, requestOf(openOne, 'emp_bo', { examId, findingKey: 'row:row-2' })));
    const sent = await taken(a.as.emp_bo, a.id, change('mrf', doneOne, requestOf(doneOne, 'emp_bo', { examId, findingKey: 'row:row-3', description: 'Loose cable.' })));
    const forLee = await taken(a.as.emp_ana, a.id, change('mrf', doneOne, assigned(sent.record, 'emp_lee'), sent.rev));
    const done = await taken(a.as.emp_lee, a.id, change('mrf', doneOne, completed(forLee.record, 'emp_lee', 'Cable tied back.'), forLee.rev));
    const right = fixOf(done.record);
    const tries = (key, fix) => change('exam', examId, withLine(exam.record, key, { fixed: fix }), exam.rev);
    for (const [what, c] of [
      ['a date fixed while the only request naming the line is open', tries('row:row-2', { at: T + 6 * HOUR, by: 'emp_lee', note: 'Guard back on.' })],
      ['a date other than the completion', tries('row:row-3', { ...right, at: right.at + 60_000 })],
      ['someone other than who completed it', tries('row:row-3', { ...right, by: 'emp_bo' })],
      ['a note other than its remarks', tries('row:row-3', { ...right, note: 'Fixed.' })],
      ['no note', tries('row:row-3', { at: right.at, by: right.by })],
      ['a line no request names', tries('cond:cond-3', { at: T + 6 * HOUR, by: 'emp_lee', note: 'Handrail bolted.' })],
    ]) {
      await setAside(a.as.emp_lee, a.id, c, 'not_yours', what);
    }
    // The completion itself is taken.
    await taken(a.as.emp_lee, a.id, tries('row:row-3', right));
  });

  it('refuses a date fixed that matches a request naming another line', async () => {
    // Sam's exam with no pointers and another exam of his, and requests Lee completed: on row-3 of the first, on a
    // condition of the first named with row-3's id, and on cond-2 of the other.
    const examId = newId('ex');
    const exam = await taken(a.as.emp_sam, a.id, change('exam', examId, examOf(examId, 'emp_sam')));
    const otherExam = newId('ex');
    await taken(a.as.emp_sam, a.id, change('exam', otherExam, examOf(otherExam, 'emp_sam')));
    const completedOn = async (onExam, findingKey, remarks) => {
      const id = newId('mrf');
      const sent = await taken(a.as.emp_bo, a.id, change('mrf', id, requestOf(id, 'emp_bo', { examId: onExam, findingKey })));
      const forLee = await taken(a.as.emp_ana, a.id, change('mrf', id, assigned(sent.record, 'emp_lee'), sent.rev));
      return (await taken(a.as.emp_lee, a.id, change('mrf', id, completed(forLee.record, 'emp_lee', remarks), forLee.rev))).record;
    };
    const onRow3 = await completedOn(examId, 'row:row-3', 'Cable tied back.');
    const otherPage = await completedOn(examId, 'cond:row-3', 'Cable tied back again.');
    const elsewhere = await completedOn(otherExam, 'cond:cond-2', 'Spill cleaned up.');
    const tries = (key, fix) => change('exam', examId, withLine(exam.record, key, { fixed: fix }), exam.rev);
    for (const [what, c] of [
      ['another line of the exam', tries('row:row-2', fixOf(onRow3))],
      ['a line of the conditions page', tries('cond:cond-3', fixOf(onRow3))],
      ['the same id on the other page', tries('row:row-3', fixOf(otherPage))],
      ['the line of the same name on another exam', tries('cond:cond-2', fixOf(elsewhere))],
    ]) {
      await setAside(a.as.emp_lee, a.id, c, 'not_yours', what);
    }
  });
});

// ---- A unit's status raised -------------------------------------------------------------------------------

describe("a crew member's raise of a unit's status", () => {
  /** A unit listed by Ana, ready unless `status` says otherwise. */
  async function listed(status = 'ready') {
    const id = newId('eq');
    return taken(a.as.emp_ana, a.id, change('equipment', id, unitOf(id, { status })));
  }

  it("answers a crew member's raise with nothing open behind it open_request, with the floor", async () => {
    const lee = a.as.emp_lee;
    const unit = await listed();
    const u = unit.id;
    // A passing checklist of the unit, a Bad Order checklist of another unit and a deleted one of this unit back nothing.
    const [passed, elsewhere, gone] = [newId('in'), newId('in'), newId('in')];
    await taken(a.as.emp_bo, a.id, [change('inspection', passed, checklistOf(passed, 'emp_bo', u, 'pass')), change('inspection', elsewhere, checklistOf(elsewhere, 'emp_bo', newId('eq'), 'bad_order'))]);
    const goneSent = await taken(a.as.emp_bo, a.id, change('inspection', gone, checklistOf(gone, 'emp_bo', u, 'bad_order')));
    await taken(a.as.emp_ana, a.id, change('inspection', gone, null, goneSent.rev));
    // Nor does one marked a Bad Order with no Bad Order line on it, which the app never writes: badOrderOpen reads the
    // lines.
    const unlined = newId('in');
    await taken(a.as.emp_bo, a.id, change('inspection', unlined, checklistOf(unlined, 'emp_bo', u, 'pass', { result: 'bad_order' })));
    for (const status of ['defect', 'out_of_service']) {
      for (const record of [unitOf(u, { status }), unitOf(u, { status, meter: 1210 })]) {
        const entry = await setAside(lee, a.id, change('equipment', u, record, unit.rev), 'open_request', `raised to ${status}`);
        assert.equal(entry.floor, 'ready');
      }
    }

    // A request open on it without a red tag holds it at a defect, and backs that much: out of service is not backed.
    const request = newId('mrf');
    await taken(a.as.emp_bo, a.id, change('mrf', request, requestOf(request, 'emp_bo', { equipmentId: u })));
    const marked = await taken(lee, a.id, change('equipment', u, unitOf(u, { status: 'defect' }), unit.rev));
    // A checklist with a Bad Order that is not a hazard backs a defect, not out of service.
    const defect = newId('in');
    await taken(a.as.emp_bo, a.id, change('inspection', defect, checklistOf(defect, 'emp_bo', u, 'defect')));
    const entry = await setAside(lee, a.id, change('equipment', u, unitOf(u, { status: 'out_of_service' }), marked.rev), 'open_request', 'raised past the request');
    assert.equal(entry.floor, 'defect');

    // What does not raise it is taken as before: equipment hours, and the same status.
    const hours = await taken(lee, a.id, change('equipment', u, unitOf(u, { status: 'defect', meter: 1215 }), marked.rev));
    // A supervisor's raise needs nothing behind it.
    const raised = await taken(a.as.emp_riley, a.id, change('equipment', u, unitOf(u, { status: 'out_of_service', meter: 1215 }), hours.rev));
    assert.equal((await stored(a.id, 'equipment', u)).data.status, 'out_of_service');
    // And a member's hours on the unit at the status it has are not a raise: taken, with nothing behind them.
    await taken(lee, a.id, change('equipment', u, unitOf(u, { status: 'out_of_service', meter: 1220 }), raised.rev));
  });

  it('takes a crew raise that an open request or an open Bad Order checklist on the unit backs, even with another write to the unit in between', async () => {
    const lee = a.as.emp_lee;
    const bo = a.as.emp_bo;

    // An open request with a red tag backs out of service; one without, a defect.
    const tagged = await listed();
    const red = newId('mrf');
    await taken(bo, a.id, change('mrf', red, requestOf(red, 'emp_bo', { equipmentId: tagged.id, taggedOut: true, priority: 'safety' })));
    await taken(lee, a.id, change('equipment', tagged.id, unitOf(tagged.id, { status: 'out_of_service' }), tagged.rev));
    const marked = await listed();
    const plain = newId('mrf');
    await taken(bo, a.id, change('mrf', plain, requestOf(plain, 'emp_bo', { equipmentId: marked.id })));
    await taken(lee, a.id, change('equipment', marked.id, unitOf(marked.id, { status: 'defect' }), marked.rev));

    // Bo signs a checklist with a hazard on L-7, and his phone's round stops before it sends the unit. Lee's phone
    // then sends L-7's equipment hours from an end of use. Bo's raise, made from the version before Lee's, is
    // superseded; put on top of Lee's and sent again, it is taken: whatever wrote the unit since, the open
    // checklist backs it.
    const l7 = await listed();
    const card = newId('in');
    await taken(bo, a.id, change('inspection', card, checklistOf(card, 'emp_bo', l7.id, 'bad_order')));
    const hours = await taken(lee, a.id, change('equipment', l7.id, unitOf(l7.id, { meter: 1230 }), l7.rev));
    await setAside(bo, a.id, change('equipment', l7.id, unitOf(l7.id, { status: 'out_of_service' }), l7.rev), 'superseded');
    await taken(bo, a.id, change('equipment', l7.id, unitOf(l7.id, { status: 'out_of_service', meter: 1230 }), hours.rev));
    assert.equal((await stored(a.id, 'equipment', l7.id)).data.status, 'out_of_service');

    // A checklist with a Bad Order that is not a hazard backs a defect.
    const t9 = await listed();
    const defectCard = newId('in');
    await taken(bo, a.id, change('inspection', defectCard, checklistOf(defectCard, 'emp_bo', t9.id, 'defect')));
    await taken(lee, a.id, change('equipment', t9.id, unitOf(t9.id, { status: 'defect' }), t9.rev));

    // A checklist sent on a request still backs it while the request is open, in progress, completed with no date
    // completed, or no longer on the server (badOrderOpen).
    for (const [what, after] of [
      ['open', null],
      ['in progress', (r) => ({ ...assigned(r, 'emp_lee'), status: 'in_progress' })],
      ['completed with no date', (r) => ({ ...completed(r, 'emp_ana'), completedAt: undefined })],
      ['deleted', 'delete'],
    ]) {
      const unit = await listed();
      const onRequest = newId('in');
      const request = newId('mrf');
      // The request is about another unit, so that no floor of this one backs the raise.
      const sent = await taken(bo, a.id, change('mrf', request, requestOf(request, 'emp_bo', { inspectionId: onRequest, equipmentId: newId('eq') })));
      await taken(bo, a.id, change('inspection', onRequest, checklistOf(onRequest, 'emp_bo', unit.id, 'bad_order', { mrfId: request })));
      if (after === 'delete') await taken(a.as.emp_ana, a.id, change('mrf', request, null, sent.rev));
      else if (after) {
        const next = after(sent.record);
        if (next.completedAt === undefined) delete next.completedAt;
        await taken(a.as.emp_ana, a.id, change('mrf', request, next, sent.rev));
      }
      const result = await push(lee, a.id, [change('equipment', unit.id, unitOf(unit.id, { status: 'out_of_service' }), unit.rev)]);
      assert.deepEqual(result.ignored, [], what);
    }
  });

  it('refuses a crew raise backed only by a checklist whose request was completed', async () => {
    // Bo's checklist red-tagged T-14 and went on Bo's request. Lee completed the request and set the unit back to
    // ready, with the hours from his end of use. Bo's phone, an older build, still holds the request open and
    // raises T-14 again.
    const unit = await listed();
    const card = newId('in');
    const request = newId('mrf');
    const sent = await taken(a.as.emp_bo, a.id, change('mrf', request, requestOf(request, 'emp_bo', { inspectionId: card, equipmentId: unit.id, taggedOut: true, priority: 'safety' })));
    await taken(a.as.emp_bo, a.id, change('inspection', card, checklistOf(card, 'emp_bo', unit.id, 'bad_order', { mrfId: request })));
    const tagged = await taken(a.as.emp_bo, a.id, change('equipment', unit.id, unitOf(unit.id, { status: 'out_of_service' }), unit.rev));
    const forLee = await taken(a.as.emp_ana, a.id, change('mrf', request, assigned(sent.record, 'emp_lee'), sent.rev));
    const done = change('mrf', request, completed(forLee.record, 'emp_lee', 'Headlight replaced.'), forLee.rev);
    const ready = change('equipment', unit.id, unitOf(unit.id, { meter: 1210 }), tagged.rev);
    await taken(a.as.emp_lee, a.id, [done, ready]);

    for (const status of ['out_of_service', 'defect']) {
      const entry = await setAside(a.as.emp_bo, a.id, change('equipment', unit.id, unitOf(unit.id, { status, meter: 1210 }), ready.rev), 'open_request', status);
      assert.equal(entry.floor, 'ready');
    }
    // Bo's first raise sent again as it was, rev and base, is a resend after a lost answer: answered, and nothing
    // is written.
    const before = await snapshot(a.id);
    assert.deepEqual(await push(a.as.emp_bo, a.id, [tagged]), { accepted: [ok(tagged)], ignored: [] });
    assert.deepEqual(await snapshot(a.id), before);
    assert.equal((await stored(a.id, 'equipment', unit.id)).data.status, 'ready');
  });
});

// ---- The phones' own cases -----------------------------------------------------------------------------

describe("each change a phone puts on top of the company's version", () => {
  let b; // Test Pit B: the fixture's records, by the people they name

  before(async () => {
    b = await crewOf(db, 'Test Pit B');
  });

  const personOf = (record) => record.employeeId ?? record.requestedBy;

  /** Whether a member may send this request as a new one: open, assigned to nobody, as createMrf makes it. */
  const asCreated = (request) =>
    request.status === 'open' &&
    request.assignedTo == null &&
    ['completedAt', 'completedBy', 'timeSpent', 'remarks'].every((field) => request[field] == null) &&
    request.history.every((entry) => entry.status === 'open' && entry.assignedTo == null);

  /** A shift as its person's phone sent it, before a supervisor's corrections: each edit's field back at its `from`, the newest first. */
  function beforeCorrections(shift) {
    const { edits = [], ...first } = structuredClone(shift);
    for (const edit of [...edits].reverse()) {
      if (edit.field === 'clockIn') first.clockIn.at = edit.from;
      else if (edit.field === 'clockOut' && edit.from === undefined) delete first.clockOut;
      else if (edit.field === 'clockOut') first.clockOut.at = edit.from;
      else {
        const end = edit.field === 'lunchStart' ? 'start' : 'end';
        const lunch = first.lunches.find((l) => l[end]?.at === edit.to);
        assert.ok(lunch, `${shift.id}: the lunch ${edit.field} moved`);
        lunch[end].at = edit.from;
      }
    }
    return first;
  }

  /**
   * Puts a record on the server as the company came to hold it, and returns its change. What its person's phone
   * sent first comes from their own account: a shift before a supervisor's corrections, a request as createMrf
   * made it. Where the record differs from that, a supervisor writes it on top: the one whose correction a shift
   * carries, else Ana. Paid leave, and a supervisor's own record, come from a supervisor alone.
   */
  async function putOnServer(kind, record) {
    const person = personOf(record);
    if (kind === 'leave' || SUPERVISORS.has(person)) {
      const by = kind === 'leave' ? (SUPERVISORS.has(record.enteredBy) ? record.enteredBy : 'emp_ana') : person;
      return taken(b.as[by], b.id, change(kind, record.id, record));
    }
    let first = record;
    if (kind === 'shift') first = beforeCorrections(record);
    else if (kind === 'mrf' && !asCreated(record)) {
      const { assignedTo, completedAt, completedBy, timeSpent, remarks, ...open } = record;
      first = { ...open, status: 'open', history: record.history.slice(0, 1) };
    }
    const sent = await taken(b.as[person], b.id, change(kind, record.id, first));
    if (sent.rev === revOf(record)) return sent;
    const writer = kind === 'shift' ? record.edits.at(-1).byEmployeeId : 'emp_ana';
    assert.ok(SUPERVISORS.has(writer), `${record.id} is written over by a supervisor`);
    return taken(b.as[writer], b.id, change(kind, record.id, record, sent.rev));
  }

  it('takes every onTop fixture result, sent by the reader it names, on top of the version it was made from', async () => {
    assert.ok(ON_TOP.cases.length >= 34);
    for (const [n, c] of ON_TOP.cases.entries()) {
      const what = `#${n + 1} ${c.name}`;
      for (const w of c.with ?? []) await putOnServer(w.kind, w.record);
      const theirs = await putOnServer(c.kind, c.theirs);

      // The sender: the record's own person, a supervisor, or another crew member, as the case names it.
      const person = personOf(c.theirs);
      const sender = c.sender === 'maker' ? person : c.ctx.me;
      assert.equal(SUPERVISORS.has(sender), c.sender === 'supervisor', `${what}: the sender's role`);
      const { created_by: madeBy } = await stored(b.id, c.kind, c.theirs.id);
      if (c.sender === 'maker') assert.deepEqual([c.ctx.me, madeBy], [person, b.as[person]], `${what}: the maker's own`);
      if (c.sender === 'crew') assert.notEqual(madeBy, b.as[sender], `${what}: someone else's`);

      const before = await versions(b.id, c.kind, c.theirs.id);
      const mine = change(c.kind, c.theirs.id, c.result.record, theirs.rev);
      assert.deepEqual(await push(b.as[sender], b.id, [mine]), { accepted: [ok(mine)], ignored: [] }, what);
      const row = await stored(b.id, c.kind, c.theirs.id);
      assert.deepEqual(row.data, c.result.record, what);
      if (mine.rev === theirs.rev) assert.deepEqual(await versions(b.id, c.kind, c.theirs.id), before, `${what}: nothing is written`);
      else assert.equal(row.updated_by, b.as[sender], what);
    }
  });
});

// ---- An account that was deleted ---------------------------------------------------------------------------

describe('an account that was deleted', () => {
  it("is nobody: a member's change to a record it sent is refused as the rules say, and is not taken", async () => {
    const c = await crewOf(db, 'Test Pit C');
    const unit = newId('eq');
    const [exam, card, shift, punch, use, request] = [newId('ex'), newId('in'), newId('sh'), newId('dn'), newId('op'), newId('mrf')];
    const avery = c.as.emp_avery;
    const sent = {
      exam: await taken(avery, c.id, change('exam', exam, examOf(exam, 'emp_avery'))),
      inspection: await taken(avery, c.id, change('inspection', card, checklistOf(card, 'emp_avery', unit, 'defect'))),
      shift: await taken(avery, c.id, change('shift', shift, shiftOf(shift, 'emp_avery'))),
      denied: await taken(avery, c.id, change('denied', punch, sampleRecord('denied', punch, { employeeId: 'emp_avery', reason: 'outside' }))),
      opLog: await taken(avery, c.id, change('opLog', use, useOf(use, 'emp_avery', unit, card))),
    };
    // A request Bo sent on another line of Avery's exam.
    await taken(c.as.emp_bo, c.id, change('mrf', request, requestOf(request, 'emp_bo', { examId: exam, findingKey: 'row:row-2' })));

    await db.admin('delete from auth.users where id = $1', [avery]);
    for (const [kind, s] of Object.entries(sent)) {
      const row = await stored(c.id, kind, s.id);
      assert.deepEqual([row.created_by, row.updated_by, row.created_by_supervisor], [null, null, false], kind);
    }

    const lee = c.as.emp_lee;
    for (const [what, kind, record] of [
      ['a date fixed no request backs', 'exam', withLine(sent.exam.record, 'row:row-2', { fixed: { at: T + HOUR, by: 'emp_lee' } })],
      ['a request on another line', 'exam', withLine(sent.exam.record, 'row:row-3', { mrfId: request })],
      ['a decision', 'inspection', { ...sent.inspection.record, decision: 'parked' }],
      ['a request on no checklist of the server', 'inspection', { ...sent.inspection.record, mrfId: request }],
      ['a clock-out', 'shift', { ...sent.shift.record, clockOut: { at: T + 8 * HOUR } }],
      ['a reason softened', 'denied', { ...sent.denied.record, reason: 'weak_gps' }],
      ['a start moved', 'opLog', { ...sent.opLog.record, startAt: T - HOUR }],
    ]) {
      await setAside(lee, c.id, change(kind, sent[kind].id, record, sent[kind].rev), 'not_yours', what);
    }
    // Its last writer is nobody too: a change made from another version is superseded, a supervisor's included.
    for (const account of [lee, c.as.emp_ana]) {
      await setAside(account, c.id, change('shift', shift, { ...sent.shift.record, clockOut: { at: T + 8 * HOUR } }, 'abcdef0123456789abcd'), 'superseded');
    }
    // The pointer a request backs is still taken, whoever sent the exam.
    await taken(lee, c.id, change('exam', exam, withLine(sent.exam.record, 'row:row-2', { mrfId: request }), sent.exam.rev));
  });

  it('and a raise with no backing is still open_request with the floor', async () => {
    const d = await crewOf(db, 'Test Pit D');
    // Riley lists a unit; a checklist and a request Avery sent are on it. Then both their accounts are deleted.
    const u = newId('eq');
    const unit = await taken(d.as.emp_riley, d.id, change('equipment', u, unitOf(u)));
    const [passed, request] = [newId('in'), newId('mrf')];
    await taken(d.as.emp_avery, d.id, change('inspection', passed, checklistOf(passed, 'emp_avery', u, 'pass')));
    const sent = await taken(d.as.emp_avery, d.id, change('mrf', request, requestOf(request, 'emp_avery', { equipmentId: u })));
    await taken(d.as.emp_ana, d.id, change('mrf', request, completed(assigned(sent.record, 'emp_lee'), 'emp_ana'), sent.rev));
    for (const person of ['emp_riley', 'emp_avery']) await db.admin('delete from auth.users where id = $1', [d.as[person]]);
    const row = await stored(d.id, 'equipment', u);
    assert.deepEqual([row.created_by, row.updated_by], [null, null]);

    for (const status of ['defect', 'out_of_service']) {
      const entry = await setAside(d.as.emp_lee, d.id, change('equipment', u, unitOf(u, { status }), unit.rev), 'open_request', status);
      assert.equal(entry.floor, 'ready');
    }
    // A unit stored with no status the app has: any status but ready is a raise from it.
    await db.admin("update public.records set data = data - 'status' where company_id = $1 and kind = 'equipment' and id = $2", [d.id, u]);
    const entry = await setAside(d.as.emp_lee, d.id, change('equipment', u, unitOf(u, { status: 'defect' }), unit.rev), 'open_request', 'from no status');
    assert.equal(entry.floor, 'ready');
  });

  it("and a supervisor's change made from a version before a deletion by an account since deleted is answered deleted", async () => {
    // Bo's shift, deleted by Riley, whose account is then deleted: the deletion's writer is nobody, so it is never the
    // caller's own.
    const f = await crewOf(db, 'Test Pit F');
    const id = newId('sh');
    const v1 = await taken(f.as.emp_bo, f.id, change('shift', id, shiftOf(id, 'emp_bo')));
    await taken(f.as.emp_riley, f.id, change('shift', id, null, v1.rev));
    await db.admin('delete from auth.users where id = $1', [f.as.emp_riley]);
    const row = await stored(f.id, 'shift', id);
    assert.deepEqual([row.deleted, row.updated_by], [true, null]);
    const closedOut = { ...v1.record, clockOut: { at: T + 8 * HOUR } };
    await setAside(f.as.emp_ana, f.id, change('shift', id, closedOut, v1.rev), 'deleted');
    // Added again with no base, it is taken.
    const back = change('shift', id, closedOut);
    assert.deepEqual(await push(f.as.emp_ana, f.id, [back]), { accepted: [ok(back, { conflict: true })], ignored: [] });
  });
});

describe('request_backed_change', () => {
  it('answers true or false, never null, whatever it is given, and reads the requests without writing', async () => {
    // Sam's exam with a request Bo sent on a line of it, and Avery's checklist with one Lee sent on it. Asked as the
    // owner: no API role may call it.
    const examId = newId('ex');
    const exam = examOf(examId, 'emp_sam');
    await taken(a.as.emp_sam, a.id, change('exam', examId, exam));
    const forLine = newId('mrf');
    await taken(a.as.emp_bo, a.id, change('mrf', forLine, requestOf(forLine, 'emp_bo', { examId, findingKey: 'row:row-2' })));
    const card = newId('in');
    const checklist = checklistOf(card, 'emp_avery', newId('eq'), 'defect');
    await taken(a.as.emp_avery, a.id, change('inspection', card, checklist));
    const forCard = newId('mrf');
    await taken(a.as.emp_lee, a.id, change('mrf', forCard, requestOf(forCard, 'emp_lee', { inspectionId: card })));
    const pointed = withLine(exam, 'row:row-2', { mrfId: forLine });
    const pointedCard = { ...checklist, mrfId: forCard };
    // And a request Lee completed on cond-2, which no pointer names: its completion is a date fixed it backs.
    const onCond = newId('mrf');
    const sentOnCond = await taken(a.as.emp_bo, a.id, change('mrf', onCond, requestOf(onCond, 'emp_bo', { examId, findingKey: 'cond:cond-2' })));
    const forLee = await taken(a.as.emp_ana, a.id, change('mrf', onCond, assigned(sentOnCond.record, 'emp_lee'), sentOnCond.rev));
    const doneOnCond = await taken(a.as.emp_lee, a.id, change('mrf', onCond, completed(forLee.record, 'emp_lee', 'Spill cleaned up.'), forLee.rev));
    const fixedCond = withLine(exam, 'cond:cond-2', { fixed: fixOf(doneOnCond.record) });

    const ask = async (companyId, kind, id, was, nowIs) => {
      const json = (value) => (value === null ? null : JSON.stringify(value));
      const [{ backed }] = await db.adminRows('select public.request_backed_change($1, $2, $3, $4::jsonb, $5::jsonb) as backed', [companyId, kind, id, json(was), json(nowIs)]);
      return backed;
    };
    assert.equal(await ask(a.id, 'exam', examId, exam, pointed), true);
    assert.equal(await ask(a.id, 'exam', examId, exam, fixedCond), true);
    assert.equal(await ask(a.id, 'inspection', card, checklist, pointedCard), true);
    for (const [what, args] of [
      ['no company', [null, 'exam', examId, exam, pointed]],
      ['no company, for a date fixed', [null, 'exam', examId, exam, fixedCond]],
      ['no id, for a date fixed', [a.id, 'exam', null, exam, fixedCond]],
      ['a line with no id, for a date fixed', [a.id, 'exam', examId, withLine(exam, 'cond:cond-2', { id: undefined }), withLine(fixedCond, 'cond:cond-2', { id: undefined })]],
      ['a date fixed that is not an object', [a.id, 'exam', examId, exam, withLine(exam, 'cond:cond-2', { fixed: 'today' })]],
      ['a company that is not this one', ['00000000-0000-4000-8000-000000000000', 'exam', examId, exam, pointed]],
      ['no kind', [a.id, null, examId, exam, pointed]],
      ['a kind it does not judge', [a.id, 'shift', examId, exam, pointed]],
      ['no id', [a.id, 'exam', null, exam, pointed]],
      ['no id, of a checklist', [a.id, 'inspection', null, checklist, pointedCard]],
      ['no record as it was', [a.id, 'exam', examId, null, pointed]],
      ['no change', [a.id, 'exam', examId, exam, null]],
      ['a record that is not an object', [a.id, 'exam', examId, [exam], [pointed]]],
      ['nothing changed', [a.id, 'exam', examId, exam, exam]],
      ['a line with no id', [a.id, 'exam', examId, withLine(exam, 'row:row-2', { id: undefined }), withLine(pointed, 'row:row-2', { id: undefined })]],
      ['lines that were not a list', [a.id, 'exam', examId, { ...exam, rows: 'none' }, pointed]],
      ['a checklist that had a request', [a.id, 'inspection', card, { ...checklist, mrfId: forCard }, { ...checklist, mrfId: forLine }]],
    ]) {
      assert.equal(await ask(...args), false, what);
    }
    const [{ volatility }] = await db.adminRows("select provolatile as volatility from pg_proc where oid = 'public.request_backed_change(uuid, text, text, jsonb, jsonb)'::regprocedure");
    assert.equal(volatility, 's', 'stable: it reads the requests and writes nothing');
  });
});

// ---- The plan -----------------------------------------------------------------------------------------

describe('the plan', () => {
  let pdb; // a database of its own, so that push_records' plans start as the first calls make them

  before(async () => {
    pdb = await startDatabase({ extensions: { auto_explain } });
  });
  after(async () => {
    await pdb?.close();
  });

  /**
   * The plans of the statements a push_records call runs, as auto_explain logs them, the call made as the account
   * through the API's role (as read_company_records.db.mjs reads its own). Returns the call's answer too.
   */
  async function plansOf(account, companyId, changes, { bitmap = false } = {}) {
    const pg = pdb.pg;
    const messages = [];
    await pg.exec(`load 'auto_explain';
      set auto_explain.log_min_duration = 0;
      set auto_explain.log_nested_statements = on;
      set auto_explain.log_level = notice;
      set auto_explain.log_format = json;`);
    // Every lookup a bitmap scan: index scans off, and a plan made for this call, since a plan kept from earlier calls
    // would not see the settings.
    if (bitmap) await pg.exec('set plan_cache_mode = force_custom_plan; set enable_indexscan = off; set enable_indexonlyscan = off; set enable_seqscan = off;');
    let answer;
    try {
      await pg.query("select set_config('request.jwt.claim.sub', $1, false)", [account]);
      await pg.exec('set role authenticated');
      try {
        const { rows } = await pg.query('select public.push_records(company_id => $1, changes => $2) as result', [companyId, JSON.stringify(changes)], {
          onNotice: (notice) => messages.push(notice.message),
        });
        answer = rows[0].result;
      } finally {
        await pg.exec('reset role');
        await pg.query("select set_config('request.jwt.claim.sub', '', false)");
      }
    } finally {
      await pg.exec('set auto_explain.log_min_duration = -1; reset plan_cache_mode; reset enable_indexscan; reset enable_indexonlyscan; reset enable_seqscan;');
    }
    return { answer, plans: messages.map((message) => JSON.parse(message.slice(message.indexOf('{')))) };
  }

  /** Every node of a plan. */
  function nodesOf(plan, list = []) {
    list.push(plan);
    for (const child of plan.Plans ?? []) nodesOf(child, list);
    return list;
  }

  /**
   * Each statement a call runs, with its text and every lookup through an index of records, a bitmap one included: a
   * Bitmap Index Scan names its index on a node of its own, under the Bitmap Heap Scan that names the table. None
   * reads records but through an index.
   */
  function statementsOf(plans, what) {
    return plans.map((plan) => {
      const nodes = nodesOf(plan.Plan);
      for (const node of nodes.filter((n) => n['Relation Name'] === 'records')) {
        assert.ok(['Index Scan', 'Index Only Scan', 'Bitmap Heap Scan', 'ModifyTable'].includes(node['Node Type']), `${what}: ${node['Node Type']} on records in ${plan['Query Text']}`);
      }
      return { text: plan['Query Text'], lookups: nodes.filter((node) => node['Index Name']?.startsWith('records_')) };
    });
  }

  /** A lookup of one record by its whole key. */
  function byKey(node, what) {
    assert.equal(node['Index Name'], 'records_pkey', what);
    assert.match(node['Index Cond'], /company_id = .*kind = .*id = /, what);
  }

  /**
   * The caller's own roster row, which push_records reads once for its person: looked up by the company and the
   * account, through the index that keeps one row for an account, as read_company_records.db.mjs holds the same
   * lookup in the read. The index that keeps one row for a person (roster_one_row_per_person) is no way to it.
   */
  function ownRow(plans, what) {
    const own = plans.filter((plan) => /from public\.roster ro\b/.test(plan['Query Text']));
    assert.equal(own.length, 1, `${what}: the roster row is read once`);
    const row = nodesOf(own[0].Plan).filter((node) => node['Relation Name'] === 'roster');
    assert.deepEqual(row.map((node) => [node['Node Type'], node['Index Name']]), [['Index Scan', 'roster_one_row_per_account']], what);
    assert.match(row[0]['Index Cond'], /company_id = .*user_id = /, what);
  }

  it('looks a checklist up by its key, the checklists that back a raise through records_inspection_unit, and the requests that back a date fixed through records_mrf_exam', async () => {
    // Nobody here works a request, so no roster row needs its person, and nothing is sent to link one.
    const e = await crewOf(pdb, 'Test Pit E', { linked: false });
    // Seven times each, so that the plan PostgreSQL keeps for each statement of push_records, made for the values
    // or for any, is the one looked at as well as the first. Nothing calls push_records in this database before.
    const calls = 7;
    // Units 1 to 7, listed ready by Ana, each with an open checklist with a hazard on it that Bo signed, and a
    // checklist of Avery's with a request Lee sent on it, about another unit; and an exam of Sam's with a request Lee
    // sent on one of its lines, and one Bo sent on another that Lee completed, which no pointer names.
    const mine = [];
    for (let k = 1; k <= calls + 1; k += 1) {
      mine.push(['equipment', `eq_${k}`, unitOf(`eq_${k}`), 'emp_ana']);
      mine.push(['inspection', `in_open_${k}`, checklistOf(`in_open_${k}`, 'emp_bo', `eq_${k}`, 'bad_order'), 'emp_bo']);
      mine.push(['inspection', `in_avery_${k}`, checklistOf(`in_avery_${k}`, 'emp_avery', `eq_${k}`, 'defect'), 'emp_avery']);
      mine.push(['mrf', `mrf_lee_${k}`, requestOf(`mrf_lee_${k}`, 'emp_lee', { inspectionId: `in_avery_${k}`, equipmentId: `eq_x${k}` }), 'emp_lee']);
      mine.push(['exam', `ex_sam_${k}`, examOf(`ex_sam_${k}`, 'emp_sam'), 'emp_sam']);
      mine.push(['mrf', `mrf_ex_${k}`, requestOf(`mrf_ex_${k}`, 'emp_lee', { examId: `ex_sam_${k}`, findingKey: 'row:row-2' }), 'emp_lee']);
      const onCond = requestOf(`mrf_done_${k}`, 'emp_bo', { examId: `ex_sam_${k}`, findingKey: 'cond:cond-2', description: 'Spill on the walkway.' });
      mine.push(['mrf', `mrf_done_${k}`, completed(assigned(onCond, 'emp_lee'), 'emp_lee', 'Spill cleaned up.'), 'emp_bo']);
    }
    // And a made-up year of a fleet of 40 units: a checklist of each unit each working day by Bo, one in twenty with a
    // Bad Order sent on a request completed the next day; and a request sent on an exam of each day, completed. All of
    // it written straight into the table.
    await pdb.admin(
      `insert into public.records (company_id, kind, id, rev, data, seq, created_by, created_by_supervisor, updated_by)
       select $1, y.kind, y.id, y.rev, y.data, y.n, y.account, y.account = $2, y.account
       from (
         select y.*, row_number() over (order by y.place, y.id) as n
         from (
           select 1 as place, m.value ->> 0 as kind, m.value ->> 1 as id, m.value ->> 2 as rev, m.value -> 3 as data, (m.value ->> 4)::uuid as account
           from pg_catalog.jsonb_array_elements($4::jsonb) as m(value)
           union all
           select 2, 'inspection', 'in_' || u || '_' || d, 'v' || u || '_' || d,
                  jsonb_build_object('id', 'in_' || u || '_' || d, 'employeeId', 'emp_bo', 'equipmentId', 'eq_' || u, 'submittedAt', 1760000000000::bigint + d * 86400000::bigint,
                    'answers', jsonb_build_array(jsonb_build_object('itemId', 'line-1', 'answer', case when (u + d) % 20 = 0 then 'bo' else 'ok' end)),
                    'result', case when (u + d) % 20 = 0 then 'defect' else 'pass' end)
                  || case when (u + d) % 20 = 0 then jsonb_build_object('mrfId', 'mrf_' || u || '_' || d) else '{}' end,
                  $3::uuid
           from generate_series(1, 40) u, generate_series(1, 250) d
           union all
           select 2, 'mrf', 'mrf_' || u || '_' || d, 'v' || u || '_' || d,
                  jsonb_build_object('id', 'mrf_' || u || '_' || d, 'equipmentId', 'eq_' || u, 'inspectionId', 'in_' || u || '_' || d, 'status', 'completed',
                    'completedAt', 1760000000000::bigint + (d + 1) * 86400000::bigint),
                  $3::uuid
           from generate_series(1, 40) u, generate_series(1, 250) d
           where (u + d) % 20 = 0
           union all
           select 2, 'mrf', 'mrf_y_' || d, 'v_y_' || d,
                  jsonb_build_object('id', 'mrf_y_' || d, 'examId', 'ex_y_' || d, 'findingKey', 'row:row-2', 'status', 'completed',
                    'completedAt', 1760000000000::bigint + d * 86400000::bigint),
                  $3::uuid
           from generate_series(1, 250) d
         ) y
       ) y`,
      [e.id, e.as.emp_ana, e.as.emp_bo, JSON.stringify(mine.map(([kind, id, data, by]) => [kind, id, revOf(data), data, e.as[by]]))],
    );
    const [{ rows }] = await pdb.adminRows('select count(*)::int as rows from public.records where company_id = $1', [e.id]);
    assert.ok(rows > 10000, `${rows} records`);
    await pdb.admin('insert into public.record_counters (company_id, seq) values ($1, $2)', [e.id, rows]);
    await pdb.admin('analyze public.records');

    for (let k = 1; k <= calls; k += 1) {
      // Lee points Avery's checklist at the request sent on it, and a line of Sam's exam at the one sent on that line:
      // the record is held through its key, and so is the request request_backed_change reads.
      for (const [kind, id, pointed] of [
        ['inspection', `in_avery_${k}`, (record) => ({ ...record, mrfId: `mrf_lee_${k}` })],
        ['exam', `ex_sam_${k}`, (record) => withLine(record, 'row:row-2', { mrfId: `mrf_ex_${k}` })],
      ]) {
        const what = `the ${kind} pointer, call ${k}`;
        const [was] = await pdb.adminRows('select rev, data from public.records where company_id = $1 and kind = $2 and id = $3', [e.id, kind, id]);
        const pointer = change(kind, id, pointed(was.data), was.rev);
        const call = await plansOf(e.as.emp_lee, e.id, [pointer]);
        assert.deepEqual(call.answer, { accepted: [ok(pointer)], ignored: [] }, what);
        ownRow(call.plans, what);
        const statements = statementsOf(call.plans, what);
        for (const { text, lookups } of statements) for (const node of lookups) byKey(node, `${what}, in ${text}`);
        const held = statements.filter(({ text, lookups }) => /for update/i.test(text) && lookups.length > 0);
        assert.equal(held.length, 1, `${what}: the record is looked up once to be held`);
        assert.equal(held[0].lookups.length, 1, what);
        const asked = statements.filter(({ text }) => /request_backed_change\.company_id/.test(text));
        assert.deepEqual(asked.map(({ lookups }) => lookups.length), [1], `${what}: the request is looked up once`);
      }

      // Lee records the date fixed on cond-2 of Sam's exam, which no pointer names, from the request on it Lee completed:
      // the requests sent on the exam are found through records_mrf_exam, by the exam, and everything else by its key.
      {
        const what = `the date fixed, call ${k}`;
        const [was] = await pdb.adminRows("select rev, data from public.records where company_id = $1 and kind = 'exam' and id = $2", [e.id, `ex_sam_${k}`]);
        const [done] = await pdb.adminRows("select data from public.records where company_id = $1 and kind = 'mrf' and id = $2", [e.id, `mrf_done_${k}`]);
        const fix = change('exam', `ex_sam_${k}`, withLine(was.data, 'cond:cond-2', { fixed: fixOf(done.data) }), was.rev);
        const call = await plansOf(e.as.emp_lee, e.id, [fix]);
        assert.deepEqual(call.answer, { accepted: [ok(fix)], ignored: [] }, what);
        ownRow(call.plans, what);
        const statements = statementsOf(call.plans, what);
        const backing = statements.filter(({ lookups }) => lookups.some((node) => node['Index Name'] === 'records_mrf_exam'));
        assert.equal(backing.length, 1, `${what}: ${JSON.stringify(call.plans.map((p) => p['Query Text']))}`);
        assert.match(backing[0].text, /m\.data \? 'examId'/, what);
        assert.equal(backing[0].lookups.length, 1, what);
        assert.match(backing[0].lookups[0]['Index Cond'], /company_id = .*\(data ->> 'examId'::text\) = /, what);
        for (const { text, lookups } of statements) if (text !== backing[0].text) for (const node of lookups) byKey(node, `${what}, in ${text}`);
      }

      // Lee raises the unit its open checklist backs: the unit's checklists are found through records_inspection_unit,
      // by the unit, and the request each was sent on by its key. (The unit's own lookup and write are push_records'
      // as 20261120000100 made them, and are not this test's.)
      const what = `the raise, call ${k}`;
      const u = `eq_${k}`;
      const [{ rev }] = await pdb.adminRows("select rev from public.records where company_id = $1 and kind = 'equipment' and id = $2", [e.id, u]);
      const raise = change('equipment', u, unitOf(u, { status: 'out_of_service' }), rev);
      const raised = await plansOf(e.as.emp_lee, e.id, [raise]);
      assert.deepEqual(raised.answer, { accepted: [ok(raise)], ignored: [] }, what);
      ownRow(raised.plans, what);
      const backing = statementsOf(raised.plans, what).filter(({ lookups }) => lookups.some((node) => node['Index Name'] === 'records_inspection_unit'));
      assert.equal(backing.length, 1, `${what}: ${JSON.stringify(raised.plans.map((p) => p['Query Text']))}`);
      const [check] = backing;
      assert.match(check.text, /i\.data \? 'equipmentId'/, what);
      for (const node of check.lookups) {
        if (node['Index Name'] === 'records_inspection_unit') assert.match(node['Index Cond'], /company_id = .*\(data ->> 'equipmentId'::text\) = /, what);
        else byKey(node, `${what}: the request a checklist was sent on`);
      }
      assert.equal(check.lookups.filter((node) => node['Index Name'] === 'records_inspection_unit').length, 1, what);
    }

    // And one more round with every lookup a bitmap scan, whose index is named on a node of its own, not the table's:
    // each lookup is still seen, through the same index.
    const k = calls + 1;
    {
      const what = 'the checklist pointer, as bitmap scans';
      const [was] = await pdb.adminRows("select rev, data from public.records where company_id = $1 and kind = 'inspection' and id = $2", [e.id, `in_avery_${k}`]);
      const pointer = change('inspection', `in_avery_${k}`, { ...was.data, mrfId: `mrf_lee_${k}` }, was.rev);
      const call = await plansOf(e.as.emp_lee, e.id, [pointer], { bitmap: true });
      assert.deepEqual(call.answer, { accepted: [ok(pointer)], ignored: [] }, what);
      const statements = statementsOf(call.plans, what);
      const lookups = statements.flatMap((statement) => statement.lookups);
      assert.ok(lookups.length >= 2, `${what}: ${lookups.length} lookups seen`);
      for (const node of lookups) assert.equal(node['Node Type'], 'Bitmap Index Scan', what);
      for (const { text, lookups: found } of statements) for (const node of found) byKey(node, `${what}, in ${text}`);
      assert.equal(statements.filter(({ text, lookups: found }) => /for update/i.test(text) && found.length > 0).length, 1, `${what}: the record is held through its key`);
      assert.deepEqual(statements.filter(({ text }) => /request_backed_change\.company_id/.test(text)).map((statement) => statement.lookups.length), [1], `${what}: the request is looked up by its key`);
    }
    {
      const what = 'the raise, as bitmap scans';
      const u = `eq_${k}`;
      const [{ rev }] = await pdb.adminRows("select rev from public.records where company_id = $1 and kind = 'equipment' and id = $2", [e.id, u]);
      const raise = change('equipment', u, unitOf(u, { status: 'out_of_service' }), rev);
      const call = await plansOf(e.as.emp_lee, e.id, [raise], { bitmap: true });
      assert.deepEqual(call.answer, { accepted: [ok(raise)], ignored: [] }, what);
      const backing = statementsOf(call.plans, what).filter(({ lookups }) => lookups.some((node) => node['Index Name'] === 'records_inspection_unit'));
      assert.equal(backing.length, 1, `${what}: ${JSON.stringify(call.plans.map((p) => p['Query Text']))}`);
      for (const node of backing[0].lookups) {
        assert.equal(node['Node Type'], 'Bitmap Index Scan', what);
        if (node['Index Name'] !== 'records_inspection_unit') byKey(node, `${what}: the request a checklist was sent on`);
      }
    }
  });
});
