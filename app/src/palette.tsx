import { guideOn, learnFromHistory } from './reviewguide.ts';
import type { ComponentChildren } from 'preact';
import { browseOrgs, getMyTeams, gistId, numRef, prWebUrl, pushedNow, searchPRs } from './github.ts';
import { useEffect, useRef, useState } from 'preact/hooks';
import { fileLabel } from './files.ts';
import type { QueueItem } from './github.ts';
import { composing, faceOf, knownRepos, knownUpdate, offerUpdate, recentPRs, repoLabel, shownName, teamLabel, term, useRecentPRs, viewAs } from './platform.ts';
import { Octicon } from './tags.tsx';
import { ACTIONS, keyLabel, readBindings } from './keys.ts';
import { isPerson, toPerson } from './person.tsx';
import SETTINGS from 'virtual:settings-index';

// The words of the site on show: GitHub's PRs and teams, or GitLab's MRs and groups (the avatar's menu; switching reloads).
const T = term();

// Go to: a PR in your queue, or within the open PR a file or anything in its index (comments, checks, threads).
// Index entries are read from the page and clicked, so they jump exactly like the index does.
type Entry = { kind: string; label: string; sub: string; run: () => void; keep?: boolean }; // keep: the list stays open
// Your teams (Browse's), asked once the box first opens (github.ts keeps them a day).
let myTeams: string[] = [];
const browse = (pick: string) => dispatchEvent(new CustomEvent('lgtm:browse-pick', { detail: pick })); // main.tsx: the Browse tab on it

