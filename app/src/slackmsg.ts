import { slackEscape, words } from './platform.ts';

// The messages lgtm sends on Slack, as templates you can change (Settings → Slack → Messages). {name} fills in a value;
// {@recipient} (who gets it; {@them}, its first name, too), {@author} and {@any-github-login} tag that person on Slack (the sender turns <@gh:…> into a Slack mention,
// through the Slack people mapping; someone it can't place stays @login).
export type SlackKind = 'review' | 'nudge' | 'ask' | 'askFor' | 'channel' | 'again' | 'qa';
// Each fill-in and what it becomes; {@login} tags anyone, by their login.
export const SLACK_FIELDS: Record<string, string> = {
  pr: 'the PR, linked', title: 'its title', url: 'its address', repo: 'owner/repo', number: 'its number', author: "its author's login",
  '@recipient': 'tags who gets it', '@author': 'tags the author',
};
export const SLACK_MESSAGES: Record<SlackKind, { label: string; note: string; initial: string; fields: Record<string, string> }> = {
  review: {
    label: 'After your review',
    note: 'To the author and assignees.',
    initial: '{verdict} {pr}{comments}\n{note}',
    fields: { verdict: 'Approved, Requested changes on, or Reviewed', comments: '" · 3 comments on PaymentService.kt, RetryPolicy.kt"', note: 'your review summary, quoted' },
  },
  nudge: {
    label: 'Nudge the reviewers',
    note: words('To the reviewers of your PR once it has waited a day or more.'),
    initial: "👋 Could you take a look at {pr}? It's been waiting for review for {days}.",
    fields: { days: '"2 days"' },
  },
  ask: {
    label: 'Ask for a review on your PR',
    note: 'You can still change it each time you ask.',
    initial: 'Hi! Could you review my PR when you have a moment? Thank you 🙏\n{pr}',
    fields: {},
  },
  askFor: {
    label: "Ask for a review on someone else's PR",
    note: words("When you add a reviewer to a PR that isn't yours. You can still change it each time you ask."),
    initial: 'Hi! Could you review this PR by {@author} when you have a moment? Thank you 🙏\n{pr}',
    fields: {},
  },
  channel: {
    label: 'Ask for review in a channel',
    note: words('In your review channel, naming each reviewer asked on the PR; you can still change it each time.'),
    initial: '{reviewers} could you review *{title}*{jira}? 🙏\n{pr}',
    fields: { reviewers: 'tags each reviewer asked', jira: '" (Jira: BUKU-123)", linked, from the title or branch' },
  },
  again: {
    label: 'Ask to look again',
    note: words('When you re-request a review on your PR. Leave it empty to send nothing.'),
    initial: 'Addressed your comments 🙏 Could you take another look at {pr}?',
    fields: {},
  },
  qa: {
    label: 'Ask QA to test',
    note: words('In the QA channel; you can still change it each time. <!subteam^ID> tags a Slack group (its ID: on Slack, the group → ⋯ → Copy group ID).'),
    initial: 'Need bandwidth to test: *{title}*{jira}\n*What changed:* {description}\nPR: {pr}',
    fields: { jira: '" (Jira: BUKU-123)", linked, from the title or branch', description: "the PR description's first paragraph" },
  },
};
// The PR description's first paragraph, as plain text for Slack: hidden <!-- comments -->, headings, images, quotes and
// tables out; a paragraph that only names Jira tickets skipped (the request links them); [text](url) as its text.
export function firstParagraph(body: string | null | undefined): string {
  const paras = (body ?? '').replace(/<!--[\s\S]*?-->/g, '').replace(/\r\n/g, '\n').split(/\n\s*\n/);
  const plain = (x: string) =>
    x.split('\n').filter((l) => !/^\s*(#{1,6}\s|!\[|<img\b|>|\||[-*_]{3,}\s*$)/.test(l)).join(' ').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').trim();
  const onlyTickets = (x: string) => /^(jira|tickets?)\b[:\s]*/i.test(x) || /^([A-Z][A-Z0-9]+-\d+[\s,;()]*)+$/.test(x);
  const p = paras.map(plain).find((x) => x && !onlyTickets(x)) ?? '';
  return p.length > 600 ? p.slice(0, 600).replace(/\s+\S*$/, '') + '…' : p;
}

// Where the QA request goes, unless Settings says another channel (#qa-task-requests).
export const QA_CHANNEL = 'https://bukuwarung.slack.com/archives/C0B8FLVRSCQ';

// A Slack status that says someone is away for now: out sick, vacation, out of office (OOO), any "… leave", or the
// emoji people set for those. One that has expired doesn't count.
const AWAY = /\b(out sick|sick|vacation|holiday|out of (the )?office|ooo|on leave|\w+ leave|cuti|day off|pto)\b/i;
const AWAY_EMOJI = new Set(['palm_tree', 'desert_island', 'beach_with_umbrella', 'airplane', 'face_with_thermometer', 'thermometer', 'sick', 'face_with_head_bandage', 'mask', 'pill', 'hospital', 'baby_bottle']);
export function isAway(s: { text: string; emoji: string; until: number; busy?: boolean } | null | undefined, now = Date.now()) {
  if (s?.busy) return true; // their GitHub/GitLab status says busy
  if (!s || (s.until && s.until * 1000 < now)) return false;
  return AWAY.test(s.text) || AWAY_EMOJI.has(s.emoji.replace(/:/g, ''));
}

// The weekend: Saturday and Sunday, or Friday and Saturday (Settings → PR list → Weekend), by weekday names' starts.
const WEEKENDS = { 'sat-sun': /^S/, 'fri-sat': /^(Fri|Sat)/ } as const;
export type Weekend = keyof typeof WEEKENDS;
const storedWeekend = (): Weekend => {
  try {
    return localStorage.getItem('weekend') === 'fri-sat' ? 'fri-sat' : 'sat-sun';
  } catch {
    return 'sat-sun';
  }
};
// A weekend day where they are. ponytail: one weekend for everyone, yours.
const weekendIn = (tz: string, at: Date | number) => WEEKENDS[storedWeekend()].test(new Date(at).toLocaleDateString('en-US', { timeZone: tz, weekday: 'short' }));

// How much of from → to (ms) fell on workdays in `tz` (yours when not given or unknown), and with `office` (minutes of
// the day, officeSpan) only within those hours: how long a review request really waited. ponytail: a day its clocks
// change is an hour off.
const dayParts = new Map<string, Intl.DateTimeFormat>();
export function workMs(from: number, to: number, tz?: string, office?: [number, number] | null, weekend: Weekend = storedWeekend()) {
  const key = tz ?? '';
  let f = dayParts.get(key);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
    } catch {
      f = new Intl.DateTimeFormat('en-US', { weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }); // a zone this browser doesn't know
    }
    dayParts.set(key, f);
  }
  let total = 0;
  for (let a = from; a < to; ) {
    const p = Object.fromEntries(f.formatToParts(a).map((x) => [x.type, x.value]));
    const midnight = a - ((+p.hour * 60 + +p.minute) * 60_000 + (a % 60_000)); // that day's start there
    const b = Math.min(to, midnight + 86_400_000);
    if (!WEEKENDS[weekend].test(p.weekday)) total += office ? Math.max(0, Math.min(b, midnight + office[1] * 60_000) - Math.max(a, midnight + office[0] * 60_000)) : b - a;
    a = b;
  }
  return total;
}
// Office hours as minutes of the day, from two "HH:MM" (Settings → PR list): null unless the first comes before the second.
export function officeSpan(from: string, to: string): [number, number] | null {
  const m = (s: string) => (/^\d\d:\d\d$/.test(s) ? +s.slice(0, 2) * 60 + +s.slice(3) : NaN);
  const [a, b] = [m(from), m(to)];
  return a < b ? [a, b] : null;
}

