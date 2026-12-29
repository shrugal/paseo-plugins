import { existsSync } from "node:fs";
import http from "node:http";
import type { RpcInput } from "@getpaseo/plugin";
import type { Container, DockerProject, DockerQuery, Snapshot, dockerActionRpc } from "../shared/contracts";
import { realPath, type RunningContainer } from "./archive";
import { cachedSource, type CachedSource } from "./cache";
import { jsonLines, parseSize, run } from "./exec";

const PROJECT = "com.docker.compose.project";
const SERVICE = "com.docker.compose.service";
const WORKING_DIR = "com.docker.compose.project.working_dir";

// The daemon's PATH may miss Docker Desktop's CLI; the first one that exists wins.
const DOCKER =
  [
    "/usr/local/bin/docker",
    "/opt/homebrew/bin/docker",
    "/Applications/Docker.app/Contents/Resources/bin/docker",
    "/usr/bin/docker",
  ].find((candidate) => existsSync(candidate)) ?? "docker";

const docker = (args: string[], timeoutMs?: number) => run(DOCKER, args, timeoutMs);
const lines = (text: string) => text.split("\n").filter(Boolean);

type DfRow = { Type: string; Size: string; Reclaimable: string };
type PsRow = {
  ID: string;
  Names: string;
  Image: string;
  State: string;
  Status: string;
  Ports: string;
  Project: string;
  Service: string;
  WorkingDir: string;
};
type StatsRow = { ID: string; CPUPerc: string; MemUsage: string };
type SizeRow = { ID: string; State: string; Size: string };

// Label values can contain commas (Compose's depends_on does), so ask Docker for just the labels
// needed, each JSON-encoded, rather than splitting the combined .Labels string.
const label = (key: string) => `{{json (.Label "${key}")}}`;
const PS_FORMAT = `{"ID":{{json .ID}},"Names":{{json .Names}},"Image":{{json .Image}},"State":{{json .State}},"Status":{{json .Status}},"Ports":{{json .Ports}},"Project":${label(PROJECT)},"Service":${label(SERVICE)},"WorkingDir":${label(WORKING_DIR)}}`;
const VOLUME_PROJECT_FORMAT = label(PROJECT);
const SIZE_FORMAT = `{"ID":{{json .ID}},"State":{{json .State}},"Size":{{json .Size}}}`;

/** Unused unnamed volumes: what "Delete unused anonymous volumes" removes, and nothing else. */
async function anonymousVolumes(): Promise<string[]> {
  return lines(await docker(["volume", "ls", "-q", "-f", "dangling=true"])).filter((name) =>
    /^[0-9a-f]{64}$/.test(name),
  );
}

type Usage = { sizeBytes: number; reclaimableBytes: number };
type ContainerInfo = Omit<Container, "cpuPct" | "memBytes" | "sizeBytes">;

/** What `docker ps`, `images` and `volume ls` list: cheap for Docker, so refreshed every few seconds. */
interface Inventory {
  version: string;
  containers: ContainerInfo[];
  projects: DockerProject[];
  danglingImages: number;
  anonymousVolumes: number;
}

/** CPU and memory per running container, by short ID. */
type Stats = Map<string, { cpuPct: number | null; memBytes: number | null }>;

interface DiskUsage {
  images: Usage;
  volumes: Usage;
  buildCache: Usage;
  // only `docker system df` on the CLI counts containers too, as it can't leave them out
  containers: Usage | null;
}

/** Each container's writable layer, by short ID, and their sum. */
interface ContainerSizes {
  byId: Map<string, number>;
  total: Usage;
}

const shortId = (id: string) => id.slice(0, 12);

