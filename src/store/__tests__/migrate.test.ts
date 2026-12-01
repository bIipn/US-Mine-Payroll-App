import { sha256 } from '../../util/hash';
import type { Company } from '../../domain/company';
import { freshReceiving } from '../../domain/receive';
import { migratePersisted, STATE_VERSION } from '../migrate';

const COMPANY: Company = { name: 'Example Aggregates Co.', state: 'NV', pay: null };

const v1 = {
  session: { accountId: 'a1', employeeId: 'e1' },
  seededAt: 1_700_000_000_000,
  employees: [{ id: 'e1', firstName: 'Ana', lastName: 'Diaz', role: 'employee', active: true }],
  shifts: [{ id: 's1' }],
  settings: { lunchReminders: false },
};

describe('migratePersisted', () => {
  it('reloads the sample data in a preview build saved before paid leave existed', () => {
    const next = migratePersisted(v1, 1, true, COMPANY);
    // Clearing seededAt is what makes the app load the sample data again at start-up.
    expect(next.seededAt).toBeNull();
    expect(next.session).toBeNull();
    expect(next.leave).toEqual([]);
    expect(next.payRates).toEqual({});
    // A person's own settings survive the reload.
    expect(next.settings).toEqual({ lunchReminders: false, company: COMPANY });
  });

  it('keeps every real record in a live build and only adds the new empty lists', () => {
    const next = migratePersisted(v1, 1, false, COMPANY);
    expect(next.seededAt).toBe(1_700_000_000_000);
    expect(next.session).toEqual({ accountId: 'a1', employeeId: 'e1' });
    expect(next.shifts).toEqual([{ id: 's1' }]);
    expect(next.leave).toEqual([]);
    expect(next.payRates).toEqual({});
  });

  describe('from before lunch ended by itself', () => {
    const start = new Date(2026, 10, 13, 11, 0).getTime();
    const v2 = {
      ...v1,
      leave: [{ id: 'lv1' }],
      payRates: { e1: 2500 },
      shifts: [
        { id: 's1', lunches: [{ start: { at: start } }] },
        { id: 's2', lunches: [{ start: { at: start }, end: { at: start + 34 * 60_000, geo: { inside: true } } }] },
        { id: 's3', lunches: [] },
      ],
    };

    it('gives a lunch saved with no end its automatic end, 30 minutes after it started', () => {
      const next = migratePersisted(v2, 2, false, COMPANY) as typeof v2;
      expect(next.shifts[0].lunches[0]).toEqual({ start: { at: start }, end: { at: start + 30 * 60_000, auto: true } });
      // A lunch that was punched back in from stays exactly as it was recorded.
      expect(next.shifts[1]).toEqual(v2.shifts[1]);
      expect(next.shifts[2]).toEqual(v2.shifts[2]);
      expect(next.session).toEqual(v1.session);
      expect(next.leave).toEqual([{ id: 'lv1' }]);
    });

    it('reloads the sample data in a preview build, so its lunches follow the new rule', () => {
      const next = migratePersisted(v2, 2, true, COMPANY);
      expect(next.seededAt).toBeNull();
      expect(next.session).toBeNull();
      expect(next.payRates).toEqual({ e1: 2500 });
    });
  });

  describe('from before the paper forms were built in', () => {
    const v3 = {
      ...v1,
      leave: [{ id: 'lv1' }],
      payRates: { e1: 2500 },
      // A checklist signed on the old lines, and a request for a unit.
      inspections: [{ id: 'i1', templateId: 'preop_loader', answers: [{ itemId: 'fn_brakes', answer: 'bo', note: 'Pedal fades' }] }],
      mrfs: [{ id: 'm1', number: 1001, equipmentId: 'eq1', status: 'open' }],
    };

    it('keeps every record in a live build exactly as it was signed, and starts the exams', () => {
      const next = migratePersisted(v3, 3, false, COMPANY);
      expect(next.inspections).toEqual(v3.inspections);
      expect(next.mrfs).toEqual(v3.mrfs);
      expect(next.exams).toEqual([]);
      expect(next.areaSheets).toEqual([]);
      expect(next.session).toEqual(v1.session);
    });

    it('reloads the sample data in a preview build, so its cards are on the real 21 lines', () => {
      const next = migratePersisted(v3, 3, true, COMPANY);
      expect(next.seededAt).toBeNull();
      expect(next.session).toBeNull();
    });
  });

  describe('from before a completed request kept its own date', () => {
    const done = (at: number) => ({ at, by: 'e6', status: 'completed', note: 'Replaced backup alarm and tested in reverse' });
    const v4 = {
      ...v1,
      leave: [{ id: 'lv1' }],
      payRates: { e1: 2500 },
      exams: [{ id: 'x1' }],
      areaSheets: [{ id: 'crusher' }],
      mrfs: [
        { id: 'm1', number: 1001, status: 'completed', createdAt: 1000, history: [{ at: 1000, by: 'e1', status: 'open' }, done(5000)] },
        { id: 'm2', number: 1002, status: 'open', createdAt: 1500, history: [{ at: 1500, by: 'e1', status: 'open' }] },
        { id: 'm3', number: 1003, status: 'completed', createdAt: 2000, completedAt: 9000, completedBy: 'e2', remarks: 'As entered', history: [done(9500)] },
        { id: 'm4', number: 1004, status: 'completed', createdAt: 2500 },
      ],
    };

    it('fills in date completed, completed by and remarks from the history, in a live build', () => {
      const next = migratePersisted(v4, 4, false, COMPANY) as typeof v4;
      expect(next.mrfs[0]).toEqual({ ...v4.mrfs[0], completedAt: 5000, completedBy: 'e6', remarks: 'Replaced backup alarm and tested in reverse' });
      // An open request, one that already has its fields, and one with no history are left as they are.
      expect(next.mrfs.slice(1)).toEqual(v4.mrfs.slice(1));
      expect(next.exams).toEqual(v4.exams);
      expect(next.session).toEqual(v1.session);
    });

    it('reloads the sample data in a preview build, so it shows the sample areas of this version', () => {
      const next = migratePersisted(v4, 4, true, COMPANY);
      expect(next.seededAt).toBeNull();
      expect(next.session).toBeNull();
    });
  });

  it('gives saved settings the company the build starts with, and keeps everything else', () => {
    const v5 = { ...v1, leave: [], payRates: {}, exams: [], areaSheets: [], settings: { lunchReminders: false, workweekStartsOn: 1 } };
    const next = migratePersisted(v5, 5, false, COMPANY);
    expect(next.settings).toEqual({ lunchReminders: false, workweekStartsOn: 1, company: COMPANY });
    expect(next.shifts).toEqual([{ id: 's1' }]);
    expect(next.seededAt).toBe(1_700_000_000_000);
  });

  it('keeps a company that is already saved', () => {
    const own: Company = { name: 'Another Co.', state: 'TX', pay: null };
    const v6 = { ...v1, settings: { lunchReminders: false, company: own } };
    expect((migratePersisted(v6, 5, false, COMPANY).settings as { company: Company }).company).toBe(own);
  });

  it('starts a phone with nothing sent to a server yet, and keeps every record to send', () => {
    const v6 = { ...v1, leave: [], payRates: {}, exams: [], areaSheets: [], settings: { lunchReminders: false, company: COMPANY } };
    const next = migratePersisted(v6, 6, false, COMPANY);
    expect(next.synced).toEqual({});
    expect(next.shifts).toEqual([{ id: 's1' }]);
    expect(next.seededAt).toBe(1_700_000_000_000);
  });

  it('swaps the location that used to be built in for the site this build starts with', () => {
    // A made-up pin stands in for the old built-in one, which is known to the app only by its hash.
    const builtIn = { name: 'Old plant', center: { lat: 10.5, lng: -20.25 }, radiusM: 1250 };
    const oldPin = sha256('10.5,-20.25');
    const v7 = { ...v1, settings: { lunchReminders: false, company: COMPANY, site: builtIn }, synced: {} };
    const own = { name: 'North pit', center: { lat: 40.25, lng: -117.5 }, radiusM: 1000 };
    expect((migratePersisted(v7, 7, false, COMPANY, own, oldPin).settings as { site: unknown }).site).toEqual(own);
    expect((migratePersisted(v7, 7, false, COMPANY, null, oldPin).settings as { site: unknown }).site).toBeNull();
    const moved = { ...builtIn, center: { lat: 40.1, lng: -117.2 } };
    const kept = { ...v7, settings: { ...v7.settings, site: moved } };
    expect((migratePersisted(kept, 7, false, COMPANY, own, oldPin).settings as { site: unknown }).site).toBe(moved);
  });

  it('starts a phone connected to no company, and keeps what it has to send', () => {
    const v8 = { ...v1, leave: [], payRates: {}, exams: [], areaSheets: [], settings: { lunchReminders: false, company: COMPANY }, synced: {} };
    const next = migratePersisted(v8, 8, false, COMPANY);
    expect(next.connectedCompany).toBeNull();
    expect(next.syncedWith).toBeNull();
    expect(next.synced).toEqual({});
    expect(next.shifts).toEqual([{ id: 's1' }]);
    expect(next.session).toEqual({ accountId: 'a1', employeeId: 'e1' });
    expect(next.seededAt).toBe(1_700_000_000_000);
  });

  it('starts receiving the company’s records on a connected phone, a supervisor’s keeping its powers until the first answer', () => {
    const v9 = {
      ...v1, leave: [], payRates: {}, exams: [], areaSheets: [], settings: { lunchReminders: false, company: COMPANY },
      synced: { 'shift:s1': 'abc' },
      syncedWith: 'c-a',
      connectedCompany: { id: 'c-a', name: 'Test Pit A', role: 'supervisor', userId: 'u1' },
    };
    const next = migratePersisted(v9, 9, false, COMPANY);
    // Version 11 then reads from the start under the next epoch, and what an older build noted as sent is not yet proof.
    const from9 = { epoch: 2, unconfirmed: { 'shift:s1': true } };
    expect(next.receiving).toEqual({ ...freshReceiving('c-a', 'supervisor'), ...from9 });
    expect(next.synced).toEqual({ 'shift:s1': 'abc' });
    expect(next.shifts).toEqual([{ id: 's1' }]);
    expect(next.employees).toEqual(v1.employees);
    // A crew role is never carried over: the first answer from the company decides, and takes payroll IDs off.
    const crew = migratePersisted({ ...v9, connectedCompany: { ...v9.connectedCompany, role: 'employee' } }, 9, false, COMPANY);
    expect(crew.receiving).toEqual({ ...freshReceiving('c-a', null), ...from9 });
    // A phone that had left its company carries no role over either, and what it noted as sent to that company is no proof.
    expect(migratePersisted({ ...v9, connectedCompany: null }, 9, false, COMPANY).receiving).toEqual({ ...freshReceiving('c-a', null), unconfirmed: { 'shift:s1': true } });
    // One that names no company keeps nothing about receiving: joining a company starts what it notes as sent from nothing.
    expect(migratePersisted({ ...v9, connectedCompany: null, syncedWith: null }, 9, false, COMPANY).receiving).toBeNull();
  });

  describe('from before a phone received every kind', () => {
    /** What version 10 kept about receiving: no reads, wholeAt, keptFrom or unconfirmed. */
    const receiving10 = {
      company: 'c-a',
      epoch: 3,
      cursor: 412,
      caughtUpAt: 1_700_000_500_000,
      pageSize: 100,
      role: 'employee',
      name: { firstName: 'Ana', lastName: 'Diaz' },
      // A unit's change sent with no answer read yet, and the deletion of a cut punch on its way.
      sent: { 'equipment:q1': 'r-q2', 'denied:d-cut': 'deleted' },
      units: { q1: { status: 'ready', meter: 12 } },
      unreadable: ['areaSheet:a9'],
      // The company would not take a crew sign-in's deletions: the cut punch's, and paid leave taken off.
      held: { 'denied:d-cut': { rev: 'deleted', reason: 'supervisor_only' }, 'leave:lv-off': { rev: 'deleted', reason: 'supervisor_only', seen: true } },
      gone: {},
      notices: [{ id: 'n1', at: 1_700_000_400_000, words: 'Something' }],
    };
    const v10 = {
      ...v1,
      leave: [{ id: 'lv1' }],
      payRates: { e1: 2500 },
      exams: [{ id: 'x1' }],
      areaSheets: [{ id: 'a1' }],
      // The last punches kept: an earlier build cut d-cut, the oldest past 200, off the phone.
      denied: [{ id: 'd-kept', employeeId: 'e1', at: 5 }],
      settings: { lunchReminders: false, company: COMPANY },
      synced: {
        'settings:company': 'r-set',
        'employee:e1': 'r-e1',
        'equipment:q1': 'r-q1',
        'areaSheet:a1': 'r-a1',
        'shift:s1': 'r-s1',
        'denied:d-kept': 'r-d1',
        'denied:d-cut': 'r-d2',
        'leave:lv1': 'r-l1',
        'leave:lv-off': 'r-l2',
        'inspection:i1': 'r-i1',
        'opLog:o1': 'r-o1',
        'exam:x1': 'r-x1',
        'mrf:m1': 'r-m1',
      },
      syncedWith: 'c-a',
      connectedCompany: { id: 'c-a', name: 'Test Pit A', role: 'employee', userId: 'u1' },
      joinAsked: null,
      receiving: receiving10,
    };
    const { 'denied:d-cut': _cut, ...syncedLeft } = v10.synced;

    it('version 11 reads every kind again from the start, keeps caughtUpAt, marks the seven kinds unconfirmed, and cancels a cut punch’s waiting deletion, its mark and its hold', () => {
      const next = migratePersisted(v10, 10, false, COMPANY);
      expect(next.receiving).toEqual({
        ...receiving10,
        epoch: 4,
        cursor: 0,
        // It had read the four kinds to the end, so the account stays open and it reads every kind.
        caughtUpAt: 1_700_000_500_000,
        reads: 2,
        wholeAt: null,
        keptFrom: null,
        // Every synced key of the seven kinds: an older build's entry is no proof the company holds that version.
        unconfirmed: {
          'shift:s1': true,
          'denied:d-kept': true,
          'leave:lv1': true,
          'leave:lv-off': true,
          'inspection:i1': true,
          'opLog:o1': true,
          'exam:x1': true,
          'mrf:m1': true,
        },
        sent: { 'equipment:q1': 'r-q2' },
        held: { 'leave:lv-off': { rev: 'deleted', reason: 'supervisor_only', seen: true } },
        // Version 12: no link to the sign-in's person known yet.
        person: null,
        personFrom: null,
        // Version 13: an older build did not keep where the row passed over is, so the next start reads from the start,
        // nor the epoch it was passed over in, so the first catch-up after it judges it (−1, lower than any epoch).
        unreadableSeq: { 'areaSheet:a9': 0 },
        unreadableIn: { 'areaSheet:a9': -1 },
      });
      // The cut punch's entry is gone, so no deletion is sent for it. Paid leave taken off still goes as one.
      expect(next.synced).toEqual(syncedLeft);
      expect(next.synced).toHaveProperty(['leave:lv-off'], 'r-l2');
      // Every record, the account open on the phone and the company it sends to stay as they were.
      const { receiving: _r, synced: _s, ...rest } = v10;
      expect(next).toMatchObject(rest);
    });

    it('reads the four kinds first on a phone that had not read them to the end', () => {
      const next = migratePersisted({ ...v10, receiving: { ...receiving10, caughtUpAt: null, cursor: 40 } }, 10, false, COMPANY);
      expect(next.receiving).toMatchObject({ epoch: 4, cursor: 0, caughtUpAt: null, reads: 1, wholeAt: null, keptFrom: null });
    });

    it('changes nothing on a phone never connected', () => {
      const never = { ...v10, denied: [], synced: {}, syncedWith: null, connectedCompany: null, receiving: null };
      expect(migratePersisted(never, 10, false, COMPANY)).toEqual(never);
    });

    it('marks the seven kinds unconfirmed, and cancels a cut punch’s deletion, on a phone that left its company before it kept anything about receiving', () => {
      const left = { ...v10, connectedCompany: null, receiving: null };
      const next = migratePersisted(left, 10, false, COMPANY);
      // It starts keeping what a phone that leaves its company now keeps: joined to the same company again, its older notes
      // of what was sent do not read as proof. Nothing is carried over of who its sign-in was, and it reads the four kinds first.
      const started = {
        ...freshReceiving('c-a', null),
        unconfirmed: {
          'shift:s1': true,
          'denied:d-kept': true,
          'leave:lv1': true,
          'leave:lv-off': true,
          'inspection:i1': true,
          'opLog:o1': true,
          'exam:x1': true,
          'mrf:m1': true,
        },
      };
      expect(next.receiving).toEqual(started);
      expect(next.synced).toEqual(syncedLeft);
      // It is still joined to no company, and every record stays as it was.
      const { receiving: _r, synced: _s, ...rest } = left;
      expect(next).toMatchObject(rest);
      expect(next.connectedCompany).toBeNull();
      // Joined again under version 10 and closed before its first round, which starts receiving: the same, a supervisor's role not carried over.
      const joined = { ...v10, receiving: null, connectedCompany: { ...v10.connectedCompany, role: 'supervisor' } };
      expect(migratePersisted(joined, 10, false, COMPANY).receiving).toEqual(started);
    });

    it('keeps nothing about receiving on a phone that left its company with none of the seven kinds noted as sent, or that names no company', () => {
      const four = { 'settings:company': 'r-set', 'employee:e1': 'r-e1', 'equipment:q1': 'r-q1', 'areaSheet:a1': 'r-a1' };
      const left = { ...v10, connectedCompany: null, receiving: null, synced: four };
      expect(migratePersisted(left, 10, false, COMPANY)).toEqual(left);
      // A cut punch's note alone goes, and leaves nothing to mark.
      expect(migratePersisted({ ...left, synced: { ...four, 'denied:d-cut': 'r-d2' } }, 10, false, COMPANY)).toEqual(left);
      // Notes about no company: joining one empties them (connectCompany), so there is nothing to keep unconfirmed.
      const unnamed = { ...v10, connectedCompany: null, syncedWith: null, receiving: null };
      expect(migratePersisted(unnamed, 10, false, COMPANY)).toEqual({ ...unnamed, synced: syncedLeft });
    });

    it('copes with a preview’s sample store, and with one that never kept turned-down punches or what was sent', () => {
      const preview = { ...v1, leave: [], payRates: {}, exams: [], areaSheets: [], settings: { lunchReminders: false, company: COMPANY }, synced: {}, syncedWith: null, connectedCompany: null, joinAsked: null, receiving: null };
      // The samples are loaded again, as at every change of the saved shape, and nothing is made up about receiving.
      expect(migratePersisted(preview, 10, true, COMPANY)).toEqual({ ...preview, seededAt: null, session: null });
      const bare = { session: null, settings: { lunchReminders: true, company: COMPANY } };
      expect(migratePersisted(bare, 10, false, COMPANY)).toEqual(bare);
    });
  });

  describe('from before a phone kept whom its sign-in is linked to', () => {
    /** What version 11 kept about receiving: no person and no personFrom. */
    const receiving11 = {
      company: 'c-a',
      epoch: 4,
      cursor: 412,
      reads: 2,
      caughtUpAt: 1_700_000_500_000,
      wholeAt: 1_700_000_600_000,
      keptFrom: 1_690_000_000_000,
      pageSize: 100,
      role: 'employee',
      name: { firstName: 'Ana', lastName: 'Diaz' },
      sent: { 'equipment:q1': 'r-q2' },
      units: { q1: { status: 'ready', meter: 12 } },
      unreadable: ['areaSheet:a9'],
      // Work on a request the company would not take from this sign-in, and paid leave taken off.
      held: { 'mrf:m1': { rev: 'r-m2', reason: 'not_yours' }, 'leave:lv-off': { rev: 'deleted', reason: 'supervisor_only', seen: true } },
      unconfirmed: { 'shift:s1': true },
      gone: {},
      notices: [{ id: 'n1', at: 1_700_000_400_000, words: 'Something' }],
    };
    const v11 = {
      ...v1,
      leave: [{ id: 'lv1' }],
      payRates: { e1: 2500 },
      exams: [{ id: 'x1' }],
      areaSheets: [{ id: 'a1' }],
      denied: [{ id: 'd-kept', employeeId: 'e1', at: 5 }],
      mrfs: [{ id: 'm1', status: 'in_progress' }],
      settings: { lunchReminders: false, company: COMPANY },
      synced: { 'employee:e1': 'r-e1', 'shift:s1': 'r-s1', 'mrf:m1': 'r-m1' },
      syncedWith: 'c-a',
      connectedCompany: { id: 'c-a', name: 'Test Pit A', role: 'employee', userId: 'u1' },
      joinAsked: null,
      receiving: receiving11,
    };

    it('version 12 gives a saved receiving person and personFrom null and changes nothing else', () => {
      // The next standing read gives them, and reads everything again once the company links the sign-in to its person.
      // Version 13's step runs after it and notes the row passed over at 0, in epoch −1 (see the next describe).
      const after = { ...receiving11, person: null, personFrom: null, unreadableSeq: { 'areaSheet:a9': 0 }, unreadableIn: { 'areaSheet:a9': -1 } };
      expect(migratePersisted(v11, 11, false, COMPANY)).toEqual({ ...v11, receiving: after });
      // A phone that left its company and kept what it knew of receiving from it: the same.
      const left = { ...v11, connectedCompany: null };
      expect(migratePersisted(left, 11, false, COMPANY)).toEqual({ ...left, receiving: after });
    });

    it('changes nothing on a phone never connected, and copes with a preview’s sample store and one that kept nothing about receiving', () => {
      const never = { ...v11, denied: [], synced: {}, syncedWith: null, connectedCompany: null, receiving: null };
      expect(migratePersisted(never, 11, false, COMPANY)).toEqual(never);
      // The samples are loaded again, as at every change of the saved shape, and nothing is made up about receiving.
      const preview = { ...v1, leave: [], payRates: {}, exams: [], areaSheets: [], settings: { lunchReminders: false, company: COMPANY }, synced: {}, syncedWith: null, connectedCompany: null, joinAsked: null, receiving: null };
      expect(migratePersisted(preview, 11, true, COMPANY)).toEqual({ ...preview, seededAt: null, session: null });
      const bare = { session: null, settings: { lunchReminders: true, company: COMPANY } };
      expect(migratePersisted(bare, 11, false, COMPANY)).toEqual(bare);
    });

  });

  describe('from before a phone kept where each row it passed over is', () => {
    /** What version 12 kept about receiving: the rows it passed over, but not where they are on the company's list. */
    const receiving12 = {
      company: 'c-a',
      epoch: 4,
      cursor: 412,
      reads: 2,
      caughtUpAt: 1_700_000_500_000,
      wholeAt: 1_700_000_600_000,
      keptFrom: 1_690_000_000_000,
      pageSize: 100,
      role: 'employee',
      name: { firstName: 'Ana', lastName: 'Diaz' },
      sent: { 'equipment:q1': 'r-q2' },
      units: { q1: { status: 'ready', meter: 12 } },
      unreadable: ['areaSheet:a9', 'inspection:i9'],
      held: { 'leave:lv-off': { rev: 'deleted', reason: 'supervisor_only', seen: true } },
      unconfirmed: { 'shift:s1': true },
      gone: {},
      notices: [{ id: 'n1', at: 1_700_000_400_000, words: 'Something' }],
      person: 'e1',
      personFrom: '2026-11-02T14:05:00+00:00',
    };
    const v12 = {
      ...v1,
      leave: [{ id: 'lv1' }],
      payRates: { e1: 2500 },
      exams: [{ id: 'x1' }],
      areaSheets: [{ id: 'a1' }],
      denied: [{ id: 'd-kept', employeeId: 'e1', at: 5 }],
      settings: { lunchReminders: false, company: COMPANY },
      synced: { 'employee:e1': 'r-e1', 'areaSheet:a1': 'r-a1', 'shift:s1': 'r-s1' },
      syncedWith: 'c-a',
      connectedCompany: { id: 'c-a', name: 'Test Pit A', role: 'employee', userId: 'u1' },
      joinAsked: null,
      receiving: receiving12,
    };

    it('version 13 reads each row passed over again from the start, once, judges each at the first catch-up after it, and changes nothing else', () => {
      // An older build did not keep where each is on the company's list: 0, so the next start reads from the start, with
      // no window where the phone has read every kind (wholeAt stays), and notes where each is as it passes them over again.
      // Nor the epoch each was last passed over in: −1, lower than any, so a row that does not come again in the first
      // read to the end after it leaves the list, and one that comes is of that read's epoch from then on.
      expect(migratePersisted(v12, 12, false, COMPANY)).toEqual({
        ...v12,
        receiving: { ...receiving12, unreadableSeq: { 'areaSheet:a9': 0, 'inspection:i9': 0 }, unreadableIn: { 'areaSheet:a9': -1, 'inspection:i9': -1 } },
      });
      // A phone that passed nothing over has nothing to read again.
      const none = { ...v12, receiving: { ...receiving12, unreadable: [] } };
      expect(migratePersisted(none, 12, false, COMPANY)).toEqual({ ...none, receiving: { ...none.receiving, unreadableSeq: {}, unreadableIn: {} } });
    });

    it('changes nothing on a phone that keeps nothing about receiving', () => {
      const never = { ...v12, denied: [], synced: {}, syncedWith: null, connectedCompany: null, receiving: null };
      expect(migratePersisted(never, 12, false, COMPANY)).toEqual(never);
    });

    it('leaves a state already at version 13 alone', () => {
      const at13 = { ...v12, receiving: { ...receiving12, unreadableSeq: { 'areaSheet:a9': 52, 'inspection:i9': 0 }, unreadableIn: { 'areaSheet:a9': 6, 'inspection:i9': -1 } } };
      expect(migratePersisted(at13, 13, false, COMPANY)).toEqual(at13);
      expect(STATE_VERSION).toBe(13);
    });
  });

  it('leaves data from the current version alone', () => {
    const v7 = {
      ...v1, leave: [{ id: 'lv1' }], payRates: { e1: 2500 }, exams: [{ id: 'x1' }], areaSheets: [{ id: 'crusher' }],
      mrfs: [{ id: 'm1', status: 'completed', history: [{ at: 5000, by: 'e6', status: 'completed', note: 'Done' }] }],
      settings: { lunchReminders: false, company: COMPANY },
      synced: { 'shift:s1': 'abc' },
      syncedWith: 'c-a',
      connectedCompany: { id: 'c-a', name: 'Test Pit A', role: 'employee' },
    };
    expect(migratePersisted({ ...v7, receiving: null }, STATE_VERSION, true, COMPANY, null)).toEqual({ ...v7, receiving: null });
  });

  it('copes with nothing saved', () => {
    expect(migratePersisted(undefined, 1, false, COMPANY)).toEqual({
      leave: [], payRates: {}, exams: [], areaSheets: [], synced: {}, syncedWith: null, connectedCompany: null, joinAsked: null, receiving: null,
    });
  });
});
