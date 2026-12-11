"use client";

import { Bar, BarChart, Cell, LabelList, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { ClearV1Overview, ClearV1Period } from "@/hooks/use-clear-v1";
import { IS_CONTROL_SITE } from "@/lib/site-mode";
import { bps, countedVolume, inBps, mmFeesOf, money, shortDate, volumeBar } from "./helpers";

export type Metric = "volume" | "fees" | "avgFee" | "rebalances";
type Day = ClearV1Overview["daily"][number];

/** Who receives a swap fee, in the order the bars stack. */
export const FEE_PARTS = [
  { key: "lp", label: "LPs", color: "hsl(199 89% 55%)" },
  { key: "treasury", label: "Treasury", color: "hsl(221 70% 58%)" },
  { key: "trader", label: "Traders", color: "hsl(280 55% 65%)" },
] as const;
type FeePart = (typeof FEE_PARTS)[number]["key"];
export type FeeSplit = Record<FeePart, number>;

const sumSplit = (f: FeeSplit) => f.lp + f.treasury + f.trader;

/**
 * Who earns the protocol's fees, in the order the fees chart stacks them. LPs: swap and flash loan
 * fees. Treasury: its cut of swap fees. Single-asset: its cut of single-asset deposits and
 * withdrawals, which is where fee bypasses pay. MM: what Sève took on its own Base rebalances, at
 * par, shown on the control center only, never on the investor page. The trader rebate is paid
 * back to the swapper, so it is not a fee anyone earns.
 */
export const EARNER_PARTS = [
  { key: "lpFee", label: "LPs", color: "hsl(199 89% 55%)" },
  { key: "treasuryFee", label: "Treasury", color: "hsl(221 70% 58%)" },
  { key: "singleAssetFee", label: "Single-asset", color: "hsl(38 92% 60%)" },
  ...(IS_CONTROL_SITE ? [{ key: "mmFee", label: "MM", color: "hsl(340 70% 60%)" } as const] : []),
] as const;
type EarnerPart = "lpFee" | "treasuryFee" | "singleAssetFee" | "mmFee";
export type EarnerSplit = Partial<Record<EarnerPart, number>>;

const sumEarners = (e: EarnerSplit) => Object.values(e).reduce<number>((a, v) => a + (v ?? 0), 0);

/** A period's fees by who earned them, in dollars. */
export function periodEarnerSplit(p: ClearV1Period): EarnerSplit {
  const r = p.revenue;
  return {
    lpFee: r.swapLp + r.flashLp, treasuryFee: r.swapTreasury, singleAssetFee: r.singleAssetTreasury,
    ...(IS_CONTROL_SITE ? { mmFee: mmFeesOf(p) } : {}),
  };
}

/**
 * One day's fees by who earned them, in dollars. Undefined: an older Worker sent no split. Before the
 * Worker sent single-asset and flash fees apart, they are what revenue holds beyond swap fees.
 */
export function dayEarnerSplit(d: Day): EarnerSplit | undefined {
  if (!d.swapFees) return undefined;
  const flash = d.flashLpFees ?? 0;
  const singleAsset = d.singleAssetFees ?? Math.max(0, d.revenue - d.swapFees.lp - d.swapFees.treasury - flash);
  return {
    lpFee: d.swapFees.lp + flash, treasuryFee: d.swapFees.treasury, singleAssetFee: singleAsset,
    ...(IS_CONTROL_SITE ? { mmFee: d.mmNet ?? d.mmFees ?? 0 } : {}),
  };
}

/**
 * The volume chart's categories stacked on the day's swaps: single-asset conversions that paid the fee
 * (counted as volume) and, on the control center, fee bypasses that paid nothing (not counted).
 */
export const PAID_BYPASS = { label: "Single-asset conversions, fee paid", color: "hsl(25 90% 55%)" } as const;
export const BYPASS = { label: "Fee bypasses, no fee", color: "hsl(38 92% 60%)" } as const;

/**
 * True when the volume chart stacks fee bypasses on swaps: on the control center, like the note
 * about them, and only over days that had one.
 */
export const showsBypass = (daily: Day[] | undefined, days: number) =>
  (daily ?? []).slice(-days).some((d) => { const b = volumeBar(d, IS_CONTROL_SITE); return b.paid + b.free > 0; });

/** Swap fees of a period by recipient, in bps of swap volume. Null without volume. */
export function periodFeeSplit(p: ClearV1Period): FeeSplit | null {
  const of = (v: number) => inBps(v, p.swapVolume);
  const lp = of(p.revenue.swapLp), treasury = of(p.revenue.swapTreasury), trader = of(p.revenue.traderRebate);
  return lp === null || treasury === null || trader === null ? null : { lp, treasury, trader };
}

/** One day's swap fees by recipient in bps. A day without swaps has no fee rate. */
function dayFeeSplit(d: Day): FeeSplit | null | undefined {
  if (!d.swapFees) return undefined;
  if (d.swapVolume <= 0) return null;
  const of = (v: number) => (v / d.swapVolume) * 10_000;
  return { lp: of(d.swapFees.lp), treasury: of(d.swapFees.treasury), trader: of(d.swapFees.trader) };
}

/**
 * Rebalanced value against the reserves it moved: the share of gross TVL rebalanced per day, as a
 * fraction, over the last `days` calendar days. Volume and TVL are summed over the same days, the ones
 * with a TVL snapshot, so the rate reads the same whatever the window. Null when it cannot be known.
 */
export function rebalanceTurnover(overview: ClearV1Overview, days: number): number | null {
  if (overview.daily.every((d) => d.rebalanceVolume === undefined)) return null;
  const since = Number.isFinite(days) ? new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10) : "";
  const volumeOn = new Map(overview.daily.map((d) => [d.date, d.rebalanceVolume ?? 0]));
  let volume = 0, tvl = 0;
  for (const d of overview.dailyTvl) {
    if (d.date < since || d.grossTvl === null || d.grossTvl <= 0) continue;
    volume += volumeOn.get(d.date) ?? 0;
    tvl += d.grossTvl;
  }
  return tvl > 0 ? volume / tvl : null;
}

