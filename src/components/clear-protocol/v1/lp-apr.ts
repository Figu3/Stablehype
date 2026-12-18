import type { ClearV1Overview } from "@/hooks/use-clear-v1";
import { money } from "./helpers";

type LpApr = NonNullable<ClearV1Overview["reserveLpApr7d"]>[number];

export const pct = (v: number) => `${v.toFixed(2)}%`;

/**
 * The hover text of a reserve's 7D LP APR: the share price move, then its parts. A redemption
 * price change in the oracle has its own line, shown only when one moved the share price: it marks
 * the holdings up or down with no token moving, so it is neither a fee nor a trade.
 */
export const aprTitle = (a: LpApr) => [
  a.navApr != null && a.navStart != null && a.navEnd != null
    ? `Share price ${a.navStart.toFixed(5)} to ${a.navEnd.toFixed(5)} over ${a.navDays} days: ${pct(a.navApr)} a year`
    : "Share price APR: not enough history",
  a.apr != null ? `Swap and flash-loan fees: ${pct(a.apr)} (${money(a.lpFees)} over ${a.days} ${a.days === 1 ? "day" : "days"})` : null,
  a.remarkApr ? `Oracle redemption price changes: ${pct(a.remarkApr)}` : null,
  a.otherApr != null ? `Deposits, withdrawals and rebalances: ${pct(a.otherApr)}` : null,
].filter(Boolean).join("\n");
