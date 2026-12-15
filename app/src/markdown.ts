import type { Hunk, Line } from './diff.ts';
import MarkdownIt from 'markdown-it';
import footnote from 'markdown-it-footnote';
import { emojiMap } from './emoji.ts';
import { highlightCode, languageFor, splitLines } from './highlight.ts';
import { copyText, linkSession, own, sessionHere, since } from './platform.ts';
import { OCTICONS } from './octicons.ts';

// A fence's language; an unmarked one takes the caller's guess (the commented file's, or the PR's main language).
// Comments and drafts get theirs afterwards from highlightBlocks, which knows which file they're on.
const fenceLanguage = (info: string, fallback?: string) => {
  const named = info.trim().split(/\s+/)[0];
  return named ? languageFor('x.' + named) : fallback;
};

// Raw HTML is parsed (so it's recognized) but rendered escaped; PR content never reaches the DOM as HTML.
export const md = new MarkdownIt({
  html: true,
  linkify: true,
  highlight: (code, info) => {
    const lang = fenceLanguage(info);
    return lang ? highlightCode(code, lang) : '';
  },
});
md.linkify.set({ fuzzyLink: true }); // www.example.com and example.com linked, as before linkify-it 6
// Footnotes ([^1] and [^1]: …), numbered as GitHub shows them: 1, not [1].
md.use(footnote);
md.renderer.rules.footnote_caption = (tokens, i) => ((m: { id: number; subId: number }) => `${m.id + 1}${m.subId > 0 ? `:${m.subId}` : ''}`)(tokens[i].meta as { id: number; subId: number });
// A colour in backticks (`#0969DA`, `rgb(9, 105, 218)`, `hsl(212, 92%, 45%)`) with a swatch of it, as GitHub shows one
// in descriptions and comments, though not in Markdown files (a file's render passes env.added).
const COLOUR = /^(?:#[0-9a-f]{6}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)|hsl\(\s*\d{1,3}\s*,\s*\d{1,3}%\s*,\s*\d{1,3}%\s*\))$/i;
const codeInline = md.renderer.rules.code_inline!;
md.renderer.rules.code_inline = (tokens, i, opts, env, self) => {
  const c = tokens[i].content;
  return env?.added || !COLOUR.test(c) ? codeInline(tokens, i, opts, env, self) : `<code>${c}<span class="color-swatch" style="background-color: ${c}"></span></code>`;
};

// HTML comments are invisible on GitHub; drop them instead of showing them as text. A custom anchor (<a name="x"></a>,
// GitHub's link target) becomes an empty one of ours, its </a> dropped; any other HTML stays text.
const ANCHOR = /^\s*<a\s+(?:name|id)\s*=\s*"([^"<>]+)"\s*>(\s*<\/a>)?\s*$/i;
const escapeHtml = (tokens: { content: string }[], i: number) => {
  const c = tokens[i].content, a = c.match(ANCHOR);
  if (a) return `<span data-anchor="${md.utils.escapeHtml(a[1])}"></span>`;
  if (/^<\/a>$/i.test(c) && ANCHOR.test(tokens[i - 1]?.content ?? '')) return '';
  return /^\s*<!--[\s\S]*?-->\s*$/.test(c) ? '' : md.utils.escapeHtml(c);
};
md.renderer.rules.html_block = escapeHtml;
md.renderer.rules.html_inline = escapeHtml;

const defaultLink = md.renderer.rules.link_open ?? ((t, i, o, _e, s) => s.renderToken(t, i, o));
md.renderer.rules.link_open = (tokens, i, opts, env, self) => {
  tokens[i].attrSet('target', '_blank');
  tokens[i].attrSet('rel', 'noopener');
  return defaultLink(tokens, i, opts, env, self);
};

// Rows are commentable (their "+" is drawn on the first cell); sections and cells aren't.
const SKIP = new Set(['thead_open', 'tbody_open', 'th_open', 'td_open']);

