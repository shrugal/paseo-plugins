import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configJson, fromDrafts, importDrafts, presetDraft, sameValues, toDrafts } from '../client/settings-draft.ts';
import { defaultServers } from '../shared/settings.ts';

test('settings drafts round-trip saved servers and copy as .paseo/lsp.json', () => {
  const values = defaultServers.schema.parse({ servers: {
    python: { command: 'basedpyright-langserver', args: ['--stdio'], languages: { py: 'python' }, settings: { 'basedpyright.analysis.typeCheckingMode': 'strict' } },
    backend: { path: 'backend', command: './.venv/bin/ty', languages: { py: 'python' } },
  } });
  const drafts = toDrafts(values);
  assert.equal(drafts[0].path, '');
  assert.deepEqual(fromDrafts(drafts), { values, errors: {} });
  assert.deepEqual(JSON.parse(configJson(values)), { servers: {
    python: { command: 'basedpyright-langserver', args: ['--stdio'], languages: { py: 'python' }, settings: { 'basedpyright.analysis.typeCheckingMode': 'strict' } },
    backend: { path: 'backend', command: './.venv/bin/ty', languages: { py: 'python' } },
  } });
});

test('settings drafts normalize input and report each invalid field', () => {
  const [python] = toDrafts(defaultServers.schema.parse({ servers: { python: { command: 'pyright', languages: { py: 'python' } } } }));
  const typescript = presetDraft('typescript', [python]);
  assert.equal(presetDraft('basedpyright', [python]).name, 'python-2');
  const normalized = fromDrafts([{ ...python, path: './src/', languages: [{ key: 'a', extension: '.PY', language: ' python ' }, { key: 'b', extension: '', language: '' }], args: [{ key: 'c', value: '' }] }]);
  assert.deepEqual(normalized.values?.servers.python, { path: 'src', command: 'pyright', args: [], languages: { py: 'python' } });
  const { values, errors } = fromDrafts([
    { ...presetDraft('ty', []), key: 'ty' },
    { ...typescript, name: 'python', path: '../outside', languages: [{ key: 'd', extension: 'ts!', language: 'typescript' }] },
    { ...python, command: ' ', initializationOptions: '[1]', settings: '{' },
  ]);
  assert.equal(values, undefined);
  assert.match(errors[`${python.key}.command`], /command/);
  assert.match(errors[`${python.key}.initializationOptions`], /JSON object/);
  assert.match(errors[`${python.key}.settings`], /not valid JSON/);
  assert.match(errors[`${typescript.key}.name`], /already named/);
  assert.match(errors[`${typescript.key}.path`], /inside the workspace/);
  assert.match(errors[`${typescript.key}.languages`], /not a file extension/);
  assert.match(errors['ty.languages'], /already covers/);
});

test('the Lua template is valid and saved servers keep the order of the list', () => {
  const drafts = toDrafts(defaultServers.schema.parse({ servers: { python: { command: 'pyright', languages: { py: 'python' } } } }));
  const { values } = fromDrafts([presetDraft('lua', drafts), ...drafts]);
  assert.deepEqual(Object.keys(values!.servers), ['lua', 'python']);
  assert.deepEqual(values!.servers.lua, { path: '.', command: 'lua-language-server', args: [], languages: { lua: 'lua' } });
});

test('imported JSON merges into the drafts by name', () => {
  const drafts = toDrafts(defaultServers.schema.parse({ servers: {
    python: { command: 'pyright', languages: { py: 'python' } },
    rust: { command: 'rust-analyzer', languages: { rs: 'rust' } },
    go: { command: 'gopls', languages: { go: 'go' } },
  } }));
  const imported = importDrafts(JSON.stringify({ servers: {
    python: { command: 'basedpyright-langserver', args: ['--stdio'], languages: { py: 'python' }, settings: { 'basedpyright.analysis.typeCheckingMode': 'strict' } },
    rust: null, missing: null,
    typescript: { command: 'typescript-language-server', args: ['--stdio'], languages: { ts: 'typescript' } },
  } }), drafts);
  assert.ok(!('error' in imported));
  assert.deepEqual([imported.added, imported.replaced, imported.removed], [1, 1, 1]);
  assert.deepEqual(imported.drafts.map(draft => draft.name), ['typescript', 'python', 'go']);
  assert.equal(imported.drafts[2], drafts[2]);
  assert.deepEqual(fromDrafts(imported.drafts).values?.servers.python, { path: '.', command: 'basedpyright-langserver', args: ['--stdio'], languages: { py: 'python' }, settings: { 'basedpyright.analysis.typeCheckingMode': 'strict' } });
  for (const [text, message] of [['', /Paste/], ['{', /not valid JSON/], ['{"python":{}}', /format of \.paseo\/lsp\.json/], ['{"servers":{}}', /no servers/], ['{"servers":{"python":{"command":"pyright"}}}', /^servers\.python\.languages:/], ['{"servers":{"pyright":{"command":"pyright","languages":{"py":"python"}}}}', /^Not imported: pyright: "python" already covers/]] as const) {
    const result = importDrafts(text, drafts);
    assert.ok('error' in result);
    assert.match(result.error, message);
  }
});

test('saved values compare without regard to key order', () => {
  assert.ok(sameValues({ servers: { a: { args: ['x'], command: 'c' }, b: {} } }, { servers: { b: {}, a: { command: 'c', args: ['x'] } } }));
  assert.ok(!sameValues({ servers: { a: { args: ['x', 'y'] } } }, { servers: { a: { args: ['y', 'x'] } } }));
  assert.ok(!sameValues({ a: 1 }, { a: 1, b: undefined }));
  assert.ok(!sameValues({ a: [] }, { a: {} }));
});
