export type Line = { kind: '+' | '-' | ' '; text: string; old?: number; new?: number };
export type Hunk = { header: string; newStart: number; lines: Line[] };
export type Removed = { at: number; oldStart: number; lines: string[] };
export type Anchor = { startLine?: number; line: number };

export function parsePatch(patch: string): Hunk[] {
  const hunks: Hunk[] = [];
  let h: Hunk | undefined;
  let o = 0, n = 0;
  for (const raw of patch.split('\n')) {
    const m = raw.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (m) {
      o = +m[1];
      n = +m[2];
      hunks.push((h = { header: raw, newStart: n, lines: [] }));
    } else if (h && raw !== '' && !raw.startsWith('\\')) {
      const text = raw.slice(1);
      if (raw[0] === '+') h.lines.push({ kind: '+', text, new: n++ });
      else if (raw[0] === '-') h.lines.push({ kind: '-', text, old: o++ });
      else h.lines.push({ kind: ' ', text, old: o++, new: n++ });
    }
  }
  return hunks;
}

export const addedLines = (hunks: Hunk[]) =>
  new Set(hunks.flatMap((h) => h.lines.flatMap((l) => (l.kind === '+' ? [l.new!] : []))));

// Clamp a head-side line range to the hunk it overlaps most:
// GitHub only accepts comments on diff lines, and a range may not span hunks.
export function anchor(hunks: Hunk[], start: number, end: number): Anchor | null {
  let best: [number, number] | null = null;
  for (const h of hunks) {
    const nums = h.lines.flatMap((l) => l.new ?? []);
    if (!nums.length) continue;
    const a = Math.max(start, nums[0]), b = Math.min(end, nums[nums.length - 1]);
    if (a <= b && (!best || b - a > best[1] - best[0])) best = [a, b];
  }
  if (!best) return null;
  return best[0] === best[1] ? { line: best[1] } : { startLine: best[0], line: best[1] };
}

// Runs of removed lines, each positioned just before head line `at`.
export function removedRuns(hunks: Hunk[]): Removed[] {
  const out: Removed[] = [];
  for (const h of hunks) {
    let run: Removed | undefined;
    let next = h.newStart;
    for (const l of h.lines) {
      if (l.kind === '-') (run ??= { at: 0, oldStart: l.old!, lines: [] }).lines.push(l.text);
      else if (run) {
        run.at = l.new!;
        out.push(run);
        run = undefined;
      }
      if (l.new) next = l.new + 1;
    }
    if (run) out.push({ ...run, at: next });
  }
  return out;
}

// Unchanged stretches of the new file around the hunks, for "show more lines". A gap sits before hunk `before`
// (hunks.length = after the last hunk, running to the end of the file: `to` null). Old line = new line + offset.
// In a hunk with no new lines (pure deletion) the header's new start is the line *before* the hunk.
export type Gap = { before: number; from: number; to: number | null; offset: number };

export function gaps(hunks: Hunk[]): Gap[] {
  const out: Gap[] = [];
  let next = 1;
  let offset = 0;
  hunks.forEach((h, i) => {
    const news = h.lines.flatMap((l) => l.new ?? []);
    const first = news.length ? news[0] : h.newStart + 1;
    if (first - 1 >= next) out.push({ before: i, from: next, to: first - 1, offset });
    next = (news.length ? news[news.length - 1] : h.newStart) + 1;
    offset += h.lines.filter((l) => l.old != null).length - news.length;
  });
  out.push({ before: hunks.length, from: next, to: null, offset });
  return out;
}

const squash = (s: string) => s.replace(/\s+/g, '');

