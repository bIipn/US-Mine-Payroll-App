# Records Reach Phones Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A connected phone receives the company's records of every kind its sign-in may read, so a person's own exams, requests, checklists, equipment use and hours come back after signing in again, and a supervisor's phone shows every phone's open requests, open Bad Orders (dangers first) and the crew's hours.

**Architecture:** One new server read, `read_company_records`, pages every readable kind by `seq` after the phone's saved cursor, leaving out other people's closed records older than the phone's window. A fresh sign-in reads the four reference kinds first, then everything. The phone merges each page in one store write: the seven kinds first, the company's version standing with whatever the phone added put on top by content (`onTop`), then the four reference kinds with today's `mergeRows`. Afterwards the phone trims what falls outside its window, sending nothing. `push_records` writes the seven kinds only on top of the version a change was made from, checks their shape, takes a fix or pointer on someone else's exam or checklist when a request backs it, and takes a crew member's raise of a unit only when something open backs it. All receive code is loaded only in builds that connect.

**Tech Stack:** Expo SDK 58 / React Native 0.88 with TypeScript and Zustand (Jest), Postgres migrations with PGlite database tests (`node --test`), the Vite/React dashboard (Vitest).

**Spec:** `docs/superpowers/specs/2026-11-30-records-reach-phones-design.md`. Read it with this plan; section numbers below are the spec's.

## Global Constraints

