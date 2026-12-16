import { ZED_BUILTIN } from './zedthemes.ts';

// Whole-app colour themes (Settings → Appearance): each a palette for lgtm's colour tokens (style.css :root) in a light
// and a dark version, code colours included; the light/dark switch picks one. lgtm's own look is the stylesheet's.
// Others come as Zed theme files: built in (One, Ayu, Gruvbox) or added from Zed's gallery or a file.
type Tokens = Record<string, string>; // --token → colour
// `variants`: a theme file's versions (Catppuccin's Latte, Frappé, Macchiato, Mocha…), for picking the light and dark one.
export type Variant = { name: string; appearance: 'light' | 'dark'; tokens: Tokens };
export type AppTheme = { name: string; light: Tokens; dark: Tokens; credit?: string; source?: string; variants?: Variant[]; pick?: { light: string; dark: string } };

const opaque = (c?: string) => (c && /^#[0-9a-f]{8}$/i.test(c) && c.endsWith('ff') ? c.slice(0, 7) : c);

const rgb = (c?: string) => c?.match(/^#([0-9a-f]{6})/i)?.[1].match(/../g)!.map((h) => parseInt(h, 16) / 255);
const lum = (c: number[]) => c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
export function contrast(a?: string, b?: string): number {
  const x = rgb(a), y = rgb(b);
  if (!x || !y) return 0;
  const [hi, lo] = [lum(x), lum(y)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
}
// `a` mixed with `b`, `p` of it `a`, as #rrggbb.
const mixHex = (a: string, b: string, p: number) => '#' + rgb(a)!.map((v, k) => Math.round((v * p + rgb(b)![k] * (1 - p)) * 255).toString(16).padStart(2, '0')).join('');
// `c` moved toward `fg` (5% at a time) until it reads at 4.5:1 (WCAG's minimum for text) on each of `on(c)`.
export function readable(c: string | undefined, fg: string | undefined, on: (c: string) => (string | undefined)[]): string | undefined {
  if (!rgb(c) || !rgb(fg)) return c;
  for (let p = 1; p > 0; p -= 0.05) {
    const m = p === 1 ? c! : mixHex(c!, fg!, p);
    if (on(m).every((b) => !rgb(b) || contrast(m, b) >= 4.5)) return m;
  }
  return fg;
}

// One Zed theme variant's colours as lgtm's tokens. Tints (diff lines, word highlights) are mixed from its added /
// removed colours over its background, so every theme reads alike.
export function fromZed(s: any): Tokens {
  const syn = (...keys: string[]) => keys.map((k) => s.syntax?.[k]?.color).find(Boolean);
  const bg = opaque(s['editor.background'] ?? s.background);
  const tint = (c: string | undefined, pct: number) => c && bg && `color-mix(in srgb, ${opaque(c)} ${pct}%, ${bg})`;
  const accent = s['text.accent'];
  const t: Record<string, string | undefined> = {
    '--bg': bg,
    '--soft': s['surface.background'] ?? s['panel.background'],
    '--border': s.border,
    '--fg': s.text,
    '--code-fg': s['editor.foreground'] ?? s.text,
    '--muted': s['text.muted'],
    '--accent': accent,
    '--addfg': s.created,
    '--delfg': s.deleted,
    '--modfg': s.modified,
    '--warnfg': s.warning,
    // Added and removed lines: a stronger tint on a dark page, where 16% barely shows (all the more with subtle lines on).
    '--add': tint(s.created, rgb(bg) && lum(rgb(bg)!) < 0.2 ? 24 : 16),
    '--del': tint(s.deleted, rgb(bg) && lum(rgb(bg)!) < 0.2 ? 24 : 16),
    '--warn': tint(s.warning, 18),
    '--wd-add': tint(s.created, 38),
    '--wd-del': tint(s.deleted, 38),
    '--primary': s.created,
    '--on-primary': bg,
    '--find': s['search.match_background'] ?? tint(s.warning, 35),
    '--find-current': s['search.active_match_background'] ?? tint(s.warning, 60),
    '--checker': tint(s.text, 12),
    '--test': syn('type'),
    '--pill-ok': s.created,
    '--pill-bad': s.deleted,
    '--pill-warn': s.warning,
    '--pill-info': accent,
    '--g-commented': s['text.muted'],
    '--rb0': s.accents?.[0] ?? s.players?.[0]?.cursor,
    '--rb1': s.accents?.[1] ?? s.players?.[1]?.cursor,
    '--rb2': s.accents?.[2] ?? s.players?.[2]?.cursor,
    '--hl-kw': syn('keyword'),
    '--hl-fn': syn('function'),
    '--hl-const': syn('number', 'constant'),
    '--hl-str': syn('string'),
    '--hl-builtin': syn('type'),
    '--hl-com': syn('comment'),
    '--hl-tag': syn('tag', 'keyword'),
    '--hl-ann': syn('attribute', 'function'),
    '--hl-prop': syn('property', 'variable'),
    '--hl-arg': syn('variable.parameter', 'variable.special', 'number'),
    '--hl-it': syn('variable.special', 'keyword'),
  };
  // Its colours that colour text, made readable where the theme's own are too faint for it (Ayu's green on white): on the
  // page and on raised surfaces; a pill's, also on its own tint (style.css: 13% of it). Text on the primary colour: the
  // theme's background or text, or white or black when neither reads (Ayu's light green), whichever reads best.
  // A button is the panel with up to 9% of the text colour over it (style.css --btn-bg), so text reads on that too.
  const fg = opaque(t['--fg']), soft = opaque(t['--soft']), btn = rgb(fg) && rgb(soft) ? mixHex(fg!, soft!, 0.09) : undefined;
  for (const k of ['--muted', '--accent', '--addfg', '--delfg', '--modfg', '--warnfg', '--test', '--g-commented']) t[k] = readable(opaque(t[k]), fg, () => [bg, soft, btn]);
  for (const k of ['--pill-ok', '--pill-bad', '--pill-warn', '--pill-info']) t[k] = readable(opaque(t[k]), fg, (c) => [bg, soft, rgb(bg) ? mixHex(c, bg!, 0.13) : undefined]);
  // A plain pill's text, the text at 88% (style.css .pill), on the panel it fills with: Ayu light's was 4:1.
  if (rgb(fg) && rgb(bg)) t['--pill-fg'] = readable(mixHex(fg!, bg!, 0.88), fg, () => [soft]);
  const p = opaque(t['--primary']);
  if (contrast(t['--on-primary'], p) < 4.5) t['--on-primary'] = [fg, '#ffffff', '#000000'].reduce((best, c) => (contrast(c, p) >= 4.5 && contrast(best, p) < 4.5 ? c : best), t['--on-primary']);
  return Object.fromEntries(Object.entries(t).filter((e): e is [string, string] => !!e[1]).map(([k, v]) => [k, opaque(v)!]));
}

// A Zed theme file (a family: "Ayu" with Ayu Dark, Ayu Light, Ayu Mirage…) as one lgtm theme: its first dark and first
// light variant; with only one, that one for both.
export function fromZedFamily(file: any): AppTheme {
  const themes: any[] = file.themes ?? [];
  const dark = themes.find((t) => t.appearance === 'dark') ?? themes[0];
  const light = themes.find((t) => t.appearance === 'light') ?? dark;
  if (!dark?.style) throw new Error("That isn't a Zed theme file");
  return { name: file.name ?? dark.name, light: fromZed(light.style), dark: fromZed(dark.style), credit: file.author };
}

// A Zed theme file as written: JSON, though some carry comments or trailing commas (Zed reads them leniently).
export function parseThemeFile(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return JSON.parse(text.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, str) => str ?? '').replace(/,(\s*[}\]])/g, '$1'));
  }
}

