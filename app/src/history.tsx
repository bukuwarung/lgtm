import { useEffect, useState } from 'preact/hooks';
import { getMyReviews, type MyReview } from './github.ts';
import { copyText, duration, readSaved, readTime, repoLabel, useStoredFlag, useStoredValue } from './platform.ts';
import { officeSpan, workMs, type Weekend } from './slackmsg.ts';
import { Empty, Stats, Tg, Who } from './tags.tsx';

// While a page of PRs loads (this one, a person's): its shape, shimmering (style.css .sk). `face`: a picture by the title.
const SK = [78, 62, 88, 55, 70];
export function PageSkeleton({ title, face }: { title: string; face?: boolean }) {
  return (
    <div role="main" class="page history" aria-busy="true" aria-label={`Loading ${title}`}>
      <header class="person-h">
        {face && <span class="sk sk-face" />}
        <div class="sk-head">
          <span class="sk" style={{ width: '220px', height: '20px' }} />
          {face && <span class="sk" style={{ width: '160px' }} />}
        </div>
      </header>
      <span class="sk sk-sum" />
      {[4, 3].map((rows, s) => (
        <section>
          <span class="sk sk-h4" />
          {Array.from({ length: rows }, (_, k) => (
            <div class="history-row sk-row">
              <span class="sk sk-pill" style={{ width: '96px' }} />
              <span class="sk" style={{ width: `${SK[(k + s) % SK.length]}%`, height: '12px' }} />
              <span class="sk sk-meta" style={{ width: `${SK[(k + s + 2) % SK.length] - 20}%` }} />
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

// Your reviews of the last 30 days (#/history): a summary line, then each day's, to read back or paste in a standup.
const VERDICT: Record<string, [string, string]> = { APPROVED: ['approved', 'Approved'], CHANGES_REQUESTED: ['changes', 'Requested changes'], COMMENTED: ['reply', 'Commented'], DISMISSED: ['dismissed', 'Dismissed'], REVOKED: ['revoked', 'Revoked approval'] };
const hours = duration; // platform.ts: how LGTM writes a length of time
const day = (iso: string) => new Date(iso).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' });

// How long a review came after the ask (MyReview.wait), weekends left out, and with Settings → PR list → Office hours
// all but those hours of a workday; in `tz` (their Slack time zone), else yours. And how the stat's tooltip says so.
export function useWaitOf(tz?: string) {
  const [on] = useStoredFlag('officeHours', false);
  const [from] = useStoredValue('officeFrom', '09:00');
  const [to] = useStoredValue('officeTo', '18:00');
  const [weekend] = useStoredValue('weekend', 'sat-sun');
  const office = on ? officeSpan(from, to) : null;
  const waitOf = (r: MyReview) => (r.wait ? workMs(Date.parse(r.wait[0]), Date.parse(r.wait[1]), tz, office, weekend as Weekend) : undefined);
  const median = (list: MyReview[]) => {
    const waits = list.flatMap((r) => (r.wait ? [waitOf(r)!] : [])).sort((a, b) => a - b);
    return waits.length ? waits[Math.floor(waits.length / 2)] : null;
  };
  return { waitOf, median, counted: office ? `office hours (${from}–${to}) of workdays` : 'weekends not counted' };
}

export function History() {
  const { waitOf, median: medianOf, counted } = useWaitOf();
  const [list, setList] = useState<MyReview[] | string | null>(null);
  const [copied, setCopied] = useState(false);
  const [tries, setTries] = useState(0);
  useEffect(() => void getMyReviews(30).then(setList, (e) => setList(e.message)), [tries]);
  if (list === null) return <PageSkeleton title="your reviews" />;
  if (typeof list === 'string') return <div role="main" class="page history"><h2>Your reviews this month</h2><Empty tone="err" action={['Retry', () => (setList(null), setTries((t) => t + 1))]}>{list}</Empty></div>;
  const count = (s: string) => list.filter((r) => r.state === s).length;
  const median = medianOf(list);
  let summary = [
    `${list.length} review${list.length === 1 ? '' : 's'}`,
    count('APPROVED') && `${count('APPROVED')} approved`,
    count('CHANGES_REQUESTED') && `${count('CHANGES_REQUESTED')} with changes requested`,
    count('COMMENTED') && `${count('COMMENTED')} commented`,
    median != null && `typically ${hours(median)} after being asked`,
  ].filter(Boolean).join(' · ');
  // Lines lgtm kept out of sight in each PR (readSaved: as it stood at your latest review), on that review's row.
  const saved = readSaved();
  const keptOn = new Map<MyReview, number>();
  const seen = new Set<string>();
  for (const r of list) {
    const k = `${r.repo}#${r.number}`;
    if (saved[k] && !seen.has(k)) keptOn.set(r, saved[k]);
    seen.add(k);
  }
  const kept = [...keptOn.values()].reduce((a, b) => a + b, 0);
  if (kept) summary += ` · LGTM kept ${kept.toLocaleString()} lines (about ${readTime(kept)} of reading) out of your way`;
  const days = [...new Set(list.map((r) => day(r.at)))];
  const copy = () =>
    copyText([`Reviews in the last 30 days: ${summary}`, ...list.map((r) => `- ${VERDICT[r.state][1]}: ${r.title} (${r.repo}#${r.number}) ${r.url}`)].join('\n'))
      .then(() => setCopied(true), () => {});
  return (
    <div role="main" class="page history">
      <h2>Your reviews this month</h2>
      {list.length > 0 && (
        <Stats cols={4} items={[
          { n: list.length, label: `Review${list.length === 1 ? '' : 's'}` },
          { n: count('APPROVED'), label: 'Approved', tone: 'ok' },
          { n: count('CHANGES_REQUESTED'), label: 'Changes requested' },
          { n: median != null ? hours(median) : '–', label: 'Typical response', title: `How long after being asked you typically reviewed (the median), ${counted}` },
        ]} />
      )}
      <p class="history-sum">
        {list.length ? (kept ? `LGTM kept ${kept.toLocaleString()} lines (about ${readTime(kept)} of reading) out of your way.` : '') : 'No reviews in the last 30 days.'}
        {list.length > 0 && <button class="link" onClick={copy}>{copied ? 'Copied' : 'Copy as text'}</button>}
      </p>
      {days.map((d) => (
        <section>
          <h4>{d}</h4>
          {list.filter((r) => day(r.at) === d).map((r) => (
            <a class="history-row" href={`#/${r.repo}/pull/${r.number}`}>
              <span class={`ix-meta v-${r.state}`}><Tg i={VERDICT[r.state][0]} t={VERDICT[r.state][1]} /></span>
              <b>{r.title}</b>
              <small>{repoLabel(r.repo)}#{r.number} · <Who login={r.author} />{r.wait ? ` · ${hours(waitOf(r)!)} after you were asked` : ''}{keptOn.has(r) ? ` · ${keptOn.get(r)!.toLocaleString()} lines kept out of your way` : ''} <span class="nw">· {new Date(r.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span></small>
            </a>
          ))}
        </section>
      ))}
    </div>
  );
}
