import { useEffect, useState } from 'preact/hooks';
import type { AgentId } from './agents.ts';

// Each account's own data lives under its name (a GitHub login, or a GitLab one as login@host), so switching accounts
// (the avatar) never mixes them: unsent drafts, what you'd seen of a PR, Claude session links, the PR list's team and
// its cached copy, the bell, PRs opened lately, files marked viewed on GitLab, and the saved PR copies. Settings are
// shared. Set once signed in (main.tsx); anything stored without an account moves to it: data from before this
// existed, and a Claude link taken from the address before sign-in (so it's the newer one).
const OWN = /^(dismissedPRs$|closeTold:|drafts:|visit:|claudeFrom:|team$|repliesDone$|notices$|qaSeen:|recent$|queueCache$|glViewed:|agentRuns$|agentLooked$|threadCheck:|kept:|readSaved$|reviewGuide$|reviewGuideFrom$|reviewGuidePrev$|reviewGuideOffered$)/;
let account = '';
// The account of last time, per site (GitHub's, or a GitLab host's): the next launch starts as it.
const lastKey = () => (viewAs() ? `lastLogin:${viewAs()}` : 'lastLogin');
export const lastLogin = () => {
  try {
    return localStorage.getItem(lastKey()) ?? '';
  } catch {
    return '';
  }
};
export const own = (key: string) => (account && OWN.test(key) ? `@${account}/${key}` : key);
// The lines lgtm kept out of sight ("less to read") in each PR I submitted a review on, by "owner/repo#n": the latest
// review's count, so reviewing a PR again doesn't count it twice. For the start page.
export const readSaved = (): Record<string, number> => {
  try {
    return JSON.parse(localStorage.getItem(own('readSaved')) ?? '{}');
  } catch {
    return {};
  }
};
// Lines as reading time, at a careful review's pace: about 400 lines an hour (code-review studies put it at 200-500).
// ponytail: one pace for code and comments alike.
export const readTime = (lines: number) => {
  const min = Math.round((lines / 400) * 60);
  return min < 60 ? `${Math.max(1, min)} min` : `${Math.round(min / 60)} hour${Math.round(min / 60) === 1 ? '' : 's'}`;
};
export const noteReadSaved = (pr: string, lines: number) => {
  try {
    localStorage.setItem(own('readSaved'), JSON.stringify({ ...readSaved(), [pr]: lines }));
  } catch {}
};
export function setAccount(login: string) {
  account = login;
  if (!login) return;
  try {
    localStorage.setItem(lastKey(), login); // the next launch starts as it, before GitHub (or GitLab) confirms (main.tsx)
    for (const k of Object.keys(localStorage)) if (k.startsWith('queueCache:')) localStorage.removeItem(k); // per site, before accounts kept it
    for (const k of Object.keys(localStorage)) {
      if (!OWN.test(k)) continue;
      localStorage.setItem(own(k), localStorage.getItem(k)!);
      localStorage.removeItem(k);
    }
  } catch {
    // stays where it was
  }
}

// The page is served by bin/lgtm.mjs on a fixed 127.0.0.1 port, so localStorage persists drafts across runs.
// "owner/repo" as lgtm shows it: just the repo's name, unless two owners in sight (the PR list, PRs opened lately) have a
// repo of that name. ponytail: a clash learned after something drew keeps its short name until it draws again.
const owners = new Map<string, Set<string>>();
export function knowRepos(full: string[]) {
  for (const f of full) {
    const i = f.lastIndexOf('/');
    owners.set(f.slice(i + 1), (owners.get(f.slice(i + 1)) ?? new Set()).add(f.slice(0, i)));
  }
}
// The repos lgtm has seen this run (the lists, recently viewed), owner/name or GitLab's host/path.
export const knownRepos = () => [...owners].flatMap(([name, set]) => [...set].map((o) => `${o}/${name}`)).sort();
// GitLab's repos are "host/group/…/project": the name is the last part.
export const repoLabel = (full: string) => ((owners.get(full.slice(full.lastIndexOf('/') + 1))?.size ?? 0) > 1 ? full : full.slice(full.lastIndexOf('/') + 1) || full);

// PRs opened lately, newest first, kept across launches (the clock by Back, the start page, ⌘K): the last 30.
export type RecentPR = { repo: string; n: number; title: string; author: string; state?: 'merged' | 'closed' | 'draft'; at: number };
export function recentPRs(): RecentPR[] {
  try {
    const list: RecentPR[] = JSON.parse(localStorage.getItem(own('recent')) ?? '[]');
    knowRepos(list.map((r) => r.repo));
    return list;
  } catch {
    return [];
  }
}
export function rememberPR(p: Omit<RecentPR, 'at'>) {
  try {
    const list = [{ ...p, at: Date.now() }, ...recentPRs().filter((r) => r.repo !== p.repo || r.n !== p.n)].slice(0, 30);
    localStorage.setItem(own('recent'), JSON.stringify(list));
    dispatchEvent(new Event('lgtm:recent'));
  } catch {
    // not kept
  }
}
export function useRecentPRs() {
  const [list, setList] = useState(recentPRs);
  useEffect(() => {
    const h = () => setList(recentPRs());
    addEventListener('lgtm:recent', h);
    return () => removeEventListener('lgtm:recent', h);
  }, []);
  return list;
}

// What takes a fetch and rarely changes (teams, people's names and emails, required checks, emoji…), kept across
// launches per account until `ttl` passes: asked once at a time, and the stale copy used if asking fails. Expired
// entries are swept once a launch.
const keptNow = new Map<string, Promise<unknown>>();
let swept = false;
export const DAY = 86_400_000;
export function kept<T>(key: string, load: () => Promise<T>, ttl = DAY): Promise<T> {
  const k = own(`kept:${key}`);
  if (!swept) {
    swept = true;
    for (const x of Object.keys(localStorage))
      if (/^(myTeams|codeowners:)/.test(x)) localStorage.removeItem(x); // the day cache before this one
      else if (/(^|\/)kept:/.test(x)) try { if (JSON.parse(localStorage.getItem(x)!).until < Date.now()) localStorage.removeItem(x); } catch { localStorage.removeItem(x); }
  }
  let c: { until: number; v: T } | null = null;
  try {
    c = JSON.parse(localStorage.getItem(k) ?? 'null');
  } catch {}
  if (c && c.until > Date.now()) return Promise.resolve(c.v);
  if (!keptNow.has(k))
    keptNow.set(k, load().then(
      (v) => {
        try {
          localStorage.setItem(k, JSON.stringify({ until: Date.now() + ttl, v }));
        } catch {}
        return v;
      },
      (e) => (c ? c.v : Promise.reject(e)),
    ).finally(() => keptNow.delete(k)));
  return keptNow.get(k) as Promise<T>;
}

// Settings → About: everything kept dropped (every account's), and lgtm reloaded to ask afresh.
export const forgetKept = () => {
  for (const x of Object.keys(localStorage)) if (/(^|\/)kept:/.test(x)) localStorage.removeItem(x);
  location.reload();
};

export const storage = {
  get: async <T>(key: string): Promise<T | undefined> => {
    const v = localStorage.getItem(own(key));
    return v == null ? undefined : JSON.parse(v);
  },
  set: async (key: string, value: unknown) => {
    localStorage.setItem(own(key), JSON.stringify(value));
    dispatchEvent(new Event('lgtm:storage')); // the PR list shows unsent comments
  },
  remove: async (key: string) => {
    localStorage.removeItem(own(key));
    dispatchEvent(new Event('lgtm:storage'));
  },
};

