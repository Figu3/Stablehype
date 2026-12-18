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

/**
 * The tag the Terminal's By column shows. An aggregator's name repeats the Origin column of a swap,
 * so it is left out there; a row with no origin (a rebalance) keeps it.
 */
export const byTag = <T extends { kind: ActorKind }>(tag: T | null | undefined, hasOrigin: boolean): T | null =>
  !tag || (tag.kind === "aggregator" && hasOrigin) ? null : tag;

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
export const money = (v: number): string =>
  v < 0 ? `-${money(-v)}` : v === 0 ? "$0" : v < 10 ? `$${v.toFixed(2)}` : formatUSD(v);

/**
 * What the market maker, Sève, kept on its Base rebalances: at par after its exit and gas. A Worker
 * that does not send the net sends the haircut alone (mmFees), and an older one still the reserve's
 * result only, which also holds what outside callers of rebalanceSwap took.
 */
export const mmFeesOf = (p: ClearV1Period) => p.mmNet ?? p.mmFees ?? -p.revenue.rebalanceResult;

const signed = (v: number) => `${v < 0 ? "-" : "+"}${money(Math.abs(v))}`;
const rebalances = (n: number) => `${n} ${n === 1 ? "rebalance" : "rebalances"}`;

/**
 * One line on how Sève's result splits by exit lane, or null when there is nothing to split. A DEX
 * exit sells the USDT inside the rebalance tx, under the redemption price it paid when the pool is
 * cheaper: its bps are what the lane made on the USDC it supplied.
 */
export function mmNote(p: ClearV1Period): string | null {
  const m = p.mmResult;
  if (!m || m.dex.rebalances + m.issuer.rebalances === 0) return null;
  const parts: string[] = [];
  if (m.issuer.rebalances > 0) parts.push(`issuer lane ${signed(m.issuer.net)} on ${rebalances(m.issuer.rebalances)}`);
  if (m.dex.rebalances > 0) {
    const b = inBps(m.dex.net, m.dex.volume);
    parts.push(`DEX exit lane ${signed(m.dex.net)} on ${rebalances(m.dex.rebalances)}${b === null ? "" : ` (${b.toFixed(2)} bps)`}`);
  }
  parts.push(`gas ${signed(-m.gasUsd)}`);
  return `MM net ${money(m.net)}: ${parts.join(", ")}; haircut before any exit ${money(m.haircut)}`;
}

/** Fee bypasses that paid nothing: what is left of the period's bypasses after the paid ones. */
const freeBypass = (b: NonNullable<ClearV1Period["feeBypass"]>) =>
  ({ txs: b.txs - (b.paidTxs ?? 0), volume: b.volume - (b.paidVolume ?? 0) });

/** One line on the period's fee bypasses, or null when there is none to report. */
export function feeBypassNote(p: ClearV1Period): string | null {
  const b = p.feeBypass;
  if (!b || b.txs === 0) return null;
  const head = `${b.txs} fee ${b.txs === 1 ? "bypass" : "bypasses"}, ${money(b.volume)} deposited as one asset and withdrawn as another in the same transaction, not swaps`;
  if (b.paidTxs === undefined) return `${head}: ${money(b.fees)} paid to the treasury`;
  const free = freeBypass(b);
  const parts = [];
  if (b.paidTxs > 0) parts.push(`${money(b.paidVolume ?? 0)} in ${b.paidTxs} that paid the fee, counted as volume apart from swaps`);
  if (free.txs > 0) parts.push(`${money(free.volume)} in ${free.txs} that paid nothing, not counted`);
  return `${head}: ${parts.join("; ")}; ${money(b.fees)} paid to the treasury`;
}

/** Volume that earns the protocol: swaps, plus single-asset conversions that paid the fee. */
export const countedVolume = (p: ClearV1Period) => p.swapVolume + (p.feeBypass?.paidVolume ?? 0);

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
 * A day's bar on the volume chart, each category apart: its swaps, the single-asset conversions that
 * paid the fee (volume that earns, shown on both sites), and the fee bypasses that paid nothing,
 * where those are shown. A bypass converts one asset into another like a swap, but is never a swap.
 */
export function volumeBar(d: { swapVolume: number; feeBypassVolume?: number; feeBypassPaidVolume?: number }, showFree: boolean) {
  const paid = d.feeBypassPaidVolume ?? 0;
  const free = showFree ? Math.max(0, (d.feeBypassVolume ?? 0) - paid) : 0;
  return { swaps: d.swapVolume, paid, free, total: d.swapVolume + paid + free };
}

/**
 * The line under the volume tile: the swaps, the conversions that paid a fee (counted, a category of
 * their own), and where they are shown the bypasses that paid nothing (not counted).
 */
export function volumeSub(p: ClearV1Period, showFree: boolean): string {
  let line = `${p.swapCount} ${p.swapCount === 1 ? "swap" : "swaps"}`;
  const b = p.feeBypass;
  if (!b || b.txs === 0) return line;
  if (b.paidTxs) {
    line += `, plus ${money(b.paidVolume ?? 0)} in ${b.paidTxs} single-asset ${b.paidTxs === 1 ? "conversion" : "conversions"} that paid a fee`;
  }
  const free = b.paidTxs === undefined ? b : freeBypass(b);
  if (showFree && free.txs > 0) {
    line += `; ${money(free.volume)} in ${free.txs} fee ${free.txs === 1 ? "bypass" : "bypasses"} that paid nothing, not counted`;
  }
  return line;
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
