import { trashTree } from "../../shared/utils/autoclean";

export type RestoreNode = {
  id: string;
  path: string;
  parentId: string;
  type: string;
  deletedAt?: number | null;
  trashBatchId?: string | null;
  trashReason?: "retention" | null;
  bucketName: string;
};

export type RestorePlan =
  | { ok: true; orderedIds: string[] }
  | { ok: false; error: "conflict" };

// Picks the trashed records a restore should bring back: the request, every
// trashed descendant of a requested folder, and trashed ancestors so the item
// is visible again. Live path clashes and two items with the same path abort
// the whole plan before anything is written.
export function planRestore(input: {
  bucketName: string;
  requestedIds: string[];
  records: readonly RestoreNode[];
  trash: readonly RestoreNode[];
  livePaths: ReadonlySet<string>;
}): RestorePlan {
  const byId = new Map(input.records.map((node) => [node.id, node]));
  const selected = new Map<string, RestoreNode>();

  const add = (node: RestoreNode | undefined) => {
    if (!node || node.bucketName !== input.bucketName || !node.deletedAt) return;
    selected.set(node.id, node);
  };

  for (const id of input.requestedIds) {
    const node = byId.get(id);
    if (!node) continue;
    add(node);
    if (node.type === "folder" && node.deletedAt) {
      for (const item of trashTree(node, input.trash.filter(item => item.bucketName === input.bucketName))) add(item);
    }
    let parentId = node.parentId;
    const seen = new Set<string>();
    while (parentId && parentId !== "root" && !seen.has(parentId)) {
      seen.add(parentId);
      const parent = byId.get(parentId);
      if (!parent?.deletedAt) break;
      add(parent);
      parentId = parent.parentId;
    }
  }

  const paths = new Set<string>();
  for (const node of selected.values()) {
    if (paths.has(node.path) || input.livePaths.has(node.path)) {
      return { ok: false, error: "conflict" };
    }
    paths.add(node.path);
  }

  const orderedIds = [...selected.values()]
    .sort((a, b) => {
      const depth = a.path.split("/").length - b.path.split("/").length;
      return depth || a.path.localeCompare(b.path);
    })
    .map((node) => node.id);

  return { ok: true, orderedIds };
}
