import { signInPerson } from '@app/domain/access';
import { keepsTime, type Company } from '@app/domain/company';
import { listed } from '@app/domain/receive';
import { addedPerson, findOnRoster, payrollIdProblem, sameName, type PersonName } from '@app/domain/roster';
import { rulesFor } from '@app/domain/stateRules';
import { stableJson } from '@app/domain/sync';
import type { Employee, Role, Shift } from '@app/domain/types';
import { fmtDateTime, fmtDayShort } from '@app/util/format';
import { uid } from '@app/util/hash';

import type { Linked, NewRosterRow, Unlinked } from './api';
import { refusalWords } from './changes';
import { messageOf } from './errors';
import { matchRows, rowName as listedName, type RowMatch } from './rosterTools';
import type { RosterRow } from './server';

/**
 * The Roster page writes a person in two places: the sign-in row on the
 * server, which says who may join the company, and the person in the app's
 * roster, the `employee` record every phone receives. A connected phone no
 * longer changes people, so this page is where they are added, taken off and
 * given a role, a job title or a payroll ID.
 *
 * Each change writes the two in an order that never says the wrong thing when
 * the second fails: an addition puts the sign-in row in first, so nobody is on
 * the phones who cannot join; a change or a taking off writes the person first,
 * from the version the page loaded (the server refuses one made from an older
 * version), and the row after. Whatever is left half done is said, with what
 * finishes it. Which person a row is for is the person it is linked to, where
 * the page holds them (`linkedPerson`), and otherwise the page's own matching
 * (`matchRows`, one person to a row); the rules for a person are the app's own
 * (`addedPerson`, `payrollIdProblem` in src/domain/roster.ts).
 *
 * A row also says which person it is for, by their id (`employee_id`): the
 * server goes by the account that sent a record, so only through that link
 * does a crew member's phone get their own paid leave, or a mechanic work a
 * request assigned to them. The page writes it wherever it knows it, in a
 * write of its own after the person and the row, through one gate (`linkRows`),
 * offers Link to where it is missing, and shows it, with Unlink, among the
 * row's changes. The gate writes a link only where the phone's own rule
 * (`signInPerson`) takes a sign-in on the row for that same person, since the
 * link gives the row's account that person's records. A server from before the
 * column sends rows without it, and the page then writes and says nothing of it.
 */

// ---- The words ---------------------------------------------------------------------------------------

export const ROSTER_LEDE =
  'The sign-in roster, and the roster in the app. People are added, taken off and given a role or a payroll ID here; phones have the change the next time they are open with signal.';

/** The same, for a company that keeps no time: it has no payroll IDs. */
export const ROSTER_LEDE_SAFETY_ONLY =
  'The sign-in roster, and the roster in the app. People are added, taken off and given a role here; phones have the change the next time they are open with signal.';

/**
 * Said after a save of a person, or of Show earlier hours, and after a row's link is written or taken off while an
 * account holds the row and the row is on the roster: any other change to the sign-in row alone reaches no phone.
 */
export const PEOPLE_SAVED = 'Saved. Phones get it the next time they are open with signal.';

/** Said after Link to on a row nobody has joined on: no phone reads the link until someone does. */
export const LINKED_UNJOINED = 'Saved. It counts once someone joins on this row.';

/**
 * Said after Unlink where no phone gets the change: on a row nobody has joined on, and on a row taken off, whose
 * account reads nothing of the company.
 */
export const UNLINKED_UNJOINED = 'Saved.';

/**
 * Said, and nothing written, when the company's records are not loaded: the
 * page cannot tell who is in the app, and a person added blind could be a
 * second one of the same name.
 */
export const PEOPLE_NOT_LOADED: Told = {
  tone: 'bo',
  text: 'The app’s roster is not loaded, so nothing was changed: the sign-in roster and the app’s roster are written together. Load new records, then try again.',
};

/** Said after a payroll ID is saved: only a supervisor's phone holds one. */
const PAYROLL_REACH = 'Supervisors’ phones get it the next time they are open with signal; crew phones never hold payroll IDs.';

/** "Sam Ortiz" */
export const personName = (p: PersonName) => `${p.firstName} ${p.lastName}`;

/** A sign-in row's name, as a name the app's rules match. */
export const rowPerson = (row: Pick<RosterRow, 'first_name' | 'last_name'>): PersonName => ({ firstName: row.first_name, lastName: row.last_name });

const rowName = (row: Pick<RosterRow, 'first_name' | 'last_name'>) => personName(rowPerson(row));

export const takenOffQuestion = (p: PersonName) => `${personName(p)}, who was taken off the roster, has this name. Bring them back, or add a new person?`;

export const twoPeopleWords = (name: string) =>
  `Two people in the app are called ${name}. Take the one who should not be there off the app’s roster, beside the row, then try again.`;

/** Two people taken off the roster have the name: bringing one back would be a guess. */
export const twoOffWords = (name: string) =>
  `Two people taken off the roster are called ${name}, so the page cannot tell which one this is. Add them again with their full name, middle initial included.`;

/** Said of a row two people in the app are called by, when only the row was changed. */
export const twoNotChangedWords = (name: string) => `Two people in the app are called ${name}, so the app’s roster was not changed.`;

/** A typed name the sign-in roster has already: a second row of it and nobody could join under the name. */
export const onRosterWords = (name: string) => `${name} is on the sign-in roster already. To change them, use Change beside their name.`;

/** A typed name of a row nobody in the app is for yet: a half-done addition, finished from its own list. */
export const notInAppYetWords = (name: string) =>
  `${name} is on the sign-in roster already, but not in the app yet: use Add to the app’s roster under On the sign-in roster, not in the app.`;

/**
 * A typed name of someone a row is for already, under another way of writing
 * their name: a second row of them would take them from the row their account
 * may have joined on.
 */
export const onRosterAsWords = (typed: string, row: string) =>
  `${typed} is on the sign-in roster already, as ${row}. To change them, use Change beside that name.`;

/** A typed name of a row taken off: that row is put back on, with the person it was for. */
export const offRosterWords = (name: string) => `${name} was taken off the sign-in roster. To bring them back, show the people taken off, then Put back on.`;

/** Said of an addition the app had the person for already: only the sign-in row was written. */
export const inAppWords = (typed: PersonName, person: PersonName) =>
  sameName(person, typed.firstName, typed.lastName) ? 'In the app already.' : `In the app already as ${personName(person)}.`;

/** Of a sign-in row that was there, and whose person the app had already, when finishing: nothing was written. */
export const inAppAlready = (typed: PersonName, person: PersonName) =>
  sameName(person, typed.firstName, typed.lastName) ? `${personName(typed)} is in the app already.` : `${personName(typed)} is in the app already as ${personName(person)}.`;

/** Said when the sign-in row went in and the person did not; without the button when pressing it again could not help. */
export const notInAppWords = (names: readonly string[], finish = true) =>
  `${names.length === 1 ? `${names[0]} is` : `${listed(names)} are`} on the sign-in roster but not in the app yet, so phones do not have them.${finish ? ' Add them to the app’s roster to finish.' : ''}`;

/** Said when finishing finds a name's row gone from the sign-in roster: nothing was added for it. */
export const notOnRosterNowWords = (names: readonly string[]) =>
  `${names.length === 1 ? `${names[0]} is` : `${listed(names)} are`} not on the sign-in roster now, so they were not added to the app’s roster. Load new records, then add them again.`;

/** The button that finishes a half-done addition. */
export const ADD_TO_APP = 'Add to the app’s roster';

/** Said when the server would not write the person over the version this page loaded. */
export const personRefusedWords = (name: string) => refusalWords('superseded', name);

/** Said when the person was changed and the sign-in row was not. */
export const rowNotChangedWords = (name: string, field: 'role' | 'title') =>
  `${name}’s ${field === 'role' ? 'role' : 'job title'} is changed in the app but not on the sign-in roster. Change it again to finish.`;

const rowNotBackWords = (name: string) => `${name} is back on the app’s roster but not on the sign-in roster. Put them back on again to finish.`;

/** Said when the person is off the app's roster and their sign-in row is still there. */
export const rowStillOnWords = (name: string) =>
  `${name} is off the app’s roster but still on the sign-in roster, so their sign-in still reads the company’s records. Remove the row again to finish.`;

/** Said when another active row has the same person: the row goes, the person stays. */
export const sharedRowWords = (name: string) => `Another row on the sign-in roster has the same name, so ${name} stays on the app’s roster.`;

/** Said when someone was taken off the sign-in roster while the app's roster was not loaded: what it holds is not known. */
export const notLoadedOffWords = (name: string) =>
  `The app’s roster is not loaded, so it was not changed. Once the records load, look for ${name} below the sign-in roster: anyone still on the app’s roster is listed there, with Take off the app’s roster.`;

/** Said when a supervisor was made crew on the sign-in roster while the app's roster was not loaded. */
export const notLoadedCrewWords = (name: string) =>
  `The app’s roster is not loaded, so it was not changed. Once the records load, look at ${name} there: if the app still has them as a supervisor, Make both crew shows beside their name.`;