const anyIn = (set: Set<number>, s: number, e: number) => {
  for (let i = s; i <= e; i++) if (set.has(i)) return true;
  return false;
};

// GitHub's alerts: a quote whose first line is [!NOTE], [!TIP], [!IMPORTANT], [!WARNING] or [!CAUTION], drawn as GitHub
// draws it (its octicon and title, in its colour) and as GitHub's own HTML for comments has it (.markdown-alert).
const ALERTS: Record<string, string> = { note: 'info', tip: 'light-bulb', important: 'report', warning: 'alert', caution: 'stop' };
const svg = (name: string) => `<svg class="octicon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">${OCTICONS[name].map((d) => `<path d="${d}"></path>`).join('')}</svg>`;
md.core.ruler.after('block', 'alerts', (state) => {
  const ts = state.tokens;
  for (let i = 0; i < ts.length - 2; i++) {
    if (ts[i].type !== 'blockquote_open' || ts[i + 1].type !== 'paragraph_open') continue;
    const inline = ts[i + 2];
    const m = inline.content.match(/^\[!(note|tip|important|warning|caution)\][ \t]*(?:\n|$)/i);
    if (!m) continue;
    const rest = inline.content.slice(m[0].length);
    if (!rest.trim() && ts[i + 4]?.type === 'blockquote_close') continue; // nothing in it: GitHub leaves it a quote
    let j = i + 1;
    while (!(ts[j].type === 'blockquote_close' && ts[j].level === ts[i].level)) j++;
    ts[i].tag = ts[j].tag = 'div';
    ts[i].attrJoin('class', `markdown-alert markdown-alert-${m[1].toLowerCase()}`);
    const title = Object.assign(new state.Token('alert_title', '', 0), { meta: m[1].toLowerCase() });
    inline.content = rest;
    if (rest.trim()) ts.splice(i + 1, 0, title);
    else ts.splice(i + 1, 3, title); // the marker was the whole paragraph
  }
});
md.renderer.rules.alert_title = (tokens, i) => ((k) => `<p class="markdown-alert-title">${svg(ALERTS[k])}${k[0].toUpperCase() + k.slice(1)}</p>\n`)(tokens[i].meta as unknown as string);

// GitHub's math: $…$ (or $`…`$) inline, $$…$$ displayed, and ```math blocks: placeholders math.ts draws, their source
// showing till then. An inline one starts and ends on a non-space, and isn't followed by a digit ("$5 and $10" is prose).
const mathTag = (tex: string, display: boolean) =>
  `<span class="math-tex" data-tex="${md.utils.escapeHtml(tex)}"${display ? ' data-display=""' : ''}>${md.utils.escapeHtml(display ? `$$${tex}$$` : `$${tex}$`)}</span>`;
md.inline.ruler.after('escape', 'math', (state, silent) => {
  const s = state.src, p = state.pos;
  if (s[p] !== '$') return false;
  const close = (open: string, shut: string) => ((e) => (e > p + open.length ? [s.slice(p + open.length, e), e + shut.length] as const : null))(s.indexOf(shut, p + open.length));
  let found: readonly [string, number] | null, display = false;
  if (s.startsWith('$$', p)) (found = close('$$', '$$')), (display = true);
  else if (s.startsWith('$`', p)) found = close('$`', '`$');
  else found = ((f) => (f && !/^\s|\s$/.test(f[0]) && !/\d/.test(s[f[1]] ?? '') ? f : null))(close('$', '$'));
  if (!found) return false;
  if (!silent) Object.assign(state.push('math_inline', '', 0), { content: found[0], meta: display });
  state.pos = found[1];
  return true;
});
md.renderer.rules.math_inline = (tokens, i) => mathTag(tokens[i].content, tokens[i].meta as unknown as boolean);

