import { hashPassword } from "../utils/password";
import { SCHEMA_VERSION, type DavCredential, type McpKey, type UserRecord, type LocaleCode } from "../storage/types";
import { keys } from "../storage/keys";
import { delKey, getJson, getList, setJson } from "../storage/kv";

// Keep read-modify-write operations for the same user ordered within an isolate.
const pendingUpdates = new Map<string, Promise<unknown>>();

async function withUserUpdate<T>(id: string, update: () => Promise<T>): Promise<T> {
  const operation = (pendingUpdates.get(id) ?? Promise.resolve()).catch(() => {}).then(update);
  pendingUpdates.set(id, operation);
  try {
    return await operation;
  } finally {
    if (pendingUpdates.get(id) === operation) pendingUpdates.delete(id);
  }
}

type CredentialKind = "mcp" | "dav";
type Credential = McpKey | DavCredential;

function credentialPrefix(userId: string, kind: CredentialKind) {
  return `credential:${encodeURIComponent(userId)}:${kind}:`;
}

function credentialKey(prefix: string, id: string) {
  return prefix + encodeURIComponent(id);
}

function indexKey(userId: string, kind: CredentialKind) {
  return `credential-index:${encodeURIComponent(userId)}:${kind}`;
}

async function writeCredentialIndex(userId: string, kind: CredentialKind, rows: Credential[], removed: Iterable<string>) {
  const key = indexKey(userId, kind);
  // Re-read after the change to retain additions visible since our snapshot.
  const current = await getJson<string[]>(key);
  const ids = new Set([...(Array.isArray(current) ? current : []), ...rows.map(row => row.id)]);
  for (const id of removed) ids.delete(id);
  if (!Array.isArray(current) || ids.size !== current.length || current.some(id => !ids.has(id))) {
    await setJson(key, [...ids]);
  }
}

async function readCredentials<T extends Credential>(
  userId: string,
  kind: CredentialKind,
  legacy: T[],
  legacyDefault?: () => Promise<T>,
) {
  const prefix = credentialPrefix(userId, kind);
  const old = new Map(legacy.map(row => [row.id, row]));
  const known = new Set([...old.keys(), ...await getList(indexKey(userId, kind))]);
  if (legacyDefault) known.add("default");
  let fallback: T | undefined;
  const rows = await Promise.all([...known].map(async id => {
    const key = credentialKey(prefix, id);
    const [record, revoked, enabled] = await Promise.all([
      getJson<T>(key),
      getJson<boolean>(`revoked:${key}`),
      getJson<boolean>(`enabled:${key}`),
    ]);
    if (revoked) return null;
    const row = record ?? old.get(id);
    if (row) return enabled === null ? row : { ...row, enabled };
    if (id === "default" && legacyDefault) {
      const defaultRow = await legacyDefault();
      fallback = enabled === null ? defaultRow : { ...defaultRow, enabled };
    }
    return null;
  }));
  const credentials = rows.filter((row): row is NonNullable<typeof row> => row !== null)
    .sort((a, b) => a.createdAt - b.createdAt);
  return fallback ? [fallback, ...credentials] : credentials;
}

async function changeCredentials<T extends Credential>(
  userId: string,
  kind: CredentialKind,
  rows: T[],
  change: (rows: T[]) => T[],
) {
  const next = change(rows);
  if (next === rows) return rows;
  const prefix = credentialPrefix(userId, kind);
  const before = new Map(rows.map(row => [row.id, row]));
  for (const row of next) {
    const prior = before.get(row.id);
    const key = credentialKey(prefix, row.id);
    if (prior !== row) {
      // State updates are separate so an unrelated credential edit cannot
      // reactivate a password from a stale snapshot.
      if (prior && prior.enabled !== row.enabled) await setJson(`enabled:${key}`, row.enabled);
      const stored = prior ? { ...row, enabled: prior.enabled } : row;
      if (!prior || Object.keys(stored).some(field => stored[field as keyof T] !== prior[field as keyof T]) ||
          Object.keys(stored).length !== Object.keys(prior).length) {
        await setJson(key, stored);
      }
    }
    before.delete(row.id);
  }
  for (const id of before.keys()) {
    const key = credentialKey(prefix, id);
    // Keep deletion separate from editable metadata, including across isolates.
    await setJson(`revoked:${key}`, true);
    await delKey(key);
  }
  await writeCredentialIndex(userId, kind, next, before.keys());
  return next;
}

