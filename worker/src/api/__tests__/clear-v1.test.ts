import { describe, expect, it } from "vitest";
import { handleClearV1Activity, handleClearV1Gas, handleClearV1Overview } from "../clear-v1";
import { STATE_CACHE_KEY } from "../../cron/sync-clear-v1-state";
import { REMARKS_CACHE_KEY } from "../../lib/clear-v1-remarks";
import { V1_BASE_RESERVE, V1_GAS_WATCHLIST, V1_KYBER_EXECUTOR } from "@shared/lib/clear-v1-config";

const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const USDT = "0xdac17f958d2ee523a2206206994597c13d831ec7";
const day = (offset: number) => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);

type Handler = (sql: string, binds: unknown[]) => unknown[] | { value: string; updated_at: number } | null;

/** Fake D1: `handler` gets the SQL and bound values, and returns the rows. */
function fakeDb(handler: Handler) {
  const calls: { sql: string; binds: unknown[] }[] = [];
  const db = {
    prepare(sql: string) {
      let binds: unknown[] = [];
      const stmt = {
        bind(...b: unknown[]) { binds = b; return stmt; },
        async all() { calls.push({ sql, binds }); return { results: (handler(sql, binds) as unknown[]) ?? [] }; },
        async first() { calls.push({ sql, binds }); return handler(sql, binds) as unknown; },
      };
      return stmt;
    },
  };
  return { db: db as unknown as D1Database, calls };
}

const swap = (tx: string, date: string, units: number, extra: object = {}) => ({
  tx_hash: tx, date, contract: V1_BASE_RESERVE, kind: "swap", tx_to: null,
  token_in: USDT, token_out: USDC, amount_in_raw: "1", amount_out_raw: "1",
  volume_token: USDC, volume_units: units, fee_token: USDT,
  fee_treasury_units: 0, fee_lp_units: 0, fee_trader_units: 0, ...extra,
});

