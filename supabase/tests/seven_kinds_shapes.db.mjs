// The shape of the seven kinds a person makes (migration 20261130000100): record_problem names what is
// wrong with a record of a shift, a turned-down punch, paid leave, an equipment checklist, an equipment
// use, a pre shift exam or a maintenance request, or nothing when a phone reading strictly reads it
// (problemWith(kind, data, { strict: true }) in src/domain/recordShape.ts, with data.id the row's id).
// supabase/checks/record_shapes.sql lists the stored rows it names, before the migration is applied.
//
// Both sides are held to one file of good and bad records, src/domain/__tests__/fixtures/records.json,
// which recordShape.test.ts holds problemWith to. It is read here as text and handed to PostgreSQL as
// text, so the server sees each number as written: JSON.parse rounds some of them, as a phone does.
//
// Made-up people and units; the companies are "Test Pit A" and "Test Pit B".

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { NO_PRIVILEGE, refused, sampleRecord, startCompany, startDatabase } from './harness.mjs';

const FIXTURE_TEXT = readFileSync(new URL('../../src/domain/__tests__/fixtures/records.json', import.meta.url), 'utf8');
const FIXTURE = JSON.parse(FIXTURE_TEXT);
const SEVEN = ['shift', 'denied', 'leave', 'inspection', 'opLog', 'exam', 'mrf'];
const CATEGORIES = ['good', 'bad', 'lenientOnly'];
const NOT_ITS_ID = "holds a record whose id is not the change's";

// What the server says for each problem problemWith names: the same check, said the way push_records says
// a problem ("Change 3 is a shift with ...").
const SAYS = {
  shift: {
    'no person or clock-in time': 'is a shift with no person or clock-in time',
    'a punch that is not the shape the app writes': 'is a shift whose clock-in or clock-out is not the shape the app writes',
    'a lunch or break that is not the shape the app writes': 'is a shift whose lunches or breaks are not the shape the app writes',
    'a meal note the app does not have': 'is a shift with a meal note the app does not have',
    'a correction that is not the shape the app writes': 'is a shift whose corrections are not the shape the app writes',
  },
  denied: {
    'no person or time': 'is a turned-down punch with no person or time',
    'no punch or reason the app has': 'is a turned-down punch with no punch or reason the app has',
    'a location that is not the shape the app writes': 'is a turned-down punch whose location is not the shape the app writes',
  },
  leave: {
    'no person, day, type or hours': 'is paid leave with no person, day, type or hours',
    'who entered it, or when, is not the shape the app writes': 'is paid leave whose note, or who entered it and when, is not the shape the app writes',
  },
  inspection: {
    'no person, unit, time signed or answers': 'is an equipment checklist with no person, unit, time signed or answers',
    'an answer that is not the shape the app writes': 'is an equipment checklist with an answer that is not the shape the app writes',
    'no equipment hours': 'is an equipment checklist with no equipment hours',
    'no time started': 'is an equipment checklist with no time started',
    'no result the app has': 'is an equipment checklist with no result the app has',
    'no checklist it was made on': 'is an equipment checklist with no checklist it was made on',
    'fuel, comments or a request that are not the shape the app writes':
      'is an equipment checklist whose fuel, comments, request or decision is not the shape the app writes',
  },
  opLog: {
    'no person, unit or start time': 'is an equipment use with no person, unit or start time',
    'no equipment hours at the start': 'is an equipment use with no equipment hours at the start',
    'an end of use that is not the shape the app writes': 'is an equipment use whose checklist or end of use is not the shape the app writes',
  },
  exam: {
    'no person, time signed or lines': 'is a pre shift exam with no person, time signed or lines',
    'no shift': 'is a pre shift exam with no shift',
    'no area': 'is a pre shift exam with no area',
    'no time started': 'is a pre shift exam with no time started',
    'a line of the area sheet that is not the shape the app writes': 'is a pre shift exam with a line of the area sheet that is not the shape the app writes',
    'a line of the conditions page that is not the shape the app writes':
      'is a pre shift exam with a line of the conditions page that is not the shape the app writes',
    'a sheet that is not the shape the app writes': 'is a pre shift exam whose area sheet is not the shape the app writes',
  },
  mrf: {
    'no number, date, status or person': 'is a maintenance request with no number, date, status or person',
    'a request number that is not a whole number from 1 to 9,999,999': 'is a maintenance request whose number is not a whole number from 1 to 9,999,999',
    'a status the app does not have': 'is a maintenance request with a status the app does not have',
    'a priority the app does not have': 'is a maintenance request with a priority the app does not have',
    'a history that is not the shape the app writes': 'is a maintenance request whose history is not the shape the app writes',
    'a line it was sent for that is not the shape the app writes': 'is a maintenance request with a line it was sent for that is not the shape the app writes',
    'a problem, location or red tag that is not the shape the app writes':
      'is a maintenance request whose problem, location, equipment hours or red tag is not the shape the app writes',
    'what it points at, or how it was completed, is not the shape the app writes':
      'is a maintenance request whose unit, checklist, exam line, assignment or completion is not the shape the app writes',
  },
};

