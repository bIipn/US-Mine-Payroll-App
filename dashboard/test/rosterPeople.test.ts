import { describe, expect, it, vi } from 'vitest';

import { signInPerson } from '@app/domain/access';
import type { Company } from '@app/domain/company';
import type { Employee, Shift } from '@app/domain/types';

import {
  ACCEPTED_NOT_LOADED,
  ACCEPTED_NOT_WRITTEN,
  acceptedNotInAppWords,
  acceptedTwoWords,
  ADD_TO_APP,
  addPeople,
  afterAccepting,
  addToApp,
  appPeople,
  CLOCK_ANSWERS,
  clockQuestion,
  finishAccepting,
  finishAdding,
  halfWhy,
  inAppAlready,
  keptIds,
  onRosterAsWords,
  letInOnNewRow,
  makeBoth,
  newPersonId,
  notInApp,
  notInAppWords,
  notInAppYetWords,
  notLoadedCrewWords,
  notLoadedOffWords,
  notOnRosterNowWords,
  offRosterWords,
  oneAtATime,
  onRosterWords,
  onTheClock,
  PEOPLE_NOT_LOADED,
  PEOPLE_SAVED,
  personRefusedWords,
  planAdd,
  roleMismatch,
  ROSTER_LEDE,
  rowPerson,
  ROSTER_LEDE_SAFETY_ONLY,
  rowNotChangedWords,
  rowStillOnWords,
  savePayrollId,
  changeRow,
  sharedRowWords,
  takeOff,
  takeOffApp,
  takenOffQuestion,
  twoNotChangedWords,
  twoOffWords,
  twoPeopleWords,
  EARLIER_ANSWERS,
  earlierHours,
  earlierQuestion,
  LINKED_SINCE,
  LINKED_UNJOINED,
  linkedElsewhereWords,
  linkedLine,
  linkHeldOff,
  linkHeldOffWords,
  linkLabel,
  linkNewRows,
  linkOffer,
  linkTo,
  notLinkedWords,
  personGoneWords,
  rowLink,
  SHOW_EARLIER,
  showEarlier,
  TAKEN_OFF_SAME_NAME,
  takenOffSameName,
  unlink,
  UNLINK,
  UNLINK_ANSWERS,
  UNLINKED_UNJOINED,
  unlinkOffQuestion,
  unlinkQuestion,
  unlinkQuestionFor,
  unlinkSupervisorQuestion,
  WRITTEN_ALIKE,
  writtenAlike,
  type Ids,
  type PeopleWrites,
  type PersonSaved,
  type Rosters,
} from '../src/lib/rosterPeople';
import type { Linked, Unlinked } from '../src/lib/api';
import { matchRows, phonesNotOnRoster } from '../src/lib/rosterTools';
import type { RosterRow } from '../src/lib/server';
import { rosterRow } from './fixtures';

/**
 * The Roster page writes a person twice: the sign-in row on the server and the
 * person in the app's roster, which is what phones receive. Each change is
 * written in an order that never says the wrong thing when one of the two
 * fails. Every name here is made up, the same made-up names as the other tests.
 */

/** How often the page's own matcher has run: it is the real one, counted. */
const matcher = vi.hoisted(() => ({ runs: 0 }));

vi.mock('../src/lib/rosterTools', async (actual) => {
  const real = await actual<typeof import('../src/lib/rosterTools')>();
  const counted: typeof real.matchRows = (rows, people) => {
    matcher.runs += 1;
    return real.matchRows(rows, people);
  };
  return { ...real, matchRows: counted };
});

/** The page's own matcher as it is, not counted: what the stand-in server below, and the checks of what it holds, judge by. */
const { matchRows: realMatch } = await vi.importActual<typeof import('../src/lib/rosterTools')>('../src/lib/rosterTools');

const person = (id: string, firstName: string, lastName: string, over: Partial<Employee> = {}): Employee => ({
  id, firstName, lastName, role: 'employee', active: true, ...over,
});

const ortiz = person('emp_ortiz', 'Sam', 'Ortiz', { title: 'Crusher' });
const quinn = person('emp_quinn', 'Riley J', 'Quinn', { role: 'supervisor', payrollId: '2001' });
const park = person('emp_park', 'Lee', 'Park');

const ortizRow = rosterRow({ first_name: 'Sam', last_name: 'Ortiz', title: 'Crusher' });
const NO_SIGNAL = 'Could not reach the MineMuster server. Check this computer’s connection, then try again.';

/**
 * A stand-in for the page's writes: each says what it did, in the order it did it, and any of them can be made to fail.
 * The server behind it is one from before the columns that link a row to its person, unless `server.linked`: the
 * rows it hands back for an addition carry the link's key, empty, only when it has the column.
 */
function writes(
  fail: {
    person?: (p: Employee) => PersonSaved | undefined;
    rows?: Error;
    update?: Error;
    remove?: Error;
    link?: (rowId: string, personId: string) => Linked | Error | undefined;
    unlink?: Unlinked | Error;
    earlier?: Error;
  } = {},
  server: { linked?: boolean } = {},
) {
  const log: string[] = [];
  const saved: Employee[] = [];
  const io: PeopleWrites = {
    savePerson: async (p) => {
      log.push(`person ${p.id}`);
      const refused = fail.person?.(p);
      if (refused) return refused;
      saved.push(p);
      return { ok: true };
    },
    addRows: async (rows) => {
      log.push(`add rows ${rows.map((r) => `${r.firstName} ${r.lastName}`).join(', ')}`);
      if (fail.rows) throw fail.rows;
      return rows.map((r) => rosterRow({ first_name: r.firstName, last_name: r.lastName, title: r.title ?? null, role: r.role, ...(server.linked ? { employee_id: null, person_from: null } : null) }));
    },
    updateRow: async (id, patch) => {
      log.push(`update row ${id} ${JSON.stringify(patch)}`);
      if (fail.update) throw fail.update;
    },
    deleteRow: async (id) => {
      log.push(`delete row ${id}`);
      if (fail.remove) throw fail.remove;
    },
    linkRow: async (rowId, personId) => {
      log.push(`link ${rowId} ${personId}`);
      const said = fail.link?.(rowId, personId);
      if (said instanceof Error) throw said;
      return said ?? 'linked';
    },
    unlinkRow: async (rowId, employeeId) => {
      log.push(`unlink ${rowId} ${employeeId}`);
      if (fail.unlink instanceof Error) throw fail.unlink;
      return fail.unlink ?? 'unlinked';
    },
    clearFrom: async (rowId, userId, employeeId) => {
      log.push(`earlier ${rowId} ${userId} ${employeeId}`);
      if (fail.earlier) throw fail.earlier;
    },
  };
  return { io, log, saved };
}

/** New people's ids, in turn, kept for each name as the page keeps them. */
const ids = (...list: string[]): Ids => {
  let i = 0;
  return keptIds(() => list[i++] ?? `emp_spare${i}`);
};

/** Both rosters as the page holds them. */
const both = (people: Employee[], rows: RosterRow[] = [], named: Employee[] = []): Rosters => ({ people, named, rows });

const PIT: Company = { name: 'Test Pit A', state: 'NV', pay: null };

describe('the words of the page', () => {
  it('says what the page is for, and when phones have a change', () => {
    expect(ROSTER_LEDE).toBe('The sign-in roster, and the roster in the app. People are added, taken off and given a role or a payroll ID here; phones have the change the next time they are open with signal.');
    // A company that keeps no time has no payroll IDs, and the page does not speak of them.
    expect(ROSTER_LEDE_SAFETY_ONLY).not.toMatch(/payroll/i);
    expect(PEOPLE_SAVED).toBe('Saved. Phones get it the next time they are open with signal.');
  });

  it('gives a new person an id made the way the app makes one', () => {
    expect(newPersonId()).toMatch(/^emp_[a-z0-9]{12,}$/);
    expect(newPersonId()).not.toBe(newPersonId());
  });
});

describe('who is in the app', () => {
  it('is the people the records hold, not the ones a page named only from the sign-in roster for their hours', () => {
    const named = person('emp_named', 'Dana', 'Whitfield');
    expect(appPeople([ortiz, named, park], new Set(['emp_named']))).toEqual([ortiz, park]);
  });

  it('puts a sign-in row with nobody in the app for it under its own heading, and never a row taken off', () => {
    const rows = [
      ortizRow,
      // A loose fit is the same person: the app's roster may carry a middle initial the row leaves off.
      rosterRow({ first_name: 'Riley', last_name: 'Quinn' }),
      rosterRow({ first_name: 'Lee', last_name: 'Park' }),
      rosterRow({ first_name: 'Tamsin', last_name: 'Fenwick', active: false }),
    ];
    // Lee Park was taken off the app's roster: someone taken off is not in the app.
    const people = [ortiz, quinn, { ...park, active: false }];
    expect(notInApp(rows, people).map((r) => r.last_name)).toEqual(['Park']);
  });

  it('says where the two disagree on a role, and makes both the sign-in row’s', async () => {
    const row = rosterRow({ first_name: 'Sam', last_name: 'Ortiz', role: 'supervisor' });
    expect(roleMismatch(row, ortiz)).toEqual({ line: 'Sign-in roster: Supervisor. In the app: Crew.', label: 'Make both supervisor' });
    expect(roleMismatch(rosterRow({ first_name: 'Riley J', last_name: 'Quinn' }), quinn)).toEqual({ line: 'Sign-in roster: Crew. In the app: Supervisor.', label: 'Make both crew' });
    expect(roleMismatch(ortizRow, ortiz)).toBeNull();
    expect(roleMismatch(ortizRow, undefined)).toBeNull();

    const w = writes();
    const told = await makeBoth(w.io, ortiz, 'supervisor');
    // Only the person is written: the sign-in row already says supervisor.
    expect(w.log).toEqual(['person emp_ortiz']);
    expect(w.saved).toEqual([{ ...ortiz, role: 'supervisor' }]);
    expect(told).toEqual({ tone: 'ok', text: `Sam Ortiz is a supervisor in the app now. ${PEOPLE_SAVED}` });
  });
});

describe('after accepting an invitation to supervise', () => {
  const ME = 'user-quinn';
  /** Riley J Quinn's row, which accepting the invitation made a supervisor's and put this account on. */
  const myRow = rosterRow({ first_name: 'Riley J', last_name: 'Quinn', role: 'supervisor', user_id: ME, claimed_at: '2026-11-22T15:00:00.000Z' });
  /** The person in the app, still crew: the acceptance wrote the sign-in row alone. */
  const crewQuinn: Employee = { ...quinn, role: 'employee' };

  it('writes the person in the app as a supervisor when the app still has them as crew, whatever sign-in the row had before', () => {
    // A crew member made a supervisor (the row held by a passcode account until the acceptance), a crew row nobody
    // held, a supervisor's row: the decision goes by the row and the person as they are once the company opens.
    expect(afterAccepting(both([crewQuinn, ortiz], [myRow, ortizRow]), ME)).toEqual({ kind: 'write', person: crewQuinn, row: myRow });
  });

  it('writes nothing when the app has them as a supervisor already, or their own row is not a supervisor’s on the roster', () => {
    expect(afterAccepting(both([quinn], [myRow]), ME)).toEqual({ kind: 'none' });
    expect(afterAccepting(both([crewQuinn], [{ ...myRow, role: 'employee' }]), ME)).toEqual({ kind: 'none' });
    expect(afterAccepting(both([crewQuinn], [{ ...myRow, active: false }]), ME)).toEqual({ kind: 'none' });
    expect(afterAccepting(both([crewQuinn], [{ ...myRow, user_id: 'user-someone-else' }]), ME)).toEqual({ kind: 'none' });
  });

  it('writes nothing while the app’s roster is not loaded, and says to use Make both supervisor once it is', () => {
    expect(afterAccepting(null, ME)).toEqual({ kind: 'say', told: { tone: 'warn', text: ACCEPTED_NOT_LOADED } });
    expect(ACCEPTED_NOT_LOADED).toBe(
      'You are a supervisor on the sign-in roster now. The app’s roster could not be loaded, so it was not changed. Once the records load, find your name on the Roster page: if the app still has you as crew, use Make both supervisor beside it.',
    );
  });

  it('says what to do instead when two people in the app have the name, or nobody in the app is for the row', () => {
    const twin: Employee = { ...crewQuinn, id: 'emp_quinn2' };
    expect(afterAccepting(both([crewQuinn, twin], [myRow]), ME)).toEqual({ kind: 'say', told: { tone: 'warn', text: acceptedTwoWords('Riley J Quinn') } });
    expect(acceptedTwoWords('Riley J Quinn')).toBe(
      'You are a supervisor on the sign-in roster now. Two people in the app are called Riley J Quinn, so the app’s roster was not changed. On the Roster page, take the one who is not you off the app’s roster, then use Make both supervisor beside your name.',
    );
    expect(afterAccepting(both([ortiz], [myRow, ortizRow]), ME)).toEqual({ kind: 'say', told: { tone: 'warn', text: acceptedNotInAppWords('Quinn, Riley J') } });
    expect(acceptedNotInAppWords('Quinn, Riley J')).toBe(
      'You are a supervisor on the sign-in roster now, but nobody in the app’s roster is for your row yet. On the Roster page, use Add to the app’s roster beside Quinn, Riley J, under On the sign-in roster, not in the app.',
    );
  });

  it('writes through Make both supervisor’s own write, and says what it says', async () => {
    const w = writes();
    const told = await finishAccepting(w.io, both([crewQuinn], [myRow]), ME);
    // Only the person is written, by savePerson (saveRecord, from the version the page loaded): the row says supervisor already.
    expect(w.log).toEqual(['person emp_quinn']);
    expect(w.saved).toEqual([{ ...crewQuinn, role: 'supervisor' }]);
    expect(told).toEqual(await makeBoth(writes().io, crewQuinn, 'supervisor'));
  });

  it('says a refused write was not made, with the server’s reason, and points to Make both supervisor', async () => {
    const w = writes({ person: () => ({ ok: false, changed: false, words: NO_SIGNAL }) });
    expect(await finishAccepting(w.io, both([crewQuinn], [myRow]), ME)).toEqual({ tone: 'bo', text: ACCEPTED_NOT_WRITTEN, why: NO_SIGNAL });
    expect(ACCEPTED_NOT_WRITTEN).toBe(
      'You are a supervisor on the sign-in roster now, but the app’s roster still has you as crew: it could not be changed. Use Make both supervisor beside your name on the Roster page.',
    );
    // A newer version of the person stopped it: the same, with what the page says of that.
    const newer = writes({ person: () => ({ ok: false, changed: true, words: 'Someone changed it.', row: {} }) });
    const told = await finishAccepting(newer.io, both([crewQuinn], [myRow]), ME);
    expect(told).toMatchObject({ tone: 'warn', text: ACCEPTED_NOT_WRITTEN });
  });

  it('writes nothing, and says nothing, when there is nothing to do; with the roster not loaded it only says so', async () => {
    const w = writes();
    expect(await finishAccepting(w.io, both([quinn], [myRow]), ME)).toBeNull();
    expect(await finishAccepting(w.io, null, ME)).toEqual({ tone: 'warn', text: ACCEPTED_NOT_LOADED });
    expect(w.log).toEqual([]);
  });
});

