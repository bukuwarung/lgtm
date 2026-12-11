// Each coding agent's sessions as lgtm opens them: a new one with a prompt (Ask in a session, a fix, a conflict), back
// to the one a PR is linked to with a message left for it, and archived once its PR is done. A new agent: its entry in
// AGENTS (agents.ts) and one in SESSIONS here.
import { AGENT_IDS, AGENTS, inT3, openAgentSession, place, t3Installed, type AgentId } from './agents.ts';
import { agentSkill, archiveSession, claudeFolder, claudeSessionState, type SessionState, copyText, leaveForSession, linkedSession, linkNewClaude, openAppLink, own, repoLabel } from './platform.ts';
import { claudeNewLink } from './prompts.ts';

type Sessions = {
  start: (prompt: string, folder?: string) => Promise<unknown>; // a new one with the prompt, in the repo's folder if it takes one; a string: what it did instead
  open: (id: string, message: boolean) => Promise<string | void>; // an existing one; a note when it did something else instead
  linksNew?: boolean; // a new one is linked to its PR once the agent's app records it (linkNewClaude); else once its skill sends the PR back
  state?: (id: string) => Promise<SessionState>; // its title and what it's doing (working, waiting for you), when its app says
};
const SESSIONS: Record<AgentId, Sessions> = {
  // In the Claude app (a CLI session: its resume command, copied).
  claude: {
    start: (prompt, folder) => openAppLink(claudeNewLink(prompt, folder)),
    open: async (id, message) => {
      const local = id.startsWith('local_') ? id : (await claudeSessionState(id).catch(() => null))?.id;
      if (local) return void (await openAppLink(`claude://code/continue?session=${encodeURIComponent(local)}`));
      await copyText(`claude --resume ${id}${message ? " 'check lgtm'" : ''}`).catch(() => {});
      return 'Copied the command to resume it: paste it in Terminal';
    },
    linksNew: true,
    state: claudeSessionState,
  },
  // In the ChatGPT app.
  codex: {
    start: (prompt) => openAppLink(`codex://threads/new?prompt=${encodeURIComponent(prompt)}`),
    open: (id) => openAppLink(`codex://threads/${encodeURIComponent(id)}`),
  },
  // In the Antigravity app: a new one drafted there for you to send, in the project named as the repo's folder. It has
  // no link to one conversation: the app opens on its list.
  antigravity: {
    start: (prompt, folder) => openAppLink(`antigravity://open?prompt=${encodeURIComponent(prompt)}${folder ? `&project=${encodeURIComponent(folder.split('/').pop()!)}` : ''}`),
    open: () => openAppLink('antigravity://open'),
  },
  // CLIs alone, with no app to open a new one in: the prompt copied, to paste in it in Terminal; a kept one opens there.
  opencode: {
    start: (prompt, folder) => copyText(prompt).then(() => `Copied the prompt: run \`opencode\`${folder ? ` in ${folder}` : ''} in Terminal and paste it`),
    open: (id) => openAgentSession({ agent: 'opencode', id }),
  },
  grok: {
    start: (prompt, folder) => copyText(prompt).then(() => `Copied the prompt: run \`grok\`${folder ? ` in ${folder}` : ''} in Terminal and paste it`),
    open: (id) => openAgentSession({ agent: 'grok', id }),
  },
  kiro: {
    start: (prompt, folder) => copyText(prompt).then(() => `Copied the prompt: run \`kiro-cli\`${folder ? ` in ${folder}` : ''} in Terminal and paste it`),
    open: (id) => openAgentSession({ agent: 'kiro', id }),
  },
  hermes: {
    start: (prompt) => copyText(prompt).then(() => 'Copied the prompt: run `hermes` in Terminal and paste it'),
    open: (id) => openAgentSession({ agent: 'hermes', id }),
  },
  // In the T3 Code app (a thread, by its link: the server's AGENT_CLIS.t3.appResume).
  t3: {
    start: (prompt) => openAppLink(`t3code://new?prompt=${encodeURIComponent(prompt.slice(0, 8000))}`),
    open: (id) => openAgentSession({ agent: 't3', id }),
  },
};

// A linked session's title and state, every 10 seconds on the PR (null: its app doesn't say).
export const sessionState = (agent: AgentId, id: string): Promise<SessionState> => SESSIONS[agent].state?.(id) ?? Promise.resolve(null);

