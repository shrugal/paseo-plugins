import path from "node:path";
import { createDaemonStateStore } from "../vendor/paseo-fleet-kit/src/index.js";
import { GitLabClient } from "./gitlab-client.js";
import { GitLabEventDispatcher } from "./dispatcher.js";
import { SubscriptionRegistry } from "./subscriptions.js";
import { loadConfig } from "./config.js";
import { HealthMonitor } from "./health.js";

const daemonState = createDaemonStateStore({ routerName: "gitlab-router", processMarker: "gitlab" });

const EVENTS_PAGE_SIZE = 100;
const MAX_EVENT_PAGES = 5;
const MAX_DELIVERY_ATTEMPTS = 3;
const MAX_SEEN_IDS = 10_000;
const MAX_WATCHED_PROJECTS = 20;
const OTHERS_BODY_CHARS = 300;
const FINISHED_PIPELINE_STATUSES = new Set(["failed", "success", "canceled"]);
const INIT_RETRY_MAX_MS = 5 * 60 * 1000;
const MAX_RESUME_AGE_MS = 24 * 60 * 60 * 1000;

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

function logWarn(...args) {
  console.warn(new Date().toISOString(), ...args);
}

function logError(...args) {
  console.error(new Date().toISOString(), ...args);
}

function targetKey(projectId, iid) {
  return `${projectId}:${Number(iid)}`;
}

function isWorkingHours() {
  const now = new Date();
  const day = now.getDay();
  const hour = now.getHours();
  const isWeekday = day >= 1 && day <= 5;
  const isWorkTime = hour >= 8 && hour < 21;
  return isWeekday && isWorkTime;
}

export class GitLabDaemon {
  constructor({
    client = new GitLabClient(),
    dispatcher = null,
    registry = new SubscriptionRegistry(),
    config = loadConfig(),
    pollIntervalMs = null,
    workHoursOnly = true,
    dryRun = false,
    health = new HealthMonitor(),
    initRetryMs = 5000,
    scope = "mine",
    stateFile = path.join(
      path.dirname(daemonState.defaultStateFile),
      scope === "others" ? "daemon-state-others.json" : "daemon-state.json",
    ),
  } = {}) {
    this.client = client;
    this.config = config;
    this.registry = registry;
    this.explicitIntervalMs = pollIntervalMs;
    this.baseIntervalMs = (config.pollIntervalSeconds || 120) * 1000;
    this.workHoursOnly = workHoursOnly;
    this.dryRun = dryRun;
    this.scope = scope;
    this.stateFile = stateFile;
    const previousPollAt = daemonState.readState(stateFile)?.lastPollAt;
    this.resumeFrom =
      previousPollAt && Date.now() - Date.parse(previousPollAt) < MAX_RESUME_AGE_MS ? previousPollAt : null;
    this.dispatcher =
      dispatcher ||
      new GitLabEventDispatcher({
        registry: this.registry,
        config: this.config,
        scope,
      });

    if (this.dryRun) {
      this.dispatcher.sendToPaseo = async (agentId, prompt) => {
        log(`[GitLab Daemon] [dry-run] Would dispatch to ${agentId}:\n${prompt}`);
        return { success: true, stdout: "", stderr: "" };
      };
    }

    this.running = false;
    this.startedAt = null;
    this.lastPollAt = null;
    this.eventsProcessed = 0;
    this.timer = null;

    this.seenTodoIds = new Set();
    this.seenEventIds = new Set();
    this.deliveryAttempts = new Map();
    this.pendingEvents = [];
    this.pipelineStatuses = new Map();
    this.pipelinesBaselined = false;
    this.currentUser = null;
    this.relevantMrs = new Set();
    this.relevantIssues = new Set();
    this.baselinedProjects = new Set();
    this.lastRelevantRefreshAt = 0;
    this.paused = false;
    this.needsInit = true;
    this.health = health;
    this.initRetryMs = initRetryMs;
    this.failingSourcesThisStreak = new Set();
  }

  saveState() {
    daemonState.saveState(
      {
        pid: process.pid,
        running: this.running,
        startedAt: this.startedAt,
        lastPollAt: this.lastPollAt,
        paused: this.paused,
        eventsProcessed: this.eventsProcessed,
        baseIntervalMs: this.baseIntervalMs,
        workHoursOnly: this.workHoursOnly,
        updatedAt: new Date().toISOString(),
      },
      this.stateFile,
    );
  }

