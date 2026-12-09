// Rich diffs for files other than Markdown, as GitHub renders them (docs: "Working with non-code files"): CSV and TSV
// as a table, Jupyter notebooks as their cells and outputs, Mermaid files as their diagram, other markup (AsciiDoc,
// reStructuredText, Org…) as GitHub renders it. Loaded only for a PR with such a file (review.tsx RichView). Each comes as Chunks for review.tsx RichView, every block
// marked with the head lines it's made of (data-src), so line comments work on a row, a cell, a code line or an output.
import { md, renderChunks, type Chunk, type RichKind } from './markdown.ts';
import { highlightCode, splitLines } from './highlight.ts';

// unit: what the view's folded runs are of ("Show 12 unchanged rows"); removed: deleted lines as the view draws them.
export type RichDoc = { chunks: Chunk[]; unit: string; removed?: (lines: string[]) => string };

const esc = md.utils.escapeHtml;
const anyIn = (s: Set<number>, a: number, b: number) => {
  for (let i = a; i <= b; i++) if (s.has(i)) return true;
  return false;
};
const marks = (added: Set<number>, inDiff: Set<number> | undefined, a: number, b: number) =>
  (anyIn(added, a, b) ? ' data-chg=""' : '') + (inDiff && !anyIn(inDiff, a, b) ? ' data-nd=""' : '');

// html: GitHub's rendering of a markup file (github.ts getRendered), for kind 'markup'.
export function richDoc(kind: RichKind, src: string, added: Set<number>, inDiff?: Set<number>, lang?: string, html?: string): RichDoc {
  if (kind === 'markup' && html != null) return markupDoc(src, html, added, inDiff);
  if (kind === 'csv' || kind === 'tsv') return csvDoc(src, kind === 'csv' ? ',' : '\t', added, inDiff);
  if (kind === 'ipynb') {
    try {
      return notebookDoc(src, added, inDiff);
    } catch {} // not JSON a notebook can be read from: its source, as it is
    return { chunks: [{ start: 1, end: src.split('\n').length, inDiff: true, html: `<pre data-src="1-${src.split('\n').length}">${esc(src)}</pre>` }], unit: 'sections' };
  }
  if (kind === 'mermaid') {
    // As a Mermaid block in Markdown draws: the diagram, its source under it line by line (comments open it).
    const lines = src.replace(/\n$/, '').split('\n'), n = lines.length;
    const body = lines.map((l, k) => `<span class="cl" data-src="${k + 1}-${k + 1}"${marks(added, inDiff, k + 1, k + 1)}>${esc(l) || ' '}</span>`).join('');
    const html = `<div class="mermaid-block" data-src="1-${n}"${marks(added, inDiff, 1, n)}><div class="mermaid-svg" data-code="${esc(src)}"></div><details class="mermaid-source"><summary>Mermaid source</summary><pre><code>${body}</code></pre></details></div>`;
    return { chunks: [{ start: 1, end: n, inDiff: true, html }], unit: 'sections' };
  }
  return { chunks: renderChunks(src, added, inDiff, lang), unit: 'sections' };
}

// CSV records (RFC 4180: quoted fields may hold the separator, "" and line breaks) with the lines each spans.
export function csvRecords(src: string, sep: string): { start: number; end: number; cells: string[] }[] {
  const out: { start: number; end: number; cells: string[] }[] = [];
  let cells: string[] = [], cell = '', quoted = false, line = 1, start = 1;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') quoted = false;
      else (c === '\n' && line++), (cell += c);
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) cells.push(cell), (cell = '');
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      cells.push(cell), out.push({ start, end: line, cells });
      (cells = []), (cell = ''), (start = ++line);
    } else cell += c;
  }
  if (cell || cells.length) cells.push(cell), out.push({ start, end: line, cells });
  return out;
}

// Why a CSV or TSV can't be a table, GitHub's reasons: no separator on its first line, or a row with more or fewer
// cells than the header (even an empty one counts).
export function csvProblem(recs: { start: number; cells: string[] }[], sep: string): string | null {
  const what = sep === ',' ? 'commas' : 'tabs';
  if (!recs.length) return null;
  if (recs[0].cells.length < 2) return `no ${what} on its first line`;
  const n = recs[0].cells.length, bad = recs.find((r) => r.cells.length !== n && !(r.cells.length === 1 && !r.cells[0])); // a blank line isn't a row
  return bad ? `line ${bad.start} has ${bad.cells.length} ${bad.cells.length === 1 ? 'cell' : 'cells'}, the header has ${n}` : null;
}