// A VS Code colour theme file (its UI `colors` and syntax `tokenColors`) as lgtm's tokens. It has one look, for both
// light and dark. One that only `include`s another file has too little in it to use.
export function fromVSCode(file: any, source: string): AppTheme {
  const tokens = vsTokens(file);
  const name = file.name ?? 'VS Code theme';
  const appearance = /light/i.test(file.type ?? '') ? 'light' : 'dark';
  return { name, light: tokens, dark: tokens, credit: file.author, source, variants: [{ name, appearance, tokens }], pick: { light: name, dark: name } };
}

// A VS Code extension's colour themes as one lgtm theme, each a version to pick for light or dark (its first of each by
// default; with only dark ones, the first for both).
export function fromVSCodeSet(name: string, themes: { label: string; appearance: 'light' | 'dark'; file: any }[], source: string, credit?: string): AppTheme {
  const variants: Variant[] = themes.map((t) => ({ name: t.label, appearance: t.appearance, tokens: vsTokens(t.file) }));
  if (!variants.length) throw new Error('it has no colour themes');
  const dark = variants.find((v) => v.appearance === 'dark') ?? variants[0];
  const light = variants.find((v) => v.appearance === 'light') ?? dark;
  return { name, light: light.tokens, dark: dark.tokens, credit, source, variants, pick: { light: light.name, dark: dark.name } };
}

