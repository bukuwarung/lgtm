// Handing a PR or a comment to Claude Code (the Claude desktop app). Its claude:// links: /code/new takes a prompt
// (q, at most 2592 characters) and an optional working folder; /code/continue reopens a session but takes no prompt,
// so for that one the prompt goes to the clipboard.
import { ghAccount } from './platform.ts';

const MAX = 2592;

export function claudeNewLink(prompt: string, folder?: string): string {
  const p = new URLSearchParams({ q: prompt.length > MAX ? prompt.slice(0, MAX - 1) + '…' : prompt });
  if (folder) p.set('folder', folder);
  return `claude://code/new?${p}`;
}
export const claudeContinueLink = (id: string) => `claude://code/continue?session=${encodeURIComponent(id)}`;

const quote = (text: string, room = 1500) => (text.length > room ? text.slice(0, room) + '…' : text).trim().replace(/^/gm, '> ');

// A GitLab repo is host/group/…/project: its MRs are read with glab, given the project's address.
const gitlab = (repo: string) => repo.split('/')[0].includes('.');
const isMr = (url: string) => url.includes('/-/merge_requests/');

// The prompts lgtm hands Claude, as templates you can change (Settings → Coding agents → Prompts). {name} fills in a value
// (a name it doesn't know stays as written); what the agent must also have (the diff, the files, the answer's format) is
// added after your text, so editing can't lose it.
export type PromptKind = 'pr' | 'agent' | 'guide';
// Each fill-in and what it becomes.
const COMMON: Record<string, string> = {
  kind: 'pull request, or merge request', ref: '#12, or !12', url: "the PR's address", title: 'its title', repo: 'owner/repo', site: 'GitHub or GitLab',
};
export const PROMPTS: Record<PromptKind, { label: string; initial: string; fields: Record<string, string>; after?: string }> = {
  pr: {
    label: 'Start a session',
    initial: "Let's look at this {kind}: {url}\n{ref} {title} ({branch} → {base})\nRead it with {read}.",
    fields: { ...COMMON, branch: 'its branch', base: 'the branch it merges into', read: 'the gh or glab commands that read it' },
    after: 'from a comment: the comment, quoted, and "Help me address it."; from code you selected: the code, quoted, for your question; from a failed check: how to read its log',
  },
  agent: {
    label: 'Review first',
    initial: "You are an adversarial code reviewer. Review this {kind} hard: find what will break. Look for bugs, wrong edge cases, race conditions, security problems, data loss, broken error handling, and risky changes without tests. No style nits, no praise, nothing you aren't confident about; at most 10 findings, the worst first. An empty list is fine.",
    fields: COMMON,
    after: 'the answer format lgtm reads (findings as JSON, each with its file and line), the description, the numbered diff and the changed files',
  },
  guide: {
    label: 'Learn your review guide',
    initial: "You keep a code reviewer's personal review guide, which an AI reviewer follows to look for what they look for. Below are the guide so far and reviews they wrote (the one they just finished, or their past ones): their comments, each with the code it's on. Update the guide from them: what they care about and flag, what they let pass, and when they block or only comment. Leave out how they word their comments (tone, length, terseness, questions or commands): the AI reviewer writes its own way, so drop anything like that already in the guide. Add what's new, sharpen what this confirms, change what it contradicts. Keep it general, with no detail that only fits one {kind}, and no names, links or secrets. Keep it under 200 lines, as a few headed lists, the most telling points first.",
    fields: COMMON,
    after: 'the answer format (the whole guide, in Markdown), the guide so far, and your comments in the review with the code they\'re on',
  },
};
export const promptTemplate = (k: PromptKind) => {
  try {
    return localStorage.getItem('claudePrompt.' + k) || PROMPTS[k].initial;
  } catch {
    return PROMPTS[k].initial;
  }
};
export const fillPrompt = (template: string, values: Record<string, string>) =>
  template
    .replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? values[k] : m))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
// The fill-ins every prompt has, for a PR (its address says GitHub or GitLab).
export function prFields(pr: { html_url: string; title: string; number?: number }, repo?: string) {
  const lab = repo ? gitlab(repo) : isMr(pr.html_url);
  return {
    kind: lab ? 'merge request' : 'pull request',
    site: lab ? 'GitLab' : 'GitHub',
    ref: pr.number != null ? `${lab ? '!' : '#'}${pr.number}` : '',
    url: pr.html_url,
    title: pr.title,
    repo: repo ?? '',
  };
}

// The agent's gh, and its pushes (git signed in through gh), act as LGTM's GitHub account, not gh's active one (another
// account signed in to gh, say).
// A gh command's prefix that runs it as LGTM's account ('' before LGTM knows it).
export const ghAs = () => (ghAccount() ? `GH_TOKEN=$(gh auth token --user ${ghAccount()}) ` : '');
const asMe = (url: string) => {
  const a = !isMr(url) && ghAccount();
  if (!a) return '';
  const t = ghAs().trim();
  return `Act on GitHub as @${a}, the account LGTM uses: put \`${t}\` in front of each \`gh\` command, and push with \`${t} git -c credential.helper= -c credential.helper='!gh auth git-credential' push\`.`;
};

