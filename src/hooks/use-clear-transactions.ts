"use client";

import { useQuery } from "@tanstack/react-query";
import { API_BASE } from "@/lib/api";
import { V1_BASE_RESERVE, V1_KNOWN_ACTORS, V1_TOKENS, v1EventTag, v1SwapOrigin, type ActorTag, type SwapOrigin } from "@shared/lib/clear-v1-config";
import type { ClearV1Event, ClearV1Leg } from "@/hooks/use-clear-v1";

export interface ClearSwap {
  type: "swap";
  txHash: string;
  blockNumber: number;
  timestamp: number;
  date: string;
  tokenIn: { address: string; symbol: string | null };
  tokenOut: { address: string; symbol: string | null };
  receiver: string;
  amountInUsd: number;
  amountOutUsd: number;
  fees: {
    treasuryFeeIou: string | null;
    lpFeeIou: string | null;
  };
}

export interface ClearRebalance {
  type: "rebalance";
  txHash: string;
  blockNumber: number;
  timestamp: number;
  date: string;
  tokenIn: { address: string; symbol: string | null };
  tokenOut: { address: string; symbol: string | null };
  amountInUsd: number;
  amountOutUsd: number;
}

export interface TxToken {
  address: string;
  symbol: string | null;
  /** 0 to 1, at par: this coin's part of a stop that holds two. */
  share?: number;
}

export type ClearTransaction = (ClearSwap | ClearRebalance) & {
  /** V1 only: every token the trade went through inside Clear. A stop holds two when bLP was withdrawn as both Base assets. */
  path?: TxToken[][];
  v1?: boolean;
  tag?: ActorTag | null;
  /** The address the tag names: the first known one of actor, sender and target, else the sender. */
  tagAddress?: string | null;
  /** V1 swaps only: KyberSwap, Direct, another router's name, or Other. */
  origin?: SwapOrigin | null;
};

export type TxTypeFilter = "all" | "swap" | "rebalance";

interface TransactionsResponse {
  swaps?: ClearSwap[];
  rebalances?: ClearRebalance[];
  meta: { days: number; cutoff: string; limit: number; offset: number };
}

interface UseTransactionsOptions {
  type?: TxTypeFilter;
  days?: number;
  token?: string | null;
  limit?: number;
}

async function fetchTransactions(opts: UseTransactionsOptions): Promise<ClearTransaction[]> {
  const params = new URLSearchParams();
  params.set("type", opts.type ?? "all");
  params.set("days", String(opts.days ?? 90));
  params.set("limit", String(opts.limit ?? 500));
  if (opts.token) params.set("token", opts.token);

  const resp = await fetch(`${API_BASE}/api/clear-transactions?${params}`);
  if (!resp.ok) throw new Error(`clear-transactions API error: ${resp.status}`);
  const data: TransactionsResponse = await resp.json();

  // Merge and sort by timestamp desc
  const all: ClearTransaction[] = [
    ...(data.swaps ?? []),
    ...(data.rebalances ?? []),
  ];
  all.sort((a, b) => b.timestamp - a.timestamp);
  return all;
}

export function useClearTransactions(opts: UseTransactionsOptions = {}) {
  return useQuery({
    queryKey: ["clear-transactions", opts.type ?? "all", opts.days ?? 90, opts.token ?? null, opts.limit ?? 500],
    queryFn: () => fetchTransactions(opts),
    staleTime: 5 * 60_000,
    refetchInterval: 5 * 60_000,
  });
}

type Stop = { address: string; share?: number }[];
/** A coin under this part of a two-coin deposit or withdrawal is left out: the reserve held next to none of it. */
const MIN_SHARE = 0.01;

/** The coins of some deposits or withdrawals together, with each one's share when more than one is left. */
function legsStop(legs: ClearV1Leg[]): Stop {
  const units = new Map<string, number>();
  for (const l of legs) l.tokens.forEach((t, i) => units.set(t, (units.get(t) ?? 0) + (l.amounts?.[i] ?? 0)));
  const total = [...units.values()].reduce((a, b) => a + b, 0);
  if (legs.some((l) => !l.amounts) || total <= 0) return [...units.keys()].map((address) => ({ address }));
  const kept = [...units].filter(([, u]) => u / total >= MIN_SHARE);
  return kept.length === 1 ? [{ address: kept[0][0] }] : kept.map(([address, u]) => ({ address, share: u / total }));
}

const sameCoins = (a: Stop, b: Stop) => a.map((t) => t.address).join() === b.map((t) => t.address).join();