// "Ignore whitespace": inside each run of removed+added lines, lines equal but for whitespace become one unchanged
// line (an LCS over the whitespace-free text, so a re-indented block inside a new `if` still lines up). Blank lines
// added or removed on their own count as whitespace too and show unchanged (an added one with its new number, a removed
// one its old); among added or removed code (a new file) they stay changed.
// Line numbers are kept, so comments still anchor.
export function ignoreWhitespace(hunks: Hunk[]): Hunk[] {
  return hunks.map((h) => {
    const out: Line[] = [];
    let dels: Line[] = [], adds: Line[] = [];
    const flush = () => {
      const a = dels.map((l) => squash(l.text)), b = adds.map((l) => squash(l.text));
      // ponytail: O(n·m) table per change block; fine for diffs, swap in Myers if huge blocks show up.
      const L = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
      for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
      let i = 0, j = 0;
      const pendD: Line[] = [], pendA: Line[] = [];
      // Blank lines count as whitespace only when they're all that changed there: inside new code they stay added.
      const emit = () => {
        const blank = [...pendD, ...pendA].every((l) => squash(l.text) === '');
        out.push(
          ...pendD.splice(0).map((l): Line => (blank ? { kind: ' ', text: l.text, old: l.old } : l)),
          ...pendA.splice(0).map((l): Line => (blank ? { kind: ' ', text: l.text, new: l.new } : l)),
        );
      };
      while (i < a.length || j < b.length) {
        if (i < a.length && j < b.length && a[i] === b[j]) {
          emit();
          out.push({ kind: ' ', text: adds[j].text, old: dels[i].old, new: adds[j].new });
          i++, j++;
        } else if (j >= b.length || (i < a.length && L[i + 1][j] >= L[i][j + 1])) pendD.push(dels[i++]);
        else pendA.push(adds[j++]);
      }
      emit();
      dels = [];
      adds = [];
    };
    for (const l of h.lines) {
      if (l.kind === '-') {
        if (adds.length) flush();
        dels.push(l);
      } else if (l.kind === '+') adds.push(l);
      else {
        flush();
        out.push(l);
      }
    }
    flush();
    return { ...h, lines: out };
  });
}

// With whitespace ignored, a hunk's re-indented lines read as unchanged: keep `keep` of them around each real change
// (or a line someone commented on), as git cuts its hunks, and split the hunk there; the lines between become a gap
// like any other ("Show N unchanged lines").
export function trimContext(hunks: Hunk[], keep = 3, noted: Set<number> = new Set()): Hunk[] {
  const idle = (l: Line) => l.kind === ' ' && !(l.new != null && noted.has(l.new)) && /^\s*(?:[})\]]+[;,]?|\*\/)?\s*$/.test(l.text);
  return hunks.flatMap((h) => {
    const key = h.lines.map((l) => l.kind !== ' ' || (l.new != null && noted.has(l.new)));
    const kept = h.lines.map((_, i) => key.slice(Math.max(0, i - keep), i + keep + 1).some(Boolean));
    const out: Hunk[] = [];
    let run: Line[] = [];
    const close = () => {
      // Unchanged lines at a hunk's edges that say nothing (blank, a lone } or ) or */) stay folded.
      while (run.length && idle(run[0])) run.shift();
      while (run.length && idle(run.at(-1)!)) run.pop();
      if (!run.length) return;
      const olds = run.filter((l) => l.old != null), news = run.filter((l) => l.new != null);
      const newStart = news[0]?.new ?? h.newStart;
      out.push({ header: `@@ -${olds[0]?.old ?? 0},${olds.length} +${newStart},${news.length} @@${h.header.replace(/^@@[^@]*@@/, '')}`, newStart, lines: run });
      run = [];
    };
    h.lines.forEach((l, i) => (kept[i] ? run.push(l) : close()));
    close();
    return out.length === 1 && out[0].lines.length === h.lines.length ? [h] : out;
  });
}

// The indentation every non-blank line shares, in characters (a tab counts as one): what a diff can leave out.
export function commonIndent(texts: string[]): number {
  const widths = texts.filter((t) => t.trim()).map((t) => t.match(/^[ \t]*/)![0].length);
  return widths.length ? Math.min(...widths) : 0;
}
// A line's highlighted HTML without its first `n` characters of leading whitespace, its tags kept in place.
export function dedentHtml(html: string, n: number): string {
  let out = '', i = 0;
  while (i < html.length && n > 0) {
    if (html[i] === '<') {
      const j = html.indexOf('>', i) + 1 || html.length;
      out += html.slice(i, j);
      i = j;
    } else if (html[i] === ' ' || html[i] === '\t') i++, n--;
    else break;
  }
  return out + html.slice(i);
}

