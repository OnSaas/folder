import { hashPassword } from "../utils/password";
import { SCHEMA_VERSION, type DavCredential, type McpKey, type UserRecord, type LocaleCode } from "../storage/types";
import { keys } from "../storage/keys";
import { delKey, getJson, setJson } from "../storage/kv";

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

function hasLegacyDavFields(user: UserRecord) {
  return "davPassword" in user || "davPasswordHash" in user;
}

async function normalizeDav(user: UserRecord): Promise<UserRecord> {
  if (!hasLegacyDavFields(user)) return user;
  const { davPassword, davPasswordHash, ...record } = user;
  if (record.davCredentials) return record;
  const hash = davPassword ? await hashPassword(davPassword) : davPasswordHash;
  return {
    ...record,
    davCredentials: hash ? [{
      id: "default",
      note: "",
      createdAt: user.updatedAt,
      enabled: true,
      hash,
    }] : [],
  };
}

export const userRepository = {
  async get(id: string): Promise<UserRecord | null> {
    return getJson<UserRecord>(keys.user(id));
  },

  async getByDavUsername(username: string): Promise<UserRecord | null> {
    const direct = await userRepository.get(username);
    if (direct) return direct;
    const id = await getJson<string>(keys.davUser(username));
    const indexed = id ? await userRepository.get(id) : null;
    return indexed?.davUsername?.toLowerCase() === username.toLowerCase() ? indexed : null;
  },

  async create(
    data: Omit<UserRecord, "schemaVersion" | "updatedAt" | "davPassword" | "davPasswordHash"> & { updatedAt?: number }
  ): Promise<UserRecord> {
    const now = Date.now();
    const record: UserRecord = {
      schemaVersion: SCHEMA_VERSION,
      id: data.id,
      name: data.name,
      locale: data.locale ?? null,
      davUsername: data.davUsername ?? null,
      ...(data.davCredentials && { davCredentials: data.davCredentials }),
      createdAt: data.createdAt,
      updatedAt: data.updatedAt ?? now,
    };
    await setJson(keys.user(record.id), record);
    if (record.davUsername) {
      await setJson(keys.davUser(record.davUsername), record.id);
    }
    return record;
  },

  async update(record: UserRecord, previous?: UserRecord | null): Promise<UserRecord> {
    const before = previous ?? (await userRepository.get(record.id));
    const next = { ...record, schemaVersion: SCHEMA_VERSION, updatedAt: Date.now() };
    await setJson(keys.user(next.id), next);
    if (before?.davUsername && before.davUsername !== next.davUsername) {
      await delKey(keys.davUser(before.davUsername));
    }
    if (next.davUsername && next.davUsername !== before?.davUsername) {
      await setJson(keys.davUser(next.davUsername), next.id);
    }
    return next;
  },

  async setLocale(id: string, locale: LocaleCode): Promise<UserRecord | null> {
    return withUserUpdate(id, async () => {
      const user = await userRepository.get(id);
      if (!user || user.locale === locale) return user;
      return userRepository.update(await normalizeDav({ ...user, locale }), user);
    });
  },

  async migrateDav(user: UserRecord): Promise<UserRecord | null> {
    if (!hasLegacyDavFields(user)) return user;
    return withUserUpdate(user.id, async () => {
      const current = await userRepository.get(user.id);
      if (!current || !hasLegacyDavFields(current)) return current;
      return userRepository.update(await normalizeDav(current), current);
    });
  },

  async changeMcpKeys(id: string, change: (keys: McpKey[]) => McpKey[]): Promise<UserRecord | null> {
    return withUserUpdate(id, async () => {
      const user = await userRepository.get(id);
      if (!user) return null;
      const keys = user.mcpKeys ?? [];
      const next = change(keys);
      return next === keys ? user : userRepository.update({ ...user, mcpKeys: next }, user);
    });
  },

  async changeDavCredentials(
    id: string,
    change: (credentials: DavCredential[]) => DavCredential[]
  ): Promise<UserRecord | null> {
    return withUserUpdate(id, async () => {
      const user = await userRepository.get(id);
      if (!user) return null;
      const normalized = await normalizeDav(user);
      const credentials = normalized.davCredentials ?? [];
      const next = change(credentials);
      if (next === credentials && normalized === user) return user;
      return userRepository.update({ ...normalized, davCredentials: next }, user);
    });
  },
};
