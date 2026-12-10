# paseo-file-search

A Paseo plugin that searches the text of a workspace's files from the Explorer, with Ctrl/Cmd+Shift+F,
syntax colors and results that open in Paseo's editor. See [OVERVIEW.md](OVERVIEW.md) for what it
does and its limits.

## Layout

| Path                  | Holds                                                                        |
| --------------------- | ---------------------------------------------------------------------------- |
| `index.client.tsx`    | Registers the Search tab, the **Find in files** action, its keys and its row |
| `client/panel.tsx`    | The Search tab: query, options, filters, summary and result rows             |
| `client/results.ts`   | Joins streamed batches and lays out file and match rows                      |
| `client/tokens.ts`    | Asks the daemon for each file's syntax colors as its rows render             |
| `client/spans.ts`     | Cuts a row into colored and matched spans                                    |
| `client/colors.ts`    | Paseo's syntax theme, the light or dark scheme, and color helpers            |
| `client/focus.ts`     | Hands the shortcut's selected text to the tab and focuses its field          |
| `server/grep.ts`      | Runs `git grep` and streams its output as results                            |
| `server/match.ts`     | Finds the matched spans in a line and cuts long lines to a window            |
| `server/globs.ts`     | Turns the include and exclude fields into Git pathspecs                      |
| `server/highlight.ts` | Parses whole files with `@getpaseo/highlight` and returns colors for lines   |
| `shared/contract.ts`  | The `search.stream` subscription and the `highlight.lines` RPC               |

## Development

Run from the repository root:

```bash
npm run typecheck -w paseo-file-search
npm test -w paseo-file-search
```

The tests run `git grep` in temporary folders. Install the folder by path, then reload after each
change:

```bash
paseo plugin install /absolute/path/to/plugins/paseo-file-search --id file-search
paseo plugin reload file-search
```

`package-lock.json` in this folder is the one Paseo's `npm ci` uses when it installs the plugin from
Git; keep it in step with `package.json`.
