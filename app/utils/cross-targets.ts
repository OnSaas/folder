export function selectableStorageTargets<
  T extends { id: string; enabled?: boolean; readOnly?: boolean },
>(storages: T[], sourceId: string) {
  return storages.filter(
    (item) => item.id !== sourceId && item.enabled !== false && !item.readOnly
  );
}
