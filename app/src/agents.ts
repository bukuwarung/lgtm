// The coding agents lgtm works with, through their CLIs (signed in like gh and glab). Each one the CLI is installed for
// shows in Settings → Coding agents, where it can be switched off and given a model and effort. The automatic review
// uses the one Settings → Reviewing names; everything else (Review with…, a session) is picked each time.
//
// A new agent: its entry here (what lgtm says about it), in sessions.ts SESSIONS (how its sessions open), lgtm.mjs
// AGENT_CLIS and commands.rs PROVIDERS (how its CLI runs a prompt, where its skill and mod live), and its skill's text
// (app/<id>-skill.md).
import { useEffect, useState } from 'preact/hooks';
import { command, isDesktop, own } from './platform.ts';

export type AgentId = 'claude' | 'codex' | 'antigravity' | 'opencode' | 'grok' | 'kiro' | 'hermes' | 't3';
export const AGENTS: Record<AgentId, {
  name: string; // in lgtm's text
  short: string; // in a button
  models?: [string, string][]; // picked from; none, its CLI's own list (detected), else typed
  efforts: string[]; // the ones it takes, when its models don't say
  install: string;
  login: string;
  mark: string; // its official mark, a 24×24 path
  markTile?: boolean; // `mark` is a glyph (viewBox 15.5 37 94.4 57) set white on a black tile
  markImg?: string; // a full-colour mark (public/), drawn as an image instead
  color?: string; // the mark's colour; none, the text's
  noun: 'session' | 'conversation' | 'thread'; // what it calls one
  archives?: boolean; // its sessions can be archived from outside its app (Settings → Reviewing: once the PR's done)
  mod?: { what: string; install: string; does: string; version: string; update: string }; // lgtm-links, its link handling (in lgtm's repo: mods/); `does`: PR for the term; `version`: the one in mods/ (a test holds them equal)
  ready?: [string, string]; // what its status says when it's ready and when not (else signed in or not)
  warning?: [string, string]; // a risk in using it: in a word (its status), and in full (its settings)
  offAtFirst?: boolean; // switched off until you switch it on
  repoCopy?: false; // can't be kept to a copy of the repo: given the PR's text only, never asked to read the repo
  credits?: true; // counts credits, not tokens: no daily token limit for it
}> = {
  claude: {
    name: 'Claude Code',
    short: 'Claude',
    models: [['fable', 'Fable'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']],
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    install: 'curl -fsSL https://claude.ai/install.sh | bash',
    login: 'claude, then /login',
    // Claude's mark (Simple Icons, CC0) in its colour.
    mark: 'm4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z',
    color: '#d97757',
    noun: 'session',
    mod: { what: 'mod', install: 'claude plugin install lgtm-links --marketplace bukuwarung/lgtm', version: '0.6.0', update: 'claude plugin update lgtm-links@lgtm', does: 'An Open in LGTM button under replies that link a PR, /lgtm, and your reviews reaching the session by themselves.' },
  },
  codex: {
    name: 'Codex',
    markImg: '/codex-mark.svg', // the ChatGPT app's, as Codex's app now is
    short: 'Codex',
    efforts: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    install: 'brew install codex',
    login: 'codex login',
    noun: 'conversation',
    archives: true,
    mod: { what: 'plugin', install: 'codex plugin marketplace add bukuwarung/lgtm && codex plugin add lgtm-links@lgtm', version: '0.1.0', update: 'codex plugin marketplace upgrade lgtm && codex plugin add lgtm-links@lgtm', does: 'Your reviews and comments from LGTM reach the conversation on your next message, without “check lgtm”, and /lgtm opens its PR here.' },
    // Codex's mark (Lobe Icons, MIT).
    mark: 'M8.086.457a6.105 6.105 0 013.046-.415c1.333.153 2.521.72 3.564 1.7a.117.117 0 00.107.029c1.408-.346 2.762-.224 4.061.366l.063.03.154.076c1.357.703 2.33 1.77 2.918 3.198.278.679.418 1.388.421 2.126a5.655 5.655 0 01-.18 1.631.167.167 0 00.04.155 5.982 5.982 0 011.578 2.891c.385 1.901-.01 3.615-1.183 5.14l-.182.22a6.063 6.063 0 01-2.934 1.851.162.162 0 00-.108.102c-.255.736-.511 1.364-.987 1.992-1.199 1.582-2.962 2.462-4.948 2.451-1.583-.008-2.986-.587-4.21-1.736a.145.145 0 00-.14-.032c-.518.167-1.04.191-1.604.185a5.924 5.924 0 01-2.595-.622 6.058 6.058 0 01-2.146-1.781c-.203-.269-.404-.522-.551-.821a7.74 7.74 0 01-.495-1.283 6.11 6.11 0 01-.017-3.064.166.166 0 00.008-.074.115.115 0 00-.037-.064 5.958 5.958 0 01-1.38-2.202 5.196 5.196 0 01-.333-1.589 6.915 6.915 0 01.188-2.132c.45-1.484 1.309-2.648 2.577-3.493.282-.188.55-.334.802-.438.286-.12.573-.22.861-.304a.129.129 0 00.087-.087A6.016 6.016 0 015.635 2.31C6.315 1.464 7.132.846 8.086.457zm-.804 7.85a.848.848 0 00-1.473.842l1.694 2.965-1.688 2.848a.849.849 0 001.46.864l1.94-3.272a.849.849 0 00.007-.854l-1.94-3.393zm5.446 6.24a.849.849 0 000 1.695h4.848a.849.849 0 000-1.696h-4.848z',
  },
  antigravity: {
    name: 'Antigravity',
    short: 'Antigravity',
    efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    install: 'brew install --cask antigravity-cli',
    login: 'agy, then sign in',
    noun: 'conversation',
    // Antigravity's mark (its site's favicon), in full colour.
    markImg: '/antigravity-mark.svg',
    mark: 'M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z',
  },
  // OpenCode (the CLI) with the models it's signed in to (GitHub Copilot's, others) or its own free ones.
  opencode: {
    name: 'OpenCode',
    short: 'OpenCode',
    efforts: [],
    install: 'brew install opencode',
    login: 'opencode auth login',
    noun: 'session',
    markImg: '/opencode-mark.svg', // its site's mark
    mark: '',
  },
  // xAI's Grok CLI (Grok Build), signed in through Cursor.
  grok: {
    name: 'Grok',
    short: 'Grok',
    efforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    install: 'brew install --cask grok-build',
    login: 'grok login',
    noun: 'session',
    markImg: '/grok-mark.svg', // grok.com's mark
    mark: '',
  },
  // AWS's Kiro CLI, under an agent lgtm writes that reads only the folder it runs in.
  kiro: {
    name: 'Kiro',
    short: 'Kiro',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    install: 'brew install --cask kiro-cli',
    login: 'kiro-cli login',
    noun: 'session',
    markImg: '/kiro-mark.svg', // kiro.dev's mark
    mark: '',
    credits: true,
  },
  // Nous Research's Hermes Agent, with the provider and model set up in it (a local one too). It can't be kept to reading,
  // so it reads nothing: it reviews from the PR's text alone.
  hermes: {
    name: 'Hermes',
    short: 'Hermes',
    efforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    install: 'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash',
    login: 'hermes model',
    noun: 'session',
    markImg: '/hermes-mark.png', // its app's icon
    mark: '',
    ready: ['Set up', 'No model set up. From a terminal: hermes model'],
    repoCopy: false,
  },
  // T3 Code runs Claude Code and Codex in its threads, through its app's server (t3 thread start); a model is one of
  // theirs (claudeAgent/…, codex/…). It has no read-only mode.
  t3: {
    name: 'T3 Code',
    short: 'T3',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultrathink'],
    install: 'npm install -g t3',
    login: 'open the T3 Code app',
    noun: 'thread',
    // T3 Code's mark (its site's): T3 on a black tile, drawn in tags.tsx's AgentMark.
    mark: 'M33.4509 93V47.56H15.5309V37H64.3309V47.56H46.4109V93H33.4509ZM86.7253 93.96C82.832 93.96 78.9653 93.4533 75.1253 92.44C71.2853 91.3733 68.032 89.88 65.3653 87.96L70.4053 78.04C72.5386 79.5867 75.0186 80.8133 77.8453 81.72C80.672 82.6267 83.5253 83.08 86.4053 83.08C89.6586 83.08 92.2186 82.44 94.0853 81.16C95.952 79.88 96.8853 78.12 96.8853 75.88C96.8853 73.7467 96.0586 72.0667 94.4053 70.84C92.752 69.6133 90.0853 69 86.4053 69H80.4853V60.44L96.0853 42.76L97.5253 47.4H68.1653V37H107.365V45.4L91.8453 63.08L85.2853 59.32H89.0453C95.9253 59.32 101.125 60.8667 104.645 63.96C108.165 67.0533 109.925 71.0267 109.925 75.88C109.925 79.0267 109.099 81.9867 107.445 84.76C105.792 87.48 103.259 89.6933 99.8453 91.4C96.432 93.1067 92.0586 93.96 86.7253 93.96Z',
    markTile: true,
    ready: ['Running', 'Not running. Open the T3 Code app'],
    warning: ['Full access to this Mac', "T3 Code has no read-only mode: the agent in its thread can run commands and read any file on this Mac, and a PR's text could steer it to put what it reads (your gh token, SSH keys) into a review LGTM posts. The other agents here run locked down. Its threads go in a T3 Code project of LGTM's, and it never reads a copy of the repo."],
    offAtFirst: true,
    repoCopy: false,
  },
};
export const AGENT_IDS = Object.keys(AGENTS) as AgentId[];
// The agent a name in lgtm's text is (a review run keeps its agent's name).
export const agentIdOf = (name?: string) => AGENT_IDS.find((id) => AGENTS[id].name === name);

export const EFFORT_NAME: Record<string, string> = { ultrathink: 'Ultrathink', none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra' };

// Which CLIs are installed (their --version), asked once a launch, and the models their CLIs list.
type Model = { id: string; name: string; efforts: string[] };
export type Detected = { id: AgentId; version: string | null; models?: Model[] | null; auth?: { ok: boolean; plan?: string } | null; latest?: string | null }; // auth: signed in, and on what plan; latest: its newest release
let detected: Promise<Detected[]> | undefined;
let known: Detected[] | null = null;
export let detectedAt = 0; // when detection last answered (Settings: Checked … ago)
export const detectAgents = (fresh = false): Promise<Detected[]> => {
  if (fresh || !detected)
    detected = (isDesktop ? command<Detected[]>('agents') : fetch('/agents').then((r) => (r.ok ? r.json() : [])))
      .then((d: Detected[]) => (known = Array.isArray(d) ? d : []), () => (known = []))
      .finally(() => (detectedAt = Date.now()));
  return detected;
};

const read = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const write = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {}
  dispatchEvent(new Event('lgtm:agents-set'));
};
// On unless switched off (Settings), and installed.
export const agentOn = (id: AgentId) => (AGENTS[id].offAtFirst ? read(`agentOn.${id}`) === '1' : read(`agentOn.${id}`) !== '0') && !!known?.find((d) => d.id === id && d.version);
export const setAgentOn = (id: AgentId, on: boolean) => write(`agentOn.${id}`, on ? '1' : '0');
export const enabledAgents = () => AGENT_IDS.filter(agentOn);
// The models to pick from ([id, name]); none: typed.
export const modelsOf = (id: AgentId): [string, string][] | undefined =>
  AGENTS[id].models ?? known?.find((d) => d.id === id)?.models?.map((m) => [m.id, m.name]);
// The efforts a model takes (its own list, if its CLI gave one); for the default model, any of its models' (the CLI
// says no to one it doesn't take).
export const effortsOf = (id: AgentId, model: string): string[] => {
  const ms = known?.find((d) => d.id === id)?.models;
  if (!ms?.length) return AGENTS[id].efforts;
  const of = model ? ms.filter((m) => m.id === model) : ms;
  const set = new Set(of.flatMap((m) => m.efforts));
  return of.length ? AGENTS[id].efforts.filter((e) => set.has(e)) : AGENTS[id].efforts;
};
// Its newest release when that's newer than the one installed (Settings: Update), else null.
export const updateFor = (id: AgentId): string | null => {
  const d = known?.find((x) => x.id === id);
  if (!d?.version || !d.latest || read(own(`agentUpdatedFor.${id}`)) === d.latest) return null; // updated already, as far as its installer goes
  const [a, b] = [d.version, d.latest].map((v) => v.split(/[.-]/).map((n) => parseInt(n, 10) || 0));
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((b[i] ?? 0) !== (a[i] ?? 0)) return (b[i] ?? 0) > (a[i] ?? 0) ? d.latest : null;
  return null;
};
// Its CLI updated by its own update command. Its installer may not have the newest release yet (Homebrew follows npm
// by a while): that one isn't offered again.
export async function updateAgent(id: AgentId): Promise<void> {
  const latest = known?.find((x) => x.id === id)?.latest;
  if (isDesktop) await command('agent_update', { agent: id });
  else {
    const res = await fetch('/agent-update', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent: id }) });
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? "Couldn't update it");
  }
  if (latest)
    try {
      localStorage.setItem(own(`agentUpdatedFor.${id}`), latest);
    } catch {}
}