/** Asked before someone on the clock is taken off. */
export const clockQuestion = (name: string, since: number) =>
  `${name} is on the clock since ${fmtDateTime(since)}, as far as their phone has sent. Their clock-out reaches the company only while they are on the roster. Take them off after their shift?`;

export const CLOCK_ANSWERS = { yes: 'Take off now', no: 'Cancel' } as const;

/** Asked before someone is taken off the app's roster alone. */
export const offAppQuestion = (name: string) => `${name} comes off every phone’s roster. Their records stay theirs.`;

/** The button that links a sign-in row to the one person in the app it fits. */
export const linkLabel = (name: string) => `Link to ${name}`;

/** Said in place of Link to beside each of two active rows written exactly alike (`writtenAlike`): the gate links neither. */
export const WRITTEN_ALIKE =
  'Another row has exactly this name, so this row cannot be linked. Take off the one that is a mistake, or add both people again under fuller names.';

/**
 * Said in place of Link to beside an active row whose person, by the page's own matching, is not the one a phone
 * joined on it would take its sign-in for (`takenOffSameName`): someone taken off the app's roster has the row's name
 * too, and the phone's rule (`signInPerson`) goes over them as well. The gate links no such row.
 */
export const TAKEN_OFF_SAME_NAME =
  'Someone taken off the app’s roster also has this name, so a phone joined on this row cannot tell who it is, and it cannot be linked.';

/**
 * Said in place of Link to beside an active row whose one person a row taken off is linked to (`linkHeldOff`): `name`
 * is the person as Link to names them.
 */
export const linkHeldOffWords = (name: string) =>
  `A row taken off is linked to ${name}, so this row cannot be linked. To link it, show the people taken off, then Unlink that row.`;

/** Said after a change that was made, when the row's link was not written: `why` as a failed write is worded, without its last full stop. */
const notLinkedAfter = (name: string, why: string) => `The sign-in was not linked to them: ${why}. Use ${linkLabel(name)} beside their name.`;

/** Said when someone was added and their row's link was not written: the add is not undone, and is not said to have failed. */
export const notLinkedWords = (name: string, why: string) => `${name} was added. ${notLinkedAfter(name, why)}`;

/** Another row of the company names the person already (the server keeps one row to a person), and what to do about it. */
export const linkedElsewhereWords = (name: string) =>
  `${name} is already linked to another row on the sign-in roster. A person has one row: unlink the other one first (show the people taken off when it is off the roster), or take off the row that is a mistake.`;

/**
 * Said when the link's own guard wrote nothing: the page loaded the row naming nobody, and another supervisor linked
 * it since. It is not said as a change that failed, and does not point to Link to, which the row no longer offers.
 */
export const LINKED_SINCE = 'The sign-in was not linked: the row was linked since this page loaded it. Load the page again to see to whom.';

/** The server has no live person of that id in the company: the page is behind. */
export const personGoneWords = (name: string) => `${name} is no longer on the app’s roster, so the sign-in was not linked. Load the page again.`;

/** Among a linked row's changes: whom it is linked to, by the person the page holds, or `null` when the page does not hold them. */
export const linkedLine = (name: string | null) => (name ? `Linked to ${name} in the app.` : 'Linked to a person this page does not have.');

/** The button that takes a row's link off, and the answers to its question. */
export const UNLINK = 'Unlink';

export const UNLINK_ANSWERS = { yes: 'Unlink', no: 'Cancel' } as const;

/**
 * Asked before a row's link is taken off: `name` is the person it is linked to, or `null` when the page does not hold
 * them. `hours` is false at a company that keeps no time, whose phones get no hours or paid leave to stop getting.
 */
export const unlinkQuestion = (name: string | null, hours = true) => {
  const who = name ?? 'that person';
  return hours
    ? `Unlink this sign-in from ${who}? Their phone stops getting ${who}’s hours and paid leave, and requests assigned to ${who} can no longer be worked from it.`
    : `Unlink this sign-in from ${who}? Requests assigned to ${who} can no longer be worked from it.`;
};

/**
 * Asked instead before the link of a row taken off is taken off. An account whose row is taken off reads nothing of
 * the company, so no phone stops getting anything; what Unlink does there is let another row name the person, since
 * the server keeps one row to a person, rows taken off included. `name` and `hours` as for `unlinkQuestion`.
 */
export const unlinkOffQuestion = (name: string | null, hours = true) => {
  const who = name ?? 'that person';
  return hours
    ? `Unlink this sign-in from ${who}? It is off the roster, so no phone gets ${who}’s hours and paid leave through it now. Once it is unlinked, another row can be linked to ${who}.`
    : `Unlink this sign-in from ${who}? It is off the roster. Once it is unlinked, another row can be linked to ${who}.`;
};

/**
 * Asked instead before the link of a supervisor's row on the roster is taken off: a supervisor's phone gets
 * everyone's records whatever the link says, which counts only once the row is crew. `name` as for `unlinkQuestion`.
 */
export const unlinkSupervisorQuestion = (name: string | null) =>
  `Unlink this sign-in from ${name ?? 'that person'}? A supervisor’s phone gets everyone’s records either way; the link counts if this row is made crew.`;

/**
 * The question Unlink asks of a row as the page holds it: a row taken off asks `unlinkOffQuestion`, a supervisor's
 * row on the roster `unlinkSupervisorQuestion`, and any other `unlinkQuestion`; at a company that keeps no time
 * (`keepsTime`), neither speaks of hours or paid leave.
 */
export function unlinkQuestionFor(row: Pick<RosterRow, 'active' | 'role'>, name: string | null, company: Company): string {
  const hours = keepsTime(company);
  if (!row.active) return unlinkOffQuestion(name, hours);
  return row.role === 'supervisor' ? unlinkSupervisorQuestion(name) : unlinkQuestion(name, hours);
}

/** The button, and the answers to its question. */
export const SHOW_EARLIER = 'Show earlier hours';

export const EARLIER_ANSWERS = { yes: 'Show earlier hours', no: 'Cancel' } as const;

/** Asked before a sign-in is shown what was recorded for its person before it joined: `from` is the row's `person_from`. */
export const earlierQuestion = (name: string, from: string) =>
  `Show ${name} the hours and paid leave recorded for them before ${fmtDayShort(Date.parse(from))}? Do this only when you are sure this sign-in is ${name}’s.`;

const roleWord = (role: Role) => (role === 'supervisor' ? 'Supervisor' : 'Crew');

/**
 * The server's reason for the part of a change that was not done, when the
 * part before it was saved: its "Nothing was saved" is left out, so the page
 * never says that beside what was.
 */
export function halfWhy(text: string): string {
  return text
    .replace(/^Nothing was saved: (.)/, (_all, first: string) => first.toUpperCase())
    .replace(/\s*Nothing was saved\.\s*/g, ' ')
    .trim();
}

// ---- Who is who ----------------------------------------------------------------------------------------

/** What the page knows of the two rosters. */
export interface Rosters {
  /** The people in the app's roster, as the records hold them, taken off or not. */
  people: readonly Employee[];
  /** People a page names only from the sign-in row of the account that sent their hours. */
  named: readonly Employee[];
  /** The sign-in roster, rows taken off included. */
  rows: readonly RosterRow[];
}

/** The people in the app's roster, as the records hold them: not the ones a page names only for their hours. */
export function appPeople(employees: readonly Employee[], placeholders: ReadonlySet<string>): Employee[] {
  return employees.filter((e) => !placeholders.has(e.id));
}

const NONE: RowMatch = { kind: 'none' };

/** Who in the app a row is for, one person to a row (`matchRows`). */
export function matchOf(rosters: Pick<Rosters, 'people' | 'rows'>, rowId: string): RowMatch {
  return matchRows(rosters.rows, rosters.people).get(rowId) ?? NONE;
}

/**
 * The person a row is linked to (`employee_id`), when the page holds them, someone taken off the app's roster
 * included. The server goes by the link, so where a row has one, the page does too: Put back on brings back this
 * person, a change of role or job title is theirs, and Take off takes them off, whatever the row's name gives it by
 * the page's own matching. Undefined for a row that names nobody, comes from a server without the column, or names
 * a person the page does not hold.
 */
export function linkedPerson(people: readonly Employee[], row: Pick<RosterRow, 'employee_id'>): Employee | undefined {
  return row.employee_id ? people.find((e) => e.id === row.employee_id) : undefined;
}

/** The active sign-in rows nobody in the app is for: they can join, and no phone has them. */
export function notInApp(rows: readonly RosterRow[], people: readonly Employee[]): RosterRow[] {
  const match = matchRows(rows, people);
  return rows.filter((row) => row.active && match.get(row.id)?.kind === 'none');
}

/**
 * Someone taken off the app's roster whom a name fits, as a typed name does:
 * exactly, else the one it fits. Two of them it fits as well as each other
 * (`several`) are never guessed between.
 */
