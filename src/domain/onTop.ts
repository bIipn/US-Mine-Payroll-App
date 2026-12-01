import { AREA_CONDITIONS, withFix, withMrf } from './areaExam';
import type { TimedKind } from './keep';
import { floorMin, lunchEndAt, MEAL_NOTE_LABEL } from './time';
import type { AreaExam, ExamCondition, ExamFix, ExamRow, Inspection, Lunch, Mrf, MrfEvent, MrfStatus, OperatingLog, RestBreak, Shift, ShiftEdit } from './types';
import { fmtDate, fmtMeter, fmtTime } from '../util/format';

/**
 * Putting what a phone added to a record on top of the company's newer version
 * of it (docs/superpowers/specs/2026-11-30-records-reach-phones-design.md,
 * section 4). The merge calls it when the phone changed a record that the
 * company changed too since the phone last had it in step: `theirs` (R) is the
 * company's version, `mine` (L) the phone's.
 *
 * No copy of the version a change was made from is kept, so it goes by content.
 * Each kind's own changes only add to a record, or set a field once: a punch, a
 * lunch or a break on an open shift; a decision or a request pointer on a
 * checklist; the end of a use; a date fixed or a request pointer on an exam
 * line; the work on a request, its history appended to. So what L has that R
 * lacks is what the phone added, and it goes on where the rules allow. What
 * does not go is said in `words`, one sentence for each thing not taken.
 *
 * A correction of a shift is the one change that rewrites. It goes only where R
 * holds nothing L lacks, so a real punch that reached the company first is
 * never overwritten by a correction made from an older version.
 *
 * onTop(R, L) is L itself whenever L was made from R or only adds to it, so a
 * phone's own write that comes back after a lost answer, even after further
 * changes, ends in step with nothing lost.
 *
 * Pure. Folded: code every build carries never imports it.
 */

export interface OnTopContext {
  /** The phone's person: its sign-in's person, else the person signed in. Null when neither is known. */
  me: string | null;
  /**
   * The phone's own people: `me`, and the person signed in on it when that is someone else (an account left from
   * before one person per phone). None while `me` is not known. What one of them did on this phone was made here.
   */
  whose: readonly string[];
  /** Whether that person acts as a supervisor on this phone (supervisorHere). Only ever `me` can. */
  supervisor: boolean;
  /** Whether this is a browser: the merge's words then say "this browser" wherever they say "this phone". */
  web: boolean;
  /** A person's name, for the words: "another person" for one the phone does not have. */
  nameOf(employeeId: string | undefined): string;
  /** A unit's number, for the words: "a unit no longer in the fleet" for one the phone does not have. */
  unitOf(equipmentId: string | undefined): string;
  /**
   * The phone's copy of an exam, as the merge has it so far: a completion made here that is not taken takes back the
   * date fixed it wrote there. None for a copy the company holds as it is, as a date fixed there is the company's.
   * Left out, nothing is taken back.
   */
  examOf?(examId: string): AreaExam | undefined;
}

interface OnTop {
  record: object;
  words: string[];
  /** The phone's exam with the date fixed taken back that a completion made here and not taken wrote on it. */
  exam?: AreaExam;
}

export function onTop(kind: TimedKind, theirs: object, mine: object, ctx: OnTopContext): OnTop {
  switch (kind) {
    case 'shift':
      return shiftOnTop(theirs as Shift, mine as Shift, ctx);
    case 'denied':
    case 'leave':
      // Neither changes once made.
      return { record: theirs, words: [] };
    case 'inspection':
      return checklistOnTop(theirs as Inspection, mine as Inspection, ctx);
    case 'opLog':
      return useOnTop(theirs as OperatingLog, mine as OperatingLog, ctx);
    case 'exam':
      return examOnTop(theirs as AreaExam, mine as AreaExam);
    case 'mrf':
      return requestOnTop(theirs as Mrf, mine as Mrf, ctx);
  }
}

/** The fields of `fields` that are there. */
const present = <T extends object>(fields: T): Partial<T> =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Partial<T>;