describe("clear-v1 overview", () => {
  it("nets Sève's haircut against its exit and gas: a DEX sale under the redemption price shows as a loss", async () => {
    // Shaped on tx 0xdf2769c4 of 2026-12-10: 10,794 USDC in, 10,798.32 USDT out, 10,796.16 USDT sold for 10,791.11 USDC.
    const now = Math.floor(Date.now() / 1000);
    const safe = "0x7552b3764b5e34a4d15565836885daa50c35ab85";
    const { db } = fakeDb((sql) => {
      if (sql.includes("FROM cache")) return null;
      if (sql.includes("kind = 'rebalance' AND contract")) {
        return [{ tx_hash: "0xa", timestamp: now, token_in: USDC, token_out: USDT, amount_in_raw: "10794000000", amount_out_raw: "10798320000" }];
      }
      if (sql.includes("FROM seve_transfers")) {
        return [
          { tx_hash: "0xa", timestamp: now, token: USDT, direction: "out", amount_raw: "10796160000" },
          { tx_hash: "0xa", timestamp: now, token: USDC, direction: "in", amount_raw: "10791110000" },
        ];
      }
      if (sql.includes("FROM clear_v1_gas_txs") && sql.includes("category = 'rebalance'")) return [{ timestamp: now, usd: 0.33 }];
      if (sql.includes("FROM clear_v1_events") && sql.includes("kind IN")) {
        return [{ ...swap("0xa", day(0), 0), kind: "rebalance", actor: safe, token_in: USDC, token_out: USDT,
          amount_in_raw: "10794000000", amount_out_raw: "10798320000", volume_units: 10_794 }];
      }
      return [];
    });
    const body = await (await handleClearV1Overview(db)).json() as {
      periods: { days: number; mmFees: number; mmNet: number; mmResult: { dex: { net: number }; gasUsd: number } }[];
      daily: { date: string; mmFees: number; mmNet: number }[];
    };
    const today = body.periods.find((p) => p.days === 1)!;
    expect(today.mmFees).toBeCloseTo(4.32, 6); // the haircut alone, as before
    expect(today.mmResult.dex.net).toBeCloseTo(-0.73, 6);
    expect(today.mmResult.gasUsd).toBeCloseTo(0.33, 6);
    expect(today.mmNet).toBeCloseTo(-1.06, 6);
    expect(body.daily.at(-1)!.mmNet).toBeCloseTo(-1.06, 6);
  });

  it("excludes yesterday from the 1-day window and counts a two-leg swap once", async () => {
    const events = [
      swap("0xa", day(0), 100),
      swap("0xa", day(0), 100, { contract: "0x4ff500233d1898ae2ac5ad61296780ba35dcaed4" }), // second leg, same tx
      swap("0xb", day(1), 50),
    ];
    const { db } = fakeDb((sql) => {
      if (sql.includes("FROM cache")) return null;
      if (sql.includes("FROM clear_v1_events") && sql.includes("kind IN")) return events;
      return [];
    });
    const body = await (await handleClearV1Overview(db)).json() as { periods: { days: number; swapVolume: number; reserveLegVolume: number; swapCount: number }[] };
    const [d1, d7] = body.periods;
    expect(d1.swapVolume).toBe(100);
    expect(d1.swapCount).toBe(1);
    expect(d1.reserveLegVolume).toBe(200);
    expect(d7.swapVolume).toBe(150);
    expect(d7.swapCount).toBe(2);
  });

  it("splits swap txs by origin, Kyber by its executor's fee, with Unlabeled last", async () => {
    const bot = "0x1111111111111111111111111111111111111111";
    const events = [
      swap("0xa", day(0), 100, { tx_to: "0x3727c31d4d4c5270290ffb20c4c358c84c0792c9", tx_from: "0xe" }), // DeFi Saver, Kyber inside
      swap("0xa", day(0), 100, { tx_to: "0x3727c31d4d4c5270290ffb20c4c358c84c0792c9", tx_from: "0xe", contract: "0x4ff500233d1898ae2ac5ad61296780ba35dcaed4" }),
      swap("0xb", day(0), 40, { tx_to: bot, tx_from: bot }),
      swap("0xc", day(0), 10, { tx_to: "0x2222222222222222222222222222222222222222", tx_from: "0xe" }),
    ];
    const { db, calls } = fakeDb((sql) => {
      if (sql.includes("FROM cache")) return null;
      if (sql.includes("FROM clear_v1_events") && sql.includes("kind IN")) return events;
      if (sql.includes("DISTINCT tx_hash") && sql.includes("alpha_fee")) return [{ tx_hash: "0xa" }];
      return [];
    });
    const body = await (await handleClearV1Overview(db)).json() as {
      periods: { origins: { kind: string; label: string; swaps: number; volume: number }[] }[];
    };
    expect(calls.find((c) => c.sql.includes("DISTINCT tx_hash"))?.binds).toEqual([V1_KYBER_EXECUTOR]);
    const split = Object.fromEntries(body.periods[0].origins.map((o) => [o.kind, [o.swaps, o.volume]]));
    expect(split).toEqual({
      bot: [1, 40], integration: [1, 100], discovered: [0, 0], direct: [0, 0], team: [0, 0], other: [1, 10],
    });
    expect(body.periods[0].origins.at(-1)?.label).toBe("Unlabeled");
  });

  it("fills quiet days with zeros and serves a 90-day period", async () => {
    const events = [swap("0xa", day(0), 100), swap("0xb", day(3), 50), swap("0xc", day(40), 10)];
    const { db } = fakeDb((sql) => {
      if (sql.includes("FROM cache")) return null;
      if (sql.includes("FROM clear_v1_events") && sql.includes("kind IN")) return events;
      return [];
    });
    const body = await (await handleClearV1Overview(db)).json() as {
      daily: { date: string; swapVolume: number; rebalanceCount: number }[];
      periods: { days: number; swapVolume: number; rebalanceVolume: number; previous: { swapVolume: number } | null }[];
    };
    expect(body.daily).toHaveLength(41);
    expect(body.daily[0].date).toBe(day(40));
    expect(body.daily.at(-1)!.date).toBe(day(0));
    expect(body.daily.find((d) => d.date === day(1))).toMatchObject({ swapVolume: 0, rebalanceCount: 0 });
    const p = (n: number) => body.periods.find((x) => x.days === n)!;
    expect(p(30).swapVolume).toBe(150);
    expect(p(90).swapVolume).toBe(160);
    expect(p(90).rebalanceVolume).toBe(0);
    // History starts 40 days back: it covers the 7 and 14 day windows whole, but not the 30 days before the last 30.
    expect(p(7).previous).toEqual({ swapVolume: 0, revenue: 0, rebalanceVolume: 0, mmFees: 0, mmNet: 0, feeBypassPaidVolume: 0 });
    expect(p(30).previous).toBeNull();
  });

  it("reports rebalance volume and count per day, apart from swap volume", async () => {
    const rebalance = (tx: string, date: string, units: number) =>
      swap(tx, date, units, { kind: "rebalance" });
    const events = [
      swap("0xa", day(0), 100),
      rebalance("0xr1", day(0), 40),
      rebalance("0xr2", day(0), 60),
      rebalance("0xr3", day(1), 25),
    ];
    const { db } = fakeDb((sql) => {
      if (sql.includes("FROM cache")) return null;
      if (sql.includes("FROM clear_v1_events") && sql.includes("kind IN")) return events;
      return [];
    });
    const body = await (await handleClearV1Overview(db)).json() as {
      daily: { date: string; swapVolume: number; rebalanceVolume: number; rebalanceCount: number }[];
    };
    const today = body.daily.find((d) => d.date === day(0))!;
    const yesterday = body.daily.find((d) => d.date === day(1))!;
    expect(today.swapVolume).toBe(100);
    expect(today.rebalanceVolume).toBe(100);
    expect(today.rebalanceCount).toBe(2);
    expect(yesterday.swapVolume).toBe(0);
    expect(yesterday.rebalanceVolume).toBe(25);
    expect(yesterday.rebalanceCount).toBe(1);
  });

  it("serves all-time totals and a daily series back to the first event", async () => {
    const events = [swap("0xa", day(0), 100), swap("0xb", day(200), 40, { fee_lp_units: 1 })];
    const { db } = fakeDb((sql) => {
      if (sql.includes("FROM cache")) return null;
      if (sql.includes("FROM clear_v1_events") && sql.includes("kind IN")) return events;
      return [];
    });
    const body = await (await handleClearV1Overview(db)).json() as {
      daily: { date: string }[];
      periods: { days: number; swapVolume: number }[];
      allTime: { days: number; swapVolume: number; swapCount: number; revenue: { total: number }; previous: unknown };
    };
    expect(body.periods.find((p) => p.days === 90)!.swapVolume).toBe(100);
    expect(body.allTime).toMatchObject({ days: 201, swapVolume: 140, swapCount: 2, previous: null });
    expect(body.allTime.revenue.total).toBe(1);
    expect(body.daily).toHaveLength(201);
    expect(body.daily[0].date).toBe(day(200));
  });

  it("counts MM fees on Sève's rebalances only, never an outside rebalancer's take", async () => {
    const SAFE = "0x7552b3764b5e34a4d15565836885daa50c35ab85";
    const BOT = "0x800c715a9d1798e9131db2592fb50f2476980149";
    // 2026-12-07: a bot took 66,858.14 USDT for 66,818.02 USDC, then Sève gave 8,562.56 USDT for 8,557.43 USDC.
    const outside = (tx: string, date: string) => swap(tx, date, 66_858.14, {
      kind: "rebalance", actor: BOT, token_in: USDC, token_out: USDT, amount_in_raw: "66818020000", amount_out_raw: "66858140000", volume_token: USDT,
    });
    const events = [
      outside("0xo", day(0)),
      swap("0xs", day(0), 8_557.426481, {
        kind: "rebalance", actor: SAFE, token_in: USDT, token_out: USDC, amount_in_raw: "8562564020", amount_out_raw: "8557426481",
      }),
      outside("0xp", day(1)),
    ];
    const { db } = fakeDb((sql) => {
      if (sql.includes("FROM cache")) return null;
      if (sql.includes("FROM clear_v1_events") && sql.includes("kind IN")) return events;
      return [];
    });
    const body = await (await handleClearV1Overview(db)).json() as {
      periods: { mmFees: number; mmVolume: number; rebalanceVolume: number; revenue: { rebalanceResult: number }; previous: { mmFees: number } | null }[];
      allTime: { mmFees: number };
      daily: { date: string; mmFees: number }[];
    };
    const d1 = body.periods[0];
    expect(d1.mmFees).toBeCloseTo(-5.137539, 6);
    expect(d1.mmVolume).toBeCloseTo(8_557.426481, 6);
    // The reserve's own figures still hold every rebalance.
    expect(d1.rebalanceVolume).toBeCloseTo(75_415.566481, 6);
    expect(d1.revenue.rebalanceResult).toBeCloseTo(-34.982461, 6);
    expect(body.allTime.mmFees).toBeCloseTo(-5.137539, 6);
    expect(body.daily.find((d) => d.date === day(0))!.mmFees).toBeCloseTo(-5.137539, 6);
    expect(body.daily.find((d) => d.date === day(1))!.mmFees).toBe(0);
    expect(d1.previous!.mmFees).toBe(0); // yesterday held the outside rebalance only
  });

  it("reports rebalances by outside callers apart from Sève's, in either direction", async () => {
    const SAFE = "0x7552b3764b5e34a4d15565836885daa50c35ab85";
    const BOT = "0x559cedf006cd7753bdc6fcc674611c458c92ce4a";
    const rebalance = (tx: string, date: string, actor: string, units: number) => swap(tx, date, units, {
      kind: "rebalance", actor, token_in: USDT, token_out: USDC, volume_token: USDC,
    });
    // 2026-12-08: a bot sold USDT to Base through rebalanceSwap, at the redemption price and with no fee.
    const events = [
      rebalance("0xa", day(0), BOT, 66_539.17),
      rebalance("0xb", day(0), BOT, 45_187),
      rebalance("0xs", day(0), SAFE, 21_356.2),
      rebalance("0xc", day(1), BOT, 100),
    ];
    const { db } = fakeDb((sql) => {
      if (sql.includes("FROM cache")) return null;
      if (sql.includes("FROM clear_v1_events") && sql.includes("kind IN")) return events;
      return [];
    });
    const body = await (await handleClearV1Overview(db)).json() as {
      periods: { rebalanceCount: number; outsideRebalance: { count: number; volume: number } }[];
      allTime: { outsideRebalance: { count: number; volume: number } };
    };
    expect(body.periods[0].rebalanceCount).toBe(3);
    expect(body.periods[0].outsideRebalance.count).toBe(2);
    expect(body.periods[0].outsideRebalance.volume).toBeCloseTo(111_726.17, 6);
    expect(body.periods[1].outsideRebalance.count).toBe(3);
    expect(body.allTime.outsideRebalance.volume).toBeCloseTo(111_826.17, 6);
  });

  it("reports a fee bypass apart from swap volume", async () => {
    const events = [
      swap("0xb", day(0), 58_209.820577, { kind: "deposit", token_in: USDC, token_out: null, fee_token: USDC, fee_treasury_units: 5.820982 }),
      swap("0xb", day(0), 58_233.119066, { kind: "withdraw", token_in: null, token_out: USDT, volume_token: USDT, fee_token: USDT, fee_treasury_units: 5.823894 }),
      swap("0xd", day(0), 500, { kind: "deposit", token_in: USDC, token_out: null }), // an LP adding one asset
    ];
    const { db } = fakeDb((sql) => {
      if (sql.includes("FROM cache")) return null;
      if (sql.includes("FROM clear_v1_events") && sql.includes("kind IN")) return events;
      return [];
    });
    const body = await (await handleClearV1Overview(db)).json() as {
      periods: { swapVolume: number; swapCount: number; feeBypass: { txs: number; volume: number; fees: number } }[];
    };
    expect(body.periods[0].swapVolume).toBe(0);
    expect(body.periods[0].swapCount).toBe(0);
    expect(body.periods[0].feeBypass.txs).toBe(1);
    expect(body.periods[0].feeBypass.volume).toBeCloseTo(58_209.820577, 6);
    expect(body.periods[0].feeBypass.fees).toBeCloseTo(11.644876, 6);
  });

  it("gives each day its fee bypass volume, apart from its swap volume", async () => {
    const events = [
      swap("0xa", day(0), 1000),
      swap("0xb", day(0), 58_209.820577, { kind: "deposit", token_in: USDC, token_out: null, fee_token: USDC }),
      swap("0xb", day(0), 58_233.119066, { kind: "withdraw", token_in: null, token_out: USDT, volume_token: USDT, fee_token: USDT }),
      swap("0xd", day(1), 500, { kind: "deposit", token_in: USDC, token_out: null }), // an LP adding one asset
    ];
    const { db } = fakeDb((sql) => {
      if (sql.includes("FROM cache")) return null;
      if (sql.includes("FROM clear_v1_events") && sql.includes("kind IN")) return events;
      return [];
    });
    const body = await (await handleClearV1Overview(db)).json() as {
      daily: { date: string; swapVolume: number; feeBypassVolume: number }[];
    };
    const today = body.daily.find((d) => d.date === day(0))!;
    expect(today.swapVolume).toBe(1000);
    expect(today.feeBypassVolume).toBeCloseTo(58_209.820577, 6);
    expect(body.daily.find((d) => d.date === day(1))!.feeBypassVolume).toBe(0);
  });

  it("reports Sève's stake per reserve and the activity its Safes did", async () => {
    const SAFE = "0x7552b3764b5e34a4d15565836885daa50c35ab85";
    const reserve = (address: string, seveShares: number | null, netPar: number | null) => ({
      address, label: address, kind: "base", grossPar: netPar, netPar, iouDebtPar: 0, nativeValue: null, baseLpValue: null,
      supply: 1_000, seveShares, paused: false, rebalanceNeeded: false, params: {},
    });
    const state = (reserves: unknown[]) => JSON.stringify({ updatedAt: 1, blpRedemptionPrice: 1, reserves, pools: [], feeds: [], wallets: [] });
    const events = [
      swap("0xa", day(0), 100),
      swap("0xb", day(0), 50, { actor: SAFE }),
      swap("0xr", day(1), 80, { kind: "rebalance", tx_from: SAFE }),
      swap("0xs", day(1), 20, { kind: "rebalance" }),
    ];
    const run = async (reserves: unknown[]) => {
      const { db } = fakeDb((sql) => {
        if (sql.includes("FROM cache")) return { value: state(reserves), updated_at: 1 };
        if (sql.includes("FROM clear_v1_events") && sql.includes("kind IN")) return events;
        return [];
      });
      return (await (await handleClearV1Overview(db)).json() as {
        seve: { positions: { address: string; share: number | null; value: number | null }[]; value: number | null;
          allTime: { swapVolume: number; rebalanceVolume: number; rebalanceCount: number } };
      }).seve;
    };
    const seve = await run([reserve("0x1", 250, 2_000), reserve("0x2", 1_000, 500)]);
    expect(seve.positions).toEqual([{ address: "0x1", share: 0.25, value: 500 }, { address: "0x2", share: 1, value: 500 }]);
    expect(seve.value).toBe(1_000);
    expect(seve.allTime).toEqual({ swapVolume: 50, rebalanceVolume: 80, rebalanceCount: 1 });
    // One unread balance makes the total unknown rather than a partial sum.
    expect((await run([reserve("0x1", 250, 2_000), reserve("0x2", null, 500)])).value).toBeNull();
  });

  it("splits daily swap fees by recipient and gives each reserve an LP APR over its snapshot days", async () => {
    const events = [
      swap("0xa", day(0), 10_000, { fee_lp_units: 2, fee_treasury_units: 2, fee_trader_units: 1 }),
      swap("0xb", day(2), 10_000, { fee_lp_units: 1.65 }),
      swap("0xc", day(5), 10_000, { fee_lp_units: 99 }), // no snapshot that day: outside the APR
    ];
    const snapshots = [2, 1, 0].map((d) => ({
      date: day(d), contract: V1_BASE_RESERVE, gross_par: 36_500, net_par: 36_500, iou_debt_par: 0, state_json: "{}",
    }));
    const { db } = fakeDb((sql) => {
      if (sql.includes("FROM cache")) return null;
      if (sql.includes("FROM clear_v1_events") && sql.includes("kind IN")) return events;
      if (sql.includes("net_par")) return snapshots;
      return [];
    });
    const body = await (await handleClearV1Overview(db)).json() as {
      daily: { date: string; swapFees: { lp: number; treasury: number; trader: number } }[];
      reserveLpApr7d: { address: string; lpFees: number; days: number; apr: number | null }[];
    };
    expect(body.daily.find((d) => d.date === day(0))!.swapFees).toEqual({ lp: 2, treasury: 2, trader: 1 });
    expect(body.daily.find((d) => d.date === day(1))!.swapFees).toEqual({ lp: 0, treasury: 0, trader: 0 });
    const base = body.reserveLpApr7d.find((r) => r.address === V1_BASE_RESERVE)!;
    // $3.65 in 3 days on $36,500: 0.01% in 3 days, 1.2167% a year.
    expect(base).toMatchObject({ lpFees: 3.65, days: 3 });
    expect(base.apr).toBeCloseTo((3.65 / 36_500) * (365 / 3) * 100, 9);
    // A reserve with no snapshot has no rate rather than a zero one.
    expect(body.reserveLpApr7d.find((r) => r.address !== V1_BASE_RESERVE)!.apr).toBeNull();
  });

  it("gives each reserve a share price APR from the day before the window, Base at its redemption price", async () => {
    const META = "0x4ff500233d1898ae2ac5ad61296780ba35dcaed4";
    // Base: redemption price 1.000 -> 1.001 over 7 days. Its net_par / supply (1.5) must not be used.
    const prices = [{ date: day(7), p: 1 }, { date: day(3), p: 1.0004 }, { date: day(0), p: 1.001 }];
    const snap = (d: number, contract: string, net: number, supply: number) =>
      ({ date: day(d), contract, gross_par: net, net_par: net, iou_debt_par: 0, state_json: JSON.stringify({ supply }) });
    const snapshots = [
      snap(8, V1_BASE_RESERVE, 1_500, 1_000), // before the window's start day: ignored
      ...[7, 5, 3, 0].map((d) => snap(d, V1_BASE_RESERVE, 1_500, 1_000)),
      // Meta: 1,000 -> 1,002 per 1,000 shares over 7 days, with a deposit doubling it in between.
      snap(7, META, 1_000, 1_000), snap(3, META, 2_002, 2_000), snap(0, META, 2_004, 2_000),
    ];
    const { db } = fakeDb((sql) => {
      if (sql.includes("FROM cache")) return null;
      if (sql.includes("blp_redemption_price IS NOT NULL")) return prices;
      if (sql.includes("net_par")) return snapshots;
      return [];
    });
    const body = await (await handleClearV1Overview(db)).json() as {
      reserveLpApr7d: { address: string; apr: number | null; navApr: number | null; navDays: number; otherApr: number | null }[];
    };
    const base = body.reserveLpApr7d.find((r) => r.address === V1_BASE_RESERVE)!;
    expect(base.navDays).toBe(7);
    expect(base.navApr).toBeCloseTo(0.1 * (365 / 7), 9);
    // No fees, so everything the share price gained is outside them.
    expect(base.otherApr).toBeCloseTo(base.navApr! - base.apr!, 9);
    const meta = body.reserveLpApr7d.find((r) => r.address === META)!;
    expect(meta.navApr).toBeCloseTo(0.2 * (365 / 7), 9);
  });

  describe("redemption price changes in the share price APR", () => {
    const META = "0x4ff500233d1898ae2ac5ad61296780ba35dcaed4";
    type Row = { address: string; apr: number | null; navApr: number | null; remarkApr: number | null; otherApr: number | null };
    // Base: 1.0000 to 0.9997 over 7 days. Meta: flat at 1.
    const prices = [{ date: day(7), p: 1 }, { date: day(3), p: 1.0001 }, { date: day(0), p: 0.9997 }];
    const snap = (d: number, contract: string) =>
      ({ date: day(d), contract, gross_par: 1_000, net_par: 1_000, iou_debt_par: 0, state_json: JSON.stringify({ supply: 1_000 }) });
    const snapshots = [7, 5, 3, 0].flatMap((d) => [snap(d, V1_BASE_RESERVE), snap(d, META)]);
    const overview = async (remarks: unknown) => {
      const { db } = fakeDb((sql, binds) => {
        if (sql.includes("FROM cache")) return binds[0] === REMARKS_CACHE_KEY ? { value: JSON.stringify(remarks), updated_at: 0 } : null;
        if (sql.includes("blp_redemption_price IS NOT NULL")) return prices;
        if (sql.includes("net_par")) return snapshots;
        return [];
      });
      const body = await (await handleClearV1Overview(db)).json() as { reserveLpApr7d: Row[] };
      return (address: string) => body.reserveLpApr7d.find((r) => r.address === address)!;
    };

    it("gives each reserve what the changes inside its window did, and takes it out of the rest", async () => {
      const of = await overview([
        // On the window's first day: already in the starting share price, so left out.
        { block: 90, date: day(7), prices: { [V1_BASE_RESERVE]: [1, 0.99], [META]: [1, 0.99] } },
        // A 4 bp cut on Base, of which the Meta takes 2.8 bp through the Base LP it holds.
        { block: 100, date: day(2), prices: { [V1_BASE_RESERVE]: [1.0001, 0.9997], [META]: [1, 0.99972] } },
      ]);
      const base = of(V1_BASE_RESERVE);
      expect(base.remarkApr).toBeCloseTo((0.9997 / 1.0001 - 1) * (365 / 7) * 100, 9);
      expect(base.otherApr).toBeCloseTo(base.navApr! - base.apr! - base.remarkApr!, 9);
      expect(of(META).remarkApr).toBeCloseTo(-0.028 * (365 / 7), 9);
    });

    it("reports zero when no price changed, so the rest is unchanged", async () => {
      const base = (await overview([]))(V1_BASE_RESERVE);
      expect(base.remarkApr).toBe(0);
      expect(base.otherApr).toBeCloseTo(base.navApr! - base.apr!, 9);
    });

    it("gives no split while a change inside the window is still unread", async () => {
      const base = (await overview([{ block: 100, date: day(2), prices: null }]))(V1_BASE_RESERVE);
      expect(base.navApr).not.toBeNull();
      expect(base.remarkApr).toBeNull();
      expect(base.otherApr).toBeNull();
    });
  });

  it("returns null TVL with partial true when there is no state, instead of throwing", async () => {
    const { db } = fakeDb(() => null);
    const res = await handleClearV1Overview(db);
    expect(res.status).toBe(200);
    const body = await res.json() as { tvl: { grossTvl: number | null; partial: boolean }; state: unknown; updatedAt: unknown };
    expect(body.tvl.grossTvl).toBeNull();
    expect(body.tvl.partial).toBe(true);
    expect(body.state).toBeNull();
    expect(body.updatedAt).toBeNull();
  });
});