  clearState() {
    daemonState.clearState(this.stateFile);
  }

  happenedBeforeResume(createdAt) {
    return !this.resumeFrom || !createdAt || createdAt <= this.resumeFrom;
  }

  getStatus() {
    return {
      running: this.running,
      pid: this.running ? process.pid : null,
      startedAt: this.startedAt,
      lastPollAt: this.lastPollAt,
      uptimeSeconds: this.startedAt
        ? Math.round((Date.now() - new Date(this.startedAt).getTime()) / 1000)
        : 0,
      eventsProcessed: this.eventsProcessed,
      pollIntervalSeconds: Math.round(this.getEffectiveIntervalMs() / 1000),
      isWorkingHours: isWorkingHours(),
      workHoursOnly: this.workHoursOnly,
      paused: this.paused,
      activeSubscriptions: this.registry.list().length,
      coordinatorAgentId: this.registry.getCoordinator(),
    };
  }

  hasDeliveryTarget() {
    return this.registry.list().length > 0 || Boolean(this.dispatcher.resolveCoordinatorId());
  }

  pause() {
    this.needsInit = true;
    this.resumeFrom = null;
    if (this.health.resetStreakIfPending()) this.failingSourcesThisStreak.clear();
    if (this.paused) return;
    this.paused = true;
    log(
      "[GitLab Daemon] No subscriptions and no coordinator: polling paused until an agent can receive events",
    );
  }

  watchedProjects() {
    if (this.client.defaultProjectId) return [String(this.client.defaultProjectId)];
    const ids = new Set();
    for (const key of [...this.relevantMrs, ...this.relevantIssues]) ids.add(key.split(":")[0]);
    for (const subscription of this.registry.list()) {
      if (subscription.projectId) ids.add(String(subscription.projectId));
    }
    return Array.from(ids).slice(0, MAX_WATCHED_PROJECTS);
  }

  getEffectiveIntervalMs() {
    if (this.explicitIntervalMs) {
      return this.explicitIntervalMs;
    }

    const hasActivePipeline = Array.from(this.pipelineStatuses.values()).some(
      (s) => s === "running" || s === "pending",
    );
    if (hasActivePipeline) {
      return 60 * 1000;
    }

    if (isWorkingHours()) {
      return this.baseIntervalMs;
    }

    return 300 * 1000;
  }

  async refreshRelevantItems() {
    if (!this.currentUser?.username) return { success: true, source: "relevantTargets" };
    const username = this.currentUser.username;

    try {
      const [authoredMrs, assignedMrs, reviewerMrs, authoredIssues, assignedIssues] = await Promise.all([
        this.client.getOpenedMergeRequests({ authorUsername: username }),
        this.client.getOpenedMergeRequests({ assigneeUsername: username }),
        this.client.getOpenedMergeRequests({ reviewerUsername: username }),
        this.client.getOpenedIssues({ authorUsername: username }),
        this.client.getOpenedIssues({ assigneeUsername: username }),
      ]);

      const keysOf = (lists) => {
        const keys = new Set();
        for (const list of lists) {
          if (Array.isArray(list)) {
            for (const item of list) keys.add(targetKey(item.project_id, item.iid));
          }
        }
        return keys;
      };

      this.relevantMrs = keysOf([authoredMrs, assignedMrs, reviewerMrs]);
      this.relevantIssues = keysOf([authoredIssues, assignedIssues]);
      this.lastRelevantRefreshAt = Date.now();

      const listOf = (keys, prefix) =>
        Array.from(keys)
          .map((key) => `${prefix}${key.split(":")[1]}`)
          .join(", ") || "none";
      log(
        `[GitLab Daemon] Cached relevant targets: ${this.relevantMrs.size} MRs (${listOf(this.relevantMrs, "!")}), ${this.relevantIssues.size} Issues (${listOf(this.relevantIssues, "#")}); watching ${this.watchedProjects().length} project(s)`,
      );
      return { success: true, source: "relevantTargets" };
    } catch (err) {
      logWarn(`[GitLab Daemon] Failed to refresh relevant items: ${err.message}`);
      return { success: false, source: "relevantTargets", error: err };
    }
  }