/** A share as a percentage, with a decimal while it is small. */
export const percent = (fraction: number) => {
  const v = fraction * 100;
  return `${v < 10 ? v.toFixed(1) : Math.round(v)}%`;
};

export const METRICS: {
  value: Metric;
  label: string;
  title: string;
  series: string;
  color: string;
  empty: string;
  format: (v: number) => string;
  /** The day's bar. Undefined: an older Worker did not send it. Null: no value that day. */
  pick: (d: Day) => number | null | undefined;
  /** Headline of the tile for a period of `days` calendar days (Infinity: all time). */
  headline: (p: ClearV1Period, overview: ClearV1Overview, days: number) => string | undefined;
  /** Totals that can be compared with the window before. Rates are not compared. */
  total?: (p: ClearV1Period) => number | undefined;
  previous?: (p: ClearV1Period) => number | undefined;
}[] = [
  // Volume that earns the protocol: swaps, plus single-asset conversions that paid the fee, each its own category.
  { value: "volume", label: "Volume", title: "Daily swap volume", series: "Swap volume",
    color: "hsl(263 70% 62%)", empty: "No swaps in this period", format: money,
    pick: (d) => d.swapVolume, headline: (p) => money(countedVolume(p)),
    total: (p) => countedVolume(p),
    previous: (p) => (p.previous ? p.previous.swapVolume + (p.previous.feeBypassPaidVolume ?? 0) : undefined) },
  // On the control center the fees include what the market maker took, so the tile and the chart
  // show everything the protocol's flow paid out, split by who earned it.
  { value: "fees", label: "Fees", title: IS_CONTROL_SITE ? "Daily fees by earner, MM net of its exit and gas, at par" : "Daily fees by earner", series: "Fees",
    color: "hsl(38 92% 60%)", empty: "No fees in this period", format: money,
    pick: (d) => { const e = dayEarnerSplit(d); return e ? sumEarners(e) : undefined; },
    headline: (p) => money(sumEarners(periodEarnerSplit(p))),
    total: (p) => sumEarners(periodEarnerSplit(p)),
    previous: (p) => {
      if (!p.previous) return undefined;
      if (!IS_CONTROL_SITE) return p.previous.revenue;
      const mm = p.previous.mmNet ?? p.previous.mmFees;
      return mm === undefined ? undefined : p.previous.revenue + mm;
    } },
  { value: "avgFee", label: "Average fee", title: "Daily average swap fee in bps, by recipient", series: "Average fee",
    color: FEE_PARTS[0].color, empty: "No swaps in this period", format: bps,
    pick: (d) => { const s = dayFeeSplit(d); return s ? sumSplit(s) : s; },
    headline: (p) => { const s = periodFeeSplit(p); return s ? bps(sumSplit(s)) : undefined; } },
  { value: "rebalances", label: "Rebalances", title: "Daily rebalance volume", series: "Rebalance volume",
    color: "hsl(160 60% 45%)", empty: "No rebalances in this period", format: money,
    pick: (d) => d.rebalanceVolume,
    headline: (_p, overview, days) => {
      const t = rebalanceTurnover(overview, days);
      return t === null ? undefined : percent(t);
    } },
];

