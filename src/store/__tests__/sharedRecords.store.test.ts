// What the store's own writers do once a phone can hold other people's records, and the company can hold a
// record this phone does not. A turned-down punch is let go only once the company has it, and never as a
// deletion; a shift has one writer while its person is on it; an exam line and a checklist get one
// maintenance request each, whether or not that request is on this phone; and only the checklist's operator
// or a supervisor says what was done after a defect. The company and the people are made up, and the units
// and the sheet are the sample data's.
import { AREA_CONDITIONS, examFindings, withMrf, type ExamDraft } from '../../domain/areaExam';
import { toGeoStamp } from '../../domain/geofence';
import { SAMPLE_SITE } from '../../domain/site';
import { changesToSend, DELETED, revOf } from '../../domain/sync';
import { checklistFor } from '../../domain/templates';
import { CA_RULES } from '../../domain/time';
import type { DeniedPunch, Employee, InspectionAnswer, Mrf } from '../../domain/types';
import { openShiftOf, requestTargetProblem, staleShiftOf, useStore } from '../useStore';

const s = () => useStore.getState();
const at = (h: number, m = 0) => new Date(2026, 10, 13, h, m, 0).getTime();
const onSite = toGeoStamp(SAMPLE_SITE, { ...SAMPLE_SITE.center, accuracyM: 5 }, 'gps');
const COMPANY = 'c-test-a';

const SAM: Employee = { id: 'emp_sam', firstName: 'Sam', lastName: 'Ortiz', role: 'employee', active: true };
const ANA: Employee = { id: 'emp_ana', firstName: 'Ana', lastName: 'Diaz', role: 'employee', active: true };
const LEE: Employee = { id: 'sup_lee', firstName: 'Lee', lastName: 'Park', role: 'supervisor', active: true };

/** The person using the phone now. */
const signedIn = (person: Employee) => useStore.setState({ session: { accountId: `acct_${person.id}`, employeeId: person.id } });

/** This phone joined Test Pit A with this person's own company sign-in, and has read the company's records to the end. */
function joined(person: Employee) {
  useStore.setState({
    connectedCompany: { id: COMPANY, name: 'Test Pit A', role: person.role, userId: `u_${person.id}`, email: 'sign-in@example.test' },
    syncedWith: COMPANY,
    synced: {},
    receiving: null,
  });
  s().ensureReceiving();
  useStore.setState({ receiving: { ...s().receiving!, role: person.role, name: { firstName: person.firstName, lastName: person.lastName }, caughtUpAt: at(6) } });
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(at(6, 15));
  s().resetDemo();
  useStore.setState({ employees: [...s().employees, SAM, ANA, LEE], denied: [] });
});
afterEach(() => jest.useRealTimers());

// ---- Turned-down punches -----------------------------------------------------------------------------------

const key = (punch: DeniedPunch) => `denied:${punch.id}`;
const punchesOf = (person: Employee) => s().denied.filter((d) => d.employeeId === person.id);
/** The person signed in is turned down at the boundary this many times, a minute apart. */
const turnedDown = (times: number) => {
  for (let i = 0; i < times; i += 1) {
    jest.setSystemTime(Date.now() + 60_000);
    s().logDenied('clock_in', 'outside');
  }
};
/** The company has taken these, as they are now. */
const taken = (punches: readonly DeniedPunch[]) => s().markSynced(punches.map((d) => ({ key: key(d), rev: revOf(d) })), COMPANY);
const waiting = () => changesToSend(s(), s().synced, new Set());
const deletions = () => waiting().filter((c) => c.rev === DELETED);
/** Ana's punches as they are on a phone that is not hers: 200 of them, older than anything made in a test. */
const anasPunches = (): DeniedPunch[] =>
  Array.from({ length: 200 }, (_, i) => ({ id: `dn_ana_${i}`, employeeId: ANA.id, at: at(5) + i * 1000, action: 'clock_in' as const, reason: 'outside' as const }));

