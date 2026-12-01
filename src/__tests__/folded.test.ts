// The receiving code a build that connects needs is folded: code every build carries never loads it, so the
// public preview carries none of it. Walk every static import and `export … from` the app makes, from
// App.tsx (types aside, which the bundler drops), on the phone and in the browser alike: none may reach the
// merge, onTop, the keep window or the record shapes. Those are loaded only by src/services/receiver.ts's
// `require`, behind a condition the bundler folds to a constant, as connection.ts loads server.ts.

// This project has no Node types, so the file system is asked for by name with the calls used here.
const fs = jest.requireActual<{
  readFileSync(file: string, encoding: 'utf8'): string;
  statSync(file: string, options: { throwIfNoEntry: false }): { isFile(): boolean } | undefined;
}>('fs');
const here = expect.getState().testPath ?? '';
const root = here.slice(0, here.search(/[\\/]src[\\/]/));

/** The files only a build that connects may load. */
const FOLDED = ['src/domain/merge.ts', 'src/domain/onTop.ts', 'src/domain/keep.ts', 'src/domain/recordShape.ts'];

const isFile = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true;

/** Where `../x` from `file` may be, on a phone and in a browser: every one of them is in some build. */
function resolved(file: string, spec: string): string[] {
  const parts = `${file.slice(0, file.lastIndexOf('/'))}/${spec}`.split('/');
  const path: string[] = [];
  for (const part of parts) {
    if (part === '..') path.pop();
    else if (part !== '.') path.push(part);
  }
  const base = path.join('/');
  // A file named whole: data or an image.
  if (isFile(base)) return [base];
  const kinds = ['', '.native', '.ios', '.android', '.web'].flatMap((platform) => ['.ts', '.tsx', '.js'].map((ext) => `${platform}${ext}`));
  return [...kinds.map((k) => `${base}${k}`), ...kinds.map((k) => `${base}/index${k}`)].filter(isFile);
}

/** The modules a file loads by a static `import` or `export … from`, but `import type` and `export type`. */
function loadedBy(file: string): string[] {
  const code = fs.readFileSync(file, 'utf8');
  const specs: string[] = [];
  const statement = /^[ \t]*(?:import|export)\b([^;'"]*?)\bfrom\s*['"]([^'"]+)['"]|^[ \t]*import\s*['"]([^'"]+)['"]/gm;
  for (const match of code.matchAll(statement)) {
    if (match[3]) specs.push(match[3]);
    else if (!/^\s*type[\s{*]/.test(match[1])) specs.push(match[2]);
  }
  return specs;
}

/** Every file of the app that code every build carries loads, from its entry points. */
function everyBuild(): { files: Set<string>; unresolved: string[] } {
  const files = new Set<string>();
  const unresolved: string[] = [];
  const queue = [`${root}/index.ts`, `${root}/App.tsx`];
  while (queue.length) {
    const file = queue.pop()!;
    if (files.has(file)) continue;
    files.add(file);
    if (!/\.(ts|tsx|js)$/.test(file)) continue;
    for (const spec of loadedBy(file)) {
      if (!spec.startsWith('.')) continue;
      const found = resolved(file, spec);
      if (!found.length) unresolved.push(`${spec} from ${file.slice(root.length + 1)}`);
      queue.push(...found);
    }
  }
  return { files, unresolved };
}

it('every-build code imports none of merge, onTop, keep or recordShape', () => {
  const { files, unresolved } = everyBuild();
  const reached = [...files].map((file) => file.slice(root.length + 1));
  // The walk found what it looked for: every import resolved, and the files that hand over the receiving code.
  expect(unresolved).toEqual([]);
  expect(reached).toEqual(expect.arrayContaining(['App.tsx', 'src/store/useStore.ts', 'src/services/sync.ts', 'src/services/receiver.ts', 'src/domain/receive.ts']));
  expect(reached.filter((file) => FOLDED.includes(file))).toEqual([]);
});

it('loads the merge only in receiver.ts, behind the condition a build without a server folds away', () => {
  const { files } = everyBuild();
  const requires = [...files]
    .filter((file) => /\.(ts|tsx)$/.test(file))
    .flatMap((file) => [...fs.readFileSync(file, 'utf8').matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => ({ file, spec: m[1] })))
    .filter(({ file, spec }) => spec.startsWith('.') && resolved(file, spec).some((found) => FOLDED.includes(found.slice(root.length + 1))))
    .map(({ file, spec }) => `${file.slice(root.length + 1)}: ${spec}`);
  expect(requires).toEqual(['src/services/receiver.ts: ../domain/merge']);
  // Written with the three settings themselves, so the bundler reads it as a constant.
  expect(fs.readFileSync(`${root}/src/services/receiver.ts`, 'utf8')).toMatch(
    /process\.env\.EXPO_PUBLIC_SUPABASE_URL && process\.env\.EXPO_PUBLIC_SUPABASE_KEY && process\.env\.EXPO_PUBLIC_DEMO === '0'\s*\?\s*require\('\.\.\/domain\/merge'\)/,
  );
});
