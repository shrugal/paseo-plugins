import { appendFileSync } from 'node:fs';
import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from 'vscode-jsonrpc/node';
const trace = process.argv[2];
const record = value => appendFileSync(trace, JSON.stringify({ pid: process.pid, ...value }) + '\n');
const connection = createMessageConnection(new StreamMessageReader(process.stdin), new StreamMessageWriter(process.stdout));
let options;
const documents = new Set();
connection.onRequest('initialize', params => {
  options = params.initializationOptions;
  record({ event: 'initialize', cwd: process.cwd(), params });
  return { capabilities: { definitionProvider: true, referencesProvider: true, ...(options?.pull ? { diagnosticProvider: {} } : {}), ...(options?.symbols ? { workspaceSymbolProvider: true } : {}), ...(options?.highlights ? { documentHighlightProvider: true } : {}) } };
});
// Ask for the sections a test lists, as servers that pull settings do, and record pushed settings.
let configured = Promise.resolve();
connection.onNotification('initialized', () => {
  // Report indexing as work-done progress for `progress` milliseconds, as intelephense does.
  if (options?.progress) void connection.sendRequest('window/workDoneProgress/create', { token: 'index' }).then(() => {
    void connection.sendNotification('$/progress', { token: 'index', value: { kind: 'begin', title: 'Indexing' } });
    setTimeout(() => void connection.sendNotification('$/progress', { token: 'index', value: { kind: 'end' } }), options.progress);
  });
  if (options?.configuration) configured = connection.sendRequest('workspace/configuration', { items: options.configuration }).then(result => record({ event: 'configuration', result }));
});
connection.onNotification('workspace/didChangeConfiguration', params => record({ event: 'didChangeConfiguration', params }));
const publish = params => connection.sendNotification('textDocument/publishDiagnostics', { uri: params.textDocument.uri, version: params.textDocument.version + (options?.versionOffset ?? 0), diagnostics: options?.diagnostics ?? [] });
connection.onNotification('textDocument/didOpen', params => { documents.add(params.textDocument.uri); if (!options?.pull) publish(params); });
connection.onNotification('textDocument/didChange', params => { if (!options?.pull) publish(params); });
connection.onRequest('textDocument/diagnostic', () => ({ kind: 'full', items: options?.diagnostics ?? [] }));
connection.onRequest('textDocument/documentHighlight', () => options.highlights);
connection.onNotification('textDocument/didClose', params => documents.delete(params.textDocument.uri));
connection.onRequest('textDocument/definition', async params => {
  await configured;
  record({ event: 'query', documents: [...documents] });
  return { uri: options?.target ?? params.textDocument.uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } };
});
// Workspace symbols a test lists, after an optional delay, with the workspace root in place of {root}.
connection.onRequest('workspace/symbol', async params => {
  record({ event: 'workspaceSymbol', query: params.query });
  await new Promise(resolve => setTimeout(resolve, options?.symbolDelay ?? 0));
  return JSON.parse(JSON.stringify(options.symbols).replaceAll('{root}', options.root));
});
connection.listen();
