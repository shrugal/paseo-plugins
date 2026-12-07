# Native editor navigation through an injected adapter

## Decision

Use Paseo’s existing file editor, file browser and native file tabs. The separate replacement editor has been deleted. Lack of a supported plugin API is a maintenance constraint, not evidence that injection is impossible.

The earlier read-only and replacement-editor prototypes were removed. The plugin now uses the directory and installation ID `lsp`; it adds a Refs results panel and leaves editing, saving and file tabs to Paseo.

## What the live app proved

On the installed macOS Paseo 0.11.2 application, a temporary probe loaded through the real plugin client:

1. Traversed a native DOM element’s React fiber ancestors to find the existing pane context, including host/workspace identity, file target and `openFileInWorkspace`.
2. Called that native function to open `tests/fixtures/usage.py` as a real Paseo file tab.
3. Recovered the live editable CodeMirror view and cursor using `EditorView.findFromDOM`. This worked across the plugin’s separately bundled CodeMirror and the app’s own instance.
4. Dispatched F12 through the injected DOM listener. basedpyright returned one definition; the plugin called native file opening and selected `greet` inside the native `symbol.py` tab.
5. Dispatched Shift+F12 there. basedpyright returned two usages, including the call in `usage.py`.

The probe and its logging RPC were removed afterwards. Production code contains no hard-coded workspace ID and does not open sample files automatically.

## End-to-end flow

- A sidebar contribution mounts one adapter for the selected host. It renders no separate UI. API updates update that adapter without restarting it on ordinary React re-renders.
- Document-level capture listeners handle F12, Shift+F12, Cmd/Ctrl-click only inside native `file-source-editor` elements with a matching host, file pane and editable CodeMirror view. Completion installs a CodeMirror extension built with the host instance, as described below.
- The adapter reads the native cursor and all mounted native buffers in that host/workspace. Duplicate source buffers use the focused source text. Conflicting copies of another file fail explicitly rather than silently choosing an unsaved version.
- Validated plugin RPC resolves the workspace on the daemon and reads `.paseo/lsp.json` and selects the most specific directory-scoped stdio language server profile by extension. Persistent sessions synchronize didOpen/didChange/didClose and document versions. TypeScript’s syntax-only fallback is disabled so navigation uses semantic project analysis.
- Microsoft vscode-jsonrpc handles framing and correlation. Both supported language servers use UTF-16 coordinates. Server-originated edits are rejected.
- Definition and LocationLink results become workspace-relative paths and exact ranges. Results, progress and errors publish to an in-memory store keyed by host/workspace. A supported workspace panel registered at `locations: ["explorer"]` renders the Refs tab in the right sidebar; `client.openPanel` reveals it only for multiple results. A single result opens directly. Empty results and errors use Paseo’s supported toast/butter-bar API without selecting the panel. Result clicks retain native file navigation. There is no floating results UI or custom context menu.
- The adapter calls the pane’s native `openFileInWorkspace` with the target and line range. It waits for the destination editor, then dispatches a plain selection transaction and focuses it. Existing native file-opening paths continue to work unchanged.
- Pane lookup checks private shapes at runtime. Unknown editors/hosts are not intercepted. Disposal removes DOM listeners and workspace results, cancels pending destination waits and releases language sessions. Request deadlines, idle eviction and plugin shutdown terminate server processes; POSIX process groups include children.

## Diagnostics

`client/intelligence.ts` observes mounted native editors every 250 ms, debounces changed documents for 350 ms and refreshes diagnostics at most once per second per visible pane. Each scope keeps its own persistent session; background intelligence uses a separate editor ID from explicit navigation so closing a navigation surface cannot race its overlays. All sibling buffers are synchronized, and a response is discarded if any supplied buffer changed while it was running. DOM ranges are rebuilt after viewport DOM changes/scrolls, and diagnostics are cleared immediately on document changes.

The bridge handles `publishDiagnostics` (filtering explicit stale document versions) and pull diagnostics when advertised. A server that omits diagnostic versions cannot provide the same stale-report guarantee. Invalid reports are discarded. CSS Custom Highlights draw wavy error/warning underlines without injecting foreign CodeMirror state fields or changing native text/history. Mouseovers use text-only tooltips; no server-provided HTML is executed. Missing workspace config and uncovered extensions do not produce repeated background toasts. Cleanup removes highlights/tooltips/listeners and releases processes. Closed files are not proactively analyzed.