- Read `AGENTS.md` first. Expo is SDK 58 (`expo ~58.0.26`): any Expo or React Native API is read from `https://docs.expo.dev/versions/v58.0.0/` or `node_modules/<package>/build/*.d.ts`. No new native package, and no change to `app.json`.
- `src/domain` stays pure: no React Native, Expo, Zustand or Lucide (`dashboard/test/sharedCode.test.ts`).
- **Folded code.** `src/domain/merge.ts`, `onTop.ts`, `keep.ts` and `recordShape.ts` are never imported or re-exported (other than `import type`) by code that every build carries. They are reached only through `src/services/receiver.ts`'s folded `require`, `src/services/server.ts`, `src/domain/serverAnswers.ts` or the dashboard.
- **The preview.** The public preview stays under 2,097,152 bytes; it measured 1,978,224 at `5b84d93`. Build it with the private settings empty, into a scratch folder: `EXPO_OFFLINE=1 EXPO_PUBLIC_ROSTER_OWNER= EXPO_PUBLIC_ROSTER= EXPO_PUBLIC_AREA_SHEETS= EXPO_PUBLIC_SAMPLE_CREW= EXPO_PUBLIC_COMPANY= EXPO_PUBLIC_SUPABASE_URL= EXPO_PUBLIC_SUPABASE_KEY= npx expo export --platform web --clear --output-dir <scratch>/dist && node scripts/build-preview.mjs <scratch>/dist <scratch>/preview.html`.
- **Values from the spec, verbatim.**
  - `KEEP_DAYS = { supervisor: 70, crew: 7 }`; `KEEP_BYTES = { phone: 8_388_608, web: 1_572_864 }`.
  - `RECEIVE_READS = 2`: 1 is the four kinds' read, 2 every kind's. There is no bump in stage D; the standing read starts its re-read (Task 18).
  - `STATE_VERSION = 11` (Task 8), 12 (Task 18) and 13 (Task 12's passed-over rows).
  - The request-number floor moves only within 10,000. Pages are 200 to 500 rows. The new read is tried again 30 minutes after a `PGRST202`.
  - A shift is "16 hours old" by `CA_RULES.missingOutAfterMs`.
- **Server.** New migrations only: `20261130000100` to `20261130000400`.
  - Each re-creates a function only from its latest definition (`push_records` from `20261120000100_office_changes_reach_phones.sql`) and keeps its security settings, search path (`pg_catalog, pg_temp`) and grants.
  - Every raise is a code PostgREST answers with a 4xx, which `supabase/tests/security.db.mjs` holds; that file lists every new function.
  - `read_shared_records` stays, for old builds.
- **Privacy.** Made-up names only: Sam Ortiz, Riley J Quinn, Bo Lark, Ana Diaz, Avery Quill, Lee Park; companies Test Pit A to F. Never read or print `.env.local`; the privacy scan prints counts only.
  - Nothing a read brings writes `accounts`, `payRates`, `session`, `lunchReminders` or `demoLocation`.
  - A build with the sample crew, or a preview, never receives.
- **Words.** Plain, in sentence case, with the typographic apostrophe in the app. The exact strings are the spec's (sections 4, 5 and 8). In a browser, notices speak of the browser, never the phone (AGENTS.md).
- **Behaviour.** Nothing runs in the background, and no screen waits on a read. Hours stay hundredths (`toHundredths`). Use the paper's words: equipment checklist, pre shift exam, maintenance request, Bad Order.
- **Every task ends** with `npm test` and `npm run typecheck`. Where it touches them, it also runs `cd dashboard && npm test && npm run build` and `cd supabase/tests && npm test`. Where it touches every-build code, it builds the preview.
- **Commits.** One per task. Each ends with the executing session's `Co-Authored-By` and `Claude-Session` lines, after the privacy scan (`node <scratchpad>/e2e/private-scan.js <repo> changed=<dir>`). No push unless the owner asks.
- Nothing live (database, dashboard, website, EAS builds, store submissions) changes without the owner's OK.

## Review Focus

- **A lost answer, then more punches.** The phone sends a lunch, never sees the answer, then clocks out, and the server answers `superseded`. One round should end in step with the lunch and the clock-out both on the server and nothing doubled. (Task 3: `onTop gives mine back when mine was made from theirs or only adds to it`; Task 12a: `an unanswered lunch, then a clock-out, both reach the company in one round`.)
- **A first catch-up before the account opens.** Signing in again, the first empty page comes before `openOwnAccount`. Nothing of the person's own (old shifts, exams) may be trimmed. (Task 2: `trims nothing when the phone's person is not known`; Task 12: `a first catch-up before the account opens trims nothing of the sign-in's person`.)
- **A mechanic completes a request on someone else's exam line, and the completion is stale first.** The completion should be put on top and taken, then the date fixed taken and the unit lowered, and nothing left held. (Task 6: `takes a date fixed on someone else's exam line that a request completed earlier in the call backs`; Task 12a: `sends a date fixed on someone else's exam only after the request changes are taken, even when the completion was stale first`.)
- **A build that meets a server without the new read.** It should read the four kinds as today, lose nothing, and read everything from 0 once the function answers. (Task 11: `throws missingRead when the server has no read_company_records`; Task 12: `falls back to the four kinds when the new read is missing, and tries it again after 30 minutes`.)
- **A supervisor's phone made crew.** Other people's hours should leave the phone at the next standing read. Anything not yet sent stays and is listed. (Task 8: `a phone made crew loses other people's hours that are in step, and keeps what is not sent`.)

## Not in this plan

**Already built by task #88 (office-first), and reused as it is:**
- `read_shared_records`;
- `mergeRows` for the four kinds;
- `standingChange` and the standing read;
- `receiving.held` with More's Not taken by the company;
- the unit floor (`unit_status_floor`, `keepFloor`);
- the four kinds written only on top of their base;
- `shared_record_problem`;
- the dashboard writing the four kinds, and the Roster page writing people;
- `supervisorHere`, `signedInView` and Clock alone;
- forms keeping what they opened with (`draft.unit`, `draft.sheet`), `Inspection.category`, `receiving.gone`;
- stopped sheets with open conditions on the area list;
- one saving tab on the web (`recordsTab`).

**From the old 8-stage plan, no longer needed** (spec section 12):
- storage in parts (stage 1), with `meta`, `clean`, `made` and `removals`;
- `baseSeq`, `now`, the shared case table, `sync_standing`, `pull_records`, `fetch_records` and per-kind passes;
- rebasing from base copies, and Look again;
- stage 4's derived fixes and unit standings, and phones no longer writing status;
- corrections of open shifts, voiding, `for_another`, `disownShift`, `lunchSpans`;
- `first_seq`, `confirm_roster_person` and `roster_account`;
- the keep budget's tiers;
- the two-phone end-to-end harness;
- the office completing requests on the dashboard;
- the crew web app.

---

## Stage A: rules and the server

### Task 1: Record shapes in shared code

**Files:**
- Create: `src/domain/recordShape.ts`, `src/domain/__tests__/recordShape.test.ts`, `src/domain/__tests__/fixtures/records.json`
- Modify: `dashboard/src/lib/validate.ts` (becomes re-exports)

**Interfaces:**
- Consumes: `SyncKind` (`src/domain/sync.ts`), `EQUIPMENT_CATEGORIES` (`src/domain/receive.ts`, where it stays).
- Produces:
  - `problemWith(kind: SyncKind, data: Record<string, unknown>, options?: { strict?: boolean }): string | undefined`. Lenient is today's dashboard check word for word.
  - `holdsPrivate(value: unknown): boolean`: the private-key pattern of `receive.ts`. That module's private copy goes in Task 10.
  - `records.json`: `{ good: { kind, id, data }[]; bad: { kind, id, data, problem }[]; lenientOnly: { kind, id, data }[] }`, covering `shift`, `denied`, `leave`, `inspection`, `opLog`, `exam` and `mrf`, made-up throughout. Its good cases are also the database tests' records from Task 5a.

- [ ] **Step 1: Write the failing tests**

```ts
it('reads every good record of the seven kinds, strict and lenient', () => {
  for (const { kind, data } of FIXTURE.good) {
    expect(problemWith(kind, data, { strict: true })).toBeUndefined();
    expect(problemWith(kind, data)).toBeUndefined();
  }
});
it('names what is wrong with every bad record when strict', () => {
  for (const { kind, data, problem } of FIXTURE.bad) expect(problemWith(kind, data, { strict: true })).toBe(problem);
});
it('reads leniently what strict refuses for want of a field the app always writes', () => {
  for (const { kind, data } of FIXTURE.lenientOnly) {
    expect(problemWith(kind, data, { strict: true })).toBeDefined();
    expect(problemWith(kind, data)).toBeUndefined();
  }
});
it('takes a request number only as a whole number from 1 to 9,999,999 when strict', () => {
  for (const n of [0, 1.5, 10_000_000, 1e15]) expect(problemWith('mrf', { ...REQUEST, number: n }, { strict: true })).toBeDefined();
  for (const n of [1, 1001, 9_999_999]) expect(problemWith('mrf', { ...REQUEST, number: n }, { strict: true })).toBeUndefined();
});
it('finds a private field at any depth, in any capitals', () => {
  expect(holdsPrivate({ a: [{ PayRate: 1 }] })).toBe(true);
  expect(holdsPrivate({ note: 'rate' })).toBe(false);
});
```

- [ ] **Step 2:** Run `npx jest src/domain/__tests__/recordShape.test.ts`. Expected: FAIL, because the module does not exist.
- [ ] **Step 3: Implement.** Move `problemWith` and its helpers from `dashboard/src/lib/validate.ts`; `CATEGORIES` becomes `EQUIPMENT_CATEGORIES`. Strict also requires each of these (the app's own writers always write them):
  - `shift.lunches` and `shift.breaks` as lists;
  - `exam.sheetId` as text;
  - `mrf.history` and `mrf.items` as lists, `mrf.priority`, `mrf.taggedOut` and `mrf.description`;
  - `leave.enteredBy` and `leave.at`;
  - `opLog.inspectionId`.

  `validate.ts` re-exports what the dashboard imports: `problemWith`, `isObj`, `isStr`, `isNum`, `isArr` and `CATEGORIES`.
- [ ] **Step 4:** Run the test, `npm run typecheck`, and `cd dashboard && npm test && npm run build`. Expected: PASS, with `validate.test.ts` unchanged.
- [ ] **Step 5: Commit** "Record shapes: the dashboard's checks in shared code, with a strict reading for phones".

### Task 2: The keep window, and the one rule for an open checklist

**Files:**
- Create:
  - `src/domain/keep.ts`, `src/domain/__tests__/keep.test.ts`, `src/domain/__tests__/fixtures/keep.json`;
  - `src/domain/openItems.ts` (every build), `src/domain/__tests__/openItems.test.ts`.

**Interfaces:**
- Consumes: `revOf`, `Synced` (`sync.ts`); `startOfDay` (`src/util/format.ts`); the record types.
- Produces:

```ts
// src/domain/openItems.ts: the one rule for an open checklist (the dashboard's openBadOrders keeps it in Task 13)
export function badOrderOpen(inspection: Inspection, mrfs: readonly Mrf[]): boolean; // a Bad Order answer, and the request its mrfId names is not completed with a completedAt

// src/domain/keep.ts
export type TimedKind = 'shift' | 'denied' | 'leave' | 'inspection' | 'opLog' | 'exam' | 'mrf';
export const KEEP_DAYS = { supervisor: 70, crew: 7 } as const;
export const KEEP_BYTES = { phone: 8_388_608, web: 1_572_864 } as const;
export function keepFrom(now: number, role: Role | 'none' | null): number;          // startOfDay(addDays(startOfDay(now), -days)): calendar days back; 'supervisor' 70, else 7
export function recordTime(kind: TimedKind, record: object): number | null;          // spec section 2's table
export function stillOpen(kind: TimedKind, record: object, mrfs: readonly Mrf[]): boolean; // inspection: badOrderOpen
export function ownRecord(kind: TimedKind, record: object, me: string): boolean;     // employeeId === me; mrf: requestedBy === me
export interface KeepState { shifts; denied; leave; inspections; opLogs; exams; mrfs; synced: Synced; sent: Readonly<Record<string, string>>; held: Readonly<Record<string, { rev: string }>>; unconfirmed: Readonly<Record<string, true>> } // readonly lists; sent, held, unconfirmed are receiving's
export interface KeepContext { now: number; me: string | null; role: Role | 'none' | null; budgetBytes: number }
export interface KeepPatch { shifts: Shift[]; denied: DeniedPunch[]; leave: LeaveEntry[]; inspections: Inspection[]; opLogs: OperatingLog[]; exams: AreaExam[]; mrfs: Mrf[]; synced: Synced; sent: Record<string, string>; keptFrom: number; trimmed: number }
export function trimReceived(state: KeepState, ctx: KeepContext): KeepPatch;         // lists unchanged (same objects) when trimmed is 0
```

- Links are kept both ways, to a fixed point: a kept checklist or exam keeps the request its `mrfId` (or a line's `mrfId`) names; a kept request keeps the checklist or exam its `inspectionId` or `examId` names; a kept use keeps the checklist its `inspectionId` names, and a kept checklist keeps the uses made under it.
- `keep.json`: `{ now, cases: { name, kind, record, with?: { kind, id, record, mine? }[], mine, supervisorKeeps, crewKeeps }[] }`.
  - `with` lists the records the server holds too (the request a checklist names, say). Task 5 pushes them first.
  - `mine` means both senses at once: the record's person is the reader's person, and the reader's account sent it first.
  - Every record in it is in the strict shape (`problemWith(…, { strict: true })`), since Task 5 pushes them.
  - It holds no case kept only because a kept request names it (the checklist or exam a request names). The server need not send those (spec section 2), so that direction is tested in this task's unit tests alone.

- [ ] **Step 1: Write the failing tests:**
  - `badOrderOpen: a checklist with a Bad Order is open until the request its mrfId names is completed with a date`
  - `keepFrom gives 70 days on a supervisor's phone and 7 on any other, from the start of the day`
  - `recordTime and stillOpen follow the spec's table for every kind`
  - `trims another person's closed record older than the window, with its synced and sent entries, so nothing is sent for it`: after the trim, `changesToSend(...)` holds no change for its key.
  - `keeps what waits to be sent, what is held, what is unconfirmed, the person's own and what is open`
  - `keeps the request a kept checklist or exam line names, and the checklist or exam a kept request names`: in the case of Bo's own checklist, which names a request Ana made and completed, both stay, and the checklist reads corrected.
  - `keeps a shift with no clock-out whatever its age`
  - `trims nothing when the phone's person is not known` (`me: null`)
  - `takes the oldest of the rest past the budget, and notes where the phone's records start`: `keptFrom` is `keepFrom`, or the time of the oldest record of others kept when the budget cut.
  - `every fixture case is kept or let go as it says`
  - `every record of the fixture reads strictly`
- [ ] **Step 2:** Run the two test files. Expected: FAIL.
- [ ] **Step 3: Implement.** A record's size is its `JSON.stringify` length, cached in a `WeakMap`. The budget counts only other people's closed records in step, newest first; open, linked, held and unconfirmed records are never in it.
- [ ] **Step 4:** Run the tests and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** "Keep window: what a phone keeps of other people's records, links both ways".

### Task 3: Putting a change on top of the company's version

**Files:**
- Create: `src/domain/onTop.ts`, `src/domain/__tests__/onTop.test.ts`, `src/domain/__tests__/fixtures/onTop.json`

**Interfaces:**
- Consumes: `TimedKind` (Task 2), `fmtDate` and `fmtTime` (`src/util/format.ts`), the record types.
- Produces:

```ts
export interface OnTopContext { me: string | null; whose: readonly string[]; supervisor: boolean; web: boolean; nameOf(employeeId: string | undefined): string; unitOf(equipmentId: string | undefined): string } // whose and web by later rulings (Task 10's fix, lane f3)
export function onTop(kind: TimedKind, theirs: object, mine: object, ctx: OnTopContext): { record: object; words: string[] };
```

- `onTop.json`: `{ cases: { name, kind, with?: { kind, id, record }[], theirs, mine, ctx: { me, supervisor }, result, sender: 'supervisor' | 'crew' | 'maker' }[] }`.
  - `with` lists what the server must hold first (the request that backs a fix, say).
  - `result` is written by hand from the spec. The test checks `onTop` gives it; it is never generated from `onTop`.
  - It has at least one case per kind and per reader. Task 6 sends each `result` on top of `theirs`.
  - Every record in it is in the strict shape, since Task 6 pushes them.

- [ ] **Step 1: Write the failing tests.** One per rule of spec section 4, each asserting the record and the exact words:
  - `a correction made here does not go onto a version corrected elsewhere, and says so`
  - `a correction made from an older version does not erase a clock-out that reached the company first`: `R` has the person's real clock-out and no edits, `L` a supervisor's correction setting the end; `R` stands, with the words.
  - `my second correction on top of my own earlier one, whose answer was lost, goes as made`
  - `a closed shift stands; a different clock-out is said with both times; a lunch it lacks is said`
  - `an open shift takes my clock-out, meal note, a lunch that overlaps none of theirs, a new break and the end of their open break, appended`
  - `my lunch that overlaps one of theirs is the same lunch, and nothing is added`
  - `the first decision after a defect stands, and a different one is said`
  - `the first end of use stands, and a different one is said with its time and hours`
  - `the first date fixed on each exam line stands, and a different one is said`; `a request pointer goes only where the line has none`
  - `a completed request stands, and my work on it is said with my remarks`
  - `a request's history is theirs followed by the entries of mine it lacks, its status the further on`
  - `an assignment of mine goes only on a supervisor's phone and only where theirs has none`
  - `my work goes only on a supervisor's phone or the assignee's; otherwise it is said, remarks kept`
  - `paid leave and a turned-down punch are always theirs`
  - `onTop gives mine back when mine was made from theirs or only adds to it`: generate sequences of punches, corrections and request work, each made on top of the one before. For every earlier version, `onTop(earlier, latest).record` deep-equals `latest`.
  - `every fixture case gives its hand-written result`
  - `every record of the fixture reads strictly`
- [ ] **Step 2:** Run `npx jest src/domain/__tests__/onTop.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the rules of spec section 4.
  - A lunch "overlaps" when their 30 minutes meet (`LUNCH_MS` from each start, or the end each has).
  - History entries match on `at`, `by`, `status` and `assignedTo`. Edits match on `at`, `byEmployeeId` and `field`.
  - When `L` has an edit `R` lacks, the result is `L` only when `R` holds nothing `L` lacks: no edit, clock-out, meal note, lunch or break of `R`'s missing from `L`, matched by value (a clock-out at another time is missing). Otherwise `R` stands, with the words. So a late real clock-out is never overwritten by a stale correction.
- [ ] **Step 4:** Run the test and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** "onTop: what a phone added goes on top of the company's version, by content".

### Task 5a: Database tests push records of the shapes the app writes

Task 5a was added after Task 5 was numbered. It runs here, after Task 3 and before Task 4, so every migration of this plan meets strict records in the suite.

**Files:**
- Modify:
  - `supabase/tests/harness.mjs`;
  - `records.db.mjs`: its `recordOf`;
  - the shift literals in `account_deletion.db.mjs`, `billing.db.mjs`, `crew_auth.db.mjs`, `delete_account.db.mjs` and `supervisor_tools.db.mjs`.

  Not `record_rules.db.mjs`: its builders are strict already, and only its "supervisor wins" case changes, in Task 6.

**Interfaces:**
- Consumes: `src/domain/__tests__/fixtures/records.json` (Task 1).
- Produces: `sampleRecord(kind: string, id: string, patch?: object): object` in `harness.mjs`. It is a copy of the fixture's first good case of the kind, with the id and the patch applied. Task 5's new test records use it too.

- [ ] **Step 1:** Replace those builders with `sampleRecord`. Some keep a field a test turns on (`clockOut`, `status`, `day`); pass those as the patch, in the shape the app writes them.
- [ ] **Step 2:** Run `cd supabase/tests && npm test` against today's migrations. Expected: PASS. Strict records are taken today, so nothing a test asserts changes.
- [ ] **Step 3: Commit** "DB tests: push the seven kinds in the shapes the app writes".

### Task 4: Server: the shape of the seven kinds

**Files:**
- Create: `supabase/migrations/20261130000100_seven_kinds_shapes.sql`, `supabase/checks/record_shapes.sql`, `supabase/tests/seven_kinds_shapes.db.mjs`
- Modify: `supabase/tests/security.db.mjs` (function lists)

**Interfaces:**
- Consumes: `src/domain/__tests__/fixtures/records.json` (Task 1).
- Produces: `public.record_problem(kind text, id text, data jsonb) returns text`. It is immutable, with `set search_path = pg_catalog, pg_temp`. It is revoked from `public`, `anon`, `authenticated` and `service_role`, with no grant. It answers null when the record reads strictly and its `id` is the row's, else what is wrong.

- [ ] **Step 1: Write the failing tests:**
  - `takes every good record of the fixture and names every bad one, as the phones' strict check does`: null where `problemWith(..., { strict: true })` is undefined, and not null otherwise.
  - `names a record whose id is not its row's`
  - `no API role can call it`
  - `the check script names exactly the stored rows record_problem names`: insert good and bad rows as the owner, then run `record_shapes.sql`.
- [ ] **Step 2:** Run `cd supabase/tests && node --test seven_kinds_shapes.db.mjs`. Expected: FAIL.
- [ ] **Step 3: Write the migration and the check script.** The script is a plain read-only `select kind, id, problem` over the seven kinds, written out, so it runs on the live project before the function exists.
- [ ] **Step 4:** Run the file, then `npm test` in `supabase/tests`. Expected: PASS.
- [ ] **Step 5: Commit** "Server: the seven kinds' shape, as phones read them".

### Task 5: Server: `read_company_records`

**Files:**
- Create: `supabase/migrations/20261130000200_read_company_records.sql`, `supabase/tests/read_company_records.db.mjs`
- Modify: `supabase/tests/security.db.mjs`

**Interfaces:**
- Consumes: `is_member`, `is_supervisor` and `records_open_company_ids` (existing); `fixtures/keep.json` (Task 2); `sampleRecord` (Task 5a) for the test's own records.
- Produces: `public.read_company_records(company_id uuid, after bigint, max integer, since bigint) returns table (kind text, id text, rev text, seq bigint, deleted boolean, data jsonb)`. It is `plpgsql`, `stable`, `security definer`, with `#variable_conflict use_column`. Execute is granted to `authenticated` only.
  - Refusals: `42501` when signed out, `PT404` for a non-member, `PT402` for a supervisor of a company without MineMuster.
  - Who reads what: a supervisor reads every kind; a member reads `settings`, `employee` (`data - 'payrollId'`), `equipment`, `areaSheet`, `inspection`, `opLog`, `exam` and `mrf`, plus `shift` and `denied` where `created_by = caller and not created_by_supervisor`.
  - The window: a row of the seven kinds comes when it is deleted, or `created_by = caller`, or it is open, or its time is at or after `since`, or it was written at or after `since` (`updated_at >= to_timestamp(since / 1000.0)`), or `since` is null (spec section 2). A time that is not a number counts as inside.
  - Links: a request also comes when its `inspectionId` or `examId` names a record the caller's account sent first. That is two primary-key lookups. What a row it sends names comes too, to a fixed point: the request a checklist's or an exam line's `mrfId` names, the checklist a use's `inspectionId` names, and the uses whose `inspectionId` names a checklist it sends. Only the checklist or exam a request names is the phone's alone.
  - Paging: `seq > after`, in `seq` order, `limit least(greatest(coalesce(max, 200), 1), 500)`.

- [ ] **Step 1: Write the failing tests:**
  - `gives a supervisor every kind by seq, payroll IDs and deletions included`
  - `gives crew the settings, the roster without payroll IDs, the fleet, the sheets and every checklist, use, exam and request, but only the shifts and turned-down punches their own account sent as crew, and no leave`
  - `refuses a non-member with PT404 and a supervisor of a company without MineMuster with PT402, while its crew still read`
  - `leaves out other people's closed records older than since, and returns every record the fixture says a phone keeps, for the reader it names`: each case's `with` records are pushed first. As the owner, the test then sets each row's `updated_at` back to its record's time, so a row is old only when it was also written long ago.
  - `sends another person's old record that was closed since, whatever its time, so a phone that held it open sees it closed`
  - `returns the caller's own records whatever their age, and the request their checklist or exam names`
  - `returns what a row it sends names, to a fixed point: the request on a checklist's or an exam line's mrfId, the checklist a use names, and the uses that name a checklist`
  - `returns a record whose time is not a number`
  - `gives at most 500 rows a call, at least 1, and 200 when no size is asked for`
  - `reads a made-up year of a 40-person company through records_seq`: `explain` names the index, as `office_changes.db.mjs` does for `records_shared_seq`.
- [ ] **Step 2:** Run `node --test read_company_records.db.mjs`. Expected: FAIL.
- [ ] **Step 3: Write the migration.** Guard each time with `case when jsonb_typeof(x) = 'number' then ... end`. "Open" for a checklist is `badOrderOpen`'s rule, looking up the request its `mrfId` names by primary key.
- [ ] **Step 4:** Run the file and the whole db suite. Expected: PASS.
- [ ] **Step 5: Commit** "Server: phones read every kind they may, within their window".

### Task 6: Server: `push_records` for the seven kinds

**Files:**
- Create: `supabase/migrations/20261130000300_seven_kinds_on_top.sql`, `supabase/tests/seven_kinds_on_top.db.mjs`
- Modify:
  - `supabase/tests/records.db.mjs`: the cases that held a supervisor's stale write as taken;
  - `supabase/tests/record_rules.db.mjs`: "among supervisors, the latest change still wins and says conflict" becomes `superseded`;
  - `supabase/tests/security.db.mjs`.

**Interfaces:**
- Consumes: `record_problem` (Task 4); `sampleRecord` (Task 5a); `fixtures/records.json` (Task 1); `fixtures/onTop.json` (Task 3); `badOrderOpen`'s rule (Task 2); `exam_as_signed` (`20261117000300`); `unit_status_floor` (`20261120000100`).
- Produces:
  - `push_records(company_id uuid, changes jsonb)`, re-created from `20261120000100` with five changes, and nothing else:
    - a record of the seven kinds that is not removed and has a `record_problem` is `malformed`, with its problem;
    - the stale rule's `not supervisor and` is removed;
    - a supervisor's change that carries a base, onto a row of the seven kinds that someone else deleted, is answered `deleted` and writes nothing, as the four kinds already are (a re-add with no base, and a change onto the caller's own deletion, are still taken);
    - for a member whose change to an exam or checklist is not their own, `request_backed_change` is asked before `member_change_refusal` answers `not_yours`;
    - a member's change that raises a unit's `status` above the stored one is taken only when it is backed: `unit_status_floor` is at least the new status, or an open Bad Order checklist on the unit backs it. That is `badOrderOpen`'s rule (Task 2): `bad_order` for out of service, any result but `pass` for a defect, and the request its `mrfId` names not completed with a `completedAt`. `seq` order plays no part, so another write to the unit between the checklist and the raise changes nothing. Otherwise the answer is `open_request`, with `floor` set to `unit_status_floor`. New index: `records_inspection_unit on public.records (company_id, (data ->> 'equipmentId')) where kind = 'inspection' and data ? 'equipmentId'`. Each partial index names its key in its condition, and its query names the same term: with no planner statistics, an index whose condition names only a kind serves every key lookup of that kind.
  - `public.request_backed_change(company_id uuid, kind text, id text, was jsonb, now_is jsonb) returns boolean`. It is stable, with no API role. It is true only when:
    - for an exam, `exam_as_signed` of both is equal, and each changed line gains a `mrfId`, a `fixed`, or both, and nothing else. The request must name the line (`examId`, and `findingKey` `row:<id>` or `cond:<id>`) and not be deleted. A `fixed` must equal `{ at: completedAt, by: completedBy, note: remarks }` of a completed request that names the line, whichever request the line points to (spec section 5), found through `records_mrf_exam on public.records (company_id, (data ->> 'examId')) where kind = 'mrf' and data ? 'examId'`.
    - for a checklist, `now_is - 'mrfId'` equals `was - 'mrfId'`, `was` has no `mrfId`, and the new one names a request whose `inspectionId` is the checklist.

- [ ] **Step 1: Write the failing tests:**
  - `sets aside a malformed record of the seven kinds from anyone, and writes nothing`, over the fixture's bad cases.
  - `sets aside a supervisor's change made from an older version when someone else wrote the server's`, answered `superseded`.
  - `still takes the caller's own change on top of their own after a lost answer`
  - `takes a date fixed on someone else's exam line that a request completed earlier in the call backs`
  - `takes a line gaining its request and its date fixed in one change`
  - `refuses a date fixed that differs from the completion, or whose request is open, or names another line`, each answered `not_yours`.
  - `takes a request pointer on someone else's exam line or checklist when the request names it, only where there was none`
  - `answers a crew member's raise with nothing open behind it open_request, with the floor`
  - `takes a crew raise that an open request or an open Bad Order checklist on the unit backs, even with another write to the unit in between`
  - `refuses a crew raise backed only by a checklist whose request was completed`
  - `takes every onTop fixture result, sent by the reader it names, on top of the version it was made from`: each case's `with` records are pushed first.
- [ ] **Step 2:** Run `node --test seven_kinds_on_top.db.mjs`. Expected: FAIL.
- [ ] **Step 3: Write the migration.** Diff `push_records` against `20261120000100`'s definition and read the diff line by line: five hunks only.
- [ ] **Step 4:** Run the file and the whole db suite. Expected: PASS. Name each changed `records.db.mjs` and `record_rules.db.mjs` case in the commit message.
- [ ] **Step 5: Commit** "Server: the seven kinds written only on top of their version; fixes a request backs; backed raises".

## Stage B: phones receive every kind

### Task 7: The store's rules for shared records

**Files:**
- Modify: `src/store/useStore.ts` (`logDenied`, `editShiftTimes`, `createMrf`, `requestTargetProblem`, `decideAfterDefect`), `src/screens/equipment/InspectionResultScreen.tsx` (shows `decideAfterDefect`'s error)
- Create: `src/store/__tests__/sharedRecords.store.test.ts`

**Interfaces:**
- Consumes: `openShiftOf`, `staleShiftOf`, `isSupervisor` (store); `examFindings` (`areaExam.ts`); `revOf` (`sync.ts`).
- Produces:
  - `decideAfterDefect(inspectionId: string, decision: 'operate' | 'parked'): Result` (was `void`).
  - `logDenied` keeps the last 200 of the person's own. It lets the oldest go only when it is in step (`revOf(punch) === synced[key]`), dropping its `synced` entry with it.
  - `editShiftTimes` refuses someone else's shift while `openShiftOf` holds it.

- [ ] **Step 1: Write the failing tests:**
  - `keeps the last 200 of the person's own turned-down punches, and sends no deletion for the one it lets go`: after 201, `changesToSend` holds no `DELETED` change.
  - `never cuts a turned-down punch that has not reached the company`
  - `never lets go of someone else's turned-down punch`
  - `refuses a correction of someone else's open shift with "{Name} is still on this shift. Correct it once they have clocked out.", and takes one once it is closed or 16 hours old`
  - `still lets a supervisor correct their own open shift`
  - `refuses a second request for an exam line that names one already, even one not on this phone`
  - `refuses a second request for a checklist that another request names`
  - `lets only the checklist's operator or a supervisor decide after a defect`
- [ ] **Step 2:** Run `npx jest src/store/__tests__/sharedRecords.store.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the five changes.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** "Store: one writer per open shift, no deletion for a cut punch, one request per line".

### Task 8: Receiving at version 11

**Files:**
- Modify: `src/domain/receive.ts`, `src/domain/sync.ts` (`ReceivedRow.kind: SyncKind`), `src/store/migrate.ts`, `src/store/useStore.ts` (`applyStanding`, `signInDeleted`, `markSending`)
- Test: `src/domain/__tests__/receive.test.ts`, `src/store/__tests__/migrate.test.ts`, `src/store/__tests__/receive.store.test.ts`

**Interfaces:**
- Consumes: `signInPerson` (`access.ts`).
- Produces:
  - `RECEIVE_READS = 2`.
  - `Receiving` gains `reads: number`, `wholeAt: number | null`, `keptFrom: number | null` and `unconfirmed: Readonly<Record<string, true>>`. `freshReceiving` sets `reads: 1`, so the four kinds come first (Task 12), with `wholeAt` and `keptFrom` null and `unconfirmed` empty.
  - `mergeRows` takes only the four kinds' rows (`ReferenceRow`, with a type guard `isReferenceRow`), so the wider `ReceivedRow.kind` typechecks.
  - `standingChange(state: StandingState, standing: Standing | null, whose: readonly string[])` returns the same shape (`StandingState` is `{ employees; shifts; denied; leave; synced; receiving }`). `whose` are the phone's own people: the person its sign-in is for and the person signed in on it, whichever are known:
    - a role change, besides reading from 0 under a new epoch, resets `wholeAt`;
    - made crew, or not on the roster, it also drops the `shift`, `denied` and `leave` records that are in step and whose `employeeId` is not in `whose` (none when `whose` is empty), with their `synced` entries and `sent` marks. In step: the version is the one confirmed, the key is not held and not unconfirmed.
  - `signInGone(state: StandingState, whose: readonly string[])` drops other people's hours in step the same way.
  - `STATE_VERSION = 11`. The step gives `receiving`:
    - `epoch + 1` and `cursor: 0`;
    - `reads` set to `RECEIVE_READS` when `caughtUpAt` is set, else 1;
    - `wholeAt: null`, `keptFrom: null`;
    - every `synced` key of the seven kinds in `unconfirmed`.

    It keeps `caughtUpAt`. It drops each `synced` key `denied:<id>` whose record is gone, with that key's `sent` mark and hold. A phone with no saved `receiving` that left a company (`syncedWith`) holding entries of the seven kinds gets `{ ...freshReceiving(syncedWith), unconfirmed }`.
  - `markSending` marks every kind.

- [ ] **Step 1: Write the failing tests:**
  - `a fresh receiving reads the four kinds first`
  - `version 11 reads every kind again from the start, keeps caughtUpAt, marks the seven kinds unconfirmed, and cancels a cut punch's waiting deletion, its mark and its hold`
  - `a role change reads again from 0 and resets wholeAt`
  - `a phone made crew loses other people's hours that are in step, and keeps what is not sent`
  - `a phone whose sign-in is off the roster loses other people's hours in step and keeps its person's open shift`
  - `a deleted sign-in lets go of other people's hours in step`
  - `with its person unknown, a standing change takes no hours off`
  - `marks every kind it sends`
- [ ] **Step 2:** Run the three test files. Expected: FAIL.
- [ ] **Step 3: Implement.** `applyStanding` and `signInDeleted` pass `whose` (`hoursStay()` in the store): `signInPerson(employees, receiving)`'s person and the session's person, whichever are known. `phonesPerson()` is the one `me` later tasks take: the sign-in's person, else the session's.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** "Receiving 11: every kind read again; unconfirmed keys; a phone made crew lets go of others' hours".

### Task 9: Merging every kind

**Files:**
- Create: `src/domain/merge.ts`, `src/domain/__tests__/merge.test.ts`

**Interfaces:**
- Consumes: `mergeRows`, `readRecord`, `ReceiveState` and `Received` (`receive.ts`, unchanged in this task); `problemWith` and `holdsPrivate` (Task 1); `onTop` (Task 3).
- Produces:

```ts
export interface MergeContext extends OnTopContext { now: number }
export interface MergeState extends ReceiveState { shifts; denied; leave; inspections; exams; mrfSeq: number } // readonly lists
export interface Merged extends Received { shifts: Shift[]; denied: DeniedPunch[]; leave: LeaveEntry[]; inspections: Inspection[]; opLogs: OperatingLog[]; exams: AreaExam[]; mrfs: Mrf[]; mrfSeq: number; ownShiftChanged: boolean }
export function readReceived(kind: SyncKind, id: string, data: unknown): object | null; // four kinds: readRecord; seven: strict shape, id, no private field
export function mergePage(state: MergeState, rows: readonly ReceivedRow[], ctx: MergeContext): Merged;
export type MergePage = typeof mergePage;
```

- `mergePage` runs in this order (spec section 4):
  1. It folds the seven kinds' rows by the table.
  2. It calls `mergeRows` on the four kinds' rows with the **merged** `mrfs`, and with `opLogs` cut to the phone's own people's (`ctx.whose`) for `gone`.
  3. It sets `receiving.cursor` to the highest `seq` of every row of the page. It sets `caughtUpAt` (and `wholeAt`, only while `receiving.reads >= 2`) only when the page itself is empty, overriding what `mergeRows` set from its share of the rows.
- A key in `unconfirmed` is merged as never confirmed (`onTop`, with words) and leaves `unconfirmed`. It also leaves it when `R.rev === S`, since the server holds that version, or when `R` is deleted.
- Every seven-kind key it takes or drops loses its `sent` mark and its `held` entry, as `took()` and `dropped()` do for the four kinds.

- [ ] **Step 1: Write the failing tests.** One per row of spec section 4's table, for a shift, a request and paid leave:
  - deleted, with and without a change here;
  - new;
  - a removal that still goes, and one put back with its words;
  - not changed here;
  - changed here with `R.rev === S`;
  - changed and moved, through `onTop`.

  Also:
  - `a completion and the unit it lowers on one page leave the unit lowered and nothing to send`
  - `a page of only the seven kinds moves the cursor and does not mark the phone caught up`
  - `an unconfirmed record from before version 11 goes through onTop, keeping a completion the server never took, with its words`
  - `an unconfirmed key leaves unconfirmed when its row is the phone's version, or deleted`
  - `an empty page sets wholeAt only while the phone reads every kind`
  - `a unit taken out while someone else uses it is not kept in gone`
  - `taking or dropping a record clears its sent mark and its hold`
  - `merges the four kinds as mergeRows does`
  - `moves mrfSeq past received numbers within 10,000 of its own, and not past a forged one`
  - `passes over a row of the seven kinds that is not the strict shape, holds a private field or names another id`
  - `reports when the signed-in person's open shift changed`
  - `applying a page twice changes nothing the second time`
- [ ] **Step 2:** Run `npx jest src/domain/__tests__/merge.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `mergePage` in that order. Notices go through `withNotices`.
- [ ] **Step 4:** Run the test and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** "Merge: the seven kinds first, then the four with the merged requests".

### Task 10: The store applies and trims through the folded receiver

**Files:**
- Create: `src/services/receiver.ts`, `src/__tests__/folded.test.ts`
- Modify:
  - `src/store/useStore.ts`;
  - `src/domain/receive.ts`: `mergeRows`, `readRecord`, their helpers and the private `PRIVATE` and `holdsPrivate` move out;
  - `src/domain/merge.ts`: takes them, keeping Task 9's `gone` cut and using Task 1's `holdsPrivate`;
  - `src/services/sync.ts`: the one call to `applyReceived`;
  - `src/domain/__tests__/receive.test.ts`: its `mergeRows` and `readRecord` cases move to `merge.test.ts`;
  - `src/store/__tests__/receive.store.test.ts`;
  - `src/services/__tests__/connection.test.ts`.

**Interfaces:**
- Consumes: `mergePage` (Task 9), `trimReceived`, `keepFrom` and `KEEP_BYTES` (Task 2).
- Produces:
  - `receiver: { mergePage; trimReceived; keepFrom; KEEP_BYTES } | null`, loaded by `require('../domain/merge')` behind `process.env.EXPO_PUBLIC_SUPABASE_URL && process.env.EXPO_PUBLIC_SUPABASE_KEY && process.env.EXPO_PUBLIC_DEMO === '0'`, and non-null only with `CAN_SEND`. `merge.ts` re-exports Task 2's functions.
  - `applyReceived(ctx: ReceiveContext, rows: readonly ReceivedRow[], merge: MergePage): { ownShiftChanged: boolean } | null`. Null means not applied; `ownShiftChanged` is never saved. The merge context is built in the store: `me` as in Task 8, `supervisor: isSupervisor()`, and names from `employees` and `equipment`.
  - `trimKept(ctx: ReceiveContext, trim: typeof trimReceived, budgetBytes: number): boolean`. It builds `KeepState` from the lists, `synced` and `receiving`'s `sent`, `held` and `unconfirmed`. It writes back the lists, `synced`, `receiving.sent` and `receiving.keptFrom` in one set.
  - `readsChanged(ctx: ReceiveContext, reads: number): void`: `epoch + 1`, `cursor: 0`, `reads`, `wholeAt: null`.
  - `floorWords(unit, floor, sent?)`. When the status sent was worse than the floor (a raise the company refused), it says "Unit {unit} was not marked {red tagged | for a defect} at the company: nothing open there backs it. This phone shows the company's status."

- [ ] **Step 1: Write the failing tests:**
  - `applyReceived merges with the merge it is given, answers whether the person's open shift changed, and applies nothing for another company, account or epoch`
  - `applyReceived never writes accounts, payRates, session, lunchReminders or demoLocation, whatever a page holds`
  - `trimKept takes off what the window lets go and leaves nothing to send for it`
  - `readsChanged starts reading again from 0 under a new epoch`
  - `keepFloor says a refused raise in its own words`
  - `has no receiver in a build that names no server, in a preview, or with the sample crew`, in `connection.test.ts`'s `which builds connect`.
  - `every-build code imports none of merge, onTop, keep or recordShape`: `folded.test.ts` walks the static `import` and `export … from` statements from `App.tsx`, skipping `import type`.
- [ ] **Step 2:** Run those files. Expected: FAIL.
- [ ] **Step 3: Implement**, then move `mergeRows`, `readRecord` and their readers out of `receive.ts`. Keep `EQUIPMENT_CATEGORIES`, `changedFields`, `listed`, `statusFromRequests` and `worseStatus` there for the dashboard.
- [ ] **Step 4:** Run `npm test`, `npm run typecheck` and `cd dashboard && npm test && npm run build`, then build the preview. Expected: PASS, the preview under 2,097,152 bytes, and the bundle with no "was completed by" and no `mergeRows` words.
- [ ] **Step 5: Commit** "Store: pages applied and kept records trimmed through the folded receiver".

### Task 11: The transport and the server's answers

**Files:**
- Modify: `src/domain/sync.ts` (types, `sendWaiting` options), `src/domain/serverAnswers.ts`, `src/services/server.ts`, `src/services/sync.ts` (the existing `pull` call)
- Test: `src/domain/__tests__/server.test.ts`, `src/services/__tests__/server.test.ts`, `src/domain/__tests__/sync.test.ts`

**Interfaces:**
- Produces:
  - `SyncTransport.pull?(after: number, max: number, since: number | null, which: 'reference' | 'all', signal?: AbortSignal): Promise<ReceivedRow[]>`. `'reference'` reads `read_shared_records`; `'all'` reads `read_company_records`.
  - On `PGRST202` for `'all'`, `pull` throws a `SendError` marked `missingRead: true`, read by `missingRead(error: unknown): boolean` in `sync.ts`.
  - `SyncTransport.push(changes, signal?, received?: readonly SyncKind[], staleIfRefused?: ReadonlySet<string>)`. `sendWaiting`'s options gain `received` and `staleIfRefused`, passed through.
  - `readRows(raw)` takes every `SyncKind`.
  - `readPushAnswer(raw: unknown, batch: readonly Change[], received: readonly SyncKind[] = REFERENCE_KINDS, staleIfRefused?: ReadonlySet<string>): PushAnswer`.
    - For a received kind, `superseded`, `copy`, `taken` and `deleted` are stale, and `malformed`, `private` and `too_large` are held.
    - A key in `staleIfRefused` answered `not_yours` is stale, not held.
    - `PushAnswer` gains `unconfirmed`: the changes of a kind not received that the server set aside for a reason it does not hold, and that it still counts as sent (in `took`, as before). Task 12a marks them unconfirmed.
  - The round's existing call becomes `pull(r.cursor, r.pageSize, null, 'reference', s)`. That is today's behaviour, so the tree stays green until Task 12.

- [ ] **Step 1: Write the failing tests:**
  - `reads rows of every kind, and throws on a kind the app does not have`
  - `counts superseded, copy, taken and deleted on a received kind as stale, and malformed, private and too_large as held`
  - `reads the seven kinds' answers as today when only the four are received, listing the refusals it counts as sent in unconfirmed`
  - `a not_yours answer on a key the caller names counts as stale`
  - `pull reads read_company_records with the window, and read_shared_records for the reference read`
  - `throws missingRead when the server has no read_company_records`
- [ ] **Step 2:** Run the three files. Expected: FAIL.
- [ ] **Step 3: Implement.** Update the fake transports in `round.test.ts` and `connection.test.ts` to the new `pull` and `push`.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** "Transport: the new read, the reference read, and the answers by the kinds received".

### Task 12: The round: reading

**Files:**
- Modify: `src/services/sync.ts`, `src/domain/sync.ts` (`warmRevs`, `SyncStatus.checking`, `syncWords`, `receiveWords`)
- Test: `src/services/__tests__/round.test.ts`, `src/domain/__tests__/sync.test.ts`

**Interfaces:**
- Consumes: `receiver` (Task 10); `applyReceived`, `trimKept` and `readsChanged` (Task 10); `pull` and `missingRead` (Task 11); `syncReminders` (`src/services/reminders.ts`).
- Produces:
  - `warmRevs(lists: readonly (readonly object[])[], pause: () => Promise<void>, chunk = 50): Promise<void>`.
  - `SyncStatus.checking?: boolean`: optional, so the literal in `ownAccount.store.test.ts` still types.
  - `syncWords` says "Checking what is sent" while checking.
  - `receiveWords` says "Getting your company's records." and "The company's records last came at {time}."
  - In the round:
    - **Warm-up.** Once per start, the versions are warmed before anything counts. Until then, `waitingCounts()` answers the last counts with `checking: true`, for every caller: the round, `setSyncTransport` and the store subscription.
    - **Which read.** At `reads` 1 with `caughtUpAt` set, and the new read not known missing, the round first calls `readsChanged(RECEIVE_READS)`. Then it reads `'all'` when `reads >= 2`, else `'reference'`. When the four kinds' read reaches its first empty page (a fresh sign-in), the round calls `readsChanged(RECEIVE_READS)` there and reads on with `'all'` in the same round, within its budget. Opening the account starts no round, so the rest would otherwise wait for the five-minute read.
    - **A missing read.** On `missingRead` it calls `readsChanged(1)` when `reads` is not 1, and tries the new read again 30 minutes later (kept in memory).
    - `since = receiving.wholeAt ? null : receiver.keepFrom(now, receiving.role)`: the window bounds the epoch's first whole read, and every later read takes every change after the cursor (spec section 2).
    - **After an empty page,** it calls `trimKept` with `KEEP_BYTES.phone`, or `KEEP_BYTES.web` when `Platform.OS === 'web'`.
    - After a page whose `applyReceived` answered `ownShiftChanged`, it calls `syncReminders()`.

- [ ] **Step 1: Write the failing tests:**
  - `at start-up works out every record's version in chunks before anything counts, saying it is checking`
  - `a fresh sign-in reads the four kinds to an empty page first, opens the account, then reads everything from 0 in the same round`
  - `falls back to the four kinds when the new read is missing, and tries it again after 30 minutes`
  - `reads with the window of the sign-in's role, and trims after a catch-up`
  - `after the whole read, reads with no window, so a record closed elsewhere while the phone was away longer than its window comes closed`
  - `a first catch-up before the account opens trims nothing of the sign-in's person`
  - `hands the reminders over again when a page changed the person's own open shift` (with `reminders` mocked)
  - `says what the records row says, in each state`, in `sync.test.ts`.
- [ ] **Step 2:** Run both files. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`, then build the preview. Expected: PASS, and under 2,097,152 bytes.
- [ ] **Step 5: Commit** "Round: the four kinds first, then every kind within the window".

### Task 12a: The round: sending

**Files:**
- Modify:
  - `src/domain/sync.ts` (`sortedChanges`, `SendHere`), `src/services/sync.ts`;
  - `src/store/useStore.ts`: `sortedHere`, which `forgetPhone` and `nothingUnsent` count by, and a new `markUnconfirmed`.
- Test:
  - `src/domain/__tests__/sync.test.ts`, `src/services/__tests__/round.test.ts`;
  - the `SendHere` literals the required `me` breaks: `src/store/__tests__/deleteAccount.store.test.ts`, `ownAccount.store.test.ts`, `deleteAccountConnected.store.test.ts` and `src/screens/__tests__/companyAccount.test.tsx`.

**Interfaces:**
- Consumes: Task 11's `push` with `received` and `staleIfRefused`, and its `PushAnswer.unconfirmed`; Task 12's round.
- Produces:
  - `SendHere` gains `me: string | null`, required. Every literal passes it: `sortedNow` in `src/services/sync.ts`, `sortedHere` in the store (the sign-in's person, else the session's), and the four test files above.
  - `SortedChanges` gains `afterRequests: Change[]`: changes to records of the seven kinds whose person is not `me`, that are exams or checklists. In practice these are a date fixed and a request pointer.
  - `sortedChanges(...).now` holds, in order:
    - new records: new units and sheets, then the seven kinds in `SYNC_KINDS` order;
    - changes to records the server has, in the order `mrf`, `shift`, `denied`, `leave`, `inspection`, `opLog`, `exam`, other people's exams and checklists excepted;
    - deletions.
  - `afterRequests` counts as waiting everywhere what waits is counted:
    - `changesToSend`;
    - the round's `waitingNow`, and through it `waitingChanges` and the records row;
    - the store's `sortedHere`, so `forgetPhone` and `nothingUnsent` (`deleteMyAccount` with `clearPhone`) never empty a phone with a date fixed still waiting.
  - `markUnconfirmed(changes: readonly Pick<Change, 'key'>[], companyId: string): void` adds keys to `receiving.unconfirmed`.
  - In the round:
    - step 1 sends `now`; after the read, step 4 sends what still waits of `now`, then `afterReceive`;
    - `afterRequests` goes after the request changes of the same pass are taken. When a request change of the round came back stale, it is sent with its keys as `staleIfRefused`, so a refusal reads and sends it again rather than holding it;
    - `received` is `SYNC_KINDS` when `reads >= 2`, else `REFERENCE_KINDS`. In the latter case, the answer's `unconfirmed` goes to `markUnconfirmed`, so those keys are no new false "in step" entries.

- [ ] **Step 1: Write the failing tests:**
  - `sends new records first, then changes with requests first`: the fake transport records the order; a completed request goes before the unit it lowers.
  - `sends a date fixed on someone else's exam only after the request changes are taken, even when the completion was stale first`: the server answers the completion `superseded` once; the round ends with both taken and nothing held.
  - `reads and sends again when a change of the seven kinds was made from an older version, and ends in step`
  - `an unanswered lunch, then a clock-out, both reach the company in one round`
  - `with only the four kinds read, a refused change of the seven kinds is counted as sent, as before, and marked unconfirmed`
  - `counts what waits behind the request changes as waiting`, in `sync.test.ts`.
  - `signing out is refused while a date fixed on someone else's exam waits`, in the store tests: `forgetPhone` and `nothingUnsent` count `afterRequests`.
- [ ] **Step 2:** Run both files. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`, then build the preview. Expected: PASS, and under 2,097,152 bytes.
- [ ] **Step 5: Commit** "Round: sent in an order the server can take; fixes after the requests that back them".

## Stage C: screens, words and documents

### Task 13: Open items in shared code, and the Crew board

**Files:**
- Modify: `src/domain/openItems.ts`, `src/domain/__tests__/openItems.test.ts` (both from Task 2), `dashboard/src/lib/overview.ts` (re-exports), `src/screens/supervisor/CrewScreen.tsx`, `src/screens/supervisor/MrfQueueScreen.tsx`
- Create: `src/screens/supervisor/__tests__/crewBoard.test.tsx`

**Interfaces:**
- Produces:
  - `openBadOrders(data: { inspections: readonly Inspection[]; equipment: readonly Equipment[]; mrfs: readonly Mrf[] }): OpenBadOrder[]`, moved from `dashboard/src/lib/overview.ts`, with its own `OpenBadOrder` type (no dashboard `Shaped`). It decides "open" with `badOrderOpen`.
  - `repeatedNumbers(mrfs: readonly Mrf[]): Map<number, Mrf[]>`, moved.

- [ ] **Step 1: Write the failing tests:**
  - `openBadOrders lists each Bad Order whose request is not completed, a hazard first`
  - `badOrderOpen and openBadOrders agree on every checklist`
  - `repeatedNumbers finds a request number given out twice`
  - `a danger found on another phone is the first row of Needs you now`: ahead of red-tag requests, lunch alerts and missing clock-outs.
  - `lists open Bad Orders on checklists from every phone, a hazard first, after the conditions`
  - `marks a request number given out twice on the request queue`
  - Also: `overview.test.ts` passes unchanged.
- [ ] **Step 2:** Run the new and changed files. Expected: FAIL.
- [ ] **Step 3: Implement.** The panel order is the spec's (section 8). Show up to 5 Bad Orders, then "And {n} more"; a tap lists the rest in place on the board, each opening its checklist (the safety log opens on today and cannot tell an open Bad Order from a corrected one). The list folds back to five when another tab comes to the front (the tab navigator's `state` event: a tab screen is sent `blur` also when a screen is opened over the tabs).
- [ ] **Step 4:** Run `npm test`, `npm run typecheck` and `cd dashboard && npm test && npm run build`. Expected: PASS.
- [ ] **Step 5: Commit** "Crew board: dangers from every phone first, then the open Bad Orders".

### Task 14: The window on the time screens and their files

**Files:**
- Modify: `src/screens/supervisor/PayrollScreen.tsx`, `TimeLogsScreen.tsx`, `PayrollEmployeeScreen.tsx`, `SafetyLogScreen.tsx`, `src/domain/receive.ts` (`heldFromWords`)
- Create: `src/screens/supervisor/__tests__/window.test.tsx`

**Interfaces:**
- Consumes: `receiving.keptFrom` and `receiving.wholeAt`; `startOfWeek` (`src/util/format.ts`); `settings.workweekStartsOn`.
- Produces:
  - `heldFromWords(from: number, web: boolean): string`. On a phone it says "This phone holds the crew's time from {Sep 21}. Older hours are on the office dashboard."; in a browser, "This browser holds…".
  - A span counts as before the window when `startOfWeek(spanStart, settings.workweekStartsOn) < keptFrom`: `computeRange` starts there.

- [ ] **Step 1: Write the failing tests:**
  - `warns for a period whose first workweek starts before keptFrom, though the period itself does not`. The case: monthly pay, the workweek from Sunday, `keptFrom` Tuesday Sep 29, and a period from Thursday Oct 1.
  - `makes no payroll, time log or safety log file for a span before the window`
  - `makes no payroll file before the first full read, and says "Getting the crew's records. Payroll may be missing hours until they come."`
  - `speaks of this browser on the web`
  - `a phone never connected says neither`
- [ ] **Step 2:** Run the new test. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** "Time screens: say how far back this phone holds the crew's records".

### Task 15: Records no longer on the phone

**Files:**
- Modify: `src/screens/equipment/InspectionDetailScreen.tsx`, `src/screens/exam/AreaExamDetailScreen.tsx`, `src/screens/equipment/MrfDetailScreen.tsx`, `src/screens/hours/ShiftDetailScreen.tsx`
- Create: `src/screens/__tests__/gone.test.tsx`

**Interfaces:**
- Consumes: the store's lists; `editShiftTimes`'s refusal (Task 7).

- [ ] **Step 1: Write the failing tests:**
  - `each detail screen whose record is no longer on the phone says "This record is no longer on this phone. It is on the office dashboard."`, and "This record is no longer in this browser. It is on the office dashboard." on the web.
  - `Shift detail shows the refusal for someone else's open shift, and offers the correction once it is closed`
- [ ] **Step 2:** Run the new test. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** "Detail screens: a record trimmed or taken off says where it is".

### Task 16: Documents and the privacy page

**Files:**
- Modify: `AGENTS.md`, `README.md`, `supabase/README.md`, `site/privacy.html`, `site/security.html`

- [ ] **Step 1: Update `AGENTS.md`:**
  - "Everything works with no signal": what a phone receives by role; the four kinds first, then `read_company_records`; the window, links kept both ways and the trim (no deletion); unconfirmed keys; the order of sending, with other people's exams and checklists after the requests; version 11.
  - "The company server is a build setting": the seven kinds' shape, the stale rule for supervisors, fixes a request backs, and backed raises.
  - "The office dashboard runs the phone's own rules": the sentence "Phones do not receive time, leave, checklists, equipment use, exams or requests, and no page says they do." is replaced.
  - "Lunch is one tap": the hand-over after a page that changed the person's own open shift.
  - "Punch times are never silently changed": someone else's shift is corrected once closed or 16 hours old.
  - The turned-down punch cut takes only one in step and sends no deletion.
- [ ] **Step 2: Update `supabase/README.md`:** "The records", "Sending records", "Reading records", and a section for `read_company_records`. "What the server works out" loses what this closes.
- [ ] **Step 3: Update `site/privacy.html`:** what a phone holds by role, and for how long.
  - A supervisor's phone holds 70 days of everyone's time. That includes punch locations, and the locations of turned-down punches, which can be off site. In a browser they are in the site's storage.
  - A crew phone holds the company's checklists, uses, exams and requests for 7 days, its own records always, and no one else's hours.

  Update the matching line of `site/security.html` and the README's test counts.
- [ ] **Step 4:** Run `npm test` and `cd dashboard && npm test`. Expected: PASS.
- [ ] **Step 5: Commit** "Docs: records reach phones".

## Stage D: people linked

### Task 17: Server: people linked

**Files:**
- Create: `supabase/migrations/20261130000400_people_linked.sql`, `supabase/tests/people_linked.db.mjs`
- Modify: `supabase/tests/security.db.mjs`, `supabase/tests/employee.db.mjs` (what crew cannot write)

**Interfaces:**
- Produces:
  - **The columns.** `roster.employee_id text` (format as a record id; unique index `roster_one_row_per_person (company_id, employee_id) where employee_id is not null`) and `roster.person_from timestamptz`, both with statistics 0. Members read both on their own row through the existing roster select.
  - **Writes.** Column grants (insert and update) for `authenticated` under the existing supervisor policies. A trigger refuses an `employee_id` that names no live `employee` record of the company (`22023`), and sets `person_from = claimed_at` at a claim.
  - **Backfill.** The link is filled by exact name where exactly one live person has the row's name. `person_from = claimed_at` for claimed rows.
  - **`read_company_records` re-created.** A member also reads:
    - `leave`, `shift` and `denied` whose `data ->> 'employeeId'` is their row's `employee_id`, with `created_at >= coalesce(person_from, '-infinity')`;
    - a deleted row of those kinds whose last live version in `record_history` (the highest `version` with `deleted` false) named that person.

    Its window treats a record about the caller's person (`employeeId`; `requestedBy` for a request) as own. Its link rule goes by the person too: a request also comes when its `inspectionId` or `examId` names a checklist or exam about the caller's person, not only one their account sent.
  - **`push_records` re-created.** A member's work on an assigned request is taken only when `assignedTo` is the caller's row's `employee_id`, and an added completion's `completedBy` is too; otherwise `not_yours`.

- [ ] **Step 1: Write the failing tests:**
  - `fills the link by exact name where exactly one live person has it, and leaves the rest`
  - `a supervisor links a row to a live person of the company; crew cannot; one row per person`
  - `a claim sets person_from; a supervisor clearing it shows earlier hours`
  - `crew read the leave and time about their own person that reached the server after person_from, and nobody else's`
  - `a member receives the deletion of leave that named them`
  - `records about the linked person come whatever their age`
  - `the request a checklist about the linked person names comes, though another sign-in sent that checklist`
  - `takes work on an assigned request only from the assignee's linked account, completed in their own name`
  - `an unlinked account's work on an assigned request is not_yours`
- [ ] **Step 2:** Run `node --test people_linked.db.mjs`. Expected: FAIL.
- [ ] **Step 3: Write the migration**, re-creating both functions from Tasks 5 and 6.
- [ ] **Step 4:** Run the whole db suite. Expected: PASS.
- [ ] **Step 5: Commit** "Server: roster rows name their person; crew read their leave".

### Task 18: Stage D on the dashboard and the phone

**Files:**
- Modify:
  - dashboard: `dashboard/src/lib/rosterPeople.ts`, `dashboard/src/lib/api.ts`, `dashboard/src/screens/RosterPage.tsx` and their tests;
  - phone: `src/domain/sync.ts` (`Standing`), `src/domain/serverAnswers.ts` (`readStanding`), `src/services/server.ts` (the standing read), `src/domain/receive.ts` (`standingChange`, `notTakenWords`), `src/store/migrate.ts` (version 12);
  - documents: `AGENTS.md`, `supabase/README.md`, `dashboard/README.md`, `site/privacy.html`.

**Interfaces:**
- Consumes: Task 17's columns.
- Produces:
  - **Dashboard.**
    - `addPeople` writes `employee_id` in a third write, after the person is saved; a failure there leaves **Link to {Name}**.
    - A changed matched pair (`matchRows`) is linked the same way.
    - An unlinked row shows **Link to {Name}** when exactly one person fits and no other active row is written exactly like it (ruled after the first reports: with or without an account, through the one gate every link write goes through; a row written like another says why instead).
    - A claimed crew row shows **Show earlier hours** (`person_from = null`).
  - **Phone.**
    - `Standing` gains `person: string | null` and `personFrom: string | null`. The standing read selects `*`, and reads `employee_id` and `person_from` when they are there, so it works before migration 4.
    - `Receiving` gains `person` and `personFrom` (`STATE_VERSION = 12`, both null). `standingChange` reads everything again from 0 under a new epoch when either changes. There is no `RECEIVE_READS` bump.
    - Held work says "Only the person it is assigned to can work it, from their own company sign-in. If that is you, ask the office to link your sign-in to you on the dashboard's Roster page."

- [ ] **Step 1: Write the failing tests** in `rosterPeople.test.ts`, `rosterPage.test.ts`, `receive.test.ts`, `server.test.ts` and `migrate.test.ts`:
  - the add writes the link after the person, and a failed link write leaves **Link to {Name}**;
  - **Link to** appears only for one fit;
  - **Show earlier hours** clears `person_from`;
  - `a change of the sign-in's person or person_from reads everything again from 0`;
  - `the standing read works with and without the new columns`;
  - version 12;
  - the held-work words.
- [ ] **Step 2:** Run those files. Expected: FAIL.
- [ ] **Step 3: Implement**, and update the documents' stage D lines.
- [ ] **Step 4:** Run `npm test`, `npm run typecheck` and `cd dashboard && npm test && npm run build`. Expected: PASS.
- [ ] **Step 5: Commit** "Dashboard: link each sign-in to its person; crew see their leave".

## Stage E: check and release

### Task 19: Whole-branch check and measurements

**Files:**
- Create: `src/domain/__tests__/bigCompany.test.ts`

- [ ] **Step 1: Write the test.** A seeded generator makes a made-up 40-person company over a year, in which some Bad Orders are never sent on a request. `mergePage` reads it page by page as a supervisor's phone and as a crew phone, with `trimReceived` after.
  - Assert that the saved store's JSON, less the person's own records and the open records, stays under `KEEP_BYTES.phone`.
  - Assert that every open item, link and own record is still there.
  - Print the open records' size, and the timings of `warmRevs`, `mergePage` and `JSON.stringify`.
- [ ] **Step 2: Run everything:**
  - `npm test` and `npm run typecheck`;
  - `cd dashboard && npm test && npm run build`;
  - `cd supabase/tests && npm test`;
  - the preview build, under 2,097,152 bytes, whose bundle holds no `read_company_records` and none of `onTop`'s words;
  - the privacy scan over the branch.
- [ ] **Step 3:** A fresh reviewer reads the branch against the spec. Fix each confirmed finding with a test, then run Step 2 again.
- [ ] **Step 4: Commit** the fixes and the measurement test.

### Task 20: LIVE rollout (each step waits for the owner's OK)

- [ ] **Step 1 (LIVE, read-only):** Run `supabase/checks/record_shapes.sql` against the live project. The owner fixes or deletes each row it names. A row no phone can read would make every phone read everything again at each start.
- [ ] **Step 2 (LIVE):** Apply `20261130000100`, `20261130000200` and `20261130000300`, one transaction each, with its `schema_migrations` row. Check the functions, the grants and a supervisor's save on the dashboard.
- [ ] **Step 3 (LIVE):** Deploy the dashboard, then the website's privacy and security pages.
- [ ] **Step 4 (LIVE):** Make an EAS `internal` build. With a made-up test company, two phones and the dashboard, act out the acceptance scenario:
  - sign out and back in, and on a new phone, and see your own records come back;
  - see a supervisor's phone show the other phone's danger first, its requests and its hours;
  - see a crew phone show no one else's hours.

  Ask the crew and supervisors to update: old builds show a stale notice when their raise is refused.
- [ ] **Step 5 (LIVE):** Make EAS `production` builds and submit them to the App Store and Google Play.
- [ ] **Step 6 (LIVE, stage D):** Apply `20261130000400`, then the dashboard, then the stage D production builds, in that order. The standing read's re-read tolerates either order.

---

## Changes after the pre-flight check

The findings are in `.superpowers/sdd/2026-11-30-records-reach-phones/preflight.md`; every one was accepted.

- **B1.** Answered in Task 9: the seven kinds merge first; `mergeRows` gets the merged requests and the person's own uses; the cursor comes from every row; `caughtUpAt` and `wholeAt` are set only on an empty page; two tests (spec section 4).
- **I1.** Answered in Task 5a (the builders that are not strict) and Task 6 (the stale cases and `record_rules`' "supervisor wins").
- **I2.** Answered in Task 11: the existing call in `src/services/sync.ts` is changed.
- **I3.** Answered in Task 12a (`afterRequests` sent after the request changes) and Task 11 (`staleIfRefused`); spec section 5.
- **I4.** Answered in Task 2 (links kept both ways, `with`, `mine` in both senses, `badOrderOpen`) and Task 5 (requests named by own records); spec sections 1 and 2.
- **I5.** Answered in Task 14: the guard uses `startOfWeek(spanStart, workweekStartsOn)`, and no file is made before `wholeAt`.
- **I6.** Answered in Task 8 (`reads: 1` for a fresh receiving) and Task 12 (the four kinds first, then `readsChanged(2)`); spec section 2.
- **I7.** Answered in Task 6 (backed raises, `records_inspection_unit`), Task 10 (the refused-raise words) and Task 20 (ask phones to update); spec section 5.
- **I8.** Answered in Task 8 (`unconfirmed` at version 11), Task 9 (`onTop` on the first merge) and Task 2 (never trimmed); spec section 7.
- **I9a.** Answered in Task 18: the standing read gives `employee_id` and `person_from`, and a change reads from 0. Task 17 lets members read them.
- **I9b.** Answered in Task 17: deletions are matched on the last live version in `record_history`.
- **I9c.** Answered in Task 18: the link is written after the person, and **Link to {Name}** finishes a half-done add.
- **m1.** Task 8: `mergeRows` takes the four kinds' rows (`isReferenceRow`).
- **m2.** Task 9: `wholeAt` is set only while `reads >= 2`.
- **m3.** Task 10: `applyReceived` answers `ownShiftChanged`; Task 12 uses it.
- **m4.** Task 9: taking or dropping a key clears its `sent` mark and its hold.
- **m5.** Task 8: a role change resets `wholeAt`.
- **m6.** Task 3: `R` stands only when each side has a correction the other lacks; its own later correction goes.
- **m7.** Task 3: `onTop.json` has `with` and hand-written results; Task 6 pushes `with` first.
- **m8.** Task 6: a line may gain its request and its date fixed in one change.
- **m9.** Tasks 11 and 12a: `received` is the kinds of the read in use.
- **m10.** Task 12: every count waits for the warm-up.
- **m11.** Tasks 2 and 13: one rule, `badOrderOpen`, used by `stillOpen` and `openBadOrders`; `openItems.test.ts` has its own cases.
- **m12.** Task 10: `folded.test.ts` follows `export … from`; `receive.ts`'s private `holdsPrivate` goes.
- **m13.** Tasks 14 and 15: browser words on the web.
- **m14.** Task 16: the privacy page covers turned-down punch locations and site storage; Task 8: `signInGone` lets go of others' hours.
- **m15.** Task 7: only a punch in step is cut; Task 8: the version 11 drop clears its mark and hold.
- **m16.** Task 20, Step 1: every row the check names is fixed or deleted.
- **m17.** Task 9: `gone` counts only the phone's person's uses (moved unchanged in Task 10).
- **m18.** Task 18: no `RECEIVE_READS` bump; the standing read's change starts the re-read; Task 20 keeps the order.
- **m19.** Task 12: `checking` is optional.
- **m20.** Spec "In one page" and section 5: the old-build wording is corrected.
- **m21.** Spec section 3 (open records are outside the budget by design); Task 19 prints them and checks the rest.

**The re-check after these amendments** (the same file's last section). Every finding was accepted.

- **N1.** Task 3: `L` stands only when `R` holds nothing `L` lacks (no edit or punch of `R`'s missing from `L`); otherwise `R` stands, with the words. New test: a stale correction never erases a real clock-out (spec section 4).
- **N2.** Task 6: a crew raise is backed by an open Bad Order checklist on the unit (`badOrderOpen`'s rule), not by `seq` order. Two tests (spec section 5).
- **N3.** Task 12a: `src/store/useStore.ts` is listed. `sortedHere` (`forgetPhone`, `nothingUnsent`), `waitingNow` and `changesToSend` count `afterRequests`. `me` is passed in every `SendHere` literal, the four test files named.
- **N4.** Task 12a and spec section 5: `afterRequests` goes after the request changes of the same pass are taken, with `staleIfRefused` when a request change of the round was stale.
- **N5.** Task 5a now runs after Task 3 and before Task 4, and touches only the builders that are not strict (`records.db.mjs`'s `recordOf` and the shift literals in five files), not `record_rules.db.mjs`. Task 5's records use `sampleRecord`, and the Task 2 and Task 3 fixtures are held strict by a test each.
- **N6.** Task 2: `keep.json` holds no case kept only through a request naming it.
- **N7.** Task 12: after the four kinds' first empty page, the round calls `readsChanged(2)` and reads on in the same round.
- **N8.** Task 9: a key leaves `unconfirmed` when `R.rev === S` or `R` is deleted. Task 11 lists the seven kinds' refusals counted as sent in `PushAnswer.unconfirmed`, and Task 12a marks them unconfirmed.
- **N9.** Task 17: the link rule also follows checklists and exams about the caller's person.
- **W1 (during Task 4).** Spec section 2, Tasks 5 and 12: a closing reaches phones whatever the record's age. The window took only a record's own time, so another person's old exam fixed, use ended or shift closed never reached a phone that held it open, and stayed open there. The server's window also takes a row written since `since`, and a phone reads with no window once its epoch's whole read is done.
- **W2 (Task 6's review).** Spec section 6 and Task 6: `push_records` gets a fifth change. A supervisor's change that carries a base, onto a row of the seven kinds someone else deleted, is answered `deleted`; before, it was taken and brought the record back. A date fixed is backed by any completed request that names the line (the spec's reading), and each partial index names its key.
