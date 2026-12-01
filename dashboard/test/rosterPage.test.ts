import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import type { Company } from '@app/domain/company';
import type { Employee } from '@app/domain/types';

import type { JoinRequestRow, RecordRow, RosterRow, RosterSignIn } from '../src/lib/server';
import { rosterRow } from './fixtures';
import { drawIn } from './standInDom';

/**
 * The Roster page, drawn once on the server side of React for a made-up
 * company, against a stand-in for the company it opens on; nothing reaches a
 * network. It shows what the page says before anything is pressed: which row
 * is whose, the lists of who is on one roster and not the other, and the
 * fields and questions as a screen reader meets them. Where a test has to
 * press something, the page is drawn into a stand-in document instead
 * (`drawIn`), against the same stand-in server. Every name here is made up.
 */

const page = vi.hoisted(() => ({ ctx: null as unknown }));

/**
 * The roster table of the stand-in server. `linked` says whether it has the two columns that link a row to its
 * person, `employee_id` and `person_from` (migration 20261130000400): the dashboard is deployed by itself, and
 * can reach a server from before them.
 */
const db = vi.hoisted(() => ({
  linked: false,
  roster: [] as Record<string, unknown>[],
  /** The ids of the company's live people, which the server checks a link against. */
  people: [] as string[],
}));

vi.mock('../src/lib/supabase', () => {
  const answer = (value: unknown) => Object.assign(Promise.resolve(value), { abortSignal: () => Promise.resolve(value) });
  const none: Record<string, unknown> = {};
  for (const step of ['select', 'eq', 'order', 'range', 'gt', 'in']) none[step] = () => none;
  none.maybeSingle = () => Promise.resolve({ data: null, error: null });

  // The roster table as PostgREST answers for it. A column the server does not have is refused by name:
  // 42703 when it is asked for, PGRST204 when it is written. `*` gives the columns there are.
  const LINK = ['employee_id', 'person_from'];
  type Row = Record<string, unknown>;
  const roster = () => {
    let op: 'select' | 'insert' | 'update' = 'select';
    let body: Row = {};
    let added: Row[] = [];
    let columns: string | null = null;
    const where: [string, unknown][] = [];
    const unknown = (names: string[]) => (db.linked ? undefined : names.find((n) => LINK.includes(n)));
    const run = (): { data: unknown; error: unknown } => {
      const named = unknown([...(columns && columns !== '*' ? columns.split(',') : []), ...where.map(([column]) => column)]);
      if (named) return { data: null, error: { code: '42703', message: `column roster.${named} does not exist` } };
      const back = (rows: Row[]) => (columns === null ? null : rows.map((row) => (columns === '*' ? { ...row } : Object.fromEntries((columns as string).split(',').map((c) => [c, row[c]])))));
      const found = db.roster.filter((row) => where.every(([column, value]) => row[column] === value));
      if (op === 'select') return { data: back(found), error: null };
      const written = unknown(Object.keys(op === 'insert' ? added[0] ?? {} : body));
      if (written) return { data: null, error: { code: 'PGRST204', message: `Could not find the '${written}' column of 'roster' in the schema cache` } };
      if (op === 'insert') {
        const rows = added.map((row, i) => ({
          id: `row-new-${db.roster.length + i + 1}`, title: null, role: 'employee', active: true, user_id: null, claimed_at: null, created_at: '2026-11-20T18:00:00.000Z',
          ...(db.linked ? { employee_id: null, person_from: null } : null),
          ...row,
        }));
        db.roster.push(...rows);
        return { data: back(rows), error: null };
      }
      const to = body.employee_id;
      for (const row of found) {
        if (typeof to !== 'string') continue;
        // One row for a person in a company (roster_one_row_per_person), then the trigger: a live person of the company.
        if (db.roster.some((r) => r !== row && r.company_id === row.company_id && r.employee_id === to)) {
          return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "roster_one_row_per_person"' } };
        }
        if (!db.people.includes(to)) return { data: null, error: { code: '22023', message: 'No such person in this company.', hint: 'Link a roster row to a person the company has in the app.' } };
      }
      for (const row of found) Object.assign(row, body);
      return { data: back(found), error: null };
    };
    const q = {
      select: (asked = '*') => {
        columns = asked;
        return q;
      },
      insert: (rows: Row[]) => {
        op = 'insert';
        added = rows;
        return q;
      },
      update: (patch: Row) => {
        op = 'update';
        body = patch;
        return q;
      },
      eq: (column: string, value: unknown) => {
        where.push([column, value]);
        return q;
      },
      is: (column: string, value: unknown) => {
        where.push([column, value]);
        return q;
      },
      order: () => q,
      then: (done: (answer: unknown) => unknown, failed?: (reason: unknown) => unknown) => Promise.resolve().then(run).then(done, failed),
    };
    return q;
  };
  return { supabase: { rpc: () => answer({ data: null, error: null }), from: (table: string) => (table === 'roster' ? roster() : none) } };
});

vi.mock('../src/lib/company', async (actual) => ({
  ...(await actual<typeof import('../src/lib/company')>()),
  useCompany: () => page.ctx,
}));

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

vi.stubGlobal('window', globalThis);

const { shapeRecords } = await import('../src/lib/records');
const { BillingProvider } = await import('../src/lib/billingState');
const { addToRoster, linkRosterRow, loadRoster, showEarlierHours, unlinkRosterRow } = await import('../src/lib/api');
const { PEOPLE_SAVED } = await import('../src/lib/rosterPeople');
const { AccountCell, EarlierHours, InviteForm, LinkedTo, ResetCode, RosterPage, SignInTools, TakenOffAsk } = await import('../src/screens/RosterPage');

const NOW = Date.UTC(2026, 10, 20, 18);
const PIT: Company = { name: 'Test Pit A', state: 'NV', pay: null };

const person = (id: string, firstName: string, lastName: string, over: Partial<Employee> = {}): Employee => ({ id, firstName, lastName, role: 'employee', active: true, ...over });

function record(kind: string, id: string, data: unknown): RecordRow {
  const at = new Date(NOW - 3_600_000).toISOString();
  return { kind, id, rev: `r-${id}`, data, deleted: false, created_by: 'user-office', updated_by: 'user-office', created_at: at, updated_at: at };
}

/**
 * Open the company the page is drawn for: what `useCompany` hands it. `recordsError` is a load of the records
 * that failed, so the app's roster does not count as loaded. With `live`, the roster is read again from the
 * stand-in server whenever the page asks, as it does after each change.
 */
function open(people: Employee[], roster: RosterRow[], company: Company = PIT, requests: JoinRequestRow[] = [], how: { recordsError?: string; live?: boolean } = {}) {
  const records = [record('settings', 'company', { company, site: null, workweekStartsOn: 0, allowSectionAllOk: true }), ...people.map((e) => record('employee', e.id, e))];
  const opened = (rows: RosterRow[]) => ({
    choice: { id: 'company-a', name: 'Test Pit A', role: 'supervisor', join_code: 'ABCD2345' },
    me: 'user-office',
    roster: rows,
    requests,
    notifications: [],
    company: null,
    records,
    recordsError: how.recordsError ?? null,
    recordsHeld: false,
    loadedAt: NOW,
    now: NOW,
    shaped: shapeRecords(records, { roster: rows }),
    reload: async () => {},
    reloadRoster: async () => {
      if (how.live) page.ctx = opened(db.roster.map((row) => ({ ...row })) as unknown as RosterRow[]);
    },
    recheckRole: async () => {},
    applyRecords: () => {},
    setJoinCode: () => {},
  });
  page.ctx = opened(roster);
}

/** The page, as React is asked to draw it. */
const thePage = () => createElement(BillingProvider, { companyId: 'company-a', recheckRole: async () => {}, children: createElement(RosterPage) });

