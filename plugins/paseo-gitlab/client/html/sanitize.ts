export const DROPPED = new Set([
  "script",
  "style",
  "iframe",
  "frame",
  "object",
  "embed",
  "form",
  "textarea",
  "select",
  "button",
  "svg",
  "math",
  "link",
  "meta",
  "noscript",
  "template",
  "video",
  "audio",
  "source",
  "canvas",
]);

export const KEPT = new Set([
  "p",
  "br",
  "hr",
  "a",
  "strong",
  "b",
  "em",
  "i",
  "del",
  "s",
  "code",
  "pre",
  "blockquote",
  "ul",
  "ol",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "img",
  "span",
  "div",
  "details",
  "summary",
  "input",
  "sup",
  "sub",
  "kbd",
  "mark",
  "dl",
  "dt",
  "dd",
]);

const LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

export interface SanitizeOptions {
  host: string;
  loadImage(url: string, image: HTMLImageElement): void;
}

export function safeUrl(raw: string | null, host: string): string | null {
  if (!raw) {
    return null;
  }
  try {
    const url = new URL(raw, host);
    return LINK_PROTOCOLS.has(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

export function positiveInt(raw: string | null): string | null {
  return raw && /^\d{1,5}$/.test(raw) ? raw : null;
}

/**
 * Images on other hosts are shown as a link instead of being loaded: loading them would let anyone
 * who can comment learn the viewer's IP address and when they read the note.
 */
function externalImageLink(url: string, alt: string | null): HTMLAnchorElement {
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.setAttribute("data-external", "true");
  link.setAttribute("title", url);
  link.textContent = `[image: ${alt?.trim() || new URL(url).hostname}]`;
  return link;
}

function cleanImage(source: Element, options: SanitizeOptions): Element | null {
  const url = safeUrl(source.getAttribute("data-src") ?? source.getAttribute("src"), options.host);
  if (!url || url.startsWith("mailto:")) {
    return null;
  }
  const alt = source.getAttribute("alt");
  if (new URL(url).origin !== options.host) {
    return externalImageLink(url, alt);
  }
  const image = document.createElement("img");
  if (alt) {
    image.alt = alt;
  }
  for (const dimension of ["width", "height"] as const) {
    const value = positiveInt(source.getAttribute(dimension));
    if (value) {
      image.setAttribute(dimension, value);
    }
  }
  image.referrerPolicy = "no-referrer";
  image.loading = "lazy";
  options.loadImage(url, image);
  return image;
}

function cleanElement(source: Element, tag: string, options: SanitizeOptions): Element | null {
  if (tag === "img") {
    return cleanImage(source, options);
  }
  if (tag === "input") {
    if (source.getAttribute("type") !== "checkbox") {
      return null;
    }
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.disabled = true;
    checkbox.checked = source.hasAttribute("checked");
    return checkbox;
  }
  const clean = document.createElement(tag);
  if (tag === "a") {
    const href = safeUrl(source.getAttribute("href"), options.host);
    if (href) {
      clean.setAttribute("href", href);
      clean.setAttribute("data-external", "true");
    }
    const title = source.getAttribute("title");
    if (title) {
      clean.setAttribute("title", title);
    }
  } else if (tag === "ol") {
    const start = positiveInt(source.getAttribute("start"));
    if (start) {
      clean.setAttribute("start", start);
    }
  } else if (tag === "td" || tag === "th") {
    const align = source.getAttribute("align");
    if (align === "left" || align === "right" || align === "center") {
      clean.setAttribute("align", align);
    }
  } else if (tag === "details" && source.hasAttribute("open")) {
    clean.setAttribute("open", "");
  }
  return clean;
}

function appendClean(node: Node, parent: Node, options: SanitizeOptions): void {
  if (node.nodeType === Node.TEXT_NODE) {
    parent.appendChild(document.createTextNode(node.textContent ?? ""));
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return;
  }
  const element = node as Element;
  const tag = element.tagName.toLowerCase();
  if (DROPPED.has(tag)) {
    return;
  }
  if (!KEPT.has(tag)) {
    for (const child of Array.from(element.childNodes)) {
      appendClean(child, parent, options);
    }
    return;
  }
  const clean = cleanElement(element, tag, options);
  if (!clean) {
    return;
  }
  for (const child of Array.from(element.childNodes)) {
    appendClean(child, clean, options);
  }
  parent.appendChild(clean);
}

export function sanitizeHtml(html: string, options: SanitizeOptions): DocumentFragment {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const fragment = document.createDocumentFragment();
  for (const child of Array.from(parsed.body.childNodes)) {
    appendClean(child, fragment, options);
  }
  return fragment;
}

export function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|li|h[1-6]|tr|div|pre|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&#x000A;/gi, "\n")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
