import type { Receiving } from './receive';
import { findOnRoster, type PersonName } from './roster';
import type { Employee, Role } from './types';

/**
 * Who has a supervisor's powers on a phone, who may make an account on it,
 * whose account a phone joined to its company opens, and who sees what of its
 * company account. Pure, for the store, the screens and their tests.
 *
 * On a phone never connected to a company, the person's record decides, as it
 * always has. On a phone connected to one, the server goes by the phone's
 * company sign-in, so the phone does too: a person has a supervisor's powers
 * there only when their record says supervisor, the sign-in is a
 * supervisor's, and the sign-in is theirs. One person per phone: a phone joined
 * to its company is for the person whose sign-in it has, and holds nobody
 * else's account.
 */

/** Who the phone's company sign-in is to the company, as the round's standing read last found. */
export interface SignInStanding {
  role: Role | 'none' | null;
  name: PersonName | null;
}

const fits = (person: PersonName, name: PersonName | null): boolean => {
  if (!name) return false;
  const hit = findOnRoster([person], name.firstName, name.lastName);
  return !!hit && 'person' in hit;
};
const full = (p: PersonName) => `${p.firstName} ${p.lastName}`;
const NOT_HEARD = 'This phone has not heard from the company yet. Try again once it has had signal.';
const SIGN_IN_OFF_ROSTER = 'This phone’s company sign-in is not on the company’s roster any more. See your supervisor.';

/** Whether the phone's company sign-in is this person's own, by the name the company has for it. */
export function signInIsTheirs(person: PersonName, standing: SignInStanding | null): boolean {
  return fits(person, standing?.name ?? null);
}

/** Whether the person signed in to the app has a supervisor's powers on this phone. */
export function supervisorHere(state: {
  session: { employeeId: string } | null;
  employees: readonly Employee[];
  /** Connected to a company now. */
  connected: boolean;
  receiving: SignInStanding | null;
}): boolean {
  const me = state.employees.find((e) => e.id === state.session?.employeeId);
  if (me?.role !== 'supervisor') return false;
  if (!state.connected) return true;
  const r = state.receiving;
  return r?.role === 'supervisor' && fits(me, r.name);
}

/**
 * The person a phone's company sign-in is for, by the name the company has
 * for it: the one person on the roster that name is, matched as every typed
 * name is (findOnRoster) against everyone, active or not. A name written as
 * one person's is that person alone, never also a looser fit's: Sam Ortiz's
 * sign-in is not Sam Ortiz Jr's. Nobody before the company has said who the
 * sign-in is, or when the name is nobody here or more than one person. Who a
 * phone opens, who may make an account on it and who may sign it out all go
 * by this one person.
 */
export function signInPerson(employees: readonly Employee[], standing: SignInStanding | null): { ok: true; person: Employee } | { ok: false; error: string } {
  const name = standing?.name;
  if (!name) return { ok: false, error: NOT_HEARD };
  const hit = findOnRoster([...employees], name.firstName, name.lastName);
  if (!hit) return { ok: false, error: `${full(name)} is not on the company’s roster on this phone. See your supervisor.` };
  if ('several' in hit) {
    return { ok: false, error: `More than one person on the company’s roster goes by ${full(name)}. Ask the office to tell them apart on the dashboard’s Roster page.` };
  }
  return { ok: true, person: hit.person };
}

/**
 * The phone's person: the one its company sign-in is for (signInPerson), else the one signed in, else nobody while
 * neither is known. What a round sends goes by this person (a change to anyone else's exam or checklist waits behind
 * the request changes), and so do whose records a page and a trim keep as the phone's own: the round and the store
 * both ask here.
 */
export function phonesPerson(employees: readonly Employee[], receiving: Receiving | null, session: { employeeId: string } | null): string | null {
  const own = receiving ? signInPerson(employees, receiving) : null;
  return own?.ok ? own.person.id : (session?.employeeId ?? null);
}

/**
 * Whether this person may make their account on this phone, and anything to
 * tell them about it. `receiving` is null on a phone never connected, where
 * anyone on the roster may. On a phone joined to its company, only the person
 * its company sign-in is for, the one its account opens for (ownPersonHere),
 * whatever the sign-in's role: one person per phone. Until the phone has read
 * the company's records to the end its roster can be part of the company's,
 * and a looser fit could stand in for that person, so no account is made yet,
 * as before the company has said who the sign-in is. Signing in to the company
 * was the proof, so a supervisor's own account there needs no second password.
 */