/** The page as it opens on these rosters: the markup, with its tags taken out for reading. */
function draw(people: Employee[], roster: RosterRow[], company: Company = PIT, requests: JoinRequestRow[] = []) {
  open(people, roster, company, requests);
  const html = renderToStaticMarkup(thePage());
  return { html, text: html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ') };
}

/** The part of the page under a heading, up to the next one. */
const under = (text: string, heading: string) => {
  const at = text.indexOf(heading);
  if (at < 0) return null;
  const rest = text.slice(at + heading.length);
  const next = rest.search(/ (On the sign-in roster|On the phones, not on the sign-in roster|Off the sign-in roster, still in the app|Payroll IDs|Decided requests) /);
  return next < 0 ? rest : rest.slice(0, next);
};

describe('the Roster page', () => {
  it('gives a row only the person who is theirs: the father’s row is not the son’s', () => {
    const son = person('emp_son', 'Sam', 'Ortiz Jr');
    const { text } = draw([son], [rosterRow({ first_name: 'Sam', last_name: 'Ortiz Jr' }), rosterRow({ first_name: 'Sam', last_name: 'Ortiz' })]);
    expect(under(text, 'On the sign-in roster, not in the app')).toContain('Ortiz, Sam Crew Add to the app’s roster');
    expect(under(text, 'On the sign-in roster, not in the app')).not.toContain('Ortiz Jr');
  });

  it('lists nobody as on the phones and not on the sign-in roster whom a row in the table is for', () => {
    const { text } = draw([person('emp_quinn', 'Riley J', 'Quinn')], [rosterRow({ first_name: 'Riley', last_name: 'Quinn' })]);
    expect(text).not.toContain('Not in the app');
    expect(under(text, 'On the phones, not on the sign-in roster')).toBeNull();
  });

  it('marks a row two people in the app are called by, and offers no Make both for it', () => {
    const row = rosterRow({ first_name: 'Lee', last_name: 'Park', role: 'supervisor' });
    const { text } = draw([person('emp_a', 'Lee', 'Park'), person('emp_b', 'Lee', 'Park')], [row]);
    expect(text).toContain('Two in the app');
    expect(text).not.toContain('Make both');
    // Both are listed with a way to take the one who should not be there off the app's roster.
    const shown = under(text, 'On the sign-in roster') ?? '';
    expect(shown.match(/Take off the app’s roster/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
  });

  it('lists the people taken off the sign-in roster who are still on every phone, to take them off the app’s roster too', () => {
    const { text } = draw([person('emp_ortiz', 'Sam', 'Ortiz')], [rosterRow({ first_name: 'Sam', last_name: 'Ortiz', active: false, user_id: 'user-ortiz' })]);
    expect(under(text, 'Off the sign-in roster, still in the app')).toContain('Ortiz, Sam');
    expect(under(text, 'Off the sign-in roster, still in the app')).toContain('Take off the app’s roster');
  });

  it('names each payroll ID field as one, and lets the Payroll page’s link land on the section', () => {
    const { html } = draw([person('emp_ortiz', 'Sam', 'Ortiz', { title: 'Crusher' })], [rosterRow({ first_name: 'Sam', last_name: 'Ortiz' })]);
    expect(html).toMatch(/<label[^>]*>Payroll ID for Ortiz, Sam<\/label>/);
    expect(html).toMatch(/<section[^>]*id="payroll-ids"[^>]*tabindex="-1"|<section[^>]*tabindex="-1"[^>]*id="payroll-ids"/);
  });
});

describe('the question about someone taken off the roster', () => {
  it('is the name of its group, and gives neither answer the focus: both write', () => {
    const html = renderToStaticMarkup(createElement(TakenOffAsk, { person: person('emp_old', 'Sam', 'Ortiz', { active: false }), onAnswer: () => {} }));
    const [, labelledBy] = html.match(/role="group"[^>]*aria-labelledby="([^"]+)"/) ?? [];
    expect(labelledBy).toBeTruthy();
    expect(html).toContain(`id="${labelledBy}">Sam Ortiz, who was taken off the roster, has this name. Bring them back, or add a new person?</span>`);
    expect(html).toMatch(/tabindex="-1"[^>]*role="group"|role="group"[^>]*tabindex="-1"/);
    expect(html).not.toMatch(/autofocus/i);
  });
});

describe('the company code', () => {
  it('is called the company code on the page, as the app calls it, and never the join code', () => {
    const { html, text } = draw([], []);
    expect(text).toContain('Company code');
    expect(html).toContain('aria-label="Company code A B C D 2 3 4 5"');
    expect(text).not.toMatch(/join code/i);
  });
});

const signIn = (over: Partial<RosterSignIn> = {}): RosterSignIn => ({
  roster_id: 'row-sam-ortiz',
  sign_in: 'none',
  locked_until: null,
  needs_reset: false,
  invitation_id: null,
  invited_email: null,
  invited_at: null,
  invitation_lapsed: false,
  ...over,
});

/** The sign-in tools of one row, as they open under it. */
function tools(row: Pick<RosterRow, 'first_name' | 'last_name' | 'role'>, how: Partial<RosterSignIn>, inviting = false) {
  draw([], []);
  const full = rosterRow({ ...row, id: 'row-sam-ortiz' });
  const html = renderToStaticMarkup(createElement(SignInTools, { row: full, signIn: signIn(how), inviting, setInviting: () => {}, onChanged: async () => {} }));
  return { html, text: html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ') };
}

describe('the Roster page’s sign-in tools', () => {
  const crew = { first_name: 'Sam', last_name: 'Ortiz', role: 'employee' as const };
  const boss = { first_name: 'Lee', last_name: 'Park', role: 'supervisor' as const };

  it('shows Reset passcode and Delete sign-in on a row held by a passcode account, and nothing about an invitation', () => {
    const { text } = tools(crew, { sign_in: 'passcode' });
    expect(text).toContain('Reset passcode');
    expect(text).toContain('Delete sign-in');
    expect(text).not.toMatch(/Invite|Send again|Cancel invitation/);
  });

  it('shows neither on a row nobody holds, or one an email account holds', () => {
    // Where something is shown, neither is among it: the invite form open on a row nobody holds.
    const form = tools(crew, { sign_in: 'none' }, true).text;
    expect(form).toContain('Send invitation');
    expect(form).not.toMatch(/Reset passcode|Delete sign-in/);
    // And where a passcode account holds the row they are shown, so the empty render below is a real absence.
    expect(tools(crew, { sign_in: 'passcode' }).text).toMatch(/Reset passcode.*Delete sign-in/);
    for (const sign_in of ['none', 'email'] as const) expect(tools(crew, { sign_in }).html).toBe('');
  });

  it('shows Invite only on a supervisor’s row with no email account and no open invitation', () => {
    expect(tools(boss, { sign_in: 'none' }).text).toContain('Invite by email');
    // An email account holds the row, a crew row is not a supervisor's: nothing is shown at all, where the row above shows Invite.
    expect(tools(boss, { sign_in: 'email' }).html).toBe('');
    expect(tools(crew, { sign_in: 'none' }).html).toBe('');
    // An open invitation takes Invite's place with Send again and Cancel.
    const open = tools(boss, { sign_in: 'none', invitation_id: 'inv-1' }).text;
    expect(open).toContain('Send again');
    expect(open).not.toContain('Invite by email');
  });

  it('shows Send again and Cancel invitation on a row with an open invitation, with the reset and delete only for a passcode account', () => {
    const open = tools(boss, { invitation_id: 'inv-1', invited_email: 'lee.park@example.org' });
    expect(open.text).toContain('Send again');
    expect(open.text).toContain('Cancel invitation');
    expect(open.text).not.toMatch(/Reset passcode|Delete sign-in/);
    const both = tools(crew, { sign_in: 'passcode', invitation_id: 'inv-1' });
    expect(both.text).toMatch(/Reset passcode.*Delete sign-in.*Send again.*Cancel invitation/);
  });

  it('puts no question until Delete sign-in is pressed', () => {
    expect(tools(crew, { sign_in: 'passcode' }).text).not.toContain('stay with the company');
  });

  it('explains, when the invite is opened on a passcode row, that supervisors sign in with email', () => {
    const row = rosterRow({ first_name: 'Sam', last_name: 'Ortiz', id: 'row-sam-ortiz' });
    draw([], []);
    const html = renderToStaticMarkup(createElement(InviteForm, { row, signIn: signIn({ sign_in: 'passcode' }), onClose: () => {}, onChanged: async () => {} }));
    const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(text).toContain('Supervisors sign in with email, not a passcode.');
    expect(text).toContain('Nothing changes until they accept');
    // The person signs in already, with a passcode: what decides the email is their address.
    expect(text).toContain('An address that already signs in to MineMuster gets no email');
    expect(text).not.toContain('Someone who already signs in to MineMuster');
    expect(html).toMatch(/<label[^>]*>Email address for Ortiz, Sam<\/label>/);
    expect(text).toContain('Send invitation');
  });

  it('explains, when the invite is opened on a row nobody holds, who gets an email and who does not, the same for every address', () => {
    const row = rosterRow({ first_name: 'Lee', last_name: 'Park', role: 'supervisor', id: 'row-lee-park' });
    draw([], []);
    const html = renderToStaticMarkup(createElement(InviteForm, { row, signIn: signIn({ sign_in: 'none' }), onClose: () => {}, onChanged: async () => {} }));
    const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(text).toContain(
      'Type Lee Park’s email address. An address new to MineMuster gets an email with a link to the dashboard. An address that already signs in to MineMuster gets no email: the invitation waits for them when they sign in with it at app.minemuster.com, so tell them to look. They take this row when they accept. Nothing changes until they do.',
    );
    expect(text).not.toContain('They get an email with a link');
  });

  it('tells the inviter of a crew member with a passcode to have everything sent from the phone first', () => {
    const row = rosterRow({ first_name: 'Sam', last_name: 'Ortiz', id: 'row-sam-ortiz' });
    draw([], []);
    const html = renderToStaticMarkup(createElement(InviteForm, { row, signIn: signIn({ sign_in: 'passcode' }), onClose: () => {}, onChanged: async () => {} }));
    const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(text).toContain('Before they accept, have them send everything on their phone with Send and receive now');
    expect(text).toContain('Once they accept, they sign out of their phone and sign in again with Supervisor? Sign in with email, best when they are not on the clock.');
  });

  it('opens the invite for a passcode row where it would make a supervisor, with the form open', () => {
    draw([], []);
    const row = rosterRow({ first_name: 'Sam', last_name: 'Ortiz', id: 'row-sam-ortiz' });
    const html = renderToStaticMarkup(createElement(SignInTools, { row, signIn: signIn({ sign_in: 'passcode' }), inviting: true, setInviting: () => {}, onChanged: async () => {} }));
    expect(html.replace(/<[^>]+>/g, ' ')).toContain('Supervisors sign in with email, not a passcode.');
  });

  it('shows a reset code once, large, in groups of three, with what to tell the person', () => {
    draw([], []);
    const html = renderToStaticMarkup(createElement(ResetCode, { name: 'Sam Ortiz', code: '004217', onClose: () => {} }));
    const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(text).toContain('004 217');
    expect(html).toContain('aria-label="Reset code for Sam Ortiz: 0 0 4 2 1 7"');
    expect(text).toContain('In the app, tap Forgot your passcode? and type this code with a new passcode.');
    expect(text).toContain('only time the code is shown');
  });

  it('words the Account column from the row’s sign-in, and shows where an invitation went', () => {
    draw([], []);
    const cell = (how: RosterSignIn | undefined, claimed: string | null = null) =>
      renderToStaticMarkup(createElement(AccountCell, { signIn: how, claimedAt: claimed, now: NOW })).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(cell(signIn())).toContain('Not joined yet');
    expect(cell(signIn({ invitation_id: 'inv-1', invited_email: 'lee.park@example.org' }))).toContain('Invited, waiting to accept');
    expect(cell(signIn({ invitation_id: 'inv-1', invited_email: 'lee.park@example.org' }))).toContain('lee.park@example.org');
    expect(cell(signIn({ sign_in: 'passcode', needs_reset: true }), '2026-11-03T15:00:00.000Z')).toContain('Locked, needs a reset');
  });
});

describe('requests turned down and kept out', () => {
  it('says under Decided requests that keeping someone out keeps out only that sign-in, and points to Make a new code', () => {
    const denied: JoinRequestRow = {
      id: 'req-1', company_id: 'company-a', user_id: 'user-kept-out', first_name: 'Lee', last_name: 'Park', reason: 'not_on_roster',
      status: 'denied', decided_at: '2026-11-19T15:00:00.000Z', created_at: '2026-11-19T14:00:00.000Z',
    };
    const { text } = draw([], [], PIT, [denied]);
    expect(text).toContain('Decided requests');
    expect(text).toContain(
      'One turned down with “keep them out” cannot be made again from that sign-in until a supervisor lets it, but anyone with the company code can make a new sign-in and ask again: Make a new code stops that.',
    );
  });
});

const JOINED = '2026-11-02T15:00:00.000Z';

/** Put the stand-in server's roster in place: with the link's two columns, or as a server from before them. */
function serve(linked: boolean, rows: RosterRow[], people: string[] = []) {
  db.linked = linked;
  db.roster = rows.map((row) => ({ ...row }));
  db.people = people;
}

describe('the roster on a server with the link’s two columns, and on one from before them', () => {
  const row = rosterRow({ first_name: 'Sam', last_name: 'Ortiz', user_id: 'user-ortiz', claimed_at: JOINED });
  const linked = { ...row, employee_id: 'emp_ortiz', person_from: JOINED };

  it('reads the roster from both, with the two columns only where the server has them', async () => {
    serve(false, [row]);
    const before = await loadRoster('company-a');
    expect(before).toEqual([row]);
    expect('employee_id' in before[0] || 'person_from' in before[0]).toBe(false);
    serve(true, [linked]);
    expect(await loadRoster('company-a')).toEqual([linked]);
  });

  it('adds rows on both, and has them back as the server holds them', async () => {
    serve(false, []);
    const before = await addToRoster('company-a', [{ firstName: 'Lee', lastName: 'Park', role: 'employee' }]);
    expect(before).toMatchObject([{ first_name: 'Lee', last_name: 'Park', role: 'employee' }]);
    expect('employee_id' in before[0]).toBe(false);
    serve(true, []);
    expect(await addToRoster('company-a', [{ firstName: 'Lee', lastName: 'Park', role: 'employee' }])).toMatchObject([{ first_name: 'Lee', last_name: 'Park', employee_id: null, person_from: null }]);
  });

  it('writes a row’s link where the server has the column, and nothing where it does not', async () => {
    serve(true, [{ ...row, employee_id: null, person_from: JOINED }], ['emp_ortiz']);
    expect(await linkRosterRow(row.id, 'emp_ortiz')).toBe('linked');
    expect(db.roster).toEqual([linked]);
    // The server refuses a column it does not know: that is a server from before it, not a failure to say.
    serve(false, [row], ['emp_ortiz']);
    expect(await linkRosterRow(row.id, 'emp_ortiz')).toBe('no_column');
    expect(db.roster).toEqual([row]);
  });

  it('says which of the server’s two refusals a link met, and words any other failure as a failed write', async () => {
    const other = { ...rosterRow({ first_name: 'Sam J', last_name: 'Ortiz', active: false }), employee_id: 'emp_ortiz', person_from: null };
    serve(true, [{ ...row, employee_id: null, person_from: JOINED }, other], ['emp_ortiz']);
    expect(await linkRosterRow(row.id, 'emp_ortiz')).toBe('taken');
    serve(true, [{ ...row, employee_id: null, person_from: JOINED }], []);
    expect(await linkRosterRow(row.id, 'emp_ortiz')).toBe('no_person');
    expect(db.roster[0].employee_id).toBeNull();
    // A row that is not there any more changes nothing, and is not said to be linked.
    await expect(linkRosterRow('row-gone', 'emp_ortiz')).rejects.toThrow('Changing the roster did not work: it was not found. Someone may have changed it. Reload the page.');
    // Nor is a link someone else made since the page loaded written over: the guard writes nothing, and the call says
    // so in an outcome of its own, not as the row not found.
    serve(true, [{ ...row, employee_id: 'emp_park', person_from: JOINED }], ['emp_ortiz', 'emp_park']);
    expect(await linkRosterRow(row.id, 'emp_ortiz')).toBe('linked_since');
    expect(db.roster[0].employee_id).toBe('emp_park');
    // Linked since to the very person this page would link it to: still not this page's write.
    serve(true, [{ ...row, employee_id: 'emp_ortiz', person_from: JOINED }], ['emp_ortiz']);
    expect(await linkRosterRow(row.id, 'emp_ortiz')).toBe('linked_since');
  });

  const CHANGED = 'Changing the roster did not work: it was not found. Someone may have changed it. Reload the page.';

  it('clears person_from for Show earlier hours, and nothing else on the row', async () => {
    serve(true, [linked], ['emp_ortiz']);
    await showEarlierHours(row.id, 'user-ortiz', 'emp_ortiz');
    expect(db.roster).toEqual([{ ...linked, person_from: null }]);
    await expect(showEarlierHours('row-gone', 'user-ortiz', 'emp_ortiz')).rejects.toThrow(CHANGED);
  });

  it('unlinks a row only while it still has the link the page showed, and nothing else on the row', async () => {
    serve(true, [linked], ['emp_ortiz']);
    expect(await unlinkRosterRow(row.id, 'emp_ortiz')).toBe('unlinked');
    expect(db.roster).toEqual([{ ...linked, employee_id: null }]);
    // Unlinked already, by this page or by someone else: there is no such link to undo.
    await expect(unlinkRosterRow(row.id, 'emp_ortiz')).rejects.toThrow(CHANGED);
    // Someone linked the row to another person since the page read it: that link is not this page's to undo.
    const theirs = { ...linked, employee_id: 'emp_park' };
    serve(true, [theirs], ['emp_ortiz', 'emp_park']);
    await expect(unlinkRosterRow(row.id, 'emp_ortiz')).rejects.toThrow(CHANGED);
    expect(db.roster).toEqual([theirs]);
    // A row that is gone, and a row the page showed no link on.
    await expect(unlinkRosterRow('row-gone', 'emp_ortiz')).rejects.toThrow(CHANGED);
    await expect(unlinkRosterRow(row.id, null)).rejects.toThrow(CHANGED);
    await expect(unlinkRosterRow(row.id, undefined)).rejects.toThrow(CHANGED);
    expect(db.roster).toEqual([theirs]);
    // A server from before the column has no link to undo, and the page says nothing of one.
    serve(false, [row]);
    expect(await unlinkRosterRow(row.id, 'emp_ortiz')).toBe('no_column');
    expect(db.roster).toEqual([row]);
  });

  it('shows earlier hours only to the account, and for the person, the page asked about', async () => {
    // The page read the row with one account on it. That account was let go since and another joined on the row:
    // the server set person_from for the new claim, and nobody was asked about that account.
    const LATER = '2026-11-19T15:00:00.000Z';
    const other = { ...linked, user_id: 'user-other', claimed_at: LATER, person_from: LATER };
    serve(true, [other], ['emp_ortiz']);
    await expect(showEarlierHours(row.id, 'user-ortiz', 'emp_ortiz')).rejects.toThrow(CHANGED);
    expect(db.roster).toEqual([other]);
    // Nobody is on the row now.
    const free = { ...linked, user_id: null, claimed_at: null, person_from: null };
    serve(true, [free], ['emp_ortiz']);
    await expect(showEarlierHours(row.id, 'user-ortiz', 'emp_ortiz')).rejects.toThrow(CHANGED);
    expect(db.roster).toEqual([free]);
    // The same account, on a row that names another person now.
    const theirs = { ...linked, employee_id: 'emp_park' };
    serve(true, [theirs], ['emp_ortiz', 'emp_park']);
    await expect(showEarlierHours(row.id, 'user-ortiz', 'emp_ortiz')).rejects.toThrow(CHANGED);
    expect(db.roster).toEqual([theirs]);
    // A row the page holds with no account, or no person, has nobody to show anything: nothing is written, even on a row that has none now.
    const nobody = { ...linked, user_id: null, claimed_at: null };
    serve(true, [nobody], ['emp_ortiz']);
    await expect(showEarlierHours(row.id, null, 'emp_ortiz')).rejects.toThrow(CHANGED);
    expect(db.roster).toEqual([nobody]);
    const unnamed = { ...linked, employee_id: null };
    serve(true, [unnamed], ['emp_ortiz']);
    await expect(showEarlierHours(row.id, 'user-ortiz', null)).rejects.toThrow(CHANGED);
    await expect(showEarlierHours(row.id, 'user-ortiz', undefined)).rejects.toThrow(CHANGED);
    expect(db.roster).toEqual([unnamed]);
  });
});

describe('the Roster page and the link from a row to its person', () => {
  const sam = person('emp_ortiz', 'Sam', 'Ortiz');
  const joined = rosterRow({ first_name: 'Sam', last_name: 'Ortiz', user_id: 'user-ortiz', claimed_at: JOINED });
  const unlinked = { ...joined, employee_id: null, person_from: JOINED };
  /** The same row with nobody joined on it. */
  const nobodyOn = { ...unlinked, user_id: null, claimed_at: null, person_from: null };
  const claimed = { ...unlinked, employee_id: 'emp_ortiz' };
  const CHANGED = 'Changing the roster did not work: it was not found. Someone may have changed it. Reload the page.';

  /** The page opened on a stand-in server that holds these rows, drawn to be pressed, and reading the roster again after each change. */
  async function pressable(people: Employee[], rows: RosterRow[], how: { linked?: boolean; recordsError?: string } = {}) {
    serve(how.linked ?? true, rows, people.filter((e) => e.active).map((e) => e.id));
    open(people, rows, PIT, [], { live: true, recordsError: how.recordsError });
    return drawIn(thePage);
  }

  it('offers Link to beside every row that names nobody yet when one person fits, whether or not someone joined on it', () => {
    const { html, text } = draw([sam], [unlinked]);
    expect(text).toContain('Link to Sam Ortiz');
    // One of the page's own small buttons, in the row. It names a person, so it may wrap where every other button keeps to one line.
    expect(html).toMatch(/<button[^>]*class="[^"]*btn-small[^"]*"[^>]*>Link to Sam Ortiz/);
    expect(html).toMatch(/<button[^>]*class="[^"]*btn-wrap[^"]*"[^>]*>Link to Sam Ortiz/);
    expect(text).not.toContain('Show earlier hours');
    // The link is about the row: one linked before anyone joins is ready for the person who does.
    expect(draw([sam], [nobodyOn]).text).toContain('Link to Sam Ortiz');
  });

  it('offers no Link to where the row is linked, not exactly one person fits, or another row is written exactly like it', () => {
    expect(draw([sam], [claimed]).text).not.toContain('Link to');
    expect(draw([sam, person('emp_twin', 'Sam', 'Ortiz')], [unlinked]).text).not.toContain('Link to');
    expect(draw([person('emp_park', 'Lee', 'Park')], [unlinked]).text).not.toContain('Link to');
    // Another row of the company names the person already.
    const theirs = { ...rosterRow({ first_name: 'Sam J', last_name: 'Ortiz', active: false }), employee_id: 'emp_ortiz', person_from: null };
    expect(draw([sam], [unlinked, theirs]).text).not.toContain('Link to');
    // Two active rows written exactly alike, each with an account on it: the page cannot tell which is Sam Ortiz’s, so neither offers it.
    const twins = [{ ...unlinked, id: 'row-a', user_id: 'user-a' }, { ...unlinked, id: 'row-b', user_id: 'user-b' }];
    expect(draw([sam], twins).text).not.toContain('Link to');
    // With the other taken off, the one left is theirs alone, and offers it.
    expect(draw([sam], [{ ...twins[0], active: false }, twins[1]]).text).toContain('Link to Sam Ortiz');
  });

  it('shows none of it, and no word of linking, against a server that does not have the columns yet', async () => {
    const { text } = draw([sam], [joined]);
    expect(text).toContain('Ortiz, Sam');
    expect(text).not.toMatch(/Link to|earlier hours|linked/i);
    // Nor among the row's changes.
    const p = await pressable([sam], [joined], { linked: false });
    await p.press('Change Ortiz, Sam');
    expect(p.text()).toContain('Job title for Ortiz, Sam');
    expect(p.text()).not.toMatch(/Link to|earlier hours|linked/i);
    expect(p.buttons().filter((button) => button.startsWith('Unlink'))).toEqual([]);
    await p.close();
  });

  it('offers Show earlier hours among the changes of a claimed crew row that is linked to someone the page holds, and on no other', () => {
    draw([], []);
    const shown = (row: RosterRow, people: Employee[] | null = [sam], company: Company = PIT) =>
      renderToStaticMarkup(createElement(EarlierHours, { row, people, company, onYes: () => {} })).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    expect(shown(claimed)).toBe('Show earlier hours');
    // A company that keeps no time: its phones get no hours or paid leave, earlier or not.
    expect(shown(claimed, [sam], { ...PIT, timeClock: false })).toBe('');
    // A supervisor's row reads everything already; a row with nothing held back has nothing to show; nor has a server without the columns.
    expect(shown({ ...claimed, role: 'supervisor' })).toBe('');
    expect(shown({ ...claimed, person_from: null })).toBe('');
    expect(shown(unlinked)).toBe('');
    expect(shown(joined)).toBe('');
    // The question names whose hours the write opens: with that person not held, or the records not loaded, there is nobody to name.
    expect(shown(claimed, [person('emp_park', 'Lee', 'Park')])).toBe('');
    expect(shown(claimed, null)).toBe('');
  });

  it('asks before it shows earlier hours, with the question and both answers, and writes only on the yes', async () => {
    const p = await pressable([sam], [claimed]);
    await p.press('Change Ortiz, Sam');
    const QUESTION = 'Show Sam Ortiz the hours and paid leave recorded for them before Nov 2? Do this only when you are sure this sign-in is Sam Ortiz’s.';
    expect(p.text()).not.toContain(QUESTION);
    await p.press('Show earlier hours');
    expect(p.text()).toContain(`${QUESTION} Show earlier hours Cancel`);
    // Cancel writes nothing, and puts the question away.
    await p.press('Cancel');
    expect(db.roster).toEqual([claimed]);
    expect(p.text()).not.toContain(QUESTION);
    // The yes clears person_from, and nothing else on the row.
    await p.press('Show earlier hours');
    expect(p.text()).toContain(QUESTION);
    await p.press('Show earlier hours');
    expect(db.roster).toEqual([{ ...claimed, person_from: null }]);
    expect(p.text()).toContain(PEOPLE_SAVED);
    // Shown, there is nothing more to show.
    expect(p.buttons()).not.toContain('Show earlier hours');
    await p.close();
  });

  it('says whom a row is linked to among its changes, and unlinks it only on the yes of its question', async () => {
    const p = await pressable([sam], [claimed]);
    // Behind Change, not in the row.
    expect(p.text()).not.toContain('Linked to');
    await p.press('Change Ortiz, Sam');
    expect(p.text()).toContain('Linked to Sam Ortiz in the app. Unlink Ortiz, Sam');
    const QUESTION = 'Unlink this sign-in from Sam Ortiz? Their phone stops getting Sam Ortiz’s hours and paid leave, and requests assigned to Sam Ortiz can no longer be worked from it.';
    expect(p.text()).not.toContain(QUESTION);
    await p.press('Unlink Ortiz, Sam');
    expect(p.text()).toContain(`${QUESTION} Unlink Cancel`);
    // Cancel writes nothing, and puts the question away.
    await p.press('Cancel');
    expect(db.roster).toEqual([claimed]);
    expect(p.text()).not.toContain(QUESTION);
    // The yes takes the link off, and nothing else on the row. An account holds the row, and its phone gets that.
    await p.press('Unlink Ortiz, Sam');
    await p.press('Unlink');
    expect(db.roster).toEqual([{ ...claimed, employee_id: null }]);
    expect(p.text()).toContain(PEOPLE_SAVED);
    // Unlinked, the row says nothing of a link among its changes, and offers Link to again.
    expect(p.text()).not.toContain('Linked to');
    expect(p.buttons().filter((button) => button.startsWith('Unlink'))).toEqual([]);
    expect(p.buttons()).toContain('Link to Sam Ortiz: Ortiz, Sam');
    await p.close();
  });

  it('unlinks a row whoever holds it, a supervisor’s and one nobody joined on included, and says Saved alone when no phone has anything new', async () => {
    const lee = person('emp_park', 'Lee', 'Park', { role: 'supervisor' });
    const boss = { ...rosterRow({ first_name: 'Lee', last_name: 'Park', role: 'supervisor', user_id: 'user-office', claimed_at: JOINED }), employee_id: 'emp_park', person_from: JOINED };
    const open = { ...nobodyOn, employee_id: 'emp_ortiz' };
    const p = await pressable([sam, lee], [open, boss]);
    await p.press('Change Park, Lee');
    expect(p.text()).toContain('Linked to Lee Park in the app. Unlink Park, Lee');
    await p.press('Done Park, Lee');
    await p.press('Change Ortiz, Sam');
    await p.press('Unlink Ortiz, Sam');
    await p.press('Unlink');
    expect(db.roster.map((r) => r.employee_id)).toEqual([null, 'emp_park']);
    // Nobody has joined on the row, so the words do not say a phone gets anything.
    expect(p.text()).toMatch(/1 joined with their own account\. Saved\. Name /);
    expect(p.text()).not.toContain(PEOPLE_SAVED);
    await p.close();
  });

  it('names nobody when the page does not hold the person a row is linked to, and still unlinks it', async () => {
    draw([], []);
    const drawn = (row: RosterRow, people: Employee[] | null) =>
      renderToStaticMarkup(createElement(LinkedTo, { row, people, company: PIT, onUnlink: () => {} })).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    expect(drawn(claimed, [sam])).toBe('Linked to Sam Ortiz in the app. Unlink Ortiz, Sam');
    // Someone taken off the app's roster is still someone the page holds.
    expect(drawn(claimed, [{ ...sam, active: false }])).toBe('Linked to Sam Ortiz in the app. Unlink Ortiz, Sam');
    expect(drawn(claimed, [])).toBe('Linked to a person this page does not have. Unlink Ortiz, Sam');
    expect(drawn(claimed, null)).toBe('Linked to a person this page does not have. Unlink Ortiz, Sam');
    // A row that names nobody, and one from a server without the column, say nothing and offer nothing.
    expect(drawn(unlinked, [sam])).toBe('');
    expect(drawn(joined, [sam])).toBe('');

    // The app's roster did not load: the page cannot name the person, and what a sign-in reads must not wait for a load.
    const p = await pressable([sam], [claimed], { recordsError: 'Could not reach the MineMuster server.' });
    await p.press('Change Ortiz, Sam');
    expect(p.text()).toContain('Linked to a person this page does not have. Unlink Ortiz, Sam');
    expect(p.buttons()).not.toContain('Show earlier hours');
    await p.press('Unlink Ortiz, Sam');
    expect(p.text()).toContain(
      'Unlink this sign-in from that person? Their phone stops getting that person’s hours and paid leave, and requests assigned to that person can no longer be worked from it. Unlink Cancel',
    );
    await p.press('Unlink');
    expect(db.roster).toEqual([{ ...claimed, employee_id: null }]);
    await p.close();
  });

  it('changes nothing from a page that is behind: a row linked to someone else since is not unlinked, and the page says to reload', async () => {
    const p = await pressable([sam, person('emp_park', 'Lee', 'Park')], [claimed]);
    await p.press('Change Ortiz, Sam');
    // Another supervisor unlinked the row and linked it to Lee Park since this page read it.
    db.roster[0].employee_id = 'emp_park';
    await p.press('Unlink Ortiz, Sam');
    await p.press('Unlink');
    expect(db.roster[0].employee_id).toBe('emp_park');
    expect(p.text()).toContain(CHANGED);
    await p.close();
  });

  it('writes the link when Link to is pressed, on a row someone joined on and on one nobody has, and says when it counts', async () => {
    const p = await pressable([sam], [nobodyOn]);
    await p.press('Link to Sam Ortiz: Ortiz, Sam');
    expect(db.roster).toEqual([{ ...nobodyOn, employee_id: 'emp_ortiz' }]);
    expect(p.text()).toContain('Saved. It counts once someone joins on this row.');
    expect(p.text()).not.toContain(PEOPLE_SAVED);
    // Linked, the row offers it no more.
    expect(p.buttons()).not.toContain('Link to Sam Ortiz: Ortiz, Sam');
    await p.close();

    const held = await pressable([sam], [unlinked]);
    await held.press('Link to Sam Ortiz: Ortiz, Sam');
    expect(db.roster).toEqual([claimed]);
    expect(held.text()).toContain(PEOPLE_SAVED);
    await held.close();
  });

  it('says what the server said when Link to is refused, and leaves the row as it was', async () => {
    // The person was taken off the app's roster on the server since the page read them.
    const p = await pressable([sam], [nobodyOn]);
    db.people = [];
    await p.press('Link to Sam Ortiz: Ortiz, Sam');
    expect(db.roster).toEqual([nobodyOn]);
    expect(p.text()).toContain('Sam Ortiz is no longer on the app’s roster, so the sign-in was not linked. Load the page again.');
    await p.close();
  });

  it('says the row was linked since this page loaded it when Link to meets a link another supervisor wrote, and not that it failed', async () => {
    const p = await pressable([sam, person('emp_park', 'Lee', 'Park')], [nobodyOn]);
    // Another supervisor linked the row to Lee Park after this page read it.
    db.roster[0].employee_id = 'emp_park';
    await p.press('Link to Sam Ortiz: Ortiz, Sam');
    expect(db.roster[0].employee_id).toBe('emp_park');
    expect(p.text()).toContain('The sign-in was not linked: the row was linked since this page loaded it. Load the page again to see to whom.');
    expect(p.text()).not.toContain('Not saved');
    expect(p.text()).not.toContain(CHANGED);
    await p.close();
  });

  it('at a company that keeps no time, offers no Show earlier hours, and Unlink asks without hours or paid leave', async () => {
    const SAFETY: Company = { ...PIT, timeClock: false };
    const lee = person('emp_park', 'Lee', 'Park');
    const off = { ...rosterRow({ first_name: 'Lee', last_name: 'Park', active: false, user_id: 'user-park', claimed_at: JOINED }), employee_id: 'emp_park', person_from: JOINED };
    serve(true, [claimed, off], ['emp_ortiz', 'emp_park']);
    open([sam, lee], [claimed, off], SAFETY, [], { live: true });
    const p = await drawIn(thePage);
    await p.press('Change Ortiz, Sam');
    expect(p.text()).toContain('Linked to Sam Ortiz in the app. Unlink Ortiz, Sam');
    expect(p.buttons()).not.toContain('Show earlier hours');
    await p.press('Unlink Ortiz, Sam');
    expect(p.text()).toContain('Unlink this sign-in from Sam Ortiz? Requests assigned to Sam Ortiz can no longer be worked from it. Unlink Cancel');
    expect(p.text()).not.toContain('hours and paid leave');
    await p.press('Cancel');
    await p.press('Done Ortiz, Sam');
    // A row taken off keeps its own question, without the hours and paid leave either.
    await p.check('Show the 1 person taken off');
    await p.press('Unlink Park, Lee');
    expect(p.text()).toContain('Unlink this sign-in from Lee Park? It is off the roster. Once it is unlinked, another row can be linked to Lee Park. Unlink Cancel');
    expect(p.text()).not.toContain('hours and paid leave');
    await p.press('Cancel');
    expect(db.roster).toEqual([claimed, off]);
    await p.close();
  });

  it('asks on a supervisor’s row that the link counts only once the row is made crew', async () => {
    const lee = person('emp_park', 'Lee', 'Park', { role: 'supervisor' });
    const boss = { ...rosterRow({ first_name: 'Lee', last_name: 'Park', role: 'supervisor', user_id: 'user-park', claimed_at: JOINED }), employee_id: 'emp_park', person_from: JOINED };
    const p = await pressable([sam, lee], [claimed, boss]);
    await p.press('Change Park, Lee');
    await p.press('Unlink Park, Lee');
    expect(p.text()).toContain(
      'Unlink this sign-in from Lee Park? A supervisor’s phone gets everyone’s records either way; the link counts if this row is made crew. Unlink Cancel',
    );
    expect(p.text()).not.toContain('Their phone stops getting');
    await p.press('Cancel');
    expect(db.roster).toEqual([claimed, boss]);
    await p.close();
  });

  it('links the rows it puts on the sign-in roster for people in the app only when the server keeps the link and the app’s roster is loaded', async () => {
    const PUT = 'Put on the sign-in roster: Ortiz, Sam';
    // Two people are on the phones with no row, so the list stays on the page, with what it says, after one is put on.
    const onPhones = [sam, person('emp_lark', 'Bo', 'Lark')];
    // A server with the column: the row comes back naming nobody, and the page links it to the person it was made from.
    const p = await pressable(onPhones, []);
    await p.press(PUT);
    expect(db.roster).toMatchObject([{ first_name: 'Sam', last_name: 'Ortiz', employee_id: 'emp_ortiz' }]);
    expect(p.text()).toContain('1 person put on the sign-in roster.');
    expect(p.buttons()).not.toContain(PUT);
    await p.close();

    // A server from before the column: the row comes back without the key, so no link is written and nothing is said of one.
    const before = await pressable(onPhones, [], { linked: false });
    await before.press(PUT);
    expect(db.roster).toMatchObject([{ first_name: 'Sam', last_name: 'Ortiz' }]);
    expect('employee_id' in db.roster[0]).toBe(false);
    expect(before.text()).toContain('1 person put on the sign-in roster.');
    expect(before.text()).not.toMatch(/link/i);
    await before.close();

    // The app's roster did not load, so the page cannot be sure whose row it is: the row goes on, and names nobody.
    const blind = await pressable(onPhones, [], { recordsError: 'Could not reach the MineMuster server.' });
    await blind.press(PUT);
    expect(db.roster).toMatchObject([{ first_name: 'Sam', last_name: 'Ortiz', employee_id: null }]);
    expect(blind.text()).toContain('1 person put on the sign-in roster.');
    await blind.close();

    // All at once: each row is linked to the person it was made from.
    const all = await pressable(onPhones, []);
    await all.press('Put all 2 on the sign-in roster');
    expect(db.roster).toMatchObject([
      { first_name: 'Bo', last_name: 'Lark', employee_id: 'emp_lark' },
      { first_name: 'Sam', last_name: 'Ortiz', employee_id: 'emp_ortiz' },
    ]);
    await all.close();
  });

  it('clears the Add form after an addition whose only leftover is a link: everything typed was written', async () => {
    // Sam Ortiz is in the app, and a row taken off still names them: the server keeps one row to a person.
    const theirs = { ...rosterRow({ first_name: 'Sam J', last_name: 'Ortiz', active: false, user_id: 'user-ortiz', claimed_at: JOINED }), employee_id: 'emp_ortiz', person_from: JOINED };
    const p = await pressable([sam], [theirs]);
    await p.fill('First name', 'Sam');
    await p.fill('Last name', 'Ortiz');
    await p.fill('Job title', 'Crusher');
    expect([p.field('First name'), p.field('Last name'), p.field('Job title')]).toEqual(['Sam', 'Ortiz', 'Crusher']);
    await p.press('Add to the roster');
    // The row is on, and the link is not: the page says so, and the form is ready for the next person.
    expect(db.roster).toMatchObject([theirs, { first_name: 'Sam', last_name: 'Ortiz', title: 'Crusher', employee_id: null }]);
    expect(p.text()).toContain('Sam Ortiz is on the roster. In the app already. Sam Ortiz is already linked to another row on the sign-in roster. A person has one row: unlink the other one first (show the people taken off when it is off the roster), or take off the row that is a mistake.');
    expect([p.field('First name'), p.field('Last name'), p.field('Job title')]).toEqual(['', '', '']);
    await p.close();
  });

  it('keeps what was typed in the Add form when the addition itself was not made', async () => {
    const p = await pressable([sam], [nobodyOn]);
    await p.fill('First name', 'Sam');
    await p.fill('Last name', 'Ortiz');
    await p.press('Add to the roster');
    expect(p.text()).toContain('Sam Ortiz is on the sign-in roster already. To change them, use Change beside their name.');
    expect([p.field('First name'), p.field('Last name')]).toEqual(['Sam', 'Ortiz']);
    await p.close();
  });

  const ALIKE = 'Another row has exactly this name, so this row cannot be linked. Take off the one that is a mistake, or add both people again under fuller names.';
  /** Two active rows written exactly alike, each with an account on it, and neither linked. */
  const twins = [{ ...unlinked, id: 'row-a', user_id: 'user-a' }, { ...unlinked, id: 'row-b', user_id: 'user-b' }];
  /** Each button in the markup, from its opening tag to its closing one, with whatever markup is inside it. */
  const buttonsIn = (html: string) => html.match(/<button[\s\S]*?<\/button>/g) ?? [];

  it('two active rows written exactly alike each say why they cannot be linked', () => {
    // One Sam Ortiz in the app: the gate links neither row, since the page cannot tell which is theirs.
    const { html, text } = draw([sam], twins);
    // On each, in the Account column where Link to would be: after how the row is held, before its Change button.
    expect(text.split(`Ortiz, Sam None Crew Joined Nov 2, 2026 ${ALIKE} Change Ortiz, Sam`)).toHaveLength(3);
    expect(text).not.toContain('Link to');
    // Plain words, in the style of a row's other lines, and in no button, however its words are marked up.
    expect(html.split(`<span class="under">${ALIKE}</span>`)).toHaveLength(3);
    expect(buttonsIn(html).filter((button) => button.includes('Change'))).toHaveLength(2);
    expect(buttonsIn(html).filter((button) => button.includes(ALIKE))).toEqual([]);
    // The same on two rows nobody has joined on.
    const open = twins.map((row) => ({ ...row, user_id: null, claimed_at: null, person_from: null }));
    expect(draw([sam], open).text.split(`Ortiz, Sam None Crew Not joined yet ${ALIKE} Change Ortiz, Sam`)).toHaveLength(3);
    // Once one is taken off, the other offers Link to, and the sentence is gone.
    const after = draw([sam], [{ ...twins[0], active: false }, twins[1]]).text;
    expect(after).toContain('Ortiz, Sam None Crew Joined Nov 2, 2026 Link to Sam Ortiz : Ortiz, Sam Change Ortiz, Sam');
    expect(after).not.toContain(ALIKE);
  });

  it('says it on no row the matcher gives nobody or two people, on no linked row, and nothing of it from a server without the columns', () => {
    expect(draw([person('emp_park', 'Lee', 'Park')], twins).text).not.toContain(ALIKE);
    expect(draw([sam, person('emp_twin', 'Sam', 'Ortiz')], twins).text).not.toContain(ALIKE);
    // Of two rows written alike, the linked one does not say it; the one that names nobody still does.
    const one = draw([sam], [{ ...twins[0], employee_id: 'emp_ortiz' }, twins[1]]).text;
    expect(one).toContain(`Ortiz, Sam None Crew Joined Nov 2, 2026 Change Ortiz, Sam Ortiz, Sam None Crew Joined Nov 2, 2026 ${ALIKE} Change Ortiz, Sam`);
    expect(one.split(ALIKE)).toHaveLength(2);
    // A server without the two columns: no word of linking.
    const before = draw([sam], [{ ...joined, id: 'row-a' }, { ...joined, id: 'row-b', user_id: 'user-b' }]).text;
    expect(before).not.toMatch(/linked|Link to/i);
  });

  const TAKEN_OFF_SAME_NAME = 'Someone taken off the app’s roster also has this name, so a phone joined on this row cannot tell who it is, and it cannot be linked.';

  it('says why a row cannot be linked where a phone joined on it would take the sign-in for someone taken off, in place of Link to', () => {
    // Sam Ortiz was taken off the app’s roster, and Sam Ortiz Jr is in the app: the page’s own matching gives the row
    // the son, and a phone joined on it takes the sign-in for the father, by his exact name.
    const father = person('emp_ortiz', 'Sam', 'Ortiz', { active: false });
    const son = person('emp_son', 'Sam', 'Ortiz Jr');
    const { html, text } = draw([father, son], [unlinked]);
    // In the Account column where Link to would be: after how the row is held, before its Change button.
    expect(text).toContain(`Ortiz, Sam None Crew Joined Nov 2, 2026 ${TAKEN_OFF_SAME_NAME} Change Ortiz, Sam`);
    expect(text).not.toContain('Link to');
    // Plain words, in the style of a row's other lines, and in no button.
    expect(html).toContain(`<span class="under">${TAKEN_OFF_SAME_NAME}</span>`);
    expect(buttonsIn(html).filter((button) => button.includes(TAKEN_OFF_SAME_NAME))).toEqual([]);
    // A new Sam Ortiz beside the one taken off: a phone cannot tell which of the two a sign-in on the row is.
    expect(draw([father, person('emp_new', 'Sam', 'Ortiz')], [nobodyOn]).text).toContain(`Not joined yet ${TAKEN_OFF_SAME_NAME}`);
    // With the son alone in the app, the row is his by both, and offers Link to instead.
    const alone = draw([son], [unlinked]).text;
    expect(alone).toContain('Link to Sam Ortiz Jr');
    expect(alone).not.toContain(TAKEN_OFF_SAME_NAME);
  });

  it('goes by a row’s link for the person beside it, not by the row’s name', () => {
    // The row “Sam Ortiz” is linked to Sam Ortiz, who is a supervisor in the app and was taken off it; by its name
    // alone it would be Sam Ortiz Jr’s, who is crew. The row is crew, and says the person it is linked to differs.
    const father = person('emp_ortiz', 'Sam', 'Ortiz', { active: false, role: 'supervisor' });
    const son = person('emp_son', 'Sam', 'Ortiz Jr');
    expect(draw([father, son], [claimed]).text).toContain('Sign-in roster: Crew. In the app: Supervisor. Make both crew');
    expect(draw([{ ...father, role: 'employee' }, { ...son, role: 'supervisor' }], [claimed]).text).not.toContain('Make both');
  });

  it('a linked row that was taken off shows its link and Unlink beside Put back on', async () => {
    // Sam Ortiz's old row was taken off and still names them. The server keeps one row to a person, rows taken off
    // included, so the row Sam Ortiz is on now cannot be linked while the old one is.
    const old = { ...rosterRow({ first_name: 'Sam J', last_name: 'Ortiz', active: false, user_id: 'user-old', claimed_at: JOINED }), employee_id: 'emp_ortiz', person_from: JOINED };
    const p = await pressable([sam], [unlinked, old]);
    // The row Sam Ortiz is on now offers no Link to. In its place it says why, under how the row is held, in plain
    // words that are in no button.
    const HELD_OFF = 'A row taken off is linked to Sam Ortiz, so this row cannot be linked. To link it, show the people taken off, then Unlink that row.';
    expect(p.buttons()).not.toContain('Link to Sam Ortiz: Ortiz, Sam');
    expect(p.text()).toContain(`Ortiz, Sam None Crew Joined Nov 2, 2026 ${HELD_OFF} Change Ortiz, Sam`);
    expect(p.buttons()).toContain('Change Ortiz, Sam');
    expect(p.buttons().filter((button) => button.includes(HELD_OFF))).toEqual([]);
    await p.check('Show the 1 person taken off');
    // Its link line and Unlink, beside Put back on. Show earlier hours is not offered on a row taken off.
    expect(p.text()).toContain('Ortiz, Sam J Off the roster None Crew Joined Nov 2, 2026 Linked to Sam Ortiz in the app. Unlink Ortiz, Sam J Put back on Ortiz, Sam J');
    expect(p.buttons()).not.toContain('Show earlier hours');
    // Unlink asks first, in words of its own: no phone reads anything through a row taken off, so the question behind
    // Change, which says what its phone stops getting, would not be true here. Cancel writes nothing.
    const QUESTION = 'Unlink this sign-in from Sam Ortiz? It is off the roster, so no phone gets Sam Ortiz’s hours and paid leave through it now. Once it is unlinked, another row can be linked to Sam Ortiz.';
    expect(p.text()).not.toContain(QUESTION);
    await p.press('Unlink Ortiz, Sam J');
    expect(p.text()).toContain(`${QUESTION} Unlink Cancel`);
    expect(p.text()).not.toContain('Their phone stops getting');
    await p.press('Cancel');
    expect(db.roster).toEqual([unlinked, old]);
    expect(p.text()).not.toContain(QUESTION);
    // The yes sets employee_id to null for that row only, and nothing else on it, as Unlink behind Change does.
    await p.press('Unlink Ortiz, Sam J');
    await p.press('Unlink');
    expect(db.roster).toEqual([unlinked, { ...old, employee_id: null }]);
    // An account holds the row, but an account whose row is taken off reads nothing of the company: no phone gets
    // the change, so the words say Saved alone.
    expect(p.text()).toMatch(/1 person, 1 joined with their own account\. Saved\. Name /);
    expect(p.text()).not.toContain(PEOPLE_SAVED);
    // After it, the row taken off names nobody, and the person's active row offers Link to in place of the sentence.
    expect(p.text()).not.toContain('Linked to');
    expect(p.text()).not.toContain(HELD_OFF);
    expect(p.buttons()).toContain('Link to Sam Ortiz: Ortiz, Sam');
    expect(p.buttons()).toContain('Put back on Ortiz, Sam J');
    await p.close();
  });

  it('changes nothing on a row taken off from a page that is behind, and says to reload', async () => {
    const old = { ...rosterRow({ first_name: 'Sam J', last_name: 'Ortiz', active: false, user_id: 'user-old', claimed_at: JOINED }), employee_id: 'emp_ortiz', person_from: JOINED };
    const p = await pressable([sam, person('emp_park', 'Lee', 'Park')], [unlinked, old]);
    await p.check('Show the 1 person taken off');
    // Another supervisor unlinked the old row and linked it to Lee Park since this page read it.
    db.roster[1].employee_id = 'emp_park';
    await p.press('Unlink Ortiz, Sam J');
    await p.press('Unlink');
    expect(db.roster[1].employee_id).toBe('emp_park');
    expect(p.text()).toContain(CHANGED);
    await p.close();
  });

  it('names the row in Unlink and in the question it puts, for a screen reader, as the row’s other buttons do', async () => {
    // What the questions on the page are called: each is the group a Confirm puts, named by its aria-label.
    const questions = () => [...document.body.querySelectorAll('span')].filter((el) => el.getAttribute('role') === 'group').map((el) => el.getAttribute('aria-label'));
    // Seen, the button says Unlink alone: the row's name after it is for a screen reader.
    const html = renderToStaticMarkup(createElement(LinkedTo, { row: claimed, people: [sam], company: PIT, onUnlink: () => {} }));
    expect(html).toMatch(/<button[^>]*>Unlink<span class="sr-only"> Ortiz, Sam<\/span><\/button>/);
    const off = { ...rosterRow({ first_name: 'Lee', last_name: 'Park', active: false, user_id: 'user-park', claimed_at: JOINED }), employee_id: 'emp_park', person_from: JOINED };
    const p = await pressable([sam, person('emp_park', 'Lee', 'Park')], [claimed, off]);
    // Behind Change.
    await p.press('Change Ortiz, Sam');
    expect(p.buttons()).toContain('Unlink Ortiz, Sam');
    expect(questions()).toEqual([]);
    await p.press('Unlink Ortiz, Sam');
    expect(questions()).toEqual(['Unlink Ortiz, Sam']);
    await p.press('Cancel');
    await p.press('Done Ortiz, Sam');
    // On a row taken off, beside Put back on.
    await p.check('Show the 1 person taken off');
    expect(p.buttons()).toContain('Unlink Park, Lee');
    await p.press('Unlink Park, Lee');
    expect(questions()).toEqual(['Unlink Park, Lee']);
    await p.press('Cancel');
    expect(questions()).toEqual([]);
    expect(db.roster).toEqual([claimed, off]);
    await p.close();
  });
});

describe('the Add form’s preview of a pasted list', () => {
  const sam = person('emp_ortiz', 'Sam', 'Ortiz');
  const rows = [{ ...rosterRow({ first_name: 'Sam', last_name: 'Ortiz' }), employee_id: 'emp_ortiz', person_from: null }];
  const LIST = ['Lark, Bo', 'Diaz, Ana', 'Quill, Avery', 'Park, Lee'].join('\n');

  /** The page with the Add form on Paste a list, and how often the matcher runs while the form is drawn twice more. */
  async function pasting() {
    serve(true, rows, ['emp_ortiz']);
    open([sam], rows);
    const p = await drawIn(thePage);
    await p.press('Paste a list');
    const redraw = async () => {
      const before = matcher.runs;
      await p.press('One person');
      await p.press('Paste a list');
      return matcher.runs - before;
    };
    return { p, redraw };
  }

  /** The company as the page has it, with only these things changed, as the form reads it at its next draw. */
  const change = (over: object) => {
    page.ctx = { ...(page.ctx as object), ...over };
  };

  it('the paste preview plans each pasted text once', async () => {
    const { p, redraw } = await pasting();
    // Drawn again with nothing pasted and nothing changed, the form runs the matcher no more: what the rosters are, and
    // which row is whose, is made once for what it is made from.
    expect(await redraw()).toBe(0);
    let before = matcher.runs;
    await p.fill('The list', LIST);
    // Pasted, the list is planned: the matcher runs for each name.
    expect(matcher.runs - before).toBeGreaterThanOrEqual(4);
    expect(p.text()).toContain('4 people to add. Lark, Bo Diaz, Ana Quill, Avery Park, Lee');
    // Drawn again with the same text and the same rosters, it plans no more.
    expect(await redraw()).toBe(0);
    expect(await redraw()).toBe(0);
    expect(p.text()).toContain('4 people to add. Lark, Bo Diaz, Ana Quill, Avery Park, Lee');
    // A change of the text plans again.
    before = matcher.runs;
    await p.fill('The list', `${LIST}\nQuinn, Riley J`);
    expect(matcher.runs - before).toBeGreaterThanOrEqual(5);
    expect(p.text()).toContain('5 people to add.');
    expect(await redraw()).toBe(0);
    // So does a change of the rosters: read again, they have Bo Lark in the app, and the preview says so.
    open([sam, person('emp_lark', 'Bo', 'Lark')], rows.map((row) => ({ ...row })));
    expect(await redraw()).toBeGreaterThan(5);
    expect(p.text()).toContain('5 people to add. Lark, Bo, in the app already Diaz, Ana');
    expect(await redraw()).toBe(0);
    await p.close();
  });

  it('plans the pasted list again for a change of the sign-in rows alone, or of whether the records are loaded alone', async () => {
    const { p, redraw } = await pasting();
    await p.fill('The list', LIST);
    expect(p.text()).toContain('4 people to add. Lark, Bo Diaz, Ana Quill, Avery Park, Lee');
    expect(await redraw()).toBe(0);
    // Ana Diaz is put on the sign-in roster, and nothing else changes: her line is passed over, the rest planned again.
    change({ roster: [...rows, rosterRow({ first_name: 'Ana', last_name: 'Diaz' })] });
    expect(await redraw()).toBeGreaterThan(3);
    expect(p.text()).toContain('3 people to add. Lark, Bo Quill, Avery Park, Lee');
    expect(p.text()).toContain('Diaz, Ana: Already on the roster.');
    expect(await redraw()).toBe(0);
    // The records stop being loaded, and nothing else changes: nobody can be planned, and the preview says so.
    change({ recordsError: 'Could not reach the MineMuster server.' });
    expect(await redraw()).toBe(0);
    expect(p.text()).toContain('0 people to add.');
    expect(await redraw()).toBe(0);
    // With them not loaded, the list is still read against the sign-in rows: Avery Quill is put on, and passed over.
    change({ roster: [...(page.ctx as { roster: RosterRow[] }).roster, rosterRow({ first_name: 'Avery', last_name: 'Quill' })] });
    await redraw();
    expect(p.text()).toContain('Quill, Avery: Already on the roster.');
    // They load again: the list is planned again.
    change({ recordsError: null });
    expect(await redraw()).toBeGreaterThan(2);
    expect(p.text()).toContain('2 people to add. Lark, Bo Park, Lee');
    expect(await redraw()).toBe(0);
    await p.close();
  });
});
