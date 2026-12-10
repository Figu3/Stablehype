import { describe, expect, it } from "vitest";
import type { ClearV1Period } from "@/hooks/use-clear-v1";
import { countedVolume, feeBypassNote, mmFeesOf, mmNote, money, volumeBar, volumeSub } from "../helpers";

const period = (o: Partial<ClearV1Period>): ClearV1Period => ({
  days: 1, swapVolume: 0, reserveLegVolume: 0, poolVolume: 0, swapCount: 0, rebalanceCount: 2,
  revenue: { swapTreasury: 0, swapLp: 0, traderRebate: 0, singleAssetTreasury: 0, flashLp: 0, rebalanceResult: -34.98, total: 0 },
  ...o,
});

describe("mmFeesOf", () => {
  it("is what Sève kept after its exit and gas, not the haircut alone", () => {
    expect(mmFeesOf(period({ mmFees: 248.11, mmNet: 97.4 }))).toBe(97.4);
  });
  it("is what Sève took, not every rebalancer's take, on a Worker without the net", () => {
    expect(mmFeesOf(period({ mmFees: -5.14 }))).toBe(-5.14);
  });
  it("falls back to the reserve's rebalance result on a Worker that does not send it", () => {
    expect(mmFeesOf(period({}))).toBe(34.98);
  });
});

describe("feeBypassNote", () => {
  it("is absent without a bypass, or from a Worker that does not report them", () => {
    expect(feeBypassNote(period({}))).toBeNull();
    expect(feeBypassNote(period({ feeBypass: { txs: 0, volume: 0, fees: 0 } }))).toBeNull();
  });
  it("says how many, how much went through and what the treasury got", () => {
    const note = feeBypassNote(period({ feeBypass: { txs: 1, volume: 58_209.82, fees: 11.64 } }))!;
    expect(note).toContain("1 fee bypass,");
    expect(note).toContain(money(58_209.82));
    expect(note).toContain(money(11.64));
    expect(note).toContain("not swaps");
  });
  it("says which part paid the fee and is counted as volume", () => {
    const note = feeBypassNote(period({ feeBypass: { txs: 3, volume: 100_000, fees: 11.64, paidTxs: 1, paidVolume: 58_209.82 } }))!;
    expect(note).toContain(`${money(58_209.82)} in 1 that paid the fee, counted as volume apart from swaps`);
    expect(note).toContain(`${money(41_790.18)} in 2 that paid nothing, not counted`);
  });
  it("counts in the plural", () => {
    expect(feeBypassNote(period({ feeBypass: { txs: 3, volume: 10, fees: 0 } }))).toContain("3 fee bypasses,");
  });
});

describe("volumeBar", () => {
  it("stacks fee-paying conversions on the swaps everywhere, and free bypasses on the control center", () => {
    expect(volumeBar({ swapVolume: 853_027.68, feeBypassVolume: 343_832.64, feeBypassPaidVolume: 58_209.82 }, true))
      .toEqual({ swaps: 853_027.68, paid: 58_209.82, free: 343_832.64 - 58_209.82, total: 853_027.68 + 343_832.64 });
    expect(volumeBar({ swapVolume: 100, feeBypassVolume: 50, feeBypassPaidVolume: 20 }, false))
      .toEqual({ swaps: 100, paid: 20, free: 0, total: 120 });
  });
  it("shows swaps alone on a Worker that does not send them", () => {
    expect(volumeBar({ swapVolume: 100 }, true)).toEqual({ swaps: 100, paid: 0, free: 0, total: 100 });
  });
});

describe("countedVolume", () => {
  it("is swap volume plus the conversions that paid a fee: volume that earns the protocol", () => {
    expect(countedVolume(period({ swapVolume: 676_425, feeBypass: { txs: 2, volume: 90_000, fees: 4, paidTxs: 1, paidVolume: 40_000 } }))).toBe(716_425);
    expect(countedVolume(period({ swapVolume: 100 }))).toBe(100);
  });
});

describe("volumeSub", () => {
  it("counts the swaps", () => {
    expect(volumeSub(period({ swapCount: 1 }), true)).toBe("1 swap");
    expect(volumeSub(period({ swapCount: 17, feeBypass: { txs: 0, volume: 0, fees: 0 } }), true)).toBe("17 swaps");
  });
  it("names fee-paying conversions as their own category, everywhere", () => {
    const p = period({ swapCount: 17, feeBypass: { txs: 1, volume: 58_209.82, fees: 11.64, paidTxs: 1, paidVolume: 58_209.82 } });
    expect(volumeSub(p, false)).toBe("17 swaps, plus $58.2K in 1 single-asset conversion that paid a fee");
  });
  it("adds free bypasses, not counted, on the control center only", () => {
    const p = period({ swapCount: 17, feeBypass: { txs: 7, volume: 343_832.64, fees: 0, paidTxs: 0, paidVolume: 0 } });
    expect(volumeSub(p, true)).toBe("17 swaps; $343.8K in 7 fee bypasses that paid nothing, not counted");
    expect(volumeSub(p, false)).toBe("17 swaps");
  });
});

describe("mmNote", () => {
  const lane = (o: object) => ({ rebalances: 0, volume: 0, haircut: 0, exit: 0, net: 0, ...o });
  it("splits Sève's result by exit lane, with gas", () => {
    const note = mmNote(period({ mmResult: {
      volume: 670_000, haircut: 268.13,
      dex: lane({ rebalances: 35, volume: 377_006.72, haircut: 150.87, exit: -189.53, net: -38.66 }),
      issuer: lane({ rebalances: 9, volume: 293_023.76, haircut: 117.26, exit: 34.12, net: 151.38 }),
      gasUsd: 15.31, net: 97.41,
    } }))!;
    expect(note).toBe(`MM net ${money(97.41)}: issuer lane +${money(151.38)} on 9 rebalances, `
      + `DEX exit lane -${money(38.66)} on 35 rebalances (-1.03 bps), gas -${money(15.31)}; haircut before any exit ${money(268.13)}`);
  });
  it("is absent from a Worker that does not send it, or without rebalances", () => {
    expect(mmNote(period({}))).toBeNull();
    expect(mmNote(period({ mmResult: { volume: 0, haircut: 0, dex: lane({}), issuer: lane({}), gasUsd: 0, net: 0 } }))).toBeNull();
  });
});