/** Above this many bars a label on each one collides, so only the peak is labelled. */
const LABEL_EVERY_BAR_UP_TO = 14;
const TICK = { fontSize: 12, fill: "var(--muted-foreground)" };

interface Row extends Partial<FeeSplit>, EarnerSplit {
  date: string; value: number; label: string; rebalanceCount?: number; split?: FeeSplit;
  /** The day's fees by earner, on the fees chart. */
  earners?: EarnerSplit;
  /** The earner drawn last above zero: it carries the rounded top and the label. A loss is drawn below zero. */
  topEarner?: EarnerPart;
  /** Conversions stacked on the day's swaps, when the chart shows them: fee paid, and no fee. */
  paid?: number;
  free?: number;
}

function ChartTooltip({ active, payload, series, color, format }: {
  active?: boolean;
  payload?: { payload: Row }[];
  series: string;
  /** The series' own colour, shown as a dot when another series is stacked on it. */
  color: string;
  format: (v: number) => string;
}) {
  const row = payload?.[0]?.payload;
  if (!active || !row) return null;
  const line = (name: string, value: string, color?: string) => (
    <div key={name} className="flex items-center justify-between gap-4">
      <span className="inline-flex items-center gap-1.5">
        {color && <span className="h-2 w-2 rounded-full" style={{ background: color }} aria-hidden />}
        {name}
      </span>
      <span className="font-medium tabular-nums">{value}</span>
    </div>
  );
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2 text-xs shadow-md">
      <p className="text-muted-foreground mb-1">{shortDate(row.date)}</p>
      {line(series, format(row.value), row.paid !== undefined ? color : undefined)}
      {row.paid !== undefined && line(PAID_BYPASS.label, format(row.paid), PAID_BYPASS.color)}
      {row.paid !== undefined && line("Counted volume", format(row.value + row.paid))}
      {row.free !== undefined && row.free > 0 && line(BYPASS.label, format(row.free), BYPASS.color)}
      {row.split && FEE_PARTS.map((part) => line(part.label, bps(row.split![part.key]), part.color))}
      {row.earners && EARNER_PARTS.map((part) => line(part.label, money(row.earners![part.key] ?? 0), part.color))}
      {row.rebalanceCount !== undefined && line("Rebalances", String(row.rebalanceCount))}
    </div>
  );
}