describe("clear-v1 activity", () => {
  const run = async (qs: string) => {
    const { db, calls } = fakeDb((sql) =>
      sql.includes("FROM cache") ? null : sql.includes("MAX(timestamp)") ? { t: 1234 } : []);
    const res = await handleClearV1Activity(db, new URL(`https://x/api/clear-v1-activity?${qs}`));
    const page = calls.filter((c) => c.sql.includes("LIMIT"));
    // The via_kyber subquery binds Kyber's executor ahead of the filters: checked once here.
    for (const c of page) expect(c.binds[0]).toBe(V1_KYBER_EXECUTOR);
    return {
      calls: page.map((c) => ({ ...c, binds: c.binds.slice(1) })),
      body: await res.json() as { events: unknown[]; updatedAt: number | null },
    };
  };

  it("flags a swap as Kyber-routed by its executor's fee in the same tx", async () => {
    const { calls } = await run("kind=swap");
    expect(calls[0].sql).toContain("f.kind = 'alpha_fee' AND f.actor = ?");
    expect(calls[0].sql).toContain("via_kyber");
  });

  it("flags both legs of a fee bypass, from the legs of the same txs, and nothing else", async () => {
    const row = (tx: string, kind: string, o: object) => ({ tx_hash: tx, contract: V1_BASE_RESERVE, kind, token_in: null, token_out: null, ...o });
    const page = [
      row("0xb", "withdraw", { token_out: USDT }),
      row("0xb", "deposit", { token_in: USDC }),
      row("0xd", "deposit", { token_in: USDC }), // its withdrawal is on another page
      row("0xl", "deposit", { token_in: USDC }), // an LP adding one asset
      row("0xs", "swap", { token_in: USDT, token_out: USDC }),
    ];
    const legs = [...page.slice(0, 4), row("0xd", "withdraw", { token_out: USDT })];
    const { db, calls } = fakeDb((sql) => {
      if (sql.includes("FROM cache")) return null;
      if (sql.includes("MAX(timestamp)")) return { t: 1 };
      if (sql.includes("LIMIT")) return page;
      if (sql.includes("tx_hash IN")) return legs;
      return [];
    });
    const res = await handleClearV1Activity(db, new URL("https://x/api/clear-v1-activity"));
    const body = await res.json() as { events: { tx_hash: string; kind: string; fee_bypass: number }[] };
    expect(body.events.map((e) => [e.tx_hash, e.kind, e.fee_bypass])).toEqual([
      ["0xb", "withdraw", 1], ["0xb", "deposit", 1], ["0xd", "deposit", 1], ["0xl", "deposit", 0], ["0xs", "swap", 0],
    ]);
    // One lookup, for the txs that hold a deposit or a withdrawal only.
    const lookups = calls.filter((c) => c.sql.includes("tx_hash IN"));
    expect(lookups).toHaveLength(1);
    expect(lookups[0].binds).toEqual(["0xb", "0xd", "0xl"]);
  });

  it("marks a rebalance that Sève did not make, by its actor or its sender", async () => {
    const SAFE = "0x7552b3764b5e34a4d15565836885daa50c35ab85";
    const BOT = "0x559cedf006cd7753bdc6fcc674611c458c92ce4a";
    const row = (tx: string, kind: string, actor: string, tx_from: string) =>
      ({ tx_hash: tx, contract: V1_BASE_RESERVE, kind, actor, tx_from, token_in: USDT, token_out: USDC });
    const page = [
      row("0xa", "rebalance", BOT, "0xbe866376356ca42c4ae406291199c6e0feda73a0"),
      row("0xb", "rebalance", SAFE, "0x437d207a6bb3b6b656fd8dddab994b0c1a5b6d77"), // the Safe, through its agent
      row("0xc", "rebalance", "0x1", SAFE),
      row("0xd", "swap", BOT, BOT),
    ];
    const { db } = fakeDb((sql) => {
      if (sql.includes("FROM cache")) return null;
      if (sql.includes("MAX(timestamp)")) return { t: 1 };
      if (sql.includes("LIMIT")) return page;
      return [];
    });
    const body = await (await handleClearV1Activity(db, new URL("https://x/api/clear-v1-activity"))).json() as { events: { tx_hash: string; outside_rebalance: number }[] };
    expect(body.events.map((e) => [e.tx_hash, e.outside_rebalance])).toEqual([["0xa", 1], ["0xb", 0], ["0xc", 0], ["0xd", 0]]);
  });

  it("skips the fee bypass lookup when the page holds no deposit or withdrawal", async () => {
    const { db, calls } = fakeDb((sql) => {
      if (sql.includes("FROM cache")) return null;
      if (sql.includes("MAX(timestamp)")) return { t: 1 };
      if (sql.includes("LIMIT")) return [{ tx_hash: "0xs", contract: V1_BASE_RESERVE, kind: "swap", token_in: USDT, token_out: USDC }];
      return [];
    });
    const body = await (await handleClearV1Activity(db, new URL("https://x/api/clear-v1-activity"))).json() as { events: { fee_bypass: number }[] };
    expect(body.events[0].fee_bypass).toBe(0);
    expect(calls.some((c) => c.sql.includes("tx_hash IN"))).toBe(false);
  });

  it("returns the Base legs behind a swap with a bLP end, and values bLP at that day's redemption price", async () => {
    const USDS = "0xdc035d45d973e3ec169d2276ddab16f1e407384f";
    const META = "0x070f56b62e3352d6d8fa52024bbf4c51d6917317";
    const row = (tx: string, o: object) => ({ tx_hash: tx, contract: META, kind: "swap", date: "2026-12-20", token_in: USDS, token_out: V1_BASE_RESERVE, volume_token: V1_BASE_RESERVE, volume_units: 100, ...o });
    const leg = (tx: string, log_index: number, o: object) => ({ tx_hash: tx, log_index, contract: V1_BASE_RESERVE, kind: "withdraw", event_name: "Withdraw", token_in: null, token_out: null, args_json: "{}", ...o });
    const { db, calls } = fakeDb((sql) => {
      if (sql.includes("FROM cache")) return null;
      if (sql.includes("MAX(timestamp)")) return { t: 1 };
      if (sql.includes("clear_v1_snapshots")) return [{ date: "2026-12-20", p: 1.02 }];
      if (sql.includes("LIMIT")) return [row("0x1", {}), row("0x2", {}), row("0x3", { token_in: USDT, token_out: USDC, volume_token: USDC })];
      if (sql.includes("tx_hash IN")) return [
        leg("0x1", 9, { args_json: JSON.stringify({ lpBurned: "5", amounts: ["11000000", "0"] }) }),
        leg("0x2", 9, { args_json: JSON.stringify({ lpBurned: "5", amounts: ["11000000", "7000000"] }) }),
        leg("0x2", 12, { event_name: "SingleAssetWithdraw", token_out: USDT, volume_units: 3 }),
        leg("0x2", 5, { kind: "deposit", event_name: "SingleAssetDeposit", token_in: USDC, volume_units: 4 }),
        leg("0x2", 14, { contract: META, event_name: "SingleAssetWithdraw", token_out: USDS }),
      ];
      return [];
    });
    const body = await (await handleClearV1Activity(db, new URL("https://x/api/clear-v1-activity?kind=swap"))).json() as
      { events: { volume_usd: number }[]; legs: unknown[] };
    expect(body.events.map((e) => e.volume_usd)).toEqual([102, 102, 100]);
    expect(body.legs).toEqual([
      { tx_hash: "0x1", log_index: 9, kind: "withdraw", tokens: [USDC], amounts: [11] },
      { tx_hash: "0x2", log_index: 9, kind: "withdraw", tokens: [USDC, USDT], amounts: [11, 7] },
      { tx_hash: "0x2", log_index: 12, kind: "withdraw", tokens: [USDT], amounts: [3] },
      { tx_hash: "0x2", log_index: 5, kind: "deposit", tokens: [USDC], amounts: [4] },
    ]);
    expect(calls.filter((c) => c.sql.includes("tx_hash IN")).map((c) => c.binds)).toEqual([["0x1", "0x2"]]);
  });

  it("caps limit at 200 and filters by kind", async () => {
    const { calls } = await run("limit=9999&kind=swap&offset=5");
    expect(calls[0].binds).toEqual(["swap", 200, 5]);
    expect(calls[0].sql).toContain("kind IN (?)");
  });

  it("filters by actor or tx sender, lowercased, and drops malformed addresses", async () => {
    const safe = "0x16d9ba632757914c3A1BA9291F23Fa075F24c3bc";
    const { calls } = await run(`actor=${safe},nonsense`);
    expect(calls[0].sql).toContain("(actor IN (?) OR tx_from IN (?))");
    expect(calls[0].binds).toEqual([safe.toLowerCase(), safe.toLowerCase(), 50, 0]);
  });

  it("clamps a negative limit to 1 so SQLite never sees LIMIT -1", async () => {
    const { calls } = await run("limit=-1");
    expect(calls[0].binds).toEqual([1, 0]);
  });

  it("floors a fractional limit", async () => {
    const { calls } = await run("limit=2.5");
    expect(calls[0].binds).toEqual([2, 0]);
  });

  it("clamps a negative offset to 0", async () => {
    const { calls } = await run("offset=-5");
    expect(calls[0].binds).toEqual([50, 0]);
  });

  it("binds a comma-separated kind list with IN and drops unknown kinds", async () => {
    const { calls } = await run("kind=deposit,withdraw,bogus,pool_liquidity");
    expect(calls[0].sql).toContain("kind IN (?, ?, ?)");
    expect(calls[0].binds).toEqual(["deposit", "withdraw", "pool_liquidity", 50, 0]);
  });

  it("applies no kind filter when every requested kind is unknown", async () => {
    const { calls } = await run("kind=bogus");
    expect(calls[0].sql).not.toContain("kind IN");
    expect(calls[0].binds).toEqual([50, 0]);
  });

  it("returns the timestamp of the newest row as updatedAt", async () => {
    const { body } = await run("");
    expect(body.updatedAt).toBe(1234);
  });

  it("returns null updatedAt on an empty table", async () => {
    const { db } = fakeDb(() => null);
    const body = await (await handleClearV1Activity(db, new URL("https://x/a"))).json() as { updatedAt: number | null };
    expect(body.updatedAt).toBeNull();
  });
});