describe('adding people', () => {
  it('writes the sign-in row first, then a new person in the app under an id of their own, with no payroll ID', async () => {
    const plan = planAdd(both([quinn]), { firstName: 'Sam', lastName: 'Ortiz' });
    expect(plan).toEqual({ kind: 'new' });
    const w = writes();
    const told = await addPeople(w.io, both([quinn]), [{ firstName: 'Sam', lastName: 'Ortiz', title: 'Crusher', role: 'employee', plan }], ids('emp_new1'));
    expect(w.log).toEqual(['add rows Sam Ortiz', 'person emp_new1']);
    expect(w.saved).toEqual([{ id: 'emp_new1', firstName: 'Sam', lastName: 'Ortiz', role: 'employee', title: 'Crusher', active: true }]);
    expect('payrollId' in w.saved[0]).toBe(false);
    expect(told).toEqual({ tone: 'ok', text: `Sam Ortiz is on the roster. ${PEOPLE_SAVED}` });
  });

  it('writes a pasted list’s sign-in rows in one go, then each person', async () => {
    const w = writes();
    const list = [
      { firstName: 'Sam', lastName: 'Ortiz', role: 'employee' as const, plan: planAdd(both([]), { firstName: 'Sam', lastName: 'Ortiz' }) },
      { firstName: 'Lee', lastName: 'Park', role: 'supervisor' as const, plan: planAdd(both([]), { firstName: 'Lee', lastName: 'Park' }) },
    ];
    const told = await addPeople(w.io, both([]), list, ids('emp_1', 'emp_2'));
    expect(w.log).toEqual(['add rows Sam Ortiz, Lee Park', 'person emp_1', 'person emp_2']);
    expect(w.saved.map((p) => [p.id, p.role])).toEqual([['emp_1', 'employee'], ['emp_2', 'supervisor']]);
    expect(told).toEqual({ tone: 'ok', text: `2 people are on the roster. ${PEOPLE_SAVED}` });
  });

  it('writes nothing in the app when the sign-in roster does not take the rows, and says why', async () => {
    const w = writes({ rows: new Error('Adding the person did not work: that is already there. Reload the page.') });
    const told = await addPeople(w.io, both([]), [{ firstName: 'Sam', lastName: 'Ortiz', role: 'employee', plan: { kind: 'new' } }], ids('emp_new1'));
    expect(w.log).toEqual(['add rows Sam Ortiz']);
    expect(told).toEqual({ tone: 'bo', text: 'Adding the person did not work: that is already there. Reload the page.' });
  });

  it('says what is half done when the row is in and the person is not, with the button that finishes it', async () => {
    const w = writes({ person: () => ({ ok: false, changed: false, words: NO_SIGNAL }) });
    const told = await addPeople(w.io, both([]), [{ firstName: 'Sam', lastName: 'Ortiz', role: 'employee', plan: { kind: 'new' } }], ids('emp_new1'));
    expect(w.log).toEqual(['add rows Sam Ortiz', 'person emp_new1']);
    expect(told).toEqual({
      tone: 'warn',
      text: 'Sam Ortiz is on the sign-in roster but not in the app yet, so phones do not have them. Add them to the app’s roster to finish.',
      why: NO_SIGNAL,
      finish: { label: 'Add to the app’s roster', adds: [{ firstName: 'Sam', lastName: 'Ortiz' }] },
    });
    expect(ADD_TO_APP).toBe('Add to the app’s roster');
    expect(notInAppWords(['Sam Ortiz'])).toBe(told.text);
    expect(notInAppWords(['Sam Ortiz', 'Lee Park'])).toBe('Sam Ortiz and Lee Park are on the sign-in roster but not in the app yet, so phones do not have them. Add them to the app’s roster to finish.');

    // The row is now on the sign-in roster with nobody in the app for it; adding them to the app's roster writes only the person.
    expect(notInApp([ortizRow], [])).toEqual([ortizRow]);
    const again = writes();
    const finished = await addToApp(again.io, both([], [ortizRow]), ortizRow, planAdd(both([], [ortizRow]), { firstName: 'Sam', lastName: 'Ortiz' }, ortizRow.id), undefined, ids('emp_new2'));
    expect(again.log).toEqual(['person emp_new2']);
    expect(again.saved).toEqual([{ id: 'emp_new2', firstName: 'Sam', lastName: 'Ortiz', role: 'employee', title: 'Crusher', active: true }]);
    expect(finished).toEqual({ tone: 'ok', text: `Sam Ortiz is on the app’s roster. ${PEOPLE_SAVED}` });
  });

  it('names everyone a list left half done', async () => {
    const w = writes({ person: (p) => (p.id === 'emp_1' ? undefined : { ok: false, changed: false, words: NO_SIGNAL }) });
    const list = ['Sam Ortiz', 'Lee Park', 'Dana Whitfield'].map((name) => {
      const [firstName, lastName] = name.split(' ');
      return { firstName, lastName, role: 'employee' as const, plan: { kind: 'new' as const } };
    });
    const told = await addPeople(w.io, both([]), list, ids('emp_1', 'emp_2', 'emp_3'));
    expect(w.log).toEqual(['add rows Sam Ortiz, Lee Park, Dana Whitfield', 'person emp_1', 'person emp_2', 'person emp_3']);
    expect(told).toMatchObject({ tone: 'warn', text: notInAppWords(['Lee Park', 'Dana Whitfield']), why: NO_SIGNAL });
    expect(told.finish?.adds.map((a) => a.lastName)).toEqual(['Park', 'Whitfield']);
  });

  it('puts only the row on the sign-in roster for someone already in the app, and says no phone has anything new', async () => {
    expect(planAdd(both([ortiz]), { firstName: 'sam', lastName: 'ortiz' })).toEqual({ kind: 'in_app', person: ortiz });
    // The way the mine writes a name, give or take a middle initial: the person the app has.
    expect(planAdd(both([quinn]), { firstName: 'Riley', lastName: 'Quinn' })).toEqual({ kind: 'in_app', person: quinn });
    const w = writes();
    const told = await addPeople(w.io, both([ortiz]), [{ firstName: 'Sam', lastName: 'Ortiz', role: 'employee', plan: { kind: 'in_app', person: ortiz } }], ids());
    expect(w.log).toEqual(['add rows Sam Ortiz']);
    // Only the sign-in row was written: "Phones get it" would not be true.
    expect(told).toEqual({ tone: 'ok', text: 'Sam Ortiz is on the roster. In the app already.' });
  });

  it('says whom the app has, when a name only fits them', async () => {
    const w = writes();
    const typed = { firstName: 'Riley', lastName: 'Quinn', role: 'employee' as const };
    const told = await addPeople(w.io, both([quinn]), [{ ...typed, plan: planAdd(both([quinn]), typed) }], ids());
    expect(w.log).toEqual(['add rows Riley Quinn']);
    expect(told).toEqual({ tone: 'ok', text: 'Riley Quinn is on the roster. In the app already as Riley J Quinn.' });
  });

  it('asks first when someone taken off the roster has the name: brought back, they keep their id, payroll ID and records', async () => {
    const off = person('emp_old', 'Sam', 'Ortiz', { active: false, payrollId: '1042', title: 'Crusher' });
    const plan = planAdd(both([off, park]), { firstName: 'Sam', lastName: 'Ortiz' });
    expect(plan).toEqual({ kind: 'ask', person: off });
    expect(takenOffQuestion(off)).toBe('Sam Ortiz, who was taken off the roster, has this name. Bring them back, or add a new person?');
    // A looser fit asks too: the app's roster has the middle initial.
    expect(planAdd(both([{ ...off, firstName: 'Sam J' }]), { firstName: 'Sam', lastName: 'Ortiz' })).toMatchObject({ kind: 'ask' });

    const back = writes();
    await addPeople(back.io, both([off, park]), [{ firstName: 'Sam', lastName: 'Ortiz', title: 'Plant lead', role: 'supervisor', plan, answer: 'back' }], ids('emp_unused'));
    expect(back.log).toEqual(['add rows Sam Ortiz', 'person emp_old']);
    expect(back.saved).toEqual([{ ...off, active: true, role: 'supervisor', title: 'Plant lead' }]);

    const fresh = writes();
    await addPeople(fresh.io, both([off, park]), [{ firstName: 'Sam', lastName: 'Ortiz', role: 'employee', plan, answer: 'new' }], ids('emp_new'));
    expect(fresh.log).toEqual(['add rows Sam Ortiz', 'person emp_new']);
    expect(fresh.saved).toEqual([{ id: 'emp_new', firstName: 'Sam', lastName: 'Ortiz', role: 'employee', active: true }]);
  });

  it('writes nothing until the question is answered', async () => {
    const off = person('emp_old', 'Sam', 'Ortiz', { active: false });
    const w = writes();
    const told = await addPeople(w.io, both([off]), [{ firstName: 'Sam', lastName: 'Ortiz', role: 'employee', plan: { kind: 'ask', person: off } }], ids());
    expect(w.log).toEqual([]);
    expect(told).toEqual({ tone: 'bo', text: 'Answer the question about Sam Ortiz first: bring them back, or add a new person.' });
  });

  it('turns down a name two people in the app have, and writes nothing', async () => {
    const twin = person('emp_twin', 'Sam', 'Ortiz');
    const plan = planAdd(both([ortiz, twin]), { firstName: 'Sam', lastName: 'Ortiz' });
    expect(plan).toEqual({ kind: 'refused', text: 'Two people in the app are called Sam Ortiz. Take the one who should not be there off the app’s roster, beside the row, then try again.' });
    expect(twoPeopleWords('Sam Ortiz')).toBe(plan.kind === 'refused' ? plan.text : '');
    const w = writes();
    expect(await addPeople(w.io, both([ortiz, twin]), [{ firstName: 'Sam', lastName: 'Ortiz', role: 'employee', plan }], ids())).toEqual({ tone: 'bo', text: twoPeopleWords('Sam Ortiz') });
    expect(w.log).toEqual([]);
  });

  it('adds someone under the id their hours already carry, when the sign-in roster named them before the app had them', async () => {
    // A page names a person from the sign-in row of the account that sent their hours, when no employee record has arrived.
    const named = person('emp_hours', 'Dana', 'Whitfield');
    const row = rosterRow({ first_name: 'Dana', last_name: 'Whitfield', user_id: 'user-whitfield' });
    const plan = planAdd(both([ortiz], [row], [named]), rowPerson(row), row.id);
    expect(plan).toEqual({ kind: 'new', id: 'emp_hours' });
    const w = writes();
    await addToApp(w.io, both([ortiz], [row], [named]), row, plan, undefined, ids('emp_unused'));
    expect(w.saved.map((p) => p.id)).toEqual(['emp_hours']);
  });

  it('keeps the hours’ id when someone taken off has the name and the answer is a new person', async () => {
    const off = person('emp_old', 'Dana', 'Whitfield', { active: false });
    const named = person('emp_hours', 'Dana', 'Whitfield');
    const row = rosterRow({ first_name: 'Dana', last_name: 'Whitfield', user_id: 'user-whitfield' });
    const plan = planAdd(both([off], [row], [named]), rowPerson(row), row.id);
    expect(plan).toEqual({ kind: 'ask', person: off, id: 'emp_hours' });
    const w = writes();
    await addToApp(w.io, both([off], [row], [named]), row, plan, 'new', ids('emp_fresh'));
    expect(w.saved.map((p) => p.id)).toEqual(['emp_hours']);
  });

  it('turns down a name the sign-in roster has already, as a pasted list passes it over, and writes nothing', async () => {
    const joined = { ...rosterRow({ first_name: 'Lee', last_name: 'Park' }), user_id: 'user-park' };
    // Typed again, a second row would make the name fit two rows: nobody could join under it, and taking one off would take Lee off the phones.
    expect(planAdd(both([park], [joined]), { firstName: 'lee', lastName: 'park' })).toEqual({ kind: 'refused', text: onRosterWords('Lee Park') });
    expect(onRosterWords('Lee Park')).toBe('Lee Park is on the sign-in roster already. To change them, use Change beside their name.');
    // A row taken off is put back on, with the person it was for, not typed again.
    const off = { ...joined, active: false };
    expect(planAdd(both([{ ...park, active: false }], [off]), { firstName: 'Lee', lastName: 'Park' })).toEqual({ kind: 'refused', text: offRosterWords('Lee Park') });
    // The writes hold it too: a plan made before the roster loaded again is turned down.
    const w = writes();
    const told = await addPeople(w.io, both([park], [joined]), [{ firstName: 'Lee', lastName: 'Park', role: 'employee', plan: { kind: 'in_app', person: park } }], ids());
    expect(told).toEqual({ tone: 'bo', text: onRosterWords('Lee Park') });
    expect(w.log).toEqual([]);
  });

  it('never gives a name that only fits someone the person another row names exactly', async () => {
    const son = person('emp_son', 'Sam', 'Ortiz Jr');
    const sonRow = rosterRow({ first_name: 'Sam', last_name: 'Ortiz Jr' });
    const fatherRow = rosterRow({ first_name: 'Sam', last_name: 'Ortiz' });
    // The father typed in is a new person: the son has his own row.
    expect(planAdd(both([son], [sonRow]), { firstName: 'Sam', lastName: 'Ortiz' })).toEqual({ kind: 'new' });
    // With the son's row alone on the roster, nobody else's, "Sam Ortiz" would fit him: that is still the app's rule.
    expect(planAdd(both([son]), { firstName: 'Sam', lastName: 'Ortiz' })).toEqual({ kind: 'in_app', person: son });
    // The father's row is not the son's: it is not in the app, and taking it off or changing it leaves the son alone.
    const rows = [sonRow, fatherRow];
    expect(notInApp(rows, [son]).map((r) => r.id)).toEqual([fatherRow.id]);
    const off = writes();
    await takeOff(off.io, both([son], rows), fatherRow, 'Sam Ortiz is off the roster.');
    expect(off.log).toEqual([`delete row ${fatherRow.id}`]);
    const role = writes();
    await changeRow(role.io, both([son], rows), fatherRow, { role: 'supervisor' }, 'Sam Ortiz is now a supervisor.');
    expect(role.log).toEqual([`update row ${fatherRow.id} {"role":"supervisor"}`]);
  });

  it('adds the same person once, under one id, however often it is pressed or tried again', async () => {
    const kept = ids('emp_1', 'emp_2');
    const typed = { firstName: 'Lee', lastName: 'Park', role: 'employee' as const };
    // The first try: the row went in, and the person's answer was lost.
    const lost = writes({ person: () => ({ ok: false, changed: false, words: NO_SIGNAL }) });
    await addPeople(lost.io, both([]), [{ ...typed, plan: planAdd(both([]), typed) }], kept);
    // Tried again from the row, before the page loaded the records again: the same id, so the same person.
    const row = rosterRow({ first_name: 'Lee', last_name: 'Park' });
    const again = writes();
    await addToApp(again.io, both([], [row]), row, planAdd(both([], [row]), typed, row.id), undefined, kept);
    expect([...lost.saved, ...again.saved].map((p) => p.id)).toEqual(['emp_1']);
    expect(lost.log.concat(again.log).filter((l) => l.startsWith('person'))).toEqual(['person emp_1', 'person emp_1']);
    // Once saved, a new person of the name gets a new id.
    expect(kept.idFor(typed)).toBe('emp_2');
  });

  it('runs a button’s work once while it is under way', async () => {
    const only = oneAtATime();
    let runs = 0;
    let open!: () => void;
    const first = only(() => new Promise<string>((done) => {
      runs += 1;
      open = () => done('first');
    }));
    const second = await only(async () => {
      runs += 1;
      return 'second';
    });
    expect(second).toBeUndefined();
    open();
    expect(await first).toBe('first');
    expect(runs).toBe(1);
    expect(await only(async () => 'later')).toBe('later');
  });

  it('finishes a half-done addition from the app’s roster as it is now, with the answer given before', async () => {
    const off = person('emp_old', 'Sam', 'Ortiz', { active: false, title: 'Crusher' });
    const row = rosterRow({ first_name: 'Sam', last_name: 'Ortiz', title: 'Loader operator' });
    const w = writes();
    const told = await finishAdding(w.io, both([off], [row]), [{ firstName: 'Sam', lastName: 'Ortiz', answer: 'back' }], ids());
    expect(w.saved).toEqual([{ ...off, active: true, title: 'Loader operator' }]);
    expect(told).toEqual({ tone: 'ok', text: `Sam Ortiz is on the app’s roster. ${PEOPLE_SAVED}` });
  });

  it('says why a person was not added beside a row that was, without saying nothing was saved', async () => {
    const off = person('emp_old', 'Sam', 'Ortiz', { active: false });
    const w = writes({ person: () => ({ ok: false, changed: true, words: 'changed', row: {} }) });
    const told = await addPeople(w.io, both([off]), [{ firstName: 'Sam', lastName: 'Ortiz', role: 'employee', plan: { kind: 'ask', person: off }, answer: 'back' }], ids());
    expect(told.text).toBe(notInAppWords(['Sam Ortiz']));
    expect(told.why).toBe('Someone else changed Sam Ortiz since this page loaded it. Load new records and look again.');
    expect(`${told.text} ${told.why}`).not.toMatch(/Nothing was saved/);
    // The billing words start with it.
    expect(halfWhy('Nothing was saved: the company’s MineMuster subscription has ended. Open Billing to start it again.')).toBe('The company’s MineMuster subscription has ended. Open Billing to start it again.');
  });

  it('brings someone back with the row’s job title, none included', async () => {
    const off = person('emp_old', 'Lee', 'Park', { active: false, title: 'Crusher' });
    const w = writes();
    await addPeople(w.io, both([off]), [{ firstName: 'Lee', lastName: 'Park', role: 'employee', plan: { kind: 'ask', person: off }, answer: 'back' }], ids());
    expect(w.saved).toHaveLength(1);
    expect('title' in w.saved[0]).toBe(false);
  });
});

describe('letting a request in on a new row', () => {
  const row = { ...rosterRow({ first_name: 'Lee', last_name: 'Park' }), user_id: 'user-park', claimed_at: '2026-11-20T15:00:00.000Z' };

  it('writes the person in the app after the row the server made, as any addition does', async () => {
    const w = writes();
    const told = await letInOnNewRow(w.io, both([ortiz], [ortizRow, row]), row, ids('emp_park'));
    expect(w.saved).toEqual([{ id: 'emp_park', firstName: 'Lee', lastName: 'Park', role: 'employee', active: true }]);
    expect(told).toEqual({ tone: 'ok', text: `Lee Park is let in, and on the app’s roster. ${PEOPLE_SAVED}` });
  });

  it('says it is half done, and how to finish, when the person cannot be written now', async () => {
    const off = person('emp_old', 'Lee', 'Park', { active: false });
    const w = writes();
    const asked = await letInOnNewRow(w.io, both([off], [row]), row, ids());
    expect(w.log).toEqual([]);
    expect(asked).toEqual({
      tone: 'warn',
      text: `Lee Park is let in. ${notInAppWords(['Lee Park'])}`,
      why: 'Lee Park, who was taken off the roster, has this name, so the page asks first: use Add to the app’s roster under On the sign-in roster, not in the app.',
    });
    const blind = await letInOnNewRow(w.io, null, row, ids());
    expect(blind).toMatchObject({ tone: 'warn', text: `Lee Park is let in. ${notInAppWords(['Lee Park'])}` });
    const failing = writes({ person: () => ({ ok: false, changed: false, words: NO_SIGNAL }) });
    expect(await letInOnNewRow(failing.io, both([], [row]), row, ids('emp_park'))).toMatchObject({
      tone: 'warn',
      text: `Lee Park is let in. ${notInAppWords(['Lee Park'])}`,
      why: NO_SIGNAL,
      finish: { label: ADD_TO_APP, adds: [{ firstName: 'Lee', lastName: 'Park' }] },
    });
  });
});

