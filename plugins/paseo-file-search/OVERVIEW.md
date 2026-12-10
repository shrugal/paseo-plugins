# File search

File search adds a **Search** tab to the Explorer that searches the text of the workspace's files.
Results stream in as they are found, grouped by file and colored like Paseo's editor. Selecting a
result opens the file in Paseo's own file tab at that line.

## Searching

- Open the tab with **Ctrl+Shift+F** (**Cmd+Shift+F** on macOS) or **Find in files** in the Command
  Center. Text you have selected, on one line, becomes the query.
- The search runs a moment after you stop typing, or at once on Enter.
- The buttons in the field match case, match whole words, and switch to a regular expression.
- The filter button shows two fields for files to include and to exclude. Each takes globs separated
  by commas, such as `src, *.{ts,tsx}` or `*.min.js, vendor`. A glob without a leading `/` or `./`
  matches at any depth, and a folder name matches everything in it.
- The summary row collapses or expands every file and searches again.

## Keyboard shortcut

Paseo uses the same keys for **Toggle focus mode**, and on a tie Paseo runs its own action. To use
the keys for search, open Settings → Shortcuts and either set **Find in files** to Ctrl+Shift+F
yourself or give focus mode other keys. Shortcut settings are kept on each device.

## How it works

The daemon runs `git grep` in the workspace folder. It covers tracked and untracked files and leaves
out ignored and binary files. A folder that is not a Git repository is searched the same way, and its
`.gitignore` files still apply. Regular expressions use Git's Perl-compatible engine where Git has
one, otherwise its extended regex syntax.

Syntax colors come from Paseo's own highlighter, `@getpaseo/highlight`. The daemon parses each file
whole, for the results on screen only, so a line inside a comment, a string or a PHP block gets the
color it has in the editor. The colors follow the syntax theme in Settings → Appearance, read from the
settings Paseo keeps in the web and desktop apps; phones use Paseo's default theme.

## Setup

Requires Paseo 0.20.0 or later and Git on the daemon host. There are no settings.

## Data and limits

- A search stops at 2,000 results and says so. Narrow it with a longer query or the file filters.
- A long line shows a window around its first match, and leading indentation is left out.
- Files above 768 KiB and languages Paseo's highlighter does not know stay uncolored.
- A file that changed after the search keeps its uncolored rows until the next search.
- Paseo's file tab opens at the line, not at the column of the match.
- Search reads only files inside the workspace folder and sends nothing to other services.
