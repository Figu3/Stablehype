import { describe, expect, it } from "vitest";
import type { ClearV1Period } from "@/hooks/use-clear-v1";
import { feeBypassNote, mmFeesOf, money, volumeBar, volumeSub } from "../helpers";

const period = (o: Partial<ClearV1Period>): ClearV1Period => ({
  days: 1, swapVolume: 0, reserveLegVolume: 0, poolVolume: 0, swapCount: 0, rebalanceCount: 2,
  revenue: { swapTreasury: 0, swapLp: 0, traderRebate: 0, singleAssetTreasury: 0, flashLp: 0, rebalanceResult: -34.98, total: 0 },
  ...o,
});

describe("mmFeesOf", () => {
  it("is what Sève took, not every rebalancer's take", () => {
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
    expect(note).toContain("not counted as swap volume");
  });
  it("counts in the plural", () => {
    expect(feeBypassNote(period({ feeBypass: { txs: 3, volume: 10, fees: 0 } }))).toContain("3 fee bypasses,");
  });
});

describe("volumeBar", () => {
  it("stacks the day's fee bypasses on its swaps without adding them to swap volume", () => {
    expect(volumeBar({ swapVolume: 853_027.68, feeBypassVolume: 343_832.64 }, true))
      .toEqual({ swaps: 853_027.68, bypass: 343_832.64, total: 853_027.68 + 343_832.64 });
  });
  it("shows swaps alone where bypasses are not shown, or on a Worker that does not send them", () => {
    expect(volumeBar({ swapVolume: 100, feeBypassVolume: 50 }, false)).toEqual({ swaps: 100, bypass: 0, total: 100 });
    expect(volumeBar({ swapVolume: 100 }, true)).toEqual({ swaps: 100, bypass: 0, total: 100 });
  });
});

describe("volumeSub", () => {
  it("counts the swaps", () => {
    expect(volumeSub(period({ swapCount: 1 }), true)).toBe("1 swap");
    expect(volumeSub(period({ swapCount: 17, feeBypass: { txs: 0, volume: 0, fees: 0 } }), true)).toBe("17 swaps");
  });
  it("names the fee bypasses beside the swaps, as their own figure", () => {
    expect(volumeSub(period({ swapCount: 17, feeBypass: { txs: 7, volume: 343_832.64, fees: 0 } }), true))
      .toBe("17 swaps, plus $343.8K in 7 fee bypasses");
    expect(volumeSub(period({ swapCount: 0, feeBypass: { txs: 1, volume: 58_209.82, fees: 11.64 } }), true))
      .toBe("0 swaps, plus $58.2K in 1 fee bypass");
  });
  it("leaves the bypasses out where they are not shown", () => {
    expect(volumeSub(period({ swapCount: 17, feeBypass: { txs: 7, volume: 343_832.64, fees: 0 } }), false)).toBe("17 swaps");
  });
});
