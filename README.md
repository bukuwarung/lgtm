<img src="desktop/src-tauri/icons/icon.png" alt="" width="96" align="left">

# LGTM

**Say LGTM and mean it.**

Fast GitHub PR and GitLab MR review for your Mac: every file on one page, the noise folded away, and what a diff hides pointed out. It runs on your machine and signs in with your GitHub CLI or GitLab CLI login.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/features/scene-app-dark.png">
  <img alt="LGTM: the PR list, a PR's index (conversation, reviewers, checks, threads, files by module) and the PR, with a review thread" src="docs/features/scene-app-light.png" width="900">
</picture>

## Install

macOS 13 or later, with Homebrew:

```bash
brew tap bukuwarung/lgtm https://github.com/bukuwarung/lgtm
brew install --cask bukuwarung/lgtm/lgtm
```

Then sign in to GitHub, GitLab or both, once:

```bash
brew install gh && gh auth login       # GitHub
brew install glab && glab auth login   # GitLab (--hostname gitlab.example.com for your own)
```

`brew upgrade` keeps it current. Slack and Jira are optional: LGTM shows how to set them up on first launch.

## Highlights

- **GitHub and GitLab.** Pull requests and merge requests alike, on gitlab.com or your own GitLab; the avatar switches between your accounts, each with its own list and inbox.
- **One page per PR.** Every changed file in reading order, with imports, generated files, whitespace and bot chatter folded away.
- **It points things out.** Possible secrets, edited database migrations, text that won't be translated, a lockfile left behind, and more, each with a comment drafted for you.
- **Review mode.** Your PRs to review, one after another, with nothing else on screen.
- **An inbox.** Every thread and mention waiting on your reply, answered or put away without opening the PR.
- **The right reviewers.** Suggested by who wrote the code you changed and who's least busy, asked on GitHub and Slack in one click (asked first when they're away; Undo, or × in the index later, takes the request and its Slack message back).
- **Coding agents.** Claude Code, Codex or Antigravity reviews each PR before you do, explains a failed check, checks whether your comments were addressed, and writes fixes as suggested changes.
- **Your whole loop.** Merge box, Jira tickets moved on merge, Slack nudges, QA requests, and your Claude Code sessions and Codex and Antigravity conversations linked to your PRs.

## Your queue

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/features/scene-queue-dark.png">
  <img alt="The PR list: Reviewing, Your PRs and Browse tabs, PRs grouped by where they stand, with pills for what needs you" src="docs/features/scene-queue-light.png" width="380">
</picture>

- PRs to review, your own, and your team's, grouped by where they stand (empty groups can be hidden: Settings → PR list).
- Pills for what needs you: `CI failing`, `conflicts`, `↻ re-review`, replies waiting, commits since you approved. On your PRs, a pill's menu fixes what it names.
- Drafts you're a code owner of, before GitHub asks you.
- The bell keeps what needs you (review requested, replies, verdicts, mentions, CI, ready to merge, QA) until you open the PR; desktop notifications are a switch.
- Optional mutes: replies and mentions on PRs you've approved, and comments that open with 🤖 (agents posting from people's accounts).
- The clock by Back lists the PRs you opened lately, kept across launches; the start page and ⌘K offer them too.
- Every count agrees: the list, the start page, Review mode, the Dock badge, the menu bar and the window title.

## Inbox

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/features/scene-inbox-dark.png">
  <img alt="The inbox: a review thread on its code with an earlier comment folded, and a PR comment that mentions you, each with Done and Reply" src="docs/features/scene-inbox-light.png" width="620">
</picture>

- Review threads and PR comments that mention you, wherever they wait on your reply: open PRs, and ones merged lately.
- Each shows the code it's on and the earlier comments; reply, resolve, or mark it Done until someone writes again (Undo for a few seconds after).
- On your own PR, commit a reviewer's suggested change from there.
- `j`/`k` move, `r` reply, `e` done, `x` resolve, `c` commit the suggestion, `o` open the PR.

