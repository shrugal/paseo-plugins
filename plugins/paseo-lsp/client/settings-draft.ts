import { CONFIG_FILE, defaultServers, workspaceConfig, type DefaultServers, type Profile } from '../shared/settings.ts';

// The settings screen edits a draft: rows keep stable keys while their text changes.
export type Row = { key: string; value: string };
export type LanguageRow = { key: string; extension: string; language: string };
export type ServerDraft = { key: string; name: string; command: string; args: Row[]; path: string; languages: LanguageRow[]; initializationOptions: string; settings: string };
export type DraftErrors = Record<string, string>;

let next = 0;
export function newKey() { return `k${++next}`; }
const json = (value: Record<string, unknown> | undefined) => value && Object.keys(value).length ? JSON.stringify(value, null, 2) : '';

export function serverDraft(name: string, server: Partial<Profile>): ServerDraft {
  return {
    key: newKey(), name, command: server.command ?? '', path: server.path && server.path !== '.' ? server.path : '',
    args: (server.args ?? []).map(value => ({ key: newKey(), value })),
    languages: Object.entries(server.languages ?? {}).map(([extension, language]) => ({ key: newKey(), extension, language })),
    initializationOptions: json(server.initializationOptions), settings: json(server.settings),
  };
}
export function toDrafts(values: DefaultServers) { return Object.entries(values.servers).map(([name, server]) => serverDraft(name, server)); }

export const presets: { id: string; label: string; name: string; server: Partial<Profile> }[] = [
  { id: 'basedpyright', label: 'Python: basedpyright', name: 'python', server: { command: 'basedpyright-langserver', args: ['--stdio'], languages: { py: 'python', pyi: 'python' } } },
  { id: 'ty', label: 'Python: ty', name: 'python', server: { command: 'ty', args: ['server'], languages: { py: 'python', pyi: 'python' } } },
  { id: 'typescript', label: 'TypeScript: typescript-language-server', name: 'typescript', server: { command: 'typescript-language-server', args: ['--stdio'], languages: { ts: 'typescript', tsx: 'typescriptreact', js: 'javascript', jsx: 'javascriptreact' }, initializationOptions: { tsserver: { useSyntaxServer: 'never' } } } },
  { id: 'lua', label: 'Lua: lua-language-server', name: 'lua', server: { command: 'lua-language-server', languages: { lua: 'lua' } } },
  { id: 'empty', label: 'Empty server', name: 'server', server: {} },
];
// A preset's name gets a number when the draft already uses it.
export function presetDraft(id: string, drafts: ServerDraft[]) {
  const preset = presets.find(item => item.id === id) ?? presets.at(-1)!;
  const taken = new Set(drafts.map(draft => draft.name.trim()));
  let name = preset.name;
  for (let index = 2; taken.has(name); index++) name = `${preset.name}-${index}`;
  return serverDraft(name, preset.server);
}

const scopeOf = (path: string) => path.trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/\/+$/, '') || '.';
function object(text: string, label: string): Record<string, unknown> | undefined | Error {
  if (!text.trim()) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return new Error(`${label} must be a JSON object.`);
    return value as Record<string, unknown>;
  } catch (error) { return new Error(`${label} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`); }
}