describe('turned-down punches on a phone that sends to its company', () => {
  it('keeps the last 200 of the person’s own turned-down punches, and sends no deletion for the one it lets go', () => {
    joined(SAM);
    signedIn(SAM);
    turnedDown(200);
    const [oldest, next] = s().denied;
    taken(s().denied);
    // A mark of a send whose answer was never read goes with the punch too.
    useStore.setState({ receiving: { ...s().receiving!, sent: { [key(oldest)]: revOf(oldest) } } });
    expect(waiting().filter((c) => c.kind === 'denied')).toEqual([]);

    turnedDown(1);
    expect(punchesOf(SAM)).toHaveLength(200);
    expect(s().denied.map((d) => d.id)).not.toContain(oldest.id);
    expect(s().denied[0]).toBe(next);
    // What the company has of it is no longer tracked here, so nothing tells the company to delete it.
    expect(s().synced[key(oldest)]).toBeUndefined();
    expect(s().receiving!.sent).toEqual({});
    expect(deletions()).toEqual([]);
    // Only the new one waits to go.
    const newest = s().denied[s().denied.length - 1];
    expect(waiting().filter((c) => c.kind === 'denied').map((c) => c.id)).toEqual([newest.id]);
  });

  it('never cuts a turned-down punch that has not reached the company', () => {
    joined(SAM);
    signedIn(SAM);
    turnedDown(200);
    const [first, second, ...rest] = s().denied;
    // The company has all but the two oldest: one it never had, and one it has another version of.
    taken(rest);
    useStore.setState({ synced: { ...s().synced, [key(second)]: 'another-version' } });

    turnedDown(2);
    expect(punchesOf(SAM)).toHaveLength(202);
    expect(s().denied.slice(0, 2)).toEqual([first, second]);
    expect(s().synced[key(second)]).toBe('another-version');

    // Once the company has them they go with the next one, and with them the third, which it had all along.
    taken([first, second]);
    turnedDown(1);
    expect(punchesOf(SAM)).toHaveLength(200);
    const left = s().denied.map((d) => d.id);
    for (const gone of [first, second, rest[0]]) expect(left).not.toContain(gone.id);
    expect(deletions()).toEqual([]);
  });

  it('lets the oldest go by when it was turned down, not by where it sits in the list', () => {
    joined(SAM);
    signedIn(SAM);
    turnedDown(199);
    const firstInTheList = s().denied[0];
    // One of Sam's from before all of these, at the end of the list, as one that came to this phone later would be.
    const earliest: DeniedPunch = { id: 'dn_sam_earliest', employeeId: SAM.id, at: at(5), action: 'clock_in', reason: 'outside' };
    useStore.setState({ denied: [...s().denied, earliest] });
    taken(s().denied);

    turnedDown(1);
    const left = s().denied.map((d) => d.id);
    expect(left).not.toContain(earliest.id);
    expect(left).toContain(firstInTheList.id);
    expect(punchesOf(SAM)).toHaveLength(200);
    expect(deletions()).toEqual([]);
  });

  it('never lets go of someone else’s turned-down punch', () => {
    // Ana's, as the company has them and a supervisor's phone holds them.
    const anas = anasPunches();
    joined(LEE);
    signedIn(LEE);
    useStore.setState({ denied: anas });
    taken(anas);

    turnedDown(3);
    expect(punchesOf(ANA)).toEqual(anas);
    expect(punchesOf(LEE)).toHaveLength(3);
    for (const punch of anas) expect(s().synced[key(punch)]).toBe(revOf(punch));
    expect(deletions()).toEqual([]);
  });

  it('an older punch whose key is unconfirmed stays', () => {
    joined(SAM);
    signedIn(SAM);
    turnedDown(200);
    const [oldest, second] = s().denied;
    taken(s().denied);
    // What an older build noted as sent is no proof the company holds this version of it.
    useStore.setState({ receiving: { ...s().receiving!, unconfirmed: { [key(oldest)]: true } } });
    expect(s().synced[key(oldest)]).toBe(revOf(oldest));

    turnedDown(1);
    expect(punchesOf(SAM)).toHaveLength(201);
    expect(s().denied[0]).toBe(oldest);
    expect(s().synced[key(oldest)]).toBe(revOf(oldest));
    expect(s().receiving!.unconfirmed).toEqual({ [key(oldest)]: true });

    // The one after it is in step and goes at its turn; this one stays, whatever its age.
    turnedDown(1);
    expect(punchesOf(SAM)).toHaveLength(201);
    expect(s().denied[0]).toBe(oldest);
    expect(s().denied.map((d) => d.id)).not.toContain(second.id);
    expect(deletions()).toEqual([]);
  });

  it('an older punch that is held stays', () => {
    joined(SAM);
    signedIn(SAM);
    turnedDown(200);
    const [oldest, second] = s().denied;
    taken(s().denied);
    // The company turned this one down, whatever the phone noted of it before.
    const hold = { [key(oldest)]: { rev: revOf(oldest), reason: 'not_yours' as const } };
    useStore.setState({ receiving: { ...s().receiving!, held: hold } });

    turnedDown(1);
    expect(punchesOf(SAM)).toHaveLength(201);
    expect(s().denied[0]).toBe(oldest);
    expect(s().synced[key(oldest)]).toBe(revOf(oldest));
    expect(s().receiving!.held).toEqual(hold);

    turnedDown(1);
    expect(punchesOf(SAM)).toHaveLength(201);
    expect(s().denied[0]).toBe(oldest);
    expect(s().denied.map((d) => d.id)).not.toContain(second.id);
    expect(deletions()).toEqual([]);
  });

  it('a punch let go takes its hold and its unconfirmed entry with it', () => {
    joined(SAM);
    signedIn(SAM);
    turnedDown(200);
    const [oldest, second] = s().denied;
    taken(s().denied);
    const notesOf = (punch: DeniedPunch) => {
      const { synced, receiving } = s();
      return [synced, receiving!.sent, receiving!.held, receiving!.unconfirmed].filter((notes) => key(punch) in notes).length;
    };
    // In step when the cut runs: the company has this version, nothing of it is held and its key is not
    // unconfirmed. The mark of a send never answered is all the phone notes of it beside `synced`.
    useStore.setState({ receiving: { ...s().receiving!, sent: { [key(oldest)]: revOf(oldest) } } });
    expect(notesOf(oldest)).toBe(2);

    turnedDown(1);
    expect(s().denied.map((d) => d.id)).not.toContain(oldest.id);
    expect(notesOf(oldest)).toBe(0);

    // On a phone that has or has had a company a held or unconfirmed punch is never let go, so the one cut that
    // can meet such a note is the plain rule's, on a phone with no company: here one whose notes were left behind.
    useStore.setState({
      connectedCompany: null,
      syncedWith: null,
      receiving: {
        ...s().receiving!,
        sent: { [key(second)]: revOf(second) },
        held: { [key(second)]: { rev: revOf(second), reason: 'not_yours' } },
        unconfirmed: { [key(second)]: true },
      },
    });
    expect(notesOf(second)).toBe(4);

    turnedDown(1);
    expect(s().denied.map((d) => d.id)).not.toContain(second.id);
    expect(notesOf(second)).toBe(0);
    const { sent, held, unconfirmed } = s().receiving!;
    expect({ sent, held, unconfirmed }).toEqual({ sent: {}, held: {}, unconfirmed: {} });
    expect(punchesOf(SAM)).toHaveLength(200);
  });
});

