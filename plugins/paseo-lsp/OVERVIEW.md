# Language support for the native editor

Adds code navigation, diagnostics, hover information, signature help, autocomplete, and symbol rename to Paseo’s desktop/web file editor. Open files normally using Paseo’s file browser or file links. Use F12 for definition, Shift+F12 for references, or Cmd/Ctrl-click for definition. Holding Cmd/Ctrl over a symbol underlines it once its definition resolves, as a link that the click follows. Multiple results open the Refs tab in the Explorer sidebar, showing the queried symbol and source location separately from jump history. Click a result to open its file with the symbol range selected. A single result opens directly. Empty results and errors show a brief notification; details remain available in Refs.

Open file editors show LSP error/warning squiggles with mouseover messages. Unsaved buffers sync after a short pause; diagnostics refresh approximately once per second. Squiggles require the CSS Custom Highlight API available in current desktop browsers and Paseo Electron. Pausing the caret on a symbol marks its uses in the file, if the server supports document highlights. Hovering over other symbols shows their type/signature and documentation when the server supports hover. Tooltips inherit the editor’s monospace font and color code blocks and signatures with the editor’s own syntax colors, for every language the editor highlights. If those editor internals cannot be found, Python and TypeScript/JavaScript fall back to built-in colors. Documentation written in Markdown is rendered with paragraphs, lists, headings, emphasis, code spans and rules, in the interface font; server HTML is shown as text and never executed. Inside a call, pausing the caret shows the active function signature and highlights the current argument. Ctrl+Shift+Space invokes signature help explicitly; Escape dismisses tooltips. Completion suggestions appear while typing or with Ctrl+Space; use arrow keys and Enter or Tab to accept, or Escape to dismiss. Completion edits participate in normal editor undo. Suggestions requiring snippets, extra edits, or commands are omitted. Only mounted buffers are supplied; closed files are not checked proactively.

Paseo’s diff viewer gets the same lookups on the lines of a file’s new side. Cmd/Ctrl-click a symbol to go to its definition, or click it and press F12 or Shift+F12. Hovering shows its documentation, and holding Cmd/Ctrl underlines it once its definition resolves. Errors and warnings show as squiggles, checked about once per second for the files on screen. The diff shows files as Git sees them, so the language server reads a file from disk unless an editor has it open, and a line counts only while its text still matches that file: removed lines, lines of an older commit and lines that an unsaved editor has changed get no lookups and no squiggles. Clicking a symbol also marks its other uses in that file; Escape removes the marks. A jump that starts in a working diff stays there when the diff shows its target, expanding a collapsed file if needed, and otherwise opens the file. Back and forward return to the diff for places it showed.

Code that other plugins show gets the same lookups when they mark it for this plugin, as the GitLab plugin does in its merge request diffs: hover documentation, Cmd/Ctrl-click, F12 and Shift+F12 after a click, the Cmd/Ctrl underline and squiggles, on the lines that still match the file. A Cmd/Ctrl-click on a symbol there is this plugin's and does not reach the other plugin. See [Code in other plugins](#code-in-other-plugins).

Press **F2** in a native editor to rename a symbol. Enter the new name or cancel with Escape. Rename opens affected files in native tabs and checks their current buffers. For changes across files, review the proposed diffs in a confirmation dialog or open the diff tab before confirming or canceling. Confirmed edits enter the native editor buffers. Saving follows Paseo’s normal behavior, including autosave when enabled; undo is per file. External targets, file operations, conflicting panes, stale buffers and invalid edits fail before applying changes. Rename is limited to 30 affected files and the existing buffer limits.

The **Outline** tab in the Explorer lists the symbols of the file in the focused pane as a tree with an icon for each kind; open it with **Show outline** in the Command Center. It follows the file you work in and keeps the last file while an agent or terminal has focus. Unsaved edits show half a second after typing pauses, the symbol that holds the cursor is marked, and folded symbols stay folded while edits move them. Press a symbol to select its name in the editor.

