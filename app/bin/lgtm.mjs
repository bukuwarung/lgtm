#!/usr/bin/env node
// lgtm: serve the review UI on 127.0.0.1 and hand it the GitHub CLI's token.
// Usage: lgtm [https://github.com/owner/repo/pull/123]
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { mkdir, open as openFile, readdir, readFile, rename, stat, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// This server's version (a hash of its own code): a newer `lgtm` replaces an older one still running.
const VERSION = createHash('sha1').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex').slice(0, 12);
// Fixed port: drafts live in localStorage, which is per origin.
const PORT = Number(process.env.LGTM_PORT ?? 4517);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
// Your settings, including GitHub login → Slack user (ID, @handle or email): { "slackUsers": { "github-login": "U…" } }.
// Settings → Slack → People fills it in.
const CONFIG = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'lgtm', 'config.json');
// Slack DM thread per PR and person, so later reviews of a PR reply in the same thread: { "o/r#12:login": { channel, ts } }
const THREADS = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'lgtm', 'slack-threads.json');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

// Read per request so `gh auth login` / `gh auth switch` take effect on reload. `user`: one of the accounts gh is
// signed in to (Settings → Accounts picks it); none, gh's active one.
const GH_LOGIN = /^[A-Za-z0-9-]{1,39}$/;
const ghToken = (user = '') => {
  if (user && !GH_LOGIN.test(user)) throw new Error('Bad account');
  return execFileSync('gh', ['auth', 'token', ...(user ? ['--user', user] : [])], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
};
// The accounts gh is signed in to on github.com, and which is its active one. (gh exits non-zero when any account
// has a problem, but still prints them all.)
const ghAccounts = () =>
  new Promise((resolve) =>
    execFile('gh', ['auth', 'status', '--json', 'hosts'], { timeout: 30000 }, (_err, stdout) => {
      try {
        const all = JSON.parse(stdout).hosts?.['github.com'] ?? [];
        resolve(all.filter((a) => a.state === 'success').map((a) => ({ login: a.login, active: !!a.active })));
      } catch {
        resolve([]);
      }
    }),
  );

// GitLab through glab (https://gitlab.com/gitlab-org/cli), which owns the sign-in like gh does: the hosts it's signed in
// to, each with its account and where its API is, and a host's token, read per request so `glab auth login` applies on reload.
const GL_HOST = /^[a-z0-9.-]+(:\d+)?$/i;
const glab = (args) => execFileSync('glab', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000 }).trim();
// glab's token for a host. `refresh`: first a request through glab, which renews an OAuth token that has expired (glab
// renews only when it makes a request itself; lgtm reads the stored one).
const glabToken = (host, refresh = false) => {
  if (!GL_HOST.test(host)) throw new Error('Bad host');
  if (refresh) {
    try {
      glab(['api', 'user', '--hostname', host]);
    } catch {}
  }
  return glab(['config', 'get', 'token', '--host', host]);
};
// The hosts glab is signed in to, from its config file: each with its user and where its API is. Read directly, as
// `glab auth status` checks every token online (seconds); a bad token shows on the first request instead.
const GLAB_CONFIGS = [process.env.GLAB_CONFIG_DIR, process.env.XDG_CONFIG_HOME && join(process.env.XDG_CONFIG_HOME, 'glab-cli'), join(homedir(), 'Library', 'Application Support', 'glab-cli'), join(homedir(), '.config', 'glab-cli')]
  .filter(Boolean)
  .map((d) => join(d, 'config.yml'));