// When rendering a diffed file, tag every block with its 1-based head line range, whether it has added lines
// (data-chg), and whether it lies entirely outside the diff (data-nd: shown for context, not commentable, since
// GitHub only takes line comments on diff lines).
md.core.ruler.push('src_map', (state) => {
  const added = state.env?.added as Set<number> | undefined;
  const inDiff = state.env?.inDiff as Set<number> | undefined;
  if (!added) return;
  for (const t of state.tokens) {
    if (!t.map || t.nesting === -1 || SKIP.has(t.type)) continue;
    const [s, e] = [t.map[0] + 1, t.map[1]];
    t.attrSet('data-src', `${s}-${e}`);
    if (anyIn(added, s, e)) t.attrSet('data-chg', '');
    if (inDiff && !anyIn(inDiff, s, e)) t.attrSet('data-nd', '');
  }
});

// In a diffed file, a code block is commentable as a whole (its <pre>) and line by line: each line is its own
// <span class="cl" data-src="n-n">, so it gets its own "+" gutter and changed-line highlight.
const fence = md.renderer.rules.fence!;
const EMBED: Record<string, string> = { geojson: 'GeoJSON', topojson: 'TopoJSON', stl: 'STL' };
md.renderer.rules.fence = (tokens, i, opts, env, self) => {
  const t = tokens[i];
  const src = t.attrGet('data-src');
  const info = t.info.trim().split(/\s+/)[0];
  // Mermaid: a placeholder that mermaid.ts turns into the diagram (the source is escaped into an attribute).
  const diagram = `<div class="mermaid-svg" data-code="${md.utils.escapeHtml(t.content)}"></div>`;
  // A map or 3D model (```geojson, ```topojson, ```stl, as GitHub draws them): a placeholder embeds.ts draws.
  const embed = EMBED[info] && `<div class="md-embed" data-kind="${info}" data-code="${md.utils.escapeHtml(t.content)}"></div>`;
  if (!src || !t.map) {
    if (info === 'mermaid') return diagram;
    if (embed) return embed;
    if (info === 'math') return `<div class="math-block">${mathTag(t.content.trim(), true)}</div>\n`;
    // A GitHub suggested change in a pending comment, labelled the way GitHub shows it.
    if (info === 'suggestion') return `<div class="suggestion"><div class="badge">Suggested change</div>${fence(tokens, i, opts, env, self)}</div>`;
    return fence(tokens, i, opts, env, self);
  }
  const added = env!.added as Set<number>;
  const inDiff = env!.inDiff as Set<number> | undefined;
  const lang = fenceLanguage(info, env!.lang as string | undefined);
  const code = t.content.replace(/\n$/, '');
  const lines = lang ? splitLines(highlightCode(code, lang)) : code.split('\n').map((l) => md.utils.escapeHtml(l));
  const first = t.map[0] + 2; // the opening ``` is line map[0] + 1
  const body = lines
    .map((h, k) => {
      const n = first + k;
      const marks = (added.has(n) ? ' data-chg=""' : '') + (inDiff && !inDiff.has(n) ? ' data-nd=""' : '');
      return `<span class="cl" data-src="${n}-${n}"${marks}>${h || ' '}</span>`;
    })
    .join('');
  const cls = info ? ` class="language-${md.utils.escapeHtml(info)}"` : '';
  const chg = (t.attrGet('data-chg') != null ? ' data-chg=""' : '') + (t.attrGet('data-nd') != null ? ' data-nd=""' : '');
  if (info === 'math') return `<div class="math-block" data-src="${src}"${chg}>${mathTag(t.content.trim(), true)}</div>\n`;
  // A diagram is commentable as a whole; its source stays below (collapsed) for line comments.
  if (info === 'mermaid' || embed)
    return `<div class="mermaid-block" data-src="${src}"${chg}>${embed || diagram}<details class="mermaid-source"><summary>${EMBED[info] ?? 'Mermaid'} source</summary><pre><code${cls}>${body}</code></pre></details></div>\n`;
  return `<pre data-src="${src}"${chg}><code${cls}>${body}</code></pre>\n`;
};

