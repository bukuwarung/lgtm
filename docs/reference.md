# Reference

## Keyboard shortcuts

On a PR's page each action is ⌥ and a key, so a letter touched by accident does nothing; the key is GitHub's where GitHub has the action. Set any of them to another key, or to a key on its own, in ⚙ Settings → Keyboard shortcuts.

| Key | Action |
|---|---|
| `⌥J` / `⌥K` | Next / previous file |
| `⌥N` / `⌥P` | Next / previous review thread |
| `⌥D` / `⌥⇧D` | Next / previous change, across files |
| `⌥Space` | Comment on the line under the mouse |
| `⌥C` | Comment on the current file |
| `⌥V` | Mark the current file viewed |
| `⌥W` | Ignore whitespace on/off |
| `⌥[` / `⌥]` | Previous / next PR in the stack |
| `⌥S` | Open / close the stack's overview |
| `⌥⇧M` | Open / close the merge box (your PRs) |
| `⌥A` / `⌥L` / `⌥M` | Assign someone / add a label / set the milestone (as on GitHub) |
| `⌥Q` / `⌥X` | Ask someone to review / link an issue (as on GitHub) |
| `⌥R` | Quote the selected text in a reply (as on GitHub) |
| `⌥.` | Open the file in view on github.dev (as on GitHub) |
| `⌥I` | Show / hide the index |
| `⌘↵` | Finish review |
| `⌘K` | Go to a PR (the ones you opened lately first), file, thread or check |
| `⌘F` | Find in every file |
| `⇧⌘H` | Home: the start page |
| `⌘+` / `⌘−` / `⌘0` | Bigger / smaller / default text |
| `⌥/` | Filter the changed files by name or extension |
| `⌥⇧6` (`⌥^`) | Cancel the PR's running checks |
| `⌥⇧4` (`⌥$`) | Ask Dependabot to rebase its PR |
| `⌥⇧5` (`⌥%`) | Hide or show the current file's review threads |
| `⌥⇧0` (`⌥)`) | Delete the current file on the PR's branch, in a new commit (a PR you may push to; asks first) |
| `⌥⇧9` (`⌥(`) | Revoke your approval (GitLab) |
| `⌥⇧[` (`⌥{`) | Add the MR to your To-Do List, or mark it done (GitLab) |
| `⌥⇧]` (`⌥}`) | Set or clear the MR's merge schedule: not merged before a date (GitLab) |
| `⌥⇧\` (`⌥\|`) | Run a new pipeline for the MR (GitLab's Run pipeline) |
| `⌥-` / `⌥⇧-` | Fold or open the current file / every file (the chevron; ⌥-click it: every file) |
| `⌥⇧8` (`⌥*`) | The checks of the commit on show, in the commit list |
| `⌥⇧3` (`⌥#`) | Copy a link to the line under the mouse |
| `⌥⇧2` (`⌥@`) | The PR's CI artifacts (APKs, reports), to download one |
| `⌥⇧7` (`⌥&`) | The report a check wrote (Jenkins' failed stage, a scanner's findings), as GitHub's Checks tab shows it |
| `⌥r` | Quote the selected text in a reply; on a comment left on a commit, reply to it there |
| `⌥↵` | The button on the message at the bottom (Undo, Resolve with…), anywhere |
| `⌥?` | All shortcuts |

In any menu (the bell, the clock, your account, a pill's, ✳ Claude): `↓` / `↑`, `Home` / `End` move through it, `Esc` closes it and goes back to its button. Tooltips name each button's key, as you've set it.

In the inbox (⌥ and a key too; change them in ⚙ Settings → Keyboard shortcuts → In the inbox):

| Key | Action |
|---|---|
| `⌥J` / `⌥K` | Next / previous thread |
| `⌥R` | Reply (`⌘↵` sends, `Esc` leaves the box) |
| `⌥E` | Done: off your list until someone writes again |
| `⌥X` | Resolve |
| `⌥C` | Commit the suggested change (your PRs) |
| `⌥O` | Open the PR |

## Install notes

- The app isn't notarized, so the cask clears macOS's quarantine on install. Downloading the zip from [Releases](https://github.com/bukuwarung/lgtm/releases) instead, allow it in System Settings → Privacy & Security → Open Anyway.
- If your org enforces SSO, authorize the gh token for it when GitHub asks.
- Slack and Jira, optional (LGTM uses these tools' sign-ins, never a password or token):

  ```bash
  brew install shaharia-lab/tap/slackcli && slackcli auth login-auto
  brew install atlassian/homebrew-acli/acli && acli jira auth login --web
  ```

## Slack people

LGTM messages people as you through slackcli, so it needs each GitHub account's Slack user. Settings → Slack → People finds them (company email, then name) and you confirm each; with several matches you pick, or search by name, handle, email or a Slack link (their profile, or your DM with them). Mappings are saved in `~/.config/lgtm/config.json` (`{ "slackUsers": { "github-login": "U012ABC" } }`). Mark automation accounts as bots so they're never messaged.

## QA requests

Settings → Slack → "A button to ask QA" puts **Ask QA** on your PRs. It posts to the QA channel set there (an ID, `#name` or link, checked on Slack as you type), in the wording under Messages; a `<!subteam^ID>` in it tags a Slack group. The request is saved with the PR's Slack threads in `~/.config/lgtm/slack-threads.json`. Its replies are read from Slack: the latest one that says "signed off" (or "sign-off", "signoff") marks it signed off, and one that mentions a bug, an error or a crash marks an issue.
