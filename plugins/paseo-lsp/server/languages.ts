import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { readFile, realpath } from 'node:fs/promises';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { setTimeout, clearTimeout, setInterval, clearInterval } from 'node:timers';
import { createMessageConnection, StreamMessageReader, StreamMessageWriter, ResponseError, ErrorCodes } from 'vscode-jsonrpc/node';
import { spawnProcess, terminateProcess } from '@getpaseo/plugin/server';
import { z } from 'zod';
import { buffer, point, range, type Target, positionOffset, diagnostic, type Inspection, type RenameResult, type ShownLine, type SymbolsResult, type WorkspaceSymbolsResult } from '../shared/contracts.ts';
import { hasWorkspaceConfig, readConfig, selectServer, CONFIG_FILE, LOCAL_FILE, type Profile, type ScopedServer } from './config.ts';
import { existsSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { hoverContent, signatureInfo } from './details.ts';
import { contained, checkedText, documentUri } from './files.ts';
import { renameFiles } from './rename.ts';
import { outlineSymbols, rankMatches, workspaceMatches, MAX_MATCHES } from './symbols.ts';

const provider = z.union([z.boolean(), z.record(z.string(), z.unknown())]);
const initialization = z.object({ capabilities: z.object({ positionEncoding: z.string().optional(), definitionProvider: provider.optional(), referencesProvider: provider.optional(), diagnosticProvider: provider.optional(), hoverProvider: provider.optional(), signatureHelpProvider: provider.optional(), completionProvider: provider.optional(), renameProvider: provider.optional(), documentSymbolProvider: provider.optional(), workspaceSymbolProvider: provider.optional(), documentHighlightProvider: provider.optional() }) });
const completionItem = z.object({ label: z.string().max(8000), insertText: z.string().max(32000).optional(), insertTextFormat: z.number().optional(), detail: z.string().max(8000).optional(), textEdit: z.object({ newText: z.string().max(32000), range }).optional(), additionalTextEdits: z.array(z.unknown()).optional(), command: z.unknown().optional() });
export function completionItems(value: unknown) {
  const response = z.union([z.null(), z.array(z.unknown()), z.object({ items: z.array(z.unknown()) })]).parse(value);
  const items = response === null ? [] : Array.isArray(response) ? response : response.items;
  return items.flatMap(value => {
    const item = completionItem.safeParse(value);
    if (!item.success || item.data.insertTextFormat === 2 || item.data.additionalTextEdits?.length || item.data.command) return [];
    return [{ label: item.data.label, insertText: item.data.textEdit?.newText ?? item.data.insertText ?? item.data.label, range: item.data.textEdit?.range, detail: item.data.detail }];
  }).slice(0, 500);
}
function highlightRanges(value: unknown) {
  return z.array(z.object({ range })).nullable().parse(value)?.slice(0, 1000).map(item => item.range) ?? [];
}
export type DiffView = { disk?: string[]; shown?: ShownLine[] };
// The line numbers whose text in the diff is still the text of the file.
export function matchingLines(text: string, shown: ShownLine[]) {
  const lines = text.split('\n');
  return new Set(shown.filter(item => lines[item.line]?.replace(/\r$/, '') === item.text.replace(/\r$/, '')).map(item => item.line));
}
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
// Settings may nest sections ({ "python": { "analysis": {} } }) or use VS Code's dotted keys ("python.analysis.x"); both merge into one tree.
function settingsTree(settings: Record<string, unknown>) {
  const tree: Record<string, unknown> = Object.create(null);
  const merge = (target: Record<string, unknown>, source: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(source)) target[key] = isRecord(value) && isRecord(target[key]) ? merge(target[key] as Record<string, unknown>, value) : value;
    return target;
  };
  for (const [key, value] of Object.entries(settings)) {
    const path = key.split('.'), last = path.pop()!;
    let target = tree;
    for (const part of path) target = isRecord(target[part]) ? target[part] as Record<string, unknown> : (target[part] = Object.create(null)) as Record<string, unknown>;
    const next = isRecord(value) ? settingsTree(value) : value;
    target[last] = isRecord(next) && isRecord(target[last]) ? merge(target[last] as Record<string, unknown>, next) : next;
  }
  return tree;
}
export function configurationSection(settings: Record<string, unknown> | undefined, section?: string): unknown {
  if (!settings) return null;
  let value: unknown = settingsTree(settings);
  for (const key of section ? section.split('.') : []) {
    if (!isRecord(value) || !Object.hasOwn(value, key)) return null;
    value = value[key];
  }
  return value ?? null;
}
const symbolKind = { valueSet: Array.from({ length: 26 }, (_, index) => index + 1) };
const location = z.object({ uri: z.string(), range });
const link = z.object({ targetUri: z.string(), targetRange: range, targetSelectionRange: range });
const locations = z.union([z.null(), location, z.array(z.union([location, link]))]);
export async function targets(root: string, value: unknown) {
  const parsed = locations.parse(value);
  const entries = parsed === null ? [] : Array.isArray(parsed) ? parsed : [parsed];
  const results: Target[] = [];
  const seen = new Set<string>();
  let omitted = 0;
  for (const entry of entries) {
    const uri = 'uri' in entry ? entry.uri : entry.targetUri;
    const selection = 'range' in entry ? entry.range : entry.targetSelectionRange;
    let file;
    try { if (!uri.startsWith('file:')) throw new Error('Not a workspace file'); file = await contained(root, fileURLToPath(uri)); }
    catch { omitted++; continue; }
    const item = { path: file.path, range: selection };
    const key = JSON.stringify(item);
    if (seen.has(key)) continue;
    seen.add(key);
    if (results.length >= 500) omitted++;
    else results.push(item);
  }
  return { targets: results, omitted };
}