describe('changing a row', () => {
  it('writes the person first, from the version the page loaded, then the row', async () => {
    const w = writes();
    const told = await changeRow(w.io, both([ortiz], [ortizRow]), ortizRow, { role: 'supervisor' }, 'Sam Ortiz is now a supervisor.');
    expect(w.log).toEqual(['person emp_ortiz', `update row ${ortizRow.id} {"role":"supervisor"}`]);
    expect(w.saved).toEqual([{ ...ortiz, role: 'supervisor' }]);
    expect(told).toEqual({ tone: 'ok', text: `Sam Ortiz is now a supervisor. ${PEOPLE_SAVED}` });
  });

  it('saves nothing when someone else changed the person since the page loaded them', async () => {
    const w = writes({ person: () => ({ ok: false, changed: true, words: 'Sam Ortiz was changed after this page loaded it.', row: {} }) });
    const told = await changeRow(w.io, both([ortiz], [ortizRow]), ortizRow, { title: 'Loader operator' }, 'Saved.');
    expect(w.log).toEqual(['person emp_ortiz']);
    expect(told).toEqual({ tone: 'warn', text: 'Someone else changed Sam Ortiz since this page loaded it. Nothing was saved. Load new records and look again.' });
    expect(personRefusedWords('Sam Ortiz')).toBe(told.text);
  });

  it('says the server’s own reason when it turned the person down for another', async () => {
    const words = 'Only a supervisor of the company can change Sam Ortiz, and the server says this account is not one now. Nothing was saved. Sign out and back in if your role changed, or ask another supervisor.';
    const w = writes({ person: () => ({ ok: false, changed: false, words }) });
    expect(await changeRow(w.io, both([ortiz], [ortizRow]), ortizRow, { role: 'supervisor' }, '')).toEqual({ tone: 'bo', text: words });
    expect(w.log).toEqual(['person emp_ortiz']);
  });

  it('says what is half done when the person is saved and the row is not', async () => {
    const w = writes({ update: new Error(NO_SIGNAL) });
    expect(await changeRow(w.io, both([ortiz], [ortizRow]), ortizRow, { role: 'supervisor' }, '')).toEqual({ tone: 'warn', text: 'Sam Ortiz’s role is changed in the app but not on the sign-in roster. Change it again to finish.', why: NO_SIGNAL });
    expect(await changeRow(w.io, both([ortiz], [ortizRow]), ortizRow, { title: 'Loader operator' }, '')).toEqual({ tone: 'warn', text: rowNotChangedWords('Sam Ortiz', 'title'), why: NO_SIGNAL });
    expect(rowNotChangedWords('Sam Ortiz', 'title')).toBe('Sam Ortiz’s job title is changed in the app but not on the sign-in roster. Change it again to finish.');
  });

  it('writes only the row when nobody in the app is the row’s, or the person already says so, and never says phones get it', async () => {
    const w = writes();
    const nobody = await changeRow(w.io, both([], [ortizRow]), ortizRow, { role: 'supervisor' }, 'Sam Ortiz is now a supervisor.');
    const already = await changeRow(w.io, both([ortiz], [ortizRow]), ortizRow, { title: 'Crusher' }, 'Sam Ortiz’s job title is Crusher now.');
    expect(w.log).toEqual([`update row ${ortizRow.id} {"role":"supervisor"}`, `update row ${ortizRow.id} {"title":"Crusher"}`]);
    expect(nobody).toEqual({ tone: 'ok', text: 'Sam Ortiz is now a supervisor.' });
    expect(already).toEqual({ tone: 'ok', text: 'Sam Ortiz’s job title is Crusher now.' });
    // With nothing written to the person, a row that fails is not half done: nothing was saved.
    const failing = writes({ update: new Error(NO_SIGNAL) });
    expect(await changeRow(failing.io, both([], [ortizRow]), ortizRow, { role: 'supervisor' }, '')).toEqual({ tone: 'bo', text: NO_SIGNAL });
  });

  it('takes the job title off the person when it is taken off the row', async () => {
    const w = writes();
    await changeRow(w.io, both([ortiz], [ortizRow]), ortizRow, { title: null }, 'Done.');
    expect(w.saved).toHaveLength(1);
    expect('title' in w.saved[0]).toBe(false);
  });

  it('brings back the person taken off who fits a row put back on, with the row’s role and title, person first', async () => {
    const off = person('emp_old', 'Sam', 'Ortiz', { active: false, payrollId: '1042' });
    const row = { ...ortizRow, active: false, role: 'supervisor' as const };
    const w = writes();
    const told = await changeRow(w.io, both([off], [row]), row, { active: true }, 'Sam Ortiz is back on the roster.');
    expect(w.log).toEqual(['person emp_old', `update row ${row.id} {"active":true}`]);
    expect(w.saved).toEqual([{ ...off, active: true, role: 'supervisor', title: 'Crusher' }]);
    expect(told.tone).toBe('ok');
    const failing = writes({ update: new Error(NO_SIGNAL) });
    expect(await changeRow(failing.io, both([off], [row]), row, { active: true }, '')).toEqual({
      tone: 'warn',
      text: 'Sam Ortiz is back on the app’s roster but not on the sign-in roster. Put them back on again to finish.',
      why: NO_SIGNAL,
    });
  });

  it('puts the row’s job title on someone brought back, none included', async () => {
    const off = person('emp_old', 'Lee', 'Park', { active: false, title: 'Crusher' });
    const row = { ...rosterRow({ first_name: 'Lee', last_name: 'Park' }), active: false, user_id: 'user-park' };
    const w = writes();
    await changeRow(w.io, both([off], [row]), row, { active: true }, 'Lee Park is back on the roster.');
    expect(w.saved).toHaveLength(1);
    expect('title' in w.saved[0]).toBe(false);
  });

  it('changes nobody in the app for a row two people in the app are called by', async () => {
    const twin = person('emp_twin', 'Sam', 'Ortiz');
    const w = writes();
    expect(await changeRow(w.io, both([ortiz, twin], [ortizRow]), ortizRow, { title: 'Loader operator' }, 'Done.')).toEqual({ tone: 'bo', text: twoPeopleWords('Sam Ortiz') });
    expect(await changeRow(w.io, both([ortiz, twin], [ortizRow]), ortizRow, { role: 'supervisor' }, 'Done.')).toEqual({ tone: 'bo', text: twoPeopleWords('Sam Ortiz') });
    expect(w.log).toEqual([]);
    // Made crew, the sign-in loses a supervisor's powers at once all the same; the app's roster is not changed.
    const crew = writes();
    const row = { ...ortizRow, role: 'supervisor' as const };
    expect(await changeRow(crew.io, both([ortiz, twin], [row]), row, { role: 'employee' }, 'Sam Ortiz is now crew.')).toEqual({ tone: 'warn', text: `Sam Ortiz is now crew. ${twoNotChangedWords('Sam Ortiz')}` });
    expect(crew.log).toEqual([`update row ${row.id} {"role":"employee"}`]);
  });

  it('makes a supervisor crew on the sign-in roster alone while the app’s roster is not loaded, and nothing else', async () => {
    const row = { ...ortizRow, role: 'supervisor' as const };
    const w = writes();
    expect(await changeRow(w.io, null, row, { role: 'employee' }, 'Sam Ortiz is now crew.')).toEqual({ tone: 'warn', text: `Sam Ortiz is now crew. ${notLoadedCrewWords('Sam Ortiz')}` });
    expect(w.log).toEqual([`update row ${row.id} {"role":"employee"}`]);
    expect(notLoadedCrewWords('Sam Ortiz')).toBe('The app’s roster is not loaded, so it was not changed. Once the records load, look at Sam Ortiz there: if the app still has them as a supervisor, Make both crew shows beside their name.');
    for (const patch of [{ role: 'supervisor' as const }, { title: 'Crusher' }, { active: true }]) {
      expect(await changeRow(w.io, null, row, patch, 'Done.')).toEqual(PEOPLE_NOT_LOADED);
    }
    expect(w.log).toHaveLength(1);
  });
});

describe('taking someone off', () => {
  it('takes the person off the app’s roster first, never deleting them, then removes the row', async () => {
    const w = writes();
    const told = await takeOff(w.io, both([ortiz], [ortizRow]), ortizRow, 'Sam Ortiz is off the roster.');
    expect(w.log).toEqual(['person emp_ortiz', `delete row ${ortizRow.id}`]);
    expect(w.saved).toEqual([{ ...ortiz, active: false }]);
    expect(told).toEqual({ tone: 'ok', text: `Sam Ortiz is off the roster. ${PEOPLE_SAVED}` });
  });

  it('switches a row someone joined on off instead of removing it, the person first', async () => {
    const joined = { ...ortizRow, user_id: 'user-ortiz', claimed_at: '2026-11-02T15:00:00.000Z' };
    const w = writes();
    await takeOff(w.io, both([ortiz], [joined]), joined, 'Done.');
    expect(w.log).toEqual(['person emp_ortiz', `update row ${joined.id} {"active":false}`]);
  });

  it('saves nothing when the person is turned down, and says so', async () => {
    const w = writes({ person: () => ({ ok: false, changed: true, words: 'changed', row: {} }) });
    expect(await takeOff(w.io, both([ortiz], [ortizRow]), ortizRow, 'Done.')).toEqual({ tone: 'warn', text: personRefusedWords('Sam Ortiz') });
    expect(w.log).toEqual(['person emp_ortiz']);
  });

  it('says what is half done when the person is off and the row is not', async () => {
    const w = writes({ remove: new Error(NO_SIGNAL) });
    const told = await takeOff(w.io, both([ortiz], [ortizRow]), ortizRow, 'Done.');
    expect(told).toEqual({
      tone: 'warn',
      text: 'Sam Ortiz is off the app’s roster but still on the sign-in roster, so their sign-in still reads the company’s records. Remove the row again to finish.',
      why: NO_SIGNAL,
    });
    expect(rowStillOnWords('Sam Ortiz')).toBe(told.text);
  });

  it('removes only the row when nobody in the app is the row’s, and does not say phones get it', async () => {
    const w = writes();
    expect(await takeOff(w.io, both([], [ortizRow]), ortizRow, 'Sam Ortiz is off the roster.')).toEqual({ tone: 'ok', text: 'Sam Ortiz is off the roster.' });
    expect(w.log).toEqual([`delete row ${ortizRow.id}`]);
  });

  it('leaves the person in the app when another row is theirs too', async () => {
    const joined = { ...ortizRow, id: 'row-joined', user_id: 'user-ortiz' };
    const second = { ...ortizRow, id: 'row-second' };
    const w = writes();
    const told = await takeOff(w.io, both([ortiz], [joined, second]), second, 'Sam Ortiz is off the roster.');
    expect(w.log).toEqual(['delete row row-second']);
    expect(told).toEqual({ tone: 'ok', text: `Sam Ortiz is off the roster. ${sharedRowWords('Sam Ortiz')}` });
  });

  it('never picks one of two people in the app called by the row: the row goes, and the app’s roster is not changed', async () => {
    const a = person('emp_a', 'Lee', 'Park');
    const b = person('emp_b', 'Lee', 'Park');
    const row = rosterRow({ first_name: 'Lee', last_name: 'Park' });
    const w = writes();
    expect(await takeOff(w.io, both([a, b], [row]), row, 'Lee Park is off the roster.')).toEqual({ tone: 'warn', text: `Lee Park is off the roster. ${twoNotChangedWords('Lee Park')}` });
    expect(w.log).toEqual([`delete row ${row.id}`]);
  });

  it('takes the sign-in off while the app’s roster is not loaded, and says the person is still in the app', async () => {
    const joined = { ...ortizRow, user_id: 'user-ortiz' };
    const w = writes();
    expect(await takeOff(w.io, null, joined, 'Sam Ortiz is off the roster.')).toEqual({ tone: 'warn', text: `Sam Ortiz is off the roster. ${notLoadedOffWords('Sam Ortiz')}` });
    expect(w.log).toEqual([`update row ${joined.id} {"active":false}`]);
  });

  it('takes someone off the app’s roster alone, never deleting them', async () => {
    const w = writes();
    expect(await takeOffApp(w.io, ortiz)).toEqual({ tone: 'ok', text: `Sam Ortiz is off the app’s roster. ${PEOPLE_SAVED}` });
    expect(w.saved).toEqual([{ ...ortiz, active: false }]);
    const refused = writes({ person: () => ({ ok: false, changed: true, words: 'changed', row: {} }) });
    expect(await takeOffApp(refused.io, ortiz)).toEqual({ tone: 'warn', text: personRefusedWords('Sam Ortiz') });
  });

  it('asks first when the person is on the clock, as far as their phone has sent', () => {
    const at = (h: number, m = 0) => new Date(2026, 10, 20, h, m).getTime();
    const shift = (id: string, employeeId: string, clockIn: number, clockOut?: number): Shift => ({
      id, employeeId, clockIn: { at: clockIn }, ...(clockOut ? { clockOut: { at: clockOut } } : null), lunches: [], breaks: [],
    });
    const now = at(14, 30);
    const shifts = [shift('s1', 'emp_ortiz', at(6, 2) - 86_400_000, at(16) - 86_400_000), shift('s2', 'emp_ortiz', at(6, 2)), shift('s3', 'emp_park', at(5))];
    expect(onTheClock('emp_ortiz', shifts, now, PIT)).toBe(at(6, 2));
    // Their newest shift is the one that counts: clocked out, they are not on the clock.
    expect(onTheClock('emp_ortiz', [...shifts, shift('s4', 'emp_ortiz', at(7), at(12))], now, PIT)).toBeNull();
    // A shift left open as long as the company's rules give a clock-out (16 hours) is a clock-out the phone never sent, not someone at work.
    expect(onTheClock('emp_ortiz', shifts, at(6, 2) + 16 * 3_600_000, PIT)).toBeNull();
    expect(onTheClock('emp_ortiz', shifts, at(6, 2) + 16 * 3_600_000, { ...PIT, state: 'CA' })).toBeNull();
    expect(onTheClock('emp_quinn', shifts, now, PIT)).toBeNull();
    // A clock-in after the page last read the time counts: a phone's clock runs a little ahead.
    expect(onTheClock('emp_new', [shift('s5', 'emp_new', now + 30_000)], now, PIT)).toBe(now + 30_000);
    // A company that keeps no time has nobody on the clock, whatever a phone sent before the clock was turned off.
    expect(onTheClock('emp_ortiz', shifts, now, { ...PIT, timeClock: false })).toBeNull();

    expect(clockQuestion('Sam Ortiz', at(6, 2))).toBe('Sam Ortiz is on the clock since Nov 20, 6:02 AM, as far as their phone has sent. Their clock-out reaches the company only while they are on the roster. Take them off after their shift?');
    expect(CLOCK_ANSWERS).toEqual({ yes: 'Take off now', no: 'Cancel' });
  });
});

describe('payroll IDs', () => {
  it('saves a person’s payroll ID through their record, trimmed', async () => {
    const w = writes();
    const told = await savePayrollId(w.io, [ortiz, quinn], ortiz, ' 1042 ');
    expect(w.saved).toEqual([{ ...ortiz, payrollId: '1042' }]);
    expect(told).toEqual({ tone: 'ok', text: 'Payroll ID 1042 is saved for Sam Ortiz. Supervisors’ phones get it the next time they are open with signal; crew phones never hold payroll IDs.' });
  });

  it('takes one off when it is left empty', async () => {
    const w = writes();
    const told = await savePayrollId(w.io, [quinn], quinn, '  ');
    expect(w.saved).toHaveLength(1);
    expect('payrollId' in w.saved[0]).toBe(false);
    expect(told.text).toBe('Riley J Quinn has no payroll ID now. Supervisors’ phones get it the next time they are open with signal; crew phones never hold payroll IDs.');
  });

  it('says what is wrong with one in the app’s own words, and writes nothing', async () => {
    const w = writes();
    expect(await savePayrollId(w.io, [ortiz, quinn], ortiz, '2001')).toEqual({ tone: 'bo', text: 'Riley J Quinn already has payroll ID 2001.' });
    expect(await savePayrollId(w.io, [ortiz, quinn], ortiz, '#1042')).toEqual({ tone: 'bo', text: 'A payroll ID is up to 20 letters and numbers. A dash, dot, slash or space between them is fine.' });
    // Someone taken off the roster still holds theirs.
    expect(await savePayrollId(w.io, [ortiz, { ...park, active: false, payrollId: '3003' }], ortiz, '3003')).toEqual({ tone: 'bo', text: 'Lee Park already has payroll ID 3003.' });
    expect(w.log).toEqual([]);
  });

  it('says why when the server turned it down', async () => {
    const w = writes({ person: () => ({ ok: false, changed: true, words: 'changed', row: {} }) });
    expect(await savePayrollId(w.io, [ortiz], ortiz, '1042')).toEqual({ tone: 'warn', text: personRefusedWords('Sam Ortiz') });
  });
});

describe('the loose ends of the final check', () => {
  it('turns down the full name of someone a looser row is for already: a second row would take them from it', () => {
    // Riley J Quinn joined on a row written "Riley Quinn": that row is theirs, as a phone matches it.
    const row = rosterRow({ first_name: 'Riley', last_name: 'Quinn', user_id: 'user-quinn' });
    expect(planAdd(both([quinn], [row]), { firstName: 'Riley J', lastName: 'Quinn' })).toEqual({ kind: 'refused', text: onRosterAsWords('Riley J Quinn', 'Riley Quinn') });
    expect(onRosterAsWords('Riley J Quinn', 'Riley Quinn')).toBe('Riley J Quinn is on the sign-in roster already, as Riley Quinn. To change them, use Change beside that name.');
    // A name that only fits someone with a row of their own is someone else: the father beside the son is a new person.
    expect(planAdd(both([quinn], [rosterRow({ first_name: 'Riley J', last_name: 'Quinn' })]), { firstName: 'Riley', lastName: 'Quinn' })).toEqual({ kind: 'new' });
  });

  it('points a name typed again after a half-done addition to the button that finishes it', async () => {
    const row = rosterRow({ first_name: 'Lee', last_name: 'Park' });
    expect(planAdd(both([ortiz], [row]), { firstName: 'Lee', lastName: 'Park' })).toEqual({ kind: 'refused', text: notInAppYetWords('Lee Park') });
    expect(notInAppYetWords('Lee Park')).toBe('Lee Park is on the sign-in roster already, but not in the app yet: use Add to the app’s roster under On the sign-in roster, not in the app.');
    const w = writes();
    expect(await addPeople(w.io, both([ortiz], [row]), [{ firstName: 'Lee', lastName: 'Park', role: 'employee', plan: { kind: 'new' } }], ids())).toEqual({ tone: 'bo', text: notInAppYetWords('Lee Park') });
    expect(w.log).toEqual([]);
  });

  it('picks neither of two people taken off the roster with the name, and says so', async () => {
    const a = person('emp_a', 'Lee', 'Park', { active: false });
    const b = person('emp_b', 'Lee', 'Park', { active: false });
    expect(planAdd(both([a, b]), { firstName: 'Lee', lastName: 'Park' })).toEqual({ kind: 'refused', text: twoOffWords('Lee Park') });
    const row = rosterRow({ first_name: 'Lee', last_name: 'Park', active: false });
    const w = writes();
    expect(await changeRow(w.io, both([a, b], [row]), row, { active: true }, 'Lee Park is back on the roster.')).toEqual({ tone: 'bo', text: twoOffWords('Lee Park') });
    expect(w.log).toEqual([]);
    expect(twoOffWords('Lee Park')).toBe('Two people taken off the roster are called Lee Park, so the page cannot tell which one this is. Add them again with their full name, middle initial included.');
  });

  it('brings someone back on their own row when it was taken off, so the account that joined on it works again', async () => {
    const off = person('emp_quinn', 'Riley J', 'Quinn', { active: false, payrollId: '2001' });
    const theirs = rosterRow({ first_name: 'Riley J', last_name: 'Quinn', active: false, user_id: 'user-quinn' });
    const typed = { firstName: 'Riley', lastName: 'Quinn', role: 'employee' as const };
    const plan = planAdd(both([off], [theirs]), typed);
    expect(plan).toEqual({ kind: 'ask', person: off });
    const w = writes();
    const told = await addPeople(w.io, both([off], [theirs]), [{ ...typed, plan, answer: 'back' }], ids());
    // Their own row goes back on, then the person: no second row.
    expect(w.log).toEqual([`update row ${theirs.id} {"active":true,"role":"employee","title":null}`, 'person emp_quinn']);
    expect(w.saved).toEqual([{ ...off, active: true, role: 'employee' }]);
    expect(told).toEqual({ tone: 'ok', text: `Riley J Quinn is back on the roster. ${PEOPLE_SAVED}` });
  });

  it('offers no finish button after a save the server took as this account’s own repeat', async () => {
    const off = person('emp_old', 'Sam', 'Ortiz', { active: false });
    const repeat = 'The server took this for the change this account made to Sam Ortiz before, which someone else has since put back, and kept the version it holds. Nothing was saved. Another supervisor can make the change from their own account.';
    const w = writes({ person: () => ({ ok: false, changed: false, words: repeat, repeat: true }) });
    const told = await addPeople(w.io, both([off]), [{ firstName: 'Sam', lastName: 'Ortiz', role: 'employee', plan: { kind: 'ask', person: off }, answer: 'back' }], ids());
    expect(told.finish).toBeUndefined();
    expect(told.text).toBe(notInAppWords(['Sam Ortiz'], false));
    expect(told.text).not.toMatch(/to finish/);
    expect(told.why).toMatch(/Another supervisor can make the change/);
  });

  it('says nothing is saved when finishing finds the person in the app already, and says who is no longer on the sign-in roster', async () => {
    const row = rosterRow({ first_name: 'Sam', last_name: 'Ortiz' });
    const w = writes();
    expect(await finishAdding(w.io, both([ortiz], [row]), [{ firstName: 'Sam', lastName: 'Ortiz' }], ids())).toEqual({ tone: 'ok', text: inAppAlready(rowPerson(row), ortiz) });
    expect(inAppAlready(rowPerson(row), ortiz)).toBe('Sam Ortiz is in the app already.');
    expect(await finishAdding(w.io, both([ortiz], []), [{ firstName: 'Lee', lastName: 'Park' }], ids())).toEqual({ tone: 'warn', text: notOnRosterNowWords(['Lee Park']) });
    expect(notOnRosterNowWords(['Lee Park'])).toBe('Lee Park is not on the sign-in roster now, so they were not added to the app’s roster. Load new records, then add them again.');
    expect(w.log).toEqual([]);
  });

  it('says the app’s roster was not changed while it was not loaded, without guessing what it holds', () => {
    expect(notLoadedOffWords('Sam Ortiz')).toBe(
      'The app’s roster is not loaded, so it was not changed. Once the records load, look for Sam Ortiz below the sign-in roster: anyone still on the app’s roster is listed there, with Take off the app’s roster.',
    );
  });
});

