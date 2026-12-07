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

- The tests find the language servers through Node's module resolution, so they also pass when npm hoists them to
  a workspace root. It is written in upstream's style, in one commit, so it can go back upstream as a pull request.

Everything else, including the formatting, `package.json`, `package-lock.json` and `tsconfig.json`, is upstream's.
In this repository's npm workspaces the root `package-lock.json` is the one that counts.

## Install from this repository

```bash
paseo plugin add git:shrugal/paseo-plugins:plugins/paseo-lsp
```

The plugin ID stays `lsp`, as upstream. Language servers are not bundled: install them on the daemon host and list
them in each workspace's `.paseo/lsp.json`.

## Merging upstream changes

Upstream is the `upstream-lsp` remote. On a fresh clone, add it once:

```bash
git remote add upstream-lsp https://github.com/emosenkis/paseo-plugins.git
```

Upstream keeps the plugin in `plugins/lsp` of a larger repository, so split that folder out first, then merge it:

```bash
git fetch upstream-lsp
git subtree merge -P plugins/paseo-lsp -m "chore(lsp): merge upstream changes" \
  "$(git subtree split -P plugins/lsp upstream-lsp/main)"
```

`git subtree split` gives the same commits every time, so each merge only brings in what is new. Then run
`npm install` and `npm run check` at the root.