// T3 Code (its t3 CLI), where Claude Code and Codex sessions can start instead of in their own apps (Settings → Coding
// agents → Start sessions in T3 Code).
export const t3Installed = () => !!known?.find((d) => d.id === 't3' && d.version);
export const inT3 = (a: AgentId) => (a === 'claude' || a === 'codex') && t3Installed() && read(own('sessionsInT3')) === '1';
// Its model and effort (Settings → Coding agents); '' is the agent's own default.
export const agentModel = (id: AgentId) => read(`agentModel.${id}`) ?? '';
export const agentEffort = (id: AgentId) => read(`agentEffort.${id}`) ?? '';
export const setAgentModel = (id: AgentId, v: string) => write(`agentModel.${id}`, v);
export const setAgentEffort = (id: AgentId, v: string) => write(`agentEffort.${id}`, v);
// The automatic review's agent (Settings → Reviewing), else the first one on.
// The agents that review PRs automatically, in order: the first does it, the next when one fails or is out of quota
// (agentreview.ts). Settings → Reviewing; until set, the one picked before, then the others on.
export const autoAgents = (): AgentId[] => {
  const set = read('agentReviewOrder');
  const ids = set != null ? (set.split(',') as AgentId[]) : [read('agentReviewAgent') as AgentId, ...AGENT_IDS];
  return [...new Set(ids)].filter((a) => a in AGENTS && agentOn(a));
};
export const autoAgent = (): AgentId | null => autoAgents()[0] ?? enabledAgents()[0] ?? null;
// The agent a PR's fix is asked of when no session is linked (the list's pill): the first one on.
export const askAgent = (): AgentId | null => enabledAgents()[0] ?? null;

