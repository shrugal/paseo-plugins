import type { ItemRef } from "../shared/contract";

const ITEM_KEY = /^(issue|mr):([^:]+):(\d+)$/;

export function itemKey(ref: ItemRef): string {
  return `${ref.kind}:${ref.projectPath}:${ref.iid}`;
}

export function itemFromKey(key: string): ItemRef | null {
  const [, kind, projectPath, iid] = ITEM_KEY.exec(key) ?? [];
  return kind && projectPath && iid ? { kind: kind as ItemRef["kind"], projectPath, iid } : null;
}