function takenOffFit(people: readonly Employee[], name: PersonName): { person: Employee } | { several: true } | undefined {
  const hit = findOnRoster(people.filter((e) => !e.active), name.firstName, name.lastName);
  if (!hit) return undefined;
  return 'person' in hit ? { person: hit.person } : { several: true };
}

/**
 * The row taken off the sign-in roster that is someone's own: by their exact
 * name, else the one whose name fits them as a phone matches a sign-in. Their
 * account, if one joined on it, is still on it, so bringing them back puts
 * this row back on rather than adding a second.
 */
function ownRowOff(rows: readonly RosterRow[], person: Employee): RosterRow | undefined {
  const off = rows.filter((r) => !r.active);
  const exact = off.filter((r) => sameName(person, r.first_name, r.last_name));
  if (exact.length) return exact.length === 1 ? exact[0] : undefined;
  const loose = off.filter((r) => findOnRoster([person], r.first_name, r.last_name) !== null);
  return loose.length === 1 ? loose[0] : undefined;
}

/** Where a row and its person disagree on the role, what the row says beside it, and the button that makes both the row's. */
export function roleMismatch(row: Pick<RosterRow, 'role'>, person: Employee | undefined): { line: string; label: string } | null {
  if (!person || person.role === row.role) return null;
  return { line: `Sign-in roster: ${roleWord(row.role)}. In the app: ${roleWord(person.role)}.`, label: `Make both ${roleWord(row.role).toLowerCase()}` };
}

/**
 * The start of a shift a person is on the clock for, as far as their phone has
 * sent: their newest shift, when it has no clock-out and began less than the
 * company's rules give a shift before its clock-out counts as missing (16
 * hours). A shift left open longer is a clock-out never sent, not someone at
 * work. A clock-in after the page last read the time counts: a phone's clock
 * can run a little ahead. A company that keeps no time has nobody on the clock.
 */
export function onTheClock(employeeId: string, shifts: readonly Shift[], now: number, company: Company): number | null {
  if (!keepsTime(company)) return null;
  let newest: Shift | undefined;
  for (const s of shifts) if (s.employeeId === employeeId && (!newest || s.clockIn.at > newest.clockIn.at)) newest = s;
  if (!newest || newest.clockOut) return null;
  const since = newest.clockIn.at;
  return now - since < rulesFor(company.state).missingOutAfterMs ? since : null;
}

// ---- Adding ----------------------------------------------------------------------------------------------

/** What adding a name does to the app's roster, worked out before anything is written. */
export type AddPlan =
  /** A new person; under `id` when a page already names someone of this name for their hours. */
  | { kind: 'new'; id?: string }
  /** Someone in the app already: only the sign-in row is written. */
  | { kind: 'in_app'; person: Employee }
  /** Someone taken off the roster has the name: bring them back, or add a new person (under `id`, as for `new`). */
  | { kind: 'ask'; person: Employee; id?: string }
  | { kind: 'refused'; text: string };

/** The answer to `takenOffQuestion`. */
export type Answer = 'back' | 'new';

/** The id a typed name's row is matched under while it is not on the sign-in roster yet. */
const NEW_ROW = '\u0000new row';

const newRow = (name: PersonName): RosterRow => ({
  id: NEW_ROW,
  company_id: '',
  first_name: name.firstName,
  last_name: name.lastName,
  title: null,
  role: 'employee',
  active: true,
  user_id: null,
  claimed_at: null,
  created_at: '',
});

/**
 * What adding this name would do. Without `rowId` it is a name typed in, for
 * a new row: a name the sign-in roster has already is turned down. With it, it
 * is the name of a row already there. The person the row would be for is the
 * one `matchRows` gives it, beside every other row; a page that names someone
 * of this name only for their hours adds them under the id their hours carry.
 */
export function planAdd(rosters: Rosters, name: PersonName, rowId?: string): AddPlan {
  if (rowId === undefined) {
    const there = typedOnRoster(rosters, name);
    if (there) return { kind: 'refused', text: there };
  }
  const match = rowId === undefined ? matchOf({ people: rosters.people, rows: [...rosters.rows, newRow(name)] }, NEW_ROW) : matchOf(rosters, rowId);
  if (match.kind === 'two') return { kind: 'refused', text: twoPeopleWords(match.name) };
  if (match.kind === 'person') {
    // A typed name of someone a row is for already, written another way: a second row would take them from that one.
    const current = rowId === undefined ? matchRows(rosters.rows, rosters.people) : undefined;
    const held = current && rosters.rows.find((r) => {
      const m = r.active ? current.get(r.id) : undefined;
      return m?.kind === 'person' && m.person.id === match.person.id;
    });
    if (held) return { kind: 'refused', text: onRosterAsWords(personName(name), rowName(held)) };
    return { kind: 'in_app', person: match.person };
  }
  const named = rosters.named.find((p) => sameName(p, name.firstName, name.lastName));
  const off = takenOffFit(rosters.people, name);
  if (off && 'several' in off) return { kind: 'refused', text: twoOffWords(personName(name)) };
  if (off) return { kind: 'ask', person: off.person, ...(named ? { id: named.id } : null) };
  return named ? { kind: 'new', id: named.id } : { kind: 'new' };
}

/**
 * Why a typed name cannot be a new row: the sign-in roster has it exactly
 * already. A row nobody in the app is for points to the button that finishes
 * it; one taken off, to putting it back on.
 */
function typedOnRoster(rosters: Pick<Rosters, 'people' | 'rows'>, name: PersonName): string | undefined {
  const same = rosters.rows.filter((r) => sameName(rowPerson(r), name.firstName, name.lastName));
  const on = same.find((r) => r.active);
  if (on) return matchOf(rosters, on.id).kind === 'none' ? notInAppYetWords(rowName(on)) : onRosterWords(rowName(on));
  return same.length ? offRosterWords(rowName(same[0])) : undefined;
}

/** A new person's id, made the way the app makes one. */
export const newPersonId = () => uid('emp_');

/**
 * The id a new person of a name is saved under. It is kept until a save of
 * them is confirmed, so a second press, or a try again after an answer was
 * lost, writes the same person and never a second one of the name.
 */
export interface Ids {
  idFor: (name: PersonName) => string;
  saved: (name: PersonName) => void;
}

const nameKey = (p: PersonName) => `${p.lastName.trim().toLowerCase()}|${p.firstName.trim().toLowerCase()}`;

export function keptIds(make: () => string = newPersonId): Ids {
  const ids = new Map<string, string>();
  return {
    idFor: (name) => {
      const key = nameKey(name);
      const had = ids.get(key);
      if (had) return had;
      const id = make();
      ids.set(key, id);
      return id;
    },
    saved: (name) => {
      ids.delete(nameKey(name));
    },
  };
}

/**
 * One run at a time: a press while the last is still under way does nothing
 * and gives back undefined. The pages' buttons that write people use one, so
 * a double click never writes twice.
 */
export function oneAtATime() {
  let running = false;
  return async <T>(work: () => Promise<T>): Promise<T | undefined> => {
    if (running) return undefined;
    running = true;
    try {
      return await work();
    } finally {
      running = false;
    }
  };
}

export interface Typed extends PersonName {
  title?: string;
  role: Role;
}

export interface Adding extends Typed {
  plan: AddPlan;
  answer?: Answer;
}

/** A person, with this job title or with none: an empty title is no title at all. */
function withTitle(person: Employee, title: string | null | undefined): Employee {
  const { title: _old, ...rest } = person;
  return title ? { ...rest, title } : rest;
}

/** The person to write for an addition, or what stops it. */
function personFor(rosters: Rosters, add: Adding, ids: Ids): { ok: true; person: Employee | null } | { ok: false; text: string } {
  const { plan } = add;
  if (plan.kind === 'refused') return { ok: false, text: plan.text };
  if (plan.kind === 'in_app') return { ok: true, person: null };
  if (plan.kind === 'ask' && !add.answer) {
    return { ok: false, text: `Answer the question about ${personName(plan.person)} first: bring them back, or add a new person.` };
  }
  if (plan.kind === 'ask' && add.answer === 'back') {
    // Brought back with the row's role and title, none included: their id, payroll ID and records stay theirs.
    const back = addedPerson([plan.person], plan.person.firstName, plan.person.lastName, add.role, add.title, plan.person.id);
    return back.ok ? { ok: true, person: withTitle(back.employee, add.title) } : { ok: false, text: back.error };
  }
  const made = addedPerson(rosters.people.filter((e) => e.active), add.firstName, add.lastName, add.role, add.title, plan.id ?? ids.idFor(add));
  return made.ok ? { ok: true, person: made.employee } : { ok: false, text: made.error };
}

