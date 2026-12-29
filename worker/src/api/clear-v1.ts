import { getCache, getLastBlock } from "../lib/db";
import { computeBurnPerHour, computeFeeBypass, computeLpApr, computeNavApr, computeRemarkApr, computeRevenue, computeRunway, computeTvl, computeVolume, feeBypassKeys, isFeeBypassLeg, isOutsideRebalance, percentile, priceOn, type BlpPrices, type MetricEvent } from "../lib/clear-v1-metrics";
import { STATE_CACHE_KEY, type V1State } from "../cron/sync-clear-v1-state";
import { loadRegistry } from "../lib/clear-v1-registry";
import { loadRemarks, remarkRatios } from "../lib/clear-v1-remarks";
import { loadMm, mmWindow } from "../lib/seve-mm";
import { SEVE_SAFES, V1_BASE_RESERVE, V1_GAS_WATCHLIST, V1_KYBER_EXECUTOR, V1_ORIGIN_CATEGORIES, v1SwapOrigin, type V1Registry } from "@shared/lib/clear-v1-config";

const PERIODS = [1, 7, 30, 90];
const APR_DAYS = 7;
const EVENTS_CURSOR = "clear-v1-events";
const EVENTS_CRON_JOB = "sync-clear-v1-events";
// Mirrors the ClearV1Kind union in lib/clear-v1-decode.ts.
const KNOWN_KINDS = new Set([
  "swap", "rebalance", "flash_loan", "deposit", "withdraw",
  "iou_mint", "iou_redeem", "pool_swap", "pool_liquidity", "alpha_fee", "admin",
]);
const ok = (body: unknown) =>
  new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json", "Cache-Control": "public, s-maxage=60, max-age=60" },
  });
const fail = (where: string, err: unknown) => {
  console.error(`[${where}] failed:`, err);
  return new Response(JSON.stringify({ error: "Internal server error" }), {
    status: 500, headers: { "Content-Type": "application/json" },
  });
};
const newestEventTimestamp = async (db: D1Database): Promise<number | null> => {
  const row = await db.prepare("SELECT MAX(timestamp) t FROM clear_v1_events").first<{ t: number | null }>();
  return row?.t ?? null;
};
const eventsSyncedAt = async (db: D1Database): Promise<number | null> => {
  try {
    const row = await db.prepare("SELECT last_success FROM cron_health WHERE job_name = ?")
      .bind(EVENTS_CRON_JOB).first<{ last_success: number | null }>();
    return row?.last_success ?? null;
  } catch {
    return null; // cron_health may not exist yet
  }
};
// First date of an N-day window ending today: 1 means today only.
const sinceDate = (days: number) => new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10);