// The last-loaded copy of recently opened PRs (IndexedDB: diffs can outgrow localStorage), so a PR shows at once
// and refreshes behind. Keeps the 30 most recent; any failure just means no copy.
const PR_CACHE_SIZE = 30;
let cacheDb: Promise<IDBDatabase> | undefined;
const openCache = () =>
  (cacheDb ??= new Promise((ok, no) => {
    const r = indexedDB.open('lgtm', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('prs');
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  }));
const done = <T>(r: IDBRequest<T>) => new Promise<T>((ok, no) => ((r.onsuccess = () => ok(r.result)), (r.onerror = () => no(r.error))));
export const prCache = {
  async get<T>(key: string): Promise<{ v: T; at: number } | undefined> {
    try {
      return await done((await openCache()).transaction('prs').objectStore('prs').get(`@${account}/${key}`));
    } catch {
      return undefined;
    }
  },
  async set(key: string, v: unknown) {
    try {
      const store = (await openCache()).transaction('prs', 'readwrite').objectStore('prs');
      store.put({ v, at: Date.now() }, `@${account}/${key}`);
      const [keys, rows] = await Promise.all([done(store.getAllKeys()), done(store.getAll())]);
      const old = keys.map((k, i) => [k, rows[i].at] as const).sort((a, b) => b[1] - a[1]).slice(PR_CACHE_SIZE);
      for (const [k] of old) store.delete(k);
    } catch {}
  },
};

// Inside the macOS app (desktop/, Tauri) the page reaches the CLIs through app commands instead of the local server.
export const isDesktop = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
if (isDesktop) document.documentElement.classList.add('desktop'); // styles for the app's own window (top bar)
// As a Mac window's toolbar does, the top bar dims while another window is in front (the window's own focus: the page
// gets no blur when the app opens behind another). Full screen hides the traffic lights, so the bar gives back their room.
if (isDesktop)
  void import('@tauri-apps/api/window').then(({ getCurrentWindow }) => {
    const w = getCurrentWindow();
    const html = document.documentElement.classList;
    void w.isFocused().then((on) => html.toggle('inactive', !on));
    void w.onFocusChanged(({ payload }) => html.toggle('inactive', !payload));
    const full = async () => void html.toggle('fullscreen', await w.isFullscreen());
    void full();
    void w.onResized(full);
    // The window opens hidden (tauri.conf.json): shown once the page has drawn, in its theme, so it never flashes white.
    setTimeout(() => void w.show(), 30);
    // macOS → Accessibility → Display, which the page can't read itself (commands.rs display_prefs): asked now and each
    // time the window comes back, as that's when the setting may have changed.
    const prefs = () =>
      command<{ contrast: boolean; transparency: boolean; color: boolean }>('display_prefs').then((p) => {
        html.toggle('a11y-solid', p.transparency); // no glass (main.tsx)
        html.toggle('a11y-shapes', p.color); // signs and lines where colour alone said it
        dispatchEvent(new Event('lgtm:display'));
      }, () => {});
    void prefs();
    void w.onFocusChanged(({ payload }) => payload && void prefs());
  });

// No autocorrect or auto-capitals in any text field (macOS rewrites code, logins and paths otherwise); one-line fields
// skip spell-check too, comment boxes keep its underlines. Set on focus, so fields added later are covered.
if (typeof window !== 'undefined')
  addEventListener('focusin', (e) => {
    const el = e.target;
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
    el.setAttribute('autocorrect', 'off');
    el.setAttribute('autocapitalize', 'off');
    if (el instanceof HTMLInputElement) el.spellcheck = false;
  });
const invoke = async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => (await import('@tauri-apps/api/core')).invoke<T>(cmd, args);
// Tauri rejects with the command's error string; make it an Error like the web path's.
// The menu bar's review actions: each one's key and whether it applies here (desktop/src-tauri commands.rs menu_keys).
export const menuKeys = (items: { id: string; key: string | null; on: boolean }[]) => (isDesktop ? command('menu_keys', { items }).catch(() => {}) : Promise.resolve());
export const command = <T>(cmd: string, args?: Record<string, unknown>): Promise<T> =>
  invoke<T>(cmd, args).catch((e) => {
    // Tauri's refusal of a command missing from build.rs or the capabilities: callers that read any failure as "no"
    // would hide it, so it goes to the error log (Copy Diagnostics).
    if (/^(Command )?\S+ not (allowed|found)\b/.test(String(e))) recordError(`refused: ${e}`);
    throw e instanceof Error ? e : new Error(String(e));
  });

// The gh account lgtm uses (Settings → Accounts, the avatar's menu): the one picked, else the one it was on last, so
// signing gh in to another account (which makes that one gh's active) doesn't switch LGTM; '' at first: gh's active.
export const ghAccount = () => {
  try {
    return localStorage.getItem('ghAccount') ?? localStorage.getItem('lastLogin') ?? '';
  } catch {
    return '';
  }
};

// The local server (or, in the app, its command) answers with `gh auth token`. An account gh has since signed out
// of falls back to its active one.
export async function fetchToken(): Promise<string> {
  const user = ghAccount();
  try {
    if (isDesktop) return await command<string>('gh_token', { user });
    const res = await fetch('/token?user=' + encodeURIComponent(user));
    if (!res.ok) throw new Error((await res.text()) || 'Could not get a token from the LGTM server.');
    return await res.text();
  } catch (e) {
    if (!user) throw e;
    localStorage.removeItem('ghAccount');
    localStorage.removeItem('lastLogin'); // signed out of it in gh: its active one
    return fetchToken();
  }
}

// Faces of people met (their account pictures), kept across launches (the latest 500): GitLab's by username (GitLab
// has no address by name), as lab:<username>, apart from GitHub's (bots'), so one name on both sites keeps each its own.
const faces = new Map<string, string>(((): [string, string][] => {
  try {
    localStorage.removeItem('glFaces'); // the old store, GitLab's faces mixed with GitHub's names
    return JSON.parse(localStorage.getItem('faces') ?? '[]');
  } catch {
    return [];
  }
})());
let facesSaving = 0;
export const knowFace = (login: string, url: string, lab = true) => {
  const k = lab ? `lab:${login}` : login;
  if (faces.get(k) === url) return;
  faces.delete(k);
  faces.set(k, url);
  clearTimeout(facesSaving);
  facesSaving = setTimeout(() => {
    try {
      localStorage.setItem('faces', JSON.stringify([...faces].slice(-500)));
    } catch {}
  }, 1000) as unknown as number;
};
// GitHub's by name from its avatars host (github.com/<login>.png redirects there, and can stall in the app's webview).
// GitLab's when a GitLab account or merge request is on show (its repo's host has a dot: gitlab.com/group/project).
const seenFace = (login: string) => faces.get(viewAs() || /^#\/[^/]*\./.test(location.hash) ? `lab:${login}` : login);
export const faceOf = (login: string, size = 40) => seenFace(login) ?? slackFace(login) ?? `https://avatars.githubusercontent.com/${encodeURIComponent(login.replace(/\[bot\]$/, ''))}?s=${size}`;

// The words of a site, for what lgtm says: GitHub's pull requests (PRs) and teams, GitLab's merge requests (MRs) and
// groups. For a repo, its site's; without one, the account on show's (the avatar's menu); or true for GitLab's.
export const term = (where?: string | boolean) => {
  const lab = typeof where === 'boolean' ? where : where ? where.slice(0, where.indexOf('/')).includes('.') : !!viewAs();
  return lab
    ? { PR: 'MR', PRs: 'MRs', PRs_: "MR's", pr: 'merge request', prs: 'merge requests', Pr: 'Merge request', Prs: 'Merge requests', Team: 'Group', Teams: 'Groups', team: 'group', teams: 'groups', site: 'GitLab' }
    : { PR: 'PR', PRs: 'PRs', PRs_: "PR's", pr: 'pull request', prs: 'pull requests', Pr: 'Pull request', Prs: 'Pull requests', Team: 'Team', Teams: 'Teams', team: 'team', teams: 'teams', site: 'GitHub' };
};

// A fixed text in the site's words (PR → MR, pull request → merge request, team → group), for labels written once.
export const words = (text: string, where?: string | boolean) => {
  const t = term(where);
  return text
    .replace(/\bpull request(s?)\b/g, (_, s) => (s ? t.prs : t.pr))
    .replace(/\bPR('s|s)?\b/g, (_, s) => (s === 's' ? t.PRs : s ? t.PRs_ : t.PR))
    .replace(/\bTeam(s?)\b/g, (_, s) => (s ? t.Teams : t.Team))
    .replace(/\bteam(s?)\b/g, (_, s) => (s ? t.teams : t.team));
};

// A team as lgtm shows it: GitHub's "org/slug"; a GitLab group by its path alone (the account on show names the host).
// Settings → Accounts → Shorter logins (off): the ending my login shares with my company's logins (andika-buku's
// "-buku"; GitHub's Enterprise Managed Users all end in "_company") left off everyone's that has it, where logins show.
// The full login on hover, and in anything sent.
export const loginEnding = () => account.split('@')[0].match(/[-_][^-_]+$/)?.[0] ?? '';
export const shortLogin = (login: string) => {
  login = login.replace(/\[bot\]$/, ''); // a bot by its name, as GitHub shows it ("vorflux", not "vorflux[bot]"); Who marks it
  const end = localStorage.getItem(own('shortLogins')) === '1' ? loginEnding() : '';
  return end && login.endsWith(end) && login.length > end.length ? login.slice(0, -end.length) : login;
};
// What lgtm knows of a GitHub person beyond their login, for Settings → Accounts → Real names (off) and Slack's
// pictures (Slack → Pictures from Slack, on): their GitHub name, their Slack name and picture (people matched on Slack),
// and whether their GitHub picture is GitHub's generated one. Asked in batches as people come up, kept a day; GitHub
// logins only (a GitLab one could be someone else on GitHub).
type Person = { name: string; slackName?: string; slackFace?: string; plain?: boolean };
let people: { at: number; v: Record<string, Person> } | null = null;
const peopleWanted = new Set<string>();
// The org whose verified emails find someone on Slack: their repo's, else the last one met.
// ponytail: one org for a login met without a repo; one per person if people span orgs.
const peopleOrg = new Map<string, string>();
let lastOrg = '';
// People with no Slack match yet, matched by an exact email (their GitHub email, the org's verified one, or the one
// their commits in the org carry) and saved
// to Settings → Slack → People, as Settings' own Find would; anything less certain still waits for you there.
async function matchOnSlack(logins: string[]): Promise<Record<string, SlackPresence>> {
  const byOrg = Map.groupBy(logins, (l) => peopleOrg.get(l) || lastOrg);
  const { getPeople, commitEmails } = await import('./github.ts');
  const found: SlackMatch[] = [];
  for (const [org, ls] of byOrg) {
    if (!org) continue;
    // ponytail: 20 a batch (GitHub's search allows 30 a minute); the rest when they next come up, a day on.
    const asked = ls.slice(0, 20);
    const [info, commits] = await Promise.all([getPeople(org, asked), Promise.all(asked.map((l) => commitEmails(org, l).catch(() => [] as string[])))]);
    found.push(...(await findSlackPeople(asked.map((login, k) => ({ login, name: null, emails: [...(info[login]?.emails ?? []), ...commits[k]], emailOnly: true })))));
  }
  const sure = found.filter((m) => m.id && m.via === 'email');
  if (!sure.length) return {};
  await saveSlackPeople(Object.fromEntries(sure.map((m) => [m.login, m.id!])));
  return slackPresence(sure.map((m) => m.login));
}
let peopleTimer: ReturnType<typeof setTimeout> | undefined;
const flag = (k: string, initial: boolean) => (localStorage.getItem(own(k)) ?? (initial ? '1' : '0')) === '1';
// GitHub's generated picture (an identicon) comes at 420px whatever size is asked; a picture someone set comes at the
// size asked. ponytail: true to GitHub's avatars today; were that to change, people just keep their GitHub picture.
const plainFace = (login: string) =>
  new Promise<boolean>((ok) => {
    const img = new Image();
    img.onload = () => ok(img.naturalWidth === 420);
    img.onerror = () => ok(false);
    img.src = `https://avatars.githubusercontent.com/${encodeURIComponent(login)}?s=40`;
  });
function personOf(login: string, repo = ''): Person | undefined {
  if (viewAs() || login.includes('@') || login.endsWith('[bot]') || personKey(repo, login).includes('@')) return undefined;
  if (!people) {
    try {
      people = JSON.parse(localStorage.getItem(own('people')) ?? 'null');
    } catch {}
    if (!people || people.at < Date.now() - DAY) people = { at: Date.now(), v: {} };
  }
  if (login in people.v) return people.v[login];
  if (repo) peopleOrg.set(login, (lastOrg = repo.split('/')[0]));
  if (!peopleWanted.has(login)) {
    peopleWanted.add(login);
    clearTimeout(peopleTimer);
    peopleTimer = setTimeout(() => {
      const ask = [...peopleWanted];
      const slack = Array.from({ length: Math.ceil(ask.length / 20) }, (_, k) => slackPresence(ask.slice(k * 20, k * 20 + 20)).catch(() => ({}) as Record<string, SlackPresence>)); // 20 a call (lgtm's server)
      const onSlack = Promise.all(slack)
        .then((r) => Object.assign({}, ...r) as Record<string, SlackPresence>)
        .then(async (sl) => ({ ...sl, ...(await matchOnSlack(ask.filter((l) => !sl[l])).catch(() => ({}))) }));
      Promise.all([import('./github.ts').then((m) => m.userNames(ask)).catch(() => ({}) as Record<string, string>), onSlack, Promise.all(ask.map(plainFace))]).then(([gh, sl, plain]) => {
        ask.forEach((l, k) => (people!.v[l] = { name: gh[l] ?? '', slackName: sl[l]?.name || undefined, slackFace: sl[l]?.face || undefined, plain: plain[k] }));
        for (const l of ask) peopleWanted.delete(l);
        try {
          localStorage.setItem(own('people'), JSON.stringify(people));
        } catch {}
        dispatchEvent(new Event('lgtm:names'));
      });
    }, 300);
  }
  return undefined;
}
// Their name: GitHub's, else Slack's (Use Slack names, on) without a note at its end ("Aditya Mishra (OOO Dec 8-10)":
// their away status says it) — with Real names on.
export function realName(login: string, repo = ''): string | undefined {
  if (!flag('realNames', false)) return undefined;
  const p = personOf(login, repo);
  return p?.name || (flag('slackNames', true) ? p?.slackName?.replace(/\s*[([][^()[\]]*[)\]]$/, '') : undefined) || undefined;
}
// Their Slack picture, when their GitHub one is GitHub's generated one (Pictures from Slack, on; Slack set up).
const slackFace = (login: string) => {
  if (!flag('slackFaces', true) || seenFace(login)) return undefined;
  const p = personOf(login);
  return p?.plain ? p.slackFace : undefined;
};
// Someone's picture where the data has GitHub's (or GitLab's) own URL for it: their Slack one still stands in for
// GitHub's generated one, as faceOf has it.
export const pictureOf = (login: string, src?: string) => slackFace(login) ?? src ?? faceOf(login);
// A login as lgtm shows it: the person's name (Real names), else the login (Shorter logins). With "@" when a login.
export const shownName = (login: string, repo = '') => realName(login, repo) ?? shortLogin(login);
export const shownAt = (login: string, repo = '') => realName(login, repo) ?? `@${shortLogin(login)}`;
export const teamLabel = (team: string, among: string[] = []): string => {
  const label = team.slice(0, team.indexOf('/')).includes('.') ? team.slice(team.indexOf('/') + 1) : team;
  // In a list of teams, just the team's own name, unless another team (in another org or GitLab group) has it too.
  const name = (t: string) => ((l) => l.slice(l.indexOf('/') + 1))(teamLabel(t));
  return among.length && !among.some((t) => t !== team && name(t) === name(team)) ? name(team) : label;
};

// The words of the PR on show (the page's address names it: a GitLab MR's starts with its host), else the account's.
export const pageTerm = () => {
  const m = decodeURIComponent(location.hash).match(/^#\/?(?:https?:\/\/)?([^/]+)\/.*\/(?:pull|-\/merge_requests)\/\d+/);
  return m ? term(m[1].includes('.') && !/^(www\.)?github\.com$/.test(m[1])) : term();
};

// GitLab through glab: the hosts it's signed in to (each with the account and where its API is), and a host's token,
// asked of the local server (or, in the app, its command) like gh's.
export type GlabAccount = { host: string; login: string; api: string };
// Who someone is to lgtm's Slack people (the mapping, DMs, statuses): a GitHub login, or a GitLab one as login@host, so
// a GitLab name never reaches the GitHub person who happens to have it.
export const personKey = (repo: string, login: string) => (repo.slice(0, repo.indexOf('/')).includes('.') ? `${login}@${repo.slice(0, repo.indexOf('/'))}` : login);
// Whose PRs lgtm shows (the avatar's menu): GitHub's account (''), or a GitLab host's, by its host.
export const viewAs = () => {
  try {
    return localStorage.getItem('viewAs') ?? '';
  } catch {
    return '';
  }
};
let glabList: Promise<GlabAccount[]> | undefined;
export const glabAccounts = (fresh = false): Promise<GlabAccount[]> =>
  (fresh || !glabList ? (glabList = (isDesktop ? command<GlabAccount[]>('glab_accounts') : fetch('/glab-accounts').then((r) => (r.ok ? r.json() : []))).then((a) => (Array.isArray(a) ? a : []), () => [])) : glabList);
// `refresh`: have glab renew an expired (OAuth) token first.
export async function fetchGlabToken(host: string, refresh = false): Promise<string> {
  if (isDesktop) return command<string>('glab_token', { host, refresh });
  const res = await fetch('/glab-token?host=' + encodeURIComponent(host) + (refresh ? '&refresh=1' : ''));
  if (!res.ok) throw new Error((await res.text()) || `Could not get a GitLab token for ${host}.`);
  return res.text();
}

// The Slack workspace's custom emoji (name → image, or ":name:" for an alias), loaded once; {} without Slack.
let slackEmojiList: Promise<Record<string, string>> | undefined;
export const getSlackEmoji = () =>
  (slackEmojiList ??= (isDesktop ? command<Record<string, string>>('slack_emoji') : fetch('/slack-emoji').then((r) => (r.ok ? r.json() : {}))).catch(() => ({})));

// People met on PRs you open (authors, reviewers, commenters), so Settings → Slack → People lists them to map, not just
// your team; the 200 most recent.
export function rememberPeople(logins: string[]) {
  try {
    const was: string[] = JSON.parse(localStorage.getItem('peopleSeen') ?? '[]');
    const now = [...new Set([...logins.filter((l) => l && !l.endsWith('[bot]') && l !== 'ghost'), ...was])].slice(0, 200);
    localStorage.setItem('peopleSeen', JSON.stringify(now));
  } catch {
    // not remembered
  }
}
export const peopleSeen = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem('peopleSeen') ?? '[]');
  } catch {
    return [];
  }
};
// Open Settings → Slack → People at someone, to map them (it looks them up on Slack there).
export function mapOnSlack(login: string) {
  rememberPeople([login]);
  try {
    localStorage.setItem('slackPeopleFocus', login);
  } catch {}
  location.hash = '/settings';
}

export type GhAccount = { login: string; active: boolean };
export async function getGhAccounts(): Promise<GhAccount[]> {
  if (isDesktop) return command<GhAccount[]>('gh_accounts');
  const res = await fetch('/gh-accounts');
  return res.ok ? res.json() : [];
}

// A remembered on/off UI preference (sidebar visibility etc.). Storage failures just mean it isn't remembered.
// Every user of a key sees a change at once (the settings page and the views it configures are on screen together).
export function useStoredValue(key: string, initial: string) {
  const read = () => {
    try {
      return localStorage.getItem(own(key)) ?? initial;
    } catch {
      return initial;
    }
  };
  const [value, setValue] = useState(read);
  useEffect(() => {
    const sync = (e: Event) => (e as CustomEvent).detail === key && setValue(read());
    addEventListener('lgtm:pref', sync);
    return () => removeEventListener('lgtm:pref', sync);
  }, [key]);
  const set = (v: string) => {
    setValue(v);
    try {
      localStorage.setItem(own(key), v);
    } catch {
      // not remembered
    }
    dispatchEvent(new CustomEvent('lgtm:pref', { detail: key }));
  };
  return [value, set] as const;
}

// GitHub accounts you've marked as bots (automation users GitHub sees as people): treated like GitHub's own bots.
// Settings → "Comments that open with 🤖 are a bot's": agents posting from people's accounts say so that way.
export const agentsAsBots = () => {
  try {
    return localStorage.getItem('agentsAsBots') === '1';
  } catch {
    return false;
  }
};
export const readBots = (): Set<string> => {
  try {
    return new Set(JSON.parse(localStorage.getItem('bots') ?? '[]'));
  } catch {
    return new Set();
  }
};
// Logins GitHub says aren't people (an app's account, an automation bot): bots by themselves, unless you've said "Not a
// bot" for one (kept in notBots, so it isn't marked again).
const notBots = (): Set<string> => {
  try {
    return new Set(JSON.parse(localStorage.getItem('notBots') ?? '[]'));
  } catch {
    return new Set();
  }
};
export function markAppAccounts(logins: string[]) {
  const bots = readBots(), not = notBots();
  const add = logins.filter((l) => !bots.has(l) && !not.has(l));
  if (!add.length) return;
  try {
    localStorage.setItem('bots', JSON.stringify([...bots, ...add].sort()));
  } catch {
    return;
  }
  dispatchEvent(new CustomEvent('lgtm:pref', { detail: 'bots' }));
}
export function useBots() {
  const [raw, set] = useStoredValue('bots', '[]');
  const bots = new Set<string>(JSON.parse(raw || '[]'));
  const toggleBot = (login: string) => {
    const not = notBots();
    bots.has(login) ? (bots.delete(login), not.add(login)) : (bots.add(login), not.delete(login));
    set(JSON.stringify([...bots].sort()));
    try {
      localStorage.setItem('notBots', JSON.stringify([...not].sort()));
    } catch {}
  };
  return { bots, toggleBot };
}

// A pop-up's way out, the same everywhere: Esc, or a press outside it (`inside`: a selector for what counts as part of it,
// its own button included).
export function useDismiss(open: boolean, close: () => void, inside: string) {
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => !(e.target as Element).closest?.(inside) && close();
    // Escape gives focus back to what opened it (focused as it opened), unless it's gone somewhere else meanwhile; a click
    // away leaves it where the click put it.
    const from = document.activeElement as HTMLElement | null;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      close();
      setTimeout(() => {
        const a = document.activeElement;
        if (from?.isConnected && from !== document.body && (!a || a === document.body || a.closest(inside))) from.focus();
      });
    };
    addEventListener('pointerdown', away);
    addEventListener('keydown', esc);
    return () => (removeEventListener('pointerdown', away), removeEventListener('keydown', esc));
  }, [open]);
}