// Their local time, from their Slack time zone, when it's outside working hours there (before 8 am, from 7 pm, or the
// weekend) and your clock says otherwise: "11:40 pm for them", "Sat 10:00 am for them". '' when it isn't, or lgtm
// doesn't know.
export function lateFor(s: { tz?: string } | null | undefined, now = new Date()) {
  if (!s?.tz) return '';
  try {
    const at = (timeZone?: string) => now.toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const theirs = at(s.tz);
    const weekend = weekendIn(s.tz, now);
    if (theirs === at() || (!weekend && +theirs.slice(0, 2) >= 8 && +theirs.slice(0, 2) < 19)) return '';
    const day = weekend ? `${now.toLocaleDateString([], { timeZone: s.tz, weekday: 'short' })} ` : '';
    return `${day}${now.toLocaleTimeString([], { timeZone: s.tz, hour: 'numeric', minute: '2-digit' })} for them`;
  } catch {
    return ''; // a time zone this browser doesn't know
  }
}

// The next 9 am on a workday in their time zone (ms). ponytail: a night when their clocks change is an hour off.
export function morningFor(tz: string, now = Date.now()) {
  const [h, m] = new Date(now).toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).split(':').map(Number);
  let t = now - (now % 60_000) + (((9 * 60 - h * 60 - m + 1440) % 1440) || 1440) * 60_000;
  while (weekendIn(tz, t)) t += 86_400_000;
  return t;
}

// When that is, in words: "9 am their time", or "9 am Monday their time" when it isn't the next day's.
export const morningWords = (tz: string, at: number, now = Date.now()) =>
  `9 am${at - now > 86_400_000 ? ` ${new Date(at).toLocaleDateString([], { timeZone: tz, weekday: 'long' })}` : ''} their time`;