## Review mode

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/features/scene-reviewmode-dark.png">
  <img alt="Review mode: 2 of 5 in the bar, Skip and Exit, and the submit panel saying what GitHub and Slack will get" src="docs/features/scene-reviewmode-light.png" width="760">
</picture>

- **▶ Review N PRs** (⇧⌘R) goes through what needs your review, longest-waiting first. Finishing one opens the next; `N` skips.
- At the end, what you did with each, to copy. With nothing to review, a practice run on your own PRs.

## Reading

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/features/scene-review-dark.png">
  <img alt="A PR: the bar with Agents and Finish review, the Jira ticket, status pills, changes since your last review, and a diff" src="docs/features/scene-review-light.png" width="760">
</picture>

- Files in reading order: specs and docs, build and config, models, the implementation (each test right below its class), other tests, then resources. Drag the steps into your own order; the index groups files by step, or as folders.
- Files grouped by module, with code changed but no test.
- Re-reviews show only what changed since your last one, and your threads say whether their lines moved.
- Finish review is also at the end of the page, open: scroll past the last file and write your summary there (the same one as the bar's); it can mark the files you haven't marked viewed as you submit. Or have files marked viewed as you scroll past them (a switch, with Undo). `V` goes to the next file you haven't marked viewed.
- Quote reply: select text in a comment and press Quote reply (`Q`); a thread's goes in its reply box, the conversation's in your review summary. On your PR, the threads later commits fixed are answered at once: "Fixed in …" and resolved (`F`). A reply you haven't sent is kept until you send it, and the PR list marks PRs with unsent replies, comments or a review summary; Reply and resolve (⌘⇧↵) does both.
- Each commit on its own, or a run of them (shift-click), from the Commits section the index's top-row button shows: their files and the commit's message, nothing else. `<` `>` step through them; the ones you've opened are ticked and Next skips them. Comments there go on the same lines in all changes, while those lines are unchanged since. The commits pushed since your last review open together in one click (`C`); on your PR, Revert… (`Z`) undoes the commit on show with a new commit. Squash-merging, "From the commits" puts their headlines in the message.
- An index: reviewers; the conversation (comments, reviews and review threads together, what waits on your reply first); checks (failed-job logs, and whether `main` fails them too, or a required one that never ran); and files, following your scroll, with what's hidden behind a row. Big PRs can get a review plan (a switch). It can start hidden on PRs waiting for your review, and sections stay folded as you leave them.
- A merged, closed or draft PR says so at the top; a review of a merged or closed one is a comment.
- In the conversation, bot comments wait behind one line, each review lists its comments on the code, and a reviewer's earlier verdict folds under their latest.
- Reactions (`+` for 👍); from a comment's ⋯, edit (`E`) or delete your own, hide one as off-topic, outdated or resolved, or dismiss a review (hiding and dismissing on GitHub). Tick the description's task list, and edit it if you may.
- New comments and replies show up while the PR is open, no reload.
- Labels, assignees and milestone in the index, each with a + on its header; the Conversation header has the bell (your notifications) and the lock. Empty sections are left out (a switch); icons at the top of the index add them; the first one there lists the commits.
- Branches you pushed in the last three days with no PR yet wait above Your PRs (and in ⌘K): open one with its title, the repo's template, the base and draft or not.
- Other PRs for the same Jira ticket, in any of your repos, under the ticket.
- A link to a PR, a comment or a file of this PR, in anything people wrote, opens here; Jira keys link to the ticket; links that leave LGTM end in ↗.
- Files and repos by their short names, with as many parent folders (or the owner) as it takes to tell them apart.
- Side-by-side or unified, centred or full width, in your pick of themes and fonts.
- Android `strings.xml` as texts, with the other languages checked.

## Checks

LGTM reads the diff for what's easy to miss, and says so in a pill with a comment drafted for you. Each one can be switched off in Settings.

- **Any repo:** possible secrets, dependency changes (major jumps and versions not pinned marked), binaries that belong in Git LFS, code changed without tests, test files deleted, tests, CI and checks switched off (`@Ignore`, `.skip`, `continue-on-error`, `-x test`, `@Suppress`, `eslint-disable`, `noqa`, `nolint`…), protections switched off (release builds not minified, `debuggable`, plain HTTP, TLS not checked).
- **Android:** UI text not in `strings.xml`, Room tables changed without a version bump, what a manifest change means, new lint suppressions.
- **Java backend:** Flyway migrations edited or out of order, JPA entities changed with no migration, `@Transactional` on a private method.
- **Web:** a lockfile not updated, `.only` and `debugger` left in, raw HTML (`v-html`, `dangerouslySetInnerHTML`).
- On your own PR, LGTM shows what it found before you ask anyone to review.

## Specs and code

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/features/scene-specs-dark.png">
  <img alt="A spec's task list with its code names as links, one previewing the change it names, and the code file's chip back to the task" src="docs/features/scene-specs-light.png" width="760">
</picture>

- In a spec, a file, class or function the PR changes links to it, with a preview on hover; each changed file links back.
- `g` jumps between the specs and the code.

## Less to read

Each with a switch and a preview in Settings, on unless it says otherwise:

- **Since your last review:** re-reviews show only what's new (off to start with); after a rebase, only what the author changed, not what came in from the base branch.
- **Fold imports**, naming only new libraries.
- **Generated, moved and deleted files** wait behind one row each.
- **Moved code** dimmed, with where it came from.
- **Changed words** highlighted inside a line.
- **Whitespace** ignored (`w`).
- **Markdown and doc comments** rendered (KDoc, Javadoc, JSDoc), still commentable line by line.
- **Images** as pictures, Android vector drawables too; a changed one side by side, swiped, faded, or as its difference (what changed lights up).
- **Bot comments** from CI and AI reviewers behind one line.
- **Archived specs** (an `archive/` folder of specs and their metadata) behind one row.

<details><summary>See each one, off and on</summary>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/features/readingOrder-dark.png">
  <img alt="Files in reading order, off (GitHub's order) and on" src="docs/features/readingOrder-light.png" width="760">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/features/sinceFirst-dark.png">
  <img alt="Changes since your last review, off and on" src="docs/features/sinceFirst-light.png" width="760">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/features/foldImports-dark.png">
  <img alt="Fold imports, off and on" src="docs/features/foldImports-light.png" width="760">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/features/hideGenerated-dark.png">
  <img alt="Hide generated files, off and on" src="docs/features/hideGenerated-light.png" width="760">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/features/hideNoDiff-dark.png">
  <img alt="Hide moved files, off and on" src="docs/features/hideNoDiff-light.png" width="760">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/features/collapseDeleted-dark.png">
  <img alt="Collapse deleted files, off and on" src="docs/features/collapseDeleted-light.png" width="760">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/features/dimMoved-dark.png">
  <img alt="Dim moved code, off and on" src="docs/features/dimMoved-light.png" width="760">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/features/wordDiff-dark.png">
  <img alt="Word highlights, off and on" src="docs/features/wordDiff-light.png" width="760">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/features/ignoreWs-dark.png">
  <img alt="Ignore whitespace, off and on" src="docs/features/ignoreWs-light.png" width="760">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/features/richMarkdown-dark.png">
  <img alt="Rendered markdown, off and on" src="docs/features/richMarkdown-light.png" width="760">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/features/renderDocs-dark.png">
  <img alt="Rendered doc comments, off and on" src="docs/features/renderDocs-light.png" width="760">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/features/previewImages-dark.png">
  <img alt="Image previews, off and on" src="docs/features/previewImages-light.png" width="760">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/features/foldBots-dark.png">
  <img alt="Fold bot comments, off and on" src="docs/features/foldBots-light.png" width="760">
</picture>
</details>

## Commenting

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/features/scene-comment-dark.png">
  <img alt="A review thread under a diff line, with a suggested change and a reply being written" src="docs/features/scene-comment-light.png" width="760">
</picture>

- Line, range and file comments, with preview, `@mention`, emoji, saved replies (`/`) and suggested changes.
- Drafts survive reloads, move with new commits, and go out as one review; you see what GitHub and Slack will get first.

## Your PRs

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/features/scene-merge-dark.png">
  <img alt="The merge box: what is blocking, update branch, merge method, merge and auto-merge, and QA signed off" src="docs/features/scene-merge-light.png" width="760">
</picture>

- Reviewers suggested by who wrote the code and who's free (and who's away on Slack); one click asks on GitHub and Slack.
- Commit suggested changes, rerun failed jobs, and merge from a box that says what's blocking, a required check that never ran (GitHub would wait for ever), and a "do not merge" label, title or commit.
- Merging moves the Jira ticket on; a PR waiting a day can nudge its reviewers on Slack.
- **Ask QA** posts your QA request to the QA channel on Slack, filled in from the PR and yours to edit first. When QA replies, the PR, the list and the merge box say whether they signed off or raised an issue.