/** The writes the Roster page makes. The person goes through `saveRecord` (`useSaver`), with `revOf` and the version the page loaded as `base`. */
export interface PeopleWrites {
  savePerson: (person: Employee, what: string) => Promise<PersonSaved>;
  /** The rows as the server made them: with the key of their link, empty, only when it has that column. */
  addRows: (rows: NewRosterRow[]) => Promise<readonly RosterRow[]>;
  updateRow: (rowId: string, patch: RowPatch) => Promise<unknown>;
  deleteRow: (rowId: string) => Promise<unknown>;
  /** Say which person a row is for (`employee_id`), in a write of its own. Only `linkRows` calls it. */
  linkRow: (rowId: string, personId: string) => Promise<Linked>;
  /** Take a row's link off, only while the row still names the person the page showed (`employeeId`). */
  unlinkRow: (rowId: string, employeeId: string | null | undefined) => Promise<Unlinked>;
  /** Clear the time a row's account reads its person's hours from (`person_from`), only while the row still has the account and the person the page showed. */
  clearFrom: (rowId: string, userId: string | null, employeeId: string | null | undefined) => Promise<unknown>;
}

/**
 * What saving a person came back with (`SaveResult`): `changed` when a newer
 * version stopped it, and the server's row then; `repeat` when the server took
 * it for this account's own earlier change, which saving again cannot get past.
 */
export type PersonSaved = { ok: true } | { ok: false; changed: boolean; words: string; row?: unknown; repeat?: true };

export type RowPatch = Partial<Pick<RosterRow, 'title' | 'role' | 'active'>>;

/** A name whose addition is to be finished, with the answer given for it. */
export interface Answered extends PersonName {
  answer?: Answer;
}

/** What the page says once it is done: `why` is what the server said about the part that is not, `finish` the button that finishes it. */
export interface Told {
  tone: 'ok' | 'warn' | 'bo';
  text: string;
  why?: string;
  finish?: { label: string; adds: Answered[] };
  /**
   * Everything that was typed is written, rows and people, and what is left is a row's link alone, which Link to
   * beside the row finishes: the form that held what was typed has nothing left to add.
   */
  written?: true;
}

/** Why a person was not saved: someone else's newer version, or the server's own reason. */
function notSaved(result: Extract<PersonSaved, { ok: false }>, name: string): Told {
  // A newer version stopped it and the page now holds that one. Without a row, the server shows the person to this account no more: its own words say why.
  if (result.changed && result.row !== undefined) return { tone: 'warn', text: personRefusedWords(name) };
  return { tone: 'bo', text: result.words };
}

const answered = (adds: readonly Adding[]): Answered[] => adds.map((a) => ({ firstName: a.firstName, lastName: a.lastName, ...(a.answer ? { answer: a.answer } : null) }));

/**
 * Said when rows went in and some people did not: who, why, and the button
 * that adds the ones it can (`finishable`). A person the server took as this
 * account's own repeat is left off the button: pressing it would meet the
 * same answer.
 */
function halfAdded(missed: readonly Adding[], why: string | undefined, finishable: readonly Adding[] = missed): Told {
  const text = notInAppWords(missed.map(personName), finishable.length > 0);
  return finishable.length ? { tone: 'warn', text, why, finish: { label: ADD_TO_APP, adds: answered(finishable) } } : { tone: 'warn', text, why };
}

/**
 * Add people: one, or a pasted list. The sign-in rows go first, in one write;
 * then each person in the app, one at a time, the new ones under ids of their
 * own (`ids`) with no payroll ID. Someone the app has already gets only their
 * row. Nothing is written while a name is turned down, a question is
 * unanswered, or the sign-in roster has the name already.
 *
 * Each row's link to its person is a third write, for the person just written
 * and for one the app had already. The list's rows are linked in one pass once
 * its people are saved, through the one gate (`linkRows`): over the rows as
 * they now are and the people really saved, a row is linked only to the person
 * the page's own matching gives it, where a phone joined on it would take its
 * sign-in for them too. Each name's plan was made alone
 * (`planAdd`), so two names of one list can both be for one person; the pass
 * links only the row that is theirs, and also a row that is its person's only
 * once a later name of the list is saved. Any other row is left with no link,
 * and nothing is said of it: Link to is beside it whenever one person fits it.
 * A link that fails undoes nothing and is not said as the addition failing:
 * the person was added, the sign-in was not linked, and Link to is beside
 * their name. Everything typed was written then (`written`).
 */
export async function addPeople(io: PeopleWrites, rosters: Rosters, adding: readonly Adding[], ids: Ids): Promise<Told> {
  const toWrite: { add: Adding; person: Employee }[] = [];
  // Someone brought back whose own row was taken off gets that row back on, not a second one.
  const reuse = new Map<Adding, RosterRow>();
  for (const add of adding) {
    const there = typedOnRoster(rosters, add);
    if (there) return { tone: 'bo', text: there };
    const made = personFor(rosters, add, ids);
    if (!made.ok) return { tone: 'bo', text: made.text };
    if (made.person) toWrite.push({ add, person: made.person });
    const own = add.plan.kind === 'ask' && add.answer === 'back' ? ownRowOff(rosters.rows, add.plan.person) : undefined;
    if (own) reuse.set(add, own);
  }
  const fresh = adding.filter((a) => !reuse.has(a));
  const rowsIn: Adding[] = [];
  let made: readonly RosterRow[] = [];
  try {
    for (const [add, row] of reuse) {
      await io.updateRow(row.id, { active: true, role: add.role, title: add.title ?? null });
      rowsIn.push(add);
    }
    if (fresh.length) made = await io.addRows(fresh.map((a) => ({ firstName: a.firstName, lastName: a.lastName, title: a.title, role: a.role })));
  } catch (e) {
    // Nothing went in, or only rows put back on before the failure: their people are still to write.
    if (!rowsIn.length) return { tone: 'bo', text: messageOf(e) };
    return halfAdded(rowsIn, messageOf(e));
  }
  const missed: Adding[] = [];
  const repeated = new Set<Adding>();
  let why: string | undefined;
  const writes = new Map(toWrite.map((w) => [w.add, w.person]));
  // Whose each of the list's rows is meant to be, and the people really saved.
  const wanted: Wanted[] = [];
  const saved: Employee[] = [];
  for (const add of adding) {
    // Whose row it is: the person written now, or the one the app has already.
    let person = add.plan.kind === 'in_app' ? add.plan.person : undefined;
    const write = writes.get(add);
    if (write) {
      const name = personName(write);
      const result = await io.savePerson(write, name);
      if (!result.ok) {
        missed.push(add);
        if (result.repeat) repeated.add(add);
        why ??= halfWhy(notSaved(result, name).text);
        continue;
      }
      ids.saved(add);
      saved.push(write);
      person = write;
    }
    // The row is their own put back on, or the one new row of their name.
    const row = reuse.get(add) ?? rowNamed(made, add);
    if (person && row) wanted.push({ row, person, added: true });
  }
  // The sign-in roster as it now is (the rows put back on, and the new rows beside the ones there were) and the
  // app's roster with the people really saved: the list's rows are linked in one pass, over the two.
  const madeIds = new Set(made.map((m) => m.id));
  const backOn = new Set([...reuse.values()].map((r) => r.id));
  const rowsNow = [...rosters.rows.filter((r) => !madeIds.has(r.id)).map((r) => (backOn.has(r.id) ? { ...r, active: true } : r)), ...made];
  const links = await linkWanted(io, { rows: rowsNow, people: withPeople(rosters.people, saved) }, wanted);
  const notes = links.flatMap((l) => (l.said ? [l.said] : []));
  if (missed.length) {
    const half = halfAdded(missed, why, missed.filter((m) => !repeated.has(m)));
    return notes.length ? { ...half, why: [half.why, ...notes].filter(Boolean).join(' ') } : half;
  }
  const one = adding.length === 1 ? adding[0] : undefined;
  // One person, added and not linked: the sentence that says so says they were added.
  if (one && links[0]?.added && links[0].said) return { tone: 'warn', text: links[0].said, written: true };
  const ownRow = one ? reuse.get(one) : undefined;
  const who = one ? `${personName(one)} is` : `${adding.length} people are`;
  const inApp = one?.plan.kind === 'in_app' ? ` ${inAppWords(one, one.plan.person)}` : '';
  const text = ownRow ? `${rowName(ownRow)} is back on the roster. ${PEOPLE_SAVED}` : `${who} on the roster.${inApp}${toWrite.length ? ` ${PEOPLE_SAVED}` : ''}`;
  return notes.length ? { tone: 'warn', text: `${text} ${notes.join(' ')}`, written: true } : { tone: 'ok', text };
}

/**
 * What adding a row's person came to. Done: whether a person was written, and the person the row is for now, whose
 * link is left to write. Not done: whether the server took the save as this account's repeat.
 */
type ToApp = { ok: true; told: Told; wrote: boolean; person?: Employee } | { ok: false; told: Told; repeat: boolean };

