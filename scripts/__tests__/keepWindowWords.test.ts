// The privacy policy, the security page and the README say how long a phone keeps other people's closed records,
// and the README how much of them: the crew and the office read the first two, whoever builds the app the third.
// These hold the words to the code (src/domain/keep.ts): in each, the days of KEEP_DAYS, a supervisor's phone's and
// a crew phone's, each in a sentence that names whose phone it is; and in the README the sizes of KEEP_BYTES, a
// phone's and a browser's, in megabytes of 1,048,576 bytes.

import { KEEP_BYTES, KEEP_DAYS } from '../../src/domain/keep';

// This project has no Node types, so the file system is asked for by name with the call used here.
const fs = jest.requireActual<{ readFileSync(file: string, encoding: 'utf8'): string }>('fs');

const here = expect.getState().testPath ?? '';
const root = here.slice(0, here.search(/[\\/]scripts[\\/]/));
const read = (name: string) => fs.readFileSync(`${root}/${name}`, 'utf8');

/** A size as the README writes it: bytes in megabytes of 1,048,576 bytes ("8 MB", "1.5 MB"). */
const mb = (bytes: number) => `${bytes / 1_048_576} MB`;

/**
 * Whether the text says `amount` in one sentence with `who`, either way round: "70 days on a supervisor's phone",
 * "a crew member's phone holds the last 7 days". The amount stands on its own: "7 days" is not read in "17 days".
 */
function says(text: string, amount: string, who: string): boolean {
  const said = `(?<![\\d.])${amount.replace(/\./g, '\\.')}`;
  const between = '[^.]{0,200}';
  return new RegExp(`${who}${between}${said}|${said}${between}${who}`).test(text);
}

describe('the pages say how long a phone keeps other people’s records, as the code keeps them', () => {
  it('works the words out from the code: 70 days and 7 days, 8 MB and 1.5 MB', () => {
    expect([`${KEEP_DAYS.supervisor} days`, `${KEEP_DAYS.crew} days`]).toEqual(['70 days', '7 days']);
    expect([mb(KEEP_BYTES.phone), mb(KEEP_BYTES.web)]).toEqual(['8 MB', '1.5 MB']);
  });

  it.each(['site/privacy.html', 'site/security.html', 'README.md'])('%s says the days a supervisor’s phone and a crew phone keep', (file) => {
    const text = read(file);
    expect({ file, supervisor: says(text, `${KEEP_DAYS.supervisor} days`, 'supervisor') }).toEqual({ file, supervisor: true });
    expect({ file, crew: says(text, `${KEEP_DAYS.crew} days`, 'crew') }).toEqual({ file, crew: true });
  });

  it('README.md says the most of them a phone and a browser keep', () => {
    const text = read('README.md');
    expect({ phone: says(text, mb(KEEP_BYTES.phone), 'phone') }).toEqual({ phone: true });
    expect({ browser: says(text, mb(KEEP_BYTES.web), 'browser') }).toEqual({ browser: true });
  });

  it('does not take a number that only ends like the window for it', () => {
    expect(says('a supervisor’s phone holds the last 170 days', '70 days', 'supervisor')).toBe(false);
    expect(says('a crew phone holds the last 17 days', '7 days', 'crew')).toBe(false);
    expect(says('at most 18 MB on a phone', '8 MB', 'phone')).toBe(false);
    expect(says('at most 11.5 MB in a browser', '1.5 MB', 'browser')).toBe(false);
    // Nor one in another sentence than whose phone it is.
    expect(says('A supervisor’s phone holds a lot. Requests stay 70 days.', '70 days', 'supervisor')).toBe(false);
    expect(says('70 days on a supervisor’s phone', '70 days', 'supervisor')).toBe(true);
  });
});
