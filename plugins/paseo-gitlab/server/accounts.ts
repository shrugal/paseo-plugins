import type { AccountList } from "../shared/contract";
import { listGlabHosts } from "./glab.js";
import { readAccounts } from "./state";

const GLAB_CACHE_MS = 60_000;

type GlabLister = () => Promise<{ hosts: string[]; error: string | null }>;

let glabCache: { at: number; logins: ReturnType<GlabLister> } | null = null;

export function glabLogins(lister: GlabLister = listGlabHosts, now = Date.now()): ReturnType<GlabLister> {
  if (!glabCache || now - glabCache.at > GLAB_CACHE_MS) {
    glabCache = { at: now, logins: lister() };
  }
  return glabCache.logins;
}

export function forgetGlabLogins(): void {
  glabCache = null;
}

export async function listAccounts(lister?: GlabLister): Promise<AccountList> {
  const { hosts: saved, active, useGlab } = readAccounts();
  const logins = useGlab ? await glabLogins(lister) : { hosts: [], error: null };
  const viaGlab = logins.hosts.filter((host) => !saved.includes(host));
  return {
    hosts: [...saved, ...viaGlab],
    active: active ?? viaGlab[0] ?? null,
    saved,
    glab: { enabled: useGlab, hosts: viaGlab, error: logins.error },
  };
}