async function toApp(io: PeopleWrites, rosters: Rosters, row: RosterRow, plan: AddPlan, answer: Answer | undefined, ids: Ids): Promise<ToApp> {
  const add: Adding = { ...rowPerson(row), role: row.role, title: row.title ?? undefined, plan, answer };
  const made = personFor(rosters, add, ids);
  if (!made.ok) return { ok: false, told: { tone: 'bo', text: made.text }, repeat: false };
  if (!made.person) {
    // The app has the row's person already: its link is all there is left to write.
    const person = plan.kind === 'in_app' ? plan.person : undefined;
    const text = person ? inAppAlready(add, person) : `${rowName(row)} is on the app’s roster.`;
    return { ok: true, told: { tone: 'ok', text }, wrote: false, person };
  }
  const result = await io.savePerson(made.person, personName(made.person));
  if (!result.ok) return { ok: false, told: notSaved(result, personName(made.person)), repeat: !!result.repeat };
  ids.saved(add);
  return { ok: true, told: { tone: 'ok', text: `${rowName(row)} is on the app’s roster. ${PEOPLE_SAVED}` }, wrote: true, person: made.person };
}

/**
 * Link one row once its person is in the app, through the gate, over the rosters with the person written now: an
 * addition (`wrote`) says the person was added when the link is not written.
 */
async function linkAdded(io: PeopleWrites, rosters: Pick<Rosters, 'people' | 'rows'>, row: RosterRow, person: Employee, wrote: boolean): Promise<LinkDone> {
  const [link] = await linkWanted(io, { rows: rosters.rows, people: wrote ? withPeople(rosters.people, [person]) : rosters.people }, [{ row, person, added: wrote }]);
  return link;
}

/** Add the person a sign-in row is for to the app's roster: the row is there already, so the person is written, and then the row's link to them. */
export async function addToApp(io: PeopleWrites, rosters: Rosters, row: RosterRow, plan: AddPlan, answer: Answer | undefined, ids: Ids): Promise<Told> {
  const done = await toApp(io, rosters, row, plan, answer, ids);
  if (!done.ok || !done.person) return done.told;
  return addedWithLink(done.told, await linkAdded(io, rosters, row, done.person, done.wrote), row);
}

/**
 * Finish additions left half done: each name's row is on the sign-in roster
 * now, and its person is worked out again from the app's roster as it is,
 * with the answer given before. What is still not done is said again. Once
 * the people are in the app, the rows are linked in one pass, as a list's are:
 * a row only to the person the page's own matching gives it then, where a phone
 * joined on it would take its sign-in for them too.
 */
export async function finishAdding(io: PeopleWrites, rosters: Rosters, adds: readonly Answered[], ids: Ids): Promise<Told> {
  const missed: Adding[] = [];
  const repeated = new Set<Adding>();
  let why: string | undefined;
  const gone: string[] = [];
  // Each name's row once its person is in the app, and where its link is among the links wanted.
  const went: { row: RosterRow; told: Told; wrote: boolean; at?: number }[] = [];
  const wanted: Wanted[] = [];
  for (const name of adds) {
    const row = rosters.rows.find((r) => r.active && sameName(rowPerson(r), name.firstName, name.lastName));
    if (!row) {
      gone.push(personName(name));
      continue;
    }
    const plan = planAdd(rosters, rowPerson(row), row.id);
    const done = await toApp(io, rosters, row, plan, name.answer, ids);
    if (done.ok) {
      const at = done.person ? wanted.push({ row, person: done.person, added: done.wrote }) - 1 : undefined;
      went.push({ row, told: done.told, wrote: done.wrote, at });
    } else {
      const left: Adding = { ...rowPerson(row), role: row.role, plan, answer: name.answer };
      missed.push(left);
      if (done.repeat) repeated.add(left);
      why ??= halfWhy(done.told.text);
    }
  }
  // The people written now are in the app: the rows are linked in one pass, over the rosters with them.
  const people = withPeople(rosters.people, wanted.filter((w) => w.added).map((w) => w.person));
  const links = await linkWanted(io, { rows: rosters.rows, people }, wanted);
  const saved: string[] = [];
  const inApp: string[] = [];
  // What was not linked, each in its own sentence.
  const notes: string[] = [];
  for (const { row, told, wrote, at } of went) {
    const link = at === undefined ? undefined : links[at];
    // Saved and not linked: the sentence that says so says they were added.
    if (link?.added && link.said) notes.push(link.said);
    else if (wrote) {
      saved.push(rowName(row));
      if (link?.said) notes.push(link.said);
    } else {
      const said = withLink(told, link, row);
      (said.tone === 'ok' ? inApp : notes).push(said.text);
    }
  }
  if (missed.length) {
    const half = halfAdded(missed, why, missed.filter((m) => !repeated.has(m)));
    return notes.length ? { ...half, why: [half.why, ...notes].filter(Boolean).join(' ') } : half;
  }
  const parts = [
    ...(gone.length ? [notOnRosterNowWords(gone)] : []),
    ...(saved.length ? [`${saved.length === 1 ? `${saved[0]} is` : `${listed(saved)} are`} on the app’s roster. ${PEOPLE_SAVED}`] : []),
    ...inApp,
    ...notes,
  ];
  return { tone: gone.length || notes.length ? 'warn' : 'ok', text: parts.join(' ') };
}

/**
 * Someone let in on a new row of the sign-in roster, from their request: the
 * server wrote the row, and the person in the app is written after it, as for
 * any addition. Someone taken off with the name, or two people of it, is left
 * for the page's question, under On the sign-in roster, not in the app.
 */
export async function letInOnNewRow(io: PeopleWrites, rosters: Rosters | null, row: RosterRow, ids: Ids): Promise<Told> {
  const name = rowName(row);
  const letIn = `${name} is let in.`;
  const there = 'use Add to the app’s roster under On the sign-in roster, not in the app.';
  if (!rosters) return { tone: 'warn', text: `${letIn} ${notInAppWords([name])}`, why: `The app’s roster is not loaded: load new records, then ${there}` };
  const plan = planAdd(rosters, rowPerson(row), row.id);
  if (plan.kind === 'in_app') {
    // The app has them already, and their account is on the row now: its link is all there is to write.
    return withLink({ tone: 'ok', text: `${letIn} ${inAppWords(rowPerson(row), plan.person)}` }, await linkAdded(io, rosters, row, plan.person, false), row);
  }
  if (plan.kind === 'refused') return { tone: 'warn', text: `${letIn} ${notInAppWords([name])}`, why: plan.text };
  if (plan.kind === 'ask') {
    return { tone: 'warn', text: `${letIn} ${notInAppWords([name])}`, why: `${personName(plan.person)}, who was taken off the roster, has this name, so the page asks first: ${there}` };
  }
  const done = await toApp(io, rosters, row, plan, undefined, ids);
  if (done.ok) {
    const link = done.person ? await linkAdded(io, rosters, row, done.person, done.wrote) : undefined;
    return addedWithLink({ tone: 'ok', text: `${name} is let in, and on the app’s roster. ${PEOPLE_SAVED}` }, link, row, `${letIn} `);
  }
  const left: Adding = { ...rowPerson(row), role: row.role, plan };
  return { ...halfAdded([left], halfWhy(done.told.text), done.repeat ? [] : [left]), text: `${letIn} ${notInAppWords([name], !done.repeat)}` };
}

// ---- Changing a row --------------------------------------------------------------------------------------

const same = (a: object, b: object) => stableJson(a) === stableJson(b);

/** Write the sign-in row alone, and say `text` when it is written. */
async function rowAlone(io: PeopleWrites, row: RosterRow, patch: RowPatch, text: string): Promise<Told> {
  try {
    await io.updateRow(row.id, patch);
  } catch (e) {
    return { tone: 'bo', text: messageOf(e) };
  }
  return { tone: 'warn', text };
}

/**
 * Change a row's role, job title, or put it back on the sign-in roster. The
 * person first, from the version the page loaded, then the row. A row put back
 * brings back the person taken off whom it fits, with the row's role and title.
 * A row linked to a person the page holds (`linkedPerson`) is theirs whatever
 * its name: put back, it brings back that person, and a change of role or job
 * title is theirs. `done` is what to say when it is done.
 *
 * With `rosters` null, the app's roster is not loaded, and only making a
 * supervisor crew goes ahead, on the sign-in roster alone: it takes away what
 * the sign-in can see, which must not wait. A row two people in the app are
 * called by is the same: crew on the sign-in roster, nothing else changed.
 *
 * A row that names nobody yet is linked to its one person after the two are
 * written, through the one gate (`linkRows`), as an addition's is: the change
 * stays made whatever comes of the link, and what was not linked is said after it.
 */