async function getProfile(id: string) {
  return getJson<UserRecord>(keys.user(id));
}

function profileFields(user: UserRecord) {
  const { davPassword, davPasswordHash, davCredentials, mcpKeys, ...profile } = user;
  return { profile, davPassword, davPasswordHash, davCredentials, mcpKeys };
}

function readMcp(user: UserRecord) {
  return readCredentials(user.id, "mcp", user.mcpKeys ?? []);
}

function readDav(user: UserRecord) {
  const { davCredentials, davPassword, davPasswordHash } = user;
  const legacyDefault = !davCredentials && (davPassword || davPasswordHash)
    ? async (): Promise<DavCredential> => ({
      id: "default",
      note: "",
      createdAt: user.updatedAt,
      enabled: true,
      hash: davPassword ? await hashPassword(davPassword) : davPasswordHash,
    })
    : undefined;
  return readCredentials(user.id, "dav", davCredentials ?? [], legacyDefault);
}

export const userRepository = {
  async getProfile(id: string): Promise<UserRecord | null> {
    const user = await getProfile(id);
    return user && profileFields(user).profile;
  },

  async getMcpUser(id: string): Promise<UserRecord | null> {
    const user = await getProfile(id);
    return user && { ...profileFields(user).profile, mcpKeys: await readMcp(user) };
  },

  async getDavUser(id: string): Promise<UserRecord | null> {
    const user = await getProfile(id);
    return user && { ...profileFields(user).profile, davCredentials: await readDav(user) };
  },

  async get(id: string): Promise<UserRecord | null> {
    const user = await getProfile(id);
    if (!user) return null;
    const [mcpKeys, davCredentials] = await Promise.all([readMcp(user), readDav(user)]);
    return { ...profileFields(user).profile, mcpKeys, davCredentials };
  },

  async create(
    data: Omit<UserRecord, "schemaVersion" | "updatedAt" | "davPassword" | "davPasswordHash" | "davUsername"> & { updatedAt?: number }
  ): Promise<UserRecord> {
    const now = Date.now();
    const record: UserRecord = {
      schemaVersion: SCHEMA_VERSION,
      id: data.id,
      name: data.name,
      locale: data.locale ?? null,
      createdAt: data.createdAt,
      updatedAt: data.updatedAt ?? now,
    };
    return withUserUpdate(record.id, async () => {
      await setJson(keys.user(record.id), record);
      const { davCredentials, mcpKeys } = data;
      if (davCredentials?.length) {
        await changeCredentials(record.id, "dav", [], () => davCredentials);
      }
      if (mcpKeys?.length) {
        await changeCredentials(record.id, "mcp", [], () => mcpKeys);
      }
      return record;
    });
  },

  async update(record: UserRecord): Promise<UserRecord> {
    const stored = await getProfile(record.id);
    const next: UserRecord = {
      ...stored,
      id: record.id,
      name: record.name,
      locale: record.locale,
      davUsername: record.davUsername,
      createdAt: record.createdAt,
      schemaVersion: SCHEMA_VERSION,
      updatedAt: Date.now(),
    };
    await setJson(keys.user(next.id), next);
    return profileFields(next).profile;
  },

  async setLocale(id: string, locale: LocaleCode): Promise<UserRecord | null> {
    return withUserUpdate(id, async () => {
      const user = await getProfile(id);
      if (!user || user.locale === locale) return user && profileFields(user).profile;
      return userRepository.update({ ...user, locale });
    });
  },

  async changeMcpKeys(id: string, change: (keys: McpKey[]) => McpKey[]): Promise<UserRecord | null> {
    return withUserUpdate(id, async () => {
      const user = await userRepository.getMcpUser(id);
      if (!user) return null;
      const mcpKeys = await changeCredentials(id, "mcp", user.mcpKeys ?? [], change);
      return { ...user, mcpKeys };
    });
  },

  async changeDavCredentials(
    id: string,
    change: (credentials: DavCredential[]) => DavCredential[]
  ): Promise<UserRecord | null> {
    return withUserUpdate(id, async () => {
      const user = await userRepository.getDavUser(id);
      if (!user) return null;
      const davCredentials = await changeCredentials(id, "dav", user.davCredentials ?? [], change);
      return { ...user, davCredentials };
    });
  },
};