describe('turned-down punches on a phone that was joined and has no company now', () => {
  it('a phone that was joined and has no company now keeps an older punch the company never got', () => {
    joined(SAM);
    signedIn(SAM);
    turnedDown(201);
    const [oldest, second] = s().denied;
    // The company never took the oldest, so it stayed past the 200th. It has every other one.
    expect(punchesOf(SAM)).toHaveLength(201);
    taken(s().denied.slice(1));
    s().disconnectCompany();
    expect(s().connectedCompany).toBeNull();
    expect(s().syncedWith).toBe(COMPANY);

    turnedDown(1);
    expect(s().denied[0]).toBe(oldest);
    // The next oldest, which the company has, is the one that went, and nothing tells the company to delete it
    // when the phone joins again.
    expect(s().denied.map((d) => d.id)).not.toContain(second.id);
    expect(punchesOf(SAM)).toHaveLength(201);
    expect(s().synced[key(second)]).toBeUndefined();
    expect(deletions()).toEqual([]);
  });
});

describe('turned-down punches on a phone never joined to a company', () => {
  it('lets the person’s own go past their last 200 as it always has, and still nobody else’s', () => {
    const anas = anasPunches();
    useStore.setState({ denied: anas });
    signedIn(SAM);
    turnedDown(200);
    const oldest = punchesOf(SAM)[0];

    // None of them reached a company, and the list still cannot grow without end.
    turnedDown(1);
    expect(punchesOf(SAM)).toHaveLength(200);
    expect(s().denied.map((d) => d.id)).not.toContain(oldest.id);
    expect(punchesOf(ANA)).toEqual(anas);
  });

  it('a phone never joined to a company lets its older punches go as before', () => {
    expect(s().connectedCompany).toBeNull();
    expect(s().syncedWith).toBeNull();
    signedIn(SAM);
    turnedDown(203);
    const kept = punchesOf(SAM);

    // None of them reached a company, and the three oldest went all the same: the newest 200 are kept.
    expect(kept).toHaveLength(200);
    expect(kept.map((d) => d.at)).toEqual(Array.from({ length: 200 }, (_, i) => at(6, 15) + (i + 4) * 60_000));
    expect(s().synced).toEqual({});
    expect(s().receiving).toBeNull();
  });
});