## Coding agents

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/features/scene-claude-dark.png">
  <img alt="The Agents menu on a PR: a review by Claude Code or Codex, a question about the PR, and its linked Claude Code session (the green dot)" src="docs/features/scene-claude-light.png" width="760">
</picture>

- Claude Code, Codex and Antigravity (its `agy` CLI), each found through its CLI and switched on or off in Settings → Coding agents, with its own model and effort. They run with no tools: they read what LGTM gives them and answer.
- A PR's **Agents** menu (<kbd>a</kbd>) runs any of them on it: you pick the agent each time.

**Reviews**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/features/agentReview-dark.png">
  <img alt="An agent reviews first, off and on: PRs wait under Agents reviewing, then come to Needs your review with the agent's findings" src="docs/features/agentReview-light.png" width="760">
</picture>

- An adversarial review from the Agents menu, or of every PR before it reaches “Needs your review” (Settings → Coding agents picks the agent, and a daily limit). The findings go on the PR under your name, each starting with 🤖: in your pending review, or posted at once. With a checkout of the repo on your machine (found from where your Claude Code and Codex sessions worked), the agent reviews in a read-only copy of the base commit: it reads the repo's CLAUDE.md or AGENTS.md, skills and linked docs itself, and nothing outside that copy (Claude Code restricted to it; Codex under a permission profile that can't read your home folder; Antigravity outside its auto mode, with writes, commands, the web and MCP servers denied). Otherwise the repo's guides and the docs they link are put in its prompt. Its pill lists what it read; with Settings → Coding agents → Keep agent review sessions, its menu (or `W` on the PR) opens the review's session (Claude Code's in the Claude app, the others' in Terminal), in a copy of the repo as it reviewed it.
- A finding with a small, certain fix carries it as a suggested change, so the author applies it in one click.
- Asked to review again, the agent reads only what changed since its last review; new pushes alone don't run it again.