// Whether a media query holds (the window's width, say), kept current as it changes.
export function useMedia(query: string) {
  const [on, setOn] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const q = matchMedia(query);
    const change = () => setOn(q.matches);
    q.addEventListener('change', change);
    addEventListener('resize', change); // some web views don't report the query's change on a resize
    change();
    return () => (q.removeEventListener('change', change), removeEventListener('resize', change));
  }, [query]);
  return on;
}

export function useStoredFlag(key: string, initial: boolean) {
  const [v, set] = useStoredValue(key, initial ? '1' : '0');
  return [v === '1', () => set(v === '1' ? '0' : '1')] as const;
}

// Saved replies (Settings): offered in every comment box after "/" at the start of a line, or from its toolbar.
export type SavedReply = { title: string; body: string };
const REPLIES: SavedReply[] = [
  { title: 'test', body: 'Could we add a test for this?' },
  { title: 'why', body: "Could you add a comment on why this is needed? It isn't obvious from the code." },
  { title: 'nit', body: 'nit: ' },
  { title: 'lgtm', body: 'Looks good to me 👍' },
];
export function readSavedReplies(): SavedReply[] {
  try {
    return JSON.parse(localStorage.getItem(own('savedReplies')) ?? '');
  } catch {
    return REPLIES;
  }
}
export function writeSavedReplies(list: SavedReply[]) {
  try {
    localStorage.setItem(own('savedReplies'), JSON.stringify(list));
  } catch {}
  dispatchEvent(new CustomEvent('lgtm:pref', { detail: 'savedReplies' }));
}
export function useSavedReplies() {
  const [raw, setRaw] = useStoredValue('savedReplies', JSON.stringify(REPLIES));
  let list: SavedReply[] = REPLIES;
  try {
    list = JSON.parse(raw);
  } catch {}
  return [list, (next: SavedReply[]) => setRaw(JSON.stringify(next))] as const;
}

// Whether bot comments and bot-only threads start folded (Settings): on your own PRs they stay open unless asked,
// since there they're usually yours to act on (failed checks, AI review findings).
export function useFoldBots(myPR: boolean) {
  const [fold] = useStoredFlag('foldBots', true);
  const [openOnMine] = useStoredFlag('unfoldBotsOnMine', true);
  return fold && !(myPR && openOnMine);
}

// GitHub login → Slack user ID, kept in your lgtm config; finding goes through slackcli.
export type SlackPeople = { mine: Record<string, string> };
export type SlackMatch = { login: string; id?: string; label?: string; display?: string; via?: 'email' | 'name' | 'username' | 'search'; candidates?: Omit<SlackMatch, 'login' | 'candidates'>[] };
async function call<T>(method: string, body?: any): Promise<T> {
  if (isDesktop)
    return method === 'GET' ? command<T>('slack_people_get') : method === 'POST' ? command<T>('slack_people_find', body) : command<T>('slack_people_save', { map: body });
  const res = await fetch('/slack-people', { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  const d = await res.json().catch(() => ({ error: 'the running LGTM is older than this page. Restart it (Ctrl-C, then lgtm) and reload.' }));
  if (!res.ok) throw new Error(d.error);
  return d;
}
export const getSlackPeople = () => call<SlackPeople>('GET');
// Can your Slack sign-in find people by email (a browser sign-in can't)? Asked once a day, by a dry run to a made-up
// address: nothing is sent, and Slack refuses the kind of sign-in before it looks the address up.
export const slackFindsByEmail = () =>
  kept('slackByEmail', () => notifySlack([{ login: 'lgtm-check', emails: ['lgtm-check@example.com'] }], 'check', 'lgtm/check#1', true).then(
    ([r]) => !/not_allowed_token_type/.test(r?.error ?? ''),
  )).catch(() => true);
// People's Slack statuses (by GitHub login, the ones mapped to Slack), for picking a reviewer (slackmsg.ts isAway).
export type SlackPresence = { text: string; emoji: string; until: number; busy?: boolean; name?: string; face?: string; tz?: string; gone?: boolean }; // busy: their GitHub/GitLab status says so (usePresence); gone: deactivated on Slack
// The same, for any part of lgtm: kept 10 minutes per person, asked once for everyone missing; every user of it
// redraws when new statuses arrive.
const presenceSeen = new Map<string, { at: number; v: SlackPresence | null }>();
// `repo`: whose site the logins are on (a GitLab repo's people are asked as login@host, and come back by login).
export function usePresence(names: string[], repo = ''): Record<string, SlackPresence> {
  const logins = repo ? names.filter(Boolean).map((l) => personKey(repo, l)) : names;
  const key = [...new Set(logins.filter(Boolean))].sort().join();
  const [, tick] = useState(0);
  useEffect(() => {
    const redraw = () => tick((t) => t + 1);
    addEventListener('lgtm:presence', redraw);
    const stale = key ? key.split(',').filter((l) => (presenceSeen.get(l)?.at ?? 0) < Date.now() - 10 * 60_000) : [];
    if (stale.length) {
      for (const l of stale) presenceSeen.set(l, { at: Date.now(), v: presenceSeen.get(l)?.v ?? null }); // asking: no one else asks
      // Slack's status, and a GitHub/GitLab status set to busy: a Slack status kept (it says until when), marked busy;
      // without one, the site's message.
      Promise.all([slackPresence(stale).catch(() => ({}) as Record<string, SlackPresence>), import('./github.ts').then((m) => m.siteBusy(stale)).catch(() => ({}) as Record<string, string>)]).then(([r, busy]) => {
        for (const l of stale) presenceSeen.set(l, { at: Date.now(), v: r[l] ? (busy[l] ? { ...r[l], busy: true } : r[l]) : busy[l] ? { text: busy[l], emoji: '', until: 0, busy: true } : null });
        dispatchEvent(new Event('lgtm:presence'));
      });
    }
    return () => removeEventListener('lgtm:presence', redraw);
  }, [key]);
  const back = (k: string) => (repo && k.includes('@') ? k.slice(0, k.lastIndexOf('@')) : k);
  return Object.fromEntries((key ? key.split(',') : []).flatMap((l) => (presenceSeen.get(l)?.v ? [[back(l), presenceSeen.get(l)!.v!]] : [])));
}
export async function slackPresence(logins: string[]): Promise<Record<string, SlackPresence>> {
  if (!logins.length) return {};
  if (isDesktop) return command<Record<string, SlackPresence>>('slack_presence', { logins });
  const res = await fetch(`/slack-presence?logins=${encodeURIComponent(logins.join(','))}`);
  return res.ok ? res.json() : {};
}
export const findSlackPeople = (people: { login: string; name: string | null; emails: string[]; query?: string; emailOnly?: boolean }[]) => call<SlackMatch[]>('POST', { people });
export const saveSlackPeople = (map: Record<string, string>) => call<SlackPeople>('PUT', map);

// GitHub is the gh login (in the page); this asks the server about the CLIs it drives: slackcli and acli.
export type Integrations = { slack: { ok: boolean; error?: string; who?: string; team?: string; canSchedule?: boolean }; jira: { ok: boolean; error?: string; site?: string } };
export async function fetchIntegrations(): Promise<Integrations> {
  if (isDesktop) return command<Integrations>('integrations');
  const res = await fetch('/integrations').catch(() => {
    throw new Error("lgtm isn't running. Start it with the lgtm-web command, then reload.");
  });
  // An lgtm started before this page existed doesn't know the route: the page is newer than the running server.
  if (res.status === 404) throw new Error('the running LGTM is older than this page. Restart it (Ctrl-C, then lgtm) and reload.');
  if (!res.ok) throw new Error(`LGTM's server answered ${res.status}${(await res.text().catch(() => '')).trim().replace(/^(.{1,160}).*$/s, ': $1')}`);
  return res.json();
}

// Slack DMs go through the local server, which runs slackcli (it holds the Slack sign-in).
// Whether slackcli is signed in, and if not, why (shown in the submit panel instead of the Slack option).
// `pr` ("owner/repo#12") also returns links to that PR's Slack threads.
export type SlackThread = { login: string; url: string; name?: string; image?: string; last?: boolean }; // name, image: their Slack profile; last: a message lgtm sent them it can take back
export const slackStatus = (pr: string): Promise<{ configured: boolean; error?: string; threads: SlackThread[] }> =>
  isDesktop ? command<{ configured: boolean; error?: string; threads: SlackThread[] }>('slack_status', { pr }).then((d) => ({ ...d, error: d.error ?? undefined })) :
  fetch(`/slack?pr=${encodeURIComponent(pr)}`)
    .then((r) => r.json())
    .then((d) => ({ configured: !!d.configured, error: d.error, threads: d.threads ?? [] }), (e) => ({ configured: false, error: e.message, threads: [] }));

export type SlackSent = { channel: string; ts?: string; scheduled?: string }; // a message lgtm sent (ts), or scheduled (its id)
export type SlackResult = { login: string; ok: boolean; threaded?: boolean; error?: string; at?: number; sent?: SlackSent | null }; // at: scheduled for then (Unix seconds)
// `thread` ("owner/repo#12") keeps one Slack thread per PR and person; later reviews reply in it. `check`: a dry run,
// nothing sent: can each be reached?
let canSchedule: Promise<boolean> | undefined;
export async function notifySlack(recipients: { login: string; emails: string[]; at?: number }[], text: string, thread: string, check = false): Promise<SlackResult[]> {
  // Someone it's late for (slackmsg.ts lateFor) gets it at 9 am their time on a workday, when Slack can schedule it (an app sign-in:
  // Slack posts it, lgtm needn't be running); otherwise now.
  canSchedule ??= fetchIntegrations().then((i) => !!i.slack.canSchedule, () => false);
  if (!check && (await canSchedule)) {
    const [{ lateFor, morningFor, morningWords }, status] = await Promise.all([import('./slackmsg.ts'), slackPresence(recipients.map((r) => r.login)).catch(() => ({}) as Record<string, SlackPresence>)]);
    recipients = recipients.map((r) => (lateFor(status[r.login]) ? { ...r, at: Math.floor(morningFor(status[r.login].tz!) / 1000) } : r));
    const later = recipients.filter((r) => r.at);
    if (later.length)
      dispatchEvent(new CustomEvent('lgtm:toast', { detail: { text: `${later.map((r) => `${shownAt(r.login)} gets the Slack message at ${morningWords(status[r.login].tz!, r.at! * 1000)} (${lateFor(status[r.login])} now)`).join('; ')}. Change it in Slack's Scheduled messages.` } }));
  }
  if (isDesktop) return command<SlackResult[]>('slack_notify', { recipients, text, thread, check });
  const res = await fetch('/slack', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ recipients, text, thread, check }) });
  const d = await res.json();
  if (!res.ok) throw new Error(d.error ?? 'Slack request failed');
  return d;
}

