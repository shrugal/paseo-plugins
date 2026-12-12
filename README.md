# Paseo plugins

Plugins for [Paseo](https://paseo.sh), kept in one repository.

## Plugins

Install any plugin straight from this repository by pointing at its folder:

```bash
paseo plugin add git:shrugal/paseo-plugins:plugins/<name>
```

| Folder                                                       | What it does                                                           |
| ------------------------------------------------------------ | ---------------------------------------------------------------------- |
| [`plugins/paseo-gitlab`](plugins/paseo-gitlab)               | Mini GitLab in Paseo: explorer UI, CLI and MCP server                  |
| [`plugins/paseo-prompt-bubble`](plugins/paseo-prompt-bubble) | Draws your prompts with Markdown, pasted images and annotation quotes  |
| [`plugins/paseo-plugin-sync`](plugins/paseo-plugin-sync)     | Keeps plugins and their settings in sync across linked hosts           |
| [`plugins/paseo-quick-chat`](plugins/paseo-quick-chat)       | Chats without a project, with a host dropdown; copy of 5h0ov's plugin  |
| [`plugins/paseo-lsp`](plugins/paseo-lsp)                     | Language servers in Paseo's own editor; copy of emosenkis's LSP plugin |
| [`plugins/paseo-file-search`](plugins/paseo-file-search)     | Searches file contents from the Explorer with Ctrl/Cmd+Shift+F         |
| [`plugins/paseo-resources`](plugins/paseo-resources)         | CPU, memory, disk and Docker use per host; copy of ZedObaia's plugin   |

Use `--ref <branch|tag|commit>` to pick a version for the first install.

## Development

One `npm install` at the root sets up every package.

```bash
npm run check        # format check, typecheck and tests across all packages
npm test -w paseo-gitlab
```

Shared configuration is defined once at the root: `tsconfig.base.json`, `.prettierrc.json`,
`.githooks/commit-msg` and the dev dependencies in `package.json`. Each
package keeps only its own code, `package.json`, `CHANGELOG.md` and docs. See [AGENTS.md](AGENTS.md).

## Credits

The GitLab plugin and the repository setup come from [kern0x1b/paseo-plugins](https://github.com/kern0x1b/paseo-plugins)
by kern0x1b. This repository keeps that history and continues the GitLab plugin without the fleet, channels and
Slack parts.

The Quick Chat plugin is [5h0ov/paseo-quick-chat](https://github.com/5h0ov/paseo-quick-chat) by 5h0ov (version 0.3.0,
MIT), imported with git subtree and with a host dropdown added on top. Its folder keeps the original license notice;
[its UPSTREAM.md](plugins/paseo-quick-chat/UPSTREAM.md) lists the changes and how to merge upstream releases.

The LSP plugin is `plugins/lsp` from [emosenkis/paseo-plugins](https://github.com/emosenkis/paseo-plugins) by Eitan
Mosenkis (version 0.2.0, MIT), based on [Covered-Health/paseo-plugins](https://github.com/Covered-Health/paseo-plugins)
by Protego Health, imported with git subtree. Its folder keeps the original license notice;
[its UPSTREAM.md](plugins/paseo-lsp/UPSTREAM.md) lists the changes and how to merge upstream changes.

The Resources plugin is `plugins/resources` from [ZedObaia/paseo-plugins](https://github.com/ZedObaia/paseo-plugins)
by Zeyad Obaia (version 0.1.0, MIT), imported with git subtree, with changes that keep it from pinning Docker's
daemon. Its folder keeps the original license notice;
[its UPSTREAM.md](plugins/paseo-resources/UPSTREAM.md) lists the changes and how to merge upstream changes.

## License

MIT, see [LICENSE](LICENSE).