export function accountHere(
  person: Employee,
  employees: readonly Employee[],
  receiving: (SignInStanding & { caughtUpAt: number | null }) | null,
): { ok: true; note?: string } | { ok: false; error: string } {
  if (!receiving) return { ok: true };
  if (receiving.role !== 'none' && receiving.caughtUpAt == null) return { ok: false, error: NOT_HEARD };
  const own = ownPersonHere(employees, receiving);
  if (!own.ok) return own;
  if (own.person.id !== person.id) {
    return { ok: false, error: `This phone is joined with ${full(own.person)}’s company sign-in, so the account made here is theirs. Make yours on your own phone.` };
  }
  const asCrew = (appRole: string, signInRole: string) =>
    `${full(person)} is ${appRole} in the app but ${signInRole} on the company’s sign-in roster, so this account works as crew here. Ask the office to set the role on the dashboard’s Roster page.`;
  if (receiving.role === 'employee' && person.role === 'supervisor') return { ok: true, note: asCrew('a supervisor', 'crew') };
  if (receiving.role === 'supervisor' && person.role !== 'supervisor') return { ok: true, note: asCrew('crew', 'a supervisor') };
  return { ok: true };
}

/**
 * The person a phone joined to its company is for, whose account it opens by
 * itself (openOwnAccount in the store): the sign-in's own person
 * (signInPerson), on the active roster. As the name is matched against
 * everyone, a sign-in whose own person is off the roster never opens someone
 * else its name only loosely fits. Only once the phone has read the company's
 * records to the end: they come in the order the company wrote them, not the
 * settings first, so only then is the company's time clock setting in with the
 * roster, and a company with the clock off opens on the checklists. Nobody
 * before the company has said who the sign-in is, or once it is off the
 * company's roster.
 */
export function ownPersonHere(
  employees: readonly Employee[],
  receiving: (SignInStanding & { caughtUpAt: number | null }) | null,
): { ok: true; person: Employee } | { ok: false; error: string } {
  if (!receiving || receiving.role === null || !receiving.name) return { ok: false, error: NOT_HEARD };
  if (receiving.role === 'none') return { ok: false, error: SIGN_IN_OFF_ROSTER };
  if (receiving.caughtUpAt == null) return { ok: false, error: 'This phone has not got the company’s roster yet. Your account opens by itself once it has.' };
  const own = signInPerson(employees, receiving);
  if (!own.ok) return own;
  if (!own.person.active) return { ok: false, error: `${full(receiving.name)} is no longer on the company’s active roster. See your supervisor.` };
  return own;
}

/**
 * How much of the company account screen a person sees. `connect`: only the
 * way to connect a phone not connected. `read_only`: the company and its
 * records, and nothing that changes the phone's sign-in. `full`: everything.
 * The sign-in belongs to the phone's person: someone else changes it only when
 * it is signed out of the server or no longer on the company's roster, so a
 * shared phone whose person has left is not stuck.
 */
export function companyAccountView(state: {
  connected: boolean;
  me: PersonName | null;
  receiving: SignInStanding | null;
  serverSignedIn: boolean;
}): { view: 'connect' | 'read_only' | 'full'; words?: string } {
  if (!state.connected) return { view: state.me ? 'full' : 'connect' };
  const r = state.receiving;
  if (!state.me || !r?.name) return { view: 'read_only' };
  if (fits(state.me, r.name)) return { view: 'full' };
  if (!state.serverSignedIn || r.role === 'none') return { view: 'full' };
  return { view: 'read_only', words: `This phone is joined with ${full(r.name)}’s company sign-in. Only they change it here.` };
}

/**
 * Whether a person is off the roster as far as this phone can tell: their record says so, or, on a
 * phone connected to its company, the phone's sign-in is theirs and the company has taken that
 * sign-in off its roster. A round stops at that standing read, so the roster that took them off never
 * arrives: their record here can still say active. The sign-in screen, its "Delete this account from
 * this phone" and what a signed-in person sees all go by this.
 */
export function offTheRosterHere(person: Employee, connected: boolean, receiving: SignInStanding | null): boolean {
  return !person.active || (connected && receiving?.role === 'none' && fits(person, receiving.name));
}

/**
 * What a person signed in to the app sees. `out`: the sign-in screen. `full`:
 * the app. `clock_only`: the Clock screen alone, and End use from it, so a
 * person taken off the roster while on the clock (or the person a phone's
 * sign-in is for, once that sign-in is off the company's roster) can clock out
 * and check a unit back in. Nobody on the clock is signed out.
 */
export function signedInView(state: {
  person: Employee | undefined;
  /** The person has a shift open now. */
  onTheClock: boolean;
  connected: boolean;
  receiving: SignInStanding | null;
}): 'out' | 'clock_only' | 'full' {
  const { person, onTheClock, connected, receiving } = state;
  if (!person) return 'out';
  if (!offTheRosterHere(person, connected, receiving)) return 'full';
  return onTheClock ? 'clock_only' : 'out';
}
