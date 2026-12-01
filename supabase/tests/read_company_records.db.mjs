// What phones read every kind of record through (migration 20261130000200): read_company_records hands a
// member of a company what they may read of its records, in seq order after the phone's cursor. A
// supervisor reads every kind, payroll IDs included; crew read the settings, the roster without payroll
// IDs, the fleet, the area sheets and every checklist, use, exam and request, and the shifts and
// turned-down punches their own account sent as crew. With a window (since, in milliseconds), a record of
// the seven kinds a person makes comes when it is a deletion, the caller's account sent it first, it is
// open, it happened or was written at or after since, or it is a request made from the caller's own
// checklist or exam; and what a record it sends names comes too, to a fixed point. With no window, every
// record the caller may read comes.
//
// Made-up people, units and areas; the companies are "Test Pit A" to "Test Pit K". The records are in
// the shapes the app writes (sampleRecord), and the window's cases are the phones' own
// (src/domain/__tests__/fixtures/keep.json).

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { auto_explain } from '@electric-sql/pglite/contrib/auto_explain';
import { addToRoster, NOT_FOUND, newMember, refused, sampleRecord, secondSupervisor, startCompany, startDatabase } from './harness.mjs';

const KEEP = JSON.parse(readFileSync(new URL('../../src/domain/__tests__/fixtures/keep.json', import.meta.url), 'utf8'));
const SHARED = ['settings', 'employee', 'equipment', 'areaSheet'];
const SEVEN = ['shift', 'denied', 'leave', 'inspection', 'opLog', 'exam', 'mrf'];
const DELETED = 'deleted';
const NOT_ACTIVE = 'PT402';
const DAY = 86_400_000;
const HOUR = 3_600_000;

// The tests' own clock. A record is old when it happened, and was last written, before a window.
const NOW = Date.now();
const RECENT = NOW - DAY;
const OLD = NOW - 100 * DAY;
const SUPERVISOR_WINDOW = NOW - 70 * DAY;
const CREW_WINDOW = NOW - 7 * DAY;

let db;

