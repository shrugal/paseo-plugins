import { open, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep, win32 } from 'node:path';
import { contained } from './files.ts';
import { CONFIG_FILE, profile, workspaceConfig, type Profile } from '../shared/settings.ts';

export { CONFIG_FILE, profile, type Profile };
export type ScopedServer = Profile & { name: string; root: string; scope: string };

function message(error: unknown) { return error instanceof Error ? error.message : String(error); }
async function workspaceText(root: string) {
  let file;
  try { file = await contained(root, CONFIG_FILE); }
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

// The workspace's .paseo/lsp.json replaces a default server of the same name, or turns it off with null.
// A default that overlaps a workspace server at the same scope, or whose path this workspace lacks, does not apply.
export async function readConfig(workspaceRoot: string, defaults: Record<string, Profile> = {}): Promise<ScopedServer[]> {
  const root = await realpath(workspaceRoot);
  let text: string | undefined;
  try { text = await workspaceText(root); }
  catch (error) { throw new Error(`Invalid ${CONFIG_FILE}: ${message(error)}`); }
  if (text === undefined && !Object.keys(defaults).length) throw new Error(`Missing ${CONFIG_FILE}. Create it, or add default servers in Settings > Plugins > LSP.`);
  let workspace: Record<string, Profile | null> = {};
  try { if (text !== undefined) workspace = workspaceConfig.parse(JSON.parse(text)).servers; }
  catch (error) { throw new Error(`Invalid ${CONFIG_FILE}: ${message(error)}`); }
  const servers: ScopedServer[] = [];
  for (const [name, entry] of Object.entries(workspace)) {
    if (!entry) continue;
    try {
      const server = await scoped(root, name, entry);
      const previous = servers.find(item => overlaps(item, server));
      if (previous) throw overlapError(previous, server);
      servers.push(server);
    } catch (error) { throw new Error(`Invalid ${CONFIG_FILE}: ${message(error)}`); }
  }
  const local = servers.length;
  for (const [name, entry] of Object.entries(defaults)) {
    if (name in workspace) continue;
    let server;
    try { server = await scoped(root, name, entry); }
    catch (error) { if (error instanceof MissingScope) continue; throw new Error(`Invalid default server: ${message(error)}`); }
    if (servers.slice(0, local).some(item => overlaps(item, server))) continue;
    const previous = servers.slice(local).find(item => overlaps(item, server));
    if (previous) throw new Error(`Invalid default servers: ${overlapError(previous, server).message}`);
    servers.push(server);
  }
  return servers;
}

export function selectServer(servers: ScopedServer[], file: string): ScopedServer | undefined {
  const extension = extname(file).slice(1).toLowerCase();
  return servers.filter(server => extension in server.languages && (!server.scope || file.startsWith(server.scope + '/')))
    .sort((a, b) => b.scope.length - a.scope.length)[0];
}