describe("clear-v1 overview freshness and admin pending", () => {
  const stateWith = (adminBalances: (number | null)[][]) => ({
    updatedAt: 1, reserves: [], wallets: [], feeds: [],
    pools: adminBalances.map((a, i) => ({ address: `0x${i}`, label: "p", coins: [], balances: [], adminBalances: a })),
  });
  const overview = async (state: unknown, extra?: (sql: string) => unknown) => {
    const { db } = fakeDb((sql) => {
      if (sql.includes("FROM cache")) return state ? { value: JSON.stringify(state), updated_at: 1 } : null;
      const e = extra?.(sql);
      return e === undefined ? [] : (e as unknown[]);
    });
    return await (await handleClearV1Overview(db)).json() as {
      curveAdminPending: number | null; eventsUpdatedAt: number | null; eventsBlock: number; eventsSyncedAt: number | null;
    };
  };

  it("sums curveAdminPending when every value is present", async () => {
    expect((await overview(stateWith([[1, 2], [3]]))).curveAdminPending).toBe(6);
  });

  it("returns null curveAdminPending when any value is null, not a partial sum", async () => {
    expect((await overview(stateWith([[1, null], [3]]))).curveAdminPending).toBeNull();
  });

  it("exposes eventsUpdatedAt, eventsBlock and eventsSyncedAt", async () => {
    const body = await overview(null, (sql) => {
      if (sql.includes("MAX(timestamp)")) return { t: 1700 };
      if (sql.includes("blacklist_sync_state")) return { last_block: 25_000_000 };
      if (sql.includes("cron_health")) return { last_success: 1800 };
      return undefined;
    });
    expect(body.eventsUpdatedAt).toBe(1700);
    expect(body.eventsBlock).toBe(25_000_000);
    expect(body.eventsSyncedAt).toBe(1800);
  });

  it("returns null freshness fields when nothing has synced", async () => {
    const { db } = fakeDb(() => null);
    const body = await (await handleClearV1Overview(db)).json() as { eventsUpdatedAt: number | null; eventsBlock: number; eventsSyncedAt: number | null };
    expect(body.eventsUpdatedAt).toBeNull();
    expect(body.eventsBlock).toBe(0);
    expect(body.eventsSyncedAt).toBeNull();
  });
});

