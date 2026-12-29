# Upstream

This folder is `plugins/resources` from [ZedObaia/paseo-plugins](https://github.com/ZedObaia/paseo-plugins) by
Zeyad Obaia. It is MIT licensed and was imported with `git subtree` at commit `489e776` (version 0.1.0), so its
commits keep their author in this repository's history. Upstream keeps its license at the root of its repository;
[LICENSE](LICENSE) is a copy of it, unchanged. The changes in this copy are this repository's, under the same MIT
license.

See [OVERVIEW.md](OVERVIEW.md) for what the plugin does.

## Changes in this copy

These are written in upstream's style, one commit each, so they can go back upstream as pull requests:

- The Docker numbers no longer keep Docker's daemon busy. On btrfs, `docker system df` walks every container's
  writable layer to size it, which took 29 s on a NAS with 63 containers, and the screen started a new one as each
  ended. Disk use of images, volumes and build cache now comes from the Engine API without container sizes, one
  request per type (`GET /system/df?type=image` and so on, API 1.42 and later; socket proxies may refuse a repeated
  `type`), over the socket from `DOCKER_HOST` or the CLI's context. Older daemons and hosts reached over TCP or SSH
  keep the CLI's `system df`. Container sizes come from a "Calculate container sizes" button and are kept for
  10 minutes. Containers, their stats, disk use and container sizes are cached separately (every 10 s, 15 s,
  10 minutes, on request); a slow load stretches its source's wait to five times its duration, a failed one backs
  off, and the Docker section lists these queries with how long each took. The cache moved from `index.server.ts`
  to `server/cache.ts`, with tests.
- The screen polls only while the app is in the foreground and, on desktop and web, its window has focus. With
  Paseo's `useActionScope` it also stops while another page is open over it.
- The UI components come from `@getpaseo/plugin/client/ui`; `client/react-native` is its deprecated name.
- Collaborators on a shared host get a read-only screen. The summary and snapshot RPCs accept `daemon.read`, the
  actions still need `daemon.manage`, and the snapshot's `canChange` tells the screen whether to offer them.
- A Compose project links to the workspace it was started from, and archiving a workspace warns when that deletes
  a worktree with a Compose project still running from it (`server/archive.ts`, `shared/paths.ts`, with tests).

These changes need Paseo 0.23, so `package.json` builds against SDK 0.23.0 (upstream: 0.11.4) and
`paseo-plugin.json` requires `>=0.23.0`.

These stay in this copy:

- An icon in the style of this repository's other plugins, `assets/icon.png`, rendered from `assets/icon.svg` with
  upstream's gauge on an amber tile. It replaces upstream's `assets/icon.png`: on a merge conflict there, keep this
  one.
- `LICENSE`, copied from upstream's repository root.

Everything else, including the rest of `package.json`, `tsconfig.json` and the test runner (`tsx --test`), is
upstream's. So is the formatting: format changes with upstream's Prettier, 3.6.2, since a newer one rewraps lines
upstream wrote.

## Install from this repository

```bash
paseo plugin add git:shrugal/paseo-plugins:plugins/paseo-resources
```

The plugin ID stays `resources`, as upstream, so remove the listed `zedobaia/resources` from a host first. The
plugin keeps no settings, so nothing is lost.

## Merging upstream changes

Upstream is the `upstream-resources` remote. On a fresh clone, add it once:

```bash
git remote add upstream-resources https://github.com/ZedObaia/paseo-plugins.git
```

Upstream keeps the plugin in `plugins/resources` of a larger repository, so split that folder out first, then merge
it:

```bash
git fetch upstream-resources
git subtree merge -P plugins/paseo-resources -m "chore(resources): merge upstream changes" \
  "$(git subtree split -P plugins/resources upstream-resources/main)"
```

`git subtree split` gives the same commits every time, so each merge only brings in what is new. Then run
`npm install` and `npm run check` at the root.
