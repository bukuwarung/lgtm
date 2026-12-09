// Your review guide (Settings → Coding agents): what you look for in a review and how you write your comments, kept
// by your coding agent from your own reviews. After each review you send, the agent reads your comments in it (with
// the code each is on) and rewrites the guide; the agent reviews (agentreview.ts) follow it, so their findings read
// like yours. Kept on this Mac, per account (platform.ts own), and yours to edit.
import { AGENTS, autoAgent, runAgent } from './agents.ts';
import { own } from './platform.ts';
import { fillPrompt, prFields, promptTemplate } from './prompts.ts';

export type GuideNote = { path?: string; line?: number; code?: string; body: string; replyTo?: string };
const get = (k: string) => {
  try {
    return localStorage.getItem(own(k)) ?? '';
  } catch {
    return '';
  }
};
export const guideOn = () => get('learnReviewGuide') === '1';
export const reviewGuide = () => (guideOn() ? get('reviewGuide').trim() : '');

// One at a time, in the order the reviews went (each starts from the guide the last one left).
let turn: Promise<unknown> = Promise.resolve();
export function learnFromReview(pr: { html_url: string; title: string; number: number }, repo: string, event: string, body: string, notes: GuideNote[]) {
  // Yours only: an agent's findings (🤖) you sent on aren't how you write.
  const mine = notes.filter((n) => n.body.trim() && !n.body.trimStart().startsWith('🤖'));
  const said = body.trim() && !body.trimStart().startsWith('🤖') ? body.trim() : '';
  const agent = autoAgent();
  if (!agent || (!mine.length && !said)) return; // nothing said: nothing to learn from
  const run = turn.then(async () => {
    const was = get('reviewGuide').trim();
    const review = [
      `Their review of ${prFields(pr, repo).ref} ${pr.title} (${pr.html_url}): ${event === 'APPROVE' ? 'approved' : event === 'REQUEST_CHANGES' ? 'changes requested' : 'commented'}.`,
      said && `Their summary:\n${said}`,
      ...mine.map((n) =>
        [
          `--- ${n.path ?? '(the whole PR)'}${n.line ? `:${n.line}` : ''}`,
          n.code && `The code it's on:\n${n.code}`,
          n.replyTo && `In reply to:\n${n.replyTo.slice(0, 600)}`,
          `Their comment:\n${n.body}`,
        ].filter(Boolean).join('\n'),
      ),
    ].filter(Boolean).join('\n\n');
    const input = [
      fillPrompt(promptTemplate('guide'), prFields(pr, repo)), // yours to change (Settings → Coding agents → Prompts)
      'Answer with the whole guide in Markdown and nothing else: no prose around it, no code fence. If this review adds nothing, answer with the guide as it is.',
      `The guide so far:\n${was || '(empty: this is the first review it learns from)'}`,
      review.slice(0, 60_000),
    ].join('\n\n');
    const text = (await runAgent(input, agent)).trim().replace(/^```(?:markdown|md)?\n([\s\S]*)\n```$/, '$1').trim();
    if (!text) throw new Error(`${AGENTS[agent].name} answered nothing`);
    localStorage.setItem(own('reviewGuide'), text);
    localStorage.setItem(own('reviewGuideFrom'), JSON.stringify({ at: Date.now(), pr: `${repo}#${pr.number}`, by: AGENTS[agent].name }));
    dispatchEvent(new CustomEvent('lgtm:pref', { detail: 'reviewGuide' }));
    return text !== was;
  });
  turn = run.catch(() => {});
  const say = (text: string) => dispatchEvent(new CustomEvent('lgtm:toast', { detail: { text, ms: 5000 } }));
  run.then(
    (changed) => say(changed ? `Your review guide learnt from this review (Settings → Coding agents)` : 'Your review guide had nothing to add from this review'),
    (e: Error) => say(`Couldn't update your review guide: ${e.message}`),
  );
}