describe("clear-v1 gas", () => {
  it("returns a per-wallet spend window that excludes older days", async () => {
    const wallet = V1_GAS_WATCHLIST[0].address;
    const state = { updatedAt: 1, wallets: [{ address: wallet, label: "k", balanceEth: 1 }] };
    const { db } = fakeDb((sql) => {
      if (sql.includes("FROM cache")) return { value: JSON.stringify(state), updated_at: 1 };
      if (sql.includes("GROUP BY")) {
        return [
          { wallet, date: day(0), txs: 2, failed: 0, gas_eth: 0.01, value_eth: 0, gas_usd: 30 },
          { wallet, date: day(3), txs: 1, failed: 1, gas_eth: 0.02, value_eth: 0, gas_usd: 60 },
        ];
      }
      return [{ wallet, p: 10 }, { wallet, p: 30 }];
    });
    expect(STATE_CACHE_KEY).toBeTruthy();
    const body = await (await handleClearV1Gas(db)).json() as { wallets: { address: string; balanceEth: number; spend: { days: number; eth: number; txs: number }[] }[] };
    const w = body.wallets.find((x) => x.address === wallet)!;
    expect(w.balanceEth).toBe(1);
    expect(w.spend[0]).toMatchObject({ days: 1, txs: 2 });
    expect(w.spend[0].eth).toBeCloseTo(0.01, 10);
    expect(w.spend[1].eth).toBeCloseTo(0.03, 10);
  });
});