export async function changeRow(io: PeopleWrites, rosters: Rosters | null, row: RosterRow, patch: RowPatch, done: string): Promise<Told> {
  const name = rowName(row);
  const makingCrew = patch.role === 'employee' && patch.title === undefined && patch.active === undefined;
  if (!rosters) return makingCrew ? rowAlone(io, row, patch, `${done} ${notLoadedCrewWords(name)}`) : PEOPLE_NOT_LOADED;

  let next: Employee | undefined;
  // The person the row is for once the change is made: the one it is linked to, the one the page's matching gives it, or the one a row put back on brings back.
  let whose: Employee | undefined;
  // A row linked to a person the page holds is theirs, whatever its name: the server goes by the link.
  const linked = linkedPerson(rosters.people, row);
  /** Someone taken off, brought back with the row's role and title, none included: their id, payroll ID and records stay theirs. */
  const bringBack = (off: Employee): Employee | undefined => {
    const role = patch.role ?? row.role;
    const title = patch.title !== undefined ? patch.title : row.title;
    const back = addedPerson([off], off.firstName, off.lastName, role, title ?? undefined, off.id);
    return back.ok ? withTitle(back.employee, title) : undefined;
  };
  if (patch.active === true && linked) {
    // Put back on brings back the person the row is linked to, whoever else its name fits.
    next = linked.active ? undefined : bringBack(linked);
    whose = next ?? linked;
  } else if (patch.active === true) {
    const match = matchOf({ people: rosters.people, rows: rosters.rows.map((r) => (r.id === row.id ? { ...r, active: true } : r)) }, row.id);
    if (match.kind === 'two') return { tone: 'bo', text: twoPeopleWords(match.name) };
    if (match.kind === 'person') whose = match.person;
    const fit = match.kind === 'none' ? takenOffFit(rosters.people, rowPerson(row)) : undefined;
    if (fit && 'several' in fit) return { tone: 'bo', text: twoOffWords(name) };
    if (fit) {
      next = bringBack(fit.person);
      whose = next;
    }
  } else {
    // A change of role or job title is the linked person's; for a row with no such link, the one the page's matching gives it.
    const match = linked ? undefined : matchOf(rosters, row.id);
    if (match?.kind === 'two') return makingCrew ? rowAlone(io, row, patch, `${done} ${twoNotChangedWords(match.name)}`) : { tone: 'bo', text: twoPeopleWords(match.name) };
    const person = linked ?? (match?.kind === 'person' ? match.person : undefined);
    if (person) {
      whose = person;
      let changed = person;
      if (patch.role) changed = { ...changed, role: patch.role };
      if (patch.title !== undefined) changed = withTitle(changed, patch.title);
      if (!same(changed, person)) next = changed;
    }
  }

  if (next) {
    const result = await io.savePerson(next, personName(next));
    if (!result.ok) return notSaved(result, personName(next));
  }
  try {
    await io.updateRow(row.id, patch);
  } catch (e) {
    if (!next) return { tone: 'bo', text: messageOf(e) };
    const half = patch.active === true ? rowNotBackWords(name) : rowNotChangedWords(name, patch.role ? 'role' : 'title');
    return { tone: 'warn', text: half, why: messageOf(e) };
  }
  const told: Told = { tone: 'ok', text: next ? `${done} ${PEOPLE_SAVED}` : done };
  if (!whose) return told;
  // The two rosters as the change left them: the row as it is now written, and the person saved.
  const rows = rosters.rows.map((r) => (r.id === row.id ? { ...r, ...patch } : r));
  const [link] = await linkWanted(io, { rows, people: next ? withPeople(rosters.people, [next]) : rosters.people }, [{ row, person: whose }]);
  return withLink(told, link, row);
}

/**
 * Take someone off the roster: the person off the app's roster first (never
 * deleted: their records stay theirs), then the row, removed, or switched off
 * when an account joined on it. A person another active row is for too stays
 * on the app's roster. A row linked to a person the page holds
 * (`linkedPerson`) takes off that person, whatever its name, and nobody when
 * they are off the app's roster already.
 *
 * With `rosters` null, the app's roster is not loaded: the row goes on its own,
 * since what a sign-in can see must not wait, and the page says the person is
 * still in the app. A row two people in the app are called by goes on its own
 * as well.
 */
export async function takeOff(io: PeopleWrites, rosters: Rosters | null, row: RosterRow, done: string): Promise<Told> {
  const name = rowName(row);
  const linked = rosters ? linkedPerson(rosters.people, row) : undefined;
  const match = rosters && !linked ? matchOf(rosters, row.id) : NONE;
  // The linked person stays when another active row is theirs too by the page's own matching, as for two rows written alike.
  const alsoTheirs = !!linked && !!rosters && otherRowFor(rosters, row, linked);
  const person = linked ? (linked.active && !alsoTheirs ? linked : undefined) : match.kind === 'person' && !match.shared ? match.person : undefined;
  if (person) {
    const result = await io.savePerson({ ...person, active: false }, personName(person));
    if (!result.ok) return notSaved(result, personName(person));
  }
  try {
    if (row.user_id) await io.updateRow(row.id, { active: false });
    else await io.deleteRow(row.id);
  } catch (e) {
    if (!person) return { tone: 'bo', text: messageOf(e) };
    return { tone: 'warn', text: rowStillOnWords(name), why: messageOf(e) };
  }
  if (!rosters) return { tone: 'warn', text: `${done} ${notLoadedOffWords(name)}` };
  if (alsoTheirs) return { tone: 'ok', text: `${done} ${sharedRowWords(name)}` };
  if (match.kind === 'two') return { tone: 'warn', text: `${done} ${twoNotChangedWords(match.name)}` };
  if (match.kind === 'person' && match.shared) return { tone: 'ok', text: `${done} ${sharedRowWords(name)}` };
  return { tone: 'ok', text: person ? `${done} ${PEOPLE_SAVED}` : done };
}

/** Whether an active row other than `row` is this person's by the page's own matching (`matchRows`). */
function otherRowFor(rosters: Pick<Rosters, 'people' | 'rows'>, row: Pick<RosterRow, 'id'>, person: Employee): boolean {
  const matches = matchRows(rosters.rows, rosters.people);
  return rosters.rows.some((r) => {
    const m = r.id !== row.id && r.active ? matches.get(r.id) : undefined;
    return m?.kind === 'person' && m.person.id === person.id;
  });
}

/** Take someone off the app's roster alone: a person no active row is for. Never deleted: their records stay theirs. */
export async function takeOffApp(io: PeopleWrites, person: Employee): Promise<Told> {
  const name = personName(person);
  const result = await io.savePerson({ ...person, active: false }, name);
  if (!result.ok) return notSaved(result, name);
  return { tone: 'ok', text: `${name} is off the app’s roster. ${PEOPLE_SAVED}` };
}

/** Make the person's role the sign-in row's: the row already says it, so only the person is written. */
export async function makeBoth(io: PeopleWrites, person: Employee, role: Role): Promise<Told> {
  const name = personName(person);
  const result = await io.savePerson({ ...person, role }, name);
  if (!result.ok) return notSaved(result, name);
  return { tone: 'ok', text: `${name} is ${role === 'supervisor' ? 'a supervisor' : 'crew'} in the app now. ${PEOPLE_SAVED}` };
}

// ---- The link from a row to its person -------------------------------------------------------------------

/** Whether a row of the company other than `but` names the person already: the server keeps one row to a person, a row taken off included. */
const linkedTo = (rows: readonly RosterRow[], personId: string, but: string) => rows.some((r) => r.id !== but && r.employee_id === personId);

/** The people with these written: each in place of the one of their id, or added. */
function withPeople(people: readonly Employee[], written: readonly Employee[]): Employee[] {
  const byId = new Map(written.map((p) => [p.id, p]));
  return [...people.filter((e) => !byId.has(e.id)), ...byId.values()];
}

/** The one row of a name among rows just written: two written alike are never told apart by a guess. */
function rowNamed(rows: readonly RosterRow[], name: PersonName): RosterRow | undefined {
  const alike = rows.filter((r) => sameName(rowPerson(r), name.firstName, name.lastName));
  return alike.length === 1 ? alike[0] : undefined;
}

/** A row, and the person a change wants it linked to. `added`: the change added them, so what it says of a link not written says they were added. */
interface Wanted {
  row: RosterRow;
  person: Employee;
  added?: boolean;
}

/**
 * What came of one link the gate was asked for: written; passed over, with nothing written and nothing to say (the
 * page's matching does not give the row that person, the row names someone already, or the server has no such
 * column); one of the server's two refusals; the write's own guard writing nothing because the row was linked since
 * the page loaded it (`linked_since`); or a write that failed, with the page's words for why.
 */
type LinkOutcome = 'linked' | 'passed' | 'taken' | 'no_person' | 'linked_since' | { failed: string };

/**
 * Whether a phone joined on the row would take its sign-in for this person: the phone's own rule (`signInPerson`),
 * over everyone in the app, people taken off included, finds that person by the row's name. A link gives the row's
 * account its person's records, so it is written only where the phone opens that same person's account.
 */
function phoneTakes(people: readonly Employee[], row: Pick<RosterRow, 'role' | 'first_name' | 'last_name'>, person: Employee): boolean {
  const own = signInPerson(people, { role: row.role, name: rowPerson(row) });
  return own.ok && own.person.id === person.id;
}