// ---- Punch times -------------------------------------------------------------------------------------------

describe('correcting punch times', () => {
  const edits = (shiftId: string) => s().shifts.find((x) => x.id === shiftId)?.edits;

  it('refuses a correction of someone else’s open shift with "{Name} is still on this shift. Correct it once they have clocked out.", and takes one once it is closed or 16 hours old', () => {
    signedIn(SAM);
    const clocked = s().clockIn(onSite);
    if (!clocked.ok) throw new Error(clocked.error);
    const shiftId = clocked.shift.id;

    jest.setSystemTime(at(15));
    signedIn(LEE);
    expect(openShiftOf(s().shifts, SAM.id, Date.now())?.id).toBe(shiftId);
    expect(s().editShiftTimes(shiftId, { clockIn: at(6) }, 'Came in early')).toEqual({
      ok: false,
      error: 'Sam Ortiz is still on this shift. Correct it once they have clocked out.',
    });
    expect(s().shifts.find((x) => x.id === shiftId)).toBe(clocked.shift);

    // Once Sam has clocked out, the correction is taken, with its reason on the record.
    signedIn(SAM);
    expect(s().clockOut(onSite)).toMatchObject({ ok: true });
    signedIn(LEE);
    expect(s().editShiftTimes(shiftId, { clockIn: at(6) }, 'Came in early')).toEqual({ ok: true });
    expect(edits(shiftId)).toEqual([{ at: at(15), byEmployeeId: LEE.id, field: 'clockIn', from: at(6, 15), to: at(6), reason: 'Came in early' }]);

    // A shift never clocked out of is its person's for 16 hours, to the minute, and then a supervisor sets its end.
    signedIn(ANA);
    const left = s().clockIn(onSite);
    if (!left.ok) throw new Error(left.error);
    signedIn(LEE);
    jest.setSystemTime(at(15) + CA_RULES.missingOutAfterMs);
    expect(s().editShiftTimes(left.shift.id, { clockOut: at(23) }, 'Left at eleven')).toEqual({
      ok: false,
      error: 'Ana Diaz is still on this shift. Correct it once they have clocked out.',
    });
    jest.setSystemTime(at(15) + CA_RULES.missingOutAfterMs + 1);
    expect(staleShiftOf(s().shifts, ANA.id, Date.now())?.id).toBe(left.shift.id);
    expect(s().editShiftTimes(left.shift.id, { clockOut: at(23) }, 'Left at eleven')).toEqual({ ok: true });
    expect(s().shifts.find((x) => x.id === left.shift.id)?.clockOut).toEqual({ at: at(23) });
  });

  it('still lets a supervisor correct their own open shift', () => {
    signedIn(LEE);
    const clocked = s().clockIn(onSite);
    if (!clocked.ok) throw new Error(clocked.error);
    jest.setSystemTime(at(9));
    expect(s().editShiftTimes(clocked.shift.id, { clockIn: at(6) }, 'Came in early')).toEqual({ ok: true });
    const shift = openShiftOf(s().shifts, LEE.id, Date.now());
    expect(shift).toMatchObject({ id: clocked.shift.id, clockIn: { at: at(6) } });
    expect(shift?.edits).toHaveLength(1);
  });
});