/**
 * A roster row says which person in the app it is for (`employee_id`), and from when its account reads that
 * person's time and leave (`person_from`): the server goes by the account, so without the link a crew member's
 * phone does not get their own paid leave. The page writes the link wherever it knows it, and offers it where it
 * is missing. A server from before the two columns sends rows without them, and the page then does none of it.
 */

/** A sign-in row as a server with the link's columns sends it: not linked, unless `over` says so. */
const unlinked = (over: Partial<RosterRow> & Pick<RosterRow, 'first_name' | 'last_name'>) => rosterRow({ employee_id: null, person_from: null, ...over });
const LINKED = { linked: true };
/** Why a write with no signal failed, as it reads inside a sentence: without its last full stop. */
const WHY = NO_SIGNAL.replace(/\.$/, '');
const JOINED = '2026-11-02T15:00:00.000Z';
const sam = { firstName: 'Sam', lastName: 'Ortiz', role: 'employee' as const, plan: { kind: 'new' as const } };

/** A list as the page adds it: each name’s plan is made alone (`planAdd`), with the answer given for it. */
const listOf = (rosters: Rosters, typed: readonly { firstName: string; lastName: string }[], answer?: 'back') =>
  typed.map((t) => ({ ...t, role: 'employee' as const, plan: planAdd(rosters, t), ...(answer ? { answer } : null) }));
const linksOf = (log: readonly string[]) => log.filter((l) => l.startsWith('link'));

