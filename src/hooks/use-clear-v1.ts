"use client";

import { useQuery } from "@tanstack/react-query";
import { API_BASE } from "@/lib/api";
import type { OriginKind } from "@shared/lib/clear-v1-config";

// Field for field from worker/src/api/clear-v1.ts and V1State. Null means the
// oracle (or an RPC sub-call) was unavailable: never render it as zero.

export interface ClearV1Reserve {
  address: string;
  label: string;
  kind: "base" | "meta";
  grossPar: number | null;
  netPar: number | null;
  iouDebtPar: number | null;
  nativeValue: number | null;
  baseLpValue: number | null;
  supply: number | null;
  /** Shares held by Sève's Safes. Absent on a state row written before it was read. */
  seveShares?: number | null;
  paused: boolean | null;
  rebalanceNeeded: boolean | null;
  params: Record<string, number | null>;
}

export interface ClearV1State {
  updatedAt: number;
  blpRedemptionPrice: number | null;
  reserves: ClearV1Reserve[];
  pools: { address: string; label: string; coins: string[]; balances: (number | null)[]; adminBalances: (number | null)[] }[];
  feeds: {
    asset: string; symbol: string; lastUpdate: number | null; ttl: number | null; price: number | null;
    /** Absent on a state row written before it was read. */
    redemptionPrice?: number | null;
  }[];
  wallets: { address: string; label: string; balanceEth: number | null }[];
  /** isRouteOpen per reserve and direction. Absent on a state row written before routes existed. */
  routes?: { reserve: string; tokenIn: string; tokenOut: string; open: boolean | null }[];
  /** Stablecoin-to-stablecoin routes. Absent on a state row written before they existed. */
  spotRoutes?: ClearV1SpotRoute[];
  /** Every spot route quoted at a fixed size (amountIn) by chaining the reserves' previews. */
  quotes?: ClearV1Quote[] | null;
  /** Base basket average against redemption, plus the gate limit. The gate itself checks each Base asset, not this average. */
  basket?: { price: number; redemptionPrice: number; offBps: number; proximityBps: number | null } | null;
}

export interface ClearV1Quote {
  tokenIn: string;
  tokenOut: string;
  amountIn: number;
  /** What the trader receives; null when any step reverts. */
  amountOut: number | null;
  /** depeg: every swap step on its depeg route. redemption: a step paid at redemption price. */
  pricing: "depeg" | "redemption" | null;
  hops: { reserve: string; via: "swap" | "deposit" | "withdraw"; amountOut: number | null; depeg: boolean | null; error: string | null }[];
}

export interface ClearV1SpotRoute {
  tokenIn: string;
  tokenOut: string;
  open: boolean | null;
  hops: { reserve: string; tokenIn: string; tokenOut: string; via: "swap" | "deposit" | "withdraw"; open: boolean | null }[];
}

export interface ClearV1Period {
  days: number;
  swapVolume: number;
  reserveLegVolume: number;
  poolVolume: number;
  swapCount: number;
  /** Swap txs and volume per origin category, in display order. Absent from an older Worker. */
  origins?: { kind: OriginKind; label: string; swaps: number; volume: number }[];
  rebalanceCount: number;
  /** Absent from a Worker deployed before it existed. */
  rebalanceVolume?: number;
  /**
   * What Sève took on its own Base rebalances, at par, and the volume it rebalanced for it. An outside
   * caller of rebalanceSwap is in revenue.rebalanceResult only. Absent from an older Worker.
   */
  mmFees?: number;
  mmVolume?: number;
  /** What Sève kept at par after its exit and gas (mmFees is the haircut before it). Absent from an older Worker. */
  mmNet?: number;
  /** mmNet lane by lane: a DEX sale inside the rebalance tx, or the issuer loop. Absent from an older Worker. */
  mmResult?: {
    volume: number; haircut: number; gasUsd: number; net: number;
    dex: ClearV1MmLane; issuer: ClearV1MmLane;
  };
  /**
   * Deposits of one asset withdrawn as another in the same tx: conversions that skip swap(). Never in
   * swapVolume. volume is what went in, fees what the treasury got. Absent from an older Worker.
   */
  feeBypass?: {
    txs: number; volume: number; fees: number;
    /** The ones that paid the single-asset fee: volume that earns, counted apart from swaps. Absent from an older Worker. */
    paidTxs?: number; paidVolume?: number;
  };
  /**
   * Rebalances that Sève did not make: rebalanceSwap is open to anyone, at the redemption price in
   * either direction, so these convert with no swap fee and no MM fee. Absent from an older Worker.
   */
  outsideRebalance?: { count: number; volume: number };
  /** The window before this one; null when indexed history does not cover it whole. */
  previous?: { swapVolume: number; revenue: number; rebalanceVolume: number; mmFees?: number; mmNet?: number; feeBypassPaidVolume?: number } | null;
  revenue: {
    swapTreasury: number;
    swapLp: number;
    traderRebate: number;
    singleAssetTreasury: number;
    flashLp: number;
    rebalanceResult: number;
    total: number;
  };
}

