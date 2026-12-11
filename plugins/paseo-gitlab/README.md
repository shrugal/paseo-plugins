<p align="center">
  <img src="assets/icon.png" width="128" alt="Paseo GitLab">
</p>

# GitLab for Paseo

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node-%E2%89%A522-3c873a.svg)](https://nodejs.org)
[![Tests: node --test](https://img.shields.io/badge/tests-node%20--test-brightgreen.svg)](test)
[![Code style: Prettier](https://img.shields.io/badge/code%20style-prettier-ff69b4.svg)](https://prettier.io)

A mini GitLab that lives inside [Paseo](https://getpaseo.com). Your to-dos, issues,
merge requests and review requests in the explorer sidebar; a full merge-request
review — diff, threads, approvals, pipelines — in the main area; and one button to
hand any of it to one of your agents. It talks to GitLab's API directly, either with a
personal access token kept in the macOS Keychain (or a private file on other
systems) or through the `glab` CLI's existing login, so it never needs a browser tab.

![Merge requests, issues and the review diff](docs/screenshots/mr-diff.png)

---

## Contents

- [Install](#install)
- [Connect a GitLab](#connect-a-gitlab)
- [Try it without an account: demo mode](#try-it-without-an-account-demo-mode)
- [The panel](#the-panel) — To-Do, Issues, MRs, Search
- [Issue and merge-request detail](#issue-and-merge-request-detail)
- [Reviewing a merge request](#reviewing-a-merge-request) — diff, threads, review stack
- [Merge, approvals, rebase and conflicts](#merge-approvals-rebase-and-conflicts)
- [Pipelines and jobs](#pipelines-and-jobs)
- [Repository browser](#repository-browser)
- [Working with agents](#working-with-agents)
- [Several GitLab accounts](#several-gitlab-accounts)
- [Security](#security)
- [How it is built](#how-it-is-built)
- [CLI & MCP Server](#cli--mcp-server)
- [Development](#development)

---

## Install

The plugin is a directory, not a published package. Point Paseo at a checkout:

```bash
paseo plugin add git:shrugal/paseo-plugins:plugins/paseo-gitlab
```

To work on it, clone [paseo-plugins](https://github.com/shrugal/paseo-plugins), run `npm install` at the
repository root, and `paseo plugin add ./plugins/paseo-gitlab`. `paseo plugin reload gitlab` picks up
local changes without restarting Paseo.

Requires Paseo `>= 0.9.0` (see `paseo-plugin.json`).

## Connect a GitLab

Open **Settings → GitLab** and paste a personal access token with the `api` scope.
The token is checked against GitLab before anything is stored; a typo, an expired
token or one without `api` is reported on the spot. Once it is accepted the token
is stored on the daemon machine and never reaches the plugin's client side again:
in the Keychain on macOS, and elsewhere in a file only your user can read
(`$XDG_STATE_HOME/paseo-gitlab/token-<host>`, by default under `~/.local/state`).

The connect form links straight to GitLab's token page with the name and scope
pre-filled, so creating the right token is one click.

### Or use your glab logins

If the [`glab` CLI](https://gitlab.com/gitlab-org/cli) is installed on the daemon machine and
signed in (`glab auth login --hostname <host>`), switch on **Use glab CLI logins** in
**Settings → GitLab**. It is off by default. Once on, every GitLab glab is signed in to counts as
connected, with nothing to add: the plugin reads the list from `glab auth status` (at most once a
minute) and sends each request for those hosts through `glab api`, which adds glab's own
credentials. The plugin stores no token for them. A GitLab you also added with a token keeps
using its token. Settings shows which hosts glab is signed in to.

glab must be on the `PATH` of the Paseo daemon. The plugin hides `GITLAB_TOKEN`,
`GITLAB_ACCESS_TOKEN`, `OAUTH_TOKEN`, `GITLAB_HOST` and `GL_HOST` from glab, so glab always uses
its login for the host being called rather than one token for every host. Each request starts
a glab process, which adds a few tens of milliseconds.

## Try it without an account: demo mode

To see every screen on invented data, connect to the host `https://demo.gitlab.local`
with any text as the token. The plugin recognises that host and answers every
request from a built-in fixture — no network, no token, no real project touched.
All the people, projects and text in demo mode are fictional. This is how the
screenshots below were produced.

---

## The panel

The GitLab panel opens in the explorer sidebar (and can be moved to the main area).
Its header button, in every workspace whose `origin` points at a connected GitLab, carries a
badge counting what is waiting on you — review requests, to-dos, and a mark when one of your
MRs has a failed pipeline. Until a GitLab is connected, the plugin adds no panels, header
button or commands; only **Settings → GitLab** is there.

Above the tabs, **This workspace** shows the checked-out branch: its merge request with the pipeline
and unresolved threads, or a button to create one, and the issue the branch name refers to. That is
a reference such as `group/project#12`, also with a prefix or suffix (`feat/group/project#12`,
`group/project#12-hotfix`), `project#12` for a project in the same group, or a bare `#12` for an issue
in the workspace's project.

Four tabs, the first three with a count. The panel opens on the tab you used last.

| Tab        | Shows                                                                                                                                     |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| **To-Do**  | Your pending GitLab to-dos, each opening its issue or MR; mark done in place.                                                             |
| **Issues** | Issues across projects, filtered by assignee, author and status (Open, Closed, All); your open ones by default.                           |
| **MRs**    | Merge requests across projects, filtered by assignee, author, reviewer and status (Open, Merged, Closed, All); your open ones by default. |
| **Search** | A query builder over issues or MRs, with saved queries.                                                                                   |

Every row shows the reference, age, comment count, merge status, labels, and the
assignees, reviewers and author with their avatars. A merged or closed item says so.

On Issues and MRs the filters sit in one row above the list, which scrolls sideways when the panel is
narrow. **Assignee**, **Author** and **Reviewer** open a list of people: you first, then the people on
your issues and merge requests; typing three letters or more searches everyone on the GitLab. **Anyone**
drops the filter; with no person picked, the list shows the most recently updated items you can see on
the GitLab (for merge requests, GitLab 19.3 or later). Merge requests waiting for your
review are the MRs tab with **Reviewer** set to you. **Labels** filters the list down to the items that
carry every label you pick, from the labels actually present in it. The filters are remembered per tab.

| To-Do                               | Issues                                 | Merge requests                                         |
| ----------------------------------- | -------------------------------------- | ------------------------------------------------------ |
| ![To-Do](docs/screenshots/todo.png) | ![Issues](docs/screenshots/issues.png) | ![Merge requests](docs/screenshots/merge-requests.png) |

| Search with saved queries              |
| -------------------------------------- |
| ![Search](docs/screenshots/search.png) |

## Issue and merge-request detail

Open any row for the full item, rendered from GitLab's own HTML so references,
task lists, tables and code blocks look the way they do on the site.

![Issue detail](docs/screenshots/issue-detail.png)

From the detail view you can:

- **Edit** the title, description, assignees, reviewers and labels in place.
- **Close / reopen**, or toggle **draft** on an MR.
- See the **branch an issue's reference names** (`#12-login`, `feat/project#12`) and **check it out** in the
  workspace (fetched from `origin`, tracking it the first time), or **create one**: pick the
  parent from a searchable list with the current and default branches at hand, under a name prefilled with
  the issue's reference relative to the workspace's repository (`#12`, `project#12` or `group/project#12`).
- See an issue's **related merge requests**, as on GitLab: each with its state, pipeline and
  assignees, and whether merging it closes the issue.
- Open the **issue an MR's title refers to** (`#12`, `project#12` or `group/project#12`), shown under its branches.
- **Read and reply** to every thread, **resolve** and unresolve, **edit or delete**
  your own notes, and **react** with emoji.
- Choose **Comment** (a plain note) or **Start thread** (a resolvable discussion)
  when you post.
- **Apply a suggestion** straight from a note.
- Compose with **mentions**, a **Preview**, and **paste-to-upload** for images.

## Reviewing a merge request

Open an MR's changes in the workspace's main area, next to its agents. A resizable,
collapsible file tree on the left; the diff on the right; the MR's own detail —
approvals, merge, pipeline, description — alongside.

![The review diff, with a thread and a suggestion](docs/screenshots/mr-diff.png)

The diff supports:

- **Syntax highlighting** with the parsers of Paseo's editor, for every language
  the editor knows, and horizontal scrolling, with a **Wrap lines** toggle. Each side
  of a hunk is parsed on its own, and expanded files are parsed whole.
- **Side-by-side** or inline, and **hide whitespace-only changes**.
- **Expand context** — pull in the unchanged lines around a hunk from the file at
  the head commit.
- **Open the local file** from its header, when the workspace is a checkout of the
  project — at the first change when it is on the MR's branch.
- **Language server lookups** with the LSP plugin, when the workspace is a checkout
  of the project: hover documentation, Cmd/Ctrl-click and F12 to go to a definition,
  Shift+F12 for references, and squiggles, on the new-side lines that still match
  the local file. The diff marks its lines for the LSP plugin's "Code in other
  plugins" contract.
- **Viewed** per file, remembered by a fingerprint of the diff so the mark lapses
  by itself when a new push changes that file; a counter in the header and an
  **Unviewed** filter in the tree.
- **What changed** scopes: the whole MR, everything **since your last review**, one
  **push**, or a single **commit**.
- **Keyboard**: `j`/`k` between files, `v` mark viewed, `s` side-by-side, `w` wrap,
  `x` hide whitespace, `t` toggle the tree.
- Inline threads shown under the line they anchor to, kept in view while the code
  scrolls sideways.

**Selecting and commenting.** Click a line — or click a second to select a range —
and write a comment. A comment can:

- go into a **local review** that stacks up until you submit it,
- become a **suggested change** (when you can push to the source branch),
- or be sent to an agent **right now** with _Ask agent now_.

![Selecting lines and choosing where a comment goes](docs/screenshots/code-comment.png)

When the review is ready, **Submit your review** sends it in one of two directions:

- **To one of this workspace's agents** — every comment, with its file, lines and
  code excerpt, as a single message. Nothing is posted to GitLab.
- **To GitLab** — each comment as a draft, then published together so the author
  gets one notification, optionally with an **approval**.

Your own MR defaults to sending to the agent working on it; someone else's defaults
to GitLab.

![Submit your review](docs/screenshots/submit-review.png)

## Merge, approvals, rebase and conflicts

The MR detail carries the merge controls, each behind a confirmation for anything
hard to undo:

- **Approve / revoke**, and see who has approved.
- **Merge**, or **Merge when checks pass** (auto-merge), and cancel it.
- **Rebase** the source branch when GitLab says it is behind.
- When an MR **conflicts**, a badge says so and **Resolve with agent** hands the
  branch to an agent to rebase it onto the target, resolve, and force-push with lease —
  GitLab has no API to resolve conflicts itself.

## Issue board

The project's issue boards in the main area, the way GitLab shows them. Open it from the board icon
in the panel header, the **+** menu of the workspace tabs, or Cmd+K **GitLab issue board**.

- **Project**: the project name opens a list of the other projects in the same group, so you
  can show another project's board from this workspace. The choice is remembered on this device
  for the workspace's project; the first entry switches back.
- **Boards**: the switcher next to the project lists every board; create a new one, rename or
  delete the current one. The choice is remembered per project.
- **Columns**: Open, one per label list, and Closed (folded by default, as in GitLab). Each shows its
  count, scrolls on its own and loads 20 cards at a time. **Add list** at the end adds a column for a
  label; a column's menu removes it. **+** in a column creates an issue there, with its label.
- **Cards**: title, labels (without the column's own), milestone, due date (red when overdue),
  comment count and assignees.
- **Moving**: drag a card to another column or to another place in the same one, as in GitLab;
  **Move to list** on a card does the same without the mouse.
- **Filters**: search, assignee (me, nobody, anybody, a person), author, milestone (none, any,
  started, upcoming, or one) and labels; remembered per board.
- Click a card to open the issue in a side drawer, or in a tab of its own.

## Issues and merge requests in tabs

The tab icon in the header of an issue or MR (in the panel or the board drawer) opens it in the
**GitLab item** panel of the main area. Every item opened this way gets a tab there, kept across
reloads; pipelines and job logs open inside the tab, and an MR's changes open in the MR diff panel.

## Pipelines and jobs

From an MR or its pipeline status, open the pipeline: its stages and jobs, each
job's live status and log. Retry, play a manual job, cancel, or run a new pipeline;
download artifacts, copy the log or open the full log. A failed job can be sent to an agent with
its log attached.

## Repository browser

Browse the project itself in the main area, the way GitLab's repository pages work:

- **Files** — the tree at any branch or commit, with a file viewer and syntax
  highlighting with the parsers of Paseo's editor.
- **Commits** — the history, paginated, each opening its own diff.
- **Branches** — search, how far each is **ahead and behind** the default branch,
  **compare**, **create a merge request** from a branch, create a new branch, and
  delete one (with confirmation; protected and default branches are safe).

Commit and compare diffs offer **Open the local file** and the LSP plugin's lookups
like the MR diff; a compare opens at the first change when the workspace is on that
branch.

## Working with agents

Anywhere an issue, MR or failed job appears, **Send to an agent** hands it to an
agent in the workspace — an existing one, or a new one started with the same
provider, model and permission mode as your most recent agent. The agent gets the
link, the description, every unresolved thread and the log of each failed job.

The plugin also registers a **`@GitLab` attachment source**: type `!123`, `#45`, a
GitLab URL or a few words after `@GitLab` in any composer to attach an issue or MR.

## Several GitLab accounts

Connect more than one GitLab — for example a company server and `gitlab.com`. Each
gets its own token in the token store; with glab logins on, every host glab is signed in to
joins them. A workspace automatically uses the GitLab its
`origin` remote points at; when more than one is connected, the panel header shows
a switcher to pick another for that workspace. Each account's data is cached
separately, so two workspaces on two GitLabs never mix.

## Security

- The token is verified, then stored on the daemon machine and never crosses to the
  client side. On macOS it goes into the Keychain via `security`, one item per host,
  written through stdin, never through argv. Elsewhere there is no keychain
  integration yet: it is a plain-text file with mode `0600` in
  `$XDG_STATE_HOME/paseo-gitlab/` (default `~/.local/state/paseo-gitlab/`).
- Only **https** hosts are accepted, in the UI, the CLI and the MCP server — the
  token travels in every request.
- The token is only ever sent to the connected host. The CLI's `api` command and the
  MCP tool `gitlab_api_call` reject URLs on other hosts, and redirects are followed
  only within that host.
- For a host signed in with glab, the plugin stores no credentials and only hands
  glab API paths on that host. It never passes request data as glab flags; upload
  form values that glab would read as a local file (`@path`) are refused.
- Avatars and uploaded images are fetched server-side and only from the connected
  host, up to 5 MB; images are identified by their magic bytes, SVG is never inlined,
  and note HTML is sanitised against an allowlist. Images on other hosts are shown
  as a link and never loaded, so a commenter cannot track who reads a note.
- Writes in the test suite run only against a fake endpoint or non-existent ids;
  the tests never touch a real GitLab.

## How it is built

A Paseo plugin with a clean server/client split — the token and every GitLab
request stay on the server side.

```
shared/contract.ts   Zod schemas and RPC definitions shared by both sides
server/              auth, keychain, GitLab REST + GraphQL, diff parsing,
                     mappers to the contract shapes, and the demo backend
client/              React Native UI: the panels, the diff, the review flow,
                     per-account query caches
index.server.ts      registers every RPC handler
index.client.tsx     registers the panels, header button, settings and commands
```

GitLab is read over **GraphQL** (for rendered HTML and to stay under the complexity
limit, list queries are split and run in parallel) and written over a mix of
GraphQL mutations and **REST** (diffs, drafts, suggestions, pipelines, repository
tree, branches, uploads). Every RPC output is validated against its Zod schema, so
a malformed response fails loudly instead of reaching the UI.

## CLI & MCP Server

The explorer UI can be turned off under **Settings → Plugins → GitLab → Features**.

Besides the UI, the package ships a standalone CLI (`gitlab`) and a stdio Model Context Protocol (MCP) server for AI agents:

```
bin/gitlab.js                  unified CLI entry point (gitlab mr, issue, todos, pipelines, api, mcp)
server/router/mcp.js           MCP server exposing GitLab tools to agents
server/router/gitlab-client.js lightweight REST client reading token from OS keychain
```

### Commands

```bash
# Run CLI
gitlab whoami
gitlab todos
gitlab mr 101

# Run MCP server
gitlab mcp
```

### Configuration & Environment Variables

The CLI and the MCP server take each setting from an environment variable first, then from
`~/.config/gitlab-router/config.json`, then from the account connected in **Settings → GitLab**:

| Variable            | Description                         | Default                                                        |
| ------------------- | ----------------------------------- | -------------------------------------------------------------- |
| `GITLAB_HOST`       | GitLab instance origin (https only) | The connected account, else `https://gitlab.com`               |
| `GITLAB_TOKEN`      | Personal Access Token (`api` scope) | The token saved in Settings → GitLab for that host             |
| `GITLAB_AUTH`       | `token` or `glab`                   | `glab` for a host without a saved token, if glab logins are on |
| `GITLAB_PROJECT_ID` | Default numeric project ID          | Optional                                                       |

You can also view or set configuration directly via CLI:

```bash
./bin/gitlab.js config host="https://gitlab.example.com"
./bin/gitlab.js config defaultProjectId=123
```

With `GITLAB_AUTH=glab` (or `config auth=glab`) every request goes through `glab api` and no
token is read. Without it, a token from `GITLAB_TOKEN` or the config file wins, then a token saved
in Settings, then glab if **Use glab CLI logins** is on. With that option on and no account saved,
the CLI and the MCP server use glab's default host (`glab config get host`).

`gitlab config` prints the token as `<redacted>`. You can store a token with
`config token=...`; the file is written with mode `0600`, but prefer connecting in
Settings → GitLab or `GITLAB_TOKEN`.

The MCP tool `gitlab_api_call` can call any endpoint the token allows, including
`DELETE`. Only give the MCP server to agents you would trust with the token's `api`
scope. Issue, merge request and note content is written by other GitLab users and should be
treated as untrusted input.

### MCP Server Setup

To expose GitLab tools to Claude Desktop, Paseo, Antigravity, or other MCP clients, add this to your MCP configuration:

```json
{
  "mcpServers": {
    "gitlab": {
      "command": "node",
      "args": ["/absolute/path/to/paseo-gitlab/bin/gitlab.js", "mcp"]
    }
  }
}
```

## Development

```bash
npm run typecheck    # tsc --noEmit
npm test             # node --test, no network
paseo plugin reload gitlab
```

- **Node's strip-only TypeScript**: no enums, no parameter properties, no
  namespaces — types are erased, not compiled.
- **Prettier** with `printWidth` 110, configured once at the repository root.
- Commits follow **Conventional Commits**, enforced by a POSIX `commit-msg` hook in
  `.githooks` at the repository root (wired up by `npm install`).
- Tests use `node --test` with a small loader and **never hit the network**: GitLab
  is faked at the `fetch` boundary, which is also how demo mode works.

See [AGENTS.md](AGENTS.md) for the conventions an agent (or a new contributor)
should follow when changing this repo.

- **Changes**: [CHANGELOG.md](CHANGELOG.md)
- **Security design notes**: [docs/security-model.md](docs/security-model.md)

## License

[MIT](LICENSE).
