# paseo-prompt-bubble

A Paseo plugin that draws your prompts with Markdown, pasted images, and annotation quotes. See
[OVERVIEW.md](OVERVIEW.md) for what it does and its limits.

## Layout

| Path                      | Holds                                                                                       |
| ------------------------- | ------------------------------------------------------------------------------------------- |
| `index.client.tsx`        | Registers the `user_message` transformer and the `prompt-bubble` renderer                   |
| `client/transform.ts`     | Decides which prompts the plugin draws                                                      |
| `client/blocks.ts`        | Splits a prompt into Markdown and `<chat-selection>`/`<browser-element>` quotes             |
| `client/pills.ts`         | Marks file mentions as inline code, commands and skills bold                                |
| `client/bubble.tsx`       | The bubble and the annotation quotes                                                        |
| `client/collapse.tsx`     | Cuts a long prompt to a preview                                                             |
| `client/colors.ts`        | Blends the bubble's color, so Paseo's inline code shows against it                          |
| `client/images.tsx`       | Image thumbnails and the full-size view                                                     |
| `client/prompt-images.ts` | Finds the stored images of a prompt this device just sent, which Paseo lists without a path |
| `client/authors.ts`       | Decides whether to name a prompt's author                                                   |
| `client/rewind*.ts(x)`    | The rewind button and what it offers                                                        |
| `server/images.ts`        | Reads a pasted image from Paseo's uploads folder                                            |
| `shared/contract.ts`      | The row schema and the `image.read` RPC                                                     |

## Development

Run from the repository root:

```bash
npm run typecheck -w paseo-prompt-bubble
npm test -w paseo-prompt-bubble
```

Install the folder by path, then reload after each change:

```bash
paseo plugin install /absolute/path/to/plugins/paseo-prompt-bubble --id prompt-bubble
paseo plugin reload prompt-bubble
```
