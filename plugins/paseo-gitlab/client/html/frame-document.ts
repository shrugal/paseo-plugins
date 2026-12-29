import type { PluginTheme } from "@getpaseo/plugin";
import { MARKDOWN_CSS } from "./markdown-css";
import { DROPPED, KEPT, positiveInt, safeUrl } from "./sanitize";

const COMMENT = /<!--[\s\S]*?(?:-->|$)/g;
const TAG = /<(\/?)([a-z][a-z0-9]*)((?:"[^"]*"|'[^']*'|[^'"<>])*)>/gi;
const ATTRIBUTE = /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const VOID = new Set(["br", "hr", "img", "input"]);
const EMPTY_DROPPED = new Set(["link", "meta", "source", "embed"]);
const PLAIN_TAGS = /^(?:p|br|div|span)$/i;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

const FRAME_SCRIPT = `
const post = (message) => window.parent.postMessage(message, "*");
const images = Array.from(document.querySelectorAll("img[data-image]"));
document.addEventListener("click", (event) => {
  const link = event.target.closest && event.target.closest("a[href]");
  if (!link) return;
  event.preventDefault();
  post({ type: "open", url: link.getAttribute("href") });
});
window.addEventListener("message", (event) => {
  const message = event.data;
  if (!message || message.type !== "image") return;
  for (const image of images.filter((item) => item.dataset.image === message.url)) {
    if (message.dataUrl) {
      image.src = message.dataUrl;
      continue;
    }
    const link = document.createElement("a");
    link.href = message.url;
    link.className = "pgl-image-link";
    link.textContent = "🖼 " + (image.alt || "image") + " — open in GitLab";
    image.replaceWith(link);
  }
});
for (const url of new Set(images.map((image) => image.dataset.image))) post({ type: "image", url });
`;

export type FrameMessage = { type: "open" | "image"; url: string };

export function readFrameMessage(message: unknown): FrameMessage | null {
  const { type, url } = (message ?? {}) as { type?: unknown; url?: unknown };
  return (type === "open" || type === "image") && typeof url === "string" ? { type, url } : null;
}

export function needsFrame(html: string): boolean {
  return [...html.matchAll(TAG)].some(([, , tag]) => !PLAIN_TAGS.test(tag!));
}

function decoded(value: string): string {
  return value.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (whole, hex, decimal, name) => {
    if (name) {
      return ENTITIES[String(name).toLowerCase()] ?? whole;
    }
    const code = hex ? parseInt(hex, 16) : Number(decimal);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

function escaped(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function attributesOf(source: string): Map<string, string> {
  const attributes = new Map<string, string>();
  for (const [, name, double, single, bare] of source.matchAll(ATTRIBUTE)) {
    const key = name!.toLowerCase();
    if (!attributes.has(key)) {
      attributes.set(key, decoded(double ?? single ?? bare ?? ""));
    }
  }
  return attributes;
}

function linkTarget(raw: string | undefined, host: string): string | null {
  const url = raw?.trim();
  if (!url) {
    return null;
  }
  return /^mailto:/i.test(url) ? url : safeUrl(url, host);
}

function originOf(url: string): string | null {
  return /^https:\/\/[^/?#\\]+/i.exec(url)?.[0].toLowerCase() ?? null;
}

function imageHtml(attributes: Map<string, string>, host: string): string {
  const url = linkTarget(attributes.get("data-src") ?? attributes.get("src"), host);
  if (!url || /^mailto:/i.test(url)) {
    return "";
  }
  const alt = attributes.get("alt")?.trim();
  if (originOf(url) !== originOf(host)) {
    const label = alt || url.replace(/^\w+:\/\//, "").replace(/[/?#].*$/, "");
    return `<a href="${escaped(url)}">[image: ${escaped(label)}]</a>`;
  }
  const size = (["width", "height"] as const)
    .map((name) => [name, positiveInt(attributes.get(name) ?? null)] as const)
    .map(([name, value]) => (value ? ` ${name}="${value}"` : ""))
    .join("");
  return `<img data-image="${escaped(url)}" alt="${escaped(alt ?? "")}"${size}>`;
}

function openingTag(tag: string, source: string, host: string): string {
  const attributes = attributesOf(source);
  if (tag === "img") {
    return imageHtml(attributes, host);
  }
  if (tag === "input") {
    return attributes.get("type") === "checkbox"
      ? `<input type="checkbox" disabled${attributes.has("checked") ? " checked" : ""}>`
      : "";
  }
  if (tag === "a") {
    const href = linkTarget(attributes.get("href"), host);
    return href ? `<a href="${escaped(href)}">` : "<a>";
  }
  if (tag === "ol") {
    const start = positiveInt(attributes.get("start") ?? null);
    return start ? `<ol start="${start}">` : "<ol>";
  }
  if (tag === "td" || tag === "th") {
    const align = attributes.get("align") ?? "";
    return /^(?:left|right|center)$/.test(align) ? `<${tag} align="${align}">` : `<${tag}>`;
  }
  return tag === "details" && attributes.has("open") ? "<details open>" : `<${tag}>`;
}

export function sanitizeToHtml(html: string, host: string): string {
  const source = html.replace(COMMENT, "");
  const text = (from: number, to: number) =>
    source.slice(from, to).replace(/</g, "&lt;").replace(/>/g, "&gt;");
  let output = "";
  let at = 0;
  let dropped: { tag: string; depth: number } | null = null;
  for (const match of source.matchAll(TAG)) {
    const [whole, slash, name, attributes] = match as unknown as [string, string, string, string];
    const tag = name.toLowerCase();
    if (!dropped) {
      output += text(at, match.index);
    }
    at = match.index + whole.length;
    if (dropped) {
      if (tag === dropped.tag) {
        dropped.depth += slash ? -1 : 1;
      }
      if (dropped.depth === 0) {
        dropped = null;
      }
    } else if (DROPPED.has(tag)) {
      dropped = slash || EMPTY_DROPPED.has(tag) ? null : { tag, depth: 1 };
    } else if (KEPT.has(tag)) {
      output += slash ? (VOID.has(tag) ? "" : `</${tag}>`) : openingTag(tag, attributes, host);
    }
  }
  return dropped ? output : output + text(at, source.length);
}

export function frameDocument(html: string, host: string, theme: PluginTheme): string {
  const { foreground, foregroundMuted, border, surface2, accent } = theme.colors;
  return `<style>
:root { --pgl-fg: ${foreground}; --pgl-muted: ${foregroundMuted}; --pgl-border: ${border}; --pgl-code: ${surface2}; --pgl-link: ${accent}; }
body { margin: 0; font-family: system-ui, sans-serif; }
${MARKDOWN_CSS}</style>
<div class="pgl-md">${sanitizeToHtml(html, host)}</div>
<script>${FRAME_SCRIPT}</script>`;
}