// The agents on, kept current as Settings changes them and once detection is in.
export function useAgents() {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = () => tick((x) => x + 1);
    void detectAgents().then(t);
    addEventListener('lgtm:agents-set', t);
    return () => removeEventListener('lgtm:agents-set', t);
  }, []);
  return { on: enabledAgents(), detected: known }; // detected null: still looking (none counts as on until then)
}

// A prompt through an agent's CLI, its model and effort as Settings has them: the answer's text. `onText`: the answer so
// far, each time more of it is written (Claude Code's and Antigravity's; Codex's comes whole).
// local: read the repo too, from a checkout of it on this machine at `sha` (lgtm.mjs reviewWorktree), with `input` as the
// prompt then; with none here, the plain one.
export type AgentLocal = { repo: string; sha: string; folder?: string; input: string };
// A kept session (Settings → Coding agents): its agent, its id, and where it ran (a review's copy of the repo).
export type AgentSession = { agent: AgentId; id: string; dir?: string; repo?: string; sha?: string };
// What one of its sessions is called: "Claude Code session", "Codex conversation".
export const place = (a: AgentId) => `${AGENTS[a].name} ${AGENTS[a].noun}`;
// onInfo: the repo files it opened there (relative; a skill as "skill: name"), when it read the repo, and its session,
// when `keep` keeps it.
export async function runAgent(input: string, id: AgentId, onText?: (soFar: string) => void, local?: AgentLocal, onInfo?: (i: { read?: string[]; session?: AgentSession; tokens?: number }) => void, keep = false): Promise<string> {
  await detectAgents();
  const model = agentModel(id) || undefined, agent = id;
  if (AGENTS[id].repoCopy === false) local = undefined;
  const effort = effortsOf(id, model ?? '').includes(agentEffort(id)) ? agentEffort(id) : undefined; // one the model takes
  let soFar = '', over = false;
  const more = (d: string) => !over && onText?.((soFar += d)); // a piece arriving after the answer is in: dropped
  try {
    if (isDesktop) {
      const { Channel } = await import('@tauri-apps/api/core');
      const onPiece = new Channel<string>(more);
      const r = await command<string | { text: string; read?: string[] | null; session?: AgentSession | null; tokens?: number }>('agent_text', { input, model, effort, agent, local: local ?? null, keep, onText: onPiece });
      if (typeof r === 'string') return r;
      onInfo?.({ read: r.read ?? undefined, session: r.session ?? undefined, tokens: r.tokens });
      return r.text;
    }
    // A line of JSON per piece ({d}), then the answer ({text}) or why not ({error}): lgtm.mjs /agent-text.
    const res = await fetch('/agent-text', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ input, model, effort, agent, local, keep }) });
    if (!res.ok || !res.body) throw new Error(res.statusText || `${AGENTS[id].name} failed`);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '', end: { text?: string; error?: string; read?: string[]; session?: AgentSession; tokens?: number } = {};
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      buf += r.value;
      for (let n; (n = buf.indexOf('\n')) >= 0; buf = buf.slice(n + 1)) {
        const m = JSON.parse(buf.slice(0, n));
        if (typeof m.d === 'string') more(m.d);
        else end = m;
      }
    }
    if (typeof end.text !== 'string') throw new Error(end.error ?? `${AGENTS[id].name} failed`);
    onInfo?.({ read: end.read, session: end.session, tokens: end.tokens });
    return end.text;
  } finally {
    over = true;
  }
}