async function inventory(): Promise<Inventory> {
  const version = (await docker(["version", "--format", "{{.Server.Version}}"], 5_000)).trim();
  const [psText, danglingImages, anonymous, volumeProjects] = await Promise.all([
    docker(["ps", "-a", "--format", PS_FORMAT]),
    docker(["images", "-q", "-f", "dangling=true"]).then(lines),
    anonymousVolumes(),
    docker(["volume", "ls", "--format", VOLUME_PROJECT_FORMAT]).then((text) =>
      lines(text).map((l) => JSON.parse(l) as string),
    ),
  ]);
  const rows = jsonLines<PsRow>(psText);

  const projects = new Map<string, DockerProject>();
  const projectOf = (name: string) => {
    let entry = projects.get(name);
    if (!entry)
      projects.set(name, (entry = { name, workingDir: null, realDir: null, stale: false, volumes: 0 }));
    return entry;
  };

  // Projects with at least one container started from a directory that still exists. A project
  // is stale only when none was: one container left over from a deleted worktree doesn't count.
  const live = new Set<string>();
  const containers: ContainerInfo[] = rows.map((row) => {
    const project = row.Project || null; // a missing label comes back as ""
    if (project) {
      const entry = projectOf(project);
      const dir = row.WorkingDir || null;
      if (dir && existsSync(dir)) {
        live.add(project);
        entry.workingDir = dir;
      } else entry.workingDir ??= dir;
    }
    return {
      id: row.ID,
      name: row.Names,
      image: row.Image,
      state: row.State,
      status: row.Status,
      ports: row.Ports,
      project,
      service: row.Service || null,
    };
  });
  // Volumes carry no working_dir, so a project with only volumes left (after `compose down`) is
  // never stale: that is also how a stopped dev database looks.
  for (const name of volumeProjects) if (name) projectOf(name).volumes += 1;
  for (const entry of projects.values()) {
    entry.stale = entry.workingDir !== null && !live.has(entry.name);
    entry.realDir = entry.workingDir && realPath(entry.workingDir);
  }

  return {
    version,
    containers,
    projects: [...projects.values()].sort(
      (a, b) => Number(b.stale) - Number(a.stale) || a.name.localeCompare(b.name),
    ),
    danglingImages: danglingImages.length,
    anonymousVolumes: anonymous.length,
  };
}

const RUNNING_FORMAT = `{"project":${label(PROJECT)},"workingDir":${label(WORKING_DIR)}}`;

/** The Compose containers running right now, not from the cache: for a check before an archive. */
export const runningComposeContainers = async (): Promise<RunningContainer[]> =>
  jsonLines(await docker(["ps", "--filter", `label=${PROJECT}`, "--format", RUNNING_FORMAT], 5_000));

/** `docker stats` reads every running container's cgroups: a few seconds on a busy host. */
async function stats(): Promise<Stats> {
  const rows = jsonLines<StatsRow>(await docker(["stats", "--no-stream", "--format", "{{json .}}"], 15_000));
  return new Map(
    rows.map((row) => {
      // `docker stats` prints "--" for a container it couldn't read, such as one that just stopped
      const cpuPct = Number.parseFloat(row.CPUPerc);
      const memory = row.MemUsage.split("/")[0].trim();
      return [
        shortId(row.ID),
        {
          cpuPct: Number.isFinite(cpuPct) ? cpuPct : null,
          memBytes: /^\d/.test(memory) ? parseSize(memory) : null,
        },
      ];
    }),
  );
}

/** The daemon's Unix socket: DOCKER_HOST, else the CLI's current context; null for TCP or SSH. */
async function dockerSocket(): Promise<string | null> {
  const host =
    process.env.DOCKER_HOST ||
    (
      await docker(["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], 5_000).catch(() => "")
    ).trim() ||
    "unix:///var/run/docker.sock";
  return host.startsWith("unix://") ? host.slice("unix://".length) : null;
}

/** "1.43" is at least "1.42". */
export function apiAtLeast(version: string, min: string): boolean {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  const [minMajor = 0, minMinor = 0] = min.split(".").map(Number);
  return major > minMajor || (major === minMajor && minor >= minMinor);
}

/**
 * The Engine API's socket and version, for the queries the CLI can't narrow down: `/system/df`
 * takes `type` from API 1.42 (Docker 23) on. Null when the daemon is older or not on a socket.
 */
async function engineApi(): Promise<{ socket: string; version: string } | null> {
  const [socket, version] = await Promise.all([
    dockerSocket(),
    docker(["version", "--format", "{{.Server.APIVersion}}"], 5_000).then((text) => text.trim()),
  ]);
  return socket && apiAtLeast(version, "1.42") ? { socket, version } : null;
}

/** GET on the Engine API, through a socket proxy too, if it allows the path. */
function apiGet<T>(socketPath: string, path: string, timeoutMs: number): Promise<T> {
  const endpoint = path.split("?")[0];
  return new Promise((resolve, reject) => {
    const fail = (error: Error) => {
      clearTimeout(timer);
      reject(error);
    };
    const request = http.get({ socketPath, path, headers: { host: "docker" } }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => (body += chunk));
      response.on("error", fail);
      response.on("end", () => {
        clearTimeout(timer);
        if (response.statusCode !== 200) {
          let detail = body.trim();
          try {
            detail = (JSON.parse(body) as { message?: string }).message ?? detail;
          } catch {
            // not JSON: a proxy's own error page
          }
          return reject(new Error(`${endpoint}: ${response.statusCode} ${detail}`.trim()));
        }
        try {
          resolve(JSON.parse(body) as T);
        } catch (error) {
          reject(error);
        }
      });
    });
    const timer = setTimeout(
      () => request.destroy(new Error(`${endpoint} timed out after ${timeoutMs / 1000} s`)),
      timeoutMs,
    );
    request.on("error", fail);
  });
}