The buttons beside the file name sort and filter the outline and fold it. **Sort by name** orders the symbols at each level alphabetically instead of by position. **Filter by kind** shows a chip for each kind in the file, with its count: press one to hide or show that kind, hold one to show only that kind in every file, and press **Show all** to clear the filter. A symbol of a hidden kind stays, dimmed, while it holds symbols that show. The sort applies to every file and is kept with the tab. The filter applies to every file too, is shared with the symbol dialogs, and is kept on each device. The fold button steps from all expanded to only the first level expanded to all collapsed, and back; its tooltip names the next step.

**Go to symbol in file** (Cmd/Ctrl+Shift+O) lists the file’s symbols and filters them as you type, in source order. **Go to symbol in workspace** (Cmd/Ctrl+Alt+O) searches the symbols of every language server configured for the workspace, including servers that no open file has started, and shows each match’s path. Since that starts every server, it searches only in a workspace with a `.paseo/lsp.json` or `.paseo/lsp.local.json`. Elsewhere, the dialog first lists the default servers that apply, all ticked; **Add** writes a `.paseo/lsp.local.json` that turns the ticked ones on and every other server off with `"*": false`, and the dialog turns into the search. In a Git repository, it also adds `.paseo/lsp.local.json` to the workspace’s `.gitignore`, unless Git already ignores the file. Use the arrow keys and Enter to open a symbol, or Escape to close the dialog. Below the search field, a chip for each kind among the matches applies the outline's filter: press one to hide or show that kind, hold one to show only that kind, and press **Show all** to clear the filter. A change here also changes the outline, and the other way round. A symbol opens like a definition, with its name selected, and joins the jump history; with no editor open, it opens in a new file tab. Both are also in the Command Center, and their keys can be changed under **Settings > Shortcuts**. A server that has just started may need a moment to read the workspace: while one is still loading, a spinner turns at the top right of the dialog, and the dialog searches again each time one finishes. Other notes show below the search field, such as TypeScript searching the workspace only once one of its files is open. Matches outside the workspace are left out, and a search shows up to 200 matches.

This plugin injects navigation listeners into the native editor using private React pane context. It does not create an editor, file browser, or file-tab system, and it does not save files. Paseo continues to own editing, undo, saving, conflicts, tabs and file opening. The plugin directory and installation ID are `lsp`.

To restart the current workspace’s language servers, open the Command Center (Cmd/Ctrl+K) and choose **Restart LSP servers**. Sessions stop and start fresh on the next editor request, using the current config and unsaved buffers. Other workspaces are unaffected.

Requires Paseo 0.20.0 or later and language servers installed on the daemon host. On Windows, servers that npm installs as `.cmd` scripts can be named without the extension, as on other systems, also by a path such as `./node_modules/.bin/server`. On a host shared with collaborators, they can use the plugin if they have the `workspace.write` permission, which lets them open terminals too.

Default servers for every workspace on a host are set under **Settings > Plugins > LSP**. Each server has a name, command, arguments, an optional workspace path, its file extensions and language IDs, and JSON fields for initialization options and server settings. Templates add basedpyright, ty, typescript-language-server or lua-language-server, and a new server goes to the top of the list. Changes save on their own a second after the last edit, once every field is valid. **Export as JSON** copies the servers in the format of a workspace file, and **Import as JSON** merges pasted JSON in that format by name: a server replaces the one of the same name, `null` removes it, and other names are added at the top. A workspace’s **`.paseo/lsp.json`** lists its servers, usually in version control. A workspace with this file uses only its servers; one without it uses the default servers, except a default whose path the workspace lacks. For example:

```json
{
  "servers": {
    "python": {
      "command": "basedpyright-langserver",
      "args": ["--stdio"],
      "languages": { "py": "python", "pyi": "python" },
      "settings": { "basedpyright.analysis.typeCheckingMode": "standard" }
    },
    "backend-python": {
      "path": "backend",
      "command": "./.venv/bin/basedpyright-langserver",
      "args": ["--stdio"],
      "languages": { "py": "python", "pyi": "python" }
    },
    "typescript": {
      "command": "typescript-language-server",
      "args": ["--stdio"],
      "languages": { "ts": "typescript", "tsx": "typescriptreact", "js": "javascript", "jsx": "javascriptreact" },
      "initializationOptions": { "tsserver": { "useSyntaxServer": "never" } }
    }
  }
}
```

`initializationOptions` go to the server's `initialize` request. `settings` answer the server's `workspace/configuration` requests and are also sent once with `workspace/didChangeConfiguration` after startup. Write them as nested sections or as VS Code-style dotted keys, as in the example; both merge into one tree. Each server reads its own keys, as documented by that server.

A workspace’s **`.paseo/lsp.local.json`** changes the servers of `.paseo/lsp.json`, or the default servers where that file is missing, for one checkout; keep it out of version control. It has the same `servers` object, where each key names the servers it changes: `true` turns a server on with its options, `false` or `null` turns it off, and an object turns it on and merges into its options, nested objects key by key, while other values such as arrays replace. An object can also add a server, with at least `command` and `languages`. A `*` in a key matches any characters, so `"*"` matches every server. When several keys match a server, they apply in order of the characters before the first `*`, fewest first, and the exact name last, so a more specific key changes the result of a broader one. A key that ends in `!`, such as `"php!"`, replaces the server's options with its object instead of merging, and `true` there restores the options from `.paseo/lsp.json` or the defaults; later keys still merge over it. For example, this turns off every server but `php`:

```json
{ "servers": { "*": false, "php": true } }
```

and this keeps the `php` server's options and adds a license key:

```json
{ "servers": { "php": { "initializationOptions": { "licenceKey": "…" } } } }
```

Omit `path` to cover the workspace root. A specified path must be an existing directory inside the workspace. For each extension, the deepest matching directory wins: `backend` covers its descendants but not `backend-other`. Multiple servers for the same language are supported; overlapping extension mappings at the same canonical directory are rejected. Each process launches with its scoped directory as **CWD**, LSP `rootUri`, and workspace folder. Relative executable paths and arguments are interpreted from that directory. Unsaved buffers are sent only to their winning profile; returned targets can still point anywhere inside the workspace.

Both files are read and validated on every navigation lookup. Saved changes take effect on the **next lookup**, without a plugin reload. Changes to parsed profiles restart that workspace's sessions, including buffer assignments. Invalid or missing config stops old sessions and reports an error; it never falls back to stale settings. JSON whitespace changes alone do not restart servers. Each file is limited to 256 KiB.

Python is verified with **basedpyright**. Install it on the daemon host, for example with `uv tool install basedpyright`, or use a project-local executable as above. A ty profile uses `"command": "ty"`, `"args": ["server"]`, and the same Python language mapping; ty itself is not yet verified. JavaScript/TypeScript needs `typescript-language-server` and `typescript` on the daemon PATH. Remove the example `backend-python` entry unless that directory and executable exist.

Language servers run on the workspace host over stdio. LSP requests send text from mounted native editor buffers in the same host/workspace, including unsaved edits. Paseo retains modified native tabs; unmounted files are read by the language server from disk. The plugin uses Paseo’s existing RPC connection and opens no additional network service. Different unsaved versions of the same non-source file in multiple panes must be reconciled before navigation.

