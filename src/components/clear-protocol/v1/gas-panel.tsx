"use client";

import { Bar, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useClearV1Gas, type ClearV1Gas } from "@/hooks/use-clear-v1";
import { GasTable } from "./gas-table";
import { money, shortDate } from "./helpers";

/** Wallet categories in the order the bars stack. */
const CATEGORIES = [
  { key: "oracle", label: "Oracle keeper", color: "hsl(199 89% 55%)" },
  { key: "rebalance", label: "Rebalancer", color: "hsl(340 70% 60%)" },
  { key: "admin", label: "Admin", color: "hsl(38 92% 60%)" },
  { key: "other", label: "Other", color: "hsl(240 5% 65%)" },
] as const;
type Category = (typeof CATEGORIES)[number]["key"];
type Row = { date: string; total: number; cumulative: number } & Record<Category, number>;

const TICK = { fontSize: 12, fill: "var(--muted-foreground)" };
const DAY_MS = 86_400_000;

/** One row per calendar day from the first tx to today, quiet days at zero, in USD of gas. */
function dailyRows(gas: ClearV1Gas): Row[] {
  const byDate = new Map<string, Row>();
  const empty = (date: string): Row => ({ date, total: 0, cumulative: 0, oracle: 0, rebalance: 0, admin: 0, other: 0 });
  for (const w of gas.wallets) {
    for (const d of w.daily) {
      const row = byDate.get(d.date) ?? empty(d.date);
      row[w.category] += d.usd ?? 0;
      row.total += d.usd ?? 0;
      byDate.set(d.date, row);
    }
  }
  const dates = [...byDate.keys()].sort();
  if (!dates.length) return [];
  const rows: Row[] = [];
  let cumulative = 0;
  for (let t = Date.parse(dates[0]); t <= Date.now(); t += DAY_MS) {
    const date = new Date(t).toISOString().slice(0, 10);
    const row = byDate.get(date) ?? empty(date);
    cumulative += row.total;
    rows.push({ ...row, cumulative });
  }
  return rows;
}

function GasTooltip({ active, payload }: { active?: boolean; payload?: { payload: Row }[] }) {
  const row = payload?.[0]?.payload;
  if (!active || !row) return null;
  const line = (name: string, value: number, color?: string) => (
    <div key={name} className="flex items-center justify-between gap-4">
      <span className="inline-flex items-center gap-1.5">
        {color && <span className="h-2 w-2 rounded-full" style={{ background: color }} aria-hidden />}
        {name}
      </span>
      <span className="font-medium tabular-nums">{money(value)}</span>
    </div>
  );
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2 text-xs shadow-md">
      <p className="text-muted-foreground mb-1">{shortDate(row.date)}</p>
      {CATEGORIES.filter((c) => row[c.key] > 0).map((c) => line(c.label, row[c.key], c.color))}
      {line("Day total", row.total)}
      {line("Since start", row.cumulative)}
    </div>
  );
}

function Tile({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="rounded-xl border bg-card px-3 sm:px-4 py-3">
      <div className="text-xs font-medium text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-xl sm:text-2xl font-semibold tabular-nums">{value}</div>
      <div className="hidden sm:block text-xs text-muted-foreground">{note}</div>
    </div>
  );
}

/** The control center's /gas/ page: what the protocol's own wallets spend on gas, then each wallet's runway. */
export function GasPanel() {
  const query = useClearV1Gas();
  if (query.isError && !query.data) return <p className="text-sm text-muted-foreground">Gas data unavailable</p>;
  if (!query.data) return <div className="h-72 bg-muted/50 rounded-xl animate-pulse" />;
  return <GasContent gas={query.data} />;
}

function GasContent({ gas }: { gas: ClearV1Gas }) {
  const rows = dailyRows(gas);
  // An older Worker sends no USD per day: that is unknown, not zero.
  const hasUsd = gas.wallets.some((w) => w.daily.some((d) => d.usd !== undefined));
  const total = rows.at(-1)?.cumulative ?? 0;
  const spend = (days: number) => gas.wallets.reduce((a, w) => a + (w.spend.find((s) => s.days === days)?.usd ?? 0), 0);
  const shown = CATEGORIES.filter((c) => rows.some((r) => r[c.key] > 0));

  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <div className="grid grid-cols-3 gap-2 sm:gap-3">
          <Tile label="Gas since start" value={hasUsd ? money(total) : "-"}
            note={rows.length ? `Since ${shortDate(rows[0].date)}` : "No tx yet"} />
          <Tile label="Gas 30D" value={money(spend(30))} note={`${money(spend(30) / 30)} a day`} />
          <Tile label="Gas 7D" value={money(spend(7))} note={`${money(spend(7) / 7)} a day`} />
        </div>
        <div className="rounded-xl border bg-card px-3 sm:px-4 py-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2">
            <h2 className="text-base font-semibold">Gas cost per day</h2>
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {shown.map((c) => (
                <span key={c.key} className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full" style={{ background: c.color }} aria-hidden />{c.label}
                </span>
              ))}
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-3 bg-foreground/60" aria-hidden />Since start
              </span>
            </div>
          </div>
          {!hasUsd ? (
            <div className="flex items-center justify-center h-52 text-sm text-muted-foreground">Data unavailable</div>
          ) : (
            <ResponsiveContainer width="100%" height={240}>
              <ComposedChart data={rows} margin={{ top: 8, right: 4, bottom: 0, left: 4 }}>
                <XAxis dataKey="date" tickFormatter={shortDate} tick={TICK} axisLine={false} tickLine={false}
                  interval="preserveStartEnd" minTickGap={28} />
                <YAxis yAxisId="day" orientation="right" tickFormatter={money} tick={TICK} axisLine={false} tickLine={false} width={56} />
                {/* The running total has its own scale but no axis: its values show on hover. */}
                <YAxis yAxisId="cum" hide />
                <Tooltip content={<GasTooltip />} cursor={{ fill: "rgba(161, 161, 170, 0.1)" }} />
                {shown.map((c, i) => (
                  <Bar key={c.key} yAxisId="day" dataKey={c.key} stackId="gas" fill={c.color} maxBarSize={28}
                    isAnimationActive={false} radius={i === shown.length - 1 ? [3, 3, 0, 0] : 0} />
                ))}
                <Line yAxisId="cum" dataKey="cumulative" type="monotone" stroke="var(--foreground)" strokeOpacity={0.6}
                  strokeWidth={1.5} dot={false} isAnimationActive={false} />
              </ComposedChart>
            </ResponsiveContainer>
          )}
          <p className="mt-2 text-xs text-muted-foreground">
            Gas paid by the protocol&apos;s own wallets, at the ETH price of each tx. Bars per day, with the running total as a line: hover a day for both.
          </p>
        </div>
      </div>
      <GasTable gas={gas} />
    </div>
  );
}