type PrLike = { html_url: string; number: number; title: string; base: { ref: string }; head: { ref: string } };
export function prPrompt(pr: PrLike, repo: string): string {
  const read = gitlab(repo)
    ? `\`glab mr view ${pr.number} -R https://${repo} --comments\` and \`glab mr diff ${pr.number} -R https://${repo}\``
    : `\`gh pr view ${pr.number} --repo ${repo} --comments\` and \`gh pr diff ${pr.number} --repo ${repo}\``;
  return [fillPrompt(promptTemplate('pr'), { ...prFields(pr, repo), branch: pr.head.ref, base: pr.base.ref, read }), asMe(pr.html_url)].filter(Boolean).join('\n');
}

// A comment to address: the PR as "Claude Code session" puts it, then the comment.
export function commentPrompt(c: { author: string; text: string; url: string }, pr: PrLike, repo: string, at?: { path: string; line?: number | null }): string {
  const place = at ? ` on \`${at.path}${at.line ? `:${at.line}` : ''}\`` : '';
  return [prPrompt(pr, repo), `A review comment from @${c.author}${place}:`, quote(c.text), `Comment: ${c.url}\nHelp me address it.`].join('\n\n');
}


// "Fix" in the comment box (a line comment's suggested change): the lines commented on, rewritten by an agent from
// what the comment says so far, as the replacement lines alone.
export function fixPrompt(pr: { html_url: string; title: string }, path: string, from: number, to: number, lines: string, source: string | null, patch: string | undefined, comment: string): string {
  const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '\n(cut here for length)' : s);
  return [
    `You're helping someone review a pull request. They're commenting on ${from === to ? `line ${from}` : `lines ${from}-${to}`} of ${path} and want to suggest replacement code for exactly ${from === to ? 'that line' : 'those lines'}.`,
    comment.trim() ? 'Make the change their comment asks for.' : "Fix what's wrong with these lines (a bug, an unhandled case, a mistake); if nothing is, improve them the least you can.",
    "Answer with the replacement lines only: no code fences, no explanation, the file's indentation kept. They replace the lines below, all of them.",
    `PR: ${pr.html_url} (${pr.title})`,
    `The file now:\n${source == null ? '(not available)' : cut(source, 150_000)}`,
    `Its diff in this PR:\n${patch ? cut(patch, 100_000) : '(none)'}`,
    `The lines to replace:\n${lines}`,
    comment.trim() ? `Their comment so far:\n${comment.trim()}` : '',
  ].filter(Boolean).join('\n\n');
}

// An agent's answer comes back with its leading spaces trimmed: shifted right to where the lines it replaces start.
export function reindent(text: string, like: string) {
  const first = (t: string) => t.split('\n').find((l) => l.trim())?.match(/^[ \t]*/)![0] ?? '';
  const want = first(like);
  const add = text.trim() ? want.length - first(text).length : 0; // their first lines lined up
  return add > 0 ? text.split('\n').map((l) => (l.trim() ? want.slice(0, add) + l : l)).join('\n') : text;
}



// After a review of a PR a Claude Code session sent to lgtm: the outcome, as a message for that session.
export function reviewDonePrompt(
  pr: { html_url: string; number: number; title: string },
  event: 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT',
  body: string,
  comments: { path: string; line?: number; body: string }[],
): string {
  const verdict = { APPROVE: 'approved it', REQUEST_CHANGES: 'requested changes', COMMENT: 'commented' }[event];
  const list = comments.map((c) => `- \`${c.path}${c.line ? `:${c.line}` : ''}\`: ${c.body.replace(/\s+/g, ' ').trim().slice(0, 500)}`);
  const text = [
    `I reviewed ${pr.html_url} (${prFields(pr).ref} ${pr.title}) in lgtm and ${verdict}.`,
    body.trim() && `My summary:\n${quote(body, 1500)}`,
    list.length && `My comments (${list.length}):\n${list.join('\n')}`,
    list.length || event === 'REQUEST_CHANGES' ? 'Please address them, then tell me what changed.' : '',
    asMe(pr.html_url),
  ].filter(Boolean).join('\n\n');
  return text.length > 8000 ? text.slice(0, 7999) + '…' : text;
}

// New reviews on my PR, left for its session by itself (Settings → Coding agents): it reads them on GitHub and deals
// with them unasked.
export function newReviewsPrompt(pr: { html_url: string; title: string; number: number }, what: string[]): string {
  return [
    `New on ${pr.html_url} (${prFields(pr).ref} ${pr.title}): ${what.join('; ')}.`,
    "Read the new reviews and review comments, then without waiting for me: fix what they ask on the branch and push; reply in each thread with what you changed, or why you didn't; resolve the threads you addressed. Ask me only where a comment needs my decision.",
    asMe(pr.html_url),
  ].filter(Boolean).join('\n\n');
}

// My PR held up (the list's To fix), handed back to the session that wrote it: what's in the way, each with its
// details, to fix and push.
export function unblockPrompt(pr: { html_url: string; title: string; number?: number }, blockers: string[]): string {
  const text = [
    `My pull request ${pr.html_url} (${prFields(pr).ref} ${pr.title}) can't merge yet. lgtm shows it held up by:`,
    blockers.map((b) => `- ${b}`).join('\n'),
    "Fix what's yours to fix on its branch and push. If something isn't fixable from the code (a reviewer's call, a check that shouldn't run here), say so instead. Then tell me what changed.",
    asMe(pr.html_url),
  ].filter(Boolean).join('\n\n');
  return text.length > 12000 ? text.slice(0, 11999) + '…' : text;
}
