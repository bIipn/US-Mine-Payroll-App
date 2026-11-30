# Records Reach Phones Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A connected phone receives the company's records of every kind its sign-in may read, so a person's own exams, requests, checklists, equipment use and hours come back after signing in again, and a supervisor's phone shows every phone's open requests, open Bad Orders (dangers first) and the crew's hours.

**Architecture:** One new server read, `read_company_records`, pages every readable kind by `seq` after the phone's saved cursor, leaving out other people's closed records older than the phone's window. The phone merges each page in one store write. The four reference kinds keep today's `mergeRows`; the seven others take the company's version, with whatever the phone added put on top by content (`onTop`). Afterwards the phone trims what falls outside its window, sending nothing. `push_records` writes the seven kinds only on top of the version a change was made from, checks their shape, and takes a fix or pointer on someone else's exam or checklist when a request backs it. All receive code is loaded only in builds that connect.

**Tech Stack:** Expo SDK 58 / React Native 0.88 with TypeScript and Zustand (Jest), Postgres migrations with PGlite database tests (`node --test`), the Vite/React dashboard (Vitest).

**Spec:** `docs/superpowers/specs/2026-11-30-records-reach-phones-design.md`. Read it with this plan; section numbers below are the spec's.

## Global Constraints

- Read `AGENTS.md` first. Expo is SDK 58 (`expo ~58.0.26`): any Expo or React Native API is read from `https://docs.expo.dev/versions/v58.0.0/` or `node_modules/<package>/build/*.d.ts`. No new native package, and no change to `app.json`.
- `src/domain` stays pure: no React Native, Expo, Zustand or Lucide (`dashboard/test/sharedCode.test.ts`).
- **Folded code.** `src/domain/merge.ts`, `onTop.ts`, `keep.ts` and `recordShape.ts` are never imported (other than `import type`) by code that every build carries. They are reached only through `src/services/receiver.ts`'s folded `require`, `src/services/server.ts`, `src/domain/serverAnswers.ts` or the dashboard.
- **The preview.** The public preview stays under 2,097,152 bytes; it measured 1,978,224 at `5b84d93`. Build it with the private settings empty, into a scratch folder: `EXPO_OFFLINE=1 EXPO_PUBLIC_ROSTER_OWNER= EXPO_PUBLIC_ROSTER= EXPO_PUBLIC_AREA_SHEETS= EXPO_PUBLIC_SAMPLE_CREW= EXPO_PUBLIC_COMPANY= EXPO_PUBLIC_SUPABASE_URL= EXPO_PUBLIC_SUPABASE_KEY= npx expo export --platform web --clear --output-dir <scratch>/dist && node scripts/build-preview.mjs <scratch>/dist <scratch>/preview.html`.
- **Values from the spec, verbatim.**
  - `KEEP_DAYS = { supervisor: 70, crew: 7 }`; `KEEP_BYTES = { phone: 8_388_608, web: 1_572_864 }`.
  - `RECEIVE_READS = 2`, and 3 from Task 18. `STATE_VERSION = 11`.
  - The request-number floor moves only within 10,000. Pages are 200 to 500 rows.
  - A shift is "16 hours old" by `CA_RULES.missingOutAfterMs`.
- **Server.** New migrations only: `20261130000100` to `20261130000400`.
  - Each re-creates a function only from its latest definition (`push_records` from `20261120000100_office_changes_reach_phones.sql`) and keeps its security settings, search path (`pg_catalog, pg_temp`) and grants.
  - Every raise is a code PostgREST answers with a 4xx, which `supabase/tests/security.db.mjs` holds; that file lists every new function.
  - `read_shared_records` stays, for old builds.
- **Privacy.** Made-up names only: Sam Ortiz, Riley J Quinn, Bo Lark, Ana Diaz, Avery Quill, Lee Park; companies Test Pit A to F. Never read or print `.env.local`; the privacy scan prints counts only.
  - Nothing a read brings writes `accounts`, `payRates`, `session`, `lunchReminders` or `demoLocation`.
  - A build with the sample crew, or a preview, never receives.
- **Words.** Plain, in sentence case, with the typographic apostrophe in the app. The exact strings are the spec's (sections 4, 5 and 8).
- **Behaviour.** Nothing runs in the background, and no screen waits on a read. Hours stay hundredths (`toHundredths`). Use the paper's words: equipment checklist, pre shift exam, maintenance request, Bad Order.
- **Every task ends** with `npm test` and `npm run typecheck`. Where it touches them, it also runs `cd dashboard && npm test && npm run build` and `cd supabase/tests && npm test`. Where it touches every-build code, it builds the preview.
- **Commits.** One per task. Each ends with the executing session's `Co-Authored-By` and `Claude-Session` lines, after the privacy scan (`node <scratchpad>/e2e/private-scan.js <repo> changed=<dir>`). No push unless the owner asks.
- Nothing live (database, dashboard, website, EAS builds, store submissions) changes without the owner's OK.