describe('linking a sign-in row to its person', () => {
  it('writes the link after the person, in a write of its own', async () => {
    const w = writes({}, LINKED);
    const told = await addPeople(w.io, both([quinn]), [sam], ids('emp_new1'));
    expect(w.log).toEqual(['add rows Sam Ortiz', 'person emp_new1', 'link row-sam-ortiz emp_new1']);
    expect(told).toEqual({ tone: 'ok', text: `Sam Ortiz is on the roster. ${PEOPLE_SAVED}` });
  });

  it('links a pasted list’s rows in one pass, once its people are saved', async () => {
    const w = writes({}, LINKED);
    const list = [sam, { firstName: 'Lee', lastName: 'Park', role: 'supervisor' as const, plan: { kind: 'new' as const } }];
    const told = await addPeople(w.io, both([]), list, ids('emp_1', 'emp_2'));
    expect(w.log).toEqual(['add rows Sam Ortiz, Lee Park', 'person emp_1', 'person emp_2', 'link row-sam-ortiz emp_1', 'link row-lee-park emp_2']);
    expect(told).toEqual({ tone: 'ok', text: `2 people are on the roster. ${PEOPLE_SAVED}` });
  });

  it('links a new row to someone the app has already: the page knows whose it is', async () => {
    const w = writes({}, LINKED);
    const told = await addPeople(w.io, both([ortiz]), [{ ...sam, plan: { kind: 'in_app', person: ortiz } }], ids());
    expect(w.log).toEqual(['add rows Sam Ortiz', 'link row-sam-ortiz emp_ortiz']);
    // Nobody has joined on the row, so no phone has anything new: the words are as they were.
    expect(told).toEqual({ tone: 'ok', text: 'Sam Ortiz is on the roster. In the app already.' });
  });

  it('says the person was added and the link was not when the third write fails, and leaves Link to beside their name', async () => {
    const w = writes({ link: () => new Error(NO_SIGNAL) }, LINKED);
    const told = await addPeople(w.io, both([]), [sam], ids('emp_new1'));
    // The row and the person are in: the failed link undoes neither, and the add is not said to have failed.
    expect(w.log).toEqual(['add rows Sam Ortiz', 'person emp_new1', 'link row-sam-ortiz emp_new1']);
    expect(w.saved.map((p) => p.id)).toEqual(['emp_new1']);
    // Everything typed was written: what is left is the link alone.
    expect(told).toEqual({
      tone: 'warn',
      text: 'Sam Ortiz was added. The sign-in was not linked to them: Could not reach the MineMuster server. Check this computer’s connection, then try again. Use Link to Sam Ortiz beside their name.',
      written: true,
    });
    expect(notLinkedWords('Sam Ortiz', WHY)).toBe(told.text);
    expect(told.finish).toBeUndefined();

    // The row as the page loads it again, that day or any other: nobody has joined on it, and it names nobody. Link to
    // Sam Ortiz is beside it from the row and the person alone; the page keeps nothing about the link that failed.
    const row = unlinked({ first_name: 'Sam', last_name: 'Ortiz' });
    const added = w.saved[0];
    expect(linkOffer([row], row, matchRows([row], [added]).get(row.id), [added])).toEqual(added);
    expect(linkLabel('Sam Ortiz')).toBe('Link to Sam Ortiz');

    // Pressed, it writes the link alone. Nobody has joined on the row, so the page says when the link counts.
    const again = writes({}, LINKED);
    expect(await linkTo(again.io, both([added], [row]), row, added)).toEqual({ tone: 'ok', text: LINKED_UNJOINED });
    expect(again.log).toEqual(['link row-sam-ortiz emp_new1']);
  });

  it('says everything typed was written when only a link is left of an addition, and never when a row or a person is', async () => {
    const list = [sam, { firstName: 'Lee', lastName: 'Park', role: 'employee' as const, plan: { kind: 'new' as const } }];
    // Every row and every person is in, and one link is not: the form that held the names has nothing left to add.
    const oneLeft = writes({ link: (rowId) => (rowId === 'row-lee-park' ? new Error(NO_SIGNAL) : undefined) }, LINKED);
    expect(await addPeople(oneLeft.io, both([]), list, ids('emp_1', 'emp_2'))).toEqual({
      tone: 'warn',
      text: `2 people are on the roster. ${PEOPLE_SAVED} ${notLinkedWords('Lee Park', WHY)}`,
      written: true,
    });
    // With nothing left at all, the tone says so.
    expect(await addPeople(writes({}, LINKED).io, both([]), list, ids('emp_1', 'emp_2'))).toEqual({ tone: 'ok', text: `2 people are on the roster. ${PEOPLE_SAVED}` });
    // A person not saved is typed work still to do, whatever came of the links.
    const missed = writes({ person: (p) => (p.id === 'emp_1' ? undefined : { ok: false, changed: false, words: NO_SIGNAL }), link: () => new Error(NO_SIGNAL) }, LINKED);
    expect((await addPeople(missed.io, both([]), list, ids('emp_1', 'emp_2'))).written).toBeUndefined();
    // And so is a row that did not go in.
    expect((await addPeople(writes({ rows: new Error(NO_SIGNAL) }, LINKED).io, both([]), list, ids('emp_1', 'emp_2'))).written).toBeUndefined();
  });

  it('says when another row names the person already, or the person is gone from the app’s roster', async () => {
    const taken = writes({ link: () => 'taken' }, LINKED);
    expect(await addPeople(taken.io, both([ortiz]), [{ ...sam, plan: { kind: 'in_app', person: ortiz } }], ids())).toEqual({
      tone: 'warn',
      text: 'Sam Ortiz is on the roster. In the app already. Sam Ortiz is already linked to another row on the sign-in roster. A person has one row: unlink the other one first (show the people taken off when it is off the roster), or take off the row that is a mistake.',
      written: true,
    });
    const gone = writes({ link: () => 'no_person' }, LINKED);
    expect(await addPeople(gone.io, both([]), [sam], ids('emp_new1'))).toEqual({
      tone: 'warn',
      text: `Sam Ortiz is on the roster. ${PEOPLE_SAVED} Sam Ortiz is no longer on the app’s roster, so the sign-in was not linked. Load the page again.`,
      written: true,
    });
    expect(linkedElsewhereWords('Sam Ortiz')).toBe('Sam Ortiz is already linked to another row on the sign-in roster. A person has one row: unlink the other one first (show the people taken off when it is off the roster), or take off the row that is a mistake.');
    expect(personGoneWords('Sam Ortiz')).toBe('Sam Ortiz is no longer on the app’s roster, so the sign-in was not linked. Load the page again.');
  });

  it('writes no link, and says nothing of one, against a server that does not have the columns yet', async () => {
    // The rows it hands back for an addition carry no link, so nothing is written after the person.
    const before = writes();
    const told = await addPeople(before.io, both([]), [sam], ids('emp_new1'));
    expect(before.log).toEqual(['add rows Sam Ortiz', 'person emp_new1']);
    expect(told).toEqual({ tone: 'ok', text: `Sam Ortiz is on the roster. ${PEOPLE_SAVED}` });
    // A server that answers the link write with no such column is the same server: nothing is said of it.
    const stale = writes({ link: () => 'no_column' }, LINKED);
    expect(await addPeople(stale.io, both([]), [sam], ids('emp_new1'))).toEqual(told);
    const held = unlinked({ first_name: 'Sam', last_name: 'Ortiz', user_id: 'user-ortiz', claimed_at: JOINED });
    expect(await linkTo(stale.io, both([ortiz], [held]), held, ortiz)).toBeNull();
    expect(stale.log.filter((l) => l.startsWith('link'))).toEqual(['link row-sam-ortiz emp_new1', 'link row-sam-ortiz emp_ortiz']);

    // A row of that server, joined on and with its one person in the app: no Link to, no Show earlier hours, no link to see or undo.
    const row = rosterRow({ first_name: 'Sam', last_name: 'Ortiz', title: 'Crusher', user_id: 'user-ortiz', claimed_at: JOINED });
    expect(linkOffer([row], row, matchRows([row], [ortiz]).get(row.id), [ortiz])).toBeNull();
    expect(earlierHours([ortiz], row, PIT)).toBeNull();
    expect(rowLink([ortiz], row)).toBeNull();
    // Link to, pressed on a page that still showed it, writes nothing there either.
    expect(await linkTo(before.io, both([ortiz], [row]), row, ortiz)).toBeNull();
    expect(before.log).toEqual(['add rows Sam Ortiz', 'person emp_new1']);
    // An unlink that server answers with no such column says nothing.
    expect(await unlink(writes({ unlink: 'no_column' }, LINKED).io, { ...held, employee_id: 'emp_ortiz' })).toBeNull();
    // A changed pair, an addition finished from its row and a request let in on a new row write what they wrote before.
    const change = writes();
    expect(await changeRow(change.io, both([ortiz], [row]), row, { role: 'supervisor' }, 'Sam Ortiz is now a supervisor.')).toEqual({ tone: 'ok', text: `Sam Ortiz is now a supervisor. ${PEOPLE_SAVED}` });
    expect(change.log).toEqual(['person emp_ortiz', `update row ${row.id} {"role":"supervisor"}`]);
    const finish = writes();
    await addToApp(finish.io, both([], [row]), row, planAdd(both([], [row]), rowPerson(row), row.id), undefined, ids('emp_new2'));
    expect(finish.log).toEqual(['person emp_new2']);
    const letIn = writes();
    expect(await letInOnNewRow(letIn.io, both([ortiz], [row]), row, ids())).toEqual({ tone: 'ok', text: 'Sam Ortiz is let in. In the app already.' });
    expect(letIn.log).toEqual([]);
    expect(await linkNewRows(letIn.io, both([ortiz]), [row], [ortiz])).toBeNull();
    expect(letIn.log).toEqual([]);
  });

  it('never links a person whose save failed', async () => {
    const w = writes({ person: (p) => (p.id === 'emp_1' ? undefined : { ok: false, changed: false, words: NO_SIGNAL }) }, LINKED);
    const list = [sam, { firstName: 'Lee', lastName: 'Park', role: 'employee' as const, plan: { kind: 'new' as const } }];
    const told = await addPeople(w.io, both([]), list, ids('emp_1', 'emp_2'));
    expect(w.log).toEqual(['add rows Sam Ortiz, Lee Park', 'person emp_1', 'person emp_2', 'link row-sam-ortiz emp_1']);
    expect(told).toEqual({ tone: 'warn', text: notInAppWords(['Lee Park']), why: NO_SIGNAL, finish: { label: ADD_TO_APP, adds: [{ firstName: 'Lee', lastName: 'Park' }] } });
  });

  it('says both when one person of a list was not saved and another was not linked', async () => {
    const w = writes({ person: (p) => (p.id === 'emp_1' ? undefined : { ok: false, changed: false, words: NO_SIGNAL }), link: () => new Error(NO_SIGNAL) }, LINKED);
    const list = [sam, { firstName: 'Lee', lastName: 'Park', role: 'employee' as const, plan: { kind: 'new' as const } }];
    expect(await addPeople(w.io, both([]), list, ids('emp_1', 'emp_2'))).toEqual({
      tone: 'warn',
      text: notInAppWords(['Lee Park']),
      why: `${NO_SIGNAL} ${notLinkedWords('Sam Ortiz', WHY)}`,
      finish: { label: ADD_TO_APP, adds: [{ firstName: 'Lee', lastName: 'Park' }] },
    });
  });

  it('links a row put back on for someone brought back, and leaves one that names them already', async () => {
    const off = person('emp_quinn', 'Riley J', 'Quinn', { active: false, payrollId: '2001' });
    const theirs = unlinked({ first_name: 'Riley J', last_name: 'Quinn', active: false, user_id: 'user-quinn', claimed_at: JOINED, person_from: JOINED });
    const typed = { firstName: 'Riley', lastName: 'Quinn', role: 'employee' as const };
    const w = writes({}, LINKED);
    const told = await addPeople(w.io, both([off], [theirs]), [{ ...typed, plan: planAdd(both([off], [theirs]), typed), answer: 'back' }], ids());
    expect(w.log).toEqual([`update row ${theirs.id} {"active":true,"role":"employee","title":null}`, 'person emp_quinn', `link ${theirs.id} emp_quinn`]);
    expect(told).toEqual({ tone: 'ok', text: `Riley J Quinn is back on the roster. ${PEOPLE_SAVED}` });
    const named = { ...theirs, employee_id: 'emp_quinn' };
    const again = writes({}, LINKED);
    await addPeople(again.io, both([off], [named]), [{ ...typed, plan: planAdd(both([off], [named]), typed), answer: 'back' }], ids());
    expect(again.log).toEqual([`update row ${named.id} {"active":true,"role":"employee","title":null}`, 'person emp_quinn']);
  });

  it('links a list’s row only to the person the page’s own matching gives it, whichever name comes first', async () => {
    // Riley J Quinn is in the app with no row, and a list names them twice: with the middle initial and without.
    const rosters = both([quinn]);
    const names = [{ firstName: 'Riley', lastName: 'Quinn' }, { firstName: 'Riley J', lastName: 'Quinn' }];
    for (const typed of [names, [...names].reverse()]) {
      const list = listOf(rosters, typed);
      // Each plan is made alone, so each says the app has them already: the same one person.
      expect(list.map((a) => a.plan)).toEqual([{ kind: 'in_app', person: quinn }, { kind: 'in_app', person: quinn }]);
      const w = writes({}, LINKED);
      const told = await addPeople(w.io, rosters, list, ids());
      // Beside each other, the row with their name exactly is theirs and the looser one is nobody’s: only that row is linked.
      expect(w.log).toEqual([`add rows ${typed.map((t) => `${t.firstName} ${t.lastName}`).join(', ')}`, 'link row-riley-j-quinn emp_quinn']);
      // Nothing is said of the row left alone: nobody has joined on it, and the page lists it as not in the app.
      expect(told).toEqual({ tone: 'ok', text: '2 people are on the roster.' });
      const rows = typed.map((t) => unlinked({ first_name: t.firstName, last_name: t.lastName }));
      const match = matchRows(rows, [quinn]);
      expect(match.get('row-riley-j-quinn')).toMatchObject({ kind: 'person', person: quinn });
      expect(match.get('row-riley-quinn')).toEqual({ kind: 'none' });
    }
  });

  it('links one row when two names of a list bring back the same person, whichever comes first', async () => {
    const off = { ...quinn, active: false };
    const names = [{ firstName: 'Riley', lastName: 'Quinn' }, { firstName: 'Riley J', lastName: 'Quinn' }];
    for (const typed of [names, [...names].reverse()]) {
      const list = listOf(both([off]), typed, 'back');
      expect(list.map((a) => a.plan)).toEqual([{ kind: 'ask', person: off }, { kind: 'ask', person: off }]);
      const w = writes({}, LINKED);
      await addPeople(w.io, both([off]), list, ids());
      // They are brought back once for each name, and the one row with their name exactly is linked to them.
      expect(w.log.filter((l) => l.startsWith('person'))).toEqual(['person emp_quinn', 'person emp_quinn']);
      expect(linksOf(w.log)).toEqual(['link row-riley-j-quinn emp_quinn']);
    }

    // Their own row was taken off: both names put that one row back on, and its link is written once.
    const theirs = unlinked({ first_name: 'Riley J', last_name: 'Quinn', active: false, user_id: 'user-quinn', claimed_at: JOINED, person_from: JOINED });
    const held = both([off], [theirs]);
    const onto = listOf(held, [{ firstName: 'Riley', lastName: 'Quinn' }, { firstName: 'Riley J.', lastName: 'Quinn' }], 'back');
    expect(onto.map((a) => a.plan)).toEqual([{ kind: 'ask', person: off }, { kind: 'ask', person: off }]);
    const w = writes({}, LINKED);
    await addPeople(w.io, held, onto, ids());
    expect(linksOf(w.log)).toEqual([`link ${theirs.id} emp_quinn`]);
  });

  it('links no row of a list that someone saved later in the list makes two people’s', async () => {
    // Sam Ortiz Jr is in the app with no row. “Sam Ortiz” fits him alone, until the list’s own Sam Ortiz Sr is in the app too.
    const son = person('emp_son', 'Sam', 'Ortiz Jr');
    const rosters = both([son]);
    const names = [{ firstName: 'Sam', lastName: 'Ortiz' }, { firstName: 'Sam', lastName: 'Ortiz Sr' }];
    for (const typed of [names, [...names].reverse()]) {
      const list = listOf(rosters, typed);
      expect(list.map((a) => a.plan.kind).sort()).toEqual(['in_app', 'new']);
      const w = writes({}, LINKED);
      await addPeople(w.io, rosters, list, ids('emp_sr'));
      // With both in the app the looser row is not one person’s, so it is linked to neither, in either order.
      expect(linksOf(w.log)).toEqual(['link row-sam-ortiz-sr emp_sr']);
      const rows = typed.map((t) => unlinked({ first_name: t.firstName, last_name: t.lastName }));
      expect(matchRows(rows, [son, w.saved[0]]).get('row-sam-ortiz')).toEqual({ kind: 'none' });
    }
  });

  it('links a row that is its person’s only once a later name of the list is saved, and not when that save fails', async () => {
    // Two rows fit Sam Ortiz Jr alone, so neither is his, until Sam Ortiz Sr is in the app and “Sam Ortiz” fits two.
    const son = person('emp_son', 'Sam', 'Ortiz Jr');
    const rosters = both([son]);
    const list = listOf(rosters, [{ firstName: 'Sam', lastName: 'Ortiz Jr.' }, { firstName: 'Sam', lastName: 'Ortiz' }, { firstName: 'Sam', lastName: 'Ortiz Sr' }]);
    expect(list.map((a) => a.plan.kind)).toEqual(['in_app', 'in_app', 'new']);
    const rows = list.map((a) => unlinked({ first_name: a.firstName, last_name: a.lastName }));

    // The father is saved, last of the list. The rows are linked after it, by what was really saved: the first row is the son’s.
    const w = writes({}, LINKED);
    await addPeople(w.io, rosters, list, ids('emp_sr'));
    expect(w.log).toEqual(['add rows Sam Ortiz Jr., Sam Ortiz, Sam Ortiz Sr', 'person emp_sr', 'link row-sam-ortiz-jr- emp_son', 'link row-sam-ortiz-sr emp_sr']);
    const saved = matchRows(rows, [son, w.saved[0]]);
    expect(saved.get('row-sam-ortiz-jr-')).toMatchObject({ kind: 'person', person: son });
    expect(saved.get('row-sam-ortiz')).toEqual({ kind: 'none' });

    // The father is not saved: the app’s roster stays as it was, and by it no row is the son’s.
    const failed = writes({ person: () => ({ ok: false, changed: false, words: NO_SIGNAL }) }, LINKED);
    await addPeople(failed.io, rosters, list, ids('emp_sr'));
    expect(failed.log).toEqual(['add rows Sam Ortiz Jr., Sam Ortiz, Sam Ortiz Sr', 'person emp_sr']);
    expect([...matchRows(rows, [son]).values()]).toEqual([{ kind: 'none' }, { kind: 'none' }, { kind: 'none' }]);
  });

  it('still asks the server when another row names the person already, and leaves a row put back on that another row is written exactly like', async () => {
    // Another row names Sam Ortiz, and the page holds it: the link is still the server’s to refuse, and the page says so.
    const theirs = unlinked({ id: 'row-old', first_name: 'Sam J', last_name: 'Ortiz', active: false, employee_id: 'emp_ortiz' });
    const rosters = both([ortiz], [theirs]);
    const taken = writes({ link: () => 'taken' }, LINKED);
    expect(await addPeople(taken.io, rosters, listOf(rosters, [{ firstName: 'Sam', lastName: 'Ortiz' }]), ids())).toEqual({
      tone: 'warn',
      text: `Sam Ortiz is on the roster. In the app already. ${linkedElsewhereWords('Sam Ortiz')}`,
      written: true,
    });
    expect(linksOf(taken.log)).toEqual(['link row-sam-ortiz emp_ortiz']);

    // Riley J Quinn’s own row is put back on beside a row written exactly like it. The two are both theirs by the
    // page’s matching, and the page cannot tell which is their one row: neither offers Link to while both are on.
    const off = { ...quinn, active: false };
    const own = unlinked({ first_name: 'Riley J', last_name: 'Quinn', active: false, user_id: 'user-quinn', claimed_at: JOINED, person_from: JOINED });
    const twin = unlinked({ id: 'row-twin', first_name: 'Riley J', last_name: 'Quinn' });
    const two = both([off], [own, twin]);
    const w = writes({}, LINKED);
    await addPeople(w.io, two, listOf(two, [{ firstName: 'Riley', lastName: 'Quinn' }], 'back'), ids());
    expect(w.log).toEqual([`update row ${own.id} {"active":true,"role":"employee","title":null}`, 'person emp_quinn']);
    const now = [{ ...own, active: true }, twin];
    for (const row of now) expect(linkOffer(now, row, matchRows(now, [quinn]).get(row.id), [quinn])).toBeNull();
  });

  it('links after the person when an addition is finished from its row, or a request is let in on a new row', async () => {
    const row = unlinked({ first_name: 'Sam', last_name: 'Ortiz', title: 'Crusher' });
    const w = writes({}, LINKED);
    const told = await addToApp(w.io, both([], [row]), row, planAdd(both([], [row]), rowPerson(row), row.id), undefined, ids('emp_new2'));
    expect(w.log).toEqual(['person emp_new2', 'link row-sam-ortiz emp_new2']);
    expect(told).toEqual({ tone: 'ok', text: `Sam Ortiz is on the app’s roster. ${PEOPLE_SAVED}` });

    const finish = writes({}, LINKED);
    expect(await finishAdding(finish.io, both([], [row]), [{ firstName: 'Sam', lastName: 'Ortiz' }], ids('emp_new3'))).toEqual({ tone: 'ok', text: `Sam Ortiz is on the app’s roster. ${PEOPLE_SAVED}` });
    expect(finish.log).toEqual(['person emp_new3', 'link row-sam-ortiz emp_new3']);

    const joined = unlinked({ first_name: 'Lee', last_name: 'Park', user_id: 'user-park', claimed_at: JOINED, person_from: JOINED });
    const letIn = writes({}, LINKED);
    expect(await letInOnNewRow(letIn.io, both([ortiz], [ortizRow, joined]), joined, ids('emp_park'))).toEqual({ tone: 'ok', text: `Lee Park is let in, and on the app’s roster. ${PEOPLE_SAVED}` });
    expect(letIn.log).toEqual(['person emp_park', 'link row-lee-park emp_park']);
    // The app had them already: the link is all there is to write, and the phone that joined on the row gets it.
    const had = writes({}, LINKED);
    expect(await letInOnNewRow(had.io, both([park], [joined]), joined, ids())).toEqual({ tone: 'ok', text: `Lee Park is let in. In the app already. ${PEOPLE_SAVED}` });
    expect(had.log).toEqual(['link row-lee-park emp_park']);
  });

  it('says a link left undone the same way from each of them', async () => {
    const row = unlinked({ first_name: 'Sam', last_name: 'Ortiz', title: 'Crusher' });
    const failing = () => writes({ link: () => new Error(NO_SIGNAL) }, LINKED);
    const half = { tone: 'warn', text: notLinkedWords('Sam Ortiz', WHY) };
    expect(await addToApp(failing().io, both([], [row]), row, planAdd(both([], [row]), rowPerson(row), row.id), undefined, ids('emp_new2'))).toEqual(half);
    expect(await finishAdding(failing().io, both([], [row]), [{ firstName: 'Sam', lastName: 'Ortiz' }], ids('emp_new3'))).toEqual(half);
    const joined = unlinked({ first_name: 'Lee', last_name: 'Park', user_id: 'user-park', claimed_at: JOINED, person_from: JOINED });
    expect(await letInOnNewRow(failing().io, both([], [joined]), joined, ids('emp_park'))).toEqual({
      tone: 'warn',
      text: `Lee Park is let in. ${notLinkedWords('Lee Park', WHY)}`,
    });
    expect(await letInOnNewRow(failing().io, both([park], [joined]), joined, ids())).toEqual({
      tone: 'warn',
      text: `Lee Park is let in. In the app already. The sign-in was not linked to them: ${WHY}. Use Link to Lee Park beside their name.`,
    });
    // Finished for a list: who was saved is said, and who was added but not linked.
    const lark = unlinked({ first_name: 'Bo', last_name: 'Lark' });
    const some = writes({ link: (rowId) => (rowId === lark.id ? new Error(NO_SIGNAL) : undefined) }, LINKED);
    expect(await finishAdding(some.io, both([], [row, lark]), [{ firstName: 'Sam', lastName: 'Ortiz' }, { firstName: 'Bo', lastName: 'Lark' }], ids('emp_a', 'emp_b'))).toEqual({
      tone: 'warn',
      text: `Sam Ortiz is on the app’s roster. ${PEOPLE_SAVED} ${notLinkedWords('Bo Lark', WHY)}`,
    });
    // The people first, then the rows’ links in one pass.
    expect(some.log).toEqual(['person emp_a', 'person emp_b', `link ${row.id} emp_a`, `link ${lark.id} emp_b`]);
  });

  it('links a changed matched pair the same way: the person, the row, then the link', async () => {
    const row = unlinked({ first_name: 'Sam', last_name: 'Ortiz', title: 'Crusher' });
    const w = writes({}, LINKED);
    const told = await changeRow(w.io, both([ortiz], [row]), row, { role: 'supervisor' }, 'Sam Ortiz is now a supervisor.');
    expect(w.log).toEqual(['person emp_ortiz', `update row ${row.id} {"role":"supervisor"}`, `link ${row.id} emp_ortiz`]);
    expect(told).toEqual({ tone: 'ok', text: `Sam Ortiz is now a supervisor. ${PEOPLE_SAVED}` });

    // A change that writes nothing of the person still links their row. Nobody has joined on it, so no phone has anything new.
    const title = writes({}, LINKED);
    expect(await changeRow(title.io, both([ortiz], [row]), row, { title: 'Crusher' }, 'Sam Ortiz’s job title is Crusher now.')).toEqual({ tone: 'ok', text: 'Sam Ortiz’s job title is Crusher now.' });
    expect(title.log).toEqual([`update row ${row.id} {"title":"Crusher"}`, `link ${row.id} emp_ortiz`]);
    // With an account on the row, that account's phone gets the link.
    const joined = { ...row, user_id: 'user-ortiz', claimed_at: JOINED, person_from: JOINED };
    expect(await changeRow(writes({}, LINKED).io, both([ortiz], [joined]), joined, { title: 'Crusher' }, 'Sam Ortiz’s job title is Crusher now.')).toEqual({
      tone: 'ok',
      text: `Sam Ortiz’s job title is Crusher now. ${PEOPLE_SAVED}`,
    });

    // A row put back on is linked to the person it brings back.
    const off = person('emp_old', 'Lee', 'Park', { active: false });
    const offRow = unlinked({ first_name: 'Lee', last_name: 'Park', active: false, user_id: 'user-park', claimed_at: JOINED, person_from: JOINED });
    const back = writes({}, LINKED);
    await changeRow(back.io, both([off], [offRow]), offRow, { active: true }, 'Lee Park is back on the roster.');
    expect(back.log).toEqual(['person emp_old', `update row ${offRow.id} {"active":true}`, `link ${offRow.id} emp_old`]);
  });

  it('links no changed row whose person the page cannot be sure of, and never writes over a link', async () => {
    const row = unlinked({ first_name: 'Sam', last_name: 'Ortiz', title: 'Crusher' });
    const links = async (rosters: Rosters, changed: RosterRow) => {
      const w = writes({}, LINKED);
      await changeRow(w.io, rosters, changed, { title: 'Loader operator' }, 'Done.');
      return w.log.filter((l) => l.startsWith('link'));
    };
    expect(await links(both([ortiz], [row]), row)).toEqual([`link ${row.id} emp_ortiz`]);
    // Linked already, to them or to anyone else.
    for (const employee_id of ['emp_ortiz', 'emp_park']) expect(await links(both([ortiz, park], [{ ...row, employee_id }]), { ...row, employee_id })).toEqual([]);
    // Two rows written alike are both the person's, and the page cannot tell which is their one row.
    expect(await links(both([ortiz], [row, { ...row, id: 'row-twin' }]), row)).toEqual([]);
    // Written alike whatever the capitals: the page's matching takes them for the same name.
    expect(await links(both([ortiz], [row, { ...row, id: 'row-twin', first_name: 'SAM', last_name: 'ortiz' }]), row)).toEqual([]);
    // A twin that was taken off is not in the way.
    expect(await links(both([ortiz], [row, { ...row, id: 'row-twin', active: false }]), row)).toEqual([`link ${row.id} emp_ortiz`]);
    // Nobody in the app is the row's.
    expect(await links(both([park], [row]), row)).toEqual([]);

    // Another row of the company names the person, a row taken off included: that is the server's to refuse, and the page says so.
    const theirs = unlinked({ id: 'row-old', first_name: 'Sam J', last_name: 'Ortiz', active: false, employee_id: 'emp_ortiz' });
    const taken = writes({ link: () => 'taken' }, LINKED);
    expect(await changeRow(taken.io, both([ortiz], [row, theirs]), row, { title: 'Loader operator' }, 'Done.')).toEqual({
      tone: 'warn',
      text: `Done. ${PEOPLE_SAVED} ${linkedElsewhereWords('Sam Ortiz')}`,
    });
    expect(linksOf(taken.log)).toEqual([`link ${row.id} emp_ortiz`]);
  });

  it('says what was not linked after a change, beside the change that was made', async () => {
    const row = unlinked({ first_name: 'Sam', last_name: 'Ortiz', title: 'Crusher' });
    const failing = writes({ link: () => new Error(NO_SIGNAL) }, LINKED);
    expect(await changeRow(failing.io, both([ortiz], [row]), row, { role: 'supervisor' }, 'Sam Ortiz is now a supervisor.')).toEqual({
      tone: 'warn',
      text: `Sam Ortiz is now a supervisor. ${PEOPLE_SAVED} The sign-in was not linked to them: ${WHY}. Use Link to Sam Ortiz beside their name.`,
    });
    const gone = writes({ link: () => 'no_person' }, LINKED);
    expect(await changeRow(gone.io, both([ortiz], [row]), row, { title: 'Crusher' }, 'Sam Ortiz’s job title is Crusher now.')).toEqual({
      tone: 'warn',
      text: `Sam Ortiz’s job title is Crusher now. ${personGoneWords('Sam Ortiz')}`,
    });
  });

  it('offers Link to on every row with no link that exactly one person fits, with or without an account', () => {
    const offer = (rows: RosterRow[], people: Employee[], row: RosterRow) => linkOffer(rows, row, matchRows(rows, people).get(row.id), people);
    const joined = unlinked({ first_name: 'Sam', last_name: 'Ortiz', user_id: 'user-ortiz', claimed_at: JOINED, person_from: JOINED });
    expect(offer([joined], [ortiz, park], joined)).toEqual(ortiz);
    // The page's own matching, and the phone's own rule with it: a row that leaves off the middle initial is theirs.
    const loose = unlinked({ first_name: 'Riley', last_name: 'Quinn', user_id: 'user-quinn', claimed_at: JOINED, person_from: JOINED });
    expect(offer([loose], [quinn], loose)).toEqual(quinn);
    // Nobody has joined on the row: the link is about the row, and a row linked now is ready for the person who joins.
    const open = { ...joined, user_id: null, claimed_at: null, person_from: null };
    expect(offer([open], [ortiz], open)).toEqual(ortiz);
    // Two rows written alike are both the person's, and the page cannot tell which is their one row: neither offers it
    // until the other is taken off.
    const twin = { ...open, id: 'row-twin' };
    expect(offer([open, twin], [ortiz], open)).toBeNull();
    expect(offer([open, twin], [ortiz], twin)).toBeNull();
    expect(offer([open, { ...twin, active: false }], [ortiz], open)).toEqual(ortiz);
    // It is linked already.
    const done = { ...joined, employee_id: 'emp_ortiz' };
    expect(offer([done], [ortiz], done)).toBeNull();
    // Nobody fits, or two people do.
    expect(offer([joined], [park], joined)).toBeNull();
    expect(offer([joined], [ortiz, person('emp_twin', 'Sam', 'Ortiz')], joined)).toBeNull();
    // A name that only fits someone who has a row of their own is not theirs: the father's row is not the son's.
    const son = person('emp_son', 'Sam', 'Ortiz Jr');
    const sonRow = unlinked({ first_name: 'Sam', last_name: 'Ortiz Jr', user_id: 'user-son', claimed_at: JOINED, person_from: JOINED });
    expect(offer([sonRow, joined], [son], joined)).toBeNull();
    expect(offer([sonRow, joined], [son], sonRow)).toEqual(son);
    // A person another row of the company is linked to does not fit, a row taken off included.
    const theirs = unlinked({ id: 'row-old', first_name: 'Sam J', last_name: 'Ortiz', active: false, employee_id: 'emp_ortiz' });
    expect(offer([joined, theirs], [ortiz], joined)).toBeNull();
    // A row taken off offers nothing.
    const off = { ...joined, active: false };
    expect(offer([off], [ortiz], off)).toBeNull();
  });

  it('says why each of two active rows written exactly alike cannot be linked, in place of Link to, and on no other row', () => {
    expect(WRITTEN_ALIKE).toBe(
      'Another row has exactly this name, so this row cannot be linked. Take off the one that is a mistake, or add both people again under fuller names.',
    );
    const says = (rows: RosterRow[], people: Employee[], row: RosterRow) => writtenAlike(row, matchRows(rows, people).get(row.id));
    const offer = (rows: RosterRow[], people: Employee[], row: RosterRow) => linkOffer(rows, row, matchRows(rows, people).get(row.id), people);
    const a = unlinked({ id: 'row-a', first_name: 'Sam', last_name: 'Ortiz', user_id: 'user-a', claimed_at: JOINED, person_from: JOINED });
    const b = unlinked({ id: 'row-b', first_name: 'Sam', last_name: 'Ortiz' });
    // Each of the two, with an account on it or not: the gate links neither, so neither offers Link to.
    for (const row of [a, b]) {
      expect(says([a, b], [ortiz], row)).toBe(true);
      expect(offer([a, b], [ortiz], row)).toBeNull();
    }
    // Written alike as the page's own matching reads a name: capitals do not tell two rows apart.
    const shouted = { ...b, first_name: 'SAM', last_name: 'ORTIZ' };
    expect(says([a, shouted], [ortiz], shouted)).toBe(true);
    // Once one is taken off, the other is the person's alone: it offers Link to, and neither says it.
    const off = { ...b, active: false };
    expect(says([a, off], [ortiz], a)).toBe(false);
    expect(says([a, off], [ortiz], off)).toBe(false);
    expect(offer([a, off], [ortiz], a)).toEqual(ortiz);
    // Not on a row the matcher gives nobody, or two people.
    expect(says([a, b], [park], a)).toBe(false);
    expect(says([a, b], [ortiz, person('emp_twin', 'Sam', 'Ortiz')], a)).toBe(false);
    // Two rows that only fit the person, written alike, are nobody's by the page's own matching: not said either.
    const loose = [unlinked({ id: 'row-c', first_name: 'Riley', last_name: 'Quinn' }), unlinked({ id: 'row-d', first_name: 'Riley', last_name: 'Quinn' })];
    expect(says(loose, [quinn], loose[0])).toBe(false);
    // Not on a linked row; the other of the two, which names nobody, still says it.
    const named = { ...a, employee_id: 'emp_ortiz' };
    expect(says([named, b], [ortiz], named)).toBe(false);
    expect(says([named, b], [ortiz], b)).toBe(true);
    // Nor on rows from a server without the column: the page says nothing of linking there.
    const before = [rosterRow({ id: 'row-a', first_name: 'Sam', last_name: 'Ortiz' }), rosterRow({ id: 'row-b', first_name: 'Sam', last_name: 'Ortiz' })];
    expect(says(before, [ortiz], before[0])).toBe(false);
  });

  it('says why an active row whose one person is linked from a row taken off cannot be linked, in place of Link to, and on no other row', () => {
    expect(linkHeldOffWords('Sam Ortiz')).toBe(
      'A row taken off is linked to Sam Ortiz, so this row cannot be linked. To link it, show the people taken off, then Unlink that row.',
    );
    const held = (rows: RosterRow[], people: Employee[], row: RosterRow) => linkHeldOff(rows, row, matchRows(rows, people).get(row.id));
    const offer = (rows: RosterRow[], people: Employee[], row: RosterRow) => linkOffer(rows, row, matchRows(rows, people).get(row.id), people);
    // Sam Ortiz's old row was taken off and still names them. The server keeps one row to a person, rows taken off
    // included, so the row they are on now cannot be linked: it says why, with an account on it or not.
    const old = unlinked({ id: 'row-old', first_name: 'Sam J', last_name: 'Ortiz', active: false, user_id: 'user-old', claimed_at: JOINED, person_from: JOINED, employee_id: 'emp_ortiz' });
    const now = unlinked({ first_name: 'Sam', last_name: 'Ortiz', user_id: 'user-ortiz', claimed_at: JOINED, person_from: JOINED });
    expect(held([now, old], [ortiz], now)).toEqual(ortiz);
    expect(offer([now, old], [ortiz], now)).toBeNull();
    const open = { ...now, user_id: null, claimed_at: null, person_from: null };
    expect(held([open, old], [ortiz], open)).toEqual(ortiz);
    // The person is the one the page's own matching gives the row, as Link to names them, not the row's own name.
    const loose = unlinked({ first_name: 'Riley', last_name: 'Quinn', user_id: 'user-quinn', claimed_at: JOINED, person_from: JOINED });
    const quinnOld = unlinked({ id: 'row-quinn-old', first_name: 'R J', last_name: 'Quinn', active: false, employee_id: 'emp_quinn' });
    expect(held([loose, quinnOld], [quinn], loose)).toEqual(quinn);
    // Once the row taken off is unlinked, the row says nothing of it and offers Link to.
    const freed = { ...old, employee_id: null };
    expect(held([now, freed], [ortiz], now)).toBeNull();
    expect(offer([now, freed], [ortiz], now)).toEqual(ortiz);
    // A row taken off that names someone else is nothing to this row.
    const elsewhere = { ...old, employee_id: 'emp_park' };
    expect(held([now, elsewhere], [ortiz, park], now)).toBeNull();
    // Not when an active row holds the link: put back on, the old row is the one that names them.
    expect(held([now, { ...old, active: true }], [ortiz], now)).toBeNull();
    // Not on a row the matching gives nobody, or two people.
    expect(held([now, old], [park], now)).toBeNull();
    expect(held([now, old], [ortiz, person('emp_twin', 'Sam', 'Ortiz')], now)).toBeNull();
    // Not on either of two rows written alike: each says why in its own words (`WRITTEN_ALIKE`).
    const twin = { ...open, id: 'row-twin' };
    for (const row of [now, twin]) {
      expect(held([now, twin, old], [ortiz], row)).toBeNull();
      expect(writtenAlike(row, matchRows([now, twin, old], [ortiz]).get(row.id))).toBe(true);
    }
    // Not on a linked row, nor on the row taken off itself.
    const linkedNow = { ...now, employee_id: 'emp_ortiz' };
    expect(held([linkedNow, freed], [ortiz], linkedNow)).toBeNull();
    expect(held([now, old], [ortiz], old)).toBeNull();
    // Nor on rows from a server without the column: the page says nothing of linking there.
    const before = [rosterRow({ first_name: 'Sam', last_name: 'Ortiz' }), rosterRow({ id: 'row-old', first_name: 'Sam J', last_name: 'Ortiz', active: false })];
    expect(held(before, [ortiz], before[0])).toBeNull();
  });

  it('writes only the link from Link to, and says so in the page’s own words', async () => {
    const row = unlinked({ first_name: 'Sam', last_name: 'Ortiz', user_id: 'user-ortiz', claimed_at: JOINED, person_from: JOINED });
    const held = both([ortiz], [row]);
    const w = writes({}, LINKED);
    expect(await linkTo(w.io, held, row, ortiz)).toEqual({ tone: 'ok', text: PEOPLE_SAVED });
    expect(w.log).toEqual([`link ${row.id} emp_ortiz`]);
    expect(await linkTo(writes({ link: () => 'taken' }, LINKED).io, held, row, ortiz)).toEqual({ tone: 'bo', text: linkedElsewhereWords('Sam Ortiz') });
    expect(await linkTo(writes({ link: () => 'no_person' }, LINKED).io, held, row, ortiz)).toEqual({ tone: 'bo', text: personGoneWords('Sam Ortiz') });
    // Any other failure, as the page words a failed write.
    expect(await linkTo(writes({ link: () => new Error(NO_SIGNAL) }, LINKED).io, held, row, ortiz)).toEqual({ tone: 'bo', text: NO_SIGNAL });

    // On a row nobody has joined on, no phone has anything new yet: the page says when the link counts.
    const open = { ...row, user_id: null, claimed_at: null, person_from: null };
    expect(await linkTo(writes({}, LINKED).io, both([ortiz], [open]), open, ortiz)).toEqual({ tone: 'ok', text: LINKED_UNJOINED });
    expect(LINKED_UNJOINED).toBe('Saved. It counts once someone joins on this row.');
  });

  it('says the row was linked since this page loaded it when the guard wrote nothing, never that the change failed, and never points to Link to', async () => {
    expect(LINKED_SINCE).toBe('The sign-in was not linked: the row was linked since this page loaded it. Load the page again to see to whom.');
    // Another supervisor linked the row after this page loaded it, and the write's guard wrote nothing over it.
    const since = () => writes({ link: () => 'linked_since' }, LINKED);
    const row = unlinked({ first_name: 'Sam', last_name: 'Ortiz', user_id: 'user-ortiz', claimed_at: JOINED, person_from: JOINED });
    const open = unlinked({ first_name: 'Sam', last_name: 'Ortiz' });
    const joined = unlinked({ first_name: 'Lee', last_name: 'Park', user_id: 'user-park', claimed_at: JOINED, person_from: JOINED });
    const told = [
      // Link to.
      await linkTo(since().io, both([ortiz], [row]), row, ortiz),
      // An addition, a change, an addition finished from its row, a request let in on a new row and rows put on for
      // people the app has: each was made, and the link alone was not, which is not this page's to write now.
      await addPeople(since().io, both([]), [sam], ids('emp_new1')),
      await changeRow(since().io, both([ortiz], [row]), row, { role: 'supervisor' }, 'Sam Ortiz is now a supervisor.'),
      await addToApp(since().io, both([], [open]), open, planAdd(both([], [open]), rowPerson(open), open.id), undefined, ids('emp_new2')),
      await letInOnNewRow(since().io, both([], [joined]), joined, ids('emp_park')),
      await linkNewRows(since().io, both([ortiz]), [open], [ortiz]),
    ];
    expect(told).toEqual([
      { tone: 'warn', text: LINKED_SINCE },
      { tone: 'warn', text: `Sam Ortiz is on the roster. ${PEOPLE_SAVED} ${LINKED_SINCE}`, written: true },
      { tone: 'warn', text: `Sam Ortiz is now a supervisor. ${PEOPLE_SAVED} ${LINKED_SINCE}` },
      { tone: 'warn', text: `Sam Ortiz is on the app’s roster. ${PEOPLE_SAVED} ${LINKED_SINCE}` },
      { tone: 'warn', text: `Lee Park is let in, and on the app’s roster. ${PEOPLE_SAVED} ${LINKED_SINCE}` },
      { tone: 'warn', text: LINKED_SINCE },
    ]);
    for (const said of told) expect(said?.text).not.toMatch(/Link to|not saved|did not work|was added/i);
  });

  it('writes no link from Link to that the page’s own matching does not give the row, nor on either of two rows written alike', async () => {
    const row = unlinked({ first_name: 'Sam', last_name: 'Ortiz' });
    // By the rosters as the page holds them the row is nobody’s, another person’s, or two people’s.
    const never = writes({}, LINKED);
    expect(await linkTo(never.io, both([park], [row]), row, ortiz)).toBeNull();
    expect(await linkTo(never.io, both([ortiz], [row]), row, park)).toBeNull();
    expect(await linkTo(never.io, both([ortiz, person('emp_twin', 'Sam', 'Ortiz')], [row]), row, ortiz)).toBeNull();
    // Nor over a link, nor on a row taken off.
    const named = { ...row, employee_id: 'emp_park' };
    expect(await linkTo(never.io, both([ortiz], [named]), named, ortiz)).toBeNull();
    const off = { ...row, active: false };
    expect(await linkTo(never.io, both([ortiz], [off]), off, ortiz)).toBeNull();
    // Two rows written alike are both the person’s, and the page cannot tell which is their one row: pressed on either, it links neither.
    const twin = { ...row, id: 'row-twin' };
    expect(await linkTo(never.io, both([ortiz], [row, twin]), twin, ortiz)).toBeNull();
    expect(await linkTo(never.io, both([ortiz], [row, twin]), row, ortiz)).toBeNull();
    expect(never.log).toEqual([]);
  });

  it('links the rows made for people the app has already, each to its own person', async () => {
    const rows = [unlinked({ first_name: 'Sam', last_name: 'Ortiz' }), unlinked({ first_name: 'Lee', last_name: 'Park' })];
    const w = writes({}, LINKED);
    expect(await linkNewRows(w.io, both([ortiz, park]), rows, [ortiz, park])).toBeNull();
    expect(w.log).toEqual(['link row-sam-ortiz emp_ortiz', 'link row-lee-park emp_park']);
    const failing = writes({ link: (rowId) => (rowId === 'row-lee-park' ? new Error(NO_SIGNAL) : undefined) }, LINKED);
    expect(await linkNewRows(failing.io, both([ortiz, park]), rows, [ortiz, park])).toEqual({ tone: 'warn', text: notLinkedWords('Lee Park', WHY) });
    // Two people of one name got two rows written alike: which row is whose is not guessed.
    const twins = [person('emp_a', 'Lee', 'Park'), person('emp_b', 'Lee', 'Park')];
    const alike = [unlinked({ id: 'row-a', first_name: 'Lee', last_name: 'Park' }), unlinked({ id: 'row-b', first_name: 'Lee', last_name: 'Park' })];
    const none = writes({}, LINKED);
    expect(await linkNewRows(none.io, both(twins), alike, twins)).toBeNull();
    // Nor is the one row made for one of the two: by the page's own matching it is not one person's.
    expect(await linkNewRows(none.io, both(twins), [alike[0]], [twins[0]])).toBeNull();
    expect(none.log).toEqual([]);
    // A row for someone another row of the company names already is the server's to refuse, and the page says so.
    const theirs = unlinked({ id: 'row-old', first_name: 'Sam J', last_name: 'Ortiz', active: false, employee_id: 'emp_ortiz' });
    const taken = writes({ link: () => 'taken' }, LINKED);
    expect(await linkNewRows(taken.io, both([ortiz], [theirs]), [rows[0]], [ortiz])).toEqual({ tone: 'warn', text: linkedElsewhereWords('Sam Ortiz') });
    expect(taken.log).toEqual(['link row-sam-ortiz emp_ortiz']);
  });
});