// Links and images whose address changed while their text (an image's alt) stayed: in the rendered view nothing would
// show it, so, as GitHub's rendered diff does ("Visualizing attribute changes"), each is marked with the old address
// on hover. Paired within a change (its removed lines, then its added ones) by text; a reference definition
// ([label]: url) by its label, marking every link to it.
export type AttrChange = { img: boolean; text: string; ref: boolean; was: string; now: string };
const LINK = /(!?)\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)|^ {0,3}\[([^\]]+)\]:\s*<?([^\s>]+)>?/gm;
const linksIn = (lines: Line[]) =>
  lines.flatMap((l) => [...l.text.matchAll(LINK)].map((m) => (m[4] != null ? { img: false, ref: true, text: m[4], url: m[5] } : { img: !!m[1], ref: false, text: m[2], url: m[3] })));
export function attrChanges(hunks: Hunk[]): AttrChange[] {
  const out: AttrChange[] = [];
  let gone: Line[] = [], came: Line[] = [];
  const pair = () => {
    const was = linksIn(gone), now = linksIn(came);
    const nowUrls = new Set(now.map((l) => l.url)), wasUrls = new Set(was.map((l) => l.url));
    const left = was.filter((l) => !nowUrls.has(l.url));
    for (const l of now) {
      const i = wasUrls.has(l.url) ? -1 : left.findIndex((o) => o.img === l.img && o.ref === l.ref && o.text === l.text);
      if (i >= 0) out.push({ img: l.img, text: l.text, ref: l.ref, was: left[i].url, now: l.url }), left.splice(i, 1);
    }
    (gone = []), (came = []);
  };
  for (const h of hunks) {
    for (const l of h.lines)
      if (l.kind === '-') (came.length && pair(), gone.push(l));
      else if (l.kind === '+') came.push(l);
      else pair();
    pair();
  }
  return out;
}
md.core.ruler.push('attr_changes', (state) => {
  const attrs = state.env?.attrs as AttrChange[] | undefined;
  if (!attrs?.length) return;
  for (const block of state.tokens) {
    const kids = block.children ?? [];
    kids.forEach((t, i) => {
      const img = t.type === 'image';
      if (!img && t.type !== 'link_open') return;
      const url = t.attrGet(img ? 'src' : 'href');
      let text = img ? t.content : '';
      for (let j = i + 1; !img && j < kids.length && kids[j].type !== 'link_close'; j++) text += kids[j].content;
      const c = attrs.find((a) => a.img === img && a.now === url && (a.ref || a.text === text));
      if (c) t.attrSet('data-was', c.was), t.attrSet('title', `${img ? 'src' : 'href'}: ${c.was} → ${c.now}`);
    });
  }
});

// inDiff: whether any line of this top-level block is part of the diff (always true when no diff lines are given).
// :shortcode: → GitHub's emoji image, once the emoji list is loaded (GitHub does the same when it renders).
md.core.ruler.push('emoji', (state) => {
  if (!emojiMap) return;
  for (const block of state.tokens) {
    if (block.type !== 'inline' || !block.children) continue;
    block.children = block.children.flatMap((t) => {
      if (t.type !== 'text' || !t.content.includes(':')) return [t];
      const out = [];
      let last = 0;
      for (const m of t.content.matchAll(/:([a-z0-9_+-]+):/g)) {
        const url = emojiMap![m[1]];
        if (!url) continue;
        if (m.index > last) out.push(Object.assign(new state.Token('text', '', 0), { content: t.content.slice(last, m.index) }));
        out.push(Object.assign(new state.Token('emoji', '', 0), { content: m[1], meta: url }));
        last = m.index + m[0].length;
      }
      if (!out.length) return [t];
      if (last < t.content.length) out.push(Object.assign(new state.Token('text', '', 0), { content: t.content.slice(last) }));
      return out;
    });
  }
});
md.renderer.rules.emoji = (tokens, i) => {
  const name = md.utils.escapeHtml(tokens[i].content);
  return `<img class="emoji" alt=":${name}:" title=":${name}:" src="${md.utils.escapeHtml(tokens[i].meta as unknown as string)}">`;
};

