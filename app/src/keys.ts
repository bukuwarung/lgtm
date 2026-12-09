import { useStoredValue, words } from './platform.ts';

// The review page's shortcuts, rebindable in Settings. A binding is a key as keyOf reads it: "j", "J" for Shift+J, " "
// for Space, with ⌥ in front when Option is held ("⌥j"). Each default is ⌥ and a key, so a letter touched by accident
// does nothing (Settings can make any of them a single key again); the key is GitHub's where GitHub has the action
// (A assign, L label, M milestone, Q ask for a review, X link an issue, R quote, . github.dev). ⌘ shortcuts stay fixed:
// in the app they're the menu bar's.
export const ACTIONS = [
  ['nextFile', 'Next file', 'j'],
  ['prevFile', 'Previous file', 'k'],
  ['nextUnviewed', 'Next file not marked viewed', 'V'],
  ['nextThread', 'Next review thread', 'n'],
  ['prevThread', 'Previous review thread', 'p'],
  ['nextChange', 'Next change (across files)', 'd'],
  ['prevChange', 'Previous change', 'D'],
  ['viewed', 'Mark the current file viewed', 'v'],
  ['whitespace', words('Ignore whitespace on/off, on this PR'), 'w'],
  ['comment', 'Comment on the line under the mouse (or at the top of the view)', ' '],
  ['fileComment', 'Comment on the current file', 'c'],
  ['stackPrev', words('Previous PR in the stack'), '['],
  ['stackNext', words('Next PR in the stack'), ']'],
  ['index', 'Show / hide the index', 'i'],
  ['split', 'Side by side, or one column', '\\'],
  ['width', 'At a reading width, or the full window', '='],
  ['merge', words('Open / close the merge box (your PRs)'), 'M'],
  ['stack', "Open / close the stack's overview", 's'],
  ['rerun', words("Re-run the PR's checks: the failed ones, else all (GitHub Actions)"), '!'],
  ['cancelChecks', words("Cancel the PR's running checks (GitHub Actions; GitLab's pipeline)"), '^'],
  ['rerunDebug', words("Re-run the PR's checks with debug logging (GitHub Actions)"), '~'],
  ['githubDev', 'Open the file in view on github.dev, on the PR\'s branch', '.'],
  ['agents', 'Open / close the Agents menu (coding agents)', 'G'],
  ['askAgent', "Ask a coding agent about the PR: open / close its Ask panel (Esc closes it too)", '5'],
  ['docCode', 'Jump between the specs (Markdown) and the code', 'g'],
  ['usages', 'Where the function or class under the mouse is used', 'u'],
  ['threads', 'Hide / show the review threads in the diff (ones waiting on you stay)', 't'],
  ['myThreads', 'Your threads on their own, each with its code and what changed since', 'y'],
  ['prevCommit', 'Previous commit on its own (from all changes: the last one)', '<'],
  ['nextCommit', 'Next commit on its own (from all changes: the first; after the last, all changes again)', '>'],
  ['newCommits', 'The commits pushed since your last review, together', 'C'],
  ['stopEnv', words('Stop the environment the PR is deployed to (GitLab; asks first)'), '`'],
  ['deleteBranch', words('Delete the branch of a merged or closed PR (asks first)'), '6'],
  ['archivePR', words('Archive the PR, closing it, or unarchive it (GitHub; asks first)'), '7'],
  ['browseCommit', words('Browse the files at the commit on show, on the site'), '"'],
  ['threadsIssue', words('A new issue for the unresolved threads, which resolves them (GitLab)'), "'"],
  ['revertCommit', words('Revert the commit on show on its own (your PR; asks first)'), 'Z'],
  ['cherryPick', words('Cherry-pick the commit on show, or the merged PR, into another branch (GitLab)'), 'W'],
  ['quoteReply', 'Quote the text selected in a comment in a reply', 'r'],
  ['fixedAll', words('Reply "Fixed in" and resolve every thread later commits changed (your PR)'), 'F'],
  ['agentSession', words("Open the PR's agent review session (Settings → Coding agents → Keep agent review sessions)"), 'L'],
  ['react', 'React 👍 to the comment under the mouse (again: take it back)', '+'],
  ['editComment', 'Edit your comment under the mouse', 'E'],
  ['commentMenu', 'The comment under the mouse: edit, delete, hide or dismiss it', 'H'],
  ['askReview', words('Ask someone to review the PR (the index)'), 'q'],
  ['assign', words('Assign someone to the PR (the index)'), 'a'],
  ['label', words('Add a label to the PR (the index)'), 'l'],
  ['milestone', words("Set the PR's milestone (the index)"), 'm'],
  ['editPR', words("Edit the PR's title and description"), 'e'],
  ['projects', words("Set the fields of the GitHub Project the PR is on (Status, priority, iteration…), or add it to one (the index)"), 'P'],
  ['linkIssue', words('Link an issue or a Jira ticket to the PR (the index)'), 'x'],
  ['newIssue', 'A new issue or Jira ticket from the comment under the mouse', 'h'],
  ['copyCheckout', words("Copy the PR's checkout command (gh pr checkout)"), 'Y'],
  ['openDiff', words('Open the PR as a .diff'), 'T'],
  ['openPatch', words('Open the PR as a .patch'), ';'],
  ['fixConflicts', words("Ask a coding agent to resolve the PR's conflicts (its session, if it has one)"), 'z'],
  ['rebaseUpdate', words('Update the branch with rebase (GitHub)'), 'I'],
  ['subscribe', words("Subscribe to or unsubscribe from the PR's notifications"), 'S'],
  ['lock', words("Lock or unlock the PR's conversation"), 'O'],
  ['maintainerEdits', words('Allow or stop edits by maintainers (your PR from a fork)'), ':'],
  ['todo', words('Add the PR to your To-Do List, or mark it done (GitLab)'), '{'],
  ['ownFiles', 'Only the files you own (CODEOWNERS), or all files again', 'o'],
  ['finish', words('Open Finish review (Comment, on your own PRs)'), 'f'],
  ['approve', words('Open Finish review with Approve picked'), 'A'],
  ['browse', words('Browse: switch to a team, repository or person'), 'B'],
  ['prActions', words('PR actions: close, reopen, convert to draft'), 'X'],
  ['dependabotRebase', words('Ask Dependabot to rebase its PR'), '$'],
  ['askQa', words('Ask QA on Slack (your PR, from the ⋯ menu)'), ','],
  ['ready', words('Ready for review (a draft you may change)'), 'R'],
  ['changeBase', words('Change the base branch'), 'b'],
  ['updateBranch', words("Update the branch with its base (when it's behind)"), 'U'],
  ['agentDraft', words("Next agent draft you haven't looked at (on it: ↵ keep, e edit, ⌫ drop)"), 'Q'],
  ['nextPR', words('Next PR in the list'), 'J'],
  ['prevPR', words('Previous PR in the list'), 'K'],
  ['skip', words('Skip to the next PR (review mode)'), 'N'],
  ['copyLineLink', words('Copy a link to the line under the mouse (on GitHub, at this commit)'), '#'],
  ['filterFiles', words('Filter the changed files by name or extension (the index)'), '/'],
  ['foldFile', 'Fold or open the current file (its chevron)', '-'],
  ['foldAll', 'Fold every file, or open them all again', '_'],
  ['mergeAfter', words("Set or clear the MR's merge schedule: not merged before a date (GitLab)"), '}'],
  ['runPipeline', words("Run a new pipeline for the MR (GitLab's Run pipeline)"), '|'],
  ['revokeApproval', words('Revoke your approval (GitLab)'), '('],
  ['editFile', words('Edit the current file on the branch, in a new commit (a PR you may push to)'), '8'],
  ['deleteFile', words('Delete the current file on the branch, in a new commit (a PR you may push to; asks first)'), ')'],
  ['compare', 'Next way to compare the image or 3D model in view: side by side, swipe, fade, difference', '9'],
  ['fileComments', "Hide or show the current file's review threads", '%'],
  ['commitChecks', words("The checks of the commit on show (from all changes: the last commit's), in the commit list"), '*'],
  ['checkReport', words("The report a check wrote (Jenkins, a scanner…), as GitHub's Checks tab shows it: the first failing one's"), '&'],
  ['artifacts', words("The PR's CI artifacts (APKs, reports) to download (the index)"), '@'],
  ['toastAction', 'The button on the message at the bottom of the window (Undo, Resolve with…)', 'Enter'],
  ['help', 'Keyboard shortcuts', '?'],
] as const;
export type Action = (typeof ACTIONS)[number][0];
export type Bindings = Record<Action, string>;

