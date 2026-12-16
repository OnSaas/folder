import { keys } from "../storage/keys";
import { getJson, setJson } from "../storage/kv";
import { chooseStoredSyncDefaults, parseSyncDefaults, type SyncDefaults } from "./sync-defaults";

export async function readSyncDefaults(): Promise<SyncDefaults> {
  const current = await getJson(keys.syncDefaults());
  const legacy = parseSyncDefaults(current) ? undefined : await getJson(keys.backupDefaults());
  const chosen = chooseStoredSyncDefaults(current, legacy);
  if (chosen.migrate) await setJson(keys.syncDefaults(), chosen.migrate);
  return chosen.value;
}

export async function saveSyncDefaults(body: unknown): Promise<SyncDefaults | null> {
  const next = parseSyncDefaults(body);
  if (!next) return null;
  await setJson(keys.syncDefaults(), next);
  return next;
}