// Take back the message lgtm sent someone about a PR ("owner/repo#12"): `sent` as notifySlack gave it, else the last one
// kept with their thread. A scheduled one is cancelled.
// edited: Slack wouldn't let it be deleted (the workspace's settings), so it now just says "-". followedUp: nor edited,
// so a reply under it says the review isn't needed anymore.
export async function slackDelete(pr: string, login: string, sent?: SlackSent | null): Promise<{ ok: boolean; error?: string; edited?: boolean; followedUp?: boolean }> {
  if (isDesktop) return command('slack_delete', { pr, login, sent: sent ?? null });
  const res = await fetch('/slack-delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pr, login, sent }) });
  const d = await res.json();
  if (!res.ok) throw new Error(d.error ?? 'Slack request failed');
  return d;
}

// ✅ on the posts in Slack where the PR's author linked it outside DMs (their review request), once it's approved or
// merged: Settings → Slack → ✅ on review requests (off). author: their GitHub login; none: you. Says where, in a toast.
export async function markDoneOnSlack(pr: string, author?: string) {
  if (!flag('slackDone', false)) return;
  try {
    const d: { done?: string[] } = isDesktop ? await command('slack_done', { pr, author }) : await fetch('/slack-done', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pr, author }) }).then((r) => r.json());
    if (d.done?.length) dispatchEvent(new CustomEvent('lgtm:toast', { detail: { text: `✅ added to your review request in ${d.done.join(', ')}` } }));
  } catch {
    // a missing ✅ isn't worth an error
  }
}

// 👀 on the GitHub app's post for a PR (its channel's thread on it) when you open it to review, ✅ once you approve, 📝 once
// you ask for changes: Settings → Slack → Mark the GitHub app's posts (off). GitHub's only. The channels they were in are
// kept, to mark read once nothing waits for your review (slackChannelsRead).
const SEEN_CHANNELS = 'slackSeenChannels';
const seenChannels = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(SEEN_CHANNELS) ?? '[]');
  } catch {
    return [];
  }
};
export async function slackSeen(pr: string, mark: 'eyes' | 'approved' | 'changes') {
  if (!flag('slackSeen', false) || pr.split('/')[0].includes('.')) return;
  try {
    const d: { channels?: string[] } = isDesktop ? await command('slack_seen', { pr, mark }) : await fetch('/slack-seen', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pr, mark }) }).then((r) => r.json());
    if (d.channels?.some((c) => !seenChannels().includes(c))) localStorage.setItem(SEEN_CHANNELS, JSON.stringify([...new Set([...seenChannels(), ...d.channels])].slice(-50)));
  } catch {
    // a missing mark isn't worth an error
  }
}
// Those channels read on Slack: the last PR waiting for your review is done (main.tsx).
export async function slackChannelsRead() {
  const channels = seenChannels();
  if (!flag('slackSeen', false) || !channels.length) return;
  try {
    await (isDesktop ? command('slack_mark_read', { channels }) : fetch('/slack-mark-read', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channels }) }));
  } catch {}
}

// The PR's review request on Slack (where markDoneOnSlack puts its ✅): where it is ("#channel", "a group message"),
// with replies its link and the times of others' replies, or with text, a reply in its thread.
export type SlackRequest = { where: string | null; url?: string | null; replies?: string[] };
export async function slackRequest(pr: string, author?: string, text?: string, replies?: boolean): Promise<SlackRequest> {
  if (isDesktop) return command('slack_request', { pr, author, text, replies });
  const res = await fetch('/slack-request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pr, author, text, replies }) });
  const d = await res.json();
  if (!res.ok) throw new Error(d.error ?? 'Slack request failed');
  return d;
}

// My PR closed without merging (Settings → Slack, closeReply, off): a reply in its review request's thread, tagging
// the reviewers asked, so no one reviews it for nothing. Once per PR. Back: where; null when off or there's no request.
const toldKey = (pr: string) => own(`closeTold:${pr}`);
export const closeTold = (pr: string) => !flag('closeReply', false) || !!localStorage.getItem(toldKey(pr));
// The agent's drafts in my pending review that I've looked at (kept or edited), by comment id: Finish review counts the
// rest, and r steps through them (review.tsx).
export const lookedDrafts = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(own('agentLooked')) ?? '[]');
  } catch {
    return [];
  }
};
export const markLooked = (id: string) => {
  try {
    localStorage.setItem(own('agentLooked'), JSON.stringify([id, ...lookedDrafts().filter((x) => x !== id)].slice(0, 500)));
  } catch {}
  dispatchEvent(new Event('lgtm:looked'));
};

// Closing asks why (optional): it goes on the PR as a comment, and in the review request's thread.
export const WHY_CLOSE = 'Why (optional): posted as a comment, and in its review thread';
export async function closedOnSlack(pr: string, reviewers: string[], why = ''): Promise<string | null> {
  if (closeTold(pr)) return null;
  const tags = reviewers.map((l) => `<@gh:${l}>`).join(' ');
  const where = (await slackRequest(pr, undefined, `${tags ? tags + ' ' : ''}Closed without merging: no review needed.${why ? `\n${why}` : ''}`)).where;
  if (where) localStorage.setItem(toldKey(pr), '1');
  return where;
}

// PRs someone asked you about on Slack lately (a link in a DM to you, or beside a tag of you): GitHub's, or with lab
// GitLab's. Asked again at most every 10 minutes (two Slack searches).
export type SlackAsk = { pr: string; login: string | null; name: string | null; user: string; url: string | null; ts: string; channel: string; thread: string };
const asks = new Map<boolean, { at: number; list: Promise<SlackAsk[]> }>();
function askedOnSlack(lab: boolean): Promise<SlackAsk[]> {
  const had = asks.get(lab);
  if (had && Date.now() - had.at < 10 * 60_000) return had.list;
  const list = (isDesktop ? command<SlackAsk[]>('slack_asked', { lab }) : fetch(`/slack-asked${lab ? '?lab=1' : ''}`).then((r) => (r.ok ? r.json() : []))).catch(() => []);
  asks.set(lab, { at: Date.now(), list });
  return list;
}
// For the list's "Needs your review" (Settings → Slack, slackAsked, off).
export const slackAsks = (lab: boolean): Promise<SlackAsk[]> => (flag('slackAsked', false) ? askedOnSlack(lab) : Promise.resolve([]));
// Where you were asked about this PR on Slack, to answer there (Settings → Slack, askThreadReply, off). null: off, or not asked.
export async function askFor(repo: string, n: number): Promise<SlackAsk | null> {
  if (!flag('askThreadReply', false)) return null;
  return (await askedOnSlack(repo.split('/')[0].includes('.'))).find((a) => a.pr === `${repo}#${n}`) ?? null;
}
// Who I sent this PR's link to in a Slack DM (Settings → Slack, slackSent, off): their logins. [] when off.
export async function slackSentTo(pr: string): Promise<{ login: string; url: string | null }[]> {
  if (!flag('slackSent', false)) return [];
  if (isDesktop) return command('slack_sent', { pr });
  const res = await fetch(`/slack-sent?pr=${encodeURIComponent(pr)}`);
  return res.ok ? res.json() : [];
}
export async function slackReply(channel: string, thread: string, text: string): Promise<void> {
  if (isDesktop) return void (await command('slack_reply', { channel, thread, text }));
  const res = await fetch('/slack-reply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channel, thread, text }) });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Slack request failed');
}

// Asking again (Settings → Slack, againInThread, off): the "again" message as a reply in your PR's review request's
// thread, tagging who you asked, instead of a DM. Back: where; null when it's off or there's no request (the DM goes).
export async function againInThread(pr: string, logins: string[], text: string): Promise<string | null> {
  if (!text || !flag('againInThread', false)) return null;
  const tags = logins.map((l) => `<@gh:${l}>`).join(' ');
  return (await slackRequest(pr, undefined, text.includes('<@gh:*>') ? text.replaceAll('<@gh:*>', tags) : `${tags} ${text}`)).where;
}

// A message in a Slack channel (an ID, #name or channel link): the QA request. Its link back, when Slack gives one.
// Kept with the PR's Slack threads (pr: "owner/repo#n"), as login "#qa".
// kind 'review': a review request instead (Settings → Slack), not kept: slackRequest finds it again.
export async function postSlack(channel: string, text: string, pr: string, kind?: 'review'): Promise<{ url: string | null }> {
  if (isDesktop) return command<{ url: string | null }>('slack_post', { channel, text, pr, kind });
  const res = await fetch('/slack-post', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channel, text, pr, kind }) });
  const d = await res.json();
  if (!res.ok) throw new Error(d.error ?? 'Slack request failed');
  return d;
}
// Does a channel exist (nothing is sent)? Its name when Slack gives one.
export type ChannelCheck = { ok: boolean; name?: string; id?: string; error?: string };
export async function checkSlackChannel(channel: string): Promise<ChannelCheck> {
  if (isDesktop) return command<ChannelCheck>('slack_channel', { channel });
  const res = await fetch(`/slack-channel?c=${encodeURIComponent(channel)}`);
  const d = await res.json();
  if (!res.ok) throw new Error(d.error ?? 'Slack request failed');
  return d;
}
// The QA request's replies on Slack, per PR ("owner/repo#n") that has one: when others replied, and what the latest
// telling reply says (signed off, or an issue raised).
export type QaThread = { replies: string[]; status: 'signed' | 'issue' | null };
export async function qaThreads(prs: string[]): Promise<Record<string, QaThread>> {
  if (!prs.length) return {};
  if (isDesktop) return command<Record<string, QaThread>>('slack_qa', { prs });
  const res = await fetch(`/slack-qa?prs=${encodeURIComponent(prs.join(','))}`);
  const d = await res.json();
  if (!res.ok) throw new Error(d.error ?? 'Slack request failed');
  return d;
}
// Replies to it seen here (the newest one's time), per PR: the rest count as new.
export const qaSeen = (pr: string) => {
  try {
    return localStorage.getItem(own(`qaSeen:${pr}`)) ?? '';
  } catch {
    return '';
  }
};
export const seeQa = (pr: string, ts: string) => {
  try {
    localStorage.setItem(own(`qaSeen:${pr}`), ts);
  } catch {}
};
export const SLACK_CHANNEL = /^([CG][A-Z0-9]+|#[\w.-]+|https:\/\/[\w-]+\.slack\.com\/archives\/[CG][A-Z0-9]+\/?)$/;

// Last lines of a failed GitHub Actions job's log, fetched by the local server with gh.
export async function fetchJobLog(repo: string, job: number): Promise<string> {
  if (isDesktop) return command<string>('job_log', { repo, job, user: ghAccount() });
  const res = await fetch(`/job-log?repo=${encodeURIComponent(repo)}&job=${job}&user=${encodeURIComponent(ghAccount())}`);
  const text = await res.text();
  if (!res.ok) throw new Error(text || 'Could not load the log');
  return text;
}

export type JiraIssue = { key: string; url: string; summary: string; status?: string; statusCategory?: string; type?: string; priority?: string; description: any };
// A Jira ticket through the local server's acli.
export async function fetchJira(key: string): Promise<JiraIssue> {
  if (isDesktop) return command<JiraIssue>('jira_issue', { key });
  const res = await fetch(`/jira?key=${encodeURIComponent(key)}`);
  const body = await res.json().catch(() => ({ error: res.statusText }));
  if (!res.ok) throw new Error(body.error || 'Could not load the ticket');
  return body;
}

// A new Jira ticket (a Task) in a project, through acli: its key and link.
export async function createJira(project: string, summary: string, description: string): Promise<{ key: string; url: string }> {
  if (isDesktop) return command('jira_create', { project, summary, description });
  const res = await fetch('/jira-create', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project, summary, description }) });
  const body = await res.json().catch(() => ({ error: res.statusText }));
  if (!res.ok) throw new Error(body.error || 'Could not create the ticket');
  return body;
}