let db;
let a; // Test Pit A: supervisor Sam Ortiz
let b; // Test Pit B: supervisor Ana Diaz

before(async () => {
  db = await startDatabase();
  a = await startCompany(db, { name: 'Test Pit A', state: 'NV' });
  b = await startCompany(db, { name: 'Test Pit B', state: 'NV', supervisor: ['Ana', 'Diaz'] });
});
after(async () => {
  await db?.close();
});

/** record_problem, asked as the owner, of data given as JSON text (or null). */
async function problemOf(kind, id, dataText) {
  const [row] = await db.adminRows('select public.record_problem($1, $2, $3::jsonb) as problem', [kind, id, dataText]);
  return row.problem;
}

/** Every case of the fixture, with what record_problem says of it. PostgreSQL reads the file's text itself. */
async function fixtureProblems() {
  const rows = await db.adminRows(
    `select c.category, e.value ->> 'kind' as kind, e.value ->> 'id' as id, e.value ->> 'problem' as phone,
            public.record_problem(e.value ->> 'kind', e.value ->> 'id', e.value -> 'data') as problem
     from unnest($2::text[]) with ordinality as c(category, place)
     cross join lateral pg_catalog.jsonb_array_elements($1::jsonb -> c.category) with ordinality as e(value, n)
     order by c.place, e.n`,
    [FIXTURE_TEXT, CATEGORIES],
  );
  for (const category of CATEGORIES) {
    assert.equal(rows.filter((r) => r.category === category).length, FIXTURE[category].length, `every ${category} case was read`);
  }
  return rows;
}

