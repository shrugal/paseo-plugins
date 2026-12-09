# Upstream

This folder is [Quick Chat](https://github.com/5h0ov/paseo-quick-chat) by [5h0ov](https://github.com/5h0ov), MIT
licensed, imported with `git subtree` at version 0.3.0 (commit `95662d5`). Its commits keep their author in this
repository's history, and [LICENSE](LICENSE) is upstream's, unchanged. The changes in this copy are this
repository's, under the same MIT license.

## Changes in this copy

- A host dropdown at the top right of the Quick chats screen, with its tests and documentation (requires Paseo
  0.19.0). It is written in upstream's style, in one commit, so it can go back upstream as a pull request.
- An icon in the style of this repository's other plugins, `images/icon.png`, rendered from `images/icon.svg`.

Everything else, including the formatting, the tests (vitest) and `package.json`, is upstream's.

## Install from this repository

```bash
paseo plugin add git:shrugal/paseo-plugins:plugins/paseo-quick-chat
```

It keeps the original's plugin ID, `quick-chat`, so remove the original Quick Chat from that host first. Chats and
preferences stay where they are: the plugin finds the existing **Quick chats** workspace. Problems with this copy
belong in [this repository's issues](https://github.com/shrugal/paseo-plugins/issues), problems with the original
in [upstream's](https://github.com/5h0ov/paseo-quick-chat/issues).

## Merging upstream releases

Upstream is the `upstream-quick-chat` remote. On a fresh clone, add it once:

```bash
git remote add upstream-quick-chat https://github.com/5h0ov/paseo-quick-chat.git
```

Then merge its latest release into this folder:

```bash
git fetch upstream-quick-chat
git subtree merge -P plugins/paseo-quick-chat -m "chore(quick-chat): merge upstream changes" upstream-quick-chat/main
```

Then run `npm install` and `npm run check` at the root.