## Review Focus

- **A lost answer, then more punches.** The phone sends a lunch, never sees the answer, then clocks out, and the server answers `superseded`. One round should end in step with the lunch and the clock-out both on the server and nothing doubled. (Task 3: `onTop gives mine back when mine only adds to theirs`; Task 12: `an unanswered lunch, then a clock-out, both reach the company in one round`.)
- **A first catch-up before the account opens.** Signing in again, the first empty page comes before `openOwnAccount`. Nothing of the person's own (old shifts, exams) may be trimmed. (Task 2: `trims nothing when the phone's person is not known`; Task 12: `a first catch-up before the account opens trims nothing of the sign-in's person`.)
- **A mechanic completes a request on someone else's exam line.** In one round the date fixed should be taken and the unit lowered, not set aside as `not_yours` or `open_request`. (Task 6: `takes a date fixed on someone else's exam line that a request completed earlier in the call backs`; Task 12: `sends new records first, then changes with requests first`.)
- **A build that meets a server without the new read.** It should read the four kinds as today and lose nothing. Once the function answers, it should read everything again from 0. (Task 11: `falls back to read_shared_records`; Task 12: `falls back to the four kinds, and reads everything from 0 once the new read answers`.)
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
- Consumes: `SyncKind` (`src/domain/sync.ts`), `EQUIPMENT_CATEGORIES` (`src/domain/receive.ts`).
- Produces:
  - `problemWith(kind: SyncKind, data: Record<string, unknown>, options?: { strict?: boolean }): string | undefined`. Lenient is today's dashboard check word for word.
  - `holdsPrivate(value: unknown): boolean`: the private-key pattern of `receive.ts`.
  - `records.json`: `{ good: { kind, id, data }[]; bad: { kind, id, data, problem }[]; lenientOnly: { kind, id, data }[] }`, covering `shift`, `denied`, `leave`, `inspection`, `opLog`, `exam` and `mrf`, made-up throughout.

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

### Task 2: The keep window

**Files:**
- Create: `src/domain/keep.ts`, `src/domain/__tests__/keep.test.ts`, `src/domain/__tests__/fixtures/keep.json`

**Interfaces:**
- Consumes: `revOf`, `Synced` (`sync.ts`); `startOfDay` (`src/util/format.ts`); the record types.
- Produces:

```ts
export type TimedKind = 'shift' | 'denied' | 'leave' | 'inspection' | 'opLog' | 'exam' | 'mrf';
export const KEEP_DAYS = { supervisor: 70, crew: 7 } as const;
export const KEEP_BYTES = { phone: 8_388_608, web: 1_572_864 } as const;
export function keepFrom(now: number, role: Role | 'none' | null): number;          // startOfDay(now) - days; 'supervisor' 70, else 7
export function recordTime(kind: TimedKind, record: object): number | null;          // spec section 2's table
export function stillOpen(kind: TimedKind, record: object, mrfs: readonly Mrf[]): boolean;
export function ownRecord(kind: TimedKind, record: object, me: string): boolean;     // employeeId === me; mrf: requestedBy === me
export interface KeepState { shifts; denied; leave; inspections; opLogs; exams; mrfs; synced: Synced; sent: Readonly<Record<string, string>>; held: Readonly<Record<string, { rev: string }>> } // readonly lists; sent and held are receiving's
export interface KeepContext { now: number; me: string | null; role: Role | 'none' | null; budgetBytes: number }
export interface KeepPatch { shifts: Shift[]; denied: DeniedPunch[]; leave: LeaveEntry[]; inspections: Inspection[]; opLogs: OperatingLog[]; exams: AreaExam[]; mrfs: Mrf[]; synced: Synced; sent: Record<string, string>; keptFrom: number; trimmed: number }
export function trimReceived(state: KeepState, ctx: KeepContext): KeepPatch;         // lists unchanged (same objects) when trimmed is 0
```

- `keep.json`: `{ now, cases: { name, kind, record, mine, supervisorKeeps, crewKeeps }[] }`. It holds made-up records old and new, open and closed, own and others'. Task 5 checks the server returns every record a phone keeps.

- [ ] **Step 1: Write the failing tests**
  - `keepFrom gives 70 days on a supervisor's phone and 7 on any other, from the start of the day`
  - `recordTime and stillOpen follow the spec's table for every kind`: a checklist with a Bad Order is open until the request its `mrfId` names is completed; an exam is open while a Bad Order line has no `fixed`.
  - `trims another person's closed record older than the window, with its synced and sent entries, so nothing is sent for it`: after the trim, `changesToSend(...)` holds no change for its key.
  - `keeps what waits to be sent, what is held, the person's own, what is open, and the checklist or exam an open request names`
  - `keeps a shift with no clock-out whatever its age`
  - `trims nothing when the phone's person is not known` (`me: null`)
  - `takes the oldest of the rest past the budget, and notes where the phone's records start`: `keptFrom` is `keepFrom`, or the time of the oldest record of others kept when the budget cut.
  - `every fixture case is kept or let go as it says`
