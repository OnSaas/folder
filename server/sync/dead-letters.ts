import { cloudflareEnv, getD1Binding } from "./runtime";
import { sendSyncMessage, type SyncQueueMessageLike } from "./queue";

export function isDeadLetterQueue(name?: string) {
  return name === (cloudflareEnv()?.SYNC_QUEUE_DLQ_NAME || "folder-sync-dlq");
}

export async function saveDeadLetter(message: SyncQueueMessageLike) {
  const db = getD1Binding();
  if (!db || !message.id) throw new Error("Missing dead-letter storage or message ID");
  const body = message.body as { type?: unknown; runId?: unknown } | null;
  const runId = (body?.type === "batch" || body?.type === "scan") && typeof body.runId === "string"
    ? body.runId : null;
  await db.prepare(`INSERT INTO sync_dead_letters (id, run_id, created_at)
    VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING`).bind(message.id, runId, Date.now()).run();
}

const eligibleRun = `SELECT r.id FROM sync_runs r
  JOIN sync_jobs j ON j.id = r.job_id
  JOIN sync_job_configurations c ON c.id = j.id
  WHERE r.id = sync_dead_letters.run_id AND r.trigger != 'immediate'
    AND r.status IN ('queued', 'running') AND r.stop_requested IS NULL
    AND j.enabled = 1 AND j.paused_reason IS NULL AND r.job_configuration = c.config
    AND r.id = (SELECT id FROM sync_runs WHERE job_id = j.id ORDER BY started_at DESC, id DESC LIMIT 1)`;

export async function eligibleReplayRun(id: string) {
  const db = getD1Binding();
  return db?.prepare(`SELECT run_id FROM sync_dead_letters
    WHERE id = ? AND replay_requested_at IS NOT NULL AND EXISTS (${eligibleRun})`)
    .bind(id).first<{ run_id: string }>();
}

export async function requestDeadLetterReplay(id: string) {
  const db = getD1Binding();
  if (!db) return "unavailable";
  const record = await db.prepare(`SELECT replayed_at FROM sync_dead_letters WHERE id = ?`)
    .bind(id).first<{ replayed_at: number | null }>();
  if (!record) return "missing";
  if (record.replayed_at !== null) return "sent";
  const requested = await db.prepare(`UPDATE sync_dead_letters
    SET replay_requested_at = COALESCE(replay_requested_at, ?)
    WHERE id = ? AND replayed_at IS NULL AND EXISTS (${eligibleRun}) RETURNING id`)
    .bind(Date.now(), id).first();
  if (!requested) {
    const current = await db.prepare("SELECT replayed_at FROM sync_dead_letters WHERE id = ?")
      .bind(id).first<{ replayed_at: number | null }>();
    return current?.replayed_at != null ? "sent" : "conflict";
  }
  return await sendDeadLetterReplay(id) ? "sent" : "pending";
}

async function sendDeadLetterReplay(id: string) {
  const db = getD1Binding();
  if (!db) return false;
  const now = Date.now();
  const until = now + 60_000;
  const claimed = await db.prepare(`UPDATE sync_dead_letters SET replay_claim_until = ? WHERE id = ?
    AND replay_requested_at IS NOT NULL AND replayed_at IS NULL AND replay_claim_until <= ?
    AND EXISTS (${eligibleRun}) RETURNING run_id`)
    .bind(until, id, now).first<{ run_id: string }>();
  if (!claimed) return false;
  try {
    if (!await sendSyncMessage({ type: "scan", runId: claimed.run_id, replayId: id })) return false;
    await db.prepare("UPDATE sync_dead_letters SET replayed_at = ? WHERE id = ? AND replay_claim_until = ?")
      .bind(Date.now(), id, until).run();
    return true;
  } catch (error) {
    console.warn("Dead-letter replay delayed", id, error instanceof Error ? error.name : "error");
    return false;
  } finally {
    await db.prepare("UPDATE sync_dead_letters SET replay_claim_until = 0 WHERE id = ? AND replay_claim_until = ?")
      .bind(id, until).run();
  }
}

export async function recoverDeadLetterReplays() {
  const db = getD1Binding();
  if (!db) return;
  const pending = await db.prepare(`SELECT id FROM sync_dead_letters WHERE replayed_at IS NULL
    AND replay_requested_at IS NOT NULL AND replay_claim_until <= ? AND EXISTS (${eligibleRun})
    ORDER BY replay_requested_at LIMIT 10`).bind(Date.now()).all<{ id: string }>();
  for (const row of pending.results ?? []) await sendDeadLetterReplay(row.id);
}