export type Chunk = { start: number; end: number; html: string; inDiff: boolean; keep?: boolean }; // keep: always shown (a table's header)

// Split into top-level blocks so threads and drafts can be rendered between them. `inDiff` = head lines inside the
// diff's hunks; blocks outside it are marked so the view can fold them and keep them uncommentable.
export function renderChunks(src: string, added: Set<number>, inDiff?: Set<number>, lang?: string, attrs?: AttrChange[]): Chunk[] {
  const env = { added, inDiff, lang, attrs };
  const isIn = (s: number, e: number) => !inDiff || anyIn(inDiff, s, e);
  const out: Chunk[] = [];
  // YAML front matter: show as a code block, and blank it out for markdown-it so line numbers still line up.
  const fm = src.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/)?.[0];
  if (fm) {
    const n = fm.trimEnd().split('\n').length;
    const marks = (anyIn(added, 1, n) ? ' data-chg=""' : '') + (isIn(1, n) ? '' : ' data-nd=""');
    out.push({ start: 1, end: n, inDiff: isIn(1, n), html: `<pre data-src="1-${n}"${marks}><code>${md.utils.escapeHtml(fm.trimEnd())}</code></pre>` });
    src = '\n'.repeat(n) + src.slice(fm.length);
  }
  const tokens = md.parse(src, env);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    let j = i;
    if (t.type === 'footnote_block_open') j = tokens.findIndex((x, k) => k > i && x.type === 'footnote_block_close');
    else if (t.nesting === 1) while (!(j > i && tokens[j].nesting === -1 && tokens[j].level === t.level)) j++;
    const last = src.split('\n').length;
    const [s, e] = t.map ?? [last - 1, last]; // no lines of its own: the footnotes, gathered at the end
    out.push({ start: s + 1, end: e, inDiff: isIn(s + 1, e), keep: !t.map, html: md.renderer.render(tokens.slice(i, j + 1), md.options, env) });
    i = j;
  }
  return out;
}

export const isMarkdown = (path: string) => /\.(md|mdx|markdown)$/i.test(path);
// Files with a rich view (GitHub's "non-code files"), by name alone, so nothing loads to decide: Markdown here; the
// rest drawn by richfiles.ts (tables, notebooks, diagrams, other markup), models.ts (3D) and maps.ts, each loaded only
// for a PR that has such a file. markup: what GitHub renders through github/markup (AsciiDoc, reStructuredText…).
export type RichKind = 'md' | 'csv' | 'tsv' | 'ipynb' | 'mermaid' | 'markup' | 'stl' | 'geo';
const RICH: [RegExp, RichKind][] = [
  [/\.(md|mdx|markdown)$/i, 'md'], [/\.csv$/i, 'csv'], [/\.tsv$/i, 'tsv'], [/\.ipynb$/i, 'ipynb'], [/\.(mmd|mermaid)$/i, 'mermaid'],
  [/\.(adoc|asciidoc|asc|rst|rest|rst\.txt|org|textile|rdoc|creole|mediawiki|wiki|pod|pod6)$/i, 'markup'],
  [/\.stl$/i, 'stl'], [/\.(geojson|topojson)$/i, 'geo'],
];
// A .json file is a map too when it's GeoJSON or TopoJSON (GitHub: a FeatureCollection, GeometryCollection or Topology):
// one whose diff looks it is gets the map, which checks the file itself and falls back to the diff if it isn't.
const GEO_JSON = /"(?:type"\s*:\s*"(?:FeatureCollection|Feature|GeometryCollection|Topology)"|coordinates"\s*:|arcs"\s*:)/;
export const richKind = (path: string, patch?: string): RichKind | null =>
  RICH.find(([re]) => re.test(path))?.[1] ?? (/\.json$/i.test(path) && patch && GEO_JSON.test(patch) ? 'geo' : null);