/**
 * Two times in the same minute, as punches count (floorMin): whole minutes since the epoch, so the same in
 * every time zone. A sentence about two of them would show one time twice.
 */
const sameMinute = (a: number, b: number) => floorMin(a) === floorMin(b);

// ---- A shift ------------------------------------------------------------------------------------------------

/** A correction is one entry of `edits`, whoever holds it: its time, who made it and the field it changed. */
const sameEdit = (a: ShiftEdit, b: ShiftEdit) => a.at === b.at && a.byEmployeeId === b.byEmployeeId && a.field === b.field;
/** The corrections of `a` that `b` lacks. */
const editsLacking = (a: Shift, b: Shift) => (a.edits ?? []).filter((e) => !(b.edits ?? []).some((f) => sameEdit(e, f)));

/** Two lunches are the same lunch when their 30 minutes meet: each runs from its start to the end it has, or 30 minutes on. */
const sameLunch = (a: Lunch, b: Lunch) => a.start.at < lunchEndAt(b) && b.start.at < lunchEndAt(a);

/**
 * Whether the company's version holds nothing the phone's lacks: no correction,
 * clock-out, meal note, lunch or break of R's missing from L, matched by value.
 * A value of R's that a correction of L's (one R lacks) changed is on L too: a
 * correction says what it changed the field from.
 */
function holdsNothingMore(R: Shift, L: Shift, mine: readonly ShiftEdit[]): boolean {
  const kept = (field: ShiftEdit['field'], theirs: number | undefined, ours: number | undefined) =>
    theirs === ours || mine.some((e) => e.field === field && e.from === theirs);
  return (
    editsLacking(R, L).length === 0 &&
    (!R.clockOut || kept('clockOut', R.clockOut.at, L.clockOut?.at)) &&
    (R.mealNote == null || R.mealNote === L.mealNote) &&
    R.lunches.every((r) => L.lunches.some((l) => kept('lunchStart', r.start.at, l.start.at) && kept('lunchEnd', r.end?.at, l.end?.at))) &&
    R.breaks.every((r) => L.breaks.some((l) => l.start === r.start && (r.end == null || l.end === r.end)))
  );
}