**While you review**

- **Ask in a session** on code you select: the PR's Claude Code session or Codex or Antigravity conversation (a new one, or the one linked to the PR), with the code quoted for your question.
- An answer becomes yours to send: a comment on the code you asked about, or a paragraph of your review's summary, marked 🤖 and editable first.
- **Fix** in a line comment's box: the agent rewrites the lines as your comment asks, as a suggested change to edit before it goes.
- **Why did it fail?** on a failed check: asked in the PR's session, which reads the job's log and the code itself.

**Coming back to a PR**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/features/agentThreads-dark.png">
  <img alt="Did they address my comments, off and on: the agent marks each of your open threads addressed or not yet" src="docs/features/agentThreads-light.png" width="760">
</picture>

- When a PR you reviewed comes back with new commits, the agent checks each of your open threads against them: addressed (Resolve, or all at once) or not yet, and why. On your own PRs, the same for the reviewers who asked for changes, before you ask them to look again.
- A desktop notification when an agent finishes while LGTM is in the background.

**Sessions**

- The Agents menu also opens the PR's Claude Code session or Codex or Antigravity conversation, or starts one with the PR in the prompt (Antigravity's as a draft in its app, for you to send); for Claude Code you see whether it's working or waiting for you.
- With the lgtm-review skill (Settings → Coding agents, for each agent), Claude Code, Codex and Antigravity send PRs here for review, and get your review back to act on.
- With [T3 Code](https://t3.codes) installed, Settings → Coding agents → Start sessions in T3 Code opens Claude Code and Codex sessions there instead: a draft for you to send, in the PR's thread or on its branch. A session in T3 Code that sends you a PR opens back in its thread, with your review drafted.
- The `lgtm-links` mod for Claude Code puts an **Open in LGTM** button under replies that link a PR and under `gh pr create`, and adds `/lgtm` (the PR given, else the last one linked, else this branch's). PRs it opens are linked to the session, so the Agents menu comes back to it, and a review or comment you send the session from LGTM reaches it by itself, no "check lgtm" needed. At the prompt of a terminal session:

  ```
  /plugin install lgtm-links --marketplace bukuwarung/lgtm
  ```

- The `lgtm-links` plugin for Codex hands a review or comment you send a conversation from LGTM to it on your next message, no "check lgtm" needed, and adds `/lgtm`. Codex asks you to trust its hook once. In a terminal:

  ```
  codex plugin marketplace add bukuwarung/lgtm && codex plugin add lgtm-links@lgtm
  ```

## Themes

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/features/scene-themes-dark.png">
  <img alt="Colour themes as cards, each with its light and dark version: LGTM, One, Ayu and Gruvbox; more from Zed's theme gallery or a file" src="docs/features/scene-themes-light.png" width="760">
</picture>

- Whole-app colour themes, light and dark: LGTM's own, One, Ayu, Gruvbox, and hundreds from Zed and VS Code.
- LGTM's own marks (warnings, findings, away) take the theme's colours where they read well on it; a switch keeps LGTM's.
- Text size reaches everything, Mermaid diagrams included; times read as "2 hours ago" or the date, your pick.

## On your Mac

- A menu bar item and Dock badge with what needs your review.
- `lgtm <PR link>` in Terminal opens it in the app; so do `lgtm://` links, and LGTM offers to open a PR link you copy.
- An Open in LGTM button on GitHub pull requests and GitLab merge requests in your browser: [the userscript](https://greasyfork.org/scripts/611162-open-in-lgtm), for Tampermonkey, Violentmonkey or Userscripts.
- Several GitHub accounts, Launch at login, and updates through Homebrew.
- A narrow window keeps the diff readable: the index, then the PR list, open over it from their buttons.
- Reduce motion and Increase contrast in macOS's Accessibility settings are followed.
- Offline, one bar says so; what was loaded stays, and LGTM loads again once GitHub answers. A part that fails to load has its own Retry.

## More

[Keyboard shortcuts, install notes and setup](docs/reference.md) · [Build and release](docs/develop.md)

## License

[MIT](LICENSE). The markdown themes are adapted from [markdown.style](https://markdown.style) (Apache 2.0); the icons are GitHub's [Octicons](https://github.com/primer/octicons) (MIT, © GitHub Inc.) and, for file types, [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme) (MIT, © Material Extensions). The code colour themes take their palettes from One (Atom), GitHub Primer, VS Code, Dracula, Solarized, Gruvbox, Catppuccin, Tokyo Night and Nord, all MIT. Every license, with the npm packages and Rust crates LGTM includes, is in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
