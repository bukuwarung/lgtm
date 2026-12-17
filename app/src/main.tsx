import { offerCatchUp, syncGuideFile } from './reviewguide.ts';
import { AwayMark } from './emojibox.tsx';
import type { ComponentChildren } from 'preact';
import { Select } from './select.tsx';
import './tooltip.ts'; // LGTM's own tooltips for every title
import './fadeout.ts'; // menus, panels and toasts fade as they close
import { Setup } from './signin.tsx';
import '@fontsource-variable/jetbrains-mono';
import { render } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { type AgentRun, agentBusy, agentReviewOn, agentReviewOwnOn, agentRunOf, offerConflictFix, usedText, retryAgent, reviewWithAgents } from './agentreview.ts';
import { labMe, labStuckTimes, syncSavedReplies } from './gitlab.ts';
import { myDismissal, labelRank, priorityRank, freshMedia, isOffline, offlineWhere, pingGitHub, closedPRs, forgetAllThreadStatus, getMentionStatus, getStaleBranches, deleteBranch, type StaleBranch, readyToMerge, stuck, neverRan, requiredChecks, getNeverRan, getOptionalFailing, failsOptional, getThreads, getConversation, jobLog, setPractice, disableAutoMerge, getChecks, slackRecipients, getMergeState, markReady, mergePR, requestReview, getEstimates, rerunFailedJobs, runOf, updateBranch, renderGfm, getReviewQueue, getOwnedDrafts, getTeamPRs, getAskedPRs, getTeams, getThreadStatus, getViewer, getGitHubViewer, site, isLab, loadPR, queueNews, withAnswered, type Answered, type ReviewEvent, loadToken, type LoadedPR, type QueueItem, prWebUrl, parsePrUrl, gistId, numRef, revertsOfMine, slackAskedPRs, searchRepos, getMyTeams, myActiveRepos, browseOrgs, orgMembers, takeReview, getPushedBranches, pushedNow, prTemplate, createPR, cardFor, type Pushed } from './github.ts';
import { Editor } from './editor.tsx';
import { anchorTarget, badgeSessionLinks } from './markdown.ts';
import { NoticeText, Review, linkLater, swapReviewer } from './review.tsx';
import { jumpTo, showReviewers } from './shortcuts.tsx';
import { awayWhere, isAway, statusText } from './slackmsg.ts';
import { AgentMark, Branch, CheckMark, DECISION, Octicon, Tg, Who, Time, exactTime, Lines, num, CopyCode, Fold, Retry, Empty, errorAction, AppIcon, Stats, Install, type Stat } from './tags.tsx';
import { setOwnerFace, setRainbow } from './highlight.ts';
import { findStacks } from './stacks.ts';
import { estimateLabel } from './files.ts';
import { openAppLink, menuKeys, slackChannelsRead, setResign, claudeFolder, duration, moving, setPageName, setTitleCount, ask, closeOnBackdrop, reportError, offerUpdate, composing, readSaved, readTime, addNotice, dropNotices, useRecentPRs, type RecentPR, qaSeen, qaThreads, notices, type Notice, copyText, lastLogin, usePresence, ago, since, askNotifications, slackStatus, availableUpdate, getGhAccounts, own, setAccount, type GhAccount, claudeSessionState, leaveForSession, agentSkill, fetchIntegrations, linkSession, linkedSession, newer, type Integrations, type SkillStatus, clipboardPR, copyDiagnostics, initDesktop, isDesktop, notify as notifyNative, notifySlack, openExternal, prCache, readBots, setBadge, setTray, slackEscape, useStoredFlag, useStoredValue, useDismiss, repoLabel, knowRepos, offerUndo, putBackNotices, useMedia, faceOf, glabAccounts, viewAs, personKey, type GlabAccount, term, teamLabel, shownName, shownAt, ticketsToReview, againInThread, slackAsks, knownRepos, peopleSeen, jiraPriority, loadJiraPriorities } from './platform.ts';
import { backToSession, keepSkillCurrent, linkT3Thread, startSession } from './sessions.ts';
import { openAgentSession, AGENTS, AGENT_IDS, agentIdOf, detectAgents, askAgent, place, useAgents, type AgentId } from './agents.ts';
import { newReviewsPrompt, unblockPrompt } from './prompts.ts';
import { CommandBar } from './palette.tsx';
import { jiraKeys, knowJiraKeys, linkJiraKeys } from './jira.ts';
import { FindBar } from './find.tsx';
import { Settings, THEMES, useTheme } from './settings.tsx';
import { History } from './history.tsx';
import { PersonPage, toPerson } from './person.tsx';
import { Inbox, Updates, useNotices } from './inbox.tsx';
import { DemoPage } from './demos.tsx';
import { CODE_DEFAULT, TEXT_DEFAULT, saveTheme, setTrial, useCodeLook, useTrial } from './look.ts';
import { fillSlack, prValues, slackTemplate } from './slackmsg.ts';
import { Resizer } from './resizer.tsx';
import { GistPage } from './gist.tsx';
import { ACTIONS, hint, keyLabel, keyOf, menuAccel, readBindings, useBindings, type Action } from './keys.ts';
import { movePending, canMerge } from './merge.tsx';