function shiftOnTop(R: Shift, L: Shift, ctx: OnTopContext): OnTop {
  // A correction made here: it goes as made, or not at all.
  const corrections = editsLacking(L, R);
  if (corrections.length) {
    if (holdsNothingMore(R, L, corrections)) return { record: L, words: [] };
    return {
      record: R,
      words: [
        `Your correction to ${ctx.nameOf(R.employeeId)}’s shift on ${fmtDate(R.clockIn.at)} was not sent: the shift changed on another phone first. Look at it again and correct it if it is still needed.`,
      ],
    };
  }

  // A value of mine a correction there changed: the company had it, and the correction keeps its reason in the history.
  const theirCorrections = editsLacking(R, L);
  const theyChanged = (field: ShiftEdit['field'], at: number) => theirCorrections.some((e) => e.field === field && e.from === at);
  // A lunch of mine the company holds: one of its own meets it, or a correction there moved it from where it started.
  const held = (lunch: Lunch) => R.lunches.some((r) => sameLunch(r, lunch)) || theyChanged('lunchStart', lunch.start.at);
  const newBreak = (b: RestBreak) => !R.breaks.some((r) => r.start === b.start);

  if (R.clockOut) {
    // A closed shift stands. What of mine it lacks is said, but for the end I gave a break it holds open.
    const closedAt = fmtTime(R.clockOut.at);
    const words: string[] = [];
    if (L.clockOut && !sameMinute(L.clockOut.at, R.clockOut.at) && !theyChanged('clockOut', L.clockOut.at)) {
      words.push(
        `Your clock-out at ${fmtTime(L.clockOut.at)} on ${fmtDate(L.clockOut.at)} was not taken: a supervisor had already set your clock-out to ${closedAt}. Ask your supervisor if it is wrong.`,
      );
    }
    if (L.mealNote != null && L.mealNote !== R.mealNote) {
      // The note is chosen at the clock-out.
      const notedOn = fmtDate((L.clockOut ?? R.clockOut).at);
      words.push(
        `Your note at clock-out on ${notedOn}, “${MEAL_NOTE_LABEL[L.mealNote]}”, was not taken: the shift had already been closed at ${closedAt}. Tell your supervisor what happened at lunch.`,
      );
    }
    for (const lunch of L.lunches) {
      if (!held(lunch)) words.push(`Your lunch at ${fmtTime(lunch.start.at)} on ${fmtDate(lunch.start.at)} was not taken: the shift had already been closed at ${closedAt}.`);
    }
    for (const b of L.breaks) {
      if (newBreak(b)) words.push(`Your break at ${fmtTime(b.start)} on ${fmtDate(b.start)} was not taken: the shift had already been closed at ${closedAt}.`);
    }
    return { record: R, words };
  }

  // An open shift takes my punches, appended to its own: the server holds its lunches and breaks as they are. A lunch
  // of mine that would come before its last is not taken, and is said.
  const last = R.lunches[R.lunches.length - 1];
  const lunches = [...R.lunches];
  const words: string[] = [];
  for (const lunch of L.lunches) {
    if (held(lunch)) continue;
    if (!last || lunch.start.at > last.start.at) lunches.push(lunch);
    else {
      words.push(
        `Your lunch at ${fmtTime(lunch.start.at)} on ${fmtDate(lunch.start.at)} was not taken: the shift already had a lunch at ${fmtTime(last.start.at)}. Ask your supervisor if it is wrong.`,
      );
    }
  }
  const ended = (r: RestBreak): RestBreak => {
    if (r.end != null) return r;
    const end = L.breaks.find((b) => b.start === r.start)?.end;
    return end != null ? { ...r, end } : r;
  };
  return {
    record: {
      ...R,
      ...(L.clockOut ? { clockOut: L.clockOut } : null),
      ...(R.mealNote == null && L.mealNote != null ? { mealNote: L.mealNote } : null),
      lunches,
      breaks: [...R.breaks.map(ended), ...L.breaks.filter(newBreak)],
    },
    words,
  };
}

// ---- A checklist, a use and an exam -------------------------------------------------------------------------

const CHOICE = { operate: { doing: 'operate', chosen: 'Operate' }, parked: { doing: 'park', chosen: 'Park' } } as const;

/** The first decision after a defect stands; a request pointer goes where there is none. */
function checklistOnTop(R: Inspection, L: Inspection, ctx: OnTopContext): OnTop {
  const words =
    L.decision && R.decision && L.decision !== R.decision
      ? [
          `Your choice to ${CHOICE[L.decision].doing} ${ctx.unitOf(R.equipmentId)} after its checklist on ${fmtDate(R.submittedAt)} was not taken: ${CHOICE[R.decision].chosen} had already been chosen.`,
        ]
      : [];
  return {
    record: {
      ...R,
      ...(R.decision == null && L.decision != null ? { decision: L.decision } : null),
      ...(R.mrfId == null && L.mrfId != null ? { mrfId: L.mrfId } : null),
    },
    words,
  };
}

/** The first end of a use stands. */
function useOnTop(R: OperatingLog, L: OperatingLog, ctx: OnTopContext): OnTop {
  if (R.endAt != null) {
    if (L.endAt == null || (sameMinute(L.endAt, R.endAt) && L.endMeter === R.endMeter)) return { record: R, words: [] };
    const hours = R.endMeter != null ? `, at ${fmtMeter(R.endMeter)} hours` : '';
    return {
      record: R,
      words: [`Your end of use of ${ctx.unitOf(R.equipmentId)} at ${fmtTime(L.endAt)} was not taken: its use had already been ended at ${fmtTime(R.endAt)}${hours}.`],
    };
  }
  if (L.endAt == null) return { record: R, words: [] };
  const { endAt, endMeter, fuelGal, notes, parkedSafely } = L;
  return { record: { ...R, ...present({ endAt, endMeter, fuelGal, notes, parkedSafely }) }, words: [] };
}

