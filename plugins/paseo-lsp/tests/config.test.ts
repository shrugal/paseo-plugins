import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, rm, stat, symlink, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createLocalConfig, readConfig, selectServer, workspaceSetup } from '../server/config.ts';
import { execFileSync } from 'node:child_process';
import { Languages, configurationSection } from '../server/languages.ts';

const base = { command: process.execPath, languages: { py: 'python' } };
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'paseo-lsp-config-')));
  await mkdir(join(root, '.paseo'));
  for (const directory of ['backend/nested', 'backend-other']) await mkdir(join(root, directory), { recursive: true });
  const paths = ['main.py', 'backend/main.py', 'backend/nested/main.py', 'backend-other/main.py'];
  for (const path of paths) await writeFile(join(root, path), 'x = 1\n');
  return { root, paths, save: (servers: unknown) => writeFile(join(root, '.paseo/lsp.json'), JSON.stringify({ servers })), cleanup: () => rm(root, { recursive: true, force: true }) };
}

test('workspace root is default, deepest matching directory wins, boundaries and canonical ties are enforced', async () => {
  const f = await fixture();
  try {
    await f.save({ nested: { ...base, path: 'backend/nested' }, root: base, backend: { ...base, path: 'backend' } });
    const servers = await readConfig(f.root);
    for (const [file, expected] of [['main.py', 'root'], ['backend/a.PY', 'backend'], ['backend/nested/a.py', 'nested'], ['backend-other/a.py', 'root']]) assert.equal(selectServer(servers, file)?.name, expected);
    assert.equal(servers.find(s => s.name === 'root')?.root, f.root);
    assert.equal(selectServer(servers, 'a.ts'), undefined);
    await f.save({ root: base, duplicate: { ...base, path: 'backend/..' } });
    await assert.rejects(readConfig(f.root), /overlap at the same path/);
    await f.save({ root: base, ts: { ...base, languages: { ts: 'typescript' } } });
    assert.equal((await readConfig(f.root)).length, 2);
  } finally { await f.cleanup(); }
});

test('config rejects malformed data and scopes outside the workspace or pointing at files', async () => {
  const f = await fixture();
  const outside = await mkdtemp(join(tmpdir(), 'paseo-outside-'));
  try {
    await assert.rejects(readConfig(f.root), /Missing/);
    for (const path of ['main.py', '../', outside, 'C:\\outside']) {
      await f.save({ bad: { ...base, path } });
      await assert.rejects(readConfig(f.root), /directory|inside|relative/);
    }
    await symlink(outside, join(f.root, 'escape'));
    await f.save({ bad: { ...base, path: 'escape' } });
    await assert.rejects(readConfig(f.root), /inside/);
    await f.save({ bad: { ...base, typo: true } });
    await assert.rejects(readConfig(f.root), /Invalid/);
    await writeFile(join(f.root, '.paseo/lsp.json'), '{');
    await assert.rejects(readConfig(f.root), /Invalid/);
  } finally { await f.cleanup(); await rm(outside, { recursive: true, force: true }); }
});