export function glabHosts(text) {
  const out = [];
  let inHosts = false, hostIndent = -1, cur = null;
  for (const line of text.split('\n')) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const indent = line.length - line.trimStart().length;
    if (!indent) {
      inHosts = /^hosts:\s*$/.test(line);
      continue;
    }
    if (!inHosts) continue;
    if (hostIndent < 0) hostIndent = indent;
    const kv = line.trim().match(/^("[^"]+"|'[^']+'|[^:]+):\s*(.*)$/);
    if (!kv) continue;
    const [k, v] = [kv[1].replace(/^["']|["']$/g, ''), kv[2].replace(/^["']|["']$/g, '').trim()];
    if (indent === hostIndent) out.push((cur = { host: k, user: '', api_host: '', api_protocol: '' }));
    else if (cur && k in cur && k !== 'host') cur[k] = v;
  }
  return out.filter((a) => a.user && GL_HOST.test(a.host)).map((a) => ({ host: a.host, login: a.user, api: `${a.api_protocol || 'https'}://${a.api_host || a.host}` }));
}
const glabAccounts = async () => {
  for (const f of GLAB_CONFIGS) {
    const text = await readFile(f, 'utf8').catch(() => null);
    if (text != null) return glabHosts(text);
  }
  return [];
};

async function readConfig() {
  try {
    return JSON.parse(await readFile(CONFIG, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw new Error(`Can't read ${CONFIG}: ${e.message}`);
  }
}

// Slack goes through slackcli (https://github.com/shaharia-lab/slackcli), which owns the sign-in:
// `slackcli auth login-auto`. LGTM_SLACK_DRY_RUN=1 resolves recipients without sending.
const DRY_RUN = process.env.LGTM_SLACK_DRY_RUN === '1';

function slackcli(args, input) {
  return new Promise((resolve) => {
    const child = execFile('slackcli', args, { timeout: 30000 }, (err, stdout, stderr) => {
      if (!err) return resolve({ ok: true, stdout });
      if (err.code === 'ENOENT') return resolve({ ok: false, error: 'slackcli is not installed (brew install shaharia-lab/tap/slackcli)' });
      // With --json, slackcli puts one JSON error object on the last stderr line.
      const last = stderr.trim().split('\n').pop() ?? '';
      let error = last || err.message;
      try {
        const e = JSON.parse(last).error;
        error = e.hint ? `${e.message} (${e.hint})` : e.message;
      } catch {
        // not JSON; keep the raw line
      }
      resolve({ ok: false, error });
    });
    child.stdin.end(input ?? '');
  });
}

// User ID, @handle or email: the forms slackcli resolves to a person. Also keeps flags out of the argument.
const SLACK_TARGET = /^(U[A-Z0-9]+|@[\w.-]+|[^\s@-][^\s@]*@[^\s@]+)$/;

async function readThreads() {
  try {
    return JSON.parse(await readFile(THREADS, 'utf8'));
  } catch {
    return {};
  }
}

async function saveThreads(threads) {
  await mkdir(dirname(THREADS), { recursive: true });
  await writeFile(THREADS + '.tmp', JSON.stringify(threads, null, 2));
  await rename(THREADS + '.tmp', THREADS); // atomic: a crash mid-write can't leave half a file
}

// DM each recipient: the team/personal mapping first, then their GitHub emails. Each PR gets one thread per person;
// later reviews reply in it (a fresh DM starts a new thread if the old one is gone).
// Links to this PR's Slack threads (one per person messaged), as message permalinks on the workspace's own URL.
let slackUrl; // https://<workspace>.slack.com/
async function prThreads(pr) {
  if (!PR_REF.test(pr)) return [];
  const found = await dmThreads(pr);
  const mine = Object.entries({ ...found, ...(await readThreads()) }).filter(([k]) => k.startsWith(pr + ':'));
  if (!mine.length) return [];
  slackUrl ??= slackcli(['team', 'info', '--json']).then((r) => (r.ok ? parseJson(r.stdout)?.url ?? null : null));
  const base = await slackUrl;
  if (!base) return [];
  const users = (await readConfig()).slackUsers ?? {};
  return Promise.all(
    mine.map(async ([k, t]) => {
      const login = k.slice(pr.length + 1);
      // Who it's with: as saved with the thread, else the Slack people mapping (threads from before it was saved).
      // "#qa": the QA request, in a channel: its name, no one's picture.
      const who = login.startsWith('#') ? null : await slackProfile(t.user ?? users[login]);
      return { login, url: `${base}archives/${t.channel}/p${t.ts.replace('.', '')}`, name: who?.name ?? t.name, image: who?.image, ...(t.last ? { last: true } : {}) }; // last: a message lgtm can take back
    }),
  );
}

// DMs you've already had about this PR (its link in a direct message, newest first): each becomes your thread with that
// person for it, when Slack people knows who they are on GitHub, so lgtm's messages to them reply there. Searched
// once a run per PR (slackcli search messages); saved with the threads lgtm starts itself.
const dmSearch = new Map();
// A message's own links: its text, and the URLs its previews unfurl (not their text: a stacked PR's preview lists the
// other layers).
const ownLinks = (m) => [m.text ?? '', ...(m.attachments ?? []).flatMap((a) => [a.from_url, a.original_url, a.app_unfurl_url, a.title_link])].join(' ');
function dmThreads(pr) {
  if (!dmSearch.has(pr))
    dmSearch.set(
      pr,
      (async () => {
        const [repo, n] = pr.split('#');
        const page = prPage(repo, n);
        const link = new RegExp(`${page.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\d)`);
        const r = await slackcli(['search', 'messages', page, '--json', '--limit', '40']);
        const users = (await readConfig()).slackUsers ?? {};
        const loginOf = Object.fromEntries(Object.entries(users).filter(([, v]) => /^U[A-Z0-9]+$/.test(v)).map(([l, v]) => [v, l]));
        const threads = await readThreads();
        const found = {};
        for (const m of (r.ok && parseJson(r.stdout)?.matches) || []) {
          if (!m.channel?.is_im || !link.test(ownLinks(m))) continue;
          const login = loginOf[m.channel.name]; // a DM's name is the other person's user ID
          const key = `${pr}:${login}`;
          if (!login || threads[key] || found[key]) continue;
          found[key] = { channel: m.channel.id, ts: m.permalink?.match(/thread_ts=([\d.]+)/)?.[1] ?? m.ts, user: m.channel.name };
        }
        if (Object.keys(found).length && !DRY_RUN) await saveThreads({ ...found, ...(await readThreads()) });
        return found;
      })().catch(() => ({})),
    );
  return dmSearch.get(pr);
}

// The workspace's custom emoji, name → image (an alias → ":its-name:", for the page to look up), once a run.
let emojiList;
const slackEmoji = () =>
  (emojiList ??= slackcli(['emoji', 'list', '--json']).then((r) => {
    const all = (r.ok && parseJson(r.stdout)?.emoji) || [];
    return Object.fromEntries(all.map((e) => [e.name, e.is_alias ? `:${e.alias_for}:` : e.url]));
  }));

// A Slack user's name and picture (a user ID, @handle or email), looked up once a run.
const profiles = new Map();
function slackProfile(user) {
  if (typeof user !== 'string' || !SLACK_TARGET.test(user)) return null;
  if (!profiles.has(user))
    profiles.set(
      user,
      slackcli(['users', 'info', user, '--json']).then((r) => {
        const d = r.ok ? parseJson(r.stdout) : null;
        const u = d?.user ?? d;
        if (!u) return null;
        const p = u.profile ?? {};
        return { id: u.id, name: [p.display_name, p.real_name, u.real_name, u.name].find(Boolean), image: p.image_72 ?? p.image_48 };
      }),
    );
  return profiles.get(user);
}

// Slack statuses ("🌴 Vacation", "Out sick") of GitHub people, through their Slack mapping, for picking a reviewer.
// Asked fresh each time: statuses change during the day.
async function slackPresence(logins) {
  const users = (await readConfig()).slackUsers ?? {};
  const pairs = await Promise.all(
    (logins ?? []).filter((l) => LOGIN.test(l) && SLACK_ID.test(users[l] ?? '')).slice(0, 20).map(async (l) => {
      const r = await slackcli(['users', 'info', users[l], '--json']);
      const d = r.ok ? parseJson(r.stdout) : null;
      const p = (d?.user ?? d)?.profile;
      // Their name, picture (only one they set: Slack's default face says nothing) and time zone too; gone: deactivated.
      return p ? [l, { text: p.status_text ?? '', emoji: p.status_emoji ?? '', until: p.status_expiration ?? 0, name: p.real_name || p.display_name || '', face: p.is_custom_image ? p.image_72 ?? '' : '', tz: (d?.user ?? d)?.tz ?? '', ...((d?.user ?? d)?.deleted ? { gone: true } : {}) }] : null;
    }),
  );
  return Object.fromEntries(pairs.filter(Boolean));
}

// --- GitHub ↔ Slack people (Settings) ---

// A GitHub login, or a GitLab person as login@host (so a GitLab name never reaches a GitHub person's Slack).
const LOGIN = /^(?:[\w-]{1,39}|[\w.-]{1,255}@[\w.:-]{1,253})$/;
// A PR: owner/repo#12, or a GitLab MR as host/group/…/project#12.
const PR_REF = /^[\w.:-]+(?:\/[\w.-]+)+#\d+$/;
// Where a PR's own page is, for finding it in Slack messages.
const prPage = (repo, n) => (repo.split('/')[0].includes('.') ? `${repo}/-/merge_requests/${n}` : `github.com/${repo}/pull/${n}`);
const SLACK_ID = /^U[A-Z0-9]{6,}$/;
// slackcli may print a spinner line first, and prints nothing at all for an empty search.
// The JSON object in a CLI's output: some print a spinner line before it, and some (slackcli) an update notice after.
const parseJson = (out = '') => {
  try {
    return JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
  } catch {
    return null;
  }
};

// The current GitHub → Slack mapping (yours, in the config).
async function slackPeople() {
  return { mine: (await readConfig()).slackUsers ?? {} };
}

// Best guesses for people without a mapping: an exact email match first (their verified company email on GitHub),
// then their GitHub name, then their login's first word, each only when Slack finds exactly one live person.
// The Slack user a link or ID points to: a profile (…/team/U…), a user ID (U…, <@U…>), or a DM (…/archives/D…), whose
// other member it is (the one that isn't you).
let slackMe;
async function slackUserIn(q) {
  const user = q.match(/(?:\/team\/|^<?@?)(U[A-Z0-9]{6,})>?$/)?.[1];
  if (user) return user;
  const dm = q.match(/(?:\/archives\/|^)(D[A-Z0-9]{6,})\b/)?.[1];
  if (!dm) return null;
  slackMe ??= slackcli(['auth', 'whoami', '--json']).then((r) => parseJson(r.stdout)?.user_id);
  const [me, r] = await Promise.all([slackMe, slackcli(['conversations', 'members', 'list', dm, '--json'])]);
  return (parseJson(r.stdout)?.members ?? []).find((m) => m !== me) ?? null;
}

async function findSlack(people) {
  if (!Array.isArray(people) || people.length > 50) throw new Error('Bad request');
  const one = (u, via) => ({ id: u.id, label: u.real_name || u.profile?.real_name || u.name, display: u.profile?.display_name || '', via });
  const out = [];
  for (let p of people) {
    if (!LOGIN.test(p?.login ?? '')) continue;
    let found = null;
    for (const email of (Array.isArray(p.emails) ? p.emails : []).slice(0, 5)) {
      if (typeof email !== 'string' || !/^[^\s@-][^\s@]*@[^\s@]+$/.test(email)) continue;
      const r = await slackcli(['users', 'info', email, '--json']);
      let u = r.ok && parseJson(r.stdout);
      // Slack looks people up by email for app tokens only: with a person's sign-in, a people search for it, and the
      // one whose email it is.
      if (!u?.id) {
        const s = await slackcli(['search', 'people', email, '--json', '--limit', '5']);
        u = (s.ok ? parseJson(s.stdout)?.people ?? [] : []).find((x) => x.profile?.email?.toLowerCase() === email.toLowerCase());
      }
      if (u?.id && !u.deleted) {
        found = one(u, 'email');
        break;
      }
    }
    // Who else it could be, when there's no single match, to pick from (and a search typed by hand, first).
    const candidates = [];
    // A Slack link or ID typed in: that person, a DM's other member, or a profile.
    const id = typeof p.query === 'string' ? await slackUserIn(p.query.trim()) : null;
    if (id) {
      const r = await slackcli(['users', 'info', id, '--json']);
      const u = r.ok && parseJson(r.stdout);
      if (u?.id && !u.deleted) candidates.push(one(u, 'search'));
      p = { ...p, query: undefined };
    }
    // emailOnly: lgtm matching people by itself, which saves only what's certain.
    for (const [query, via] of [[p.query, 'search'], [p.name, 'name'], [p.login.split('@')[0].split(/[-_.]/)[0], 'username']]) {
      if (found || p.emailOnly === true || typeof query !== 'string' || query.trim().length < 2 || query.startsWith('-')) continue;
      const r = await slackcli(['search', 'people', query.slice(0, 100), '--json', '--limit', '5']);
      const live = r.ok ? (parseJson(r.stdout)?.people ?? []).filter((u) => !u.deleted && !u.is_bot) : [];
      if (live.length === 1 && via !== 'search') found = one(live[0], via);
      for (const u of live) if (candidates.length < 6 && !candidates.some((c) => c.id === u.id)) candidates.push(one(u, via));
    }
    out.push({ login: p.login, ...(found ?? (candidates.length ? { candidates } : {})) });
  }
  return out;
}

// Saves to your config (~/.config/lgtm/config.json); an empty id removes the entry.
async function saveSlackPeople(map) {
  const entries = Object.entries(map ?? {});
  if (!entries.length || entries.length > 100 || entries.some(([l, id]) => !LOGIN.test(l) || (id !== '' && !SLACK_ID.test(id)))) throw new Error('Bad request');
  const config = await readConfig();
  const mine = { ...(config.slackUsers ?? {}) };
  for (const [l, id] of entries) id ? (mine[l] = id) : delete mine[l];
  await mkdir(dirname(CONFIG), { recursive: true });
  await writeFile(CONFIG + '.tmp', JSON.stringify({ ...config, slackUsers: mine }, null, 2));
  await rename(CONFIG + '.tmp', CONFIG);
  return slackPeople();
}

// The message's GitHub mentions as Slack ones: <@gh:login> (and <@gh:*>, the one it's for) becomes <@U…> for whoever
// that is on Slack (the Slack people mapping, or for the recipient their email), else stays @login.
const MENTION = /<@gh:([\w.-]{1,255}@[\w.:-]{1,253}|[A-Za-z0-9-]{1,39}|\*)>/g;
async function mentions(text, recipient, users) {
  if (!text.includes('<@gh:')) return text;
  const found = new Map();
  for (const [, who] of text.matchAll(MENTION)) {
    if (found.has(who)) continue;
    const login = who === '*' ? recipient.login : who;
    const target = users[login] ?? (login === recipient.login ? recipient.emails[0] : undefined);
    const id = /^U[A-Z0-9]+$/.test(target ?? '') ? target : (await slackProfile(target))?.id;
    found.set(who, id ? `<@${id}>` : `@${login}`);
  }
  return text.replace(MENTION, (_, who) => found.get(who));
}

// The PRs' Slack threads (slack-threads.json), for Settings → Backup: all of them, or a backup's merged in (its
// entries replace ones with the same key).
const THREAD_KEY = /^[\w.:-]+(?:\/[\w.-]+)+#\d+:(#qa|[\w-]{1,39}|[\w.-]{1,255}@[\w.:-]{1,253})$/;
async function backupThreads(incoming) {
  const threads = await readThreads();
  if (incoming === undefined) return threads;
  const ok = (v) => v && /^[CDG][A-Z0-9]+$/.test(v.channel) && /^\d+\.\d+$/.test(v.ts) && ['user', 'name'].every((k) => v[k] == null || (typeof v[k] === 'string' && v[k].length <= 200));
  const entries = Object.entries(incoming ?? {});
  if (entries.length > 5000 || !entries.every(([k, v]) => THREAD_KEY.test(k) && ok(v))) throw new Error('Bad request');
  for (const [k, v] of entries) threads[k] = { channel: v.channel, ts: v.ts, ...(v.user ? { user: v.user } : {}), ...(v.name ? { name: v.name } : {}) };
  await saveThreads(threads);
  return threads;
}

// A #name as its channel (Slack's channel search, exact name): slackcli's own lookup by name pages through every channel,
// slower than its time limit. An ID or link as it is.
async function channelId(channel) {
  if (!channel.startsWith('#')) return { id: channel };
  const r = await slackcli(['search', 'channels', channel.slice(1), '--json', '--limit', '20']);
  if (!r.ok) return { error: r.error };
  const all = parseJson(r.stdout)?.channels ?? [];
  const c = all.find((x) => x.name === channel.slice(1));
  // Not that name: the one it most likely meant (one starting with it, else one containing it), to offer.
  const near = all.find((x) => x.name.startsWith(channel.slice(1))) ?? all.find((x) => x.name.includes(channel.slice(1)));
  return c ? { id: c.id, name: '#' + c.name } : { error: `no channel named ${channel}${near ? ` (did you mean #${near.name}?)` : ''}` };
}

// A message in a channel (the QA request, Settings → Slack): its ID, #name or link. Back: its permalink.
const SLACK_CHANNEL = /^([CG][A-Z0-9]+|#[\w.-]+|https:\/\/[\w-]+\.slack\.com\/archives\/[CG][A-Z0-9]+\/?)$/;
// ✅ on the posts outside DMs where the PR's author linked it (their review request), once it's approved or merged
// (Settings → Slack). author: a GitHub login matched on Slack; none: you. Not your QA request. Searched fresh each time;
// back: where they were.
async function requestPosts({ pr, author }) {
  if (typeof pr !== 'string' || !PR_REF.test(pr) || (author != null && (typeof author !== 'string' || author.length > 100))) throw new Error('Bad Slack request');
  slackMe ??= slackcli(['auth', 'whoami', '--json']).then((r) => parseJson(r.stdout)?.user_id);
  const by = author ? (await readConfig()).slackUsers?.[author] : await slackMe;
  if (!/^U[A-Z0-9]+$/.test(by ?? '')) return [];
  const [repo, n] = pr.split('#');
  const page = prPage(repo, n);
  const link = new RegExp(`${page.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\d)`);
  const qa = (await readThreads())[`${pr}:#qa`]?.ts;
  const r = await slackcli(['search', 'messages', page, '--json', '--limit', '40']);
  return ((r.ok && parseJson(r.stdout)?.matches) || []).filter((m) => m.channel && !m.channel.is_im && m.user === by && m.ts !== qa && link.test(ownLinks(m))).slice(0, 3);
}
const postedIn = (m) => (m.channel.is_mpim ? 'a group message' : `#${m.channel.name}`);
async function markDone(b) {
  const done = new Set();
  for (const m of await requestPosts(b)) {
    const x = await slackcli(['messages', 'react', `--channel-id=${m.channel.id}`, `--timestamp=${m.ts}`, '--emoji', 'white_check_mark', '--json', ...(DRY_RUN ? ['--dry-run'] : [])]);
    if (x.ok || /already_reacted/.test(x.error)) done.add(postedIn(m));
  }
  return { done: [...done] };
}
// The GitHub app's posts for a PR in its channels (the thread it starts: "Pull request opened by…"), found once a run per
// PR: the PR's link searched among the GitHub app's posts, then only the threads whose first post is that PR's (another
// PR's post can link it too). GitHub's only.
const appThreads = new Map();
async function githubAppThreads(pr) {
  if (appThreads.has(pr)) return appThreads.get(pr);
  const [repo, n] = pr.split('#');
  const page = prPage(repo, n);
  const own = new RegExp(`${page.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\d)`);
  const r = await slackcli(['search', 'messages', `"${page}"`, '--json', '--limit', '40']);
  const roots = new Map();
  for (const m of (r.ok && parseJson(r.stdout)?.matches) || []) {
    if (m.username !== 'github' || !m.channel?.id || m.channel.is_im) continue;
    const ts = m.permalink?.match(/thread_ts=(\d+\.\d+)/)?.[1] ?? m.ts;
    roots.set(`${m.channel.id} ${ts}`, { channel: m.channel.id, ts });
  }
  const out = [];
  for (const t of roots.values()) {
    const x = await slackcli(['conversations', 'read', t.channel, '--thread-ts', t.ts, '--limit', '1', '--json']);
    const first = parseJson(x.stdout)?.messages?.[0];
    if (first?.ts === t.ts && (first.attachments ?? []).some((a) => own.test(a.title ?? '') && /^Pull request /.test(a.pretext ?? ''))) out.push(t);
  }
  if (out.length) appThreads.set(pr, out);
  return out;
}
// 👀 on them when you open the PR to review it, ✅ once you approve, 📝 once you ask for changes (the others taken off):
// Settings → Slack. Back: the channels they're in (marked read once nothing waits for your review: markRead).
const SEEN_EMOJI = { eyes: 'eyes', approved: 'white_check_mark', changes: 'memo' };
async function markSeen({ pr, mark }) {
  if (typeof pr !== 'string' || !PR_REF.test(pr) || pr.split('/')[0].includes('.') || !Object.hasOwn(SEEN_EMOJI, mark)) throw new Error('Bad Slack request');
  const dry = DRY_RUN ? ['--dry-run'] : [];
  const channels = new Set();
  for (const t of await githubAppThreads(pr)) {
    const at = [`--channel-id=${t.channel}`, `--timestamp=${t.ts}`];
    for (const [k, e] of Object.entries(SEEN_EMOJI)) if (k !== mark) await slackcli(['messages', 'unreact', ...at, '--emoji', e, '--json', ...dry]);
    const x = await slackcli(['messages', 'react', ...at, '--emoji', SEEN_EMOJI[mark], '--json', ...dry]);
    if (x.ok || /already_reacted/.test(x.error)) channels.add(t.channel);
  }
  return { channels: [...channels] };
}
// These channels read up to their latest message (slackcli conversations mark-read): nothing waits for your review.
async function markRead({ channels }) {
  if (!Array.isArray(channels) || channels.length > 50 || !channels.every((c) => typeof c === 'string' && /^[CG][A-Z0-9]+$/.test(c))) throw new Error('Bad Slack request');
  const read = [];
  for (const c of channels) {
    const last = parseJson((await slackcli(['conversations', 'read', c, '--limit', '1', '--json'])).stdout)?.messages?.[0]?.ts;
    if (!last) continue;
    const x = await slackcli(['conversations', 'mark-read', c, '--ts', last, '--yes', '--json', ...(DRY_RUN ? ['--dry-run'] : [])]);
    if (x.ok) read.push(c);
  }
  return { read };
}
// The PR's review request (the latest of those markDone finds): where it is, with replies its link and the times of
// replies from others, or with text, a reply in its thread (a revert, said where the PR was asked about).
async function requestReply({ pr, author, text, replies }) {
  if (text != null && (typeof text !== 'string' || !text.trim() || text.length > 4000)) throw new Error('Bad Slack request');
  const [m] = await requestPosts({ pr, author });
  if (!m) return { where: null };
  // The thread it's in: its own, or, when the request is itself a reply (in a channel's daily review thread, say), that one.
  const root = m.thread_ts ?? m.permalink?.match(/thread_ts=(\d+\.\d+)/)?.[1] ?? m.ts;
  if (text != null) {
    const body = await mentions(text, { login: '', emails: [] }, (await readConfig()).slackUsers ?? {}); // <@gh:login> tags them
    const r = await slackcli(['messages', 'send', `--recipient-id=${m.channel.id}`, `--thread-ts=${root}`, '--message-file', '-', '--json', ...(DRY_RUN ? ['--dry-run'] : [])], body);
    if (!r.ok) throw new Error(r.error);
    if (DRY_RUN) return { where: postedIn(m), dryRun: r.stdout.trim() };
  }
  if (replies !== true) return { where: postedIn(m) };
  const r = await slackcli(['conversations', 'read', m.channel.id, '--thread-ts', root, '--json', '--limit', '200']);
  const said = (r.ok && parseJson(r.stdout)?.messages) || [];
  return { where: postedIn(m), url: m.permalink ?? null, replies: said.filter((x) => Number(x.ts) > Number(m.ts) && x.user !== m.user).map((x) => x.ts) };
}

// PRs someone asked you about on Slack in the last 7 days: a PR link in a DM to you, or beside a tag of you, from
// someone else. GitHub PRs; with lab, GitLab MRs (any host: the page keeps its own). One per PR, newest first: who
// (their GitHub login when Slack people knows them, else their Slack name and ID), the message, and its thread (to
// answer there). The page keeps the open ones not yet asked of you (github.ts slackAskedPRs).
const PR_LINK = /https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?!\d)/g;
const MR_LINK = /https:\/\/([\w.-]+)\/([\w./-]+?)\/-\/merge_requests\/(\d+)(?!\d)/g;
async function slackAsked(lab) {
  slackMe ??= slackcli(['auth', 'whoami', '--json']).then((r) => parseJson(r.stdout)?.user_id);
  const me = await slackMe;
  if (!/^U[A-Z0-9]+$/.test(me ?? '')) return [];
  const since = Date.now() / 1000 - 7 * 86_400;
  const words = lab ? 'merge_requests' : 'github.com pull';
  const [dms, tags] = await Promise.all([`${words} to:me`, `${words} <@${me}>`].map((q) => slackcli(['search', 'messages', q, '--json', '--limit', '50'])));
  const loginOf = Object.fromEntries(Object.entries((await readConfig()).slackUsers ?? {}).filter(([, v]) => /^U[A-Z0-9]+$/.test(v)).map(([l, v]) => [v, l]));
  const out = new Map();
  for (const [r, dm] of [[dms, true], [tags, false]])
    for (const m of (r.ok && parseJson(r.stdout)?.matches) || []) {
      if (!m.user || m.user === me || Number(m.ts) < since || (dm ? !m.channel?.is_im : !(m.text ?? '').includes(`<@${me}>`))) continue;
      const links = lab ? [...ownLinks(m).matchAll(MR_LINK)].map(([, h, path, n]) => `${h}/${path}#${n}`) : [...ownLinks(m).matchAll(PR_LINK)].map(([, o, name, n]) => `${o}/${name}#${n}`);
      const thread = m.thread_ts ?? m.permalink?.match(/thread_ts=(\d+\.\d+)/)?.[1] ?? m.ts;
      for (const pr of links)
        if (!out.has(pr) || out.get(pr).ts < m.ts) out.set(pr, { pr, login: loginOf[m.user] ?? null, user: m.user, url: m.permalink ?? null, ts: m.ts, channel: m.channel.id, thread });
    }
  const list = [...out.values()].sort((a, b) => b.ts.localeCompare(a.ts)).slice(0, 20);
  return Promise.all(list.map(async (a) => ({ ...a, name: a.login ? null : (await slackProfile(a.user))?.name ?? null })));
}
// Who I sent this PR's link to in a DM (Settings → Slack, slackSent): their GitHub logins (Slack people), newest first,
// with the message. The page keeps those GitHub or GitLab doesn't ask.
async function slackSentTo(pr) {
  if (typeof pr !== 'string' || !PR_REF.test(pr)) throw new Error('Bad Slack request');
  slackMe ??= slackcli(['auth', 'whoami', '--json']).then((r) => parseJson(r.stdout)?.user_id);
  const me = await slackMe;
  if (!/^U[A-Z0-9]+$/.test(me ?? '')) return [];
  const [repo, n] = pr.split('#');
  const page = prPage(repo, n);
  const link = new RegExp(`${page.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\d)`);
  const r = await slackcli(['search', 'messages', page, '--json', '--limit', '40']);
  const loginOf = Object.fromEntries(Object.entries((await readConfig()).slackUsers ?? {}).filter(([, v]) => /^U[A-Z0-9]+$/.test(v)).map(([l, v]) => [v, l]));
  const out = [];
  for (const m of (r.ok && parseJson(r.stdout)?.matches) || []) {
    if (!m.channel?.is_im || m.user !== me || !link.test(ownLinks(m))) continue;
    const login = loginOf[m.channel.name]; // a DM's name is the other person's user ID
    if (login && !out.some((o) => o.login === login)) out.push({ login, url: m.permalink ?? null });
  }
  return out;
}
// A reply in a thread (where you were asked: Settings → Slack). <@gh:login> tags them.
async function slackReply({ channel, thread, text }) {
  if (typeof channel !== 'string' || !/^[CDG][A-Z0-9]+$/.test(channel) || typeof thread !== 'string' || !/^\d+\.\d+$/.test(thread) || typeof text !== 'string' || !text.trim() || text.length > 4000) throw new Error('Bad Slack request');
  const body = await mentions(text, { login: '', emails: [] }, (await readConfig()).slackUsers ?? {});
  const r = await slackcli(['messages', 'send', `--recipient-id=${channel}`, `--thread-ts=${thread}`, '--message-file', '-', '--json', ...(DRY_RUN ? ['--dry-run'] : [])], body);
  if (!r.ok) throw new Error(r.error);
  return DRY_RUN ? { ok: true, dryRun: r.stdout.trim() } : { ok: true };
}

// kind 'review': a review request (Settings → Slack), found again by its link rather than kept.
async function postToChannel({ channel, text, pr, kind }) {
  if (typeof channel !== 'string' || !SLACK_CHANNEL.test(channel) || typeof text !== 'string' || !text.trim() || text.length > 4000 || typeof pr !== 'string' || !PR_REF.test(pr)) throw new Error('Bad Slack request');
  const to = await channelId(channel);
  if (to.error) throw new Error(to.error);
  const body = await mentions(text, { login: '', emails: [] }, (await readConfig()).slackUsers ?? {});
  const r = await slackcli(['messages', 'send', `--recipient-id=${to.id}`, '--message-file', '-', '--json', ...(DRY_RUN ? ['--dry-run'] : [])], body);
  if (!r.ok) throw new Error(r.error);
  if (DRY_RUN) return { url: null, dryRun: r.stdout.trim() };
  const sent = parseJson(r.stdout);
  // Kept with the PR's DM threads (slack-threads.json, as "<pr>:#qa": no GitHub login has a #), shown beside its title.
  if (sent?.channel_id && sent?.ts && kind !== 'review') {
    const threads = await readThreads();
    threads[`${pr}:#qa`] = { channel: sent.channel_id, ts: sent.ts, name: to.name ?? channel };
    await saveThreads(threads);
  }
  slackUrl ??= slackcli(['team', 'info', '--json']).then((x) => (x.ok ? parseJson(x.stdout)?.url ?? null : null));
  const base = await slackUrl;
  return { url: base && sent?.channel_id && sent?.ts ? `${base}archives/${sent.channel_id}/p${String(sent.ts).replace('.', '')}` : null };
}

// The QA requests' replies, per PR asked ("owner/repo#n", ones with a request): the times of replies from others, and
// the latest that signs it off ("signed off", "sign-off", "signoff"…) or raises an issue ("bug", "error", "crash"),
// which says so; a reply's forwarded message counts as its text. Read from Slack each time.
const SIGNED = /\bsign(?:ed)?[\s-]?off\b/i;
const ISSUE = /\b(bugs?|errors?|crash(?:es|ed|ing)?)\b/i;
async function qaThreads(prs) {
  const threads = await readThreads();
  slackMe ??= slackcli(['auth', 'whoami', '--json']).then((r) => parseJson(r.stdout)?.user_id);
  const me = await slackMe;
  const out = {};
  await Promise.all(
    prs.filter((pr) => PR_REF.test(pr) && threads[`${pr}:#qa`]).map(async (pr) => {
      const t = threads[`${pr}:#qa`];
      if (!/^[CG][A-Z0-9]+$/.test(t.channel) || !/^\d+\.\d+$/.test(t.ts)) return;
      const r = await slackcli(['conversations', 'read', t.channel, '--thread-ts', t.ts, '--json', '--limit', '200']);
      if (!r.ok) return;
      const replies = (parseJson(r.stdout)?.messages ?? []).filter((m) => m.ts !== t.ts && m.user !== me);
      const said = (m) => [m.text ?? '', ...(m.attachments ?? []).map((a) => a.fallback ?? a.text ?? '')].join('\n');
      const last = [...replies].reverse().find((m) => SIGNED.test(said(m)) || ISSUE.test(said(m)));
      out[pr] = { replies: replies.map((m) => m.ts), status: last ? (SIGNED.test(said(last)) ? 'signed' : 'issue') : null };
    }),
  );
  return out;
}

// Does the channel exist (Settings → Slack → QA channel)? A dry run of a message names it; an ID it can't name is read
// (one message) to tell. Nothing is sent.
async function checkChannel(channel) {
  if (typeof channel !== 'string' || !SLACK_CHANNEL.test(channel)) return { ok: false, error: "not a channel ID, #name or link" };
  const to = await channelId(channel);
  if (to.error) return { ok: false, error: to.error };
  if (to.name) return { ok: true, name: to.name, id: to.id };
  const r = await slackcli(['messages', 'send', `--recipient-id=${to.id}`, '--message-file', '-', '--json', '--dry-run'], '.');
  if (!r.ok) return { ok: false, error: r.error };
  const target = parseJson(r.stdout)?.target;
  if (target?.name) return { ok: true, name: target.name, id: target.id };
  const read = await slackcli(['conversations', 'read', target?.id ?? channel, '--limit', '1', '--json', '--fields', 'ts']);
  return read.ok ? { ok: true, id: target?.id ?? channel } : { ok: false, error: read.error };
}

// check: a dry run that sends nothing (the submit panel asks before you submit whether each recipient can be reached).
async function notify({ recipients, text, thread, check }) {
  const DRY = DRY_RUN || check === true;
  const valid = Array.isArray(recipients) && recipients.length <= 10 && typeof text === 'string' && text.length <= 4000 &&
    typeof thread === 'string' && PR_REF.test(thread) &&
    recipients.every((r) => typeof r?.login === 'string' && Array.isArray(r.emails) && r.emails.every((e) => typeof e === 'string') && (r.at === undefined || (Number.isInteger(r.at) && r.at > Date.now() / 1000 && r.at < Date.now() / 1000 + 120 * 86400)));
  if (!valid) throw new Error('Bad Slack request');
  const users = (await readConfig()).slackUsers ?? {};
  const threads = await readThreads();
  const results = await Promise.all(
    recipients.map(async ({ login, emails, at }) => {
      const body = await mentions(text, { login, emails }, users);
      // at: Slack posts it then (Unix seconds), lgtm needn't be running; its thread is known once it's posted.
      const send = (args) => slackcli(['messages', at ? 'schedule' : 'send', ...args, ...(at ? ['--at', String(at)] : []), '--message-file', '-', '--json', ...(DRY ? ['--dry-run'] : [])], body);
      const key = `${thread}:${login}`;
      const prev = threads[key];
      if (prev && /^[CDG][A-Z0-9]+$/.test(prev.channel) && /^\d+\.\d+$/.test(prev.ts)) {
        const r = await send([`--recipient-id=${prev.channel}`, `--thread-ts=${prev.ts}`]);
        if (r.ok) {
          const sent = DRY ? null : sentOf(r.stdout, at);
          if (sent?.ts) threads[key] = { ...threads[key], last: { channel: sent.channel, ts: sent.ts } }; // to take back (slackDelete)
          return { login, ok: true, threaded: true, ...(at ? { at } : {}), ...(sent ? { sent } : {}), ...(DRY ? { dryRun: r.stdout.trim() } : {}) };
        }
      }
      const targets = [users[login], ...emails].filter((t) => typeof t === 'string' && SLACK_TARGET.test(t));
      if (!targets.length) return { login, ok: false, error: `no Slack user known: map @${login} in Settings → Slack → People` };
      let error = '';
      for (const target of targets) {
        const r = await send([`--recipient-id=${target}`]);
        if (r.ok) {
          const sent = DRY ? null : sentOf(r.stdout, at);
          if (sent?.ts) threads[key] = { channel: sent.channel, ts: sent.ts, user: target, last: { channel: sent.channel, ts: sent.ts } }; // who it's with, for their name and picture
          return { login, ok: true, threaded: false, ...(at ? { at } : {}), ...(sent ? { sent } : {}), ...(DRY ? { dryRun: r.stdout.trim() } : {}) };
        }
        error = r.error;
      }
      return { login, ok: false, error };
    }),
  );
  if (!DRY) await saveThreads(threads);
  return results;
}

// What a send put in Slack, from slackcli's --json: a message (channel, ts) or, scheduled, its id until it's posted.
function sentOf(stdout, at) {
  const d = parseJson(stdout);
  if (!d?.channel_id) return null;
  return at ? (d.scheduled_message_id ? { channel: d.channel_id, scheduled: d.scheduled_message_id } : null) : d.ts ? { channel: d.channel_id, ts: d.ts } : null;
}

// Take back the message lgtm last sent someone about a PR (a review ask undone or withdrawn): `sent` as notify gave
// it, else the last one kept with their thread. A message that started the thread takes the thread with it.
async function slackDelete({ pr, login, sent }) {
  if (!PR_REF.test(pr ?? '') || typeof login !== 'string' || !/^[\w.-]{1,100}$/.test(login)) throw new Error('Bad Slack request');
  const threads = await readThreads();
  const key = `${pr}:${login}`;
  const msg = sent ?? threads[key]?.last;
  if (!msg) return { ok: false, error: 'no message from LGTM to take back' };
  if (!/^[CDG][A-Z0-9]+$/.test(msg.channel ?? '')) throw new Error('Bad Slack request');
  const dry = DRY_RUN ? ['--dry-run'] : [];
  let r;
  if (msg.scheduled) {
    if (!/^Q[A-Z0-9]+$/.test(msg.scheduled)) throw new Error('Bad Slack request');
    r = await slackcli(['messages', 'delete-scheduled', msg.scheduled, '--yes', '--json', ...dry]);
  } else {
    if (!/^\d+\.\d+$/.test(msg.ts ?? '')) throw new Error('Bad Slack request');
    const at = [`--channel-id=${msg.channel}`, `--timestamp=${msg.ts}`];
    r = await slackcli(['messages', 'delete', ...at, '--yes', '--json', ...dry]);
    // Some workspaces don't let people delete their messages; while it can still be edited, it's emptied to "-".
    if (!r.ok) {
      const e = await slackcli(['messages', 'edit', ...at, '--message', '-', '--json', ...dry]);
      if (!e.ok) {
        // Neither: a reply under it (in its thread) saying the ask is off.
        const root = threads[key]?.ts && /^\d+\.\d+$/.test(threads[key].ts) && threads[key].channel === msg.channel ? threads[key].ts : msg.ts;
        const f = await slackcli(['messages', 'send', `--recipient-id=${msg.channel}`, `--thread-ts=${root}`, '--message-file', '-', '--json', ...dry], 'No need to review this anymore, sorry for the noise.');
        if (!f.ok) return { ok: false, error: `Couldn't delete, edit or reply to it on Slack (${r.error}): delete it there yourself` };
        if (!DRY_RUN && threads[key]?.last?.ts === msg.ts) (delete threads[key].last, await saveThreads(threads));
        return { ok: true, followedUp: true };
      }
      if (!DRY_RUN && threads[key]?.last?.ts === msg.ts) (delete threads[key].last, await saveThreads(threads));
      return { ok: true, edited: true };
    }
  }
  if (!r.ok) return { ok: false, error: r.error };
  if (!DRY_RUN && threads[key] && !msg.scheduled) {
    if (threads[key].ts === msg.ts) delete threads[key];
    else if (threads[key].last?.ts === msg.ts) delete threads[key].last;
    await saveThreads(threads);
  }
  return { ok: true };
}

async function readJson(req, max = 65536) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > max) throw new Error('Request too large');
  }
  return JSON.parse(body);
}

// Tail of a GitHub Actions job log, via gh (the logs API redirects to storage the page can't read cross-origin).
function jobLog(repo, job, user) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^\d+$/.test(job)) return Promise.reject(new Error('Bad job'));
  let env;
  try {
    env = user ? { ...process.env, GH_TOKEN: ghToken(user) } : undefined; // gh api as the account lgtm uses
  } catch (e) {
    return Promise.reject(e);
  }
  // Newer gh refuses to print escape sequences without --allow-escape-sequences; older gh doesn't know the flag.
  const run = (extra) =>
    new Promise((resolve, reject) =>
      execFile('gh', ['api', ...extra, `repos/${repo}/actions/jobs/${job}/logs`], { maxBuffer: 1 << 27, timeout: 30000, env }, (err, stdout, stderr) =>
        err ? reject(new Error(stderr.trim().split('\n').pop() || err.message)) : resolve(stdout),
      ),
    );
  return run(['--allow-escape-sequences'])
    .catch((e) => (/unknown flag/.test(e.message) ? run([]) : Promise.reject(e)))
    .then((stdout) => {
      // Drop terminal colour/control sequences (CSI and OSC) that CI tools print.
      const plain = stdout.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').replace(/\r/g, '');
      const lines = plain.trimEnd().split('\n').map((l) => l.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, ''));
      // End at the last error GitHub marked, not at the post-job cleanup that follows it.
      const end = lines.findLastIndex((l) => l.startsWith('##[error]')) + 1 || lines.length;
      return lines.slice(Math.max(0, end - 60), end).join('\n');
    });
}

// Ask Claude: the page's prompt (instructions, the file and the question) through Claude Code's CLI, signed in like the
// others. No tools and no saved session: Claude only reads what it's given and writes text back.
// `model` (an alias such as opus, or a full name) and `effort` (low … max): Settings → Claude Code → Prompts; none,
// Claude Code's own.
const CLAUDE_MODEL = /^[\w.[\]-]{1,80}$/, EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'], CODEX_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
// `agent`: an AGENT_CLIS id (claude, codex). `onDelta`: each piece of the answer as it's written (Claude Code's; Codex's
// comes whole, at the end).
// `cwd`: a read-only checkout of the repo (reviewWorktree) to read it from, as in a terminal: its CLAUDE.md or AGENTS.md,
// its skills, what they point to. Restricted (no shell, none of the repo's settings or hooks), reading only.
// `read`: filled with the repo files it opened there (relative to it; a skill as "skill: name"), to show which rules it
// went by.
// `keep`: its session kept to open later (Settings → Coding agents), its id put in keep.id.
// `use.tokens`: what it used, as its own usage report says: input, cache writes and output (cache reads, re-reading the
// same context at a tenth of the price, left out; Codex's input read from its cache likewise).
function agentText(input, model, effort, agent, onDelta, cwd, read = [], keep = null, use = {}) {
  if (typeof input !== 'string' || !input || input.length > 800_000) return Promise.reject(new Error('Bad request for Claude'));
  const cli = AGENT_CLIS[agent ?? 'claude'];
  if (!cli) return Promise.reject(new Error('Bad request: no such agent'));
  return cli.text(input, model, effort, onDelta, cwd, read, keep, use);
}
function claudeText(input, model, effort, onDelta, cwd, read = [], keep = null, use = {}) {
  if ((model && !CLAUDE_MODEL.test(model)) || (effort && !EFFORTS.includes(effort))) return Promise.reject(new Error('Bad request for Claude'));
  return new Promise((resolve, reject) => {
    const tools = cwd ? ['--restricted', '--tools', 'Read,Grep,Glob,Skill', '--allowedTools', 'Read,Grep,Glob,Skill', '--strict-mcp-config'] : ['--tools', ''];
    if (keep) keep.id = randomUUID();
    const args = ['-p', ...tools, ...(keep ? ['--session-id', keep.id] : ['--no-session-persistence']), '--output-format', 'stream-json', '--verbose', '--include-partial-messages', ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : [])];
    const child = spawn('claude', args, { cwd: cwd ?? homedir() });
    let text = '', result = null, err = '', buf = '', late = false;
    const timer = setTimeout(() => ((late = true), child.kill()), cwd ? 600000 : 300000); // reading the repo takes longer
    child.stdout.setEncoding('utf8').on('data', (d) => {
      buf += d;
      for (let n; (n = buf.indexOf('\n')) >= 0; buf = buf.slice(n + 1)) {
        let e;
        try {
          e = JSON.parse(buf.slice(0, n));
        } catch {
          continue;
        }
        if (e.type === 'stream_event' && e.event?.delta?.type === 'text_delta') (text += e.event.delta.text), onDelta?.(e.event.delta.text);
        else if (e.type === 'result') result = e;
        else if (e.type === 'rate_limit_event') claudeLimits = e.rate_limit_info?.unifiedWindows ?? claudeLimits;
        else if (cwd && e.type === 'assistant')
          for (const c of e.message?.content ?? []) {
            const f = c?.type === 'tool_use' && (c.name === 'Read' ? relTo(cwd, c.input?.file_path) : c.name === 'Skill' && c.input?.skill ? `skill: ${c.input.skill}` : null);
            if (f && !read.includes(f)) read.push(f);
          }
      }
    });
    child.stderr.setEncoding('utf8').on('data', (d) => (err = (err + d).slice(-8000)));
    child.stdin.on('error', () => {}); // it quit before reading it all: its exit says why
    child.on('error', (e) => (clearTimeout(timer), reject(e.code === 'ENOENT' ? new Error("Claude Code isn't installed (see claude.com/code), or not on the PATH") : e)));
    child.on('close', (code) => {
      clearTimeout(timer);
      if (late) return reject(new Error('Claude Code took too long and was stopped'));
      if (code || result?.is_error) {
        const last = err.trim().split('\n').pop() || String(result?.result ?? '').trim().split('\n').pop() || `Claude Code stopped (${code})`;
        if (/authenticat|log ?in|oauth|unauthori[sz]ed/i.test(last)) return reject(new Error("Claude Code isn't signed in: run `claude` in Terminal, then /login"));
        return reject(new Error(last));
      }
      const u = result?.usage ?? {};
      use.tokens = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0);
      resolve(String(result?.result ?? text).trim());
    });
    child.stdin.end(input);
  });
}