// A table, its first row the header (as GitHub reads it), each row a chunk of its own so the ones outside the diff fold;
// one width per column for all of them, so the rows line up. The header always shows.
function csvDoc(src: string, sep: string, added: Set<number>, inDiff?: Set<number>): RichDoc {
  const recs = csvRecords(src.replace(/\r?\n$/, ''), sep);
  const why = csvProblem(recs, sep);
  if (why) {
    // As GitHub does: what's wrong, over the file as text (each line commentable).
    const lines = src.replace(/\r?\n$/, '').split(/\r?\n/);
    const line = (l: string, n?: number) => `<div class="csv-line"${n ? ` data-src="${n}-${n}"${marks(added, inDiff, n, n)}` : ''}>${esc(l) || ' '}</div>`;
    const chunks: Chunk[] = [
      { start: 0, end: 0, inDiff: true, keep: true, html: `<p class="csv-error">We can't show this as a table: ${esc(why)}.</p>` },
      ...lines.map((l, k) => ({ start: k + 1, end: k + 1, inDiff: !inDiff || inDiff.has(k + 1), html: line(l, k + 1) })),
    ];
    return { chunks, unit: 'lines', removed: (gone) => gone.map((l) => line(l)).join('') };
  }
  const cols = Math.max(1, ...recs.map((r) => r.cells.length));
  const w = [...Array(cols)].map((_, k) => Math.min(40, Math.max(4, ...recs.map((r) => (r.cells[k] ?? '').length))));
  // Fixed widths (each cell's padding and border in its column's), so every row's table is the same width.
  const colgroup = `<colgroup><col style="width: calc(5ch + 17px)">${w.map((n) => `<col style="width: calc(${n}ch + 17px)">`).join('')}</colgroup>`;
  const tableW = ` style="width: calc(${5 + w.reduce((a, b) => a + b, 0)}ch + ${17 * (cols + 1) + 1}px)"`;
  const cells = (r: (typeof recs)[number], tag: string) =>
    [...Array(cols)].map((_, k) => ((v) => `<${tag}${v.length > 40 ? ` title="${esc(v)}"` : ''}>${esc(v)}</${tag}>`)(r.cells[k] ?? '')).join('');
  const chunks = recs.map((r, i) => {
    const tr = `<tr data-src="${r.start}-${r.end}"${marks(added, inDiff, r.start, r.end)}><td class="csv-n">${r.start}</td>${cells(r, i ? 'td' : 'th')}</tr>`;
    return { start: r.start, end: r.end, inDiff: !inDiff || anyIn(inDiff, r.start, r.end), keep: i === 0, html: `<table class="csv"${tableW}>${colgroup}${i ? `<tbody>${tr}</tbody>` : `<thead>${tr}</thead>`}</table>` };
  });
  const removed = (lines: string[]) =>
    `<table class="csv csv-removed"${tableW}>${colgroup}<tbody>${csvRecords(lines.join('\n'), sep).map((r) => `<tr><td class="csv-n"></td>${cells(r, 'td')}</tr>`).join('')}</tbody></table>`;
  return { chunks, unit: 'rows', removed };
}

// JSON with the lines each value spans: a notebook's cells, sources and outputs are placed by them.
export type J = { s: number; e: number; items?: J[]; keys?: Record<string, J> };
export function jsonLines(src: string): J {
  let i = 0, line = 1;
  const ws = () => {
    for (; i < src.length && ' \t\r\n'.includes(src[i]); i++) if (src[i] === '\n') line++;
  };
  const str = () => {
    const from = i++;
    for (; src[i] !== '"'; i++) if (src[i] === '\\') i++;
    return src.slice(from, ++i);
  };
  const value = (): J => {
    ws();
    const s = line;
    if (src[i] === '{' || src[i] === '[') {
      const obj = src[i++] === '{', close = obj ? '}' : ']', keys: Record<string, J> = {}, items: J[] = [];
      for (ws(); src[i] !== close; ws()) {
        if (obj) {
          const k = JSON.parse(str());
          ws(), i++; // the colon
          keys[k] = value();
        } else items.push(value());
        ws();
        if (src[i] === ',') i++;
        else if (src[i] !== close) throw new Error('not JSON');
      }
      i++;
      return obj ? { s, e: line, keys } : { s, e: line, items };
    }
    if (src[i] === '"') return str(), { s, e: s };
    const m = /-?\d[\d.eE+-]*|true|false|null/y;
    m.lastIndex = i;
    if (!m.exec(src)) throw new Error('not JSON');
    i = m.lastIndex;
    return { s, e: s };
  };
  return value();
}

