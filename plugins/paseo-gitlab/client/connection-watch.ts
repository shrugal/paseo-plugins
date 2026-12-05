const REFRESH_INTERVAL_MS = 60_000;

export interface ConnectionWatch {
  refresh(options?: { announce?: boolean }): Promise<void>;
  stop(): void;
}

export function watchConnection({
  readHosts,
  onConnected,
  onHostsChanged,
  intervalMs = REFRESH_INTERVAL_MS,
}: {
  readHosts: () => Promise<string[]>;
  onConnected: (connected: boolean) => void;
  onHostsChanged: () => void;
  intervalMs?: number;
}): ConnectionWatch {
  let known: string | null = null;
  let assumed = false;
  let stopped = false;
  const refresh = async ({ announce = true }: { announce?: boolean } = {}) => {
    let hosts: string[];
    try {
      hosts = await readHosts();
    } catch {
      if (known === null && !assumed && !stopped) {
        assumed = true;
        onConnected(true);
      }
      return;
    }
    if (stopped) {
      return;
    }
    const key = hosts.join("\n");
    const changed = known !== null && key !== known;
    known = key;
    onConnected(hosts.length > 0);
    if (changed && announce) {
      onHostsChanged();
    }
  };
  const timer = setInterval(() => void refresh(), intervalMs);
  void refresh();
  return {
    refresh,
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
