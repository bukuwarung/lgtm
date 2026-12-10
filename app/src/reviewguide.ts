// Your review guide (Settings → Coding agents): what you look for in a review and what you let pass (not how you word it), kept
// by your coding agent from your own reviews. After each review you send, the agent reads your comments in it (with
// the code each is on) and rewrites the guide; it can also learn from your past reviews at once (learnFromHistory). The
// agent reviews (agentreview.ts) follow it, so they flag what you would. Kept on this Mac, per account
// (platform.ts own), and yours to edit.
import { AGENTS, autoAgent, detectAgents, runAgent } from './agents.ts';
import { getPastReviews } from './github.ts';
import { getLabPastReviews } from './gitlab.ts';
import { glabAccounts, own, recordError, saveGuideFile } from './platform.ts';
import { fillPrompt, prFields, promptTemplate } from './prompts.ts';

export type GuideNote = { path?: string; line?: number; code?: string; body: string; replyTo?: string };
export type GuideReview = { at?: string; repo: string; pr: { html_url: string; title: string; number: number }; event: string; body: string; notes: GuideNote[] };
const get = (k: string) => {
  try {
    return localStorage.getItem(own(k)) ?? '';
  } catch {
    return '';
  }
};
export const guideOn = () => get('learnReviewGuide') === '1';
export const reviewGuide = () => (guideOn() ? get('reviewGuide').trim() : '');
// The guide as a file too (~/.config/lgtm/review-guide.md), so Claude Code and Codex follow it in any review: their
// lgtm-review skill says so. Written when the guide, its switch or the account changes (main.tsx); gone while it's off.
export const syncGuideFile = () => void saveGuideFile(reviewGuide()).catch((e: Error) => recordError(`Review guide file: ${e.message}`));

// What's yours to learn from: not an agent's findings you sent on (🤖), nor lgtm's own words under your name ("Fixed in
// abc1234" replies). Each review as the agent reads it; empty when nothing of yours is left in it.
const NOT_MINE = /^\s*(🤖|Fixed in [0-9a-f]{7,40}\b)/u;
export function asText(r: GuideReview) {
  const notes = r.notes.filter((n) => n.body.trim() && !NOT_MINE.test(n.body));
  const said = r.body.trim() && !NOT_MINE.test(r.body) ? r.body.trim() : '';
  if (!notes.length && !said) return '';
  return [
    `=== ${r.repo}${prFields(r.pr, r.repo).ref} ${r.pr.title}: ${r.event === 'APPROVE' ? 'approved' : r.event === 'REQUEST_CHANGES' ? 'changes requested' : 'commented'}`,
    said && `Their summary:\n${said}`,
    ...notes.map((n) =>
      [`--- ${n.path ?? '(the whole PR)'}${n.line ? `:${n.line}` : ''}`, n.code && `The code it's on:\n${n.code}`, n.replyTo && `In reply to:\n${n.replyTo.slice(0, 600)}`, `Their comment:\n${n.body}`].filter(Boolean).join('\n'),
    ),
  ].filter(Boolean).join('\n\n');
}

// One at a time, in order (each starts from the guide the last one left). The number of reviews it learnt from, and
// whether the guide changed.
let turn: Promise<unknown> = Promise.resolve();
function learn(reviews: GuideReview[], fields: Record<string, string>): Promise<{ reviews: number; changed: boolean }> {
  const agent = autoAgent();
  if (!agent) return Promise.reject(new Error('No coding agent is on (Settings → Coding agents)'));
  let room = 80_000; // newest first, while there's room
  const texts = reviews.map(asText).filter((t) => t && (room -= t.length) > 0);
  if (!texts.length) return Promise.resolve({ reviews: 0, changed: false });
  const run = turn.then(async () => {
    const was = get('reviewGuide').trim();
    const input = [
      fillPrompt(promptTemplate('guide'), fields), // yours to change (Settings → Coding agents → Prompts)
      'Answer with the whole guide in Markdown and nothing else: no prose around it, no code fence. If these reviews add nothing, answer with the guide as it is.',
      `The guide so far:\n${was || '(empty: these are the first reviews it learns from)'}`,
      texts.length > 1 ? `${texts.length} of their reviews, newest first:\n\n${texts.join('\n\n')}` : texts[0],
    ].join('\n\n');
    const text = (await runAgent(input, agent)).trim().replace(/^```(?:markdown|md)?\n([\s\S]*)\n```$/, '$1').trim();
    if (!text) throw new Error(`${AGENTS[agent].name} answered nothing`);
    if (text !== was) localStorage.setItem(own('reviewGuidePrev'), was); // for Settings' What changed and Undo
    localStorage.setItem(own('reviewGuide'), text);
    localStorage.setItem(own('reviewGuideFrom'), JSON.stringify({ at: Date.now(), pr: reviews.length > 1 ? `${texts.length} past reviews` : `${reviews[0].repo}${prFields(reviews[0].pr, reviews[0].repo).ref}`, by: AGENTS[agent].name }));
    dispatchEvent(new CustomEvent('lgtm:pref', { detail: 'reviewGuide' }));
    dispatchEvent(new CustomEvent('lgtm:pref', { detail: 'reviewGuidePrev' }));
    return { reviews: texts.length, changed: text !== was };
  });
  turn = run.catch(() => {});
  return run;
}

