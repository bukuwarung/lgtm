import { isMarkdown } from './markdown.ts';

// Where a test's subject would live: src/test|androidTest/… → src/main/…, FooTest.kt / foo.test.ts → Foo.kt / foo.ts.
const subject = (path: string) =>
  path
    .replace(/\/src\/(test|androidTest|sharedTest|testFixtures)\w*\//, '/src/main/')
    .replace(/(^|\/)__tests__\//, '$1')
    .replace(/(Tests?|Spec|IT)(\.\w+)$/, '$2')
    .replace(/[._-](test|spec)(\.\w+)$/, '$2');
const isTest = (path: string) => subject(path) !== path;
// A test file, or anything in a test folder (fixtures and resources too): what the diff and the index mark as test.
export const inTests = (path: string) =>
  isTest(path) || /(^|\/)(tests?|__tests__|spec|e2e|fixtures)\//.test(path) || /(^|\/)test_[^/]+$/.test(path);

// A file as lgtm names it: its name alone, with as many parent folders as it takes to tell it from the other files of
// the PR with that name (payment-out-idempotency/spec.md, payment-pin-analytics/spec.md); as repos drop their owner.
export function uniqueNames(paths: string[]): Map<string, string> {
  const all = [...new Set(paths)];
  const depth = new Map(all.map((p) => [p, 1]));
  const label = (p: string) => p.split('/').slice(-depth.get(p)!).join('/');
  for (let grew = true; grew; ) {
    grew = false;
    for (const group of Map.groupBy(all, label).values())
      if (group.length > 1) for (const p of group) if (depth.get(p)! < p.split('/').length) (depth.set(p, depth.get(p)! + 1), (grew = true));
  }
  return new Map(all.map((p) => [p, label(p)]));
}
let labels = new Map<string, string>();
export const knowFiles = (paths: string[]) => void (labels = uniqueNames(paths)); // the open PR's files
export const fileLabel = (p: string) => labels.get(p) ?? p.slice(p.lastIndexOf('/') + 1);

// A spec, doc or its metadata kept in an archive folder (archive/, archives/, archived/, _archive/), as OpenSpec keeps a
// change's proposal, design, tasks and .openspec.yaml: what was, not what this change does. Code there still shows.
export const isArchivedSpec = (path: string) => !CODE.test(path) && /(^|\/)_?archive[ds]?\//i.test(path);

// Reading order: markdown (the intent) first, then each source file followed by its tests.
export const reviewOrder = (paths: string[]) =>
  paths.toSorted(
    (a, b) => +isMarkdown(b) - +isMarkdown(a) || subject(a).localeCompare(subject(b)) || +isTest(a) - +isTest(b) || a.localeCompare(b),
  );

// Code files whose tests the PR doesn't touch: a guess for "is this tested?". Code = common source languages, not
// tests, not deleted, not Android's debug-only source set, with added lines; a test counts for a file when its subject has the same name (FooTest.kt,
// foo.test.ts, tests/test_foo.py → Foo.kt, foo.ts, foo.py), wherever it lives.
const CODE = /\.(kt|kts|java|swift|m|mm|go|py|rb|rs|dart|scala|cs|php|c|cc|cpp|h|hpp|ts|tsx|js|jsx|mjs|vue|svelte)$/;
const base = (p: string) => p.split('/').pop()!.replace(/^test_/, '');
// Did the change add logic worth a test: a function with a body, a lambda, or control flow? Constants, enum entries,
// properties, imports, annotations and abstract declarations don't count. Without a patch (too large), assume so.
// Functions by keyword (Kotlin fun, JS function, Python/Ruby/Scala def, Go/Swift func, Rust fn) or, for languages
// without one (Java, C#, C/C++, Dart, TS class methods), a call-shaped line opening a body that isn't a type.
const LOGIC = new RegExp(
  [
    /\bdef\b|\b(fun|function|func|fn)\b[^;]*[{=]\s*($|[^=])/.source,
    /^\s*(?!.*\b(class|enum|interface|object|record|struct|trait|impl|namespace|extension|protocol)\b)[\w<>[\],.?:@\s]*\b\w+\s*\([^;]*\)[^;=]*\{\s*$/.source,
    /=>|->|\blambda\b|\bcase\b.*:\s*$/.source, // a switch's case (Swift's enum cases have no colon)
    /\b(if|else|elif|elsif|unless|guard|when|for|foreach|while|do|loop|switch|match|select|return|yield|try|catch|except|throw|raise|defer)\b/.source,
  ].join('|'),
);
const QUIET = /^\s*(\/\/|\/?\*|#|import\b|package\b|@)/;
export const addsLogic = (patch?: string) =>
  patch == null || patch.split('\n').some((l) => l[0] === '+' && !l.startsWith('+++') && !QUIET.test(l.slice(1)) && LOGIC.test(l.slice(1)));
type Changed = { filename: string; status: string; additions: number; patch?: string };

// A big PR's reading plan: what it means to do, what it needs (build, permissions), the shapes the rest builds on,
// the change itself, what it promises (tests), then resources. Each path in its first matching step, in the order
// given; a test of a file the PR also changes goes right below that file instead (FooTest.kt under Foo.kt).
export type PlanStep = { key: StepKey; title: string; why: string; paths: string[] };
// The steps, in the default order (Settings → Files in reading order lets you drag them into another), each with its
// Octicon.
export const STEPS = [
  ['specs', 'Specs and docs', 'what the change is meant to do', 'book'],
  ['build', 'Build and config', 'dependencies, permissions, settings', 'gear'],
  ['models', 'Models and contracts', 'the shapes the rest builds on', 'stack'],
  ['code', 'Implementation', 'the change itself', 'code'],
  ['tests', 'Tests', 'what it promises', 'beaker'],
  ['resources', 'Resources and assets', 'strings, layouts, images, binaries', 'image'],
] as const;
export const stepIcon = (k: StepKey) => STEPS.find(([x]) => x === k)![3];
export type StepKey = (typeof STEPS)[number][0];
// A saved order ("tests,specs,…"), the steps it leaves out (or doesn't know) after it in the default order.
export function stepOrder(saved: string): StepKey[] {
  const keys = STEPS.map(([k]) => k as StepKey);
  const picked = [...new Set(saved.split(','))].filter((k): k is StepKey => keys.includes(k as StepKey));
  return [...picked, ...keys.filter((k) => !picked.includes(k))];
}
export const PLAN_AT = 50; // files: below this a PR reads fine top to bottom
const MODELS = /(^|\/)(api|apis|model|models|domain|dto|dtos|entity|entities|contract|contracts|types|interfaces?)\//i;
// Also any dotfile (.editorconfig, .gitignore, .nvmrc, .prettierrc…) but a folder's placeholder, and the files named for a tool.
const CONFIG = /\.(gradle|kts|toml|properties|ya?ml|json|pro|cfg|ini|xml|lock)$|(^|\/)(Dockerfile|Makefile|Jenkinsfile|Gemfile|Podfile|Brewfile|Procfile|CODEOWNERS|\.(?!gitkeep$|keep$)[^/]+)$/;
// Which step a path is in: the first that has it, in this order (not the reading order).
const HAS: [StepKey, (p: string) => boolean][] = [
  ['specs', (p) => isMarkdown(p) || /(^|\/)(openspec|docs)\//.test(p)],
  ['tests', inTests],
  ['build', (p) => CONFIG.test(p) && !/\/res\//.test(p)],
  ['models', (p) => CODE.test(p) && MODELS.test(p)],
  ['code', (p) => CODE.test(p)],
  ['resources', () => true],
];
export function reviewPlan(paths: string[], order: StepKey[] = stepOrder('')): PlanStep[] {
  const steps = HAS.map(([key, has]) => {
    const [, title, why] = STEPS.find(([k]) => k === key)!;
    return { key, title, why, has, paths: [] as string[] };
  });
  const all = new Set(paths);
  const below = (p: string) => subject(p) !== p && all.has(subject(p));
  for (const p of paths) if (!below(p)) steps.find((s) => s.has(p))!.paths.push(p);
  for (const p of paths.filter(below)) {
    const s = subject(p);
    const step = steps.find((x) => x.paths.includes(s))!;
    let i = step.paths.indexOf(s) + 1;
    while (i < step.paths.length && subject(step.paths[i]) === s) i++; // after its other tests
    step.paths.splice(i, 0, p);
  }
  return steps.filter((s) => s.paths.length).sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key)).map(({ key, title, why, paths }) => ({ key, title, why, paths }));
}
export function untested(files: Changed[]): string[] {
  const tested = new Set(files.filter((f) => isTest(f.filename) || /(^|\/)test_[^/]+$/.test(f.filename)).map((f) => base(subject(f.filename))));
  return files
    .filter((f) => CODE.test(f.filename) && !/\.kts$/.test(f.filename) && !f.filename.includes('/src/debug/') && f.status !== 'removed' && f.additions > 0 && addsLogic(f.patch))
    .filter((f) => !isTest(f.filename) && !/(^|\/)test_[^/]+$/.test(f.filename) && !tested.has(base(f.filename)))
    .map((f) => f.filename);
}

// A rough time to review a PR, in minutes: reading its description, then its changes. Code at about 5 changed lines a
// minute, tests twice that, docs faster still; deleted lines at a third; generated files and lockfiles skipped.
const SKIP = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Podfile\.lock|Cargo\.lock|go\.sum|gradle\.lockfile)$|(^|\/)(generated|build|dist)\/|\.(min\.js|pb\.go|g\.dart|snap|svg|png|jpe?g|webp|gif)$/;
export type Estimate = { minutes: number; words: number; code: number; tests: number; docs: number };
export function estimate(files: { path: string; additions: number; deletions: number }[], description: string | null): Estimate {
  const e: Estimate = { minutes: 0, words: (description ?? '').split(/\s+/).filter(Boolean).length, code: 0, tests: 0, docs: 0 };
  for (const f of files.filter((f) => !SKIP.test(f.path))) {
    const lines = f.additions + f.deletions / 3;
    if (isMarkdown(f.path)) e.docs += lines;
    else if (isTest(f.path) || /(^|\/)test_[^/]+$/.test(f.path)) e.tests += lines;
    else e.code += lines;
  }
  e.minutes = e.words / 200 + e.code / 5 + e.tests / 10 + e.docs / 30;
  return e;
}
// "~5 min", "~40 min", "~1 h 30": rounded to what an estimate can claim.
export function estimateLabel(minutes: number): string {
  if (minutes < 5) return '<5 min';
  if (Math.round(minutes / 5) * 5 < 60) return `~${Math.round(minutes / 5) * 5} min`;
  const q = Math.round(minutes / 15) * 15;
  // as every length of time is written (platform.ts duration): minutes kept under 10 hours
  return `~${Math.floor(q / 60)} h${q % 60 && q < 600 ? ` ${q % 60} min` : ''}`;
}

// The Gradle module of each changed file, from paths alone (no request): what comes before "/src/" (Gradle keeps a
// module's sources in <module>/src/<source set>/; "src/" at the top is the root project, "."), and the folder of a
// changed build file. Other files join the module whose folder holds them; the rest get ''. Only in a PR with
// Gradle-built code (Kotlin, Java, Groovy, Scala or a build script): elsewhere "src" means something else.
export function gradleModules(paths: string[]): Map<string, string> {
  const out = new Map<string, string>();
  if (!paths.some((p) => /\.(kt|kts|java|gradle|groovy|scala)$/.test(p))) return out;
  const direct = (p: string) =>
    p.startsWith('src/') || /^build\.gradle(\.kts)?$/.test(p) ? '.' : (p.match(/^(.*?)\/src\//) ?? p.match(/^(.*)\/build\.gradle(\.kts)?$/))?.[1];
  const mods = [...new Set(paths.map(direct).filter((m): m is string => !!m && m !== '.'))].sort((a, b) => b.length - a.length);
  for (const p of paths) out.set(p, direct(p) ?? mods.find((m) => p.startsWith(m + '/')) ?? '');
  return out;
}

// Modules from where the repo's build files sit (build.gradle(.kts), package.json, go.mod, Cargo.toml, pyproject.toml;
// github.ts getBuildRoots): each path in the deepest one holding it ('.' the repo's root). Without them, the guess above.
// The PR's own Gradle build files count too: a module it deletes has none left at its head.
export type BuildRoot = { dir: string; gradle: boolean };
const plainRoots = new Set<string>(); // modules that aren't Gradle's, named by folder
export function modulesOf(paths: string[], given: BuildRoot[] | null): Map<string, string> {
  if (!given) return gradleModules(paths);
  const own = new Set(paths.map((p) => p.match(/^(.+)\/build\.gradle(\.kts)?$/)?.[1]).filter((d): d is string => !!d && !given.some((r) => r.dir === d)));
  const roots = [...given, ...[...own].map((dir) => ({ dir, gradle: true }))];
  const deepest = roots.toSorted((a, b) => b.dir.length - a.dir.length);
  for (const r of roots) if (!r.gradle) plainRoots.add(r.dir);
  return new Map(paths.map((p) => [p, deepest.find((r) => r.dir === '.' || p.startsWith(r.dir + '/'))?.dir ?? '']));
}

// Whether modules say anything about a PR: 'all' (2+ touched: group the index, tag files, a pill), 'pill' (just one,
// named in a pill), or 'none' (none, or only the repo's root).
export function moduleView(modules: Map<string, string>): 'all' | 'pill' | 'none' {
  const touched = new Set([...modules.values()].filter(Boolean));
  return touched.size >= 2 ? 'all' : touched.size === 1 && !touched.has('.') ? 'pill' : 'none';
}

// A module's name: Gradle's (core/network → :core:network; the root project ':'), else its folder.
export const moduleName = (m: string) => (plainRoots.has(m) ? (m === '.' ? '(root)' : m) : m === '.' ? ':' : ':' + m.replaceAll('/', ':'));
// As a heading: the root spelled out.
// Test files the PR deletes outright: not renamed, and no file of the same name added elsewhere (a move git didn't pair).
export function deletedTests(files: Changed[]): string[] {
  const added = new Set(files.filter((f) => f.status === 'added').map((f) => base(f.filename)));
  return files.filter((f) => f.status === 'removed' && (isTest(f.filename) || /(^|\/)test_[^/]+$/.test(f.filename)) && !added.has(base(f.filename))).map((f) => f.filename);
}
export const moduleLabel = (m: string) => (m === '.' && !plainRoots.has(m) ? ': (root)' : moduleName(m));

// Whether a set of changed files (a module's) changes code but none of its tests: code changed and added to (not
// build scripts or debug-only sources), and no test file among them.
export function codeWithoutTests(files: Changed[]): boolean {
  const test = (p: string) => isTest(p) || /(^|\/)test_[^/]+$/.test(p);
  if (files.some((f) => test(f.filename))) return false;
  return files.some((f) => CODE.test(f.filename) && !/\.kts$/.test(f.filename) && !f.filename.includes('/src/debug/') && f.status !== 'removed' && f.additions > 0 && addsLogic(f.patch));
}
