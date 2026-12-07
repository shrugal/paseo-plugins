# paseo-prompt-bubble

A Paseo plugin that draws your prompts with Markdown, pasted images, and annotation quotes. See
[OVERVIEW.md](OVERVIEW.md) for what it does and its limits.

## Layout

| Path                      | Holds                                                                                              |
| ------------------------- | -------------------------------------------------------------------------------------------------- |
| `index.client.tsx`        | Registers the `user_message` transformer and the `prompt-bubble` renderer                          |
| `client/transform.ts`     | Decides which prompts the plugin draws                                                             |
| `client/blocks.ts`        | Splits a prompt into Markdown and `<chat-selection>`/`<browser-element>` quotes                    |
| `client/bubble.tsx`       | The bubble, its code blocks and the annotation quotes                                              |
| `client/colors.ts`        | Blends the bubble's color, so Paseo's inline code shows against it                                 |
| `client/images.tsx`       | Image thumbnails and the full-size view                                                            |
| `server/images.ts`        | Reads a pasted image from Paseo's uploads folder                                                   |
| `server/prompt-images.ts` | Finds a prompt's images in the agent's timeline, which Paseo 0.19.2 leaves out of what plugins get |
| `shared/contract.ts`      | The row schema and the `image.read` and `prompt.images` RPCs                                       |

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