// ---- Maintenance requests ----------------------------------------------------------------------------------

/** A request as it comes from another phone: Ana's, number 41, still open. */
const anasRequest = (more: Partial<Mrf>): Mrf => ({
  id: 'mrf_ana',
  number: 41,
  requestedBy: ANA.id,
  createdAt: at(6),
  description: 'Sent from another phone',
  priority: 'high',
  items: [],
  taggedOut: false,
  status: 'open',
  history: [{ at: at(6), by: ANA.id, status: 'open' }],
  ...more,
});

const unit = (name: string) => s().equipment.find((e) => e.unit === name)!;
/** A checklist the person signed in makes on this unit, with a light marked Bad Order: a defect. */
function lightOut(name: string) {
  const { id, category, meter } = unit(name);
  const answers: InspectionAnswer[] = checklistFor(category).items.map((i) =>
    i.id === 'lights' ? { itemId: i.id, answer: 'bo', note: 'Left tail light out' } : { itemId: i.id, answer: 'ok' },
  );
  const made = s().submitInspection({ equipmentId: id, startedAt: Date.now(), meter, answers });
  if (!made.ok) throw new Error(made.error);
  return made.inspection;
}

describe('a second maintenance request', () => {
  const sheet = () => s().areaSheets[0];
  /** An exam the person signed in makes, with the lighting marked Bad Order. */
  function lampOut() {
    const draft: ExamDraft = {
      sheetId: sheet().id,
      shift: 'day',
      startedAt: Date.now(),
      others: [],
      rows: Object.fromEntries(sheet().rows.map((r) => [r.id, { answer: 'ok' as const }])),
      conditions: { ...Object.fromEntries(AREA_CONDITIONS.map((c) => [c.id, { answer: 'ok' as const }])), lighting: { answer: 'bo', note: 'Lamp out over the conveyor' } },
    };
    const made = s().submitExam(draft);
    if (!made.ok) throw new Error(made.error);
    return made.exam;
  }
  const forLine = (examId: string) =>
    s().createMrf({ location: `${sheet().title}: Lighting`, priority: 'high', description: 'Lamp out over the conveyor', taggedOut: false, examId, findingKey: 'cond:lighting' });

  it('refuses a second request for an exam line that names one already, even one not on this phone', () => {
    signedIn(SAM);
    const exam = lampOut();
    // The line was sent on a request from another phone. The exam came here with the request's id on its line; the request did not.
    useStore.setState({ exams: s().exams.map((x) => (x.id === exam.id ? withMrf(x, 'cond:lighting', 'mrf_elsewhere') : x)) });
    const before = { mrfs: s().mrfs, exams: s().exams };
    expect(forLine(exam.id)).toEqual({ ok: false, error: 'A maintenance request is already in for this.' });

    // A request on this phone names the line, and the line does not carry its id here.
    jest.setSystemTime(at(9));
    const again = lampOut();
    useStore.setState({ mrfs: [...s().mrfs, anasRequest({ examId: again.id, findingKey: 'cond:lighting' })] });
    expect(examFindings(again)[0].mrfId).toBeUndefined();
    expect(forLine(again.id)).toEqual({ ok: false, error: 'Maintenance request #41 is already in for this.' });
    expect(s().mrfs).toHaveLength(before.mrfs.length + 1);
    expect(s().exams.find((x) => x.id === exam.id)).toBe(before.exams.find((x) => x.id === exam.id));
  });

  it('refuses a second request for a checklist that another request names', () => {
    signedIn(SAM);
    const wt = unit('WT-01');
    const check = lightOut('WT-01');
    // Ana's request on this phone names the checklist, and the checklist does not carry its id here.
    useStore.setState({ mrfs: [...s().mrfs, anasRequest({ equipmentId: wt.id, inspectionId: check.id })] });
    const input = { priority: 'high' as const, description: 'Lights: Left tail light out', taggedOut: false };
    const named = 'Maintenance request #41 is already in for this checklist.';
    expect(requestTargetProblem(s(), { equipmentId: wt.id, inspectionId: check.id })).toBe(named);
    expect(s().createMrf({ ...input, equipmentId: wt.id, inspectionId: check.id })).toEqual({ ok: false, error: named });

    // A checklist that names a request already, though that request is not on this phone.
    const g = unit('G-02');
    const other = lightOut('G-02');
    useStore.setState({ inspections: s().inspections.map((i) => (i.id === other.id ? { ...i, mrfId: 'mrf_elsewhere' } : i)) });
    const elsewhere = 'A maintenance request is already in for this checklist.';
    expect(requestTargetProblem(s(), { equipmentId: g.id, inspectionId: other.id })).toBe(elsewhere);
    const before = { mrfs: s().mrfs, inspections: s().inspections };
    expect(s().createMrf({ ...input, equipmentId: g.id, inspectionId: other.id })).toEqual({ ok: false, error: elsewhere });
    expect(s().mrfs).toBe(before.mrfs);
    expect(s().inspections).toBe(before.inspections);
  });
});