type DfTotals = { TotalSize: number; Reclaimable: number };
export type DfResponse = {
  LayersSize?: number;
  Images?: { Containers: number; Size: number; SharedSize: number }[] | null;
  Volumes?: { UsageData?: { Size: number; RefCount: number } | null }[] | null;
  BuildCache?: { Size: number; InUse: boolean; Shared: boolean }[] | null;
  Containers?: { Id: string; State: string; SizeRw?: number }[] | null;
  // API 1.52 (Docker 29) adds the totals its CLI shows
  ImageUsage?: DfTotals;
  VolumeUsage?: DfTotals;
  BuildCacheUsage?: DfTotals;
  ContainerUsage?: DfTotals;
};

// sizes the daemon couldn't compute are -1
const total = <X>(items: X[] | null | undefined, size: (item: X) => number) =>
  (items ?? []).reduce((sum, item) => sum + Math.max(0, size(item)), 0);
const usage = (totals: DfTotals | undefined, fallback: () => Usage): Usage =>
  totals ? { sizeBytes: totals.TotalSize, reclaimableBytes: totals.Reclaimable } : fallback();

/**
 * `GET /system/df` as `docker system df` shows it: the daemon's own totals from API 1.52 on,
 * before that the sums Docker 24's CLI makes. Reclaimable = not used by any container.
 */
export function parseDiskUsage(df: DfResponse): Omit<DiskUsage, "containers"> {
  return {
    images: usage(df.ImageUsage, () => {
      const size = df.LayersSize ?? 0;
      // what the images containers use take up on their own; shared layers count once
      const used = total(df.Images, (i) =>
        i.Containers > 0 && i.Size >= 0 && i.SharedSize >= 0 ? i.Size - i.SharedSize : 0,
      );
      return { sizeBytes: size, reclaimableBytes: Math.max(0, size - used) };
    }),
    volumes: usage(df.VolumeUsage, () => ({
      sizeBytes: total(df.Volumes, (v) => v.UsageData?.Size ?? 0),
      reclaimableBytes: total(df.Volumes, (v) => (v.UsageData?.RefCount === 0 ? v.UsageData.Size : 0)),
    })),
    buildCache: usage(df.BuildCacheUsage, () => {
      const size = total(df.BuildCache, (c) => (c.Shared ? 0 : c.Size));
      const inUse = total(df.BuildCache, (c) => (c.InUse && !c.Shared ? c.Size : 0));
      return { sizeBytes: size, reclaimableBytes: size - inUse };
    }),
  };
}

export function parseContainerSizes(
  containers: NonNullable<DfResponse["Containers"]>,
  totals?: DfTotals,
): ContainerSizes {
  return {
    byId: new Map(containers.map((c) => [shortId(c.Id), Math.max(0, c.SizeRw ?? 0)])),
    total: usage(totals, () => ({
      sizeBytes: total(containers, (c) => c.SizeRw ?? 0),
      reclaimableBytes: total(containers, (c) => (c.State === "running" ? 0 : (c.SizeRw ?? 0))),
    })),
  };
}

/**
 * Disk use of images, volumes and build cache, but not of containers: on storage drivers without
 * a cheap diff size, such as btrfs, Docker walks every container's writable layer for those, which
 * can keep it busy for minutes. Only the Engine API can leave them out, so older daemons and
 * daemons reached over TCP or SSH get the full `docker system df`. One request per type: socket
 * proxies may refuse a repeated query parameter, and each type answers on its own fields.
 */
