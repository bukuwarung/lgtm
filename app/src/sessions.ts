// Each coding agent's sessions as lgtm opens them: a new one with a prompt (Ask in a session, a fix, a conflict), back
// to the one a PR is linked to with a message left for it, and archived once its PR is done. A new agent: its entry in
// AGENTS (agents.ts) and one in SESSIONS here.
import { AGENT_IDS, AGENTS, place, type AgentId } from './agents.ts';
import { agentSkill, archiveSession, claudeFolder, claudeSessionState, type SessionState, copyText, leaveForSession, linkedSession, linkNewClaude, openAppLink, own, repoLabel } from './platform.ts';
import { claudeNewLink } from './prompts.ts';

type Sessions = {
  start: (prompt: string, folder?: string) => Promise<unknown>; // a new one with the prompt, in the repo's folder if it takes one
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
};

// A linked session's title and state, every 10 seconds on the PR (null: its app doesn't say).
export const sessionState = (agent: AgentId, id: string): Promise<SessionState> => SESSIONS[agent].state?.(id) ?? Promise.resolve(null);

// A new session of agent `a` on a PR, with the prompt: linked to the PR when its agent's app says which it is. What it did.
export async function startSession(a: AgentId, prompt: string, repo: string, pr?: { n: number; url: string }): Promise<string> {
  await SESSIONS[a].start(prompt, claudeFolder(repo));
  if (pr && SESSIONS[a].linksNew) linkNewClaude(repo, pr.n, pr.url);
  return `Asked in a new ${place(a)}`;
}

// Back to a session, with a message if there is one: the message is left for it (the user says "check lgtm" there;
// copied to paste if that fails), then the session opens. Says what it did.
export async function backToSession(id: string, message = '', agent: AgentId = 'claude'): Promise<string> {
  let note = '';
  if (message)
    note = await leaveForSession(id, message).then(
      () => `Left for the ${AGENTS[agent].noun}: say “check lgtm” there`,
      async () => (await copyText(message).catch(() => {}), `Copied: paste it in the ${AGENTS[agent].noun} (⌘V)`),
    );
  return (await SESSIONS[agent].open(id, !!message)) ?? note;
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