export async function handleClearV1Overview(db: D1Database): Promise<Response> {
  try {
    const cached = await getCache(db, STATE_CACHE_KEY);
    const state = cached ? (JSON.parse(cached.value) as V1State) : null;
    const { discovered, registry: reg } = await loadRegistry(db);
    const remarks = await loadRemarks(db);

    const [priceRows, eventRows, tvlRows, kyberRows, mmInputs] = await Promise.all([
      db.prepare("SELECT date, blp_redemption_price p FROM clear_v1_snapshots WHERE blp_redemption_price IS NOT NULL")
        .all<{ date: string; p: number }>(),
      db.prepare(
        `SELECT tx_hash, date, contract, kind, actor, tx_from, tx_to, token_in, token_out, amount_in_raw, amount_out_raw,
                volume_token, volume_units, fee_token, fee_treasury_units, fee_lp_units, fee_trader_units
         FROM clear_v1_events
         WHERE kind IN ('swap','rebalance','flash_loan','deposit','withdraw','pool_swap')`
        // Every event, for the all-time totals. Tens of rows a day today: move the all-time sums
        // into SQL before this grows past what a request should load.
      ).all<MetricEvent & { tx_to: string | null; actor: string | null; tx_from: string | null }>(),
      db.prepare("SELECT date, contract, gross_par, net_par, iou_debt_par, state_json FROM clear_v1_snapshots ORDER BY date")
        .all<{ date: string; contract: string; gross_par: number | null; net_par: number | null; iou_debt_par: number | null; state_json: string }>(),
      db.prepare("SELECT DISTINCT tx_hash FROM clear_v1_events WHERE kind = 'alpha_fee' AND actor = ?")
        .bind(V1_KYBER_EXECUTOR).all<{ tx_hash: string }>(),
      loadMm(db, (t) => reg.tokens[t]?.decimals),
    ]);

    const prices: BlpPrices = new Map(priceRows.results.map((r) => [r.date, r.p]));
    const events = eventRows.results;
    const kyberTxs = new Set(kyberRows.results.map((r) => r.tx_hash));

    // Swap txs per origin category, so the split shows how much of the flow is labeled. One
    // category per tx (a routed swap logs one event per reserve), from its first event.
    const originSplit = (swaps: typeof events) => {
      const byTx = new Map<string, typeof events>();
      for (const s of swaps) byTx.set(s.tx_hash, [...(byTx.get(s.tx_hash) ?? []), s]);
      const groups = new Map<string, typeof events>();
      for (const [tx, rows] of byTx) {
        const kind = v1SwapOrigin({ ...rows[0], via_kyber: kyberTxs.has(tx) })?.kind ?? "other";
        groups.set(kind, [...(groups.get(kind) ?? []), ...rows]);
      }
      return V1_ORIGIN_CATEGORIES.map(({ kind, label }) => {
        const rows = groups.get(kind) ?? [];
        return { kind, label, swaps: new Set(rows.map((r) => r.tx_hash)).size, volume: computeVolume(rows, prices).swapVolume };
      });
    };

    const rebalanceVolume = (rows: typeof events) =>
      computeVolume(rows.filter((e) => e.kind === "rebalance"), prices).reserveLegVolume;
    // Sève's Safes did it: a Safe shows up as the actor, an EOA as tx_from.
    const seveAddresses = new Set<string>(SEVE_SAFES.map((s) => s.address));
    const bySeve = events.filter((e) => seveAddresses.has(e.actor ?? "") || seveAddresses.has(e.tx_from ?? ""));
    const seveRows = new Set(bySeve);
    // What the market maker, Sève, took out of Base at par, and the volume it rebalanced for it.
    // rebalanceSwap is open to anyone, so an outside caller's take is in the reserve's
    // rebalanceResult and never here.
    // Rebalances someone else made: conversions at the redemption price that pay nobody a fee.
    const outsideRebalance = (rows: typeof events) => {
      const outside = rows.filter((e) => isOutsideRebalance(e, seveAddresses));
      return { count: outside.length, volume: rebalanceVolume(outside) };
    };
    const mm = (rows: typeof events) => {
      const own = rows.filter((e) => e.kind === "rebalance" && seveRows.has(e));
      return { mmFees: -computeRevenue(own, prices).rebalanceResult || 0, mmVolume: rebalanceVolume(own) };
    };
    // What Sève really kept, at par after its exit and gas, lane by lane (lib/seve-mm.ts). mmFees is
    // only the haircut a rebalance pays in units, before the USDT is turned back into USDC.
    const toSeconds = (date: string) => Date.parse(date) / 1000;
    const mmResult = (since: string | null, until: string | null) =>
      mmWindow(mmInputs.rebalances, mmInputs.exits, mmInputs.gas, since ? toSeconds(since) : 0, until ? toSeconds(until) : Infinity);
    const firstDate = events.reduce<string | null>((a, e) => (a === null || e.date < a ? e.date : a), null);
    // `before` is the window ahead of this one, or null when history does not cover it whole.
    const summarise = (days: number, inWindow: typeof events, before: typeof events | null, span: { since: string | null; prevSince: string | null }) => {
      const swaps = inWindow.filter((e) => e.kind === "swap");
      const mmNow = mmResult(span.since, null);
      return {
        days,
        ...computeVolume(swaps, prices),
        poolVolume: computeVolume(inWindow.filter((e) => e.kind === "pool_swap"), prices).reserveLegVolume,
        swapCount: new Set(swaps.map((s) => s.tx_hash)).size,
        origins: originSplit(swaps),
        rebalanceCount: inWindow.filter((e) => e.kind === "rebalance").length,
        rebalanceVolume: rebalanceVolume(inWindow),
        revenue: computeRevenue(inWindow, prices),
        ...mm(inWindow),
        mmNet: mmNow.net,
        mmResult: mmNow,
        // Deposit one asset, withdraw another, in one tx: a conversion that is not a swap.
        feeBypass: computeFeeBypass(inWindow, prices),
        outsideRebalance: outsideRebalance(inWindow),
        previous: before
          ? {
              swapVolume: computeVolume(before.filter((e) => e.kind === "swap"), prices).swapVolume,
              revenue: computeRevenue(before, prices).total,
              rebalanceVolume: rebalanceVolume(before),
              mmFees: mm(before).mmFees,
              mmNet: mmResult(span.prevSince, span.since).net,
              feeBypassPaidVolume: computeFeeBypass(before, prices).paidVolume,
            }
          : null,
      };
    };
    const periods = PERIODS.map((days) => {
      const since = sinceDate(days);
      const prevSince = sinceDate(days * 2);
      // A partial window is never compared as if it were whole.
      const covered = firstDate !== null && firstDate <= prevSince;
      return summarise(
        days,
        events.filter((e) => e.date >= since),
        covered ? events.filter((e) => e.date >= prevSince && e.date < since) : null,
        { since, prevSince },
      );
    });
    // Everything indexed. `days` is the calendar span since the first event.
    const allTime = summarise(
      firstDate === null ? 0 : Math.round((Date.parse(sinceDate(1)) - Date.parse(firstDate)) / 86_400_000) + 1,
      events, null, { since: null, prevSince: null },
    );

    const last7 = events.filter((e) => e.date >= sinceDate(7));
    const swaps7 = last7.filter((e) => e.kind === "swap");
    const pools7 = last7.filter((e) => e.kind === "pool_swap");

    const reserveVolume7d = reg.reserves.map((r) => ({
      address: r.address,
      volume: computeVolume(swaps7.filter((e) => e.contract === r.address), prices).reserveLegVolume,
    }));
    // LP fees a reserve earned on its own swaps and flash loans, against its average net value
    // over the days of the window that have a snapshot. Fees on days without one are left out,
    // so numerator and denominator cover the same days.
    const reserveLpApr7d = reg.reserves.map((r) => {
      const snaps = tvlRows.results.filter((s) => s.contract === r.address && s.date >= sinceDate(APR_DAYS) && s.net_par !== null);
      const dates = new Set(snaps.map((s) => s.date));
      const rev = computeRevenue(events.filter((e) => e.contract === r.address && dates.has(e.date)), prices);
      const lpFees = rev.swapLp + rev.flashLp;
      const apr = computeLpApr(lpFees, snaps.map((s) => s.net_par as number));
      // Share price growth from the close of the day before the window to the latest snapshot, so
      // it spans the same days as the fees. Base at the bLP redemption price (what an LP exits at),
      // a Meta at its reserve value per share. It holds what fees leave out: deposit and
      // withdrawal pricing, rebalances, redemption price changes, and the Base LP a Meta holds.
      const navPoints = tvlRows.results
        .filter((s) => s.contract === r.address && s.date >= sinceDate(APR_DAYS + 1))
        .map((s) => {
          if (r.kind === "base") return { date: s.date, nav: prices.get(s.date) ?? null };
          const supply = (JSON.parse(s.state_json) as { supply?: number }).supply;
          return { date: s.date, nav: s.net_par !== null && supply ? s.net_par / supply : null };
        })
        .filter((p): p is { date: string; nav: number } => p.nav !== null);
      const nav = computeNavApr(navPoints);
      // What redemption price changes did to the share price over the same span: a re-mark of the
      // holdings, not a fee nor a trade (lib/clear-v1-remarks.ts). The rest is deposit and
      // withdrawal pricing and rebalances; it is unknown while a change is still unread.
      const remarkApr = computeRemarkApr(remarkRatios(remarks, r.address), navPoints);
      return {
        address: r.address, lpFees, days: snaps.length, apr,
        navApr: nav.apr, navDays: nav.days, navStart: nav.navStart, navEnd: nav.navEnd,
        remarkApr,
        otherApr: nav.apr !== null && apr !== null && remarkApr !== null ? nav.apr - apr - remarkApr : null,
      };
    });
    const poolVolume7d = reg.pools.map((p) => ({
      address: p.address,
      volume: computeVolume(pools7.filter((e) => e.contract === p.address), prices).reserveLegVolume,
    }));
    const entryPoints = [...new Set(pools7.map((e) => e.tx_to ?? "unknown"))].map((entry) => {
      const rows = pools7.filter((e) => (e.tx_to ?? "unknown") === entry);
      return { entry, swaps: rows.length, volume: computeVolume(rows, prices).reserveLegVolume };
    });
    // Every calendar day from the first event to today: a day with no events is a real zero,
    // and skipping it would bend the time axis.
    const dates: string[] = [];
    if (firstDate !== null) {
      const today = sinceDate(1);
      for (let t = Date.parse(firstDate); ; t += 86_400_000) {
        const d = new Date(t).toISOString().slice(0, 10);
        if (d > today) break;
        dates.push(d);
      }
    }
    const daily = dates.map((date, i) => {
      const day = events.filter((e) => e.date === date);
      const bypass = computeFeeBypass(day, prices);
      const rebalances = day.filter((e) => e.kind === "rebalance");
      const revenue = computeRevenue(day, prices);
      return {
        date,
        swapVolume: computeVolume(day.filter((e) => e.kind === "swap"), prices).swapVolume,
        revenue: revenue.total,
        // What swappers paid, by who received it. The trader share is a rebate, so it is not in revenue.
        swapFees: { lp: revenue.swapLp, treasury: revenue.swapTreasury, trader: revenue.traderRebate },
        // The rest of revenue: the treasury's cut of single-asset deposits and withdrawals, and LP flash loan fees.
        singleAssetFees: revenue.singleAssetTreasury,
        flashLpFees: revenue.flashLp,
        // One event per rebalance, so the per-event sum is the volume moved.
        rebalanceVolume: computeVolume(rebalances, prices).reserveLegVolume,
        rebalanceCount: rebalances.length,
        // What Sève took out of Base at par: the redemption haircut swaps left in it.
        mmFees: mm(day).mmFees,
        // What Sève kept that day, at par after its exit and gas.
        mmNet: mmResult(date, dates[i + 1] ?? null).net,
        // What went in through fee bypasses that day. Never part of swapVolume.
        feeBypassVolume: bypass.volume,
        // The part of it that paid the single-asset fee: volume that earns, counted as its own category.
        feeBypassPaidVolume: bypass.paidVolume,
      };
    });

    const tvl = state
      ? computeTvl(state.reserves)
      : { grossTvl: null, iouDebt: null, netTvl: null, partial: true };
    // Any unreadable balance makes the total unknown: never show a partial sum.
    const adminBalances = state ? state.pools.flatMap((p) => p.adminBalances) : [];
    const curveAdminPending = state && !adminBalances.some((b) => b === null)
      ? adminBalances.reduce<number>((a, b) => a + (b as number), 0)
      : null;

    const reserveKind = new Map(reg.reserves.map((r) => [r.address, r.kind]));
    const reserveRows = tvlRows.results.filter((r) => reserveKind.has(r.contract));
    const dailyTvl = [...new Set(reserveRows.map((r) => r.date))].map((date) => {
      const t = computeTvl(reserveRows.filter((r) => r.date === date).map((r) => ({
        kind: reserveKind.get(r.contract)!,
        grossPar: r.gross_par,
        nativeValue: (JSON.parse(r.state_json) as { nativeValue?: number }).nativeValue ?? null,
        iouDebtPar: r.iou_debt_par,
      })));
      return { date, grossTvl: t.grossTvl, netTvl: t.netTvl };
    });

    // Sève's stake in each reserve, and how much of the activity its Safes did themselves.
    const positions = (state?.reserves ?? []).map((r) => {
      const share = r.seveShares != null && r.supply ? r.seveShares / r.supply : r.seveShares === 0 ? 0 : null;
      return { address: r.address, share, value: share === null || r.netPar === null ? null : share * r.netPar };
    });
    const seve = {
      positions,
      // Any unpriced stake makes the total unknown: never show a partial sum.
      value: state && !positions.some((p) => p.value === null)
        ? positions.reduce((a, p) => a + (p.value as number), 0)
        : null,
      allTime: {
        swapVolume: computeVolume(bySeve.filter((e) => e.kind === "swap"), prices).swapVolume,
        rebalanceVolume: rebalanceVolume(bySeve),
        rebalanceCount: bySeve.filter((e) => e.kind === "rebalance").length,
      },
    };

    const known = new Set(reg.reserves.map((r) => r.address));
    const created = await db
      .prepare("SELECT args_json FROM clear_v1_events WHERE event_name = 'NewClearReserve'")
      .all<{ args_json: string }>();
    const unknownReserves = created.results
      .map((r) => (JSON.parse(r.args_json) as { reserve: string }).reserve.toLowerCase())
      .filter((a) => !known.has(a));

    // Aggregator fees taken by the ClearAlphaFeeRouter, per fee token. Stablecoins, so at par.
    const feeRows = await db
      .prepare(
        `SELECT fee_token token, COUNT(*) fills, COUNT(fee_treasury_units) priced, SUM(fee_treasury_units) fees,
                SUM(volume_units) volume, MIN(timestamp) since
         FROM clear_v1_events WHERE kind = 'alpha_fee' GROUP BY fee_token`
      )
      .all<{ token: string; fills: number; priced: number; fees: number | null; volume: number | null; since: number }>();
    const alphaFees = {
      byToken: feeRows.results.map((r) => ({ token: r.token, fills: r.fills, fees: r.priced === r.fills ? r.fees : null })),
      fills: feeRows.results.reduce((n, r) => n + r.fills, 0),
      // A fee in a token the registry cannot scale makes the total unknown: never a partial sum.
      total: feeRows.results.every((r) => r.priced === r.fills) ? feeRows.results.reduce((n, r) => n + (r.fees ?? 0), 0) : null,
      volume: feeRows.results.every((r) => r.priced === r.fills) ? feeRows.results.reduce((n, r) => n + (r.volume ?? 0), 0) : null,
      since: feeRows.results.reduce<number | null>((m, r) => (m === null || r.since < m ? r.since : m), null),
    };

    const [eventsUpdatedAt, eventsBlock, syncedAt] = await Promise.all([
      newestEventTimestamp(db), getLastBlock(db, EVENTS_CURSOR), eventsSyncedAt(db),
    ]);

    return ok({
      state, tvl, curveAdminPending, periods, allTime, seve, reserveVolume7d, reserveLpApr7d, poolVolume7d, entryPoints, daily, dailyTvl, unknownReserves, alphaFees,
      tokens: reg.tokens,
      discovery: { reserves: discovered.reserves.map((r) => r.address), pools: discovered.pools.map((p) => p.address), backfillJobs: discovered.backfill.length },
      updatedAt: state?.updatedAt ?? null, eventsUpdatedAt, eventsBlock, eventsSyncedAt: syncedAt,
    });
  } catch (err) {
    return fail("clear-v1-overview", err);
  }
}

