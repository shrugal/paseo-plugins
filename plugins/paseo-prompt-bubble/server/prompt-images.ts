import type { PromptImage } from "../shared/contract";

/**
 * Finds the images pasted into a prompt by reading the agent's timeline.
 *
 * Paseo 0.19.2 hands timeline transformers a prompt's text and ids but not its `images`, so the
 * bubble cannot see them. The daemon's timeline still has them: this index reads it page by page
 * and remembers the images of every prompt it passes.
 */

export interface TimelineCursor {
  epoch: string;
  seq: number;
}

/** The fields of a timeline entry the index reads. */
export interface TimelineItem {
  type: string;
  messageId?: string;
  clientMessageId?: string;
  images?: readonly { id: string; fileName: string; mimeType: string; path: string }[];
}

/** One page of an agent's timeline, as `paseo.agents.ref(id).timeline.refetch()` returns it. */
export interface TimelinePage {
  epoch: string;
  reset: boolean;
  staleCursor: boolean;
  gap: boolean;
  hasOlder: boolean;
  hasNewer: boolean;
  startCursor: TimelineCursor | null;
  endCursor: TimelineCursor | null;
  entries: readonly { item: TimelineItem }[];
}

export type TimelineRequest =
  | { direction: "tail"; limit: number }
  | { direction: "before" | "after"; cursor: TimelineCursor; limit: number };

export type ReadTimeline = (agentId: string, request: TimelineRequest) => Promise<TimelinePage>;

export interface PromptImagesResult {
  /** False while the prompt is not in the timeline, for example before the daemon stored it. */
  found: boolean;
  images: PromptImage[];
}

export interface PromptImageIndexOptions {
  /** Entries per page. */
  pageSize?: number;
  /** Pages one lookup reads at most; the next lookup continues where it stopped. */
  maxPages?: number;
  /** Agents whose index is kept; the least recently used is dropped first. */
  maxAgents?: number;
}

interface AgentIndex {
  epoch: string;
  /** Images by message id and client message id, for every prompt read so far. */
  prompts: Map<string, PromptImage[]>;
  /** Start of the oldest page read, or null once the start of the timeline was reached. */
  oldest: TimelineCursor | null;
  /** End of the newest page read. */
  newest: TimelineCursor | null;
  /** Lookups of one agent run one after another, so they share what each one read. */
  queue: Promise<unknown>;
}

export class PromptImageIndex {
  private readonly agents = new Map<string, AgentIndex>();
  private readonly pageSize: number;
  private readonly maxPages: number;
  private readonly maxAgents: number;

  constructor({ pageSize = 200, maxPages = 20, maxAgents = 50 }: PromptImageIndexOptions = {}) {
    this.pageSize = pageSize;
    this.maxPages = maxPages;
    this.maxAgents = maxAgents;
  }

  lookup(read: ReadTimeline, agentId: string, messageId: string): Promise<PromptImagesResult> {
    const agent = this.agents.get(agentId);
    if (agent) {
      // Keep the map in order of use, so the agent unused the longest is dropped first.
      this.agents.delete(agentId);
      this.agents.set(agentId, agent);
      const known = agent.prompts.get(messageId);
      if (known) return Promise.resolve({ found: true, images: known });
      const result = agent.queue.then(() => this.search(read, agentId, agent, messageId));
      agent.queue = result.catch(() => undefined);
      return result;
    }
    return this.start(read, agentId, messageId);
  }

  clear(): void {
    this.agents.clear();
  }