/**
 * The one gate every link from a sign-in row to its person is written through, in a write of its own after the
 * person and the row are saved: what was saved before it stays saved whatever comes of it. The page's own matcher
 * (`matchRows`, which leaves people taken off the app's roster out) runs once, over the sign-in rows and the people
 * as they are when the links are written (`now`), and a row is linked to a person only when it gives that row
 * exactly that person, no other active row is written exactly like the row, and the phone's own rule
 * (`signInPerson`, over everyone, people taken off included) takes a sign-in on the row for that same person
 * (`phoneTakes`). The matcher marks each of two rows written alike `shared`, and the page cannot tell which of them,
 * or which account on them, is the person's; and where someone taken off has the row's name too, the phone takes the
 * sign-in for them, or cannot tell. Otherwise nothing is written, and the row is left for Link to. Link to goes
 * through here like every other link, so of two rows written alike neither is linked until one of them is taken off.
 *
 * Nothing is written over a link, nothing on a row a server without the column sent (it has no `employee_id` key),
 * and a row is tried once in a pass. Whether another row of the company names the person already is the server's
 * to say (`taken`), and the page says so in its own words. That server's refusal of a column it does not have is
 * passed over, and is not said.
 */
async function linkRows(io: PeopleWrites, now: Pick<Rosters, 'people' | 'rows'>, wanted: readonly Wanted[]): Promise<LinkOutcome[]> {
  if (wanted.length === 0) return [];
  const matches = matchRows(now.rows, now.people);
  const tried = new Set<string>();
  const out: LinkOutcome[] = [];
  for (const { row, person } of wanted) {
    const match = matches.get(row.id);
    const gives = match?.kind === 'person' && match.person.id === person.id && !match.shared && phoneTakes(now.people, row, person);
    if (!gives || row.employee_id !== null || tried.has(row.id)) {
      out.push('passed');
      continue;
    }
    tried.add(row.id);
    try {
      const answer = await io.linkRow(row.id, person.id);
      out.push(answer === 'no_column' ? 'passed' : answer);
    } catch (e) {
      out.push({ failed: messageOf(e) });
    }
  }
  return out;
}

/** What came of a row's link, as a change says it. */
interface LinkDone {
  wrote: boolean;
  /** What the page says of a link that was not written, when there is something to say. */
  said?: string;
  /** `said` is the sentence that says the person was added: it stands in place of the words that would. */
  added?: boolean;
}

/** Link rows after a change of their people, through the gate, and word what came of each for the change to say. */
async function linkWanted(io: PeopleWrites, now: Pick<Rosters, 'people' | 'rows'>, wanted: readonly Wanted[]): Promise<LinkDone[]> {
  const outcomes = await linkRows(io, now, wanted);
  return outcomes.map((outcome, i): LinkDone => {
    const name = personName(wanted[i].person);
    if (outcome === 'linked') return { wrote: true };
    if (outcome === 'passed') return { wrote: false };
    if (outcome === 'taken') return { wrote: false, said: linkedElsewhereWords(name) };
    if (outcome === 'no_person') return { wrote: false, said: personGoneWords(name) };
    // Linked since by someone else: not a failure, and not one Link to finishes, so it never says the person was added and the link was not.
    if (outcome === 'linked_since') return { wrote: false, said: LINKED_SINCE };
    // A failed write, in the page's words for one, without their last full stop.
    const why = outcome.failed.replace(/[.\s]+$/, '');
    const added = !!wanted[i].added;
    return { wrote: false, said: added ? notLinkedWords(name, why) : notLinkedAfter(name, why), added };
  });
}

/**
 * What a change says once its row's link is known: as it was; with what was not linked after it, as not finished;
 * or, for a link written on a row an account holds, with the words that phones get it, since that account's phone does.
 */
function withLink(told: Told, link: LinkDone | undefined, row: Pick<RosterRow, 'user_id'>): Told {
  if (!link) return told;
  if (link.said) return { ...told, tone: 'warn', text: `${told.text} ${link.said}` };
  return link.wrote && row.user_id && !told.text.endsWith(PEOPLE_SAVED) ? { ...told, text: `${told.text} ${PEOPLE_SAVED}` } : told;
}

/** The same for one person added: left unlinked, the sentence that says so says they were added, with `lead` before it. */
function addedWithLink(told: Told, link: LinkDone | undefined, row: Pick<RosterRow, 'user_id'>, lead = ''): Told {
  return link?.added && link.said ? { tone: 'warn', text: `${lead}${link.said}` } : withLink(told, link, row);
}

/**
 * The person Link to would name beside a row by the page's own matching, before the phone's own rule is asked, or
 * null: a row that names nobody yet (`employee_id` null), which the matching (`match`, from `matchRows`) gives one
 * person and does not mark `shared`, when no other row of the company names that person.
 */
function offerable(rows: readonly RosterRow[], row: RosterRow, match: RowMatch | undefined): Employee | null {
  if (!row.active || row.employee_id !== null) return null;
  if (match?.kind !== 'person' || match.shared) return null;
  return linkedTo(rows, match.person.id, row.id) ? null : match.person;
}

/**
 * The person Link to is offered for beside a row, or null. It is offered on every row that names nobody yet, with or
 * without an account (the link is about the row, and a row linked before anyone joins is ready for the person who
 * does), when exactly one person fits it by the page's own matching (`match`, from `matchRows`), no other row of the
 * company names that person, and a phone joined on the row would take its sign-in for that same person (`phoneTakes`,
 * the phone's own rule over `people`, everyone in the app, people taken off included). It is offered only where the
 * one gate would write the link: of two rows written alike (`shared`) neither offers it, since the page cannot tell
 * which is the person's, until one of them is taken off. A row taken off, and a row from a server without the column,
 * offer nothing.
 */
export function linkOffer(rows: readonly RosterRow[], row: RosterRow, match: RowMatch | undefined, people: readonly Employee[]): Employee | null {
  const person = offerable(rows, row, match);
  return person && phoneTakes(people, row, person) ? person : null;
}

/**
 * Whether a row says why it cannot be linked because of someone taken off the app's roster (`TAKEN_OFF_SAME_NAME`),
 * where Link to would be: Link to would be offered on it (`offerable`), but a phone joined on it would not take its
 * sign-in for that person (`phoneTakes`, over `people`, everyone in the app): it takes it for someone taken off who
 * has the row's name, or cannot tell. A row Link to would not be offered on anyway says nothing of it.
 */
export function takenOffSameName(rows: readonly RosterRow[], row: RosterRow, match: RowMatch | undefined, people: readonly Employee[]): boolean {
  const person = offerable(rows, row, match);
  return !!person && !phoneTakes(people, row, person);
}

/**
 * Whether a row says why it cannot be linked (`WRITTEN_ALIKE`), where Link to would be: an active row that names
 * nobody yet, which the page's own matching (`match`, from `matchRows`) gives one person but marks `shared`, since
 * another active row is written exactly like it. The gate links neither of two such rows, so each says which to take
 * off. A row nobody fits or two people do, a linked row, a row taken off and a row from a server without the column
 * say nothing.
 */
export function writtenAlike(row: RosterRow, match: RowMatch | undefined): boolean {
  return row.active && row.employee_id === null && match?.kind === 'person' && match.shared;
}

/**
 * The person a row says it cannot be linked to because a row taken off is linked to them (`linkHeldOffWords`, where
 * Link to would be), or null. The server keeps one row to a person, rows taken off included, so that row has to be
 * unlinked first, and the person's active row says how. It is an active row that names nobody yet, which the page's
 * own matching (`match`, from `matchRows`) gives one person and does not mark `shared`, when the row that names that
 * person is taken off. A row nobody fits or two people do, one of two rows written alike (which says `WRITTEN_ALIKE`),
 * a linked row, a row whose person an active row names, a row taken off and a row from a server without the column
 * say nothing.
 */
export function linkHeldOff(rows: readonly RosterRow[], row: RosterRow, match: RowMatch | undefined): Employee | null {
  if (!row.active || row.employee_id !== null) return null;
  if (match?.kind !== 'person' || match.shared) return null;
  const holders = rows.filter((r) => r.id !== row.id && r.employee_id === match.person.id);
  return holders.length > 0 && holders.every((r) => !r.active) ? match.person : null;
}

/**
 * Link to, pressed: the row's link alone is written, through the gate, over the rosters as the page holds them. On a
 * row an account holds, phones get it; on one nobody has joined on, it counts once someone does. Null when nothing
 * was written and there is nothing to say: the server has no such column, the page's own matching does not give the
 * row this person, another active row is written exactly like it, or a phone joined on it would not take its sign-in
 * for them; the page draws the row again as it now is. A row another supervisor linked after the page loaded it is
 * not written over, and says so (`LINKED_SINCE`), not as a change that failed.
 */
export async function linkTo(io: PeopleWrites, rosters: Pick<Rosters, 'people' | 'rows'>, row: RosterRow, person: Employee): Promise<Told | null> {
  const [outcome] = await linkRows(io, rosters, [{ row, person }]);
  const name = personName(person);
  if (outcome === 'linked') return { tone: 'ok', text: row.user_id ? PEOPLE_SAVED : LINKED_UNJOINED };
  if (outcome === 'taken') return { tone: 'bo', text: linkedElsewhereWords(name) };
  if (outcome === 'no_person') return { tone: 'bo', text: personGoneWords(name) };
  if (outcome === 'linked_since') return { tone: 'warn', text: LINKED_SINCE };
  return typeof outcome === 'object' ? { tone: 'bo', text: outcome.failed } : null;
}