Hover uses `textDocument/hover` after a 250 ms pointer pause and checks the advertised capability. LSP MarkedString/MarkupContent forms become bounded text/code blocks, preserving fenced language information. Code blocks and signatures are colored with Paseo’s own parser table (`getParserForFile`, keyed by extension; LSP language IDs and fence names map onto it), the host `highlightTree`, and `highlightingFor` on the hovered editor’s state, so tokens get the editor’s highlight classes and its theme colors for every language the editor supports. These modules come from the same Metro bundle lookup as completion. When they are missing, or a language yields no classes, standalone Lezer parsers color Python and TypeScript/JavaScript with theme-adjusted colors. Nothing is installed into Paseo’s CodeMirror. Tooltips inherit the native editor’s font. Markdown prose (MarkedString strings and markdown MarkupContent) is flagged per block and parsed on the client with `mdast-util-from-markdown`, which resolves CommonMark escapes, entities and hard breaks. The syntax tree maps to a fixed set of elements built from text nodes; raw HTML nodes become literal text, link targets only appear as titles, and images show their alt text. Plaintext content and unknown languages remain plain text. Pointer movement, scrolling, keystrokes, buffer changes and disposal invalidate outstanding responses. Diagnostic messages take precedence when hovering over a squiggle.

Signature help uses `textDocument/signatureHelp` after a focused caret/document change settles for 250 ms, or on Ctrl+Shift+Space. The server selects the call/overload; the client highlights the active parameter using LSP UTF-16 label offsets (or a string label). It renders signature labels with syntax coloring and preserves active-parameter emphasis; signature and parameter documentation keep their own markup kind and render like hover blocks. Old caret/document/focus generations cannot reopen a tooltip, and Escape keeps it dismissed until the context changes or it is explicitly invoked. Unavailable hover/signature support returns an empty result without tearing down a healthy diagnostic session.

Holding Ctrl or Cmd while the pointer is over a word in a native editor requests its definition after 100 ms on the background session. Only when a definition resolves does a CSS Custom Highlight underline the word and the editor show a pointer cursor, so keywords and unresolved names stay plain. The pointer must be over the word itself, not just snapped to the nearest text. Releasing the key, any other key, scrolling, window blur, buffer changes and disposal clear the underline; the normal hover tooltip is suppressed while the key is held.

## Rename

F2 requests `textDocument/prepareRename` when supported, then displays an accessible modal name input. The explicit `editor.rename` RPC synchronizes native buffers and requests `textDocument/rename`. Both `changes` and versioned `documentChanges` text-edit forms are validated; resource operations, external paths, duplicate targets, stale versions, invalid/overlapping ranges and excess payloads fail the whole request. Unsolicited `workspace/applyEdit` remains rejected.

The adapter opens every target in native tabs, checks the returned source snapshots, then recomputes the rename with all mounted buffers. For a cross-file rename, a confirmation dialog shows each proposed diff and can open a workspace diff tab. Cancel makes no edits; confirmation checks that the same editor copies and document snapshots remain before synchronous CodeMirror transactions apply any text edits. Targets newly introduced by the second response cause a retry instead of a partial rename. Changes use each editor's existing history and normal saving behavior, including host autosave; there is no workspace-wide undo or atomic transaction across editors. Plugin disposal cancels the name input, review and pending file opens. The server's project analysis determines which references are included.

## Outline and symbol search

`editor.symbols` asks the file's server for `textDocument/documentSymbol` with the current buffers. A DocumentSymbol tree and a flat SymbolInformation list both become one list in source order with a depth per symbol, capped at 5,000; a flat list is nested by range. Flat lists and workspace matches often give the whole declaration as a symbol's range, so a jump to one selects the first whole-word occurrence of its name inside that range (or the name before a parameter list), and its start when the name is not written there, as for `constructor`. `editor.workspace-symbols` sends `workspace/symbol` to every server configured for the workspace at once, starting sessions for servers that no buffer has started, and merges the answers: matches outside the workspace are dropped and counted, exact names rank before prefixes and other matches, and at most 200 return, each with the range its server sent. A server that has not answered after 10 seconds is reported in a note and left to finish. A `ResponseError`, such as tsserver's "No Project" before one of its files is open, becomes a note rather than a failure, so the session keeps running; a server that started less than five seconds ago and found nothing is reported as possibly still reading the workspace. Both requests use the background editor ID, so they share the diagnostics sessions and start no servers of their own for open files.