// The same through Antigravity's CLI (agy, signed in from its app or `agy`): its answer. It can't write, run commands,
// reach the web or use MCP servers (deny rules, in settings for this run only); outside `auto` mode it reads only its
// folder, a review's copy of the repo (a read elsewhere is refused, which ends its run). With no copy, an empty folder,
// and no reads at all. Its conversation is saved like any (`agy conversations`): removed after unless kept.
const AGY_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
const AGY_DENY = ['write_file(*)', 'command(*)', 'unsandboxed(*)', 'read_url(*)', 'execute_url(*)', 'download_url(*)', 'mcp(*)'];
async function antigravityText(input, model, effort, onDelta, cwd, read = [], keep = null, use = {}) {
  if ((model && !CLAUDE_MODEL.test(model)) || (effort && !AGY_EFFORTS.includes(effort))) throw new Error('Bad request for Antigravity');
  const dir = cwd ?? (await mkdtemp(join(tmpdir(), 'lgtm-agy-')));
  const settings = { agentMode: '', permissions: { deny: cwd ? AGY_DENY : [...AGY_DENY, 'read_file(*)'] } };
  const args = ['--output-format', 'stream-json', '--disable-slash-commands', '--settings', JSON.stringify(settings), ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : [])];
  let id = null;
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn('agy', args, { cwd: dir });
      let text = '', result = null, err = '', buf = '', late = false;
      const timer = setTimeout(() => ((late = true), child.kill()), cwd ? 600000 : 300000);
      child.stdout.setEncoding('utf8').on('data', (d) => {
        buf += d;
        for (let n; (n = buf.indexOf('\n')) >= 0; buf = buf.slice(n + 1)) {
          let e;
          try {
            e = JSON.parse(buf.slice(0, n));
          } catch {
            continue;
          }
          const u = e.step_update;
          id ||= e.conversation_id || u?.conversation_id || e.result?.conversation_id || null;
          if (u?.step_type === 'agent_response' && u.text_delta) (text += u.text_delta), onDelta?.(u.text_delta);
          else if (cwd && u?.step_type === 'tool' && u.state === 'DONE' && u.tool_name === 'read_file') {
            const f = relTo(cwd, u.tool_info?.parameters?.Path);
            if (f && !read.includes(f)) read.push(f);
          } else if (e.event === 'result') result = e.result;
        }
      });
      child.stderr.setEncoding('utf8').on('data', (d) => (err = (err + d).slice(-8000)));
      child.stdin.on('error', () => {});
      child.on('error', (e) => (clearTimeout(timer), reject(e.code === 'ENOENT' ? new Error("Antigravity's CLI isn't installed (brew install --cask antigravity-cli), or not on the PATH") : e)));
      child.on('close', (code) => {
        clearTimeout(timer);
        if (late) return reject(new Error('Antigravity took too long and was stopped'));
        use.tokens = result?.usage?.total_tokens ?? 0; // input (less cache reads) and output
        if (code || result?.status !== 'SUCCESS') {
          const last = result?.error || err.trim().split('\n').filter((l) => !l.startsWith('AGY_ERROR')).pop() || `Antigravity stopped (${code})`;
          if (/authenticat|log ?in|sign ?in|unauthori[sz]ed/i.test(last)) return reject(new Error("Antigravity isn't signed in: run `agy` in Terminal and sign in, then try again"));
          return reject(new Error(last.replace(/^error:\s*/i, '')));
        }
        const answer = String(result.response ?? text).trim();
        if (!answer && result.denied_actions?.length) return reject(new Error(`Antigravity stopped: it wasn't let ${result.denied_actions.map((a) => a.action).join(', ')} outside the PR`));
        resolve(answer);
      });
      child.stdin.end(input);
    });
  } finally {
    if (keep && id) keep.id = id;
    else if (id) execFile('agy', ['conversations', 'clean', '--yes', id], { timeout: 30000 }, () => {});
    if (!cwd) await rm(dir, { recursive: true, force: true });
  }
}
// The same through OpenCode (`opencode run`, its models: GitHub Copilot's or its own free ones): its answer. Locked down
// by a config for this run only (OPENCODE_CONFIG_CONTENT, a private server: --standalone, as its shared one ignores it):
// every permission and tool denied but read, glob and grep inside its folder (the review's copy of the repo), and with
// no copy, an empty folder and nothing at all. The repo's own opencode.json and Claude Code's files aren't read. A
// refused action is refused without asking (it can't ask in a run). Its session is deleted after unless kept.
const OC_READ = ['read', 'glob', 'grep'];
const opencodeLock = (read) =>
  JSON.stringify({
    update: 'disable',
    snapshots: false,
    default_agent: 'lgtm',
    permissions: [{ action: '*', resource: '*', effect: 'deny' }],
    policies: [
      { action: 'tool.use', resource: '*', effect: 'deny' },
      ...(read ? OC_READ.map((t) => ({ action: 'tool.use', resource: `${t}:*`, effect: 'allow' })) : []),
      ...['mcp.use', 'plugin.use', 'skill.use', 'experimental.server.pair'].map((action) => ({ action, resource: '*', effect: 'deny' })),
    ],
    agents: { lgtm: { description: 'lgtm read-only reviewer', mode: 'primary', permissions: [{ action: '*', resource: '*', effect: 'deny' }, ...(read ? [...OC_READ.map((action) => ({ action, resource: '*', effect: 'allow' })), { action: 'external_directory', resource: '*', effect: 'deny' }] : [])] } },
  });