// Tickets' priorities by key (the PR list's order, Settings → PR list): known ones kept an hour, the rest asked for in
// one search. Without acli (or Jira) it stops asking for the session. True when something new arrived.
let noJiraPriorities = false;
const readPrios = (): Record<string, [string, number]> => {
  try {
    return JSON.parse(localStorage.getItem('jiraPriorities') ?? '{}');
  } catch {
    return {};
  }
};
export const jiraPriority = (key: string): string | undefined => readPrios()[key]?.[0];
export async function loadJiraPriorities(keys: string[]): Promise<boolean> {
  const have = readPrios(), now = Date.now();
  const want = [...new Set(keys)].filter((k) => !have[k] || now - have[k][1] > 3_600_000);
  if (!want.length || noJiraPriorities) return false;
  try {
    const got: Record<string, string> = isDesktop
      ? await command('jira_priorities', { keys: want })
      : await fetch(`/jira-priorities?keys=${encodeURIComponent(want.join(','))}`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.statusText))));
    const all = { ...readPrios(), ...Object.fromEntries(want.map((k) => [k, [got[k] ?? '', now] as [string, number]])) };
    localStorage.setItem('jiraPriorities', JSON.stringify(Object.fromEntries(Object.entries(all).sort((a, b) => a[1][1] - b[1][1]).slice(-500))));
    return want.some((k) => (got[k] ?? '') !== (have[k]?.[0] ?? ''));
  } catch {
    noJiraPriorities = true;
    return false;
  }
}

// Asking for review on your PR (Ready for review, or a reviewer asked): its Jira tickets move to the status in Settings →
// Reviewing (jiraOnReview, off; jiraInReview); asking QA, to jiraInQa (jiraOnQa, off). Not done ones, nor ones there
// already. Says so in a toast.
// ponytail: a ticket further on (in QA, say) moves back too: Jira's statuses have no order beyond their category.
export const ticketsToReview = (keys: string[]) => ticketsTo(keys, 'jiraOnReview', 'jiraInReview', 'In Review');
export const ticketsToQa = (keys: string[]) => ticketsTo(keys, 'jiraOnQa', 'jiraInQa', 'In QA');
async function ticketsTo(keys: string[], on: string, status: string, initial: string) {
  if (!keys.length || !flag(on, false)) return;
  const to = localStorage.getItem(own(status)) ?? initial;
  const said = await Promise.all(
    keys.map((k) =>
      fetchJira(k).then(
        (i) => (i.statusCategory === 'done' || i.status === to ? '' : moveJira(k, to).then(() => `Moved ${k} to ${to}.`, (e) => `${k} didn't move to ${to}: ${e.message}`)),
        () => '',
      ),
    ),
  );
  const text = said.filter(Boolean).join(' ');
  if (text) dispatchEvent(new CustomEvent('lgtm:toast', { detail: { text } }));
}

// A ticket moved to another status (by its name, as Jira shows it), through acli.
export async function moveJira(key: string, status: string): Promise<void> {
  if (isDesktop) return command<void>('jira_move', { key, status });
  const res = await fetch('/jira-move', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, status }) });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Could not move the ticket');
}

// A Jira project's statuses (through acli, slowly: half a minute or so), kept a day per project; the hook gives the
// ones of all the projects named, saved ones at once, newly listed ones when they come.
export type JiraStatus = { name: string; category: 'new' | 'indeterminate' | 'done' };
async function jiraStatuses(project: string): Promise<JiraStatus[]> {
  if (isDesktop) return command<JiraStatus[]>('jira_statuses', { project });
  const res = await fetch(`/jira-statuses?project=${encodeURIComponent(project)}`);
  const body = await res.json().catch(() => ({ error: res.statusText }));
  if (!res.ok) throw new Error(body.error || 'Could not list the statuses');
  return body;
}
const savedStatuses = (p: string): { at: number; list: JiraStatus[] } | null => {
  try {
    return JSON.parse(localStorage.getItem(`jiraStatusList:${p}`) ?? 'null');
  } catch {
    return null;
  }
};
const listing = new Map<string, Promise<void>>(); // one listing per project at a time
export function useJiraStatuses(projects: string[]): JiraStatus[] | null {
  const [, setTick] = useState(0);
  const key = [...new Set(projects)].sort().join();
  useEffect(() => {
    for (const p of key ? key.split(',') : []) {
      if ((savedStatuses(p)?.at ?? 0) > Date.now() - 86_400_000) continue;
      if (!listing.has(p))
        listing.set(p, jiraStatuses(p).then((list) => {
          try {
            if (list.length) localStorage.setItem(`jiraStatusList:${p}`, JSON.stringify({ at: Date.now(), list }));
          } catch {}
        }, () => {}).finally(() => listing.delete(p)));
      listing.get(p)!.then(() => setTick((t) => t + 1));
    }
  }, [key]);
  const lists = key ? key.split(',').map((p) => savedStatuses(p)?.list) : [];
  if (!lists.length || lists.some((l) => !l)) return lists.find((l) => l) ?? null;
  return [...new Map(lists.flat().map((s) => [s!.name, s!])).values()];
}

// --- Native side: the app uses macOS through Tauri plugins; the browser version falls back to web APIs ---

// Notifications: macOS notifications in the app, the Web Notification API in the browser.
export async function askNotifications(): Promise<boolean> {
  if (!isDesktop) return (await Notification.requestPermission()) === 'granted';
  const n = await import('@tauri-apps/plugin-notification');
  return (await n.isPermissionGranted()) || (await n.requestPermission()) === 'granted';
}
// `route`: the PR a click opens ("/owner/repo/pull/n"); empty, just lgtm.
// A coding agent's work done (a review, a CI diagnosis, a thread check) while LGTM isn't in front: a desktop
// notification that opens the PR, per Settings → Desktop notifications. Its title is the PR's (several in Notification
// Center tell apart), its body what happened, then which PR (repo#n).
export function notifyAgentDone(title: string, body: string, route: string) {
  if (document.hasFocus()) return; // in front, the page says it
  const on = (k: string) => {
    try {
      return localStorage.getItem(own(k)) !== '0';
    } catch {
      return true;
    }
  };
  if (on('notifyRequests') && on('notifyAgents')) void notify(title, body, route);
}
export async function notify(title: string, body: string, route: string) {
  let sound = true; // Settings → Desktop notifications: Play a sound
  try {
    sound = localStorage.getItem(own('notifySound')) !== '0';
  } catch {}
  if (!isDesktop) {
    if (Notification.permission !== 'granted') return;
    const note = new Notification(title, { body, silent: !sound }); // the browser's own sound, if it has one
    note.onclick = () => {
      focus();
      if (route) location.hash = route;
    };
    return;
  }
  const n = await import('@tauri-apps/plugin-notification');
  // Sent by lgtm's own command (desktop/src-tauri/src/commands.rs), which hears the click; macOS plays no sound unless asked.
  if (await n.isPermissionGranted()) await command('notify', { title, body, sound, route });
}

// The Dock icon's badge (the app); the browser version shows the count in the tab title instead.
export async function setBadge(count: number) {
  if (!isDesktop) return;
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  await getCurrentWindow().setBadgeCount(count || undefined);
}

// The app's menu bar item: the PRs waiting on me (null: none, it's turned off).
export const setTray = (items: { title: string; route: string; section: 'needs' | 'mine'; note: string | null }[] | null) => isDesktop && command('set_tray', { items }).catch(() => {});

// Launch at login (the app only).
export async function launchAtLogin(): Promise<boolean> {
  return isDesktop && (await import('@tauri-apps/plugin-autostart')).isEnabled();
}
export async function setLaunchAtLogin(on: boolean) {
  const a = await import('@tauri-apps/plugin-autostart');
  await (on ? a.enable() : a.disable());
}

// Images and videos of the page in the Mac's own apps. A file's name from its address.
const mediaName = (src: string, alt = '') => (decodeURIComponent(new URL(src, location.href).pathname.split('/').pop() || '') || alt || 'file').replace(/[^\w. -]/g, '_');
// An image saved as a temp file from the bytes the page already has (the browser's cached copy: nothing downloaded
// again), handed over raw. Back: its path.
async function saveImage(img: HTMLImageElement): Promise<string> {
  // As shown (cached); if that copy's gone and its address has run out (GitHub's last five minutes), from a fresh one.
  let res = await fetch(img.currentSrc, { cache: 'force-cache' }).catch(() => null);
  const fresh = !res?.ok ? await resignImage(img) : null;
  if (fresh) res = await fetch(fresh);
  if (!res?.ok) throw new Error(`Couldn't get the picture (${res?.status ?? 'no answer'})`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<string>('save_media', bytes, { headers: { 'x-name': img.dataset.name?.replace(/[^\w. -]/g, '_') || mediaName(img.currentSrc, img.alt) } });
}
// PDFs (a changed one's before and after, in that order) in one Preview window, saved as temp files from the bytes
// the page has; in a browser, each in a tab of its own.
export async function openPdfs(pdfs: { bytes: ArrayBuffer; name: string }[]) {
  if (!isDesktop) return pdfs.forEach((p) => window.open(URL.createObjectURL(new Blob([p.bytes], { type: 'application/pdf' })), '_blank', 'noopener'));
  const { invoke } = await import('@tauri-apps/api/core');
  const paths = await Promise.all(pdfs.map((p) => invoke<string>('save_media', new Uint8Array(p.bytes), { headers: { 'x-name': p.name.replace(/[^\w. -]/g, '_') } })));
  await command('open_media', { paths, app: 'Preview' });
}
// The pictures of a comment, description or document, in order: not emoji, avatars or badges (a bot's "Review in…"
// button is an image too: anything under 80 pixels tall stays a link).
// A changed image file's preview in the diff (.vector-preview: its old and new versions) is one, icons too.
const isPicture = (x: HTMLImageElement) => !!x.currentSrc && (x.naturalHeight >= 80 || !!x.closest('.vector-preview')) && !x.closest('.c-avatar') && !x.classList.contains('emoji') && !x.classList.contains('c-avatar');
const picturesBeside = (img: HTMLImageElement) => [...(img.closest('.vector-preview, .md, .rich') ?? img.parentElement ?? document).querySelectorAll<HTMLImageElement>('img')].filter(isPicture);
// The comment's pictures in one Preview window, the clicked one first (the arrow keys step through the rest in order);
// a changed image's old and new, in that order.
async function openImages(img: HTMLImageElement) {
  const all = picturesBeside(img);
  const at = img.closest('.vector-preview') ? 0 : Math.max(0, all.indexOf(img));
  const paths = await Promise.all([...all.slice(at), ...all.slice(0, at)].map(saveImage));
  await command('open_media', { paths, app: 'Preview' });
}
// When a signed address (GitHub's private-user-images…?jwt=…, good for five minutes) runs out, in seconds since 1970; 0
// for any other address.
export function signedUntil(src: string): number {
  const p = src.match(/[?&]jwt=[\w-]+\.([\w-]+)\./)?.[1];
  if (!p) return 0;
  try {
    return Number(JSON.parse(atob(p.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(p.length / 4) * 4, '='))).exp) || 0;
  } catch {
    return 0;
  }
}
// Signs such an address again (main.tsx: GitHub's Markdown API renders the attachment afresh); null when it can't.
let resign: (src: string) => Promise<string | null> = async () => null;
export function setResign(f: typeof resign) {
  resign = f;
  addEventListener('play', (e) => e.target instanceof HTMLVideoElement && void resignVideo(e.target, true), true);
  addEventListener('error', (e) => (e.target instanceof HTMLVideoElement ? void resignVideo(e.target, true) : e.target instanceof HTMLImageElement && void resignImage(e.target)), true);
}
// A picture whose address has run out (one in a copy of the page saved earlier, or not loaded until scrolled to): a
// fresh address, which it loads from. The new address, or null when it wasn't one or couldn't be signed again.
async function resignImage(img: HTMLImageElement): Promise<string | null> {
  const src = img.src || img.currentSrc, until = signedUntil(src); // src: the one asked for (currentSrc: the last that loaded)
  if (!until || until * 1000 > Date.now() + 15_000) return null;
  const fresh = await resign(src).catch(() => null);
  if (fresh) img.src = fresh;
  return fresh;
}
// A video in a description or comment whose address has run out (or is about to): given a fresh one, at the same
// moment of it, playing on if it was asked to play. GitHub's last five minutes: a video played later than that after
// the page loaded wouldn't load.
export async function resignVideo(v: HTMLVideoElement, play = false): Promise<void> {
  const src = v.currentSrc || v.src, until = signedUntil(src);
  if (!until || until * 1000 > Date.now() + 15_000) return;
  const fresh = await resign(src).catch(() => null);
  if (!fresh) return;
  const at = v.currentTime;
  v.src = fresh;
  if (at) v.addEventListener('loadedmetadata', () => (v.currentTime = at), { once: true });
  if (play) await v.play().catch(() => {});
}
// A video in the default video player (IINA, QuickTime…): downloaded from the address it plays from.
async function openVideo(v: HTMLVideoElement) {
  await resignVideo(v);
  const src = v.currentSrc || v.src;
  const path = await command<string>('download_media', { url: src, name: mediaName(src) });
  await command('open_media', { paths: [path] });
}
// An image on the clipboard, as a PNG other apps paste.
async function copyImage(img: HTMLImageElement) {
  await command('copy_media', { path: await saveImage(img) });
  dispatchEvent(new CustomEvent('lgtm:toast', { detail: { text: 'Image copied.', ms: 2000 } }));
}

