# Changelog

All notable changes to this plugin are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Agents in a checkout of a connected GitLab get tools to read issues, merge requests, to-dos, pipelines, job logs and the REST API. **Settings → GitLab → Features** can turn them off, or let agents change GitLab too, which is off by default.
- Phones show descriptions and comments with their formatting, tables, code and images instead of plain text.
- After an issue, merge request, failed job or review is sent to an agent, the agent's tab opens.
- The MR diff and the repository's commit and compare diffs mark their new-side lines for the LSP plugin, which adds hover documentation, go to definition, references and squiggles to them when the workspace is a checkout of the project.
- A merge request's Branches row has the issue row's switch button for the source branch, or a checkmark when it is checked out. It shows when the workspace is a checkout of the project the source branch is in, so a branch in a fork is not switched to the upstream branch of the same name, and not after the source branch was deleted.
- Issues and MRs filter by status (Open, Closed, All, and Merged on MRs; Open by default), and a merged or closed row says so. The MRs tab also filters by reviewer.
- The panel remembers its tab and its filters, also when an item is opened and closed.

### Changed

- Requires Paseo 0.23.0.
- An issue or merge request opened in a tab gets a workspace tab of its own with its title, instead of a tab strip inside one **GitLab item** panel. **GitLab item** tabs from an earlier version show as unavailable and can be closed.
- The panels and the header button are hidden from people who are not allowed to use the plugin on a protected host.
- Diffs and the repository's file viewer are highlighted with the highlighter of Paseo's editor, for every language it knows, with the old line tokenizer as the fallback on phones or when Paseo's highlighter cannot be found. The old and new sides of a hunk are parsed apart, so a comment opened in removed lines no longer colors the added ones, and a file whose hidden lines were loaded is parsed whole.
- An issue's Branch row marks the branch that is checked out with a checkmark instead of a dimmed switch button.
- **Resolve with agent** asks the agent to rebase the source branch onto the target branch and push it with `--force-with-lease`, instead of merging the target branch in without force-pushing.
- Issues and MRs filter by **Assignee** and **Author** (and **Reviewer** on MRs) instead of the Assigned / Created / All switch. Each opens a list of people with you first, searches everyone on the GitLab, and defaults to assigned to you; the lists come from GitLab with these filters instead of being cut from your own items. With no person picked, they show everything you can see (merge requests from GitLab 19.3 on).
- The filter chips of Issues and MRs stay in one row, which scrolls sideways (also with the mouse wheel) when the panel is narrow.
- A filtered issue or MR list leaves out of its rows what the filters already say: the selected labels and the filtered assignee, author or reviewer. A row's Assignee, Author or Reviewer line is hidden when nobody else is left on it.

### Removed

- The `gitlab` CLI and the MCP server. The agent tools replace them; remove the `gitlab` entry from your MCP configuration if you added one. `~/.config/gitlab-router/config.json` is no longer read.
- The Review tab. Its merge requests are the MRs tab with **Reviewer** set to you, and the header badge still counts them.
- The event router, subscriptions, the coordinator, `gitlab snapshot`, `gitlab daemon`, the `routing-gitlab-events` skill and the event settings. They were built on `paseo-fleet-kit` and the channels protocol, which this repository no longer carries.

### Fixed

- On Windows, glab is found in its default install folder when it is not on the daemon's `PATH`, for example because it was installed while Paseo was running.
- **Resolve with agent** says what the agent does: rebase and push with `--force-with-lease`, not merge the target branch.
- Images in descriptions and comments load with the account of the panel they are in.
- A branch created from an issue shows in the issue's Branch row at once. The row read GitLab's branch list, which GitLab caches for 30 seconds, so it could keep offering "Create branch" for a branch that already existed.

### Changed

