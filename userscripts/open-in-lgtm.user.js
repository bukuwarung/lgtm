// ==UserScript==
// @name         Open in LGTM
// @namespace    https://github.com/bukuwarung/lgtm
// @version      1.1.0
// @description  An "Open in LGTM" button on GitHub pull requests and GitLab merge requests (⌥L too): opens it in the LGTM app.
// @match        https://github.com/*
// @match        https://gitlab.com/*
// @grant        none
// @run-at       document-idle
// @license      MIT
// @homepageURL  https://greasyfork.org/scripts/611162-open-in-lgtm
// @downloadURL  https://update.greasyfork.org/scripts/611162/Open%20in%20LGTM.user.js
// @updateURL    https://update.greasyfork.org/scripts/611162/Open%20in%20LGTM.meta.js
// ==/UserScript==
// GitHub swaps pages without reloading, so the button is put back whenever a PR's header is drawn again.
(() => {
  const ID = 'open-in-lgtm';
  const link = () => {
    const lab = location.pathname.match(/^\/(.+?)\/-\/merge_requests\/(\d+)/); // gitlab.com/group/…/project/-/merge_requests/N
    if (lab) return `lgtm://${location.host}/${lab[1]}/pull/${lab[2]}`;
    const m = location.pathname.match(/^\/([^/]+)\/([^/]+)\/pull\/(\d+)/);
    return m && `lgtm://${m[1]}/${m[2]}/pull/${m[3]}`;
  };
  const place = () => {
    const href = link(), old = document.getElementById(ID);
    if (!href) return old?.remove();
    if (old?.getAttribute('href') === href && old.isConnected) return;
    old?.remove();
    // GitLab's merge request header, in its own button style
    const labRow = document.querySelector('.detail-page-header > .gl-flex');
    if (labRow) return labRow.prepend(Object.assign(document.createElement('a'), { id: ID, href, className: 'btn btn-default btn-md gl-button gl-h-fit', textContent: 'Open in LGTM', title: 'Open this merge request in LGTM (⌥L)' }));
    // The PR header's actions (Edit, Code), the older header's, else beside the title.
    const actions = document.querySelector('[class*="PageHeader-Actions"], .gh-header-actions');
    const title = document.querySelector('[class*="PageHeader-TitleArea"], .gh-header-title');
    if (!actions && !title) return;
    const a = Object.assign(document.createElement('a'), { id: ID, href, textContent: 'Open in LGTM', title: 'Open this pull request in LGTM (⌥L)' });
    a.style.cssText = [
      'display:inline-flex', 'align-items:center', 'height:32px', 'padding:0 12px', 'border-radius:6px', 'font-size:14px', 'font-weight:500',
      'text-decoration:none', 'white-space:nowrap', 'border:1px solid var(--button-default-borderColor-rest, var(--borderColor-default, #d1d9e0))',
      'background:var(--button-default-bgColor-rest, var(--bgColor-muted, #f6f8fa))', 'color:var(--button-default-fgColor-rest, var(--fgColor-default, #1f2328))',
    ].join(';');
    if (actions) {
      actions.classList.remove('d-none');
      actions.prepend(a);
    } else {
      a.style.marginLeft = '8px';
      title.append(a);
    }
  };
  new MutationObserver(place).observe(document.body, { childList: true, subtree: true });
  place();
  // ⌥L, outside text fields
  addEventListener('keydown', (e) => {
    if (!e.altKey || e.metaKey || e.ctrlKey || e.code !== 'KeyL' || e.target.closest?.('input, textarea, [contenteditable="true"]')) return;
    const href = link();
    if (href) (e.preventDefault(), (location.href = href));
  });
})();