describe('record_problem', () => {
  it("takes every good record of the fixture and names every bad one, as the phones' strict check does", async () => {
    const rows = await fixtureProblems();
    // A good record reads strictly; a bad one, and one an older phone sent without a field the app always
    // writes (lenientOnly), does not.
    const wrong = rows.filter((r) => (r.category === 'good') !== (r.problem === null));
    assert.deepEqual(wrong, []);
    assert.deepEqual(new Set(rows.map((r) => r.kind)), new Set(SEVEN));
  });

  it('says what is wrong in the words of the check the phones fail', async () => {
    const said = (await fixtureProblems()).filter((r) => r.category === 'bad');
    const wrong = said.filter((r) => r.problem !== SAYS[r.kind]?.[r.phone]).map(({ kind, id, phone, problem }) => ({ kind, id, phone, problem }));
    assert.deepEqual(wrong, []);
    // Each of the server's words is said for some bad record of the fixture, so every check is held to it.
    const unsaid = Object.entries(SAYS).flatMap(([kind, words]) =>
      Object.values(words).filter((text) => !said.some((r) => r.kind === kind && r.problem === text)).map((text) => `${kind}: ${text}`),
    );
    assert.deepEqual(unsaid, []);
  });

  it('names each variant of a good record as the phones do, and takes the ones they read', async () => {
    // One value of a good case set at a path to the variant's JSON text, which PostgreSQL reads itself, so a
    // number JSON.parse reads as Infinity reaches record_problem as written.
    const rows = await db.adminRows(
      `select v.n, b.value ->> 'kind' as kind, v.value ->> 'base' as base, v.value -> 'path' as path, v.value ->> 'json' as json,
              v.value ->> 'problem' as phone, (x.data #> x.path) = (v.value ->> 'json')::jsonb as applied,
              public.record_problem(b.value ->> 'kind', b.value ->> 'id', x.data) as problem
       from pg_catalog.jsonb_array_elements($1::jsonb -> 'variants') with ordinality as v(value, n)
       join pg_catalog.jsonb_array_elements($1::jsonb -> 'good') as b(value) on b.value ->> 'id' = v.value ->> 'base'
       cross join lateral (
         select p.path, pg_catalog.jsonb_set(b.value -> 'data', p.path, (v.value ->> 'json')::jsonb) as data
         from (select array(select t.key from pg_catalog.jsonb_array_elements_text(v.value -> 'path') with ordinality as t(key, i) order by t.i) as path) as p
       ) as x
       order by v.n`,
      [FIXTURE_TEXT],
    );
    assert.equal(rows.length, FIXTURE.variants.length, 'each variant has one good case as its base');
    assert.deepEqual(rows.filter((r) => !r.applied).map((r) => r.n), [], 'each variant sets a value where its path is');
    const wrong = rows.filter((r) => r.problem !== (r.phone === null ? null : SAYS[r.kind][r.phone]));
    assert.deepEqual(wrong.map(({ base, path, json, phone, problem }) => ({ base, path, json, phone, problem })), []);
  });

  it('reads a shift as blank exactly when String.prototype.trim leaves nothing of it', async () => {
    // Every character Unicode counts as white space, and those near it that are not: ASCII and Latin-1
    // (controls, no-break space, next line), the Ogham space mark, the Mongolian vowel separator, General
    // Punctuation (the spaces, zero-width ones, joiners, line and paragraph separators), the ideographic
    // space and the byte order mark. Each alone is the shift of an exam that otherwise reads.
    const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
    const chars = [...range(0x01, 0xff), 0x1680, 0x180e, ...range(0x2000, 0x206f), 0x3000, 0xfeff];
    const rows = await db.adminRows(
      `select c.n, public.record_problem('exam', 'ex-1', pg_catalog.jsonb_set($1::jsonb, '{shift}', pg_catalog.to_jsonb(pg_catalog.chr(c.n)))) as problem
       from unnest($2::int[]) as c(n)`,
      [JSON.stringify(sampleRecord('exam', 'ex-1')), chars],
    );
    const blank = (n) => String.fromCharCode(n).trim() === '';
    assert.deepEqual(
      rows.filter((r) => r.problem !== (blank(r.n) ? SAYS.exam['no shift'] : null)).map((r) => `U+${r.n.toString(16).padStart(4, '0')}`),
      [],
    );
    assert.equal(rows.filter((r) => blank(r.n)).length, 25);
  });

  it("names a record whose id is not its row's", async () => {
    for (const kind of SEVEN) {
      const record = sampleRecord(kind, 'rec-1');
      assert.equal(await problemOf(kind, 'rec-1', JSON.stringify(record)), null, kind);
      // Another id, the same one in other capitals or with a space, a number, null, and none at all.
      for (const id of ['rec-2', 'REC-1', 'rec-1 ', 7, null, undefined]) {
        assert.equal(await problemOf(kind, 'rec-1', JSON.stringify({ ...record, id })), NOT_ITS_ID, `${kind} ${id}`);
      }
      // A row with no id is no row's.
      assert.equal(await problemOf(kind, null, JSON.stringify(record)), NOT_ITS_ID, kind);
      // An id that is not text but prints as the row's id: its type is checked, not only its text.
      for (const [rowId, id] of [['7', 7], ['true', true]]) {
        assert.equal(await problemOf(kind, rowId, JSON.stringify(sampleRecord(kind, rowId))), null, `${kind} "${rowId}"`);
        assert.equal(await problemOf(kind, rowId, JSON.stringify({ ...sampleRecord(kind, rowId), id })), NOT_ITS_ID, `${kind} ${rowId}`);
      }
    }
  });

  it('names one of the seven kinds that is not an object, and leaves every other kind alone', async () => {
    for (const kind of SEVEN) {
      for (const data of ['[]', '"shift"', '7', 'null', null]) assert.equal(await problemOf(kind, 'rec-1', data), 'is not an object', `${kind} ${data}`);
    }
    // The settings, the roster, the fleet and the area sheets are shared_record_problem's.
    for (const kind of ['settings', 'employee', 'equipment', 'areaSheet', 'nonsense', '', null]) {
      for (const data of ['{}', '[]', '"x"', null]) assert.equal(await problemOf(kind, 'rec-1', data), null, `${kind} ${data}`);
    }
  });

  it('no API role can call it', async () => {
    const args = { kind: 'shift', id: 'sh-1', data: JSON.stringify(sampleRecord('shift', 'sh-1')) };
    for (const session of [db.anon(), db.as(a.owner), db.serviceRole()]) await refused(session.call('record_problem', args), NO_PRIVILEGE);
    const [fn] = await db.adminRows(
      `select p.prosecdef as definer, p.provolatile as volatility, p.proconfig as config,
              exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
                      where x.privilege_type = 'EXECUTE'
                        and x.grantee in (0, 'anon'::regrole, 'authenticated'::regrole, 'service_role'::regrole)) as granted
       from pg_proc p
       where p.oid = 'public.record_problem(text, text, jsonb)'::regprocedure`,
    );
    assert.deepEqual(fn, { definer: false, volatility: 'i', config: ['search_path=pg_catalog, pg_temp'], granted: false });
  });
});

// ---- The check to run against the live project before the migration -------------------------------