const OC_MODEL = /^[\w.-]{1,40}\/[\w.:[\]-]{1,100}$/;
async function opencodeText(input, model, effort, onDelta, cwd, read = [], keep = null, use = {}) {
  if ((model && !OC_MODEL.test(model)) || (effort && !/^[\w-]{1,20}$/.test(effort))) throw new Error('Bad request for OpenCode');
  const dir = cwd ?? (await mkdtemp(join(tmpdir(), 'lgtm-oc-')));
  const { OPENCODE_CONFIG: _, ...env } = process.env;
  Object.assign(env, { OPENCODE_CONFIG_CONTENT: opencodeLock(!!cwd), OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_DISABLE_CLAUDE_CODE: '1', OPENCODE_DISABLE_AUTOUPDATE: '1' });
  const args = ['run', '--standalone', '--format', 'json', '--agent', 'lgtm', '--title', 'lgtm review', ...(model ? ['-m', effort ? `${model}#${effort}` : model] : [])];
  let id = null;
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn('opencode', args, { cwd: dir, env });
      let text = '', error = null, err = '', buf = '', late = false;
      use.tokens = 0;
      const timer = setTimeout(() => ((late = true), child.kill()), cwd ? 600000 : 300000);
      child.stdout.setEncoding('utf8').on('data', (d) => {
        buf += d;
        for (let n; (n = buf.indexOf('\n')) >= 0; buf = buf.slice(n + 1)) {
          let e;
          try {
            e = JSON.parse(buf.slice(0, n));
          } catch {
            continue;
          }
          id ||= e.sessionID || null;
          const p = e.part ?? {};
          if (e.type === 'step_start') text = ''; // the answer is the last step's text: earlier ones say what it reads
          else if (e.type === 'text' && p.text) (text += p.text), onDelta?.(p.text);
          else if (e.type === 'tool_use' && cwd && p.tool === 'read' && p.state?.status === 'completed') {
            const f = relTo(cwd, p.state.input?.path ?? p.state.input?.filePath);
            if (f && !read.includes(f)) read.push(f);
          } else if (e.type === 'step_finish') use.tokens += (p.tokens?.input ?? 0) + (p.tokens?.output ?? 0) + (p.tokens?.reasoning ?? 0);
          else if (e.type === 'error') error = e.error?.message || e.error?.type || 'OpenCode failed';
        }
      });
      child.stderr.setEncoding('utf8').on('data', (d) => (err = (err + d).slice(-8000)));
      child.stdin.on('error', () => {});
      child.on('error', (e) => (clearTimeout(timer), reject(e.code === 'ENOENT' ? new Error("OpenCode's CLI isn't installed (brew install opencode), or not on the PATH") : e)));
      child.on('close', (code) => {
        clearTimeout(timer);
        if (late) return reject(new Error('OpenCode took too long and was stopped'));
        if (code || error) return reject(new Error(error || err.trim().split('\n').pop() || `OpenCode stopped (${code})`));
        resolve(text.trim());
      });
      child.stdin.end(input);
    });
  } finally {
    if (keep && id) keep.id = id;
    else if (id) await new Promise((ok) => execFile('opencode', ['session', 'delete', id], { cwd: dir, timeout: 30000 }, ok));
    if (!cwd) await rm(dir, { recursive: true, force: true });
  }
}
// OpenCode's models (`opencode models`: provider/model), named by their model; null when it can't say.
const opencodeModels = () =>
  cliOut(['opencode', '--standalone', 'models']).then(
    (o) => o.split('\n').filter((l) => OC_MODEL.test(l.trim())).map((l) => ({ id: l.trim(), name: l.trim().split('/')[1], efforts: [] })),
    () => null,
  );

// The same through Grok's CLI (grok, signed in through Cursor): its answer. Locked down for this run only: its tools
// cut to reading (read_file, grep, list_dir; none with no copy of the repo), everything else disallowed and denied too
// (deny wins over the allow rules it takes from Claude Code's settings), in its `minimal` sandbox (reads only its folder),
// asking nothing (dontAsk: what needs asking is refused), and Claude Code's and Cursor's MCP servers, hooks, rules and
// skills not loaded. Its session is deleted after unless kept.
const GROK_OFF = 'run_terminal_cmd,search_replace,write,web_search,web_fetch,task,Agent,Shell,StrReplace,EditNotebook,Delete,Execute,CallMcpTool,GetMcpTools,FetchMcpResource,ListMcpResources,GenerateImage,GenerateVideo,image_gen,search_tool,use_tool,ask_user_question,AskQuestion,send_feedback,SendFeedback,exit_plan_mode,SwitchMode';
const GROK_DENY = ['Bash', 'Edit', 'Write', 'WebFetch', 'WebSearch', 'MCPTool(*)', 'Read(~/.grok/**)'];
const GROK_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const grokEnv = () => ({
  ...process.env,
  ...Object.fromEntries(['CLAUDE', 'CURSOR'].flatMap((w) => ['AGENTS', 'HOOKS', 'MCPS', 'RULES', 'SKILLS'].map((k) => [`GROK_${w}_${k}_ENABLED`, 'false']))),
  GROK_DISABLE_AUTOUPDATER: '1',
  GROK_MEMORY: '0',
  GROK_SUBAGENTS: '0',
  GROK_WEB_FETCH: '0',
  GROK_WORKFLOWS: '0',
  GROK_SANDBOX: 'minimal',
});
async function grokText(input, model, effort, onDelta, cwd, read = [], keep = null, use = {}) {
  if ((model && !CLAUDE_MODEL.test(model)) || (effort && !GROK_EFFORTS.includes(effort))) throw new Error('Bad request for Grok');
  const dir = cwd ?? (await mkdtemp(join(tmpdir(), 'lgtm-grok-')));
  const args = ['-p', '-', '--cwd', dir, '--output-format', 'streaming-json', '--permission-mode', 'dontAsk', '--sandbox', 'minimal', '--max-turns', '60', '--no-memory', '--no-subagents', '--no-plan', '--disable-web-search', '--tools', cwd ? 'read_file,grep,list_dir' : 'todo_write', '--disallowed-tools', cwd ? GROK_OFF : `${GROK_OFF},read_file,grep,list_dir`, ...[...GROK_DENY, ...(cwd ? [] : ['Read', 'Grep'])].flatMap((d) => ['--deny', d]), ...(model ? ['-m', model] : []), ...(effort ? ['--reasoning-effort', effort] : [])];
  let id = null;
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn('grok', args, { cwd: dir, env: grokEnv() });
      let text = '', end = null, error = null, err = '', buf = '', late = false;
      const timer = setTimeout(() => ((late = true), child.kill()), cwd ? 600000 : 300000);
      child.stdout.setEncoding('utf8').on('data', (d) => {
        buf += d;
        for (let n; (n = buf.indexOf('\n')) >= 0; buf = buf.slice(n + 1)) {
          let e;
          try {
            e = JSON.parse(buf.slice(0, n));
          } catch {
            continue;
          }
          if (e.type === 'text' && e.data) (text += e.data), onDelta?.(e.data);
          else if (e.type === 'tool_call') text = ''; // what it said before a tool isn't the answer
          else if (e.type === 'tool_call_update' && cwd && e.status === 'completed') {
            const f = relTo(cwd, e.rawOutput?.FileContent?.absolute_path);
            if (f && !read.includes(f)) read.push(f);
          } else if (e.type === 'end') (end = e), (id = e.sessionId ?? null);
          else if (e.type === 'error') error = e.message || 'Grok failed';
        }
      });
      child.stderr.setEncoding('utf8').on('data', (d) => (err = (err + d).slice(-8000)));
      child.stdin.on('error', () => {});
      child.on('error', (e) => (clearTimeout(timer), reject(e.code === 'ENOENT' ? new Error("Grok's CLI isn't installed (brew install --cask grok-build), or not on the PATH") : e)));
      child.on('close', (code) => {
        clearTimeout(timer);
        if (late) return reject(new Error('Grok took too long and was stopped'));
        const u = end?.usage ?? {};
        use.tokens = (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.reasoning_tokens ?? 0);
        if (code || error || !end) {
          const last = error || err.trim().split('\n').pop() || `Grok stopped (${code})`;
          if (/not logged in|unauthori[sz]ed|log ?in/i.test(last)) return reject(new Error("Grok isn't signed in: run `grok login` in Terminal, then try again"));
          return reject(new Error(last));
        }
        if (end.stopReason && end.stopReason !== 'end_turn') return reject(new Error(`Grok stopped: ${end.stopReason.replace(/_/g, ' ')}`));
        resolve(text.trim());
      });
      child.stdin.end(input);
    });
  } finally {
    if (keep && id) keep.id = id;
    else if (id) execFile('grok', ['sessions', 'delete', id], { timeout: 30000, env: grokEnv() }, () => {});
    if (!cwd) await rm(dir, { recursive: true, force: true });
  }
}
// The same through Kiro's CLI (`kiro-cli login`), as grokText: its v2 engine, pinned (v3 loads a folder's own hooks, agents
// and MCP servers), under an agent lgtm writes into the folder it runs in: no tools but reading and searching, those only
// inside that folder (anything else needs an approval, which a run on its own refuses), no MCP servers. Without a
// copy of the repo, no tools at all. It counts credits, not tokens: its `tokens` are thousandths of a credit (agents.ts
// AGENTS.kiro.credits), so a daily limit works the same.
const KIRO_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
async function kiroText(input, model, effort, onDelta, cwd, read = [], keep = null, use = {}) {
  if ((model && !CLAUDE_MODEL.test(model)) || (effort && !KIRO_EFFORTS.includes(effort))) throw new Error('Bad request for Kiro');
  const dir = realpathSync(cwd ?? (await mkdtemp(join(tmpdir(), 'lgtm-kiro-'))));
  const tools = cwd ? ['read', 'grep', 'glob'] : [];
  await mkdir(join(dir, '.kiro', 'agents'), { recursive: true });
  await writeFile(
    join(dir, '.kiro', 'agents', 'lgtm-review.json'),
    JSON.stringify({ name: 'lgtm-review', description: 'lgtm: reads this folder only', prompt: null, mcpServers: {}, tools, toolAliases: {}, allowedTools: [], resources: [], hooks: {}, toolsSettings: Object.fromEntries(tools.map((t) => [t, { allowedPaths: [`${dir}/**`] }])), includeMcpJson: false, model: null }),
  );
  const args = ['chat', '--no-interactive', '--agent', 'lgtm-review', '--agent-engine', 'v2', '--output-format', 'stream-json', '--wrap', 'never', ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : [])];
  let id = null;
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn('kiro-cli', args, { cwd: dir });
      let text = '', end = null, err = '', buf = '', late = false, credits = 0;
      const timer = setTimeout(() => ((late = true), child.kill()), cwd ? 600000 : 300000);
      child.stdout.setEncoding('utf8').on('data', (d) => {
        buf += d;
        for (let n; (n = buf.indexOf('\n')) >= 0; buf = buf.slice(n + 1)) {
          let e;
          try {
            e = JSON.parse(buf.slice(0, n));
          } catch {
            continue;
          }
          if (e.type === 'metadata') for (const m of e.data?.meteringUsage ?? []) if (m.unit === 'credit') credits += m.value ?? 0; // each turn's own
          const u = e.type === 'sessionUpdate' ? e.data?.update ?? {} : {};
          if (u.sessionUpdate === 'agent_message_chunk' && u.content?.text) (text += u.content.text), onDelta?.(u.content.text);
          else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') text = ''; // what it said before a tool isn't the answer
          if (u.sessionUpdate === 'tool_call_update' && cwd && u.kind === 'read' && u.status === 'completed')
            for (const o of u.rawInput?.operations ?? []) {
              const f = relTo(dir, o.path);
              if (f && !read.includes(f)) read.push(f);
            }
          else if (e.type === 'runFinished') (end = e.data ?? {}), (id = end.sessionId ?? null);
        }
      });
      child.stderr.setEncoding('utf8').on('data', (d) => (err = (err + d).slice(-8000)));
      child.stdin.on('error', () => {});
      child.on('error', (e) => (clearTimeout(timer), reject(e.code === 'ENOENT' ? new Error("Kiro's CLI isn't installed (brew install --cask kiro-cli), or not on the PATH") : e)));
      child.on('close', (code) => {
        clearTimeout(timer);
        if (late) return reject(new Error('Kiro took too long and was stopped'));
        use.tokens = Math.round(credits * 1000);
        if (code || !end || end.status !== 'success') {
          const last = end?.error?.message || end?.error || err.trim().split('\n').pop() || `Kiro stopped (${code})`;
          if (/not logged in|log ?in|unauthori[sz]ed/i.test(String(last))) return reject(new Error("Kiro isn't signed in: run `kiro-cli login` in Terminal, then try again"));
          return reject(new Error(String(last)));
        }
        resolve((text.trim() || end.finalText || '').trim()); // its finalText has what it said before its tools too
      });
      child.stdin.end(input);
    });
  } finally {
    if (keep && id) keep.id = id;
    else if (id) await new Promise((ok) => execFile('kiro-cli', ['chat', '--delete-session', id], { cwd: dir, timeout: 30000 }, () => ok()));
    if (!cwd) await rm(dir, { recursive: true, force: true });
  }
}
// Kiro's models (`kiro-cli chat --list-models`): those it offers your account.
const kiroModels = () =>
  cliOut(['kiro-cli', 'chat', '--list-models', '--format', 'json']).then(
    (o) => (JSON.parse(o).models ?? []).filter((m) => CLAUDE_MODEL.test(m.model_id ?? '')).map((m) => ({ id: m.model_id, name: m.model_name || m.model_id })),
    () => null,
  );