// Errors are keyed by `${draft.key}.${field}` so each row can show its own message. New servers come first, so drafts are
// checked from the last one up: a server that clashes with an older one gets the error itself.
export function fromDrafts(drafts: ServerDraft[]): { values?: DefaultServers; errors: DraftErrors } {
  const errors: DraftErrors = {};
  const servers: Record<string, Profile> = {};
  const names = new Set<string>();
  const scopes: { name: string; scope: string; extensions: string[] }[] = [];
  for (const draft of [...drafts].reverse()) {
    const name = draft.name.trim(), path = scopeOf(draft.path);
    if (!name) errors[`${draft.key}.name`] = 'Enter a name.';
    else if (names.has(name)) errors[`${draft.key}.name`] = `Another server is already named "${name}".`;
    names.add(name);
    if (!draft.command.trim()) errors[`${draft.key}.command`] = 'Enter the command that starts the server.';
    if (/^([/\\]|[a-zA-Z]:)/.test(path) || path === '..' || path.startsWith('../')) errors[`${draft.key}.path`] = 'Use a path inside the workspace, relative to its root.';
    const languages: Record<string, string> = {};
    for (const row of draft.languages) {
      const extension = row.extension.trim().replace(/^\./, '').toLowerCase(), language = row.language.trim();
      if (!extension && !language) continue;
      if (!/^[a-z0-9]+$/.test(extension)) errors[`${draft.key}.languages`] = `"${row.extension.trim()}" is not a file extension. Use letters and digits, like py.`;
      else if (!language) errors[`${draft.key}.languages`] = `Enter a language ID for .${extension}.`;
      else if (extension in languages) errors[`${draft.key}.languages`] = `.${extension} is listed twice.`;
      else languages[extension] = language;
    }
    if (!Object.keys(languages).length && !errors[`${draft.key}.languages`]) errors[`${draft.key}.languages`] = 'Map at least one file extension to a language ID.';
    const overlap = scopes.find(item => item.scope === path && Object.keys(languages).some(extension => item.extensions.includes(extension)));
    if (overlap && !errors[`${draft.key}.languages`]) errors[`${draft.key}.languages`] = `"${overlap.name}" already covers these extensions at the same path.`;
    scopes.push({ name, scope: path, extensions: Object.keys(languages) });
    const initializationOptions = object(draft.initializationOptions, 'Initialization options');
    if (initializationOptions instanceof Error) errors[`${draft.key}.initializationOptions`] = initializationOptions.message;
    const settings = object(draft.settings, 'Server settings');
    if (settings instanceof Error) errors[`${draft.key}.settings`] = settings.message;
    servers[name] = {
      path, command: draft.command.trim(), args: draft.args.map(row => row.value).filter(value => value !== ''), languages,
      ...(initializationOptions && !(initializationOptions instanceof Error) ? { initializationOptions } : {}),
      ...(settings && !(settings instanceof Error) ? { settings } : {}),
    };
  }
  if (Object.keys(errors).length) return { errors };
  const parsed = defaultServers.schema.safeParse({ servers: Object.fromEntries(Object.entries(servers).reverse()) });
  if (!parsed.success) return { errors: { form: parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('\n') } };
  return { values: parsed.data, errors };
}

// Pasted servers in the shape of .paseo/lsp.json merge by name: a server replaces the draft of the same name in its
// place, null removes it, and other names are added at the top, in their order. The merged servers are validated as a
// whole, so an import that would leave them unsaveable changes nothing.
export type Imported = { drafts: ServerDraft[]; added: number; replaced: number; removed: number };
export function importDrafts(text: string, drafts: ServerDraft[]): Imported | { error: string } {
  if (!text.trim()) return { error: 'Paste the JSON to import.' };
  let value: unknown;
  try { value = JSON.parse(text); }
  catch (error) { return { error: `This is not valid JSON: ${error instanceof Error ? error.message : String(error)}` }; }
  if (typeof value !== 'object' || value === null || Array.isArray(value) || !('servers' in value)) return { error: `Use the format of ${CONFIG_FILE}: { "servers": { "name": { … } } }.` };
  const parsed = workspaceConfig.safeParse(value);
  if (!parsed.success) return { error: parsed.error.issues.map(issue => `${issue.path.join('.') || 'JSON'}: ${issue.message}`).join('\n') };
  const entries = Object.entries(parsed.data.servers);
  if (!entries.length) return { error: 'The JSON has no servers to import.' };
  let next = drafts, replaced = 0, removed = 0;
  const added: ServerDraft[] = [];
  for (const [name, server] of entries) {
    const index = next.findIndex(draft => draft.name.trim() === name.trim());
    if (!server) { if (index >= 0) { next = next.filter((_, at) => at !== index); removed++; } continue; }
    if (index < 0) added.push(serverDraft(name, server));
    else { next = next.map((draft, at) => at === index ? serverDraft(name, server) : draft); replaced++; }
  }
  next = [...added, ...next];
  const { values, errors } = fromDrafts(next);
  if (!values) {
    const names = new Map(next.map(draft => [draft.key, draft.name.trim() || 'Unnamed server']));
    return { error: `Not imported: ${Object.entries(errors).map(([key, message]) => key === 'form' ? message : `${names.get(key.split('.')[0])}: ${message}`).join('\n')}` };
  }
  return { drafts: next, added: added.length, replaced, removed };
}

// Saved values come back through the daemon, so they are compared without regard to key order.
export function sameValues(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => sameValues(item, b[index]));
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return Object.is(a, b);
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>, keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && sameValues(left[key], right[key]));
}

// The same shape as .paseo/lsp.json, without fields that only repeat their defaults.
export function configJson(values: DefaultServers) {
  const servers = Object.fromEntries(Object.entries(values.servers).map(([name, { path, command, args, ...rest }]) => [name, { ...(path !== '.' ? { path } : {}), command, ...(args.length ? { args } : {}), ...rest }]));
  return JSON.stringify({ servers }, null, 2) + '\n';
}
