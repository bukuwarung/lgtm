// Math drawn as GitHub draws it (MathJax there; KaTeX here, as MathML, which WebKit lays out: no fonts or CSS to ship):
// our placeholders (markdown.ts .math-tex), GitHub's <math-renderer> in comment HTML, and GitLab's .js-render-math.
// Each is drawn once (data-done); a formula KaTeX can't read shows its source in red, as GitHub shows it.
let lib: Promise<typeof import('katex').default> | undefined;
export async function renderMath(root: Element | null) {
  const todo = [...(root?.querySelectorAll<HTMLElement>(':is(.math-tex, math-renderer, .js-render-math):not([data-done])') ?? [])];
  if (!todo.length) return;
  lib ??= import('katex').then((m) => m.default);
  const katex = await lib;
  for (const el of todo) {
    if (el.dataset.done != null) continue;
    el.dataset.done = '';
    const gh = el.localName === 'math-renderer';
    const display = gh ? el.classList.contains('js-display-math') : el.matches('.math-tex') ? el.hasAttribute('data-display') : el.dataset.mathStyle === 'display';
    // GitHub's: the source with its $ or $$ round it, < > & escaped twice over.
    const tex = gh
      ? (el.textContent ?? '').trim().replace(/^\$\$?|\$\$?$/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
      : (el.dataset.tex ?? el.textContent ?? '');
    const html = katex.renderToString(tex, { displayMode: display, output: 'mathml', throwOnError: false });
    if (el.matches('.js-render-math')) {
      // GitLab's is a <code> or <pre>: the formula takes its place, not its code styling.
      const out = document.createElement('span');
      out.className = 'math-tex';
      out.dataset.done = '';
      if (display) out.dataset.display = '';
      out.innerHTML = html;
      el.replaceWith(out);
    } else el.innerHTML = html;
  }
}
