import { defineRpc, defineSubscription, type RpcInput, type RpcOutput, type SubscriptionInput } from '@getpaseo/plugin';
import { z } from 'zod';

export const MAX_BYTES = 2 * 1024 * 1024;
const path = z.string().min(1).max(4096);
const workspace = z.object({ workspaceId: z.string().min(1) });
const file = workspace.extend({ path });
export const point = z.object({ line: z.number().int().min(0), character: z.number().int().min(0) });
export const range = z.object({ start: point, end: point });
export const target = z.object({ path: z.string(), range });
export type Target = z.output<typeof target>;
export const buffer = z.object({ path, text: z.string().max(MAX_BYTES) });
export const diagnostic = z.object({ range, message: z.string().max(8000), severity: z.number().int().min(1).max(4).default(1), source: z.string().max(200).optional(), code: z.union([z.string(), z.number()]).optional() });
export type Diagnostic = z.output<typeof diagnostic>;
// Prose blocks marked as Markdown are parsed on the client into text nodes and a fixed set of elements; server HTML never runs.
export const tooltipBlock = z.object({ text: z.string().max(32_000), language: z.string().max(80).optional(), markdown: z.boolean().optional() });
export type TooltipBlock = z.output<typeof tooltipBlock>;
export const signature = z.object({ label: z.string().max(8000), parameter: z.tuple([z.number().int().min(0), z.number().int().min(0)]).optional(), documentation: z.array(tooltipBlock).max(2).optional(), index: z.number().int().min(0), count: z.number().int().min(1).max(100) });
export type Signature = z.output<typeof signature>;
export const completion = z.object({ label: z.string().max(8000), insertText: z.string().max(32000), range: range.optional(), detail: z.string().max(8000).optional() });
export type Completion = z.output<typeof completion>;
export const inspection = z.object({ completions: z.array(completion).max(500).optional(), diagnostics: z.array(diagnostic).max(1000), hover: z.array(tooltipBlock).max(128).nullable().optional(), signature: signature.nullable().optional(), highlights: z.array(range).max(1000).optional() });
export type Inspection = z.output<typeof inspection>;
// Paseo's diff viewer shows files as Git sees them. `disk` names files to read from disk where no buffer supplies them,
// and `shown` holds the active file's lines as the diff shows them: a position must be on a line that still matches the
// file, and diagnostics are kept only on matching lines.
export const shownLine = z.object({ line: z.number().int().min(0), text: z.string().max(100_000) });
export type ShownLine = z.output<typeof shownLine>;
const fromDiff = { disk: z.array(path).max(30).optional(), shown: z.array(shownLine).max(5000).optional() };
// Every call can start the language servers a repository configures, so on a protected host each one needs the
// permission that opening a terminal in the workspace needs.
const permissions = ['workspace.write'] as const;
export const inspect = defineRpc({ name: 'editor.inspect', permissions, input: file.extend({ kind: z.enum(['diagnostics', 'hover', 'signature', 'completion', 'highlights']).default('diagnostics'), editorId: z.string().min(1).max(100), position: point, buffers: z.array(buffer).max(30), ...fromDiff }), output: inspection });
export const lookup = defineRpc({ name: 'editor.lookup', permissions, input: file.extend({ editorId: z.string().min(1).max(100), kind: z.enum(['definition', 'references']), position: point, buffers: z.array(buffer).max(30), ...fromDiff }), output: z.object({ targets: z.array(target), omitted: z.number().int().min(0) }) });
export const restart = defineRpc({ name: 'editor.restart', permissions, input: workspace, output: z.object({}) });
export const release = defineRpc({ name: 'editor.release', permissions, input: workspace.extend({ editorId: z.string().min(1).max(100) }), output: z.object({}) });
export const rename = defineRpc({ name: 'editor.rename', permissions, input: file.extend({ editorId: z.string().min(1).max(100), position: point, buffers: z.array(buffer).min(1).max(30), newName: z.string().min(1).max(8000).optional() }), output: z.object({ placeholder: z.string().optional(), files: z.array(z.object({ path, text: z.string(), edits: z.array(z.object({ range, newText: z.string() })) })).max(30) }) });
export type RenameResult = RpcOutput<typeof rename>;
// Symbols of one file in source order; a symbol's children follow it with a greater depth.
const symbolKind = z.number().int().min(1).max(26);
export const outlineSymbol = z.object({ name: z.string().max(1000), detail: z.string().max(1000).optional(), kind: symbolKind, depth: z.number().int().min(0).max(31), range, selection: range });
export type OutlineSymbol = z.output<typeof outlineSymbol>;
export const symbols = defineRpc({ name: 'editor.symbols', permissions, input: file.extend({ editorId: z.string().min(1).max(100), buffers: z.array(buffer).min(1).max(30), disk: fromDiff.disk }), output: z.object({ symbols: z.array(outlineSymbol).max(5000), omitted: z.number().int().min(0), note: z.string().max(2000).optional() }) });
export type SymbolsResult = RpcOutput<typeof symbols>;
export const symbolMatch = z.object({ name: z.string().max(1000), kind: symbolKind, container: z.string().max(1000).optional(), path: z.string(), range });
export type SymbolMatch = z.output<typeof symbolMatch>;
export const workspaceSymbols = defineRpc({ name: 'editor.workspace-symbols', permissions, input: workspace.extend({ editorId: z.string().min(1).max(100), query: z.string().min(1).max(500), buffers: z.array(buffer).max(30), disk: fromDiff.disk }), output: z.object({ matches: z.array(symbolMatch).max(200), omitted: z.number().int().min(0), notes: z.array(z.string().max(2000)).max(32) }) });
export type WorkspaceSymbolsResult = RpcOutput<typeof workspaceSymbols>;
// Whether the workspace has .paseo/lsp.json or .paseo/lsp.local.json, and without either the default servers that
// would apply there. Creating the local file turns the chosen ones on and every other one off.
const setupServer = z.object({ name: z.string().max(200), command: z.string().max(4096), extensions: z.array(z.string().max(50)).max(200), path: z.string().max(4096) });
export const workspaceSetup = defineRpc({ name: 'editor.workspace-setup', permissions, input: workspace, output: z.object({ configured: z.boolean(), servers: z.array(setupServer).max(200), note: z.string().max(4000).optional() }) });
export const createLocalConfig = defineRpc({ name: 'editor.create-local-config', permissions, input: workspace.extend({ servers: z.array(z.string().min(1).max(200).regex(/^[^*]*[^*!]$/, 'Name a server without * or a final !.')).min(1).max(200) }), output: z.object({ note: z.string().max(4000) }) });
// The servers of a workspace that are still loading for one editor, sent at once and after each change.
export const workspaceLoading = defineSubscription({ name: 'editor.workspace-loading', permissions, input: workspace.extend({ editorId: z.string().min(1).max(100) }), event: z.object({ loading: z.array(z.string().max(200)).max(32) }) });
export type EditorApi = {
  rename(input: RpcInput<typeof rename>): Promise<RenameResult>;
  inspect(input: RpcInput<typeof inspect>): Promise<Inspection>;
  lookup(input: RpcInput<typeof lookup>): Promise<RpcOutput<typeof lookup>>;
  release(input: RpcInput<typeof release>): Promise<RpcOutput<typeof release>>;
  symbols(input: RpcInput<typeof symbols>): Promise<SymbolsResult>;
  workspaceSymbols(input: RpcInput<typeof workspaceSymbols>): Promise<WorkspaceSymbolsResult>;
  // Calls `onChange` with the loading servers until the returned function stops it. Optional for test harnesses.
  watchLoading?(input: SubscriptionInput<typeof workspaceLoading>, onChange: (loading: string[]) => void): () => void;
};
export function positionOffset(text: string, position: z.output<typeof point>) {
  const lines = text.split('\n');
  const value = lines[position.line]?.replace(/\r$/, '');
  if (value === undefined || position.character > value.length) throw new Error('Position is outside the source buffer.');
  return lines.slice(0, position.line).reduce((sum, line) => sum + line.length + 1, 0) + position.character;
}