  rememberSeen(seenIds, id) {
    seenIds.add(id);
    while (seenIds.size > MAX_SEEN_IDS) {
      seenIds.delete(seenIds.values().next().value);
    }
  }

  queueEvent(key, event, undo) {
    this.pendingEvents.push({ key, event, undo });
  }

  async deliverQueuedEvents() {
    const queued = this.pendingEvents;
    this.pendingEvents = [];
    if (queued.length === 0) return;

    const byEvent = new Map(queued.map((item) => [item.event, item]));
    let outcome;
    try {
      outcome = await this.dispatcher.dispatchBatch(queued.map((item) => item.event));
    } catch (err) {
      for (const item of queued) item.undo();
      this.pendingEvents.push(...queued);
      throw err;
    }
    const { results, unrouted } = outcome;

    for (const result of results) {
      const items = result.events.map((event) => byEvent.get(event));
      if (result.delivery.success) {
        for (const item of items) this.deliveryAttempts.delete(item.key);
        this.eventsProcessed += items.length;
        log(`[GitLab Daemon] Delivered ${items.length} event(s) to ${result.agentId} (${result.type})`);
        continue;
      }
      for (const item of items) {
        const attempts = (this.deliveryAttempts.get(item.key) || 0) + 1;
        if (attempts >= MAX_DELIVERY_ATTEMPTS) {
          this.deliveryAttempts.delete(item.key);
          logError(`[GitLab Daemon] Giving up on ${item.key} after ${attempts} failed deliveries`);
          continue;
        }
        this.deliveryAttempts.set(item.key, attempts);
        item.undo();
      }
      logWarn(`[GitLab Daemon] Delivery to ${result.agentId} failed, will retry: ${result.delivery.error}`);
    }

    if (unrouted.length > 0) {
      logWarn(`[GitLab Daemon] ${unrouted.length} event(s) had no active agent to go to`);
    }
  }

  async baselineProjectEvents(projectId, { resume = false } = {}) {
    const events = await this.client.getProjectEvents({ projectId, perPage: EVENTS_PAGE_SIZE });
    for (const ev of events) {
      if (!resume || this.happenedBeforeResume(ev.created_at)) this.rememberSeen(this.seenEventIds, ev.id);
    }
    this.baselinedProjects.add(String(projectId));
  }

  async fetchNewProjectEvents() {
    const fresh = [];
    for (const projectId of this.watchedProjects()) {
      if (!this.baselinedProjects.has(projectId)) {
        await this.baselineProjectEvents(projectId);
        continue;
      }
      for (let page = 1; page <= MAX_EVENT_PAGES; page++) {
        const events = await this.client.getProjectEvents({ projectId, perPage: EVENTS_PAGE_SIZE, page });
        let reachedSeen = false;
        for (const ev of events) {
          if (this.seenEventIds.has(ev.id)) {
            reachedSeen = true;
            continue;
          }
          fresh.push(ev);
        }
        if (reachedSeen || events.length < EVENTS_PAGE_SIZE) break;
      }
    }
    return fresh.sort((a, b) => a.id - b.id);
  }

  async initWithRetry() {
    let delayMs = this.initRetryMs;
    while (this.running) {
      try {
        await this.init();
        return true;
      } catch (err) {
        logError(`[GitLab Daemon] Initialization failed, retrying in ${delayMs / 1000}s: ${err.message}`);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        delayMs = Math.min(delayMs * 2, INIT_RETRY_MAX_MS);
      }
    }
    return false;
  }

  async init() {
    this.currentUser = await this.client.getCurrentUser();
    this.dispatcher.setMyUsername(this.currentUser.username);
    log(`[GitLab Daemon] Authenticated as @${this.currentUser.username} (${this.currentUser.name})`);
    log(`[GitLab Daemon] Host: ${this.client.host}, Default Project ID: ${this.client.defaultProjectId}`);

    await this.refreshRelevantItems();

    const initialTodos = await this.client.getTodos({ perPage: 30 });
    for (const t of initialTodos) {
      if (this.happenedBeforeResume(t.created_at)) this.seenTodoIds.add(t.id);
    }

    for (const projectId of this.watchedProjects()) {
      await this.baselineProjectEvents(projectId, { resume: true });
    }

    const initialPipelines = await this.client.getPipelines({
      username: this.currentUser?.username || undefined,
      perPage: 20,
    });
    for (const p of initialPipelines) {
      this.pipelineStatuses.set(p.id, p.status);
    }
    this.pipelinesBaselined = true;

    log(
      `[GitLab Daemon] Initialized state: ${this.seenTodoIds.size} todos, ${this.seenEventIds.size} events, ${this.pipelineStatuses.size} pipelines cached.`,
    );
  }