// ---- After a defect ----------------------------------------------------------------------------------------

describe('after a defect', () => {
  const NOT_THEIRS = 'Only the person who made the checklist, or a supervisor, can say whether the unit is run or parked.';
  const saved = (id: string) => s().inspections.find((i) => i.id === id)!;
  const usesOf = (inspectionId: string) => s().opLogs.filter((l) => l.inspectionId === inspectionId);

  it('lets only the checklist’s operator or a supervisor decide after a defect', () => {
    signedIn(SAM);
    const check = lightOut('WT-01');
    const other = lightOut('G-02');

    // Someone else of the crew does not.
    signedIn(ANA);
    expect(s().decideAfterDefect(check.id, 'operate')).toEqual({ ok: false, error: NOT_THEIRS });
    expect(saved(check.id).decision).toBeUndefined();
    expect(usesOf(check.id)).toEqual([]);

    // The operator does, once: the same answer again changes nothing, and another is turned back.
    signedIn(SAM);
    expect(s().decideAfterDefect(check.id, 'operate')).toEqual({ ok: true });
    expect(saved(check.id).decision).toBe('operate');
    expect(usesOf(check.id)).toMatchObject([{ equipmentId: check.equipmentId, employeeId: SAM.id }]);
    expect(s().decideAfterDefect(check.id, 'operate')).toEqual({ ok: true });
    expect(usesOf(check.id)).toHaveLength(1);
    expect(s().decideAfterDefect(check.id, 'parked')).toEqual({ ok: false, error: 'This checklist already says whether the unit was run or parked.' });
    expect(saved(check.id).decision).toBe('operate');

    // On a phone joined to its company, a supervisor's powers are the store's own rule: Lee's role alone is
    // not enough on a phone whose company sign-in is Sam's.
    joined(SAM);
    signedIn(LEE);
    expect(s().decideAfterDefect(other.id, 'parked')).toEqual({ ok: false, error: NOT_THEIRS });
    expect(saved(other.id).decision).toBeUndefined();
    // A supervisor does, on their own phone.
    joined(LEE);
    expect(s().decideAfterDefect(other.id, 'parked')).toEqual({ ok: true });
    expect(saved(other.id).decision).toBe('parked');
    expect(usesOf(other.id)).toEqual([]);

    // And it says why when there is nobody to decide, or no such checklist.
    expect(s().decideAfterDefect('insp_nowhere', 'parked')).toEqual({ ok: false, error: 'That checklist is not on record for this unit.' });
    s().signOut();
    expect(s().decideAfterDefect(other.id, 'parked')).toEqual({ ok: false, error: 'You are signed out.' });
  });
});