// A new session of agent `a` on a PR, with the prompt: linked to the PR when its agent's app says which it is. What it did.
// In T3 Code (inT3): a draft there for you to send, in the PR's thread or on its branch, else in the repo's project
// (its prompt links: 8,000 characters at most; a longer prompt starts where it would without T3 Code).
export async function startSession(a: AgentId, prompt: string, repo: string, pr?: { n: number; url: string }): Promise<string> {
  if ((a === 't3' || inT3(a)) && prompt.length <= 8000) {
    const where = pr ? `pr=${encodeURIComponent(pr.url)}` : `repo=${encodeURIComponent(repo.split('/').length > 2 ? `https://${repo}` : repo)}`;
    await openAppLink(`t3code://new?prompt=${encodeURIComponent(prompt)}${a === 't3' ? '' : `&provider=${a}`}&${where}`);
    return a === 't3' ? 'Drafted in T3 Code: send it there' : `Drafted in T3 Code for ${AGENTS[a].name}: send it there`;
  }
  const did = await SESSIONS[a].start(prompt, claudeFolder(repo));
  if (pr && SESSIONS[a].linksNew) linkNewClaude(repo, pr.n, pr.url);
  return typeof did === 'string' ? did : `Asked in a new ${place(a)}`;
}

// Back to a session, with a message if there is one: the message is left for it (the user says "check lgtm" there;
// copied to paste if that fails), then the session opens. Says what it did.
export async function backToSession(id: string, message = '', agent: AgentId = 'claude'): Promise<string> {
  // One that runs in T3 Code (its skill said its thread): that thread, the message drafted in it to send.
  const t3 = t3Installed() && t3ThreadOf(id);
  if (t3 && message.length <= 8000) {
    await openAppLink(`t3code://threads/${t3}${message ? `?prompt=${encodeURIComponent(message)}` : ''}`);
    return message ? 'Drafted in its T3 Code thread: send it there' : '';
  }
  let note = '';
  if (message)
    note = await leaveForSession(id, message).then(
      () => `Left for the ${AGENTS[agent].noun}: say “check lgtm” there`,
      async () => (await copyText(message).catch(() => {}), `Copied: paste it in the ${AGENTS[agent].noun} (⌘V)`),
    );
  return (await SESSIONS[agent].open(id, !!message)) ?? note;
}

// The T3 Code thread a session runs in ("<environment>/<thread>"), as its skill said when it sent its PR (?t3=).
const T3_THREAD = /^[\w-]{8,64}\/[\w:.-]{4,160}$/;
export const t3ThreadOf = (id: string) => {
  const t = localStorage.getItem(own(`t3Thread:${id}`));
  return t && T3_THREAD.test(t) ? t.split('/').map(encodeURIComponent).join('/') : null;
};
export function linkT3Thread(id: string, thread: string) {
  if (T3_THREAD.test(thread))
    try {
      localStorage.setItem(own(`t3Thread:${id}`), thread);
    } catch {}
}

// The installed skills, kept the same as this lgtm's (after an update), without asking: only the ones installed.
export async function keepSkillCurrent() {
  for (const agent of AGENT_IDS) {
    const s = await agentSkill(false, agent).catch(() => null);
    if (s?.installed && !s.current) await agentSkill(true, agent).catch(() => {});
  }
}

// A PR's session, done with once the PR is approved or merged: archived (Settings → Reviewing) when its agent can be
// asked to, once, with an Undo in the toast. True when it was one to archive.
export function archiveLinked(repo: string, n: number): boolean {
  const l = linkedSession(repo, n);
  if (!l || !AGENTS[l.agent ?? 'claude']?.archives || l.archived || localStorage.getItem(own('archiveOnApprove')) === '0') return false;
  const k = `${repoLabel(repo)}#${n}`, what = place(l.agent ?? 'claude');
  const mark = (archived: boolean) => {
    try {
      localStorage.setItem(own(`claudeFrom:${repo}#${n}`), JSON.stringify({ ...l, archived }));
    } catch {}
  };
  const say = (text: string, action?: [string, () => void]) => dispatchEvent(new CustomEvent('lgtm:toast', { detail: { text, action } }));
  mark(true);
  void archiveSession(l.id, false, l.agent).then(
    () => say(`${k}: its ${what} is archived.`, ['Undo', () => void archiveSession(l.id, true, l.agent).then(() => say('Unarchived.'), (e) => say(`Couldn't unarchive it: ${e.message}`))]),
    (e) => (mark(false), say(`Couldn't archive ${k}'s ${what}: ${e.message}`)),
  );
  return true;
}