The Outline panel is a supported workspace panel at `locations: ["explorer"]`. It reads the focused pane's file through `useWorkspaceLayout`; the Explorer never takes focus, so the file stays while the user works in the panel. It finds that file's mounted native editor with the same private pane lookup as navigation and polls it every 250 ms: a new document loads at once and edits reload after 500 ms without changes. Rows are keyed by the names of a symbol and its parents, so folds survive edits that move them. `outlineRows` builds a tree from the depths, sorts siblings by name when asked, and keeps a symbol whose kind is hidden while a descendant shows, marking it as context; the cursor then marks the nearest shown parent. The sort is tab state (`useTabState`), folds are kept per file in memory, and the hidden kinds are the filter the symbol dialogs share, described below. The fold button applies a level, folding every shown parent at depth 1 or deeper, or every one, and skips a level that would change nothing; it leaves the folds of parents the filter hides alone. Pressing a row uses the navigation adapter's jump, which selects the name and records history.

The two symbol actions are Paseo 0.20 actions with `run`, default keybindings (`Mod+Shift+O`, `Mod+Alt+O`) and Command Center rows. `run` finds the focused file's native editor and opens a DOM `<dialog>` built on the rename dialog: a combobox input over a listbox. File symbols load once and are filtered on the client by a fuzzy match that keeps source order; the kind chips filter the last answer on the client too, without a new search, using the outline's `toggleKind` and `onlyKind`. The hidden kinds are a device-scope settings document, `symbol-filter`. Actions cannot read settings, so `client/kind-filter.ts` keeps a store per host that the outline and the dialogs read and write, and the native installer, which is mounted whenever the dialogs can open, keeps it in step with the document through `useSettings`: it adopts the stored filter, saves the latest change once the previous save has finished, and reloads the stored filter after a failed save; workspace symbols are requested 200 ms after the last key, and answers to older queries are dropped. A pick jumps like a definition from the source editor, or from any visible editor of the workspace; with none, it opens a `paseo/file` tab at the line through the workspace layout. Plugin disposal cancels an open dialog.

## Completion

The adapter finds the host's CodeMirror state, view and language modules through Metro's module loader and the application bundle, and verifies that their editor constructors match the recovered view. It loads the installed `@codemirror/autocomplete` implementation against those host modules, then installs it in a removable compartment per editor. The source requests LSP completions for the current unsaved buffers; CodeMirror handles presentation, filtering lifecycle and keyboard interaction. Results with unsupported snippet, command or additional-edit requirements are omitted. Stale responses and invalid edit ranges are ignored. Plugin disposal removes the compartments. Metro module discovery and CodeMirror DOM tiles are private interfaces and may require changes after Paseo updates.

## Alternatives revisited

| Approach | Outcome |
| --- | --- |
| Supported native editor API | Still absent in SDK 0.11.2. Desirable future replacement for the adapter. |
| Inject listeners and use private native pane context | Chosen and proven in the actual app. Keeps native tabs, saves, history and browser; updates may break private structures. |
| Hijack file-opening callbacks to a custom renderer | Unnecessary now that native CodeMirror can be used directly. Adds more private coupling and would replace functionality Paseo already provides. |
| Replacement CodeMirror workbench | Implemented previously, then removed because separate tabs/browser do not meet the user’s requirements. |
| Monaco / VS Code service integration | Viable for a replacement IDE, but unnecessary for navigation in the existing editor. Host language servers already reuse VS Code-derived language intelligence. |

## Python

The workspace Python profile runs `basedpyright-langserver --stdio` for `.py` and `.pyi`. It has real multi-file definition/reference and unsaved-buffer tests. Configuration comes from the workspace file and the host's default servers in the plugin settings.

## Workspace configuration

Default servers live in a host-scoped plugin settings document (`shared/settings.ts`), edited on a settings screen that saves the whole document a second after the last edit, once it validates, against the revision it last loaded. Its own saves only move that revision forward, so fields keep their focus; a save from another window replaces the servers on screen, or, while edits are waiting, stops saving until the user loads it. Imported JSON merges into the servers on screen by name with the workspace file's rules; a merge that would not validate changes nothing. The server caches the document and replaces it when a save notifies. Each lookup combines it with the workspace file: workspace entries come first and replace a default of the same name, `null` turns a default off, a default that overlaps a workspace server at the same scope is dropped, and a default whose path is missing or not a directory in this workspace is skipped. Other errors in the defaults, such as paths outside the workspace or overlapping defaults, fail the lookup. A change to the defaults changes the resolved profiles, so it restarts the workspace's sessions like an edit of the file.