const MAX_ACTORS = 10;
// D1 takes 100 bound values per statement.
const HASHES_PER_LOOKUP = 90;
type ActivityRow = { tx_hash: string; contract: string; kind: string; token_in: string | null; token_out: string | null; actor?: string | null; tx_from?: string | null };
type LiquidityRow = ActivityRow & { log_index: number; event_name: string; volume_units: number | null; args_json: string };

/**
 * The assets a Base deposit took in or a Base withdrawal paid out, and how much of each. A proportional one names no
 * asset in its columns: its event lists one amount per Base asset, in the reserve's own order.
 */
function legAssets(e: LiquidityRow, baseAssets: string[], tokens: V1Registry["tokens"]): { tokens: string[]; amounts: number[] } {
  const single = e.token_in ?? e.token_out;
  if (single) return { tokens: [single], amounts: [e.volume_units ?? 0] };
  const { amounts } = JSON.parse(e.args_json) as { amounts?: string[] };
  const paid = baseAssets
    .map((token, i) => ({ token, amount: Number(amounts?.[i] ?? 0) / 10 ** tokens[token].decimals }))
    .filter((a) => a.amount > 0);
  return { tokens: paid.map((a) => a.token), amounts: paid.map((a) => a.amount) };
}

/** A swap or rebalance that starts or ends in bLP: its trade enters or leaves through a Base deposit or withdrawal. */
const hasBlpEnd = (e: ActivityRow) =>
  (e.kind === "swap" || e.kind === "rebalance") && (e.token_in === V1_BASE_RESERVE || e.token_out === V1_BASE_RESERVE);

