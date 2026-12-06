/**
 * Splits a prompt into Markdown and the annotation blocks that tools put into it:
 * `<chat-selection>` from the annotations plugin and `<browser-element>` from Paseo's browser.
 * Pure functions, no React Native, so tests run them directly.
 */

export type AnnotationKind = "chat-selection" | "browser-element";

export interface MarkdownSegment {
  type: "markdown";
  text: string;
}

export interface AnnotationSegment {
  type: "annotation";
  kind: AnnotationKind;
  /** A short heading, such as "From the reply". */
  label: string;
  /** The quoted passage or the element's text. */
  quote: string;
  /** Set when the quote is code: its language, or "true" when unknown. */
  code?: string;
  /** A secondary line, such as an element's CSS selector. */
  detail?: string;
  /** The user's comment on the quote, as Markdown. */
  feedback: string;
}

export type PromptSegment = MarkdownSegment | AnnotationSegment;

const BLOCK = /<(chat-selection|browser-element)((?:\s+[a-z-]+="[^"]*")*)\s*>([\s\S]*?)<\/\1>/g;
const ATTRIBUTE = /([a-z-]+)="([^"]*)"/g;
const FIELD = /^([a-z][a-z-]*):(?: (.*))?$/;

export function parsePrompt(text: string): PromptSegment[] {
  const segments: PromptSegment[] = [];
  let last = 0;
  for (const match of text.matchAll(BLOCK)) {
    const start = match.index ?? 0;
    pushMarkdown(segments, text.slice(last, start));
    segments.push(toAnnotation(match[1] as AnnotationKind, parseAttributes(match[2] ?? ""), match[3] ?? ""));
    last = start + match[0].length;
  }
  pushMarkdown(segments, text.slice(last));
  return segments;
}

function pushMarkdown(segments: PromptSegment[], text: string): void {
  const trimmed = text.trim();
  if (trimmed) segments.push({ type: "markdown", text: trimmed });
}

function parseAttributes(source: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const match of source.matchAll(ATTRIBUTE)) attributes[match[1]] = match[2];
  return attributes;
}

/**
 * Reads the `key: value` lines of a block body. Each line is indented by two spaces and a value
 * continues on following lines. `feedback` comes last and keeps everything after it, so a comment
 * line that looks like a field stays part of the comment.
 */
export function parseFields(body: string): Record<string, string> {
  const fields: Record<string, string> = {};
  let current: string | undefined;
  for (const raw of body.replace(/^\n+|\n+$/g, "").split("\n")) {
    const line = raw.startsWith("  ") ? raw.slice(2) : raw;
    const match = current === "feedback" ? null : FIELD.exec(line);
    if (match) {
      current = match[1];
      fields[current] = match[2] ?? "";
    } else if (current) {
      fields[current] += `\n${line}`;
    }
  }
  return fields;
}

function toAnnotation(
  kind: AnnotationKind,
  attributes: Record<string, string>,
  body: string,
): AnnotationSegment {
  const fields = parseFields(body);
  const segment: AnnotationSegment = {
    type: "annotation",
    kind,
    label: labelFor(kind, attributes),
    quote: decodeQuote(fields.text ?? ""),
    feedback: (fields.feedback ?? "").trim(),
  };
  if (fields.code) segment.code = fields.code.trim();
  if (kind === "browser-element" && fields.selector) segment.detail = fields.selector.trim();
  return segment;
}

function labelFor(kind: AnnotationKind, attributes: Record<string, string>): string {
  if (kind === "browser-element") {
    const host = hostOf(attributes.url);
    return host ? `Element on ${host}` : "Page element";
  }
  if (attributes.from === "assistant") return "From the reply";
  if (attributes.from === "user") return "From your prompt";
  return "Selected text";
}

function hostOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const match = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i.exec(url);
  return match?.[1];
}

/** The quote is written as a JSON string; anything else is shown as written. */
export function decodeQuote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const decoded: unknown = JSON.parse(trimmed);
      if (typeof decoded === "string") return decoded;
    } catch {
      // Not valid JSON: show it as written.
    }
  }
  return trimmed;
}

/** Whether a quote is long enough to fold behind "Show all". */
export function isLongQuote(quote: string): boolean {
  return quote.length > 280 || quote.split("\n").length > 4;
}