function entries(queue: QueueItem[]): Entry[] {
  const here = location.hash.slice(1);
  const recent = recentPRs().filter((r) => `/${r.repo}/pull/${r.n}` !== here).map((r) => ({
    kind: 'Recent',
    label: r.title,
    sub: `${repoLabel(r.repo)}#${r.n} · ${shownName(r.author)}`,
    run: () => (location.hash = `/${r.repo}/pull/${r.n}`),
  }));
  // Pushed branches with no PR yet (main.tsx PushedBranches): open one from here.
  const pushed = pushedNow.map((p) => ({ kind: `New ${term(p.repo).PR}`, label: p.branch, sub: `${repoLabel(p.repo)} · into ${p.base}`, run: () => dispatchEvent(new CustomEvent('lgtm:new-pr', { detail: p })) }));
  const seen = new Set(recentPRs().map((r) => `${r.repo}#${r.n}`));
  const prs = queue.filter((i) => !seen.has(`${i.repo}#${i.number}`)).map((i) => ({
    kind: `${T.PR}`,
    label: i.title,
    sub: `${repoLabel(i.repo)}#${i.number} · ${shownName(i.author, i.repo)}`,
    run: () => (location.hash = `/${i.repo}/pull/${i.number}`),
  }));
  // People: whoever opened, is assigned, asked or reviewed a PR in your queue or one you opened lately: their page.
  const people = new Map<string, Entry>();
  const person = (login: string, repo: string) =>
    isPerson(login) && !people.has(login) && ((name) => people.set(login, { kind: 'Person', label: name === login ? `@${login}` : name, sub: name === login ? '' : `@${login}`, run: () => toPerson(login, repo)(new Event('go')) }))(shownName(login, repo));
  for (const i of queue) for (const l of [i.author, ...i.assignees, ...i.pendingReviewers, ...(i.reviewedBy ?? [])]) person(l, i.repo);
  for (const r of recentPRs()) person(r.author, r.repo);
  // Repos lgtm has seen and your teams: the Browse tab on them, as its switcher does.
  const repos = knownRepos().map((r) => ({ kind: 'Repo', label: repoLabel(r), sub: `Browse ${r}`, run: () => browse('repo:' + r) }));
  const teams = myTeams.map((t) => ({ kind: T.Team, label: teamLabel(t, myTeams), sub: `Browse ${t}`, run: () => browse(t) }));
  // The index's rows, by their words: a row that starts with an avatar or an icon has its name further in (its first
  // text alone left people and checks blank). A row with no words isn't one to go to.
  const text = (e?: Element | null) => e?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const index = [...document.querySelectorAll<HTMLElement>('.ix-item')].map((el) => {
    const head = el.closest('.ix-sec')?.querySelector('summary');
    return {
      kind: head?.firstChild?.textContent?.trim() || text(head).replace(/\s*\d+$/, ''),
      label: el.querySelector('.ix-label')?.firstChild?.textContent?.trim() || text(el.querySelector('.ix-label')) || text(el),
      sub: text(el.querySelector('.ix-sub')),
      run: () => el.click(),
    };
  }).filter((e) => e.label);
  // Files from the page itself (there even with the index hidden).
  const files = [...document.querySelectorAll<HTMLElement>('[id^="f-"]')].map((el) => {
    const path = el.id.slice(2);
    return { kind: 'File', label: fileLabel(path), sub: path, run: () => el.scrollIntoView() };
  });
  // What the keys do, by name, each with its key (Settings → Shortcuts): on a PR all of them (review.tsx runs one picked
  // here as its key would, lgtm:act); elsewhere Browse. Not the one that needs the mouse (usages).
  const keys = readBindings(localStorage.getItem('shortcuts') ?? '{}');
  const onPR = !!document.querySelector('main > .file, .bar-actions');
  const actions = ACTIONS.filter(([a]) => a !== 'usages' && (onPR || a === 'browse')).map(([a, label]) => ({
    kind: 'Action',
    label,
    sub: keys[a] ? keyLabel(keys[a]) : '',
    run: () => dispatchEvent(onPR ? new CustomEvent('lgtm:act', { detail: a }) : new Event('lgtm:browse')),
  }));
  const home = { kind: 'Action', label: 'Home', sub: '⇧⌘H', run: () => dispatchEvent(new CustomEvent('lgtm:menu', { detail: 'home' })) }; // the start page
  const v = knownUpdate(); // a newer LGTM: the top bar's Update, here too
  const update = v ? [{ kind: 'Action', label: `Update LGTM to ${v}`, sub: '', run: () => offerUpdate(v) }] : [];
  // Settings → Coding agents → Learn your review guide: from your past reviews, at once (it says when it's done).
  const guide = guideOn() ? [{ kind: 'Action', label: 'Learn your review guide from your past reviews', sub: '', run: () => void learnFromHistory().catch((e: Error) => dispatchEvent(new CustomEvent('lgtm:toast', { detail: { text: `Couldn't update your review guide: ${e.message}` } }))) }] : [];
  // Settings' switches: opens its section at it, flashing.
  const fill = (s: string) => s.replace(/\$\{T\.(\w+)\}/g, (_, w) => (T as Record<string, string>)[w]);
  const settings = SETTINGS.map(([k, label, sec]) => ({ kind: 'Setting', label: fill(label), sub: sec ? `Settings → ${fill(sec)}` : 'Settings', run: () => showSetting(k) }));
  return [...pushed, ...recent.slice(0, 8), home, ...update, ...files, ...index, ...recent.slice(8), ...prs, ...people.values(), ...teams, ...repos, ...actions, ...guide, ...settings]; // the latest few first, as a browser's box has them
}

// Settings at a switch: its section picked (lgtm:settings-show), scrolled to and flashed, once Settings is on show.
function showSetting(k: string) {
  location.hash = '/settings';
  let tries = 0;
  const go = () => {
    const el = document.getElementById('flag-' + k);
    if (!el) return void (tries++ < 40 && setTimeout(go, 50));
    dispatchEvent(new CustomEvent('lgtm:settings-show', { detail: el }));
    requestAnimationFrame(() => (el.scrollIntoView({ block: 'center' }), el.classList.remove('flash'), void el.offsetWidth, el.classList.add('flash')));
  };
  go();
}

// A row's kind as an icon (its name on hover): a file, a PR, an action, a section of the index…
const KIND_ICON: Record<string, string> = { Setting: 'gear', Repo: 'repo', Team: 'people', Group: 'people', Search: 'search', Open_: 'git-pull-request', Draft: 'git-pull-request-draft', Closed: 'git-pull-request-closed', Merged: 'git-merge', File: 'file', Recent: 'history', Action: 'command-palette', Open: 'link-external', Person: 'person', Reviewers: 'person', Assignees: 'person', Conversation: 'comment-discussion', Checks: 'dot-fill', Files: 'file', Labels: 'tag', Milestone: 'milestone', Commits: 'git-commit' };
const kindIcon = (k: string) => KIND_ICON[k] ?? (/^New /.test(k) ? 'plus' : /^(PR|MR)$/.test(k) ? 'git-pull-request' : 'dot-fill');

