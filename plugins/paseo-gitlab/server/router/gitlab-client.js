import { createGlabFetch } from "../glab.js";
import { loadConfig } from "./config.js";

const REQUEST_TIMEOUT_MS = 30_000;
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const MAX_REDIRECTS = 3;
const ABSOLUTE_URL = /^[a-z][a-z0-9+.-]*:/i;

// The instance-wide /issues and /merge_requests lists no longer accept scope=all; they only list the
// signed-in user's own items, which is all the router asks them for.
function listScope(projectId, { authorUsername, assigneeUsername, reviewerUsername }) {
  if (projectId) return "all";
  if (authorUsername) return "created_by_me";
  if (assigneeUsername) return "assigned_to_me";
  if (reviewerUsername) return "reviews_for_me";
  return null;
}

export class GitLabClient {
  constructor(config, { glabFetch = createGlabFetch() } = {}) {
    this.glabFetch = glabFetch;
    // Without an explicit config the client re-reads it while it has no token, so a router started
    // before the user connects picks the account up once they do.
    this.autoConfig = config === undefined;
    this.applyConfig(config ?? loadConfig());
  }

  applyConfig(config) {
    this.config = config;
    this.host = config.host.replace(/\/+$/, "");
    this.auth = config.auth === "glab" ? "glab" : "token";
    this.token = config.token;
    this.configError = config.configError || null;
    this.defaultProjectId = config.defaultProjectId || null;
  }

  requireProjectId(projectId) {
    const id = projectId || this.defaultProjectId;
    if (!id) {
      throw new Error(
        "Project ID is required. Pass --project <id>, set defaultProjectId in config, or set GITLAB_PROJECT_ID.",
      );
    }
    return id;
  }

  ensureAuth() {
    if (this.auth === "token" && !this.token && this.autoConfig) {
      this.applyConfig(loadConfig());
    }
    if (this.configError) {
      throw new Error(this.configError);
    }
    if (this.auth === "token" && !this.token) {
      throw new Error(
        "GitLab token is not configured. Connect in Settings → GitLab, set GITLAB_TOKEN or GITLAB_AUTH=glab, or add it to the macOS Keychain (service: paseo-gitlab).",
      );
    }
  }

  /** Resolves an endpoint to a URL on the configured host. The token must never leave that host. */
  resolveUrl(endpoint) {
    const base = new URL(`${this.host}/api/v4/`);
    const value = String(endpoint);
    if (ABSOLUTE_URL.test(value) || value.startsWith("//")) {
      let url;
      try {
        url = new URL(value, base);
      } catch {
        throw new Error(`Invalid GitLab API URL: ${value}`);
      }
      if (url.origin !== base.origin) {
        throw new Error(
          `Refusing to send the GitLab token to ${url.origin}: only ${base.origin} is allowed.`,
        );
      }
      return url;
    }
    const url = new URL(value.replace(/^\/+/, ""), base);
    if (url.origin !== base.origin) {
      throw new Error(`Refusing to send the GitLab token to ${url.origin}: only ${base.origin} is allowed.`);
    }
    return url;
  }