/**
 * The tokens a trade went through inside Clear, as addresses. Swapping a Meta's native only reaches
 * bLP: the trade gets there by a Base deposit just before, or leaves by a withdrawal just after.
 * Other deposits and withdrawals in the tx are not part of the trade and are left out.
 */
function tradePath(swaps: ClearV1Event[], legs: ClearV1Leg[]): Stop[] {
  const sorted = [...swaps].sort((a, b) => a.log_index - b.log_index);
  const hops = sorted.flatMap((s, i) => {
    const tokenIn: Stop = [{ address: s.token_in ?? "" }], tokenOut: Stop = [{ address: s.token_out ?? "" }];
    const own = [{ from: tokenIn, to: tokenOut }];
    const after = sorted[i - 1]?.log_index ?? -1, before = sorted[i + 1]?.log_index ?? Infinity;
    if (s.token_in === V1_BASE_RESERVE) {
      const deposits = legs.filter((l) => l.kind === "deposit" && l.log_index > after && l.log_index < s.log_index);
      if (deposits.length) own.unshift({ from: legsStop(deposits), to: tokenIn });
    }
    if (s.token_out === V1_BASE_RESERVE) {
      const withdrawals = legs.filter((l) => l.kind === "withdraw" && l.log_index > s.log_index && l.log_index < before);
      if (withdrawals.length) own.push({ from: tokenOut, to: legsStop(withdrawals) });
    }
    return own;
  });
  const path = [hops[0].from, hops[0].to];
  for (const [i, hop] of hops.entries()) {
    if (i === 0) continue;
    const prev = hops[i - 1];
    if (sameCoins(prev.from, hop.from) && sameCoins(prev.to, hop.to)) continue; // the same swap again
    // Two trades that do not connect: only the ends are certain.
    if (!hop.from.some((t) => path[path.length - 1].some((p) => p.address === t.address))) return [hops[0].from, hops[hops.length - 1].to];
    path.push(hop.to);
  }
  return path;
}

/**
 * V1 swaps and rebalances as terminal rows, one per tx and kind, each with its full path inside
 * Clear (see tradePath) and the largest leg's amount, the overview's volume rule. Amounts are at
 * par, bLP at its redemption price.
 */
export function toV1Transactions(
  events: ClearV1Event[],
  tokens: Record<string, { symbol: string }> = V1_TOKENS,
  legs: ClearV1Leg[] = [],
): (ClearTransaction & { path: TxToken[][] })[] {
  const trades = new Map<string, ClearV1Event[]>();
  for (const e of events) {
    const key = `${e.tx_hash}-${e.kind}`;
    trades.set(key, [...(trades.get(key) ?? []), e]);
  }
  const legsByTx = new Map<string, ClearV1Leg[]>();
  for (const l of legs) legsByTx.set(l.tx_hash, [...(legsByTx.get(l.tx_hash) ?? []), l]);
  const seen = new Set<string>();
  return events.flatMap<ClearTransaction & { path: TxToken[][] }>((row) => {
    const key = `${row.tx_hash}-${row.kind}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const swaps = trades.get(key)!;
    const e = swaps.reduce((a, b) => (b.log_index < a.log_index ? b : a));
    const amount = Math.max(...swaps.map((s) => s.volume_usd ?? s.volume_units ?? 0));
    const token = ({ address, share }: Stop[number]): TxToken => ({
      address,
      share,
      symbol: address ? (tokens[address.toLowerCase()]?.symbol ?? V1_TOKENS[address.toLowerCase()]?.symbol ?? null) : null,
    });
    const path = tradePath(swaps, legsByTx.get(row.tx_hash) ?? []).map((stop) => stop.map(token));
    const base = {
      v1: true,
      tag: v1EventTag(e.actor, e.tx_from, e.tx_to),
      tagAddress: [e.actor, e.tx_from, e.tx_to].find((a) => a && V1_KNOWN_ACTORS[a.toLowerCase()]) ?? e.tx_from,
      txHash: e.tx_hash,
      blockNumber: e.block_number,
      timestamp: e.timestamp,
      date: new Date(e.timestamp * 1000).toISOString().slice(0, 10),
      path,
      tokenIn: path[0][0],
      tokenOut: path[path.length - 1][0],
      amountInUsd: amount,
      amountOutUsd: amount,
    };
    return e.kind === "swap"
      ? [{ ...base, type: "swap" as const, origin: v1SwapOrigin(e), receiver: e.actor ?? "", fees: { treasuryFeeIou: null, lpFeeIou: null } }]
      : [{ ...base, type: "rebalance" as const }];
  });
}
