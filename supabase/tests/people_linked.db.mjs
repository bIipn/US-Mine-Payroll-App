// What changes once a roster row names its person (migration 20261130000400; section 10 of
// docs/superpowers/specs/2026-11-30-records-reach-phones-design.md). Until it, the server went by the account
// that sent a record, never by the person the record is about:
//
//  * roster.employee_id is the app's id of the person a row is for, written by supervisors, one row for a person
//    in a company, and only for a person the company has; roster.person_from is from when the row's account reads
//    the time and leave about that person, set at a claim and cleared by a supervisor;
//  * read_company_records gives crew the leave, shifts and turned-down punches about their own person that first
//    reached the server at or after person_from, and the deletion of one; its window, and its link from a request
//    to the checklist or exam it was made from, take a record about the caller's person for the caller's own;
//  * push_records takes a member's work on an assigned request only from the sign-in of the person it is assigned
//    to, and a completion only in that person's name.
//
// Every one of those takes an unknown for a refusal: a row linked to nobody, a record that names nobody, a sender
// whose account was deleted.
//
// Made-up people, units and areas; the companies are "Test Pit A" to "Test Pit L". The records are in the shapes
// the app writes (sampleRecord).

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, describe, it } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { BAD_INPUT, migrationFiles, MIGRATIONS, newMember, NO_PRIVILEGE, refused, rosterRow, sampleRecord, startCompany, startDatabase } from './harness.mjs';
import { SUPABASE_STUB } from './supabase-stub.mjs';

const THIS_MIGRATION = '20261130000400_people_linked.sql';
const SEVEN = ['shift', 'denied', 'leave', 'inspection', 'opLog', 'exam', 'mrf'];
const DELETED = 'deleted';
const CHECK_VIOLATION = '23514';
const UNIQUE_VIOLATION = '23505';
const DAY = 86_400_000;
const HOUR = 3_600_000;

// The tests' own clock. A record is old when it happened, and was last written, before a window.
const NOW = Date.now();
const RECENT = NOW - DAY;
const OLD = NOW - 100 * DAY;
const SUPERVISOR_WINDOW = NOW - 70 * DAY;
const CREW_WINDOW = NOW - 7 * DAY;

// The people, by the id their records carry.
const PEOPLE = {
  emp_sam: ['Sam', 'Ortiz'],
  emp_riley: ['Riley J', 'Quinn'],
  emp_bo: ['Bo', 'Lark'],
  emp_avery: ['Avery', 'Quill'],
  emp_lee: ['Lee', 'Park'],
  emp_ana: ['Ana', 'Diaz'],
};

let db;

before(async () => {
  db = await startDatabase();
});
after(async () => {
  await db?.close();
});

// ---- Helpers ----------------------------------------------------------------------------------------

/** A record's version, as a phone makes it: 20 hex characters of a hash. */
const revOf = (record) => createHash('sha256').update(JSON.stringify(record)).digest('hex').slice(0, 20);

/** A change as changesToSend makes it: a null record is a deletion; base is the version the change was made from. */
function change(kind, id, record, base) {
  return { key: `${kind}:${id}`, kind, id, rev: record === null ? DELETED : revOf(record), ...(base ? { base } : null), record };
}

function push(account, companyId, changes) {
  return db.as(account).call('push_records', { company_id: companyId, changes: JSON.stringify(changes) });
}

/** Sends changes and checks every one was taken, and that each record of the seven kinds is in the shape the app writes. */
async function taken(account, companyId, changes) {
  const list = Array.isArray(changes) ? changes : [changes];
  for (const c of list) {
    if (c.record === null || !SEVEN.includes(c.kind)) continue;
    const [{ problem }] = await db.adminRows('select public.record_problem($1, $2, $3::jsonb) as problem', [c.kind, c.id, JSON.stringify(c.record)]);
    assert.equal(problem, null, `${c.key} is in the shape the app writes`);
  }
  const result = await push(account, companyId, list);
  assert.deepEqual(result.ignored, [], `set aside: ${JSON.stringify(result.ignored)}`);
  assert.equal(result.accepted.length, list.length);
  return changes;
}

async function snapshot(companyId) {
  return {
    records: await db.adminRows('select * from public.records where company_id = $1 order by kind, id', [companyId]),
    history: await db.adminRows('select * from public.record_history where company_id = $1 order by kind, id, version', [companyId]),
  };
}

/** Sends one change and checks it was set aside for `reason`, and that nothing was written. */
async function setAside(account, companyId, c, reason, what = c.key) {
  const before = await snapshot(companyId);
  const result = await push(account, companyId, [c]);
  assert.deepEqual(result.accepted, [], `${what} was taken`);
  assert.deepEqual(result.ignored, [{ key: c.key, rev: c.rev, reason }], what);
  assert.deepEqual(await snapshot(companyId), before, `${what}: nothing is written`);
}

/** One page of the read. */
function read(account, companyId, { after = 0, max = 500, since = null } = {}) {
  return db.as(account).callRows('read_company_records', { company_id: companyId, after, max, since });
}

