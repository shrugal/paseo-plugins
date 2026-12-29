import assert from 'node:assert/strict';
import { test } from 'node:test';
import { moduleIds, paneBundlePaths } from '../client/metro.ts';

test('finds Metro module IDs from named exports without assuming their IDs', () => {
  const script = '__d(function(g,r){Object.defineProperty(g,"EditorState",{})},987,[1,2]);\n__d(function(g,r){Object.defineProperty(g,"EditorView",{})},42,[987]);\n__d(function(g,r){},3,[]);\n';
  assert.deepEqual(moduleIds(script, 'EditorState'), [987]);
  assert.deepEqual(moduleIds(script, 'EditorView'), [42]);
  assert.deepEqual(moduleIds(script, 'syntaxTree'), []);
});

test('finds modules that export by assignment, but not ones that only use the name', () => {
  const script = '__d(function(g,r,e){e.getLanguageForFile=function(n){}},7,[]);\n__d(function(g,r,e){r(7).getLanguageForFile("a.ts");r(7).getLanguageForFile==g},8,[7]);\n';
  assert.deepEqual(moduleIds(script, 'getLanguageForFile'), [7]);
});

test('finds the lazily loaded pane bundle in the entry bundle', () => {
  const script = '{"1":"/_expo/static/js/web/pane-0a1b2c.js","2":"/_expo/static/js/web/settings-ff.js"}';
  assert.deepEqual(paneBundlePaths(script), ['/_expo/static/js/web/pane-0a1b2c.js']);
  assert.deepEqual(paneBundlePaths('no bundles'), []);
});
