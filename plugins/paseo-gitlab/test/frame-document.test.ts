import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { needsFrame, readFrameMessage, sanitizeToHtml } from "../client/html/frame-document";

const HOST = "https://gitlab.example.com";
const clean = (html: string) => sanitizeToHtml(html, HOST);

describe("sanitizeToHtml", () => {
  it("keeps formatting and drops every attribute it does not know", () => {
    assert.equal(
      clean('<h2 id="x" onclick="a()">Hi</h2><p dir="auto">a <strong class="b">b</strong><br/>c</p>'),
      "<h2>Hi</h2><p>a <strong>b</strong><br>c</p>",
    );
    assert.equal(clean('<ol start="3"><li>x</li></ol>'), '<ol start="3"><li>x</li></ol>');
    assert.equal(
      clean('<td align="right" style="x">1</td><td align="evil">2</td>'),
      '<td align="right">1</td><td>2</td>',
    );
    assert.equal(
      clean('<input type="checkbox" checked><input type="text">'),
      '<input type="checkbox" disabled checked>',
    );
  });

  it("removes scripts, frames, comments and their content", () => {
    assert.equal(clean("a<script>alert(1)</script>b<!-- <p>c</p> -->d"), "abd");
    assert.equal(clean("a<svg><svg><p>x</p></svg><p>y</p></svg>b"), "ab");
    assert.equal(clean("a<style>never closed <p>b</p>"), "a");
    assert.equal(clean('a<link rel="x">b<meta charset="x">c'), "abc");
  });

  it("never lets unknown or broken markup through as a tag", () => {
    assert.equal(clean("<custom-tag onload=x>a</custom-tag>").includes("<"), false);
    assert.equal(clean('<a href="x'), '&lt;a href="x');
    assert.equal(clean("<scr<script>ipt>alert(1)</script>").includes("<"), false);
    assert.equal(clean("<img src=x onerror=alert(1)//").includes("<"), false);
    assert.equal(clean('<p title=">">&lt;b&gt; & 1 < 2 </p>'), "<p>&lt;b&gt; & 1 &lt; 2 </p>");
  });

  it("allows only web and mail links, resolved against the GitLab", () => {
    assert.equal(clean('<a href="/g/p/-/issues/1">x</a>'), `<a href="${HOST}/g/p/-/issues/1">x</a>`);
    assert.equal(clean('<a href="mailto:a@example.com">x</a>'), '<a href="mailto:a@example.com">x</a>');
    assert.equal(clean('<a href="javascript:alert(1)">x</a>'), "<a>x</a>");
    assert.equal(clean('<a href="java&#x73;cript:alert(1)">x</a>'), "<a>x</a>");
    assert.equal(
      clean('<a href="https://e.example/?a=1&amp;b=&quot;">x</a>'),
      '<a href="https://e.example/?a=1&amp;b=%22">x</a>',
    );
  });

  it("asks for GitLab images and shows other hosts' images as links", () => {
    assert.equal(
      clean('<img data-src="/uploads/a.png" src="data:x" alt="A &quot;b&quot;" width="20" height="1e9">'),
      `<img data-image="${HOST}/uploads/a.png" alt="A &quot;b&quot;" width="20">`,
    );
    for (const src of ["https://tracker.example/p.png", `${HOST}@tracker.example/p.png`]) {
      const html = clean(`<img src="${src}">`);
      assert.match(html, /^<a href="https:.*">\[image: .*\]<\/a>$/);
      assert.equal(html.includes("<img"), false);
    }
  });
});

describe("frames", () => {
  it("are used only for text that has formatting", () => {
    assert.equal(needsFrame('<p data-sourcepos="1:1" dir="auto">Looks good &lt;3<br>thanks</p>'), false);
    assert.equal(needsFrame("<p>See <code>x</code></p>"), true);
    assert.equal(needsFrame('<p><a href="/x">x</a></p>'), true);
  });

  it("only ask to open a link or load an image", () => {
    assert.deepEqual(readFrameMessage({ type: "open", url: "https://a.example", extra: 1 }), {
      type: "open",
      url: "https://a.example",
    });
    for (const message of [null, "open", { type: "run", url: "x" }, { type: "image", url: 1 }]) {
      assert.equal(readFrameMessage(message), null);
    }
  });
});