// On Windows cmd.exe cannot run a path such as ./node_modules/.bin/server, and only a name on PATH gets its .cmd found.
function executable(command: string, root: string) {
  if (process.platform !== 'win32' || !/[\\/]/.test(command)) return command;
  const path = resolve(root, command);
  return existsSync(`${path}.cmd`) ? `${path}.cmd` : path;
}

// A server that reports no work-done progress gets this long after it starts to read the workspace.
const QUIET_START = 5000;
class Session {
  child: ChildProcessWithoutNullStreams;
  connection: ReturnType<typeof createMessageConnection>;
  ready: Promise<z.output<typeof initialization>['capabilities']>;
  lastUsed = Date.now();
  private diagnostics = new Map<string, { version?: number; items: Inspection["diagnostics"] }>();
  private documents = new Map<string, { text: string; version: number }>();
  private queue: Promise<unknown> = Promise.resolve();
  private failure: Promise<never>;
  private reject!: (error: Error) => void;
  private closing?: Promise<void>;
  private stderr = '';
  private initializing = true;
  private reported = false;
  private quietOver = false;
  private tasks = new Map<string | number, ReturnType<typeof setTimeout>>();
  private quiet: ReturnType<typeof setTimeout>;
  private changed: () => void;
  readonly root: string;
  readonly name: string;
  // Loading while it initializes and while it reports work-done progress, such as indexing; before it reports any, also
  // for its first QUIET_START milliseconds. `changed` runs when that may have changed.
  get loading() { return !this.closing && (this.initializing || this.tasks.size > 0 || (!this.reported && !this.quietOver)); }
  constructor(workspaceRoot: string, config: ScopedServer, changed: () => void = () => {}) {
    this.changed = changed;
    this.root = workspaceRoot;
    this.name = config.name;
    // A flag rather than a clock check, since a timer can fire a millisecond early.
    this.quiet = setTimeout(() => { this.quietOver = true; changed(); }, QUIET_START); this.quiet.unref?.();
    const root = config.root;
    // On Windows this also starts the .cmd scripts that npm installs, which a plain spawn cannot.
    this.child = spawnProcess(executable(config.command, root), config.args, { cwd: root, stdio: 'pipe', detached: process.platform !== 'win32' });
    this.connection = createMessageConnection(new StreamMessageReader(this.child.stdout), new StreamMessageWriter(this.child.stdin));
    this.failure = new Promise((_, reject) => { this.reject = reject; });
    void this.failure.catch(() => {});
    const fail = (message: string) => this.reject(new Error(`${message}${this.stderr ? `\n${this.stderr}` : ''}`));
    this.child.stderr.on('data', chunk => { this.stderr = (this.stderr + String(chunk)).slice(-2000); });
    this.child.once('error', error => fail(`Cannot start ${config.command}: ${error.message}. Install it on the daemon host or update .paseo/lsp.json.`));
    this.child.once('exit', (code, signal) => fail(`Language server exited (${code ?? signal}).`));
    this.connection.onClose(() => fail('Language server connection closed.'));
    this.connection.onError(([error]) => fail(error.message));
    // A task that never ends stops counting after two minutes.
    this.connection.onUnhandledProgress(({ token, value }) => {
      const kind = (value as { kind?: unknown } | undefined)?.kind;
      if (kind !== 'begin' && kind !== 'end') return;
      clearTimeout(this.tasks.get(token)); this.tasks.delete(token);
      if (kind === 'begin') {
        this.reported = true;
        const timer = setTimeout(() => { this.tasks.delete(token); changed(); }, 120_000); timer.unref?.();
        this.tasks.set(token, timer);
      }
      changed();
    });
    this.connection.onNotification('textDocument/publishDiagnostics', (params: unknown) => {
      const report = z.object({ uri: z.string(), version: z.number().int().optional(), diagnostics: z.array(diagnostic).max(1000) }).safeParse(params);
      const uri = report.success ? documentUri(report.data.uri) : '';
      if (report.success && this.documents.has(uri)) this.diagnostics.set(uri, { version: report.data.version, items: report.data.diagnostics });
    });
    this.connection.onRequest((method, params: unknown) => {
      if (method === 'workspace/configuration') return z.object({ items: z.array(z.object({ section: z.string().optional() }).passthrough()) }).parse(params).items.map(item => configurationSection(config.settings, item.section));
      if (method === 'workspace/workspaceFolders') return [{ uri: pathToFileURL(root).href, name: root }];
      if (method === 'workspace/diagnostic/refresh') return null;
      if (method === 'window/workDoneProgress/create') return null;
      if (method === 'workspace/applyEdit') return { applied: false, failureReason: 'Language-server edits are not applied by this editor.' };
      throw new ResponseError(ErrorCodes.MethodNotFound, `Unsupported client request: ${method}`);
    });
    this.connection.listen();
    const connection = this.connection;
    this.ready = (async () => {
      const response = initialization.parse(await connection.sendRequest('initialize', {
        processId: process.pid, rootUri: pathToFileURL(root).href,
        workspaceFolders: [{ uri: pathToFileURL(root).href, name: root }],
        capabilities: { general: { positionEncodings: ['utf-16'] }, workspace: { configuration: true, didChangeConfiguration: { dynamicRegistration: false }, workspaceFolders: true, workspaceEdit: { documentChanges: true }, symbol: { symbolKind } }, window: { workDoneProgress: true }, textDocument: { definition: { linkSupport: true }, references: {}, rename: { prepareSupport: true }, hover: { contentFormat: ['markdown', 'plaintext'] }, signatureHelp: { contextSupport: true, signatureInformation: { documentationFormat: ['plaintext', 'markdown'], parameterInformation: { labelOffsetSupport: true }, activeParameterSupport: true } }, publishDiagnostics: { versionSupport: true }, diagnostic: { dynamicRegistration: false }, documentHighlight: { dynamicRegistration: false }, documentSymbol: { hierarchicalDocumentSymbolSupport: true, symbolKind } } },
        initializationOptions: config.initializationOptions,
      }));
      if (response.capabilities.positionEncoding && response.capabilities.positionEncoding !== 'utf-16') throw new Error('Language server selected an unsupported position encoding. UTF-16 is required.');
      await connection.sendNotification('initialized', {});
      // Servers that pull settings ask through workspace/configuration; this notifies the ones that only accept pushed settings.
      if (config.settings) await connection.sendNotification('workspace/didChangeConfiguration', { settings: configurationSection(config.settings) });
      return response.capabilities;
    })();
    const initialized = () => { this.initializing = false; changed(); };
    void this.ready.then(initialized, initialized);
  }
  query(files: { absolute: string; text: string; languageId: string }[], absolute: string, position: z.output<typeof point>, kind: 'definition' | 'references' | 'diagnostics' | 'hover' | 'signature' | 'completion' | 'highlights' | 'rename' | 'symbols' | 'workspaceSymbols', timeoutMs: number, newName?: string, search?: string) {
    const work = this.queue.catch(() => {}).then(async () => {
      if (this.closing) throw new Error('Language server session closed. Retry navigation.');
      this.lastUsed = Date.now();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Language server navigation timed out. Retry to start a new session.')), timeoutMs); });
      try {
        return await Promise.race([this.failure, timeout, (async () => {
          const capabilities = await this.ready;
          if ((kind === 'definition' || kind === 'references') && !(kind === 'definition' ? capabilities.definitionProvider : capabilities.referencesProvider)) throw new Error(`Language server does not support ${kind}.`);
          const uris = new Set(files.map(file => pathToFileURL(file.absolute).href));
          for (const uri of this.documents.keys()) if (!uris.has(uri)) {
            await this.connection.sendNotification('textDocument/didClose', { textDocument: { uri } });
            this.documents.delete(uri); this.diagnostics.delete(uri);
          }
          for (const file of files) {
            const uri = pathToFileURL(file.absolute).href;
            const old = this.documents.get(uri);
            if (!old) {
              await this.connection.sendNotification('textDocument/didOpen', { textDocument: { uri, languageId: file.languageId, version: 1, text: file.text } });
              this.documents.set(uri, { text: file.text, version: 1 });
            } else if (old.text !== file.text) {
              this.diagnostics.delete(uri);
              await this.connection.sendNotification('textDocument/didChange', { textDocument: { uri, version: old.version + 1 }, contentChanges: [{ text: file.text }] });
              this.documents.set(uri, { text: file.text, version: old.version + 1 });
            }
          }
          if (kind === 'symbols' || kind === 'workspaceSymbols') {
            if (kind === 'workspaceSymbols' && !capabilities.workspaceSymbolProvider) return { matches: [], omitted: 0, unsupported: true };
            if (kind === 'symbols' && !capabilities.documentSymbolProvider) return { symbols: [], omitted: 0, note: 'The language server does not list symbols.' };
            try {
              if (kind === 'symbols') return outlineSymbols(absolute, await this.connection.sendRequest('textDocument/documentSymbol', { textDocument: { uri: pathToFileURL(absolute).href } }));
              return await workspaceMatches(this.root, await this.connection.sendRequest('workspace/symbol', { query: search ?? '' }));
            } catch (error) {
              // A server that cannot answer yet, as tsserver before one of its files is open, keeps running.
              if (!(error instanceof ResponseError)) throw error;
              return kind === 'symbols' ? { symbols: [], omitted: 0, note: error.message } : { matches: [], omitted: 0, note: error.message, failed: true };
            }
          }
          if (kind === 'rename') {
            if (!capabilities.renameProvider) throw new Error('Language server does not support rename.');
            const params = { textDocument: { uri: pathToFileURL(absolute).href }, position };
            if (newName === undefined) {
              const prepare = typeof capabilities.renameProvider === 'object' && capabilities.renameProvider.prepareProvider;
              if (!prepare) return { files: [] };
              const result = await this.connection.sendRequest('textDocument/prepareRename', params);
              if (result === null) throw new Error('This symbol cannot be renamed.');
              const prepared = z.union([range, z.object({ range, placeholder: z.string() }), z.object({ defaultBehavior: z.literal(true) })]).parse(result);
              const selection = 'range' in prepared ? prepared.range : 'start' in prepared ? prepared : undefined;
              const text = files.find(file => file.absolute === absolute)!.text;
              return { files: [], placeholder: 'placeholder' in prepared ? prepared.placeholder : selection ? text.slice(positionOffset(text, selection.start), positionOffset(text, selection.end)) : undefined };
            }
            const result = await this.connection.sendRequest('textDocument/rename', { ...params, newName });
            return renameFiles(this.root, result, files, this.documents);
          }
          if (kind === 'completion') return { diagnostics: [], completions: capabilities.completionProvider ? completionItems(await this.connection.sendRequest('textDocument/completion', { textDocument: { uri: pathToFileURL(absolute).href }, position })) : [] };
          if (kind === 'signature') return { diagnostics: [], signature: capabilities.signatureHelpProvider ? signatureInfo(await this.connection.sendRequest('textDocument/signatureHelp', { textDocument: { uri: pathToFileURL(absolute).href }, position, context: { triggerKind: 1, isRetrigger: false } })) : null };
          if (kind === 'hover') return { diagnostics: [], hover: capabilities.hoverProvider ? hoverContent(await this.connection.sendRequest('textDocument/hover', { textDocument: { uri: pathToFileURL(absolute).href }, position })) : null };
          if (kind === 'highlights') return { diagnostics: [], highlights: capabilities.documentHighlightProvider ? highlightRanges(await this.connection.sendRequest('textDocument/documentHighlight', { textDocument: { uri: pathToFileURL(absolute).href }, position })) : [] };
          if (kind === 'diagnostics') {
            const uri = pathToFileURL(absolute).href;
            if (capabilities.diagnosticProvider) {
              const report = z.discriminatedUnion('kind', [z.object({ kind: z.literal('full'), items: z.array(diagnostic).max(1000) }), z.object({ kind: z.literal('unchanged') })]).parse(await this.connection.sendRequest('textDocument/diagnostic', { textDocument: { uri } }));
              if (report.kind === 'full') this.diagnostics.set(uri, { version: this.documents.get(uri)?.version, items: report.items });
            }
            const report = this.diagnostics.get(uri);
            const current = this.documents.get(uri);
            return { diagnostics: report && (report.version === undefined || report.version === current?.version) ? report.items : [] };
          }
          const result = await this.connection.sendRequest(kind === 'definition' ? 'textDocument/definition' : 'textDocument/references', { textDocument: { uri: pathToFileURL(absolute).href }, position, ...(kind === 'references' ? { context: { includeDeclaration: false } } : {}) });
          return await targets(this.root, result);
        })()]);
      } catch (error) { await this.dispose(); throw error; }
      finally { clearTimeout(timer); this.lastUsed = Date.now(); }
    });
    this.queue = work;
    return work;
  }
  dispose() {
    return this.closing ??= (async () => {
      clearTimeout(this.quiet); for (const timer of this.tasks.values()) clearTimeout(timer); this.tasks.clear();
      this.changed();
      this.reject(new Error('Editor language session stopped.'));
      this.connection.dispose();
      const pid = this.child.pid;
      // Windows has no process groups; this ends the server and everything it started.
      if (process.platform === 'win32') { await terminateProcess(this.child); return; }
      const signal = (force: boolean) => {
        if (!pid) return;
        try { process.kill(-pid, force ? 'SIGKILL' : 'SIGTERM'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
      };
      signal(false);
      // Await the group kill even if its parent exits first: language servers can spawn children.
      await new Promise<void>(resolve => setTimeout(resolve, 300));
      signal(true);
    })();
  }
}

export class Languages {
  // Default servers from the plugin's settings, read only for a workspace without .paseo/lsp.json.
  private defaults: () => Promise<Record<string, Profile>>;
  constructor(defaults: () => Promise<Record<string, Profile>> = async () => ({})) { this.defaults = defaults; }
  private sessions = new Map<string, Session>();
  private watchers = new Set<() => void>();
  private changed = () => { for (const watcher of this.watchers) watcher(); };
  private stopped = false;
  private configs = new Map<string, string>();
  private sweep = setInterval(() => {
    for (const [key, session] of this.sessions) if (Date.now() - session.lastUsed > 5 * 60_000) { this.sessions.delete(key); void session.dispose().catch(console.error); }
  }, 30_000);
  async lookup(root: string, editorId: string, path: string, buffers: z.output<typeof buffer>[], position: z.output<typeof point>, kind: 'definition' | 'references', timeoutMs = 30_000, diff: DiffView = {}) {
    return await this.request(root, editorId, path, buffers, position, kind, timeoutMs, undefined, diff) as { targets: Target[]; omitted: number };
  }
  async inspect(root: string, editorId: string, path: string, buffers: z.output<typeof buffer>[], position: z.output<typeof point>, kind: 'diagnostics' | 'hover' | 'signature' | 'completion' | 'highlights' = 'diagnostics', diff: DiffView = {}) {
    return await this.request(root, editorId, path, buffers, position, kind, 30_000, undefined, diff) as Inspection;
  }
  async rename(root: string, editorId: string, path: string, buffers: z.output<typeof buffer>[], position: z.output<typeof point>, newName?: string) {
    return await this.request(root, editorId, path, buffers, position, 'rename', 30_000, newName) as RenameResult;
  }
  async symbols(root: string, editorId: string, path: string, buffers: z.output<typeof buffer>[], disk?: string[]) {
    return await this.request(root, editorId, path, buffers, { line: 0, character: 0 }, 'symbols', 30_000, undefined, { disk }) as SymbolsResult;
  }
  // Every server configured for the workspace searches at once, including servers that no open file has started.
  // A server that takes longer than `wait` is left to finish in the background and reported in a note.
  async workspaceSymbols(root: string, editorId: string, query: string, buffers: z.output<typeof buffer>[], wait = 10_000, disk: string[] = []): Promise<WorkspaceSymbolsResult> {
    if (this.stopped) throw new Error('Editor plugin stopped.');
    root = await realpath(root);
    if (!(await hasWorkspaceConfig(root))) return { matches: [], omitted: 0, notes: [`Workspace search starts every server it uses, so it needs ${CONFIG_FILE} or ${LOCAL_FILE} to choose them.`] };
    let servers: ScopedServer[];
    try { servers = await readConfig(root, this.defaults); }
    catch (error) { await this.reconcile(root, []); throw error; }
    await this.reconcile(root, servers);
    const groups = [];
    for (const config of servers) groups.push({ config, files: await this.files(root, servers, config, buffers, disk) });
    if (this.stopped) throw new Error('Editor plugin stopped.');
    if (this.configs.get(root) !== JSON.stringify(servers)) return this.workspaceSymbols(root, editorId, query, buffers, wait, disk);
    const answers = await Promise.all(groups.map(async ({ config, files }) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const { key, session } = this.session(root, editorId, config);
        const work = session.query(files, '', { line: 0, character: 0 }, 'workspaceSymbols', 30_000, undefined, query) as Promise<{ matches: WorkspaceSymbolsResult['matches']; omitted: number; note?: string; failed?: boolean; unsupported?: boolean }>;
        void work.catch(() => { if (this.sessions.get(key) === session) this.sessions.delete(key); });
        const slow = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), wait); });
        const result = await Promise.race([work, slow]);
        if (!result) return { matches: [], omitted: 0, note: `"${config.name}" did not answer within ${wait / 1000} seconds.` };
        if (result.unsupported) return { ...result, note: `"${config.name}" does not search the workspace.` };
        if (result.failed && !files.length) return { ...result, note: `"${config.name}" searches only once one of its files is open.` };
        if (result.note) return { ...result, note: `"${config.name}": ${result.note.split('\n')[0].slice(0, 300)}` };
        return result;
      } catch (error) { return { matches: [], omitted: 0, note: `"${config.name}": ${(error instanceof Error ? error.message : String(error)).split('\n')[0].slice(0, 300)}` }; }
      finally { clearTimeout(timer); }
    }));
    const matches = rankMatches(answers.flatMap(answer => answer.matches), query);
    return { matches: matches.slice(0, MAX_MATCHES), omitted: answers.reduce((sum, answer) => sum + answer.omitted, 0) + Math.max(0, matches.length - MAX_MATCHES), notes: answers.flatMap(answer => answer.note ? [answer.note] : []).slice(0, 32) };
  }
  // Files a diff shows are read from disk where no buffer supplies them; one that cannot be read is left out, unless it
  // is the active file.
  private async files(root: string, servers: ScopedServer[], config: ScopedServer, buffers: z.output<typeof buffer>[], disk: string[] = [], active?: string) {
    let total = 0;
    const files: { absolute: string; path: string; text: string; languageId: string }[] = [];
    const add = (resolved: { absolute: string; path: string }, text: string) => {
      total += Buffer.byteLength(checkedText(text));
      if (total > 8 * 1024 * 1024) throw new Error('Open buffers exceed the 8 MiB navigation limit. Close some files.');
      const languageId = config.languages[extname(resolved.path).slice(1).toLowerCase()];
      files.push({ ...resolved, text, languageId });
    };
    for (const buffer of buffers) {
      if (!(extname(buffer.path).slice(1).toLowerCase() in config.languages)) continue;
      const resolved = await contained(root, buffer.path);
      if (selectServer(servers, resolved.path) !== config) continue;
      add(resolved, buffer.text);
    }
    for (const path of disk) {
      if (!(extname(path).slice(1).toLowerCase() in config.languages)) continue;
      try {
        const resolved = await contained(root, path);
        if (selectServer(servers, resolved.path) !== config || files.some(file => file.absolute === resolved.absolute)) continue;
        add(resolved, await readFile(resolved.absolute, 'utf8'));
      } catch (error) {
        if (active !== undefined && (await contained(root, path).catch(() => undefined))?.absolute === active) throw error;
      }
    }
    return files;
  }
  private session(root: string, editorId: string, config: ScopedServer) {
    const key = JSON.stringify([root, editorId, config]);
    let session = this.sessions.get(key);
    if (!session) {
      if (this.sessions.size >= 16) throw new Error('Too many editor language sessions. Close another editor and retry.');
      session = new Session(root, config, this.changed); this.sessions.set(key, session); this.changed();
    }
    return { key, session };
  }
  private async request(root: string, editorId: string, path: string, buffers: z.output<typeof buffer>[], position: z.output<typeof point>, kind: 'definition' | 'references' | 'diagnostics' | 'hover' | 'signature' | 'completion' | 'highlights' | 'rename' | 'symbols', timeoutMs: number, newName?: string, diff: DiffView = {}): Promise<{ targets: Target[]; omitted: number } | Inspection | RenameResult | SymbolsResult> {
    if (this.stopped) throw new Error('Editor plugin stopped.');
    root = await realpath(root);
    let servers: ScopedServer[];
    try { servers = await readConfig(root, this.defaults); }
    catch (error) { await this.reconcile(root, []); throw error; }
    await this.reconcile(root, servers);
    // A diff or another plugin can show a file that this checkout does not have, such as one a merge request adds.
    const file = await contained(root, path).catch((error: NodeJS.ErrnoException) => { throw ['ENOENT', 'ENOTDIR'].includes(error.code ?? '') ? new Error(`"${path}" is not in this workspace's checkout.`) : error; });
    const config = selectServer(servers, file.path);
    if (!config) throw new Error(`No LSP covers "${file.path}". Configure it in ${CONFIG_FILE} or ${LOCAL_FILE}, or in the plugin's default servers for workspaces without ${CONFIG_FILE}.`);
    const files = await this.files(root, servers, config, buffers, diff.disk, file.absolute);
    const active = files.find(item => item.absolute === file.absolute);
    if (!active) throw new Error('Active editor buffer was not supplied for this language server.');
    positionOffset(active.text, position);
    const shown = diff.shown && matchingLines(active.text, diff.shown);
    if (shown && kind !== 'diagnostics' && !shown.has(position.line)) throw new Error('This line of the diff differs from the file. Look the symbol up in the file instead, or save the file if this diff shows its uncommitted changes.');
    if (this.stopped) throw new Error('Editor plugin stopped.');
    // Another lookup can reload config while buffer paths are being resolved.
    if (this.configs.get(root) !== JSON.stringify(servers)) return this.request(root, editorId, path, buffers, position, kind, timeoutMs, newName, diff);
    const { key, session } = this.session(root, editorId, config);
    try {
      const result = await session.query(files, file.absolute, position, kind, timeoutMs, newName) as { targets: Target[]; omitted: number } | Inspection | RenameResult | SymbolsResult;
      if (!shown || !('diagnostics' in result)) return result;
      return { ...result, diagnostics: result.diagnostics.filter(item => shown.has(item.range.start.line)), ...(result.highlights ? { highlights: result.highlights.filter(item => shown.has(item.start.line)) } : {}) };
    }
    catch (error) { if (this.sessions.get(key) === session) this.sessions.delete(key); throw error; }
  }
  private async reconcile(root: string, servers: ScopedServer[]) {
    const signature = JSON.stringify(servers);
    if (this.configs.get(root) === signature) return;
    this.configs.set(root, signature);
    const closing = [];
    for (const [key, session] of this.sessions) {
      if (session.root === root) { this.sessions.delete(key); closing.push(session.dispose()); }
    }
    await Promise.all(closing);
  }
  async restart(root: string) {
    await this.reconcile(await realpath(root), []);
  }
  async release(root: string, editorId: string) {
    root = await realpath(root);
    const closing = [];
    for (const [key, session] of this.sessions) {
      const [sessionRoot, sessionEditor] = JSON.parse(key);
      if (sessionRoot === root && sessionEditor === editorId) { this.sessions.delete(key); closing.push(session.dispose()); }
    }
    await Promise.all(closing);
  }
  // Reports the names of the servers that are still loading for one editor of a workspace, at once and after each
  // change, until `signal` aborts. A search starts the servers it needs, so they join the list as they start.
  async watchLoading(root: string, editorId: string, report: (loading: string[]) => void, signal: AbortSignal) {
    root = await realpath(root);
    if (signal.aborted || this.stopped) return;
    let last: string | undefined;
    const send = () => {
      const loading = [...this.sessions].filter(([key, session]) => { const [sessionRoot, sessionEditor] = JSON.parse(key); return sessionRoot === root && sessionEditor === editorId && session.loading; }).map(([, session]) => session.name).sort();
      const text = JSON.stringify(loading);
      if (text !== last) { last = text; report(loading); }
    };
    this.watchers.add(send);
    signal.addEventListener('abort', () => this.watchers.delete(send), { once: true });
    send();
  }
  async dispose() { this.stopped = true; this.watchers.clear(); this.configs.clear(); clearInterval(this.sweep); const sessions = [...this.sessions.values()]; this.sessions.clear(); await Promise.all(sessions.map(session => session.dispose())); }
}
