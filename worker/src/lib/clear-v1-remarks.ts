import { getCache, setCache } from "./db";
import { V1_ORACLE } from "@shared/lib/clear-v1-config";

/**
 * Redemption price changes, and what each did to the reserves' share prices.
 *
 * A reserve values its holdings at the oracle's redemption prices. When one is changed, the share
 * price moves in the same block with no token moving: Base was all in USDT when USDT went from
 * 0.9994 to 0.9990 on 16 Dec 2026, and its share price lost 4 bp. That is no fee and no trade, so
 * it is measured on its own: each reserve's share price the block before the change and at it.
 * A swap landing in the change's block is counted with it, a fraction of a basis point at most.
 */

export const REMARKS_CACHE_KEY = "clear-v1-remarks";
/** Archive reads are slow: history fills over a few ticks, newest change first. */
export const MAX_REMARKS_PER_TICK = 4;

// ClearOracleRedemptionPriceChanged(address,uint256). The events cron stores the log undecoded,
// so its topic is matched in args_json. instr, not LIKE: D1 caps a LIKE pattern at 50 bytes.
const REDEMPTION_PRICE_CHANGED = "0xc472539e5848c8a6245a9ad0266104c1ce877cc6eef8eb3990ec108fe5de0952";
const CHANGES_SQL =
  `SELECT DISTINCT block_number, date FROM clear_v1_events
   WHERE kind = 'admin' AND contract = ? AND instr(args_json, ?) > 0`;

export interface V1Remark {
  block: number;
  date: string;
  /**
   * Per reserve, its share price the block before the change and at it; null for a reserve the
   * chain could not price at either block. null in all while the change is unread.
   */
  prices: Record<string, [number, number] | null> | null;
}

/** Every reserve's share price at the end of a block; null where it cannot be read. */
export type SharePriceReader = (block: number) => Promise<Record<string, number | null>>;

export async function loadRemarks(db: D1Database): Promise<V1Remark[]> {
  const row = await getCache(db, REMARKS_CACHE_KEY);
  const parsed: unknown = row ? JSON.parse(row.value) : [];
  return Array.isArray(parsed) ? (parsed as V1Remark[]) : [];
}

/**
 * List every indexed redemption price change and read the ones not read yet. A read that throws
 * leaves its change unread for the next tick; a reserve the chain cannot price stays unknown.
 */
export async function syncRemarks(db: D1Database, read: SharePriceReader): Promise<void> {
  const changes = await db.prepare(CHANGES_SQL).bind(V1_ORACLE, REDEMPTION_PRICE_CHANGED)
    .all<{ block_number: number; date: string }>();
  const stored = await loadRemarks(db);
  const byBlock = new Map(stored.map((r) => [r.block, { ...r }]));
  for (const c of changes.results) {
    if (!byBlock.has(c.block_number)) byBlock.set(c.block_number, { block: c.block_number, date: c.date, prices: null });
  }
  const remarks = [...byBlock.values()].sort((a, b) => a.block - b.block);

  for (const r of remarks.filter((x) => x.prices === null).slice(-MAX_REMARKS_PER_TICK)) {
    try {
      const before = await read(r.block - 1);
      const after = await read(r.block);
      r.prices = Object.fromEntries(Object.keys(after).map((reserve): [string, [number, number] | null] => {
        const a = before[reserve] ?? null;
        const b = after[reserve];
        return [reserve, a !== null && b !== null ? [a, b] : null];
      }));
    } catch (e) {
      console.warn(`[clear-v1-remarks] block ${r.block} not read: ${e instanceof Error ? e.message : e}`);
    }
  }

  const next = JSON.stringify(remarks);
  if (next !== JSON.stringify(stored)) await setCache(db, REMARKS_CACHE_KEY, next);
}

/** A reserve's share price after each change over the one before; null where it is not known. */
export const remarkRatios = (remarks: V1Remark[], reserve: string): { date: string; ratio: number | null }[] =>
  remarks.map((r) => {
    const p = r.prices?.[reserve];
    return { date: r.date, ratio: p && p[0] > 0 ? p[1] / p[0] : null };
  });
