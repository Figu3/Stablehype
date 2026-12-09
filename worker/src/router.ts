import { handleSeveCarry } from "./api/seve-carry";
import { handleSeveCapital } from "./api/seve-capital";
import { handleSeveLp } from "./api/seve-lp";
import { handleSeveConversions } from "./api/seve-conversions";
import { handleSeveRebalances } from "./api/seve-rebalances";
import { handleStablecoins } from "./api/stablecoins";
import { handleStablecoinDetail } from "./api/stablecoin-detail";
import { handleStablecoinCharts } from "./api/stablecoin-charts";
import { handleDepegEvents } from "./api/depeg-events";
import { handleBackfillDepegs } from "./api/backfill-depegs";
import { handlePegSummary } from "./api/peg-summary";
import { handleHealth } from "./api/health";
import { handleUsdsStatus } from "./api/usds-status";
import { handleBluechipRatings } from "./api/bluechip";
import { handleRedemptionBackstops } from "./api/redemption-backstops";
import { handleClearOracleRisk } from "./api/clear-oracle-risk";
import { handleCsi } from "./api/csi";
import { handleLogos } from "./api/logos";
import { handleDexLiquidity } from "./api/dex-liquidity";
import { handleDexLiquidityHistory } from "./api/dex-liquidity-history";
import { handlePriceSources } from "./api/price-sources";
import { handleSwapVolume } from "./api/swap-volume";
import { handleRebalanceVolume } from "./api/rebalance-volume";
import { handleClearTransactions } from "./api/clear-transactions";
import { syncSwapVolume } from "./cron/sync-swap-volume";
import { syncRebalanceVolume } from "./cron/sync-rebalance-volume";
import { handlePoolSnapshots } from "./api/bot-pool-snapshots";
import { handleCexPrices } from "./api/bot-cex-prices";
import { handlePoolRegistry } from "./api/bot-pool-registry";
import { handleSpreads } from "./api/bot-spreads";
import { handleArbOpportunities } from "./api/bot-arb-opportunities";
import { handleBackfillTxDetails } from "./api/backfill-tx-details";
import { handleGsmFees, handleGsmFeesReset } from "./api/gsm-fees";
import { handleClearPnL } from "./api/clear-pnl";
import { handleClearTvlHistory } from "./api/clear-tvl-history";
import { handleClearFees } from "./api/clear-fees";
import { handleClearRegime } from "./api/clear-regime";
import { handleClearV1Activity, handleClearV1Gas, handleClearV1Overview } from "./api/clear-v1";
import { handleClearV1Window } from "./api/clear-v1-window";
import { handleKeeperGas } from "./api/keeper-gas";
import { handleBackfillRebalanceGas } from "./api/backfill-rebalance-gas";
import { handleResetSyncCursor } from "./api/reset-sync-cursor";
import { handleClearV1Arb } from "./api/clear-v1-arb";
import { handleAdminQuery } from "./api/admin-query";
import { handleSeveIngest, handleSeveRecent, handleSeveStats, handleSeveArbGap } from "./api/seve";
import { handleFlows } from "./api/flows";
import { handleMarketIndex } from "./api/market-index";
import { requireApiKey } from "./lib/auth";

type RouteHandler = (ctx: RouteContext) => Promise<Response>;

interface RouteContext {
  url: URL;
  db: D1Database;
  execCtx: ExecutionContext;
  request?: Request;
  adminKey?: string;
  etherscanKey?: string;
  readKey?: string;
  seveHmacSecret?: string;
  rpcUrl?: string;
}

/** Wrap a handler with X-Api-Key authentication (reuses ADMIN_KEY) */
const authed =
  (handler: RouteHandler): RouteHandler =>
  async (c) => {
    const denied = requireApiKey(c.request, c.adminKey);
    if (denied) return denied;
    return handler(c);
  };

