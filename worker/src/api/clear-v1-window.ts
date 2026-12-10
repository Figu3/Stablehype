import { computeFeeBypass, computeRevenue, computeVolume, type BlpPrices, type MetricEvent } from "../lib/clear-v1-metrics";
import { loadRegistry } from "../lib/clear-v1-registry";
import { loadMm, mmWindow } from "../lib/seve-mm";
import { SEVE_SAFES } from "@shared/lib/clear-v1-config";

const MAX_SPAN_S = 7 * 86_400;
const EVENTS_CRON_JOB = "sync-clear-v1-events";

type Row = MetricEvent & { actor: string | null; tx_from: string | null; timestamp: number };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "public, s-maxage=60, max-age=60" },
  });

/** Volume, revenue and MM take for one [from, to) time window, with the dashboard's own math. */
export async function handleClearV1Window(db: D1Database, url: URL): Promise<Response> {
  const from = Number(url.searchParams.get("from"));
  const to = Number(url.searchParams.get("to"));
  if (!Number.isInteger(from) || !Number.isInteger(to) || to <= from || to - from > MAX_SPAN_S) {
    return json({ error: "from and to must be unix seconds, from < to, span <= 7 days" }, 400);
  }
  try {
    const { registry } = await loadRegistry(db);
    const [priceRows, eventRows, synced, mmInputs] = await Promise.all([
      db.prepare("SELECT date, blp_redemption_price p FROM clear_v1_snapshots WHERE blp_redemption_price IS NOT NULL")
        .all<{ date: string; p: number }>(),
      db.prepare(
        `SELECT tx_hash, timestamp, date, contract, kind, actor, tx_from, token_in, token_out, amount_in_raw,
                amount_out_raw, volume_token, volume_units, fee_token, fee_treasury_units, fee_lp_units, fee_trader_units
         FROM clear_v1_events
         WHERE timestamp >= ? AND timestamp < ?
           AND kind IN ('swap','rebalance','flash_loan','deposit','withdraw')`,
      ).bind(from, to).all<Row>(),
      db.prepare("SELECT last_success FROM cron_health WHERE job_name = ?")
        .bind(EVENTS_CRON_JOB).first<{ last_success: number | null }>()
        .catch(() => null),
      loadMm(db, (t) => registry.tokens[t]?.decimals),
    ]);
    const prices: BlpPrices = new Map(priceRows.results.map((r) => [r.date, r.p]));
    const events = eventRows.results;
    const swaps = events.filter((e) => e.kind === "swap");
    const seve = new Set<string>(SEVE_SAFES.map((s) => s.address));
    const seveRebalances = events.filter(
      (e) => e.kind === "rebalance" && (seve.has(e.actor ?? "") || seve.has(e.tx_from ?? "")),
    );
    const { traderRebate: _r, rebalanceResult: _b, ...revenue } = computeRevenue(events, prices);
    return json({
      from, to,
      swapVolume: computeVolume(swaps, prices).swapVolume,
      swapCount: new Set(swaps.map((s) => s.tx_hash)).size,
      revenue,
      // Single-asset conversions that paid the fee: fee-earning volume, a category apart from swaps.
      feeBypassPaidVolume: computeFeeBypass(events, prices).paidVolume,
      // The haircut Sève's rebalances paid in units, before its exit.
      mmFees: -computeRevenue(seveRebalances, prices).rebalanceResult || 0,
      // What Sève kept at par after its exit and gas, lane by lane.
      mm: mmWindow(mmInputs.rebalances, mmInputs.exits, mmInputs.gas, from, to),
      eventsSyncedAt: synced?.last_success ?? null,
    });
  } catch (err) {
    console.error("[clear-v1-window] failed:", err);
    return json({ error: "Internal server error" }, 500);
  }
}