/** Daily bars for one metric over the last `days` calendar days the series covers. */
export function DailyChart({ daily, metric, days }: { daily: Day[] | undefined; metric: Metric; days: number }) {
  const m = METRICS.find((x) => x.value === metric)!;
  const shown = (daily ?? []).slice(-days);
  const stacked = metric === "avgFee";
  const byEarner = metric === "fees";
  const withBypass = metric === "volume" && showsBypass(daily, days);
  // The bar's height: with conversions stacked on it, every category together.
  const height = (d: Day) => (withBypass ? volumeBar(d, IS_CONTROL_SITE).total : m.pick(d) ?? 0);

  // An older Worker does not send the field at all: that is unknown, not zero.
  const unavailable = shown.length > 0 && shown.every((d) => m.pick(d) === undefined);
  const peak = Math.max(0, ...shown.map(height));
  const labelAll = shown.length <= LABEL_EVERY_BAR_UP_TO;
  const rows: Row[] = shown.map((d) => {
    const value = m.pick(d) ?? 0;
    const top = height(d);
    const split = stacked ? dayFeeSplit(d) ?? undefined : undefined;
    const earners = byEarner ? dayEarnerSplit(d) : undefined;
    return {
      date: d.date,
      value,
      ...(withBypass ? (({ paid, free }) => ({ paid, free: IS_CONTROL_SITE ? free : undefined }))(volumeBar(d, IS_CONTROL_SITE)) : {}),
      // On the bps chart the unit is in the title, and "16.25 bps" wraps above a narrow bar.
      label: top > 0 && (labelAll || top === peak) ? (stacked ? top.toFixed(2) : m.format(top)) : "",
      rebalanceCount: metric === "rebalances" ? d.rebalanceCount : undefined,
      split,
      ...split,
      earners,
      ...earners,
      topEarner: earners && [...EARNER_PARTS].reverse().find((part) => (earners[part.key] ?? 0) > 0)?.key,
    };
  });
  // A rate averages over the volume behind it, not over days: a quiet day must not count as much as a busy one.
  const volume = shown.reduce((a, d) => a + d.swapVolume, 0);
  const average = stacked
    ? inBps(shown.reduce((a, d) => a + (d.swapFees ? sumSplit(d.swapFees) : 0), 0), volume) ?? 0
    : rows.length ? rows.reduce((a, r) => a + r.value, 0) / rows.length : 0;

  if (!daily) return <div className="h-52 bg-muted/50 rounded animate-pulse" />;
  if (unavailable) {
    return <div className="flex items-center justify-center h-52 text-sm text-muted-foreground">Data unavailable</div>;
  }
  if (shown.every((d) => height(d) === 0)) {
    return <div className="flex items-center justify-center h-52 text-sm text-muted-foreground">{m.empty}</div>;
  }
  const bar = { maxBarSize: 44, isAnimationActive: false } as const;
  const top = <LabelList dataKey="label" position="top" fontSize={12} fill="var(--foreground)" />;
  const ROUND: [number, number, number, number] = [3, 3, 0, 0];
  const hasLoss = byEarner && rows.some((r) => EARNER_PARTS.some((part) => (r[part.key] ?? 0) < 0));
  return (
    <ResponsiveContainer width="100%" height={208}>
      {/* sign: gains stack up from zero, losses (the MM on a bad day) down from it. */}
      <BarChart data={rows} stackOffset="sign" margin={{ top: 20, right: withBypass ? 112 : 88, bottom: 0, left: 4 }}>
        <XAxis dataKey="date" tickFormatter={shortDate} tick={TICK} axisLine={false} tickLine={false}
          interval="preserveStartEnd" minTickGap={28} />
        <YAxis tickFormatter={stacked ? (v: number) => `${v}` : money} tick={TICK} axisLine={false} tickLine={false} width={56} />
        <Tooltip content={<ChartTooltip series={m.series} color={m.color} format={m.format} />} cursor={{ fill: "rgba(161, 161, 170, 0.1)" }} />
        <ReferenceLine y={average} stroke="var(--muted-foreground)" strokeDasharray="3 4" strokeOpacity={0.6}
          label={{ value: `${withBypass ? "swap avg" : "avg"} ${m.format(average)}`, position: "right", fontSize: 12, fill: "var(--muted-foreground)" }} />
        {stacked ? FEE_PARTS.map((part, i) => (
          <Bar key={part.key} dataKey={part.key} stackId="fee" fill={part.color} {...bar}
            radius={i === FEE_PARTS.length - 1 ? [3, 3, 0, 0] : 0}>
            {i === FEE_PARTS.length - 1 && top}
          </Bar>
        )) : byEarner ? [
          ...(hasLoss ? [<ReferenceLine key="zero" y={0} stroke="var(--muted-foreground)" strokeOpacity={0.5} />] : []),
          ...EARNER_PARTS.map((part) => (
            <Bar key={part.key} dataKey={part.key} stackId="earner" fill={part.color} {...bar}>
              {rows.map((r) => <Cell key={r.date} {...({ radius: r.topEarner === part.key ? ROUND : 0 } as object)} />)}
              <LabelList dataKey={(o: Record<string, unknown>) => (o.topEarner === part.key ? o.label : "")} position="top" fontSize={12} fill="var(--foreground)" />
            </Bar>
          )),
        ] : withBypass ? [
          // The swaps keep their rounded top on a day with no bypass over them.
          <Bar key="value" dataKey="value" stackId="volume" fill={m.color} {...bar}>
            {rows.map((r) => <Cell key={r.date} {...({ radius: r.paid || r.free ? 0 : ROUND } as object)} />)}
          </Bar>,
          <Bar key="paid" dataKey="paid" stackId="volume" fill={PAID_BYPASS.color} {...bar}>
            {rows.map((r) => <Cell key={r.date} {...({ radius: r.free ? 0 : ROUND } as object)} />)}
            {!IS_CONTROL_SITE && top}
          </Bar>,
          // The label rides the top of the stack.
          ...(IS_CONTROL_SITE ? [<Bar key="free" dataKey="free" stackId="volume" fill={BYPASS.color} fillOpacity={0.4} radius={ROUND} {...bar}>{top}</Bar>] : []),
        ] : (
          <Bar dataKey="value" fill={m.color} radius={ROUND} {...bar}>{top}</Bar>
        )}
      </BarChart>
    </ResponsiveContainer>
  );
}