// A video's address GitHub signed for five minutes, signed again in the PR's repo when it runs out (platform.ts).
setResign((src) => freshMedia(src, location.hash.match(/^#\/([\w.-]+\/[\w.-]+)\/pull\/\d+/)?.[1]));

// The words of the site on show: GitHub's PRs and teams, or GitLab's MRs and groups (the avatar's menu; switching reloads).
const T = term();

// A link to a GitHub PR in what people wrote (descriptions, comments, threads, Jira tickets, Slack previews) opens it
// here; one into the open PR (a comment, a thread, a file of it) goes there in place (review.tsx, "lgtm:link"). ⌘- or
// Ctrl-click still goes to GitHub. Registered before the app's "web links open in the browser" (initDesktop).
addEventListener(
  'click',
  (e) => {
    const a = (e.target as Element | null)?.closest?.('.md a[href], .slack-preview a[href]') as HTMLAnchorElement | null;
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.defaultPrevented) return;
    // A link within what it's in (a footnote, a custom anchor, a heading): scrolled to there, never a route change.
    const local = a.getAttribute('href')!;
    if (/^#(?!\/)./.test(local)) return (e.preventDefault(), void anchorTarget(a.closest('.rich') ?? a.closest('.md')!, local)?.scrollIntoView({ block: 'start' }));
    if (a.classList.contains('session-link')) return (e.preventDefault(), void (a.classList.contains('elsewhere') || openAppLink(a.href))); // markdown.ts
    if (!dispatchEvent(new CustomEvent('lgtm:link', { detail: a.href, cancelable: true }))) return e.preventDefault();
    const gist = /^https:\/\/gist\.github\.com\//.test(a.href) && gistId(a.href);
    if (gist) return (e.preventDefault(), void (location.hash = `/gist/${gist}`));
    const m = a.href.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/);
    if (!m) return;
    e.preventDefault();
    if (a.href.includes('#diff-')) linkLater(a.href); // a line of it: there once it's open
    location.hash = `/${m[1]}/pull/${m[2]}`;
  },
  true,
);

// A link in what people wrote to a PR, MR or issue, an @mention of a person or a team, shows what it is on hover, as
// GitHub's hovercards and GitLab's popovers do (github.ts cardFor), as its tooltip. Asked once the pointer rests on
// it, and kept for the session.
const cards = new Map<string, Promise<string>>();
let resting = 0;
addEventListener('mouseover', (e) => {
  clearTimeout(resting);
  const a = (e.target as Element | null)?.closest?.('.md a[href], .slack-preview a[href]') as HTMLAnchorElement | null;
  const card = a && !a.dataset.card && cardFor(a);
  if (!card) return;
  resting = window.setTimeout(() => {
    const [key, load] = card;
    if (!cards.has(key)) cards.set(key, load().catch(() => ''));
    cards.get(key)!.then((text) => {
      if (!text || !a.isConnected) return;
      a.dataset.card = '1';
      a.title = text;
      if (a.matches(':hover')) a.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); // tooltip.ts shows it
    });
  }, 250);
});

// Saved replies kept in sync with GitLab's comment templates, if asked (Settings → Saved replies; gitlab.ts).
void syncSavedReplies();

// Jira keys in anything rendered (descriptions, comments, threads, the inbox) link to the ticket, once Jira is set up
// (jira.ts linkJiraKeys): what's there now, and what's drawn later.
try {
  knowJiraKeys(Object.keys(JSON.parse(localStorage.getItem('jiraSeen') ?? '{}'))); // tickets shown before
} catch {}
// Each rendered piece of Markdown, now and when drawn later.
const eachMd = (link: (el: Element) => void) => {
  document.querySelectorAll('.md').forEach(link);
  new MutationObserver((ms) => {
    for (const m of ms) {
      const at = (m.target as Element).closest?.('.md');
      if (at) link(at);
      for (const n of m.addedNodes) if (n instanceof Element) (n.matches('.md') ? [n] : [...n.querySelectorAll('.md')]).forEach(link);
    }
  }).observe(document.body, { childList: true, subtree: true });
};
fetchIntegrations().then(({ jira }) => jira.site && eachMd((el) => linkJiraKeys(el, jira.site!)), () => {});
eachMd(badgeSessionLinks); // coding agents' desktop session links (markdown.ts)

// Text cut off with "…" (titles, paths, branches, excerpts) shows in full on hover: an element cut short and without a
// tooltip of its own gets its text as one, when the pointer reaches it.
addEventListener('mouseover', (e) => {
  for (let el = e.target as HTMLElement | null, i = 0; el && i < 3; el = el.parentElement, i++) {
    if (el.title || el.scrollWidth <= el.clientWidth || getComputedStyle(el).textOverflow !== 'ellipsis') continue;
    el.title = el.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    return;
  }
});

// Menus from the keyboard: Enter or Space on a menu's button opens it (they're buttons); ↓ / ↑ (Home, End) go into it and
// through its items; Esc closes it (each menu's own handler) and puts the focus back on its button.
const MENU_WRAP = '.bell, .recent-menu, .account, .agents-menu, .pill-menu, .pill-drop, .ed-fix';
const MENU_POP = '.account-menu, .pill-pop, .quick-menu';
addEventListener(
  'keydown',
  (e) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Escape'].includes(e.key)) return;
    const at = document.activeElement as HTMLElement | null;
    const wrap = at?.closest<HTMLElement>(MENU_WRAP);
    const pop = wrap?.querySelector<HTMLElement>(MENU_POP);
    const toggle = wrap?.querySelector<HTMLElement>(':scope > summary, [aria-expanded]');
    if (!wrap || !pop?.getClientRects().length) return; // no menu here, or it's closed
    if (e.key === 'Escape') return void (pop.contains(at) && setTimeout(() => toggle?.focus()));
    const items = (pop.matches('a, button') ? [pop] : [...pop.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input, select')]).filter((x) => x.getClientRects().length);
    if (!items.length) return;
    e.preventDefault();
    const i = items.indexOf(at!);
    const down = e.key === 'ArrowDown';
    items[e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : i < 0 ? (down ? 0 : items.length - 1) : (i + (down ? 1 : -1) + items.length) % items.length].focus();
  },
  true,
);

// Accepts "#https://github.com/o/r/pull/1", "#/o/r/pull/1", a pasted PR URL, or a GitLab MR's.
export const parseRoute = parsePrUrl; // also a GitLab MR's address

// GitHub out of reach (github.ts says so from any request): one bar for the whole app instead of a failure per part.
// What was loaded stays on show; buttons that need GitHub rest (style.css html.offline). It tries again every 20
// seconds (and when macOS says the network is back), and once GitHub answers, everything on show loads again.
function OfflineBar() {
  const [off, setOff] = useState(isOffline);
  useEffect(() => {
    const down = () => setOff(true);
    const up = () => (setOff(false), dispatchEvent(new Event('lgtm:refresh')), dispatchEvent(new Event('lgtm:list-refresh')));
    const back = () => void pingGitHub();
    addEventListener('lgtm:offline', down);
    addEventListener('lgtm:online', up);
    addEventListener('online', back);
    return () => (removeEventListener('lgtm:offline', down), removeEventListener('lgtm:online', up), removeEventListener('online', back));
  }, []);
  useEffect(() => {
    document.documentElement.classList.toggle('offline', off);
    if (!off) return;
    const t = setInterval(() => void pingGitHub(), 20_000);
    return () => clearInterval(t);
  }, [off]);
  if (!off) return null;
  return (
    <div class="offline-bar" role="status">
      <Octicon name="alert" /> <span><b>Offline:</b> {offlineWhere()} can't be reached. This is what was loaded; LGTM tries again by itself.</span>
      <Retry onClick={() => void pingGitHub()} />
    </div>
  );
}

// A theme being tried on the whole app (from Settings' theme gallery): keep it, or go back to yours. On every page, so
// a PR can be read in it first.
function TrialBar({ look }: { look: ReturnType<typeof useCodeLook> }) {
  const tried = useTrial();
  if (!tried) return null;
  return (
    <div class="toast trial" role="status">
      Trying <b>{tried.t.name}</b>
      <button onClick={() => setTrial(null)}>Back to yours</button>
      <button class="primary" onClick={() => (saveTheme(look, tried.key, tried.t), setTrial(null))}>Keep it</button>
    </div>
  );
}

// Review mode's end: what became of each PR, with a copy to paste (on Slack, say).
const VERB: Record<ReviewEvent | 'skipped', [string, string]> = { APPROVE: ['approved', 'Approved'], REQUEST_CHANGES: ['changes', 'Requested changes'], COMMENT: ['reply', 'Commented'], skipped: ['skipped', 'Skipped'] };
function ReviewLog({ log }: { log: { repo: string; n: number; title: string; how: ReviewEvent | 'skipped' }[] }) {
  const [copied, setCopied] = useState(false);
  const url = (l: (typeof log)[number]) => prWebUrl(l.repo, l.n);
  const copy = () =>
    copyText(log.map((l) => `${VERB[l.how][1]}: ${l.title || `${l.repo}#${l.n}`} ${url(l)}`).join('\n')).then(() => setCopied(true), () => {});
  return (
    <div class="review-log">
      {log.map((l) => (
        <a href={`#/${l.repo}/pull/${l.n}`} class={`rl-${l.how.toLowerCase()}`}>
          <Tg i={VERB[l.how][0]} t={VERB[l.how][1]} /> <b>{l.title}</b> <small>{repoLabel(l.repo)}{numRef(l.repo, l.n)}</small>
        </a>
      ))}
      <button class="link" onClick={copy}>{copied ? 'Copied' : 'Copy as text'}</button>
    </div>
  );
}

// Branches I pushed lately with no PR yet (github.ts getPushedBranches), above Your PRs, as GitHub's banner: Open a PR
// (the form, NewPR), or × to leave one be until its next push. They're offered in ⌘K too (palette.tsx).
const pushedKey = (p: Pushed) => `${p.repo}:${p.branch}:${p.sha}`;
const anA = (word: string) => (/^[AEFHILMNORSX][A-Z]/.test(word) ? 'Open an' : 'Open a'); // an MR, a PR
function PushedBranches() {
  const [list, setList] = useState<Pushed[]>(pushedNow);
  const [hidden, setHidden] = useStoredValue('pushedHidden', '[]');
  const off = new Set<string>(JSON.parse(hidden || '[]'));
  useEffect(() => {
    const load = () => getPushedBranches().then(setList, () => {});
    void load();
    addEventListener('lgtm:pushed', load); // a PR opened from one
    return () => removeEventListener('lgtm:pushed', load);
  }, [viewAs()]);
  const shown = list.filter((p) => !off.has(pushedKey(p)));
  if (!shown.length) return null;
  return (
    <div class="pushed" role="list" aria-label="Pushed branches without a PR">
      {shown.map((p) => (
        <div class="pushed-row" role="listitem">
          <b class="pushed-branch"><Octicon name="git-branch" /> {p.branch}</b>
          <span class="pushed-meta">
            <small>{repoLabel(p.repo)} · pushed <Time at={p.at} /></small>
            <button class="primary" onClick={() => dispatchEvent(new CustomEvent('lgtm:new-pr', { detail: p }))}>{anA(term(p.repo).PR)} {term(p.repo).PR}…</button>
            <button class="icon-btn" title="Hide it until its next push" aria-label={`Hide ${p.branch}`} onClick={() => setHidden(JSON.stringify([...off, pushedKey(p)].slice(-50)))}>
              <Octicon name="x" />
            </button>
          </span>
        </div>
      ))}
    </div>
  );
}

// Open a PR from a pushed branch: its title (the commit's, for one commit; else the branch's name), the repo's PR
// template (else the one commit's message), the base, and draft or not. ⌘↵ opens it; it then shows, its reviewers to
// pick there.
function NewPR() {
  const [p, setP] = useState<Pushed | null>(null);
  const box = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [base, setBase] = useState('');
  const [draft, setDraft] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    const open = (e: Event) => {
      const x = (e as CustomEvent<Pushed>).detail;
      setP(x), setErr(''), setBusy(false), setDraft(false), setBase(x.base);
      setTitle(x.commits === 1 && x.headline ? x.headline : x.branch.replace(/^[\w-]+\//, '').replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase()));
      setBody(x.commits === 1 ? x.body : '');
      void prTemplate(x.repo, x.base).then((t) => t != null && setBody((b) => (b.trim() ? `${b}\n\n${t}` : t)), () => {});
    };
    addEventListener('lgtm:new-pr', open);
    return () => removeEventListener('lgtm:new-pr', open);
  }, []);
  useEffect(() => void (p && !box.current?.open && (box.current?.showModal(), closeOnBackdrop(box.current))), [p]);
  if (!p) return null;
  const t = term(p.repo);
  const go = () => {
    if (!title.trim() || !base.trim() || busy) return;
    setBusy(true);
    setErr('');
    createPR(p.repo, { head: p.branch, base: base.trim(), title: title.trim(), body, draft }).then(
      (n) => (box.current?.close(), dispatchEvent(new Event('lgtm:pushed')), dispatchEvent(new Event('lgtm:list-refresh')), (location.hash = `/${p.repo}/pull/${n}`)),
      (e) => (setErr(e.message), setBusy(false)),
    );
  };
  return (
    <dialog ref={box} class="ask new-pr" aria-label={`${anA(t.PR)} ${t.PR}`} onClose={() => setP(null)}>
      <p>
        <b>{anA(t.PR)} {t.PR}</b> from <Branch name={p.branch} /> <small>· {repoLabel(p.repo)} · {p.commits} commit{p.commits === 1 ? '' : 's'}</small>
      </p>
      <label class="new-pr-into">Into <input value={base} onInput={(e) => setBase(e.currentTarget.value)} aria-label="Base branch" /></label>
      <input class="new-pr-title" value={title} onInput={(e) => setTitle(e.currentTarget.value)} aria-label="Title" placeholder="Title" autoFocus />
      <Editor value={body} onInput={setBody} onSubmit={go} onCancel={() => box.current?.close()} repo={p.repo} mentions={[]} rows={12} placeholder={`Describe the change · ⌘↵ to open the ${t.PR}`} doc />
      <div class="row">
        <label><input type="checkbox" checked={draft} onChange={(e) => setDraft(e.currentTarget.checked)} /> Draft</label>
        <span class="spacer" />
        <button disabled={busy} onClick={() => box.current?.close()}>Cancel</button>
        <button class="primary" disabled={busy || !title.trim() || !base.trim()} onClick={go} title="⌘↵">{busy ? 'Opening…' : draft ? `${anA('draft')} draft ${t.PR}` : `Open the ${t.PR}`}</button>
      </div>
      {err && <p class="warn">{err}</p>}
    </dialog>
  );
}

// Branches of my merged PRs still on GitHub: one click lists them, a second deletes them (github.ts deleteBranch keeps
// one another open PR builds on).
function StaleBranches() {
  const [list, setList] = useState<StaleBranch[] | null>(null);
  const [step, setStep] = useState<'' | 'confirm' | 'deleting' | string>('');
  useEffect(() => void getStaleBranches().then(setList, () => setList([])), []);
  if (!list?.length) return step && step !== 'confirm' && step !== 'deleting' ? <p class="note">{step}</p> : null;
  const go = async () => {
    setStep('deleting');
    const kept: string[] = [];
    for (const b of list) await deleteBranch(b.repo, b).catch((e) => kept.push(`${b.headRefName} (${e.message})`));
    setStep(kept.length ? `Deleted ${list.length - kept.length}; kept ${kept.join(', ')}` : `Deleted ${list.length} merged branch${list.length > 1 ? 'es' : ''}`);
    setList([]);
  };
  return (
    <div class="stale">
      {step === 'confirm' ? (
        <>
          <p>Delete these branches on {viewAs() ? 'GitLab' : 'GitHub'}? Their {T.PRs} are merged.</p>
          <ul>{list.map((b) => <li><Branch name={b.headRefName} /> <small>{repoLabel(b.repo)}#{b.number}</small></li>)}</ul>
          <div class="acts"><button onClick={() => setStep('')}>Cancel</button><button class="primary" onClick={go}>Delete {list.length} branch{list.length > 1 ? 'es' : ''}</button></div>
        </>
      ) : (
        <button class="link" disabled={step === 'deleting'} onClick={() => setStep('confirm')}>
          {step === 'deleting' ? 'Deleting…' : `${list.length} branch${list.length > 1 ? 'es' : ''} of your merged ${T.PRs} still exist${list.length > 1 ? '' : 's'} · clean up`}
        </button>
      )}
    </div>
  );
}

// Where a PR of mine stands, in a few words (the menu bar's menu, the bell's).
// "2 with checks failing, 1 with conflicts": what holds my PRs up, for the Your PRs count's hover.
const stuckTip = (mine: QueueItem[]) => {
  const by = new Map<string, number>();
  for (const r of mine.flatMap(toFix)) by.set(r, (by.get(r) ?? 0) + 1);
  return [...by].map(([r, k]) => `${k} with ${r}`).join(', ');
};
const standing = (i: QueueItem) =>
  i.isDraft ? 'draft' : readyToMerge(i) ? 'ready to merge' : stuck(i).join(', ') || (i.reviewDecision === 'APPROVED' ? 'approved' : 'waiting for review'); // To fix's reasons, as the list

// The inbox button: the page on a click; its updates in a quick look on a right-click (a row opens its PR).
function InboxButton({ on, replies }: { on: boolean; replies: number }) {
  const updates = useNotices().length;
  const [peek, setPeek] = useState(false);
  useDismiss(peek, () => setPeek(false), '.inbox-btn');
  useEffect(() => {
    const away = () => setPeek(false); // a page opened (a row, a link, the keys): the quick look goes
    addEventListener('hashchange', away);
    return () => removeEventListener('hashchange', away);
  }, []);
  const n = replies + updates;
  return (
    <span class="inbox-btn">
      <a
        href="#/inbox"
        class={`nav-btn nav-inbox${on ? ' on' : ''}`}
        title={`Inbox: ${[updates && `${updates} update${updates === 1 ? '' : 's'}`, replies && `${replies} waiting on your reply`].filter(Boolean).join(', ') || 'nothing new'}. Right-click for a quick look at the updates`}
        aria-label={`Inbox${n ? `: ${n} new` : ''}`}
        onContextMenu={(e) => (e.preventDefault(), setPeek(!peek))}
      >
        <Octicon name="inbox" />
        {n > 0 && <span class="nav-count">{n}</span>}
      </a>
      {peek && (
        <div class="account-menu bell-menu" role="menu" onKeyDown={(e) => e.key === 'Escape' && setPeek(false)}>
          <Updates onGo={() => setPeek(false)} />
          <a class="bell-act" href="#/inbox" role="menuitem" onClick={() => setPeek(false)}>{replies ? `${replies} waiting on your reply · open the inbox` : 'Open the inbox'}</a>
        </div>
      )}
    </span>
  );
}

// The Browse tab's switcher, as GitHub's branch picker: a button naming what's shown; it opens a search over your
// teams and repos (the ones lgtm has seen, then GitHub's by name), the ones you picked lately first. ↑/↓ move, Enter
// picks, Esc closes. A pick is a team ("org/slug") or a repo ("repo:owner/name").
const groupLabel = (v: string, teams: string[]) => (v.startsWith('repo:') ? repoLabel(v.slice(5)) : v.startsWith('user:') ? shownName(v.slice(5)) : v ? teamLabel(v, teams) : '');
const groupIcon = (v: string) => (v.startsWith('repo:') ? 'repo' : v.startsWith('user:') ? 'mention' : 'person');
let browseOpenPending = false; // Shift+B before the Browse tab was on show: open on mount
// here: the open PR's repo, offered first (Browse this repo).
function GroupSwitcher({ value, teams, recent, onPick, here }: { value: string; teams: string[]; recent: string[]; onPick: (v: string) => void; here?: string }) {
  const [open, setOpen] = useState(() => ((o) => ((browseOpenPending = false), o))(browseOpenPending));
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  // Shift+B (Settings → Keyboard) opens it, on a PR or not.
  useEffect(() => {
    const show = () => ((browseOpenPending = false), setOpen(true), setAt(0));
    addEventListener('lgtm:browse-open', show);
    return () => removeEventListener('lgtm:browse-open', show);
  }, []);
  const [found, setFound] = useState<string[]>([]);
  const [people, setPeople] = useState<string[]>([]); // the orgs' members, once you type
  useDismiss(open, () => setOpen(false), '.group-switch');
  const ql = q.trim().toLowerCase();
  const fits = (v: string) => !ql || v.toLowerCase().includes(ql) || groupLabel(v, teams).toLowerCase().includes(ql);
  // Before you type: your teams and the repos you work in (github.ts getMyTeams, myActiveRepos), asked when it opens.
  const [mine, setMine] = useState<{ teams: string[]; repos: string[] } | null>(null);
  useEffect(() => {
    if (open && !mine) Promise.all([getMyTeams().catch(() => [] as string[]), myActiveRepos().catch(() => [] as string[])]).then(([teams, repos]) => setMine({ teams, repos }));
  }, [open]);
  // Past what lgtm knows: GitHub's repos by name in your orgs, a moment after you stop typing.
  useEffect(() => {
    setFound([]);
    if (ql.length < 2) return;
    const orgs = [...new Set([...teams.map((t) => t.split('/')[0]), ...browseOrgs()])];
    const t = setTimeout(() => {
      searchRepos(ql, orgs).then(setFound, () => {});
      if (!viewAs()) Promise.all(orgs.map((o) => orgMembers(o).catch(() => [] as string[]))).then((l) => setPeople([...new Set(l.flat())]));
    }, 350);
    return () => clearTimeout(t);
  }, [ql]);
  // Untyped: only yours (your teams, the repos you work in). Typed: those first, then every team and repo that matches.
  const myTeams = mine?.teams ?? [];
  const myRepos = (mine?.repos ?? []).map((r) => 'repo:' + r);
  const teamPool = ql ? [...new Set([...myTeams, ...teams])] : myTeams;
  const repoPool = ql ? [...new Set([...myRepos, ...[...knownRepos(), ...found].map((r) => 'repo:' + r)])] : myRepos;
  const recentShown = recent.filter(fits).slice(0, 5);
  // People: whoever lgtm has seen, then the orgs' members, by login or name; only once you type.
  const peoplePool = ql ? [...new Set([...peopleSeen(), ...people])].map((l) => 'user:' + l) : [];
  const hereShown = here && !ql && value !== 'repo:' + here ? ['repo:' + here] : [];
  const sections: [string, string[]][] = [
    ['This repository', hereShown],
    ['Recent', recentShown.filter((v) => !hereShown.includes(v))],
    [ql ? T.Teams : `Your ${T.teams}`, teamPool.filter((t) => fits(t) && !recentShown.includes(t))],
    [ql ? 'Repositories' : 'Repositories you work in', repoPool.filter((r) => fits(r) && !recentShown.includes(r) && !hereShown.includes(r))],
    ['People', peoplePool.filter((p) => fits(p) && !recentShown.includes(p)).slice(0, 8)],
  ];
  const flat = sections.flatMap(([, l]) => l);
  const pick = (v: string) => (onPick(v), setOpen(false), setQ(''));
  return (
    <div class="group-switch">
      <button class="group-btn" aria-expanded={open} onClick={() => (setOpen(!open), setAt(0))} title={`Switch to another ${T.team} or repository`}>
        <Octicon name={groupIcon(value)} /> <span class="group-name">{groupLabel(value, teams) || `Pick a ${T.team}, repository or person…`}</span> <span class="caret" aria-hidden="true" />
      </button>
      {open && (
        <div class="group-pop" role="dialog" aria-label={`Switch ${T.team} or repository`}>
          <input
            autoFocus
            type="search"
            placeholder={`Find a ${T.team}, repository or person…`}
            value={q}
            onInput={(e) => (setQ(e.currentTarget.value), setAt(0))}
            onKeyDown={(e) => {
              if (composing(e)) return;
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                setAt((a) => (flat.length ? (a + (e.key === 'ArrowDown' ? 1 : flat.length - 1)) % flat.length : 0));
              } else if (e.key === 'Enter' && flat[at]) pick(flat[at]);
              else if (e.key === 'Escape') setOpen(false);
            }}
            aria-label={`Find a ${T.team} or repository`}
          />
          <div class="group-list" role="listbox">
            {sections.map(([title, list]) =>
              list.length > 0 && (
                <>
                  <div class="group-sec">{title}</div>
                  {list.map((v) => (
                    <button role="option" aria-selected={flat[at] === v} class={`group-opt${flat[at] === v ? ' on' : ''}${v === value ? ' cur' : ''}`} onClick={() => pick(v)} onMouseEnter={() => setAt(flat.indexOf(v))} title={v.startsWith('repo:') ? v.slice(5) : v}>
                      {v.startsWith('user:') ? <img class="pr-face" src={avatar(v.slice(5))} alt="" /> : <Octicon name={groupIcon(v)} />} {groupLabel(v, teams)}
                      {v.startsWith('user:') && shownName(v.slice(5)) !== v.slice(5) && <small>@{v.slice(5)}</small>}
                      {v.startsWith('repo:') && repoLabel(v.slice(5)) !== v.slice(5) ? null : v.startsWith('repo:') && <small>{v.slice(5, v.lastIndexOf('/'))}</small>}
                      {v === value && <Octicon name="check" class="group-check" />}
                    </button>
                  ))}
                </>
              ),
            )}
            {!flat.length && <p class="note">{!mine ? 'Loading…' : ql.length >= 2 ? 'Nothing by that name' : 'Type to find any team or repository.'}</p>}
          </div>
        </div>
      )}
    </div>
  );
}

// No PR open: the queue at a glance; each number opens its tab of the list.
function StartPage({ items, onTab }: { items: QueueItem[] | null; onTab: (tab: string) => void }) {
  const [showDrafts] = useStoredFlag('showDrafts', false);
  const recent = useRecentPRs();
  if (!items) return <Empty icon="git-pull-request">Pick a {T.PR}, or paste a link (⌘K).</Empty>;
  const needs = toReview(items, showDrafts);
  const mine = items.filter((i) => i.authored && !i.isDraft);
  const oldest = needs.map((i) => i.waitingSince).sort()[0];
  const replies = repliesWaiting(items);
  // Two groups of three: what waits on you, and where your own stand (Stats: a nothing grey, an ask in its colour).
  const open = (tab: string) => () => (tab === 'inbox' ? (location.hash = '/inbox') : onTab(tab));
  const groups: [string, Stat[], ComponentChildren?][] = [
    ['To review', [
      { n: needs.length, label: `${T.PR}${needs.length === 1 ? '' : 's'} to review`, tone: 'act', title: needs.length ? 'Open the Reviewing tab' : '', onClick: open('reviewing') },
      { n: oldest ? duration(Date.now() - new Date(oldest).getTime()) : '–', label: 'Oldest wait', title: oldest ? `Since ${new Date(oldest).toLocaleString()}` : '', onClick: open('reviewing') },
      { n: replies, label: 'Waiting on your reply', tone: 'act', title: 'Threads and mentions waiting on your reply: open them, to reply or resolve', onClick: open('inbox') },
    ], <a href="#/history">Your reviews this month →</a>],
    [`Your ${T.PRs}`, [
      { n: mine.filter((i) => i.reviewDecision !== 'APPROVED' && i.reviewDecision !== 'CHANGES_REQUESTED').length, label: 'Waiting for review', title: `Open Your ${T.PRs}`, onClick: open('mine') },
      { n: mine.filter(readyToMerge).length, label: 'Ready to merge', tone: 'ok', title: `Open Your ${T.PRs}`, onClick: open('mine') },
      { n: mine.filter((i) => i.reviewDecision === 'CHANGES_REQUESTED').length, label: 'Changes requested', tone: 'bad', title: `Open Your ${T.PRs}`, onClick: open('mine') },
    ]],
  ];
  const saved = Object.values(readSaved());
  const savedLines = saved.reduce((a, b) => a + b, 0);
  // A new teammate: nothing to review, nothing of theirs, nothing opened yet. What to do, not six zeros.
  if (!needs.length && !mine.length && !replies && !recent.length && !savedLines)
    return (
      <div role="main" class="page start">
        <Empty icon="git-pull-request" action={[`Browse ${T.PRs}`, () => onTab('team')]}>
          Nothing waits on you yet. Paste a {T.PR}'s link to open it (⌘K), or browse your team's {T.PRs}.
        </Empty>
      </div>
    );
  return (
    <div role="main" class="page start">
      {savedLines > 0 && (
        <p class="start-saved" title={`Changes and comments LGTM folded or hid ("less to read") in the ${T.PRs} you reviewed here, as each stood at your latest review. The time: at a careful review's 400 lines an hour`}>
          LGTM has kept <b>{savedLines.toLocaleString()} lines</b> (about {readTime(savedLines)} of reading) out of your way in the {saved.length} {saved.length === 1 ? T.PR : T.PRs} you've reviewed
        </p>
      )}
      {groups.map(([head, items, link]) => (
        <section class="start-group" aria-label={head}>
          <h3>{head}{link && <span class="start-link">{link}</span>}</h3>
          <Stats items={items} />
        </section>
      ))}
      <RecentList max={8} />
      <StaleBranches />
    </div>
  );
}

// The PRs you opened lately (platform.ts recentPRs), newest first: on the start page, and in the clock's menu.
const STATE_ICON = { merged: 'git-merge', closed: 'git-pull-request-closed', draft: 'git-pull-request-draft' } as const;
function RecentList({ max, onGo }: { max: number; onGo?: () => void }) {
  const here = location.hash.slice(1);
  const list = useRecentPRs().filter((r) => `/${r.repo}/pull/${r.n}` !== here).slice(0, max);
  if (!list.length) return onGo ? <p class="note bell-empty">None yet</p> : null;
  const row = (r: RecentPR) => (
    <a class="recent-row" href={`#/${r.repo}/pull/${r.n}`} onClick={onGo}>
      <Octicon name={r.state ? STATE_ICON[r.state] : 'git-pull-request'} class={`recent-${r.state ?? 'open'}`} />
      <span class="recent-title">{r.title}</span>
      <small>
        {repoLabel(r.repo)}{numRef(r.repo, r.n)} · <Who login={r.author} /> · <Time at={r.at} />
      </small>
    </a>
  );
  return onGo ? <>{list.map(row)}</> : (
    <section class="recent">
      <h3>Recently viewed</h3>
      {list.map(row)}
    </section>
  );
}
// Back, forward, and the recently viewed PRs (the clock; holding or right-clicking back opens them too, as a
// browser's back holds its history).
function HistoryNav({ backTo }: { backTo: string }) {
  const [open, setOpen] = useState(false);
  const hold = useRef(0);
  const held = useRef(false);
  useEffect(() => {
    const show = () => setOpen(true); // View → Recently Viewed
    addEventListener('lgtm:recent-menu', show);
    return () => removeEventListener('lgtm:recent-menu', show);
  }, []);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => !(e.target as Element).closest?.('.recent-menu') && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    addEventListener('pointerdown', away);
    addEventListener('keydown', esc);
    return () => (removeEventListener('pointerdown', away), removeEventListener('keydown', esc));
  }, [open]);
  const holds = (go: () => void) => ({
    'aria-haspopup': 'menu' as const,
    onPointerDown: (e: PointerEvent) => {
      if (e.button !== 0) return;
      held.current = false;
      hold.current = window.setTimeout(() => ((held.current = true), setOpen(true)), 450);
    },
    onPointerUp: () => clearTimeout(hold.current),
    onPointerLeave: () => clearTimeout(hold.current),
    onContextMenu: (e: MouseEvent) => (e.preventDefault(), setOpen(true)),
    onClick: () => (held.current ? (held.current = false) : (setOpen(false), go())),
  });
  const more = `; hold for recently viewed ${T.PRs}`;
  return (
    <span class="recent-menu">
      <button class="nav-hist" title={`Back${backTo ? ` to ${backTo}` : ''} (⌘[)${more}`} aria-label="Back" {...holds(() => history.back())}>
        <Octicon name="arrow-left" />
        {backTo && <span class="back-hint">{backTo}</span>}
      </button>
      <button class="nav-hist" title="Forward (⌘])" aria-label="Forward" onClick={() => history.forward()}>
        <Octicon name="arrow-right" />
      </button>
      <button class={'nav-hist' + (open ? ' on' : '')} title={`Recently viewed ${T.PRs} (⌘Y)`} aria-label={`Recently viewed ${T.PRs}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Octicon name="history" />
      </button>
      {open && (
        <div class="account-menu recent-pop" role="menu">
          <RecentList max={30} onGo={() => setOpen(false)} />
        </div>
      )}
    </span>
  );
}

function App() {
  const [bindings] = useBindings();
  // People's names (Settings → Accounts → Real names) arrive after what shows them: everything drawn again.
  const [, namesIn] = useState(0);
  useEffect(() => {
    const f = () => namesIn((t) => t + 1);
    addEventListener('lgtm:names', f);
    return () => removeEventListener('lgtm:names', f);
  }, []);
  const keyFor = (a: Action) => keyLabel(bindings[a]);
  const [state, setState] = useState<'loading' | 'in' | { error: string }>('loading');
  const [route, setRoute] = useState(location.hash);
  // The window's title names the page (a PR's own title once it loads: review.tsx).
  useEffect(() => {
    const pr = route.match(/^#\/(.+)\/pull\/(\d+)/);
    const name = pr ? `${pr[1].split('/').pop()}#${pr[2]}` : route.startsWith('#/settings') ? 'Settings' : route.startsWith('#/inbox') ? 'Inbox' : route.startsWith('#/history') ? 'Your reviews' : route.startsWith('#/person/') ? decodeURIComponent(route.slice(9)).replace(/@.*$/, '') : '';
    setPageName(name);
  }, [route]);
  // Opening a PR acts on what the bell said about it.
  useEffect(() => {
    const cur = parseRoute(route);
    if (cur) dropNotices((x) => x.pr === `${cur.repo}#${cur.n}`);
  }, [route]);
  const [queueVersion, setQueueVersion] = useState(0);
  const [answeredTick, setAnsweredTick] = useState(0); // a review sent: lay it over the list
  const [refreshing, setRefreshing] = useState(false); // ↻: until the list's next load lands
  const [showPRs, toggleStoredPRs] = useStoredFlag('showPRs', true);
  // A narrow window keeps the diff readable: the PR list tucks away, and its button lays it over the page until you
  // pick a PR, click elsewhere or press Esc (your choice for wide windows stays as it is).
  const narrowPRs = useMedia('(max-width: 1000px)');
  const [prsOver, setPrsOver] = useState(false);
  const togglePRs = () => (narrowPRs ? setPrsOver((o) => !o) : toggleStoredPRs());
  useEffect(() => {
    const close = () => setPrsOver(false);
    addEventListener('hashchange', close);
    return () => removeEventListener('hashchange', close);
  }, []);
  useDismiss(narrowPRs && prsOver, () => setPrsOver(false), '.side.prs, .prs-btn');
  const look = useCodeLook(); // code colours and font, and text sizes, from Settings
  // Glass (Settings → Appearance), unless macOS asks for less transparency.
  const [glass] = useStoredFlag('glass', true);
  useEffect(() => {
    const html = document.documentElement.classList;
    const set = () => html.toggle('glass', glass && !html.contains('a11y-solid') && !matchMedia('(prefers-reduced-transparency: reduce)').matches);
    set();
    addEventListener('lgtm:display', set); // the app's reading of the setting (platform.ts), now and when it changes
    return () => removeEventListener('lgtm:display', set);
  }, [glass]);
  const [rainbowOn] = useStoredFlag('rainbowBrackets', true); // Settings → Diff
  setRainbow(rainbowOn); // before the page below highlights anything
  setOwnerFace((login) => ({ src: faceOf(login, 32), name: shownName(login) }));
  const [tagStyle] = useStoredValue('tagStyle', 'icons'); // Settings → Appearance: tags as text, icons or both
  useEffect(() => {
    document.documentElement.classList.toggle('tags-text', tagStyle === 'text');
    document.documentElement.classList.toggle('tags-icons', tagStyle === 'icons');
  }, [tagStyle]);
  const [strike] = useStoredFlag('strikeRemoved', false); // Settings → Diff: removed markdown struck through
  useEffect(() => void document.documentElement.classList.toggle('strike-removed', strike), [strike]);
  const [footer] = useStoredFlag('fileFooter', false); // Settings → Diff: each file's closing bar
  useEffect(() => void document.documentElement.classList.toggle('no-file-footer', !footer), [footer]);
  const [signs] = useStoredFlag('diffSigns', false); // Settings → Diff: + and − before changed lines
  useEffect(() => void document.documentElement.classList.toggle('no-signs', !signs), [signs]);
  const [centered] = useStoredFlag('centerDiff', true); // Settings → Diff, or the PR header: the page at a reading width
  useEffect(() => void document.documentElement.classList.toggle('center-diff', centered), [centered]);
  const [cols] = useStoredValue('centerCols', '120'); // its width, in columns of code
  useEffect(() => document.documentElement.style.setProperty('--cols', cols), [cols]);
  const [lineStyle] = useStoredValue('lineStyle', 'subtle'); // Settings → Diff: changed lines filled, tinted or barred
  useEffect(() => {
    document.documentElement.classList.toggle('ln-subtle', lineStyle === 'subtle');
    document.documentElement.classList.toggle('ln-bar', lineStyle === 'bar');
  }, [lineStyle]);
  const [ixRight] = useStoredFlag('indexRight', false); // Settings → Diff: the PR's index on the right of the page
  useEffect(() => void document.documentElement.classList.toggle('ix-right', ixRight), [ixRight]);
  const [mdLineStyle] = useStoredValue('mdLineStyle', 'bar'); // Settings → Diff: rendered markdown's (a bar by default), or as code's
  useEffect(() => {
    const s = mdLineStyle === 'same' ? lineStyle : mdLineStyle;
    document.documentElement.classList.toggle('md-subtle', s === 'subtle');
    document.documentElement.classList.toggle('md-bar', s === 'bar');
  }, [lineStyle, mdLineStyle]);
  const [wordStyle] = useStoredValue('wordStyle', 'squiggle'); // Settings → Diff: changed words filled, boxed or squiggled
  useEffect(() => {
    document.documentElement.classList.toggle('wd-box', wordStyle === 'box');
    document.documentElement.classList.toggle('wd-squiggle', wordStyle === 'squiggle');
  }, [wordStyle]);
  useEffect(() => void initDesktop((r) => (location.hash = r)), []); // the app: links to the browser, lgtm:// links
  // The PR list's latest items (to pick the next PR to review), and a message to show on the page we move to.
  const queue = useRef<QueueItem[]>([]);
  const [flash, setFlash] = useState<{ route: string; text: string; ok: boolean } | null>(null);
  // Review mode: the PRs that need my review one after another, with nothing else on screen. seen: the ones reviewed
  // or skipped since it started (GitHub's search can list a reviewed one for a while).
  const [rm, setRm] = useState<{ practice?: boolean; seen: string[]; done: number; skipped: number; log: { repo: string; n: number; title: string; how: ReviewEvent | 'skipped' }[] } | null>(null);
  const lastEvent = useRef<ReviewEvent>('COMMENT'); // the review just submitted, for review mode's summary
  useEffect(() => (document.documentElement.classList.toggle('review-mode', !!rm), setPractice(!!rm?.practice)), [rm]);
  // The menu bar's Go, Review and View actions: your keys beside them, greyed out off a PR (and Skip outside review mode).
  const [menuBindings] = useBindings();
  const onPR = !!parseRoute(route);
  useEffect(() => {
    void menuKeys(ACTIONS.map(([a]) => ({ id: `key:${a}`, key: menuAccel(menuBindings[a]), on: !!menuBindings[a] && onPR && (a !== 'skip' || !!rm) })));
  }, [JSON.stringify(menuBindings), onPR, !!rm]);
  // The PRs to review: the ones that need my review, or (a practice run) my own. Drafts only while the list shows them,
  // after the ready ones.
  const [showDrafts] = useStoredFlag('showDrafts', false);
  const [urgentFirst] = useStoredFlag('sortByPriority', true);
  const needs = (items: QueueItem[], skip: string[], practice = rm?.practice) => {
    const l = (practice ? items.filter((i) => i.mine && !i.isDraft) : toReview(items, showDrafts)).filter((i) => !skip.includes(`${i.repo}#${i.number}`));
    // Review mode: ready before drafts; the most urgent first (as the list), or the longest-waiting.
    return rm || practice ? (urgentFirst ? byUrgency(l) : l.sort((a, b) => a.waitingSince.localeCompare(b.waitingSince))).sort((a, b) => +a.isDraft - +b.isDraft) : l;
  };
  const goNext = async (from: { repo: string; n: number } | null, notice: { text: string; ok: boolean } | null, skip = rm?.seen ?? [], practice = rm?.practice) => {
    // With the PR list hidden nothing has loaded it; fetch it now (without thread status, so no "comments resolved").
    const items = queue.current.length ? queue.current : await getReviewQueue().catch(() => []);
    const next = needs(items, from ? [...skip, `${from.repo}#${from.n}`] : skip, practice)[0];
    const to = next ? `#/${next.repo}/pull/${next.number}` : '#/done';
    setFlash(notice && { route: to, ...notice });
    location.hash = to.slice(1);
  };
  // The PRs that need my review and are new or changed since their saved copy, loaded ahead once the list has them (one
  // at a time, the first few), so opening one is instant, as resting on its row does. ponytail: five a refresh; more
  // waits for the next.
  const loadAhead = async (items: QueueItem[]) => {
    for (const i of needs(items, [], false).slice(0, 5)) {
      const key = `${i.repo}#${i.number}`;
      if (loadingAhead.has(key) || (r?.repo === i.repo && r.n === i.number) || (await prCache.get<LoadedPR>(key))?.v.pr.updated_at === i.updatedAt) continue;
      loadingAhead.add(key);
      await loadPR(i.repo, i.number).then((d) => prCache.set(key, d), () => {}).finally(() => loadingAhead.delete(key));
    }
  };
  // Leaving one in review mode: reviewed (done) or skipped, then the next.
  const moveOn = (from: { repo: string; n: number }, how: 'done' | 'skipped', notice: { text: string; ok: boolean } | null = null) => {
    if (!rm) return goNext(from, notice);
    // One gone back to (Back): skipped again, it keeps what it had; reviewed now, that replaces it in the summary.
    const key = `${from.repo}#${from.n}`;
    const at = rm.log.findIndex((l) => `${l.repo}#${l.n}` === key);
    const was = at < 0 ? null : rm.log[at].how === 'skipped' ? 'skipped' : 'done';
    if (was && how === 'skipped') return goNext(null, notice, rm.seen);
    const title = queue.current.find((i) => i.repo === from.repo && i.number === from.n)?.title ?? '';
    const entry = { ...from, title, how: how === 'done' ? lastEvent.current : ('skipped' as const) };
    const seen = was ? rm.seen : [...rm.seen, key];
    const log = was ? rm.log.map((l, i) => (i === at ? entry : l)) : [...rm.log, entry];
    setRm({ ...rm, seen, log, done: rm.done + (how === 'done' && was !== 'done' ? 1 : 0), skipped: rm.skipped + (how === 'skipped' ? 1 : 0) - (was === 'skipped' ? 1 : 0) });
    return goNext(null, notice, seen);
  };
  // Auto-merge's ticket moves (merge.tsx), once the PR has merged and left the list: a notification says how it went.
  const moveMerged = (items: QueueItem[]) =>
    movePending(new Set(items.map((i) => `${i.repo}#${i.number}`))).then((done) =>
      done.forEach((d) => (say({ text: d.text }), void notifyNative(d.ok ? 'Jira ticket moved' : "Jira ticket didn't move", d.text, `/${d.pr.replace('#', '/pull/')}`))),
    );
  const startReview = (practice = false) => (setRm({ practice, seen: [], done: 0, skipped: 0, log: [] }), goNext(null, null, [], practice));
  useEffect(() => {
    if (!rm) return;
    const esc = (e: KeyboardEvent) => {
      // Not while a menu, panel or dialog is open (Esc closes that first); review mode's own Finish review, always there
      // under the PR (submit-inline), isn't one.
      if (e.key !== 'Escape' || (e.target as Element).closest('input, textarea, [contenteditable]') || document.querySelector('.help, .panel:not(.submit-inline > .panel), dialog[open]')) return;
      setRm(null);
    };
    const skip = () => r && moveOn(r, 'skipped'); // the skip key (keys.ts), from the PR page
    // Finish review opened (review.tsx): the PR it moves on to, loaded ahead (as resting on a list row does).
    const ahead = () => {
      const next = r && needs(queue.current, [...rm.seen, `${r.repo}#${r.n}`])[0];
      const key = next && `${next.repo}#${next.number}`;
      if (!next || !key || loadingAhead.has(key)) return;
      loadingAhead.add(key);
      prCache.get<LoadedPR>(key).then(async (c) => void (c?.v.pr.updated_at !== next.updatedAt && prCache.set(key, await loadPR(next.repo, next.number)))).catch(() => {}).finally(() => loadingAhead.delete(key));
    };
    addEventListener('keydown', esc);
    addEventListener('lgtm:skip', skip);
    addEventListener('lgtm:finishing', ahead);
    return () => (removeEventListener('keydown', esc), removeEventListener('lgtm:skip', skip), removeEventListener('lgtm:finishing', ahead));
  }, [rm, route]);

  // Signed in as the account of last time at once (its saved list and drafts show without waiting for GitHub); GitHub's
  // answer confirms it, or (gh switched accounts) everything draws again as the right one.
  const [accountKey, setAccountKey] = useState(0);
  // GitLab alone works too: without gh's sign-in but with glab's, lgtm starts on the GitLab account.
  const signIn = () =>
    loadToken()
      .catch(async (e) => {
        const labs = await glabAccounts(true);
        if (!labs.length) throw e;
        if (!labs.some((a) => a.host === viewAs())) localStorage.setItem('viewAs', labs[0].host);
      })
      .then(async () => {
        const last = lastLogin();
        // A GitLab account (the avatar's menu) keeps its data as login@host, apart from GitHub's.
        const check = getViewer().then((login) => {
          const me = viewAs() ? `${login}@${viewAs()}` : login;
          if (me === last) return;
          setAccount(me); // this account's drafts and the like (platform.ts own)
          setAccountKey((k) => k + 1);
        }, () => {});
        if (last) setAccount(last);
        else await check;
      })
      .then(() => setState('in'), (e) => setState({ error: e.message }));
  useEffect(() => {
    const onHash = () => (takeClaudeLink(), setRoute(location.hash));
    addEventListener('hashchange', onHash);
    void signIn();
    return () => removeEventListener('hashchange', onHash);
  }, []);
  // Your review guide as a file for the agents' skills (reviewguide.ts): the signed-in account's, kept up as it changes.
  useEffect(() => {
    if (state !== 'in') return;
    syncGuideFile();
    void offerCatchUp().catch(() => {}); // reviews sent on github.com since it last learnt: a message offers them
    const changed = (e: Event) => ['reviewGuide', 'learnReviewGuide'].includes((e as CustomEvent).detail) && syncGuideFile();
    addEventListener('lgtm:pref', changed);
    return () => removeEventListener('lgtm:pref', changed);
  }, [state, accountKey]);

  // Back and forward (the title bar, ⌘[ ⌘]) go through PRs and the jumps within one (shortcuts.tsx noteJump): a step
  // within the same page scrolls back to where it was. After a jump, Back says for a moment where it goes.
  const routeRef = useRef(route);
  routeRef.current = route;
  const [backTo, setBackTo] = useState('');
  const [failure, setFailure] = useState<{ text: string; at?: { route: string; name: string } } | null>(null); // platform.ts reportError
  const [queueItems, setQueueItems] = useState<QueueItem[] | null>(null); // the list's, for the start page
  const replies = repliesWaiting(queueItems ?? []); // threads and mentions waiting on my reply, for the inbox button
  const [, setPrTab] = useStoredValue('prTab', 'reviewing');
  useEffect(() => {
    const show = (e: Event) => setFailure((e as CustomEvent<{ text: string; at?: { route: string; name: string } }>).detail);
    addEventListener('lgtm:error', show);
    return () => removeEventListener('lgtm:error', show);
  }, []);
  useEffect(() => {
    let t = 0;
    const jumped = (e: Event) => (setBackTo((e as CustomEvent<string>).detail), clearTimeout(t), (t = window.setTimeout(() => setBackTo(''), 6000)));
    const pop = (e: PopStateEvent) => {
      setBackTo('');
      const y = e.state?.y;
      if (y != null && location.hash === routeRef.current) scrollTo({ top: y });
    };
    addEventListener('lgtm:jumped', jumped);
    addEventListener('popstate', pop);
    return () => (removeEventListener('lgtm:jumped', jumped), removeEventListener('popstate', pop));
  }, []);

  // A short message at the bottom (copied diagnostics, a PR link on the clipboard), with an optional action.
  const [toast, setToast] = useState<{ text: string; action?: [string, () => void] } | null>(null);
  const toastTimer = useRef(0);
  // Its button from the keyboard (⌥↵ by default), anywhere but a text box.
  useEffect(() => {
    if (!toast?.action) return;
    const key = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || (e.target as Element).closest?.('input, textarea, select, [contenteditable]')) return;
      if (keyOf(e) !== readBindings(localStorage.getItem('shortcuts') ?? '{}').toastAction) return;
      e.preventDefault();
      toast.action![1]();
      setToast(null);
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [toast]);
  const say = (t: typeof toast, ms = 6000) => {
    setToast(t);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), ms) as unknown as number;
  };
  // ⌘+ / ⌘− / ⌘0, as in a browser: the text sizes (Settings → Appearance) a step up, down, or back; code keeps pace.
  // The app's View menu has them (its keys never reach the page); in a browser, the keys here.
  const textStep = (step: number) => {
    const text = step ? Math.min(20, Math.max(11, look.textSize + step)) : TEXT_DEFAULT;
    const code = step ? Math.min(18, Math.max(10, look.codeSize + step)) : CODE_DEFAULT;
    look.setTextSize(String(text));
    look.setCodeSize(String(code));
    say({ text: `Text ${text}px · code ${code}px` }, 1500);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      // ⇧⌘H: Home (the app's menu takes it first; this is the browser's).
      const id = e.key === '=' || e.key === '+' ? 'text-bigger' : e.key === '-' ? 'text-smaller' : e.key === '0' ? 'text-reset' : isDesktop && e.key === 'l' ? 'open-url' : !isDesktop && e.shiftKey && e.key.toLowerCase() === 'h' ? 'home' : '';
      if (!id) return;
      e.preventDefault();
      onMenu.current(id);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  // The PR list, and the PR that's open (it shows "updating…" meanwhile): the ↻ button and View → Refresh.
  const refresh = () => {
    setRefreshing(true);
    setTimeout(() => setRefreshing(false), 15_000); // a failed load still stops the spinning
    setQueueVersion((v) => v + 1);
    dispatchEvent(new Event('lgtm:refresh'));
  };
  // The keyboard shortcuts: a PR's own help, or Settings' list elsewhere (the ? button and Help → Keyboard Shortcuts).
  const shortcuts = () => (parseRoute(location.hash) ? dispatchEvent(new Event('lgtm:help')) : ((location.hash = '/settings'), jumpTo('set-keyboard-shortcuts')));
  // The app's menu bar (desktop/src-tauri/src/lib.rs). A ref, so the handler sees this render's state.
  const onMenu = useRef((_: string) => {});
  onMenu.current = (id) => {
    if (id === 'settings') location.hash = '/settings';
    else if (id === 'open-url') dispatchEvent(new Event('lgtm:palette'));
    else if (id === 'palette') {
      // The menu takes ⌘K before the page sees it: in a comment box, hand it back (there it makes a link).
      const box = document.activeElement?.closest('.editor') && document.activeElement;
      if (box) box.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }));
      else dispatchEvent(new Event('lgtm:palette'));
    }
    else if (id === 'find') dispatchEvent(new Event('lgtm:find'));
    else if (id === 'reload') location.reload();
    else if (id === 'refresh') refresh();
    else if (id === 'recent') dispatchEvent(new Event('lgtm:recent-menu'));
    else if (id === 'inbox') location.hash = '/inbox';
    else if (id === 'approved-only' || id === 'changes-only') dispatchEvent(new CustomEvent('lgtm:stuck-filter', { detail: id === 'approved-only' ? 'approved' : 'changes' }));
    else if (id === 'shortcuts') shortcuts();
    // A review action from the menu bar: its key, pressed for you (the page's own handling, whatever has focus).
    else if (id.startsWith('key:')) {
      dispatchEvent(new CustomEvent('lgtm:act', { detail: id.slice(4) as Action })); // the page runs it by name (review.tsx)
    }
    else if (id === 'home') (setRm(null), (location.hash = '')); // the start page (review mode left)
    else if (id === 'back') history.back();
    else if (id === 'forward') history.forward();
    else if (id === 'toggle-prs') togglePRs();
    // The menu bar menu's headings: the list, shown, on that tab.
    else if (id === 'list-reviewing' || id === 'list-mine') {
      if (narrowPRs) setPrsOver(true);
      else if (!showPRs) toggleStoredPRs();
      dispatchEvent(new CustomEvent('lgtm:list-tab', { detail: id === 'list-mine' ? 'mine' : 'reviewing' }));
    }
    else if (id === 'review-mode') needs(queue.current, [], false).length ? startReview() : say({ text: `No ${T.PRs} need your review right now.`, action: ['Practice run', () => startReview(true)] });
    else if (id === 'text-bigger') textStep(1);
    else if (id === 'text-smaller') textStep(-1);
    else if (id === 'text-reset') textStep(0);
    else if (id === 'help') void openExternal('https://github.com/bukuwarung/lgtm#readme');
    else if (id === 'diagnostics')
      void copyDiagnostics().then(() => say({ text: 'Diagnostics copied' }), () => say({ text: "Couldn't copy the diagnostics" }));
  };
  useEffect(() => {
    // Other parts of the page show a message here too (the review page, after a review a Claude session sent).
    const t = (e: Event) => say((e as CustomEvent).detail, (e as CustomEvent).detail.ms ?? 20000);
    addEventListener('lgtm:toast', t);
    return () => removeEventListener('lgtm:toast', t);
  }, []);
  useEffect(() => {
    const h = (e: Event) => onMenu.current((e as CustomEvent<string>).detail);
    addEventListener('lgtm:menu', h);
    return () => removeEventListener('lgtm:menu', h);
  }, []);

  // The app, coming to the front with a PR link on the clipboard (copied from Slack, say): offer to open it, once.
  const offered = useRef('');
  useEffect(() => {
    if (!isDesktop || state !== 'in') return;
    const check = async () => {
      const url = await clipboardPR();
      const pr = url && parseRoute(url);
      if (!pr || url === offered.current) return;
      offered.current = url;
      const cur = parseRoute(location.hash);
      if (cur?.repo === pr.repo && cur.n === pr.n) return;
      say({ text: `Open ${pr.repo}#${pr.n} from the clipboard?`, action: ['Open', () => (location.hash = `/${pr.repo}/pull/${pr.n}`)] }, 12000);
    };
    addEventListener('focus', check);
    return () => removeEventListener('focus', check);
  }, [state]);

  const [update, setUpdate] = useState<string | null>(null);
  useEffect(() => void availableUpdate().then(setUpdate), []);
  useEffect(() => void keepSkillCurrent(), []); // a newer lgtm's skill replaces the installed one

  if (route.startsWith('#/demo/')) return <DemoPage k={route.slice(7)} />; // README pictures; no sign-in needed
  if (state === 'loading') return null;
  if (typeof state === 'object') return <Setup error={state.error} retry={signIn} />;

  const r = parseRoute(route);
  return (
    <>
      {/* In the app the window has no title bar: this bar holds the traffic lights (left), and drags the window and zooms it
          on a double-click from anywhere but its controls (Tauri takes only a click on the element itself, so its spacers
          and labels carry the attribute too). */}
      <nav class="top" data-tauri-drag-region>
        {rm ? (
          <>
            <b class="rm-title" data-tauri-drag-region>Review mode</b>
            {rm.practice && <span class="pill p-warn" title={`Your own ${T.PRs}; finishing a review only moves on, and nothing is sent to ${T.site}`}>practice</span>}
            {r && (() => {
              const back = rm.seen.indexOf(`${r.repo}#${r.n}`); // gone back to one already reviewed or skipped
              const left = needs(queue.current, rm.seen).length; // what's after it (this one too, when it's new)
              return <span class="rm-count" data-tauri-drag-region>{back < 0 ? rm.seen.length + 1 : back + 1} of {rm.seen.length + Math.max(left, back < 0 ? 1 : 0)}</span>;
            })()}
            <span class="spacer" data-tauri-drag-region />
            <span class="nav-go" data-tauri-drag-region><HistoryNav backTo={backTo} /></span>
            {r && <button onClick={() => moveOn(r, 'skipped')} title={`On to the next ${T.PR} without reviewing this one (${keyFor('skip')})`}>Skip <kbd>{keyFor('skip')}</kbd></button>}
            <button onClick={() => setRm(null)} title="Back to everything (Esc)">Exit <kbd>Esc</kbd></button>
          </>
        ) : (<>
        <button class="prs-btn" title={`Show / hide the ${T.PR} list`} onClick={togglePRs}><Octicon name="three-bars" /></button>
        {/* The inbox: updates (once the bell's) and the threads and mentions waiting on my reply; its count, both. A
            right-click: the updates in a quick look, without leaving the page. */}
        <InboxButton on={route === '#/inbox'} replies={replies} />
        <a href="#/settings" class={route === '#/settings' ? 'nav-btn on' : 'nav-btn'} title="Settings (⌘,)" aria-label="Settings"><Octicon name="gear" /></a>

        <span class="spacer" data-tauri-drag-region />
        {/* Back and forward beside the search box, as a browser has them by its address bar. */}
        <span class="nav-go" data-tauri-drag-region>
          <HistoryNav backTo={backTo} />
          <NewPR />
          <CommandBar
            queue={() => queue.current}
            parse={parseRoute}
            end={
                <button
                  class={`nav-refresh${refreshing ? ' refreshing' : ''}`}
                  title={`Refresh the ${T.PR} list and the open ${T.PR} (⌘R; the list also every 3 minutes)`}
                  aria-label="Refresh"
                  onClick={refresh}
                >
                  <span><Octicon name="sync" /></span>
                </button>
            }
          />
        </span>
        <span class="spacer" data-tauri-drag-region />
        {__DEV_BUILD__ && (
          <span class="nav-dev" data-tauri-drag-region title={`A development build, not a release${__COMMIT__ ? ` (commit ${__COMMIT__})` : ''}`}>
            DEV{__COMMIT__ && ` · ${__COMMIT__}`}
          </span>
        )}
        {update && (
          // The app updates itself from here (Homebrew), after asking; the browser version (from source) shows how.
          <a
            href="#/settings"
            class="nav-btn nav-update primary" /* primary: the glass look leaves its colour alone */
            title={isDesktop ? `LGTM ${update} is out: update and restart (asks first; ⌘K: Update)` : `LGTM ${update} is out: how to update, in Settings`}
            onClick={(e) => (e.preventDefault(), offerUpdate(update))}
          >
            <Octicon name="arrow-up" /> {isDesktop ? `Update to ${update}` : `${update} is out`}
          </a>
        )}
        <DisplayMenu shortcuts={shortcuts} />
        <AccountMenu />
        </>)}
      </nav>
      {failure && (
        <div class="fail-bar" role="alert">
          <Octicon name="alert" />{' '}
          <span>
            {failure.at && <><a href={'#' + failure.at.route} onClick={() => setFailure(null)}>{failure.at.name}</a>: </>}
            {failure.text}
          </span>
          <button class="icon-btn" title="Dismiss" aria-label="Dismiss" onClick={() => setFailure(null)}><Octicon name="x" /></button>
        </div>
      )}
      <OfflineBar />
      {isDesktop && <FindBar />}
      {!rm && (
        <>
          <WhatsNew />
          <SetupCheck />
          <TrialBar look={look} />
        </>
      )}
      {toast && !rm && (
        <div class="toast" role="status">
          {toast.text}
          {toast.action && (
            <button class="link toast-act" title={`${toast.action[0]}${hint(bindings.toastAction)}`} onClick={() => (toast.action![1](), setToast(null))}>
              {toast.action[0]}
            </button>
          )}
          <button class="icon-btn" title="Dismiss" aria-label="Dismiss" onClick={() => setToast(null)}><Octicon name="x" /></button>
        </div>
      )}
      <div class={showPRs && !rm && !narrowPRs ? 'shell' : 'shell no-prs'} key={accountKey}>{/* another account: everything again, as it */}
        {/* Hidden, not unmounted: reopening shows the list as it was, without loading it again. */}
        <PRList hidden={(narrowPRs ? !prsOver : !showPRs) || !!rm} over={narrowPRs && prsOver} onReview={startReview} current={r} version={queueVersion} answeredTick={answeredTick} onItems={(items) => (void loadAhead(items), reviewWithAgents(items.filter((i) => !i.isDraft && (i.authored ? agentReviewOwnOn() : i.reviewing && (i.requested || backToMe(i))))), (queue.current = items), setQueueItems(items), setRefreshing(false), void moveMerged(items))} />
        {r ? (
          <Review
            key={route}
            repo={r.repo}
            n={r.n}
            toReview={queueItems ? queueItems.some((i) => i.repo === r.repo && i.number === r.n && needsMyReview(i)) : undefined}
            onOpened={() => noteOpened(r.repo, r.n)}
            onSubmitted={(event?: ReviewEvent, undo?: boolean) => {
              if (!event) return setQueueVersion((v) => v + 1); // the merge box changed something: reload now
              if (rm?.practice) return void (lastEvent.current = event); // nothing was sent
              // A review: shown in the list as it's sent, reloaded once GitHub's search has caught up with it; one that
              // didn't go (undo) back as it was.
              if (undo) return void (answered.delete(`${r.repo}#${r.n}`), setAnsweredTick((t) => t + 1));
              lastEvent.current = event;
              answered.set(`${r.repo}#${r.n}`, { event, at: Date.now() });
              setAnsweredTick((t) => t + 1);
              setTimeout(() => setQueueVersion((v) => v + 1), 60_000);
            }}
            onReviewed={(notice, event) => (event && (lastEvent.current = event), moveOn(r, 'done', notice))}
            focus={!!rm}
            practice={rm?.practice}
            flash={flash?.route === route ? flash : null}
          />
        ) : route.startsWith('#/gist/') && gistId(route) ? (
          <GistPage id={gistId(route)!} />
        ) : route === '#/history' ? (
          <History />
        ) : route === '#/inbox' ? (
          <Inbox items={queueItems} />
        ) : route.startsWith('#/person/') ? (
          <PersonPage login={decodeURIComponent(route.slice('#/person/'.length))} orgs={[...new Set((queueItems ?? []).map((i) => i.repo.split('/')[0]))]} />
        ) : route === '#/settings' ? (
          <Settings />
        ) : route === '#/done' ? (
          <div role="main" class="page done">
            <img src="/mantap.png" alt="" width="96" height="96" /> {/* the :mantap: thumbs-up guy, cheering you on */}
            <h2>{rm?.practice ? 'Practice run done' : rm?.skipped ? 'End of the queue' : 'All caught up!'}</h2>
            <p>
              {rm?.practice ? `Nothing was sent to ${T.site}.`
                : rm?.skipped ? `Reviewed ${rm.done}, skipped ${rm.skipped}: those still need your review.`
                : rm ? `Reviewed ${rm.done}. No ${T.PRs} need your review right now.`
                : `No ${T.PRs} need your review right now.`}
            </p>
            {rm && rm.log.length > 0 && <ReviewLog log={rm.log} />}
            {rm && <button class="primary" onClick={() => setRm(null)}>Back to the list</button>}
            {flash?.route === route && (
              <p class={flash.ok ? 'notice' : 'warn'}>
                <NoticeText text={flash.text} />
              </p>
            )}
          </div>
        ) : (
          <StartPage items={queueItems} onTab={(t) => (setPrTab(t), narrowPRs ? setPrsOver(true) : !showPRs && toggleStoredPRs())} />
        )}
      </div>
    </>
  );
}