// Grok's models, as its CLI last fetched them (~/.grok/agent-host/models_cache.json), with the efforts each takes.
const grokModels = () =>
  readFile(join(homedir(), '.grok', 'agent-host', 'models_cache.json'), 'utf8').then(
    (t) =>
      Object.values(JSON.parse(t).models ?? {}).filter((m) => m.supportsAgent && CLAUDE_MODEL.test(m.name ?? '')).map((m) => ({
        id: m.name,
        name: m.clientDisplayName || m.name,
        efforts: (m.parameterDefinitions ?? []).filter((p) => p.id === 'reasoning_effort').flatMap((p) => p.parameterType?.enumParameter?.values ?? []).map((v) => v.value).filter((e) => GROK_EFFORTS.includes(e)),
      })),
    () => null,
  );
// The same through Hermes Agent (`hermes chat`, run by its gateway with the provider and model set up in it): its answer.
// Its file tools can't be cut to reading (they come with writing, and read anywhere), so it runs with no tools at all
// (-t ''): it's given the PR's text only, never a copy of the repo, and the repo's rules and its memory and skills aren't
// loaded (--ignore-rules). Local models can be slow: 30 minutes. Its session is deleted after unless kept.
const HERMES_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
async function hermesText(input, model, effort, onDelta, _cwd, _read, keep = null, use = {}) {
  if ((model && !CLAUDE_MODEL.test(model)) || (effort && !HERMES_EFFORTS.includes(effort))) throw new Error('Bad request for Hermes');
  const dir = await mkdtemp(join(tmpdir(), 'lgtm-hermes-'));
  const args = ['chat', '--query-file', '-', '--format', 'stream-json', '-t', '', '--ignore-rules', '--max-turns', '3', '--in', dir, ...(model ? ['-m', model] : []), ...(effort ? ['--reasoning', effort] : [])];
  let id = null;
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn('hermes', args, { cwd: dir });
      let text = '', result = null, err = '', buf = '', late = false;
      const timer = setTimeout(() => ((late = true), child.kill()), 1800000); // ponytail: a local model can take this long on a big PR
      child.stdout.setEncoding('utf8').on('data', (d) => {
        buf += d;
        for (let n; (n = buf.indexOf('\n')) >= 0; buf = buf.slice(n + 1)) {
          let e;
          try {
            e = JSON.parse(buf.slice(0, n));
          } catch {
            continue;
          }
          if (e.type === 'text' && e.text) (text += e.text), onDelta?.(e.text);
          else if (e.type === 'result') (result = e), (id = e.session_id || null);
        }
      });
      child.stderr.setEncoding('utf8').on('data', (d) => (err = (err + d).slice(-8000)));
      child.stdin.on('error', () => {});
      child.on('error', (e) => (clearTimeout(timer), reject(e.code === 'ENOENT' ? new Error("Hermes isn't installed, or not on the PATH") : e)));
      child.on('close', (code) => {
        clearTimeout(timer);
        if (late) return reject(new Error('Hermes took too long and was stopped'));
        use.tokens = (result?.tokens?.input ?? 0) + (result?.tokens?.output ?? 0);
        if (code || !result || result.exit_code || result.error) return reject(new Error(result?.error || err.trim().split('\n').pop() || `Hermes stopped (${code})`));
        resolve(String(result.text ?? text).trim());
      });
      child.stdin.end(input);
    });
  } finally {
    if (keep && id) keep.id = id;
    else if (id) execFile('hermes', ['sessions', 'delete', id, '--yes'], { timeout: 30000 }, () => {});
    await rm(dir, { recursive: true, force: true });
  }
}
// The same through T3 Code (`t3 thread start`, its app's server running): its reply. T3 Code has no read-only mode, so
// the agent in its thread can run commands and read anything (Settings warns of it); it runs in an empty folder, a T3
// Code project of LGTM's, and is never given a copy of the repo. `model`: claudeAgent/<slug> or codex/<slug> (t3Models),
// with `effort` as that provider's reasoning option. The thread stays in T3 Code: kept, it's the session.
const T3_HOME = () => process.env.T3CODE_HOME || join(homedir(), '.t3');
const T3_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultrathink'];
async function t3Text(input, model, effort, _onDelta, _cwd, _read, keep = null, use = {}) {
  const m = model ? model.match(/^(claudeAgent|codex)\/([\w.[\]-]{1,80})$/) : null;
  if ((model && !m) || (effort && !T3_EFFORTS.includes(effort))) throw new Error('Bad request for T3 Code');
  const dir = join(dirname(CONFIG), 't3-project');
  await mkdir(dir, { recursive: true });
  await cliOut(['t3', 'project', 'add', dir, '--title', 'LGTM']).catch(() => {}); // after the first time: already there
  const pick = m ? ['--provider', m[1], '--model', m[2], ...(effort ? ['--option', `${m[1] === 'codex' ? 'reasoningEffort' : 'effort'}=${effort}`] : [])] : [];
  use.tokens = 0; // T3 Code doesn't say
  return new Promise((resolve, reject) => {
    const child = spawn('t3', ['thread', 'start', dir, '-', '--wait', '--json', '--generate-title', ...pick], { cwd: dir });
    let out = '', err = '', late = false;
    const timer = setTimeout(() => ((late = true), child.kill()), 600000);
    child.stdout.setEncoding('utf8').on('data', (d) => (out += d));
    child.stderr.setEncoding('utf8').on('data', (d) => (err = (err + d).slice(-8000)));
    child.stdin.on('error', () => {});
    child.on('error', (e) => (clearTimeout(timer), reject(e.code === 'ENOENT' ? new Error("T3 Code's CLI isn't installed (npm install -g t3), or not on the PATH") : e)));
    child.on('close', (code) => {
      clearTimeout(timer);
      if (late) return reject(new Error('T3 Code took too long and was stopped'));
      let r = null;
      try {
        r = JSON.parse(out.trim().split('\n').pop());
      } catch {}
      if (keep && r?.threadId) keep.id = r.threadId;
      if (code === 2) return reject(new Error('Its T3 Code thread is waiting for an answer: open it in T3 Code'));
      if (code || !r || r.status === 'failed' || r.error) return reject(new Error(r?.error || err.trim().split('\n').pop() || `T3 Code stopped (${code})`));
      resolve(String(r.reply ?? '').trim());
    });
    child.stdin.end(input);
  });
}
// The models T3 Code offers, as its providers last listed them (~/.t3/caches): each switched-on provider's, with the
// efforts its reasoning option takes.
async function t3Models() {
  const all = [];
  for (const p of ['claudeAgent', 'codex']) {
    const d = await readFile(join(T3_HOME(), 'caches', `${p}.json`), 'utf8').then(JSON.parse, () => null);
    if (!d?.enabled) continue;
    for (const m of d.models ?? []) {
      const opt = (m.capabilities?.optionDescriptors ?? []).find((o) => o.id === 'effort' || o.id === 'reasoningEffort');
      all.push({ id: `${p}/${m.slug}`, name: m.name || m.slug, efforts: (opt?.options ?? []).map((o) => o.id).filter((e) => T3_EFFORTS.includes(e)) });
    }
  }
  return all.length ? all : null;
}
// Antigravity's models (`agy models`, from its server: "<id>\t<label>"), one per model, its efforts from the ids that end
// in one (gemini-4-neon-high: Gemini 4 Neon, high). None (not signed in): the model is typed.
const antigravityModels = () =>
  new Promise((resolve) =>
    execFile('agy', ['models'], { timeout: 15000 }, (e, out) => {
      if (e) return resolve(null);
      const by = new Map();
      for (const [id, label] of out.split('\n').map((l) => l.split('\t')).filter((l) => l.length === 2)) {
        const [, base, effort] = id.match(/^(.+)-(none|low|medium|high|xhigh|max)$/) ?? [, id];
        const m = by.get(base) ?? { id: base, name: effort ? label.replace(/\s*\([^)]*\)$/, '') : label, efforts: [] };
        if (effort) m.efforts.push(effort);
        by.set(base, m);
      }
      resolve(by.size ? [...by.values()] : null);
    }),
  );

// The coding agents' CLIs installed (Settings → Coding agents): each one's --version, or null.
const agentVersion = (bin) =>
  new Promise((resolve) => execFile(bin, ['--version'], { timeout: 15000 }, (err, stdout) => resolve(err ? null : stdout.trim().split('\n')[0].replace(/^(codex-cli\s+|t3 v|opencode v|grok\s+|Hermes Agent v|kiro-cli\s+)/, '').replace(/\s+\(.*$/, '').replace(/\s*\(Claude Code\)$/, '') || null)));
// Codex's models as its CLI last fetched them (~/.codex/models_cache.json): the ones it lists, each with the efforts it
// takes. None (no cache yet): the model is typed.
const codexModels = () =>
  readFile(join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'models_cache.json'), 'utf8').then(
    (t) => (JSON.parse(t).models ?? []).filter((m) => m.visibility === 'list' && typeof m.slug === 'string').map((m) => ({ id: m.slug, name: m.display_name || m.slug, efforts: (m.supported_reasoning_levels ?? []).map((e) => e.effort).filter((e) => CODEX_EFFORTS.includes(e)) })),
    () => null,
  );
const detectAgents = () => Promise.all([...Object.entries(AGENT_CLIS).map(async ([id, c]) => {
  const version = await agentVersion(c.bin);
  const [models, auth, latest] = version ? await Promise.all([c.models?.(), c.auth().catch(() => null), c.latest?.() ?? null]) : [];
  return { id, version, ...(c.models ? { models: models ?? null } : {}), auth: auth ?? null, latest: latest ?? null };
})]);

