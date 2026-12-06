# Paseo plugins

Plugins for [Paseo](https://paseo.sh), kept in one repository.

## Plugins

Install any plugin straight from this repository by pointing at its folder:

```bash
paseo plugin add git:shrugal/paseo-plugins:plugins/<name>
```

| Folder                                                       | What it does                                                          |
| ------------------------------------------------------------ | --------------------------------------------------------------------- |
| [`plugins/paseo-gitlab`](plugins/paseo-gitlab)               | Mini GitLab in Paseo: explorer UI, CLI and MCP server                 |
| [`plugins/paseo-prompt-bubble`](plugins/paseo-prompt-bubble) | Draws your prompts with Markdown, pasted images and annotation quotes |
| [`plugins/paseo-plugin-sync`](plugins/paseo-plugin-sync)     | Keeps plugins and their settings in sync across linked hosts          |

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

## License

MIT, see [LICENSE](LICENSE).