// First run: what lgtm can use and how to set up what's missing, once (Settings has all of it later). GitHub is signed
// in by the time this shows; Slack, Jira and the Claude Code skill are optional.
function SetupCheck() {
  const [open, setOpen] = useState(() => {
    try {
      return !localStorage.getItem('setupSeen');
    } catch {
      return false;
    }
  });
  const [ints, setInts] = useState<Integrations | null>(null);
  const [found, setFound] = useState<AgentId[] | null>(null); // the coding agents' CLIs installed
  const [skills, setSkills] = useState<Partial<Record<AgentId, SkillStatus>>>({});
  const [hub, setHub] = useState<boolean | null>(null);
  const [labs, setLabs] = useState<GlabAccount[] | null>(null);
  const check = () => {
    setInts(null);
    getGitHubViewer().then(() => setHub(true), () => setHub(false));
    glabAccounts(true).then(setLabs);
    fetchIntegrations().then(setInts, () => setInts({ slack: { ok: false, error: "couldn't check" }, jira: { ok: false, error: "couldn't check" } }));
    detectAgents(true).then((d) => setFound(d.filter((a) => a.version && a.id !== 't3').map((a) => a.id as AgentId)));
    for (const a of AGENT_IDS) agentSkill(false, a).then((x) => setSkills((s) => ({ ...s, [a]: x })), () => {});
  };
  useEffect(() => void (open && check()), []);
  const done = () => {
    try {
      localStorage.setItem('setupSeen', '1');
    } catch {}
    setOpen(false);
  };
  useDismiss(open, done, '.whats-new');
  if (!open) return null;
  const row = (ok: boolean | null, name: string, what: string, fix: preact.ComponentChildren) => (
    <div class="set-int">
      <CheckMark state={ok == null ? 'pending' : ok ? 'success' : 'neutral'} />
      <div>
        <b>{name}</b> <span class="note">{what}</span>
        {ok === false && <div class="setup-fix">{fix}</div>}
      </div>
    </div>
  );
  return (
    <div class="whats-new-back" onMouseDown={(e) => e.target === e.currentTarget && done()}>
      <div class="whats-new" role="dialog" aria-label="Set up LGTM">
        <header class="welcome-h">
          <AppIcon size={44} />
          <div>
            <h3 class="whats-new-h">Welcome to LGTM</h3>
            <p class="note">Say LGTM and mean it.</p>
          </div>
        </header>
        <div class="welcome-body">
        <p class="note">Uses these tools' sign-ins, stores no tokens. GitHub or GitLab is required; the rest is optional.</p>
        {row(hub, 'GitHub', 'PRs, reviews and comments, through the GitHub CLI.', <div class="cli-fix"><pre>brew install gh && gh auth login</pre><Install tool="gh" done={check} /></div>)}
        {row(labs == null ? null : labs.length > 0, 'GitLab', labs?.length ? `MRs, reviews and comments, through the GitLab CLI (${labs.map((a) => a.host).join(', ')}).` : 'MRs, reviews and comments, through the GitLab CLI, on gitlab.com or your own GitLab.', <div class="cli-fix"><pre>brew install glab && glab auth login</pre><Install tool="glab" done={check} /></div>)}
        {row(ints ? ints.slack.ok : null, 'Slack', '(optional) DM the author when you finish a review.', <div class="cli-fix"><pre>brew install shaharia-lab/tap/slackcli && slackcli auth login-auto</pre><Install tool="slackcli" login={!/not installed/.test(ints?.slack.error ?? '')} done={check} /></div>)}
        {row(ints ? ints.jira.ok : null, 'Jira', `(optional) The ${T.PRs_} ticket above its files.`, <div class="cli-fix"><pre>brew install atlassian/homebrew-acli/acli && acli jira auth login --web</pre><Install tool="acli" login={!/not installed/.test(ints?.jira.error ?? '')} done={check} /></div>)}
        {row(
          found && found.length > 0,
          'Coding agents',
          found?.length
            ? `(optional) ${found.map((a) => AGENTS[a].name).join(' and ')}: agent reviews, questions and fixes, through ${found.length > 1 ? 'their CLIs' : 'its CLI'}.`
            : `(optional) ${AGENT_IDS.map((a) => AGENTS[a].name).join(' or ')}: agent reviews, questions and fixes, through their CLIs.`,
          <>{AGENT_IDS.map((a) => <div class="cli-fix"><pre>{`${AGENTS[a].install}   # ${AGENTS[a].name}`}</pre><Install tool={a} done={check} /></div>)}</>,
        )}
        {found?.filter((a) => skills[a] && !skills[a]!.current).map((a) => (
          <div class="setup-fix setup-skill">
            <AgentMark id={a} /> {AGENTS[a].short} can send {T.PRs} ready for review here, linked to its {AGENTS[a].noun}.{' '}
            <button onClick={() => agentSkill(true, a).then((x) => setSkills((s) => ({ ...s, [a]: x })), () => {})}>{skills[a]!.installed ? 'Update its skill' : 'Install its skill'}</button>
          </div>
        ))}
        </div>
        <div class="acts">
          <button onClick={check}>Check again</button>
          <button class="primary" onClick={done}>Done</button>
        </div>
      </div>
    </div>
  );
}