const CHANGED ='Changing the roster did not work: it was not found. Someone may have changed it. Reload the page.';

/**
 * A stand-in for the server itself: it holds the sign-in rows and the people as the page's writes leave them, keeps
 * one row to a person, takes a link only onto a row that names nobody and only for a person the company has, and can
 * refuse to save people. `links` is every link it took, in order.
 */
function serverOf(rows: readonly RosterRow[], people: readonly Employee[], refuseSave: (person: Employee, nth: number) => boolean = () => false) {
  const state = { rows: rows.map((r) => ({ ...r })), people: people.map((p) => ({ ...p })) };
  const links: { row: string; person: string }[] = [];
  let saves = 0;
  let made = 0;
  const io: PeopleWrites = {
    savePerson: async (p) => {
      saves += 1;
      if (refuseSave(p, saves)) return { ok: false, changed: false, words: NO_SIGNAL };
      state.people = [...state.people.filter((e) => e.id !== p.id), { ...p }];
      return { ok: true };
    },
    addRows: async (add) => {
      const out = add.map((r) => unlinked({ id: `row-new-${++made}`, first_name: r.firstName, last_name: r.lastName, title: r.title ?? null, role: r.role }));
      state.rows.push(...out.map((r) => ({ ...r })));
      return out;
    },
    updateRow: async (id, patch) => {
      state.rows = state.rows.map((r) => (r.id === id ? { ...r, ...patch } : r));
    },
    deleteRow: async (id) => {
      state.rows = state.rows.filter((r) => r.id !== id);
    },
    linkRow: async (rowId, personId) => {
      const row = state.rows.find((r) => r.id === rowId);
      if (!row || row.employee_id !== null) throw new Error(CHANGED);
      if (state.rows.some((r) => r.employee_id === personId)) return 'taken';
      // A person the company has: someone taken off the app's roster is still one.
      if (!state.people.some((e) => e.id === personId)) return 'no_person';
      row.employee_id = personId;
      links.push({ row: rowId, person: personId });
      return 'linked';
    },
    unlinkRow: async (rowId, employeeId) => {
      const row = state.rows.find((r) => r.id === rowId && r.employee_id === employeeId);
      if (!row) throw new Error(CHANGED);
      row.employee_id = null;
      return 'unlinked';
    },
    clearFrom: async () => {},
  };
  /** Both rosters as the page reads them now. */
  const read = (): Rosters => ({ people: state.people.map((p) => ({ ...p })), named: [], rows: state.rows.map((r) => ({ ...r })) });
  /** What the page's own matcher says of a row over the rosters as they are now: the person's id, with ", shared" when another active row is written exactly like it. */
  const saysOf = (rowId: string) => {
    const match = realMatch(state.rows, state.people).get(rowId);
    return match?.kind === 'person' ? `${match.person.id}${match.shared ? ', shared' : ''}` : match?.kind ?? 'no such row';
  };
  /**
   * Whom a phone joined on a row takes its sign-in for, by the phone's own rule (`signInPerson`) over everyone in the
   * app as they are now, taken off or not: the person's id, or nobody.
   */
  const phoneSays = (rowId: string) => {
    const row = state.rows.find((r) => r.id === rowId);
    const own = row ? signInPerson(state.people, { role: row.role, name: rowPerson(row) }) : null;
    return own?.ok ? own.person.id : 'nobody';
  };
  return { io, state, links, read, saysOf, phoneSays };
}

