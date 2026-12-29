import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Languages } from '../server/languages.ts';

async function workspace(command: string, args: string[]) {
  const root = await mkdtemp(join(tmpdir(), 'paseo-process-'));
  await mkdir(join(root, '.paseo'));
  await writeFile(join(root, '.paseo/lsp.json'), JSON.stringify({ servers: { test: { command, args, languages: { py: 'python' } } } }));
  await writeFile(join(root, 'main.py'), 'a = 1\n');
  return root;
}
const running = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// npm installs a server as a script of the same name: a shell script, or a .cmd file on Windows.
test('a server installed as a script on PATH starts, and stops with its child process', { timeout: 30_000 }, async () => {
  const bin = await mkdtemp(join(tmpdir(), 'paseo process bin ')), path = process.env.PATH;
  const root = await workspace('recording-language-server', []);
  const server = fileURLToPath(new URL('./recording-server.mjs', import.meta.url)), trace = join(root, 'trace');
  const languages = new Languages();
  try {
    if (process.platform === 'win32') await writeFile(join(bin, 'recording-language-server.cmd'), `@"${process.execPath}" "${server}" "${trace}"\r\n`);
    else await writeFile(join(bin, 'recording-language-server'), `#!/bin/sh\n"${process.execPath}" "${server}" "${trace}"\n`, { mode: 0o755 });
    process.env.PATH = bin + delimiter + path;
    const buffers = [{ path: 'main.py', text: 'a = 1\n' }];
    assert.equal((await languages.lookup(root, 'process', 'main.py', buffers, { line: 0, character: 0 }, 'definition')).targets[0].path, 'main.py');
    const { pid } = JSON.parse((await readFile(trace, 'utf8')).split('\n')[0]);
    assert.ok(running(pid));
    await languages.dispose();
    for (const end = Date.now() + 5000; running(pid) && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(!running(pid), 'the server outlived its session');
  } finally { process.env.PATH = path; await languages.dispose(); for (const folder of [root, bin]) await rm(folder, { recursive: true, force: true, maxRetries: 5 }); }
});

test('a server at a path relative to the workspace starts', { timeout: 30_000 }, async () => {
  const root = await workspace('./tools/recording-language-server', []), languages = new Languages();
  const server = fileURLToPath(new URL('./recording-server.mjs', import.meta.url)), trace = join(root, 'trace');
  try {
    await mkdir(join(root, 'tools'));
    if (process.platform === 'win32') await writeFile(join(root, 'tools/recording-language-server.cmd'), `@"${process.execPath}" "${server}" "${trace}"\r\n`);
    else await writeFile(join(root, 'tools/recording-language-server'), `#!/bin/sh\n"${process.execPath}" "${server}" "${trace}"\n`, { mode: 0o755 });
    assert.equal((await languages.lookup(root, 'process', 'main.py', [{ path: 'main.py', text: 'a = 1\n' }], { line: 0, character: 0 }, 'definition')).targets[0].path, 'main.py');
  } finally { await languages.dispose(); await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
});

test('a missing server is reported with its command', { timeout: 30_000 }, async () => {
  const root = await workspace('no-such-language-server', []), languages = new Languages();
  try {
    await assert.rejects(languages.lookup(root, 'process', 'main.py', [{ path: 'main.py', text: 'a = 1\n' }], { line: 0, character: 0 }, 'definition'), /Cannot start no-such-language-server/);
  } finally { await languages.dispose(); await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
});