// Their clock beside yours: "2:48 pm there · GMT+5:30, 1h 30m behind you" ('' for a time zone this browser doesn't know).
// The offset, not the zone's city: Slack's Asia/Bangkok covers Jakarta too, Asia/Kolkata all of India.
export function zoneLine(tz: string, now = new Date()) {
  try {
    const wall = (timeZone?: string) => Date.parse(now.toLocaleString('sv-SE', { timeZone }).replace(' ', 'T') + 'Z');
    const diff = Math.round((wall(tz) - wall()) / 60_000);
    const time = now.toLocaleTimeString([], { timeZone: tz, hour: 'numeric', minute: '2-digit' });
    const city = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'shortOffset' }).formatToParts(now).find((x) => x.type === 'timeZoneName')!.value;
    const gap = [Math.floor(Math.abs(diff) / 60) && `${Math.floor(Math.abs(diff) / 60)}h`, Math.abs(diff) % 60 && `${Math.abs(diff) % 60}m`].filter(Boolean).join(' ');
    return `${time} there · ${city}, ${diff ? `${gap} ${diff < 0 ? 'behind' : 'ahead of'} you` : 'the same time as you'}`;
  } catch {
    return '';
  }
}

// Where someone's away status comes from, for a tooltip.
export const awayWhere = (s: { busy?: boolean } | null | undefined) => (s?.busy ? 'Busy' : 'Away on Slack');

// A status as words: "Vacation · until Thu, 6 Nov" (a time when it ends today).
export function statusText(s: { text: string; emoji: string; until: number }) {
  if (!s.until) return s.text || s.emoji;
  const d = new Date(s.until * 1000);
  const when = d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
  return `${s.text || s.emoji} · until ${when}`;
}


// Your wording, else lgtm's. Emptied, "again" sends nothing; the others fall back to lgtm's.
export const slackTemplate = (k: SlackKind) => {
  try {
    const mine = localStorage.getItem('slackMsg.' + k);
    return k === 'again' ? mine ?? SLACK_MESSAGES[k].initial : mine || SLACK_MESSAGES[k].initial;
  } catch {
    return SLACK_MESSAGES[k].initial;
  }
};

// The values every message can use, for a PR.
const gitlabHost = (repo: string) => (repo.split('/')[0].includes('.') ? repo.split('/')[0] : '');
export const prValues = (p: { repo: string; number: number; title: string; url: string; author: string }) => ({
  pr: `<${p.url}|${slackEscape(`${p.repo}${gitlabHost(p.repo) ? '!' : '#'}${p.number} ${p.title}`)}>`,
  title: slackEscape(p.title),
  url: p.url,
  repo: p.repo,
  number: String(p.number),
  author: p.author,
  authorKey: gitlabHost(p.repo) ? `${p.author}@${gitlabHost(p.repo)}` : p.author, // {@author}'s Slack-people key (personKey)
});

export function fillSlack(template: string, values: Record<string, string>): string {
  // "my PR" says "my MR" for a GitLab one (only that: the rest of your wording stays as written)
  return (values.repo && gitlabHost(values.repo) ? template.replace(/\bPR(s?)\b/g, 'MR$1').replace(/\bpull request/g, 'merge request') : template)
    .replace(/\{@([A-Za-z0-9-]{1,39})\}/g, (_, who: string) => `<@gh:${who === 'recipient' || who === 'them' ? '*' : who === 'author' ? values.authorKey ?? values.author : who}>`)
    .replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? values[k] : m))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// What a filled message looks like on Slack, for the previews: links as their text, tags as @login, :emoji: as images
// (the workspace's own first, then the standard ones by GitHub's names, which mostly match), *bold*, `code`, quoted
// lines.
export type SlackPart = { text: string } | { link: string } | { tag: string } | { emoji: string; src: string } | { bold: string } | { code: string };
export function slackParts(message: string, emoji: (name: string) => string | undefined): { quote: boolean; parts: SlackPart[] }[] {
  const unescape = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  return message.split('\n').map((line) => {
    const quote = line.startsWith('>');
    const parts: SlackPart[] = [];
    let last = 0;
    const body = quote ? line.slice(1) : line;
    for (const m of body.matchAll(/<!subteam\^\w+(?:\|@?([^>]+))?>|<([^>|]+)\|([^>]+)>|<@gh:([^>]+)>|:([a-z0-9_+'-]+):|`([^`]+)`|\*([^*\s][^*]*)\*/g)) {
      const src = m[5] ? emoji(m[5]) : undefined;
      if (m[5] && !src) continue; // not an emoji Slack knows here: left as text
      if (m.index! > last) parts.push({ text: unescape(body.slice(last, m.index)) });
      parts.push(
        m[0].startsWith('<!subteam') ? { tag: m[1] ?? 'group' }
        : m[2] ? { link: unescape(m[3]) }
        : m[4] ? { tag: m[4] === '*' ? 'recipient' : m[4] }
        : m[6] != null ? { code: unescape(m[6]) }
        : m[7] != null ? { bold: unescape(m[7]) }
        : { emoji: m[5], src: src! },
      );
      last = m.index! + m[0].length;
    }
    if (last < body.length) parts.push({ text: unescape(body.slice(last)) });
    return { quote, parts };
  });
}