before(async () => {
  db = await startDatabase({ extensions: { auto_explain } });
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

/** A change as changesToSend makes it: a null record is a deletion; base is the version the change was made from. */
function change(kind, id, record, base) {
  return { key: `${kind}:${id}`, kind, id, rev: record === null ? DELETED : revOf(record), ...(base ? { base } : null), record };
}

/** Sends changes and checks every one was taken, and that each record of the seven kinds is in the shape the app writes. */
async function taken(account, companyId, changes) {
  const list = Array.isArray(changes) ? changes : [changes];
  for (const c of list) {
    if (c.record === null || !SEVEN.includes(c.kind)) continue;
    const [{ problem }] = await db.adminRows('select public.record_problem($1, $2, $3::jsonb) as problem', [c.kind, c.id, JSON.stringify(c.record)]);
    assert.equal(problem, null, `${c.key} is in the shape the app writes`);
  }
  const result = await db.as(account).call('push_records', { company_id: companyId, changes: JSON.stringify(list) });
  assert.deepEqual(result.ignored, [], `set aside: ${JSON.stringify(result.ignored)}`);
  assert.equal(result.accepted.length, list.length);
  return changes;
}

/** One page of the read. */
function read(account, companyId, { after = 0, max = 500, since = null } = {}) {
  return db.as(account).callRows('read_company_records', { company_id: companyId, after, max, since });
}

/** Every page of the read, from `after` to an empty page, as a phone pages: its cursor is the last seq of each page. */
async function readAll(account, companyId, { since = null, max = 500, after = 0 } = {}) {
  const rows = [];
  let cursor = after;
  for (;;) {
    const page = await read(account, companyId, { after: cursor, max, since });
    if (page.length === 0) return rows;
    assert.ok(page.length <= max);
    for (const row of page) {
      assert.ok(Number(row.seq) > cursor, `${row.kind}:${row.id} comes after the cursor, in seq order`);
      cursor = Number(row.seq);
      rows.push(row);
    }
  }
}

/** Every page of read_shared_records, the read of the four kinds that older builds make (20261120000100), as a phone pages it. */
async function readAllShared(account, companyId) {
  const rows = [];
  let cursor = 0;
  for (;;) {
    const page = await db.as(account).callRows('read_shared_records', { company_id: companyId, after: cursor, max: 500 });
    if (page.length === 0) return rows;
    cursor = Number(page.at(-1).seq);
    rows.push(...page);
  }
}

const keyOf = (row) => `${row.kind}:${row.id}`;
const keysOf = (rows) => new Set(rows.map(keyOf));

/** As the owner: the row was last written at `at`, as if its last version had reached the server then. */
async function writtenAt(companyId, kind, id, at) {
  const { affectedRows } = await db.admin('update public.records set updated_at = to_timestamp($4 / 1000.0) where company_id = $1 and kind = $2 and id = $3', [
    companyId,
    kind,
    id,
    at,
  ]);
  assert.equal(affectedRows, 1, `${kind}:${id} is on the server`);
}

async function stored(companyId, kind, id) {
  const [row] = await db.adminRows('select * from public.records where company_id = $1 and kind = $2 and id = $3', [companyId, kind, id]);
  return row;
}

// The four kinds, as office_changes.db.mjs writes them.
const personOf = (id, extra = {}) => ({ id, firstName: 'Lee', lastName: 'Park', role: 'employee', active: true, ...extra });
const unitOf = (id, extra = {}) => ({ id, unit: 'T-14', category: 'haul_truck', make: 'Made-up', model: 'HX 40', status: 'ready', meter: 1200, meterUnit: 'hrs', ...extra });
const sheetOf = (id) => ({ id, title: 'Area A', rows: [{ id: 'row-1', label: 'Line one' }], active: true });
const settingsOf = (name) => ({ company: { name, state: 'NV', pay: null }, site: null, workweekStartsOn: 0, allowSectionAllOk: false });

// The seven kinds, in the shapes the app writes, with no link to another record unless a test gives one.
const shiftOf = (id, employeeId, at, { open = false } = {}) =>
  sampleRecord('shift', id, { employeeId, clockIn: { at }, clockOut: open ? undefined : { at: at + 8 * HOUR }, lunches: [], breaks: [], mealNote: undefined, edits: undefined });
const deniedOf = (id, employeeId, at) => sampleRecord('denied', id, { employeeId, at });
const leaveOf = (id, employeeId, day) => sampleRecord('leave', id, { employeeId, day, at: day });
const ALL_OK = [
  { itemId: 'tires', answer: 'ok' },
  { itemId: 'lights', answer: 'ok' },
];
const BAD_ORDER = [
  { itemId: 'tires', answer: 'ok' },
  { itemId: 'lights', answer: 'bo', note: 'Left headlight out.' },
];
/** A checklist that passed, or with `badOrder`, one with a Bad Order, sent on the request `mrfId` names when it has one. */
const checklistOf = (id, employeeId, at, { badOrder = false, mrfId } = {}) =>
  sampleRecord('inspection', id, {
    employeeId,
    startedAt: at - 300_000,
    submittedAt: at,
    answers: badOrder ? BAD_ORDER : ALL_OK,
    result: badOrder ? 'defect' : 'pass',
    mrfId,
    decision: undefined,
    comments: undefined,
  });
/** A use of a unit made under a checklist, ended unless `open`. */
const useOf = (id, employeeId, inspectionId, at, { open = false } = {}) =>
  sampleRecord('opLog', id, {
    employeeId,
    inspectionId,
    startAt: at,
    ...(open
      ? { endAt: undefined, endMeter: undefined, fuelGal: undefined, notes: undefined, parkedSafely: undefined }
      : { endAt: at + 8 * HOUR, endMeter: 1208 }),
  });
const OK_LINE = { id: 'row-1', label: 'Line one', guarding: 'ok', electrical: 'ok', access: 'ok' };
/** A line of an area sheet with a Bad Order in one column: fixed when `fixed` gives the time, sent on the request `mrfId` names. */
const badLine = (id, { fixed, mrfId, column = 'guarding' } = {}) => ({
  id,
  label: 'Line two',
  guarding: 'ok',
  electrical: 'ok',
  access: 'ok',
  [column]: 'bo',
  note: 'Guard off the belt.',
  ...(fixed ? { fixed: { at: fixed, by: 'emp_lee', note: 'Guard back on.' } } : null),
  ...(mrfId ? { mrfId } : null),
});
/** A pre shift exam: clear unless `rows` gives its lines. */
const examOf = (id, employeeId, at, rows = [OK_LINE]) =>
  sampleRecord('exam', id, { employeeId, startedAt: at - 600_000, submittedAt: at, rows, conditions: [{ id: 'cond-1', answer: 'ok' }] });
/** A maintenance request as createMrf makes it: open, assigned to nobody. */
const requestOf = (id, requestedBy, at, extra = {}) =>
  sampleRecord('mrf', id, {
    requestedBy,
    createdAt: at,
    inspectionId: undefined,
    assignedTo: undefined,
    completedAt: undefined,
    timeSpent: undefined,
    completedBy: undefined,
    remarks: undefined,
    status: 'open',
    history: [{ at, by: requestedBy, status: 'open' }],
    ...extra,
  });
/** A request completed at `at`. */
const completedAt = (request, at) => ({
  ...request,
  status: 'completed',
  completedAt: at,
  completedBy: 'emp_lee',
  timeSpent: 30,
  remarks: 'Fixed.',
  history: [...request.history, { at, by: 'emp_lee', status: 'completed', note: 'Fixed.' }],
});

// ---- Who reads what -----------------------------------------------------------------------------------

describe('who reads what', () => {
  let a;
  let boss;
  let riley;
  let bo;
  let avery;
  const lee = 'emp_lee';
  const pushed = {};

  before(async () => {
    a = await startCompany(db, {
      name: 'Test Pit A',
      state: 'NV',
      roster: [
        { first: 'Riley J', last: 'Quinn' },
        { first: 'Bo', last: 'Lark' },
      ],
    });
    boss = a.owner;
    riley = await newMember(db, a, 'Riley', 'Quinn');
    bo = await newMember(db, a, 'Bo', 'Lark');
    avery = await secondSupervisor(db, a, 'Avery', 'Quill');

    // The office: the four kinds, paid leave, a unit and a day of leave taken off, and the supervisor's own time.
    const gone = await taken(boss, a.id, [change('equipment', 'eq_t15', unitOf('eq_t15', { unit: 'T-15' })), change('leave', 'lv_gone', leaveOf('lv_gone', 'emp_bo', RECENT))]);
    await taken(boss, a.id, [
      change('settings', 'company', settingsOf('Test Pit A')),
      change('employee', lee, personOf(lee, { payrollId: '004417' })),
      change('equipment', 'eq_t14', unitOf('eq_t14')),
      change('areaSheet', 'sheet_wash', sheetOf('sheet_wash')),
      change('leave', 'lv_riley', leaveOf('lv_riley', 'emp_riley', RECENT)),
      change('shift', 'sh_boss', shiftOf('sh_boss', 'emp_sam', RECENT)),
      change('denied', 'dn_boss', deniedOf('dn_boss', 'emp_sam', RECENT)),
      ...gone.map((c) => change(c.kind, c.id, null, c.rev)),
    ]);

    // Two of the crew, each with a day's records.
    for (const [account, who] of [
      [riley, 'riley'],
      [bo, 'bo'],
    ]) {
      const person = `emp_${who}`;
      await taken(account, a.id, [
        change('shift', `sh_${who}`, shiftOf(`sh_${who}`, person, RECENT)),
        change('denied', `dn_${who}`, deniedOf(`dn_${who}`, person, RECENT)),
        change('inspection', `in_${who}`, checklistOf(`in_${who}`, person, RECENT)),
        change('opLog', `op_${who}`, useOf(`op_${who}`, person, `in_${who}`, RECENT)),
        change('exam', `ex_${who}`, examOf(`ex_${who}`, person, RECENT)),
        change('mrf', `mrf_${who}`, requestOf(`mrf_${who}`, person, RECENT)),
      ]);
    }

    // A supervisor corrects Riley's shift: it is still the one Riley's account sent first.
    const first = await stored(a.id, 'shift', 'sh_riley');
    pushed.correction = {
      ...first.data,
      clockOut: { at: RECENT + 9 * HOUR },
      edits: [{ at: NOW, byEmployeeId: 'emp_sam', field: 'clockOut', from: RECENT + 8 * HOUR, to: RECENT + 9 * HOUR, reason: 'Stayed to finish the pour.' }],
    };
    await taken(boss, a.id, change('shift', 'sh_riley', pushed.correction, first.rev));

    // Avery sends a shift and a turned-down punch as a supervisor, is made crew, and sends another of each.
    await taken(avery, a.id, [change('shift', 'sh_avery_sup', shiftOf('sh_avery_sup', 'emp_avery', RECENT)), change('denied', 'dn_avery_sup', deniedOf('dn_avery_sup', 'emp_avery', RECENT))]);
    await db.as(boss).query("update public.roster set role = 'employee' where id = $1", [a.rows['Avery Quill']]);
    await taken(avery, a.id, [change('shift', 'sh_avery_crew', shiftOf('sh_avery_crew', 'emp_avery', RECENT + HOUR)), change('denied', 'dn_avery_crew', deniedOf('dn_avery_crew', 'emp_avery', RECENT + HOUR))]);
  });

  it('gives a supervisor every kind by seq, payroll IDs and deletions included', async () => {
    const all = await db.adminRows('select kind, id, rev, seq, deleted, data from public.records where company_id = $1 order by seq', [a.id]);
    for (const since of [null, SUPERVISOR_WINDOW]) {
      const rows = await readAll(boss, a.id, { since });
      assert.deepEqual(
        rows.map((r) => [r.kind, r.id, r.rev, Number(r.seq), r.deleted, r.data]),
        all.map((r) => [r.kind, r.id, r.rev, Number(r.seq), r.deleted, r.data]),
        `since ${since}: every record the company has, by seq`,
      );
      assert.deepEqual(new Set(rows.map((r) => r.kind)), new Set([...SHARED, ...SEVEN]), 'every kind');
      assert.deepEqual(rows.find((r) => r.id === lee).data, personOf(lee, { payrollId: '004417' }), 'the payroll ID');
      for (const id of ['eq_t15', 'lv_gone']) {
        const removed = rows.find((r) => r.id === id);
        assert.deepEqual({ deleted: removed.deleted, rev: removed.rev, data: removed.data }, { deleted: true, rev: DELETED, data: {} }, id);
      }
    }
    // A deletion comes whatever its age.
    await writtenAt(a.id, 'leave', 'lv_gone', OLD);
    assert.ok(keysOf(await readAll(boss, a.id, { since: SUPERVISOR_WINDOW })).has('leave:lv_gone'));
  });

  it('gives crew the settings, the roster without payroll IDs, the fleet, the sheets and every checklist, use, exam and request, but only the shifts and turned-down punches their own account sent as crew, and no leave', async () => {
    for (const since of [null, CREW_WINDOW]) {
      const rows = await readAll(riley, a.id, { since });
      const got = keysOf(rows);
      for (const key of ['settings:company', `employee:${lee}`, 'equipment:eq_t14', 'equipment:eq_t15', 'areaSheet:sheet_wash']) assert.ok(got.has(key), `since ${since}: ${key}`);
      for (const who of ['riley', 'bo']) {
        for (const key of [`inspection:in_${who}`, `opLog:op_${who}`, `exam:ex_${who}`, `mrf:mrf_${who}`]) assert.ok(got.has(key), `since ${since}: ${key}`);
      }
      assert.ok(got.has('shift:sh_riley') && got.has('denied:dn_riley'), `since ${since}: Riley's own time`);
      assert.deepEqual(rows.find((r) => r.id === 'sh_riley').data, pushed.correction, "the supervisor's correction of Riley's shift");
      for (const key of ['shift:sh_bo', 'denied:dn_bo', 'shift:sh_boss', 'denied:dn_boss', 'shift:sh_avery_sup', 'denied:dn_avery_sup', 'shift:sh_avery_crew', 'denied:dn_avery_crew']) {
        assert.ok(!got.has(key), `since ${since}: not ${key}`);
      }
      assert.deepEqual(new Set(rows.map((r) => r.kind)), new Set([...SHARED, ...SEVEN.filter((kind) => kind !== 'leave')]), `since ${since}: no leave`);
      assert.deepEqual(rows.find((r) => r.id === lee).data, personOf(lee), 'the person, without the payroll ID');
      assert.doesNotMatch(JSON.stringify(rows), /payrollId/, 'no payroll ID anywhere');
    }

    // Avery is crew now: the time Avery's account sent as crew comes, and what it sent as a supervisor does not.
    for (const since of [null, CREW_WINDOW]) {
      const got = keysOf(await readAll(avery, a.id, { since }));
      assert.ok(got.has('shift:sh_avery_crew') && got.has('denied:dn_avery_crew'), `since ${since}: sent as crew`);
      assert.ok(!got.has('shift:sh_avery_sup') && !got.has('denied:dn_avery_sup'), `since ${since}: not what was sent as a supervisor`);
      assert.ok(!got.has('shift:sh_riley'), `since ${since}: not another person's`);
    }
  });

  it("gives crew a version of a person that tells nothing of its payroll ID and is new at every write, through both reads, and a supervisor the server's", async () => {
    // The office sends a person with a payroll ID, under the version the app gives it: a hash of the whole record,
    // the payroll ID in it.
    const key = 'employee:emp_ana';
    const ana = { id: 'emp_ana', firstName: 'Ana', lastName: 'Diaz', role: 'employee', active: true, payrollId: '004418' };
    const seen = { ...ana };
    delete seen.payrollId;
    await taken(boss, a.id, { key, kind: 'employee', id: 'emp_ana', rev: appRevOf(ana), record: ana });
    /** The person as `account` gets it: from read_company_records with no window and within one, and from read_shared_records. */
    const reads = async (account) => {
      const found = [];
      for (const since of [null, CREW_WINDOW]) found.push((await readAll(account, a.id, { since })).find((r) => keyOf(r) === key));
      found.push((await readAllShared(account, a.id)).find((r) => keyOf(r) === key));
      return found;
    };
    // Payroll IDs a crew member might try: one of them is Ana's.
    const tried = Array.from({ length: 100 }, (_, i) => String(4400 + i).padStart(6, '0'));
    assert.ok(tried.includes(ana.payrollId));
    const crewReads = async (when) => {
      const { version } = await stored(a.id, 'employee', 'emp_ana');
      const got = await reads(riley);
      assert.equal(got.length, 3);
      for (const row of got) {
        assert.deepEqual(row.data, seen, `${when}: the person, without the payroll ID`);
        assert.ok(!tried.some((payrollId) => appRevOf({ ...row.data, payrollId }) === row.rev), `${when}: no payroll ID tried gives the version crew read`);
        assert.equal(row.rev, `v${version}`, `${when}: the record's count of writes, whatever it holds`);
      }
      return got[0].rev;
    };
    const first = await crewReads('as sent');
    for (const row of await reads(boss)) assert.deepEqual({ rev: row.rev, data: row.data }, { rev: appRevOf(ana), data: ana }, "a supervisor: the server's version and the payroll ID");

    // The office changes the payroll ID alone: crew read the same person under a new version, which still tells nothing.
    const next = { ...ana, payrollId: '004419' };
    await taken(boss, a.id, { key, kind: 'employee', id: 'emp_ana', rev: appRevOf(next), base: appRevOf(ana), record: next });
    assert.notEqual(await crewReads('after a write'), first, 'a new version at the write');
    for (const row of await reads(boss)) assert.deepEqual({ rev: row.rev, data: row.data }, { rev: appRevOf(next), data: next }, 'a supervisor, after the write');

    // A deletion comes to both as the table holds it.
    await taken(boss, a.id, { key, kind: 'employee', id: 'emp_ana', rev: DELETED, base: appRevOf(next), record: null });
    for (const account of [riley, boss]) {
      for (const row of await reads(account)) assert.deepEqual({ rev: row.rev, deleted: row.deleted, data: row.data }, { rev: DELETED, deleted: true, data: {} });
    }
  });

  it('refuses a non-member with PT404 and a supervisor of a company without MineMuster with PT402, while its crew still read', async () => {
    const outsider = await db.newAccount('outsider');
    const b = await startCompany(db, { name: 'Test Pit B', state: 'NV', supervisor: ['Ana', 'Diaz'] });
    for (const since of [null, CREW_WINDOW]) {
      await refused(read(outsider, a.id, { since }), NOT_FOUND, /^No such company\.$/);
      await refused(read(b.owner, a.id, { since }), NOT_FOUND, /^No such company\.$/);
      await refused(read(riley, null, { since }), NOT_FOUND, /^No such company\.$/);
      await refused(db.noAccount().callRows('read_company_records', { company_id: a.id, after: 0, max: 10, since }), '42501', /^Sign in first\.$/);
    }

    // A member taken off the roster.
    await addToRoster(db, boss, a.id, { first: 'Lee', last: 'Park' }, a.rows);
    const leePark = await newMember(db, a, 'Lee', 'Park');
    assert.ok((await read(leePark, a.id, { since: CREW_WINDOW })).length > 0);
    await db.as(boss).query('update public.roster set active = false where id = $1', [a.rows['Lee Park']]);
    await refused(read(leePark, a.id, { since: CREW_WINDOW }), NOT_FOUND, /^No such company\.$/);
    await refused(read(leePark, a.id), NOT_FOUND, /^No such company\.$/);

    // A company without MineMuster: its supervisor is told so, and its crew read as before.
    const c = await startCompany(db, { name: 'Test Pit C', state: 'NV', roster: [{ first: 'Avery', last: 'Quill' }], comped: false });
    const quill = await newMember(db, c, 'Avery', 'Quill');
    await taken(c.owner, c.id, change('equipment', 'eq_c1', unitOf('eq_c1')));
    await taken(quill, c.id, change('inspection', 'in_avery', checklistOf('in_avery', 'emp_avery', RECENT)));
    for (const since of [null, CREW_WINDOW]) {
      await refused(read(c.owner, c.id, { since }), NOT_ACTIVE, /not active/);
      assert.deepEqual((await readAll(quill, c.id, { since })).map(keyOf), ['equipment:eq_c1', 'inspection:in_avery'], `since ${since}`);
    }
  });

  it("keeps the shifts and turned-down punches of a deleted crew account from the rest of the crew, with or without a window, and gives them to a supervisor", async () => {
    // Besides Bo's day: a shift Bo left open long ago, written then, and one a supervisor has taken off.
    const open = shiftOf('sh_bo_open', 'emp_bo', OLD, { open: true });
    const gone = shiftOf('sh_bo_gone', 'emp_bo', RECENT - DAY);
    const [, sentGone] = await taken(bo, a.id, [change('shift', open.id, open), change('shift', gone.id, gone)]);
    await writtenAt(a.id, 'shift', open.id, OLD);
    await taken(boss, a.id, change('shift', gone.id, null, sentGone.rev));

    // Bo's account is deleted (Delete my account, or a supervisor's Delete sign-in). The records stay with the
    // company, and nothing on them says any longer which account sent them.
    await db.admin('delete from auth.users where id = $1', [bo]);
    assert.deepEqual(
      await db.adminRows("select id, created_by from public.records where company_id = $1 and id in ('sh_bo', 'dn_bo', 'sh_bo_open', 'sh_bo_gone') order by id", [a.id]),
      ['dn_bo', 'sh_bo', 'sh_bo_gone', 'sh_bo_open'].map((id) => ({ id, created_by: null })),
    );

    const bos = ['shift:sh_bo', 'denied:dn_bo', 'shift:sh_bo_open', 'shift:sh_bo_gone'];
    const check = async (when) => {
      for (const reader of [riley, avery]) {
        for (const since of [null, CREW_WINDOW]) {
          const got = keysOf(await readAll(reader, a.id, { since }));
          for (const key of bos) assert.ok(!got.has(key), `${when}, crew since ${since}: not ${key}`);
        }
      }
      for (const since of [null, SUPERVISOR_WINDOW]) {
        const got = keysOf(await readAll(boss, a.id, { since }));
        for (const key of bos) assert.ok(got.has(key), `${when}, a supervisor since ${since}: ${key}`);
      }
    };
    await check("once Bo's account is deleted");

    // A supervisor closes the shift Bo left open: written now, and still not the crew's to read.
    const left = await stored(a.id, 'shift', open.id);
    const closed = {
      ...left.data,
      clockOut: { at: OLD + 8 * HOUR },
      edits: [{ at: NOW, byEmployeeId: 'emp_sam', field: 'clockOut', to: OLD + 8 * HOUR, reason: 'Left without clocking out.' }],
    };
    await taken(boss, a.id, change('shift', open.id, closed, left.rev));
    await check('once a supervisor closes the shift Bo left open');
  });
});

// ---- The window ---------------------------------------------------------------------------------------

/** When a record happened, as recordTime in src/domain/keep.ts says: a number, or null when it is not one. */
function recordTime(kind, record) {
  const time = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  switch (kind) {
    case 'shift':
      return time(record.clockIn?.at);
    case 'denied':
      return time(record.at);
    case 'leave':
      return time(record.day);
    case 'inspection':
    case 'exam':
      return time(record.submittedAt);
    case 'opLog':
      return time(record.startAt);
    case 'mrf': {
      const times = [time(record.createdAt), time(record.completedAt)].filter((t) => t !== null);
      return times.length ? Math.max(...times) : null;
    }
  }
  throw new Error(`no time for ${kind}`);
}

/** Where a phone's window starts (keepFrom in src/domain/keep.ts), by the UTC calendar: the start of the day `days` back. */
const windowFrom = (now, days) => {
  const startOfDay = (t) => t - (((t % DAY) + DAY) % DAY);
  return startOfDay(startOfDay(now) - days * DAY);
};

describe('the window', () => {
  it("leaves out other people's closed records older than since, and returns every record the fixture says a phone keeps, for the reader it names", async () => {
    assert.equal(KEEP.reader, 'emp_bo');
    for (const [role, keeps, days, name] of [
      ['supervisor', 'supervisorKeeps', 70, 'Test Pit F'],
      ['crew', 'crewKeeps', 7, 'Test Pit G'],
    ]) {
      // The reader is Bo Lark, a supervisor in one company and crew in the other. Everyone else's records
      // reach the server from the company's owner, a supervisor, who may send each of them.
      const company = await startCompany(db, { name, state: 'NV', roster: role === 'crew' ? [{ first: 'Bo', last: 'Lark' }] : [] });
      const reader = role === 'crew' ? await newMember(db, company, 'Bo', 'Lark') : await secondSupervisor(db, company, 'Bo', 'Lark');
      const others = company.owner;

      const sent = [];
      for (const c of KEEP.cases) {
        for (const r of [...(c.with ?? []), { kind: c.kind, id: c.record.id, record: c.record, mine: c.mine }]) {
          const account = r.mine ? reader : others;
          if (role === 'crew' && r.mine && r.kind === 'mrf' && r.record.status !== 'open') {
            // Crew send a request open and assigned to nobody, as createMrf makes it; the office completes it.
            const opened = { ...r.record, status: 'open', history: r.record.history.slice(0, 1) };
            for (const field of ['assignedTo', 'completedAt', 'completedBy', 'timeSpent', 'remarks']) delete opened[field];
            const first = await taken(reader, company.id, change(r.kind, r.id, opened));
            await taken(others, company.id, change(r.kind, r.id, r.record, first.rev));
          } else {
            await taken(account, company.id, change(r.kind, r.id, r.record));
          }
          sent.push(r);
        }
      }
      // Each row written when its record happened, so a row is old only when it was also written long ago. Then
      // each written long before either window, so that a record comes by its own time and nothing else.
      for (const [written, at] of [
        ['when it happened', (r) => recordTime(r.kind, r.record)],
        ['long before either window', () => windowFrom(KEEP.now, 365)],
      ]) {
        for (const r of sent) await writtenAt(company.id, r.kind, r.id, at(r));
        const got = keysOf(await readAll(reader, company.id, { since: windowFrom(KEEP.now, days) }));
        let leftOut = 0;
        for (const c of KEEP.cases) {
          const key = `${c.kind}:${c.record.id}`;
          assert.equal(got.has(key), c[keeps], `${role}, written ${written}: ${c.name}`);
          if (!c[keeps]) leftOut += 1;
          // A phone that keeps the case's record keeps what it holds with it, so those come too.
          if (c[keeps]) for (const w of c.with ?? []) assert.ok(got.has(`${w.kind}:${w.id}`), `${role}, written ${written}: ${c.name}, with ${w.id}`);
        }
        assert.ok(leftOut >= 5, `${role}: ${leftOut} cases left out`);
      }
    }
  });

  it("sends another person's old record that was closed since, whatever its time, so a phone that held it open sees it closed", async () => {
    const company = await startCompany(db, { name: 'Test Pit H', state: 'NV', roster: [{ first: 'Riley J', last: 'Quinn' }, { first: 'Bo', last: 'Lark' }] });
    const riley = await newMember(db, company, 'Riley', 'Quinn');
    const bo = await newMember(db, company, 'Bo', 'Lark');

    // Bo's records from 100 days ago, each still open, and written then. The exam's Bad Order is for safe access.
    const exam = examOf('ex_open', 'emp_bo', OLD, [OK_LINE, badLine('row-2', { column: 'access' })]);
    const checklist = checklistOf('in_ran', 'emp_bo', OLD);
    const use = useOf('op_open', 'emp_bo', 'in_ran', OLD, { open: true });
    const shift = shiftOf('sh_open', 'emp_bo', OLD, { open: true });
    const opened = await taken(bo, company.id, [change('exam', exam.id, exam), change('inspection', checklist.id, checklist), change('opLog', use.id, use), change('shift', shift.id, shift)]);
    for (const c of opened) await writtenAt(company.id, c.kind, c.id, OLD);

    // Riley's phone and the supervisor's hold them open.
    const crewRead = await readAll(riley, company.id, { since: CREW_WINDOW });
    assert.ok(['exam:ex_open', 'opLog:op_open'].every((key) => keysOf(crewRead).has(key)));
    const officeRead = await readAll(company.owner, company.id, { since: SUPERVISOR_WINDOW });
    assert.ok(['exam:ex_open', 'opLog:op_open', 'shift:sh_open'].every((key) => keysOf(officeRead).has(key)));
    const crewCursor = Number(crewRead.at(-1).seq);
    const officeCursor = Number(officeRead.at(-1).seq);

    // Bo fixes the line, ends the use and clocks out: closed, and still from 100 days ago.
    const fixed = { ...exam, rows: [OK_LINE, badLine('row-2', { column: 'access', fixed: NOW })] };
    const ended = { ...use, endAt: OLD + 8 * HOUR, endMeter: 1208 };
    const closed = { ...shift, clockOut: { at: OLD + 8 * HOUR } };
    await taken(bo, company.id, [change('exam', exam.id, fixed, opened[0].rev), change('opLog', use.id, ended, opened[2].rev), change('shift', shift.id, closed, opened[3].rev)]);

    const crewNext = await readAll(riley, company.id, { since: CREW_WINDOW, after: crewCursor });
    assert.deepEqual(new Map(crewNext.map((r) => [keyOf(r), r.data])), new Map([['exam:ex_open', fixed], ['opLog:op_open', ended]]), "Riley's phone sees them closed");
    const officeNext = await readAll(company.owner, company.id, { since: SUPERVISOR_WINDOW, after: officeCursor });
    assert.deepEqual(new Map(officeNext.map((r) => [keyOf(r), r.data])), new Map([['exam:ex_open', fixed], ['opLog:op_open', ended], ['shift:sh_open', closed]]), "the supervisor's phone sees them closed");

    // They came because they were written since: had they been closed long ago, they would not.
    for (const [kind, id] of [
      ['exam', 'ex_open'],
      ['opLog', 'op_open'],
      ['shift', 'sh_open'],
      ['inspection', 'in_ran'],
    ]) {
      await writtenAt(company.id, kind, id, OLD);
    }
    const crewAgain = keysOf(await readAll(riley, company.id, { since: CREW_WINDOW }));
    const officeAgain = keysOf(await readAll(company.owner, company.id, { since: SUPERVISOR_WINDOW }));
    for (const key of ['exam:ex_open', 'opLog:op_open', 'inspection:in_ran']) assert.ok(!crewAgain.has(key) && !officeAgain.has(key), key);
    assert.ok(!officeAgain.has('shift:sh_open'));
  });

  it("returns the caller's own records whatever their age, and the request their checklist or exam names", async () => {
    const company = await startCompany(db, { name: 'Test Pit I', state: 'NV', roster: [{ first: 'Riley J', last: 'Quinn' }, { first: 'Bo', last: 'Lark' }] });
    const riley = await newMember(db, company, 'Riley', 'Quinn');
    const bo = await newMember(db, company, 'Bo', 'Lark');
    const office = company.owner;
    const old = (at) => OLD - at * DAY;

    // Riley's own, closed and from long ago. Bo's first checklist for the light, which Riley's later one went on.
    const own = await taken(riley, company.id, [
      change('shift', 'sh_riley', shiftOf('sh_riley', 'emp_riley', old(100))),
      change('denied', 'dn_riley', deniedOf('dn_riley', 'emp_riley', old(100))),
      change('inspection', 'in_riley_ran', checklistOf('in_riley_ran', 'emp_riley', old(100))),
      change('opLog', 'op_riley', useOf('op_riley', 'emp_riley', 'in_riley_ran', old(100))),
      change('exam', 'ex_riley_clear', examOf('ex_riley_clear', 'emp_riley', old(100))),
      change('inspection', 'in_riley_bo', checklistOf('in_riley_bo', 'emp_riley', old(90), { badOrder: true, mrfId: 'mrf_checklist' })),
      change('exam', 'ex_riley_bo', examOf('ex_riley_bo', 'emp_riley', old(90), [OK_LINE, badLine('row-2', { fixed: old(89), mrfId: 'mrf_line' })])),
      change('inspection', 'in_riley_again', checklistOf('in_riley_again', 'emp_riley', old(80), { badOrder: true, mrfId: 'mrf_first' })),
    ]);
    const others = await taken(bo, company.id, [
      change('inspection', 'in_bo_first', checklistOf('in_bo_first', 'emp_bo', old(81), { badOrder: true, mrfId: 'mrf_first' })),
      change('inspection', 'in_bo_other', checklistOf('in_bo_other', 'emp_bo', old(81), { badOrder: true, mrfId: 'mrf_other' })),
    ]);
    // Requests another person made, all completed long ago: each names one of Riley's records, or one of Bo's.
    const done = (id, extra, at) => completedAt(requestOf(id, 'emp_bo', at, extra), at + DAY);
    const requests = await taken(office, company.id, [
      // Riley's checklist and exam line were sent on these, and each names them back.
      change('mrf', 'mrf_checklist', done('mrf_checklist', { inspectionId: 'in_riley_bo' }, old(90))),
      change('mrf', 'mrf_line', done('mrf_line', { examId: 'ex_riley_bo', findingKey: 'row:row-2' }, old(90))),
      // Made from Riley's checklist and exam, which do not name them.
      change('mrf', 'mrf_from_checklist', done('mrf_from_checklist', { inspectionId: 'in_riley_ran' }, old(95))),
      change('mrf', 'mrf_from_exam', done('mrf_from_exam', { examId: 'ex_riley_clear', findingKey: 'row:row-1' }, old(95))),
      // Made from Bo's checklist; Riley's later one went on it too.
      change('mrf', 'mrf_first', done('mrf_first', { inspectionId: 'in_bo_first' }, old(81))),
      // Made from Bo's other checklist, and nothing of Riley's names it.
      change('mrf', 'mrf_other', done('mrf_other', { inspectionId: 'in_bo_other' }, old(81))),
    ]);
    for (const c of [...own, ...others, ...requests]) await writtenAt(company.id, c.kind, c.id, recordTime(c.kind, c.record));

    const got = keysOf(await readAll(riley, company.id, { since: CREW_WINDOW }));
    for (const c of own) assert.ok(got.has(c.key), `own: ${c.key}`);
    for (const id of ['mrf_checklist', 'mrf_line', 'mrf_from_checklist', 'mrf_from_exam', 'mrf_first']) assert.ok(got.has(`mrf:${id}`), id);
    for (const key of ['mrf:mrf_other', 'inspection:in_bo_first', 'inspection:in_bo_other']) assert.ok(!got.has(key), `not ${key}`);

    // A supervisor's own records come whatever their age too.
    const supervisorsOwn = await taken(office, company.id, [change('shift', 'sh_sam', shiftOf('sh_sam', 'emp_sam', old(200))), change('leave', 'lv_bo', leaveOf('lv_bo', 'emp_bo', old(200)))]);
    for (const c of supervisorsOwn) await writtenAt(company.id, c.kind, c.id, old(200));
    const officeGot = keysOf(await readAll(office, company.id, { since: SUPERVISOR_WINDOW }));
    for (const key of ['shift:sh_sam', 'leave:lv_bo']) assert.ok(officeGot.has(key), key);
    for (const key of ['shift:sh_riley', 'inspection:in_riley_ran']) assert.ok(!officeGot.has(key), `not ${key}`);
  });

  it('returns what a row it sends names, to a fixed point: the request on a checklist\'s or an exam line\'s mrfId, the checklist a use names, and the uses that name a checklist', async () => {
    const company = await startCompany(db, { name: 'Test Pit J', state: 'NV', roster: [{ first: 'Riley J', last: 'Quinn' }] });
    const riley = await newMember(db, company, 'Riley', 'Quinn');
    const office = company.owner;
    const old = (days) => OLD - days * DAY;
    const done = (id, extra, at) => completedAt(requestOf(id, 'emp_bo', at, extra), at + HOUR);

    // Other people's records from long ago, sent in this order, each written when it happened.
    const sent = await taken(office, company.id, [
      // A: a use not ended, under a checklist whose request was completed, with another use of it ended.
      change('mrf', 'mrf_a', done('mrf_a', { inspectionId: 'in_a' }, old(30))),
      change('inspection', 'in_a', checklistOf('in_a', 'emp_bo', old(30), { badOrder: true, mrfId: 'mrf_a' })),
      change('opLog', 'op_a_ended', useOf('op_a_ended', 'emp_bo', 'in_a', old(30))),
      // C: a checklist with a Bad Order sent on no request, and a use made under it, sent after it.
      change('inspection', 'in_c', checklistOf('in_c', 'emp_ana', old(20), { badOrder: true })),
      // D: all of it closed, so none of it comes.
      change('mrf', 'mrf_d', done('mrf_d', { inspectionId: 'in_d' }, old(10))),
      change('inspection', 'in_d', checklistOf('in_d', 'emp_ana', old(10), { badOrder: true, mrfId: 'mrf_d' })),
      change('opLog', 'op_d', useOf('op_d', 'emp_ana', 'in_d', old(10))),
      change('mrf', 'mrf_d_line', done('mrf_d_line', { examId: 'ex_d', findingKey: 'row:row-2' }, old(10))),
      change('exam', 'ex_d', examOf('ex_d', 'emp_ana', old(10), [OK_LINE, badLine('row-2', { fixed: old(9), mrfId: 'mrf_d_line' })])),
      change('opLog', 'op_a_open', useOf('op_a_open', 'emp_bo', 'in_a', old(30), { open: true })),
      change('opLog', 'op_c', useOf('op_c', 'emp_ana', 'in_c', old(20))),
      // B: an exam with a line still open (its electrical column), and a line fixed on a request completed long
      // ago, sent after it.
      change('exam', 'ex_b', examOf('ex_b', 'emp_ana', old(15), [OK_LINE, badLine('row-2', { fixed: old(14), mrfId: 'mrf_b' }), badLine('row-3', { column: 'electrical' })])),
      change('mrf', 'mrf_b', done('mrf_b', { examId: 'ex_b', findingKey: 'row:row-2' }, old(15))),
      // E: a checklist with a Bad Order sent on no request, a use made under it, and another not ended.
      change('inspection', 'in_e', checklistOf('in_e', 'emp_ana', old(5), { badOrder: true })),
      change('opLog', 'op_e', useOf('op_e', 'emp_ana', 'in_e', old(5))),
      change('opLog', 'op_e_open', useOf('op_e_open', 'emp_ana', 'in_e', old(5), { open: true })),
    ]);
    for (const c of sent) await writtenAt(company.id, c.kind, c.id, recordTime(c.kind, c.record));
    // E's checklist was taken off long ago. A deletion always comes, and so does the use not ended; the ended
    // use does not, since a checklist that is not there links nothing: not to itself, nor to its other uses.
    const checklistE = sent.find((c) => c.id === 'in_e');
    await taken(office, company.id, change('inspection', 'in_e', null, checklistE.rev));
    await writtenAt(company.id, 'inspection', 'in_e', old(4));

    const expected = [
      'mrf:mrf_a',
      'inspection:in_a',
      'opLog:op_a_ended',
      'inspection:in_c',
      'opLog:op_a_open',
      'opLog:op_c',
      'exam:ex_b',
      'mrf:mrf_b',
      'opLog:op_e_open',
      'inspection:in_e',
    ];
    const whole = await readAll(riley, company.id, { since: CREW_WINDOW });
    assert.deepEqual(whole.map(keyOf), expected, 'each in its own place by seq, none of D, and of E the open use and the deletion');
    const removed = whole.at(-1);
    assert.deepEqual({ deleted: removed.deleted, rev: removed.rev, data: removed.data }, { deleted: true, rev: DELETED, data: {} });

    // A row that comes through a link comes only at its own seq: a page that ends before it does not hold it, and the
    // next page does; one before what brings it comes before it. Paged one row at a time, the read is the same.
    for (const [linker, linked] of [
      ['inspection:in_c', 'opLog:op_c'],
      ['exam:ex_b', 'mrf:mrf_b'],
    ]) {
      const end = whole.findIndex((r) => keyOf(r) === linker);
      const page = await read(riley, company.id, { since: CREW_WINDOW, max: end + 1 });
      assert.equal(keyOf(page.at(-1)), linker);
      assert.ok(!keysOf(page).has(linked), `${linked} is not on the page that ends at ${linker}`);
      const next = await read(riley, company.id, { since: CREW_WINDOW, after: Number(page.at(-1).seq) });
      assert.ok(keysOf(next).has(linked), `${linked} is on the next page`);
    }
    assert.deepEqual((await readAll(riley, company.id, { since: CREW_WINDOW, max: 1 })).map(keyOf), expected);
    for (let after = 0; after < whole.length; after += 1) {
      const cursor = after === 0 ? 0 : Number(whole[after - 1].seq);
      assert.deepEqual((await read(riley, company.id, { since: CREW_WINDOW, after: cursor })).map(keyOf), expected.slice(after), `after ${cursor}`);
    }
  });

  it('returns a record whose time is not a number', async () => {
    const company = await startCompany(db, { name: 'Test Pit K', state: 'NV', roster: [{ first: 'Riley J', last: 'Quinn' }] });
    const riley = await newMember(db, company, 'Riley', 'Quinn');
    const author = await db.newAccount('crew');
    // Rows no phone sends, so written straight into the table, by another person's account, long ago.
    const without = (record, field) => {
      const copy = { ...record };
      delete copy[field];
      return copy;
    };
    const rows = [
      ['inspection', 'in_text', { ...checklistOf('in_text', 'emp_bo', OLD), submittedAt: '2026-08-01' }],
      ['inspection', 'in_number', checklistOf('in_number', 'emp_bo', OLD)],
      ['opLog', 'op_none', without(useOf('op_none', 'emp_bo', 'in_gone', OLD), 'startAt')],
      ['opLog', 'op_number', useOf('op_number', 'emp_bo', 'in_number', OLD)],
      ['mrf', 'mrf_text', { ...completedAt(requestOf('mrf_text', 'emp_bo', OLD), OLD + DAY), createdAt: 'long ago', completedAt: null }],
      ['mrf', 'mrf_number', completedAt(requestOf('mrf_number', 'emp_bo', OLD), OLD + DAY)],
      ['exam', 'ex_text', { ...examOf('ex_text', 'emp_bo', OLD), submittedAt: { at: OLD } }],
      ['exam', 'ex_number', examOf('ex_number', 'emp_bo', OLD)],
      ['shift', 'sh_text', { ...shiftOf('sh_text', 'emp_bo', OLD), clockIn: { at: 'yesterday' } }],
      ['shift', 'sh_number', shiftOf('sh_number', 'emp_bo', OLD)],
      ['denied', 'dn_none', without(deniedOf('dn_none', 'emp_bo', OLD), 'at')],
      ['denied', 'dn_number', deniedOf('dn_number', 'emp_bo', OLD)],
      ['leave', 'lv_text', { ...leaveOf('lv_text', 'emp_bo', OLD), day: '2026-08-01' }],
      ['leave', 'lv_number', leaveOf('lv_number', 'emp_bo', OLD)],
    ];
    for (const [i, [kind, id, data]] of rows.entries()) {
      await db.admin(
        `insert into public.records (company_id, kind, id, rev, data, seq, created_by, created_by_supervisor, updated_by, updated_at)
         values ($1, $2, $3, $4, $5, $6, $7, false, $7, to_timestamp($8 / 1000.0))`,
        [company.id, kind, id, `v${i + 1}`, JSON.stringify(data), i + 1, author, OLD],
      );
    }
    await db.admin('insert into public.record_counters (company_id, seq) values ($1, $2)', [company.id, rows.length]);

    const office = keysOf(await readAll(company.owner, company.id, { since: SUPERVISOR_WINDOW }));
    assert.deepEqual([...office].sort(), ['denied:dn_none', 'exam:ex_text', 'inspection:in_text', 'leave:lv_text', 'mrf:mrf_text', 'opLog:op_none', 'shift:sh_text']);
    const crew = keysOf(await readAll(riley, company.id, { since: CREW_WINDOW }));
    assert.deepEqual([...crew].sort(), ['exam:ex_text', 'inspection:in_text', 'mrf:mrf_text', 'opLog:op_none']);
  });
});

// ---- Paging -------------------------------------------------------------------------------------------

describe('paging', () => {
  it('gives at most 500 rows a call, at least 1, and 200 when no size is asked for', async () => {
    const d = await startCompany(db, { name: 'Test Pit D', state: 'NV' });
    await db.admin(
      `insert into public.records (company_id, kind, id, rev, data, seq, created_by, created_by_supervisor, updated_by)
       select $1, case when g % 2 = 0 then 'equipment' else 'inspection' end, 'r_' || g, 'v' || g,
              jsonb_build_object('id', 'r_' || g, 'submittedAt', $3::bigint), g, $2, true, $2
       from generate_series(1, 600) as g`,
      [d.id, d.owner, RECENT],
    );
    await db.admin('insert into public.record_counters (company_id, seq) values ($1, 600)', [d.id]);
    for (const since of [null, CREW_WINDOW]) {
      assert.equal((await read(d.owner, d.id, { max: 1000, since })).length, 500, `since ${since}`);
      assert.equal((await read(d.owner, d.id, { max: 0, since })).length, 1, `since ${since}`);
      assert.equal((await read(d.owner, d.id, { max: -5, since })).length, 1, `since ${since}`);
      assert.equal((await read(d.owner, d.id, { max: null, since })).length, 200, `since ${since}`);
      assert.equal((await db.as(d.owner).callRows('read_company_records', { company_id: d.id, after: null, max: null, since })).length, 200, `since ${since}`);
      const tail = await read(d.owner, d.id, { after: 550, max: 500, since });
      assert.deepEqual(tail.map((r) => Number(r.seq)), Array.from({ length: 50 }, (_, i) => 551 + i), `since ${since}`);
    }
  });
});

// ---- The plan -----------------------------------------------------------------------------------------

/**
 * The plans of the statements a call runs inside the function, as auto_explain logs them, the call made
 * as the account through the API's role. The owner turns the logging on for this call alone. It goes
 * straight to PGlite, as office_changes.db.mjs runs its check, since the harness's calls take no notice
 * handler; the tests here make one call at a time.
 */
async function plansOf(account, args) {
  const pg = db.pg;
  const messages = [];
  await pg.exec(`load 'auto_explain';
    set auto_explain.log_min_duration = 0;
    set auto_explain.log_nested_statements = on;
    set auto_explain.log_level = notice;
    set auto_explain.log_format = json;`);
  try {
    await pg.query("select set_config('request.jwt.claim.sub', $1, false)", [account]);
    await pg.exec('set role authenticated');
    try {
      const names = Object.keys(args);
      await pg.query(
        `select * from public.read_company_records(${names.map((name, i) => `${name} => $${i + 1}`).join(', ')})`,
        names.map((name) => args[name]),
        { onNotice: (notice) => messages.push(notice.message) },
      );
    } finally {
      await pg.exec('reset role');
      await pg.query("select set_config('request.jwt.claim.sub', '', false)");
    }
  } finally {
    await pg.exec('set auto_explain.log_min_duration = -1');
  }
  return messages.map((message) => JSON.parse(message.slice(message.indexOf('{'))));
}

/** Every node of a plan. */
function nodesOf(plan, list = []) {
  list.push(plan);
  for (const child of plan.Plans ?? []) nodesOf(child, list);
  return list;
}

describe('the plan', () => {
  it('reads a made-up year of a 40-person company through records_seq', async (t) => {
    const e = await startCompany(db, { name: 'Test Pit E', state: 'NV', roster: [{ first: 'Bo', last: 'Lark' }] });
    const bo = await newMember(db, e, 'Bo', 'Lark');
    // Person 1 is the supervisor, Sam Ortiz, and person 7 is Bo Lark; everyone else has an account of their own.
    const accounts = [e.owner];
    for (let person = 2; person <= 40; person += 1) accounts.push(person === 7 ? bo : await db.newAccount('crew'));
    const start = NOW - 366 * DAY;

    // A year: a shift for each person five days a week; turned-down punches and paid leave now and then; thirty
    // operators' checklists each working day, one in twenty with a Bad Order sent on a request, and a use under
    // each; six areas' exams a day, one in ten with a Bad Order fixed and sent on a request; the requests
    // completed but the last week's; and the four kinds.
    await db.admin(
      `insert into public.records (company_id, kind, id, rev, data, seq, created_by, created_by_supervisor, updated_by, created_at, updated_at)
       select $1, y.kind, y.id, 'v' || y.n, y.data, y.n, y.account, y.account = ($2::uuid[])[1], y.account, to_timestamp(y.t / 1000.0), to_timestamp(y.t / 1000.0)
       from (
         select y.*, row_number() over (order by y.t, y.kind, y.id) as n
         from (
           select 'shift' as kind, 'sh_' || p || '_' || d as id, ($2::uuid[])[p] as account, w.t,
                  jsonb_build_object('id', 'sh_' || p || '_' || d, 'employeeId', 'emp_' || p, 'clockIn', jsonb_build_object('at', w.t), 'lunches', '[]'::jsonb, 'breaks', '[]'::jsonb)
                  || case when d < 365 then jsonb_build_object('clockOut', jsonb_build_object('at', w.t + 36000000)) else '{}' end as data
           from generate_series(1, 40) p, generate_series(1, 365) d, lateral (select $3::bigint + d * 86400000::bigint + p * 60000 as t) w
           where (d + p) % 7 not in (0, 1)
           union all
           select 'denied', 'dn_' || p || '_' || d, ($2::uuid[])[p], w.t,
                  jsonb_build_object('id', 'dn_' || p || '_' || d, 'employeeId', 'emp_' || p, 'at', w.t, 'action', 'clock_in', 'reason', 'outside')
           from generate_series(1, 40) p, generate_series(1, 365) d, lateral (select $3::bigint + d * 86400000::bigint - 60000 as t) w
           where (d * 7 + p) % 29 = 0
           union all
           select 'leave', 'lv_' || p || '_' || d, ($2::uuid[])[1], w.t,
                  jsonb_build_object('id', 'lv_' || p || '_' || d, 'employeeId', 'emp_' || p, 'day', w.t, 'type', 'pto', 'hours', 800, 'enteredBy', 'emp_1', 'at', w.t)
           from generate_series(1, 40) p, generate_series(1, 365) d, lateral (select $3::bigint + d * 86400000::bigint as t) w
           where (d + p * 3) % 31 = 0
           union all
           select 'inspection', 'in_' || p || '_' || d, ($2::uuid[])[p], w.t,
                  jsonb_build_object('id', 'in_' || p || '_' || d, 'employeeId', 'emp_' || p, 'equipmentId', 'eq_' || p, 'submittedAt', w.t,
                    'answers', jsonb_build_array(jsonb_build_object('itemId', 'tires', 'answer', 'ok'), jsonb_build_object('itemId', 'lights', 'answer', case when (d + p) % 20 = 0 then 'bo' else 'ok' end)))
                  || case when (d + p) % 20 = 0 then jsonb_build_object('mrfId', 'mrf_in_' || p || '_' || d) else '{}' end
           from generate_series(1, 30) p, generate_series(1, 365) d, lateral (select $3::bigint + d * 86400000::bigint + 600000 + p * 60000 as t) w
           where (d + p) % 7 not in (0, 1)
           union all
           select 'opLog', 'op_' || p || '_' || d, ($2::uuid[])[p], w.t,
                  jsonb_build_object('id', 'op_' || p || '_' || d, 'employeeId', 'emp_' || p, 'equipmentId', 'eq_' || p, 'inspectionId', 'in_' || p || '_' || d, 'startAt', w.t, 'startMeter', 1000)
                  || case when d < 365 then jsonb_build_object('endAt', w.t + 30000000) else '{}' end
           from generate_series(1, 30) p, generate_series(1, 365) d, lateral (select $3::bigint + d * 86400000::bigint + 700000 + p * 60000 as t) w
           where (d + p) % 7 not in (0, 1)
           union all
           select 'mrf', 'mrf_in_' || p || '_' || d, ($2::uuid[])[p], w.t,
                  jsonb_build_object('id', 'mrf_in_' || p || '_' || d, 'number', 1000 + p * 400 + d, 'requestedBy', 'emp_' || p, 'createdAt', w.t,
                    'status', case when d < 358 then 'completed' else 'open' end, 'inspectionId', 'in_' || p || '_' || d)
                  || case when d < 358 then jsonb_build_object('completedAt', w.t + 86400000) else '{}' end
           from generate_series(1, 30) p, generate_series(1, 365) d, lateral (select $3::bigint + d * 86400000::bigint + 800000 + p * 60000 as t) w
           where (d + p) % 7 not in (0, 1) and (d + p) % 20 = 0
           union all
           select 'exam', 'ex_' || x || '_' || d, ($2::uuid[])[x + 30], w.t,
                  jsonb_build_object('id', 'ex_' || x || '_' || d, 'employeeId', 'emp_' || (x + 30), 'submittedAt', w.t, 'conditions', '[{"id": "cond-1", "answer": "ok"}]'::jsonb,
                    'rows', jsonb_build_array(
                      jsonb_build_object('id', 'row-1', 'guarding', 'ok', 'electrical', 'ok', 'access', 'ok'),
                      jsonb_build_object('id', 'row-2', 'guarding', case when (d + x) % 10 = 0 then 'bo' else 'ok' end, 'electrical', 'ok', 'access', 'ok')
                      || case when (d + x) % 10 = 0 then jsonb_build_object('fixed', jsonb_build_object('at', w.t + 86400000, 'by', 'emp_2'), 'mrfId', 'mrf_ex_' || x || '_' || d) else '{}' end))
           from generate_series(1, 6) x, generate_series(1, 365) d, lateral (select $3::bigint + d * 86400000::bigint + 300000 as t) w
           union all
           select 'mrf', 'mrf_ex_' || x || '_' || d, ($2::uuid[])[x + 30], w.t,
                  jsonb_build_object('id', 'mrf_ex_' || x || '_' || d, 'number', 50000 + x * 400 + d, 'requestedBy', 'emp_' || (x + 30), 'createdAt', w.t,
                    'status', 'completed', 'completedAt', w.t + 86400000, 'examId', 'ex_' || x || '_' || d, 'findingKey', 'row:row-2')
           from generate_series(1, 6) x, generate_series(1, 365) d, lateral (select $3::bigint + d * 86400000::bigint + 400000 as t) w
           where (d + x) % 10 = 0
           union all
           select 'employee', 'emp_' || p, ($2::uuid[])[1], $3::bigint,
                  jsonb_build_object('id', 'emp_' || p, 'firstName', 'Crew', 'lastName', 'Member', 'role', 'employee', 'active', true, 'payrollId', 'P' || p)
           from generate_series(1, 40) p
           union all
           select 'equipment', 'eq_' || p, ($2::uuid[])[1], $3::bigint, jsonb_build_object('id', 'eq_' || p) from generate_series(1, 30) p
           union all
           select 'areaSheet', 'sheet_' || x, ($2::uuid[])[1], $3::bigint, jsonb_build_object('id', 'sheet_' || x) from generate_series(1, 6) x
           union all
           select 'settings', 'company', ($2::uuid[])[1], $3::bigint, '{"company": {"name": "Test Pit E", "state": "NV"}}'::jsonb
         ) y
       ) y`,
      [e.id, accounts, start],
    );
    const [{ rows }] = await db.adminRows('select count(*)::int as rows from public.records where company_id = $1', [e.id]);
    assert.ok(rows > 25000, `${rows} records`);
    await db.admin('insert into public.record_counters (company_id, seq) values ($1, $2)', [e.id, rows]);

    // Bo's roster row names person 7, with the earlier hours shown (migration 20261130000400), so the crew member
    // also reads the time and leave about that person. And every other day of leave of persons 7 and 8 is taken
    // off, the way push_records leaves one: a version from before the deletion, which names the person, then the
    // deletion, at a new seq.
    assert.equal(await db.as(e.owner).affected("update public.roster set employee_id = 'emp_7', person_from = null where id = $1", [e.rows['Bo Lark']]), 1);
    const leave = await db.adminRows("select id, rev, data, seq from public.records where company_id = $1 and kind = 'leave' and data ->> 'employeeId' in ('emp_7', 'emp_8') order by seq", [e.id]);
    // Ids are lv_<person>_<day>, a person's days 31 apart: the even days go.
    const evenDay = (row) => Number(row.id.slice(row.id.lastIndexOf('_') + 1)) % 2 === 0;
    const gone = leave.filter(evenDay);
    const kept = leave.filter((row) => !evenDay(row));
    let last = rows;
    for (const row of gone) {
      last += 1;
      await db.admin(
        `insert into public.record_history (company_id, kind, id, version, rev, data, deleted, seq, by)
         values ($1, 'leave', $2, 1, $3, $4, false, $5, $7), ($1, 'leave', $2, 2, 'deleted', null, true, $6, $7)`,
        [e.id, row.id, row.rev, JSON.stringify(row.data), row.seq, last, e.owner],
      );
      await db.admin("update public.records set rev = 'deleted', data = '{}', deleted = true, version = 2, seq = $3 where company_id = $1 and kind = 'leave' and id = $2", [e.id, row.id, last]);
    }
    await db.admin('update public.record_counters set seq = $2 where company_id = $1', [e.id, last]);
    await db.admin('analyze public.records');
    await db.admin('analyze public.record_history');

    const startOfDay = (t) => t - (t % DAY);
    const reads = [
      ['the supervisor, within 70 days', e.owner, startOfDay(startOfDay(NOW) - 70 * DAY)],
      ['the crew member, within 7 days', bo, startOfDay(startOfDay(NOW) - 7 * DAY)],
      ['the supervisor, with no window', e.owner, null],
      ['the crew member, with no window', bo, null],
    ];
    // Each read several times over, so that the plan PostgreSQL keeps for the function, made for the values or
    // for any, is the one looked at as well as the first.
    for (const [who, account, since] of reads) {
      for (let call = 1; call <= 7; call += 1) {
        const plans = await plansOf(account, { company_id: e.id, after: call === 1 ? 0 : 5000 * call, max: 500, since });
        const page = plans.find((p) => /from public\.records r\b/.test(p['Query Text']));
        assert.ok(page, `${who}: the page's plan`);
        const nodes = nodesOf(page.Plan);
        const what = `${who}, call ${call}`;

        // The caller's own roster row, read once for its person, is looked up by the company and the account,
        // through the index that keeps one row for an account. The index that keeps one row for a person
        // (roster_one_row_per_person) is no way to it.
        const own = plans.filter((p) => /from public\.roster ro\b/.test(p['Query Text']));
        assert.equal(own.length, 1, `${what}: the roster row is read once`);
        const row = nodesOf(own[0].Plan).filter((node) => node['Relation Name'] === 'roster');
        assert.deepEqual(row.map((node) => [node['Node Type'], node['Index Name']]), [['Index Scan', 'roster_one_row_per_account']], what);
        assert.match(row[0]['Index Cond'], /company_id = .*user_id = /, what);

        // The page goes through records_seq, in seq order, with nothing sorted.
        const scan = nodes.find((node) => node.Alias === 'r');
        assert.equal(scan['Node Type'], 'Index Scan', `${what}: ${JSON.stringify(page.Plan).slice(0, 400)}`);
        assert.equal(scan['Index Name'], 'records_seq', what);
        assert.match(scan['Index Cond'], /company_id = .*seq >/, what);
        assert.ok(!nodes.some((node) => node['Node Type'] === 'Sort'), `${what}: nothing sorted`);

        // Nothing reads the whole table, or every record of one kind: each lookup goes through an index, by the
        // whole key, the expression it is made on, or a request's id among an exam's lines. Nor the company's
        // whole history: the person a deleted row named is read from that record's own versions.
        for (const node of nodes.filter((n) => n['Relation Name'] === 'records')) {
          assert.ok(['Index Scan', 'Index Only Scan', 'Bitmap Heap Scan'].includes(node['Node Type']), `${what}: ${node['Node Type']} on records`);
        }
        for (const node of nodes.filter((n) => n['Relation Name'] === 'record_history')) {
          assert.equal(node['Node Type'], 'Index Scan', `${what}: ${node['Node Type']} on record_history`);
        }
        const lookups = nodes.filter((node) => node['Index Name'] && node.Alias !== 'r');
        for (const node of lookups) {
          const cond = node['Index Cond'] ?? '';
          if (node['Index Name'] === 'records_pkey') assert.match(cond, /company_id = .*kind = .*id = /, `${what}: a lookup by the whole key`);
          else if (node['Index Name'] === 'records_oplog_inspection') assert.match(cond, /\(data ->> 'inspectionId'::text\) = /, `${what}: the uses of a checklist`);
          else if (node['Index Name'] === 'records_inspection_mrf') assert.match(cond, /\(data ->> 'mrfId'::text\) = /, `${what}: the checklists sent on a request`);
          else if (node['Index Name'] === 'records_exam_mrf') assert.match(cond, /@> jsonb_build_array/, `${what}: the exams with a line sent on a request`);
          else if (node['Index Name'] === 'record_history_pkey') {
            // The versions of one record, by its whole key, newest first, so the first that is not a deletion ends it.
            assert.match(cond, /company_id = .*kind = .*id = /, `${what}: the versions of one record`);
            assert.equal(node['Scan Direction'], 'Backward', `${what}: its newest version first`);
          } else assert.fail(`${what}: a lookup through ${node['Index Name']}: ${cond}`);
        }
        const used = new Set(lookups.map((node) => node['Index Name']));
        if (since !== null) {
          for (const index of ['records_pkey', 'records_oplog_inspection', 'records_inspection_mrf', 'records_exam_mrf']) assert.ok(used.has(index), `${what}: ${index}`);
        }
        // Who reads what is asked of both reads, and only a member's asks about the person.
        if (account === bo) assert.ok(used.has('record_history_pkey'), `${what}: record_history_pkey`);
      }
    }

    // And the reads themselves: everything a supervisor may read with no window, and less within one.
    const office = await readAll(e.owner, e.id, { since: reads[0][2] });
    const crew = await readAll(bo, e.id, { since: reads[1][2] });
    assert.equal((await readAll(e.owner, e.id)).length, rows);
    assert.ok(office.length > 4000 && office.length < rows / 2, `${office.length} of ${rows}`);
    assert.ok(crew.length > 300 && crew.length < office.length, `${crew.length} of ${rows}`);

    // Of the leave, the crew member reads what is about person 7, whatever its age, and the deletions of what
    // was: none of person 8's, nor anyone else's. Each deletion comes at its own seq, after every row of the year.
    const mine = (list) => list.filter((row) => row.id.startsWith('lv_7_')).map((row) => `leave:${row.id}`);
    assert.ok(mine(gone).length >= 3 && mine(kept).length >= 3 && mine(gone).length < gone.length, `${mine(gone).length} of ${gone.length} taken off, ${mine(kept).length} kept`);
    for (const all of [crew, await readAll(bo, e.id)]) {
      const got = all.filter((row) => row.kind === 'leave');
      assert.deepEqual(got.filter((row) => !row.deleted).map(keyOf), mine(kept));
      assert.deepEqual(got.filter((row) => row.deleted).map(keyOf), mine(gone));
      for (const row of got) assert.ok(row.deleted ? Number(row.seq) > rows && row.rev === DELETED : row.data.employeeId === 'emp_7', keyOf(row));
    }

    // The worst reader: a crew account with no records of its own, on a row linked to nobody, whose first page
    // within the crew window passes over the year's records, nearly none of them its own to read, before it fills
    // or ends. Timed once warm, as membership_reads.db.mjs times its reads, and held under 4 s, half of
    // PostgREST's 8 s statement limit.
    await addToRoster(db, e.owner, e.id, { first: 'Lee', last: 'Park' }, e.rows);
    const lee = await newMember(db, e, 'Lee', 'Park');
    const firstPage = async () => {
      const start = performance.now();
      const page = await read(lee, e.id, { after: 0, max: 500, since: reads[1][2] });
      return { page, ms: performance.now() - start };
    };
    const warm = await firstPage();
    const { page, ms } = await firstPage();
    t.diagnostic(`the first page within the crew window for a crew account with no records of its own: ${ms.toFixed(0)} ms (${warm.ms.toFixed(0)} ms the first time), ${page.length} rows`);
    assert.deepEqual(page.map(keyOf), warm.page.map(keyOf));
    assert.ok(page.length > 0 && page.length <= 500, `${page.length} rows`);
    assert.ok(!page.some((row) => ['shift', 'denied', 'leave'].includes(row.kind)), 'no time or leave: none is its own');
    assert.ok(ms < 4000, `the first page took ${ms.toFixed(0)} ms, over 4000 ms`);
  });
});
