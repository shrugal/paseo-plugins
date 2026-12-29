# Upstream

This folder is `plugins/lsp` from [emosenkis/paseo-plugins](https://github.com/emosenkis/paseo-plugins), Eitan
Mosenkis's fork of the plugin that Protego Health wrote in
[Covered-Health/paseo-plugins](https://github.com/Covered-Health/paseo-plugins). It is MIT licensed and was imported
with `git subtree` at commit `d257187` (version 0.2.0), so its commits keep their original authors in this
repository's history. [LICENSE](LICENSE) is upstream's, unchanged. The changes in this copy are this repository's,
under the same MIT license.

See [OVERVIEW.md](OVERVIEW.md) for what the plugin does and how to configure it, and
[examples/](examples/README.md) for a ready-to-use TypeScript configuration.

## Changes in this copy

These are written in upstream's style, one commit each, so they can go back upstream as pull requests:

- The tests find the language servers through Node's module resolution, so they also pass when npm hoists them to
  a workspace root.
- A server entry takes a `settings` object, which answers `workspace/configuration` and is pushed with
  `workspace/didChangeConfiguration`.
- Hover and signature documentation is rendered as Markdown. This adds the `mdast-util-from-markdown` dependency.
- Tooltip code uses the editor's own parsers and highlight style, found through the same bundle lookup as completion.
- Ctrl/Cmd+hover underlines a symbol whose definition resolves.
- Navigation, hover, the Ctrl/Cmd underline and diagnostics in Paseo's diff viewer, which read the canvas diff's
  layout from its component's React state. For it, `editor.lookup`, `editor.inspect` and the symbol requests take
  `disk`, and lookups and inspections take `shown`.
- The server lists a file's symbols and searches workspace symbols across every server configured for the workspace.
- Code that other plugins mark with `data-lsp-*` attributes gets hover, navigation, the Ctrl/Cmd underline and
  diagnostics, read from the DOM, and a file that no server covers or that the checkout lacks is checked every 30
  seconds instead of every second, without an error.
- Pane lookup and completion work on Paseo 0.22 and 0.23. This ports Covered-Health's `3c07ff1` (`client/pane.ts` and
  the pane bundle in `client/metro.ts`), and tooltip colors read 0.23's table of editor languages.
- The caret's symbol is highlighted in editors and diffs, and jumps from a working diff stay in it when it shows the
  target. The idea is Covered-Health's `adec59b`; the code is written for this copy's diff viewer support.
- Windows: servers start through the SDK's `spawnProcess` and stop with `terminateProcess`, file URIs are compared in
  one form, and the tests use no Unix paths.

These stay in this copy:

- The plugin is built against the Paseo 0.23 SDK and requires Paseo 0.20.0 or later, for APIs such as `copyText`,
  the workspace layout and keyboard shortcuts. `package.json` pins `@getpaseo/plugin` and `@getpaseo/client` at 0.23.0.
- Every RPC and the subscription declare `workspace.write`, so collaborators on a protected host can use the plugin.
- An Outline tab in the Explorer that follows the focused file through Paseo's workspace layout API, with buttons to
  sort by name, filter by kind and fold to a level.
- Go to symbol in file (Mod+Shift+O) and in the workspace (Mod+Alt+O), as Paseo 0.20 actions with keys users can
  change, sharing the outline's kind filter, which each device keeps in plugin settings. The workspace dialog shows a
  spinner while language servers load and searches again as each one finishes.
- Default servers in the plugin settings, which stand in for a missing `.paseo/lsp.json`, and a settings screen
  that edits them, copies them as JSON and imports JSON. Upstream removed its settings screen on purpose, so these
  are not meant to go back.
- A `.paseo/lsp.local.json` that turns servers of `.paseo/lsp.json` or the defaults on and off and merges options
  into them, by name or wildcard, for one checkout. Workspace search needs one of the two files, and its dialog
  creates the local file from the ticked default servers and adds it to `.gitignore`.
- An icon in the style of this repository's other plugins, `assets/icon.png`, rendered from `assets/icon.svg`.

Everything else, including the formatting and `tsconfig.json`, is upstream's. The plugin's own
`package-lock.json` is kept in step with `package.json`, because installs from Git run `npm ci` in the plugin
folder; in this repository's npm workspaces the root `package-lock.json` is the one that counts.

## Install from this repository

```bash
paseo plugin add git:shrugal/paseo-plugins:plugins/paseo-lsp
```

The plugin ID stays `lsp`, as upstream. Language servers are not bundled: install them on the daemon host and list
them in each workspace's `.paseo/lsp.json`.

## Merging upstream changes

Upstream is the `upstream-lsp` remote, and `upstream-lsp-origin` is the repository it was forked from, where fixes can
land first. On a fresh clone, add both once:

```bash
git remote add upstream-lsp https://github.com/emosenkis/paseo-plugins.git
git remote add upstream-lsp-origin https://github.com/Covered-Health/paseo-plugins.git
git config remote.upstream-lsp-origin.tagOpt --no-tags
```

Covered-Health's plugin has its own diff support (`client/diff.ts`, `client/diff-point.ts`), which conflicts with this
copy's, so port its changes by hand instead of merging. These show what is new since the last one ported, `3c07ff1`:

```bash
git fetch upstream-lsp-origin
git log -p 3c07ff1..upstream-lsp-origin/main -- plugins/lsp
```

The fork can be merged.

Upstream keeps the plugin in `plugins/lsp` of a larger repository, so split that folder out first, then merge it:

```bash
git fetch upstream-lsp
git subtree merge -P plugins/paseo-lsp -m "chore(lsp): merge upstream changes" \
  "$(git subtree split -P plugins/lsp upstream-lsp/main)"
```

`git subtree split` gives the same commits every time, so each merge only brings in what is new. Then run
`npm install` and `npm run check` at the root.