Verified on Paseo 0.23.0 with a Windows host and TypeScript: navigation in editors and working diffs, diagnostics, hover, autocomplete and symbol highlights. Verified on Paseo 0.15.0 on Linux with Python navigation, references, diagnostics, hover, signature help, autocomplete, rename, and server restart. The adapter depends on private React DOM keys, native editor selectors, CodeMirror DOM tiles, and Metro module loading for autocomplete. In the diff viewer it reads the layout of Paseo’s canvas diff from that component’s private React state. A Paseo update can break it and require an adapter update. It checks shapes and host/workspace identity; unrelated editors are left untouched. Mobile is unsupported. The adapter is mounted through the plugin’s sidebar contribution on its selected host; hiding that contribution or selecting a different plugin host can disable its listeners.

Workspace-external dependency locations are omitted and counted. A navigation request allows up to 30 buffers, 2 MiB per file and 8 MiB total, and returns up to 500 results. Lookups time out after 30 seconds; sessions expire after five idle minutes. Only basedpyright and TypeScript have been verified. Configured server executables are trusted host programs, and this plugin does not sandbox them.

Definition and usage jumps retain per-host/workspace browser-style history in Refs. Alt+Left goes back; Alt+Right goes forward while focus is in an editor. On macOS, Ctrl+- and Ctrl+Shift+- do the same. The mouse back and forward buttons work while the pointer is over an editor. Click any history location to revisit it. New jumps after going back replace the forward trail. Successful jumps preserve the source selection; failed or empty lookups add no history. History lasts until the plugin disconnects/reloads. Locations are line/column snapshots, so edits can move their meaning or make them unavailable.

## Code in other plugins

A plugin that shows code of a workspace file, such as a diff or a file at another revision, can let this plugin look up its symbols by marking the code with `data-lsp-*` attributes. Nothing is registered and nothing is imported; without this plugin, or on iOS and Android, the marks do nothing.

```html
<div data-lsp-code="1" data-lsp-host="HOST_ID" data-lsp-workspace="WORKSPACE_ID">
  <section data-lsp-path="src/greet.ts">
    <div><span>42</span><span data-lsp-line="42">export function greet(name: string) {</span></div>
    <div><span>−</span><span>  return "hi";</span></div>
    <div><span>43</span><span data-lsp-line="43">  return `hi ${name}`;</span></div>
  </section>
</div>
```

- `data-lsp-code` marks the root and gives the version of this contract, `1`. Only lines inside a root count, and roots of other versions are ignored.
- `data-lsp-host` is the host's ID (`host.id` in a panel's props), `data-lsp-workspace` the workspace's ID, and `data-lsp-path` the file's path relative to the workspace, with `/` separators. Each is read from the line or the closest element above it that has it, up to the line's root, so they can sit on the root, on an element per file, or on the line.
- `data-lsp-line` marks the element that holds one line and gives its number, counting from 1. The element's text must be exactly that line: put line numbers, `+`/`−` signs, placeholders and widgets in other elements, and keep tabs as tabs. Spans inside the line, for syntax colors, and wrapping are fine.
- Mark only lines of the file you name. A diff marks its new side, added and context lines; removed lines stay unmarked. A line may be marked twice, as in a side-by-side diff, but only with the same text.
- You do not need to check that the code is the file's current version. Requests send the marked text, and the language server answers only for lines that still match the file on disk, or in an open editor; other lines get no lookups and no squiggles. A file that the checkout does not have, such as one a merge request adds while another branch is checked out, gets none either, and its squiggle checks show no error.
- Never let content you did not write carry `data-lsp-*` attributes, such as HTML rendered from Markdown.

From React Native, `dataSet` renders data attributes on the web: `<Text dataSet={{ lspLine: 42 }}>` becomes `data-lsp-line="42"`. React Native's types do not declare `dataSet`, so cast the props.

Lookups and squiggles cover the marked files with a line on screen. A plain click remembers the character that F12 and Shift+F12 look up. A Cmd/Ctrl-click on a word is taken before the page's own handlers see its pointer, mouse and click events; every other click reaches them. A jump opens through the Paseo pane around the code, or as a file tab of the workspace. Back and forward work while focus is inside a root and return to the marked file and line as a file tab. Completion, signature help and rename need an editor and are not offered.
