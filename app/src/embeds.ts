// Maps and 3D models in Markdown (```geojson, ```topojson, ```stl), as GitHub draws them in comments, descriptions and
// .md files: markdown.ts's placeholders (or GitHub's own HTML for one), drawn with maps.ts or models.ts, each loaded
// only when a page has one. Drawn ones are disposed once gone from the page (a WebGL view each is a scarce thing).
const live = new Map<HTMLElement, () => void>();
export function drawEmbeds(root: ParentNode) {
  for (const pre of root.querySelectorAll<HTMLElement>('pre[lang="geojson"], pre[lang="topojson"], pre[lang="stl"]')) {
    const box = Object.assign(document.createElement('div'), { className: 'md-embed' });
    box.dataset.kind = pre.getAttribute('lang')!;
    box.dataset.code = pre.textContent ?? '';
    (pre.closest('section[data-type]') ?? pre).replaceWith(box);
  }
  for (const [el, dispose] of live) if (!el.isConnected) dispose(), live.delete(el);
  for (const el of root.querySelectorAll<HTMLElement>('.md-embed[data-code]:not([data-done])')) {
    el.dataset.done = '1';
    const code = el.dataset.code!, stl = el.dataset.kind === 'stl';
    const drawn = stl
      ? import('./models.ts').then((m) => (el.classList.add('model-pair'), m.showModels(el, [{ label: '', bytes: new TextEncoder().encode(code).buffer as ArrayBuffer }]).dispose))
      : import('./maps.ts').then((m) => (el.classList.add('map-embed'), m.showMap(el, null, code).dispose));
    drawn.then(
      (dispose) => (el.isConnected ? live.set(el, dispose) : dispose()),
      (e: Error) => (el.classList.add('mermaid-error'), (el.textContent = `Couldn't draw this ${stl ? '3D model' : 'map'}: ${e.message}`)),
    );
  }
}