describe('the one gate every link goes through', () => {
  const off = { ...quinn, active: false };

  it('links only the row that is theirs when a list that brings one person back is finished after its saves failed', async () => {
    const names = [{ firstName: 'Riley', lastName: 'Quinn' }, { firstName: 'Riley J', lastName: 'Quinn' }];
    for (const typed of [names, [...names].reverse()]) {
      // Both names bring Riley J Quinn back, and no save gets through: the rows are in, and the person is not.
      const first = serverOf([], [off], () => true);
      const told = await addPeople(first.io, first.read(), listOf(both([off]), typed, 'back'), ids());
      expect(first.links).toEqual([]);
      expect(told.finish?.adds).toEqual(typed.map((t) => ({ ...t, answer: 'back' })));

      // The page reads the roster again, and Add to the app’s roster is pressed with the signal back.
      const second = serverOf(first.state.rows, [off]);
      await finishAdding(second.io, second.read(), told.finish!.adds, ids());
      // One link, onto the row with their name exactly, which is the row the page’s own matching gives them.
      const exact = second.state.rows.find((r) => r.first_name === 'Riley J')!;
      const loose = second.state.rows.find((r) => r.first_name === 'Riley')!;
      expect(second.links).toEqual([{ row: exact.id, person: 'emp_quinn' }]);
      expect(second.saysOf(exact.id)).toBe('emp_quinn');
      expect(second.saysOf(loose.id)).toBe('none');
      expect(loose.employee_id).toBeNull();
    }
  });

  it('links no row from its own Add to the app’s roster while another row has the person’s exact name', async () => {
    const loose = unlinked({ first_name: 'Riley', last_name: 'Quinn' });
    const exact = unlinked({ first_name: 'Riley J', last_name: 'Quinn' });
    const server = serverOf([loose, exact], [off]);
    const rosters = server.read();
    // Neither row is anyone’s while Riley J Quinn is off the app’s roster, so each is listed with Add to the app’s roster.
    expect(notInApp(rosters.rows, rosters.people).map((r) => r.id)).toEqual([loose.id, exact.id]);
    const plan = planAdd(rosters, rowPerson(loose), loose.id);
    expect(plan).toEqual({ kind: 'ask', person: off });
    // Brought back from the looser row’s button. With them in the app, the row with their exact name is theirs, not this one.
    const told = await addToApp(server.io, rosters, loose, plan, 'back', ids());
    expect(told).toEqual({ tone: 'ok', text: `Riley Quinn is on the app’s roster. ${PEOPLE_SAVED}` });
    expect(server.links).toEqual([]);
    expect(server.saysOf(loose.id)).toBe('none');
    // Link to is beside the row that is theirs, and not beside the one that is nobody’s.
    const now = server.read();
    const match = matchRows(now.rows, now.people);
    expect(linkOffer(now.rows, now.rows[1], match.get(exact.id), now.people)).toMatchObject({ id: 'emp_quinn' });
    expect(linkOffer(now.rows, now.rows[0], match.get(loose.id), now.people)).toBeNull();
  });

  it('links no row put back on while another row is written exactly like it, nor either of them from Link to', async () => {
    const own = unlinked({ first_name: 'Riley J', last_name: 'Quinn', active: false, user_id: 'user-quinn', claimed_at: JOINED, person_from: JOINED });
    const twin = unlinked({ id: 'row-twin', first_name: 'Riley J', last_name: 'Quinn' });
    const server = serverOf([own, twin], [off]);
    const told = await changeRow(server.io, server.read(), own, { active: true }, 'Riley J Quinn is back on the roster.');
    // The person is back and the row is on: only the link waits, until one of the two rows is taken off.
    expect(told).toEqual({ tone: 'ok', text: `Riley J Quinn is back on the roster. ${PEOPLE_SAVED}` });
    expect(server.state.people).toMatchObject([{ id: 'emp_quinn', active: true }]);
    expect(server.links).toEqual([]);
    expect(server.saysOf(own.id)).toBe('emp_quinn, shared');
    const now = server.read();
    const match = matchRows(now.rows, now.people);
    // Neither offers Link to, and pressed beside the row their account is on it links nothing: the page cannot tell which is their one row.
    for (const row of now.rows) expect(linkOffer(now.rows, row, match.get(row.id), now.people)).toBeNull();
    expect(await linkTo(server.io, now, now.rows[0], now.people[0])).toBeNull();
    expect(server.links).toEqual([]);

    // Without the twin, the row put back on is linked to the person it brings back.
    const alone = serverOf([own], [off]);
    await changeRow(alone.io, alone.read(), own, { active: true }, 'Riley J Quinn is back on the roster.');
    expect(alone.links).toEqual([{ row: own.id, person: 'emp_quinn' }]);
  });

  it('links neither of two rows written exactly alike from Link to either, and offers it once the other is taken off', async () => {
    // Two active rows written exactly alike, each held by an account, and one Sam Ortiz in the app: the page cannot
    // tell which account is theirs, and the link decides whose hours and paid leave an account reads.
    const a = unlinked({ id: 'row-a', first_name: 'Sam', last_name: 'Ortiz', user_id: 'user-a', claimed_at: JOINED, person_from: JOINED });
    const b = unlinked({ id: 'row-b', first_name: 'Sam', last_name: 'Ortiz', user_id: 'user-b', claimed_at: JOINED, person_from: JOINED });
    const server = serverOf([a, b], [ortiz]);
    const now = server.read();
    expect(server.saysOf(b.id)).toBe('emp_ortiz, shared');
    // Neither row offers Link to.
    const match = matchRows(now.rows, now.people);
    for (const row of now.rows) expect(linkOffer(now.rows, row, match.get(row.id), now.people)).toBeNull();
    // Link to, pressed on either all the same, goes through the gate like every link: nothing is written, nothing is said.
    expect(await linkTo(server.io, now, now.rows[1], ortiz)).toBeNull();
    expect(await linkTo(server.io, now, now.rows[0], ortiz)).toBeNull();
    expect(server.links).toEqual([]);

    // The row that is not theirs is taken off: the other is theirs alone, offers Link to, and is linked when it is pressed.
    expect(await takeOff(server.io, now, now.rows[0], 'Sam Ortiz is off the roster.')).toEqual({ tone: 'ok', text: `Sam Ortiz is off the roster. ${sharedRowWords('Sam Ortiz')}` });
    const after = server.read();
    const left = after.rows.find((r) => r.id === b.id)!;
    const offer = linkOffer(after.rows, left, matchRows(after.rows, after.people).get(b.id), after.people);
    expect(offer).toMatchObject({ id: 'emp_ortiz' });
    expect(await linkTo(server.io, after, left, offer!)).toEqual({ tone: 'ok', text: PEOPLE_SAVED });
    expect(server.links).toEqual([{ row: b.id, person: 'emp_ortiz' }]);
  });

  it('runs the page’s own matcher once to link a list, whatever its length: 300 names onto a roster of 300 as 3 onto 3', async () => {
    const PLAN = [['Sam', 'Ortiz'], ['Riley J', 'Quinn'], ['Bo', 'Lark'], ['Ana', 'Diaz'], ['Avery', 'Quill'], ['Lee', 'Park']];
    // Made-up ways of writing the plan’s six people, no two alike: “Sam Ortiz 6”, “Riley J Quinn 7” and so on.
    const nameAt = (i: number) => ({ firstName: PLAN[i % 6][0], lastName: `${PLAN[i % 6][1]} ${i}` });
    const runsFor = async (count: number) => {
      const there = Array.from({ length: count }, (_, i) => nameAt(1000 + i));
      const people = there.map((n, i) => person(`emp_old${i}`, n.firstName, n.lastName));
      const rows = there.map((n, i) => unlinked({ id: `row-old-${i}`, first_name: n.firstName, last_name: n.lastName, employee_id: `emp_old${i}` }));
      const server = serverOf(rows, people);
      const list = Array.from({ length: count }, (_, i) => ({ ...nameAt(i), role: 'employee' as const, plan: { kind: 'new' as const } }));
      let made = 0;
      const rosters = server.read();
      matcher.runs = 0;
      const told = await addPeople(server.io, rosters, list, keptIds(() => `emp_new${++made}`));
      const runs = matcher.runs;
      expect(told).toEqual({ tone: 'ok', text: `${count} people are on the roster. ${PEOPLE_SAVED}` });
      // Every row of the list is linked, each to the person the matcher gives it.
      const now = realMatch(server.state.rows, server.state.people);
      expect(server.links).toHaveLength(count);
      expect(server.links.filter((l) => {
        const got = now.get(l.row);
        return got?.kind === 'person' && got.person.id === l.person && !got.shared;
      })).toHaveLength(count);
      return runs;
    };
    expect(await runsFor(3)).toBe(1);
    expect(await runsFor(300)).toBe(1);
  });

  it('never writes a link, over many made-up lists and what is done after them, that the matcher or the phone’s own rule over the rosters it left contradicts', async () => {
    // A seeded generator (mulberry32), so that a failure can be run again from its seed.
    const seeded = (seed: number) => {
      let a = seed >>> 0;
      return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    };
    // Ways of writing two of the plan’s made-up people: with and without the middle initial, a full stop, capitals,
    // a Jr, a Sr and a III, and the initial put first.
    const NAMES: [string, string][] = [
      ['Riley J', 'Quinn'], ['Riley', 'Quinn'], ['Riley J.', 'Quinn'], ['RILEY J', 'Quinn'], ['Riley J', 'Quinn Jr'], ['Riley', 'Quinn Jr'],
      ['Riley', 'Quinn Sr'], ['Riley J', 'Quinn Sr'], ['Riley', 'Quinn III'], ['J Riley', 'Quinn'], ['Sam', 'Ortiz'], ['Sam', 'Ortiz Jr'], ['Sam J', 'Ortiz'],
    ];
    // Two people of one name among them.
    const PEOPLE: [string, string, string][] = [
      ['emp_a', 'Riley J', 'Quinn'], ['emp_b', 'Riley', 'Quinn'], ['emp_c', 'Riley J', 'Quinn Jr'], ['emp_d', 'Riley', 'Quinn Sr'],
      ['emp_e', 'Riley J', 'Quinn III'], ['emp_f', 'Sam', 'Ortiz Jr'], ['emp_g', 'Sam', 'Ortiz'], ['emp_h', 'Riley J', 'Quinn'],
    ];
    const bad: string[] = [];
    let lists = 0;
    let written = 0;
    let fromLists = 0;
    for (let seed = 1; seed <= 5000; seed++) {
      const r = seeded(seed);
      const pick = <T,>(list: readonly T[]) => list[Math.floor(r() * list.length)];
      const people = PEOPLE.flatMap(([id, firstName, lastName]) => {
        const x = r();
        return x < 0.5 ? [] : [person(id, firstName, lastName, { active: x < 0.85 })];
      });
      const named = new Set<string>();
      const rows = NAMES.flatMap(([first_name, last_name], i) => {
        if (r() < 0.7) return [];
        const user_id = r() < 0.5 ? `user-${i}` : null;
        const whose = r() < 0.2 && people.length ? pick(people).id : null;
        const employee_id = whose && !named.has(whose) ? whose : null;
        if (employee_id) named.add(employee_id);
        return [unlinked({ id: `row-old-${i}`, first_name, last_name, active: r() < 0.6, user_id, claimed_at: user_id ? JOINED : null, person_from: user_id ? JOINED : null, employee_id })];
      });
      const failing = r();
      const failAt = 1 + Math.floor(r() * 4);
      const server = serverOf(rows, people, (_p, nth) => (failing < 0.55 ? false : failing < 0.8 ? nth === failAt : nth >= failAt && nth < failAt + 3));
      let made = 0;
      const kept = keptIds(() => `emp_new${++made}`);
      const answer = () => (r() < 0.75 ? ('back' as const) : ('new' as const));
      /**
       * After each thing the page does: every link it wrote is the matcher’s, over the two rosters as that left them,
       * and the phone’s: a phone joined on the row takes its sign-in for that person by its own rule, which goes over
       * everyone, people taken off included.
       */
      let seen = 0;
      const check = (did: string) => {
        const now = realMatch(server.state.rows, server.state.people);
        for (const link of server.links.slice(seen)) {
          written += 1;
          if (did.startsWith('the list')) fromLists += 1;
          const got = now.get(link.row);
          const phone = server.phoneSays(link.row);
          if (got?.kind === 'person' && got.person.id === link.person && !got.shared && phone === link.person) continue;
          bad.push(`seed ${seed}, ${did}: ${link.row} was linked to ${link.person}; the matcher says ${server.saysOf(link.row)}, and the phone ${phone}`);
        }
        seen = server.links.length;
      };

      // A list is pasted and added: one to four names, each written its own way, none twice.
      let rosters = server.read();
      const count = 1 + Math.floor(r() * 4);
      const typed: [string, string][] = [];
      for (const name of [...NAMES].sort(() => r() - 0.5)) {
        if (typed.length === count) break;
        if (!typed.some(([f, l]) => f.toLowerCase() === name[0].toLowerCase() && l.toLowerCase() === name[1].toLowerCase())) typed.push(name);
      }
      const adding = typed.map(([firstName, lastName]) => {
        const name = { firstName, lastName, role: 'employee' as const };
        const plan = planAdd(rosters, name);
        return { ...name, plan, ...(plan.kind === 'ask' ? { answer: answer() } : null) };
      });
      if (adding.some((a) => a.plan.kind === 'refused')) continue;
      lists += 1;
      const told = await addPeople(server.io, rosters, adding, kept);
      check('the list added');
      // What it left half done is finished from its button, on the page as it reads the rosters again.
      if (told.finish) {
        await finishAdding(server.io, server.read(), told.finish.adds, kept);
        check('the list finished');
      }
      // Rows nobody in the app is for are added to the app’s roster, each from its own button.
      for (const row of notInApp(server.read().rows, server.read().people).slice(0, 2)) {
        rosters = server.read();
        const plan = planAdd(rosters, rowPerson(row), row.id);
        if (plan.kind === 'refused') continue;
        await addToApp(server.io, rosters, row, plan, plan.kind === 'ask' ? answer() : undefined, kept);
        check(`${row.id} added to the app’s roster`);
      }
      // A row taken off is put back on, and a row is given a job title.
      rosters = server.read();
      const back = rosters.rows.find((row) => !row.active);
      if (back) {
        await changeRow(server.io, rosters, back, { active: true }, 'Back.');
        check(`${back.id} put back on`);
      }
      rosters = server.read();
      const changed = rosters.rows.find((row) => row.active);
      if (changed) {
        await changeRow(server.io, rosters, changed, { title: 'Crusher' }, 'Changed.');
        check(`${changed.id} changed`);
      }
      // People in the app with no row are put on the sign-in roster.
      rosters = server.read();
      const missing = phonesNotOnRoster([...rosters.people], rosters.rows);
      if (missing.length) {
        const rowsMade = await server.io.addRows(missing.map((e) => ({ firstName: e.firstName, lastName: e.lastName, title: e.title, role: e.role })));
        await linkNewRows(server.io, rosters, rowsMade, missing);
        check('people put on the sign-in roster');
      }
      // Link to is pressed wherever the page offers it, and is held to the same rule as every other link.
      for (const { id } of server.read().rows) {
        rosters = server.read();
        const row = rosters.rows.find((x) => x.id === id)!;
        const offer = linkOffer(rosters.rows, row, matchRows(rosters.rows, rosters.people).get(id), rosters.people);
        if (!offer) continue;
        await linkTo(server.io, rosters, row, offer);
        check(`Link to pressed on ${id}`);
      }
    }
    expect({ contradictions: bad.length, first: bad.slice(0, 5) }).toEqual({ contradictions: 0, first: [] });
    // The generator does reach the gate: lists are added, and links written by the lists themselves and after them, in their thousands.
    expect(lists).toBeGreaterThan(1500);
    expect(fromLists).toBeGreaterThan(2000);
    expect(written).toBeGreaterThan(5000);
  });
});

