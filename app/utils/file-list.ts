export function dedupeFiles<T extends { id?: string; path?: string | null }>(
  files: T[],
  options: { keepSamePath?: boolean } = {}
): T[] {
  const seenIds = new Set<string>();
  const seenPaths = new Set<string>();
  const unique: T[] = [];
  for (const file of files) {
    if (file.id) {
      if (seenIds.has(file.id)) continue;
      seenIds.add(file.id);
    }
    if (!options.keepSamePath && file.path) {
      if (seenPaths.has(file.path)) continue;
      seenPaths.add(file.path);
    }
    unique.push(file);
  }
  return unique;
}