export const FIXED: [string, string][] = [
  ['⌘↵', 'Finish review (submit inside the panel)'],
  ['⌘K', words('Go to a PR, file, thread or check, or do any action here by name')],
  ['⌘F', 'Find, in every file'],
  ['Esc', 'Close this help'],
];

// Keys a shortcut can't take: they already mean something on the page.
export const RESERVED = new Set(['Escape', 'Tab', 'Enter', 'Shift', 'Alt', 'Control', 'Meta', 'CapsLock']);

export const OPT = '⌥';
const DEFAULTS = Object.fromEntries(ACTIONS.map(([a, , k]) => [a, OPT + k])) as Bindings;

// A keydown as a binding. With ⌥ the key comes from e.code as the US layout writes it (macOS turns ⌥J into ∆), Shift
// making the capital or the shifted symbol; without, e.key (Shift with a letter its capital, as some keyboards report
// the letter as typed).
const US: Record<string, string> = {
  Backquote: '`~', Digit1: '1!', Digit2: '2@', Digit3: '3#', Digit4: '4$', Digit5: '5%', Digit6: '6^', Digit7: '7&', Digit8: '8*', Digit9: '9(', Digit0: '0)',
  Minus: '-_', Equal: '=+', BracketLeft: '[{', BracketRight: ']}', Backslash: '\\|', Semicolon: ';:', Quote: '\'"', Comma: ',<', Period: '.>', Slash: '/?', Space: '  ',
};
export function keyOf(e: KeyboardEvent): string {
  if (e.altKey) {
    const letter = e.code.match(/^Key([A-Z])$/)?.[1];
    return OPT + (letter ? (e.shiftKey ? letter : letter.toLowerCase()) : US[e.code]?.[e.shiftKey ? 1 : 0] ?? e.key);
  }
  return e.key === '/' && e.shiftKey ? '?' : e.shiftKey && /^[a-z]$/.test(e.key) ? e.key.toUpperCase() : e.key;
}