  async request(endpoint, { method = "GET", body = null, params = {} } = {}) {
    this.ensureAuth();

    const verb = String(method).toUpperCase();
    if (!METHODS.has(verb)) {
      throw new Error(`Unsupported HTTP method: ${method}`);
    }

    const url = this.resolveUrl(endpoint);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) {
        url.searchParams.set(key, String(value));
      }
    }

    const headers = { Accept: "application/json" };
    if (this.auth === "token") {
      headers["PRIVATE-TOKEN"] = this.token;
    }
    const send = this.auth === "glab" ? this.glabFetch : fetch;

    if (body) {
      headers["Content-Type"] = "application/json";
    }

    // Redirects are followed by hand: fetch keeps custom headers such as PRIVATE-TOKEN on a
    // cross-origin redirect, so each hop is checked against the configured host first.
    let target = url;
    let res;
    for (let hop = 0; ; hop++) {
      res = await send(target, {
        method: verb,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        redirect: "manual",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!location) break;
      if (hop >= MAX_REDIRECTS) {
        throw new Error(`GitLab API error: too many redirects for ${url.pathname}`);
      }
      target = this.resolveUrl(new URL(location, target).href);
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`GitLab API error ${res.status} (${res.statusText}): ${errText}`);
    }

    const contentType = res.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      return await res.json();
    }
    return await res.text();
  }

  async getCurrentUser() {
    return await this.request("user");
  }

  async getTodos({ state = "pending", perPage = 20 } = {}) {
    return await this.request("todos", {
      params: { state, per_page: perPage },
    });
  }

  async markTodoDone(todoId) {
    return await this.request(`todos/${todoId}/mark_as_done`, { method: "POST" });
  }

  async markAllTodosDone() {
    return await this.request("todos/clear", { method: "POST" });
  }

  async getOpenedMergeRequests({
    projectId = this.defaultProjectId,
    authorUsername,
    assigneeUsername,
    reviewerUsername,
    perPage = 50,
  } = {}) {
    const scope = listScope(projectId, { authorUsername, assigneeUsername, reviewerUsername });
    const params = { state: "opened", per_page: perPage, ...(scope ? { scope } : {}) };
    if (authorUsername) params.author_username = authorUsername;
    if (assigneeUsername) params.assignee_username = assigneeUsername;
    if (reviewerUsername) params.reviewer_username = reviewerUsername;
    const path = projectId ? `projects/${encodeURIComponent(projectId)}/merge_requests` : "merge_requests";
    return await this.request(path, { params });
  }

  async getOpenedIssues({
    projectId = this.defaultProjectId,
    authorUsername,
    assigneeUsername,
    perPage = 50,
  } = {}) {
    const scope = listScope(projectId, { authorUsername, assigneeUsername });
    const params = { state: "opened", per_page: perPage, ...(scope ? { scope } : {}) };
    if (authorUsername) params.author_username = authorUsername;
    if (assigneeUsername) params.assignee_username = assigneeUsername;
    const path = projectId ? `projects/${encodeURIComponent(projectId)}/issues` : "issues";
    return await this.request(path, { params });
  }

  async getProjectEvents({ projectId = this.defaultProjectId, after = null, perPage = 20, page = 1 } = {}) {
    const params = { per_page: perPage, page };
    if (after) params.after = after;
    const path = projectId ? `projects/${encodeURIComponent(projectId)}/events` : "events";
    return await this.request(path, { params });
  }

  async getPipelines({
    projectId = this.defaultProjectId,
    scope = null,
    username = null,
    perPage = 10,
  } = {}) {
    const params = { per_page: perPage };
    if (scope) params.scope = scope;
    if (username) params.username = username;
    const path = projectId ? `projects/${encodeURIComponent(projectId)}/pipelines` : "pipelines";
    return await this.request(path, {
      params,
    });
  }

  async getPipeline({ projectId = this.defaultProjectId, pipelineId } = {}) {
    const pid = encodeURIComponent(this.requireProjectId(projectId));
    return await this.request(`projects/${pid}/pipelines/${pipelineId}`);
  }

  async getMergeRequest({ projectId = this.defaultProjectId, mrIid } = {}) {
    const pid = encodeURIComponent(this.requireProjectId(projectId));
    return await this.request(`projects/${pid}/merge_requests/${mrIid}`);
  }

  async getMergeRequestNotes({ projectId = this.defaultProjectId, mrIid, perPage = 20 } = {}) {
    const pid = encodeURIComponent(this.requireProjectId(projectId));
    return await this.request(`projects/${pid}/merge_requests/${mrIid}/notes`, {
      params: { per_page: perPage, sort: "desc" },
    });
  }

  async createMergeRequestNote({ projectId = this.defaultProjectId, mrIid, body } = {}) {
    const pid = encodeURIComponent(this.requireProjectId(projectId));
    return await this.request(`projects/${pid}/merge_requests/${mrIid}/notes`, {
      method: "POST",
      body: { body },
    });
  }

  async getIssue({ projectId = this.defaultProjectId, issueIid } = {}) {
    const pid = encodeURIComponent(this.requireProjectId(projectId));
    return await this.request(`projects/${pid}/issues/${issueIid}`);
  }

  async getIssueNotes({ projectId = this.defaultProjectId, issueIid, perPage = 20 } = {}) {
    const pid = encodeURIComponent(this.requireProjectId(projectId));
    return await this.request(`projects/${pid}/issues/${issueIid}/notes`, {
      params: { per_page: perPage, sort: "desc" },
    });
  }

  async createIssueNote({ projectId = this.defaultProjectId, issueIid, body } = {}) {
    const pid = encodeURIComponent(this.requireProjectId(projectId));
    return await this.request(`projects/${pid}/issues/${issueIid}/notes`, {
      method: "POST",
      body: { body },
    });
  }

  async call(endpoint, { method = "GET", params = {}, body = null } = {}) {
    return await this.request(endpoint, { method, params, body });
  }
}