/** Static path → handler map for O(1) dispatch */
const routes: Record<string, RouteHandler> = {
  "/api/stablecoins": (c) => handleStablecoins(c.db),
  "/api/stablecoin-charts": (c) => handleStablecoinCharts(c.db),
"/api/depeg-events": (c) => handleDepegEvents(c.db, c.url),
  "/api/backfill-depegs": (c) => handleBackfillDepegs(c.db, c.url, c.adminKey, c.request),
  "/api/peg-summary": (c) => handlePegSummary(c.db),
  "/api/health": (c) => handleHealth(c.db),
  "/api/usds-status": (c) => handleUsdsStatus(c.db),
  "/api/bluechip-ratings": (c) => handleBluechipRatings(c.db),
  "/api/redemption-backstops": (c) => handleRedemptionBackstops(c.db),
  "/api/clear-oracle-risk": () => handleClearOracleRisk(),
  "/api/csi": (c) => handleCsi(c.db),
  "/api/logos": (c) => handleLogos(c.db),
  "/api/dex-liquidity": (c) => handleDexLiquidity(c.db),
  "/api/dex-liquidity-history": (c) => handleDexLiquidityHistory(c.db, c.url),
  "/api/price-sources": (c) => handlePriceSources(c.db, c.url),
  "/api/swap-volume": (c) => handleSwapVolume(c.db, c.url),
  "/api/rebalance-volume": (c) => handleRebalanceVolume(c.db, c.url),
  "/api/clear-transactions": (c) => handleClearTransactions(c.db, c.url),
  "/api/gsm-fees": (c) => handleGsmFees(c.db),
  "/api/clear-pnl": (c) => handleClearPnL(c.db),
  "/api/clear-tvl-history": (c) => handleClearTvlHistory(c.db, c.url),
  "/api/clear-fees": (c) => handleClearFees(c.db),
  "/api/clear-regime": (c) => handleClearRegime(c.db),
  "/api/seve-carry": () => handleSeveCarry(),
  "/api/seve-conversions": (c) => handleSeveConversions(c.db),
  "/api/seve-capital": (c) => handleSeveCapital(c.db, c.rpcUrl ?? null),
  "/api/seve-lp": (c) => handleSeveLp(c.db, c.rpcUrl ?? null),
  "/api/seve-rebalances": (c) => handleSeveRebalances(c.db, c.url),
  "/api/clear-v1-overview": (c) => handleClearV1Overview(c.db),
  "/api/clear-v1-activity": (c) => handleClearV1Activity(c.db, c.url),
  "/api/clear-v1-window": (c) => handleClearV1Window(c.db, c.url),
  "/api/clear-v1-gas": (c) => handleClearV1Gas(c.db),
  "/api/clear-v1-arb": (c) => handleClearV1Arb(c.db),
  "/api/keeper-gas": (c) => handleKeeperGas(c.db, c.url),
  "/api/flows": (c) => handleFlows(c.db),
  "/api/market-index": (c) => handleMarketIndex(c.db),
  "/api/gsm-fees/reset": authed((c) => handleGsmFeesReset(c.db)),
  // Bot-facing endpoints (API key required)
  "/api/bot/pool-snapshots": authed((c) => handlePoolSnapshots(c.db, c.url)),
  "/api/bot/cex-prices": authed((c) => handleCexPrices(c.db, c.url)),
  "/api/bot/pool-registry": authed((c) => handlePoolRegistry(c.db, c.url)),
  "/api/bot/spreads": authed((c) => handleSpreads(c.db, c.url)),
  "/api/bot/arb-opportunities": authed((c) => handleArbOpportunities(c.db, c.url)),
  "/api/bot/sync-swap-volume": authed(async (c) => {
    await syncSwapVolume(c.db, c.etherscanKey ?? null);
    return new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } });
  }),
  "/api/backfill-tx-details": authed((c) => handleBackfillTxDetails(c.db, c.etherscanKey ?? null)),
  "/api/backfill-rebalance-gas": authed((c) => handleBackfillRebalanceGas(c.db, c.etherscanKey ?? null, c.url)),
  "/api/reset-sync-cursor": authed((c) => handleResetSyncCursor(c.db, c.url)),
  // Read-only SQL endpoint (separate X-Read-Key secret)
  "/api/read/query": (c) => handleAdminQuery(c.db, c.request, c.readKey),
  // Sève bot telemetry. POST ingest is HMAC-authed; GETs are public.
  "/api/seve/event":   (c) => handleSeveIngest(c.request, c.db, c.seveHmacSecret),
  "/api/seve/recent":  (c) => handleSeveRecent(c.db, c.url),
  "/api/seve/stats":   (c) => handleSeveStats(c.db),
  "/api/seve/arb-gap": (c) => handleSeveArbGap(c.db, c.url),
};

export function route(
  url: URL,
  db: D1Database,
  ctx: ExecutionContext,
  request?: Request,
  adminKey?: string,
  etherscanKey?: string,
  readKey?: string,
  seveHmacSecret?: string,
  rpcUrl?: string,
): Promise<Response> | null {
  const path = url.pathname;
  const routeCtx: RouteContext = {
    url, db, execCtx: ctx, request, adminKey, etherscanKey, readKey, seveHmacSecret, rpcUrl,
  };

  // Static routes — O(1) lookup
  const handler = routes[path];
  if (handler) return handler(routeCtx);

  // /api/stablecoin/:id — dynamic route
  const detailMatch = path.match(/^\/api\/stablecoin\/(.+)$/);
  if (detailMatch) {
    return handleStablecoinDetail(db, decodeURIComponent(detailMatch[1]), ctx);
  }

  return null;
}