// GitHub's anchor for a heading: lowercase, punctuation dropped, spaces to dashes (a repeat gets -1, -2…).
export const headingSlug = (text: string) =>
  text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');

// Rendered docs, tidied (idempotent, so it can run after every render): headings get their anchor (data-slug) and,
// with `linkTo`, a ¶ that copies a link to the section; a bare link longer than a line's worth shows as
// host/…/last-part (the full one in its tooltip).
export function tidyDoc(root: HTMLElement | null, linkTo?: (slug: string) => string) {
  if (!root) return;
  const seen = new Map<string, number>();
  for (const h of root.querySelectorAll<HTMLElement>(':is(h1, h2, h3, h4, h5, h6):not(.note-host *)')) {
    const text = [...h.childNodes].filter((n) => !(n instanceof Element && n.matches('.hd-link'))).map((n) => n.textContent).join('');
    const base = headingSlug(text);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    h.dataset.slug = n ? `${base}-${n}` : base;
    if (linkTo && !h.querySelector('.hd-link')) {
      const b = document.createElement('button');
      b.className = 'hd-link';
      b.title = 'Copy a link to this section';
      b.textContent = '¶';
      h.append(b);
    }
  }
  for (const a of root.querySelectorAll<HTMLAnchorElement>('a[href^="http"]:not([data-short])')) {
    const text = a.textContent?.trim() ?? '';
    a.dataset.short = '';
    if (text !== a.href && text !== a.getAttribute('href')) continue;
    if (text.length <= 60) continue;
    const u = new URL(a.href);
    const parts = u.pathname.split('/').filter(Boolean);
    a.textContent = u.host + (parts.length > 1 ? `/…/${parts.at(-1)}` : parts.length ? `/${parts[0]}` : '') + (u.hash.length > 1 ? u.hash : '');
    a.title = a.href;
  }
}

// A click in a tidied doc: ¶ copies the section's link; a link to #section scrolls there instead of leaving.
export function onDocClick(e: MouseEvent, root: HTMLElement | null, linkTo?: (slug: string) => string) {
  const t = e.target as Element;
  const hd = t.closest<HTMLElement>('.hd-link');
  if (hd && linkTo) {
    e.preventDefault();
    const slug = hd.closest<HTMLElement>('[data-slug]')!.dataset.slug!;
    void copyText(linkTo(slug)).then(() => {
      hd.textContent = 'Copied';
      setTimeout(() => (hd.textContent = '¶'), 1500);
    });
    return;
  }
  const a = t.closest('a');
  const href = a?.getAttribute('href');
  if (!root || !href?.startsWith('#') || href.length < 2) return;
  e.preventDefault(); // never a route change (the app's routes live in the hash)
  // ponytail: a heading inside a folded section isn't in the page, so its link does nothing; unfold it if missed.
  anchorTarget(root, href)?.scrollIntoView({ block: 'start' });
}

// What a "#…" link in a doc or comment points at: a heading (its slug), else an id or name as either we or GitHub
// write them (GitHub prefixes user-content-): a custom anchor (<a name>), a footnote or its reference.
export function anchorTarget(root: ParentNode, href: string) {
  const h = decodeURIComponent(href.slice(1)), bare = h.replace(/^user-content-/, '');
  const ids = [h, bare, `user-content-${bare}`].map(CSS.escape);
  return root.querySelector(`[data-slug="${CSS.escape(bare.toLowerCase())}"]`) ?? root.querySelector(ids.flatMap((x) => [`[id="${x}"]`, `[name="${x}"]`, `[data-anchor="${x}"]`]).join(', '));
}