- Moved to [shrugal/paseo-plugins](https://github.com/shrugal/paseo-plugins), which continues [kern0x1b/paseo-plugins](https://github.com/kern0x1b/paseo-plugins). Install with `paseo plugin add git:shrugal/paseo-plugins:plugins/paseo-gitlab`.

## 1.1.0 - 2026-10-02

### Added

- Support for the **Paseo Fleet Protocol v1** (`paseo-fleet/v1`) event envelope.
- Multi-instance disambiguation with `instance` (`host`), `scope` (`projectPath`), and fully qualified `urn:gitlab:<host>:<project>:<type>:<id>`.
- Deterministic `reply_action` mapping directly to `gitlab_create_mr_note` or `gitlab_create_issue_note` with project and item coordinates.

## 1.0.0 - 2026-09-25

### Added

- Standalone CLI (`gitlab` / `paseo-gitlab`): inspect MRs, issues, todos, pipelines, manage subscriptions, daemon, and MCP server
- Background event router daemon (`gitlab daemon`): real-time event polling, working-hours gating, and direct push delivery to Paseo agents via `paseo send`
- Fleet subscription registry (`src/subscriptions.js`): specificity-based routing (MR, issue, branch ref, event type, author) with a default route to the coordinator
- Daemon health monitor (`src/health.js`): streak-based failure detection, alert delivery to coordinator agent, threshold gating, and recovery notifications
- Stdio Model Context Protocol (MCP) server (`gitlab mcp`): exposes GitLab tools, todos, MR/issue notes, pipelines, and daemon subscription controls to AI agents
- Issue board panel: board switcher with create, rename, and delete; drag-and-drop cards between and within columns; column add/remove; create issue in column; author and milestone filters
- Tabs in main area for Issues and MRs: open items in persistent workspace tabs
- Label filter on Issues, MRs, and Review tabs with persistent choices per tab

## 0.1.0 - 2026-09-23

### Added

- The GitLab panel in the explorer sidebar: **To-Do**, **Issues**, **MRs**, **Review** and
  **Search** tabs, each with a count, a role filter (Assigned / Created / All), and a header
  button whose badge counts what is waiting on you
- Issue and merge-request detail rendered from GitLab's own HTML: edit title, description,
  assignees, reviewers and labels; close/reopen and toggle draft; threads with reply, resolve,
  edit/delete of your own notes, emoji reactions, and applying suggestions; Comment vs Start thread
- Merge-request review in the main area: a resizable, collapsible file tree; syntax-highlighted
  diff with wrap toggle, side-by-side, hide-whitespace, and expandable context; **Viewed** per
  file (remembered by a fingerprint of the diff); scopes for the whole MR, since your last review,
  a push, or a single commit; keyboard navigation (`j`/`k`/`v`/`s`/`w`/`x`/`t`)
- Line and range comments that stack into a local review, then **Submit your review** to one of the
  workspace's agents (as a single message) or to GitLab (drafts published together, optionally with
  an approval); or ask an agent about a line immediately
- Merge controls behind confirmations: approve/revoke, merge, merge-when-checks-pass, cancel
  auto-merge, and rebase; a conflict badge with **Resolve with agent**
- Pipelines and jobs: stages, job status and logs, retry/play/cancel, run a pipeline, artifacts,
  full log, and sending a failed job to an agent with its log
- Repository browser: file tree at any ref with a syntax-highlighted viewer, commit history with
  per-commit diffs, and branches with ahead/behind counts, compare, create-MR, create and delete
- Send any issue, MR or failed job to a Paseo agent; a `@GitLab` attachment source for composers
- Several GitLab accounts, each with its own keychain token; a workspace uses the GitLab its
  `origin` points at, with a per-workspace switcher and isolated per-account caches
- A built-in demo backend (`https://demo.gitlab.local`) that serves fictional data with no
  account, no token, and no network

### Security

- The token is verified, stored in the OS keychain (written through stdin, one item per host), and
  never returned to the client; https-only hosts; server-side image proxy limited to the connected
  host with magic-byte sniffing and no inline SVG; GitLab HTML sanitised against an allowlist

[Unreleased]: https://github.com/shrugal/paseo-plugins/commits/main/plugins/paseo-gitlab
