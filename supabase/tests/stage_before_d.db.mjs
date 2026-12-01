// What runs live on its own before stage D (docs/superpowers/specs/2026-11-30-records-reach-phones-design.md,
// section 11): read_company_records as 20261130000200 makes it, and push_records as 20261130000300 makes it, with
// no migration after them. 20261130000400 makes both again, and every other file here applies every migration, so
// none of them runs these two definitions. This one does, on a database migrated through 20261130000300
// (startDatabase's `through`), and holds them to what they must do on their own:
//
//  * a crew read leaves payroll IDs out, and its version of a person tells nothing of what the person holds;
//  * a crew read gives the shifts and turned-down punches the reader's own account sent, nobody else's, and no paid
//    leave, their own included;
//  * push_records answers superseded to a change made from a version someone else has replaced since, and writes
//    nothing: a member's to their own checklist, equipment use, shift and exam, and a supervisor's onto someone
//    else's write;
//  * a date fixed on someone else's exam is not_yours until a completed request that names the line backs it.
//
// Made-up people and units; the company is "Test Pit A". The records are in the shapes the app writes
// (sampleRecord).

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { newMember, sampleRecord, secondSupervisor, startCompany, startDatabase } from './harness.mjs';

// The last migration before stage D.
const THROUGH = '20261130000300';
const DELETED = 'deleted';
const T = 1795000000000; // a morning in November 2026
const HOUR = 3_600_000;
const DAY = 86_400_000;
const CREW_WINDOW = Date.now() - 7 * DAY;

let db;
let a; // Test Pit A
let as; // each person's account, by the id their records carry

before(async () => {
  db = await startDatabase({ through: THROUGH });
  // Ana Diaz starts Test Pit A and Riley J Quinn is a second supervisor; Sam Ortiz, Bo Lark and Lee Park are crew.
  a = await startCompany(db, {
    name: 'Test Pit A',
    state: 'NV',
    supervisor: ['Ana', 'Diaz'],
    roster: [
      { first: 'Sam', last: 'Ortiz' },
      { first: 'Bo', last: 'Lark' },
      { first: 'Lee', last: 'Park' },
    ],
  });
  as = {
    emp_ana: a.owner,
    emp_riley: await secondSupervisor(db, a, 'Riley J', 'Quinn'),
    emp_sam: await newMember(db, a, 'Sam', 'Ortiz'),
    emp_bo: await newMember(db, a, 'Bo', 'Lark'),
    emp_lee: await newMember(db, a, 'Lee', 'Park'),
  };
});
after(async () => {
  await db?.close();
});

// ---- Helpers ----------------------------------------------------------------------------------------

/** A record's version, as a phone makes it: 20 hex characters of a hash. */
const revOf = (record) => createHash('sha256').update(JSON.stringify(record)).digest('hex').slice(0, 20);

/** JSON with every object's keys in order, as stableJson in src/domain/sync.ts writes it. */
function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : stableJson(v))).join(',')}]`;
  const fields = Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`);
  return `{${fields.join(',')}}`;
}

/** A record's version exactly as the app makes it (revOf in src/domain/sync.ts): the hash of its stable JSON. */
const appRevOf = (record) => createHash('sha256').update(stableJson(record)).digest('hex').slice(0, 20);

let made = 0;
const newId = (prefix) => `${prefix}_${(made += 1).toString(36)}`;

/** A change as changesToSend makes it: a null record is a deletion; base is the version the change was made from. */
function change(kind, id, record, base) {
  return { key: `${kind}:${id}`, kind, id, rev: record === null ? DELETED : revOf(record), ...(base ? { base } : null), record };
}

function push(account, changes) {
  return db.as(account).call('push_records', { company_id: a.id, changes: JSON.stringify(changes) });
}

async function stored(kind, id) {
  const [row] = await db.adminRows('select * from public.records where company_id = $1 and kind = $2 and id = $3', [a.id, kind, id]);
  return row;
}

async function snapshot() {
  return {
    records: await db.adminRows('select * from public.records where company_id = $1 order by kind, id', [a.id]),
    history: await db.adminRows('select * from public.record_history where company_id = $1 order by kind, id, version', [a.id]),
  };
}

/** Sends changes in one call and checks every one was taken. Returns what it was given. */
async function taken(account, changes) {
  const list = Array.isArray(changes) ? changes : [changes];
  const result = await push(account, list);
  assert.deepEqual(result.ignored, [], `set aside: ${JSON.stringify(result.ignored)}`);
  assert.equal(result.accepted.length, list.length);
  return changes;
}