// In the app: web links open in the default browser (not inside lgtm), and lgtm://<owner>/<repo>/pull/<n> links
// open that PR. `go` receives the PR's route ("/owner/repo/pull/n").
export async function initDesktop(go: (route: string) => void) {
  if (!isDesktop) return;
  const { openUrl } = await import('@tauri-apps/plugin-opener');
  addEventListener(
    'click',
    (e) => {
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      const shot = (e.target as Element | null)?.closest?.('.vector-preview img') as HTMLImageElement | null;
      if (!a && shot && isPicture(shot) && !e.defaultPrevented) return void openImages(shot).catch((x) => recordError(String(x)));
      if (!a || !/^(https?|mailto):/i.test(a.href) || e.defaultPrevented) return;
      e.preventDefault();
      // A picture (its link is GitHub's page for it, or the image itself): opened in Preview, as the page shows it.
      const img = (e.target as Element).closest('img') ?? (a.querySelectorAll('img').length === 1 ? a.querySelector('img') : null);
      if (img && isPicture(img) && !e.metaKey) return void openImages(img).catch(() => openUrl(a.href));
      void openUrl(a.href);
    },
    true,
  );
  // A middle-click on a link: WebKit would open it in lgtm's own window, in place of lgtm. A web link opens in the
  // browser instead, as a new tab would; lgtm's own links stay put.
  addEventListener(
    'auxclick',
    (e) => {
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (e.button !== 1 || !a) return;
      e.preventDefault();
      if (/^(https?|mailto):/i.test(a.href)) void openUrl(a.href);
    },
    true,
  );
  // Right-clicking a link: WebKit's own menu (Open Link, Open Link in New Window, Download Linked File) does nothing in
  // the app, so a web link gets Open in Browser and Copy Link instead, and lgtm's own links none. (Selected text inside a
  // link copies with ⌘C: a right-click selects the word under it, so a selection can't tell what you meant.)
  // An image (linked or not) adds Open in Preview and Copy Image; a video, Open in your video player.
  addEventListener('contextmenu', async (e) => {
    const t = e.target as Element | null;
    // A PR in the list (main.tsx: data-pr, data-url, data-title; data-dismiss when it can be dismissed).
    const item = t?.closest?.('a.pr-item[data-url]') as HTMLAnchorElement | null;
    if (item && !e.defaultPrevented) {
      e.preventDefault();
      const { url, title, pr, dismiss } = item.dataset as Record<string, string>;
      const ref = pr.includes('.') ? '!' + pr.split('#')[1] : '#' + pr.split('#')[1];
      const { Menu } = await import('@tauri-apps/api/menu');
      const items = [
        { text: `Open on ${/gitlab/i.test(url) || pr.split('/')[0].includes('.') ? 'GitLab' : 'GitHub'}`, action: () => void openUrl(url) },
        { text: 'Copy Link', action: () => void copyText(url) },
        { text: 'Copy as Markdown', action: () => void copyText(`[${title} (${ref})](${url})`) },
        ...(dismiss ? [{ text: dismiss === 'back' ? 'Put Back' : 'Dismiss', action: () => void dispatchEvent(new CustomEvent('lgtm:dismiss', { detail: pr })) }] : []),
      ];
      return void (await (await Menu.new({ items })).popup());
    }
    const a = t?.closest?.('a[href]') as HTMLAnchorElement | null;
    const img = t?.closest?.('img') as HTMLImageElement | null;
    const pic = img && isPicture(img) ? img : null;
    const video = t?.closest?.('video') as HTMLVideoElement | null;
    // A comment (review.tsx: data-url, and data-src, its Markdown, for a review comment), away from its links and pictures;
    // selected text keeps the system's own menu.
    const cm = !a && !pic && !video ? (t?.closest?.('.comment[data-url]') as HTMLElement | null) : null;
    if (cm && !e.defaultPrevented && !getSelection()?.toString()) {
      e.preventDefault();
      const { url, src } = cm.dataset as Record<string, string>;
      const text = () => (cm.querySelector(':scope > .md, :scope > div > .md, .md') as HTMLElement | null)?.innerText.trim() ?? '';
      const { Menu } = await import('@tauri-apps/api/menu');
      const items = [
        { text: 'Copy Link to Comment', action: () => void copyText(url) },
        src ? { text: 'Copy as Markdown', action: () => void copyText(src) } : { text: 'Copy Text', action: () => void copyText(text()) },
        { text: `Open on ${/gitlab/i.test(url) ? 'GitLab' : 'GitHub'}`, action: () => void openUrl(url) },
      ];
      return void (await (await Menu.new({ items })).popup());
    }
    if (e.defaultPrevented) return;
    // Anywhere else WebKit's own menu (Reload, Back) is a web page's, not an app's: none, except on selected text and in a
    // text field (Copy, Look Up, Paste, spelling); ⌥ right-click still gets it.
    if (!a && !pic && !video) {
      if (!e.altKey && !getSelection()?.toString() && !t?.closest?.('input, textarea, [contenteditable]:not([contenteditable="false"])')) e.preventDefault();
      return;
    }
    e.preventDefault();
    const { Menu } = await import('@tauri-apps/api/menu');
    const items: { text: string; action: () => void }[] = [];
    if (pic) items.push({ text: 'Open in Preview', action: () => void openImages(pic).catch((x) => recordError(String(x))) }, { text: 'Copy Image', action: () => void copyImage(pic).catch((x) => recordError(String(x))) });
    if (video) items.push({ text: 'Open in Your Video Player', action: () => void openVideo(video).catch((x) => recordError(String(x))) });
    if (a && /^(https?|mailto):/i.test(a.href)) {
      const href = a.href.replace(/^mailto:/i, '');
      items.push({ text: 'Open in Browser', action: () => void openUrl(a.href) }, { text: a.href.startsWith('mailto:') ? 'Copy Address' : 'Copy Link', action: () => void copyText(href) });
    }
    if (!items.length) return;
    const menu = await Menu.new({ items });
    await menu.popup();
  });
  // A video in a comment or description: a quiet "Open in your video player" under it.
  new MutationObserver(() => {
    for (const v of document.querySelectorAll<HTMLVideoElement>('.md video:not([data-player])')) {
      v.dataset.player = '';
      const b = document.createElement('button');
      b.className = 'link video-open';
      b.textContent = 'Open in your video player';
      b.onclick = () => void openVideo(v).catch(() => openUrl(v.currentSrc || v.src));
      v.after(b);
    }
  }).observe(document.body, { childList: true, subtree: true });
  const { getCurrent, onOpenUrl } = await import('@tauri-apps/plugin-deep-link');
  const open = (urls: string[] | null) => {
    // lgtm://owner/repo/pull/n, or a GitLab MR's lgtm://host/group/…/project/pull/n (or …/-/merge_requests/n).
    const m = urls?.[0]?.replace(/^lgtm:\/\//, '').split(/[?#]/)[0].replace('/-/merge_requests/', '/pull/').match(/^([\w.:-]+(?:\/[\w.-]+)+)\/pull\/(\d+)\/?$/);
    const from = urls?.[0]?.match(/[?&]([a-z]+)=([\w-]{1,80})/); // the agent's session that sent it (its skill: ?claude=<id>, ?codex=<id>…)
    const t3 = urls?.[0]?.match(/[?&]t3=([\w-]{8,64}\/[\w:.-]{4,160})/); // and the T3 Code thread it runs in, if it does
    if (m) go(`/${m[1]}/pull/${m[2]}${from ? `?${from[1]}=${from[2]}${t3 ? `&t3=${t3[1]}` : ''}` : ''}`);
    const gist = urls?.[0]?.match(/^lgtm:\/\/gist\/([0-9a-f]{5,40})\b/i); // lgtm://gist/<id>
    if (gist) go(`/gist/${gist[1]}`);
  };
  open(await getCurrent()); // the link that launched the app
  await onOpenUrl(open);
  // The menu bar's own items (desktop/src-tauri/src/lib.rs), passed on as "lgtm:menu" with the item's id.
  const { listen } = await import('@tauri-apps/api/event');
  await listen<string>('menu', (e) => dispatchEvent(new CustomEvent('lgtm:menu', { detail: e.payload })));
  await listen<string>('open-route', (e) => go(e.payload)); // a notification clicked
}

// The app: the GitHub PR link on the clipboard, if there is one (only the link ever leaves the app's side).
export async function clipboardPR(): Promise<string | null> {
  return isDesktop ? command<string | null>('clipboard_pr').catch(() => null) : null;
}

// --- Updates: the newest release on GitHub, checked at most once a day ---
const RELEASES = 'https://api.github.com/repos/bukuwarung/lgtm/releases/latest';
// "0.10.0" > "0.9.1": compares numerically, part by part.
export const newer = (a: string, b: string) => {
  const [x, y] = [a, b].map((v) => v.replace(/^v/, '').split('.').map(Number));
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
};
// The newer version's number, or null when this one is the newest (or GitHub can't be reached).
export async function availableUpdate(): Promise<string | null> {
  let saved: { at: number; latest: string } | null = null;
  try {
    saved = JSON.parse(localStorage.getItem('updateCheck') ?? 'null');
  } catch {}
  if (!saved || Date.now() - saved.at > 24 * 3600 * 1000) {
    const latest = await fetch(RELEASES, { headers: { Accept: 'application/vnd.github+json' } })
      .then((r) => (r.ok ? r.json() : null))
      .then((r) => r?.tag_name as string | undefined, () => undefined);
    if (!latest) return null;
    saved = { at: Date.now(), latest };
    try {
      localStorage.setItem('updateCheck', JSON.stringify(saved));
    } catch {}
  }
  return newer(saved.latest, __APP_VERSION__) ? saved.latest.replace(/^v/, '') : null;
}
// The agent's session that sent a PR here (its lgtm-review skill opens lgtm://owner/repo/pull/n?<agent>=<id>), kept per
// PR: the Claude app's id (local_…) or a CLI's (a UUID), another agent's id. No agent: Claude Code's.
const SESSION_ID = /^[A-Za-z0-9_-]{8,80}$/;
export function linkSession(repo: string, n: number, id: string, agent?: AgentId) {
  if (!SESSION_ID.test(id)) return;
  try {
    localStorage.setItem(own(`claudeFrom:${repo}#${n}`), JSON.stringify({ id, at: Date.now(), ...(agent && agent !== 'claude' ? { agent } : {}) }));
  } catch {}
  dispatchEvent(new Event('lgtm:session-link')); // ✳ Claude buttons show it
}
// `kept`: you unlinked it (Unlink its session): remembered, so the description's session link doesn't link it again.
export function unlinkSession(repo: string, n: number, kept = false) {
  try {
    if (kept) localStorage.setItem(own(`claudeFrom:${repo}#${n}`), JSON.stringify({ unlinked: true }));
    else localStorage.removeItem(own(`claudeFrom:${repo}#${n}`));
  } catch {}
  dispatchEvent(new Event('lgtm:session-link'));
}
// A session ✳ Claude just started for this PR: once the Claude app records it (its first message names the PR), link
// it. Checks every 3 seconds for 10 minutes (the new session may wait for the user to send it).
const watching = new Set<string>();
export function linkNewClaude(repo: string, n: number, prUrl: string) {
  const key = `${repo}#${n}`;
  if (watching.has(key)) return;
  watching.add(key);
  const since = Date.now() - 5000;
  let tries = 0;
  const look = async () => {
    const s = (await getClaudeSessions().catch(() => [])).find((s) => s.prs.includes(prUrl) && s.lastActivityAt >= since);
    if (s) linkSession(repo, n, s.id);
    if (s || ++tries >= 200 || linkedSession(repo, n)) return void watching.delete(key);
    setTimeout(look, 3000);
  };
  setTimeout(look, 3000);
}
export type SessionLink = { id: string; at: number; seen?: number; agent?: AgentId; archived?: boolean }; // archived: by lgtm (archiveLinked)
export function linkedSession(repo: string, n: number): SessionLink | null {
  try {
    const v = JSON.parse(localStorage.getItem(own(`claudeFrom:${repo}#${n}`)) ?? 'null');
    return v && SESSION_ID.test(v.id) ? v : null;
  } catch {
    return null;
  }
}
// The time the PR was last opened here, kept with its link: "✳ updated" in the list means commits since.
export function seenClaudePR(repo: string, n: number) {
  const l = linkedSession(repo, n);
  if (!l) return;
  try {
    localStorage.setItem(own(`claudeFrom:${repo}#${n}`), JSON.stringify({ ...l, seen: Date.now() }));
  } catch {}
}

// A message for a session, left where its lgtm-review skill reads it when the user says "check lgtm" there.
export async function leaveForSession(id: string, text: string): Promise<void> {
  if (isDesktop) return void (await command('agent_outbox', { id, text }));
  const res = await fetch('/agent-outbox', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, text }) });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? 'Could not leave the message');
}