const ANSI = /\x1b\[[\d;]*m/g; // a traceback's colours
const text = (v: unknown) => (Array.isArray(v) ? v.join('') : String(v ?? ''));

// A notebook as GitHub draws one: Markdown cells rendered, code cells highlighted with their outputs (text, images,
// errors; an HTML output as its plain text, as nothing from a PR runs here). Each source line is commentable where
// the notebook keeps one string per line (Jupyter's own way), else the cell's source as a whole.
function notebookDoc(src: string, added: Set<number>, inDiff?: Set<number>): RichDoc {
  const nb = JSON.parse(src);
  const at = jsonLines(src);
  const lang = nb.metadata?.language_info?.name ?? nb.metadata?.kernelspec?.language ?? 'python';
  const cellsAt = at.keys?.cells?.items ?? [];
  const mk = (a: number, b: number) => marks(added, inDiff, a, b);
  const chunks = (nb.cells as any[]).map((cell, k): Chunk => {
    const pos = cellsAt[k];
    const srcAt = pos.keys?.source ?? pos;
    const lines: { n: number; t: string }[] = [];
    if (Array.isArray(cell.source) && srcAt.items) cell.source.forEach((t: string, j: number) => lines.push({ n: srcAt.items![j].s, t: t.replace(/\n$/, '') }));
    else for (const t of text(cell.source).split('\n')) lines.push({ n: srcAt.s, t });
    const oneLineEach = lines.length > 0 && lines.every((l, j) => !j || l.n === lines[j - 1].n + 1);
    let html: string;
    if (cell.cell_type === 'markdown') {
      // Padded so the Markdown's own line numbers are the notebook's.
      html = oneLineEach
        ? renderChunks('\n'.repeat(lines[0].n - 1) + lines.map((l) => l.t).join('\n'), added, inDiff, lang).map((c) => c.html).join('')
        : `<div data-src="${srcAt.s}-${srcAt.e}"${mk(srcAt.s, srcAt.e)}>${md.render(text(cell.source))}</div>`;
      html = `<div class="nb-md">${html}</div>`;
    } else {
      const hl = cell.cell_type === 'code' ? splitLines(highlightCode(lines.map((l) => l.t).join('\n'), lang)) : lines.map((l) => esc(l.t));
      const body = oneLineEach ? lines.map((l, j) => `<span class="cl" data-src="${l.n}-${l.n}"${mk(l.n, l.n)}>${hl[j] || ' '}</span>`).join('') : hl.join('\n');
      html = `${cell.cell_type === 'code' ? `<div class="nb-in">[${cell.execution_count ?? ' '}]</div>` : ''}<pre data-src="${srcAt.s}-${srcAt.e}"${mk(srcAt.s, srcAt.e)}><code class="hljs">${body}</code></pre>`;
      const outsAt = pos.keys?.outputs?.items ?? [];
      html += (cell.outputs ?? []).map((o: any, j: number) => {
        const p = outsAt[j] ?? pos, d = o.data ?? {};
        const inner =
          o.output_type === 'stream' ? `<pre class="nb-stream${o.name === 'stderr' ? ' nb-err' : ''}">${esc(text(o.text))}</pre>`
          : o.output_type === 'error' ? `<pre class="nb-err">${esc((o.traceback?.join('\n') || `${o.ename}: ${o.evalue}`).replace(ANSI, ''))}</pre>`
          : d['image/png'] ? `<img alt="" src="data:image/png;base64,${esc(text(d['image/png']).replace(/\s/g, ''))}">`
          : d['image/jpeg'] ? `<img alt="" src="data:image/jpeg;base64,${esc(text(d['image/jpeg']).replace(/\s/g, ''))}">`
          : d['image/svg+xml'] ? `<img alt="" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(text(d['image/svg+xml']))}">`
          : d['text/markdown'] ? md.render(text(d['text/markdown']))
          : d['text/plain'] ? `<pre>${esc(text(d['text/plain']))}</pre>`
          : '';
        return inner && `<div class="nb-out" data-src="${p.s}-${p.e}"${mk(p.s, p.e)}>${inner}</div>`;
      }).join('');
    }
    return { start: pos.s, end: pos.e, inDiff: !inDiff || anyIn(inDiff, pos.s, pos.e), html: `<div class="nb-cell nb-${esc(String(cell.cell_type))}" data-src="${pos.s}-${pos.e}"${mk(pos.s, pos.e)}>${html}</div>` };
  });
  // Removed lines are bits of JSON: their strings shown as text, long ones (an image's base64) cut short.
  // Removed lines are bits of JSON: a source or output line as its text, a field as "name: value", brackets left out;
  // long ones (an image's base64) cut short.
  const removed = (lines: string[]) =>
    `<pre>${esc(lines.flatMap((l) => {
      const str = l.match(/^\s*("(?:[^"\\]|\\.)*"),?\s*$/), field = l.match(/^\s*"([^"]+)":\s*(.*?),?\s*$/);
      const t = str ? (JSON.parse(str[1]) as string).replace(/\n$/, '') : field ? (field[2] === '[' || field[2] === '{' ? [] : `${field[1]}: ${field[2]}`) : /^\s*[[\]{},]*\s*$/.test(l) ? [] : l.trim();
      return typeof t === 'string' ? (t.length > 200 ? t.slice(0, 200) + '…' : t) : t;
    }).join('\n'))}</pre>`;
  return { chunks, unit: 'cells', removed };
}

// Markup GitHub rendered (AsciiDoc, reStructuredText, Org, Textile…): its HTML carries no line numbers, so each block
// (paragraph, heading, item, row, code) is found in the source by its text, in order: its first words give its first
// line, its last words its last. Section wrappers are opened so each block is a chunk of its own (folding as Markdown's).
// ponytail: text matching; a block whose words the markup rewrites (a generated table of contents) isn't commentable.
const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
function markupDoc(src: string, html: string, added: Set<number>, inDiff?: Set<number>): RichDoc {
  const page = new DOMParser().parseFromString(html, 'text/html');
  const root = page.querySelector('article') ?? page.body;
  root.querySelectorAll('a.anchor, .octicon-link').forEach((x) => x.remove()); // GitHub's heading links: lgtm adds its own
  // The source as one run of letters and digits, each one's line known.
  let flat = '';
  const lineOf: number[] = [];
  src.split('\n').forEach((l, i) => {
    const n = norm(l);
    flat += n;
    for (let k = 0; k < n.length; k++) lineOf.push(i + 1);
  });
  let cursor = 0;
  const KEY = 24;
  for (const el of root.querySelectorAll<HTMLElement>('p, h1, h2, h3, h4, h5, h6, li, pre, tr, dt, dd')) {
    const t = norm(el.textContent ?? '');
    if (!t) continue;
    const head = flat.indexOf(t.slice(0, KEY), cursor);
    if (head < 0) continue;
    const tailKey = t.slice(-KEY);
    const tail = t.length <= KEY ? head + t.length - 1 : flat.indexOf(tailKey, head) + tailKey.length - 1;
    if (tail < head) continue;
    const a = lineOf[head], b = lineOf[Math.min(tail, lineOf.length - 1)];
    el.setAttribute('data-src', `${a}-${b}`);
    if (anyIn(added, a, b)) el.setAttribute('data-chg', '');
    if (inDiff && !anyIn(inDiff, a, b)) el.setAttribute('data-nd', '');
    // An item or row's own text is found again inside it: its children search from its start.
    cursor = el.matches('li, tr, dd') ? head : tail + 1;
  }
  // Top-level blocks: wrappers (a section, AsciiDoc's divs) opened up.
  const blocks: Element[] = [];
  const open = (el: Element) => {
    for (const c of el.children)
      if (/^(DIV|SECTION)$/.test(c.tagName) && !c.matches('.markdown-heading') && c.children.length > 1 && ![...c.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())) open(c);
      else blocks.push(c);
  };
  open(root);
  const chunks: RichDoc['chunks'] = [];
  for (const b of blocks) {
    const spans = [b, ...b.querySelectorAll('[data-src]')].map((x) => x.getAttribute('data-src')).filter(Boolean).map((x) => x!.split('-').map(Number));
    if (!spans.length) {
      // Nothing of the source found in it (a rule, an anchor): it goes with the block before.
      if (chunks.length) chunks[chunks.length - 1].html += b.outerHTML;
      else chunks.push({ start: 1, end: 1, inDiff: !inDiff || inDiff.has(1), html: b.outerHTML });
      continue;
    }
    const start = Math.min(...spans.map((x) => x[0])), end = Math.max(...spans.map((x) => x[1]));
    chunks.push({ start, end, inDiff: !inDiff || anyIn(inDiff, start, end), html: b.outerHTML });
  }
  return { chunks, unit: 'sections' };
}