// After an update: this version's release notes, once. A first install just remembers the version.
function WhatsNew() {
  const [notes, setNotes] = useState<string | null>(null);
  const seen = () => {
    try {
      localStorage.setItem('seenVersion', __APP_VERSION__);
    } catch {}
  };
  useEffect(() => {
    let last: string | null = null;
    try {
      last = localStorage.getItem('seenVersion');
    } catch {}
    if (!last) return seen();
    if (!newer(__APP_VERSION__, last)) return;
    fetch(`https://api.github.com/repos/bukuwarung/lgtm/releases/tags/v${__APP_VERSION__}`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((r) => renderGfm(r.body ?? '', 'bukuwarung/lgtm')) // GitHub sanitizes the HTML
      .then(setNotes, seen); // no notes to show: don't ask again
  }, []);
  const close = () => (seen(), setNotes(null));
  useDismiss(!!notes, close, '.whats-new');
  if (!notes) return null;
  return (
    <div class="whats-new-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div class="whats-new" role="dialog" aria-label={`What's new in LGTM ${__APP_VERSION__}`}>
        <h3 class="whats-new-h">What's new in LGTM {__APP_VERSION__}</h3>
        <div class="md" dangerouslySetInnerHTML={{ __html: notes }} />
        <div class="acts">
          <a class="whats-new-all" href="https://github.com/bukuwarung/lgtm/releases" target="_blank" rel="noopener">All releases</a>
          <button class="primary" onClick={close}>Got it</button>
        </div>
      </div>
    </div>
  );
}


// The account lgtm shows, as its avatar. A click lists the accounts gh is signed in to and, under them, glab's on each
// GitLab host: picking one switches to it (the page loads again as that account; a GitLab one lists its MRs). Settings
// → Accounts picks among GitHub's too.
const avatarOf = (login: string) => faceOf(login, 64);
// The site's mark, small, on the avatar's corner when you're signed in to both GitHub and GitLab: which one is on show.
// GitHub's is Octicons' mark-github (MIT); GitLab's a plain tanuki.
const HOST_MARK = {
  GitHub: 'M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z',
  GitLab: 'M8 15.2 10.9 6.3H5.1L8 15.2Zm0 0L5.1 6.3H1L8 15.2ZM1 6.3l-.9 2.8c-.1.3 0 .5.2.7L8 15.2 1 6.3Zm0 0h4.1L3.3.8c-.1-.3-.5-.3-.6 0L1 6.3Zm7 8.9 2.9-8.9H15L8 15.2Zm7-8.9.9 2.8c.1.3 0 .5-.2.7L8 15.2l7-8.9Zm0 0h-4.1L12.7.8c.1-.3.5-.3.6 0L15 6.3Z',
};
// The account of last time on this site, to show at once while GitHub (or GitLab) confirms it.
const savedMe = (host: string) => {
  const l = host ? lastLogin().replace(/@[^@]*$/, '') : lastLogin();
  return l ? { login: l, avatar: host ? faceOf(l, 64) : avatarOf(l), site: host || 'GitHub' } : null;
};
function AccountMenu() {
  const [me, setMe] = useState<{ login: string; avatar: string; site: string } | null>(() => savedMe(viewAs()));
  const [accounts, setAccounts] = useState<GhAccount[] | null>(null);
  const [labs, setLabs] = useState<GlabAccount[] | null>(null);
  const [labFaces, setLabFaces] = useState<Record<string, string>>({});
  const [open, setOpen] = useState(false);
  const host = viewAs();
  const [both, setBoth] = useState(false); // signed in to GitHub and to a GitLab
  useEffect(() => void Promise.all([glabAccounts(), getGitHubViewer().then(() => true, () => false)]).then(([l, gh]) => setBoth(l.length > 0 && gh)), []);
  useEffect(() => {
    setMe(savedMe(host));
    const shown = host ? labMe(host).then((u) => ({ ...u, site: host })) : getGitHubViewer().then((login) => ({ login, avatar: avatarOf(login), site: 'GitHub' }));
    void shown.then(setMe, () => setMe(host ? { login: '?', avatar: '', site: host } : { login: '', avatar: '', site: '' }));
  }, [host]);
  useEffect(() => {
    if (!open) return;
    getGhAccounts().then(setAccounts, () => setAccounts([]));
    glabAccounts(true).then((l) => {
      setLabs(l);
      for (const a of l) void labMe(a.host).then((u) => setLabFaces((f) => ({ ...f, [a.host]: u.avatar })), () => {});
    });
    const away = (e: Event) => !(e.target as Element).closest?.('.account') && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    addEventListener('pointerdown', away);
    addEventListener('keydown', esc);
    return () => (removeEventListener('pointerdown', away), removeEventListener('keydown', esc));
  }, [open]);
  if (me && !me.login) return null; // not signed in to GitHub
  // Its place kept while it loads, so nothing beside it moves under the pointer.
  if (!me) return <span class="account"><button class="account-btn" disabled aria-label="Account"><Octicon name="person" /></button></span>;
  // Everything loaded so far was as the other account: the page loads again.
  const switchTo = (view: string, gh?: GhAccount) => {
    if (view === host && (view || !gh || gh.login === me.login)) return setOpen(false);
    if (view) localStorage.setItem('viewAs', view);
    else localStorage.removeItem('viewAs');
    if (gh) gh.active ? localStorage.removeItem('ghAccount') : localStorage.setItem('ghAccount', gh.login); // gh's active one: follow gh
    location.hash = '';
    location.reload();
  };
  return (
    <span class="account">
      <button class="account-btn" title={`${me.site === 'GitHub' ? 'GitHub' : `GitLab (${me.site})`}: @${me.login}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {me.avatar ? <img src={me.avatar} alt={`@${me.login}`} /> : <Octicon name="person" />}
        {both && (
          <span class={`acct-host ${host ? 'gitlab' : 'github'}`} aria-hidden="true">
            <svg viewBox="0 0 16 16"><path d={HOST_MARK[host ? 'GitLab' : 'GitHub']} /></svg>
          </span>
        )}
      </button>
      {open && (
        <div class="account-menu" role="menu">
          <div class="account-head">GitHub accounts in gh</div>
          {accounts == null ? (
            <Lines n={2} />
          ) : (
            accounts.map((a) => {
              const on = !host && a.login === me.login;
              return (
                <button role="menuitemradio" aria-checked={on} class={on ? 'on' : ''} onClick={() => switchTo('', a)}>
                  <img src={avatarOf(a.login)} alt="" />
                  <span>{a.login}</span>
                  {a.active && <small>gh's active</small>}
                  {on && <span class="account-check"><Octicon name="check" /></span>}
                </button>
              );
            })
          )}
          <div class="account-head">GitLab accounts in glab</div>
          {labs == null ? (
            <Lines n={1} />
          ) : (
            labs.map((a) => {
              const on = host === a.host;
              return (
                <button role="menuitemradio" aria-checked={on} class={on ? 'on' : ''} onClick={() => switchTo(a.host)}>
                  {labFaces[a.host] ? <img src={labFaces[a.host]} alt="" /> : <Octicon name="person" />}
                  <span>{a.login}</span>
                  <small>{a.host}</small>
                  {on && <span class="account-check"><Octicon name="check" /></span>}
                </button>
              );
            })
          )}
          <p class="note">
            Add one with <code>gh auth login</code> or <code>glab auth login</code>, then open this again.
          </p>
        </div>
      )}
    </span>
  );
}

// The top bar's Display menu: the theme (auto, light, dark; index.html applies it before first paint), on a PR how it's
// shown (side by side, a reading width, whitespace changes: each its key, pressed for you; the index has its own
// button), and the keyboard shortcuts.
function DisplayMenu({ shortcuts }: { shortcuts: () => void }) {
  const [theme, setTheme] = useTheme();
  const [open, setOpen] = useState(false);
  useDismiss(open, () => setOpen(false), '.display-menu');
  const [view, setView] = useState<{ index: boolean; ws: boolean } | null>(null);
  useEffect(() => {
    const on = (e: Event) => setView((e as CustomEvent<{ index: boolean; ws: boolean } | null>).detail);
    addEventListener('lgtm:view-state', on);
    return () => removeEventListener('lgtm:view-state', on);
  }, []);
  const [split] = useStoredFlag('splitDiff', false);
  const [centered] = useStoredFlag('centerDiff', true);
  const bindings = readBindings(localStorage.getItem('shortcuts') ?? '{}');
  const press = (a: Action) => dispatchEvent(new CustomEvent('lgtm:act', { detail: a })); // the page runs it by name (review.tsx)
  const i = Math.max(0, THEMES.findIndex(([t]) => t === theme));
  return (
    <span class="agents-menu display-menu">
      <button class="theme-btn" title={`Display: the theme (${THEMES[i][1]}), how a ${T.PR} is shown, keyboard shortcuts`} aria-label="Display" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Octicon name="paintbrush" />
      </button>
      {open && (
        <div class="account-menu" role="menu" onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}>
          <p class="menu-h">Theme</p>
          {THEMES.map(([t, name, icon]) => (
            <button role="menuitemradio" aria-checked={theme === t} class={theme === t ? 'on' : ''} onClick={() => setTheme(t)}>
              <Octicon name={icon} /> {name}
            </button>
          ))}
          {view && (
            <>
              <p class="menu-h">This {T.PR}</p>
              {([
                ['columns', 'Side by side', split, 'split'],
                ['screen-normal', 'At a reading width', centered, 'width'],
                ['eye', 'Whitespace changes', view.ws, 'whitespace'],
              ] as const).map(([icon, label, on, a]) => (
                <button role="menuitemcheckbox" aria-checked={on} onClick={() => press(a)}>
                  <Octicon name={on ? 'check' : icon} /> {label} {bindings[a] && <small>{keyLabel(bindings[a])}</small>}
                </button>
              ))}
            </>
          )}
          <p class="menu-h">Keys</p>
          <button role="menuitem" onClick={() => (setOpen(false), shortcuts())}>
            <Octicon name="command-palette" /> Keyboard shortcuts {bindings.help && <small>{keyLabel(bindings.help)}</small>}
          </button>
        </div>
      )}
    </span>
  );
}

// Settings → PR list, "Most urgent first": in each group, the highest priority among its Jira tickets (their priority
// field), its linked issues' labels and its own (labelRank; none counts as medium); then people's before bots'; then the
// longest-waiting. Off: as GitHub lists them, latest activity first.
const urgency = (i: QueueItem) => {
  const r = [...jiraKeys(i.title, i.head).map((k) => priorityRank(jiraPriority(k) ?? '')), ...(i.prioLabels ?? []).map(labelRank)].filter((x): x is number => x != null);
  return r.length ? Math.min(...r) : 2;
};
const isBotPR = (i: QueueItem, bots: Set<string>) => !!i.bot || bots.has(i.author);
export const byUrgency = (items: QueueItem[]) => {
  const bots = readBots(), u = new Map(items.map((i) => [i.id, urgency(i)]));
  return [...items].sort((a, b) => u.get(a.id)! - u.get(b.id)! || +isBotPR(a, bots) - +isBotPR(b, bots) || a.waitingSince.localeCompare(b.waitingSince));
};

// A PR assigned to me that someone else opened is mine (Your PRs). A bot's is mine to review and merge: it waits for my
// review, the bot's fixes bring it back for another, and once I've approved it, for my merge. A person's I've taken
// over: others review it and I merge it, unless Settings → PR list says I review those too.
const reviewsAssigned = () => {
  try {
    return localStorage.getItem(own('reviewAssignedPeople')) === '1';
  } catch {
    return false;
  }
};
const ownsReview = (i: QueueItem) => i.assigned && !i.authored && (isBotPR(i, readBots()) || reviewsAssigned());
// Its review round is mine now: not reviewed yet, or commits written since my last review.
const reviewDue = (i: QueueItem) => !i.myState || (i.newSinceMyReview ?? 0) > 0;
// What's mine to fix (stuck): on one I review, not the changes I asked for (the author's to make).
const toFix = (i: QueueItem) => (ownsReview(i) ? stuck(i).filter((r) => r !== 'changes requested') : stuck(i));
const mergeable = (i: QueueItem) => i.ci === 'SUCCESS' && ['CLEAN', 'HAS_HOOKS'].includes(i.mergeState) && !i.autoMerge && !i.queue;

type Group = 'agents' | 'needs' | 'mentioned' | 'changes' | 'commented' | 'approved';
const GROUPS: [Group, string][] = [
  ['agents', 'Agents reviewing'], // Settings → Reviewing: Claude Code reviews it first (agentreview.ts)
  ['needs', 'Needs your review'],
  ['mentioned', 'Mentioned you'],
  ['changes', 'You requested changes'],
  ['commented', 'You commented'],
  ['approved', 'You approved'],
];
// A PR I commented on or requested changes on comes back to "Needs your review" once every thread I'm in is resolved.
const backToMe = (i: QueueItem) => !i.requested && !!i.myState && i.myState !== 'APPROVED' && !!i.thread?.allMineResolved;
// Back on my plate after I reviewed it: re-requested, or my threads all resolved. Shown as one pill, and the PR-wide
// verdict is hidden then, since it's usually my own earlier one.
const reReview = (i: QueueItem) => (i.requested && (!!i.myState || i.reviewedBefore)) || backToMe(i);
// Waiting for my review: the list's "Needs your review" (the badge counts these).
const needsMyReview = (i: QueueItem) => ((i.reviewing && groupOf(i) === 'needs') || (ownsReview(i) && reviewDue(i))) && !i.isDraft;
// What every count of "waiting for you" reads, so the list, the start page, Review Mode, the Dock badge, the window title
// and the menu bar agree: the PRs in "Needs your review" (drafts too while the list shows them), and the threads and
// mentions waiting on your reply (the inbox).
const toReview = (items: QueueItem[], showDrafts: boolean) => items.filter((i) => ((i.reviewing && groupOf(i) === 'needs') || (ownsReview(i) && reviewDue(i))) && (!i.isDraft || showDrafts) && !isDismissed(i)); // those assigned to me for review too (in Your PRs)
// PRs dismissed from the list (its ×), by "owner/repo#n": as they stood then (updatedAt). Anything new on one (a push, a
// comment, a review, asked again) brings it back; until then it's out of the list, the counts and Review mode.
const readDismissed = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(own('dismissedPRs')) ?? '{}');
  } catch {
    return {};
  }
};
// A PR in the list only for a mention stays dismissed until I'm mentioned again, not on any reply (GitHub's mention
// events); others, until any new activity.
const mentionOnly = (i: QueueItem) => !i.reviewing && !i.authored && !i.mine && !!i.mentioned && !!i.mentionAt;
const dismissKey = (i: QueueItem) => (mentionOnly(i) ? `mention ${i.mentionAt}` : i.updatedAt);
const isDismissed = (i: QueueItem) => readDismissed()[`${i.repo}#${i.number}`] === dismissKey(i);
function setDismissed(i: QueueItem, on: boolean) {
  const d = readDismissed();
  if (on) d[`${i.repo}#${i.number}`] = dismissKey(i);
  else delete d[`${i.repo}#${i.number}`];
  try {
    localStorage.setItem(own('dismissedPRs'), JSON.stringify(Object.fromEntries(Object.entries(d).slice(-300))));
  } catch {}
  dispatchEvent(new Event('lgtm:storage')); // the list draws again
}
const repliesWaiting = (items: QueueItem[]) => items.reduce((n, i) => n + (i.thread?.awaiting ?? 0) + +!!i.mentionWaiting, 0);
const groupOf = (i: QueueItem): Group =>
  !i.reviewing && i.mentioned ? 'mentioned'
  : i.requested || backToMe(i) ? (agentBusy(i) ? 'agents' : 'needs')
  : i.myState === 'APPROVED' ? 'approved' : i.myState === 'CHANGES_REQUESTED' ? 'changes' : 'commented';

// PRs that only @-mention me show until I open them after my latest mention (opening one records when).
const openedKey = (repo: string, n: number) => own(`opened:${repo}#${n}`);
export const noteOpened = (repo: string, n: number) => {
  try {
    localStorage.setItem(openedKey(repo, n), String(Date.now()));
  } catch {}
};
const mentionNew = (i: QueueItem) => !i.reviewing && !i.authored && !!i.mentioned && Number(localStorage.getItem(openedKey(i.repo, i.number)) ?? 0) < Date.parse(i.mentionAt ?? i.updatedAt); // a new mention, not any reply (GitLab: any activity)
const inReviewing = (i: QueueItem) => i.reviewing || mentionNew(i);

// A group of the PR list: its open or folded kept (Fold), except a person's in the Team tab (they start folded).
const ListGroup = ({ k, initial, class: cls, children }: { k: string; initial: boolean; class: string; children: preact.ComponentChildren }) =>
  k ? <Fold k={`list:${k}`} initial={initial} class={cls}>{children}</Fold> : <details open={initial} class={cls}>{children}</details>;

// A sidebar section: its groups in priority order, which group a PR falls in, and (if not the group's) its colour.
// people: groups are people (the Team tab), shown with their picture and starting folded.
// asked: (Team tab) how many PRs ask a member for a review; listed in its own tab under their name.
type Stuck = 'approved' | 'changes'; // Browse's filters: approved and not merged, or changes requested and no commits since
type Kind = { name: string; groups: [string, string][]; groupOf: (i: QueueItem) => string; colorOf?: (i: QueueItem) => string; order?: (a: QueueItem, b: QueueItem) => number; hideEmpty?: boolean; stuckAge?: Stuck; note?: (g: string) => string; people?: boolean; asked?: (g: string) => number };
const REVIEWING: Kind = { name: 'Reviewing', groups: GROUPS, groupOf };
// My own PRs (and ones assigned to me), by where they stand.
const MINE: Kind = {
  name: `Your ${T.PRs}`,
  groups: [
    ['m-review', 'Needs your review'], // assigned to me for review and merge (ownsReview): my round
    ['m-ready', 'Ready to merge'],
    ['m-changes', 'To fix'], // held up by something of mine to fix (stuck): each row's pills say what
    ['m-waiting', 'Waiting'], // nothing for me to do: reviewers, checks, auto-merge or the merge queue at work (its pills say which)
    ['m-nobody', 'Need reviewer'],
    ['m-draft', 'Draft'],
  ],
  groupOf: (i) =>
    i.isDraft ? 'm-draft'
    // One I review: my round, the author's (Waiting), then once I've approved, as any of mine.
    : ownsReview(i) ? (reviewDue(i) ? 'm-review' : i.myState !== 'APPROVED' ? 'm-waiting' : toFix(i).length ? 'm-changes' : mergeable(i) ? 'm-ready' : 'm-waiting')
    : stuck(i).length ? 'm-changes' : readyToMerge(i) ? 'm-ready' : i.noReviewers && i.reviewDecision !== 'APPROVED' ? 'm-nobody' : 'm-waiting',
};
// Others' PRs coloured by their review's verdict (the team's and a repo's lists).
const byVerdict = (i: QueueItem) =>
  i.isDraft ? 'm-draft' : i.reviewDecision === 'CHANGES_REQUESTED' ? 'm-changes' : i.reviewDecision === 'APPROVED' ? 'm-approved' : 'm-waiting';
// A team's open PRs, one group per member, coloured by where each PR stands (as in "Your PRs").
// Each member's label also says how many reviews they're asked for, to help pick a reviewer who isn't swamped.
// Ordered by whose PR has waited longest for review (ready, not yet approved), by who's least busy, or by name.
type TeamSort = 'waiting' | 'free' | 'name' | 'stuck';
const teamKind = (members: string[], load: Record<string, number>, items: QueueItem[], sort: TeamSort): Kind => {
  const waiting: Record<string, string> = {};
  for (const i of items) if (!i.isDraft && i.reviewDecision !== 'APPROVED' && (!waiting[i.face] || i.waitingSince < waiting[i.face])) waiting[i.face] = i.waitingSince;
  // Most stuck: their PRs approved and not merged, or with changes requested and no commits since (Browse's filters).
  const stuck: Record<string, number> = {};
  for (const i of items)
    if (!i.isDraft && (i.reviewDecision === 'APPROVED' || (i.reviewDecision === 'CHANGES_REQUESTED' && !!i.changesAt && !(i.lastCommitAt > i.changesAt)))) stuck[i.face] = (stuck[i.face] ?? 0) + 1;
  const order = members.toSorted(
    sort === 'stuck' ? (a, b) => (stuck[b] ?? 0) - (stuck[a] ?? 0) || (waiting[a] ?? '~').localeCompare(waiting[b] ?? '~') || a.localeCompare(b)
    : sort === 'waiting' ? (a, b) => (waiting[a] ?? '~').localeCompare(waiting[b] ?? '~') || a.localeCompare(b)
    : sort === 'free' ? (a, b) => (load[a] ?? 0) - (load[b] ?? 0) || a.localeCompare(b)
    : (a, b) => a.localeCompare(b),
  );
  return {
    name: `${T.Team}`,
    groups: order.map((m) => [m, shownName(m)]),
    groupOf: (i) => i.face, // a bot's PR under its assignee, as its row shows it
    colorOf: byVerdict,
    note: (m) =>
      [load[m] && `${load[m]} review${load[m] > 1 ? 's' : ''} requested`, waiting[m] && `a ${T.PR} waiting ${since(waiting[m])}`].filter(Boolean).join(' · '),
    people: true,
    asked: (m) => load[m] ?? 0,
  };
};
// A repo in the Browse tab: its open PRs by where they stand, as in Your PRs.
const REPO: Kind = { ...MINE, name: 'Repository' };
// …or by who opened them, the busiest first.
const repoByAuthor = (items: QueueItem[]): Kind => ({
  name: 'Repository',
  groups: Array.from(Map.groupBy(items, (i) => i.author)).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])).map(([a]) => [a, shownName(a)]),
  groupOf: (i) => i.author,
  colorOf: byVerdict,
  people: true,
});
// A person in Browse: the PRs they opened, then the ones waiting on their review.
const personKind = (login: string): Kind => ({
  name: 'Person',
  groups: [['p-opened', 'Opened'], ['p-asked', 'Waiting on their review']],
  groupOf: (i) => (i.face === login ? 'p-opened' : 'p-asked'), // a bot's PR assigned to them is theirs, as its row shows
  colorOf: byVerdict,
});
const avatar = (login: string) => faceOf(login);
// How long since, as short as a row's line needs: 25 min, 2 h, 13 d.
const rowAge = (ms: number) => (ms < 3_600_000 ? `${Math.max(1, Math.floor(ms / 60_000))} min` : ms < 86_400_000 ? `${Math.floor(ms / 3_600_000)} h` : `${Math.floor(ms / 86_400_000)} d`);
type Tab = 'reviewing' | 'mine' | 'team';

// On my PRs: where merging stands (BLOCKED is already told by the group: waiting for review / changes requested).
// Where a PR stands in its repo's merge queue (GitHub's merge train), in words for the pill's tooltip.
const QUEUE_STATE: Record<NonNullable<QueueItem['queue']>['state'], string> = {
  QUEUED: 'In the merge queue, waiting its turn',
  AWAITING_CHECKS: 'In the merge queue: its checks are running',
  MERGEABLE: 'In the merge queue: checks passed, merging soon',
  UNMERGEABLE: "In the merge queue, but it can't merge (failed checks or conflicts); it will be removed",
  LOCKED: 'In the merge queue: being merged',
};

const MERGE_PILL: Partial<Record<QueueItem['mergeState'], [string, string, string]>> = {
  CLEAN: ['ready to merge', 'p-ok', 'merge'],
  HAS_HOOKS: ['ready to merge', 'p-ok', 'merge'],
  DIRTY: ['conflicts', 'p-bad', 'conflict'],
};

// A pill's one-line menu, in the top layer: under its pill, kept inside the window, never cut off by the list it's in.
function QuickMenu({ at, onClick, children }: { at: { current: HTMLElement | null }; onClick: (e: MouseEvent) => void; children: ComponentChildren }) {
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const m = ref.current;
    if (!m) return;
    m.showPopover();
    const place = () => {
      const r = at.current!.getBoundingClientRect();
      m.style.left = `${Math.max(8, Math.min(r.left, innerWidth - m.offsetWidth - 8))}px`;
      m.style.top = `${r.bottom + 3}px`;
    };
    place();
    addEventListener('scroll', place, { capture: true, passive: true });
    return () => removeEventListener('scroll', place, { capture: true });
  }, []);
  return <button ref={ref} class="quick-menu" popover="manual" onClick={onClick}>{children}</button>;
}