// A session archived once its PR is approved (Settings → Reviewing), or back (undo): an agent's whose CLI can
// (AGENTS[a].archives). Claude app sessions can't be: the app keeps them in memory and ignores its record changing (tried 2026-11-25).
export async function archiveSession(id: string, undo = false, agent?: AgentId): Promise<void> {
  if (isDesktop) return void (await command('archive_session', { id, undo, agent: agent ?? 'codex' }));
  const res = await fetch('/agent-archive', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, undo, agent: agent ?? 'codex' }) });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? "Couldn't archive it");
}


// A session's title and what it's doing (from the Claude app's record): null when there's no record (a Terminal
// session) or it's archived.
export type SessionState = { id: string; title: string; state: 'working' | 'waiting' | 'idle' } | null;
export async function claudeSessionState(id: string): Promise<SessionState> {
  if (isDesktop) return command<SessionState>('claude_session', { id });
  const res = await fetch(`/claude-session?id=${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error('Could not read the session');
  return res.json();
}

// An agent's lgtm-review skill (app/<agent>-skill.md, in its skills folder: lgtm.mjs AGENT_CLIS): whether it's there and
// current; install writes it.
export type SkillStatus = { installed: boolean; current: boolean; path: string };
export async function agentSkill(install = false, agent: AgentId = 'claude'): Promise<SkillStatus> {
  if (isDesktop) return command<SkillStatus>('agent_skill', { install, agent });
  const res = await fetch(`/agent-skill?agent=${agent}`, { method: install ? 'POST' : 'GET' });
  const d = await res.json().catch(() => ({ error: res.statusText }));
  if (!res.ok) throw new Error(d.error ?? 'Could not reach the skill');
  return d;
}

// `version`: the installed one's, '' when its agent doesn't say.
export async function agentMod(agent: AgentId = 'claude'): Promise<{ installed: boolean; version?: string }> {
  if (isDesktop) return command<{ installed: boolean; version?: string }>('agent_mod', { agent });
  const res = await fetch(`/agent-mod?agent=${agent}`);
  const d = await res.json().catch(() => ({ error: res.statusText }));
  if (!res.ok) throw new Error(d.error ?? 'Could not check for the mod');
  return d;
}

// The app: upgrade through Homebrew and restart (resolves only on failure: success restarts the app).
export const selfUpdate = () => command<void>('self_update');
// The top bar's Update button and ⌘K's: asks, then updates (Homebrew) and restarts; the browser version shows how, in Settings.
export function offerUpdate(v: string) {
  if (!isDesktop) return void ((location.hash = '/settings'), setTimeout(() => document.querySelector('.set-version')?.scrollIntoView({ block: 'center' }), 300));
  void ask(`Update LGTM to ${v}? It restarts when it's done.`, 'Update').then((ok) => {
    if (!ok) return;
    dispatchEvent(new CustomEvent('lgtm:toast', { detail: { text: `Updating to LGTM ${v}… it restarts when it's done.`, ms: 60000 } }));
    selfUpdate().catch((err) => reportError(`Couldn't update: ${err.message ?? err}`));
  });
}
// The update last found (availableUpdate's, kept a day), without asking GitHub: ⌘K lists it.
export function knownUpdate(): string | null {
  try {
    const saved = JSON.parse(localStorage.getItem('updateCheck') ?? 'null');
    return saved && newer(saved.latest, __APP_VERSION__) ? saved.latest.replace(/^v/, '') : null;
  } catch {
    return null;
  }
}
// A CLI lgtm works through, installed by its own command (Homebrew's, or its maker's script): the app's cli_install,
// the server's /cli-install. `tool`: gh, glab, slackcli, acli, or an agent's id.
// Slack's or Jira's sign-in (slackcli, acli), in the browser; it waits for you there: the app's cli_login, the server's /cli-login.
// macOS's icon style as its Dock draws LGTM: '' (Default), 'dark', 'clear-light', 'clear-dark', 'tinted-light' or
// 'tinted-dark' (public/app-icon-<look>.png); Automatic follows dark mode. From icon_style's AppleIconAppearanceTheme.
export const iconLook = (theme: string, dark: boolean): string => {
  const m = theme.match(/^(Regular|Clear|Tinted)(Light|Dark|Automatic)$/);
  if (!m) return '';
  const d = m[2] === 'Dark' || (m[2] === 'Automatic' && dark);
  return m[1] === 'Regular' ? (d ? 'dark' : '') : `${m[1].toLowerCase()}-${d ? 'dark' : 'light'}`;
};
export const iconStyle = (): Promise<string> =>
  isDesktop ? command<[string, boolean]>('icon_style').then(([t, d]) => iconLook(t, d), () => '') : Promise.resolve('');
export async function loginCli(tool: string): Promise<void> {
  if (isDesktop) return command<void>('cli_login', { tool });
  const res = await fetch('/cli-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tool }) });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? "Couldn't sign in");
}
export async function installCli(tool: string): Promise<void> {
  if (isDesktop) return command<void>('cli_install', { tool });
  const res = await fetch('/cli-install', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tool }) });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? "Couldn't install it");
}
export const UPGRADE = isDesktop ? 'brew upgrade --cask lgtm' : 'git pull && npm run build'; // the browser version: development only, from source

// --- Diagnostics (Help → Copy Diagnostics, Settings): what a bug report needs, with no tokens or PR text ---
// The last 50 errors, kept across launches (only the error lines: no tokens, no PR text), so a bug report days later
// still has them.
const errors: string[] = (() => {
  try {
    return JSON.parse(localStorage.getItem('errorLog') ?? '[]');
  } catch {
    return [];
  }
})();
// Something the user did failed (a review, a merge, a Slack message): main.tsx shows it in a red bar under the title
// bar until dismissed, review mode too.
// at: the PR it's about (its route), when that may not be the one on show (a review sent in the background): the bar
// names it and opens it.
export const reportError = (text: string, at?: { route: string; name: string }) => (recordError(`shown: ${at ? at.name + ': ' : ''}${text}`), dispatchEvent(new CustomEvent('lgtm:error', { detail: { text, at } })));

// confirm() in the Mac app's web view says no without asking (wry doesn't show it), so lgtm asks in its own dialog,
// named by its question. danger: it can't be taken back (a delete, a discard), so Cancel has the focus and a stray Enter
// keeps things as they are.
let askId = 0;
// A modal dialog closed by a press and a release on its backdrop. Not by a click on the dialog element itself: its own
// padding is the dialog too, and a click there threw away what was typed.
export function closeOnBackdrop(d: HTMLDialogElement | null) {
  if (!d || d.dataset.backdrop) return;
  d.dataset.backdrop = '1';
  const out = (e: PointerEvent) => ((r) => e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)(d.getBoundingClientRect());
  let down = false;
  d.addEventListener('pointerdown', (e) => void (down = out(e)));
  d.addEventListener('pointerup', (e) => down && out(e) && d.close());
}
export function ask(text: string, yes = 'OK', danger = false): Promise<boolean> {
  const d = document.createElement('dialog');
  d.className = danger ? 'ask danger' : 'ask'; // danger: its button red, as macOS draws one that can't be undone
  d.innerHTML = `<p id="ask-${++askId}"></p><form method="dialog"><button value="">Cancel</button><button class="primary" value="y"></button></form>`;
  d.setAttribute('aria-labelledby', `ask-${askId}`);
  d.querySelector('p')!.textContent = text;
  d.querySelector('.primary')!.textContent = yes;
  document.body.append(d);
  d.showModal();
  (d.querySelector(danger ? 'button:not(.primary)' : '.primary') as HTMLButtonElement).focus();
  return new Promise((done) => d.addEventListener('close', () => (done(d.returnValue === 'y'), d.remove())));
}

// ask() with a line to fill in: what was typed ('' when nothing), or null when cancelled. check: a checkbox's label,
// added (unticked) once it's known; none, no checkbox.
export function askText(text: string, yes: string, placeholder: string, check?: Promise<string | null>, danger = false): Promise<{ text: string; checked: boolean } | null> {
  const d = document.createElement('dialog');
  d.className = danger ? 'ask danger' : 'ask';
  d.innerHTML = `<p id="ask-${++askId}"></p><form method="dialog"><input maxlength="500"><button value="">Cancel</button><button class="primary" value="y"></button></form>`;
  d.setAttribute('aria-labelledby', `ask-${askId}`);
  d.querySelector('p')!.textContent = text;
  d.querySelector('.primary')!.textContent = yes;
  const input = d.querySelector('input')!;
  input.placeholder = placeholder;
  input.setAttribute('aria-label', placeholder);
  document.body.append(d);
  d.showModal();
  input.focus();
  const box = document.createElement('input');
  box.type = 'checkbox';
  check?.then((label) => {
    if (!label || !d.open) return;
    const l = document.createElement('label');
    l.append(box, ' ' + label);
    d.querySelector('form')!.insertBefore(l, input.nextSibling);
  });
  return new Promise((done) => d.addEventListener('close', () => (done(d.returnValue === 'y' ? { text: input.value.trim(), checked: box.checked } : null), d.remove())));
}

// ask() with a choice (a <select>, the first option picked): the value picked, or null when cancelled.
export function askChoice(text: string, yes: string, label: string, options: [string, string][]): Promise<string | null> {
  const d = document.createElement('dialog');
  d.className = 'ask';
  d.innerHTML = `<p id="ask-${++askId}"></p><form method="dialog"><select></select><button value="">Cancel</button><button class="primary" value="y"></button></form>`;
  d.setAttribute('aria-labelledby', `ask-${askId}`);
  d.querySelector('p')!.textContent = text;
  d.querySelector('.primary')!.textContent = yes;
  const sel = d.querySelector('select')!;
  sel.setAttribute('aria-label', label);
  for (const [v, l] of options) sel.add(new Option(l, v));
  document.body.append(d);
  d.showModal();
  (d.querySelector('.primary') as HTMLButtonElement).focus();
  return new Promise((done) => d.addEventListener('close', () => (done(d.returnValue === 'y' ? sel.value : null), d.remove())));
}

// A key pressed while an input method (Japanese, Chinese, Korean…) is composing: its Enter confirms a character, its
// arrows pick one, so a box's own Enter or arrow handling must leave it alone. keyCode 229: Safari (the app's WebKit)
// clears isComposing before the confirming Enter's keydown reaches the page.
export const composing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229;