// How much of its plan's limits each agent has used, and when each resets (Settings → Reviewing; agentreview.ts rests an
// agent out of quota until then): [{ mins, used (%), resetsAt (ms) }], mins 0 for a plan's own period; null, unknown.
// Claude Code's from its last run here (it says only as it runs: ponytail, none until one has); Codex's from its
// app server, Grok's from `grok usage`: neither calls a model.
let claudeLimits = null;
async function agentUsage(agent) {
  if (agent === 'claude')
    return claudeLimits && Object.entries(claudeLimits).map(([k, w]) => ({ mins: { five_hour: 300, seven_day: 10080 }[k] ?? 0, used: Math.round((w.utilization ?? 0) * 100), resetsAt: (w.resetsAt ?? 0) * 1000 }));
  if (agent === 'grok') {
    const u = JSON.parse(await cliOut(['grok', 'usage', '--json']).catch(() => cliOut(['grok', 'usage', '--json']))); // again after one of its 503s
    return u.status === 'ok' && u.resetsAt ? [{ mins: 0, used: Math.round(u.usedPercent ?? 0), resetsAt: Date.parse(u.resetsAt) }] : null;
  }
  if (agent !== 'codex') return null;
  return new Promise((resolve) => {
    const child = spawn('codex', ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'] });
    const done = (v) => (clearTimeout(t), child.kill(), resolve(v));
    const t = setTimeout(() => done(null), 15000);
    let buf = '';
    child.on('error', () => done(null));
    child.stdout.on('data', (d) => {
      for (buf += d; buf.includes('\n'); buf = buf.slice(buf.indexOf('\n') + 1)) {
        try {
          const m = JSON.parse(buf.slice(0, buf.indexOf('\n')));
          if (m.id === 2) done(m.result ? [m.result.rateLimits?.primary, m.result.rateLimits?.secondary].filter(Boolean).map((w) => ({ mins: w.windowDurationMins ?? 0, used: Math.round(w.usedPercent ?? 0), resetsAt: (w.resetsAt ?? 0) * 1000 })) : null);
        } catch {}
      }
    });
    child.stdin.write(['{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"lgtm","version":"1"}}}', '{"jsonrpc":"2.0","method":"initialized"}', '{"jsonrpc":"2.0","id":2,"method":"account/rateLimits/read"}', ''].join('\n'));
  });
}

// The same through Codex's CLI (`codex login`), signed in like the others: its last message back. With every tool it has
// switched off (shell, browser, computer use, apps, images, MCP servers, web search) and read-only, in an empty
// folder: like Claude above, it only reads what it's given (a PR's text could otherwise steer it to read files and
// put them in a review lgtm posts). In a review's copy of the repo its shell is on, under a profile that can read
// nothing else (codexText).
const CODEX_OFF = ['shell_tool', 'unified_exec', 'browser_use', 'browser_use_external', 'computer_use', 'in_app_browser', 'apps', 'view_image'];
// `cwd`: the repo's copy (reviewWorktree), read through its shell under a permission profile that lets it read only
// that copy, the system's basics (:minimal) and Codex's own install, and write nothing, no network: not your home
// folder (your GitHub token, keys). Without one, no shell at all.
async function codexText(input, model, effort, cwd, read = [], keep = null, use = {}) {
  if ((model && !CLAUDE_MODEL.test(model)) || (effort && !CODEX_EFFORTS.includes(effort))) throw new Error('Bad request for Codex');
  const dir = await mkdtemp(join(tmpdir(), 'lgtm-codex-'));
  const off = cwd ? CODEX_OFF.filter((f) => !['shell_tool', 'unified_exec'].includes(f)) : CODEX_OFF;
  const bin = cwd && (process.env.PATH ?? '').split(':').map((d) => join(d, 'codex')).find((p) => { try { return statSync(p).isFile(); } catch { return false; } });
  const readable = bin ? [dirname(bin), dirname(dirname(realpathSync(bin)))] : []; // its helper runs from there
  const sandbox = cwd
    ? ['-c', 'default_permissions="lgtm_review"', '-c', `permissions.lgtm_review.filesystem={${[':minimal', ':workspace_roots', ...readable].map((p) => `${JSON.stringify(p)}="read"`).join(',')}}`]
    : ['--sandbox', 'read-only'];
  const out = join(dir, 'answer.txt');
  try {
    await new Promise((resolve, reject) => {
      const child = execFile(
        'codex',
        ['exec', '--skip-git-repo-check', ...(keep ? [] : ['--ephemeral']), ...sandbox, '--color', 'never', '-C', cwd ?? dir, ...off.flatMap((f) => ['--disable', f]),
          '-c', 'mcp_servers={}', '-c', 'web_search="disabled"', ...(model ? ['-m', model] : []), ...(effort ? ['-c', `model_reasoning_effort=${effort}`] : []), '--json', '-o', out, '-'],
        { cwd: cwd ?? dir, maxBuffer: 1 << 26, timeout: cwd ? 600000 : 300000 },
        (err, stdout, stderr) => {
          if (err?.code === 'ENOENT') return reject(new Error("Codex isn't installed (brew install codex), or not on the PATH"));
          const last = (stderr || stdout).trim().split('\n').pop() || err?.message;
          if (err && /log ?in|auth|unauthori[sz]ed|401/i.test(last ?? '')) return reject(new Error("Codex isn't signed in: run `codex login` in Terminal, then try again"));
          if (err) return reject(new Error(last));
          use.tokens = 0;
          for (const line of stdout.split('\n')) {
            if (!line.includes('"turn.completed"')) continue;
            try {
              const u = JSON.parse(line).usage ?? {};
              use.tokens += Math.max(0, (u.input_tokens ?? 0) - (u.cached_input_tokens ?? 0)) + (u.output_tokens ?? 0);
            } catch {}
          }
          if (keep) keep.id = stdout.match(/"type":"thread\.started","thread_id":"([\w-]+)"/)?.[1] ?? null; // to resume it
          // Reading the repo: its events (--json), each command's words that are files of the repo, as what it read.
          if (cwd)
            for (const line of stdout.split('\n')) {
              let cmd = null;
              try {
                cmd = line.includes('command_execution') ? JSON.parse(line)?.item?.command : null;
              } catch {}
              for (const w of typeof cmd === 'string' ? cmd.split(/[\s'"|;&<>()]+/) : []) {
                const f = w && !w.startsWith('-') && relTo(cwd, join(cwd, w));
                if (f && !read.includes(f) && statSync(join(cwd, f), { throwIfNoEntry: false })?.isFile()) read.push(f);
              }
            }
          resolve();
        },
      );
      child.stdin.end(input);
    });
    return (await readFile(out, 'utf8')).trim();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// A path inside `dir` as relative to it; null outside it.
const relTo = (dir, p) => {
  if (typeof p !== 'string' || !p) return null;
  const n = normalize(p.startsWith('/') ? p : join(dir, p));
  for (const d of [dir, realpathSync(dir)]) if (n.startsWith(d + sep)) return n.slice(d.length + 1); // /var is /private/var on macOS
  return null;
};

// A checkout of a repo ("owner/name" on GitHub, "host/group/name" on GitLab) on this machine: the folder Settings names
// for it, else one a Claude Code session worked in (its main checkout first; worktrees share its git data) whose remote
// is the repo. With the remote's name, to fetch from.
const git = (dir, args) =>
  new Promise((resolve, reject) =>
    execFile('git', ['-C', dir, ...args], { timeout: 120000, maxBuffer: 1 << 22, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) => (err ? reject(new Error(stderr.trim().split('\n').pop() || err.message)) : resolve(stdout))),
  );
// Where you've worked, newest first, from the tools' own records (so wherever they put things, on any machine): Claude
// desktop's sessions (originCwd, cwd), Claude Code's transcripts ($CLAUDE_CONFIG_DIR or ~/.claude, projects/*/*.jsonl,
// their first "cwd") and Codex's ($CODEX_HOME or ~/.codex, sessions/**/*.jsonl, its session_meta's cwd). Kept ten
// minutes; the newest 400 files read, each from its start only.
let foldersSeen;
async function sessionFolders() {
  if (foldersSeen && Date.now() - foldersSeen.at < 600_000) return foldersSeen.dirs;
  const files = [];
  const walk = async (dir, depth, ok) => {
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const p = join(dir, e.name);
      if (e.isDirectory() && depth > 0) await walk(p, depth - 1, ok);
      else if (e.isFile() && ok.test(e.name)) files.push(p);
    }
  };
  await walk(CLAUDE_SESSIONS, 3, /^local_[\w-]+\.json$/);
  await walk(join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects'), 1, /\.jsonl$/);
  await walk(join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions'), 4, /\.jsonl$/);
  const dated = await Promise.all(files.map(async (f) => [f, (await stat(f).catch(() => null))?.mtimeMs ?? 0]));
  const dirs = [];
  for (const [f] of dated.sort((a, b) => b[1] - a[1]).slice(0, 400)) {
    if (f.endsWith('.json')) {
      const j = await readFile(f, 'utf8').then(JSON.parse).catch(() => null);
      for (const d of [j?.originCwd, j?.cwd]) if (typeof d === 'string' && d.startsWith('/') && !dirs.includes(d)) dirs.push(d);
      continue;
    }
    let head = '';
    try {
      const h = await openFile(f, 'r');
      const { bytesRead, buffer } = await h.read(Buffer.alloc(65536), 0, 65536, 0);
      await h.close();
      head = buffer.subarray(0, bytesRead).toString('utf8');
    } catch {
      continue;
    }
    const d = head.match(/"cwd":\s*"([^"\\]+)"/)?.[1];
    if (d?.startsWith('/') && !dirs.includes(d)) dirs.push(d);
  }
  foldersSeen = { at: Date.now(), dirs };
  return dirs;
}
async function localCheckout(repo, folder) {
  const [host, ...path] = repo.includes('.') && repo.split('/')[0].includes('.') ? repo.split('/') : ['github.com', ...repo.split('/')];
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const url = new RegExp(`${esc(host)}[:/]${esc(path.join('/'))}(\\.git)?/?$`, 'i');
  for (const dir of [folder, ...(await sessionFolders())].filter(Boolean)) {
    const remotes = await git(dir, ['remote', '-v']).catch(() => '');
    const hit = remotes.split('\n').map((l) => l.split(/\s+/)).find(([, u]) => u && url.test(u));
    if (hit) return { dir: (await git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim().replace(/\/\.git$/, ''), remote: hit[0] };
  }
  return null;
}
// The repo at `sha` (the PR's base: its rules as they were before the PR), as a worktree of the user's checkout in a
// folder of its own, detached: their branch and files untouched. The commit fetched first when the checkout hasn't it.
// done() removes it. Null: no checkout of the repo here.
async function reviewWorktree({ repo, sha, folder }, at = null) {
  if (typeof repo !== 'string' || !/^[\w.-]+(\/[\w.-]+)+$/.test(repo) || !/^[0-9a-f]{40}$/.test(sha ?? '') || (folder && (typeof folder !== 'string' || !folder.startsWith('/')))) return null;
  const co = await localCheckout(repo, folder);
  if (!co) return null;
  if (!(await git(co.dir, ['cat-file', '-e', `${sha}^{commit}`]).then(() => true, () => false))) await git(co.dir, ['fetch', '--quiet', '--no-tags', co.remote, sha]);
  const dir = at ?? join(tmpdir(), `lgtm-review-${randomBytes(6).toString('hex')}`);
  await git(co.dir, ['worktree', 'prune']); // a copy of it removed before: its old record goes first
  await git(co.dir, ['-c', 'core.hooksPath=/dev/null', '-c', 'core.symlinks=false', 'worktree', 'add', '--detach', '--quiet', dir, sha]); // no hooks: a repo's own (a relative core.hooksPath, as husky sets) would run from the checked-out tree; no symlinks (each a file holding its target): one could lead an agent's reads out of the copy
  return { dir, done: () => git(co.dir, ['worktree', 'remove', '--force', dir]).catch(() => rm(dir, { recursive: true, force: true })) };
}

// A kept agent-review session, resumed where it ran (Claude's in the Claude desktop app, else Terminal): its copy of the repo made again there first (same
// path and commit; it isn't removed after, it's yours to explore), else your home folder.
async function openAgentSession({ agent, id, dir, repo, sha, folder }) {
  const cli = AGENT_CLIS[agent];
  if (!cli || !/^[\w:-]{8,80}$/.test(id ?? '')) throw new Error('Bad session'); // T3 Code's: mcp:<uuid>
  let at = homedir();
  if (dir) {
    if (typeof dir !== 'string' || !/^\/[\w./-]+\/lgtm-review-[0-9a-f]+$/.test(dir)) throw new Error('Bad session');
    if (!statSync(dir, { throwIfNoEntry: false })) await reviewWorktree({ repo, sha, folder }, dir).then((w) => w ?? Promise.reject(new Error(`No checkout of ${repo} here to open it in`)));
    at = dir;
  }
  // Claude's: in the Claude desktop app, which imports a CLI session from its claude://resume link (where it ran: the
  // copy made again above). Codex's, or with no desktop app: Terminal.
  const run = (args) => new Promise((resolve, reject) => execFile('open', args, { timeout: 15000 }, (err, _o, stderr) => (err ? reject(new Error(stderr.trim() || err.message)) : resolve())));
  if (cli.appResume?.(id) && (await run([cli.appResume(id)]).then(() => true, () => false))) return;
  if (!cli.resume) throw new Error(`Couldn't open it in ${agent === 't3' ? 'T3 Code' : 'its app'}`);
  // A .command file Terminal opens and runs: no permission to script Terminal needed.
  const file = join(tmpdir(), `lgtm-session-${id}.command`);
  await writeFile(file, `#!/bin/zsh -l\ncd '${at}' && ${cli.resume} ${id}\n`, { mode: 0o700 });
  await run(['-a', 'Terminal', file]);
}

// A Jira ticket, via the Atlassian CLI (`acli jira auth login`), which owns the sign-in like gh and slackcli do.
const acli = (args) =>
  new Promise((resolve, reject) =>
    execFile('acli', args, { maxBuffer: 1 << 24, timeout: 30000 }, (err, stdout, stderr) => {
      if (err?.code === 'ENOENT') return reject(new Error('acli is not installed (brew install atlassian/homebrew-acli/acli)'));
      if (err) return reject(new Error((stderr || stdout).trim().split('\n').pop()?.replace(/^✗ Error: /, '') || err.message));
      resolve(stdout);
    }),
  );
let jiraSite; // https://<site>.atlassian.net, for browse links: the issue's own `self` is an internal API host
async function jiraIssue(key) {
  if (!/^[A-Z][A-Z0-9]+-\d+$/.test(key)) throw new Error('Bad issue key');
  jiraSite ??= acli(['jira', 'auth', 'status']).then((out) => 'https://' + (out.match(/Site:\s*(\S+)/)?.[1] ?? ''));
  const [site, out] = await Promise.all([jiraSite, acli(['jira', 'workitem', 'view', key, '--json', '--fields', 'summary,status,issuetype,priority,description'])]);
  const f = JSON.parse(out).fields;
  return { key, url: `${site}/browse/${key}`, summary: f.summary, status: f.status?.name, statusCategory: f.status?.statusCategory?.key, type: f.issuetype?.name, priority: f.priority?.name, description: f.description ?? null };
}

// A new ticket (a PR comment turned into one): a Task in the project, its key and link.
async function jiraCreate(b) {
  const project = String(b?.project ?? ''), summary = String(b?.summary ?? '').trim(), description = String(b?.description ?? '');
  if (!/^[A-Z][A-Z0-9]+$/.test(project) || !summary || summary.length > 250 || /[\n\r]/.test(summary) || summary.startsWith('-')) throw new Error('Bad request');
  const [site, out] = await Promise.all([jiraSite ??= acli(['jira', 'auth', 'status']).then((o) => 'https://' + (o.match(/Site:\s*(\S+)/)?.[1] ?? '')), acli(['jira', 'workitem', 'create', '--project', project, '--type', 'Task', '--summary', summary, '--description', description || ' ', '--json'])]);
  const key = JSON.parse(out).key;
  return { key, url: `${site}/browse/${key}` };
}

// Tickets' priorities (the PR list's order), by key: one search for all of them.
async function jiraPriorities(keys) {
  keys = [...new Set(keys)].filter((k) => /^[A-Z][A-Z0-9]+-\d+$/.test(k)).slice(0, 100);
  if (!keys.length) return {};
  const out = await acli(['jira', 'workitem', 'search', '--jql', `key in (${keys.join(',')})`, '--fields', 'priority', '--limit', '100', '--json']);
  return Object.fromEntries(JSON.parse(out).map((i) => [i.key, i.fields?.priority?.name ?? '']));
}

// A ticket moved to another status (after its PR merges: the merge box), by the status's name as Jira shows it.
async function jiraMove(b) {
  const status = typeof b?.status === 'string' ? b.status.trim() : '';
  if (!/^[A-Z][A-Z0-9]+-\d+$/.test(b?.key ?? '') || !status || status.length > 60 || /[\n\r]/.test(status) || status.startsWith('-')) throw new Error('Bad request');
  await acli(['jira', 'workitem', 'transition', '--key', b.key, '--status', status, '--yes']);
}

// A project's statuses (Jira's names, and their category: new, indeterminate or done), for the after-merge pickers. acli
// can't list them, so: a ticket in none of the ones found so far, again and again (each query finds one more), the
// three categories side by side.
async function jiraStatuses(project) {
  if (!/^[A-Z][A-Z0-9]+$/.test(project ?? '')) throw new Error('Bad project');
  const inCategory = async (cat, key) => {
    const found = [];
    for (let i = 0; i < 25; i++) {
      const not = found.length ? ` AND status not in (${found.map((s) => JSON.stringify(s)).join(', ')})` : '';
      const out = await acli(['jira', 'workitem', 'search', '--jql', `project = ${project} AND statusCategory = "${cat}"${not}`, '--fields', 'status', '--limit', '1', '--json']);
      const name = (() => { try { return JSON.parse(out)[0]?.fields?.status?.name; } catch { return null; } })();
      if (!name) break;
      found.push(name);
    }
    return found.map((name) => ({ name, category: key }));
  };
  return (await Promise.all([inCategory('To Do', 'new'), inCategory('In Progress', 'indeterminate'), inCategory('Done', 'done')])).flat();
}

// --- Claude Code sessions per PR (Settings → Claude Code) ---
// Claude desktop keeps a record per Code session (its desktop id, title, transcript id) and Claude Code a transcript
// whose first message is the prompt. A session belongs to the PRs whose links appear in that first prompt (lgtm's
// "✳ Claude" puts the PR link there). Claude's internal formats: if they change, this finds nothing rather than failing.
const CLAUDE_SESSIONS = join(homedir(), 'Library', 'Application Support', 'Claude', 'claude-code-sessions');
const CLAUDE_PROJECTS = join(homedir(), '.claude', 'projects');
// PR links, or owner/repo#123 references (both normalised to the link); GitLab merge request links as they are.
const PR_REF_IN_TEXT = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)|https:\/\/([\w-]+(?:\.[\w-]+)+(?::\d+)?(?:\/[\w.-]+){2,}?)\/-\/merge_requests\/(\d+)|\b([\w.-]+\/[\w.-]+)#(\d+)\b/g;
const prsIn = (text) =>
  [...new Set([...text.matchAll(PR_REF_IN_TEXT)].map((m) => (m[3] ? `https://${m[3]}/-/merge_requests/${m[4]}` : `https://github.com/${m[1] ?? m[5]}/pull/${m[2] ?? m[6]}`)))];

// The text of a transcript's first user message (reading at most 4 MB to get there).
async function firstPrompt(file) {
  const fh = await openFile(file).catch(() => null);
  if (!fh) return '';
  try {
    const buf = Buffer.alloc(4 << 20);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    for (const line of buf.subarray(0, bytesRead).toString('utf8').split('\n')) {
      if (!line.includes('"type":"user"')) continue;
      try {
        const c = JSON.parse(line).message?.content;
        return typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => x?.text ?? '').join('\n') : '';
      } catch {}
    }
    return '';
  } finally {
    await fh.close();
  }
}

const promptCache = new Map(); // transcript file → { mtime, prs }
async function claudeSessions() {
  const files = [];
  const walk = async (dir, depth) => {
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const p = join(dir, e.name);
      if (e.isDirectory() && depth < 3) await walk(p, depth + 1);
      else if (e.isFile() && /^local_[\w-]+\.json$/.test(e.name)) files.push(p);
    }
  };
  await walk(CLAUDE_SESSIONS, 0);
  const projects = await readdir(CLAUDE_PROJECTS).catch(() => []);
  const out = [];
  for (const f of files) {
    const s = await readFile(f, 'utf8').then(JSON.parse).catch(() => null);
    if (!s || s.isArchived || !/^local_[A-Za-z0-9-]{1,64}$/.test(s.sessionId ?? '') || !/^[\w-]+$/.test(s.cliSessionId ?? '')) continue;
    let transcript = null;
    for (const d of projects) {
      const t = join(CLAUDE_PROJECTS, d, `${s.cliSessionId}.jsonl`);
      const st = await stat(t).catch(() => null);
      if (st) {
        transcript = { t, mtime: st.mtimeMs };
        break;
      }
    }
    if (!transcript) continue;
    let hit = promptCache.get(transcript.t);
    if (!hit || hit.mtime !== transcript.mtime) {
      hit = { mtime: transcript.mtime, prs: prsIn(await firstPrompt(transcript.t)) };
      promptCache.set(transcript.t, hit);
    }
    out.push({ id: s.sessionId, cli: s.cliSessionId, title: s.title ?? '', lastActivityAt: Number(s.lastActivityAt) || 0, prs: hit.prs });
  }
  return out.sort((a, b) => b.lastActivityAt - a.lastActivityAt);
}

// Whether a desktop session a PR links (a badge's, markdown.ts) is on this Mac, with its title and last activity: the
// Claude app's record of it, or Codex's thread (its index, else its file, archived too). Null when it isn't.
const CODEX_THREAD = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function sessionHere(agent, id) {
  const find = async (dir, depth, ok) => {
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const p = join(dir, e.name);
      if (e.isFile() && ok(e.name)) return p;
      if (e.isDirectory() && depth > 0) {
        const f = await find(p, depth - 1, ok);
        if (f) return f;
      }
    }
    return null;
  };
  if (agent === 'claude' && /^local_[A-Za-z0-9-]{1,64}$/.test(id)) {
    const f = await find(CLAUDE_SESSIONS, 3, (n) => n === `${id}.json`);
    const s = f && (await readFile(f, 'utf8').then(JSON.parse).catch(() => null));
    return s ? { title: String(s.title ?? ''), at: Number(s.lastActivityAt) || 0, ...(s.isArchived ? { archived: true } : {}) } : null;
  }
  if (agent !== 'codex' || !CODEX_THREAD.test(id)) return null;
  const home = process.env.CODEX_HOME || join(homedir(), '.codex');
  const line = (await readFile(join(home, 'session_index.jsonl'), 'utf8').catch(() => '')).split('\n').findLast((l) => l.includes(`"${id}"`));
  const t = line && (() => { try { return JSON.parse(line); } catch { return null; } })();
  if (t?.id === id) return { title: String(t.thread_name ?? ''), at: Date.parse(t.updated_at) || 0 };
  for (const d of ['sessions', 'archived_sessions']) {
    const f = await find(join(home, d), 4, (n) => n.endsWith(`-${id}.jsonl`));
    if (f) return { title: '', at: (await stat(f)).mtimeMs, ...(d === 'archived_sessions' ? { archived: true } : {}) };
  }
  return null;
}

// The lgtm-review skill that sends PRs ready for review to lgtm, installed for the user: Claude Code's
// (app/claude-skill.md, in ~/.claude/skills) or Codex's (app/codex-skill.md, in $CODEX_HOME/skills).
// A CLI's newest release, as T3 Code finds it: its npm package's latest tag (null: no answer in 4 seconds).
const npmLatest = (pkg) =>
  fetch(`https://registry.npmjs.org/${encodeURIComponent(pkg)}/latest`, { signal: AbortSignal.timeout(4000) }).then((r) => (r.ok ? r.json() : null)).then((d) => (typeof d?.version === 'string' ? d.version : null), () => null);
// A CLI's output (it ran and exited 0), within 15 seconds.
const cliOut = ([bin, ...args]) => new Promise((ok, no) => execFile(bin, args, { timeout: 15000 }, (e, out) => (e ? no(e) : ok(out))));
const cap = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1);
const CODEX_HOME = () => process.env.CODEX_HOME || join(homedir(), '.codex');
// Each coding agent's CLI (app/src/agents.ts AGENTS): its binary, how it runs a prompt (text), its models (when its CLI
// lists them), where its lgtm-review skill goes (app/<id>-skill.md), whether its lgtm-links mod is on, how a kept
// session resumes (in its app, else Terminal), and archiving a session. A new agent: an entry here and in commands.rs.
// Each CLI's install command (Settings, the Welcome dialog, the sign-in page: an Install button beside the command shown).
const CLI_LOGIN = { slackcli: ['slackcli', 'auth', 'login-auto'], acli: ['acli', 'jira', 'auth', 'login', '--web'] };
const CLI_INSTALL = {
  gh: ['brew', 'install', 'gh'],
  glab: ['brew', 'install', 'glab'],
  slackcli: ['brew', 'install', 'shaharia-lab/tap/slackcli'],
  acli: ['brew', 'install', 'atlassian/homebrew-acli/acli'],
  claude: ['/bin/bash', '-c', 'curl -fsSL https://claude.ai/install.sh | bash'],
  codex: ['brew', 'install', 'codex'],
  antigravity: ['brew', 'install', '--cask', 'antigravity-cli'],
  opencode: ['brew', 'install', 'opencode'],
  grok: ['brew', 'install', '--cask', 'grok-build'],
  kiro: ['brew', 'install', '--cask', 'kiro-cli'],
  hermes: ['/bin/bash', '-c', 'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash'],
  t3: ['npm', 'install', '-g', 't3'],
  // The agents' lgtm-links (agents.ts AGENTS[a].mod: install, update; a test holds them equal).
  'lgtm-links:claude': ['/bin/bash', '-c', 'claude plugin install lgtm-links --marketplace bukuwarung/lgtm'],
  'lgtm-links:claude:update': ['/bin/bash', '-c', 'claude plugin update lgtm-links@lgtm'],
  'lgtm-links:codex': ['/bin/bash', '-c', 'codex plugin marketplace add bukuwarung/lgtm && codex plugin add lgtm-links@lgtm'],
  'lgtm-links:codex:update': ['/bin/bash', '-c', 'codex plugin marketplace upgrade lgtm && codex plugin add lgtm-links@lgtm'],
};
const AGENT_CLIS = {
  claude: {
    bin: 'claude',
    text: claudeText,
    skill: () => join(homedir(), '.claude', 'skills'),
    // Its record of installed plugins (~/.claude, or CLAUDE_CONFIG_DIR) names it as lgtm-links@<marketplace>.
    // Its version ('' when it doesn't say), false when not installed.
    mod: async () => ((e) => (e ? e[1]?.[0]?.version ?? '' : false))(Object.entries(JSON.parse(await readFile(join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'plugins', 'installed_plugins.json'), 'utf8').catch(() => '{}'))?.plugins ?? {}).find(([k]) => k.startsWith('lgtm-links@'))),
    latest: () => npmLatest('@anthropic-ai/claude-code'), // its newest release
    update: ['claude', 'update'],
    // Signed in, and its plan (`claude auth status`).
    auth: () => cliOut(['claude', 'auth', 'status', '--json']).then((o) => {
      const d = JSON.parse(o);
      return { ok: !!d.loggedIn, plan: d.authMethod === 'claude.ai' && d.subscriptionType ? `Claude ${cap(d.subscriptionType)}` : d.loggedIn ? 'API key' : undefined };
    }, () => ({ ok: false })),
    // The Claude desktop app imports a CLI session from its claude://resume link.
    appResume: (id) => (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? `claude://resume?session=${id}` : null),
    resume: 'claude --resume',
  },
  codex: {
    bin: 'codex',
    text: (input, model, effort, _onDelta, cwd, read, keep, use) => codexText(input, model, effort, cwd, read, keep, use),
    models: codexModels,
    skill: () => join(CODEX_HOME(), 'skills'),
    // Its config.toml has a [plugins."lgtm-links@…"] table that isn't switched off.
    mod: async () => {
      const table = (await readFile(join(CODEX_HOME(), 'config.toml'), 'utf8').catch(() => '')).match(/^\[plugins\."lgtm-links@[^\]]*\]([^[]*)/m);
      if (!table || /^\s*enabled\s*=\s*false/m.test(table[1])) return false;
      // Its version: the newest one in its plugin cache.
      const cache = join(CODEX_HOME(), 'plugins', 'cache');
      const vs = (await Promise.all((await readdir(cache).catch(() => [])).map((m) => readdir(join(cache, m, 'lgtm-links')).catch(() => [])))).flat();
      return vs.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1) ?? '';
    },
    resume: 'codex resume',
    latest: () => npmLatest('@openai/codex'),
    update: ['codex', 'update'], // through how it was installed (Homebrew, npm)
    // Signed in (`codex login status`), and its ChatGPT plan: only that claim of the sign-in's ID token is read.
    auth: () => cliOut(['codex', 'login', 'status']).then(async (o) => {
      const d = JSON.parse(await readFile(join(CODEX_HOME(), 'auth.json'), 'utf8').catch(() => '{}'));
      let plan;
      try {
        plan = JSON.parse(Buffer.from(d.tokens.id_token.split('.')[1], 'base64url').toString())['https://api.openai.com/auth'].chatgpt_plan_type;
      } catch {}
      return { ok: true, plan: /api key/i.test(o) ? 'API key' : plan ? `ChatGPT ${cap(plan)}` : undefined };
    }, () => ({ ok: false })),
    archive: (id, undo) => new Promise((ok, no) => execFile('codex', [undo ? 'unarchive' : 'archive', id], { timeout: 30000 }, (e, _o, err) => (e ? no(new Error(e.code === 'ENOENT' ? "Codex isn't installed" : err.trim().split('\n').at(-1)?.replace(/^Error:\s*/, '') || "Codex couldn't")) : ok({})))),
  },
  antigravity: {
    bin: 'agy',
    text: antigravityText,
    models: antigravityModels,
    skill: () => join(homedir(), '.gemini', 'config', 'skills'), // read by its app and its CLI
    resume: 'agy --conversation',
    // Signed in: its usage answers (`agy usage`, no model call).
    auth: () => cliOut(['agy', 'usage', '--json']).then((o) => ({ ok: JSON.parse(o).status === 'SUCCESS' }), () => ({ ok: false })),
  },
  opencode: {
    bin: 'opencode',
    text: (...a) => opencodeText(...a),
    models: () => opencodeModels(),
    skill: null,
    resume: 'opencode -s',
    latest: () => npmLatest('@opencode/cli'),
    update: ['opencode', 'upgrade'],
    // Signed in to a provider (`opencode auth list`); its free models need none.
    auth: () => cliOut(['opencode', 'auth', 'list', '--format', 'json']).then((o) => ({ ok: true, plan: JSON.parse(o).map((p) => p.name).join(', ') || 'Free models' }), () => ({ ok: false })),
  },
  grok: {
    bin: 'grok',
    text: (...a) => grokText(...a),
    models: () => grokModels(),
    skill: null,
    resume: 'GROK_SANDBOX=minimal grok -r', // where its sessions are kept depends on the sandbox
    // Its newest release, from xAI's feed (as its Homebrew cask checks); updated by Homebrew, not by itself.
    latest: () => fetch('https://x.ai/cli/unified/latest', { signal: AbortSignal.timeout(4000) }).then((r) => (r.ok ? r.text() : null)).then((t) => (/^\d+\.\d+\.\d+$/.test(t?.trim() ?? '') ? t.trim() : null), () => null),
    update: ['brew', 'upgrade', '--cask', 'grok-build'],
    // Signed in (`grok whoami`), and its plan when its usage answers (`grok usage`, at times a 503).
    auth: () =>
      Promise.all(['whoami --format json', 'usage --json'].map((a) => cliOut(['grok', ...a.split(' ')]).then(JSON.parse, () => null))).then(([who, u]) =>
        who?.isAuthenticated ? { ok: true, ...(u?.plan ? { plan: `Grok ${u.plan}` } : {}) } : { ok: false },
      ),
  },
  kiro: {
    bin: 'kiro-cli',
    text: (...a) => kiroText(...a),
    models: () => kiroModels(),
    skill: null,
    resume: 'kiro-cli chat --resume-id', // from the folder it ran in
    // Its newest release, as its own check says; updated by Homebrew, as installed.
    latest: () => cliOut(['kiro-cli', 'update', '--check']).then((o) => (o.match(/\d+\.\d+\.\d+/g) ?? []).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0] ?? null, () => null),
    update: ['brew', 'upgrade', '--cask', 'kiro-cli'],
    // Signed in (`kiro-cli whoami`, no model call), with what it signed in with.
    auth: () => cliOut(['kiro-cli', 'whoami', '--format', 'json']).then(JSON.parse, () => null).then((w) => (w?.accountType ? { ok: true, ...(w.provider ? { plan: `Kiro · ${w.provider} sign-in` } : {}) } : { ok: false })),
  },
  hermes: {
    bin: 'hermes',
    text: (...a) => hermesText(...a),
    skill: null,
    resume: 'hermes chat --resume',
    // Its newest release (GitHub's, as `hermes update` takes it).
    latest: () => fetch('https://api.github.com/repos/NousResearch/hermes-agent/releases/latest', { signal: AbortSignal.timeout(4000) }).then((r) => (r.ok ? r.json() : null)).then((d) => (typeof d?.tag_name === 'string' ? d.tag_name.replace(/^v/, '') : null), () => null),
    update: ['hermes', 'update'],
    // Set up: a provider and model in its config (no model call); they're its "plan".
    auth: () =>
      Promise.all(['model.provider', 'model.default'].map((k) => cliOut(['hermes', 'config', 'get', k]).then((o) => o.trim().split('\n')[0], () => '')))
        .then(([p, m]) => (p && !/not set/i.test(p) ? { ok: true, plan: [p, m].filter((x) => x && !/not set/i.test(x)).join(' · ') } : { ok: false })),
  },
  t3: {
    bin: 't3',
    text: (...a) => t3Text(...a),
    models: () => t3Models(),
    skill: null, // its threads run Claude Code or Codex: theirs
    resume: null,
    // Its thread, in its app (its local environment's id, then the thread's).
    appResume: (id) => {
      try {
        return `t3code://threads/${readFileSync(join(T3_HOME(), 'userdata', 'environment-id'), 'utf8').trim()}/${encodeURIComponent(id)}`;
      } catch {
        return null;
      }
    },
    // Ready: its app's server answers (`t3 thread list`).
    auth: () => cliOut(['t3', 'thread', 'list', '--json']).then(() => ({ ok: true }), () => ({ ok: false })),
  },
};
// Messages lgtm leaves for a Claude Code session (a comment to address, a review), read by its lgtm-review skill when
// the user says "check lgtm" there: ~/.config/lgtm/outbox/<session>.md, appended to, deleted by the skill once read.
const SESSION_ID = /^[A-Za-z0-9_-]{8,80}$/; // as platform.ts linkSession's: a file name
const OUTBOX = join(dirname(CONFIG), 'outbox');
// Your review guide (Settings → Coding agents) as review-guide.md, which the lgtm-review skills tell the agent to
// follow when it reviews; empty text (the guide off or empty) removes it. As the app's review_guide_file.
const GUIDE = join(dirname(CONFIG), 'review-guide.md');
async function reviewGuideFile(text) {
  if (text.length > 200_000) throw new Error('Too long');
  if (!text.trim()) return rm(GUIDE, { force: true });
  await mkdir(dirname(GUIDE), { recursive: true });
  await writeFile(GUIDE + '.tmp', text);
  await rename(GUIDE + '.tmp', GUIDE);
}
async function leaveForSession({ id, text }) {
  if (!SESSION_ID.test(id ?? '') || typeof text !== 'string' || !text.trim() || text.length > 50_000) throw new Error('Bad message for Claude');
  await mkdir(OUTBOX, { recursive: true });
  const file = join(OUTBOX, `${id}.md`);
  const before = await readFile(file, 'utf8').catch(() => '');
  await writeFile(file, `${before}${before ? '\n\n---\n\n' : ''}<!-- from lgtm, ${new Date().toISOString()} -->\n${text.trim()}\n`);
  return { path: file };
}

