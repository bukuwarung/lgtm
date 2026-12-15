import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { defineConfig } from 'vite';

// The version (package.json; keep desktop/src-tauri/tauri.conf.json in step) shows in Settings.
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
// Any build but scripts/release.sh's (LGTM_RELEASE=1) is a dev build: the top bar says so, with its commit.
const dev = process.env.LGTM_RELEASE !== '1';
let commit = '';
try {
  commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
} catch {
  // not a git checkout
}

// Every highlight.js language, loadable on its own (src/highlight.ts loads one when a PR's files need it): each name and
// alias (the file extensions) to its language, and a loader per language, so each becomes a chunk of its own.
const require = createRequire(import.meta.url);
function hljsLanguages() {
  const hljs = require('highlight.js/lib/core');
  const names = readdirSync(new URL('./node_modules/highlight.js/lib/languages', import.meta.url))
    .filter((f) => f.endsWith('.js') && !f.endsWith('.js.js'))
    .map((f) => f.slice(0, -3));
  const alias: Record<string, string> = {};
  for (const n of names) for (const a of [n, ...(require(`highlight.js/lib/languages/${n}`)(hljs).aliases ?? [])]) alias[a.toLowerCase()] ??= n;
  const loaders = names.map((n) => `${JSON.stringify(n)}: () => import('highlight.js/lib/languages/${n}')`).join(',\n');
  return `export const alias = ${JSON.stringify(alias)};\nexport const load = {${loaders}};`;
}

// Settings' switches for ⌘K: [key, label, section], read from settings.tsx (labels keep `${T.PR}` for the page to fill in).
function settingsIndex() {
  let sec = '';
  const out: string[][] = [];
  for (const l of readFileSync(new URL('./src/settings.tsx', import.meta.url), 'utf8').split('\n')) {
    sec = l.match(/^ {8}<h3>(.+)<\/h3>/)?.[1].replace('{T.PR}', '${T.PR}') ?? (/^(export )?function /.test(l) ? '' : sec);
    const f = l.match(/<Flag k="(\w+)"[^>]*? label=(?:"([^"]+)"|\{`([^`]+)`\})/);
    const label = f && (f[2] ?? f[3]);
    if (label && !/\$\{(?!T\.)/.test(label)) out.push([f[1], label, sec]);
  }
  return `export default ${JSON.stringify(out)};`;
}

export default defineConfig({
  plugins: [
    // The licenses of everything lgtm includes (scripts/notices.mjs), shipped with the UI: the app and the CLI both carry it.
    {
      name: 'third-party-notices',
      generateBundle() {
        const file = new URL('../THIRD-PARTY-NOTICES.md', import.meta.url);
        this.emitFile({ type: 'asset', fileName: 'THIRD-PARTY-NOTICES.md', source: readFileSync(file) });
      },
    },
    {
      name: 'hljs-languages',
      resolveId: (id) => (id === 'virtual:hljs-languages' ? '\0hljs-languages' : undefined),
      load: (id) => (id === '\0hljs-languages' ? hljsLanguages() : undefined),
    },
    {
      name: 'settings-index',
      resolveId: (id) => (id === 'virtual:settings-index' ? '\0settings-index' : undefined),
      load: (id) => (id === '\0settings-index' ? settingsIndex() : undefined),
    },
  ],
  // light-dark() kept as written (the minifier otherwise rewrites it for older browsers, into variables an inline
  // color-scheme can't switch: Settings' theme cards).
  build: { cssTarget: ['safari17.5', 'chrome123', 'firefox120'] },
  define: { __APP_VERSION__: JSON.stringify(version), __DEV_BUILD__: JSON.stringify(dev), __COMMIT__: JSON.stringify(commit) },
});