/**
 * Link rows just put on the sign-in roster for people the app has already (`made`, the rows as the server made
 * them), each to its own person: the page made each row from its person. They go through the gate in one pass, so a
 * row is linked only when the page's own matching gives it that person and a phone joined on it would take its
 * sign-in for them: two people of one name, two rows written alike, and a row someone taken off has the name of too,
 * are left unlinked. Null when there is nothing to say: every link was written or passed over.
 */
export async function linkNewRows(io: PeopleWrites, rosters: Pick<Rosters, 'people' | 'rows'>, made: readonly RosterRow[], people: readonly Employee[]): Promise<Told | null> {
  const madeIds = new Set(made.map((m) => m.id));
  const rows = [...rosters.rows.filter((r) => !madeIds.has(r.id)), ...made];
  const wanted = people.flatMap((person): Wanted[] => {
    const row = rowNamed(made, person);
    return row ? [{ row, person, added: true }] : [];
  });
  const notes = (await linkWanted(io, { rows, people: rosters.people }, wanted)).flatMap((l) => (l.said ? [l.said] : []));
  return notes.length ? { tone: 'warn', text: notes.join(' ') } : null;
}

/**
 * Whom a row is linked to, as its changes say it, or null when it names nobody (or comes from a server without the
 * column). `name` is the person as the page holds them, someone taken off the app's roster included; null when the
 * page does not hold them, or holds no records (`people` null).
 */
export function rowLink(people: readonly Employee[] | null, row: RosterRow): { name: string | null } | null {
  if (!row.employee_id) return null;
  const person = people?.find((e) => e.id === row.employee_id);
  return { name: person ? personName(person) : null };
}

/**
 * Unlink, once asked: the row's link is taken off, only while the row still names the person the page showed. An
 * account's phone gets that when one holds the row and the row is on the roster; a row nobody has joined on has no
 * phone to tell, and an account whose row is taken off reads nothing of the company. A page that is behind changes
 * nothing and says to load the page again. Null when the server has no such column.
 */
export async function unlink(io: PeopleWrites, row: Pick<RosterRow, 'id' | 'user_id' | 'employee_id' | 'active'>): Promise<Told | null> {
  let answer: Unlinked;
  try {
    answer = await io.unlinkRow(row.id, row.employee_id);
  } catch (e) {
    return { tone: 'bo', text: messageOf(e) };
  }
  if (answer === 'no_column') return null;
  return { tone: 'ok', text: row.active && row.user_id ? PEOPLE_SAVED : UNLINKED_UNJOINED };
}

/**
 * Whose earlier hours a row can be shown, and from when its account reads them now, or null. Show earlier hours
 * is offered on a crew row an account holds that is linked to its person and reads their time and leave only
 * from a time on (`person_from`, set when the account joined). A supervisor's row reads everything already. The
 * question names whose hours the write opens, so it is offered only when the page holds the person the row is
 * linked to: not with the records not loaded (`people` null), nor for a person the page does not have. A company
 * that keeps no time (`keepsTime`) has no hours or paid leave to show, and is offered nothing.
 */
export function earlierHours(people: readonly Employee[] | null, row: RosterRow, company: Company): { name: string; from: string } | null {
  if (!keepsTime(company)) return null;
  if (!row.active || !row.user_id || row.role !== 'employee' || !row.employee_id || !row.person_from) return null;
  const person = people?.find((e) => e.id === row.employee_id);
  return person ? { name: personName(person), from: row.person_from } : null;
}

/**
 * Show earlier hours, once asked: the row's `person_from` is cleared, so its account reads all that was recorded
 * for its person. The write is for the account and the person the row had when the page asked (`row`, as the
 * page holds it): a row another account has joined on since is not written, and the page says it has changed.
 */
export async function showEarlier(io: PeopleWrites, row: Pick<RosterRow, 'id' | 'user_id' | 'employee_id'>): Promise<Told> {
  try {
    await io.clearFrom(row.id, row.user_id, row.employee_id);
  } catch (e) {
    return { tone: 'bo', text: messageOf(e) };
  }
  return { tone: 'ok', text: PEOPLE_SAVED };
}

// ---- After accepting an invitation to supervise ----------------------------------------------------------

/** Said when the app's roster is not loaded once the company opens on an invitation just accepted. */
export const ACCEPTED_NOT_LOADED =
  'You are a supervisor on the sign-in roster now. The app’s roster could not be loaded, so it was not changed. Once the records load, find your name on the Roster page: if the app still has you as crew, use Make both supervisor beside it.';

/** Said when writing the person in the app as a supervisor was refused: `why` says why. */
export const ACCEPTED_NOT_WRITTEN =
  'You are a supervisor on the sign-in roster now, but the app’s roster still has you as crew: it could not be changed. Use Make both supervisor beside your name on the Roster page.';

/** Said when two people in the app have the name of the row accepted onto. */
export const acceptedTwoWords = (name: string) =>
  `You are a supervisor on the sign-in roster now. Two people in the app are called ${name}, so the app’s roster was not changed. On the Roster page, take the one who is not you off the app’s roster, then use Make both supervisor beside your name.`;

/** Said when nobody in the app is for the row accepted onto: the page's own button adds them, with the row's role. */
export const acceptedNotInAppWords = (listed: string) =>
  `You are a supervisor on the sign-in roster now, but nobody in the app’s roster is for your row yet. On the Roster page, use ${ADD_TO_APP} beside ${listed}, under On the sign-in roster, not in the app.`;

/** What accepting an invitation to supervise leaves to do on the app's roster, once the company it was for opens. */
export type AfterAccepting =
  /** Nothing: the app's roster has the person as a supervisor already, or their own row is not a supervisor's. */
  | { kind: 'none' }
  /** Write the person in the app as a supervisor, as Make both supervisor does beside their row. */
  | { kind: 'write'; person: Employee; row: RosterRow }
  /** Nothing can be written from here now: what the page says instead. */
  | { kind: 'say'; told: Told };

/**
 * Accepting an invitation writes the sign-in row alone, on the server: the row is a supervisor's and the account
 * (`me`) is on it, while the person in the app's roster still says crew, and the app goes by that (a phone gives
 * supervisor's powers only to a person whose record says supervisor). What is left to write is what Make both
 * supervisor would write beside the row: the person, as a supervisor, when the row is the account's own active
 * row, a supervisor's, and the one person in the app it is for says otherwise (`matchOf`, `roleMismatch`). It goes
 * by the rows and people as they are once the company opens, whatever sign-in the row had before. With the app's
 * roster not loaded (`rosters` null), or no one person for the row, nothing is written and the words say what to do.
 */
export function afterAccepting(rosters: Rosters | null, me: string): AfterAccepting {
  if (!rosters) return { kind: 'say', told: { tone: 'warn', text: ACCEPTED_NOT_LOADED } };
  const row = rosters.rows.find((r) => r.active && r.user_id === me);
  if (!row || row.role !== 'supervisor') return { kind: 'none' };
  const match = matchOf(rosters, row.id);
  if (match.kind === 'person') return roleMismatch(row, match.person) ? { kind: 'write', person: match.person, row } : { kind: 'none' };
  if (match.kind === 'two') return { kind: 'say', told: { tone: 'warn', text: acceptedTwoWords(match.name) } };
  return { kind: 'say', told: { tone: 'warn', text: acceptedNotInAppWords(listedName(row)) } };
}

/**
 * Write what accepting leaves to do (`afterAccepting`) through Make both supervisor's own write (`makeBoth`, with
 * the page's writes: `saveRecord`, from the version the page loaded), and say how it went: null when there was
 * nothing to do. A write refused says so, with the server's reason, and points to Make both supervisor.
 */
export async function finishAccepting(io: PeopleWrites, rosters: Rosters | null, me: string): Promise<Told | null> {
  const next = afterAccepting(rosters, me);
  if (next.kind === 'none') return null;
  if (next.kind === 'say') return next.told;
  const told = await makeBoth(io, next.person, next.row.role);
  return told.tone === 'ok' ? told : { tone: told.tone, text: ACCEPTED_NOT_WRITTEN, why: told.text };
}

// ---- Payroll IDs -----------------------------------------------------------------------------------------

/** Save a person's payroll ID, checked by the app's own rule against everyone in the app. Empty takes it off. */
export async function savePayrollId(io: PeopleWrites, people: readonly Employee[], person: Employee, typed: string): Promise<Told> {
  const id = typed.trim();
  const problem = payrollIdProblem(people, person.id, id);
  if (problem) return { tone: 'bo', text: problem };
  const { payrollId: _old, ...rest } = person;
  const next: Employee = id ? { ...rest, payrollId: id } : rest;
  const name = personName(person);
  const result = await io.savePerson(next, name);
  if (!result.ok) return notSaved(result, name);
  return { tone: 'ok', text: id ? `Payroll ID ${id} is saved for ${name}. ${PAYROLL_REACH}` : `${name} has no payroll ID now. ${PAYROLL_REACH}` };
}
