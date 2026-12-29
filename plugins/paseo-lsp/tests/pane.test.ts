import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativePane } from '../client/pane.ts';

const workspace = { serverId: 'host', workspaceId: 'workspace' };
const commands = { openFileInWorkspace() {}, openTab() {} };
const target = { kind: 'file', path: 'src/main.ts' };
function element(props: unknown) { return { __reactFiber$test: { return: { memoizedProps: props } } } as unknown as HTMLElement; }

test('the pane is found in the context shape of each supported Paseo version', () => {
  const pane = { ...workspace, ...commands, target };
  assert.deepEqual(nativePane(element({ value: { ...workspace, ...commands, target } })), pane, '0.20 and 0.21');
  assert.deepEqual(nativePane(element({ value: { workspace, ...commands, target } })), pane, '0.22');
  assert.deepEqual(nativePane(element({ value: { workspace, commands }, target })), pane, '0.23');
  assert.deepEqual(nativePane(element({ value: { workspace, commands }, target: { kind: 'working_diff' } }))?.target, { kind: 'working_diff' });
});

test('incomplete or unrelated providers do not bind an editor', () => {
  assert.equal(nativePane(element({ value: { workspace, commands } })), undefined);
  assert.equal(nativePane(element({ value: { workspace, commands: {} }, target })), undefined);
  assert.equal(nativePane(element({ value: { workspace, commands }, target: { kind: 'file', path: 42 } })), undefined);
  assert.equal(nativePane({} as HTMLElement), undefined);
});