/** Every deposit and withdrawal of the given txs: a bypass leg may sit on another page or behind a filter. */
async function liquidityLegs(db: D1Database, txs: string[]): Promise<LiquidityRow[]> {
  const legs: LiquidityRow[] = [];
  for (let i = 0; i < txs.length; i += HASHES_PER_LOOKUP) {
    const chunk = txs.slice(i, i + HASHES_PER_LOOKUP);
    const found = await db
      .prepare(
        `SELECT tx_hash, log_index, contract, kind, event_name, token_in, token_out, volume_units, args_json FROM clear_v1_events
         WHERE kind IN ('deposit', 'withdraw') AND tx_hash IN (${chunk.map(() => "?").join(", ")})`
      )
      .bind(...chunk).all<LiquidityRow>();
    legs.push(...found.results);
  }
  return legs;
}

export async function handleClearV1Activity(db: D1Database, url: URL): Promise<Response> {
  try {
    const kinds = [...new Set((url.searchParams.get("kind") ?? "").split(",").map((k) => k.trim()))]
      .filter((k) => KNOWN_KINDS.has(k));
    const contract = url.searchParams.get("contract")?.toLowerCase();
    const actors = (url.searchParams.get("actor") ?? "").split(",").map((a) => a.trim().toLowerCase())
      .filter((a) => /^0x[0-9a-f]{40}$/.test(a)).slice(0, MAX_ACTORS);
    const limit = Math.max(1, Math.min(Math.floor(Number(url.searchParams.get("limit") ?? 50)) || 50, 200));
    const offset = Math.max(0, Math.floor(Number(url.searchParams.get("offset") ?? 0)) || 0);
    const where: string[] = [];
    const binds: (string | number)[] = [];
    if (kinds.length) { where.push(`kind IN (${kinds.map(() => "?").join(", ")})`); binds.push(...kinds); }
    if (contract) { where.push("contract = ?"); binds.push(contract); }
    // A Safe shows up as the actor, and an EOA as tx_from.
    if (actors.length) {
      const marks = actors.map(() => "?").join(", ");
      where.push(`(actor IN (${marks}) OR tx_from IN (${marks}))`);
      binds.push(...actors, ...actors);
    }
    // via_kyber: the swap's tx holds a fee charged by Kyber's executor, so Kyber routed it
    // even when the tx called another app (see v1SwapOrigin). The lookup hits the primary key.
    const sql =
      `SELECT tx_hash, log_index, block_number, timestamp, date, contract, kind, event_name, actor, tx_from, tx_to,
              token_in, token_out, volume_token, volume_units,
              CASE WHEN kind = 'swap' THEN EXISTS (
                SELECT 1 FROM clear_v1_events f WHERE f.tx_hash = e.tx_hash AND f.kind = 'alpha_fee' AND f.actor = ?
              ) ELSE 0 END via_kyber
       FROM clear_v1_events e ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY block_number DESC, log_index DESC LIMIT ? OFFSET ?`;
    const [rows, updatedAt, { registry }, priceRows] = await Promise.all([
      db.prepare(sql).bind(V1_KYBER_EXECUTOR, ...binds, limit, offset).all<ActivityRow & { date: string; volume_token: string | null; volume_units: number | null }>(),
      newestEventTimestamp(db),
      loadRegistry(db),
      db.prepare("SELECT date, blp_redemption_price p FROM clear_v1_snapshots WHERE blp_redemption_price IS NOT NULL")
        .all<{ date: string; p: number }>(),
    ]);
    // fee_bypass: the row is one leg of a deposit and withdrawal of two assets in one tx (see feeBypassKeys).
    const liquidityTxs = [...new Set(rows.results.filter((e) => e.kind === "deposit" || e.kind === "withdraw" || hasBlpEnd(e)).map((e) => e.tx_hash))];
    const liquidity = liquidityTxs.length ? await liquidityLegs(db, liquidityTxs) : [];
    const bypasses = feeBypassKeys(liquidity);
    // legs: the Base deposits and withdrawals around the page's bLP swaps and rebalances.
    const blpTxs = new Set(rows.results.filter(hasBlpEnd).map((e) => e.tx_hash));
    const baseAssets = registry.reserves.find((r) => r.address === V1_BASE_RESERVE)?.legs ?? [];
    const legs = liquidity
      .filter((e) => e.contract === V1_BASE_RESERVE && blpTxs.has(e.tx_hash))
      .map((e) => ({ tx_hash: e.tx_hash, log_index: e.log_index, kind: e.kind, ...legAssets(e, baseAssets, registry.tokens) }));
    const prices: BlpPrices = new Map(priceRows.results.map((r) => [r.date, r.p]));
    // outside_rebalance: a rebalance that Sève's Safes did not make (see isOutsideRebalance).
    const seve = new Set<string>(SEVE_SAFES.map((s) => s.address));
    const events = rows.results.map((e) => ({
      ...e,
      // At par, bLP at that day's redemption price: the overview's volume rule.
      volume_usd: e.volume_units == null ? null : e.volume_units * priceOn(e.volume_token, e.date, prices),
      fee_bypass: isFeeBypassLeg(e, bypasses) ? 1 : 0,
      outside_rebalance: isOutsideRebalance(e, seve) ? 1 : 0,
    }));
    return ok({ events, legs, updatedAt, tokens: registry.tokens });
  } catch (err) {
    return fail("clear-v1-activity", err);
  }
}

