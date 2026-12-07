import { fromMarkdown } from 'mdast-util-from-markdown';
import type { Nodes } from 'mdast';

// A string is a text node. Elements come only from this fixed mapping, so server HTML is shown as text and never runs.
export type MarkdownNode = string | { tag: 'p' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' | 'hr' | 'br' | 'em' | 'strong' | 's' | 'code' | 'pre' | 'blockquote' | 'ul' | 'ol' | 'li' | 'a'; children?: MarkdownNode[]; language?: string; title?: string; start?: number };

function convert(node: Nodes): MarkdownNode[] {
  const all = (children: Nodes[]) => children.flatMap(convert);
  switch (node.type) {
    case 'root': return all(node.children);
    case 'text': case 'html': return [node.value];
    case 'inlineCode': return [{ tag: 'code', children: [node.value] }];
    case 'code': return [{ tag: 'pre', language: node.lang ?? 'text', children: [node.value] }];
    case 'break': return [{ tag: 'br' }];
    case 'thematicBreak': return [{ tag: 'hr' }];
    case 'paragraph': return [{ tag: 'p', children: all(node.children) }];
    case 'heading': return [{ tag: `h${node.depth}`, children: all(node.children) }];
    case 'emphasis': return [{ tag: 'em', children: all(node.children) }];
    case 'strong': return [{ tag: 'strong', children: all(node.children) }];
    case 'delete': return [{ tag: 's', children: all(node.children) }];
    case 'blockquote': return [{ tag: 'blockquote', children: all(node.children) }];
    case 'list': return [{ tag: node.ordered ? 'ol' : 'ul', ...(node.ordered && typeof node.start === 'number' && node.start !== 1 ? { start: node.start } : {}), children: all(node.children) }];
    // Tight list items render their paragraphs inline, as CommonMark specifies.
    case 'listItem': return [{ tag: 'li', children: node.spread ? all(node.children) : node.children.flatMap(child => child.type === 'paragraph' ? all(child.children) : convert(child)) }];
    case 'link': return [{ tag: 'a', ...(/^https?:\/\//i.test(node.url) ? { title: node.url } : {}), children: all(node.children) }];
    case 'image': case 'imageReference': return node.alt ? [node.alt] : [];
    default: return 'children' in node ? all(node.children as Nodes[]) : [];
  }
}

export function markdownTree(text: string): MarkdownNode[] {
  return convert(fromMarkdown(text));
}

export function appendMarkdown(parent: HTMLElement, text: string, code: (element: HTMLElement, text: string, language: string) => void) {
  const append = (target: HTMLElement, nodes: MarkdownNode[]) => {
    for (const node of nodes) {
      if (typeof node === 'string') { target.append(node); continue; }
      const element = document.createElement(node.tag);
      if (node.title) element.title = node.title;
      if (node.start !== undefined) element.setAttribute('start', String(node.start));
      if (node.language !== undefined) {
        const inner = document.createElement('code');
        code(inner, node.children?.map(child => typeof child === 'string' ? child : '').join('') ?? '', node.language);
        element.append(inner);
      } else append(element, node.children ?? []);
      target.append(element);
    }
  };
  append(parent, markdownTree(text));
}
