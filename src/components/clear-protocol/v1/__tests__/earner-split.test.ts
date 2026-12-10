import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClearV1Overview } from "@/hooks/use-clear-v1";

type Day = ClearV1Overview["daily"][number];
const day = (o: Partial<Day>): Day => ({
  date: "2026-12-07", swapVolume: 179_378, revenue: 17.41,
  swapFees: { lp: 2.56, treasury: 3.2, trader: 0.64 }, mmFees: 277.69, ...o,
});

// IS_CONTROL_SITE is read when the module loads, so each site gets a fresh import.
async function load(mode: string | undefined) {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_SITE_MODE", mode);
  return import("../daily-chart");
}
afterEach(() => vi.unstubAllEnvs());

describe("dayEarnerSplit", () => {
  it("adds MM fees on the control center", async () => {
    const { dayEarnerSplit } = await load("control");
    const e = dayEarnerSplit(day({ singleAssetFees: 11.65, flashLpFees: 0 }))!;
    expect(e).toEqual({ lpFee: 2.56, treasuryFee: 3.2, singleAssetFee: 11.65, mmFee: 277.69 });
  });
  it("takes the MM's net after its exit and gas over the haircut when the Worker sends it", async () => {
    const { dayEarnerSplit } = await load("control");
    expect(dayEarnerSplit(day({ singleAssetFees: 0, mmNet: -12.5 }))!.mmFee).toBe(-12.5);
  });
  it("never shows MM fees on the investor page", async () => {
    const { dayEarnerSplit, EARNER_PARTS } = await load(undefined);
    expect(dayEarnerSplit(day({ singleAssetFees: 11.65 }))!.mmFee).toBeUndefined();
    expect(EARNER_PARTS.map((p) => p.key)).not.toContain("mmFee");
  });
  it("takes single-asset fees as the rest of revenue from a Worker that does not send them", async () => {
    const { dayEarnerSplit } = await load("control");
    expect(dayEarnerSplit(day({}))!.singleAssetFee).toBeCloseTo(17.41 - 2.56 - 3.2);
  });
  it("counts flash loan fees as the LPs'", async () => {
    const { dayEarnerSplit } = await load("control");
    const e = dayEarnerSplit(day({ revenue: 7.76, singleAssetFees: 0, flashLpFees: 2 }))!;
    expect(e.lpFee).toBeCloseTo(4.56);
  });
  it("is unknown from a Worker that sends no fee split", async () => {
    const { dayEarnerSplit } = await load("control");
    expect(dayEarnerSplit(day({ swapFees: undefined }))).toBeUndefined();
  });
});
