import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readConfig, selectServer } from '../server/config.ts';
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

test('default servers combine with .paseo/lsp.json by name, scope and extension', async () => {
  const f = await fixture();
  const names = async (defaults: Record<string, unknown>) => (await readConfig(f.root, defaults as never)).map(server => `${server.name}:${server.command}`).sort();
  const python = { ...base, path: '.', args: [] };
  try {
    // Without a workspace file, the defaults apply; without either, the error names both places.
    assert.deepEqual(await names({ python }), [`python:${process.execPath}`]);
    await assert.rejects(readConfig(f.root, {}), /Missing \.paseo\/lsp\.json.*Settings/);
    // A workspace entry replaces the default of the same name, and null turns it off.
    await f.save({ python: { ...base, command: 'workspace-python' } });
    assert.deepEqual(await names({ python }), ['python:workspace-python']);
    await f.save({ python: null, ts: { ...base, languages: { ts: 'typescript' } } });
    assert.deepEqual(await names({ python }), [`ts:${process.execPath}`]);
    // A workspace server for the same extensions at the same scope wins over a differently named default.
    await f.save({ ty: { ...base, command: 'ty' } });
    assert.deepEqual(await names({ python }), ['ty:ty']);
    // A deeper default still applies under a workspace root server; a default whose path is missing here is skipped.
    assert.deepEqual(await names({ backend: { ...python, path: 'backend' }, missing: { ...python, path: 'frontend' }, file: { ...python, path: 'main.py' } }), [`backend:${process.execPath}`, 'ty:ty']);
    // Broken defaults still fail loudly.
    await assert.rejects(readConfig(f.root, { outside: { ...python, path: '../' } }), /Invalid default server: .*inside/);
    await assert.rejects(readConfig(f.root, { a: { ...python, languages: { rs: 'rust' } }, b: { ...python, languages: { rs: 'rust' } } }), /Invalid default servers: .*overlap/);
    await f.save({ python: { ...base, typo: true } });
    await assert.rejects(readConfig(f.root, { python }), /Invalid \.paseo\/lsp\.json/);
  } finally { await f.cleanup(); }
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
    defaults = {};
    await assert.rejects(lookup(), /Missing/);
  } finally { await languages.dispose(); await f.cleanup(); }
});
