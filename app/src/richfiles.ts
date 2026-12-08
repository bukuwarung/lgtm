// Rich diffs for files other than Markdown, as GitHub renders them (docs: "Working with non-code files"): CSV and TSV
// as a table, Jupyter notebooks as their cells and outputs, Mermaid files as their diagram. Each comes as Chunks for review.tsx RichView, every block
// marked with the head lines it's made of (data-src), so line comments work on a row, a cell, a code line or an output.
import { md, renderChunks, isMarkdown, type Chunk } from './markdown.ts';
import { highlightCode, splitLines } from './highlight.ts';

export type RichKind = 'md' | 'csv' | 'tsv' | 'ipynb' | 'mermaid';
export const richKind = (path: string): RichKind | null =>
  isMarkdown(path) ? 'md' : /\.csv$/i.test(path) ? 'csv' : /\.tsv$/i.test(path) ? 'tsv' : /\.ipynb$/i.test(path) ? 'ipynb' : /\.(mmd|mermaid)$/i.test(path) ? 'mermaid' : null;

// unit: what the view's folded runs are of ("Show 12 unchanged rows"); removed: deleted lines as the view draws them.
export type RichDoc = { chunks: (Chunk & { keep?: boolean })[]; unit: string; removed?: (lines: string[]) => string };

const esc = md.utils.escapeHtml;
const anyIn = (s: Set<number>, a: number, b: number) => {
  for (let i = a; i <= b; i++) if (s.has(i)) return true;
  return false;
};
const marks = (added: Set<number>, inDiff: Set<number> | undefined, a: number, b: number) =>
  (anyIn(added, a, b) ? ' data-chg=""' : '') + (inDiff && !anyIn(inDiff, a, b) ? ' data-nd=""' : '');

export function richDoc(kind: RichKind, src: string, added: Set<number>, inDiff?: Set<number>, lang?: string): RichDoc {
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

// A table, its first row the header (as GitHub reads it), each row a chunk of its own so the ones outside the diff fold;
// one width per column for all of them, so the rows line up. The header always shows.
function csvDoc(src: string, sep: string, added: Set<number>, inDiff?: Set<number>): RichDoc {
  const recs = csvRecords(src.replace(/\r?\n$/, ''), sep);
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
type J = { s: number; e: number; items?: J[]; keys?: Record<string, J> };
function jsonLines(src: string): J {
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
