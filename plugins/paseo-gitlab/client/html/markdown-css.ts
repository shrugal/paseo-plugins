export const MARKDOWN_CSS = `
.pgl-md { color: var(--pgl-fg); font-size: 13px; line-height: 1.5; overflow-wrap: anywhere; }
.pgl-md > :first-child { margin-top: 0; }
.pgl-md > :last-child { margin-bottom: 0; }
.pgl-md p, .pgl-md ul, .pgl-md ol, .pgl-md pre, .pgl-md blockquote, .pgl-md table, .pgl-md details { margin: 0 0 8px; }
.pgl-md h1, .pgl-md h2, .pgl-md h3, .pgl-md h4, .pgl-md h5, .pgl-md h6 { margin: 12px 0 6px; font-weight: 600; line-height: 1.3; }
.pgl-md h1 { font-size: 17px; } .pgl-md h2 { font-size: 15px; } .pgl-md h3 { font-size: 14px; } .pgl-md h4, .pgl-md h5, .pgl-md h6 { font-size: 13px; }
.pgl-md ul, .pgl-md ol { padding-left: 20px; }
.pgl-md li { margin: 2px 0; }
.pgl-md li > input[type="checkbox"] { margin: 0 6px 0 -18px; vertical-align: middle; }
.pgl-md a { color: var(--pgl-link); text-decoration: none; cursor: pointer; }
.pgl-md a:hover { text-decoration: underline; }
.pgl-md code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; background: var(--pgl-code); border-radius: 4px; padding: 1px 4px; }
.pgl-md pre { background: var(--pgl-code); border-radius: 6px; padding: 8px 10px; overflow-x: auto; }
.pgl-md pre code { background: none; padding: 0; white-space: pre; }
.pgl-md blockquote { border-left: 3px solid var(--pgl-border); padding-left: 10px; color: var(--pgl-muted); }
.pgl-md table { border-collapse: collapse; display: block; overflow-x: auto; }
.pgl-md th, .pgl-md td { border: 1px solid var(--pgl-border); padding: 4px 8px; }
.pgl-md th { font-weight: 600; }
.pgl-md hr { border: 0; border-top: 1px solid var(--pgl-border); margin: 12px 0; }
.pgl-md img { max-width: 100%; height: auto; border-radius: 4px; }
.pgl-md summary { cursor: pointer; }
.pgl-md .pgl-image-link { display: inline-block; padding: 2px 8px; border: 1px dashed var(--pgl-border); border-radius: 4px; }
`;