const sameFix = (a: ExamFix, b: ExamFix) => a.at === b.at && a.by === b.by && a.note === b.note;
const PRINTED = new Map(AREA_CONDITIONS.map((c) => [c.id, c.label]));

/** On each line, the first date fixed stands and a request pointer goes where there is none (withFix, withMrf). */
function examOnTop(R: AreaExam, L: AreaExam): OnTop {
  let record = R;
  const words: string[] = [];
  const onLine = (key: string, mine: ExamRow | ExamCondition, theirs: ExamRow | ExamCondition | undefined, name: string) => {
    if (!theirs) return;
    if (mine.fixed && !theirs.fixed) record = withFix(record, key, mine.fixed);
    else if (mine.fixed && theirs.fixed && !sameFix(mine.fixed, theirs.fixed)) {
      words.push(`Your date fixed for ${name} at the ${R.area} was not taken: ${fmtDate(theirs.fixed.at)} was already recorded.`);
    }
    if (mine.mrfId && !theirs.mrfId) record = withMrf(record, key, mine.mrfId);
  };
  for (const row of L.rows) {
    const theirs = R.rows.find((r) => r.id === row.id);
    onLine(`row:${row.id}`, row, theirs, theirs?.label ?? row.label);
  }
  for (const condition of L.conditions) {
    onLine(`cond:${condition.id}`, condition, R.conditions.find((c) => c.id === condition.id), PRINTED.get(condition.id) ?? condition.id);
  }
  return { record, words };
}

// ---- A maintenance request ----------------------------------------------------------------------------------

const STEPS: readonly MrfStatus[] = ['open', 'in_progress', 'completed'];
const further = (a: MrfStatus, b: MrfStatus) => (STEPS.indexOf(b) > STEPS.indexOf(a) ? b : a);
/** An entry of a request's history is the same entry when its time, who made it, its status and who it assigns match. */
const sameEntry = (a: MrfEvent, b: MrfEvent) => a.at === b.at && a.by === b.by && a.status === b.status && a.assignedTo === b.assignedTo;
const inHistory = (history: readonly MrfEvent[], entry: MrfEvent) => history.some((e) => sameEntry(e, entry));

/** The furthest step of the work, completion over start, with what was written for it. */
function furthest(work: readonly MrfEvent[], L: Mrf): { completed: boolean; remarks?: string } {
  const done = work.find((e) => e.status === 'completed');
  if (done) return { completed: true, remarks: L.remarks ?? done.note };
  return { completed: false, remarks: work[work.length - 1].note };
}

const OPEN_AGAIN = 'The condition on the pre shift exam is open again.';

/**
 * The phone's exam with the date fixed taken back that this completion wrote (completeMrf, withFix): on the line the
 * request was sent on (`findingKey`), where the date fixed is the completion's own, its time, who did the work and
 * the remarks. Undefined when the phone does not have the exam, or the line holds another date fixed (the first
 * stands: it was not this completion's).
 */
function reopened(L: Mrf, ctx: OnTopContext): AreaExam | undefined {
  if (!L.examId || !L.findingKey || L.completedAt == null || L.completedBy == null) return undefined;
  const exam = ctx.examOf?.(L.examId);
  if (!exam) return undefined;
  const fix: ExamFix = { at: L.completedAt, by: L.completedBy, note: L.remarks };
  const cut = L.findingKey.indexOf(':');
  const [line, id] = [L.findingKey.slice(0, cut), L.findingKey.slice(cut + 1)];
  const open = <T extends ExamRow | ExamCondition>(l: T): T => {
    const { fixed: _, ...rest } = l;
    return rest as T;
  };
  const wrote = (l: ExamRow | ExamCondition) => l.id === id && !!l.fixed && sameFix(l.fixed, fix);
  if (line === 'row' && exam.rows.some(wrote)) return { ...exam, rows: exam.rows.map((r) => (wrote(r) ? open(r) : r)) };
  if (line === 'cond' && exam.conditions.some(wrote)) return { ...exam, conditions: exam.conditions.map((c) => (wrote(c) ? open(c) : c)) };
  return undefined;
}

