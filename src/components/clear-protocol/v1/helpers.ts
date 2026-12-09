import { V1_TOKENS, type ActorKind, type OriginKind, type V1Token } from "@shared/lib/clear-v1-config";
import type { ClearV1Period } from "@/hooks/use-clear-v1";
import { formatUSD } from "../format";

export const STALE = "oracle stale";

export const usd = (v: number | null | undefined, fallback = STALE) =>
  v === null || v === undefined ? fallback : v === 0 ? "$0" : formatUSD(v);

export const shortAddr = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}...${a.slice(-4)}` : a);

/** Tokens as the API serves them: the static seed plus discovered reserves' tokens. */
export type TokenMap = Record<string, V1Token>;

/** Symbol for a known token, else a shortened address. */
export const tokenLabel = (address: string | null, tokens: TokenMap = V1_TOKENS) =>
  address === null ? "-" : (tokens[address.toLowerCase()]?.symbol ?? V1_TOKENS[address.toLowerCase()]?.symbol ?? shortAddr(address));

/** Badge colours for a known actor's tag. Static strings: Tailwind cannot see built ones. */
export const ACTOR_TAG_CLASS: Record<ActorKind, string> = {
  mev: "bg-red-500/15 text-red-400",
  team: "bg-violet-500/15 text-violet-400",
  keeper: "bg-emerald-500/15 text-emerald-400",
  aggregator: "bg-sky-500/15 text-sky-400",
  relayer: "bg-amber-500/15 text-amber-400",
};

/** Badge colours for a swap's origin. Discovered = a router we are not integrated with. */
export const ORIGIN_CLASS: Record<OriginKind, string> = {
  integration: "bg-sky-500/15 text-sky-400",
  bot: "bg-red-500/15 text-red-400",
  team: "bg-violet-500/15 text-violet-400",
  direct: "bg-muted text-foreground/80",
  discovered: "bg-amber-500/15 text-amber-400",
  other: "bg-muted/50 text-muted-foreground",
};

export const amount =(v: number | null) =>
  v === null ? STALE : v.toLocaleString("en-US", { maximumFractionDigits: 0 });

/** Dollars that keep their cents under $10: fees run to cents a day and must not round to "$6". */
export const money = (v: number) => (v === 0 ? "$0" : Math.abs(v) < 10 ? `$${v.toFixed(2)}` : formatUSD(v));

/**
 * What the market maker, Sève, took on Base rebalances. An older Worker sends the reserve's result
 * only, which also holds what outside callers of rebalanceSwap took.
 */
export const mmFeesOf = (p: ClearV1Period) => p.mmFees ?? -p.revenue.rebalanceResult;

/** One line on the period's fee bypasses, or null when there is none to report. */
export function feeBypassNote(p: ClearV1Period): string | null {
  const b = p.feeBypass;
  if (!b || b.txs === 0) return null;
  return `${b.txs} fee ${b.txs === 1 ? "bypass" : "bypasses"}, ${money(b.volume)} deposited as one asset and withdrawn as another in the same transaction: `
    + `not counted as swap volume, ${money(b.fees)} paid to the treasury`;
}

/**
 * One line on the period's rebalances by outside callers, or null when there is none. rebalanceSwap
 * is open to anyone at the redemption price, so they are conversions that pay nobody a fee.
 */
export function outsideRebalanceNote(p: ClearV1Period): string | null {
  const o = p.outsideRebalance;
  if (!o || o.count === 0) return null;
  const who = o.count === 1 ? "1 rebalance by an outside caller" : `${o.count} rebalances by outside callers`;
  return `${who}, ${money(o.volume)} converted at the redemption price: no swap fee, and no MM fee for Sève`;
}

/**
 * A day's bar on the volume chart: its swaps, and the fee bypasses stacked on them where they are
 * shown. A bypass converts one asset into another through the reserve like a swap does, so it sits
 * beside swap volume, as its own figure and never inside it.
 */
export function volumeBar(d: { swapVolume: number; feeBypassVolume?: number }, showBypass: boolean) {
  const bypass = showBypass ? d.feeBypassVolume ?? 0 : 0;
  return { swaps: d.swapVolume, bypass, total: d.swapVolume + bypass };
}

/** The line under the volume tile: the swaps, and the period's fee bypasses where they are shown. */
export function volumeSub(p: ClearV1Period, showBypass: boolean): string {
  const swaps = `${p.swapCount} ${p.swapCount === 1 ? "swap" : "swaps"}`;
  const b = p.feeBypass;
  if (!showBypass || !b || b.txs === 0) return swaps;
  return `${swaps}, plus ${money(b.volume)} in ${b.txs} fee ${b.txs === 1 ? "bypass" : "bypasses"}`;
}

/** A window of the activity panel: a count of UTC days ending today, or everything indexed. */
export type ActivityWindow = number | "all";

/**
 * The window's name. Every window is made of whole UTC days and ends with today, so the 1-day one
 * is today since 00:00 UTC, never the last 24 hours: it is named for that, so it is not read
 * against a rolling 24 hours elsewhere.
 */
export const windowLabel = (w: ActivityWindow) => (w === "all" ? "All time" : w === 1 ? "Today" : `${w}D`);

/** A tile's label for a metric: "7D volume", "Today's MM fees". */
export function tileLabel(w: ActivityWindow, metric: string): string {
  const name = metric.replace(/^[A-Z][a-z]/, (s) => s.toLowerCase());
  return w === 1 ? `Today's ${name}` : `${windowLabel(w)} ${name}`;
}

/** What a window's change is measured against. */
export const priorLabel = (days: number) => (days === 1 ? "vs yesterday" : `vs prior ${days}d`);

/** Where the window's days start, said once beside the switch. */
export const windowCaption = (w: ActivityWindow) =>
  w === 1 ? "Since 00:00 UTC, not the last 24 hours" : w === "all" ? "UTC days" : "UTC days, today included";

/** "2026-11-04" as "Nov 4". */
export const shortDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/**
 * Seconds since a feed's last push, as of the read that saw it. The keeper pushes just inside
 * the TTL and state is read every 15 minutes, so measuring against the viewer's clock calls a
 * feed stale when it has only been pushed again since the read.
 */
export const feedAge = (f: { lastUpdate: number | null }, readAt: number) =>
  f.lastUpdate === null ? null : Math.max(0, readAt - f.lastUpdate);

export const feedStale = (f: { lastUpdate: number | null; ttl: number | null }, readAt: number) => {
  const age = feedAge(f, readAt);
  return age !== null && f.ttl !== null && age > f.ttl;
};

/** Basis points to two decimals: swap fees sit near 2 bps, so whole numbers would hide the split. */
export const bps = (v: number) => `${v.toFixed(2)} bps`;

/** `part` of `whole` in basis points, or null when there is nothing to divide by. */
export const inBps = (part: number, whole: number) => (whole > 0 ? (part / whole) * 10_000 : null);