export async function handleClearV1Gas(db: D1Database): Promise<Response> {
  try {
    const cached = await getCache(db, STATE_CACHE_KEY);
    const state = cached ? (JSON.parse(cached.value) as V1State) : null;
    const rows = await db
      .prepare(
        `SELECT wallet, date, COUNT(*) txs, SUM(failed) failed, SUM(gas_cost_eth) gas_eth,
                SUM(value_eth) value_eth, SUM(gas_cost_usd) gas_usd
         FROM clear_v1_gas_txs GROUP BY wallet, date ORDER BY date`
      )
      // All history, not 30 days: the Gas tab charts the protocol's total cost since indexing began.
      .all<{ wallet: string; date: string; txs: number; failed: number; gas_eth: number; value_eth: number; gas_usd: number | null }>();

    const txPrices = await db
      .prepare("SELECT wallet, gas_price_gwei p, timestamp ts, gas_cost_eth + value_eth eth FROM clear_v1_gas_txs WHERE date >= ?")
      .bind(sinceDate(30))
      .all<{ wallet: string; p: number; ts: number; eth: number }>();

    const wallets = V1_GAS_WATCHLIST.map((w) => {
      const days = rows.results.filter((r) => r.wallet === w.address);
      const window = (n: number) => days.filter((d) => d.date >= sinceDate(n));
      const sum = (ds: typeof days, f: (d: (typeof days)[number]) => number) => ds.reduce((a, d) => a + f(d), 0);
      const last7 = window(7);
      // Calendar days since the first tx, so quiet days count as zero spend.
      const span = days.length ? Math.floor((Date.now() - Date.parse(days[0].date)) / 86_400_000) + 1 : 0;
      const dailyEth = span ? sum(last7, (d) => d.gas_eth + d.value_eth) / Math.min(7, span) : 0;
      const balanceEth = state?.wallets.find((x) => x.address === w.address)?.balanceEth ?? null;
      const walletTxs = txPrices.results.filter((t) => t.wallet === w.address);
      const gwei = walletTxs.map((t) => t.p);
      const avgGwei = gwei.reduce((a, b) => a + b, 0) / (gwei.length || 1);
      const p95Gwei = percentile(gwei, 0.95);
      const burnPerHour = computeBurnPerHour(walletTxs, Math.floor(Date.now() / 1000));
      return {
        ...w,
        balanceEth,
        burnEthPerDay: burnPerHour * 24,
        runwayHours: balanceEth === null || burnPerHour <= 0 ? null : balanceEth / burnPerHour,
        runwayDays: balanceEth === null ? null : computeRunway(balanceEth, dailyEth, span),
        runwayDaysAtP95Gas: balanceEth === null || p95Gwei === null || avgGwei === 0
          ? null
          : computeRunway(balanceEth, dailyEth * (p95Gwei / avgGwei), span),
        spend: [1, 7, 30].map((n) => {
          const ds = window(n);
          return {
            days: n,
            eth: sum(ds, (d) => d.gas_eth + d.value_eth),
            usd: sum(ds, (d) => d.gas_usd ?? 0),
            txs: sum(ds, (d) => d.txs),
            failed: sum(ds, (d) => d.failed),
          };
        }),
        daily: days.map((d) => ({ date: d.date, eth: d.gas_eth + d.value_eth, usd: d.gas_usd ?? 0, txs: d.txs })),
      };
    });
    return ok({ wallets, updatedAt: state?.updatedAt ?? null });
  } catch (err) {
    return fail("clear-v1-gas", err);
  }
}
