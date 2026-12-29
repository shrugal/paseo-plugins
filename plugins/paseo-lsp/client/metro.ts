// shortcut: Metro's private module wrapper can change; use a host completion API when available.
export function moduleIds(script: string, name: string) {
  const ids: number[] = [];
  for (const match of script.matchAll(/__d\(function\(/g)) {
    const start = match.index, end = script.indexOf('__d(function(', start + 1);
    const chunk = script.slice(start, end < 0 ? undefined : end);
    // Libraries export through defineProperty with a quoted name, Paseo's own modules often by assignment.
    if (!chunk.includes(`"${name}"`) && !new RegExp(`\\.${name}=(?!=)`).test(chunk)) continue;
    const id = chunk.match(/\}\s*,\s*(\d+)\s*,\s*\[[\d,]*\]\s*\);\s*$/)?.[1];
    if (id) ids.push(Number(id));
  }
  return ids;
}

// Since Paseo 0.23 the editor is in a bundle that loads with the first file pane. Metro removes its script tag once it
// has loaded, but the entry bundle still names its path.
export function paneBundlePaths(script: string) {
  return Array.from(script.matchAll(/"(\/_expo\/static\/js\/web\/pane-[\w-]+\.js)"/g), match => match[1]);
}

// shortcut: reads Paseo's own bundle to find host modules by an exported name; each check picks the right copy.
export async function hostModules<Key extends string>(wanted: Record<Key, { name: string; check(candidate: unknown): boolean }>): Promise<Partial<Record<Key, unknown>>> {
  const requireHost = (globalThis as typeof globalThis & { __r?: (id: number) => unknown }).__r;
  if (!requireHost) throw new Error('Paseo\'s module loader is unavailable.');
  const found: Partial<Record<Key, unknown>> = {};
  const keys = Object.keys(wanted) as Key[];
  const scripts = new Set(Array.from(document.querySelectorAll<HTMLScriptElement>('script[src]'), script => new URL(script.src, document.baseURI).href));
  for (const src of scripts) {
    const url = new URL(src);
    if (url.origin !== location.origin) continue;
    const text = await fetch(url.href).then(response => { if (!response.ok) throw new Error('Cannot read Paseo application bundle.'); return response.text(); });
    for (const path of paneBundlePaths(text)) scripts.add(new URL(path, url).href);
    for (const key of keys) {
      if (key in found) continue;
      for (const id of moduleIds(text, wanted[key].name)) {
        const candidate = requireHost(id);
        if (wanted[key].check(candidate)) { found[key] = candidate; break; }
      }
    }
    if (keys.every(key => key in found)) break;
  }
  return found;
}