/** Sends one change and checks it was set aside for `reason`, and that nothing was written. */
async function setAside(account, c, reason, what = c.key) {
  const before = await snapshot();
  const result = await push(account, [c]);
  assert.deepEqual(result.accepted, [], `${what} was taken`);
  assert.deepEqual(result.ignored.map((e) => ({ key: e.key, rev: e.rev, reason: e.reason })), [{ key: c.key, rev: c.rev, reason }], what);
  assert.deepEqual(await snapshot(), before, `${what}: nothing is written`);
}

/** Every page of read_company_records, as a phone pages it: its cursor is the last seq of each page. */
async function readAll(account, { since = null } = {}) {
  const rows = [];
  let cursor = 0;
  for (;;) {
    const page = await db.as(account).callRows('read_company_records', { company_id: a.id, after: cursor, max: 500, since });
    if (page.length === 0) return rows;
    for (const row of page) {
      assert.ok(Number(row.seq) > cursor, `${row.kind}:${row.id} comes after the cursor, in seq order`);
      cursor = Number(row.seq);
      rows.push(row);
    }
  }
}

/** Every page of read_shared_records, the read of the four kinds that older builds make. */
async function readAllShared(account) {
  const rows = [];
  let cursor = 0;
  for (;;) {
    const page = await db.as(account).callRows('read_shared_records', { company_id: a.id, after: cursor, max: 500 });
    if (page.length === 0) return rows;
    cursor = Number(page.at(-1).seq);
    rows.push(...page);
  }
}

const keyOf = (row) => `${row.kind}:${row.id}`;
const keysOf = (rows) => new Set(rows.map(keyOf));

// ---- Records, in the shapes the app writes ------------------------------------------------------------

/** A shift still open. */
const shiftOf = (id, employeeId) =>
  sampleRecord('shift', id, { employeeId, clockIn: { at: T }, clockOut: undefined, lunches: [], breaks: [], mealNote: undefined, edits: undefined });
const deniedOf = (id, employeeId) => sampleRecord('denied', id, { employeeId, at: T });
const leaveOf = (id, employeeId) => sampleRecord('leave', id, { employeeId, day: T, at: T, enteredBy: 'emp_ana' });
/** An equipment checklist with a Bad Order, sent on no request, and nothing decided. */
const checklistOf = (id, employeeId) =>
  sampleRecord('inspection', id, {
    employeeId,
    answers: [{ itemId: 'line-1', answer: 'ok' }, { itemId: 'line-2', answer: 'bo', note: 'Left headlight out.' }],
    result: 'defect',
    mrfId: undefined,
    decision: undefined,
  });
/** An equipment use not ended, under a checklist. */
const useOf = (id, employeeId, inspectionId) =>
  sampleRecord('opLog', id, { employeeId, inspectionId, startAt: T, startMeter: 1200, endAt: undefined, endMeter: undefined, fuelGal: undefined, notes: undefined, parkedSafely: undefined });
/** A pre shift exam of Area A with two Bad Order lines, nothing fixed and nothing sent on a request. */
const examOf = (id, employeeId) =>
  sampleRecord('exam', id, {
    employeeId,
    rows: [
      { id: 'row-1', label: 'Line one', guarding: 'ok', electrical: 'ok', access: 'ok' },
      { id: 'row-2', label: 'Line two', guarding: 'bo', electrical: 'ok', access: 'ok', note: 'Guard off the belt.' },
      { id: 'row-3', label: 'Line three', guarding: 'ok', electrical: 'bo', access: 'ok', note: 'Loose cable.' },
    ],
    conditions: [{ id: 'cond-1', answer: 'ok' }],
  });
/** The exam with a line of its area sheet changed. */
function withRow(exam, id, patch) {
  const copy = structuredClone(exam);
  const line = copy.rows.find((l) => l.id === id);
  assert.ok(line, `the exam has ${id}`);
  Object.assign(line, patch);
  return copy;
}
/** A maintenance request as createMrf makes it: open, assigned to nobody, about what `on` names. */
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
/** The request completed, as completeMrf writes it. */
const completed = (request, by, at = T + 5 * HOUR) => ({
  ...request,
  status: 'completed',
  completedAt: at,
  completedBy: by,
  timeSpent: 50,
  remarks: 'Guard back on.',
  history: [...request.history, { at, by, status: 'completed', note: 'Guard back on.' }],
});

// ---- The database -------------------------------------------------------------------------------------

describe('the stage before D', () => {
  it('is a database migrated through 20261130000300 and no further', async () => {
    const [{ columns }] = await db.adminRows(
      "select count(*)::int as columns from information_schema.columns where table_schema = 'public' and table_name = 'roster' and column_name in ('employee_id', 'person_from')",
    );
    assert.equal(columns, 0, "20261130000400's columns are not there");
    const [{ functions }] = await db.adminRows(
      "select count(*)::int as functions from pg_catalog.pg_proc where proname in ('read_company_records', 'record_problem', 'request_backed_change') and pronamespace = 'public'::regnamespace",
    );
    assert.equal(functions, 3, '20261130000100 to 20261130000300 are');
  });
});