/**
 * A request's history is theirs followed by the entries of mine it lacks, where
 * the rules allow them, and its status the further on. An entry was made here
 * when its maker is one of the phone's own people (`whose`), and the rules for
 * assigning and working a request hold it: work goes on only where its maker
 * may work the request, a supervisor here (only the phone's person can be) or
 * the person it is assigned to. Entries others made, the phone had from the
 * company: they go on as they are, an assignment among them only where theirs
 * has none this phone had not seen, and nothing is said of them. A completion
 * made here that is not taken also takes back the date fixed it wrote on the
 * exam line the request was sent on (`exam`), and says the condition is open
 * again. One completed at the company first is not: the first date fixed on
 * the line comes with the company's exam (examOnTop).
 */
function requestOnTop(R: Mrf, L: Mrf, ctx: OnTopContext): OnTop {
  const n = R.number;
  const added = L.history.filter((e) => !inHistory(R.history, e));
  const madeHere = (e: MrfEvent) => ctx.whose.includes(e.by);
  const myWork = added.filter((e) => madeHere(e) && e.assignedTo == null);

  if (R.status === 'completed') {
    if (!myWork.length) return { record: R, words: [] };
    const { completed, remarks } = furthest(myWork, L);
    return {
      record: R,
      words: [
        `Request #${n} was completed by ${ctx.nameOf(R.completedBy)} first. Your ${completed ? 'completion' : 'start of work'} was not taken${remarks ? `: “${remarks}”` : ''}.`,
      ],
    };
  }

  const words: string[] = [];
  const taken = new Set<MrfEvent>();
  // Assigning it is a supervisor's, and goes only where theirs has no assignment this phone had not seen.
  const assignedFirst = R.history.some((e) => e.assignedTo != null && !inHistory(L.history, e));
  let assignedTo = R.assignedTo;
  for (const e of added) {
    if (e.assignedTo == null) continue;
    if (assignedFirst) {
      if (madeHere(e)) words.push(`Request #${n} was assigned to ${ctx.nameOf(R.assignedTo)} first. Your assignment to ${ctx.nameOf(e.assignedTo)} was not sent.`);
    } else if (madeHere(e) && !ctx.supervisor) {
      words.push(`Your assignment of request #${n} to ${ctx.nameOf(e.assignedTo)} was not sent: only a supervisor assigns a request.`);
    } else {
      taken.add(e);
      assignedTo = e.assignedTo;
    }
  }
  // The work on it is a supervisor's here, or the person it is assigned to.
  const mayWork = (e: MrfEvent) => (ctx.supervisor && e.by === ctx.me) || assignedTo === e.by;
  const notTaken = myWork.filter((e) => !mayWork(e));
  for (const e of added) if (e.assignedTo == null && !notTaken.includes(e)) taken.add(e);
  // A completion made here that is not taken takes back the date fixed it wrote on its exam line: the request is still
  // open at the company, so the condition is open again.
  let exam: AreaExam | undefined;
  if (notTaken.length) {
    const { completed, remarks } = furthest(notTaken, L);
    exam = completed ? reopened(L, ctx) : undefined;
    const whose = assignedTo != null ? `it is assigned to ${ctx.nameOf(assignedTo)} now` : 'it is not assigned to you now';
    words.push(`Request #${n} was not taken as ${completed ? 'completed' : 'started'}: ${whose}.${remarks ? ` Your remarks are kept here: “${remarks}”.` : ''}${exam ? ` ${OPEN_AGAIN}` : ''}`);
  }
  const reopenedExam = exam ? { exam } : null;
  if (!taken.size) return { record: R, words, ...reopenedExam };

  const put = added.filter((e) => taken.has(e));
  const { completedAt, completedBy, timeSpent, remarks } = L;
  return {
    record: {
      ...R,
      ...(assignedTo !== R.assignedTo ? { assignedTo } : null),
      status: put.reduce<MrfStatus>((status, e) => further(status, e.status), R.status),
      ...(put.some((e) => e.status === 'completed') ? present({ completedAt, completedBy, timeSpent, remarks }) : null),
      history: [...R.history, ...put],
    },
    words,
    ...reopenedExam,
  };
}