export function recordError(text: string) {
  errors.push(`${new Date().toISOString().slice(0, 19)} ${text.slice(0, 300)}`);
  if (errors.length > 50) errors.shift();
  try {
    localStorage.setItem('errorLog', JSON.stringify(errors));
  } catch {}
}
if (typeof window !== 'undefined') {
  // Not "ResizeObserver loop…": a notice, not a failure (the sizes it held back arrive the next frame), raised when keeping
  // your place as files draw above it (review.tsx) draws more of them in the same frame.
  addEventListener('error', (e) => !/^ResizeObserver loop/.test(e.message ?? '') && recordError(`error: ${e.message}`));
  // Not GitHub out of reach (offline, a blip): no fault, and lgtm tries again by itself.
  addEventListener('unhandledrejection', (e) => !/^Couldn't reach GitHub/.test(e.reason?.message ?? '') && recordError(`unhandled: ${e.reason?.message ?? e.reason}`));
}

// Copies text. The app's web view refuses clipboard writes made after an await (the click's permission is gone), so the
// app copies it itself.
export const copyText = (text: string): Promise<void> => (isDesktop ? command('copy_text', { text }) : navigator.clipboard.writeText(text));

// Copies diagnostics. In a browser the clipboard write starts during the click and waits for the text (the sign-in
// checks take a few seconds, longer than a click's permission lasts).
export async function copyDiagnostics(): Promise<void> {
  if (isDesktop) return command('copy_text', { text: await diagnostics() });
  const blob = diagnostics().then((t) => new Blob([t], { type: 'text/plain' }));
  await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
}

// What used GitHub's limits this hour (github.ts sets it; it imports this file, not the other way).
let usage: () => string[] = () => [];
export const reportUsage = (f: () => string[]) => void (usage = f);
// Each coding agent's CLI, found (its version, signed in or not) or not, and the folders looked in, your home as ~.
async function agentLines(): Promise<string[]> {
  const { AGENTS, detectAgents } = await import('./agents.ts'); // agents.ts uses this file: loaded when asked
  const found = await detectAgents().catch(() => []);
  const path = await (isDesktop ? command<string>('search_path') : fetch('/search-path').then((r) => r.json()).then((j) => j.path as string)).catch(() => '?');
  const each = found.map((d) => `${AGENTS[d.id]?.name ?? d.id} ${d.version ? `${d.version}${d.auth ? (d.auth.ok ? ', signed in' : ', not signed in') : ''}` : 'not found'}`);
  return [`Coding agents: ${each.join('; ') || 'not checked'}`, `PATH: ${path}`];
}
export async function diagnostics(): Promise<string> {
  const i = await fetchIntegrations().catch((e) => e.message as string);
  const line = (name: string, s: { ok: boolean; error?: string }) => `${name}: ${s.ok ? 'ok' : `not working (${s.error ?? 'unknown'})`}`;
  return [
    `lgtm ${__APP_VERSION__}${__DEV_BUILD__ ? ` dev ${__COMMIT__}` : ''} (${isDesktop ? 'macOS app' : 'browser version'})`,
    navigator.userAgent,
    ...(typeof i === 'string' ? [`Integrations: ${i}`] : [line('Slack', i.slack), line('Jira', i.jira)]),
    ...(await agentLines()),
    ...usage(),
    `Recent errors:${errors.length ? '' : ' none'}`,
    ...errors.map((e) => `  ${e}`),
  ].join('\n');
}

// --- Export / import: everything lgtm keeps in this browser (or app) — preferences and pending drafts — as one
// JSON file, to move to the app or another machine. ---
// slack: the Slack people mapping and the PRs' Slack threads (QA requests too), kept in ~/.config/lgtm, not here.
export type Backup = { lgtm: 1; version: string; exportedAt: string; storage: Record<string, string>; slack?: { people: Record<string, string>; threads: Record<string, unknown> } };
type Threads = Record<string, unknown>;
const slackThreadsFile = (merge?: Threads): Promise<Threads> =>
  isDesktop ? command<Threads>('slack_threads', { merge: merge ?? null })
  : fetch('/slack-threads', merge ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ threads: merge }) } : {}).then(async (r) => (r.ok ? r.json() : Promise.reject(new Error((await r.json().catch(() => null))?.error ?? 'Slack threads failed'))));

// Your review guide as review-guide.md in ~/.config/lgtm, for the lgtm-review skills; '' removes it (reviewguide.ts).
export const saveGuideFile = (text: string): Promise<unknown> =>
  isDesktop ? command('review_guide_file', { text })
  : fetch('/review-guide', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) }).then(async (r) => (r.ok ? null : Promise.reject(new Error((await r.json().catch(() => null))?.error ?? 'Saving the review guide failed'))));

export async function makeBackup(): Promise<Backup> {
  const storage: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)!;
    storage[k] = localStorage.getItem(k) ?? '';
  }
  const [people, threads] = await Promise.all([getSlackPeople().then((p) => p.mine, () => null), slackThreadsFile().catch(() => null)]);
  return { lgtm: 1, version: __APP_VERSION__, exportedAt: new Date().toISOString(), storage, ...(people && threads ? { slack: { people, threads } } : {}) };
}

// Browser: a download. App: saved to ~/Downloads by the app (the page never names a path). Returns where it went.
export async function saveBackup(): Promise<string> {
  const text = JSON.stringify(await makeBackup(), null, 2);
  const date = new Date().toISOString().slice(0, 10);
  if (isDesktop) return command<string>('export_settings', { json: text, date });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = `lgtm-settings-${date}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  return `your downloads (${a.download})`;
}

// Adds the file's settings and drafts, replacing ones with the same name, and its Slack people and threads the same
// way (in ~/.config/lgtm); returns how many of each.
export async function restoreBackup(text: string): Promise<{ entries: number; people: number; threads: number }> {
  const b = JSON.parse(text) as Partial<Backup>;
  if (b?.lgtm !== 1 || typeof b.storage !== 'object' || !b.storage) throw new Error("This isn't an LGTM settings file.");
  const entries = Object.entries(b.storage).filter(([k, v]) => typeof k === 'string' && typeof v === 'string');
  for (const [k, v] of entries) localStorage.setItem(k, v);
  const people = Object.entries(b.slack?.people ?? {}).filter(([, id]) => typeof id === 'string' && id);
  for (let i = 0; i < people.length; i += 100) await saveSlackPeople(Object.fromEntries(people.slice(i, i + 100))); // 100 a request
  const threads = b.slack?.threads && typeof b.slack.threads === 'object' ? b.slack.threads : {};
  if (Object.keys(threads).length) await slackThreadsFile(threads);
  return { entries: entries.length, people: people.length, threads: Object.keys(threads).length };
}

export const slackEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// A web page in the default browser (the app) or a new tab.
export async function openExternal(url: string) {
  if (isDesktop) return (await import('@tauri-apps/plugin-opener')).openUrl(url);
  open(url, '_blank', 'noopener');
}

// Opens a claude:// link in the Claude desktop app (the app: through the opener plugin; the browser asks first).
export async function openAppLink(url: string) {
  if (isDesktop) return (await import('@tauri-apps/plugin-opener')).openUrl(url);
  location.href = url;
}

// Whether a desktop session a PR links is on this Mac (markdown.ts badgeSessionLinks): its title and last activity, or
// null. Claude's and Codex's only.
export type SessionHere = { title: string; at: number; archived?: boolean } | null;
export const sessionHere = (agent: 'claude' | 'codex', id: string): Promise<SessionHere> =>
  (isDesktop ? command<SessionHere>('session_here', { agent, id }) : fetch(`/session-here?agent=${agent}&id=${encodeURIComponent(id)}`).then((r) => (r.ok ? r.json() : null))).catch(() => null);

// Claude Code sessions whose first prompt links a PR, newest first (Settings → Coding agents; read from the Claude app's
// local records).
export type ClaudeSession = { id: string; cli: string; title: string; lastActivityAt: number; prs: string[] };
export async function getClaudeSessions(): Promise<ClaudeSession[]> {
  if (isDesktop) return command<ClaudeSession[]>('claude_sessions');
  const res = await fetch('/claude-sessions');
  if (!res.ok) throw new Error('Could not read Claude sessions');
  return res.json();
}

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const UNITS = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]] as const;
// How long since, as a duration: "3 days", "2 years".
export function since(when: string | number) {
  const s = (Date.now() - new Date(when).getTime()) / 1000;
  const [unit, size] = UNITS.find(([, n]) => s >= n) ?? ['minute', 60];
  const n = Math.max(1, Math.floor(s / size));
  return `${n} ${unit}${n > 1 ? 's' : ''}`;
}
// A length of time, short, as LGTM writes them all: 52 min, 2 h 15 min (to 5 minutes, under 10 hours), 14 h, 3 d.
// (An estimate adds ~: files.ts estimateLabel. "… ago" stays in words: ago.)
export const duration = (ms: number) => {
  const q = Math.max(1, Math.round(ms / 60_000));
  if (q < 60) return `${q} min`;
  if (q < 24 * 60) {
    const r = Math.round(q / 5) * 5, h = Math.floor(r / 60), m = r % 60;
    return h < 10 && m ? `${h} h ${m} min` : `${Math.round(q / 60)} h`;
  }
  return `${Math.round(q / 1440)} d`;
};
// What's open, in the window's title (the Window menu, Mission Control, screen sharing) and the tab's: "#412 Retry
// failed payments — LGTM", "Settings — LGTM". The tab's also starts with the count waiting on you ("(3) …").
let pageName = '', titleCount = 0;
const applyTitle = () => {
  const name = pageName ? `${pageName} — LGTM` : 'LGTM';
  document.title = titleCount ? `(${titleCount}) ${name}` : name;
  if (isDesktop) void import('@tauri-apps/api/window').then(({ getCurrentWindow }) => getCurrentWindow().setTitle(name)).catch(() => {});
};
export const setPageName = (n: string) => void (n !== pageName && ((pageName = n), applyTitle()));
export const setTitleCount = (n: number) => void (n !== titleCount && ((titleCount = n), applyTitle()));
// A change on screen drawn as a move (the engine's view transitions): what moved slides to its place, what's new fades
// in. Not with Reduce motion, in a window not on screen, nor where the engine has none: then it just happens. Preact
// draws on a microtask, so the move starts once the timeout after it has run.
export function moving(change: () => void) {
  type T = { ready: Promise<void>; finished: Promise<void> };
  const d = document as Document & { startViewTransition?: (update: () => Promise<void>) => T };
  if (!d.startViewTransition || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return change();
  const t = d.startViewTransition(() => (change(), new Promise<void>((r) => setTimeout(r))));
  // A newer move cuts this one short: its promises reject (AbortError), which is nothing to report.
  t.ready.catch(() => {});
  t.finished.catch(() => {});
}
export function ago(when: string | number) {
  const s = (new Date(when).getTime() - Date.now()) / 1000;
  const u = UNITS.find(([, n]) => Math.abs(s) >= n);
  return u ? rtf.format(Math.round(s / u[1]), u[0]) : 'just now';
}

// Per repo, the local checkout Claude Code should work in (Settings → Coding agents): { "owner/repo": "/path" }.
export function claudeFolder(repo: string): string | undefined {
  try {
    return JSON.parse(localStorage.getItem('claudeFolders') ?? '{}')[repo] || undefined;
  } catch {
    return undefined;
  }
}

// Threads I marked done without replying (the inbox's Done): not waiting on me until someone writes again. Each is
// kept as its last comment then; on this machine only, per account (GitHub has no such state).
export const repliesDone = (): Record<string, number> => {
  try {
    return JSON.parse(localStorage.getItem(own('repliesDone')) ?? '{}');
  } catch {
    return {};
  }
};
export function unmarkReplyDone(thread: string) {
  const d = repliesDone();
  delete d[thread];
  localStorage.setItem(own('repliesDone'), JSON.stringify(d));
}

// Something just left the screen and can come back: a toast with Undo for a few seconds (main.tsx shows "lgtm:toast").
export const offerUndo = (text: string, undo: () => unknown) =>
  dispatchEvent(new CustomEvent('lgtm:toast', { detail: { text, action: ['Undo', undo], ms: 6000 } }));

export function markReplyDone(thread: string, lastComment: number) {
  const d = repliesDone();
  d[thread] = lastComment;
  const keys = Object.keys(d);
  for (const k of keys.slice(0, Math.max(0, keys.length - 500))) delete d[k]; // the oldest go first
  localStorage.setItem(own('repliesDone'), JSON.stringify(d));
}

// What lgtm would notify me about, kept until I act on it (open its PR) or dismiss it: the bell's list. Kept whether
// or not desktop notifications are on; per account, on this machine; the newest 50.
export type Notice = { id: string; what: string; title: string; pr: string; at: number }; // pr: "owner/repo#n"
export const notices = (): Notice[] => {
  try {
    return JSON.parse(localStorage.getItem(own('notices')) ?? '[]');
  } catch {
    return [];
  }
};
const saveNotices = (list: Notice[]) => (localStorage.setItem(own('notices'), JSON.stringify(list.slice(0, 50))), dispatchEvent(new Event('lgtm:notices')));
export const addNotice = (what: string, title: string, pr: string) =>
  saveNotices([{ id: `${pr}:${what}:${Date.now()}`, what, title, pr, at: Date.now() }, ...notices().filter((n) => !(n.pr === pr && n.what === what))]);
export const dropNotices = (pick: (n: Notice) => boolean): Notice[] => {
  const all = notices();
  if (all.some(pick)) saveNotices(all.filter((n) => !pick(n)));
  return all.filter(pick);
};
// Dismissed ones back (Undo), newest first.
export const putBackNotices = (back: Notice[]) => saveNotices([...back, ...notices().filter((n) => !back.some((b) => b.id === n.id))].sort((a, b) => b.at - a.at));