// A kept session, resumed in Terminal where it ran (its copy of the repo made again there).
export async function openAgentSession(s: AgentSession, folder?: string): Promise<void> {
  if (isDesktop) return command('agent_session', { session: s, folder: folder ?? null });
  const res = await fetch('/agent-session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...s, folder }) });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "Couldn't open it");
}

// How much of its plan's limits an agent has used, each window with when it resets (lgtm.mjs agentUsage): mins 0 for
// the plan's own period. Claude Code's known once it has run here; Codex's and Grok's asked of them. Null: unknown.
export type Usage = { mins: number; used: number; resetsAt: number }[] | null;
// Asked again after 10 minutes (`fresh`: now), Codex's app server and Grok's usage being slow-ish to ask.
const usageSeen = new Map<AgentId, { at: number; u: Promise<Usage> }>();
export const agentUsage = (a: AgentId, fresh = false): Promise<Usage> => {
  const seen = usageSeen.get(a);
  if (!fresh && seen && seen.at > Date.now() - 10 * 60_000) return seen.u;
  const u = (isDesktop ? command<Usage>('agent_usage', { agent: a }) : fetch(`/agent-usage?agent=${a}`).then((r) => (r.ok ? r.json() : null))).catch(() => null);
  usageSeen.set(a, { at: Date.now(), u });
  return u;
};
// Until when an agent out of quota is out: its latest reset among the windows it has used up; null, none used up.
export const usedUpUntil = (u: Usage, now: number) => Math.max(0, ...(u ?? []).filter((w) => w.used >= 100 && w.resetsAt > now).map((w) => w.resetsAt)) || null;
// Its fullest window, in words: "28% of its 5-hour limit used, resets 3:30 PM".
export const usageText = (u: Usage, now = Date.now()) => {
  const w = (u ?? []).filter((x) => x.resetsAt > now).sort((a, b) => b.used - a.used)[0];
  if (!w) return '';
  const span = !w.mins ? 'plan' : w.mins === 10080 ? 'weekly' : w.mins % 1440 ? `${w.mins / 60}-hour` : `${w.mins / 1440}-day`;
  const at = new Date(w.resetsAt), soon = w.resetsAt - now < 20 * 3600_000;
  return `${w.used}% of its ${span === 'plan' ? 'plan' : `${span} limit`} used, resets ${soon ? at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : at.toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
};
