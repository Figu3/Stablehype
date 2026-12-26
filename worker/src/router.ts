import { handleSeveCarry } from "./api/seve-carry";
import { handleSeveCapital } from "./api/seve-capital";
import { handleSeveLp } from "./api/seve-lp";
import { handleSeveConversions } from "./api/seve-conversions";
import { handleSeveRebalances } from "./api/seve-rebalances";
import { handleStablecoins } from "./api/stablecoins";
import { handleDepegEvents } from "./api/depeg-events";
import { handlePegSummary } from "./api/peg-summary";
import { handleHealth } from "./api/health";
import { handleDexLiquidity } from "./api/dex-liquidity";
import { handleClearTransactions } from "./api/clear-transactions";
import { handleClearV1Activity, handleClearV1Gas, handleClearV1Overview } from "./api/clear-v1";
import { handleClearV1Window } from "./api/clear-v1-window";
import { handleClearV1Arb } from "./api/clear-v1-arb";
import { handleAdminQuery } from "./api/admin-query";
import { handleFlows } from "./api/flows";
import { handleMarketIndex } from "./api/market-index";

type RouteHandler = (ctx: RouteContext) => Promise<Response>;

interface RouteContext {
  url: URL;
  db: D1Database;
  execCtx: ExecutionContext;
  request?: Request;
  readKey?: string;
  rpcUrl?: string;
}

/** Static path → handler map for O(1) dispatch */
const routes: Record<string, RouteHandler> = {
  "/api/stablecoins": (c) => handleStablecoins(c.db),
  "/api/depeg-events": (c) => handleDepegEvents(c.db, c.url),
  "/api/peg-summary": (c) => handlePegSummary(c.db),
  "/api/health": (c) => handleHealth(c.db),
  "/api/dex-liquidity": (c) => handleDexLiquidity(c.db),
  "/api/clear-transactions": (c) => handleClearTransactions(c.db, c.url),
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
  "/api/flows": (c) => handleFlows(c.db),
  "/api/market-index": (c) => handleMarketIndex(c.db),
  // Read-only SQL endpoint (separate X-Read-Key secret)
  "/api/read/query": (c) => handleAdminQuery(c.db, c.request, c.readKey),
};

export function route(
  url: URL,
  db: D1Database,
  ctx: ExecutionContext,
  request?: Request,
  readKey?: string,
  rpcUrl?: string,
): Promise<Response> | null {
  const path = url.pathname;
  const routeCtx: RouteContext = {
    url, db, execCtx: ctx, request, readKey, rpcUrl,
  };

  // Static routes — O(1) lookup
  const handler = routes[path];
  if (handler) return handler(routeCtx);

  return null;
}
