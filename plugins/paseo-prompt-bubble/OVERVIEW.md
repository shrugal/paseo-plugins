# Prompt bubble

Prompt bubble redraws the prompts you send in an agent chat. Paseo shows a prompt as plain text, so
Markdown stays as raw symbols and blocks that other tools add to a prompt show their markup. This
plugin draws the same prompt with formatting.

## What it draws

- **Markdown.** Headings, lists, emphasis, links, and code, with Paseo's own Markdown style, including
  highlighted code blocks, diagrams, and whatever other plugins add to Paseo's Markdown.
- **Files, commands and skills.** A file you mentioned with `@` shows as its path, which opens the file.
  Commands and skills the agent knows are in bold.
- **Pasted images.** Thumbnails above the text. Selecting one opens it full size.
- **Annotations as quotes.** A `<chat-selection>` block, as the annotations plugin writes it,
  becomes a Markdown-style quote of the passage, labelled with where it came from, followed by your
  comment. A `<browser-element>` block becomes a quote of the element's text, labelled with the
  page's host, with its selector.
- **Long prompts.** Cut to a preview, with **Show more**.
- **Who sent it.** The author's name above each prompt, on hosts several people use.
- **Rewind, copy and time.** Each prompt shows when it was sent, a button that copies it, and, if the
  agent's provider can, one that rewinds the chat, the files or both to before it. After a rewind of the
  chat, the prompt is back in the composer for editing, unless you typed something there already.

## How it works

The plugin replaces each prompt row in the timeline with its own row. The prompt text is not
changed, and the agent receives the same prompt as before. A prompt with an upload that is not an image,
or with something a newer Paseo adds, keeps Paseo's own bubble.

## Setup

Requires Paseo 0.23.0 or later. There are no settings.

If another plugin also redraws prompts, turn its prompt bubble off. For example, turn off
**Enhanced prompt bubble** in Better Paseo's settings. Otherwise the two plugins compete for the same
row.

## Data and limits

- Images are read by the plugin's daemon code from Paseo's uploads folder, the folder where Paseo
  stores pasted images, and sent to the app that shows the chat. Everyone who may read the host's
  workspaces can load them. The plugin reads no other files and sends nothing to other services.
- The app asks the daemon for the agent's commands and abilities and for the host's accounts, and, for
  an image you just sent, reads the end of the chat's history to find the stored file.
- Images larger than 15 MB show a placeholder instead of a preview.
- Paseo does not tell plugins about attachments other than images, such as an issue. On the device that
  sent the prompt, Paseo's own bubble lists them; this one does not.
- A rewind brings back only the prompt's text, not its images. After a chat moved to another provider,
  older prompts still offer a rewind, and Paseo answers it with an error.
