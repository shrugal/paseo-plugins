# Prompt bubble

Prompt bubble redraws the prompts you send in an agent chat. Paseo shows a prompt as plain text, so
Markdown stays as raw symbols and blocks that other tools add to a prompt show their markup. This
plugin draws the same prompt with formatting.

## What it draws

- **Markdown.** Headings, lists, emphasis, links, and code, with Paseo's own Markdown style. Fenced
  code blocks get their own background, and the bubble is a shade off Paseo's code color, so inline
  code stands out from it too. A code block keeps its lines unwrapped and scrolls when it is wider than
  the bubble or longer than 20 lines. Other text wraps, even a long run with no spaces.
- **Pasted images.** Thumbnails above the text. Selecting one opens it full size.
- **Annotations as quotes.** A `<chat-selection>` block, as the annotations plugin writes it,
  becomes a Markdown-style quote of the passage, labelled with where it came from, followed by your
  comment. A `<browser-element>` block becomes a quote of the element's text, labelled with the
  page's host, with its selector.
- **Copy and time.** Each prompt shows when it was sent and a button that copies the prompt as sent.

## How it works

The plugin replaces each prompt row in the timeline with its own row. The prompt text is not
changed, and the agent receives the same prompt as before. A prompt that carries something the
plugin cannot draw, such as an attachment, keeps Paseo's own bubble.

Paseo 0.19.2 does not pass a prompt's images to plugins. The plugin finds them in the agent's
timeline on the daemon, so a prompt's thumbnails can appear a moment after its text.

## Setup

Requires Paseo 0.19.0 or later. There are no settings.

If another plugin also redraws prompts, turn its prompt bubble off. For example, turn off
**Enhanced prompt bubble** in Better Paseo's settings. Otherwise the two plugins compete for the same
row.

## Data and limits

- Images are read by the plugin's daemon code from Paseo's uploads folder, the folder where Paseo
  stores pasted images, and sent to the app that shows the chat. To find which images belong to a
  prompt, it reads the agent's timeline from the daemon. The plugin reads no other files and sends
  nothing to other services.
- Images larger than 15 MB show a placeholder instead of a preview.
- Paseo does not give plugins the rewind menu of its own bubble, so redrawn prompts have none.
- Pending prompts show Paseo's bubble until the daemon has stored them.
