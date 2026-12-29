# File search

File search adds a **Search** tab to the Explorer that searches the text of the workspace's files.
Results stream in as they are found, grouped by file and colored like Paseo's diffs. Selecting a
result opens the file in Paseo's own file tab at that line.

## Searching

- Open the tab with **Ctrl+Shift+F** (**Cmd+Shift+F** on macOS) or **Find in files** in the Command
  Center. Text you have selected, on one line, becomes the query.
- The search runs a moment after you stop typing, or at once on Enter.
- The buttons in the field match case, match whole words, and switch to a regular expression.
- The filter button shows two fields for files to include and to exclude. Each takes globs separated
  by commas, such as `src, *.{ts,tsx}` or `*.min.js, vendor`. A glob without a leading `/` or `./`
  matches at any depth, and a folder name matches everything in it.
- The summary row switches between a list of files and a tree of their folders, collapses and
  expands the results, and searches again. In the tree the collapse button goes from everything open
  to only the top level open, then to everything closed, and back. A new tab starts in the view you
  picked last.
- File rows look like those of the Files tab, with the same file icons.

## Word search

In a file, the first press of **Ctrl+D** (**Cmd+D** on macOS) selects the whole word under the
cursor and marks its other occurrences in the file, with match case and whole word on. A selection
inside one word grows to the whole word; any other selection on one line stays selected and is looked
for as it is. Each further press selects the next occurrence in the same file, and after the last one
the first again; **Ctrl+Shift+D** goes the other way. The occurrences come from the editor, unsaved
changes included, and the marks stay while the selection is on one of them. The keys only work in the
current file: they do not search the workspace and leave the Search tab as it is.

A press counts as a further one only while the selection is the one the last press made. Moving the
cursor, or selecting something else, makes the next press a first one again, which never jumps.

A diff has no cursor, so there the word is the one you clicked last. A press after a click opens the
file with that word selected and marked, and from there the keys go on in the editor. Where the file
differs from the diff, the next occurrence after the clicked spot is selected instead. A word on a
removed line is not in the file, so a press there does nothing. This works in Paseo's own diffs and in code that other plugins mark for the LSP
plugin, such as the GitLab plugin's merge request diffs.

When an agent's message field has the focus, these keys keep starting dictation and voice mode, as in
Paseo.

## Keyboard shortcut

Paseo uses the same keys for **Toggle focus mode**, and on a tie Paseo runs its own action. To use
the keys for search, open Settings → Shortcuts and either set **Find in files** to Ctrl+Shift+F
yourself or give focus mode other keys. Shortcut settings are kept on each device.

## How it works

The daemon runs `git grep` in the workspace folder. It covers tracked and untracked files and leaves
out ignored and binary files. A folder that is not a Git repository is searched the same way, and its
`.gitignore` files still apply. Regular expressions use Git's Perl-compatible engine where Git has
one, otherwise its extended regex syntax.

Syntax colors come from `@getpaseo/highlight`, the highlighter of Paseo's diffs and code blocks. The
daemon parses each file whole, for the results on screen only, so a line inside a comment, a string or
a PHP block gets the color it has in a diff. Paseo's editor uses another highlighter, so some words have
a different color there. The colors follow the syntax theme in Settings → Appearance, read from the
settings Paseo keeps in the web and desktop apps; phones use Paseo's default theme. The code's size
follows the code font size there, from Paseo 0.22 on.

## Setup

Requires Paseo 0.20.0 or later and Git on the daemon host. There are no settings.

On a host shared with other accounts, everyone who may read its workspaces can search them.

## Data and limits

- A search stops at 2,000 results and says so. Narrow it with a longer query or the file filters.
- A long line shows a window around its first match, and leading indentation is left out.
- Files above 768 KiB and languages Paseo's highlighter does not know stay uncolored.
- A file that changed after the search keeps its uncolored rows until the next search.
- Paseo's file tab opens at the line; the plugin then selects the match in the editor.
- Reading the editor's cursor and a diff's clicked word relies on Paseo's internal page structure,
  as the LSP plugin does, and can stop working after a Paseo update until the plugin follows.
- The occurrence marks use the browser's CSS Custom Highlight API, so the desktop app and recent
  browsers show them; elsewhere the keys work without marks.
- Search reads only files inside the workspace folder and sends nothing to other services.
