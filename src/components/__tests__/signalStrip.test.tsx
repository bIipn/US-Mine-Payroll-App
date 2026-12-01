// The strip drawn across the top with no signal (src/components/SignalStrip.tsx): that nothing is lost, and how
// many records wait to send on a phone joined to its company. Once after a start, while the phone works out
// what it has sent, the count it last had may be out of date, so it says none. Everything here is made up.
jest.mock('../icons', () => new Proxy({}, { get: (_t, name) => (name === '__esModule' ? true : () => null) }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-network', () => ({ getNetworkStateAsync: async () => ({ isConnected: false }), addNetworkStateListener: () => ({ remove() {} }) }));
jest.mock('../../services/reminders', () => ({ syncReminders: async () => undefined }));

type Json = { children?: (Json | string)[] | null } | string | null;
type Root = { render(e: unknown): void; unmount(): void; container: { toJSON(): Json | Json[] } };
const React: typeof import('react') = require('react');
const { Text } = require('react-native') as typeof import('react-native');
const { createRoot } = require('test-renderer') as { createRoot: () => Root };
const { noSignalWords, SignalFrame } = require('../SignalStrip') as typeof import('../SignalStrip');
const { useSyncStatus } = require('../../services/sync') as typeof import('../../services/sync');
const { syncWords } = require('../../domain/sync') as typeof import('../../domain/sync');
const act = (React as unknown as { act: (fn: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function text(json: Json | Json[]): string {
  if (json == null) return '';
  if (typeof json === 'string') return json;
  if (Array.isArray(json)) return json.map(text).join(' ');
  return (json.children ?? []).map(text).join(' ');
}

const NOTHING_LOST = 'No signal. Everything you do is saved on this phone.';

describe('the words with no signal', () => {
  it('say how many records wait, on a phone joined to its company', () => {
    expect(noSignalWords(true, 3, false)).toBe('No signal. 3 records are saved on this phone and will send when you are back in range.');
    expect(noSignalWords(true, 1, false)).toBe('No signal. 1 record is saved on this phone and will send when you are back in range.');
  });

  it('say nothing is lost, with no count, when nothing waits or the phone sends to no company', () => {
    expect(noSignalWords(true, 0, false)).toBe(NOTHING_LOST);
    expect(noSignalWords(false, 3, false)).toBe(NOTHING_LOST);
  });

  it('give no count while the phone works out what it has sent: the count it last had may be out of date', () => {
    expect(noSignalWords(true, 3, true)).toBe(NOTHING_LOST);
    expect(noSignalWords(true, 0, true)).toBe(NOTHING_LOST);
    expect(noSignalWords(false, 3, true)).toBe(NOTHING_LOST);
  });
});

describe('the strip', () => {
  let root: Root | null = null;
  afterEach(async () => {
    const r = root;
    root = null;
    if (r) await act(async () => r.unmount());
  });

  it('goes by the records row’s own status: no count while it is checking, the count once it has', async () => {
    useSyncStatus.setState({ online: false, server: true, waiting: 4, checking: true });
    root = createRoot();
    const r = root;
    await act(async () => r.render(React.createElement(SignalFrame, null, React.createElement(Text, null, 'The screen'))));
    expect(text(r.container.toJSON())).toContain(NOTHING_LOST);
    expect(text(r.container.toJSON())).toContain('The screen');
    await act(async () => useSyncStatus.setState({ checking: false }));
    expect(text(r.container.toJSON())).toContain('No signal. 4 records are saved on this phone and will send when you are back in range.');
  });

  /** What the screen says with no signal, for these counts in the records row's status. */
  async function stripWith(counts: { waiting: number; stuck: number; unread: number }): Promise<string> {
    useSyncStatus.setState({ online: false, server: true, checking: false, trouble: null, ...counts });
    root = createRoot();
    const r = root;
    await act(async () => r.render(React.createElement(SignalFrame, null, React.createElement(Text, null, 'The screen'))));
    return text(r.container.toJSON());
  }

  it('names only what will send: three waiting, one of them the server will not take as it is, is two', async () => {
    const said = await stripWith({ waiting: 3, stuck: 1, unread: 0 });
    expect(said).toContain('No signal. 2 records are saved on this phone and will send when you are back in range.');
    expect(said).not.toContain('3 records');
  });

  it('gives no count when all that waits is for records from the company that could not be read', async () => {
    const said = await stripWith({ waiting: 2, stuck: 0, unread: 2 });
    expect(said).toContain(NOTHING_LOST);
    expect(said).not.toContain('2 records');
  });

  it('gives no count while the company sign-in is signed out: back in range, nothing goes until the person signs in again', async () => {
    useSyncStatus.setState({ online: false, server: true, checking: false, trouble: 'signed_out', waiting: 2, stuck: 0, unread: 0 });
    root = createRoot();
    const r = root;
    await act(async () => r.render(React.createElement(SignalFrame, null, React.createElement(Text, null, 'The screen'))));
    const said = text(r.container.toJSON());
    expect(said).toContain(NOTHING_LOST);
    expect(said).not.toContain('2 records');
  });

  /** How many records a line says are saved on this phone, or null when it gives no count. */
  function savedCount(line: string): number | null {
    const said = /(\d+) records? (?:is |are )?saved on this phone/.exec(line);
    return said ? Number(said[1]) : null;
  }

  it.each([
    ['one of them the server will not take as it is', { waiting: 3, stuck: 1, unread: 0 }],
    ['one of them waiting for records from the company that could not be read', { waiting: 3, stuck: 0, unread: 1 }],
  ])('names the same count as the records row: three waiting, %s, is two in both', async (_what, counts) => {
    const strip = await stripWith(counts);
    // The records row on More, under the strip, and on Company account says syncWords of the same status.
    const row = syncWords(useSyncStatus.getState(), () => '2:14 PM');
    expect(row.title).toBe('No signal');
    expect(savedCount(strip)).toBe(2);
    expect(savedCount(row.sub)).toBe(savedCount(strip));
  });
});