- [ ] **Step 2:** Run `npx jest src/domain/__tests__/keep.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** A record's size is its `JSON.stringify` length, cached in a `WeakMap`. The budget counts only other people's closed records in step, newest first.
- [ ] **Step 4:** Run the test and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** "Keep window: what a phone keeps of other people's records, and for how long".

### Task 3: Putting a change on top of the company's version

**Files:**
- Create: `src/domain/onTop.ts`, `src/domain/__tests__/onTop.test.ts`, `src/domain/__tests__/fixtures/onTop.json`

**Interfaces:**
- Consumes: `TimedKind` (Task 2), `fmtDate` and `fmtTime` (`src/util/format.ts`), the record types.
- Produces:

```ts
export interface OnTopContext { me: string | null; supervisor: boolean; nameOf(employeeId: string | undefined): string; unitOf(equipmentId: string | undefined): string }
export function onTop(kind: TimedKind, theirs: object, mine: object, ctx: OnTopContext): { record: object; words: string[] };
```

- `onTop.json`: `{ cases: { name, kind, theirs, mine, ctx: { me, supervisor }, result, sender: 'supervisor' | 'crew' | 'maker' }[] }`. It has at least one case per kind and per reader. Task 6 sends each `result` on top of `theirs`.

- [ ] **Step 1: Write the failing tests.** One per rule of spec section 4, each asserting the record and the exact words:
  - `a correction made here does not go onto a newer version, and says so`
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
  - `onTop gives mine back when mine only adds to theirs`: for generated sequences of additions to a shift and a request, `onTop(prefix, whole).record` deep-equals `whole`, and `revOf` of both is equal.
  - `every fixture case gives its result`
- [ ] **Step 2:** Run `npx jest src/domain/__tests__/onTop.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the rules of spec section 4. A lunch "overlaps" when their 30 minutes meet (`LUNCH_MS` from each start, or the end each has). History entries match on `at`, `by`, `status` and `assignedTo`. Edits match on `at`, `byEmployeeId` and `field`.
- [ ] **Step 4:** Run the test and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** "onTop: what a phone added goes on top of the company's version, by content".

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
- Consumes: `is_member`, `is_supervisor` and `records_open_company_ids` (existing); `fixtures/keep.json` (Task 2).
- Produces: `public.read_company_records(company_id uuid, after bigint, max integer, since bigint) returns table (kind text, id text, rev text, seq bigint, deleted boolean, data jsonb)`. It is `plpgsql`, `stable`, `security definer`, with `#variable_conflict use_column`. Execute is granted to `authenticated` only.
  - Refusals: `42501` when signed out, `PT404` for a non-member, `PT402` for a supervisor of a company without MineMuster.
  - Who reads what: a supervisor reads every kind; a member reads `settings`, `employee` (`data - 'payrollId'`), `equipment`, `areaSheet`, `inspection`, `opLog`, `exam` and `mrf`, plus `shift` and `denied` where `created_by = caller and not created_by_supervisor`.
  - The window: a row of the seven kinds comes when it is deleted, or `created_by = caller`, or it is open, or its time is at or after `since`, or `since` is null (spec section 2). A time that is not a number counts as inside.
  - Paging: `seq > after`, in `seq` order, `limit least(greatest(coalesce(max, 200), 1), 500)`.

- [ ] **Step 1: Write the failing tests:**
  - `gives a supervisor every kind by seq, payroll IDs and deletions included`
  - `gives crew the settings, the roster without payroll IDs, the fleet, the sheets and every checklist, use, exam and request, but only the shifts and turned-down punches their own account sent as crew, and no leave`
  - `refuses a non-member with PT404 and a supervisor of a company without MineMuster with PT402, while its crew still read`
  - `leaves out other people's closed records older than since, and returns every record the fixture says a phone keeps, for the reader it names`
  - `returns the caller's own records whatever their age`
  - `returns a record whose time is not a number`
  - `gives at most 500 rows a call, at least 1, and 200 when no size is asked for`
  - `reads a made-up year of a 40-person company through records_seq`: `explain` names the index, as `office_changes.db.mjs` does for `records_shared_seq`.
- [ ] **Step 2:** Run `node --test read_company_records.db.mjs`. Expected: FAIL.
- [ ] **Step 3: Write the migration.** Guard each time with `case when jsonb_typeof(x) = 'number' then ... end`. "Open" for a checklist looks up the request its `mrfId` names by primary key.
- [ ] **Step 4:** Run the file and the whole db suite. Expected: PASS.
- [ ] **Step 5: Commit** "Server: phones read every kind they may, within their window".

### Task 6: Server: `push_records` for the seven kinds