// A VS Code theme's appearance, from its uiTheme in the extension (vs, vs-dark, hc-black, hc-light).
export const vsAppearance = (uiTheme?: string): 'light' | 'dark' => (uiTheme === 'vs' || uiTheme === 'hc-light' ? 'light' : 'dark');

// A VS Code theme file with the files it `include`s merged under it (each include's colours first, its own over them).
export async function withIncludes(file: any, read: (path: string) => Promise<any>, depth = 0): Promise<any> {
  if (!file.include || depth > 3) return file;
  const base = await withIncludes(await read(file.include), read, depth + 1);
  return { ...base, ...file, colors: { ...base.colors, ...file.colors }, tokenColors: [...(Array.isArray(file.tokenColors) ? file.tokenColors : []), ...(Array.isArray(base.tokenColors) ? base.tokenColors : [])] };
}

function vsTokens(file: any): Tokens {
  const c = file.colors ?? {};
  const rules: { scopes: string[]; fg?: string }[] = (Array.isArray(file.tokenColors) ? file.tokenColors : []).map((r: any) => ({
    scopes: (Array.isArray(r.scope) ? r.scope : String(r.scope ?? '').split(',')).map((x: string) => x.trim()),
    fg: r.settings?.foreground,
  }));
  // The colour of the first scope, in order of preference, that a rule names exactly, else one it starts.
  const tok = (...want: string[]) =>
    want.map((w) => rules.find((r) => r.fg && r.scopes.includes(w))?.fg).find(Boolean) ??
    want.map((w) => rules.find((r) => r.fg && r.scopes.some((s) => s.startsWith(w + '.') || s.startsWith(w + ' ')))?.fg).find(Boolean);
  if (!c['editor.background'] && !rules.length) throw new Error("it has no colours of its own (it may only include another file)");
  const added = c['gitDecoration.addedResourceForeground'] ?? c['terminal.ansiGreen'];
  const deleted = c['gitDecoration.deletedResourceForeground'] ?? c['terminal.ansiRed'];
  const warning = c['editorWarning.foreground'] ?? c['terminal.ansiYellow'];
  const s = {
    'editor.background': c['editor.background'],
    'editor.foreground': c['editor.foreground'],
    'surface.background': c['sideBar.background'] ?? c['panel.background'] ?? c['editorWidget.background'],
    border: c['panel.border'] ?? c['editorGroup.border'] ?? c['sideBar.border'] ?? c['contrastBorder'] ?? c['input.border'],
    text: c['foreground'] ?? c['editor.foreground'],
    'text.muted': c['descriptionForeground'] ?? c['editorLineNumber.foreground'],
    'text.accent': c['textLink.foreground'] ?? c['focusBorder'] ?? c['button.background'],
    created: added,
    deleted,
    modified: c['gitDecoration.modifiedResourceForeground'] ?? c['terminal.ansiBlue'],
    warning,
    'search.match_background': c['editor.findMatchHighlightBackground'],
    'search.active_match_background': c['editor.findMatchBackground'],
    accents: [1, 2, 3].map((n) => c[`editorBracketHighlight.foreground${n}`]).filter(Boolean),
    syntax: Object.fromEntries(
      Object.entries({
        keyword: tok('keyword', 'keyword.control', 'storage.type', 'storage'),
        function: tok('entity.name.function', 'support.function', 'meta.function-call'),
        number: tok('constant.numeric', 'constant'),
        string: tok('string'),
        type: tok('entity.name.type', 'support.type', 'entity.name.class', 'support.class', 'storage.type'),
        comment: tok('comment'),
        tag: tok('entity.name.tag'),
        attribute: tok('meta.annotation', 'storage.type.annotation', 'meta.decorator', 'entity.name.function.decorator'),
        property: tok('variable.other.property', 'variable.other.object.property', 'support.variable.property', 'variable.other.member'),
        'variable.parameter': tok('variable.parameter'),
        'variable.special': tok('variable.language'),
      }).filter(([, v]) => v).map(([k, v]) => [k, { color: v }]),
    ),
  };
  return fromZed(s);
}

