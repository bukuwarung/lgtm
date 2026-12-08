// Map files (.geojson, .topojson) as GitHub draws them: their features on a map (OpenStreetMap's tiles), a changed
// file's added features green, removed ones red and dashed, unchanged blue. A click shows a feature's properties and,
// for one in the diff, comments on its lines. Loaded (with Leaflet) only for a PR with a map file in it.
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { feature } from 'topojson-client';
import type { Feature, GeoJsonObject } from 'geojson';
import { jsonLines, type J } from './richfiles.ts';

const features = (text: string): Feature[] => {
  const j = JSON.parse(text);
  if (j.type === 'Topology')
    return Object.values(j.objects).flatMap((o) => ((f) => ('features' in f ? f.features : [f]))(feature(j, o as any) as any)) as Feature[];
  if (j.type === 'FeatureCollection') return j.features;
  if (j.type === 'Feature') return [j];
  return [{ type: 'Feature', geometry: j, properties: {} }];
};
const key = (f: Feature) => JSON.stringify([f.geometry, f.properties ?? {}]);
const COLOUR = { added: '#1a7f37', removed: '#cf222e', same: '#0969da' };

// comment: on the head's lines start..end, for a feature whose lines are in the diff (can); unset where none can be.
export function showMap(el: HTMLElement, was: string | null, now: string | null, comment?: { can(start: number, end: number): boolean; go(start: number, end: number): void }) {
  const old = was ? features(was) : [], neu = now ? features(now) : [];
  const oldKeys = new Set(old.map(key)), newKeys = new Set(neu.map(key));
  let at: J[] = [];
  try {
    at = (now && jsonLines(now).keys?.features?.items) || [];
  } catch {}
  const map = L.map(el, { scrollWheelZoom: false }); // the page scrolls past it; its buttons and a pinch zoom
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(map);
  const group = L.featureGroup().addTo(map);
  const popup = (f: Feature, state: keyof typeof COLOUR, i?: number) => {
    const box = document.createElement('div');
    box.className = 'map-pop';
    box.append(Object.assign(document.createElement('b'), { textContent: state === 'added' ? 'Added' : state === 'removed' ? 'Removed' : 'Unchanged' }));
    const props = Object.entries(f.properties ?? {});
    if (props.length) {
      const t = document.createElement('table');
      for (const [k, v] of props) {
        const tr = t.insertRow();
        tr.insertCell().textContent = k;
        tr.insertCell().textContent = typeof v === 'string' ? v : JSON.stringify(v);
      }
      box.append(t);
    }
    const span = i != null ? at[i] : undefined;
    if (comment && span && comment.can(span.s, span.e)) {
      const b = Object.assign(document.createElement('button'), { textContent: span.s === span.e ? `Comment on line ${span.s}` : `Comment on lines ${span.s}–${span.e}` });
      b.onclick = () => (map.closePopup(), comment.go(span.s, span.e));
      box.append(b);
    }
    return box;
  };
  const add = (f: Feature, state: keyof typeof COLOUR, i?: number) => {
    const style = { color: COLOUR[state], weight: 2, fillOpacity: 0.2, dashArray: state === 'removed' ? '5 4' : undefined };
    const layer = L.geoJSON(f as GeoJsonObject, { style: () => style, pointToLayer: (_, ll) => L.circleMarker(ll, { radius: 6, ...style }) })
      .bindPopup(() => popup(f, state, i))
      .addTo(group);
    if (!/Point/.test(f.geometry?.type ?? '')) layer.bringToBack(); // areas and lines under the points, which stay clickable
  };
  old.forEach((f) => !newKeys.has(key(f)) && add(f, 'removed'));
  neu.forEach((f, i) => add(f, oldKeys.has(key(f)) || !was ? 'same' : 'added', i));
  const b = group.getBounds();
  if (b.isValid()) map.fitBounds(b, { padding: [24, 24], maxZoom: 16 });
  else map.setView([0, 0], 2);
  return {
    counts: { added: neu.filter((f) => was && !oldKeys.has(key(f))).length, removed: old.filter((f) => !newKeys.has(key(f))).length },
    dispose: () => map.remove(),
  };
}