describe('supabase/checks/record_shapes.sql', () => {
  const check = readFileSync(new URL('../checks/record_shapes.sql', import.meta.url), 'utf8');
  const migration = readFileSync(new URL('../migrations/20261130000100_seven_kinds_shapes.sql', import.meta.url), 'utf8');
  const FROM = '-- ---- The shape of the seven kinds';
  const TO = '-- ---- End of the shape of the seven kinds';
  /** The shape's text, from its first marker line to the end of its last. */
  const shapeOf = (sql, name) => {
    const from = sql.indexOf(FROM);
    const to = sql.indexOf(TO);
    assert.ok(from >= 0 && to > from, `${name} holds the shape between its two marker lines`);
    assert.equal(sql.indexOf(FROM, from + 1), -1, `${name} holds the shape once`);
    assert.equal(sql.indexOf(TO, to + 1), -1, `${name} holds the shape once`);
    return sql.slice(from, sql.indexOf('\n', to));
  };

  it("holds record_problem's shape word for word, and calls nothing a migration makes", () => {
    assert.equal(shapeOf(check, 'record_shapes.sql'), shapeOf(migration, 'the migration'));
    // Outside its comments it names one thing on the server, the records table, and calls PostgreSQL's own
    // functions only.
    const code = check.replace(/--[^\n]*/g, '');
    assert.doesNotMatch(code, /record_problem/);
    assert.deepEqual([...new Set([...code.matchAll(/\bpublic\.(\w+)/g)].map((m) => m[1]))], ['records']);
    assert.deepEqual([...new Set([...code.matchAll(/\b(\w+)\.\w+\s*\(/g)].map((m) => m[1]))], ['pg_catalog']);
  });

  it('names exactly the stored rows record_problem names, read only and before record_problem exists', async () => {
    // Written the way rows were before the migration: straight into the table, every case of the fixture
    // in Test Pit A, with a removed record of each kind (its data is {}) and records of the four kinds
    // every phone reads, which are not this check's; and a bad record in Test Pit B.
    await db.admin(
      `insert into public.records (company_id, kind, id, rev, data, seq, created_by, created_by_supervisor, updated_by)
       select $1, e.value ->> 'kind', e.value ->> 'id', 'r' || e.n, e.value -> 'data', 100000 + e.n, $2, true, $2
       from pg_catalog.jsonb_array_elements(($3::jsonb -> 'good') || ($3::jsonb -> 'bad') || ($3::jsonb -> 'lenientOnly')) with ordinality as e(value, n)`,
      [a.id, a.owner, FIXTURE_TEXT],
    );
    await db.admin(
      `insert into public.records (company_id, kind, id, rev, data, deleted, seq, created_by, created_by_supervisor, updated_by)
       select $1, k.kind, 'removed-' || k.kind, 'deleted', '{}', true, 200000 + k.n, $2, true, $2
       from unnest($3::text[]) with ordinality as k(kind, n)`,
      [a.id, a.owner, SEVEN],
    );
    await db.admin(
      `insert into public.records (company_id, kind, id, rev, data, seq, created_by, created_by_supervisor, updated_by)
       values ($1, 'employee', 'emp_nameless', 'r1', '{"id": "emp_nameless"}', 300001, $2, true, $2),
              ($1, 'equipment', 'eq_odd', 'r2', '{"id": "eq_other"}', 300002, $2, true, $2),
              ($3, 'shift', 'sh_b_1', 'r3', $5, 300003, $4, true, $4)`,
      [a.id, a.owner, b.id, b.owner, JSON.stringify(sampleRecord('shift', 'sh_b_1', { lunches: undefined }))],
    );

    // The check, with record_problem taken away and the transaction read only, as on the live project.
    let results;
    try {
      results = await db.pg.exec(`begin;
drop function public.record_problem(text, text, jsonb);
set transaction read only;
${check}
rollback;`);
    } finally {
      await db.pg.exec('rollback');
    }
    const named = results.find((r) => r.fields.map((f) => f.name).join() === 'company_id,kind,id,problem').rows;

    const expected = await db.adminRows(
      `select company_id, kind, id, public.record_problem(kind, id, data) as problem
       from public.records
       where kind in ('shift', 'denied', 'leave', 'inspection', 'opLog', 'exam', 'mrf')
         and not deleted
         and public.record_problem(kind, id, data) is not null
       order by company_id, kind, id`,
    );
    assert.deepEqual(named, expected);

    // In Test Pit A that is every bad and lenientOnly case, and nothing else.
    const key = (r) => `${r.kind}:${r.id}`;
    assert.deepEqual(
      named.filter((r) => r.company_id === a.id).map(key).sort(),
      [...FIXTURE.bad, ...FIXTURE.lenientOnly].map(key).sort(),
    );
    assert.deepEqual(named.filter((r) => r.company_id === b.id), [
      { company_id: b.id, kind: 'shift', id: 'sh_b_1', problem: 'is a shift whose lunches or breaks are not the shape the app writes' },
    ]);
  });
});
