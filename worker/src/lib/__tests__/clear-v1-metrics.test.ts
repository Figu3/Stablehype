import { describe, expect, it } from "vitest";
import { computeBurnPerHour, computeFeeBypass, computeLpApr, computeNavApr, computeRemarkApr, computeRevenue, computeRunway, computeTvl, computeVolume, percentile, priceOn, type MetricEvent } from "../clear-v1-metrics";

const BLP = "0xd1b4d7f6f651c13b687a22fc97b718aad3a0e41d";
const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const USDT = "0xdac17f958d2ee523a2206206994597c13d831ec7";

const ev = (o: Partial<MetricEvent>): MetricEvent => ({
  tx_hash: "0x1", date: "2026-11-04", contract: BLP, kind: "swap",
  token_in: null, token_out: null, amount_in_raw: null, amount_out_raw: null,
  volume_token: USDC, volume_units: 0,
  fee_token: USDC, fee_treasury_units: null, fee_lp_units: null, fee_trader_units: null, ...o,
});

describe("computeTvl", () => {
  it("reproduces the live example and does not double count bLP", () => {
    const t = computeTvl([
      { kind: "base", grossPar: 6249, nativeValue: null, iouDebtPar: 249 },
      { kind: "meta", grossPar: 1678.92, nativeValue: 553.43, iouDebtPar: 249.1 },
      { kind: "meta", grossPar: 1678.92, nativeValue: 553.43, iouDebtPar: 249.1 },
      { kind: "meta", grossPar: 1678.92, nativeValue: 553.44, iouDebtPar: 249.09 },
    ]);
    expect(t.grossTvl).toBeCloseTo(7909.3, 1);
    expect(t.iouDebt).toBeCloseTo(996.29, 1);
    expect(t.netTvl).toBeCloseTo(6913.01, 1);
    expect(t.partial).toBe(false);
  });
  it("returns null, not a wrong number, when a leg is unavailable", () => {
    const t = computeTvl([
      { kind: "base", grossPar: 6249, nativeValue: null, iouDebtPar: 249 },
      { kind: "meta", grossPar: null, nativeValue: null, iouDebtPar: null },
    ]);
    expect(t.grossTvl).toBeNull();
    expect(t.partial).toBe(true);
  });
});

describe("priceOn", () => {
  const prices = new Map([["2026-11-01", 1.0005], ["2026-11-03", 1.0008]]);
  it("prices stables at par", () => expect(priceOn(USDC, "2026-11-04", prices)).toBe(1));
  it("uses the exact date", () => expect(priceOn(BLP, "2026-11-03", prices)).toBe(1.0008));
  it("falls back to the latest earlier date", () => expect(priceOn(BLP, "2026-11-02", prices)).toBe(1.0005));
  it("uses par when no snapshot exists", () => expect(priceOn(BLP, "2026-11-04", new Map())).toBe(1));
});

describe("computeVolume", () => {
  it("counts a routed two-leg swap once, and twice per reserve leg", () => {
    const v = computeVolume([
      ev({ tx_hash: "0xa", volume_units: 100 }),
      ev({ tx_hash: "0xa", volume_units: 99 }),
      ev({ tx_hash: "0xb", volume_units: 50 }),
    ], new Map());
    expect(v.swapVolume).toBe(150);
    expect(v.reserveLegVolume).toBe(249);
  });
});

describe("computeRevenue", () => {
  it("routes each fee to its line", () => {
    const r = computeRevenue([
      ev({ fee_treasury_units: 1, fee_lp_units: 2, fee_trader_units: 3 }),
      ev({ kind: "flash_loan", fee_lp_units: 4 }),
      ev({ kind: "deposit", fee_treasury_units: 5 }),
    ], new Map());
    expect(r.swapTreasury).toBe(1);
    expect(r.swapLp).toBe(2);
    expect(r.traderRebate).toBe(3);
    expect(r.flashLp).toBe(4);
    expect(r.singleAssetTreasury).toBe(5);
    expect(r.total).toBe(12);
  });
  it("prices a bLP fee as bLP", () => {
    const r = computeRevenue([ev({ fee_token: BLP, fee_treasury_units: 100 })], new Map([["2026-11-04", 1.001]]));
    expect(r.swapTreasury).toBeCloseTo(100.1, 6);
  });
  it("counts rebalance result on Base only", () => {
    const base = ev({ kind: "rebalance", token_in: USDC, token_out: USDT, amount_in_raw: "1000000", amount_out_raw: "999000" });
    const meta = ev({ ...base, contract: "0x4ff500233d1898ae2ac5ad61296780ba35dcaed4" });
    expect(computeRevenue([base, meta], new Map()).rebalanceResult).toBeCloseTo(0.001, 6);
  });
});