async function diskUsage(): Promise<DiskUsage> {
  const api = await engineApi();
  if (api) {
    const df = (type: string) =>
      apiGet<DfResponse>(api.socket, `/v${api.version}/system/df?type=${type}`, 60_000);
    // Docker 24 answers every field, so the other types come back as null and 0 in each part
    const [images, volumes, buildCache] = await Promise.all([df("image"), df("volume"), df("build-cache")]);
    return {
      ...parseDiskUsage({
        LayersSize: images.LayersSize,
        Images: images.Images,
        ImageUsage: images.ImageUsage,
        Volumes: volumes.Volumes,
        VolumeUsage: volumes.VolumeUsage,
        BuildCache: buildCache.BuildCache,
        BuildCacheUsage: buildCache.BuildCacheUsage,
      }),
      containers: null,
    };
  }
  const rows = jsonLines<DfRow>(await docker(["system", "df", "--format", "{{json .}}"], 120_000));
  const df = new Map(rows.map((row) => [row.Type, row]));
  const cli = (type: string) => ({
    sizeBytes: parseSize(df.get(type)?.Size),
    reclaimableBytes: parseSize(df.get(type)?.Reclaimable),
  });
  return {
    images: cli("Images"),
    volumes: cli("Local Volumes"),
    buildCache: cli("Build Cache"),
    containers: cli("Containers"),
  };
}

/** The writable layers that make `system df` slow: only when asked for. */
async function containerSizes(): Promise<ContainerSizes> {
  const api = await engineApi();
  if (api) {
    const df = await apiGet<DfResponse>(api.socket, `/v${api.version}/system/df?type=container`, 300_000);
    return parseContainerSizes(df.Containers ?? [], df.ContainerUsage);
  }
  const rows = jsonLines<SizeRow>(await docker(["ps", "-a", "--size", "--format", SIZE_FORMAT], 300_000));
  // "6.5GB (virtual 9.4GB)": the first is the writable layer
  return parseContainerSizes(
    rows.map((row) => ({ Id: row.ID, State: row.State, SizeRw: parseSize(row.Size) })),
  );
}

const seconds = (ms: number | null) =>
  `${ms === null || ms >= 10_000 ? Math.round((ms ?? 0) / 1000) : (ms / 1000).toFixed(1)} s`;
const minutes = (ms: number) => `${Math.max(1, Math.round(ms / 60_000))} min`;

// a snapshot waits this long for a load that hasn't finished once yet; the next poll gets the rest
const FIRST_WAIT_MS = 2_000;
const INVENTORY_WAIT_MS = 5_000;

/**
 * Docker's numbers as separately cached sources, each with its own age, so a slow one never holds
 * up or restarts the others: containers every 10 s, their stats every 15 s, disk use every
 * 10 minutes, and container sizes only on request.
 */
export function dockerSources() {
  const sources = {
    containers: cachedSource("Containers", inventory, { maxAgeMs: 10_000 }),
    stats: cachedSource("CPU and memory", stats, { maxAgeMs: 15_000 }),
    disk: cachedSource("Disk usage", diskUsage, { maxAgeMs: 10 * 60_000, maxBackoffMs: 60 * 60_000 }),
    sizes: cachedSource("Container sizes", containerSizes, {
      maxAgeMs: 10 * 60_000,
      maxBackoffMs: 60 * 60_000,
    }),
  };
  const query = (id: DockerQuery["id"], source: CachedSource<unknown>, now: number): DockerQuery => {
    const s = source.status();
    return {
      id,
      label: s.name,
      ageMs: s.at === null ? null : now - s.at,
      durationMs: s.durationMs,
      everyMs: id === "sizes" ? null : s.maxAgeMs,
      running: s.running,
      error: s.error,
      nextInMs: Math.max(0, s.nextAt - now),
    };
  };

  return {
    async snapshot(): Promise<Snapshot["docker"]> {
      const [inv, stats, disk] = await Promise.all([
        sources.containers.get(INVENTORY_WAIT_MS),
        sources.stats.get(FIRST_WAIT_MS),
        sources.disk.get(FIRST_WAIT_MS),
      ]);
      const error = sources.containers.status().error;
      if (error)
        return {
          available: false,
          reason: /ENOENT/.test(error) ? "Docker isn't installed" : `Docker didn't answer: ${error}`,
        };
      if (!inv) return { available: false, reason: "Waiting for Docker…" };
      const sizes = sources.sizes.peek();
      const now = Date.now();
      return {
        available: true,
        version: inv.version,
        images: disk?.images ?? null,
        containers: sizes?.total ?? disk?.containers ?? null,
        volumes: disk?.volumes ?? null,
        buildCache: disk?.buildCache ?? null,
        danglingImages: inv.danglingImages,
        anonymousVolumes: inv.anonymousVolumes,
        containerList: inv.containers.map((c) => {
          const s = stats?.get(shortId(c.id));
          return {
            ...c,
            cpuPct: s?.cpuPct ?? null,
            memBytes: s?.memBytes ?? null,
            sizeBytes: sizes?.byId.get(shortId(c.id)) ?? null,
          };
        }),
        projects: inv.projects,
        queries: [
          query("containers", sources.containers, now),
          query("stats", sources.stats, now),
          query("disk", sources.disk, now),
          query("sizes", sources.sizes, now),
        ],
      };
    },

    /** After an action: the sources it changed, as loads that start now. */
    async reload(input: RpcInput<typeof dockerActionRpc>, maxWaitMs: number): Promise<void> {
      await Promise.all([
        sources.containers.reload(maxWaitMs),
        input.kind === "prune" ? undefined : sources.stats.reload(maxWaitMs),
        input.kind === "prune" || input.action === "remove" ? sources.disk.reload(maxWaitMs) : undefined,
      ]);
    },

    /** Sizes the containers unless that happened in the last 10 minutes or is happening now. */
    async calculateSizes(maxWaitMs: number): Promise<{ message: string }> {
      const before = sources.sizes.status().at;
      await sources.sizes.request(maxWaitMs);
      const s = sources.sizes.status();
      if (s.running) return { message: "Still calculating; the sizes show up when Docker is done" };
      if (s.at !== before) return { message: `Calculated container sizes in ${seconds(s.durationMs)}` };
      if (s.error) throw new Error(`${s.error}; try again in ${minutes(s.nextAt - Date.now())}`);
      return {
        message: `These sizes are recent; Docker is asked again in ${minutes(s.nextAt - Date.now())}`,
      };
    },
  };
}