// Word-level change inside a modified line: the removed line's [start, end) and the added line's, after the common
// prefix and suffix. Null when the lines share too little for a highlight to help.
// ponytail: one changed span per line (prefix/suffix), not a token LCS; two edits far apart highlight everything between.
export function wordChange(a: string, b: string): { del: [number, number]; add: [number, number] } | null {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  if ((p + s) / Math.max(a.length, b.length) < 0.3 || (p + s === a.length && p + s === b.length)) return null;
  return { del: [p, a.length - s], add: [p, b.length - s] };
}

// Removed lines paired with the added lines that replace them (i-th with i-th in each change run), as indexes into
// hunk.lines.
export function changePairs(h: Hunk): [number, number][] {
  const out: [number, number][] = [];
  let dels: number[] = [], adds: number[] = [];
  const flush = () => {
    for (let k = 0; k < Math.min(dels.length, adds.length); k++) out.push([dels[k], adds[k]]);
    dels = [];
    adds = [];
  };
  h.lines.forEach((l, i) => {
    if (l.kind === '-') {
      if (adds.length) flush();
      dels.push(i);
    } else if (l.kind === '+') adds.push(i);
    else flush();
  });
  flush();
  return out;
}

// Code moved without changes: runs of 3+ removed lines whose text (whitespace aside) is added elsewhere in the PR, and
// those added runs. Only lines unique on both sides count (patience-diff style), so boilerplate repeated across files
// (`plugins {`, `dependencies {`) doesn't pass for a move; such lines, and short ones (braces, blanks), ride along
// inside a run without counting. For each file: line number → where the first line of its run went (or came from),
// set on the run's first line only; '' for the rest.
export type Moved = { old: Map<number, string>; new: Map<number, string> };
export function movedLines(files: { filename: string; hunks: Hunk[] }[]): Map<string, Moved> {
  const key = (t: string) => t.trim().replace(/\s+/g, ' ');
  const where = { '-': new Map<string, string>(), '+': new Map<string, string>() };
  const count = { '-': new Map<string, number>(), '+': new Map<string, number>() };
  for (const f of files)
    for (const h of f.hunks)
      for (const l of h.lines) {
        if (l.kind === ' ' || key(l.text).length < 6) continue;
        const k = key(l.text);
        count[l.kind].set(k, (count[l.kind].get(k) ?? 0) + 1);
        if (!where[l.kind].has(k)) where[l.kind].set(k, `${f.filename}:${l.kind === '-' ? l.old : l.new}`);
      }
  const unique = (k: string) => count['-'].get(k) === 1 && count['+'].get(k) === 1;
  const out = new Map<string, Moved>();
  for (const f of files) {
    const m: Moved = { old: new Map(), new: new Map() };
    for (const h of f.hunks) {
      for (const kind of ['-', '+'] as const) {
        const other = where[kind === '-' ? '+' : '-'];
        let run: Line[] = [];
        const end = () => {
          while (run.length && !unique(key(run.at(-1)!.text))) run.pop();
          if (run.filter((l) => unique(key(l.text))).length >= 3) {
            const side = kind === '-' ? m.old : m.new;
            run.forEach((l, i) => side.set(kind === '-' ? l.old! : l.new!, i ? '' : other.get(key(l.text))!));
          }
          run = [];
        };
        for (const l of h.lines) {
          if (l.kind !== kind) {
            if (l.kind === ' ') end();
            continue; // the other side's lines interleave; they don't break this side's run
          }
          const k = key(l.text);
          if (unique(k)) run.push(l);
          else if (k.length < 6 || other.has(k)) run.length && run.push(l); // rides along
          else end();
        }
        end();
      }
    }
    if (m.old.size || m.new.size) out.set(f.filename, m);
  }
  return out;
}

