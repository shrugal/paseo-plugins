import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl } from "@getpaseo/plugin/client";
import { HtmlFrame, type HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import React, { useEffect, useMemo, useRef } from "react";
import { Platform, Text } from "react-native";
import { imageRpc } from "../../shared/contract";
import { useRpc } from "../account";
import { frameDocument, needsFrame, readFrameMessage } from "./frame-document";
import { MARKDOWN_CSS } from "./markdown-css";
import { htmlToText, safeUrl, sanitizeHtml } from "./sanitize";

const STYLE_ID = "paseo-gitlab-markdown";

function ensureStyles(): void {
  if (document.getElementById(STYLE_ID)) {
    return;
  }
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = MARKDOWN_CSS;
  document.head.appendChild(style);
}

const FRAME_HEIGHT = { min: 20, max: 6000 };

const imageCache = new Map<string, Promise<string | null>>();

function replaceWithLink(image: HTMLImageElement, url: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.setAttribute("data-external", "true");
  link.className = "pgl-image-link";
  link.textContent = `🖼 ${image.alt || "image"} — open in GitLab`;
  image.replaceWith(link);
}

interface HtmlBodyProps {
  html: string;
  host: string;
  theme: PluginTheme;
}

type FetchImage = (input: { src: string }) => Promise<{ dataUrl: string | null }>;

function cachedImage(url: string, fetchImage: FetchImage): Promise<string | null> {
  let pending = imageCache.get(url);
  if (!pending) {
    pending = fetchImage({ src: url })
      .then((result) => result.dataUrl)
      .catch((err: unknown) => {
        console.error(`[paseo-gitlab] Could not load the image ${url}:`, err);
        imageCache.delete(url);
        return null;
      });
    imageCache.set(url, pending);
  }
  return pending;
}

function NativeHtmlBody({ html, host, theme }: HtmlBodyProps) {
  const frame = useRef<HtmlFrameHandle>(null);
  const fetchImage = useRpc(imageRpc);
  const document = useMemo(
    () => (needsFrame(html) ? frameDocument(html, host, theme) : null),
    [html, host, theme],
  );
  if (document === null) {
    return (
      <Text style={{ color: theme.colors.foreground, fontSize: 13, lineHeight: 19 }}>{htmlToText(html)}</Text>
    );
  }
  const onMessage = (value: unknown) => {
    const message = readFrameMessage(value);
    if (message?.type === "open") {
      const url = /^mailto:/i.test(message.url) ? message.url : safeUrl(message.url, host);
      if (url) {
        void openExternalUrl(url);
      }
    } else if (message?.type === "image") {
      void cachedImage(message.url, fetchImage).then((dataUrl) =>
        frame.current?.postMessage({ type: "image", url: message.url, dataUrl }),
      );
    }
  };
  return <HtmlFrame ref={frame} html={document} autoHeight={FRAME_HEIGHT} onMessage={onMessage} />;
}

export function HtmlBody(props: HtmlBodyProps) {
  return Platform.OS === "web" ? <WebHtmlBody {...props} /> : <NativeHtmlBody {...props} />;
}

function WebHtmlBody({ html, host, theme }: HtmlBodyProps) {
  const container = useRef<HTMLDivElement | null>(null);
  const fetchImage = useRpc(imageRpc);
  const fetchImageRef = useRef(fetchImage);
  fetchImageRef.current = fetchImage;

  useEffect(() => {
    const element = container.current;
    if (!element) {
      return;
    }
    ensureStyles();
    let cancelled = false;
    const loadImage = (url: string, image: HTMLImageElement) => {
      void cachedImage(url, fetchImageRef.current).then((dataUrl) => {
        if (cancelled) {
          return;
        }
        if (dataUrl) {
          image.src = dataUrl;
        } else {
          replaceWithLink(image, url);
        }
      });
    };
    element.replaceChildren(sanitizeHtml(html, { host, loadImage }));
    return () => {
      cancelled = true;
    };
  }, [html, host]);

  const onClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const link = (event.target as HTMLElement).closest("a[data-external]");
    if (!link) {
      return;
    }
    event.preventDefault();
    const href = link.getAttribute("href");
    if (href) {
      void openExternalUrl(href);
    }
  };

  const variables = {
    "--pgl-fg": theme.colors.foreground,
    "--pgl-muted": theme.colors.foregroundMuted,
    "--pgl-border": theme.colors.border,
    "--pgl-code": theme.colors.surface2,
    "--pgl-link": theme.colors.accent,
  } as React.CSSProperties;

  return React.createElement("div", { ref: container, className: "pgl-md", style: variables, onClick });
}