const DONE = { start: "Started", stop: "Stopped", restart: "Restarted", remove: "Deleted" } as const;

/** "Total reclaimed space: 1.2GB" (docker) or "Total:\t1.2GB" (buildx, behind `docker builder prune`). */
export const reclaimed = (output: string) => /Total(?: reclaimed space)?:\s*(\S+)/.exec(output)?.[1] ?? "0B";

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const projectObjects = async (kind: "ps" | "volume" | "network", project: string) =>
  lines(
    await docker([
      ...(kind === "ps" ? ["ps", "-a"] : [kind, "ls"]),
      "-q",
      "--filter",
      `label=${PROJECT}=${project}`,
    ]),
  );

export async function dockerAction(input: RpcInput<typeof dockerActionRpc>): Promise<{ message: string }> {
  switch (input.kind) {
    case "containers": {
      // one call for all of them: docker stops (and removes) them in parallel
      await docker(
        input.action === "remove" ? ["rm", "-f", ...input.names] : [input.action, ...input.names],
        55_000,
      );
      const what = input.names.length === 1 ? input.names[0] : count(input.names.length, "container");
      return { message: `${DONE[input.action]} ${what}` };
    }
    case "project": {
      if (input.action === "stop") {
        const running = lines(await docker(["ps", "-q", "--filter", `label=${PROJECT}=${input.project}`]));
        if (running.length) await docker(["stop", ...running], 55_000);
        return { message: `Stopped ${count(running.length, "container")} of ${input.project}` };
      }
      const containers = await projectObjects("ps", input.project);
      if (containers.length) await docker(["rm", "-f", ...containers], 55_000);
      const volumes = await projectObjects("volume", input.project);
      if (volumes.length) await docker(["volume", "rm", ...volumes]);
      const networks = await projectObjects("network", input.project);
      if (networks.length) await docker(["network", "rm", ...networks]);
      return {
        message: `Deleted ${input.project}: ${count(containers.length, "container")}, ${count(volumes.length, "volume")}, ${count(networks.length, "network")}`,
      };
    }
    case "prune": {
      if (input.target === "volumes") {
        // not `volume prune`: before Docker 23 (and on Podman) it also deletes unused named volumes
        const names = await anonymousVolumes();
        if (names.length) await docker(["volume", "rm", ...names]);
        return { message: `Deleted ${count(names.length, "volume")}` };
      }
      if (input.target === "networks") {
        await docker(["network", "prune", "-f"]);
        return { message: "Deleted unused networks" };
      }
      const command = { containers: "container", images: "image", "build-cache": "builder" }[input.target];
      return { message: `Freed ${reclaimed(await docker([command, "prune", "-f"], 300_000))}` };
    }
  }
}