// A session's title and what it's doing, from its record in the Claude app: waiting for the user (a question or a
// permission), working (activity past its last turn edge, recently), or idle. A CLI-only session has no record.
const sessionFiles = new Map(); // session id → the record it was found in last time (it's polled every few seconds)
async function claudeSession(id) {
  if (!SESSION_ID.test(id ?? '')) throw new Error('Bad session id');
  const matches = (s) => s && (s.sessionId === id || s.cliSessionId === id || s.priorCliSessionIds?.includes(id));
  let found = null;
  if (sessionFiles.has(id)) {
    const s = await readFile(sessionFiles.get(id), 'utf8').then(JSON.parse).catch(() => null);
    if (matches(s)) found = s;
    else sessionFiles.delete(id);
  }
  const walk = async (dir, depth) => {
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (found) return;
      const p = join(dir, e.name);
      if (e.isDirectory() && depth < 3) await walk(p, depth + 1);
      else if (e.isFile() && /^local_[\w-]+\.json$/.test(e.name)) {
        if (id.startsWith('local_') && e.name !== `${id}.json`) continue;
        const s = await readFile(p, 'utf8').then(JSON.parse).catch(() => null);
        if (matches(s)) (found = s), sessionFiles.set(id, p);
      }
    }
  };
  if (!found) await walk(CLAUDE_SESSIONS, 0);
  if (!found || found.isArchived) return null;
  const last = Number(found.lastActivityAt) || 0;
  const edge = Number(found.lastTurnEdgeAt) || 0;
  const state = found.interruptedAwaitingPerson ? 'waiting' : last - edge > 2000 && Date.now() - last < 120_000 ? 'working' : 'idle';
  return { id: found.sessionId, title: found.title ?? '', state };
}

// Is the agent's lgtm-links mod (mods/ in this repo) installed? (AGENT_CLIS[agent].mod)
async function agentMod(agent) {
  const cli = AGENT_CLIS[agent ?? 'claude'];
  const v = cli?.mod ? await cli.mod() : false; // its version ('' unknown), false when not installed
  return { installed: v !== false, version: v || '' };
}

async function agentSkill(install, agent = 'claude') {
  const cli = AGENT_CLIS[agent];
  if (!cli) throw new Error('No such agent');
  if (!cli.skill) return { installed: false, current: true, path: '' }; // none of its own
  const file = join(cli.skill(), 'lgtm-review', 'SKILL.md');
  const want = await readFile(new URL(`../${agent}-skill.md`, import.meta.url), 'utf8');
  if (install) await mkdir(dirname(file), { recursive: true }).then(() => writeFile(file, want));
  const have = await readFile(file, 'utf8').catch(() => null);
  return { installed: have != null, current: have === want, path: file };
}

const json = (res, status, value) => res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(value));

// LGTM_NO_OPEN=1: don't open a browser tab (tests, or running lgtm as a background service).
function open(url) {
  if (process.env.LGTM_NO_OPEN === '1') return;
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  execFile(cmd, args, () => {});
}

try {
  ghToken();
} catch {
  console.error('lgtm uses the GitHub CLI login. Install gh and run `gh auth login`, then try again.');
  process.exit(1);
}

// lgtm-web https://github.com/o/r/pull/1[?claude=<session>]: the PR, and the agent's session that sent it (its skill).
const pr = process.argv[2]?.match(/github\.com\/[^/]+\/[^/]+\/pull\/\d+|[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:\/[\w.-]+){2,}?\/-\/merge_requests\/\d+/)?.[0]; // or a GitLab MR's
const from = process.argv[2]?.match(/[?&]([a-z]+)=([\w-]{1,80})/);
const t3 = process.argv[2]?.match(/[?&]t3=([\w-]{8,64}\/[\w:.-]{4,160})/); // the T3 Code thread it runs in
const url = ORIGIN + '/' + (pr ? '#https://' + pr + (from && AGENT_CLIS[from[1]] ? `?${from[1]}=${from[2]}${t3 ? `&t3=${t3[1]}` : ''}` : '') : '');