export interface ClearV1MmLane {
  rebalances: number; volume: number; haircut: number; exit: number; net: number;
}

export interface ClearV1Overview {
  state: ClearV1State | null;
  tvl: { grossTvl: number | null; iouDebt: number | null; netTvl: number | null; partial: boolean };
  curveAdminPending: number | null;
  periods: ClearV1Period[];
  /** Everything indexed; `days` is the span since the first event. Absent from an older Worker. */
  allTime?: ClearV1Period;
  /** Sève's stake per reserve (share is 0 to 1) and the activity its Safes did. Absent from an older Worker. */
  seve?: {
    positions: { address: string; share: number | null; value: number | null }[];
    value: number | null;
    allTime: { swapVolume: number; rebalanceVolume: number; rebalanceCount: number };
  };
  reserveVolume7d: { address: string; volume: number }[];
  /**
   * apr: LP fees against average net value, annualised, null under three days of snapshots.
   * navApr: share price growth over navDays, annualised (Base at the bLP redemption price), which is
   * what an LP earned. remarkApr is the part of it that came from redemption price changes in the
   * oracle, which mark a reserve's holdings up or down with no token moving: null while a change is
   * unread, absent from a Worker that does not measure them. otherApr is navApr less apr and less
   * remarkApr (less apr alone from such a Worker). The nav fields are absent from an older Worker,
   * the whole field from an older one still.
   */
  reserveLpApr7d?: {
    address: string; lpFees: number; days: number; apr: number | null;
    navApr?: number | null; navDays?: number; navStart?: number | null; navEnd?: number | null;
    remarkApr?: number | null; otherApr?: number | null;
  }[];
  poolVolume7d: { address: string; volume: number }[];
  entryPoints: { entry: string; swaps: number; volume: number }[];
  /** Rebalance fields are absent from a Worker deployed before they existed. */
  daily: {
    date: string; swapVolume: number; revenue: number; rebalanceVolume?: number; rebalanceCount?: number;
    /** What Sève made on its Base rebalances, at par. Absent from a Worker deployed before it existed. */
    mmFees?: number;
    /** What swappers paid, by recipient. Absent from a Worker deployed before it existed. */
    swapFees?: { lp: number; treasury: number; trader: number };
    /** The treasury's cut of single-asset deposits and withdrawals. Absent from an older Worker. */
    singleAssetFees?: number;
    /** LP fees on flash loans. Absent from an older Worker. */
    flashLpFees?: number;
    /** What went in through fee bypasses that day. Never in swapVolume. Absent from an older Worker. */
    feeBypassVolume?: number;
    /** The part of it that paid the single-asset fee, counted as volume apart from swaps. Absent from an older Worker. */
    feeBypassPaidVolume?: number;
    /** What Sève kept that day at par, after its exit and gas. Absent from an older Worker. */
    mmNet?: number;
  }[];
  dailyTvl: { date: string; grossTvl: number | null; netTvl: number | null }[];
  unknownReserves: string[];
  /**
   * Aggregator fees taken by the ClearAlphaFeeRouter since its first fill. total and volume are null
   * when a fee token is unknown: never a partial sum. Absent from an older Worker.
   */
  alphaFees?: {
    byToken: { token: string; fills: number; fees: number | null }[];
    fills: number; total: number | null; volume: number | null; since: number | null;
  };
  /** Static seed plus tokens of discovered reserves, keyed by lowercase address. */
  tokens: Record<string, { symbol: string; decimals: number }>;
  /** What self-discovery adopted on top of the static config. */
  discovery: { reserves: string[]; pools: string[]; backfillJobs: number };
  updatedAt: number | null;
  /** Timestamp of the newest indexed event row. Quiet periods add no rows. */
  eventsUpdatedAt: number | null;
  /** Events cursor block (clear-v1-events). */
  eventsBlock: number;
  /** cron_health.last_success of sync-clear-v1-events, unix seconds. Moves even when no rows arrive. */
  eventsSyncedAt: number | null;
}