describe("computeFeeBypass", () => {
  // Tx 0xfa02a6d8 of 2026-12-07: 58,209.82 USDC in, 58,233.12 USDT out, 1 bp to the treasury on each leg.
  const deposit = ev({ tx_hash: "0xb", kind: "deposit", token_in: USDC, volume_token: USDC, volume_units: 58_209.820577, fee_token: USDC, fee_treasury_units: 5.820982 });
  const withdraw = ev({ tx_hash: "0xb", kind: "withdraw", token_out: USDT, volume_token: USDT, volume_units: 58_233.119066, fee_token: USDT, fee_treasury_units: 5.823894 });
  const none = { txs: 0, volume: 0, fees: 0, paidTxs: 0, paidVolume: 0 };

  it("pairs a single-asset deposit with a withdrawal of another asset on the same reserve in one tx", () => {
    const b = computeFeeBypass([deposit, withdraw, ev({ volume_units: 100 })], new Map());
    expect(b.txs).toBe(1);
    expect(b.volume).toBeCloseTo(58_209.820577, 6); // the deposit leg, never both
    expect(b.fees).toBeCloseTo(11.644876, 6);
  });
  it("counts the volume of a conversion that paid the single-asset fee apart, as fee-earning volume", () => {
    const paid = computeFeeBypass([deposit, withdraw], new Map());
    expect(paid.paidTxs).toBe(1);
    expect(paid.paidVolume).toBeCloseTo(58_209.820577, 6);
    // 2026-12-07 23:17: the fee at 0, nothing to the treasury: not volume that earns.
    const free = computeFeeBypass([{ ...deposit, fee_treasury_units: 0 }, { ...withdraw, fee_treasury_units: null }], new Map());
    expect(free.txs).toBe(1);
    expect(free.paidTxs).toBe(0);
    expect(free.paidVolume).toBe(0);
  });
  it("leaves a deposit or a withdrawal on its own alone", () => {
    expect(computeFeeBypass([deposit], new Map())).toEqual(none);
    expect(computeFeeBypass([withdraw], new Map())).toEqual(none);
  });
  it("needs both legs in the same tx", () => {
    expect(computeFeeBypass([deposit, { ...withdraw, tx_hash: "0xc" }], new Map())).toEqual(none);
  });
  it("needs both legs on the same reserve: a routed trade leaves through another one", () => {
    expect(computeFeeBypass([deposit, { ...withdraw, contract: "0x4ff500233d1898ae2ac5ad61296780ba35dcaed4" }], new Map())).toEqual(none);
  });
  it("does not flag the same asset in and out, which converts nothing", () => {
    expect(computeFeeBypass([deposit, { ...withdraw, token_out: USDC }], new Map())).toEqual(none);
  });
  it("does not flag a proportional deposit or withdrawal, which names no asset", () => {
    expect(computeFeeBypass([deposit, { ...withdraw, token_out: null }], new Map())).toEqual(none);
    expect(computeFeeBypass([{ ...deposit, token_in: null }, withdraw], new Map())).toEqual(none);
  });
});

describe("percentile", () => {
  it("is null with no data", () => expect(percentile([], 0.95)).toBeNull());
  it("picks the high end", () => expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.95)).toBe(10));
});

describe("computeRunway", () => {
  it("needs 3 days of data", () => expect(computeRunway(1, 0.1, 2)).toBeNull());
  it("divides balance by daily spend", () => expect(computeRunway(1, 0.1, 7)).toBe(10));
  it("is null with no spend", () => expect(computeRunway(1, 0, 7)).toBeNull());
});

describe("computeBurnPerHour", () => {
  const NOW = 1_800_000_000;
  const HOUR = 3600;
  const ago = (hours: number, eth: number) => ({ ts: NOW - hours * HOUR, eth });

  it("is zero with no tx", () => expect(computeBurnPerHour([], NOW)).toBe(0));
  it("does not need 3 days of data", () => {
    expect(computeBurnPerHour([ago(2, 0.24)], NOW)).toBeCloseTo(0.01, 10);
  });
  it("spreads a young wallet's spend over 24h at least, so one fresh tx is not a huge rate", () => {
    expect(computeBurnPerHour([ago(0.1, 0.024)], NOW)).toBeCloseTo(0.001, 10);
  });
  it("takes the 24h rate when a burst is running above the 7 day rate", () => {
    const txs = [ago(167, 0.0168), ago(1, 0.24)];
    expect(computeBurnPerHour(txs, NOW)).toBeCloseTo(0.01, 10);
  });
  it("keeps the 7 day rate through a planned stop, so a quiet day is not an endless runway", () => {
    const txs = [ago(168, 0), ago(100, 0.168)];
    expect(computeBurnPerHour(txs, NOW)).toBeCloseTo(0.001, 10);
  });
  it("counts a young wallet's 7 day rate over its real age", () => {
    const txs = [ago(48, 0.48)];
    expect(computeBurnPerHour(txs, NOW)).toBeCloseTo(0.01, 10);
  });
  it("ignores txs older than 7 days", () => {
    expect(computeBurnPerHour([ago(169, 5)], NOW)).toBe(0);
  });
});

