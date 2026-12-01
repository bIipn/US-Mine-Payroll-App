# Records reach phones: design

Status: design for the owner's review, written 2026-11-30 against `claude/youthful-fermat-611lnz` at `5b84d93`, and amended the same day after a pre-flight check (`.superpowers/sdd/2026-11-30-records-reach-phones/preflight.md`; every finding accepted). It builds on what is live: the office-first slice (task #88: `read_shared_records`, `mergeRows`, standing reads, held refusals, the unit floor) and crew passcode sign-in. Every name, company and place in it is made up. The app writes the typographic apostrophe (’) in its words; this file writes `'`.

## Why

The owner signed out of the iPhone app and back in. Signing out empties the phone once everything on it has reached the company (`forgetPhone`, `signOutBlockers`); signing in, a connected phone reads only the settings, roster, fleet and area sheets (`REFERENCE_KINDS` in `src/domain/sync.ts`, through `read_shared_records`). So their pre shift exams, a maintenance request for a Bad Order, an equipment checklist with its equipment use, and their hours were gone from the app, though the server and the dashboard hold them. For the same reason a supervisor's phone never shows the open Bad Orders, requests or hours other phones sent.

## What must be true

1. A person who signs out and back in, or signs in on a new phone, gets back their own exams, maintenance requests, equipment checklists, equipment use and hours.
2. A supervisor's phone shows the company's open maintenance requests and open Bad Orders, dangers first, including ones made on other phones, and the crew's hours for payroll.
3. A crew phone shows what the original design decided crew may see: the fleet, every area's exams and open conditions with dangers first, every checklist, use and request, and their own Clock and My hours with the paid leave entered for them. Not anyone else's hours, and no payroll IDs.

## In one page

- **One read** for builds from this one, `read_company_records(company_id, after, max, since)`: every kind the sign-in may read, in `seq` order after the phone's cursor, less other people's closed records older than the phone's window. A fresh sign-in reads the four kinds first, so the account opens, then everything. Old builds keep `read_shared_records`.
- **Who reads what** is what row level security already says (`20261117000200`, `20261120000100`). A supervisor reads everything, payroll IDs included, while the company has MineMuster. Crew read the settings, the roster without payroll IDs, the fleet, the sheets, every checklist, use, exam and request, and the shifts and turned-down punches their own account sent. Stage D adds the paid leave about their own person, once roster rows name their person.
- **Merging.** Each page is merged in one store write (`applyReceived`), the seven kinds first and then the four. A signed record is never rewritten. What a phone added to a shared record (a clock-out, a date fixed, the work on a request) is put on top of the company's newer version (`onTop`) only where the rules allow, and what is not put on is said.
- **Keeping.** Other people's closed records for a window (70 days on a supervisor's phone, 7 on a crew phone), the person's own records, anything open and what those name, always, under a byte budget. The rest is trimmed without telling the server: no deletion is sent.
- **The server** takes a change to one of the seven kinds only on top of the version it was made from, from supervisors as well as crew (today a supervisor's stale change overwrites); checks the seven kinds' shape; takes a date fixed, or a request's pointer, on someone else's exam or checklist when a request on the server backs it, so whoever completes a request records the fix, as `completeMrf` does today; and takes a crew member's raise of a unit's status only when something open backs it.
- **Shift corrections.** A supervisor corrects another person's shift once it is closed or 16 hours old; while it is open only the person's own punches change it, so no shift has two writers.
- **Size.** The new receive code is loaded only in builds that connect, behind the folded condition `server.ts` sits behind. The public preview measured 1,978,224 bytes today; the limit is 2,097,152.

## 1. What each phone receives and keeps

| Kind | A supervisor's phone receives | A crew phone receives | Kept on the phone |
|---|---|---|---|
| `settings`, `employee`, `equipment`, `areaSheet` | all, with payroll IDs | all, no payroll IDs | always, as today |
| `shift`, `denied` | everyone's | those their own account sent | the person's own always; others' for the window, and a shift with no clock-out always |
| `leave` | everyone's | none; from stage D, about their own person | the person's own always; others' for the window |
| `inspection` | all | all | own always; others' for the window; one with a Bad Order whose request is not completed, always |
| `opLog` | all | all | own always; others' for the window; one not ended, always |
| `exam` | all | all | own always; others' for the window; one with a condition not fixed, always |
| `mrf` | all | all | requested by the person, always; others' for the window; one not completed, always |

**The window.** 70 days on a supervisor's phone: the current and the previous pay period, with whole workweeks, for any of the four pay frequencies (`src/domain/payPeriod.ts`). 7 days on a crew phone.

**Links are kept both ways.** A kept checklist or exam keeps the request its `mrfId` (or a line's) names, and a kept request keeps the checklist or exam it names (`inspectionId`, `examId`); a kept use keeps the checklist it was made under, and a kept checklist the uses made under it, which the day's equipment card joins; all to a fixed point. Without it, a person's own checklist would outlive the completed request that corrected it and show its Bad Order open again.

**Own** is the same record on both sides while each phone is one person's: the phone goes by the record's person (`employeeId`, or `requestedBy` for a request), the server by the account that sent it first (`created_by`). Where they differ (a record made under another sign-in), a fresh phone gets it only within its window until stage D, when the server also goes by the person.

**Never in or out.** The hourly rate (`payRates`), the accounts with their password hashes, the session and this phone's own settings (`lunchReminders`, `demoLocation`) never leave the phone and are never written by a read. `applyReceived` writes only the eleven record lists, the four shared settings fields, `synced`, `receiving` and `mrfSeq`. A row holding a private field at any depth cannot be read (`holdsPrivate`), and the server refuses such a record from anyone (`push_records` step 4).

**Builds that never receive.** A preview and a build with the sample crew never send (`CAN_SEND` in `src/config.ts`), so they have no transport and read nothing.

## 2. The read

`read_company_records(company_id uuid, after bigint, max integer, since bigint)` is security definer and `stable` with its search path pinned, and refuses as `read_shared_records` does: `PT404` for a caller who is not a member, `PT402` for a supervisor of a company without MineMuster (its crew read as before). It returns `(kind, id, rev, seq, deleted, data)` with `seq > after`, in `seq` order, at most `least(max, 500)` rows (200 when `max` is null), of what the caller may read, with `data - 'payrollId'` on a person for anyone but a supervisor. A row of the seven kinds comes when it is a deletion, or the caller's account sent it first (`created_by`), or it is open, or its time is at or after `since` (milliseconds), or it was written at or after `since` (`updated_at`), or `since` is null; and a request also comes when its `inspectionId` or `examId` names a record the caller's account sent first. What a row it sends names comes too, to a fixed point: the request a checklist's or an exam line's `mrfId` names, the checklist a use's `inspectionId` names, and the uses whose `inspectionId` names a checklist it sends. A time that is not a number counts as inside; the phone then passes the row over as unreadable.

| Kind | Its time | Open while |
|---|---|---|
| `shift` | `clockIn.at` | it has no `clockOut` |
| `denied` | `at` | never |
| `leave` | `day` | never |
| `inspection` | `submittedAt` | it has a Bad Order and the request its `mrfId` names is not completed with a `completedAt` (`badOrderOpen`) |
| `opLog` | `startAt` | it has no `endAt` |
| `exam` | `submittedAt` | a Bad Order line has no `fixed` |
| `mrf` | `createdAt`, or `completedAt` when later | it is not completed |

`recordTime` and `stillOpen` in `src/domain/keep.ts` are the same table, and `src/domain/__tests__/fixtures/keep.json` holds the two sides together: each case lists the records the server holds with it (`with`), and the server must send every record a phone keeps. The other direction of the links (the checklist or exam a kept request names) the server need not send: the phone keeps it if it has it, and the request's page says where it is otherwise. So the fixture holds no case kept only that way, and every record in it is in the strict shape.

**One cursor for every kind.** `push_records` holds the company's counter row until it commits, so what a reader sees is always a prefix in `seq` order: one cursor serves eleven kinds as it serves four. A row the window passed over is closed and old; any later version of it gets a new `seq` and comes in the tail.

**The window bounds a first read.** A phone passes `since` only until its epoch's whole read reaches an empty page (`wholeAt`), and null after it, so every change after its cursor comes whatever the record's age, and the keep window trims what the phone does not need. A record a phone holds open (another person's exam, use or shift) thus reaches it closed, even when the phone was away longer than its window. While a read is windowed, a row written at or after `since` comes whatever its time, so a record closed during that read is not passed over either.

**Which read a cursor belongs to.** `receiving.reads` (new) is 1 for a cursor built with `read_shared_records`, 2 with `read_company_records` (`RECEIVE_READS`). A fresh `receiving` starts at 1: the phone reads the four kinds to an empty page, which sets `caughtUpAt` and opens the account. Then `readsChanged(2)` reads everything from 0 under a new epoch, in the same round. If the server answers `PGRST202` to the new read (the migration is not live yet), the phone goes back to 1, reads the four kinds as today, and tries the new read again 30 minutes later. Page sizes, the 60 s budget a round, the 30 s limit a page and the guards on `ReceiveContext` stay as they are.

**A change of reader.** As today, `standingChange` reads again from 0 under a new epoch when the sign-in's role changes, and now resets `wholeAt` with it. A phone made crew, taken off the roster or whose sign-in was deleted (`signInGone`) also loses other people's time records that are in step with the server: the shifts, turned-down punches and leave of anyone but the phone's own people. Those are the person its sign-in is for and the person signed in on it, whichever are known (someone signed in with an account left from before one person per phone may be on the clock there, and clocks out on the shift the phone holds); with neither known, nothing goes. Anything not in step stays: it is waiting, held or unconfirmed, and listed.

**Rows passed over.** A row a phone cannot read goes on `receiving.unreadable`, with its place on the company's list (`unreadableSeq`) and the epoch it was last passed over in (`unreadableIn`; −1 for one listed before version 13). At each start the read goes back to just below the first of them (`readUnreadableAgain`), keeping `wholeAt` and the list; on a phone that has read every kind whole it begins a new epoch even when its read is already at or below that row, and that read has no window. With nothing listed it does nothing. A key leaves the list when its row reads or comes as a deletion, or at the end of a read that would have brought its row, when it was last passed over in an earlier epoch: every epoch's read begins at or below each listed row's place, so a row that did not come is one this sign-in no longer receives. A key of the four kinds leaves at the end of any read, since every read brings each row of the four kinds after where it began. A key of the seven kinds leaves only at the end of a telling read, of every kind and with no window, which is a start's read on a phone that has read every kind whole: a read with a window, or of the four kinds alone, cannot tell a row the sign-in no longer receives from one the window leaves out or the read does not cover, so it keeps the key, as of its own epoch.

## 3. Keeping

`trimReceived` (`src/domain/keep.ts`) runs after each catch-up. It takes off other people's records that are in step with the server (`revOf(record) === synced[key]`), closed, older than the window and not linked to a kept record; never one that waits to be sent, is held, is unconfirmed (section 7), is the person's own or is open. It drops the record's `synced` and `sent` entries with it, since `everyChange` turns a `synced` key with no record into a deletion.

- **Whose phone.** The sign-in's person (`signInPerson`) once the company has said who that is, else the person signed in; with neither (the first catch-up after a sign-in can come before the account opens), nothing is trimmed.
- **The budget.** If other people's closed records left after the time rule pass 8 MiB (8,388,608 bytes), the oldest go first until they are under it. On the web the budget is 1.5 MiB (1,572,864 bytes), since a browser keeps about 5 MB for a site. `receiving.keptFrom` (new) notes where the phone's records now start, and the screens say so. Open records are outside the budget by design: a Bad Order nobody sent a request for stays open, and on every phone, until it is dealt with.
- **Request numbers.** `mrfSeq` moves past every request number it receives that is within 10,000 of its own (as the old design's 4.9 did), so a phone never gives out a number it has seen. Numbers already given out twice stay twice, since every phone started at 1001. The supervisor's queue marks them, with `repeatedNumbers` moved from `dashboard/src/lib/overview.ts` to `src/domain/openItems.ts`.
- **Turned-down punches.** `logDenied` keeps the last 200 of the person's own; it lets the oldest go only when it is in step, with its `synced` entry, and sends no deletion. It never cuts a received one or one not yet sent. Today the cut goes as a deletion: a crew sign-in's is refused and held, and a supervisor's phone holding everyone's punches would delete them on the server. The version 11 step drops a `synced` entry (and its `sent` mark and hold) left for a turned-down punch the phone no longer holds.

## 4. Merging a page

`mergePage(state, rows, ctx)` in `src/domain/merge.ts` (folded) merges in this order:

1. The seven kinds, by the table below.
2. The four kinds, by `mergeRows` (moved there unchanged), given the **merged** requests, so a completion and the unit it lowers on one page leave the unit lowered, and given the open uses of the phone's own people for `gone` (`whose`: the sign-in's person, and the person signed in when that is someone else, an account left from before one person per phone), so either can still end use of a unit the company took out of the fleet.
3. The cursor is the highest `seq` of every row of the page. `caughtUpAt` and `wholeAt` are set only when the page itself is empty, and `wholeAt` only while `reads` is 2.

`L` is the phone's record, `S` is `synced[key]` and `R` is the row. Every key it takes or drops loses its `sent` mark and its hold. An unconfirmed key also leaves `unconfirmed` when `R.rev === S` or `R` is deleted.

| Case | Outcome |
|---|---|
| `R` deleted | `L` and `S` off. If `L` was changed here: "{What} was taken off by a supervisor. Your change to it was not sent." |
| `R` live, no `L`, no `S` | `L` = `R`, put in its list after the last record made at or before it (the kind's time in section 2's table; a request's `createdAt`), so the newest stays last |
| `R` live, no `L`, `S` there (leave taken off here) | On a supervisor's phone with `R.rev === S`, the removal still goes. On a phone that cannot send it (not a supervisor's), `L` = `R`, with "Taking off {what} was not sent: only a supervisor’s company sign-in can take it off. It is back." Otherwise `L` = `R`, with "Taking off {what} was not sent: it changed after this phone last had it. It is back; take it off again if it should go." |
| `R` live, `L` not changed here (`revOf(L) === S`) and not unconfirmed | `L` = `R` |
| `R` live, `L` changed here, `R.rev === S` | `L` kept; it is sent |
| `R` live, `L` changed here, never confirmed or unconfirmed, otherwise | `L` = `onTop(kind, R, L, ctx).record`, with its words; `S` = `R.rev`; the key leaves `unconfirmed`. Sent if it differs from `R` |

`onTop` (`src/domain/onTop.ts`, pure, folded) puts on top of the company's version only what the phone added, by content. Today's store keeps no copy of the version a change was made from, and the old design's `clean` copies are not built. Every kind's own changes only add, or set a field once, so content is enough:

- **Shift.**
  - A correction made here (an entry in `edits` that `R` lacks): `L` stands only when `R` holds nothing `L` lacks, that is no edit, clock-out, meal note, lunch or break of `R`'s missing from `L`, matched by value. Then `L` was made from `R` or from an earlier version of this phone's. Otherwise `R` stands, with "Your correction to {Name}'s shift on {Nov 3} was not sent: the shift changed on another phone first. Look at it again and correct it if it is still needed." So a real clock-out that reached the company first is never overwritten by a correction made from an older version.
  - If `R` is closed, `R` stands. A clock-out of `L`'s at another time: "Your clock-out at {5:02 PM} on {Nov 3} was not taken: a supervisor had already set your clock-out to {5:30 PM}. Ask your supervisor if it is wrong." A lunch or break `R` lacks: "Your lunch at {12:05 PM} on {Nov 3} was not taken: the shift had already been closed at {11:58 AM}."
  - Otherwise `R`, plus `L`'s clock-out and meal note where `R` has none. Plus each lunch of `L`'s that overlaps none of `R`'s and starts after `R`'s last, appended (the server holds `R`'s lunches as a prefix). Plus each break of `L`'s whose start `R` lacks, appended the same way. Plus the end `L` gave a break `R` has open with the same start.
- **Turned-down punch, paid leave.** They never change, so `R` stands.
- **Checklist.** `R`, with `L`'s `decision` and `mrfId` where `R` has none. A different decision: "Your choice to {park | operate} {unit} after its checklist on {Nov 3} was not taken: {Operate | Park} had already been chosen."
- **Equipment use.** If `R` has an end, `R` stands. A different end of `L`'s: "Your end of use of {unit} at {4:20 PM} was not taken: its use had already been ended at {4:10 PM}, at {8,123.4} hours." Otherwise `R` with `L`'s end (`endAt`, `endMeter`, `fuelGal`, `notes`, `parkedSafely`).
- **Exam.** `R`, with each line's `fixed` and `mrfId` from `L` where `R`'s line has none. The first date stands (`withFix`, `withMrf`): "Your date fixed for {line} at the {area} was not taken: {Nov 3} was already recorded."
- **Request.**
  - If `R` is completed, `R` stands. With work of `L`'s that `R` lacks: "Request #{n} was completed by {Name} first. Your {start of work | completion} was not taken: “{remarks}”."
  - Otherwise `R`, with `history` being `R`'s followed by the entries of `L`'s it lacks, matched on `at`, `by`, `status` and `assignedTo`. The `status` is the further on (open, in progress, completed). The completion fields come from `L` when `L` completed it.
  - An entry of `L`'s was made here when its maker is one of the phone's own people (`whose`); entries others made go on as they are, with nothing said.
  - An assignment of `L`'s is put on only on a supervisor's phone, and only where `R` has none. Otherwise: "Request #{n} was assigned to {Name} first. Your assignment to {Name} was not sent."
  - Work of `L`'s made here is put on only where its maker may work it: a supervisor here (only the sign-in's own person can be), or the person `R` is assigned to. Otherwise: "Request #{n} was not taken as {started | completed}: it is assigned to {Name} now. Your remarks are kept here: “{remarks}”."

`onTop(R, L)` is `L` itself whenever `L` was made from `R` or only adds to it, so a phone's own write that comes back after a lost answer, even after further changes, ends in step with nothing lost, and no list of sent versions is kept. Every case of `src/domain/__tests__/fixtures/onTop.json` has a hand-written result and lists what the server must hold first (`with`: the request that backs a fix, say); the Jest test checks `onTop` gives it, and the database test sends it through `push_records`.

`ctx` carries the phone's person (`me`), the phone's own people (`whose`), whether the person signed in acts as a supervisor (`supervisorHere`), whether this is a browser (`web`) and names for the words. A person the phone does not have is "another person" (with its capital where a record's name starts a sentence) and a unit it does not have is "a unit no longer in the fleet". The words go to `receiving.notices` (at most 20, kept 30 days, listed on More, as today). `applyReceived` answers whether the open shift of any of the phone's own people (`whose`) changed, and then the round hands the reminders over again (`syncReminders` in `src/services/reminders.ts`).

**Reading a row.** `readRecord` moves to `merge.ts`, and `readReceived(kind, id, data)` there reads every kind. For the seven it requires the strict shape from `problemWith(kind, data, { strict: true })` (`src/domain/recordShape.ts`, moved from `dashboard/src/lib/validate.ts`), `data.id` equal to the row's id, and no private field. The strict shape requires the fields the app's own writers always write and its screens read unchecked:
- `shift.lunches` and `shift.breaks`; `inspection.answers`; `opLog.inspectionId`; `leave.enteredBy` and `leave.at`;
- `exam.rows`, `exam.conditions` and `exam.sheetId`;
- `mrf.history`, `mrf.items`, `mrf.priority`, `mrf.taggedOut` and `mrf.description`, with `mrf.number` a whole number from 1 to 9,999,999.

A row that does not read goes on the `unreadable` list, is not sent, and is read again at the next start, as today.

## 5. Writing onto shared records

| Record | On the phone (the store) | On the server (`push_records`) |
|---|---|---|
| The person's own open shift | their own punches, as today | own account: additions only, as today |
| Someone else's shift | a supervisor's correction, with a reason, appended to `edits`, once the shift is closed or 16 hours old (`CA_RULES.missingOutAfterMs`). While it is open: "{Name} is still on this shift. Correct it once they have clocked out." | a supervisor's, written only on top of the version it was made from |
| Exam | `markFixed` by its maker or a supervisor; `createMrf` writes the line's `mrfId`; `completeMrf` writes the date fixed (the first stands), all as today | own: as today. Someone else's: a supervisor's change, or anyone's that only adds, on a line, a `mrfId` naming a request that names the line, a `fixed` equal to the completion (`completedAt`, `completedBy`, `remarks`) of such a request once completed, or both at once |
| Checklist | `decideAfterDefect` by its maker or a supervisor (today: anyone); `createMrf` writes `mrfId` | own: as today. Someone else's: a supervisor's change, or anyone's adding only `mrfId`, naming a request whose `inspectionId` is the checklist |
| Equipment use | another operator's open use is ended by checking the unit, as today | as today |
| Unit status | raised by a checklist, a request or the merge, as today | a crew member's raise is taken only when an open request on the unit (`unit_status_floor`) or an open Bad Order checklist on it (`badOrderOpen`: `bad_order` for out of service, any Bad Order for a defect) backs it, whatever else wrote the unit since; otherwise `open_request` with the floor |
| Request | assign: a supervisor; work: a supervisor or the assignee; completion with remarks (as today) | as today; from stage D, the work only from the assignee's own sign-in |
| Paid leave | a supervisor adds and takes off, as today | a supervisor |

`createMrf` also refuses a second request for a line or a checklist that already names one, whether or not that request is on this phone, and when any request on the phone names it. `requestTargetProblem` does the same for a checklist.

**The order of sending.** Step 1 of a round sends new records first (new units and sheets, then the seven kinds in `SYNC_KINDS` order, so a record arrives ahead of what points at it), then changes to records the server has, requests first, then deletions. A completion is so on the server before the unit status it lowers (the floor from #88). Step 4 sends what still waits of step 1, then the rest of the four kinds. **Changes to other people's exams and checklists** (a date fixed or a pointer a request backs) go after the request changes of the same pass are taken. When a request change of the round came back stale, or, read by the four kinds (`reads` 1), unconfirmed (the server set it aside), they go with their keys as `staleIfRefused`: a `not_yours` answer counts as stale, not held, and they go again after the request is put on top and taken. A stale completion therefore never leaves the fix it backs held for good. They count as waiting wherever what waits is counted, signing out and clearing the phone included.

**Old builds.** An old build counts `superseded` as sent. Its offline clock-out on a shift a supervisor set the end of after 16 hours is lost, as today; and a raise it sends from its own request after someone else completed it is now answered with the floor, so it can no longer bring a red tag back (it says "stays marked for a defect" until it updates).

## 6. The server

Each migration is new, re-creates a function only from its latest definition with its security settings and grants, and answers every refusal with a 4xx.

1. `20261130000100_seven_kinds_shapes.sql`: `record_problem(kind text, id text, data jsonb) returns text`, immutable, no API role: the strict shape of the seven kinds, the SQL side of `problemWith(kind, data, { strict: true })`, both held to `src/domain/__tests__/fixtures/records.json`. With it, `supabase/checks/record_shapes.sql`, a read-only select of the live rows it would name, run before applying.
2. `20261130000200_read_company_records.sql`: the read of section 2, for `authenticated` only, paging through the existing unique index `records_seq (company_id, seq)`.
3. `20261130000300_seven_kinds_on_top.sql`: `push_records` re-created from `20261120000100` with five changes and nothing else: the seven kinds' shape (`malformed`) whoever sends; `not supervisor and` taken out of the stale rule, so a change made from another version when someone else wrote the server's is `superseded` for supervisors too (the caller's own on top of their own, after a lost answer, is still taken); a supervisor's change that carries a base, onto a row of the seven kinds someone else deleted, answered `deleted` (a re-add with no base, or a change onto the caller's own deletion, is still taken); `request_backed_change(company_id, kind, id, was, now_is)` (stable, no API role) deciding, before `not_yours`, whether a request backs a member's change to someone else's exam or checklist; and a crew member's raise of a unit's status taken only when backed (section 5), with the indexes `records_inspection_unit (company_id, (data ->> 'equipmentId')) where kind = 'inspection' and data ? 'equipmentId'` and `records_mrf_exam (company_id, (data ->> 'examId')) where kind = 'mrf' and data ? 'examId'`. A partial index names its key in its condition: with no planner statistics, one whose condition names only a kind serves every key lookup of that kind.

Limits stay: 200 changes a call, 256 KB a record, 500 rows a page, the daily limits. Tests (PGlite): `seven_kinds_shapes.db.mjs`, `read_company_records.db.mjs`, `seven_kinds_on_top.db.mjs`; `security.db.mjs` lists the new functions. Before migration 1, the tests that push the seven kinds in shapes the app never writes move to strict records: `records.db.mjs`'s `recordOf`, and the shift literals of `account_deletion.db.mjs`, `billing.db.mjs`, `crew_auth.db.mjs`, `delete_account.db.mjs` and `supervisor_tools.db.mjs`. The cases that held a supervisor's stale write as taken (in `records.db.mjs`, and `record_rules.db.mjs`'s "supervisor wins") change on purpose with migration 3.

## 7. The phone

- **Saved state.** `STATE_VERSION` goes to 11, then 12 (section 10) and 13 (section 2's rows passed over). `Receiving` gains `reads`, `wholeAt` (when the phone first read every kind to an empty page under `reads` 2; null before), `keptFrom` and `unconfirmed`.
  - The step gives a saved `receiving` `epoch + 1`, cursor 0, `reads` 2 when `caughtUpAt` is set (else 1), and `wholeAt` and `keptFrom` null. It keeps `caughtUpAt`, so `openOwnAccount`, signing out and a supervisor's edits keep working while the rest comes.
  - Every `synced` key of the seven kinds goes into `unconfirmed`: builds before this one counted `superseded`, `taken`, `deleted`, `malformed`, `private` and `too_large` on those kinds as sent, so an entry is no proof the server holds that version. The first merge of such a key goes through `onTop`, and nothing unconfirmed is trimmed. While only the four kinds are read, a refusal of the seven kinds still counts as sent, and its key goes into `unconfirmed` too.
  - A phone that left its company before version 10 has no saved `receiving`, only `syncedWith` and `synced`. The step gives it a fresh `receiving` for that company with its entries of the seven kinds `unconfirmed`, so they are no proof when it joins again.
  - `markSending` marks every kind.
- **The folded receiver.** `src/services/receiver.ts` requires `../domain/merge` behind `process.env.EXPO_PUBLIC_SUPABASE_URL && process.env.EXPO_PUBLIC_SUPABASE_KEY && process.env.EXPO_PUBLIC_DEMO === '0'` and `CAN_SEND`, as `connection.ts` loads `server.ts`. The round passes its functions to the store (`applyReceived(ctx, rows, merge)`, `trimKept(ctx, trim)`), so the store has no static import of them.
- **The round** (`src/services/sync.ts`) runs as today, except:
  - At start-up the version of every record is worked out in chunks (`warmRevs`) before anything counts what waits: the round, `setSyncTransport` and the store subscription. Meanwhile the records row says "Checking what is sent." `revOf`'s cache is cold after every start.
  - It picks the read by `reads` (section 2); `since` is `keepFrom(now, receiving.role)` until the epoch's whole read is done (`wholeAt`), and null after it (section 2); it trims after a catch-up.
  - Sending follows section 5.
  - `readPushAnswer` gets the kinds of the read in use: with `read_company_records`, `superseded`, `copy`, `taken` and `deleted` on any kind are stale (read, then sent again, at most twice) and `malformed`, `private` and `too_large` are held, as for the four kinds; with `read_shared_records`, the seven kinds' answers are read as today. Old builds still count them as sent.
- **Sign-out and sign-in** are unchanged: `forgetPhone` empties the phone once nothing on it would be lost (received records in step are on the server). Signing in again connects, reads the four kinds and opens the account, then reads everything from 0 within the window.
- **With no signal** nothing waits on a read. Forms keep the copy they opened with, and a punch is never sent behind a read (step 1).

## 8. Screens and words

- **Where others' records appear.** Where the screens already look for them: the Crew board, the request queue, Payroll, Time log, On site, the area list and sheet, the exam form, the equipment list ("who has it", "last checked by") and the Clock screen's requests assigned to the person. My records filters to the person.
- **Dangers first.** The Crew board's Needs you now lists the open dangers first: any area, from any phone. Then red-tag requests, lunch alerts, missing clock-outs, the other open conditions, and open Bad Orders on checklists, a hazard first. These come from `openBadOrders`, moved to `src/domain/openItems.ts` from `dashboard/src/lib/overview.ts` beside `badOrderOpen`, the one rule for an open checklist, so both sides run one rule. The area list, the area's sheet and the exam form keep `openFindings`, which sorts a danger first.
- **The window.** Payroll, Time log, one person's hours and the safety log say "This phone holds the crew's time from {Sep 21}. Older hours are on the office dashboard." for a span whose first workweek (`startOfWeek(spanStart, settings.workweekStartsOn)`, the week `computeRange` starts from) begins before `keptFrom`; their files are made only for spans inside it, and none before `wholeAt` is set. Until then: "Getting the crew's records. Payroll may be missing hours until they come."
  - **The safety log's own files.** The same window holds other people's closed checklists and exams, and the PDF for an MSHA inspector says of itself that it holds the records of its period. So on a joined phone the safety log makes neither that PDF nor its Excel file for a range before the window, or before the first full read, whether or not the company keeps time, and says: "This phone holds the crew's checklists and exams from {Sep 21}. Older ones are on the office dashboard." Until then: "Getting the crew's records. Checklists and exams may be missing until they come." The office dashboard makes both files from the whole record.
  - **Joined now.** The window speaks only on a phone joined to its company now. One that never joined, or that left its company, says nothing and makes its files as before. The time screens hold their files back whatever the time switch says.
  - **Not known yet.** With `wholeAt` set and `keptFrom` still null, the phone is still getting the crew's records: no span is held whole until the trim has said where the records start.
- **Gone.** A detail screen whose record is no longer on the phone says "This record is no longer on this phone. It is on the office dashboard."
- **In a browser** these words say "This browser holds…" and "no longer in this browser", and the merge's notices (section 4, and the four kinds' notices `mergeRows` gives) say "this browser" wherever they say "this phone" (AGENTS.md: a browser's notices speak of the browser, never the phone).
- **Records row.** "Getting your company's records." becomes "The company's records last came at {2:14 PM}." once caught up (`receiveWords`).
- **Dashboard.** It runs the moved rules (`problemWith`, `openBadOrders`, `repeatedNumbers`) through re-exports, so its pages are unchanged. No page there says that phones do not receive these records.

## 9. Builds, size and speed

- **Folded.** `merge.ts`, `onTop.ts`, `keep.ts` and `recordShape.ts` are reached only through `receiver.ts`, `server.ts` or the dashboard. `mergeRows` and `readRecord` leave `receive.ts`, which every build carries, so the preview loses some code. The every-build additions are `openItems.ts` and a few words.
- **The preview.** The public preview was built today with the private settings empty: 1,978,224 bytes. Each task that touches every-build code builds it again. A search of the bundle finds none of the merge's words.
- **Speed.** A made-up company of 40 people over 75 days, measured in Node on the build machine: 6,156 records, 5.56 MB as JSON, 29 ms to `JSON.stringify`, 334 ms to hash every record (stable JSON and SHA-256). A phone is a few times slower, so the versions are worked out in chunks, and the window and budget hold a supervisor's phone near that size. The store is still saved whole on every change.

## 10. Stage D: people linked

The server goes by the account, not the person (`supabase/README.md`, "Whose a record is"). Crew leave, and the check that an assigned request is worked from the assignee's own sign-in, both need a link from a roster row to a person.

- **`roster.employee_id`** (text): the app's employee id, one row per person in a company, written by supervisors (column grants; a trigger checks it names a live `employee` record of the company), filled by the migration where exactly one live person has the row's exact name. The Roster page writes it in a write of its own after the person is saved (`dashboard/src/lib/rosterPeople.ts`); a half-done add offers **Link to {Name}**.
- **`roster.person_from`** (timestamptz): from when the row's account reads time about its person. Set to `claimed_at` at a claim, and by the migration for rows already claimed; a supervisor's **Show earlier hours** clears it (all). So someone who signs up under a coworker's name, which passcode sign-up allows until a supervisor notices, reads nothing of that coworker's past.
- **`read_company_records`** also gives a member the leave, shifts and turned-down punches whose `employeeId` is their row's, that first reached the server at or after `person_from`, and the deletion of one whose last live version in `record_history` named them. Its window treats records about the caller's person as own, as the phone does, and so does its link rule: the request a checklist or exam about the caller's person names comes too.
- **`push_records`** takes a member's work on an assigned request (status, completion, history) only when `assignedTo` is the caller's row's person, and a completion only in their own name. Otherwise it answers `not_yours`. An unlinked mechanic's work is held, and More says to ask the office to link their sign-in on the Roster page.
- **The phone.** The standing read returns `employee_id` and `person_from` (`STATE_VERSION` 12 keeps them in `receiving`); `standingChange` reads everything again from 0 when either changes, so a link, a **Show earlier hours** or migration 4 itself brings what the crew member may now read, whatever the order the build and the migration ship in. Words for held work.

## 11. Stages and ship order

- **A. Rules and the server.** The shapes, the window and `onTop` as pure code, the database tests moved to strict records, then migrations 1 to 3 with their tests. Nothing changes for phones yet.
- **B. Phones receive every kind.** The store's write rules, `receiving` at version 11, the merge, applying and trimming, the transport, the round's reading, the round's sending.
- **C. Screens, words, documents and the privacy page.**
- **D. People linked.**

Live, each step waiting for the owner's OK: the read-only shape check against live, with every row it names fixed or deleted (a row no phone can read makes each phone read everything again at every start); migrations 1 to 3; the dashboard; the privacy page; an internal EAS build tried with a made-up company; production builds and store submissions; then migration 4, the dashboard and the stage D build. Migrations go live before the build that calls them; section 2's fallback covers a build that arrives first.

## 12. Where this departs from the old design, and why

| Old design | Here | Why |
|---|---|---|
| Stage 1: storage in parts, `meta`, `clean` copies, `made`, `removals` | One saved store, kept small by a window and a budget | #88 kept the store whole, and a 70-day window does not need parts; they stay the fallback |
| `baseSeq`, `now`, `sync_standing`, `pull_records`, `fetch_records`, per-kind passes | `rev` as the base, one read with a window, #88's standing read | #88 showed one content per version name is enough |
| Rebase from a base copy; a `pending` list of sent versions | `onTop` by content, idempotent; `unconfirmed` for keys from before version 11 | No base copies exist; every kind only adds or sets a field once |
| Stage 4: fixes and standing derived from requests | The server takes a fix or pointer a request backs; the stored status with #88's floor, and crew raises only when backed | Fixes stay on the exam, so the dashboard, PDF and workbook are unchanged |
| Corrections of open shifts, voiding, `for_another`, `lunchSpans` | Another person's shift is corrected once closed or 16 hours old | One writer per open shift: no lost or doubled punches |
| Stage 3 in full (`first_seq`, `confirm_roster_person`, `roster_account`) | `employee_id` and `person_from`, stage D | Enough for crew leave and the assignee check |
| The keep budget's tiers | The time rule, then the oldest first under a byte budget | Simpler; open, linked and own records are never cut |
| A separate short first pull (stage 8) | `since` on the one read | One function, one cursor |
| Two phones against the local stack | Jest round tests with fake transports; PGlite tests sharing fixtures | No end-to-end harness is in the tree |

## 13. Risks

1. **Saving a big store.** A supervisor's phone saves several megabytes on every change. Measured, and bounded by the window and the budget; open records are not bounded, only kept few by dealing with them. Parts are the fallback.
2. **Old builds during the rollout.** An old build counts `superseded` and `malformed` as sent, so its change onto a record changed elsewhere is lost on the server; with the shift rule this is rare. Its refused raises show a stale notice until it updates.
3. **The read on a long history.** A reader with few records of its own scans many rows it may not read: its first windowed page looks back to the window's start in one statement. Measured on PostgreSQL 16 with four cores, the worst such page took 3.3–4.0 s on a made-up three years of a 200-person company (448,087 records). That is inside the 8 s statement limit, which it would reach near a million records. Before any company comes near that, the read ends a page after a set number of rows looked at.
4. **Forged work until stage D.** Any crew account can complete an assigned request through the API, and with it record the matching date fixed on every phone. The app never does this. Stage D closes it.
5. **The merge.** It must never rewrite what was signed or send what the server refuses. The `onTop` fixture runs through both suites.
6. **A row the cursor passed, named later.** Once the cursor has passed a row the window left out, that row is not sent again when a later row comes to name it (a use made today under a checklist from before the window), only when it changes itself. It takes a phone offline longer than the window that sends a checklist on a request it still holds open, completed long before: a phone whose read had already passed that request never receives it, so it reads the checklist as an open Bad Order, on that phone only. Accepted as rare; the dashboard reads the whole record.
7. **A phone made crew before its first full read.** Other people's hours come off a phone made crew only when they are in step with the company (section 2). One made crew before it first read every kind whole can hold a few of them unconfirmed, and keeps those until it is signed out.
8. **A change of role after a long absence.** A change of the sign-in's role reads everything again from 0 within the window (section 2). A phone away longer than its window that holds another person's record open, closed before the window began, does not get the close, and keeps the record open. Rare: it takes both the absence and the change of role.
9. **A shift sent about someone else.** `push_records` takes a crew account's shift about any person, as it always has. Since stage D the person arm gives such a shift to that person's phone only once it is closed, or when a supervisor's account sent it, so a forged open shift never stops a clock-in. A forged closed one still shows in that person's hours, as it does in payroll, until a supervisor takes it off.

## 14. Decisions for the owner

1. **How long phones keep other people's closed records.** Recommended: 70 days on a supervisor's phone and 7 on a crew phone. The person's own records and anything open are kept always. Older records are on the dashboard.
2. **Corrections of someone else's shift only once it is closed or 16 hours old.** Recommended: yes.
3. **Crew see the paid leave entered for them, from the day they joined** (stage D, with **Show earlier hours** on the dashboard). Recommended: yes, right after stage C.
