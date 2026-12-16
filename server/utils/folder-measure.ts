export type FolderNode = {
  id: string;
  type: string;
  size?: number | null;
  deletedAt?: number | null;
};

export type FolderMeasure = {
  count: number;
  folderBytes: number | null;
};

export const FOLDER_MEASURE_BUDGET = 300;

export async function measureFolderTree(
  rootId: string,
  listChildren: (id: string) => Promise<FolderNode[]>,
  budget = FOLDER_MEASURE_BUDGET
): Promise<FolderMeasure> {
  const live = (nodes: FolderNode[]) => nodes.filter((node) => !node.deletedAt);
  const direct = live(await listChildren(rootId));
  let remaining = budget - direct.length;
  let bytes = 0;
  let complete = remaining >= 0;

  async function walk(nodes: FolderNode[]) {
    for (const node of nodes) {
      if (!complete) return;
      if (node.type !== "folder") {
        bytes += node.size || 0;
        continue;
      }
      const kids = live(await listChildren(node.id));
      remaining -= kids.length;
      if (remaining < 0) {
        complete = false;
        return;
      }
      await walk(kids);
    }
  }

  if (complete) await walk(direct);
  return { count: direct.length, folderBytes: complete ? bytes : null };
}

export function measureTrashFolder(
  folderPath: string,
  rows: { path: string; type: string; size?: number | null }[]
): FolderMeasure {
  const base = folderPath.replace(/\/+$/, "");
  const prefix = `${base}/`;
  const under = rows.filter((row) => row.path === base || row.path.startsWith(prefix));
  const direct = under.filter((row) => {
    if (row.path === base) return false;
    const rest = row.path.slice(prefix.length);
    return rest.length > 0 && !rest.includes("/");
  });
  const bytes = under
    .filter((row) => row.path !== base && row.type !== "folder")
    .reduce((sum, row) => sum + (row.size || 0), 0);
  return { count: direct.length, folderBytes: bytes };
}