/** Every page of the read, to an empty page, as a phone pages: its cursor is the last seq of each page. */
async function readAll(account, companyId, { since = null, max = 500 } = {}) {
  const rows = [];
  let cursor = 0;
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

const keyOf = (row) => `${row.kind}:${row.id}`;
const keysOf = (rows) => new Set(rows.map(keyOf));

/** The keys a reader gets, of the ones asked about, with no window and within `since`: the two must agree. */
async function gets(account, companyId, keys, since) {
  const whole = keysOf(await readAll(account, companyId));
  const windowed = keysOf(await readAll(account, companyId, { since }));
  const got = keys.filter((key) => whole.has(key));
  assert.deepEqual(keys.filter((key) => windowed.has(key)), got, `within ${since} as with no window`);
  return got;
}

/** As the owner: the row was last written at `at` (milliseconds), as if its last version had reached the server then. */
async function writtenAt(companyId, kind, id, at) {
  const { affectedRows } = await db.admin('update public.records set updated_at = to_timestamp($4 / 1000.0) where company_id = $1 and kind = $2 and id = $3', [companyId, kind, id, at]);
  assert.equal(affectedRows, 1, `${kind}:${id} is on the server`);
}

/** As the owner: the row first reached the server at `at`, a timestamp. */
async function firstReached(companyId, kind, id, at) {
  const { affectedRows } = await db.admin('update public.records set created_at = $4::timestamptz where company_id = $1 and kind = $2 and id = $3', [companyId, kind, id, at]);
  assert.equal(affectedRows, 1, `${kind}:${id} is on the server`);
}

async function stored(companyId, kind, id) {
  const [row] = await db.adminRows('select * from public.records where company_id = $1 and kind = $2 and id = $3', [companyId, kind, id]);
  return row;
}

// The four kinds, in the shape the phones read.
const personOf = (id, [firstName, lastName] = PEOPLE[id], extra = {}) => ({ id, firstName, lastName, role: 'employee', active: true, ...extra });
const unitOf = (id) => ({ id, unit: 'T-14', category: 'haul_truck', make: 'Made-up', model: 'HX 40', status: 'ready', meter: 1200, meterUnit: 'hrs' });

// The seven kinds, in the shapes the app writes, with no link to another record unless a test gives one.
const shiftOf = (id, employeeId, at, { open = false } = {}) =>
  sampleRecord('shift', id, { employeeId, clockIn: { at }, clockOut: open ? undefined : { at: at + 8 * HOUR }, lunches: [], breaks: [], mealNote: undefined, edits: undefined });
const deniedOf = (id, employeeId, at) => sampleRecord('denied', id, { employeeId, at });
const leaveOf = (id, employeeId, day) => sampleRecord('leave', id, { employeeId, day, at: day, enteredBy: 'emp_sam' });
const BAD_ORDER = [
  { itemId: 'tires', answer: 'ok' },
  { itemId: 'lights', answer: 'bo', note: 'Left headlight out.' },
];
/** A checklist that passed, or one with a Bad Order sent on the request `mrfId` names. */
const checklistOf = (id, employeeId, at, { mrfId } = {}) =>
  sampleRecord('inspection', id, {
    employeeId,
    startedAt: at - 300_000,
    submittedAt: at,
    answers: mrfId ? BAD_ORDER : [{ itemId: 'tires', answer: 'ok' }, { itemId: 'lights', answer: 'ok' }],
    result: mrfId ? 'defect' : 'pass',
    mrfId,
    decision: undefined,
    comments: undefined,
  });
/** A use of a unit made under a checklist, ended. */
const useOf = (id, employeeId, inspectionId, at) => sampleRecord('opLog', id, { employeeId, inspectionId, startAt: at, endAt: at + 8 * HOUR, endMeter: 1208 });
const OK_LINE = { id: 'row-1', label: 'Line one', guarding: 'ok', electrical: 'ok', access: 'ok' };
/** A pre shift exam: clear, or with a Bad Order line fixed the next day and sent on the request `mrfId` names. */
const examOf = (id, employeeId, at, { mrfId } = {}) =>
  sampleRecord('exam', id, {
    employeeId,
    startedAt: at - 600_000,
    submittedAt: at,
    rows: mrfId
      ? [OK_LINE, { id: 'row-2', label: 'Line two', guarding: 'bo', electrical: 'ok', access: 'ok', note: 'Guard off the belt.', fixed: { at: at + DAY, by: 'emp_lee', note: 'Guard back on.' }, mrfId }]
      : [OK_LINE],
    conditions: [{ id: 'cond-1', answer: 'ok' }],
  });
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
/** The request assigned to someone by a supervisor. */
const assigned = (request, to, at = request.createdAt + HOUR) => ({ ...request, assignedTo: to, history: [...request.history, { at, by: 'emp_sam', status: 'open', assignedTo: to }] });
/** The request with the work started. */
const started = (request, by, at = request.createdAt + 2 * HOUR) => ({ ...request, status: 'in_progress', history: [...request.history, { at, by, status: 'in_progress' }] });
/** The request completed, as completeMrf writes it: `by` enters it, in the name `completedBy`. */
const completed = (request, by, { completedBy = by, at = request.createdAt + DAY } = {}) => ({
  ...request,
  status: 'completed',
  completedAt: at,
  ...(completedBy ? { completedBy } : null),
  timeSpent: 50,
  remarks: 'Fixed.',
  history: [...request.history, { at, by, status: 'completed', note: 'Fixed.' }],
});

/** As a supervisor, through the API: the row is linked to a person, or with null to nobody. */
function link(supervisor, rowId, employeeId) {
  return db.as(supervisor).affected('update public.roster set employee_id = $2 where id = $1', [rowId, employeeId]);
}

/**
 * A company Sam Ortiz starts, with `crew` on its roster, each with an account of their own, and a person in
 * the app for everyone. Each row is linked to its person, but for those in `unlinked`. `as` maps the id a
 * person's records carry (emp_sam, ...) to their account.
 */
async function crewOf(name, { crew = ['emp_riley', 'emp_bo', 'emp_avery'], unlinked = [] } = {}) {
  const company = await startCompany(db, { name, state: 'NV', roster: crew.map((person) => ({ first: PEOPLE[person][0], last: PEOPLE[person][1] })) });
  const as = { emp_sam: company.owner };
  for (const person of crew) as[person] = await newMember(db, company, ...PEOPLE[person]);
  const people = ['emp_sam', ...crew];
  await taken(company.owner, company.id, people.map((person) => change('employee', person, personOf(person))));
  for (const person of people) {
    if (!unlinked.includes(person)) assert.equal(await link(company.owner, company.rows[PEOPLE[person].join(' ')], person), 1, person);
  }
  return { ...company, as };
}

const rowOf = (company, person) => company.rows[PEOPLE[person].join(' ')];

/**
 * A database as it is before this migration, as the backfill test below builds one: the stand-ins and every
 * migration before it. `apply` applies this migration and every one after it. Close `pg` when done.
 */
async function beforeThisMigration() {
  const pg = new PGlite();
  await pg.exec(SUPABASE_STUB);
  const files = await migrationFiles();
  const at = files.indexOf(THIS_MIGRATION);
  assert.ok(at > 0, `${THIS_MIGRATION} is a migration`);
  const run = async (file) => pg.exec(await readFile(new URL(file, MIGRATIONS), 'utf8'));
  for (const file of files.slice(0, at)) await run(file);
  return {
    pg,
    apply: async () => {
      for (const file of files.slice(at)) await run(file);
    },
  };
}

/** As the backfill test writes them: an account, and a row on a roster, claimed when the account is given. */
async function accountIn(pg, who, { deleted = false, banned = false } = {}) {
  const id = randomUUID();
  await pg.query(
    `insert into auth.users (id, email, email_confirmed_at, deleted_at, banned_until)
     values ($1, $2, now(), case when $3::boolean then now() end, case when $4::boolean then now() + interval '30 days' end)`,
    [id, `${who}@example.test`, deleted, banned],
  );
  return id;
}
async function rowIn(pg, company, [first, last], { role = 'employee', user = null } = {}) {
  const { rows } = await pg.query(
    `insert into public.roster (company_id, first_name, last_name, role, active, user_id, claimed_at)
     values ($1, $2, $3, $4, true, $5, case when $5::uuid is not null then now() end) returning id`,
    [company, first, last, role, user],
  );
  return rows[0].id;
}

// ---- The columns ------------------------------------------------------------------------------------------

describe('the link from a roster row to its person', () => {
  it('fills the link by exact name where exactly one live person has it, and leaves the rest', async () => {
    // A database as it is before this migration, with rows and people written the way they are there.
    const pg = new PGlite();
    try {
      await pg.exec(SUPABASE_STUB);
      const files = await migrationFiles();
      const at = files.indexOf(THIS_MIGRATION);
      assert.ok(at > 0, `${THIS_MIGRATION} is a migration`);
      const apply = async (file) => pg.exec(await readFile(new URL(file, MIGRATIONS), 'utf8'));
      for (const file of files.slice(0, at)) await apply(file);

      const a = randomUUID();
      const b = randomUUID();
      const account = {};
      for (const who of ['sam', 'riley', 'avery', 'ana']) {
        account[who] = randomUUID();
        await pg.query('insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())', [account[who], `${who}@example.test`]);
      }
      await pg.query("insert into public.companies (id, name, join_code, state) values ($1, 'Test Pit A', 'ABCDEFGH', 'NV'), ($2, 'Test Pit B', 'ABCDEFGJ', 'NV')", [a, b]);
      const claimed = '2026-10-05T14:30:00.000Z';
      const row = {};
      const onRoster = async (key, company, [first, last], { role = 'employee', user = null, active = true } = {}) => {
        const { rows } = await pg.query(
          `insert into public.roster (company_id, first_name, last_name, role, active, user_id, claimed_at)
           values ($1, $2, $3, $4, $5, $6, case when $6::uuid is not null then $7::timestamptz end) returning id`,
          [company, first, last, role, active, user, claimed],
        );
        row[key] = rows[0].id;
      };
      await onRoster('sam', a, PEOPLE.emp_sam, { role: 'supervisor', user: account.sam });
      await onRoster('riley', a, PEOPLE.emp_riley, { user: account.riley });
      await onRoster('bo', a, PEOPLE.emp_bo);
      await onRoster('ana', a, PEOPLE.emp_ana);
      await onRoster('avery', a, PEOPLE.emp_avery, { user: account.avery, active: false });
      await onRoster('lee', a, PEOPLE.emp_lee);
      await onRoster('lee again', a, PEOPLE.emp_lee);
      await onRoster('b ana', b, PEOPLE.emp_ana, { role: 'supervisor', user: account.ana });
      await onRoster('b riley', b, PEOPLE.emp_riley);
      await onRoster('b bo', b, PEOPLE.emp_bo);
      await onRoster('b sam', b, PEOPLE.emp_sam);

      let seq = 0;
      const person = async (company, id, name, { deleted = false } = {}) => {
        seq += 1;
        await pg.query(
          `insert into public.records (company_id, kind, id, rev, data, deleted, seq, created_by, created_by_supervisor, updated_by)
           values ($1, 'employee', $2, $3, $4, $5, $6, $7, true, $7)`,
          [company, id, deleted ? DELETED : `v${seq}`, JSON.stringify(deleted ? {} : personOf(id, name)), deleted, seq, account.sam],
        );
      };
      // In A: one live person each for Sam, Riley and Bo, and a unit that holds Bo's name too; two people for Ana;
      // Avery's taken off the phones; and one for Lee, who has two rows.
      await person(a, 'emp_sam', PEOPLE.emp_sam);
      await person(a, 'emp_riley', PEOPLE.emp_riley);
      await person(a, 'emp_bo', PEOPLE.emp_bo);
      await person(a, 'emp_ana', PEOPLE.emp_ana);
      await person(a, 'emp_ana_2', PEOPLE.emp_ana);
      await person(a, 'emp_avery', PEOPLE.emp_avery, { deleted: true });
      await person(a, 'emp_lee', PEOPLE.emp_lee);
      seq += 1;
      await pg.query(
        `insert into public.records (company_id, kind, id, rev, data, seq, created_by, created_by_supervisor, updated_by)
         values ($1, 'equipment', 'eq_1', 'v', $2, $3, $4, true, $4)`,
        [a, JSON.stringify({ ...unitOf('eq_1'), firstName: 'Bo', lastName: 'Lark' }), seq, account.sam],
      );
      // In B: Ana, the same id as A's; Riley written without the middle initial; Bo in other capitals; and nobody
      // for Sam, whose person is A's.
      await person(b, 'emp_ana', PEOPLE.emp_ana);
      await person(b, 'emp_riley', ['Riley', 'Quinn']);
      await person(b, 'emp_bo', ['BO', 'LARK']);

      for (const file of files.slice(at)) await apply(file);

      const { rows } = await pg.query('select id, employee_id, person_from, claimed_at, user_id from public.roster');
      const now = Object.fromEntries(rows.map((r) => [r.id, r]));
      const linked = Object.fromEntries(Object.entries(row).map(([key, id]) => [key, now[id].employee_id]));
      assert.deepEqual(linked, {
        sam: 'emp_sam',
        riley: 'emp_riley',
        bo: 'emp_bo',
        ana: null,
        avery: null,
        lee: null,
        'lee again': null,
        'b ana': 'emp_ana',
        'b riley': null,
        'b bo': null,
        'b sam': null,
      });
      // From when each account reads about its person: from its claim, and nothing for a row nobody holds.
      for (const [key, id] of Object.entries(row)) {
        const r = now[id];
        if (r.user_id) assert.equal(new Date(r.person_from).toISOString(), claimed, key);
        else assert.equal(r.person_from, null, key);
        assert.deepEqual(r.person_from, r.claimed_at, key);
      }
    } finally {
      await pg.close();
    }
  });

  for (const [how, gone] of [
    ['soft-deleted', { deleted: true }],
    ['banned', { banned: true }],
  ]) {
    it(`applies on a company whose only supervisor's account Supabase Auth ${how}, and changes no role, active or account`, async () => {
      const { pg, apply } = await beforeThisMigration();
      try {
        // Test Pit A's only supervisor, Sam, can no longer sign in: rows the last-supervisor guard refuses any statement
        // to touch. Test Pit B is as a company should be. Each has a crew member with an account, and a person in the
        // app for everyone, so both of the migration's updates touch every row.
        const a = randomUUID();
        const b = randomUUID();
        await pg.query("insert into public.companies (id, name, join_code, state) values ($1, 'Test Pit A', 'ABCDEFGH', 'NV'), ($2, 'Test Pit B', 'ABCDEFGJ', 'NV')", [a, b]);
        const row = {
          sam: await rowIn(pg, a, PEOPLE.emp_sam, { role: 'supervisor', user: await accountIn(pg, 'sam', gone) }),
          riley: await rowIn(pg, a, PEOPLE.emp_riley, { user: await accountIn(pg, 'riley') }),
          ana: await rowIn(pg, b, PEOPLE.emp_ana, { role: 'supervisor', user: await accountIn(pg, 'ana') }),
          bo: await rowIn(pg, b, PEOPLE.emp_bo, { user: await accountIn(pg, 'bo') }),
        };
        for (const [seq, [company, person]] of [[a, 'emp_sam'], [a, 'emp_riley'], [b, 'emp_ana'], [b, 'emp_bo']].entries()) {
          await pg.query(
            `insert into public.records (company_id, kind, id, rev, data, seq, created_by_supervisor)
             values ($1, 'employee', $2, $3, $4, $5, true)`,
            [company, person, `v${seq + 1}`, JSON.stringify(personOf(person)), seq + 1],
          );
        }
        const held = async () => (await pg.query('select id, company_id, role, active, user_id, claimed_at from public.roster order by id')).rows;
        const before = await held();

        await apply();

        // Each row linked to its person and read from its claim, in Test Pit A as in Test Pit B.
        const { rows } = await pg.query('select id, employee_id, person_from, claimed_at from public.roster');
        const now = Object.fromEntries(rows.map((r) => [r.id, r]));
        assert.deepEqual(Object.fromEntries(Object.entries(row).map(([key, id]) => [key, now[id].employee_id])), { sam: 'emp_sam', riley: 'emp_riley', ana: 'emp_ana', bo: 'emp_bo' });
        for (const [key, id] of Object.entries(row)) {
          assert.ok(now[id].person_from instanceof Date, key);
          assert.deepEqual(now[id].person_from, now[id].claimed_at, key);
        }
        // No role, active or account changed, so no company has fewer supervisors who can sign in than it had.
        assert.deepEqual(await held(), before);
      } finally {
        await pg.close();
      }
    });
  }

  it('leaves the last-supervisor guard on: after it, a change that leaves a company no supervisor who can sign in is refused', async () => {
    const { pg, apply } = await beforeThisMigration();
    try {
      const c = randomUUID();
      await pg.query("insert into public.companies (id, name, join_code, state) values ($1, 'Test Pit C', 'ABCDEFGH', 'NV')", [c]);
      const avery = await rowIn(pg, c, PEOPLE.emp_avery, { role: 'supervisor', user: await accountIn(pg, 'avery') });
      await rowIn(pg, c, PEOPLE.emp_lee, { user: await accountIn(pg, 'lee') });
      await apply();
      for (const write of ['set active = false', "set role = 'employee'"]) {
        await refused(pg.query(`update public.roster ${write} where id = $1`, [avery]), CHECK_VIOLATION, /^A company must keep at least one active supervisor with an account\.$/);
      }
      assert.deepEqual((await pg.query('select role, active from public.roster where id = $1', [avery])).rows, [{ role: 'supervisor', active: true }]);
    } finally {
      await pg.close();
    }
  });

  it('tells PostgREST to reload its schema once it is applied, so the API serves the new columns', async () => {
    const { pg, apply } = await beforeThisMigration();
    try {
      const heard = [];
      await pg.listen('pgrst', (payload) => heard.push(payload));
      await apply();
      assert.deepEqual(heard, ['reload schema']);
    } finally {
      await pg.close();
    }
  });

  it('a supervisor links a row to a live person of the company; crew cannot; one row per person', async () => {
    const a = await crewOf('Test Pit A', { crew: ['emp_riley', 'emp_bo'], unlinked: ['emp_sam', 'emp_riley', 'emp_bo'] });
    const b = await crewOf('Test Pit B', { crew: [], unlinked: ['emp_sam'] });
    const boss = a.owner;
    // More people in the app: Lee and Ana in A, one of them then taken off the phones; another person in B only.
    const [, ana] = await taken(boss, a.id, [change('employee', 'emp_lee', personOf('emp_lee')), change('employee', 'emp_ana', personOf('emp_ana')), change('equipment', 'eq_1', unitOf('eq_1'))]);
    await taken(boss, a.id, change('employee', 'emp_ana', null, ana.rev));
    await taken(b.owner, b.id, change('employee', 'emp_elsewhere', personOf('emp_elsewhere', PEOPLE.emp_avery)));

    // A supervisor links a row, and adds one already linked.
    assert.equal(await link(boss, rowOf(a, 'emp_riley'), 'emp_riley'), 1);
    assert.equal((await rosterRow(db, rowOf(a, 'emp_riley'))).employee_id, 'emp_riley');
    const [added] = await db.as(boss).rows("insert into public.roster (company_id, first_name, last_name, employee_id) values ($1, 'Lee', 'Park', 'emp_lee') returning id, employee_id, person_from", [a.id]);
    assert.deepEqual({ employee_id: added.employee_id, person_from: added.person_from }, { employee_id: 'emp_lee', person_from: null });

    // Only to a person the company has: not one nobody has, one taken off the phones, another company's, or a
    // record of another kind.
    for (const id of ['emp_nobody', 'emp_ana', 'emp_elsewhere', 'eq_1']) {
      await refused(link(boss, rowOf(a, 'emp_bo'), id), BAD_INPUT, /^No such person in this company\.$/);
      await refused(
        db.as(boss).query("insert into public.roster (company_id, first_name, last_name, employee_id) values ($1, 'Avery', 'Quill', $2)", [a.id, id]),
        BAD_INPUT,
        /^No such person in this company\.$/,
      );
    }
    // An id is a record's id: 1 to 120 characters, with no control characters.
    for (const id of ['', 'e'.repeat(121), 'emp_\u0007bo']) await refused(link(boss, rowOf(a, 'emp_bo'), id), CHECK_VIOLATION, /roster_employee_id_format/);
    // One row for a person.
    await refused(link(boss, rowOf(a, 'emp_bo'), 'emp_riley'), UNIQUE_VIOLATION, /roster_one_row_per_person/);
    assert.equal((await rosterRow(db, rowOf(a, 'emp_bo'))).employee_id, null);
    assert.equal(await link(boss, rowOf(a, 'emp_bo'), 'emp_bo'), 1);

    // Crew read both columns on their own row, and write neither, on their own row or anyone's.
    const riley = db.as(a.as.emp_riley);
    const [own] = await riley.rows('select employee_id, person_from, claimed_at from public.roster where user_id = $1', [a.as.emp_riley]);
    assert.equal(own.employee_id, 'emp_riley');
    assert.ok(own.person_from instanceof Date);
    assert.deepEqual(own.person_from, own.claimed_at);
    const rosterNow = () => db.adminRows('select * from public.roster where company_id = $1 order by id', [a.id]);
    const before = await rosterNow();
    for (const target of [rowOf(a, 'emp_riley'), rowOf(a, 'emp_bo'), added.id]) {
      assert.equal(await riley.affected("update public.roster set employee_id = 'emp_sam' where id = $1", [target]), 0);
      assert.equal(await riley.affected('update public.roster set employee_id = null where id = $1', [target]), 0);
      assert.equal(await riley.affected('update public.roster set person_from = null where id = $1', [target]), 0);
    }
    // Nor does another company's supervisor.
    assert.equal(await link(b.owner, rowOf(a, 'emp_bo'), 'emp_sam'), 0);
    assert.equal(await db.as(b.owner).affected('update public.roster set person_from = null where id = $1', [rowOf(a, 'emp_bo')]), 0);
    // Whether a company has a person is told to nobody its policies turn away: a row's person is looked at only
    // once the write is let through. So the answer is the same for a person the company has and for one it does
    // not, to its crew, to another company's supervisor and to an account in no company.
    const outsider = await db.newAccount('outsider');
    for (const account of [a.as.emp_riley, b.owner, outsider]) {
      for (const id of ['emp_sam', 'emp_nobody']) {
        await refused(
          db.as(account).query("insert into public.roster (company_id, first_name, last_name, employee_id) values ($1, 'Avery', 'Quill', $2)", [a.id, id]),
          NO_PRIVILEGE,
          /row-level security/,
        );
      }
    }
    assert.deepEqual(await rosterNow(), before);

    // A row is unlinked again, and a row whose person was since taken off the phones is still changed.
    assert.equal(await link(boss, rowOf(a, 'emp_bo'), null), 1);
    assert.equal((await rosterRow(db, rowOf(a, 'emp_bo'))).employee_id, null);
    const lee = await stored(a.id, 'employee', 'emp_lee');
    await taken(boss, a.id, change('employee', 'emp_lee', null, lee.rev));
    assert.equal(await db.as(boss).affected("update public.roster set title = 'Mechanic' where id = $1", [added.id]), 1);
    assert.deepEqual(await db.adminRows('select title, employee_id from public.roster where id = $1', [added.id]), [{ title: 'Mechanic', employee_id: 'emp_lee' }]);
  });

  it('a claim sets person_from; a supervisor clearing it shows earlier hours', async () => {
    const c = await startCompany(db, { name: 'Test Pit C', state: 'NV', roster: [{ first: 'Riley J', last: 'Quinn' }, { first: 'Bo', last: 'Lark' }] });
    const boss = c.owner;
    const rileyRow = c.rows['Riley J Quinn'];
    await taken(boss, c.id, [change('employee', 'emp_riley', personOf('emp_riley')), change('employee', 'emp_sam', personOf('emp_sam'))]);
    assert.equal(await link(boss, rileyRow, 'emp_riley'), 1);
    // The hours a supervisor entered for Riley before anyone held the row: they reached the server two hours ago.
    const ago = (ms) => new Date(NOW - ms).toISOString();
    const entered = await taken(boss, c.id, [change('shift', 'sh_before', shiftOf('sh_before', 'emp_riley', RECENT)), change('leave', 'lv_before', leaveOf('lv_before', 'emp_riley', RECENT))]);
    for (const e of entered) await firstReached(c.id, e.kind, e.id, ago(2 * HOUR));
    const earlier = ['shift:sh_before', 'leave:lv_before'];

    // Nobody holds the row: nothing to read from. The supervisor's own row was claimed as the company started.
    assert.equal((await rosterRow(db, rileyRow)).person_from, null);
    const ownRow = await rosterRow(db, c.ownRow);
    assert.ok(ownRow.claimed_at instanceof Date);
    assert.deepEqual(ownRow.person_from, ownRow.claimed_at);

    // A claim: from then on.
    const first = await newMember(db, c, 'Riley', 'Quinn');
    const claimed = await rosterRow(db, rileyRow);
    assert.equal(claimed.user_id, first);
    assert.ok(claimed.claimed_at instanceof Date);
    assert.deepEqual(claimed.person_from, claimed.claimed_at);
    assert.deepEqual(await gets(first, c.id, earlier, CREW_WINDOW), [], 'nothing of the person from before the claim');
    // What reaches the server from the claim on comes. (The claim is put an hour back, and this half an hour
    // back, so that the tests' order in time does not hang on the clock's ticks.)
    await db.admin("update public.roster set claimed_at = claimed_at - interval '1 hour', person_from = person_from - interval '1 hour' where id = $1", [rileyRow]);
    const moved = await rosterRow(db, rileyRow);
    assert.deepEqual([moved.person_from, moved.claimed_at.getTime()], [moved.claimed_at, claimed.claimed_at.getTime() - HOUR]);
    await taken(boss, c.id, change('leave', 'lv_after', leaveOf('lv_after', 'emp_riley', RECENT)));
    await firstReached(c.id, 'leave', 'lv_after', ago(HOUR / 2));
    assert.deepEqual(await gets(first, c.id, [...earlier, 'leave:lv_after'], CREW_WINDOW), ['leave:lv_after']);

    // Show earlier hours: a supervisor clears it, and the same account reads all of the person's.
    assert.equal(await db.as(boss).affected('update public.roster set person_from = null where id = $1', [rileyRow]), 1);
    assert.equal((await rosterRow(db, rileyRow)).person_from, null);
    assert.deepEqual(await gets(first, c.id, [...earlier, 'leave:lv_after'], CREW_WINDOW), [...earlier, 'leave:lv_after']);

    // The row is let go and another account takes it: from its own claim on, whatever was cleared before.
    await db.as(boss).call('release_roster_claim', { roster_id: rileyRow });
    const released = await rosterRow(db, rileyRow);
    assert.deepEqual({ user_id: released.user_id, employee_id: released.employee_id }, { user_id: null, employee_id: 'emp_riley' });
    const second = await newMember(db, c, 'Riley', 'Quinn');
    const again = await rosterRow(db, rileyRow);
    assert.equal(again.user_id, second);
    assert.deepEqual(again.person_from, again.claimed_at);
    assert.ok(again.person_from > moved.person_from, 'from the second claim');
    assert.deepEqual(await gets(second, c.id, [...earlier, 'leave:lv_after'], CREW_WINDOW), []);

    // A row a supervisor writes for other reasons keeps it.
    assert.equal(await db.as(boss).affected("update public.roster set title = 'Crusher' where id = $1", [rileyRow]), 1);
    assert.deepEqual((await rosterRow(db, rileyRow)).person_from, again.person_from);
  });
});

// ---- What crew read about their own person ------------------------------------------------------------------

describe('read_company_records, by the person', () => {
  it("crew read the leave and time about their own person that reached the server after person_from, and nobody else's", async () => {
    const d = await crewOf('Test Pit D', { unlinked: ['emp_avery'] });
    const boss = d.owner;
    const { emp_riley: riley, emp_bo: bo, emp_avery: avery } = d.as;
    // From when Riley's account reads about Riley, set by a supervisor; and three records of each kind about Riley
    // that a supervisor's account sent: one that first reached the server a millisecond before, one then, one after.
    const from = NOW - 10 * DAY;
    const iso = (ms) => new Date(ms).toISOString();
    assert.equal(await db.as(boss).affected('update public.roster set person_from = $2 where id = $1', [rowOf(d, 'emp_riley'), iso(from)]), 1);
    const sides = [['before', from - 1], ['at', from], ['after', from + 1]];
    const about = (person) =>
      sides.flatMap(([side]) => [
        change('leave', `lv_${person}_${side}`, leaveOf(`lv_${person}_${side}`, `emp_${person}`, RECENT)),
        change('shift', `sh_${person}_${side}`, shiftOf(`sh_${person}_${side}`, `emp_${person}`, RECENT)),
        change('denied', `dn_${person}_${side}`, deniedOf(`dn_${person}_${side}`, `emp_${person}`, RECENT)),
      ]);
    const sent = await taken(boss, d.id, [...about('riley'), ...about('bo'), ...about('avery'), ...about('sam')]);
    for (const c of sent) await firstReached(d.id, c.kind, c.id, iso(sides.find(([side]) => c.id.endsWith(`_${side}`))[1]));
    // The time each of the crew sent from their own account, which first reached the server before either date.
    const own = await taken(riley, d.id, [change('shift', 'sh_riley_own', shiftOf('sh_riley_own', 'emp_riley', RECENT)), change('denied', 'dn_riley_own', deniedOf('dn_riley_own', 'emp_riley', RECENT))]);
    for (const c of own) await firstReached(d.id, c.kind, c.id, iso(from - DAY));
    await taken(avery, d.id, change('shift', 'sh_avery_own', shiftOf('sh_avery_own', 'emp_avery', RECENT)));

    const all = [...sent, ...own].map((c) => c.key).concat('shift:sh_avery_own');
    const aboutFrom = (person, which) => which.flatMap((side) => [`leave:lv_${person}_${side}`, `shift:sh_${person}_${side}`, `denied:dn_${person}_${side}`]);

    // Riley: what is about Riley from the date on, and what Riley's own account sent, whenever.
    assert.deepEqual(new Set(await gets(riley, d.id, all, CREW_WINDOW)), new Set([...aboutFrom('riley', ['at', 'after']), 'shift:sh_riley_own', 'denied:dn_riley_own']));
    // Bo, claimed moments ago: everything about Bo first reached the server long before, so none of it.
    assert.deepEqual(await gets(bo, d.id, all, CREW_WINDOW), []);
    // Avery's row names nobody: only what Avery's own account sent, as before, and no leave at all.
    assert.deepEqual(await gets(avery, d.id, all, CREW_WINDOW), ['shift:sh_avery_own']);
    // A supervisor reads everyone's, as before.
    assert.deepEqual(await gets(boss, d.id, all, SUPERVISOR_WINDOW), all);

    // Show earlier hours for Bo: all of Bo's, and still nobody else's. Riley's stay as they were.
    assert.equal(await db.as(boss).affected('update public.roster set person_from = null where id = $1', [rowOf(d, 'emp_bo')]), 1);
    assert.deepEqual(new Set(await gets(bo, d.id, all, CREW_WINDOW)), new Set(aboutFrom('bo', ['before', 'at', 'after'])));
    assert.deepEqual(new Set(await gets(riley, d.id, all, CREW_WINDOW)), new Set([...aboutFrom('riley', ['at', 'after']), 'shift:sh_riley_own', 'denied:dn_riley_own']));
    // Reading their own hours gives crew no payroll ID, their own included.
    const person = await stored(d.id, 'employee', 'emp_bo');
    await taken(boss, d.id, change('employee', 'emp_bo', personOf('emp_bo', PEOPLE.emp_bo, { payrollId: '004417' }), person.rev));
    for (const reader of [riley, bo, avery]) assert.doesNotMatch(JSON.stringify(await readAll(reader, d.id)), /payrollId|004417/);
    assert.match(JSON.stringify(await readAll(boss, d.id)), /"payrollId":"004417"/);

    // Linking Avery brings Avery's from the claim on; unlinking takes them away again.
    assert.equal(await link(boss, rowOf(d, 'emp_avery'), 'emp_avery'), 1);
    assert.deepEqual(await gets(avery, d.id, all, CREW_WINDOW), ['shift:sh_avery_own']);
    assert.equal(await db.as(boss).affected('update public.roster set person_from = null where id = $1', [rowOf(d, 'emp_avery')]), 1);
    assert.deepEqual(new Set(await gets(avery, d.id, all, CREW_WINDOW)), new Set([...aboutFrom('avery', ['before', 'at', 'after']), 'shift:sh_avery_own']));
    assert.equal(await link(boss, rowOf(d, 'emp_avery'), null), 1);
    assert.deepEqual(await gets(avery, d.id, all, CREW_WINDOW), ['shift:sh_avery_own']);
  });

  it("a record that names nobody is nobody's, and a row linked to nobody matches no record", async () => {
    const e = await crewOf('Test Pit E', { crew: ['emp_riley', 'emp_avery'], unlinked: ['emp_avery'] });
    const boss = e.owner;
    assert.equal(await db.as(boss).affected('update public.roster set person_from = null where id = $1', [rowOf(e, 'emp_riley')]), 1);
    assert.equal((await rosterRow(db, rowOf(e, 'emp_avery'))).employee_id, null);
    // Rows no phone sends, so written straight into the table: time and leave that name no person, or name one
    // in a way that is not an id, some from an account that is gone, and a deleted leave with no version before.
    const without = (record, field) => {
      const copy = { ...record };
      delete copy[field];
      return copy;
    };
    const [{ seq: last }] = await db.adminRows('select seq from public.record_counters where company_id = $1', [e.id]);
    const rows = [
      ['leave', 'lv_none', without(leaveOf('lv_none', 'x', RECENT), 'employeeId'), boss],
      ['leave', 'lv_null', { ...leaveOf('lv_null', 'x', RECENT), employeeId: null }, boss],
      ['shift', 'sh_none', without(shiftOf('sh_none', 'x', RECENT), 'employeeId'), null],
      ['shift', 'sh_null', { ...shiftOf('sh_null', 'x', RECENT), employeeId: null }, null],
      ['denied', 'dn_none', without(deniedOf('dn_none', 'x', RECENT), 'employeeId'), null],
      ['denied', 'dn_list', { ...deniedOf('dn_list', 'x', RECENT), employeeId: ['emp_riley'] }, boss],
      ['leave', 'lv_gone', null, boss],
    ];
    for (const [i, [kind, id, data, sender]] of rows.entries()) {
      await db.admin(
        `insert into public.records (company_id, kind, id, rev, data, deleted, seq, created_by, created_by_supervisor, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $8)`,
        [e.id, kind, id, data ? `v${i}` : DELETED, JSON.stringify(data ?? {}), !data, Number(last) + i + 1, sender, sender !== null],
      );
    }
    await db.admin('update public.record_counters set seq = $2 where company_id = $1', [e.id, Number(last) + rows.length]);
    const keys = rows.map(([kind, id]) => `${kind}:${id}`);

    for (const reader of [e.as.emp_riley, e.as.emp_avery]) assert.deepEqual(await gets(reader, e.id, keys, CREW_WINDOW), []);
    assert.deepEqual(await gets(boss, e.id, keys, SUPERVISOR_WINDOW), keys);
  });

  it("records about a person whose sending account was deleted are read by that person's sign-in, and by no other", async () => {
    const f = await crewOf('Test Pit F', { crew: ['emp_bo', 'emp_riley', 'emp_avery'], unlinked: ['emp_avery'] });
    const boss = f.owner;
    const firstBo = f.as.emp_bo;
    const sent = await taken(firstBo, f.id, [change('shift', 'sh_bo', shiftOf('sh_bo', 'emp_bo', RECENT)), change('denied', 'dn_bo', deniedOf('dn_bo', 'emp_bo', RECENT))]);
    const keys = sent.map((c) => c.key);
    for (const c of sent) await firstReached(f.id, c.kind, c.id, new Date(NOW - HOUR).toISOString());

    // Bo's sign-in is deleted. The records stay, with nothing on them to say which account sent them, and the
    // row keeps its person.
    await db.admin('delete from auth.users where id = $1', [firstBo]);
    assert.deepEqual(await db.adminRows("select id, created_by from public.records where company_id = $1 and id in ('sh_bo', 'dn_bo') order by id", [f.id]), [
      { id: 'dn_bo', created_by: null },
      { id: 'sh_bo', created_by: null },
    ]);
    const letGo = await rosterRow(db, rowOf(f, 'emp_bo'));
    assert.deepEqual({ user_id: letGo.user_id, employee_id: letGo.employee_id }, { user_id: null, employee_id: 'emp_bo' });

    // Bo signs in anew: nothing from before this claim, until a supervisor shows the earlier hours.
    const bo = await newMember(db, f, 'Bo', 'Lark');
    assert.deepEqual(await gets(bo, f.id, keys, CREW_WINDOW), []);
    assert.equal(await db.as(boss).affected('update public.roster set person_from = null where id = $1', [rowOf(f, 'emp_bo')]), 1);
    assert.deepEqual(await gets(bo, f.id, keys, CREW_WINDOW), keys);
    // Nobody else's sign-in reads them: one linked to another person, or to nobody, though a deleted sender is
    // nobody too.
    for (const reader of [f.as.emp_riley, f.as.emp_avery]) assert.deepEqual(await gets(reader, f.id, keys, CREW_WINDOW), []);
    assert.deepEqual(await gets(boss, f.id, keys, SUPERVISOR_WINDOW), keys);

    // Reading them is not owning them: the new sign-in changes nothing on a shift the old one sent.
    const shift = await stored(f.id, 'shift', 'sh_bo');
    await setAside(bo, f.id, change('shift', 'sh_bo', { ...shift.data, mealNote: 'worked_through' }, shift.rev), 'not_yours');
  });

  it("gives a shift about the linked person that another crew account sent only once it is closed, and one a supervisor's account sent open or closed", async () => {
    const l = await crewOf('Test Pit L', { crew: ['emp_riley', 'emp_bo'] });
    const boss = l.owner;
    const { emp_riley: riley, emp_bo: bo } = l.as;
    // Bo's earlier hours shown, so that what comes about Bo does not hang on when Bo's row was claimed.
    assert.equal(await db.as(boss).affected('update public.roster set person_from = null where id = $1', [rowOf(l, 'emp_bo')]), 1);
    // From long ago, and written then, so that within a window each comes for being about Bo or not at all. Riley's
    // account sends an open shift and a turned-down punch that name Bo, the office an open shift that names Bo, and
    // Bo's own account an open shift of Bo's.
    const old = async (account, changes) => {
      const sent = await taken(account, l.id, changes);
      for (const c of Array.isArray(sent) ? sent : [sent]) await writtenAt(l.id, c.kind, c.id, OLD);
      return sent;
    };
    const [open] = await old(riley, [change('shift', 'sh_riley_sent', shiftOf('sh_riley_sent', 'emp_bo', OLD, { open: true })), change('denied', 'dn_riley_sent', deniedOf('dn_riley_sent', 'emp_bo', OLD))]);
    await old(boss, change('shift', 'sh_office_sent', shiftOf('sh_office_sent', 'emp_bo', OLD, { open: true })));
    await old(bo, change('shift', 'sh_bo_own', shiftOf('sh_bo_own', 'emp_bo', OLD, { open: true })));
    const keys = ['shift:sh_riley_sent', 'denied:dn_riley_sent', 'shift:sh_office_sent', 'shift:sh_bo_own'];

    // Open, Riley's shift is not Bo's to hold: Bo's phone would take it for Bo's own, refuse Bo's clock-in and hold
    // Bo's clock-out on it. The office's comes open, and so does Bo's own, as before.
    assert.deepEqual(await gets(bo, l.id, keys, CREW_WINDOW), ['denied:dn_riley_sent', 'shift:sh_office_sent', 'shift:sh_bo_own']);
    // Riley's account still reads what it sent, and a supervisor, with no window, all of it.
    assert.deepEqual(await gets(riley, l.id, keys, CREW_WINDOW), ['shift:sh_riley_sent', 'denied:dn_riley_sent']);
    const office = keysOf(await readAll(boss, l.id));
    assert.deepEqual(keys.filter((key) => office.has(key)), keys);

    // Closed, it comes.
    const closed = await old(riley, change('shift', 'sh_riley_sent', { ...open.record, clockOut: { at: OLD + 8 * HOUR } }, open.rev));
    assert.deepEqual(await gets(bo, l.id, keys, CREW_WINDOW), keys);

    // And the office taking it off reaches Bo's phone, which holds it: a deletion holds no shift.
    await taken(boss, l.id, change('shift', 'sh_riley_sent', null, closed.rev));
    for (const since of [null, CREW_WINDOW]) {
      const row = (await readAll(bo, l.id, { since })).find((r) => keyOf(r) === 'shift:sh_riley_sent');
      assert.deepEqual({ deleted: row?.deleted, rev: row?.rev, data: row?.data }, { deleted: true, rev: DELETED, data: {} }, `since ${since}`);
    }
  });

  it('a member receives the deletion of leave that named them', async () => {
    const g = await crewOf('Test Pit G', { unlinked: ['emp_avery'] });
    const boss = g.owner;
    const { emp_riley: riley, emp_bo: bo, emp_avery: avery } = g.as;
    const takenOff = async (kind, id) => {
      const row = await stored(g.id, kind, id);
      await taken(boss, g.id, change(kind, id, null, row.rev));
    };
    // Leave and a shift a supervisor entered for Riley, and leave for Bo, each then taken off.
    await taken(boss, g.id, [
      change('leave', 'lv_riley', leaveOf('lv_riley', 'emp_riley', RECENT)),
      change('shift', 'sh_riley', shiftOf('sh_riley', 'emp_riley', RECENT)),
      change('leave', 'lv_bo', leaveOf('lv_bo', 'emp_bo', RECENT)),
      change('leave', 'lv_moved', leaveOf('lv_moved', 'emp_riley', RECENT)),
      change('leave', 'lv_early', leaveOf('lv_early', 'emp_riley', RECENT)),
    ]);
    const before = await readAll(riley, g.id);
    assert.ok(['leave:lv_riley', 'shift:sh_riley', 'leave:lv_moved', 'leave:lv_early'].every((key) => keysOf(before).has(key)) && !keysOf(before).has('leave:lv_bo'));
    for (const [kind, id] of [['leave', 'lv_riley'], ['shift', 'sh_riley'], ['leave', 'lv_bo'], ['leave', 'lv_moved'], ['leave', 'lv_early']]) await takenOff(kind, id);
    // One of them is entered again for Bo and taken off again: the last time it was there, it named Bo.
    await taken(boss, g.id, change('leave', 'lv_moved', leaveOf('lv_moved', 'emp_bo', RECENT)));
    await takenOff('leave', 'lv_moved');
    // One first reached the server before Riley's account read about Riley.
    const { person_from: rileyFrom } = await rosterRow(db, rowOf(g, 'emp_riley'));
    await firstReached(g.id, 'leave', 'lv_early', new Date(rileyFrom.getTime() - HOUR).toISOString());
    // And one was deleted with no version before it that anyone can tell the person from.
    const [{ seq: last }] = await db.adminRows('select seq from public.record_counters where company_id = $1', [g.id]);
    await db.admin(
      `insert into public.records (company_id, kind, id, rev, data, deleted, seq, created_by, created_by_supervisor, updated_by)
       values ($1, 'leave', 'lv_unknown', 'deleted', '{}', true, $2, $3, true, $3)`,
      [g.id, Number(last) + 1, boss],
    );
    await db.admin('update public.record_counters set seq = $2 where company_id = $1', [g.id, Number(last) + 1]);

    const gone = ['leave:lv_riley', 'shift:sh_riley', 'leave:lv_bo', 'leave:lv_moved', 'leave:lv_early', 'leave:lv_unknown'];
    assert.deepEqual(await gets(riley, g.id, gone, CREW_WINDOW), ['leave:lv_riley', 'shift:sh_riley']);
    // Bo's: the leave entered for Bo, and the one that named Bo the last time it was there.
    assert.deepEqual(await gets(bo, g.id, gone, CREW_WINDOW), ['leave:lv_bo', 'leave:lv_moved']);
    assert.deepEqual(await gets(avery, g.id, gone, CREW_WINDOW), []);
    assert.deepEqual(await gets(boss, g.id, gone, SUPERVISOR_WINDOW), gone);

    // A deletion comes as the table holds it, at its own seq, after the cursor of the read before it.
    const cursor = Number(before.at(-1).seq);
    const next = await read(riley, g.id, { after: cursor, since: CREW_WINDOW });
    assert.deepEqual(next.map(keyOf), ['leave:lv_riley', 'shift:sh_riley']);
    for (const row of next) assert.deepEqual({ deleted: row.deleted, rev: row.rev, data: row.data }, { deleted: true, rev: DELETED, data: {} }, keyOf(row));
    // And whatever its age.
    await writtenAt(g.id, 'leave', 'lv_riley', OLD);
    assert.ok(keysOf(await readAll(riley, g.id, { since: CREW_WINDOW })).has('leave:lv_riley'));
  });

  it('records about the linked person come whatever their age', async () => {
    const h = await crewOf('Test Pit H', { unlinked: ['emp_avery'] });
    const boss = h.owner;
    const { emp_riley: riley, emp_bo: bo, emp_avery: avery } = h.as;
    // Closed records from long ago about Riley, about Avery and about Sam, all sent from Bo's sign-in or the
    // supervisor's, and each written when it happened.
    const about = (who, person) => ({
      crew: [
        change('inspection', `in_${who}`, checklistOf(`in_${who}`, person, OLD)),
        change('opLog', `op_${who}`, useOf(`op_${who}`, person, `in_${who}`, OLD)),
        change('exam', `ex_${who}`, examOf(`ex_${who}`, person, OLD)),
        change('mrf', `mrf_${who}`, requestOf(`mrf_${who}`, person, OLD)),
      ],
      office: [
        change('shift', `sh_${who}`, shiftOf(`sh_${who}`, person, OLD)),
        change('denied', `dn_${who}`, deniedOf(`dn_${who}`, person, OLD)),
        change('leave', `lv_${who}`, leaveOf(`lv_${who}`, person, OLD)),
      ],
    });
    const sent = {};
    for (const [who, person] of [['riley', 'emp_riley'], ['avery', 'emp_avery'], ['sam', 'emp_sam']]) {
      const { crew, office } = about(who, person);
      await taken(bo, h.id, crew);
      // The office completes the request, long ago.
      const opened = crew.at(-1);
      const done = change('mrf', opened.id, completed(opened.record, 'emp_sam', { at: OLD + DAY }), opened.rev);
      await taken(boss, h.id, [done, ...office]);
      sent[who] = [...crew.slice(0, -1), done, ...office];
      for (const c of sent[who]) await writtenAt(h.id, c.kind, c.id, OLD + 2 * DAY);
    }
    const keys = (who) => sent[who].map((c) => c.key);
    const everything = [...keys('riley'), ...keys('avery'), ...keys('sam')];
    const within = async (account, since) => {
      const rows = await readAll(account, h.id, { since });
      // Paged a row at a time, the read is the same: each row at its own seq, none passed over.
      assert.deepEqual((await readAll(account, h.id, { since, max: 1 })).map(keyOf), rows.map(keyOf));
      return everything.filter((key) => keysOf(rows).has(key));
    };

    // Riley's sign-in: every one about Riley, and nothing else that old.
    assert.deepEqual(await within(riley, CREW_WINDOW), keys('riley'));
    // Bo's sign-in sent the checklists, uses, exams and requests, so those are its own by the account, as before.
    assert.deepEqual(await within(bo, CREW_WINDOW), everything.filter((key) => !/^(shift|denied|leave):/.test(key)));
    // Avery's row names nobody: nothing about Avery comes for being Avery's.
    assert.deepEqual(await within(avery, CREW_WINDOW), []);
    // A supervisor's phone: the supervisor's own person's, and the time and leave the supervisor's account sent.
    assert.deepEqual(await within(boss, SUPERVISOR_WINDOW), everything.filter((key) => keys('sam').includes(key) || /^(shift|denied|leave):/.test(key)));
    // With no window, each reads all they may.
    assert.deepEqual(await within(boss, null), everything);
    assert.deepEqual(await within(riley, null), everything.filter((key) => !/^(shift|denied|leave):/.test(key) || keys('riley').includes(key)));
  });

  it('the request a checklist about the linked person names comes, though another sign-in sent that checklist', async () => {
    const i = await crewOf('Test Pit I', { unlinked: ['emp_avery'] });
    const boss = i.owner;
    const { emp_riley: riley, emp_bo: bo, emp_avery: avery } = i.as;
    const done = (id, extra) => completed(requestOf(id, 'emp_bo', OLD, extra), 'emp_sam', { at: OLD + DAY });
    // Long ago, all from the supervisor's sign-in: a checklist and an exam about Riley, each sent on a request,
    // and requests made from them that they do not name; the same about Avery; and a request about neither.
    const sent = await taken(boss, i.id, [
      change('inspection', 'in_riley', checklistOf('in_riley', 'emp_riley', OLD, { mrfId: 'mrf_on_checklist' })),
      change('exam', 'ex_riley', examOf('ex_riley', 'emp_riley', OLD, { mrfId: 'mrf_on_line' })),
      // Named by Riley's checklist and exam line, and made from someone else's.
      change('mrf', 'mrf_on_checklist', done('mrf_on_checklist', { inspectionId: 'in_other' })),
      change('mrf', 'mrf_on_line', done('mrf_on_line', { examId: 'ex_other', findingKey: 'row:row-2' })),
      // Made from Riley's checklist and exam, which do not name them.
      change('mrf', 'mrf_from_checklist', done('mrf_from_checklist', { inspectionId: 'in_riley' })),
      change('mrf', 'mrf_from_exam', done('mrf_from_exam', { examId: 'ex_riley', findingKey: 'row:row-1' })),
      // The same about Avery, whose row names nobody.
      change('inspection', 'in_avery', checklistOf('in_avery', 'emp_avery', OLD, { mrfId: 'mrf_avery_on' })),
      change('mrf', 'mrf_avery_on', done('mrf_avery_on', { inspectionId: 'in_other' })),
      change('mrf', 'mrf_avery_from', done('mrf_avery_from', { inspectionId: 'in_avery' })),
      // About neither.
      change('inspection', 'in_other', checklistOf('in_other', 'emp_sam', OLD, { mrfId: 'mrf_other' })),
      change('mrf', 'mrf_other', done('mrf_other', { inspectionId: 'in_other' })),
    ]);
    for (const c of sent) await writtenAt(i.id, c.kind, c.id, OLD + 2 * DAY);
    const keys = sent.map((c) => c.key);
    const within = async (account, since) => {
      const rows = await readAll(account, i.id, { since });
      assert.deepEqual((await readAll(account, i.id, { since, max: 1 })).map(keyOf), rows.map(keyOf));
      return keys.filter((key) => keysOf(rows).has(key));
    };

    assert.deepEqual(await within(riley, CREW_WINDOW), ['inspection:in_riley', 'exam:ex_riley', 'mrf:mrf_on_checklist', 'mrf:mrf_on_line', 'mrf:mrf_from_checklist', 'mrf:mrf_from_exam']);
    // Bo asked for the requests, so those are Bo's own; the checklists and the exam are not.
    assert.deepEqual(await within(bo, CREW_WINDOW), keys.filter((key) => key.startsWith('mrf:')));
    // Avery's row names nobody: none of it comes, though the checklist is about Avery.
    assert.deepEqual(await within(avery, CREW_WINDOW), []);
    // The supervisor's sign-in sent every one, and Sam's own checklist is among them.
    assert.deepEqual(await within(boss, SUPERVISOR_WINDOW), keys);

    // Linked to Avery's person, Avery's sign-in gets the same of Avery's.
    assert.equal(await link(boss, rowOf(i, 'emp_avery'), 'emp_avery'), 1);
    assert.deepEqual(await within(avery, CREW_WINDOW), ['inspection:in_avery', 'mrf:mrf_avery_on', 'mrf:mrf_avery_from']);
  });

  it('gives a supervisor every kind, payroll IDs included, whoever their row is linked to', async () => {
    const j = await crewOf('Test Pit J', { crew: ['emp_riley', 'emp_bo'], unlinked: ['emp_sam'] });
    const boss = j.owner;
    await taken(boss, j.id, [
      change('employee', 'emp_lee', personOf('emp_lee', PEOPLE.emp_lee, { payrollId: '004417' })),
      change('leave', 'lv_riley', leaveOf('lv_riley', 'emp_riley', RECENT)),
      change('shift', 'sh_bo', shiftOf('sh_bo', 'emp_bo', RECENT)),
      change('denied', 'dn_bo', deniedOf('dn_bo', 'emp_bo', RECENT)),
    ]);
    await taken(j.as.emp_riley, j.id, [change('shift', 'sh_riley', shiftOf('sh_riley', 'emp_riley', RECENT)), change('inspection', 'in_riley', checklistOf('in_riley', 'emp_riley', RECENT))]);
    const all = await db.adminRows('select kind, id, rev, seq, deleted, data from public.records where company_id = $1 order by seq', [j.id]);
    const asRead = (rows) => rows.map((r) => [r.kind, r.id, r.rev, Number(r.seq), r.deleted, r.data]);
    // Linked to nobody, to their own person, and to someone else's.
    for (const person of [null, 'emp_sam', 'emp_lee']) {
      assert.equal(await link(boss, j.ownRow, person), 1);
      for (const since of [null, SUPERVISOR_WINDOW]) assert.deepEqual(asRead(await readAll(boss, j.id, { since })), asRead(all), `linked to ${person}, since ${since}`);
    }
    assert.match(JSON.stringify(await readAll(boss, j.id)), /"payrollId":"004417"/);
  });
});

// ---- Work on an assigned request ---------------------------------------------------------------------------

describe('push_records, work on an assigned request', () => {
  let k;
  let made = 0;

  before(async () => {
    k = await crewOf('Test Pit K', { crew: ['emp_lee', 'emp_bo', 'emp_avery'], unlinked: ['emp_sam', 'emp_avery'] });
  });

  /** A request Bo sends and a supervisor assigns to `to`. Returns its latest change. */
  async function assignedTo(to) {
    const id = `mrf_${(made += 1)}`;
    const opened = await taken(k.as.emp_bo, k.id, change('mrf', id, requestOf(id, 'emp_bo', RECENT)));
    return taken(k.owner, k.id, change('mrf', id, assigned(opened.record, to), opened.rev));
  }

  it("takes work on an assigned request only from the assignee's linked account, completed in their own name", async () => {
    const lee = k.as.emp_lee;
    const bo = k.as.emp_bo;
    const request = await assignedTo('emp_lee');
    const { id } = request;

    // Bo's sign-in, though it sent the request: neither started nor completed, in Bo's name or in Lee's.
    await setAside(bo, k.id, change('mrf', id, started(request.record, 'emp_bo'), request.rev), 'not_yours');
    await setAside(bo, k.id, change('mrf', id, started(request.record, 'emp_lee'), request.rev), 'not_yours');
    await setAside(bo, k.id, change('mrf', id, completed(request.record, 'emp_bo'), request.rev), 'not_yours');
    await setAside(bo, k.id, change('mrf', id, completed(request.record, 'emp_lee'), request.rev), 'not_yours');

    // Lee's sign-in starts it.
    const underWay = await taken(lee, k.id, change('mrf', id, started(request.record, 'emp_lee'), request.rev));
    // A completion is in Lee's own name: not in someone else's, in nobody's, or in a name written before it is completed.
    await setAside(lee, k.id, change('mrf', id, completed(underWay.record, 'emp_lee', { completedBy: 'emp_bo' }), underWay.rev), 'not_yours');
    await setAside(lee, k.id, change('mrf', id, completed(underWay.record, 'emp_lee', { completedBy: null }), underWay.rev), 'not_yours');
    await setAside(lee, k.id, change('mrf', id, { ...underWay.record, completedBy: 'emp_bo', history: [...underWay.record.history, { at: RECENT + 3 * HOUR, by: 'emp_lee', status: 'in_progress', note: 'Parts ordered.' }] }, underWay.rev), 'not_yours');
    // A note on the work, and then the completion, are taken.
    const noted = await taken(lee, k.id, change('mrf', id, { ...underWay.record, history: [...underWay.record.history, { at: RECENT + 3 * HOUR, by: 'emp_lee', status: 'in_progress', note: 'Parts ordered.' }] }, underWay.rev));
    const finished = await taken(lee, k.id, change('mrf', id, completed(noted.record, 'emp_lee'), noted.rev));
    assert.deepEqual((await stored(k.id, 'mrf', id)).data, finished.record);

    // What was a supervisor's stays a supervisor's: assigning it, and the work on one nobody is assigned to.
    const other = await assignedTo('emp_lee');
    await setAside(lee, k.id, change('mrf', other.id, assigned(other.record, 'emp_bo'), other.rev), 'supervisor_only');
    const open = await taken(bo, k.id, change('mrf', 'mrf_open', requestOf('mrf_open', 'emp_bo', RECENT)));
    await setAside(lee, k.id, change('mrf', 'mrf_open', started(open.record, 'emp_lee'), open.rev), 'supervisor_only');
    await setAside(bo, k.id, change('mrf', 'mrf_open', started(open.record, 'emp_bo'), open.rev), 'supervisor_only');

    // Lee's row linked to someone else: no longer Lee's to work. Linked to Lee again: it is.
    assert.equal(await link(k.owner, rowOf(k, 'emp_lee'), null), 1);
    assert.equal(await link(k.owner, rowOf(k, 'emp_lee'), 'emp_sam'), 1);
    await setAside(lee, k.id, change('mrf', other.id, started(other.record, 'emp_lee'), other.rev), 'not_yours');
    assert.equal(await link(k.owner, rowOf(k, 'emp_lee'), 'emp_lee'), 1);
    await taken(lee, k.id, change('mrf', other.id, started(other.record, 'emp_lee'), other.rev));
  });

  it("an unlinked account's work on an assigned request is not_yours", async () => {
    const avery = k.as.emp_avery;
    assert.equal((await rosterRow(db, rowOf(k, 'emp_avery'))).employee_id, null);
    // Assigned to Avery in the app, whose sign-in the office has not linked: what an older build still sends.
    const request = await assignedTo('emp_avery');
    const { id } = request;
    const start = change('mrf', id, started(request.record, 'emp_avery'), request.rev);
    const finish = change('mrf', id, completed(request.record, 'emp_avery'), request.rev);
    await setAside(avery, k.id, start, 'not_yours');
    await setAside(avery, k.id, finish, 'not_yours');
    // The rest of a call is still taken, and the same change sent again gets the same answer.
    const checklist = change('inspection', 'in_avery', checklistOf('in_avery', 'emp_avery', RECENT));
    assert.deepEqual(await push(avery, k.id, [start, checklist]), { accepted: [{ key: checklist.key, rev: checklist.rev }], ignored: [{ key: start.key, rev: start.rev, reason: 'not_yours' }] });
    await setAside(avery, k.id, start, 'not_yours');

    // The office links the sign-in: the same change is taken.
    assert.equal(await link(k.owner, rowOf(k, 'emp_avery'), 'emp_avery'), 1);
    await taken(avery, k.id, start);
    await taken(avery, k.id, change('mrf', id, completed(start.record, 'emp_avery'), start.rev));
    assert.equal(await link(k.owner, rowOf(k, 'emp_avery'), null), 1);
  });

  it("takes a supervisor's work on any request as before, linked or not, in their own name or the assignee's", async () => {
    assert.equal((await rosterRow(db, k.ownRow)).employee_id, null);
    for (const [person, completedBy] of [
      [null, 'emp_lee'],
      [null, 'emp_sam'],
      ['emp_sam', 'emp_lee'],
      ['emp_bo', 'emp_sam'],
    ]) {
      // Bo's row gives up its person for the round the supervisor's row takes it.
      if (person === 'emp_bo') assert.equal(await link(k.owner, rowOf(k, 'emp_bo'), null), 1);
      assert.equal(await link(k.owner, k.ownRow, person), 1);
      const request = await assignedTo('emp_lee');
      const underWay = await taken(k.owner, k.id, change('mrf', request.id, started(request.record, 'emp_sam'), request.rev));
      await taken(k.owner, k.id, change('mrf', request.id, completed(underWay.record, 'emp_sam', { completedBy }), underWay.rev));
      assert.equal(await link(k.owner, k.ownRow, null), 1);
      if (person === 'emp_bo') assert.equal(await link(k.owner, rowOf(k, 'emp_bo'), 'emp_bo'), 1);
    }
  });
});
