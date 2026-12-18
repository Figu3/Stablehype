import { describe, expect, it } from "vitest";
import { handleClearV1Window } from "../clear-v1-window";
import { SEVE_SAFES, V1_BASE_RESERVE } from "@shared/lib/clear-v1-config";

const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const USDT = "0xdac17f958d2ee523a2206206994597c13d831ec7";

function fakeDb(events: { timestamp: number }[], syncedAt: number | null) {
  return {
    prepare(sql: string) {
      let binds: unknown[] = [];
      const stmt = {
        bind(...b: unknown[]) { binds = b; return stmt; },
        async all() {
          if (sql.includes("clear_v1_snapshots")) return { results: [] };
          const [from, to] = binds as number[];
          return { results: events.filter((e) => e.timestamp >= from && e.timestamp < to) };
        },
        async first() { return sql.includes("cron_health") ? { last_success: syncedAt } : null; },
      };
      return stmt;
    },
  } as unknown as D1Database;
}

const ev = (tx: string, ts: number, extra: object = {}) => ({
  tx_hash: tx, timestamp: ts, date: "2026-12-09", contract: V1_BASE_RESERVE, kind: "swap",
  actor: null, tx_from: null, token_in: USDT, token_out: USDC, amount_in_raw: "1", amount_out_raw: "1",
  volume_token: USDC, volume_units: 100, fee_token: USDT,
  fee_treasury_units: 0.03, fee_lp_units: 0, fee_trader_units: 0, ...extra,
});

const call = (db: D1Database, qs: string) =>
  handleClearV1Window(db, new URL(`https://x/api/clear-v1-window?${qs}`));

describe("clear-v1-window", () => {
  it("sums swaps inside [from, to) and counts a two-leg swap once", async () => {
    const db = fakeDb([
      ev("0xa", 1000), ev("0xa", 1000, { contract: "0x4ff500233d1898ae2ac5ad61296780ba35dcaed4" }),
      ev("0xb", 1500), ev("0xc", 2000), // 0xc is at `to`: excluded
    ], 1999);
    const body = await (await call(db, "from=1000&to=2000")).json();
    expect(body.swapCount).toBe(2);
    expect(body.swapVolume).toBe(200);
    expect(body.revenue.swapTreasury).toBeCloseTo(0.09);
    expect(body.eventsSyncedAt).toBe(1999);
  });

  it("counts Sève's rebalance take as MM fees", async () => {
    const seve = SEVE_SAFES[0].address;
    const db = fakeDb([
      ev("0xr", 1200, { kind: "rebalance", actor: seve, token_in: USDC, token_out: USDT,
        amount_in_raw: "1000000000", amount_out_raw: "1000500000", fee_treasury_units: 0 }),
    ], 1999);
    const body = await (await call(db, "from=1000&to=2000")).json();
    expect(body.mmFees).toBeCloseTo(0.5);
  });

  it("rejects a bad or too wide range", async () => {
    const db = fakeDb([], null);
    expect((await call(db, "from=2000&to=1000")).status).toBe(400);
    expect((await call(db, "from=0&to=900000")).status).toBe(400);
    expect((await call(db, "from=abc&to=1")).status).toBe(400);
  });
});