// The nth task-list box ("- [ ]") of Markdown ticked or unticked, counting as GitHub renders them: list items, quoted
// ones too, not inside code fences. Null when there's no nth box.
export function toggleTask(text: string, nth: number, done: boolean): string | null {
  let fence = '', k = 0;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const f = lines[i].match(/^\s*(?:>\s*)*(`{3,}|~{3,})/)?.[1];
    if (f && (!fence || (f[0] === fence[0] && f.length >= fence.length))) fence = fence ? '' : f;
    else if (!fence) {
      const m = lines[i].match(/^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)[ xX](\])/);
      if (m && k++ === nth) return (lines[i] = m[1] + (done ? 'x' : ' ') + m[2] + lines[i].slice(m[0].length)), lines.join('\n');
    }
  }
  return null;
}

// A coding agent's desktop session link in backticks (GitHub drops links that aren't web links, so PR descriptions keep
// them as code): a badge beside the shields.io ones (theirs, kept in public/), opening it in its app (main.tsx). Those
// shapes only: other app links could come from anyone's comment.
export const SESSION_LINKS: [RegExp, string, string][] = [
  [/^claude:\/\/code\/continue\?session=local_[A-Za-z0-9-]+$/, 'claude', 'Claude desktop session'],
  [/^codex:\/\/threads\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'codex', 'Codex desktop conversation'],
  [/^t3code:\/\/threads\/[\w-]{8,64}\/[\w.-]{4,160}$/, 't3', 'T3 Code thread'],
];
export const sessionLink = (text: string) => SESSION_LINKS.find(([re]) => re.test(text));
export function badgeSessionLinks(root: Element) {
  for (const c of root.querySelectorAll('code')) {
    const hit = !c.closest('pre') && sessionLink(c.textContent ?? '');
    if (!hit) continue;
    const a = Object.assign(document.createElement('a'), { className: 'session-link', href: c.textContent!, title: `${hit[2]}: continue it in its app` });
    a.append(Object.assign(document.createElement('img'), { src: `/${hit[1]}-session-badge.svg`, alt: hit[2] }));
    c.replaceWith(a);
    // On this Mac or not: a session runs on the Mac that started it, so the author's opens nothing on yours.
    const [app, id] = hit[1] === 'claude' ? (['Claude', a.href.split('session=')[1]] as const) : hit[1] === 'codex' ? (['Codex', a.href.split('threads/')[1]] as const) : [];
    if (app)
      void sessionHere(hit[1] as 'claude' | 'codex', id).then((s) => {
        if (s) a.title = `${s.title ? `“${s.title}”, on this Mac` : 'On this Mac'}${s.at ? `, active ${since(s.at)} ago` : ''}: continue it in the ${app} app`;
        else (a.classList.add('elsewhere'), (a.title = `Not on this Mac: this ${hit[2].replace(/^\S+ /, '')} ran on someone else's, so only they can open it`));
      });
  }
}
// A PR's session from its description: the last Claude or Codex link in it (a session that pushes later adds its links
// at the end) that's on this Mac and not archived, linked as the PR's session (its Agents menu, replies sent back to it)
// unless one is linked already, or you unlinked one.
export async function linkFromDescription(repo: string, n: number, body: string) {
  if (localStorage.getItem(own(`claudeFrom:${repo}#${n}`))) return;
  const links = [...body.matchAll(/`([a-z0-9]+:\/\/[^`\s]+)`/g)].map((m) => [m[1], sessionLink(m[1])?.[1]] as const).filter(([, a]) => a === 'claude' || a === 'codex').reverse();
  for (const [link, agent] of links) {
    const id = agent === 'claude' ? link.split('session=')[1] : link.split('threads/')[1];
    const s = await sessionHere(agent as 'claude' | 'codex', id);
    if (s && !s.archived) return linkSession(repo, n, id, agent as 'claude' | 'codex');
  }
}