// A pill on your PR with its fix in a little menu (so a stray click on the list does nothing): idle, working, done, or
// failed (open the menu again to retry).
function QuickPill({ icon, tone, idle, action, busy, done, title, run }: { icon: string | preact.ComponentChildren; tone: string; idle: string; action: string; busy: string; done: string; title: string; run: () => Promise<unknown> }) {
  const [step, setStep] = useState<'idle' | 'busy' | 'done' | string>('idle');
  const [said, setSaid] = useState(''); // what the action reported, as the done pill's tooltip
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const failed = !['idle', 'busy', 'done'].includes(step);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => (e.type === 'keydown' ? (e as KeyboardEvent).key === 'Escape' : !box.current?.contains(e.target as Node)) && setOpen(false);
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', away);
    return () => (document.removeEventListener('pointerdown', away), document.removeEventListener('keydown', away));
  }, [open]);
  const stop = (e: Event) => (e.preventDefault(), e.stopPropagation());
  const go = (e: Event) => {
    stop(e);
    setOpen(false);
    setStep('busy');
    run().then(
      (r) => {
        setSaid(typeof r === 'string' ? r : '');
        setStep('done');
        // The list again, so the PR moves to where it now stands (GitHub's search takes a moment to catch up).
        setTimeout(() => dispatchEvent(new Event('lgtm:list-refresh')), 2000);
      },
      (err) => setStep(`failed: ${err.message}`),
    );
  };
  return (
    <span class="pill-drop" ref={box}>
      <button class={step === 'done' ? 'pill p-ok' : failed ? 'pill p-bad' : `pill ${tone}`} title={failed ? step : (step === 'done' && said) || title} aria-expanded={open} onClick={(e) => (stop(e), (step === 'idle' || failed) && setOpen(!open))}>
        {step === 'done' ? <Tg i={icon} t={done} /> : <Tg i={icon} t={step === 'busy' ? busy : step === 'idle' ? idle : "couldn't"} />}
        {step !== 'done' && step !== 'busy' && <span class="caret" aria-hidden="true" />}
      </button>
      {open && <QuickMenu at={box} onClick={go}>{failed ? `${action} again` : action}</QuickMenu>}
    </span>
  );
}
// "behind base": GitHub's Update branch (a merge commit). "CI failing": every failed GitHub Actions job runs again.
const UpdateBase = ({ i }: { i: QueueItem }) => (
  <QuickPill icon="behind" tone="p-warn" idle="behind base" action="Update branch" busy="updating…" done="branch updated" title="Behind its base branch: Update branch merges the base in"
    run={() => updateBranch({ id: i.id }).catch((e: Error) => (offerConflictFix({ repo: i.repo, number: i.number, title: i.title, base: i.base, head: i.head }, e.message), Promise.reject(e)))} />
);
// My PR's QA request (Ask QA): signed off, an issue raised, or how many replies are new since I last looked.
function QaPill({ i }: { i: QueueItem }) {
  const fresh = i.qa!.replies.filter((ts) => ts > qaSeen(`${i.repo}#${i.number}`)).length;
  if (i.qa!.status === 'signed') return <span class="pill p-ok" title="A reply to your QA request signs it off"><Tg i="qa" t="QA signed off" /></span>;
  if (i.qa!.status === 'issue') return <span class="pill p-warn" title="A reply to your QA request mentions a bug, an error or a crash"><Tg i="qa" t="QA: issue raised" /></span>;
  return fresh ? <span class="pill p-reply" title="New replies to your QA request on Slack"><Tg i="qa" n={fresh} t={fresh === 1 ? 'QA reply' : 'QA replies'} /></span> : <span class="pill" title="Your QA request on Slack, no new replies"><Tg i="qa" t="QA asked" /></span>;
}

// Auto-merge with the repo's usual method and GitHub's default message, as the merge box would.
async function autoMerge(i: QueueItem) {
  const [s, checks] = await Promise.all([getMergeState(i.repo, i.number), getChecks(i.repo, i.number).catch(() => null)]);
  // Required checks a path or branch filter skipped: auto-merge would wait for ever (the pill says so, in red).
  const never = isLab(i.repo) ? [] : neverRan(await requiredChecks(i.repo, s.baseRefName).catch(() => []), checks);
  if (never.length) throw new Error(`Required checks never ran (${never.join(', ')}): auto-merge would wait for ever`);
  const m = s.methods[0];
  await mergePR(s, m, s.message[m].title, s.message[m].body, true);
}
// My held-up PR (To fix) back to the session that wrote it: what's in the way, with the details it needs (the failing
// checks' log ends, what the reviewers asked for), left for it as "Send it your review" does, and the session opened.
// Your PRs → Ready to merge, all of them: one confirmation naming each, then merged one after another, each the repo's
// usual way and through GitHub's own rules (a PR that can't go now is skipped and named, the rest still go).
function MergeAll({ items }: { items: QueueItem[] }) {
  const [busy, setBusy] = useState('');
  const go = async (e: Event) => {
    e.preventDefault(), e.stopPropagation(); // not the group's fold
    if (busy || !(await ask(`Merge these ${items.length} ${T.PRs}, each the repo's usual way? ${items.map((i) => `${repoLabel(i.repo)}${numRef(i.repo, i.number)}`).join(', ')}`, `Merge ${items.length}`))) return;
    const failed: string[] = [];
    for (const [k, i] of items.entries()) {
      setBusy(`${k + 1} of ${items.length}`);
      try {
        const s = await getMergeState(i.repo, i.number);
        if (!canMerge(s)) throw new Error("it can't merge now");
        const m = s.methods[0];
        await mergePR(s, m, s.message[m].title, s.message[m].body, false);
      } catch (err) {
        failed.push(`${numRef(i.repo, i.number)} (${(err as Error).message})`);
      }
    }
    setBusy('');
    dispatchEvent(new CustomEvent('lgtm:toast', { detail: { text: failed.length ? `Merged ${items.length - failed.length} of ${items.length}. Not merged: ${failed.join('; ')}` : `Merged all ${items.length}.`, ms: failed.length ? 8000 : 3000 } }));
    dispatchEvent(new Event('lgtm:list-refresh'));
  };
  return (
    <button class="g-act" disabled={!!busy} onClick={go} title={`Merge all ${items.length}, after one confirmation`}>
      {busy ? `Merging ${busy}…` : 'Merge all'}
    </button>
  );
}

// What's in the way, for its session, or (none linked) a new one of the agent you ask most (Claude Code's in the repo's
// folder, then linked to the PR, so the next ask goes there too).
async function askToFix(i: QueueItem): Promise<string> {
  const l = linkedSession(i.repo, i.number);
  const out: string[] = [];
  if (i.mergeState === 'DIRTY') out.push(`conflicts with ${i.base}: bring ${i.base} in and resolve them`);
  if (i.mergeState === 'BEHIND') out.push(`behind ${i.base}, which the branch rules don't allow: bring ${i.base} in`);
  if (i.neverRan?.length) out.push(`required checks that never ran on this commit (a path or branch filter skipped them): ${i.neverRan.join(', ')}`);
  if (i.queue?.state === 'UNMERGEABLE') out.push('the merge queue refused it (failed checks or conflicts there)');
  if (i.ci === 'FAILURE' || i.ci === 'ERROR') {
    const all = (await getChecks(i.repo, i.number).catch(() => [])).filter((c) => c.state === 'failure');
    const failing = all.filter((c) => c.required !== false); // optional ones don't hold it back
    for (const [k, c] of failing.entries()) {
      const log = k < 3 && c.jobId ? await jobLog(i.repo, c.jobId).catch(() => '') : '';
      out.push(`the check "${c.name}" fails${c.url ? ` (${c.url})` : ''}${log ? `. The end of its log:\n\n\`\`\`\n${log.slice(-3000)}\n\`\`\`` : ''}`);
    }
    if (!all.length) out.push('failing checks');
  }
  if (i.reviewDecision === 'CHANGES_REQUESTED') {
    const [conv, threads] = await Promise.all([getConversation(i.repo, i.number).catch(() => []), getThreads(i.repo, i.number).catch(() => [])]);
    const latest = new Map<string, string>();
    for (const c of conv) if (c.state && c.state !== 'COMMENTED') latest.set(c.author, c.state === 'CHANGES_REQUESTED' ? (c.body ?? '').trim() : '\0');
    const asked = [...latest].filter(([, b]) => b !== '\0');
    const open = threads.filter((t) => !t.isResolved && !t.isOutdated && t.comments.nodes[0]?.author?.login !== i.author);
    out.push(
      [
        `changes requested by ${asked.map(([who]) => '@' + who).join(', ') || 'a reviewer'}`,
        ...asked.filter(([, b]) => b).map(([who, b]) => `  @${who}: ${b.replace(/\s+/g, ' ').slice(0, 800)}`),
        ...open.slice(0, 20).map((t) => `  \`${t.path}${t.line ? `:${t.line}` : ''}\`: ${(t.comments.nodes[0]?.bodyText ?? '').replace(/\s+/g, ' ').slice(0, 400)}`),
      ].join('\n'),
    );
  }
  const prompt = unblockPrompt({ html_url: prWebUrl(i.repo, i.number), title: i.title, number: i.number }, out);
  if (l) return backToSession(l.id, prompt, l.agent);
  const a = askAgent();
  if (!a) throw new Error('No coding agent is on (Settings → Coding agents)');
  return startSession(a, prompt, i.repo, { n: i.number, url: prWebUrl(i.repo, i.number) });
}
// Whoever requested changes, asked to review again on GitHub, then sent the "again" message on Slack (as the PR
// view's re-request does; none if that message is emptied or Slack isn't set up).
async function askAgain(i: QueueItem): Promise<string> {
  await Promise.all(i.changesBy.map((l) => requestReview(i.repo, i.number, l)));
  void ticketsToReview(jiraKeys(i.title, i.head));
  const text = fillSlack(slackTemplate('again'), prValues({ repo: i.repo, number: i.number, title: i.title, url: prWebUrl(i.repo, i.number), author: i.author }));
  if (!text || !(await slackStatus(`${i.repo}#${i.number}`).catch(() => null))?.configured) return `Asked again on ${site(i.repo)}`;
  try {
    const where = await againInThread(`${i.repo}#${i.number}`, i.changesBy, text);
    if (where) return `Asked again on ${site(i.repo)} and in ${where} on Slack`;
    const missed = (await notifySlack(await slackRecipients(i.repo, i.changesBy), text, `${i.repo}#${i.number}`)).filter((r) => !r.ok);
    return missed.length ? `Asked again on ${site(i.repo)}; Slack didn't reach ${missed.map((r) => '@' + r.login).join(', ')}` : `Asked again on ${site(i.repo)} and Slack`;
  } catch (e: any) {
    return `Asked again on ${site(i.repo)}; Slack failed (${e.message})`;
  }
}
async function rerunFailed(i: QueueItem) {
  const runs = [...new Set((await getChecks(i.repo, i.number)).filter((c) => c.state === 'failure' && c.jobId).map(runOf).filter(Boolean))] as string[];
  if (!runs.length) throw new Error("not GitHub Actions: rerun them where they run");
  await Promise.all(runs.map((r) => rerunFailedJobs(i.repo, r)));
}