describe('a link only where the phone’s own rule gives the row that person', () => {
  /**
   * Sam Ortiz was taken off the app’s roster, and Sam Ortiz Jr is in the app. A phone joined on a row “Sam Ortiz”
   * takes its sign-in for Sam Ortiz, by his exact name, since its rule (`signInPerson`) goes over everyone, people
   * taken off included. The page’s own matching leaves people taken off out, and gives that row the son: a link there
   * would give the account on it the son’s hours and punch locations.
   */
  const father = person('emp_ortiz', 'Sam', 'Ortiz', { active: false });
  const son = person('emp_son', 'Sam', 'Ortiz Jr');
  const onRow = unlinked({ first_name: 'Sam', last_name: 'Ortiz', user_id: 'user-ortiz', claimed_at: JOINED, person_from: JOINED });
  /** What the page shows where Link to would be, over the rosters as they are. */
  const offered = (rosters: Rosters, row: RosterRow) => {
    const match = matchRows(rosters.rows, rosters.people).get(row.id);
    return { link: linkOffer(rosters.rows, row, match, rosters.people)?.id ?? null, says: takenOffSameName(rosters.rows, row, match, rosters.people) };
  };

  it('(a) writes no link after a change of title on an unlinked row the phone takes for someone taken off', async () => {
    const server = serverOf([onRow], [father, son]);
    // The page’s own matching and the phone disagree about whose the row is.
    expect(server.saysOf(onRow.id)).toBe('emp_son');
    expect(server.phoneSays(onRow.id)).toBe('emp_ortiz');
    await changeRow(server.io, server.read(), onRow, { title: 'Crusher' }, 'Sam Ortiz’s job title is Crusher now.');
    expect(server.links).toEqual([]);
    expect(server.state.rows[0].employee_id).toBeNull();
    // Link to is not offered beside the row: in its place, it says why.
    const now = server.read();
    expect(offered(now, now.rows[0])).toEqual({ link: null, says: true });
    // Pressed on a page that still showed it, Link to goes through the gate and writes nothing either.
    expect(await linkTo(server.io, now, now.rows[0], son)).toBeNull();
    expect(server.links).toEqual([]);
  });

  it('(b) writes no link when a join request is let in on a new row the phone takes for someone taken off', async () => {
    const server = serverOf([onRow], [father, son]);
    await letInOnNewRow(server.io, server.read(), onRow, ids());
    expect(server.links).toEqual([]);
    expect(server.state.rows[0].employee_id).toBeNull();
    const now = server.read();
    expect(offered(now, now.rows[0])).toEqual({ link: null, says: true });
  });

  it('(c) writes no link for a new person added beside a person taken off who has the same name', async () => {
    const old = person('emp_old', 'Sam', 'Ortiz', { active: false });
    const server = serverOf([], [old]);
    const rosters = server.read();
    const plan = planAdd(rosters, { firstName: 'Sam', lastName: 'Ortiz' });
    expect(plan).toEqual({ kind: 'ask', person: old });
    const told = await addPeople(server.io, rosters, [{ ...sam, plan, answer: 'new' }], ids('emp_new1'));
    // The new Sam Ortiz is in the app and the row is on. The page’s matching gives the row the new one, while the
    // phone, which goes over the Sam Ortiz taken off too, cannot tell which of the two a sign-in on it is.
    expect(told).toEqual({ tone: 'ok', text: `Sam Ortiz is on the roster. ${PEOPLE_SAVED}` });
    const row = server.state.rows[0];
    expect(server.saysOf(row.id)).toBe('emp_new1');
    expect(server.phoneSays(row.id)).toBe('nobody');
    expect(server.links).toEqual([]);
    const now = server.read();
    expect(offered(now, now.rows[0])).toEqual({ link: null, says: true });
  });

  it('says why in place of Link to only where Link to would be offered but for the phone’s own rule', () => {
    expect(TAKEN_OFF_SAME_NAME).toBe(
      'Someone taken off the app’s roster also has this name, so a phone joined on this row cannot tell who it is, and it cannot be linked.',
    );
    const at = (rows: RosterRow[], people: Employee[], row = rows[0]) => offered(both(people, rows), row);
    // The phone takes the row for the person the page would link: Link to, and nothing said.
    expect(at([onRow], [son])).toEqual({ link: 'emp_son', says: false });
    expect(at([onRow], [{ ...father, active: true }, son])).toEqual({ link: 'emp_ortiz', says: false });
    // The phone takes it for someone taken off, or cannot tell: no Link to, and the row says why.
    expect(at([onRow], [father, son])).toEqual({ link: null, says: true });
    expect(at([onRow], [person('emp_old', 'Sam', 'Ortiz', { active: false }), person('emp_new', 'Sam', 'Ortiz')])).toEqual({ link: null, says: true });
    // A row that only fits someone, beside a person taken off whom it fits as well.
    const loose = unlinked({ first_name: 'Riley', last_name: 'Quinn' });
    expect(at([loose], [quinn])).toEqual({ link: 'emp_quinn', says: false });
    expect(at([loose], [quinn, person('emp_old', 'Riley', 'Quinn Jr', { active: false })])).toEqual({ link: null, says: true });
    // Never where Link to would not be offered anyway: nobody fits, a linked row, a row taken off, either of two rows
    // written alike (which says WRITTEN_ALIKE), a row whose person a row taken off is linked to, a server without the column.
    expect(at([onRow], [father])).toEqual({ link: null, says: false });
    expect(at([{ ...onRow, employee_id: 'emp_son' }], [father, son])).toEqual({ link: null, says: false });
    expect(at([{ ...onRow, active: false }], [father, son])).toEqual({ link: null, says: false });
    const twins = [{ ...onRow, id: 'row-a' }, { ...onRow, id: 'row-b' }];
    expect(at(twins, [{ ...father, active: true }, person('emp_older', 'Sam', 'Ortiz', { active: false })])).toEqual({ link: null, says: false });
    const old = unlinked({ id: 'row-old', first_name: 'Sam J', last_name: 'Ortiz', active: false, employee_id: 'emp_son' });
    expect(at([onRow, old], [father, son])).toEqual({ link: null, says: false });
    expect(at([rosterRow({ first_name: 'Sam', last_name: 'Ortiz' })], [father, son])).toEqual({ link: null, says: false });
  });
});

describe('a row linked to a person the page holds is theirs, whatever its name', () => {
  /**
   * The row “Sam Ortiz” was taken off, and is linked to Sam Ortiz, who was taken off the app’s roster with it. Sam
   * Ortiz Jr is in the app with no row. By its name alone the row would be the son’s: the page’s own matching leaves
   * people taken off out. The page goes by the link instead.
   */
  const father = person('emp_ortiz', 'Sam', 'Ortiz', { active: false, title: 'Crusher' });
  const son = person('emp_son', 'Sam', 'Ortiz Jr', { title: 'Driller' });
  const linkedOff = unlinked({ first_name: 'Sam', last_name: 'Ortiz', title: 'Crusher', active: false, user_id: 'user-ortiz', claimed_at: JOINED, person_from: JOINED, employee_id: 'emp_ortiz' });
  const whoIs = (server: ReturnType<typeof serverOf>, id: string) => server.state.people.find((p) => p.id === id);

  it('puts the linked person back on, and Take off takes them off again and never touches the son', async () => {
    const server = serverOf([linkedOff], [father, son]);
    expect(realMatch([{ ...linkedOff, active: true }], [father, son]).get(linkedOff.id)).toMatchObject({ kind: 'person', person: son });
    // Put back on brings Sam Ortiz back, with the row’s role and title.
    expect(await changeRow(server.io, server.read(), linkedOff, { active: true }, 'Sam Ortiz is back on the roster.')).toEqual({
      tone: 'ok',
      text: `Sam Ortiz is back on the roster. ${PEOPLE_SAVED}`,
    });
    expect(whoIs(server, 'emp_ortiz')).toEqual({ ...father, active: true });
    expect(whoIs(server, 'emp_son')).toEqual(son);
    expect(server.state.rows[0]).toMatchObject({ active: true, employee_id: 'emp_ortiz' });
    // Take off takes off Sam Ortiz.
    const on = server.read().rows[0];
    expect(await takeOff(server.io, server.read(), on, 'Sam Ortiz is off the roster.')).toEqual({ tone: 'ok', text: `Sam Ortiz is off the roster. ${PEOPLE_SAVED}` });
    expect(whoIs(server, 'emp_ortiz')).toMatchObject({ active: false });
    expect(whoIs(server, 'emp_son')).toEqual(son);
  });

  it('takes nobody else off for a row on the roster whose linked person is off the app’s roster already', async () => {
    // Put back on by a page that went by the row’s name: the row is on, and Sam Ortiz is still off.
    const server = serverOf([{ ...linkedOff, active: true }], [father, son]);
    expect(server.saysOf(linkedOff.id)).toBe('emp_son');
    expect(await takeOff(server.io, server.read(), server.read().rows[0], 'Sam Ortiz is off the roster.')).toEqual({ tone: 'ok', text: 'Sam Ortiz is off the roster.' });
    expect(server.state.people).toEqual([father, son]);
    expect(server.state.rows[0]).toMatchObject({ active: false, employee_id: 'emp_ortiz' });
  });

  it('changes the linked person’s role or job title, never the son’s', async () => {
    for (const [patch, changed] of [
      [{ title: 'Loader operator' }, { ...father, title: 'Loader operator' }],
      [{ role: 'supervisor' as const }, { ...father, role: 'supervisor' as const }],
    ] as const) {
      const server = serverOf([{ ...linkedOff, active: true }], [father, son]);
      await changeRow(server.io, server.read(), server.read().rows[0], patch, 'Done.');
      expect(whoIs(server, 'emp_ortiz')).toEqual(changed);
      expect(whoIs(server, 'emp_son')).toEqual(son);
    }
    // A row two people in the app are called by is still the linked one’s: the change is theirs alone.
    const twin = person('emp_twin', 'Sam', 'Ortiz');
    const server = serverOf([{ ...linkedOff, active: true }], [{ ...father, active: true }, twin]);
    expect(server.saysOf(linkedOff.id)).toBe('two');
    await changeRow(server.io, server.read(), server.read().rows[0], { title: 'Loader operator' }, 'Done.');
    expect(whoIs(server, 'emp_ortiz')).toMatchObject({ active: true, title: 'Loader operator' });
    expect(whoIs(server, 'emp_twin')).toEqual(twin);
  });

  it('keeps the linked person on the app’s roster when another active row is theirs too, as for any row', async () => {
    const back = { ...father, active: true };
    const twin = unlinked({ id: 'row-twin', first_name: 'Sam', last_name: 'Ortiz' });
    const server = serverOf([{ ...linkedOff, active: true }, twin], [back, son]);
    expect(await takeOff(server.io, server.read(), server.read().rows[0], 'Sam Ortiz is off the roster.')).toEqual({
      tone: 'ok',
      text: `Sam Ortiz is off the roster. ${sharedRowWords('Sam Ortiz')}`,
    });
    expect(server.state.people).toEqual([back, son]);
  });
});

describe('a link that is seen and undone', () => {
  const linked = unlinked({ first_name: 'Sam', last_name: 'Ortiz', user_id: 'user-ortiz', claimed_at: JOINED, person_from: JOINED, employee_id: 'emp_ortiz' });

  it('says whom a row is linked to, by the person the page holds and not by how the row is written', () => {
    expect(rowLink([ortiz], linked)).toEqual({ name: 'Sam Ortiz' });
    expect(rowLink([quinn], { ...linked, first_name: 'Riley', last_name: 'Quinn', employee_id: 'emp_quinn' })).toEqual({ name: 'Riley J Quinn' });
    // Someone taken off the app's roster is still someone the page holds.
    expect(rowLink([{ ...ortiz, active: false }], linked)).toEqual({ name: 'Sam Ortiz' });
    // A person the page does not hold, or a page whose records are not loaded, names nobody.
    expect(rowLink([park], linked)).toEqual({ name: null });
    expect(rowLink(null, linked)).toEqual({ name: null });
    // Whoever holds the row: a supervisor's, and one nobody has joined on.
    expect(rowLink([ortiz], { ...linked, role: 'supervisor' })).toEqual({ name: 'Sam Ortiz' });
    expect(rowLink([ortiz], { ...linked, user_id: null, claimed_at: null, person_from: null })).toEqual({ name: 'Sam Ortiz' });
    // A row that names nobody, or comes from a server without the column, has no link to say.
    expect(rowLink([ortiz], { ...linked, employee_id: null })).toBeNull();
    expect(rowLink([ortiz], rosterRow({ first_name: 'Sam', last_name: 'Ortiz', user_id: 'user-ortiz', claimed_at: JOINED }))).toBeNull();
  });

  it('words the line, the button, the question and its two answers', () => {
    expect(linkedLine('Sam Ortiz')).toBe('Linked to Sam Ortiz in the app.');
    expect(linkedLine(null)).toBe('Linked to a person this page does not have.');
    expect(UNLINK).toBe('Unlink');
    expect(unlinkQuestion('Sam Ortiz')).toBe(
      'Unlink this sign-in from Sam Ortiz? Their phone stops getting Sam Ortiz’s hours and paid leave, and requests assigned to Sam Ortiz can no longer be worked from it.',
    );
    expect(unlinkQuestion(null)).toBe(
      'Unlink this sign-in from that person? Their phone stops getting that person’s hours and paid leave, and requests assigned to that person can no longer be worked from it.',
    );
    expect(UNLINK_ANSWERS).toEqual({ yes: 'Unlink', no: 'Cancel' });
  });

  it('asks in words of its own before unlinking a row taken off: no phone reads anything through it', () => {
    expect(unlinkOffQuestion('Sam Ortiz')).toBe(
      'Unlink this sign-in from Sam Ortiz? It is off the roster, so no phone gets Sam Ortiz’s hours and paid leave through it now. Once it is unlinked, another row can be linked to Sam Ortiz.',
    );
    expect(unlinkOffQuestion(null)).toBe(
      'Unlink this sign-in from that person? It is off the roster, so no phone gets that person’s hours and paid leave through it now. Once it is unlinked, another row can be linked to that person.',
    );
  });

  it('asks without hours or paid leave at a company that keeps no time, and on a supervisor’s row says the link counts once it is crew', () => {
    const SAFETY: Company = { ...PIT, timeClock: false };
    // Phones of a company that keeps no time get no hours or paid leave, so neither question speaks of them.
    expect(unlinkQuestion('Sam Ortiz', false)).toBe('Unlink this sign-in from Sam Ortiz? Requests assigned to Sam Ortiz can no longer be worked from it.');
    expect(unlinkQuestion(null, false)).toBe('Unlink this sign-in from that person? Requests assigned to that person can no longer be worked from it.');
    expect(unlinkOffQuestion('Sam Ortiz', false)).toBe('Unlink this sign-in from Sam Ortiz? It is off the roster. Once it is unlinked, another row can be linked to Sam Ortiz.');
    expect(unlinkOffQuestion(null, false)).toBe('Unlink this sign-in from that person? It is off the roster. Once it is unlinked, another row can be linked to that person.');
    // A supervisor's phone gets everyone's records whether the row is linked or not.
    expect(unlinkSupervisorQuestion('Lee Park')).toBe(
      'Unlink this sign-in from Lee Park? A supervisor’s phone gets everyone’s records either way; the link counts if this row is made crew.',
    );
    expect(unlinkSupervisorQuestion(null)).toBe(
      'Unlink this sign-in from that person? A supervisor’s phone gets everyone’s records either way; the link counts if this row is made crew.',
    );
    // Which one the page asks, by the row and the company.
    const boss = { ...linked, role: 'supervisor' as const };
    expect(unlinkQuestionFor(linked, 'Sam Ortiz', PIT)).toBe(unlinkQuestion('Sam Ortiz'));
    expect(unlinkQuestionFor(linked, 'Sam Ortiz', SAFETY)).toBe(unlinkQuestion('Sam Ortiz', false));
    expect(unlinkQuestionFor(boss, 'Sam Ortiz', PIT)).toBe(unlinkSupervisorQuestion('Sam Ortiz'));
    expect(unlinkQuestionFor(boss, null, SAFETY)).toBe(unlinkSupervisorQuestion(null));
    // A row taken off asks its own question, a supervisor's included: its account reads nothing of the company.
    for (const row of [{ ...linked, active: false }, { ...boss, active: false }]) {
      expect(unlinkQuestionFor(row, 'Sam Ortiz', PIT)).toBe(unlinkOffQuestion('Sam Ortiz'));
      expect(unlinkQuestionFor(row, 'Sam Ortiz', SAFETY)).toBe(unlinkOffQuestion('Sam Ortiz', false));
    }
  });

  it('takes the link off the row for the person the page showed, and says phones get it only when an account holds the row', async () => {
    const w = writes({}, LINKED);
    expect(await unlink(w.io, linked)).toEqual({ tone: 'ok', text: PEOPLE_SAVED });
    // The write names the link the page showed: a row that names someone else now is not this page's to unlink.
    expect(w.log).toEqual([`unlink ${linked.id} emp_ortiz`]);
    const open = { ...linked, user_id: null, claimed_at: null, person_from: null };
    expect(await unlink(writes({}, LINKED).io, open)).toEqual({ tone: 'ok', text: UNLINKED_UNJOINED });
    expect(UNLINKED_UNJOINED).toBe('Saved.');
    // A page that is behind changes nothing, and says what the write said.
    expect(await unlink(writes({ unlink: new Error(CHANGED) }, LINKED).io, linked)).toEqual({ tone: 'bo', text: CHANGED });
  });

  it('says Saved alone after Unlink on a row taken off, an account on it or not: that account reads nothing of the company', async () => {
    const off = { ...linked, active: false };
    const w = writes({}, LINKED);
    expect(await unlink(w.io, off)).toEqual({ tone: 'ok', text: UNLINKED_UNJOINED });
    // The write is the one behind Change: the link the page showed, on that row alone.
    expect(w.log).toEqual([`unlink ${linked.id} emp_ortiz`]);
    const offOpen = { ...off, user_id: null, claimed_at: null, person_from: null };
    expect(await unlink(writes({}, LINKED).io, offOpen)).toEqual({ tone: 'ok', text: UNLINKED_UNJOINED });
  });
});

describe('showing earlier hours', () => {
  const FROM = '2026-03-03T17:00:00.000Z';
  const claimed = rosterRow({ first_name: 'Sam', last_name: 'Ortiz', user_id: 'user-ortiz', claimed_at: FROM, employee_id: 'emp_ortiz', person_from: FROM });

  it('is offered on a claimed crew row that is linked and reads its person’s hours only from a time on', () => {
    expect(earlierHours([ortiz], claimed, PIT)).toEqual({ name: 'Sam Ortiz', from: FROM });
    // It is about the person the row is linked to, however the row writes their name.
    expect(earlierHours([quinn], { ...claimed, first_name: 'Riley', last_name: 'Quinn', employee_id: 'emp_quinn' }, PIT)).toEqual({ name: 'Riley J Quinn', from: FROM });
    // Someone taken off the app's roster is still someone the page holds.
    expect(earlierHours([{ ...ortiz, active: false }], claimed, PIT)).toEqual({ name: 'Sam Ortiz', from: FROM });
    // The question names whose hours the write opens: a person the page does not hold cannot be named, and is offered nothing.
    expect(earlierHours([], claimed, PIT)).toBeNull();
    expect(earlierHours([park], claimed, PIT)).toBeNull();
    // Nor with the records not loaded.
    expect(earlierHours(null, claimed, PIT)).toBeNull();
    // A supervisor's row reads everything already.
    expect(earlierHours([ortiz], { ...claimed, role: 'supervisor' }, PIT)).toBeNull();
    // Not linked; nobody joined; shown already; taken off.
    expect(earlierHours([ortiz], { ...claimed, employee_id: null }, PIT)).toBeNull();
    expect(earlierHours([ortiz], { ...claimed, user_id: null, claimed_at: null }, PIT)).toBeNull();
    expect(earlierHours([ortiz], { ...claimed, person_from: null }, PIT)).toBeNull();
    expect(earlierHours([ortiz], { ...claimed, active: false }, PIT)).toBeNull();
    // A company that keeps no time: its phones get no hours or paid leave, earlier or not.
    expect(earlierHours([ortiz], claimed, { ...PIT, timeClock: false })).toBeNull();
  });

  it('asks first, with the day the sign-in reads from', () => {
    expect(SHOW_EARLIER).toBe('Show earlier hours');
    expect(earlierQuestion('Sam Ortiz', FROM)).toBe('Show Sam Ortiz the hours and paid leave recorded for them before Mar 3? Do this only when you are sure this sign-in is Sam Ortiz’s.');
    expect(EARLIER_ANSWERS).toEqual({ yes: 'Show earlier hours', no: 'Cancel' });
  });

  it('clears person_from on the row, for the account and the person the page showed, and says phones get it', async () => {
    const w = writes({}, LINKED);
    expect(await showEarlier(w.io, claimed)).toEqual({ tone: 'ok', text: PEOPLE_SAVED });
    // The write names the account and the person the question was about: a row another account holds now is not theirs to clear.
    expect(w.log).toEqual([`earlier ${claimed.id} user-ortiz emp_ortiz`]);
    const failing = writes({ earlier: new Error(NO_SIGNAL) }, LINKED);
    expect(await showEarlier(failing.io, claimed)).toEqual({ tone: 'bo', text: NO_SIGNAL });
  });
});