// ---- What crew read -----------------------------------------------------------------------------------

describe('what crew read before stage D', () => {
  it('leaves payroll IDs out, and gives a version of a person that tells nothing of what it holds', async () => {
    // The office sends the people in the app, Sam with a payroll ID, under the versions the app gives them.
    const sam = { id: 'emp_sam', firstName: 'Sam', lastName: 'Ortiz', role: 'employee', active: true, payrollId: '004417' };
    const bo = { id: 'emp_bo', firstName: 'Bo', lastName: 'Lark', role: 'employee', active: true };
    await taken(as.emp_ana, [sam, bo].map((p) => ({ key: `employee:${p.id}`, kind: 'employee', id: p.id, rev: appRevOf(p), record: p })));
    const { version } = await stored('employee', 'emp_sam');
    const tried = Array.from({ length: 100 }, (_, i) => String(4400 + i).padStart(6, '0'));
    assert.ok(tried.includes(sam.payrollId));

    for (const account of [as.emp_sam, as.emp_bo]) {
      const reads = [await readAll(account), await readAll(account, { since: CREW_WINDOW }), await readAllShared(account)];
      for (const rows of reads) {
        assert.doesNotMatch(JSON.stringify(rows), /payrollId|004417/, 'no payroll ID anywhere');
        const person = rows.find((r) => keyOf(r) === 'employee:emp_sam');
        assert.deepEqual(person.data, { id: 'emp_sam', firstName: 'Sam', lastName: 'Ortiz', role: 'employee', active: true });
        assert.ok(!tried.some((payrollId) => appRevOf({ ...person.data, payrollId }) === person.rev), 'no payroll ID tried gives the version crew read');
        assert.equal(person.rev, `v${version}`);
      }
    }
    // A supervisor reads the payroll ID, under the server's version.
    for (const rows of [await readAll(as.emp_ana), await readAllShared(as.emp_ana)]) {
      const person = rows.find((r) => keyOf(r) === 'employee:emp_sam');
      assert.deepEqual({ rev: person.rev, data: person.data }, { rev: appRevOf(sam), data: sam });
    }
  });

  it("gives the shifts and turned-down punches the reader's own account sent, nobody else's, and no paid leave", async () => {
    // Sam's own time; Bo's, one shift of it naming Sam; and what the office sent for Sam: a shift and a day of leave.
    const own = await taken(as.emp_sam, [change('shift', 'sh_sam', shiftOf('sh_sam', 'emp_sam')), change('denied', 'dn_sam', deniedOf('dn_sam', 'emp_sam'))]);
    const bos = await taken(as.emp_bo, [
      change('shift', 'sh_bo', shiftOf('sh_bo', 'emp_bo')),
      change('denied', 'dn_bo', deniedOf('dn_bo', 'emp_bo')),
      change('shift', 'sh_bo_for_sam', shiftOf('sh_bo_for_sam', 'emp_sam')),
    ]);
    const office = await taken(as.emp_ana, [change('shift', 'sh_office_for_sam', shiftOf('sh_office_for_sam', 'emp_sam')), change('leave', 'lv_sam', leaveOf('lv_sam', 'emp_sam'))]);
    const all = [...own, ...bos, ...office].map((c) => c.key);

    for (const since of [null, CREW_WINDOW]) {
      const got = keysOf(await readAll(as.emp_sam, { since }));
      assert.deepEqual(all.filter((key) => got.has(key)), ['shift:sh_sam', 'denied:dn_sam'], `since ${since}: Sam's own account's, and nothing else`);
      assert.ok(![...got].some((key) => key.startsWith('leave:')), `since ${since}: no paid leave`);
      const boGot = keysOf(await readAll(as.emp_bo, { since }));
      assert.deepEqual(all.filter((key) => boGot.has(key)), ['shift:sh_bo', 'denied:dn_bo', 'shift:sh_bo_for_sam'], `since ${since}: Bo's own account's`);
    }
    // A supervisor reads all of it.
    const officeGot = keysOf(await readAll(as.emp_ana));
    assert.deepEqual(all.filter((key) => officeGot.has(key)), all);
  });
});

// ---- A change made from an older version --------------------------------------------------------------

