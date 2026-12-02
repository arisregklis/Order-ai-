import type { Config } from './env';
import { iso } from './util';

/** Scheduled job, every minute (7.4). Every order status change also sets updated_at. */
export async function runScheduled(db: D1Database, cfg: Config, now: Date) {
  const n = iso(now);
  const ago = (sec: number) => iso(new Date(now.getTime() - sec * 1000));
  const res = await db.batch([
    db.prepare(`UPDATE orders SET status = 'unanswered', updated_at = ? WHERE status = 'sent' AND sent_at <= ?`).bind(n, ago(cfg.acceptTimeoutSec)),
    db
      .prepare(`UPDATE orders SET status = 'missed', updated_at = ?, decided_at = ? WHERE status IN ('sent','unanswered') AND sent_at <= ?`)
      .bind(n, n, ago(cfg.unansweredCloseSec)),
    db
      .prepare(`UPDATE drafts SET status = 'expired', version = version + 1, updated_at = ? WHERE status = 'open' AND updated_at <= ?`)
      .bind(n, ago(cfg.draftTtlMin * 60)),
    db
      .prepare(`DELETE FROM draft_lines WHERE draft_id IN (SELECT id FROM drafts WHERE status != 'open' AND updated_at <= ?)`)
      .bind(ago(cfg.draftKeepHours * 3600)),
    db.prepare(`DELETE FROM drafts WHERE status != 'open' AND updated_at <= ?`).bind(ago(cfg.draftKeepHours * 3600)),
    db
      .prepare(`UPDATE orders SET transcript = NULL WHERE transcript IS NOT NULL AND sent_at <= ?`)
      .bind(ago(cfg.transcriptRetentionDays * 86400)),
    db.prepare(`DELETE FROM rate_limits WHERE expires_at <= ?`).bind(n),
  ]);
  return {
    unanswered: res[0].meta.changes,
    missed: res[1].meta.changes,
    expired_drafts: res[2].meta.changes,
    deleted_drafts: res[4].meta.changes,
    transcripts_cleared: res[5].meta.changes,
    rate_limits_deleted: res[6].meta.changes,
  };
}