  async checkTodos() {
    try {
      const todos = await this.client.getTodos({ state: "pending", perPage: 20 });
      for (const todo of todos) {
        if (this.seenTodoIds.has(todo.id)) continue;
        this.rememberSeen(this.seenTodoIds, todo.id);

        const targetType = todo.target_type;
        const targetIid = todo.target?.iid || null;

        const event = {
          category: `To-Do (${todo.action_name})`,
          actionName: todo.action_name,
          author: todo.author?.username || "unknown",
          targetType,
          targetIid,
          mrIid: targetType === "MergeRequest" ? targetIid : null,
          issueIid: targetType === "Issue" ? targetIid : null,
          title: todo.target?.title || todo.body,
          body: todo.body,
          url: todo.target_url,
          raw: todo,
        };

        this.queueEvent(`todo:${todo.id}`, event, () => this.seenTodoIds.delete(todo.id));
      }
      return { success: true, source: "todos" };
    } catch (err) {
      logError(`[GitLab Daemon] Error checking todos: ${err.message}`);
      return { success: false, source: "todos", error: err };
    }
  }

  async checkEvents() {
    try {
      const events = await this.fetchNewProjectEvents();
      for (const ev of events) {
        this.rememberSeen(this.seenEventIds, ev.id);

        if (ev.author_username === this.currentUser?.username) {
          continue;
        }

        let mrIid = null;
        let issueIid = null;
        let targetType = ev.target_type;
        const note = ev.note;

        if (note) {
          if (note.noteable_type === "MergeRequest") {
            mrIid = note.noteable_iid;
            targetType = "MergeRequestComment";
          } else if (note.noteable_type === "Issue") {
            issueIid = note.noteable_iid;
            targetType = "IssueComment";
          }
        } else if (ev.target_type === "MergeRequest") {
          mrIid = ev.target_iid;
        } else if (ev.target_type === "Issue" || ev.target_type === "WorkItem") {
          issueIid = ev.target_iid;
        }

        const body = note?.body || "";
        const myUsername = this.currentUser?.username;
        const mentionsMe = Boolean(
          myUsername && (body.includes(`@${myUsername}`) || body.includes(myUsername)),
        );
        const isMyMr = Boolean(mrIid && this.relevantMrs.has(targetKey(ev.project_id, mrIid)));
        const isMyIssue = Boolean(issueIid && this.relevantIssues.has(targetKey(ev.project_id, issueIid)));

        const isWatched = this.registry
          .list()
          .some(
            (subscription) =>
              (!subscription.projectId || Number(subscription.projectId) === Number(ev.project_id)) &&
              ((subscription.mrIid && Number(subscription.mrIid) === Number(mrIid)) ||
                (subscription.issueIid && Number(subscription.issueIid) === Number(issueIid)) ||
                (subscription.ref && subscription.ref === ev.push_data?.ref) ||
                (subscription.author && subscription.author === ev.author_username)),
          );

        const isMine = isWatched || isMyMr || isMyIssue || mentionsMe;
        if (this.scope === "others" ? isMine : !isMine) {
          continue;
        }

        const event = {
          category: `Project Event (${ev.action_name})`,
          actionName: ev.action_name,
          author: ev.author_username,
          targetType: targetType || ev.action_name,
          targetIid: mrIid || issueIid || ev.target_iid,
          mrIid: mrIid ? Number(mrIid) : null,
          issueIid: issueIid ? Number(issueIid) : null,
          projectId: ev.project_id ?? null,
          ref: ev.push_data?.ref || null,
          title: ev.target_title || ev.push_data?.commit_title || "",
          body:
            this.scope === "others" && body.length > OTHERS_BODY_CHARS
              ? `${body.slice(0, OTHERS_BODY_CHARS)}…`
              : body,
          raw: ev,
        };

        this.queueEvent(`event:${ev.id}`, event, () => this.seenEventIds.delete(ev.id));
      }
      return { success: true, source: "events" };
    } catch (err) {
      logError(`[GitLab Daemon] Error checking project events: ${err.message}`);
      return { success: false, source: "events", error: err };
    }
  }

