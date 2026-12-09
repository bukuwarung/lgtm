// 3D models (.stl) as GitHub draws them: turned, moved and zoomed with the mouse, solid or wireframe. A changed model's
// two versions side by side, their cameras moving together. Loaded (with three.js) only for a PR with a model in it.
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export function showModels(el: HTMLElement, models: { label: string; bytes: ArrayBuffer }[]) {
  const loader = new STLLoader();
  const geos = models.map((m) => {
    const g = loader.parse(m.bytes);
    g.computeVertexNormals();
    g.center();
    g.computeBoundingSphere();
    return g;
  });
  const r = Math.max(1e-6, ...geos.map((g) => g.boundingSphere?.radius ?? 1)); // one scale for both, so a change in size shows
  const views = models.map((m, i) => {
    const fig = document.createElement('figure');
    if (models.length > 1) fig.append(Object.assign(document.createElement('figcaption'), { textContent: m.label }));
    el.append(fig);
    const mat = new THREE.MeshStandardMaterial({ color: 0x8c959f, metalness: 0.05, roughness: 0.65, flatShading: true });
    const mesh = new THREE.Mesh(geos[i], mat);
    mesh.rotation.x = -Math.PI / 2; // STL is Z-up
    const camera = new THREE.PerspectiveCamera(40, 4 / 3, r / 100, r * 100);
    camera.position.set(r * 1.5, r * 1.1, r * 2.1);
    camera.add(new THREE.DirectionalLight(0xffffff, 1.6));
    const scene = new THREE.Scene();
    scene.add(mesh, camera, new THREE.HemisphereLight(0xffffff, 0x606060, 1.4));
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(devicePixelRatio);
    fig.append(renderer.domElement);
    const controls = new OrbitControls(camera, renderer.domElement);
    return { fig, mat, scene, camera, renderer, controls };
  });
  const draw = () => views.forEach((v) => v.renderer.render(v.scene, v.camera));
  // One moved, the other follows.
  let syncing = false;
  for (const v of views)
    v.controls.addEventListener('change', () => {
      if (!syncing) {
        syncing = true;
        for (const o of views)
          if (o !== v) o.camera.position.copy(v.camera.position), o.camera.quaternion.copy(v.camera.quaternion), o.controls.target.copy(v.controls.target), o.controls.update();
        syncing = false;
      }
      draw();
    });
  let frame = 0;
  const ro = new ResizeObserver(() => (cancelAnimationFrame(frame), (frame = requestAnimationFrame(fit)))); // after layout: resizing in its callback loops
  const fit = () => {
    for (const v of views) {
      const w = v.fig.clientWidth, h = Math.round(Math.min(440, w * 0.75));
      if (!w) continue; // not laid out (off-screen, folded): sized once it is
      v.renderer.setSize(w, h);
      v.camera.aspect = w / h;
      v.camera.updateProjectionMatrix();
    }
    draw();
  };
  ro.observe(el);
  for (const v of views) ro.observe(v.fig); // stacked or side by side, a model's width changes, not the box's
  return {
    wireframe(on: boolean) {
      for (const v of views) v.mat.wireframe = on;
      draw();
    },
    dispose() {
      ro.disconnect(), cancelAnimationFrame(frame);
      for (const v of views) v.controls.dispose(), v.renderer.dispose(), v.mat.dispose(), v.fig.remove();
      geos.forEach((g) => g.dispose());
    },
  };
}