describe("clear-v1 discovered registry", () => {
  const discovered = {
    reserves: [{ address: "0xnew", label: "Meta NEW", kind: "meta", legs: ["0xiounew", "0xbb"], createdBlock: 1 }],
    tokens: { "0xiounew": { symbol: "iouNEW", decimals: 6 } },
    pools: [], feeds: [], curve: null, backfill: [],
  };
  const db = () => fakeDb((sql, binds) => {
    if (sql.includes("FROM cache")) return binds[0] === "clear-v1-registry" ? { value: JSON.stringify(discovered), updated_at: 0 } : null;
    if (sql.includes("MAX(timestamp)")) return { t: 1 };
    return [];
  }).db;

  it("returns discovered token symbols with activity, so the UI can label them", async () => {
    const body = await (await handleClearV1Activity(db(), new URL("https://x/a"))).json() as { tokens: Record<string, { symbol: string }> };
    expect(body.tokens["0xiounew"].symbol).toBe("iouNEW");
    expect(body.tokens[USDC].symbol).toBe("USDC");
  });

  it("treats a discovered reserve as known in the overview", async () => {
    const body = await (await handleClearV1Overview(db())).json() as {
      reserveVolume7d: { address: string }[]; discovery: { reserves: string[] };
    };
    expect(body.reserveVolume7d.map((r) => r.address)).toContain("0xnew");
    expect(body.discovery.reserves).toEqual(["0xnew"]);
  });
});