  async checkPipelines() {
    try {
      const pipelines = await this.client.getPipelines({
        username: this.currentUser?.username || undefined,
        perPage: 20,
      });
      for (const pipe of pipelines) {
        const prevStatus = this.pipelineStatuses.get(pipe.id);
        this.pipelineStatuses.set(pipe.id, pipe.status);

        const finished = FINISHED_PIPELINE_STATUSES.has(pipe.status);
        const changed = prevStatus ? prevStatus !== pipe.status : this.pipelinesBaselined;
        if (!finished || !changed) continue;

        const mrIid = Number(/^refs\/merge-requests\/(\d+)\//.exec(pipe.ref || "")?.[1]) || null;
        const target = mrIid ? `!${mrIid}` : pipe.ref;
        const transition = prevStatus ? `${prevStatus} -> ${pipe.status}` : pipe.status;
        const event = {
          category: `Pipeline Alert (${pipe.status.toUpperCase()})`,
          actionName: `pipeline_${pipe.status}`,
          author: "GitLab CI/CD",
          targetType: "Pipeline",
          targetIid: pipe.id,
          mrIid,
          ref: pipe.ref,
          title: `Pipeline #${pipe.id} for ${target}: ${transition}`,
          url: pipe.web_url,
          raw: pipe,
        };

        this.queueEvent(`pipeline:${pipe.id}:${pipe.status}`, event, () =>
          prevStatus ? this.pipelineStatuses.set(pipe.id, prevStatus) : this.pipelineStatuses.delete(pipe.id),
        );
      }
      this.pipelinesBaselined = true;
      return { success: true, source: "pipelines" };
    } catch (err) {
      logError(`[GitLab Daemon] Error checking pipelines: ${err.message}`);
      return { success: false, source: "pipelines", error: err };
    }
  }

  async handlePollFailure(failures) {
    for (const f of failures) {
      this.failingSourcesThisStreak.add(f.source);
    }

    const result = this.health.recordFailure();
    const summary = failures.map((f) => `${f.source}: ${f.error.message}`).join("; ");
    logError(`[GitLab Daemon] Poll check(s) failing: ${summary}`);
    if (!result.shouldAlert) return;

    const sinceIso = new Date(result.since).toISOString();
    const sources = Array.from(this.failingSourcesThisStreak).join(", ");
    const event = {
      category: "Daemon Health (ALERT)",
      actionName: "daemon_health_alert",
      author: "GitLab Daemon",
      projectPath: "gitlab-daemon",
      targetType: "DaemonHealth",
      title: `GitLab daemon checks failing since ${sinceIso} (${sources}): ${summary}`,
      raw: {
        since: sinceIso,
        failures: failures.map((f) => ({ source: f.source, error: f.error.message })),
      },
    };

    const dispatchResult = await this.dispatcher.dispatchToCoordinator(event);
    const delivered = Boolean(dispatchResult.routed && dispatchResult.delivery?.success);
    if (delivered) {
      this.health.markAlertDelivered();
      log(`[GitLab Daemon] Health ALERT delivered to coordinator (since ${sinceIso}, ${sources})`);
    } else {
      const reason = dispatchResult.delivery?.error || dispatchResult.reason || "unknown delivery failure";
      logError(`[GitLab Daemon] Health ALERT delivery failed, will retry next tick: ${reason}`);
    }
  }

  async handlePollSuccess() {
    const recoveredSources = Array.from(this.failingSourcesThisStreak);
    const result = this.health.recordSuccess();

    if (!result.shouldRecover) {
      this.failingSourcesThisStreak.clear();
      return;
    }

    const nowIso = new Date().toISOString();
    const sources = recoveredSources.join(", ") || "unknown";
    const event = {
      category: "Daemon Health (RECOVERED)",
      actionName: "daemon_health_recovered",
      author: "GitLab Daemon",
      projectPath: "gitlab-daemon",
      targetType: "DaemonHealth",
      title: `GitLab daemon polling recovered at ${nowIso} (previously failing: ${sources})`,
      raw: { recoveredAt: nowIso, previouslyFailing: recoveredSources },
    };

    const dispatchResult = await this.dispatcher.dispatchToCoordinator(event);
    const delivered = Boolean(dispatchResult.routed && dispatchResult.delivery?.success);
    if (delivered) {
      this.health.markRecoveredDelivered();
      this.failingSourcesThisStreak.clear();
      log(`[GitLab Daemon] Health RECOVERED delivered to coordinator (${sources})`);
    } else {
      const reason = dispatchResult.delivery?.error || dispatchResult.reason || "unknown delivery failure";
      logError(
        `[GitLab Daemon] Health RECOVERED delivery failed, will retry next successful tick: ${reason}`,
      );
    }
  }

  async prepare() {
    if (this.running) return true;
    this.running = true;
    this.startedAt = new Date().toISOString();
    if (!this.hasDeliveryTarget()) {
      this.pause();
      this.saveState();
      return true;
    }
    const initialized = await this.initWithRetry();
    if (initialized) {
      this.needsInit = false;
      log(
        `[GitLab Daemon] Event router ready for ${this.scope === "others" ? "other people's events" : "my events"}`,
      );
      this.saveState();
    }
    return initialized;
  }

  async start() {
    if (this.running) return;
    this.running = true;
    this.startedAt = new Date().toISOString();
    if (!(await this.initWithRetry())) return;
    this.needsInit = false;

    const intervalSec = Math.round(this.getEffectiveIntervalMs() / 1000);
    log(
      `[GitLab Daemon] Event router started. Poll interval: ${intervalSec}s (work hours only: ${this.workHoursOnly})`,
    );
    this.saveState();

    const tick = async () => {
      if (!this.running) return;
      try {
        await this.pollOnce();
      } catch (err) {
        logError(`[GitLab Daemon] Unexpected error during poll: ${err.stack || err.message}`);
      }
      if (this.running) {
        this.timer = setTimeout(tick, this.nextDelayMs);
      }
    };

    this.timer = setTimeout(tick, 1000);
  }

  async pollOnce() {
    if (this.workHoursOnly && !isWorkingHours()) {
      log("[GitLab Daemon] Sleeping outside working hours (08:00 - 21:00 Mon-Fri). Will recheck later.");
      if (this.health.resetStreakIfPending()) {
        this.failingSourcesThisStreak.clear();
      }
      this.saveState();
      this.nextDelayMs = 300 * 1000;
      return;
    }

    this.nextDelayMs = this.getEffectiveIntervalMs();

    if (!this.hasDeliveryTarget()) {
      this.pause();
      this.saveState();
      return;
    }
    if (this.needsInit) {
      try {
        await this.init();
      } catch (err) {
        logError(`[GitLab Daemon] Initialization failed, retrying on the next poll: ${err.message}`);
        return;
      }
      this.needsInit = false;
      if (this.paused) {
        this.paused = false;
        log("[GitLab Daemon] An agent can receive events: polling resumed");
      }
      this.lastPollAt = new Date().toISOString();
      this.saveState();
      return;
    }

    let refreshResult = { success: true, source: "relevantTargets" };
    if (Date.now() - this.lastRelevantRefreshAt > 300_000) {
      refreshResult = await this.refreshRelevantItems();
    }

    this.lastPollAt = new Date().toISOString();
    const watchesMine = this.scope !== "others";
    const todosResult = watchesMine ? await this.checkTodos() : { success: true, source: "todos" };
    const eventsResult = await this.checkEvents();
    const pipelinesResult = watchesMine
      ? await this.checkPipelines()
      : { success: true, source: "pipelines" };
    await this.deliverQueuedEvents();
    this.saveState();

    const failures = [refreshResult, todosResult, eventsResult, pipelinesResult].filter(
      (r) => r && !r.success,
    );
    if (failures.length > 0) {
      await this.handlePollFailure(failures);
    } else {
      await this.handlePollSuccess();
    }

    this.nextDelayMs = this.getEffectiveIntervalMs();
  }

  stop() {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.saveState();
    log("[GitLab Daemon] Stopped.");
  }
}