const DAY = 24 * 3600 * 1000;
// A PR linked to a Claude Code session with commits since it was last opened here (or linked).
const clauded = (i: QueueItem) => {
  const l = linkedSession(i.repo, i.number);
  return !!l && !!i.lastCommitAt && Date.parse(i.lastCommitAt) > (l.seen ?? l.at);
};
const idleDays = (i: QueueItem) => (Date.now() - Date.parse(i.updatedAt)) / DAY;
// On my PRs waiting for review: how long, and (after a day) a Slack nudge to the requested reviewers. Two clicks:
// the first says who gets it, the second sends.
// How long a ready PR has waited for review (asked for, opened or marked ready), amber after 2 days and red after 2
// weeks; on my own, a nudge to its reviewers.
function Waiting({ i, nudge, presence }: { i: QueueItem; nudge: boolean; presence: Record<string, { text: string; emoji: string; until: number }> }) {
  const [step, setStep] = useState<'idle' | 'confirm' | 'sending' | string>('idle');
  const days = Math.floor((Date.now() - Date.parse(i.waitingSince)) / DAY);
  if (!(days >= 1) || i.isDraft || i.reviewDecision === 'APPROVED') return null;
  const bots = readBots();
  // Reviewers away (Slack: sick, vacation, leave) aren't nudged.
  const away = i.pendingReviewers.filter((r) => isAway(presence[personKey(i.repo, r)]));
  const to = i.pendingReviewers.filter((r) => !bots.has(r) && !away.includes(r));
  const stop = (e: Event) => (e.preventDefault(), e.stopPropagation());
  const send = async () => {
    setStep('sending');
    try {
      const url = prWebUrl(i.repo, i.number);
      const text = fillSlack(slackTemplate('nudge'), { ...prValues({ repo: i.repo, number: i.number, title: i.title, url, author: i.author }), days: `${days} day${days > 1 ? 's' : ''}` });
      const results = await notifySlack(await slackRecipients(i.repo, to), text, `${i.repo}#${i.number}`);
      const failed = results.filter((r) => !r.ok);
      setStep(failed.length ? `Couldn't nudge ${failed.map((r) => '@' + r.login).join(', ')}` : `Nudged ${results.map((r) => '@' + r.login).join(', ')}`);
    } catch (e: any) {
      setStep(`Slack failed: ${e.message}`);
    }
  };
  return (
    <>
      <span class={days >= 14 ? 'pill p-bad' : days >= 2 ? 'pill p-warn' : 'pill'} title={`Waiting for review since ${new Date(i.waitingSince).toLocaleString()}`}>
        <Tg i="aging" t={`waiting ${since(i.waitingSince)}`} />
      </span>
      {nudge && to.length > 0 &&
        (step === 'idle' ? (
          <button class="pill pill-btn" title="Remind the requested reviewers on Slack" onClick={(e) => (stop(e), setStep('confirm'))}>
            <Tg i="🔔" t="nudge" />
          </button>
        ) : step === 'confirm' ? (
          <button class="pill pill-btn p-strong" onClick={(e) => (stop(e), void send())}>
            Send to {to.map((r) => '@' + r).join(', ')}?{away.length > 0 && ` (not ${away.map((r) => '@' + r).join(', ')}: away)`}
          </button>
        ) : (
          <span class="pill" onClick={stop}>{step === 'sending' ? 'Sending…' : step}</span>
        ))}
    </>
  );
}

const answered: Answered = new Map(); // reviews sent from here, until the list catches up
const loadingAhead = new Set<string>(); // review mode's next PR, being loaded ahead

// While the list loads: its shape, shimmering (style.css .sk), the tabs too unless `rows` is a list's part.
const SK_TITLES = [86, 64, 92, 72, 58, 80];
function ListSkeleton({ rows = 5, tabs = false }: { rows?: number; tabs?: boolean }) {
  return (
    <div class="list-skel" aria-busy="true" aria-label={`Loading the ${T.PRs}`}>
      {tabs && (
        <div class="list-skel-tabs">
          {[0, 1, 2].map(() => <span class="sk" />)}
        </div>
      )}
      {tabs && <span class="sk list-skel-group" />}
      {Array.from({ length: rows }, (_, k) => (
        <div class="list-skel-item">
          <span class="sk" style={{ width: `${SK_TITLES[k % SK_TITLES.length]}%` }} />
          {k % 2 === 0 && <span class="sk" style={{ width: `${SK_TITLES[(k + 3) % SK_TITLES.length] - 30}%` }} />}
          <span class="sk list-skel-meta" />
          <div class="skel-pills">
            <span class="sk sk-pill" style={{ width: '56px' }} />
            <span class="sk sk-pill" style={{ width: `${40 + ((k * 17) % 30)}px` }} />
          </div>
        </div>
      ))}
    </div>
  );
}

const closedAsked = new Map<string, number>(); // the bell's PRs asked about, when ("owner/repo#n")
let revertsAsked = 0; // when reverts of my PRs were last asked about (github.ts revertsOfMine)

// A coding agent's review of a PR waiting for mine (Settings → Reviewing, agentreview.ts), with its mark: under way,
// what it found and where it put it, or why it couldn't (a click tries again).
// What it read of the repo, in its checkout (agentreview.ts AgentRun.read): the rules it went by. None: it was given them.
const readOf = (r: AgentRun) => (r.instead ? `\n\nBefore it, in your list: ${r.instead}` : '') + (r.tokens ? `\n\nIt used ${usedText(r)}` : '') + (!r.read ? '' : r.read.length ? `\n\nRead in the repo: ${r.read.join(', ')}` : "\n\nIt didn't open any of the repo's files.");
function AgentPill({ i }: { i: QueueItem }) {
  const r = agentRunOf(i);
  if (!r) return null;
  const mark = agentIdOf(r.by) ?? '🤖';
  if (r.state === 'queued' || r.state === 'running')
    return <span class="pill p-agent" title={r.state === 'queued' ? 'Waiting for its turn: two at a time' : `${r.by ?? 'The agent'} is reviewing it; you'll find its findings on it`}><Tg i={mark} t={r.state === 'queued' ? 'queued' : r.found ? `reviewing… ${r.found} found` : 'reviewing…'} /></span>;
  if (r.state === 'limited')
    return <span class="pill p-warn" title={`Every agent in your list has used its tokens for today: this one waits for tomorrow (Settings → Reviewing), or ask for it from the ${T.PR}'s Agents menu`}><Tg i={mark} t="limit reached" /></span>;
  if (r.state === 'failed')
    return (
      <span class="pill p-warn" role="button" title={`${r.by ?? 'The agent'} couldn't review it: ${r.error}.${r.instead ? ` Before it, in your list: ${r.instead}.` : ''} Click to try again.`} onClick={(e) => (e.preventDefault(), e.stopPropagation(), retryAgent(i))}>
        <Tg i={mark} t="couldn't review" />
      </span>
    );
  if (r.rebased) return <span class="pill p-ok" title={`Only rebased since ${r.by ?? 'the agent'}'s last review: nothing new for it to read (not counted against the daily limit)`}><Tg i={mark} t="only rebased" /></span>;
  const where = r.posted === 'pending' ? 'in your pending review (Finish review sends them)' : 'as comments';
  const title = (r.findings ? `${r.by ?? 'The agent'}'s adversarial review: ${r.findings} finding${r.findings > 1 ? 's' : ''}, ${where}` : `${r.by ?? 'The agent'} found nothing to point out`) + readOf(r);
  const face = r.findings ? <Tg i={mark} n={r.findings} t={`finding${r.findings > 1 ? 's' : ''}`} /> : <Tg i={mark} t="nothing found" />;
  if (!r.session) return <span class={r.findings ? 'pill p-agent' : 'pill p-ok'} title={title}>{face}</span>;
  return <SessionPill cls={r.findings ? 'pill p-agent' : 'pill p-ok'} title={`${title}\n\nClick: open its session`} face={face} open={() => openAgentSession(r.session!, claudeFolder(i.repo))} />;
}
// A review whose session was kept: its pill opens a little menu with "Open the session" (a stray click does nothing).
function SessionPill({ cls, title, face, open }: { cls: string; title: string; face: ComponentChildren; open: () => Promise<void> }) {
  const [menu, setMenu] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!menu) return;
    const away = (e: Event) => (e.type === 'keydown' ? (e as KeyboardEvent).key === 'Escape' : !box.current?.contains(e.target as Node)) && setMenu(false);
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', away);
    return () => (document.removeEventListener('pointerdown', away), document.removeEventListener('keydown', away));
  }, [menu]);
  const stop = (e: Event) => (e.preventDefault(), e.stopPropagation());
  return (
    <span class="pill-drop" ref={box}>
      <button class={cls} title={title} aria-expanded={menu} onClick={(e) => (stop(e), setMenu(!menu))}>
        {face}
        <span class="caret" aria-hidden="true" />
      </button>
      {menu && (
        <QuickMenu at={box} onClick={(e) => (stop(e), setMenu(false), open().catch((err: Error) => dispatchEvent(new CustomEvent('lgtm:toast', { detail: { text: `Couldn't open the session: ${err.message}` } }))))}>
          Open the session
        </QuickMenu>
      )}
    </span>
  );
}