// Every word of the query, in any order, somewhere in the entry.
export const matches = (q: string, text: string) => q.toLowerCase().split(/\s+/).every((w) => text.toLowerCase().includes(w));

// The top bar's one box: type to go to a PR in your queue or within the open PR, or paste a PR link to open it.
// ⌘K (and ⌘L in the app) puts the cursor in it.
// `end`: what sits at the box's right end, as Safari has reload in its address bar (refresh).
export function CommandBar({ queue, parse, end }: { queue: () => QueueItem[]; parse: (s: string) => { repo: string; n: number } | null; end?: ComponentChildren }) {
  const [list, setList] = useState<Entry[] | null>(null); // open while not null
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  // Where you are, as Safari's bar shows the site: on a PR, its address (repo#n) at rest, and its link on focus,
  // selected (⌘C copies it; typing searches).
  const [route, setRoute] = useState(location.hash);
  useEffect(() => {
    const moved = () => setRoute(location.hash);
    addEventListener('hashchange', moved);
    return () => removeEventListener('hashchange', moved);
  }, []);
  const here = parse(route);
  const url = here ? prWebUrl(here.repo, here.n) : '';
  const atHere = !!url && q === url; // the link on show, not a search
  // Its author's face where Safari shows the site's icon (the PR mark until lgtm has the PR).
  const author = useRecentPRs().find((r) => here && r.repo === here.repo && r.n === here.n)?.author;
  // GitHub's PRs with the words typed (Search GitHub for…): null till asked, 'busy' while asking, a message when it failed.
  const [hits, setHits] = useState<{ q: string; list: Entry[] | 'busy' | string } | null>(null);
  const searchGitHub = (words: string) => {
    setHits({ q: words, list: 'busy' });
    setSel(0);
    searchPRs(words, browseOrgs()).then(
      (l) => setHits((h) => h?.q === words ? { q: words, list: l.map((p) => ({ kind: p.state === 'open' ? 'Open_' : p.state[0].toUpperCase() + p.state.slice(1), label: p.title, sub: `${repoLabel(p.repo)}#${p.n} · ${shownName(p.author, p.repo)}`, run: () => (location.hash = `/${p.repo}/pull/${p.n}`) })) } : h),
      (e) => setHits((h) => h?.q === words ? { q: words, list: `Couldn't search GitHub: ${e.message}` } : h),
    );
  };
  const open = () => {
    if (!myTeams.length) getMyTeams().then((t) => ((myTeams = t), setList((l) => l && entries(queue()))), () => {}); // the list again, with them
    setList(entries(queue()));
    setSel(0);
    if (url && !q) {
      setQ(url);
      setTimeout(() => input.current?.select());
    }
  };
  const close = () => {
    setList(null);
    setQ('');
    input.current?.blur();
  };
  useEffect(() => {
    const focus = () => (input.current?.focus(), input.current?.select());
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && !e.defaultPrevented) { // a comment box's ⌘K is "link"
        e.preventDefault();
        focus();
      }
    };
    addEventListener('keydown', onKey);
    addEventListener('lgtm:palette', focus);
    return () => (removeEventListener('keydown', onKey), removeEventListener('lgtm:palette', focus));
  }, []);
  const pr = atHere ? null : parse(q);
  const shown = !list
    ? []
    : [
        ...(!atHere && gistId(q) ? [{ kind: 'Open', label: 'Gist', sub: gistId(q)!.slice(0, 8), run: () => (location.hash = `/gist/${gistId(q)}`) }] : []),
        // @login: their page, for someone not among the people above.
        ...(!atHere && ((l) => l && !list.some((e) => e.kind === 'Person' && (e.sub || e.label).toLowerCase() === q.trim().toLowerCase()))(q.trim().match(/^@([\w.-]+)$/)?.[1]) ? [{ kind: 'Person', label: `${q.trim()}'s page`, sub: `Their open ${T.PR}s and reviews`, run: () => toPerson(q.trim().slice(1))(new Event('go')) }] : []),
        ...(pr ? [{ kind: 'Open', label: `${repoLabel(pr.repo)}${numRef(pr.repo, pr.n)}`, sub: `${term(pr.repo).PR} from the link`, run: () => (location.hash = `/${pr.repo}/pull/${pr.n}`) }] : []),
        ...(pr || (!atHere && gistId(q)) ? [] : list.filter((e) => atHere || matches(q, `${e.kind} ${e.label} ${e.sub}`)).slice(0, 50)),
        // Past what lgtm has: GitHub's PRs with these words, open or not, in the orgs lgtm knows (GitHub only).
        ...(!atHere && !pr && !viewAs() && q.trim().length > 1 && !q.trim().startsWith('@') && browseOrgs().length
          ? [{ kind: 'Search', label: `Search GitHub for “${q.trim()}”`, sub: `Open, closed and merged ${T.PR}s`, keep: true, run: () => searchGitHub(q.trim()) }]
          : []),
      ];
  const found = hits && hits.q === q.trim() ? hits.list : null;
  const rows: Entry[] = Array.isArray(found) ? found : found ? [] : shown;
  const go = (e?: Entry) => {
    if (!e) return;
    if (!e.keep) close();
    e.run();
  };
  return (
    <div class="cmd">
      <svg class="cmd-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" stroke-width="1.6" />
        <path d="M11 11l3.5 3.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
      </svg>
      {!q && <kbd class="cmd-kbd">⌘K</kbd>}
      <input
        ref={input}
        value={q}
        placeholder={here ? '' : `Go to a ${T.PR}, file or thread, do an action, or paste a ${T.PR} link`}
        aria-label={`Go to, or open a ${T.PR} link`}
        onFocus={open}
        onBlur={() => setTimeout(() => (setList(null), setQ((v) => (v === url ? '' : v))), 150)}
        onInput={(e) => (setQ(e.currentTarget.value), setSel(0), list || open())}
        onKeyDown={(e) => {
          if (composing(e)) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setSel((s) => (s + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % Math.max(rows.length, 1));
          } else if (e.key === 'Enter') go(rows[sel]);
          else if (e.key === 'Escape') close();
        }}
      />
      {here && !q && (
        // At rest on a PR: its address, centred as Safari centres the site (focus hides it for the link).
        <span class="cmd-here" aria-hidden="true">
          {author ? <img class="cmd-face" src={faceOf(author, 32)} alt="" /> : <Octicon name="git-pull-request" />}
          <span class="cmd-repo">{repoLabel(here.repo)}</span>
          <span class="cmd-num">{numRef(here.repo, here.n)}</span>
        </span>
      )}
      {end && <span class="cmd-end">{end}</span>}
      {list && (
        <ul class="cmd-list" role="listbox">
          {rows.map((e, k) => (
            <li
              key={k}
              class={k === sel ? 'on' : ''}
              onMouseEnter={() => setSel(k)}
              onMouseDown={(ev) => (ev.preventDefault(), go(e))}
              ref={(el) => void (k === sel && el?.scrollIntoView({ block: 'nearest' }))}
            >
              <span class="pal-kind" title={e.kind.replace(/_$/, '')} aria-label={e.kind.replace(/_$/, '')}><Octicon name={kindIcon(e.kind)} /></span>
              <span class="pal-label">{e.label}</span>
              {e.kind === 'Action' ? e.sub && <kbd class="pal-key">{e.sub}</kbd> : e.sub && <span class="pal-sub">{e.sub}</span>}
            </li>
          ))}
          {typeof found === 'string' ? <li class="pal-none">{found === 'busy' ? 'Searching GitHub…' : found}</li> : !rows.length && <li class="pal-none">{found ? `No ${T.PR}s on GitHub match` : q ? 'Nothing matches' : 'Nothing to go to yet'}</li>}
        </ul>
      )}
    </div>
  );
}
