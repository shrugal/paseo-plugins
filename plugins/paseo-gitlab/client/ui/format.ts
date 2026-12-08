import type { PluginTheme } from "@getpaseo/plugin";
import type { LogLine } from "../../shared/contract";

export function timeAgo(iso: string, nowMs: number = Date.now()): string {
  const minutes = Math.max(0, Math.floor((nowMs - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) {
    return "now";
  }
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  if (days < 30) {
    return `${days}d`;
  }
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function shortReference(reference: string): string {
  const match = reference.match(/^(?:.*\/)?([^/]+)([#!]\d+)$/);
  return match ? `${match[1]} ${match[2]}` : reference;
}

const RUNNING = new Set([
  "RUNNING",
  "PENDING",
  "PREPARING",
  "CREATED",
  "WAITING_FOR_RESOURCE",
  "WAITING_FOR_CALLBACK",
  "SCHEDULED",
]);

export function pipelineColor(status: string | null, theme: PluginTheme): string | null {
  if (!status) {
    return null;
  }
  if (status === "SUCCESS") {
    return theme.colors.statusSuccess;
  }
  if (status === "FAILED") {
    return theme.colors.statusDanger;
  }
  if (RUNNING.has(status)) {
    return theme.colors.statusWarning;
  }
  return theme.colors.foregroundMuted;
}

export function humanize(value: string): string {
  const words = value.toLowerCase().replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const MERGE_STATUS: Record<string, string> = {
  MERGEABLE: "Ready to merge",
  CONFLICT: "Has conflicts",
  DRAFT_STATUS: "Draft",
  CI_MUST_PASS: "Pipeline must pass",
  CI_STILL_RUNNING: "Pipeline running",
  DISCUSSIONS_NOT_RESOLVED: "Unresolved threads",
  NOT_APPROVED: "Needs approval",
  BLOCKED_STATUS: "Blocked by another MR",
  NEED_REBASE: "Needs rebase",
  NOT_OPEN: "Not open",
  UNCHECKED: "Checking…",
  CHECKING: "Checking…",
  JIRA_ASSOCIATION_MISSING: "Missing Jira issue",
  REQUESTED_CHANGES: "Changes requested",
};

export function mergeStatusLabel(status: string | null): string | null {
  return status ? (MERGE_STATUS[status] ?? humanize(status)) : null;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return (
    ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "")).toUpperCase() ||
    "?"
  );
}

export function isActive(status: string | null | undefined): boolean {
  return status != null && RUNNING.has(status.toUpperCase());
}

export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  return minutes > 0 ? `${minutes}m ${rest}s` : `${rest}s`;
}

export function shortSha(sha: string): string | null {
  return sha ? sha.slice(0, 8) : null;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const kilobytes = bytes / 1024;
  return kilobytes < 1024 ? `${Math.round(kilobytes)} KB` : `${(kilobytes / 1024).toFixed(1)} MB`;
}

function parentPath(path: string): string | null {
  const slash = path.lastIndexOf("/");
  return slash > 0 ? path.slice(0, slash).toLowerCase() : null;
}

export function relativeReference(issue: { projectPath: string; iid: string }, from: string): string {
  if (issue.projectPath.toLowerCase() === from.toLowerCase()) {
    return `#${issue.iid}`;
  }
  const group = parentPath(issue.projectPath);
  return group && group === parentPath(from)
    ? `${issue.projectPath.slice(group.length + 1)}#${issue.iid}`
    : `${issue.projectPath}#${issue.iid}`;
}

export function logText(lines: LogLine[]): string {
  return lines.map((line) => line.segments.map((segment) => segment.text).join("")).join("\n");
}

export function fittingCount(widths: (number | undefined)[], available: number, gap: number): number {
  let used = 0;
  let count = 0;
  for (const width of widths) {
    if (width === undefined) {
      break;
    }
    used += (count > 0 ? gap : 0) + width;
    if (used > available + 0.5) {
      break;
    }
    count += 1;
  }
  return count;
}