function PRList({ hidden, over, onReview, current, version, answeredTick, onItems }: { hidden: boolean; over?: boolean; onReview: () => void; current: { repo: string; n: number } | null; version: number; answeredTick: number; onItems: (items: QueueItem[]) => void }) {
  // Claude Code's reviews (agentreview.ts) move PRs between "Agents reviewing" and "Needs your review".
  const [, agentTick] = useState(0);
  useEffect(() => {
    const t = () => agentTick((x) => x + 1);
    addEventListener('lgtm:agents', t);
    return () => removeEventListener('lgtm:agents', t);
  }, []);
  // The last list (per account) shows at once on launch, "updating…" until GitHub's answer replaces it.
  const [loaded, setItems] = useState<QueueItem[] | null>(() => {
    try {
      return JSON.parse(localStorage.getItem(own('queueCache')) ?? 'null');
    } catch {
      return null;
    }
  });
  // Settings → PR list, "Most urgent first" (byUrgency): the Jira tickets' priorities, asked for in one go, then drawn again.
  const [urgentFirst] = useStoredFlag('sortByPriority', true);
  const { on: agentsOn } = useAgents(); // the coding agents found and on, for To fix's "ask an agent" (drawn again once found)
  useStoredFlag('reviewAssignedPeople', false); // ownsReview reads it: drawn again when it changes
  const [, prioTick] = useState(0);
  const ticketKeys = urgentFirst ? [...new Set((loaded ?? []).flatMap((i) => jiraKeys(i.title, i.head)))].sort().join(',') : '';
  useEffect(() => void (ticketKeys && loadJiraPriorities(ticketKeys.split(',')).then((news) => news && prioTick((x) => x + 1))), [ticketKeys]);
  const loadedRef = useRef(loaded); // what's on screen, for the load (an effect) to compare with
  loadedRef.current = loaded;
  const [fresh, setFresh] = useState(false);
  // Settings → "Mute replies and mentions on PRs you've approved": their threads wait on no one here (no pill, count,
  // bell entry or inbox thread), until my latest verdict is something else.
  const [muteApproved] = useStoredFlag('muteApproved', true);
  const [badgeInbox] = useStoredFlag('badgeInbox', false); // Settings → App: the inbox counts on the Dock badge too
  const [agents] = useStoredFlag('agentsAsBots', true); // 🤖 comments as a bot's: thread counts asked again
  const rules = `${muteApproved}${agents}`;
  const rulesWas = useRef(rules); // as the last notifications saw them
  const agentsWas = useRef(agents);
  useEffect(() => {
    if (agentsWas.current === agents) return;
    agentsWas.current = agents;
    forgetAllThreadStatus();
    dispatchEvent(new Event('lgtm:list-refresh'));
  }, [agents]);
  const items = useMemo(
    () => loaded && withAnswered(loaded, answered).map((i) => (muteApproved && i.myState === 'APPROVED' && (i.thread?.awaiting || i.mentionWaiting) ? { ...i, thread: i.thread && { ...i.thread, awaiting: 0 }, mentionWaiting: false } : i)),
    [loaded, answeredTick, muteApproved],
  );
  const [err, setErr] = useState('');
  const [showDrafts, toggleDrafts] = useStoredFlag('showDrafts', false);
  const showDraftsRef = useRef(showDrafts); // the refresh timer closes over the first render
  showDraftsRef.current = showDrafts;
  const [paceRaw] = useStoredValue('reviewPace', '150'); // Settings → Time to review: estimates ÷ your pace
  const pace = (Number(paceRaw) || 100) / 100;
  const [tabValue, setTab] = useStoredValue('prTab', 'reviewing'); // which tab, remembered
  // Shift+B: the Browse tab, its switcher open (from a PR's page: review.tsx; anywhere else: here).
  useEffect(() => {
    const browse = () => ((browseOpenPending = true), setTab('team'), dispatchEvent(new Event('lgtm:browse-open'))); // mounted already: the event; else on mount
    const key = (e: KeyboardEvent) => {
      if (location.hash.includes('/pull/') || e.metaKey || e.ctrlKey || (e.target as Element).closest?.('input, textarea, select, [contenteditable]')) return;
      const k = keyOf(e);
      if (k === readBindings(localStorage.getItem('shortcuts') ?? '{}').browse) (e.preventDefault(), browse());
    };
    // Browse This Repository (a PR's menu): that repo, picked.
    const browseRepo = (e: Event) => (pickGroupRef.current?.('repo:' + (e as CustomEvent<string>).detail), setTab('team'));
    const browsePick = (e: Event) => (pickGroupRef.current?.((e as CustomEvent<string>).detail), setTab('team')); // the search box: a team or repo ("repo:…")
    const toTab = (e: Event) => setTab((e as CustomEvent<string>).detail); // the menu bar menu's headings
    addEventListener('lgtm:browse', browse);
    addEventListener('lgtm:browse-repo', browseRepo);
    addEventListener('lgtm:browse-pick', browsePick);
    addEventListener('lgtm:list-tab', toTab);
    addEventListener('keydown', key);
    return () => (removeEventListener('lgtm:browse', browse), removeEventListener('lgtm:browse-repo', browseRepo), removeEventListener('lgtm:browse-pick', browsePick), removeEventListener('lgtm:list-tab', toTab), removeEventListener('keydown', key));
  }, []);
  const tab = tabValue as Tab;
  const tabRef = useRef(tab); // the refresh timer closes over the first render
  tabRef.current = tab;
  // Team tab: a GitHub team ("org/slug") and its members' open PRs. Settings can change it too.
  const [team, setTeam] = useStoredValue('team', '');
  // The Browse tab shows a team (your team, Settings, unless another is picked) or a repo ("repo:owner/name"); the
  // ones picked lately come first in its switcher.
  const [groupPick, setGroupPick] = useStoredValue('groupPick', '');
  const shownGroup = groupPick || team;
  const view = shownGroup.startsWith('repo:') ? `repos:${shownGroup.slice(5)}` : shownGroup; // what the tab loads (getTeamPRs; a person as user:login)
  const [repoGroupBy, setRepoGroupBy] = useStoredValue('repoGroupBy', 'status'); // a repo's PRs by status or author
  const [groupRecent, setGroupRecent] = useStoredValue('groupRecent', '[]');
  const recentGroups: string[] = (() => {
    try {
      return JSON.parse(groupRecent);
    } catch {
      return [];
    }
  })();
  const pickGroupRef = useRef<((v: string) => void) | undefined>(undefined);
  const pickGroup = (v: string) => {
    setGroupPick(v);
    if (!v.startsWith('repo:') && !v.startsWith('user:')) setTeam(v); // a team picked here is your team, as before
    setGroupRecent(JSON.stringify([v, ...recentGroups.filter((x) => x !== v)].slice(0, 8)));
  };
  pickGroupRef.current = pickGroup;
  const [teams, setTeams] = useState<string[] | null>(null);
  const [teamSort, setTeamSort] = useStoredValue('teamSort', 'waiting');
  const [teamData, setTeamData] = useState<{ team: string; members: string[]; items: QueueItem[]; load: Record<string, number> } | null>(null);
  // A member's "Asked to review" list, fetched each time its tab is picked (the last one shows meanwhile).
  const [asked, setAsked] = useState<Record<string, QueueItem[] | string>>({});
  const [askedTab, setAskedTab] = useState<Record<string, boolean>>({});
  const loadAsked = (login: string) =>
    getAskedPRs(team.split('/')[0], login).then((l) => setAsked((a) => ({ ...a, [login]: l })), (e) => setAsked((a) => ({ ...a, [login]: a[login] ?? e.message })));
  const [teamErr, setTeamErr] = useState('');
  const teamRef = useRef(view); // the 3-minute refresh closes over the first render; read the current team here
  teamRef.current = view;
  const requested = useRef(''); // the team last fetched, so a team change (here or in Settings) fetches once
  const loadTeam = (t = teamRef.current) => {
    requested.current = t;
    if (!t) return;
    setTeamErr('');
    getTeamPRs(t).then((d) => {
      if (requested.current !== t) return; // another team (or set of repos) was picked meanwhile: its answer counts
      setTeamData({ team: t, ...d });
      getEstimates(d.items).then(
        (est) => setTeamData((cur) => (cur?.team === t ? { ...cur, items: cur.items.map((i) => ({ ...i, estimate: est.get(i.id) })) } : cur)),
        () => {},
      );
    }, (e) => requested.current === t && setTeamErr(e.message));
  };
  useEffect(() => {
    if (tab === 'team' && !teams) getTeams().then(setTeams, (e) => setTeamErr(e.message));
  }, [tab]);
  // The list shows as soon as it loads; thread status (replies awaiting me, my comments resolved) follows. `settled`
  // marks the second step done, so notifications compare complete lists.
  const [settled, setSettled] = useState(false);
  // GitHub's hourly allowance is shared by every lgtm you have open: the team's PRs only while their tab is open, and
  // in the background the list refreshes every 10 minutes instead of 3 (notifications come a little later).
  const lastLoad = useRef(0);
  const load = () => {
    lastLoad.current = Date.now();
    setErr('');
    if (tabRef.current === 'team') loadTeam();
    getReviewQueue().then(async (queue) => {
      setSettled(false);
      // Drafts showing: also the ones changing files I own, before GitHub asks me (it does once they're ready).
      const owned = showDraftsRef.current ? await getOwnedDrafts([...new Set(queue.map((i) => i.repo))], new Set(queue.map((i) => i.id))).catch(() => []) : [];
      // Asked of me on Slack, not on GitHub (Settings → Slack): in "Needs your review" too.
      const asked = await slackAsks(!!viewAs()).then((a) => slackAskedPRs(a, new Set([...queue, ...owned].map((i) => i.id)))).catch(() => []);
      const items = [...queue, ...owned, ...asked];
      knowRepos(items.map((i) => i.repo));
      knowJiraKeys(items.map((i) => i.title));
      // A PR that came, went or changed section moves there (platform.ts moving); a refresh that changed nothing doesn't.
      const shape = (l: QueueItem[] | null) => (l ?? []).map((i) => [i.id, i.reviewDecision, i.myState, i.isDraft, i.authored].join()).join('|');
      if (loadedRef.current && shape(loadedRef.current) !== shape(items)) moving(() => setItems(items));
      else setItems(items);
      // Secondary: the list works without them.
      const [st, est, ms, nr, qa, opt] = await Promise.all([
        getThreadStatus(items, readBots()).catch(() => null),
        getEstimates(items).catch(() => null),
        getMentionStatus(items).catch(() => null),
        getNeverRan(items).catch(() => null),
        qaThreads(items.filter((i) => i.authored).map((i) => `${i.repo}#${i.number}`)).catch(() => null), // only PRs with a QA request are read
        getOptionalFailing(items).catch(() => null),
      ]);
      const full = items.map((i) => ({ ...i, thread: st?.get(i.id), estimate: est?.get(i.id), mentionWaiting: ms?.get(i.id), neverRan: nr?.get(i.id), optionalFailing: opt?.has(i.id), qa: qa?.[`${i.repo}#${i.number}`] }));
      setItems(full);
      setSettled(true);
      setFresh(true);
      try {
        localStorage.setItem(own('queueCache'), JSON.stringify(full));
      } catch {}
    }, (e) => setErr(e instanceof TypeError && /fetch|load failed|network/i.test(e.message) ? "Couldn't reach GitHub" : e.message));
  };
  const [hideEmptyGroups] = useStoredFlag('hideEmptyGroups', true);
  const [relativeTimes] = useStoredFlag('relativeTimes', true); // Settings: "3 d ago" in rows, else the date and time // Settings → PR list: groups with nothing in them left out
  // Unsent comments live in localStorage; re-read them whenever a review page saves drafts.
  const [, setStorageTick] = useState(0);
  useEffect(() => {
    const bump = () => setStorageTick((t) => t + 1);
    addEventListener('lgtm:storage', bump);
    return () => removeEventListener('lgtm:storage', bump);
  }, []);
  const comments = (i: QueueItem) => {
    try {
      return (JSON.parse(localStorage.getItem(own(`drafts:${i.repo}#${i.number}`)) ?? 'null')?.drafts.length ?? 0) + (i.myPending ?? 0); // here, and in my pending review
    } catch {
      return i.myPending ?? 0;
    }
  };
  // Thread replies not sent yet (review.tsx ThreadView keeps them), by PR, and a review summary written but not sent.
  const replies = new Map<string, number>();
  for (let k = 0; k < localStorage.length; k++) {
    const m = localStorage.key(k)?.match(/^reply:(.+#\d+):/);
    if (m) replies.set(m[1], (replies.get(m[1]) ?? 0) + 1);
  }
  const unsentParts = (i: QueueItem) => {
    const c = comments(i), r = replies.get(`${i.repo}#${i.number}`) ?? 0, sum = localStorage.getItem(own(`summary:${i.repo}#${i.number}`)) != null;
    const parts = [c && [c, `comment${c > 1 ? 's' : ''}`], r && [r, `repl${r > 1 ? 'ies' : 'y'}`], sum && [1, 'review summary']].filter(Boolean) as [number, string][];
    // One kind: "2 unsent replies"; more: "3 unsent: 2 comments, your review summary".
    return { n: c + r + +sum, t: parts.length === 1 ? `unsent ${parts[0][1]}` : `unsent: ${parts.map(([k, w]) => (w === 'review summary' ? 'your review summary' : `${k} ${w}`)).join(', ')}` };
  };
  const unsent = (i: QueueItem) => unsentParts(i).n;
  const [again, setAgain] = useState(0); // a pill's action asks for the list again
  useEffect(() => void (showDrafts && setAgain((n) => n + 1)), [showDrafts]); // drafts on: the ones I own come in now
  useEffect(load, [version, again]);
  useEffect(() => {
    const more = () => setAgain((n) => n + 1);
    addEventListener('lgtm:list-refresh', more);
    addEventListener('online', more); // back from offline or sleep
    return () => (removeEventListener('lgtm:list-refresh', more), removeEventListener('online', more));
  }, []);
  useEffect(() => {
    if (tab === 'team' && (requested.current !== view || !teamData)) loadTeam(view);
  }, [view, tab]);
  useEffect(() => {
    const t = setInterval(() => (!document.hidden || Date.now() - lastLoad.current > 9.5 * 60_000) && load(), 3 * 60 * 1000);
    return () => clearInterval(t);
  }, []);
  const [notify] = useStoredFlag('notifyRequests', true);
  const [menuBar] = useStoredFlag('menuBar', true);
  const [notifyReplies] = useStoredFlag('notifyReplies', true);
  const [notifyVerdicts] = useStoredFlag('notifyVerdicts', true);
  const [notifyCI] = useStoredFlag('notifyCI', true);
  const [notifyMentions] = useStoredFlag('notifyMentions', true);
  const [notifyQueue] = useStoredFlag('notifyQueue', true);
  const [notifyConflicts] = useStoredFlag('notifyConflicts', true);
  const [notifyReady] = useStoredFlag('notifyReady', true);
  const [agentReviews] = useStoredFlag('agentReviews', false);
  const seen = useRef<Set<string> | null>(null);
  const before = useRef<Map<string, QueueItem>>(new Map()); // the list at the last refresh, to notice what changed
  // The Claude Code sessions linked to listed PRs, and what each is doing, every 15 seconds.
  const [claude, setClaude] = useState<Map<string, 'working' | 'waiting' | 'idle'>>(new Map());
  const linkedIds = [...new Set((items ?? []).map((i) => linkedSession(i.repo, i.number)).filter((l) => l && !l.agent).map((l) => l!.id))].sort().join(' ');
  useEffect(() => {
    if (!linkedIds) return setClaude(new Map());
    let stop = false;
    const look = () =>
      Promise.all(linkedIds.split(' ').map(async (id) => [id, (await claudeSessionState(id).catch(() => null))?.state ?? 'idle'] as const)).then(
        (r) => !stop && setClaude(new Map(r)),
      );
    look();
    const t = setInterval(look, 15_000);
    return () => ((stop = true), clearInterval(t));
  }, [linkedIds]);
  const claudeWaiting = (i: QueueItem) => claude.get(linkedSession(i.repo, i.number)?.id ?? '') === 'waiting';
  useEffect(() => void (items && onItems(items)), [items]);
  // The bell's entries for a PR that's been merged or closed go: nothing's left to act on. Only the PRs that left the
  // list are asked about, each at most every 30 minutes.
  useEffect(() => {
    if (!items) return;
    const listed = new Set(items.map((i) => `${i.repo}#${i.number}`));
    const ask = [...new Set(notices().map((n) => n.pr))].filter((p) => !listed.has(p) && Date.now() - (closedAsked.get(p) ?? 0) > 30 * 60_000);
    if (!ask.length) return;
    ask.forEach((p) => closedAsked.set(p, Date.now()));
    closedPRs(ask).then((gone) => gone.length && dropNotices((n) => gone.includes(n.pr)), () => {});
  }, [items]);
  const waitingBefore = useRef(0);
  useEffect(() => {
    if (!items || !settled) return;
    const waiting = toReview(items, showDrafts);
    // A review request answered (here, on GitHub, from anywhere) or no longer asked: its bell entry goes with it.
    const due = new Set(waiting.map((i) => `${i.repo}#${i.number}`));
    dropNotices((n) => (n.what === 'Review requested' || n.what === 'Your comments were resolved') && !due.has(n.pr));
    // The badge also counts PRs whose Claude Code session is waiting for you, and (Settings) the inbox: threads and
    // mentions waiting on your reply, as the inbox button counts them.
    const inbox = badgeInbox ? repliesWaiting(items) : 0;
    const count = waiting.length + items.filter((i) => !waiting.includes(i) && claudeWaiting(i)).length + inbox;
    setTitleCount(count);
    // The last PR waiting for my review done: the channels of the GitHub app's posts I marked, read (Settings → Slack).
    if (waiting.length === 0 && waitingBefore.current > 0) void slackChannelsRead();
    waitingBefore.current = waiting.length;
    void setBadge(count); // the app's Dock icon
    const forMe = [...waiting, ...items.filter((i) => !waiting.includes(i) && claudeWaiting(i))];
    // The menu bar: what waits on my review, then my own PRs and where each stands.
    const row = (i: QueueItem, section: 'needs' | 'mine') => ({ title: `${i.title} · ${repoLabel(i.repo)}#${i.number}`, route: `/${i.repo}/pull/${i.number}`, section, note: section === 'mine' ? standing(i) : null });
    void setTray(menuBar ? [...forMe.map((i) => row(i, 'needs')), ...items.filter((i) => i.authored).map((i) => row(i, 'mine'))] : null);
    // Notify about review requests that appeared since the last refresh (not the ones already there on open).
    // Then, per switch (Settings → PR list): new replies waiting on me, a verdict on my PR, my PR's checks done.
    // Everything goes on the bell's list (kept until acted on); a desktop notification only per its switch.
    if (seen.current) {
      const tell = (what: string, i: QueueItem, desktop: boolean) => {
        addNotice(what, i.title, `${i.repo}#${i.number}`);
        if (!notify || !desktop) return;
        if (what === 'Ready to merge') sessionStorage.setItem('openMerge', `${i.repo}#${i.number}`); // its merge box opens (merge.tsx)
        void notifyNative(`${what}: ${i.title}`, `${repoLabel(i.repo)}#${i.number} by ${shownName(i.author, i.repo)}`, `/${i.repo}/pull/${i.number}`);
      };
      // The mute or what counts as a bot just switched: replies hidden or shown again by it aren't new.
      const flipped = rulesWas.current !== rules;
      const all = { replies: !flipped, verdicts: true, ci: true, queue: true, ready: true, conflicts: true };
      const mine = { replies: notifyReplies && !flipped, verdicts: notifyVerdicts, ci: notifyCI, queue: notifyQueue, ready: notifyReady, conflicts: notifyConflicts };
      // A draft I own (CODEOWNERS) isn't a request yet: GitHub asks once it's ready, and that's when it's news.
      for (const i of waiting.filter((i) => !i.codeOwner && !i.slackAsk && !seen.current!.has(i.id))) tell(i.requested ? 'Review requested' : 'Your comments were resolved', i, true);
      for (const i of items) {
        const was = before.current.get(i.id);
        if (was) {
          const wanted = new Set(queueNews(was, i, mine));
          for (const n of queueNews(was, i, all)) tell(n, i, wanted.has(n));
          // My PR with a session: new reviews left for it to deal with by itself (Settings → Coding agents).
          const l = agentReviews && i.authored ? linkedSession(i.repo, i.number) : null;
          const what = [
            !flipped && was.thread && i.thread && i.thread.awaiting > was.thread.awaiting && 'review comments waiting on a reply',
            i.reviewDecision === 'CHANGES_REQUESTED' && was.reviewDecision !== 'CHANGES_REQUESTED' && 'changes requested',
          ].filter((x): x is string => !!x);
          if (l && what.length)
            void leaveForSession(l.id, newReviewsPrompt({ html_url: prWebUrl(i.repo, i.number), title: i.title, number: i.number }, what)).then(
              () => addNotice(`New reviews sent to its ${place(l.agent ?? 'claude')}`, i.title, `${i.repo}#${i.number}`),
              (e: Error) => reportError(`Couldn't send ${repoLabel(i.repo)}#${i.number}'s new reviews to its session: ${e.message}`),
            );
          // My review dismissed by someone (not by a push: the re-review pill has that): who, on the bell.
          if (was.myState && was.myState !== 'DISMISSED' && i.myState === 'DISMISSED')
            void myDismissal(i.repo, i.number, lastLogin() ?? '').then((x) => x && tell(`${shownName(x.by, i.repo)} dismissed your ${was.myState === 'APPROVED' ? 'approval' : 'review'}`, i, notifyVerdicts), () => {});
        } else if (mentionNew(i)) tell('Mentioned you', i, notifyMentions);
        // QA's reply to my request: what it says, else that they replied.
        if (was?.qa && i.qa && i.qa.replies.length > was.qa.replies.length)
          tell(i.qa.status !== was.qa.status && i.qa.status ? (i.qa.status === 'signed' ? 'QA signed off' : 'QA raised an issue') : 'QA replied', i, notifyReplies);
      }
    }
    seen.current = new Set(waiting.filter((i) => !i.codeOwner && !i.slackAsk).map((i) => i.id));
    rulesWas.current = rules;
    before.current = new Map(items.map((i) => [i.id, i]));
  }, [items, settled, claude, menuBar, badgeInbox, showDrafts, agentReviews]);
  // Someone opening a revert of a PR of mine (github.ts revertsOfMine): on the bell, and a desktop notification. Asked
  // at most every 10 minutes; each told once.
  useEffect(() => {
    if (!items || !settled || Date.now() - revertsAsked < 10 * 60_000) return;
    revertsAsked = Date.now();
    const me = lastLogin();
    if (me) revertsOfMine(me).then((list) => {
      let told: string[] = [];
      try {
        told = JSON.parse(localStorage.getItem('revertsTold') ?? '[]');
      } catch {}
      const fresh = list.filter((r) => !told.includes(`${r.repo}#${r.number}`));
      for (const r of fresh) {
        addNotice(`${shownAt(r.author)} is reverting your #${r.of}`, r.title, `${r.repo}#${r.number}`);
        if (notify) void notifyNative(`Reverting your #${r.of}: ${r.title}`, `${repoLabel(r.repo)}#${r.number} by ${shownName(r.author, r.repo)}`, `/${r.repo}/pull/${r.number}`);
      }
      if (fresh.length) localStorage.setItem('revertsTold', JSON.stringify([...told, ...fresh.map((r) => `${r.repo}#${r.number}`)].slice(-100)));
    }, () => {});
  }, [items, settled]);
  // Other people's draft PRs are hidden unless asked for; mine, and the one you're viewing, always show.
  const isCurrent = (i: QueueItem) => current?.repo === i.repo && current.n === i.number;
  const draftCount = items?.filter((i) => i.reviewing && i.isDraft && !isCurrent(i)).length ?? 0;
  const [showDismissed, setShowDismissed] = useState(false);
  // The list's right-click menu (platform.ts): Dismiss or Put Back, by "owner/repo#n".
  useEffect(() => {
    const flip = (e: Event) => {
      const i = items?.find((x) => `${x.repo}#${x.number}` === (e as CustomEvent<string>).detail);
      if (!i) return;
      const on = !isDismissed(i);
      setDismissed(i, on);
      if (on) offerUndo(`Dismissed ${repoLabel(i.repo)}${numRef(i.repo, i.number)} until something new happens on it`, () => setDismissed(i, false));
    };
    addEventListener('lgtm:dismiss', flip);
    return () => removeEventListener('lgtm:dismiss', flip);
  }, [items]);
  const shown = items?.filter((i) => (i.mine || showDrafts || !i.isDraft || isCurrent(i)) && (showDismissed || !isDismissed(i) || isCurrent(i)));
  const teamDrafts = teamData?.items.filter((i) => i.isDraft && !isCurrent(i)).length ?? 0;
  // Browse's filters for what's stuck on its author (or whoever's assigned): approved and not merged, or changes
  // requested and no commits since; the longest-waiting first. View → Approved, Not Merged (⇧⌘A) and Changes Requested,
  // Not Updated (⇧⌘C) too.
  const [stuckOn, setStuckOn] = useState<Stuck | null>(null);
  const flipStuck = (s: Stuck) => setStuckOn((v) => (v === s ? null : s));
  useEffect(() => {
    const flip = (e: Event) => (setTab('team'), flipStuck((e as CustomEvent<Stuck>).detail));
    addEventListener('lgtm:stuck-filter', flip);
    return () => removeEventListener('lgtm:stuck-filter', flip);
  }, []);
  const stuckSince = (i: QueueItem) => (stuckOn === 'approved' ? i.approvedAt : i.changesAt) ?? '';
  const isStuck = (i: QueueItem) =>
    !i.isDraft && (stuckOn === 'approved' ? i.reviewDecision === 'APPROVED' : i.reviewDecision === 'CHANGES_REQUESTED' && !!i.changesAt && !(i.lastCommitAt > i.changesAt));
  // GitLab's MRs: when they were approved or had changes requested, read from their activity once a filter wants it.
  const [labTimes, setLabTimes] = useState(new Map<string, { approvedAt?: string; changesAt?: string }>());
  useEffect(() => {
    const need = stuckOn ? (teamData?.items ?? []).filter((i) => isLab(i.repo) && !i.isDraft && ['APPROVED', 'CHANGES_REQUESTED'].includes(i.reviewDecision ?? '') && !labTimes.has(i.id)) : [];
    if (need.length) void labStuckTimes(need).then((m) => setLabTimes((t) => new Map([...t, ...m])), () => {});
  }, [stuckOn, teamData]);
  const teamItems = (teamData?.items ?? []).map((i) => (labTimes.has(i.id) ? { ...i, ...labTimes.get(i.id) } : i)).filter((i) => (stuckOn ? isStuck(i) : showDrafts || !i.isDraft || isCurrent(i)));
  const stuckKind = (k: Kind): Kind => (stuckOn ? { ...k, order: (a, b) => stuckSince(a).localeCompare(stuckSince(b)), hideEmpty: true, stuckAge: stuckOn } : k);
  // Slack statuses (slackmsg.ts isAway) of the reviewers my PRs wait on, and of the team's members on its tab.
  // A GitLab MR's reviewers by their Slack-people key (login@host): see who().
  const presence = usePresence([...(items ?? []).filter((i) => i.authored).flatMap((i) => i.pendingReviewers.map((r) => personKey(i.repo, r))), ...(tab === 'team' ? (teamData?.members ?? []).map((m) => (isLab(teamData!.team) ? `${m}@${viewAs()}` : m)) : [])]);
  const listed = (i: QueueItem) => inReviewing(i) || (!!i.mentioned && !i.reviewing && !i.authored && isCurrent(i)); // the one you're on stays
  const dismissedCount = items?.filter((i) => isDismissed(i) && !isCurrent(i) && (tab === 'mine' ? i.mine : listed(i))).length ?? 0;
  // The top PRs waiting on me load ahead, a few at a time, so opening one is instant; only ones that changed since
  // their cached copy, and not while lgtm is in the background.
  useEffect(() => {
    if (!items || !settled || document.hidden) return;
    const next = items.filter((i) => !isCurrent(i) && ((i.reviewing && groupOf(i) === 'needs' && !i.isDraft) || (i.authored && (i.thread?.awaiting ?? 0) > 0))).slice(0, 5);
    let stop = false;
    (async () => {
      for (const i of next) {
        if (stop) return;
        const key = `${i.repo}#${i.number}`;
        if ((await prCache.get<LoadedPR>(key))?.v.pr.updated_at === i.updatedAt) continue;
        await loadPR(i.repo, i.number).then((d) => prCache.set(key, d), () => {});
      }
    })();
    return () => void (stop = true);
  }, [items, settled]);

  // who: the person the list is already about (you on "Your PRs", the member on their PRs tab); their face is left out.
  // Resting the pointer on a PR loads it ahead (once it changed since its saved copy), so opening it is instant.
  const hoverTimer = useRef(0);
  const preload = (i: QueueItem) => {
    clearTimeout(hoverTimer.current);
    hoverTimer.current = window.setTimeout(async () => {
      const key = `${i.repo}#${i.number}`;
      if (isCurrent(i) || (await prCache.get<LoadedPR>(key))?.v.pr.updated_at === i.updatedAt) return;
      loadPR(i.repo, i.number).then((d) => prCache.set(key, d), () => {});
    }, 350);
  };
  // Who else it's assigned to (not the face already shown, nor the person whose list this is): their faces after an arrow.
  const assignedTo = (i: QueueItem, who?: string) => {
    const to = (i.assignees ?? []).filter((l) => l !== i.face && l !== who);
    return to.length > 0 && (
      <span class="pr-assigned" title={`Assigned to ${to.map((l) => '@' + l).join(', ')}`}>
        {' → '}
        {to.map((l) => <img key={l} class="pr-face" src={avatar(l)} alt={l} />)}
      </span>
    );
  };
  const item = (kind: Kind, i: QueueItem, layer?: string, who?: string) => (
    <a key={i.id} class={`pr-item g-${(kind.colorOf ?? kind.groupOf)(i)}${isCurrent(i) ? ' cur' : ''}${isDismissed(i) ? ' dismissed' : ''}`} href={`#/${i.repo}/pull/${i.number}`}
      style={kind === REVIEWING || kind === MINE ? { viewTransitionName: `pr-${i.id.replace(/[^\w-]/g, '_')}` } : undefined} // a PR once on these tabs (Browse can list one under several people)
      data-pr={`${i.repo}#${i.number}`} data-url={prWebUrl(i.repo, i.number)} data-title={i.title} data-dismiss={kind === REVIEWING || kind === MINE ? (isDismissed(i) ? 'back' : 'on') : undefined} onMouseEnter={() => preload(i)} onMouseLeave={() => clearTimeout(hoverTimer.current)}>
      {(kind === REVIEWING || kind === MINE) && (isDismissed(i) ? (
        <button class="pr-x" title="Put it back in the list" aria-label="Put back" onClick={(e) => (e.preventDefault(), e.stopPropagation(), moving(() => setDismissed(i, false)))}>
          <Octicon name="reply" />
        </button>
      ) : (
        <button class="pr-x" title="Dismiss: out of the list until something new happens on it" aria-label="Dismiss" onClick={(e) => (e.preventDefault(), e.stopPropagation(), moving(() => setDismissed(i, true)), offerUndo(`Dismissed ${repoLabel(i.repo)}${numRef(i.repo, i.number)} until something new happens on it`, () => setDismissed(i, false)))}>
          <Octicon name="x" />
        </button>
      ))}
      <span class="pr-title">{i.title}</span>
      <span class="meta">
        {i.face !== who && <span class="m-who"><img class="pr-face person-link" src={avatar(i.face)} alt={shownName(i.face, i.repo)} onClick={toPerson(i.face, i.repo)} title={`${shownName(i.face, i.repo)} (@${i.face})${i.face === i.author ? '' : `, assigned (opened by ${i.author})`}: their page`} />{assignedTo(i, who)}</span>}
        {layer && <b class="layer">{layer}&nbsp;</b>}<span class="m-repo">{repoLabel(i.repo)}</span><span class="m-num">{numRef(i.repo, i.number)}</span>
        <span class="m-sep"> · </span>
        <span class={idleDays(i) >= 7 ? 'idle old' : 'idle'} title={`Last activity (commits, comments, reviews): ${new Date(i.updatedAt).toLocaleString()}`}>
          {relativeTimes ? `${rowAge(Date.now() - Date.parse(i.updatedAt))} ago` : exactTime(i.updatedAt)}
        </span>
        <span class="m-sep"> · </span>
        <span class="m-size" title={`+${num(i.additions)} −${num(i.deletions)} lines in ${num(i.files)} file${i.files === 1 ? '' : 's'}`}>
          <b class="a">+{num(i.additions)}</b> <b class="d">−{num(i.deletions)}</b>
        </span>
      </span>
      <span class="pills">
        {unsent(i) > 0 && <span class="pill p-warn"><Tg i="unsent" n={unsent(i)} t={unsentParts(i).t} /></span>}
        {(i.thread?.awaiting ?? 0) > 0 && <span class="pill p-reply"><Tg i="reply" n={i.thread!.awaiting} t="awaiting your reply" /></span>}
        {kind === REVIEWING && reReview(i) && (
          <span class="pill p-strong" title={i.requested ? 'The author asked for your review again' : 'Every thread you commented in is resolved'}><Tg i="again" t="re-review" /></span>
        )}
        {!i.reviewing && i.mentioned && <span class="pill p-reply" title="Someone @-mentions you in it"><Tg i="mention" t="mentioned you" /></span>}
        {kind === MINE && i.pendingReviewers.filter((r) => isAway(presence[personKey(i.repo, r)])).map((r) => (
          <QuickPill
            icon={<AwayMark s={presence[personKey(i.repo, r)]} />}
            tone="p-warn"
            idle={`${shownAt(r, i.repo)} away`}
            action={`Ask someone free instead of @${r}`}
            busy="asking…"
            done="asked someone else"
            title={`Waiting on @${r}, ${awayWhere(presence[personKey(i.repo, r)]).toLowerCase()}: ${statusText(presence[personKey(i.repo, r)])}. Ask someone free asks the first suggested reviewer who isn't away and hasn't reviewed it (another code owner, if @${r} was asked as one), with your Slack message when Slack is set up, and takes @${r} off`}
            run={() => swapReviewer(i.repo, i.number, r, [i.author, ...i.assignees, ...i.pendingReviewers, ...(i.reviewedBy ?? []), ...i.changesBy, ...readBots()], { title: i.title, url: prWebUrl(i.repo, i.number), author: i.author, mine: true }).then((x) => x.said)}
          />
        ))}
        {kind === REVIEWING && i.viaTeam && !i.slackAsk && (
          <QuickPill icon="people" tone="" idle={`via ${i.viaTeam.map((t) => '@' + t).join(', ')}`} action="Take it" busy="taking…" done="yours" title={`Asked of ${i.viaTeam.length > 1 ? 'teams' : 'a team'} you're in, not of you by name. Take it asks you by name and takes it off your team, so the rest of them stop waiting on it`} run={() => takeReview(i.repo, i.number, i.viaTeam!)} />
        )}
        {i.slackAsk && (
          <QuickPill icon="comment-discussion" tone="" idle={`asked on Slack by ${i.slackAsk.by}`} action={`Add me as reviewer on ${site(i.repo)}`} busy="adding…" done="you're a reviewer" title={`${i.slackAsk.by} asked you on Slack; ${site(i.repo)} doesn't ask you yet`}
            run={() => getViewer(i.repo).then((me) => requestReview(i.repo, i.number, me))} />
        )}
        {i.codeOwner && <span class="pill" title="It changes files you own (CODEOWNERS). GitHub asks code owners once it's marked ready for review"><Tg i="assigned" t="code owner" /></span>}
        {(i.ci === 'FAILURE' || i.ci === 'ERROR') &&
          ((opt) => kind === MINE ? (
            <QuickPill icon="ci" tone={opt ? 'p-warn' : 'p-bad'} idle={opt ? 'optional CI failing' : 'CI failing'} action="Re-run failed jobs" busy="re-running…" done="re-running failed jobs" title={`${opt ? "Only optional checks failed (the base branch's rules don't need them): it can merge" : 'Its checks failed'}: Re-run failed jobs runs the failed GitHub Actions jobs again`} run={() => rerunFailed(i)} />
          ) : (
            <span class={opt ? 'pill p-warn' : 'pill p-bad'} title={opt ? "Only optional checks failed: the base branch's rules don't need them" : undefined}><Tg i="ci" t={opt ? 'optional CI failing' : 'CI failing'} /></span>
          ))(failsOptional(i))}
        {!i.isDraft && i.noReviewers && (
          <button
            class="pill p-warn"
            title={i.authored ? 'Nobody has been asked to review it yet: pick reviewers' : 'Nobody has been asked to review it yet'}
            onClick={(e) => (e.preventDefault(), e.stopPropagation(), showReviewers(`/${i.repo}/pull/${i.number}`))}
          >
            <Tg i="nobody" t="no reviewers" />
          </button>
        )}
        {kind !== MINE && i.mergeState === 'DIRTY' && <span class="pill p-bad"><Tg i="conflict" t="conflicts" /></span>}
        {i.isDraft && kind !== MINE && <span class="pill"><Tg i="draft" t="draft" /></span>}
        {i.isDraft && kind === MINE && <QuickPill icon="draft" tone="" idle="draft" action="Ready for review" busy="marking…" done="ready for review" title="A draft: Ready for review lets its reviewers know" run={() => markReady(i.id).then(() => void ticketsToReview(jiraKeys(i.title, i.head)))} />}
        {kind.colorOf && !i.isDraft && (
          <span class={'pill ' + { APPROVED: 'p-ok', CHANGES_REQUESTED: 'p-bad', REVIEW_REQUIRED: '' }[i.reviewDecision ?? 'REVIEW_REQUIRED']}>
            <Tg i={DECISION[i.reviewDecision ?? 'REVIEW_REQUIRED'][0]} t={i.reviewDecision === 'APPROVED' && i.approvedAt ? `approved ${rowAge(Date.now() - Date.parse(i.approvedAt))} ago` : kind.stuckAge === 'changes' && i.changesAt ? `changes requested ${rowAge(Date.now() - Date.parse(i.changesAt))} ago, no commits since` : DECISION[i.reviewDecision ?? 'REVIEW_REQUIRED'][1]} />
          </span>
        )}
        {/* Browse's Approved, not merged, grouped by status: how long it's been approved (by person, the verdict pill says it) */}
        {kind.stuckAge === 'approved' && !kind.colorOf && i.approvedAt && <span class="pill p-ok" title={`Approved ${exactTime(i.approvedAt)} (its latest approval)`}><Tg i="approved" t={`approved ${rowAge(Date.now() - Date.parse(i.approvedAt))} ago`} /></span>}
        {kind.stuckAge === 'changes' && !kind.colorOf && i.changesAt && <span class="pill p-bad" title={`Changes requested ${exactTime(i.changesAt)}; its latest commit is from ${exactTime(i.lastCommitAt)}`}><Tg i="changes" t={`changes requested ${rowAge(Date.now() - Date.parse(i.changesAt))} ago, no commits since`} /></span>}
        {/* Approved, but under To fix (failing checks, conflicts…): the approval still said */}
        {kind === MINE && !i.isDraft && i.reviewDecision === 'APPROVED' && toFix(i).length > 0 && <span class="pill p-ok"><Tg i="approved" t="approved" /></span>}
        {kind === MINE && !i.isDraft && ownsReview(i) && !reviewDue(i) && i.myState !== 'APPROVED' && <span class="pill" title={`You ${i.myState === 'CHANGES_REQUESTED' ? 'asked for changes' : 'commented'}: back for your review once ${shownName(i.author)} pushes`}><Tg i="aging" t={`waiting on ${shownName(i.author)}`} /></span>}
        {kind === MINE && !i.isDraft && ownsReview(i) && reviewDue(i) && !!i.myState && <span class="pill p-strong" title="Commits written since your last review"><Tg i="again" t={`${i.newSinceMyReview} new since your review`} /></span>}
        {i.assigned && !i.authored && <span class="pill"><Tg i="assigned" t="assigned to you" /></span>}
        {kind === REVIEWING && !reReview(i) && i.newSinceApproval > 0 && (
          <span class="pill p-warn" title="Commits written since you approved it (not rebases or merges of the base): worth another look before it merges">
            <Tg i="pushed" n={i.newSinceApproval} t={`commit${i.newSinceApproval > 1 ? 's' : ''} since your approval`} />
          </span>
        )}
        {kind === REVIEWING && !reReview(i) && i.reviewDecision === 'APPROVED' && i.myState !== 'APPROVED' && <span class="pill p-ok"><Tg i="approved" t={`${T.PR} approved`} /></span>}
        {kind === REVIEWING && !reReview(i) && i.reviewDecision === 'CHANGES_REQUESTED' && i.myState !== 'CHANGES_REQUESTED' && <span class="pill p-bad"><Tg i="changes" t={`${T.PR} changes requested`} /></span>}
        {kind === MINE && !i.isDraft && i.mergeState === 'BEHIND' && <UpdateBase i={i} />}
        {kind === MINE && !i.isDraft && i.reviewDecision === 'CHANGES_REQUESTED' && !i.changesBy.length && <span class="pill p-bad"><Tg i="changes" t="changes requested" /></span>}
        {kind === MINE && !i.isDraft && i.reviewDecision === 'CHANGES_REQUESTED' && i.changesBy.length > 0 && (
          <QuickPill icon="changes" tone="p-bad" idle="changes requested" action={`Ask ${i.changesBy.map((l) => '@' + l).join(', ')} again`} busy="asking…" done="asked again" title="Once you've made the changes: ask whoever requested them to review again" run={() => askAgain(i)} />
        )}
        {kind === MINE && !!i.neverRan?.length && <span class="pill p-bad" title={`Required, but never ran on this commit (a path or branch filter skipped them): ${i.neverRan.join(', ')}`}><Tg i="skipped" t="checks never ran" /></span>}
        {kind === MINE && !i.isDraft && i.reviewDecision === 'APPROVED' && i.mergeState === 'BLOCKED' && i.canAutoMerge && !i.autoMerge && !i.queue && !i.neverRan?.length && (
          <QuickPill icon="auto" tone="" idle={i.ci === 'PENDING' || i.ci === 'EXPECTED' ? 'checks running' : 'blocked'} action="Enable auto-merge" busy="enabling…" done="auto-merge on" title="Approved, but can't merge yet: Enable auto-merge merges it once it can (the repo's usual method)" run={() => autoMerge(i)} />
        )}
        {kind === MINE && i.qa && <QaPill i={i} />}
        {kind === MINE && !i.isDraft && !i.autoMerge && !i.queue && MERGE_PILL[i.mergeState] && <span class={'pill ' + MERGE_PILL[i.mergeState]![1]}><Tg i={MERGE_PILL[i.mergeState]![2]} t={MERGE_PILL[i.mergeState]![0]} /></span>}
        {i.queue ? (
          <span class={i.queue.state === 'UNMERGEABLE' ? 'pill p-bad' : 'pill p-ok'} title={QUEUE_STATE[i.queue.state]}>
            {i.queue.state === 'UNMERGEABLE' ? <Tg i="queue" t="queue: can't merge" /> : <Tg i="queue" n={`#${i.queue.position}`} t="in merge queue" />}
          </span>
        ) : (
          i.autoMerge &&
          (kind === MINE ? (
            <QuickPill icon="auto" tone="p-ok" idle="auto-merge on" action="Disable auto-merge" busy="disabling…" done="auto-merge off" title="It merges by itself once its checks and reviews pass" run={() => disableAutoMerge(i.id)} />
          ) : (
            <span class="pill p-ok" title="It merges by itself once its checks and reviews pass"><Tg i="auto" t="auto-merge on" /></span>
          ))
        )}
        {(kind === REVIEWING || kind === MINE) && <AgentPill i={i} />}
        {kind === MINE && toFix(i).length > 0 && ((l, a) => (l || a) && (
          <QuickPill
            icon={l ? l.agent ?? 'claude' : a!}
            tone=""
            idle={l ? 'its session' : 'ask an agent'}
            action={l ? 'Ask its session to fix it' : `Ask ${AGENTS[a!].name} to fix it`}
            busy="asking…"
            done="asked"
            title={`What's in the way (${toFix(i).join(', ')}), left for ${l ? `the ${place(l.agent ?? 'claude')} that wrote it` : `a new ${place(a!)}, linked to it`}`}
            run={() => askToFix(i)}
          />
        ))(linkedSession(i.repo, i.number), agentsOn.length ? (agentsOn.includes(askAgent()!) ? askAgent() : agentsOn[0]) : null)}
        {claudeWaiting(i) && <span class="pill p-session-wait" title="Its Claude Code session is waiting for your answer"><Tg i="✳" t="waiting for you" /></span>}
        {clauded(i) && ((a) => <span class="pill p-agent" title={`Its ${place(a)} pushed commits since you last opened it here`}><Tg i={a} t="updated" /></span>)(linkedSession(i.repo, i.number)?.agent ?? 'claude')}
        {((kind.colorOf ?? kind.groupOf)(i) === 'm-waiting' && !(kind === MINE && ownsReview(i))) || (kind === REVIEWING && groupOf(i) === 'needs') ? <Waiting i={i} nudge={kind === MINE} presence={presence} /> : null}
        {i.estimate && <span
          class="pill p-time"
          title={`Rough time to review: the description (${i.estimate.words} words), then ${Math.round(i.estimate.code)} lines of code, ${Math.round(i.estimate.tests)} of tests and ${Math.round(i.estimate.docs)} of docs (deleted lines count a third; generated files and lockfiles are skipped)${pace !== 1 ? `, at your ${Math.round(pace * 100)}% pace` : ''}${i.files > 100 ? '. Only the first 100 files are counted' : ''}. See Settings → Time to review`}
        >
          <Tg i="⏱" n={estimateLabel(i.estimate.minutes / pace)} />
        </span>}
      </span>
    </a>
  );

  // One section: PRs grouped by status. Each layer of a stack sits in its own group; layers that share a group stay
  // together as a (partial) stack box, and every layer keeps its position in the whole stack ("2/4").
  const section = (kind: Kind, list: QueueItem[]) => {
    const layerOf = new Map(findStacks(list).flatMap((st) => st.map((i, k) => [i.id, `${k + 1}/${st.length}`] as const)));
    return (
      <>
        {kind.groups.map(([g, label]) => {
          const inGroup = ((l) => (kind.order ? l.sort(kind.order) : urgentFirst ? byUrgency(l) : l))(list.filter((i) => kind.groupOf(i) === g));
          if (g === 'agents' && !inGroup.length && !agentReviewOn()) return null;
          // Empty, with empty groups hidden: gone, but an empty "Needs your review" still says you're clear.
          if (kind.hideEmpty && !inGroup.length) return null;
          if (hideEmptyGroups && !kind.people && !inGroup.length) return g === 'needs' ? <p class="g-clear" key={g}><Octicon name="check" /> Nothing needs your review</p> : null;
          const own = (i: QueueItem) => (kind.people ? g : kind === MINE && i.authored ? i.author : undefined);
          const stackOf = new Map(findStacks(inGroup).flatMap((st) => st.map((i) => [i.id, st] as const)));
          const entries = inGroup.filter((i) => !stackOf.has(i.id) || stackOf.get(i.id)!.at(-1) === i).map((i) => stackOf.get(i.id) ?? i);
          return (
            <ListGroup key={g} k={kind.people ? '' : `${kind.name}:${g}`} initial={!kind.people && (!g.endsWith('approved') || inGroup.length < 10)} class={`pr-group g-${g}${kind.colorOf ? '' : ' g-solid'}`}>
              <summary>
                {kind.people ? <img class="g-face person-link" src={avatar(g)} alt="" title={`@${g}: their page`} onClick={toPerson(g)} /> : <span class="gdot" />} {label} <span class="count">{inGroup.length}</span>
                {kind.people && isAway(presence[viewAs() ? `${g}@${viewAs()}` : g]) ? <span class="g-away" title={`${awayWhere(presence[viewAs() ? `${g}@${viewAs()}` : g])}: ${statusText(presence[viewAs() ? `${g}@${viewAs()}` : g])}`}><AwayMark s={presence[viewAs() ? `${g}@${viewAs()}` : g]} /> away</span> : null}
                {kind === MINE && g === 'm-ready' && inGroup.length > 1 && <MergeAll items={inGroup} />}
                {/* A person's line under their name: how many of theirs are stuck (a click shows just those), then what
                    the tab notes (reviews asked of them, their longest wait). */}
                {kind.people && ((a, c, note) => (a || c || note) && (
                  <span class="g-sub">
                    {a > 0 && <button class="link" title={`${a} approved and not merged: show only those (⇧⌘A)`} onClick={(e) => (e.preventDefault(), setStuckOn('approved'))}>{a} approved</button>}
                    {a > 0 && c > 0 && ' · '}
                    {c > 0 && <button class="link" title={`${c} with changes requested and no commits since: show only those (⇧⌘C)`} onClick={(e) => (e.preventDefault(), setStuckOn('changes'))}>{c} changes requested</button>}
                    {(a > 0 || c > 0) && note && ' · '}
                    {note && <span title={`Open ${T.PRs} asking this person, by name, for a review; how long their oldest ${T.PR} has waited for one`}>{note.split(' · ').map((x, k) => <>{k ? ' · ' : ''}<span class="g-phrase">{x}</span></>)}</span>}
                  </span>
                ))(stuckOn ? 0 : inGroup.filter((i) => !i.isDraft && i.reviewDecision === 'APPROVED').length, stuckOn ? 0 : inGroup.filter((i) => !i.isDraft && i.reviewDecision === 'CHANGES_REQUESTED' && !!i.changesAt && !(i.lastCommitAt > i.changesAt)).length, kind.note?.(g) ?? '')}
                {!kind.people && kind.note?.(g) && <span class="g-note">{kind.note(g)}</span>}
              </summary>
              {!!kind.asked?.(g) && (
                <div class="member-tabs" role="tablist">
                  <button role="tab" aria-selected={!askedTab[g]} onClick={() => setAskedTab((a) => ({ ...a, [g]: false }))}>
                    PRs <span class="count">{inGroup.length}</span>
                  </button>
                  <button role="tab" aria-selected={!!askedTab[g]} onClick={() => (setAskedTab((a) => ({ ...a, [g]: true })), loadAsked(g))}>
                    Asked to review <span class="count">{kind.asked(g)}</span>
                  </button>
                </div>
              )}
              {askedTab[g] && kind.asked?.(g)
                ? typeof asked[g] === 'string' ? <p class="error">{asked[g] as string}</p> : asked[g] ? (asked[g] as QueueItem[]).map((i) => item(kind, i)) : <ListSkeleton rows={2} />
                : entries.map((e) =>
                    Array.isArray(e) ? (
                      <div class="stack" key={e[0].id}>
                        <div class="stack-h"><Octicon name="stack" /> Stack · bottom first</div>
                        {e.map((i) => item(kind, i, layerOf.get(i.id), own(i)))}
                      </div>
                    ) : (
                      item(kind, e, layerOf.get(e.id), own(e))
                    ),
                  )}
            </ListGroup>
          );
        })}
      </>
    );
  };

  return (
    <aside class={`side prs${hidden ? ' collapsed' : ''}${over ? ' over' : ''}`} aria-hidden={hidden}>
      <div class="side-scroll">
      {err && <Empty tone="err" action={errorAction(err, () => setAgain((n) => n + 1))}>{err}</Empty>}
      {shown && (
        <div class="pr-tabs" role="tablist">
          {([['reviewing', 'Reviewing', toReview(shown, showDrafts).filter((i) => i.reviewing).length], ['mine', `Your ${T.PRs}`, shown.filter((i) => i.mine && (toFix(i).length || (ownsReview(i) && reviewDue(i) && !i.isDraft))).length], ['team', 'Browse', teamData && teamItems.length]] as const).map(([t, name, n]) => (
            <button role="tab" aria-selected={tab === t} title={name} onClick={() => setTab(t)}>
              {/* Your PRs counts the ones held up by something of yours to fix (stuck), none shown when there are none */}
              <span class="tab-name">{name}</span> {t === 'mine' ? n > 0 && <span class="count changes" title={stuckTip(shown.filter((i) => i.mine))}>{n}</span> : n != null && !(hideEmptyGroups && !n) && <span class="count">{n}</span>}
            </button>
          ))}
        </div>
      )}
      {tab === 'reviewing' && shown && ((c) => c > 0 && (
        <button class="primary review-all" onClick={() => onReview()} title={`The ${T.PRs} that need your review, ${urgentFirst ? 'most urgent' : 'longest-waiting'} first, with nothing else on screen (⇧⌘R in the app)`}>
          <Octicon name="play" /> Review {c} {T.PR}{c > 1 ? 's' : ''}
        </button>
      ))(toReview(shown, showDrafts).length)}
      {(tab === 'reviewing' || tab === 'team') && ((c) => c > 0 && (
        <button class="drafts-toggle" onClick={toggleDrafts}>
          {showDrafts ? `Hide ${c} draft ${T.PR}${c > 1 ? 's' : ''}` : `${c} draft ${T.PR}${c > 1 ? 's' : ''} hidden · show`}
        </button>
      ))(tab === 'team' ? 0 : draftCount)}
      {(tab === 'reviewing' || tab === 'mine') && dismissedCount > 0 && (
        <button class="drafts-toggle" onClick={() => setShowDismissed(!showDismissed)} title="Dismissed with their ×: each comes back by itself once something new happens on it">
          {showDismissed ? `Hide ${dismissedCount} dismissed` : `${dismissedCount} dismissed · show`}
        </button>
      )}
      {!shown ? (
        !err && <ListSkeleton tabs />
      ) : (
        <>
          {tab === 'mine' && <PushedBranches />}
          {tab === 'mine' && section(MINE, shown.filter((i) => i.mine))}
          {tab === 'reviewing' && section(REVIEWING, shown.filter(listed))}
          {tab === 'team' && (
            <>
              <div class="team-head">
                <GroupSwitcher value={shownGroup} teams={teams ?? []} recent={recentGroups} onPick={pickGroup} here={current?.repo} />
                {shownGroup.startsWith('repo:') && (
                  <Select value={repoGroupBy} onChange={(e) => setRepoGroupBy(e.currentTarget.value)} aria-label="Group the repository's PRs by">
                    <option value="status">By status</option>
                    <option value="author">By author</option>
                  </Select>
                )}
                {!!shownGroup && (
                  <Select value={stuckOn ?? 'all'} onChange={(e) => (e.currentTarget.value === 'drafts' ? toggleDrafts() : setStuckOn(e.currentTarget.value === 'all' ? null : (e.currentTarget.value as Stuck)))} aria-label={`Which ${T.PRs} to show`}
                    title={`Approved, not merged (⇧⌘A) and Changes requested, not updated (⇧⌘C): what waits on its author or assignee, the longest-waiting first`}>
                    <option value="all">{showDrafts && teamDrafts > 0 ? 'All + drafts' : 'All open'}</option>
                    <option value="approved">Approved, not merged</option>
                    <option value="changes">Changes requested, not updated</option>
                    {teamDrafts > 0 && (
                      <optgroup label="Drafts">
                        {/* a switch, not a choice: picking it shows or hides them, the choice above staying */}
                        <option value="drafts" disabled={!!stuckOn}>{showDrafts ? '✓ ' : ''}Include {teamDrafts} draft{teamDrafts > 1 ? 's' : ''}</option>
                      </optgroup>
                    )}
                  </Select>
                )}
                {!shownGroup.startsWith('repo:') && !shownGroup.startsWith('user:') && (
                  <Select value={teamSort} onChange={(e) => setTeamSort(e.currentTarget.value)} aria-label="Order members by">
                    <option value="waiting">Waiting longest</option>
                    <option value="stuck">Most stuck</option>
                    <option value="free">Least busy</option>
                    <option value="name">Name</option>
                  </Select>
                )}
              </div>
              {teamErr && <p class="error">{teamErr}</p>}
              {!!shownGroup && teamData?.team !== view && !teamErr && <ListSkeleton rows={4} />}
              {teamData?.team === view && section(stuckKind(shownGroup.startsWith('repo:') ? (repoGroupBy === 'author' ? repoByAuthor(teamItems) : REPO) : shownGroup.startsWith('user:') ? personKind(shownGroup.slice(5)) : teamKind(teamData.members, teamData.load, teamData.items, teamSort as TeamSort)), teamItems)}
            </>
          )}
        </>
      )}
      {/* Floating at the list's foot while it refreshes: nothing above it moves when it comes and goes. */}
      {shown && !fresh && !err && <p class="list-updating" role="status"><span class="sk-dot" /> Updating…</p>}
      </div>
      <Resizer name="prs" label={`${T.PR} list`} />
    </aside>
  );
}

// A PR opened with ?claude=<session> or ?codex=<conversation> (the lgtm-review skill): remember it for that PR, and drop
// it from the route.
function takeClaudeLink() {
  const from = location.hash.match(/[?&]([a-z]+)=([\w-]{1,80})/);
  const r = from && from[1] in AGENTS && parseRoute(location.hash);
  if (!r) return;
  linkSession(r.repo, r.n, from![2], from![1] as AgentId);
  const t3 = location.hash.match(/[?&]t3=([^&]+)/);
  if (t3) linkT3Thread(from![2], t3[1]);
  history.replaceState(null, '', `#/${r.repo}/pull/${r.n}`);
}
takeClaudeLink();

// lgtm needs a web engine with CSS @scope (Safari 17.4, Chrome 118): without it, says so instead of a half-styled
// app. Checked by the feature (its rule's class), not by a version.
function TooOld() {
  return (
    <div class="too-old" role="alert">
      <h2>LGTM needs a newer {isDesktop ? 'Safari' : 'browser'}</h2>
      {isDesktop ? (
        <p>The Mac app draws with Safari's engine, and needs Safari 17.4 or later. Update it in System Settings → General → Software Update, then open LGTM again.</p>
      ) : (
        <p>Open LGTM in a current Safari, Chrome or Firefox.</p>
      )}
    </div>
  );
}
render('CSSScopeRule' in window ? <App /> : <TooOld />, document.getElementById('app')!);
