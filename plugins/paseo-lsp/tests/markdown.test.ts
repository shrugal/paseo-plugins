import assert from 'node:assert/strict';
import { test } from 'node:test';
import { markdownTree } from '../client/markdown.ts';

test('hover Markdown resolves escapes, entities and breaks and keeps HTML as text', () => {
  // basedpyright's docstring hover, as sent.
  assert.deepEqual(markdownTree('---\nDocs with \\_\\_dunder\\_\\_ and \\*star\\*.\n\nArgs:  \n&nbsp;&nbsp;&nbsp;&nbsp;my\\_arg: some value'), [
    { tag: 'hr' },
    { tag: 'p', children: ['Docs with __dunder__ and *star*.'] },
    { tag: 'p', children: ['Args:', { tag: 'br' }, '    my_arg: some value'] },
  ]);
  assert.deepEqual(markdownTree('**Bold** *em* `a_b` <script>alert(1)</script>'), [
    { tag: 'p', children: [{ tag: 'strong', children: ['Bold'] }, ' ', { tag: 'em', children: ['em'] }, ' ', { tag: 'code', children: ['a_b'] }, ' ', '<script>', 'alert(1)', '</script>'] },
  ]);
  assert.deepEqual(markdownTree('# Examples\n\n- one\n- two\n\n3. three\n\n```rust\nlet x = 1;\n```\n\n[docs](https://example.com) [local](file:///x) ![alt](a.png)'), [
    { tag: 'h1', children: ['Examples'] },
    { tag: 'ul', children: [{ tag: 'li', children: ['one'] }, { tag: 'li', children: ['two'] }] },
    { tag: 'ol', start: 3, children: [{ tag: 'li', children: ['three'] }] },
    { tag: 'pre', language: 'rust', children: ['let x = 1;'] },
    { tag: 'p', children: [{ tag: 'a', title: 'https://example.com', children: ['docs'] }, ' ', { tag: 'a', children: ['local'] }, ' ', 'alt'] },
  ]);
});