// Import blocks fold to one row (Kotlin/Java, TypeScript/JavaScript): mostly fallout of the code changes (lint
// catches unused ones), but a new package can be a new dependency or a layering slip, so the row names the packages
// this file didn't import before. A fold covers a run of package/import/blank lines with at least one changed import
// (or package line); `end` is inclusive.
// ponytail: "didn't import before" only sees imports inside the hunks; an old import outside them can look new.
export type ImportFold = { hunk: number; start: number; end: number; added: number; removed: number; newPackages: string[]; packageMoved: boolean };
type Syntax = {
  starts: RegExp; // a line that begins an import
  ends: RegExp; // the line that names the module (counted as one import)
  pkg: RegExp | null; // a package declaration that folds along
  packageOf: (text: string) => string | null; // what the import brings in, for "new: …" (null: the project's own)
};
const JVM_IMPORT = /^\s*import\s+(?:static\s+)?([\w.]+)(\.\*)?/;
const TS_SPEC = /(?:\bfrom\s+|^\s*import\s+)['"]([^'"]+)['"]/;
const SYNTAX: Record<'jvm' | 'ts', Syntax> = {
  jvm: {
    starts: JVM_IMPORT,
    ends: JVM_IMPORT,
    pkg: /^\s*package\s+[\w.]+/,
    packageOf: (text) => {
      const m = text.match(JVM_IMPORT);
      if (!m) return null;
      const segs = m[1].split('.');
      if (m[2]) return segs.join('.'); // import a.b.* → a.b
      const cls = segs.findIndex((s) => /^[A-Z]/.test(s));
      return segs.slice(0, cls < 0 ? -1 : cls).join('.'); // a.b.Foo → a.b; a.b.someFunction → a.b
    },
  },
  ts: {
    starts: /^\s*import\b/,
    ends: TS_SPEC,
    pkg: null,
    packageOf: (text) => {
      const spec = text.match(TS_SPEC)?.[1];
      // Relative paths, path aliases (@/…, ~/…) and Node built-ins are the project or the platform, not dependencies.
      if (!spec || /^(\.|\/|@\/|~|node:)/.test(spec)) return null;
      return spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/'); // @scope/pkg/sub → @scope/pkg
    },
  },
};
export const importSyntax = (path: string) => (/\.(kt|kts|java)$/.test(path) ? 'jvm' : /\.[cm]?[jt]sx?$/.test(path) ? 'ts' : null);
// The project's own package root from a source path (…/java/com/acme/… → com.acme): new imports from inside it are
// everyday wiring, so only packages outside it are called out as new.
export const ownRoot = (path: string) => path.match(/\/(?:java|kotlin)\/(\w+)\/(\w+)\//)?.slice(1).join('.') ?? null;

// A file whose every change is in its imports (a wildcard spelled out, imports sorted or added), blank lines aside:
// with imports folded there's nothing left in it to read.
export function importsOnly(path: string, hunks: Hunk[]): boolean {
  const syntax = importSyntax(path);
  if (!syntax) return false;
  const folds = importFolds(hunks, syntax);
  let changed = false;
  for (const [hi, h] of hunks.entries())
    for (const [i, l] of h.lines.entries()) {
      if (l.kind === ' ') continue;
      changed = true;
      if (l.text.trim() && !folds.some((f) => f.hunk === hi && i >= f.start && i <= f.end)) return false;
    }
  return changed;
}

export function importFolds(hunks: Hunk[], lang: 'jvm' | 'ts' = 'jvm'): ImportFold[] {
  const { starts, ends, pkg, packageOf } = SYNTAX[lang];
  const known = new Set(hunks.flatMap((h) => h.lines.filter((l) => l.kind !== '+').map((l) => packageOf(l.text)).filter((p) => p != null)));
  const out: ImportFold[] = [];
  hunks.forEach((h, hi) => {
    let start = -1;
    let open = false; // inside a multi-line `import {` … `} from '…'`
    // The fold also takes the package line and the blank lines around the imports, so the file starts at its code.
    const close = (end: number) => {
      const run = h.lines.slice(start, end + 1);
      const changed = run.filter((l) => l.kind !== ' ' && ends.test(l.text));
      const packageChanged = !!pkg && run.some((l) => l.kind !== ' ' && pkg.test(l.text));
      if (changed.length || packageChanged) {
        const added = changed.filter((l) => l.kind === '+');
        const fresh = [...new Set(added.map((l) => packageOf(l.text)).filter((p): p is string => !!p && !known.has(p)))];
        const packageMoved = !!pkg && run.some((l) => l.kind === '-' && pkg.test(l.text)); // not just a new file's package
        out.push({ hunk: hi, start, end, added: added.length, removed: changed.length - added.length, newPackages: fresh, packageMoved });
      }
      start = -1;
    };
    h.lines.forEach((l, i) => {
      let fits: boolean;
      if (open) {
        fits = true;
        if (ends.test(l.text) || l.text.includes('}')) open = false;
      } else if (starts.test(l.text)) {
        fits = true;
        open = !ends.test(l.text) && /\{[^}]*$/.test(l.text);
      } else fits = !!pkg?.test(l.text) || (start >= 0 && !l.text.trim());
      if (fits && start < 0) start = i;
      else if (!fits && start >= 0) close(i - 1);
    });
    if (start >= 0) close(h.lines.length - 1);
  });
  return out;
}

// Wraps characters [start, end) of a line's HTML (syntax-highlighted, or escaped text) in <mark class=cls>, counting
// text only (an entity is one character). The mark closes and reopens around tags, so the HTML stays well nested.
// A range split by the highlighter's tags becomes several marks: they're tagged wd-s (first), wd-m and wd-e (last) so
// a boxed style can draw them as one box (style.css).
export function markText(html: string, start: number, end: number, cls: string): string {
  if (start >= end) return html;
  const open = `<mark class="${cls}">`;
  const opens: number[] = []; // where each piece's open tag sits in `out`
  let out = '';
  let pos = 0;
  let inMark = false;
  const begin = () => (opens.push(out.length), (out += open));
  for (let i = 0; i < html.length; ) {
    if (html[i] === '<') {
      const j = html.indexOf('>', i) + 1 || html.length;
      if (inMark) {
        out += `</mark>${html.slice(i, j)}`;
        begin();
      } else out += html.slice(i, j);
      i = j;
      continue;
    }
    if (pos === start) begin(), (inMark = true);
    if (pos === end && inMark) (out += '</mark>'), (inMark = false);
    const ch = html[i] === '&' ? (html.slice(i).match(/^&(#\d+|#x[\da-f]+|\w+);/i)?.[0] ?? '&') : html[i];
    out += ch;
    i += ch.length;
    pos++;
  }
  if (inMark) out += '</mark>';
  if (opens.length < 2) return out;
  // Tag the pieces, last first so earlier positions hold.
  const at = open.length - 2; // just inside the class attribute's closing quote
  for (let k = opens.length - 1; k >= 0; k--) {
    const tag = k === 0 ? ' wd-s' : k === opens.length - 1 ? ' wd-e' : ' wd-m';
    out = out.slice(0, opens[k] + at) + tag + out.slice(opens[k] + at);
  }
  return out;
}

// What became of lines [start, end] of a file, given the patch from that version to now: null when no line in the
// range changed, else the patch lines touching it (removed, added, and kept ones between them).
export function rangeChange(patch: string, start: number, end: number): Line[] | null {
  for (const h of parsePatch(patch)) {
    let lastOld = 0;
    const touched: number[] = [];
    h.lines.forEach((l, i) => {
      if (l.old != null) lastOld = l.old;
      const inside = l.kind === '-' ? l.old! >= start && l.old! <= end : l.kind === '+' ? lastOld >= start && lastOld < end : false;
      if (inside) touched.push(i);
    });
    if (touched.length) return h.lines.slice(touched[0], touched.at(-1)! + 1);
  }
  return null;
}


// Side by side: a block of removed lines against the added ones, as rows [removed, added] (null: that side blank).
// Each line of the shorter side goes beside its most similar line of the longer one, in order (so the rows stay as
// many as the longer side has); a pair too unlike to be the same line still shares a row, as most review tools do.
export function alignChanges(dels: string[], adds: string[]): [number | null, number | null][] {
  const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9_]+|[^\sa-z0-9_]/g) ?? []);
  const sim = (a: Set<string>, b: Set<string>) => {
    if (!a.size && !b.size) return 1;
    let n = 0;
    for (const w of a) if (b.has(w)) n++;
    return (2 * n) / (a.size + b.size);
  };
  const swap = dels.length > adds.length;
  const short = (swap ? adds : dels).map(words), long = (swap ? dels : adds).map(words);
  const S = short.length, L = long.length;
  if (!S || S * L > 40_000) return Array.from({ length: Math.max(dels.length, adds.length) }, (_, k) => [k < dels.length ? k : null, k < adds.length ? k : null]);
  // best[i][j]: the most similarity placing short[i..] into long[j..], each short line on its own long line, in order.
  const best = Array.from({ length: S + 1 }, () => new Float64Array(L + 1));
  for (let i = S - 1; i >= 0; i--)
    for (let j = L - (S - i); j >= 0; j--) best[i][j] = Math.max(sim(short[i], long[j]) + best[i + 1][j + 1], j + 1 <= L - (S - i) ? best[i][j + 1] : -1);
  const at: number[] = [];
  for (let i = 0, j = 0; i < S; j++) if (j === L - (S - i) || sim(short[i], long[j]) + best[i + 1][j + 1] >= best[i][j + 1]) at[i++] = j;
  const of = new Map(at.map((j, i) => [j, i]));
  return long.map((_, j) => (swap ? [j, of.get(j) ?? null] : [of.get(j) ?? null, j]) as [number | null, number | null]);
}

// Where a comment on head lines start..end of `old` sits in `now`, for drafts written before new commits: the
// same lines, with a line around them, found exactly once (where they were, or shifted), and still lines of the
// diff (GitHub only takes comments there). null: they changed, went, or could be in more than one place.
export function relocate(old: string[], now: string[], hunks: Hunk[], start: number, end: number): Anchor | null {
  const from = Math.max(0, start - 2), to = Math.min(old.length, end + 1);
  const block = old.slice(from, to);
  const at = (i: number) => block.every((l, k) => now[i + k] === l);
  let found = at(from) ? [from] : [];
  if (!found.length) for (let i = 0; i + block.length <= now.length && found.length < 2; i++) if (at(i)) found.push(i);
  if (found.length !== 1) return null;
  const d = found[0] - from;
  const want: Anchor = start === end ? { line: end + d } : { startLine: start + d, line: end + d };
  const got = anchor(hunks, start + d, end + d);
  return got && got.line === want.line && got.startLine === want.startLine ? want : null;
}

// Of a file's changed lines, how many lgtm doesn't show while the file is: whitespace-only changes (with whitespace
// ignored) and changes inside folded import blocks.
export function hiddenChanges(path: string, patch: string, ws: boolean, imports: boolean): { ws: number; imports: number } {
  const changed = (hs: Hunk[]) => hs.reduce((n, h) => n + h.lines.filter((l) => l.kind !== ' ').length, 0);
  const all = parsePatch(patch);
  const hunks = ws ? ignoreWhitespace(all) : all;
  const syntax = imports ? importSyntax(path) : null;
  const folded = syntax ? importFolds(hunks, syntax).reduce((n, f) => n + hunks[f.hunk].lines.slice(f.start, f.end + 1).filter((l) => l.kind !== ' ').length, 0) : 0;
  return { ws: changed(all) - changed(hunks), imports: folded };
}

// A file's moved runs (movedLines) as blocks to fold: per hunk, a side's moved lines from the one naming where they
// went to the last before a line that isn't moved (the other side's lines in between stay out of it). `to` is ''
// for a piece split off its run (whitespace ignored can turn a line in it unchanged).
export type MoveRun = { hunk: number; start: number; end: number; kind: '-' | '+'; to: string; count: number };
export function moveRuns(hunks: Hunk[], m: Moved | undefined): MoveRun[] {
  if (!m) return [];
  const out: MoveRun[] = [];
  hunks.forEach((h, hi) => {
    const open: Partial<Record<'-' | '+', MoveRun>> = {};
    h.lines.forEach((l, li) => {
      if (l.kind === ' ') return void (open['-'] = open['+'] = undefined);
      const to = l.kind === '-' ? m.old.get(l.old!) : m.new.get(l.new!);
      const run = open[l.kind];
      if (to === undefined) open[l.kind] = undefined;
      else if (to || !run) out.push((open[l.kind] = { hunk: hi, start: li, end: li, kind: l.kind, to, count: 1 }));
      else (run.end = li), run.count++;
    });
  });
  return out;
}

// An added (or removed) file's whole text, from its diff, which already holds every line: no need to ask for the file.
// Null for any other file, or one whose diff GitHub left out (too big).
export function wholeFromPatch(f: { status: string; patch?: string | null }): string | null {
  const side = f.status === 'added' ? '+' : f.status === 'removed' ? '-' : null;
  if (!side || !f.patch) return null;
  return f.patch.split('\n').filter((l) => l[0] === side).map((l) => l.slice(1)).join('\n');
}

// A patch file (git diff, git format-patch, diff -u): what comes before its first file (a commit's message), then each
// file's part, with its path, what happened to it, and its hunks.
export type PatchFile = { path: string; status: 'added' | 'removed' | 'modified' | 'renamed'; hunks: Hunk[]; additions: number; deletions: number };
export function splitPatch(text: string): { lead: string; files: PatchFile[] } {
  const lines = text.replace(/\n-- \n[\w.-]+\s*$/, '\n').split('\n'); // format-patch's "-- " signature isn't a removed line
  const starts = lines.flatMap((l, i) => (l.startsWith('diff --git ') || (l.startsWith('--- ') && lines[i + 1]?.startsWith('+++ ') && !lines[i - 1]?.startsWith('index ') && !lines[i - 1]?.startsWith('rename to ') && !/^(new|deleted) file mode/.test(lines[i - 1] ?? '') && !lines[i - 2]?.startsWith('diff --git ')) ? [i] : []));
  const files = starts.map((s, k) => {
    const part = lines.slice(s, starts[k + 1] ?? lines.length);
    const from = part.find((l) => l.startsWith('--- '))?.slice(4).replace(/^a\//, '').replace(/\t.*$/, '');
    const to = part.find((l) => l.startsWith('+++ '))?.slice(4).replace(/^b\//, '').replace(/\t.*$/, '');
    const git = part[0].match(/^diff --git a\/(.+) b\/(.+)$/);
    const hunks = parsePatch(part.join('\n'));
    const status: PatchFile['status'] = from === '/dev/null' ? 'added' : to === '/dev/null' ? 'removed' : part.some((l) => l.startsWith('rename from ')) ? 'renamed' : 'modified';
    const path = (to && to !== '/dev/null' ? to : from && from !== '/dev/null' ? from : git?.[2]) ?? '';
    const n = (k: Line['kind']) => hunks.reduce((a, h) => a + h.lines.filter((l) => l.kind === k).length, 0);
    return { path, status, hunks, additions: n('+'), deletions: n('-') };
  });
  return { lead: lines.slice(0, starts[0] ?? lines.length).join('\n').trim(), files };
}

// A file's PR diff now, cut to the changes it didn't have at an earlier push (a re-review after a rebase: what the
// author changed, not what came in from the base branch). Each run of changed lines found the same in the earlier
// diff is left out; the rest keep `keep` lines around them, on the head's line numbers. '' when nothing's new.
export function interdiff(before: string | undefined, now: string, keep = 3): string {
  const key = (ls: Line[]) => ls.map((l) => l.kind + l.text).join('\n');
  const runs = (h: Hunk) => {
    const out: [number, number][] = [];
    for (let i = 0; i < h.lines.length; i++) {
      if (h.lines[i].kind === ' ') continue;
      let j = i;
      while (j < h.lines.length && h.lines[j].kind !== ' ') j++;
      out.push([i, j]), (i = j);
    }
    return out;
  };
  const seen = new Map<string, number>();
  for (const h of parsePatch(before ?? '')) for (const [i, j] of runs(h)) seen.set(key(h.lines.slice(i, j)), (seen.get(key(h.lines.slice(i, j))) ?? 0) + 1);
  let hunks = parsePatch(now);
  // A file the PR adds, then and now: one run of added lines each time, so the two versions diffed line by line.
  const added = (hs: Hunk[]) => (hs.length === 1 && hs[0].lines.every((l) => l.kind === '+') ? hs[0].lines.map((l) => l.text) : null);
  const a = before ? added(parsePatch(before)) : null, b = added(hunks);
  const lines = a && b && lineDiff(a, b);
  if (lines) (hunks = [{ header: `@@ -1,${a!.length} +1,${b!.length} @@`, newStart: 1, lines }]), seen.clear();
  const out: string[] = [];
  for (const h of hunks) {
    const kept = new Set<number>();
    for (const [i, j] of runs(h)) {
      const k = key(h.lines.slice(i, j)), n = seen.get(k) ?? 0;
      if (n) seen.set(k, n - 1);
      else for (let x = Math.max(0, i - keep); x < Math.min(h.lines.length, j + keep); x++) kept.add(x);
    }
    // Where each line sits: the old and new line numbers the next old or new line would have.
    let o = +(h.header.match(/^@@ -(\d+)/)?.[1] ?? 1), n = h.newStart;
    const at = h.lines.map((l) => {
      const here = [o, n];
      if (l.kind !== '+') o++;
      if (l.kind !== '-') n++;
      return here;
    });
    const idx = [...kept].sort((a, b) => a - b);
    for (let s = 0; s < idx.length; ) {
      let e = s;
      while (e + 1 < idx.length && idx[e + 1] === idx[e] + 1) e++;
      const ls = h.lines.slice(idx[s], idx[e] + 1);
      const oc = ls.filter((l) => l.kind !== '+').length, nc = ls.filter((l) => l.kind !== '-').length;
      const [o0, n0] = at[idx[s]];
      out.push(`@@ -${oc ? o0 : Math.max(0, o0 - 1)},${oc} +${nc ? n0 : Math.max(0, n0 - 1)},${nc} @@`, ...ls.map((l) => l.kind + l.text));
      s = e + 1;
    }
  }
  return out.join('\n');
}

// Lines a → b as a diff (the longest common run of lines kept), removals before additions; null when too big to work out
// here. ponytail: quadratic LCS, capped; Myers if bigger files need it.
export function lineDiff(a: string[], b: string[]): Line[] | null {
  const n = a.length, m = b.length;
  if (n * m > 4_000_000) return null;
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out: Line[] = [];
  for (let i = 0, j = 0; i < n || j < m; ) {
    if (i < n && j < m && a[i] === b[j]) out.push({ kind: ' ', text: a[i++], old: i, new: ++j });
    else if (i < n && (j === m || L[i + 1][j] >= L[i][j + 1])) out.push({ kind: '-', text: a[i++], old: i });
    else out.push({ kind: '+', text: b[j++], new: j });
  }
  // Kept lines that say nothing (blank, a lone brace) between changes are a rewrite's coincidences, not context: a file
  // rewritten since would otherwise show its blank lines as unchanged. They join the changes, removals before additions.
  const said = (l: Line) => l.kind !== ' ' || /\w/.test(l.text);
  for (let i = 0; i < out.length; ) {
    if (out[i].kind === ' ') { i++; continue; }
    let j = i;
    for (;;) {
      while (j < out.length && out[j].kind !== ' ') j++;
      let k = j;
      while (k < out.length && !said(out[k])) k++;
      if (k === j || k === out.length || out[k].kind === ' ') break;
      j = k;
    }
    const block = out.slice(i, j).flatMap((l) => (l.kind === ' ' ? [{ kind: '-', text: l.text, old: l.old }, { kind: '+', text: l.text, new: l.new }] as Line[] : [l]));
    out.splice(i, j - i, ...block.filter((l) => l.kind === '-'), ...block.filter((l) => l.kind === '+'));
    i += block.length;
  }
  return out;
}