export interface ClearV1GasWallet {
  address: string;
  label: string;
  category: "oracle" | "rebalance" | "admin" | "other";
  balanceEth: number | null;
  runwayDays: number | null;
  runwayDaysAtP95Gas: number | null;
  spend: { days: number; eth: number; usd: number; txs: number; failed: number }[];
  /** Every day with a tx since indexing began. `usd` is gas only, at the ETH price of each tx; absent from an older Worker. */
  daily: { date: string; eth: number; usd?: number; txs: number }[];
}

export interface ClearV1Gas {
  wallets: ClearV1GasWallet[];
  updatedAt: number | null;
}

export interface ClearV1Event {
  tx_hash: string;
  log_index: number;
  block_number: number;
  timestamp: number;
  contract: string;
  kind: string;
  event_name: string;
  actor: string | null;
  tx_from: string | null;
  tx_to: string | null;
  token_in: string | null;
  token_out: string | null;
  volume_token: string | null;
  volume_units: number | null;
  /** volume_units at par, with bLP at that day's redemption price. Absent from an older Worker. */
  volume_usd?: number | null;
  /** Swaps only: 1 when Kyber's executor charged a fee in the same tx. Absent from an older Worker. */
  via_kyber?: number | null;
  /** 1 on each leg of a deposit and a withdrawal of two assets in one tx. Absent from an older Worker. */
  fee_bypass?: number | null;
  /** 1 on a rebalance that Sève's Safes did not make. Absent from an older Worker. */
  outside_rebalance?: number | null;
}

/** A Base deposit or withdrawal in the tx of a swap or rebalance that starts or ends in bLP. */
export interface ClearV1Leg {
  tx_hash: string;
  log_index: number;
  kind: "deposit" | "withdraw";
  /** What went in or came out: two assets when it was proportional. */
  tokens: string[];
  /** Units of each token, same order. Absent from an older Worker. */
  amounts?: number[];
}

async function get<T>(path: string): Promise<T> {
  const resp = await fetch(`${API_BASE}${path}`);
  if (!resp.ok) throw new Error(`${path} API error: ${resp.status}`);
  return resp.json();
}

const POLL = { staleTime: 60_000, refetchInterval: 5 * 60_000 };
/** Volume, fees and the swap feed: the events cron runs every 5 min, the API caches 60 s. */
const FAST_POLL = { staleTime: 60_000, refetchInterval: 60_000 };

export const useClearV1Overview = () =>
  useQuery({ queryKey: ["clear-v1-overview"], queryFn: () => get<ClearV1Overview>("/api/clear-v1-overview"), ...FAST_POLL });

export const useClearV1Gas = () =>
  useQuery({ queryKey: ["clear-v1-gas"], queryFn: () => get<ClearV1Gas>("/api/clear-v1-gas"), ...POLL });

export interface ClearV1ArbStats {
  txs: number;
  /** Txs whose receipt is read: bot profit and gas cover these only. */
  profitTxs: number;
  volumeUsd: number;
  profitVolumeUsd: number;
  botGrossUsd: number;
  botGasUsd: number;
  botNetUsd: number;
  botNetBps: number | null;
  treasuryUsd: number;
  lpUsd: number;
  protocolUsd: number;
  protocolBps: number | null;
  rebalancerUsd: number;
  rebalancerBps: number | null;
  traderIouUsd: number;
}

export interface ClearV1ArbBot extends ClearV1ArbStats {
  address: string;
  label: string;
  known: boolean;
  lastTimestamp: number;
}

export interface ClearV1Arb {
  totals: ClearV1ArbStats;
  bots: ClearV1ArbBot[];
  updatedAt: number | null;
}

export const useClearV1Arb = () =>
  useQuery({ queryKey: ["clear-v1-arb"], queryFn: () => get<ClearV1Arb>("/api/clear-v1-arb"), ...POLL });

export const useClearV1Activity = (kind: string | null, opts: { actors?: readonly string[]; limit?: number } = {}) => {
  const params = new URLSearchParams({ limit: String(opts.limit ?? 50) });
  if (kind) params.set("kind", kind);
  if (opts.actors?.length) params.set("actor", opts.actors.join(","));
  return useQuery({
    queryKey: ["clear-v1-activity", params.toString()],
    queryFn: () => get<{ events: ClearV1Event[]; legs?: ClearV1Leg[]; updatedAt: number | null; tokens: Record<string, { symbol: string; decimals: number }> }>(`/api/clear-v1-activity?${params}`),
    ...FAST_POLL,
  });
};
