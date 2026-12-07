import { describe, expect, it } from "vitest";
import type { ClearV1Period } from "@/hooks/use-clear-v1";
import { feeBypassNote, mmFeesOf, money } from "../helpers";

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