describe("computeNavApr", () => {
  it("annualises share price growth between the first and last point, over their date span", () => {
    // +0.1% over 7 days: 5.214% a year, simple rate.
    const r = computeNavApr([{ date: "2026-11-04", nav: 1 }, { date: "2026-11-08", nav: 1.0004 }, { date: "2026-11-11", nav: 1.001 }]);
    expect(r).toMatchObject({ navStart: 1, navEnd: 1.001, days: 7 });
    expect(r.apr).toBeCloseTo(0.1 * (365 / 7), 9);
  });
  it("is negative when the share price fell", () => {
    expect(computeNavApr([{ date: "2026-11-01", nav: 1.001 }, { date: "2026-11-11", nav: 1 }]).apr).toBeLessThan(0);
  });
  it("is unknown under three days of span, with no points, or with an unpriced start", () => {
    expect(computeNavApr([{ date: "2026-11-09", nav: 1 }, { date: "2026-11-11", nav: 1.01 }]).apr).toBeNull();
    expect(computeNavApr([]).apr).toBeNull();
    expect(computeNavApr([{ date: "2026-11-01", nav: 0 }, { date: "2026-11-11", nav: 1 }]).apr).toBeNull();
  });
});

describe("computeRemarkApr", () => {
  const points = [{ date: "2026-12-11" }, { date: "2026-12-14" }, { date: "2026-12-18" }];
  it("annualises what a redemption price change inside the window did to the share price", () => {
    // 16 Dec 2026, USDT 0.9994 to 0.9990 with Base all in USDT: -4.0009 bp, over a 7-day window.
    const ratio = 1.01878504256112994 / 1.019192809720896833;
    expect(computeRemarkApr([{ date: "2026-12-16", ratio }], points)).toBeCloseTo(-0.040009 * (365 / 7), 4);
  });
  it("compounds several changes", () => {
    const apr = computeRemarkApr([{ date: "2026-12-12", ratio: 0.999 }, { date: "2026-12-18", ratio: 1.002 }], points);
    expect(apr).toBeCloseTo((0.999 * 1.002 - 1) * (365 / 7) * 100, 9);
  });
  it("leaves out a change up to the first point's day, already in the starting price, and one after the last point", () => {
    const outside = [{ date: "2026-12-10", ratio: 0.99 }, { date: "2026-12-11", ratio: 0.99 }, { date: "2026-12-19", ratio: 0.99 }];
    expect(computeRemarkApr(outside, points)).toBe(0);
  });
  it("is zero when nothing changed", () => {
    expect(computeRemarkApr([], points)).toBe(0);
  });
  it("is unknown when a change inside the window was not measured, not when one outside it was not", () => {
    expect(computeRemarkApr([{ date: "2026-12-16", ratio: null }], points)).toBeNull();
    expect(computeRemarkApr([{ date: "2026-12-10", ratio: null }], points)).toBe(0);
  });
  it("is unknown under three days of span or with no points, like the share price APR", () => {
    expect(computeRemarkApr([], [{ date: "2026-12-16" }, { date: "2026-12-18" }])).toBeNull();
    expect(computeRemarkApr([], [])).toBeNull();
  });
});

describe("computeLpApr", () => {
  it("annualises fees over the average net value of the days covered", () => {
    // $7 over 7 days on $36,500 average: $365 a year, 1%.
    expect(computeLpApr(7, [20_000, 20_000, 20_000, 40_000, 51_833, 51_833, 51_834])).toBeCloseTo(1, 6);
  });
  it("is zero, not unknown, when a funded reserve earned nothing", () => {
    expect(computeLpApr(0, [100, 100, 100])).toBe(0);
  });
  it("is unknown under three days of history or with no capital", () => {
    expect(computeLpApr(5, [100, 100])).toBeNull();
    expect(computeLpApr(5, [0, 0, 0])).toBeNull();
  });
});