// As the desktop app's (tauri.conf.json), with no framing; index.html's inline script (the theme before first paint)
// by its hash, as Tauri adds it.
const INLINE = (() => {
  try {
    return [...readFileSync(join(DIST, 'index.html'), 'utf8').matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => ` 'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`).join('');
  } catch {
    return '';
  }
})();
const CSP = `default-src 'self'; script-src 'self'${INLINE}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob: https:; frame-src blob:; font-src 'self' data:; connect-src 'self' https:; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'self'`; // 'self': lgtm's own PDF frames (blob:, PdfPreview); no other site may frame it
const server = createServer(async (req, res) => {
  // DNS-rebinding guard: a hostile site resolving its own name to 127.0.0.1 sends its own Host header.
  if (!HOSTS.has(req.headers.host ?? '')) return res.writeHead(403).end();
  const path = new URL(req.url ?? '/', ORIGIN).pathname;

  if (path === '/lgtm') return res.end(`lgtm ${VERSION}`);
  // Never inside another site's frame (clickjacking the page into an approve or merge), and the desktop app's CSP.
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // Everything but the page's own files (and /lgtm, the "is it running" check) acts with your credentials: only our own
  // page may call it (browsers set Sec-Fetch-Site on every request, so other sites' requests and form posts are
  // refused). Deny by default, so a new route is covered without being listed.
  const asset = req.method === 'GET' && (path === '/' || /\.[a-z0-9]+$/i.test(path));
  if (!asset && req.headers['sec-fetch-site'] !== 'same-origin') return res.writeHead(403).end();
  if (path === '/agent-text' && req.method === 'POST') {
    // A line of JSON per piece of the answer ({d}), then the whole of it ({text}) or why not ({error}).
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' });
    const say = (m) => res.write(JSON.stringify(m) + '\n');
    // local: the repo to read, and the prompt for reading it there; without a checkout here, the plain prompt.
    let wt = null;
    return readJson(req, 4 << 20) // a prompt (up to 800k characters) with the PR's diff
      .then(async (b) => {
        wt = b?.local ? await reviewWorktree(b.local).catch(() => null) : null;
        const read = [], keep = b?.keep ? {} : null, use = {};
        const text = await agentText(wt && typeof b.local.input === 'string' ? b.local.input : b?.input, b?.model, b?.effort, b?.agent, (d) => say({ d }), wt?.dir, read, keep, use);
        // The session kept: its agent, id, and where it ran (the review's copy: made again there to open it).
        const session = keep?.id ? { agent: AGENT_CLIS[b.agent] ? b.agent : 'claude', id: keep.id, ...(wt ? { dir: wt.dir, repo: b.local.repo, sha: b.local.sha } : {}) } : undefined;
        return { text, read: wt ? read : undefined, session, tokens: use.tokens };
      })
      .then(({ text, read, session, tokens }) => say({ text, read, session, tokens }), (e) => say({ error: e.message }))
      .finally(() => (wt?.done(), res.end()));
  }
  if (path === '/job-log') {
    const q = new URL(req.url ?? '/', ORIGIN).searchParams;
    return jobLog(q.get('repo') ?? '', q.get('job') ?? '', q.get('user') ?? '').then(
      (text) => res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end(text),
      (e) => res.writeHead(500, { 'Content-Type': 'text/plain' }).end(e.message),
    );
  }
  if (path === '/slack-presence')
    return slackPresence((new URL(req.url ?? '/', ORIGIN).searchParams.get('logins') ?? '').split(',')).then((r) => json(res, 200, r), (e) => json(res, 500, { error: e.message }));
  if (path === '/slack-people') {
    try {
      if (req.method === 'GET') return json(res, 200, await slackPeople());
      if (req.method === 'POST') return json(res, 200, await findSlack((await readJson(req)).people));
      if (req.method === 'PUT') return json(res, 200, await saveSlackPeople(await readJson(req)));
      return res.writeHead(405).end();
    } catch (e) {
      return json(res, 500, { error: e.message });
    }
  }
  // A session archived once its PR is approved, or back (undo): an agent's whose CLI can (AGENT_CLIS[agent].archive).
  // An agent's CLI updated by its own update command (Settings → Coding agents → Update).
  // Slack's and Jira's sign-in, in the browser: each one's own command, fixed here; as the app's cli_login.
  if (path === '/cli-login' && req.method === 'POST')
    return readJson(req)
      .then((b) => {
        const cmd = Object.hasOwn(CLI_LOGIN, b?.tool ?? '') ? CLI_LOGIN[b.tool] : null;
        if (!cmd) throw new Error('Bad request: no such tool');
        return new Promise((ok, no) => execFile(cmd[0], cmd.slice(1), { timeout: 360000 }, (e, out, err) =>
          e?.code === 'ENOENT' ? no(new Error(`${cmd[0]} isn't installed`)) : e ? no(new Error((err || out).trim().split('\n').at(-1) || `${cmd.join(' ')} failed`)) : ok({})));
      })
      .then((r) => json(res, 200, r), (e) => json(res, 500, { error: e.message }));
  // The folders it looks for CLIs in, your home folder as ~ (Copy Diagnostics); as the app's search_path.
  if (path === '/search-path') return json(res, 200, { path: (process.env.PATH ?? '').replaceAll(homedir(), '~') });
  // A CLI lgtm works through, installed by its own command, fixed here (the page names the tool); as the app's cli_install.
  if (path === '/cli-install' && req.method === 'POST')
    return readJson(req)
      .then((b) => {
        const cmd = Object.hasOwn(CLI_INSTALL, b?.tool ?? '') ? CLI_INSTALL[b.tool] : null;
        if (!cmd) throw new Error('Bad request: no such tool');
        // Shown whenever they're not signed in (an installed CLI looks the same from here): say so rather than reinstall.
        if (['gh', 'glab'].includes(b.tool)) {
          try {
            execFileSync(b.tool, ['--version'], { stdio: 'ignore', timeout: 30000 });
            throw new Error(`${b.tool} is installed already: sign in with the command shown`);
          } catch (e) {
            if (/installed already/.test(e.message)) throw e;
          }
        }
        return new Promise((ok, no) => execFile(cmd[0], cmd.slice(1), { timeout: 900000 }, (e, out, err) =>
          e?.code === 'ENOENT' ? no(new Error(cmd[0] === 'brew' ? "Homebrew isn't installed: get it at brew.sh, then try again" : `${cmd[0]} isn't installed`))
          : e ? no(new Error((err || out).trim().split('\n').at(-1) || `${cmd.join(' ')} failed`)) : ok({})));
      })
      .then((r) => json(res, 200, r), (e) => json(res, 500, { error: e.message }));
  if (path === '/agent-update' && req.method === 'POST')
    return readJson(req)
      .then((b) => {
        const cmd = AGENT_CLIS[b?.agent]?.update;
        if (!cmd) throw new Error("It can't be updated from here");
        return new Promise((ok, no) => execFile(cmd[0], cmd.slice(1), { timeout: 300000 }, (e, out, err) => (e ? no(new Error((err || out).trim().split('\n').at(-1) || `${cmd.join(' ')} failed`)) : ok({}))));
      })
      .then((r) => json(res, 200, r), (e) => json(res, 500, { error: e.message }));
  if (path === '/agent-archive' && req.method === 'POST')
    return readJson(req)
      .then((b) => {
        if (!SESSION_ID.test(b?.id ?? '')) throw new Error('Bad session id');
        const archive = AGENT_CLIS[b?.agent ?? 'codex']?.archive;
        if (!archive) throw new Error("Its agent can't archive it");
        return archive(b.id, !!b.undo);
      })
      .then((r) => json(res, 200, r), (e) => json(res, 500, { error: e.message }));
  if (path === '/agent-outbox' && req.method === 'POST') return readJson(req).then(leaveForSession).then((r) => json(res, 200, r), (e) => json(res, 500, { error: e.message }));
  if (path === '/claude-session') return claudeSession(new URL(req.url ?? '/', ORIGIN).searchParams.get('id')).then((r) => json(res, 200, r), (e) => json(res, 500, { error: e.message }));
  if (path === '/agent-mod') return agentMod(new URL(req.url ?? '/', ORIGIN).searchParams.get('agent')).then((s) => json(res, 200, s), (e) => json(res, 500, { error: e.message }));
  if (path === '/agent-skill') return agentSkill(req.method === 'POST', new URL(req.url ?? '/', ORIGIN).searchParams.get('agent') ?? 'claude').then((s) => json(res, 200, s), (e) => json(res, 500, { error: e.message }));
  if (path === '/claude-sessions') return claudeSessions().then((s) => json(res, 200, s), (e) => json(res, 500, { error: e.message }));
  if (path === '/integrations') {
    const plain = (s = '') => s.replace(/\x1b\[[0-9;]*m/g, ''); // the CLIs colour their output
    const [slack, jira] = await Promise.all([
      // canSchedule: Slack schedules messages for app sign-ins, not a browser's.
      slackcli(['auth', 'whoami', '--json']).then((r) => ((d) => ({ ok: r.ok, error: r.error, who: d?.user, team: d?.workspace_id, canSchedule: !!d?.auth_type && d.auth_type !== 'browser' }))(r.ok ? parseJson(r.stdout) : null)),
      acli(['jira', 'auth', 'status']).then(
        (out) => ({ ok: true, site: plain(out).match(/Site:\s*(\S+)/)?.[1] }),
        (e) => ({ ok: false, error: e.message }),
      ),
    ]);
    return json(res, 200, { slack, jira });
  }
  if (path === '/jira-create' && req.method === 'POST') return readJson(req).then(jiraCreate).then((r) => json(res, 200, r), (e) => json(res, 500, { error: e.message }));
  if (path === '/jira-priorities') return jiraPriorities((new URL(req.url ?? '/', ORIGIN).searchParams.get('keys') ?? '').split(',')).then((r) => json(res, 200, r), (e) => json(res, 500, { error: e.message }));
  if (path === '/jira-statuses') return jiraStatuses(new URL(req.url ?? '/', ORIGIN).searchParams.get('project')).then((l) => json(res, 200, l), (e) => json(res, 500, { error: e.message }));
  if (path === '/jira-move' && req.method === 'POST')
    return readJson(req).then(jiraMove).then(() => json(res, 200, { ok: true }), (e) => json(res, 500, { error: e.message }));
  if (path === '/jira') {
    return jiraIssue(new URL(req.url ?? '/', ORIGIN).searchParams.get('key') ?? '').then(
      (issue) => json(res, 200, issue),
      (e) => json(res, 500, { error: e.message }),
    );
  }
  if (path === '/review-guide' && req.method === 'POST') return readJson(req).then((b) => reviewGuideFile(String(b?.text ?? ''))).then(() => json(res, 200, {}), (e) => json(res, 500, { error: e.message }));
  if (path === '/slack-threads') return (req.method === 'POST' ? readJson(req).then((b) => backupThreads(b?.threads)) : backupThreads()).then((r) => json(res, 200, r), (e) => json(res, 500, { error: e.message }));
  if (path === '/slack-qa') return qaThreads((new URL(req.url ?? '/', ORIGIN).searchParams.get('prs') ?? '').split(',').filter(Boolean).slice(0, 100)).then((r) => json(res, 200, r), (e) => json(res, 500, { error: e.message }));
  if (path === '/slack-channel') return checkChannel(new URL(req.url ?? '/', ORIGIN).searchParams.get('c') ?? '').then((r) => json(res, 200, r), (e) => json(res, 500, { error: e.message }));
  if (path === '/slack-reply' && req.method === 'POST') return readJson(req).then(slackReply).then((r) => json(res, 200, r), (e) => json(res, 500, { error: e.message }));
  if (path === '/slack-sent') return slackSentTo(new URL(req.url ?? '/', ORIGIN).searchParams.get('pr')).then((r) => json(res, 200, r), (e) => json(res, 500, { error: e.message }));
  if (path === '/slack-asked') return slackAsked(new URL(req.url ?? '/', ORIGIN).searchParams.get('lab') === '1').then((r) => json(res, 200, r), (e) => json(res, 500, { error: e.message }));
  if (path === '/slack-request' && req.method === 'POST') return readJson(req).then(requestReply).then((r) => json(res, 200, r), (e) => json(res, 500, { error: e.message }));
  if (path === '/slack-done' && req.method === 'POST') return readJson(req).then(markDone).then((r) => json(res, 200, r), (e) => json(res, 500, { error: e.message }));
  if (path === '/slack-seen' && req.method === 'POST') return readJson(req).then(markSeen).then((r) => json(res, 200, r), (e) => json(res, 500, { error: e.message }));
  if (path === '/slack-mark-read' && req.method === 'POST') return readJson(req).then(markRead).then((r) => json(res, 200, r), (e) => json(res, 500, { error: e.message }));
  if (path === '/slack-post' && req.method === 'POST') return readJson(req).then(postToChannel).then((r) => json(res, 200, r), (e) => json(res, 500, { error: e.message }));
  if (path === '/agent-session' && req.method === 'POST') return readJson(req).then(openAgentSession).then(() => json(res, 200, { ok: true }), (e) => json(res, 500, { error: e.message }));
  if (path === '/slack-delete') {
    if (req.method !== 'POST') return res.writeHead(405).end();
    try {
      return json(res, 200, await slackDelete(await readJson(req)));
    } catch (e) {
      return json(res, 500, { error: e.message });
    }
  }
  if (path === '/slack') {
    try {
      if (req.method === 'GET') {
        const pr = new URL(req.url ?? '/', ORIGIN).searchParams.get('pr');
        const [r, threads] = await Promise.all([slackcli(['auth', 'whoami']), pr ? prThreads(pr).catch(() => []) : []]);
        return json(res, 200, { configured: r.ok, error: r.error, threads });
      }
      if (req.method === 'POST') return json(res, 200, await notify(await readJson(req)));
      return res.writeHead(405).end();
    } catch (e) {
      return json(res, 500, { error: e.message });
    }
  }
  if (path === '/token') {
    const user = new URL(req.url ?? '/', ORIGIN).searchParams.get('user') ?? '';
    try {
      const token = ghToken(user); // before any header goes out: a failure answers 500
      return res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end(token);
    } catch {
      return res.writeHead(500).end(user ? `gh isn't signed in as ${user}.` : 'gh is not signed in. Run `gh auth login`, then reload.');
    }
  }
  if (path === '/gh-accounts') return ghAccounts().then((r) => json(res, 200, r));
  if (path === '/glab-accounts') return glabAccounts().then((r) => json(res, 200, r));
  if (path === '/agents') return detectAgents().then((r) => json(res, 200, r));
  if (path === '/session-here') return ((q) => sessionHere(q.get('agent'), q.get('id') ?? ''))(new URL(req.url ?? '/', ORIGIN).searchParams).then((r) => json(res, 200, r), () => json(res, 200, null));
  if (path === '/agent-usage') return agentUsage(new URL(req.url ?? '/', ORIGIN).searchParams.get('agent') ?? '').then((r) => json(res, 200, r), () => json(res, 200, null));
  if (path === '/glab-token') {
    const q = new URL(req.url ?? '/', ORIGIN).searchParams, host = q.get('host') ?? '';
    try {
      const token = glabToken(host, q.has('refresh'));
      if (!token) throw new Error();
      return res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end(token);
    } catch {
      return res.writeHead(500).end(`glab isn't signed in to ${host}. Run \`glab auth login --hostname ${host}\`, then reload.`);
    }
  }
  if (path === '/slack-emoji') return slackEmoji().then((r) => json(res, 200, r));

  const file = normalize(join(DIST, path === '/' ? 'index.html' : path));
  if (!file.startsWith(DIST.endsWith(sep) ? DIST : DIST + sep)) return res.writeHead(404).end();
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});

// The lgtm process listening on our port, if it is one (macOS/Linux: lsof).
function runningLgtm() {
  try {
    const pid = Number(execFileSync('lsof', ['-ti', `tcp:${PORT}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).trim().split('\n')[0]);
    const cmd = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
    return /lgtm/.test(cmd) ? pid : null;
  } catch {
    return null;
  }
}

let replacing = false;
server.on('error', async (e) => {
  const running = e.code === 'EADDRINUSE' ? await fetch(ORIGIN + '/lgtm').then((r) => r.text()).catch(() => '') : '';
  // The same version already running: use it.
  if (running === `lgtm ${VERSION}`) {
    open(url);
    process.exit(0);
  }
  // An older (or newer) lgtm: stop it and take over, so the page always talks to the code it was built with.
  const pid = running.startsWith('lgtm') && !replacing && runningLgtm();
  if (pid) {
    replacing = true;
    console.log(`Replacing the lgtm already running (pid ${pid}) with this version.`);
    process.kill(pid);
    for (let i = 0; i < 20 && runningLgtm(); i++) await new Promise((r) => setTimeout(r, 150));
    return server.listen(PORT, '127.0.0.1');
  }
  console.error(
    running.startsWith('lgtm') ? `Another lgtm is running on port ${PORT}. Stop it (Ctrl-C in its terminal) and run lgtm again.`
    : e.code === 'EADDRINUSE' ? `Port ${PORT} is taken by another program. Set LGTM_PORT to use a different one.`
    : e,
  );
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`lgtm running at ${ORIGIN}${DRY_RUN ? ' (Slack dry run)' : ''} (Ctrl-C to stop)`);
  open(url);
});
