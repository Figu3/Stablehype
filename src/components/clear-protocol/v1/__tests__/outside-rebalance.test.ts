import { describe, expect, it } from "vitest";
import type { ClearV1Period } from "@/hooks/use-clear-v1";
import { money, outsideRebalanceNote } from "../helpers";

const period = (o: Partial<ClearV1Period>): ClearV1Period => ({
  days: 1, swapVolume: 0, reserveLegVolume: 0, poolVolume: 0, swapCount: 0, rebalanceCount: 5,
  revenue: { swapTreasury: 0, swapLp: 0, traderRebate: 0, singleAssetTreasury: 0, flashLp: 0, rebalanceResult: 0, total: 0 },
  ...o,
});

describe("outsideRebalanceNote", () => {
  it("is absent without one, or from a Worker that does not report them", () => {
    expect(outsideRebalanceNote(period({}))).toBeNull();
    expect(outsideRebalanceNote(period({ outsideRebalance: { count: 0, volume: 0 } }))).toBeNull();
  });
  it("says how many, how much, and that neither the protocol nor Sève earned on them", () => {
    const note = outsideRebalanceNote(period({ outsideRebalance: { count: 3, volume: 178_263.07 } }))!;
    expect(note).toContain("3 rebalances by outside callers,");
    expect(note).toContain(money(178_263.07));
    expect(note).toContain("no swap fee");
    expect(note).toContain("no MM fee");
  });
  it("counts in the singular", () => {
    expect(outsideRebalanceNote(period({ outsideRebalance: { count: 1, volume: 10 } }))).toContain("1 rebalance by an outside caller,");
  });
});