// A theme file added in Settings: every version kept, so its light and dark one can be picked.
export function fromZedFile(file: any, source: string): AppTheme {
  const t = fromZedFamily(file);
  const variants: Variant[] = (file.themes ?? []).filter((v: any) => v?.style).map((v: any) => ({ name: v.name, appearance: v.appearance === 'light' ? 'light' : 'dark', tokens: fromZed(v.style) }));
  const first = (a: string) => variants.find((v) => v.appearance === a)?.name ?? variants[0]?.name;
  return { ...t, source, variants, pick: { light: first('light'), dark: first('dark') } };
}
// The same theme with another version picked for light or dark.
export function pickVariant(t: AppTheme, mode: 'light' | 'dark', name: string): AppTheme {
  const v = t.variants?.find((x) => x.name === name);
  return v ? { ...t, [mode]: v.tokens, pick: { ...t.pick!, [mode]: name } } : t;
}

export const BUILTIN_THEMES: Record<string, AppTheme> = Object.fromEntries(Object.entries(ZED_BUILTIN).map(([k, f]) => [k, fromZedFamily(f)]));

// The CSS custom properties for a theme: each token as light-dark(light, dark).
// Text on the primary colour is white, as in most apps (Slack, Firefox, GitHub), in light and dark: the theme's colour
// darkened until white reads on it (One's light green would otherwise take black text).
function whiteOn(c: string | undefined): string | undefined {
  if (!rgb(c)) return c;
  for (let p = 1; p >= 0.3; p -= 0.05) {
    const m = p === 1 ? c! : mixHex(c!, '#000000', p);
    if (contrast('#ffffff', m) >= 4.5) return m;
  }
  return mixHex(c!, '#000000', 0.3);
}
export function themeProps(theme: AppTheme): Record<string, string> {
  const fix = (m: Record<string, string>) => (m['--primary'] ? { ...m, '--primary': whiteOn(opaque(m['--primary']))!, '--on-primary': '#ffffff' } : m);
  const t = { ...theme, light: fix(theme.light), dark: fix(theme.dark) };
  const keys = new Set([...Object.keys(t.light), ...Object.keys(t.dark)]);
  return Object.fromEntries([...keys].map((k) => [k, `light-dark(${t.light[k] ?? t.dark[k]}, ${t.dark[k] ?? t.light[k]})`]));
}