describe('push_records before stage D: a change made from a version someone else replaced', () => {
  /**
   * Of the four kinds, each a record Sam makes (v1), a change the office makes to it (`office`), and one Sam makes
   * (`own`). Each pair touches different fields, so either can go on top of the other.
   */
  const KINDS = [
    {
      kind: 'shift',
      of: (id) => shiftOf(id, 'emp_sam'),
      office: (r) => ({ ...r, clockIn: { at: T - 600_000 }, edits: [{ at: T + HOUR, byEmployeeId: 'emp_ana', field: 'clockIn', from: T, to: T - 600_000, reason: 'Clocked in at the gate.' }] }),
      own: (r) => ({ ...r, clockOut: { at: T + 9 * HOUR } }),
    },
    {
      kind: 'inspection',
      of: (id) => checklistOf(id, 'emp_sam'),
      office: (r) => ({ ...r, mrfId: `mrf_on_${r.id}` }),
      own: (r) => ({ ...r, decision: 'parked' }),
    },
    {
      kind: 'opLog',
      of: (id) => useOf(id, 'emp_sam', 'in_unit'),
      office: (r) => ({ ...r, notes: 'Mirror loose.' }),
      own: (r) => ({ ...r, endAt: T + 8 * HOUR, endMeter: 1208 }),
    },
    {
      kind: 'exam',
      of: (id) => examOf(id, 'emp_sam'),
      office: (r) => withRow(r, 'row-3', { fixed: { at: T + 3 * HOUR, by: 'emp_ana', note: 'Cable tied back.' } }),
      own: (r) => withRow(r, 'row-2', { fixed: { at: T + 4 * HOUR, by: 'emp_sam', note: 'Guard back on.' } }),
    },
  ];

  it("answers superseded to a member's change to their own checklist, equipment use, shift and exam made from a version the office has replaced, and writes nothing", async () => {
    for (const { kind, of, office, own } of KINDS) {
      const id = newId(kind);
      const v1 = await taken(as.emp_sam, change(kind, id, of(id)));
      const v2 = await taken(as.emp_ana, change(kind, id, office(v1.record), v1.rev));
      await setAside(as.emp_sam, change(kind, id, own(v1.record), v1.rev), 'superseded', `${kind}: Sam's change from v1`);
      // Put on top of the office's version, it is taken.
      await taken(as.emp_sam, change(kind, id, own(v2.record), v2.rev));
    }
  });

  it("answers superseded to a supervisor's change made from a version someone else has replaced, a crew member or another supervisor, and writes nothing", async () => {
    for (const writer of ['emp_sam', 'emp_riley']) {
      for (const { kind, of, office, own } of KINDS) {
        const id = newId(kind);
        const v1 = await taken(as.emp_sam, change(kind, id, of(id)));
        // Sam writes his own change over v1, or Riley the office's; Ana's change, made from v1, is the other one.
        const [theirs, ana] = writer === 'emp_sam' ? [own, office] : [office, own];
        const v2 = await taken(as[writer], change(kind, id, theirs(v1.record), v1.rev));
        await setAside(as.emp_ana, change(kind, id, ana(v1.record), v1.rev), 'superseded', `${kind}: Ana's change from v1, after ${writer}'s`);
        // Put on top of the server's version, it is taken.
        await taken(as.emp_ana, change(kind, id, ana(v2.record), v2.rev));
      }
    }
  });
});

// ---- A date fixed on someone else's exam ---------------------------------------------------------------

describe("push_records before stage D: a date fixed on someone else's exam", () => {
  it('is not_yours until a completed request that names the line backs it, and then only as the request was completed', async () => {
    // Sam's exam, and a request Bo sends on its second line.
    const examId = newId('ex');
    const exam = await taken(as.emp_sam, change('exam', examId, examOf(examId, 'emp_sam')));
    const requestId = newId('mrf');
    const request = await taken(as.emp_bo, change('mrf', requestId, requestOf(requestId, 'emp_bo', { examId, findingKey: 'row:row-2' })));
    const fixedAs = (fix) => change('exam', examId, withRow(exam.record, 'row-2', { fixed: fix }), exam.rev);

    // While the request is open, Bo's and Lee's dates fixed on Sam's exam are not theirs to write.
    const early = { at: T + 2 * HOUR, by: 'emp_bo', note: 'Guard back on.' };
    await setAside(as.emp_bo, fixedAs(early), 'not_yours', "Bo's date fixed, the request open");
    await setAside(as.emp_lee, fixedAs(early), 'not_yours', "Lee's date fixed, the request open");

    // Ana completes the request. A date fixed that is not its completion is still refused; the completion is taken.
    const done = await taken(as.emp_ana, change('mrf', requestId, completed(request.record, 'emp_ana'), request.rev));
    await setAside(as.emp_bo, fixedAs({ at: done.record.completedAt + HOUR, by: 'emp_ana', note: 'Guard back on.' }), 'not_yours', 'a date fixed that is not the completion');
    const fix = { at: done.record.completedAt, by: done.record.completedBy, note: done.record.remarks };
    const fixed = await taken(as.emp_bo, fixedAs(fix));
    const row = await stored('exam', examId);
    assert.deepEqual([row.data, row.created_by, row.updated_by], [fixed.record, as.emp_sam, as.emp_bo]);
  });
});