  /** Reads the tail of an agent seen for the first time, then searches older pages. */
  private async start(read: ReadTimeline, agentId: string, messageId: string): Promise<PromptImagesResult> {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => (release = resolve));
    const placeholder: AgentIndex = {
      epoch: "",
      prompts: new Map(),
      oldest: null,
      newest: null,
      queue: pending,
    };
    this.remember(agentId, placeholder);
    try {
      const tail = await this.fetch(read, agentId, { direction: "tail", limit: this.pageSize });
      this.restart(placeholder, tail);
      const known = placeholder.prompts.get(messageId);
      if (known) return { found: true, images: known };
      return await this.searchOlder(read, agentId, placeholder, messageId, 1);
    } catch (error) {
      if (this.agents.get(agentId) === placeholder) this.agents.delete(agentId);
      throw error;
    } finally {
      release();
    }
  }

  /** Reads what is new since the last lookup, then older pages not read yet. */
  private async search(
    read: ReadTimeline,
    agentId: string,
    agent: AgentIndex,
    messageId: string,
  ): Promise<PromptImagesResult> {
    const known = agent.prompts.get(messageId);
    if (known) return { found: true, images: known };
    let pages = 0;
    while (agent.newest && pages < this.maxPages) {
      const request = { direction: "after", cursor: agent.newest, limit: this.pageSize } as const;
      const page = await this.fetch(read, agentId, request);
      pages++;
      if (isReset(page, agent)) {
        // The history was replaced or the cursor fell out of it. The daemon then sends the tail.
        this.restart(agent, page);
        break;
      }
      this.index(agent, page);
      if (page.endCursor) agent.newest = page.endCursor;
      if (!page.hasNewer || !page.endCursor) break;
    }
    const found = agent.prompts.get(messageId);
    if (found) return { found: true, images: found };
    return this.searchOlder(read, agentId, agent, messageId, pages);
  }

  private async searchOlder(
    read: ReadTimeline,
    agentId: string,
    agent: AgentIndex,
    messageId: string,
    pages: number,
  ): Promise<PromptImagesResult> {
    while (agent.oldest && pages < this.maxPages) {
      const request = { direction: "before", cursor: agent.oldest, limit: this.pageSize } as const;
      const page = await this.fetch(read, agentId, request);
      pages++;
      if (isReset(page, agent)) {
        // The history changed under the walk. The daemon then sends the tail: walk back from it.
        this.restart(agent, page);
      } else {
        this.index(agent, page);
        agent.oldest = page.hasOlder ? page.startCursor : null;
      }
      const found = agent.prompts.get(messageId);
      if (found) return { found: true, images: found };
    }
    return { found: false, images: [] };
  }

  /** Reads a page, and a page too large for the transport again at half the size, as Paseo does. */
  private async fetch(read: ReadTimeline, agentId: string, request: TimelineRequest): Promise<TimelinePage> {
    for (let limit = request.limit; ; limit = Math.max(1, Math.floor(limit / 2))) {
      try {
        return await read(agentId, { ...request, limit });
      } catch (error) {
        if (limit === 1 || !(error instanceof Error) || error.message !== MESSAGE_TOO_LARGE) throw error;
      }
    }
  }

  private restart(agent: AgentIndex, tail: TimelinePage): void {
    agent.epoch = tail.epoch;
    agent.prompts.clear();
    agent.oldest = tail.hasOlder ? tail.startCursor : null;
    agent.newest = tail.endCursor;
    this.index(agent, tail);
  }

  private index(agent: AgentIndex, page: TimelinePage): void {
    for (const { item } of page.entries) {
      if (item.type !== "user_message") continue;
      const images = drawableImages(item);
      if (item.messageId) agent.prompts.set(item.messageId, images);
      if (item.clientMessageId) agent.prompts.set(item.clientMessageId, images);
    }
  }

  private remember(agentId: string, agent: AgentIndex): void {
    this.agents.set(agentId, agent);
    while (this.agents.size > this.maxAgents) {
      const oldest = this.agents.keys().next().value;
      if (oldest === undefined) break;
      this.agents.delete(oldest);
    }
  }
}

/** What Paseo's client throws when a timeline page exceeds the transport's size limit. */
const MESSAGE_TOO_LARGE = "Logical message too large";

/** Whether the daemon replaced the requested page with its tail: the cursor no longer applies. */
function isReset(page: TimelinePage, agent: AgentIndex): boolean {
  return page.reset || page.staleCursor || page.gap || page.epoch !== agent.epoch;
}

/** The images of a prompt that the bubble can draw: image files with a path on the daemon. */
export function drawableImages(item: TimelineItem): PromptImage[] {
  const images: PromptImage[] = [];
  for (const image of item.images ?? []) {
    if (!image.path || !image.mimeType.startsWith("image/")) continue;
    images.push({ id: image.id, fileName: image.fileName, mimeType: image.mimeType, path: image.path });
  }
  return images;
}
