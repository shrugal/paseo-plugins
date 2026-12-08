import { execFile } from 'node:child_process';
import { appendFile, mkdir, open, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path';
import { promisify } from 'node:util';
import { contained } from './files.ts';
import { CONFIG_FILE, LOCAL_FILE, localConfig, profile, workspaceConfig, type LocalOverride, type Profile } from '../shared/settings.ts';

export { CONFIG_FILE, LOCAL_FILE, profile, type Profile };
export type ScopedServer = Profile & { name: string; root: string; scope: string };

function message(error: unknown) { return error instanceof Error ? error.message : String(error); }
async function workspaceText(root: string, name: string) {
  let file;
  try { file = await contained(root, name); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
  const handle = await open(file.absolute, 'r');
  try {
    const data = Buffer.alloc(256 * 1024 + 1);
    let length = 0;
    while (length < data.length) {
      const chunk = await handle.read(data, length, data.length - length, length);
      if (!chunk.bytesRead) break;
      length += chunk.bytesRead;
    }
    if (length > 256 * 1024) throw new Error('Config exceeds 256 KiB.');
    return new TextDecoder('utf8', { fatal: true }).decode(data.subarray(0, length));
  } finally { await handle.close(); }
}
class MissingScope extends Error {}
async function scoped(root: string, name: string, entry: Profile): Promise<ScopedServer> {
  if (isAbsolute(entry.path) || win32.isAbsolute(entry.path)) throw new Error(`Server "${name}" path must be workspace-relative.`);
  let directory;
  try { directory = await realpath(resolve(root, entry.path.replace(/\\/g, '/'))); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new MissingScope(`Server "${name}" path "${entry.path}" does not exist.`); throw error; }
  const local = relative(root, directory);
  if (local === '..' || local.startsWith(`..${sep}`) || isAbsolute(local)) throw new Error(`Server "${name}" path must stay inside the workspace.`);
  if (!(await stat(directory)).isDirectory()) throw new MissingScope(`Server "${name}" path must be a directory.`);
  return { ...entry, name, root: directory, scope: local.split(sep).join('/') };
}
function overlaps(a: ScopedServer, b: ScopedServer) { return a.scope === b.scope && Object.keys(b.languages).some(extension => extension in a.languages); }
function overlapError(a: ScopedServer, b: ScopedServer) { return new Error(`Servers "${a.name}" and "${b.name}" overlap at the same path "${a.scope || '.'}". Use different scopes or extensions.`); }

const plain = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
// Nested objects merge key by key; anything else, arrays included, replaces. Keys are defined rather than assigned, so
// a "__proto__" key stays a plain key.
function merge(target: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = Object.fromEntries(Object.entries(target));
  for (const [key, value] of Object.entries(patch)) {
    const old = Object.hasOwn(result, key) ? result[key] : undefined;
    Object.defineProperty(result, key, { value: plain(value) && plain(old) ? merge(old, value) : value, enumerable: true, writable: true, configurable: true });
  }
  return result;
}

// A server after the overrides of .paseo/lsp.local.json: `changed` when an override set its options, `added` when only
// that file defines it.
export type Overridden = { name: string; options: Record<string, unknown>; changed: boolean; added: boolean };
// Keys match server names, with * for any characters, and apply in order of the letters before the first *, fewest
// first and the exact name last; keys that tie keep the file's order. true turns a server on with its options so far,
// false or null turns it off, and an object turns it on and merges into its options. A key that ends in ! replaces
// instead: an object becomes the options, and true restores those of the base. Later keys still apply over it.
export function applyOverrides(base: Record<string, Profile>, overrides: Record<string, LocalOverride>): Overridden[] {
  const rules = Object.entries(overrides).map(([key, value]) => {
    const replace = key.endsWith('!'), name = replace ? key.slice(0, -1) : key, star = name.indexOf('*');
    const pattern = new RegExp(`^${name.split('*').map(part => part.replace(/[\\^$.|?+()[\]{}]/g, '\\$&')).join('.*')}$`, 'u');
    return { name, value, replace, exact: star < 0, order: star < 0 ? Infinity : star, pattern };
  }).sort((a, b) => a.order - b.order);
  const names = [...new Set([...Object.keys(base), ...rules.filter(rule => rule.exact).map(rule => rule.name)])];
  return names.flatMap(name => {
    const original = Object.hasOwn(base, name) ? base[name] as Record<string, unknown> : undefined;
    let options = original, enabled = !!original, changed = false;
    for (const { value, replace, pattern } of rules) {
      if (!pattern.test(name)) continue;
      if (value === false || value === null) enabled = false;
      else if (value === true) { if (replace) { options = original; changed = false; } enabled = !!options; }
      else { options = replace || !options ? merge({}, value) : merge(options, value); enabled = changed = true; }
    }
    return enabled && options ? [{ name, options, changed, added: !original }] : [];
  });
}

// The workspace's .paseo/lsp.json lists its servers. Without it, the default servers stand in, which are read only
// then, and a default whose path this workspace lacks does not apply. .paseo/lsp.local.json changes either.
export async function readConfig(workspaceRoot: string, defaults: Record<string, Profile> | (() => Promise<Record<string, Profile>>) = {}): Promise<ScopedServer[]> {
  const root = await realpath(workspaceRoot);
  const read = async (name: string) => {
    try { return await workspaceText(root, name); }
    catch (error) { throw new Error(`Invalid ${name}: ${message(error)}`); }
  };
  const [text, localText] = await Promise.all([read(CONFIG_FILE), read(LOCAL_FILE)]);
  let base: Record<string, Profile> = {};
  if (text !== undefined) {
    try { base = Object.fromEntries(Object.entries(workspaceConfig.parse(JSON.parse(text)).servers).flatMap(([name, entry]) => entry ? [[name, entry]] : [])); }
    catch (error) { throw new Error(`Invalid ${CONFIG_FILE}: ${message(error)}`); }
  } else base = typeof defaults === 'function' ? await defaults() : defaults;
  if (text === undefined && localText === undefined && !Object.keys(base).length) throw new Error(`Missing ${CONFIG_FILE}. Create it, or add default servers in Settings > Plugins > LSP.`);
  let overrides: Record<string, LocalOverride> = {};
  if (localText !== undefined) {
    try {
      const value: unknown = JSON.parse(localText);
      if (!plain(value) || !('servers' in value)) throw new Error(`Put the servers under "servers", as in ${CONFIG_FILE}: { "servers": { "name": … } }.`);
      overrides = localConfig.parse(value).servers;
      for (const [key, override] of Object.entries(overrides)) {
        const checked = plain(override) && profile.partial().safeParse(override);
        if (checked && !checked.success) throw new Error(`"${key}": ${message(checked.error)}`);
      }
    } catch (error) { throw new Error(`Invalid ${LOCAL_FILE}: ${message(error)}`); }
  }
  const defaulted = text === undefined;
  const source = (entries: Overridden[]) => entries.some(entry => entry.changed || entry.added) ? LOCAL_FILE : !defaulted ? CONFIG_FILE : entries.length > 1 ? 'default servers' : 'default server';
  const servers: (ScopedServer & { entry: Overridden })[] = [];
  for (const entry of applyOverrides(base, overrides)) {
    // Only an override can leave a server incomplete, since both sources are validated as they are read.
    let options;
    try { options = profile.parse(entry.options); }
    catch (error) { throw new Error(`Invalid ${LOCAL_FILE}: Server "${entry.name}": ${message(error)}`); }
    let server;
    try { server = await scoped(root, entry.name, options); }
    catch (error) {
      if (error instanceof MissingScope && defaulted && !entry.added) continue;
      throw new Error(`Invalid ${source([entry])}: ${message(error)}`);
    }
    const previous = servers.find(item => overlaps(item, server));
    if (previous) throw new Error(`Invalid ${source([previous.entry, entry])}: ${overlapError(previous, server).message}`);
    servers.push({ ...server, entry });
  }
  return servers.map(({ entry: _, ...server }) => server);
}

async function present(root: string, name: string) {
  try { await contained(root, name); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}
// Whether the workspace has a config file of its own. Workspace search waits for one, since it starts every server.
export async function hasWorkspaceConfig(workspaceRoot: string) {
  const root = await realpath(workspaceRoot);
  return await present(root, CONFIG_FILE) || await present(root, LOCAL_FILE);
}
// Without a config file, the default servers that would apply here, for the user to choose from.
export type SetupServer = { name: string; command: string; extensions: string[]; path: string };
export async function workspaceSetup(workspaceRoot: string, defaults: Record<string, Profile> | (() => Promise<Record<string, Profile>>)): Promise<{ configured: boolean; servers: SetupServer[]; note?: string }> {
  if (await hasWorkspaceConfig(workspaceRoot)) return { configured: true, servers: [] };
  try {
    const servers = await readConfig(workspaceRoot, defaults);
    return { configured: false, servers: servers.map(server => ({ name: server.name, command: server.command, extensions: Object.keys(server.languages), path: server.scope })) };
  } catch (error) { return { configured: false, servers: [], note: message(error) }; }
}

const run = promisify(execFile);
// Writes .paseo/lsp.local.json with the chosen servers on and every other one off, and keeps it out of Git: in a Git
// repository whose rules do not ignore the file yet, the workspace's .gitignore gets an entry for it. The note says
// what happened; a .gitignore that cannot be changed leaves the file in place and says so.
export async function createLocalConfig(workspaceRoot: string, names: string[]): Promise<{ note: string }> {
  const root = await realpath(workspaceRoot);
  for (const name of [CONFIG_FILE, LOCAL_FILE]) if (await present(root, name)) throw new Error(`${name} already exists.`);
  await mkdir(join(root, '.paseo'), { recursive: true });
  const directory = await realpath(join(root, '.paseo'));
  if (relative(root, directory) !== '.paseo') throw new Error('.paseo must be a directory in this workspace, not a link.');
  const servers = { '*': false, ...Object.fromEntries(names.map(name => [name, true])) };
  await writeFile(join(directory, 'lsp.local.json'), `${JSON.stringify({ servers }, null, 2)}\n`, { flag: 'wx' });
  try {
    await run('git', ['-C', root, 'check-ignore', '-q', LOCAL_FILE], { timeout: 10_000 });
    return { note: `Created ${LOCAL_FILE}, which Git already ignores.` };
  } catch (error) {
    // check-ignore exits with 1 for a file it does not ignore, and otherwise outside a repository or without Git.
    if ((error as { code?: unknown }).code !== 1) return { note: `Created ${LOCAL_FILE}.` };
  }
  try {
    let text = '';
    try { text = await readFile((await contained(root, '.gitignore')).absolute, 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    await appendFile(join(root, '.gitignore'), `${text && !text.endsWith('\n') ? '\n' : ''}${LOCAL_FILE}\n`);
    return { note: `Created ${LOCAL_FILE} and added it to .gitignore.` };
  } catch (error) { return { note: `Created ${LOCAL_FILE}, but could not add it to .gitignore: ${message(error)}` }; }
}

export function selectServer(servers: ScopedServer[], file: string): ScopedServer | undefined {
  const extension = extname(file).slice(1).toLowerCase();
  return servers.filter(server => extension in server.languages && (!server.scope || file.startsWith(server.scope + '/')))
    .sort((a, b) => b.scope.length - a.scope.length)[0];
}