test('scoped process CWD/root, buffer isolation, workspace targets and saved config reload work end to end', async () => {
  const f = await fixture();
  const languages = new Languages();
  const trace = join(f.root, 'trace');
  const server = { ...base, args: [fileURLToPath(new URL('./recording-server.mjs', import.meta.url)), trace] };
  const rootServer = { ...server, initializationOptions: { target: pathToFileURL(join(f.root, 'main.py')).href } };
  const scoped = { ...rootServer, path: 'backend' };
  const buffers = f.paths.map(path => ({ path, text: 'unsaved = 1\n' }));
  const lookup = (path: string) => languages.lookup(f.root, 'editor', path, buffers, { line: 0, character: 1 }, 'definition');
  const events = async () => (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  try {
    await f.save({ root: rootServer, scoped, nested: { ...server, path: 'backend/nested' } });
    assert.equal((await lookup('backend/main.py')).targets[0].path, 'main.py');
    await lookup('backend/main.py');
    let log = await events();
    assert.equal(log.filter(e => e.event === 'initialize').length, 1);
    const initialized = log[0];
    assert.equal(initialized.cwd, join(f.root, 'backend'));
    assert.equal(initialized.params.rootUri, pathToFileURL(join(f.root, 'backend')).href);
    assert.equal(initialized.params.workspaceFolders[0].uri, initialized.params.rootUri);
    assert.deepEqual(log.at(-1).documents, [pathToFileURL(join(f.root, 'backend/main.py')).href]);
    await lookup('main.py');
    assert.deepEqual((await events()).at(-1).documents.sort(), ['main.py', 'backend-other/main.py'].map(p => pathToFileURL(join(f.root, p)).href).sort());
    // Removing overrides must close old processes and route their files/buffers to the root profile.
    await f.save({ root: rootServer });
    await lookup('backend/main.py');
    log = await events();
    assert.equal(log.filter(e => e.event === 'initialize').length, 3);
    assert.throws(() => process.kill(initialized.pid, 0));
    assert.equal(log.filter(e => e.event === 'initialize').at(-1).cwd, f.root);
    assert.equal(log.at(-1).documents.length, 4);
    const pid = log.at(-1).pid;
    await writeFile(join(f.root, '.paseo/lsp.json'), '{');
    await assert.rejects(lookup('main.py'), /Invalid/);
    assert.throws(() => process.kill(pid, 0));
    await f.save({ root: rootServer });
    await lookup('main.py');
    const restoredPid = (await events()).at(-1).pid;
    await rm(join(f.root, '.paseo/lsp.json'));
    await assert.rejects(lookup('main.py'), /Missing/);
    assert.throws(() => process.kill(restoredPid, 0));
  } finally { await languages.dispose(); await f.cleanup(); }
});

test('server settings answer configuration sections from nested objects and dotted keys', () => {
  const settings = { python: { analysis: { typeCheckingMode: 'strict' } }, 'python.analysis.extraPaths': ['src'], 'basedpyright.analysis': { inlayHints: { variableTypes: false } }, editor: 1 };
  assert.deepEqual({ ...configurationSection(settings, 'python.analysis') as object }, { typeCheckingMode: 'strict', extraPaths: ['src'] });
  assert.equal(configurationSection(settings, 'basedpyright.analysis.inlayHints.variableTypes'), false);
  assert.equal(configurationSection(settings, 'editor'), 1);
  assert.equal(configurationSection(settings, 'editor.tabSize'), null);
  assert.equal(configurationSection(settings, 'missing'), null);
  assert.equal(configurationSection(undefined, 'python'), null);
  assert.deepEqual(Object.keys(configurationSection(settings) as object), ['python', 'basedpyright', 'editor']);
  assert.equal(configurationSection({ '__proto__.polluted': true }, '__proto__.polluted'), true);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test('server settings are pulled through workspace/configuration and pushed after initialization', async () => {
  const f = await fixture();
  const languages = new Languages();
  const trace = join(f.root, 'trace');
  const args = [fileURLToPath(new URL('./recording-server.mjs', import.meta.url)), trace];
  const events = async () => (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  try {
    const initializationOptions = { configuration: [{ section: 'python.analysis' }, { section: 'python.missing' }, {}] };
    await f.save({ root: { ...base, args, initializationOptions, settings: { 'python.analysis.typeCheckingMode': 'strict' } } });
    await languages.lookup(f.root, 'editor', 'main.py', [{ path: 'main.py', text: 'x = 1\n' }], { line: 0, character: 0 }, 'definition');
    const log = await events();
    assert.deepEqual(log.find(e => e.event === 'didChangeConfiguration')?.params, { settings: { python: { analysis: { typeCheckingMode: 'strict' } } } });
    assert.deepEqual(log.find(e => e.event === 'configuration')?.result, [{ typeCheckingMode: 'strict' }, null, { python: { analysis: { typeCheckingMode: 'strict' } } }]);
    await f.save({ root: { ...base, args, initializationOptions } });
    await languages.lookup(f.root, 'editor', 'main.py', [{ path: 'main.py', text: 'x = 1\n' }], { line: 0, character: 0 }, 'definition');
    const restarted = (await events()).filter(e => e.event === 'configuration');
    assert.equal(restarted.length, 2, 'Changing settings must restart the session');
    assert.deepEqual(restarted[1].result, [null, null, null]);
  } finally { await languages.dispose(); await f.cleanup(); }
});

test('default servers stand in for a missing .paseo/lsp.json and are ignored beside one', async () => {
  const f = await fixture();
  const names = async (defaults: Record<string, unknown>) => (await readConfig(f.root, defaults as never)).map(server => `${server.name}:${server.command}`).sort();
  const python = { ...base, path: '.', args: [] };
  try {
    // Without a workspace file, the defaults apply; without either, the error names both places.
    assert.deepEqual(await names({ python }), [`python:${process.execPath}`]);
    await assert.rejects(readConfig(f.root, {}), /Missing \.paseo\/lsp\.json.*Settings/);
    // A default whose path is missing here is skipped, and broken defaults fail loudly.
    assert.deepEqual(await names({ python, backend: { ...python, path: 'backend' }, missing: { ...python, path: 'frontend' }, file: { ...python, path: 'main.py' } }), [`backend:${process.execPath}`, `python:${process.execPath}`]);
    await assert.rejects(readConfig(f.root, { outside: { ...python, path: '../' } }), /Invalid default server: .*inside/);
    await assert.rejects(readConfig(f.root, { a: { ...python, languages: { rs: 'rust' } }, b: { ...python, languages: { rs: 'rust' } } }), /Invalid default servers: .*overlap/);
    // A workspace file replaces the defaults as a whole: other names do not join it, and its null entries do nothing.
    await f.save({ python: null, ts: { ...base, languages: { ts: 'typescript' } } });
    assert.deepEqual(await names({ python, rust: { ...python, languages: { rs: 'rust' } } }), [`ts:${process.execPath}`]);
    // Defaults are not even read beside it, so broken ones do not matter there.
    assert.deepEqual((await readConfig(f.root, async () => { throw new Error('read the defaults'); })).map(server => server.name), ['ts']);
    assert.equal((await readConfig(f.root, { outside: { ...python, path: '../' } })).length, 1);
    await f.save({ python: { ...base, typo: true } });
    await assert.rejects(readConfig(f.root, { python }), /Invalid \.paseo\/lsp\.json/);
  } finally { await f.cleanup(); }
});

test('.paseo/lsp.local.json turns servers on and off and merges options by wildcard, prefix and name', async () => {
  const f = await fixture();
  const local = (servers: unknown) => writeFile(join(f.root, '.paseo/lsp.local.json'), typeof servers === 'string' ? servers : JSON.stringify({ servers }));
  const config = async (defaults: Record<string, unknown> = {}) => Object.fromEntries((await readConfig(f.root, defaults as never)).map(({ name, command, args, path, initializationOptions, settings }) => [name, { command, args, path, initializationOptions, settings }]));
  const php = { ...base, languages: { php: 'php' }, initializationOptions: { storage: '/tmp', nested: { a: 1, b: 2 } } };
  const servers = { php, python: base, 'python-backend': { ...base, path: 'backend' }, ts: { ...base, languages: { ts: 'typescript' } } };
  try {
    await f.save(servers);
    // Turn every server off but one, which keeps its options.
    await local({ '*': false, php: true });
    assert.deepEqual(await config(), { php: { command: process.execPath, args: [], path: '.', initializationOptions: php.initializationOptions, settings: undefined } });
    // An object merges nested objects key by key and leaves the other servers alone.
    await local({ php: { initializationOptions: { licenseKey: 'key', nested: { b: 3 } } } });
    let result = await config();
    assert.deepEqual(result.php.initializationOptions, { storage: '/tmp', nested: { a: 1, b: 3 }, licenseKey: 'key' });
    assert.deepEqual(Object.keys(result), ['php', 'python', 'python-backend', 'ts']);
    // Keys apply by the length of their part before the *, not by their order in the file, and the exact name last.
    await local({ python: { settings: { level: 'exact' } }, 'python*': { settings: { level: 'python*', python: true } }, 'py*': { settings: { level: 'py*', py: true } }, '*': { args: ['--all'], settings: { level: '*' } } });
    result = await config();
    assert.deepEqual(result.python.settings, { level: 'exact', python: true, py: true });
    assert.deepEqual(result['python-backend'].settings, { level: 'python*', python: true, py: true });
    assert.deepEqual([result.php.settings, result.ts.args], [{ level: '*' }, ['--all']]);
    // A key with ! replaces the options, and later keys still merge over it; true! restores the source's options.
    await local({ '*': { settings: { all: true } }, 'ph*!': { command: 'other-php', languages: { php: 'php' } }, php: { args: ['--stdio'] }, 'ts!': true });
    result = await config();
    assert.deepEqual(result.php, { command: 'other-php', args: ['--stdio'], path: '.', initializationOptions: undefined, settings: undefined });
    assert.deepEqual([result.python.settings, result.ts.settings], [{ all: true }, undefined]);
    // A more specific object turns a server back on; true or an incomplete object cannot add one, a full object can.
    await local({ '*': false, ts: { args: ['--ts'] }, rust: true, go: { command: 'gopls', languages: { go: 'go' } } });
    assert.deepEqual(Object.entries(await config()).map(([name, server]) => [name, server.command, server.args]), [['ts', process.execPath, ['--ts']], ['go', 'gopls', []]]);
    await local({ rust: { args: [] } });
    await assert.rejects(readConfig(f.root), /Invalid \.paseo\/lsp\.local\.json: Server "rust"/);
    // A key in the wrong place, a typo even in a key that matches nothing, and an overlap it causes are its errors.
    await local('{ "*": false }');
    await assert.rejects(readConfig(f.root), /Invalid \.paseo\/lsp\.local\.json: Put the servers under "servers"/);
    await local({ 'zz*': { initializationOption: {} } });
    await assert.rejects(readConfig(f.root), /Invalid \.paseo\/lsp\.local\.json: "zz\*"/);
    await local({ '!': false });
    await assert.rejects(readConfig(f.root), /Invalid \.paseo\/lsp\.local\.json/);
    await local({ ts: { languages: { py: 'python' } } });
    await assert.rejects(readConfig(f.root), /Invalid \.paseo\/lsp\.local\.json: Servers "python" and "ts" overlap/);
    // A "__proto__" key is copied as a plain key.
    await local('{ "servers": { "php": { "initializationOptions": { "nested": { "__proto__": { "polluted": true } } } } } }');
    const nested = (await config()).php.initializationOptions!.nested as object;
    assert.ok(Object.hasOwn(nested, '__proto__') && Object.getPrototypeOf(nested) === Object.prototype);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    // Without .paseo/lsp.json, the file changes the default servers, and a default it changes is still skipped
    // where its path is missing.
    await rm(join(f.root, '.paseo/lsp.json'));
    await local({ '*': { settings: { local: true } } });
    result = await config({ php, frontend: { ...base, path: 'frontend' } });
    assert.deepEqual([Object.keys(result), result.php.settings], [['php'], { local: true }]);
    // With neither a workspace file nor defaults, the file alone can define servers.
    await local({ go: { command: 'gopls', languages: { go: 'go' } } });
    assert.deepEqual(Object.keys(await config()), ['go']);
    await local({});
    assert.deepEqual(await config(), {});
  } finally { await f.cleanup(); }
});

test('without a config file, workspace search waits for a chosen .paseo/lsp.local.json, which Git then ignores', async () => {
  const f = await fixture();
  const python = { ...base, path: '.', args: [] };
  const defaults = { python, backend: { ...python, path: 'backend' }, ts: { ...base, command: 'tsserver', languages: { ts: 'typescript', tsx: 'typescriptreact' } }, missing: { ...python, path: 'frontend' } };
  const local = () => readFile(join(f.root, '.paseo/lsp.local.json'), 'utf8');
  const ignore = () => readFile(join(f.root, '.gitignore'), 'utf8');
  const languages = new Languages(async () => defaults as never);
  // Git also reads the user's global and system config and ignore file; this test uses none of them.
  const environment = { ...process.env };
  Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', XDG_CONFIG_HOME: join(f.root, '.config') });
  try {
    // The choice lists the defaults that apply here, and workspace search does not start them meanwhile.
    assert.deepEqual(await workspaceSetup(f.root, defaults as never), { configured: false, servers: [
      { name: 'python', command: process.execPath, extensions: ['py'], path: '' },
      { name: 'backend', command: process.execPath, extensions: ['py'], path: 'backend' },
      { name: 'ts', command: 'tsserver', extensions: ['ts', 'tsx'], path: '' },
    ] });
    assert.deepEqual(await languages.workspaceSymbols(f.root, 'editor', 'greet', []), { matches: [], omitted: 0, notes: ['Workspace search starts every server it uses, so it needs .paseo/lsp.json or .paseo/lsp.local.json to choose them.'] });
    assert.deepEqual(await workspaceSetup(f.root, {}), { configured: false, servers: [], note: 'Missing .paseo/lsp.json. Create it, or add default servers in Settings > Plugins > LSP.' });
    // Outside Git, the file is written alone, and it turns every other server off.
    assert.deepEqual(await createLocalConfig(f.root, ['python', 'ts']), { note: 'Created .paseo/lsp.local.json.' });
    assert.equal(await local(), '{\n  "servers": {\n    "*": false,\n    "python": true,\n    "ts": true\n  }\n}\n');
    assert.deepEqual((await readConfig(f.root, defaults as never)).map(server => server.name), ['python', 'ts']);
    assert.deepEqual(await workspaceSetup(f.root, defaults as never), { configured: true, servers: [] });
    await assert.rejects(stat(join(f.root, '.gitignore')), { code: 'ENOENT' });
    await assert.rejects(createLocalConfig(f.root, ['python']), /\.paseo\/lsp\.local\.json already exists/);
    // In a repository, a .gitignore without a final newline gets the entry on a line of its own.
    await rm(join(f.root, '.paseo/lsp.local.json'));
    execFileSync('git', ['init', '-q', f.root]);
    await writeFile(join(f.root, '.gitignore'), 'node_modules/');
    assert.deepEqual(await createLocalConfig(f.root, ['python']), { note: 'Created .paseo/lsp.local.json and added it to .gitignore.' });
    assert.equal(await ignore(), 'node_modules/\n.paseo/lsp.local.json\n');
    // A rule that already ignores the file, here for the whole folder, leaves .gitignore alone.
    await rm(join(f.root, '.paseo/lsp.local.json'));
    await writeFile(join(f.root, '.gitignore'), '.paseo/\n');
    assert.deepEqual(await createLocalConfig(f.root, ['python']), { note: 'Created .paseo/lsp.local.json, which Git already ignores.' });
    assert.equal(await ignore(), '.paseo/\n');
    // A workspace with .paseo/lsp.json is set up already, and the file is not created beside it.
    await rm(join(f.root, '.paseo/lsp.local.json'));
    await f.save({ python });
    assert.deepEqual(await workspaceSetup(f.root, defaults as never), { configured: true, servers: [] });
    await assert.rejects(createLocalConfig(f.root, ['python']), /\.paseo\/lsp\.json already exists/);
  } finally { process.env = environment; await languages.dispose(); await f.cleanup(); }
});

test('sessions use default servers and restart when the defaults change', async () => {
  const f = await fixture();
  const trace = join(f.root, 'trace');
  let defaults: Record<string, unknown> = { python: { ...base, path: '.', args: [fileURLToPath(new URL('./recording-server.mjs', import.meta.url)), trace] } };
  const languages = new Languages(async () => defaults as never);
  const lookup = () => languages.lookup(f.root, 'editor', 'main.py', [{ path: 'main.py', text: 'x = 1\n' }], { line: 0, character: 0 }, 'definition');
  const starts = async () => (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line)).filter(e => e.event === 'initialize').length;
  try {
    assert.equal((await lookup()).targets[0].path, 'main.py');
    await lookup();
    assert.equal(await starts(), 1);
    defaults = { python: { ...(defaults.python as object), initializationOptions: { changed: true } } };
    await lookup();
    assert.equal(await starts(), 2);
    // A change in .paseo/lsp.local.json restarts the sessions too, and one that turns the server off stops them.
    await writeFile(join(f.root, '.paseo/lsp.local.json'), JSON.stringify({ servers: { python: { settings: { local: true } } } }));
    await lookup();
    assert.equal(await starts(), 3);
    await writeFile(join(f.root, '.paseo/lsp.local.json'), JSON.stringify({ servers: { '*': false } }));
    await assert.rejects(lookup(), /No LSP covers/);
    await rm(join(f.root, '.paseo/lsp.local.json'));
    defaults = {};
    await assert.rejects(lookup(), /Missing/);
  } finally { await languages.dispose(); await f.cleanup(); }
});