// Saved overrides on top of the defaults ("" = no key).
export function readBindings(raw: string): Bindings {
  try {
    return { ...DEFAULTS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULTS };
  }
}

// The new overrides after binding `key` to `action`: an action that had this key loses it (shown as no key).
type List<A extends string> = readonly (readonly [A, string, string])[];
function rebind<A extends string>(list: List<A>, defaults: Record<A, string>, b: Record<A, string>, action: A, key: string): Partial<Record<A, string>> {
  const next: Record<string, string> = { ...b, [action]: key };
  if (key) for (const [a] of list) if (a !== action && next[a] === key) next[a] = '';
  return Object.fromEntries(list.filter(([a]) => next[a] !== defaults[a]).map(([a]) => [a, next[a]])) as Partial<Record<A, string>>;
}
export const bind = (b: Bindings, action: Action, key: string) => rebind(ACTIONS, DEFAULTS, b, action, key);

export function useBindings() {
  const [raw, setRaw] = useStoredValue('shortcuts', '{}');
  const b = readBindings(raw);
  return [b, (action: Action, key: string) => setRaw(JSON.stringify(bind(b, action, key))), () => setRaw('{}')] as const;
}

// The inbox's keys, its own (the PR page's don't apply there): ⌥ and a key by default too, rebindable in Settings.
export const INBOX_ACTIONS = [
  ['next', 'Next thread', 'j'],
  ['prev', 'Previous thread', 'k'],
  ['reply', 'Reply (⌘↵ sends, Esc leaves the box)', 'r'],
  ['done', 'Done: off your list until someone writes again', 'e'],
  ['resolve', 'Resolve', 'x'],
  ['commit', 'Commit the suggested change (your PRs)', 'c'],
  ['open', 'Open the PR', 'o'],
] as const;
export type InboxAction = (typeof INBOX_ACTIONS)[number][0];
const INBOX_DEFAULTS = Object.fromEntries(INBOX_ACTIONS.map(([a, , k]) => [a, OPT + k])) as Record<InboxAction, string>;
export function readInboxKeys(raw: string | null): Record<InboxAction, string> {
  try {
    return { ...INBOX_DEFAULTS, ...JSON.parse(raw ?? '{}') };
  } catch {
    return { ...INBOX_DEFAULTS };
  }
}
export function useInboxKeys() {
  const [raw, setRaw] = useStoredValue('inboxShortcuts', '{}');
  const b = readInboxKeys(raw);
  return [b, (action: InboxAction, key: string) => setRaw(JSON.stringify(rebind(INBOX_ACTIONS, INBOX_DEFAULTS, b, action, key))), () => setRaw('{}')] as const;
}

const NAMES: Record<string, string> = { Enter: '↵', ' ': 'Space', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Backspace: '⌫', Delete: '⌦' };
// ⌥ as macOS writes it: the letter's capital, ⇧ when Shift is part of it ("⌥A", "⌥⇧A", "⌥Space").
export const keyLabel = (k: string): string =>
  !k ? '—' : k.startsWith(OPT) ? OPT + ((c) => (/^[A-Z]$/.test(c) ? '⇧' + c : /^[a-z]$/.test(c) ? c.toUpperCase() : NAMES[c] ?? c))(k.slice(OPT.length)) : NAMES[k] ?? k;
// The menu bar's form of a key ("Shift+V", "BracketLeft"), for the app's Go, Review and View menus; null: one it can't show.
const ACCEL: Record<string, string> = { Enter: 'Enter', ' ': 'Space', '[': 'BracketLeft', ']': 'BracketRight', '.': 'Period', ',': 'Comma', ';': 'Semicolon', '/': 'Slash', '?': 'Shift+Slash', '<': 'Shift+Comma', '>': 'Shift+Period', '+': 'Shift+Equal', '=': 'Equal', '-': 'Minus', '\\': 'Backslash', '!': 'Shift+1', '~': 'Shift+Backquote' };
const accel = (k: string) => ACCEL[k] ?? (/^[a-z0-9]$/.test(k) ? k.toUpperCase() : /^[A-Z]$/.test(k) ? `Shift+${k}` : null);
export const menuAccel = (k: string) => (!k ? null : k.startsWith(OPT) ? ((a) => a && `Alt+${a}`)(accel(k.slice(OPT.length))) : accel(k));
// "Ignore whitespace (w)" in tooltips, or nothing when the action has no key.
export const hint = (k: string) => (k ? ` (${keyLabel(k)})` : '');