// Settings opens What changed when it's next shown (the message's See what changed).
export let showGuideChange = false;
export const seenGuideChange = () => void (showGuideChange = false);
const seeChange = ['See what changed', () => ((showGuideChange = true), (location.hash = '#/settings'), dispatchEvent(new Event('lgtm:guide-change')))] as const;
const say = (text: string, changed = false) => dispatchEvent(new CustomEvent('lgtm:toast', { detail: { text, ms: changed ? 10000 : 5000, ...(changed ? { action: seeChange } : {}) } }));

// A review you just sent (review.tsx submit).
export function learnFromReview(pr: GuideReview['pr'], repo: string, event: string, body: string, notes: GuideNote[]) {
  if (!autoAgent()) return;
  learn([{ repo, pr, event, body, notes }], prFields(pr, repo)).then(
    (r) => r.reviews && say(r.changed ? 'Your review guide learnt from this review' : 'Your review guide had nothing to add from this review', r.changed),
    (e: Error) => say(`Couldn't update your review guide: ${e.message}`),
  );
}

const HISTORY = { kind: 'pull request', site: 'GitHub', ref: '', url: '', title: '', repo: '' };

// Reviews you sent on github.com since the guide last learnt (those sent here it learnt from as they went): on launch,
// a message offers to learn from them; nothing is learnt unless you say. Offered once for the same reviews.
export async function offerCatchUp() {
  if (!guideOn()) return;
  const from = ((v) => { try { return JSON.parse(v) as { at: number } | null; } catch { return null; } })(get('reviewGuideFrom'));
  if (!from?.at) return; // nothing learnt yet: Settings' Learn from your past reviews
  await detectAgents();
  if (!autoAgent()) return;
  const since = new Date(from.at).toISOString();
  const fresh = (await getPastReviews(30)).filter((r) => (r.at ?? '') > since && asText(r));
  if (!fresh.length || get('reviewGuideOffered') === fresh[0].at) return;
  localStorage.setItem(own('reviewGuideOffered'), fresh[0].at!);
  const n = fresh.length;
  const run = () => learn(fresh, HISTORY).then(
    (r) => say(r.changed ? `Your review guide learnt from ${r.reviews} review${r.reviews > 1 ? 's' : ''} you sent on GitHub` : 'Your review guide had nothing to add from them', r.changed),
    (e: Error) => say(`Couldn't update your review guide: ${e.message}`),
  );
  dispatchEvent(new CustomEvent('lgtm:toast', { detail: { text: `${n} review${n > 1 ? 's' : ''} you sent on GitHub since your guide last learnt`, action: ['Learn from them', run], ms: 30000 } }));
}

// Your past reviews, at once (Settings' button, or ⌘K), newest first: on GitHub the last year's, up to 200; on each
// GitLab you're signed in to, your comments on others' MRs of the last year (up to 300). What one of them couldn't read
// is said, the rest learnt from.
export async function learnFromHistory(): Promise<string> {
  const failed: string[] = [];
  const read = <T,>(site: string, p: Promise<T[]>) => p.catch((e: Error) => (failed.push(`${site}: ${e.message}`), [] as T[]));
  const hosts = (await glabAccounts()).map((a) => a.host);
  const all = (await Promise.all([read('GitHub', getPastReviews()), ...hosts.map((h) => read(h, getLabPastReviews(h)))])).flat();
  if (!all.length && failed.length) throw new Error(failed.join('; '));
  const past = all.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
  const r = await learn(past, { ...HISTORY, kind: hosts.length ? 'pull or merge request' : 'pull request', site: hosts.length ? 'GitHub or GitLab' : 'GitHub' });
  const text = (!r.reviews ? 'No past reviews with comments of yours to learn from' : `Your review guide learnt from ${r.reviews} past review${r.reviews > 1 ? 's' : ''}${r.changed ? '' : ' (nothing new)'}`) + (failed.length ? `. Couldn't read ${failed.join('; ')}` : '');
  say(text, r.changed);
  return text;
}