See [configuration examples](OVERVIEW.md). Profiles have an optional workspace-relative directory `path`, defaulting to the workspace root. Canonical directories enforce containment and detect equal-scope extension conflicts. Deepest matching directory wins independently of declaration order. The process CWD and LSP root/folder use that directory, while result containment and relative paths use the entire workspace. Buffer overlays are filtered through the same winning-profile selection.

A profile's optional `settings` object answers `workspace/configuration` by section. Nested objects and dotted keys merge into one tree, unknown sections are `null`, and the whole tree is pushed once with `workspace/didChangeConfiguration` after `initialized` for servers that only accept pushed settings. Settings are part of the profile, so changing them restarts the affected sessions like any other profile change.

Each lookup reads a bounded UTF-8 JSON file and validates all profiles before selecting a session. Comparing parsed, resolved profiles avoids restarts for whitespace-only edits. Any profile change closes all sessions for that workspace, since adding/removing a deeper override changes existing buffer assignments too. Invalid/missing configuration also closes sessions and fails explicitly. No filesystem watcher is needed: changes apply at the next navigation request. Other workspaces retain their sessions.

A ty profile may use `command: "ty"`, `args: ["server"]`, and `languages: { "py": "python", "pyi": "python" }`. It is configurable but has not been tested; basedpyright satisfies the required Python backend. basedpyright was installed on the local daemon via `uv tool install basedpyright`.

## Scope and limits

Private pane and editor lookup lives in `client/native.ts`: the `__reactFiber$` DOM key, native source selector, CodeMirror DOM tile, pane-context shape and native file-open request shape. Autocomplete also depends on Metro module discovery in `client/metro.ts` and `client/completion.ts`. No Paseo application checkout was modified. This was tested on 0.11.2, and the same pane context, file-open request and CodeMirror tile were confirmed in Paseo 0.20.1's web app; future updates may require changes. The plugin's sidebar item mounts the host-scoped adapter, so its selected host and visibility affect activation.

Paseo owns dirty-buffer retention. The plugin supplies mounted buffers; other files come from the server’s disk view. Servers requiring client-driven file watchers are not supported yet. Workspace-external locations are omitted, with no traversal or reading of those targets. Limits: 30 buffers, 2 MiB per buffer, 8 MiB total, 500 unique targets, 30-second request deadline and five-minute idle eviction. Windows lacks the POSIX process-group termination behavior. Mobile is not supported.

## Reproduce verification

`npm run typecheck` and `npm test` run the host checks, including real TypeScript and basedpyright sessions, scope/CWD/root verification, buffer isolation and config reload/failure behavior. `npm run browser-harness -- <workspace-id>` starts a development-only loopback fixture host. At its printed URL, run `await window.proof.runChecks()` to exercise the adapter through React-owned native-shaped panes and live daemon RPCs. The browser fixture validates opening callbacks, target selections, Python usages and unsaved buffers, Cmd-click handling, native context-menu preservation, panel opening, empty/error states, unknown-editor guards and listener cleanup. Diagnostics, hover and signature checks are exposed separately as `window.proof.diagnosticsChecks()`, `hoverChecks()` and `signatureChecks()`. The automated webview is in the background, so signature checks simulate document focus while exercising real LSP requests and cursor behavior. This harness does not replace the separate live-app navigation proof described above.

The local HTTP harness is not shipped, validates its HTTP origin/workspace, and exposes only this plugin's rename/lookup/inspect/release/symbols RPCs. The installed plugin needs no HTTP service.

## References

- https://paseo.sh/docs/plugins/reference.md and SDK 0.11.2: plugin lifecycle, sidebar host identity, RPC/settings.
- Paseo source `panels/pane-context.tsx`, `file-pane/editor/view.web.tsx`, `screens/workspace/workspace-panel-host.tsx`: private pane context, CodeMirror view and retained mounted tabs.
- https://github.com/codemirror/view: DOM-to-view lookup and plain transaction dispatch.
- https://docs.basedpyright.com/latest/installation/command-line-and-language-server/
- https://docs.astral.sh/ty/editors/
- https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/