**Files:**
- Create: `supabase/migrations/20261130000300_seven_kinds_on_top.sql`, `supabase/tests/seven_kinds_on_top.db.mjs`
- Modify: `supabase/tests/records.db.mjs` (the cases that held a supervisor's stale write as taken, changed on purpose), `supabase/tests/security.db.mjs`

**Interfaces:**
- Consumes: `record_problem` (Task 4); `fixtures/records.json` (Task 1); `fixtures/onTop.json` (Task 3); `exam_as_signed` (`20261117000300`).
- Produces:
  - `push_records(company_id uuid, changes jsonb)`, re-created from `20261120000100` with three changes, and nothing else:
    - a record of the seven kinds that is not removed and has a `record_problem` is `malformed`, with its problem;
    - the stale rule's `not supervisor and` is removed;
    - for a member whose change to an exam or checklist is not their own, `request_backed_change` is asked before `member_change_refusal` answers `not_yours`.
  - `public.request_backed_change(company_id uuid, kind text, id text, was jsonb, now_is jsonb) returns boolean`. It is stable, with no API role. It is true only when:
    - for an exam, `exam_as_signed` of both is equal, and each changed line only gains a `mrfId` naming a request (not deleted) whose `examId` and `findingKey` are that line, or only gains a `fixed` equal to `{ at: completedAt, by: completedBy, note: remarks }` of such a request that is completed. A line's key is `row:<id>` or `cond:<id>`.
    - for a checklist, `now_is - 'mrfId'` equals `was - 'mrfId'`, `was` has no `mrfId`, and the new one names a request whose `inspectionId` is the checklist.

- [ ] **Step 1: Write the failing tests:**
  - `sets aside a malformed record of the seven kinds from anyone, and writes nothing`, over the fixture's bad cases.
  - `sets aside a supervisor's change made from an older version when someone else wrote the server's`, answered `superseded`.
  - `still takes the caller's own change on top of their own after a lost answer`
  - `takes a date fixed on someone else's exam line that a request completed earlier in the call backs`
  - `refuses a date fixed that differs from the completion, or whose request is open, or names another line`, each answered `not_yours`.
  - `takes a request pointer on someone else's exam line or checklist when the request names it, only where there was none`
  - `takes every onTop fixture result, sent by the reader it names, on top of the version it was made from`
- [ ] **Step 2:** Run `node --test seven_kinds_on_top.db.mjs`. Expected: FAIL.
- [ ] **Step 3: Write the migration.** Diff `push_records` against `20261120000100`'s definition and read the diff line by line: three hunks only.
- [ ] **Step 4:** Run the file and the whole db suite. Expected: PASS. Name each changed `records.db.mjs` case in the commit message.
- [ ] **Step 5: Commit** "Server: the seven kinds written only on top of their version; fixes a request backs".

## Stage B: phones receive every kind

### Task 7: The store's rules for shared records

**Files:**
- Modify: `src/store/useStore.ts` (`logDenied`, `editShiftTimes`, `createMrf`, `requestTargetProblem`, `decideAfterDefect`), `src/screens/equipment/InspectionResultScreen.tsx` (shows `decideAfterDefect`'s error)
- Create: `src/store/__tests__/sharedRecords.store.test.ts`

**Interfaces:**
- Consumes: `openShiftOf`, `staleShiftOf`, `isSupervisor` (store); `examFindings` (`areaExam.ts`).
- Produces:
  - `decideAfterDefect(inspectionId: string, decision: 'operate' | 'parked'): Result` (was `void`).
  - `logDenied` keeps the last 200 of the person's own, dropping the oldest with its `synced` entry.
  - `editShiftTimes` refuses someone else's shift while `openShiftOf` holds it.

- [ ] **Step 1: Write the failing tests:**
  - `keeps the last 200 of the person's own turned-down punches, and sends no deletion for the one it lets go`: after 201, `changesToSend` holds no `DELETED` change.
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
- Modify: `src/domain/receive.ts`, `src/domain/sync.ts` (`ReceivedRow.kind: SyncKind`), `src/store/migrate.ts`, `src/store/useStore.ts` (`applyStanding`, `markSending`)
- Test: `src/domain/__tests__/receive.test.ts`, `src/store/__tests__/migrate.test.ts`, `src/store/__tests__/receive.store.test.ts`

**Interfaces:**
- Consumes: `signInPerson` (`access.ts`).
- Produces:
  - `RECEIVE_READS = 2`.
  - `Receiving` gains `reads: number`, `wholeAt: number | null` and `keptFrom: number | null`. `freshReceiving` sets them to `RECEIVE_READS`, `null` and `null`.
  - `standingChange(state: { employees; shifts; denied; leave; synced; receiving }, standing: Standing | null, me: string | null)` returns the same shape. Made crew, or not on the roster, it also drops the `shift`, `denied` and `leave` records that are in step and whose `employeeId !== me` (none when `me` is null), with their `synced` entries.
  - `STATE_VERSION = 11`. The step gives `receiving` `epoch + 1`, `cursor: 0`, `reads: 2`, `wholeAt: null` and `keptFrom: null`, and keeps `caughtUpAt`. It drops each `synced` key `denied:<id>` whose record is gone.
  - `markSending` marks every kind.

- [ ] **Step 1: Write the failing tests:**
  - `version 11 reads every kind again from the start, keeps caughtUpAt, and cancels a cut punch's waiting deletion`
  - `a phone made crew loses other people's hours that are in step, and keeps what is not sent`
  - `a phone whose sign-in is off the roster loses other people's hours in step and keeps its person's open shift`
  - `with its person unknown, a standing change takes no hours off`
  - `marks every kind it sends`
- [ ] **Step 2:** Run the three test files. Expected: FAIL.
- [ ] **Step 3: Implement.** `applyStanding` passes `me = signInPerson(employees, receiving)`'s person, else the session's.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** "Receiving 11: every kind read again; a phone made crew lets go of others' hours".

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

- [ ] **Step 1: Write the failing tests.** One per row of spec section 4's table, for a shift, a request and paid leave:
  - deleted, with and without a change here;
  - new;
  - a removal that still goes, and one put back with its words;
  - not changed here;
  - changed here with `R.rev === S`;
  - changed and moved, through `onTop`.

  Also:
  - `merges the four kinds exactly as mergeRows does`
  - `moves mrfSeq past received numbers within 10,000 of its own, and not past a forged one`
  - `passes over a row of the seven kinds that is not the strict shape, holds a private field or names another id`
  - `reports when the signed-in person's open shift changed`
  - `an empty page sets wholeAt once`
  - `applying a page twice changes nothing the second time`
- [ ] **Step 2:** Run `npx jest src/domain/__tests__/merge.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `mergePage`. Call `mergeRows` on the rows of the four kinds, then fold the seven kinds into the same patch. Notices go through `withNotices`.
- [ ] **Step 4:** Run the test and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** "Merge: every kind a phone receives, one rule per kind".

### Task 10: The store applies and trims through the folded receiver

**Files:**
- Create: `src/services/receiver.ts`, `src/__tests__/folded.test.ts`
- Modify:
  - `src/store/useStore.ts`;
  - `src/domain/receive.ts`: `mergeRows`, `readRecord` and their helpers move out;
  - `src/domain/merge.ts`: takes them;
  - `src/services/sync.ts`: the one call to `applyReceived`;
  - `src/domain/__tests__/receive.test.ts`: its `mergeRows` and `readRecord` cases move to `merge.test.ts`;
  - `src/store/__tests__/receive.store.test.ts`;
  - `src/services/__tests__/connection.test.ts`.

**Interfaces:**
- Consumes: `mergePage` (Task 9), `trimReceived`, `keepFrom` and `KEEP_BYTES` (Task 2).
- Produces:
  - `receiver: { mergePage; trimReceived; keepFrom; KEEP_BYTES } | null`, loaded by `require('../domain/merge')` behind `process.env.EXPO_PUBLIC_SUPABASE_URL && process.env.EXPO_PUBLIC_SUPABASE_KEY && process.env.EXPO_PUBLIC_DEMO === '0'`, and non-null only with `CAN_SEND`. `merge.ts` re-exports Task 2's functions.
  - `applyReceived(ctx: ReceiveContext, rows: readonly ReceivedRow[], merge: MergePage): boolean`. The merge context is built in the store: `me` as in Task 8, `supervisor: isSupervisor()`, and names from `employees` and `equipment`.
  - `trimKept(ctx: ReceiveContext, trim: typeof trimReceived, budgetBytes: number): boolean`: builds `KeepState` from the lists, `synced`, `receiving.sent` and `receiving.held`, and writes back the lists, `synced`, `receiving.sent` and `receiving.keptFrom` in one set.
  - `readsChanged(ctx: ReceiveContext, reads: number): void`: `epoch + 1`, `cursor: 0`, `reads`, `wholeAt: null`.

- [ ] **Step 1: Write the failing tests:**
  - `applyReceived merges with the merge it is given, and applies nothing for another company, account or epoch`
  - `applyReceived never writes accounts, payRates, session, lunchReminders or demoLocation, whatever a page holds`
  - `trimKept takes off what the window lets go and leaves nothing to send for it`
  - `readsChanged starts reading again from 0 under a new epoch`
  - `has no receiver in a build that names no server, in a preview, or with the sample crew`, in `connection.test.ts`'s `which builds connect`.
  - `every-build code imports none of merge, onTop, keep or recordShape`: `folded.test.ts` walks the static `import` statements from `App.tsx`, skipping `import type`.
- [ ] **Step 2:** Run those files. Expected: FAIL.
- [ ] **Step 3: Implement**, then move `mergeRows`, `readRecord` and `EQUIPMENT_CATEGORIES`' readers out of `receive.ts`. Keep `changedFields`, `listed`, `statusFromRequests` and `worseStatus` there for the dashboard.
- [ ] **Step 4:** Run `npm test`, `npm run typecheck` and `cd dashboard && npm test && npm run build`, then build the preview. Expected: PASS, the preview under 2,097,152 bytes, and the bundle with no "was completed by" and no `mergeRows` words.
- [ ] **Step 5: Commit** "Store: pages applied and kept records trimmed through the folded receiver".

### Task 11: The transport and the server's answers

**Files:**
- Modify: `src/domain/sync.ts` (types), `src/domain/serverAnswers.ts`, `src/services/server.ts`
- Test: `src/domain/__tests__/server.test.ts`, `src/services/__tests__/server.test.ts`

**Interfaces:**
- Produces:
  - `export interface ReceivedPage { rows: ReceivedRow[]; reads: number }`
  - `SyncTransport.pull?(after: number, max: number, since: number | null, signal?: AbortSignal): Promise<ReceivedPage>`
  - `readRows(raw)` takes every `SyncKind`.
  - `readPushAnswer(raw: unknown, batch: readonly Change[], received: readonly SyncKind[] = REFERENCE_KINDS): PushAnswer`. For a received kind, `superseded`, `copy`, `taken` and `deleted` are stale, and `malformed`, `private` and `too_large` are held.
  - `companyTransport(companyId).pull` calls `read_company_records` and answers `reads: RECEIVE_READS`. On `PGRST202` it calls `read_shared_records` and answers `reads: 1`. `push` passes `SYNC_KINDS` as `received`.

- [ ] **Step 1: Write the failing tests:**
  - `reads rows of every kind, and throws on a kind the app does not have`
  - `counts superseded, copy, taken and deleted on a received kind as stale, and malformed, private and too_large as held`
  - `pull reads read_company_records with the window`
  - `falls back to read_shared_records when the server has no such function`, answering `reads` 1.
- [ ] **Step 2:** Run the two files. Expected: FAIL.
- [ ] **Step 3: Implement.** Update the fake transports in `round.test.ts` and `connection.test.ts` to the new `pull`.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** "Transport: the new read, with the four kinds as the fallback".

### Task 12: The round

**Files:**
- Modify: `src/services/sync.ts`, `src/domain/sync.ts` (`sortedChanges` order, `warmRevs`, `SyncStatus.checking`, `syncWords`, `receiveWords`)
- Test: `src/services/__tests__/round.test.ts`, `src/domain/__tests__/sync.test.ts`

**Interfaces:**
- Consumes: `receiver` (Task 10); `applyReceived`, `trimKept` and `readsChanged` (Task 10); `pull` (Task 11); `syncReminders` (`src/services/reminders.ts`).
- Produces:
  - `sortedChanges(...).now` holds, in order:
    - new records: new units and sheets, then the seven kinds in `SYNC_KINDS` order;
    - changes to records the server has, in the order `mrf`, `shift`, `denied`, `leave`, `inspection`, `opLog`, `exam`;
    - deletions.
  - `warmRevs(lists: readonly (readonly object[])[], pause: () => Promise<void>, chunk = 50): Promise<void>`
  - `SyncStatus.checking: boolean`.
  - `syncWords` says "Checking what is sent" while checking.
  - `receiveWords` says "Getting your company's records." and "The company's records last came at {time}."
  - In the round:
    - warm once per start before the first count;
    - `since = receiver.keepFrom(now, receiving.role)`;
    - on a page whose `reads` differs from `receiving.reads`, call `readsChanged` and read on;
    - after an empty page, call `trimKept` with `KEEP_BYTES.phone` (`KEEP_BYTES.web` when `Platform.OS === 'web'`);
    - step 4 sends `[...now, ...afterReceive]` that still wait;
    - after a page with `ownShiftChanged`, call `syncReminders()`.

- [ ] **Step 1: Write the failing tests:**
  - `at start-up works out every record's version in chunks before it counts, saying it is checking`
  - `reads with the window of the sign-in's role, and trims after a catch-up`
  - `sends new records first, then changes with requests first`: the fake transport records the order; a completed request goes before the exam's date fixed and before the unit it lowers.
  - `reads and sends again when a change of the seven kinds was made from an older version, and ends in step`
  - `an unanswered lunch, then a clock-out, both reach the company in one round`
  - `falls back to the four kinds, and reads everything from 0 once the new read answers`
  - `hands the reminders over again when a page changed the person's own open shift` (with `reminders` mocked)
  - `a first catch-up before the account opens trims nothing of the sign-in's person`
  - `says what the records row says, in each state`, in `sync.test.ts`.
- [ ] **Step 2:** Run both files. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`, then build the preview. Expected: PASS, and under 2,097,152 bytes.
- [ ] **Step 5: Commit** "Round: every kind read within the window, sent in an order the server can take".

## Stage C: screens, words and documents

### Task 13: Open items in shared code, and the Crew board

**Files:**
- Create: `src/domain/openItems.ts`, `src/domain/__tests__/openItems.test.ts`, `src/screens/supervisor/__tests__/crewBoard.test.tsx`
- Modify: `dashboard/src/lib/overview.ts` (re-exports), `src/screens/supervisor/CrewScreen.tsx`, `src/screens/supervisor/MrfQueueScreen.tsx`

**Interfaces:**
- Produces: `openBadOrders(data: { inspections; equipment; mrfs }): OpenBadOrder[]` and `repeatedNumbers(mrfs: readonly Mrf[]): Map<number, Mrf[]>`, moved word for word from `dashboard/src/lib/overview.ts`, with the `OpenBadOrder` type.

- [ ] **Step 1: Write the failing tests:**
  - `openBadOrders and repeatedNumbers give the dashboard's answers`: `overview.test.ts` passes unchanged.
  - `a danger found on another phone is the first row of Needs you now`: ahead of red-tag requests, lunch alerts and missing clock-outs.
  - `lists open Bad Orders on checklists from every phone, a hazard first, after the conditions`
  - `marks a request number given out twice on the request queue`
- [ ] **Step 2:** Run the new files. Expected: FAIL.
- [ ] **Step 3: Implement.** The panel order is the spec's (section 8). Show up to 5 Bad Orders, then "And {n} more" linking to the safety log.
- [ ] **Step 4:** Run `npm test`, `npm run typecheck` and `cd dashboard && npm test && npm run build`. Expected: PASS.
- [ ] **Step 5: Commit** "Crew board: dangers from every phone first, then the open Bad Orders".

### Task 14: The window on the time screens and their files

**Files:**
- Modify: `src/screens/supervisor/PayrollScreen.tsx`, `TimeLogsScreen.tsx`, `PayrollEmployeeScreen.tsx`, `SafetyLogScreen.tsx`, `src/domain/receive.ts` (`heldFromWords(from: number): string`)
- Create: `src/screens/supervisor/__tests__/window.test.tsx`

**Interfaces:**
- Consumes: `receiving.keptFrom` and `receiving.wholeAt`.
- Produces: `heldFromWords`, which says "This phone holds the crew's time from {Sep 21}. Older hours are on the office dashboard."

- [ ] **Step 1: Write the failing tests:**
  - `Payroll says from when this phone holds the crew's time, for a span that starts before it`
  - `makes no payroll, time log or safety log file for a span that starts before it`
  - `says "Getting the crew's records. Payroll may be missing hours until they come." until the first full read`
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
  - `each detail screen whose record is no longer on the phone says "This record is no longer on this phone. It is on the office dashboard."`
  - `Shift detail shows the refusal for someone else's open shift, and offers the correction once it is closed`
- [ ] **Step 2:** Run the new test. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** "Detail screens: a record trimmed or taken off says where it is".

### Task 16: Documents and the privacy page

**Files:**
- Modify: `AGENTS.md`, `README.md`, `supabase/README.md`, `site/privacy.html`, `site/security.html`

- [ ] **Step 1: Update `AGENTS.md`:**
  - "Everything works with no signal": what a phone receives by role, `read_company_records`, the window and the trim (no deletion), the order of sending, and version 11.
  - "The company server is a build setting": the seven kinds' shape, the stale rule for supervisors, and fixes a request backs.
  - "The office dashboard runs the phone's own rules": the sentence "Phones do not receive time, leave, checklists, equipment use, exams or requests, and no page says they do." is replaced.
  - "Lunch is one tap": the hand-over after a page that changed the person's own open shift.
  - "Punch times are never silently changed": someone else's shift is corrected once closed or 16 hours old.
  - The turned-down punch cut sends no deletion.
- [ ] **Step 2: Update `supabase/README.md`:** "The records", "Sending records", "Reading records", and a section for `read_company_records`. "What the server works out" loses what this closes.
- [ ] **Step 3: Update `site/privacy.html`:** what a phone holds by role and for how long. A supervisor's phone holds 70 days of everyone's time, punch locations included; a crew phone holds the company's checklists, uses, exams and requests for 7 days, its own records always, and no one else's hours. Update the matching line of `site/security.html` and the README's test counts.
- [ ] **Step 4:** Run `npm test` and `cd dashboard && npm test`. Expected: PASS.
- [ ] **Step 5: Commit** "Docs: records reach phones".

## Stage D: people linked

### Task 17: Server: people linked

**Files:**
- Create: `supabase/migrations/20261130000400_people_linked.sql`, `supabase/tests/people_linked.db.mjs`
- Modify: `supabase/tests/security.db.mjs`, `supabase/tests/employee.db.mjs` (what crew cannot write)

**Interfaces:**
- Produces:
  - `roster.employee_id text` (format as a record id; unique index `roster_one_row_per_person (company_id, employee_id) where employee_id is not null`) and `roster.person_from timestamptz`, both with statistics 0.
  - Column grants (insert and update) for `authenticated` under the existing supervisor policies, with a trigger refusing an `employee_id` that names no live `employee` record of the company (`22023`), and setting `person_from = claimed_at` at a claim.
  - A backfill by exact name where exactly one live person has the row's name. `person_from = claimed_at` for claimed rows.
  - `read_company_records` re-created: a member also reads `leave`, `shift` and `denied` whose `data ->> 'employeeId'` is their row's `employee_id`, with `created_at >= coalesce(person_from, '-infinity')`.
  - `push_records` re-created: a member's work on an assigned request is taken only when `assignedTo` is the caller's row's `employee_id` and an added completion's `completedBy` is too; otherwise `not_yours`.

- [ ] **Step 1: Write the failing tests:**
  - `fills the link by exact name where exactly one live person has it, and leaves the rest`
  - `a supervisor links a row to a live person of the company; crew cannot; one row per person`
  - `a claim sets person_from; a supervisor clearing it shows earlier hours`
  - `crew read the leave and time about their own person that reached the server after person_from, and nobody else's`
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
  - phone: `src/domain/receive.ts` (`RECEIVE_READS = 3`, `notTakenWords` for held work);
  - documents: `AGENTS.md`, `supabase/README.md`, `dashboard/README.md`, `site/privacy.html`.

**Interfaces:**
- Consumes: Task 17's columns.
- Produces:
  - The Roster page writes `employee_id` when it adds a person or changes a matched pair (`matchRows`).
  - A row with an account and no link shows **Link to {Name}** when exactly one person fits.
  - A claimed crew row shows **Show earlier hours** (`person_from = null`).
  - Held work says "Only the person it is assigned to can work it, from their own company sign-in. If that is you, ask the office to link your sign-in to you on the dashboard's Roster page."

- [ ] **Step 1: Write the failing tests** in `rosterPeople.test.ts`, `rosterPage.test.ts` and `receive.test.ts`:
  - adding a person writes the link;
  - **Link to** appears only for one fit;
  - **Show earlier hours** clears `person_from`;
  - the held-work words.
- [ ] **Step 2:** Run the three files. Expected: FAIL.
- [ ] **Step 3: Implement**, and update the documents' stage D lines.
- [ ] **Step 4:** Run `npm test`, `npm run typecheck` and `cd dashboard && npm test && npm run build`. Expected: PASS.
- [ ] **Step 5: Commit** "Dashboard: link each sign-in to its person; crew see their leave".

## Stage E: check and release

### Task 19: Whole-branch check and measurements

**Files:**
- Create: `src/domain/__tests__/bigCompany.test.ts`

- [ ] **Step 1: Write the test.** A seeded generator makes a made-up 40-person company over a year, and `mergePage` reads it page by page as a supervisor's phone and as a crew phone, with `trimReceived` after.
  - Assert that the saved store's JSON stays under `KEEP_BYTES.phone` plus the person's own records.
  - Assert that every open item and own record is still there.
  - Print the timings of `warmRevs`, `mergePage` and `JSON.stringify`.
- [ ] **Step 2: Run everything:**
  - `npm test` and `npm run typecheck`;
  - `cd dashboard && npm test && npm run build`;
  - `cd supabase/tests && npm test`;
  - the preview build, under 2,097,152 bytes, whose bundle holds no `read_company_records` and none of `onTop`'s words;
  - the privacy scan over the branch.
- [ ] **Step 3:** A fresh reviewer reads the branch against the spec. Fix each confirmed finding with a test, then run Step 2 again.
- [ ] **Step 4: Commit** the fixes and the measurement test.

### Task 20: LIVE rollout (each step waits for the owner's OK)

- [ ] **Step 1 (LIVE, read-only):** Run `supabase/checks/record_shapes.sql` against the live project. The owner fixes or decides each row it names.
- [ ] **Step 2 (LIVE):** Apply `20261130000100`, `20261130000200` and `20261130000300`, one transaction each, with its `schema_migrations` row. Check the functions, the grants and a supervisor's save on the dashboard.
- [ ] **Step 3 (LIVE):** Deploy the dashboard, then the website's privacy and security pages.
- [ ] **Step 4 (LIVE):** Make an EAS `internal` build. With a made-up test company, two phones and the dashboard, act out the acceptance scenario:
  - sign out and back in, and on a new phone, and see your own records come back;
  - see a supervisor's phone show the other phone's danger first, its requests and its hours;
  - see a crew phone show no one else's hours.
- [ ] **Step 5 (LIVE):** Make EAS `production` builds and submit them to the App Store and Google Play.
- [ ] **Step 6 (LIVE, stage D):** Apply `20261130000400`, deploy the dashboard, then the stage D production builds.
