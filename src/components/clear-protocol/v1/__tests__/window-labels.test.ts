import { describe, expect, it } from "vitest";
import { priorLabel, tileLabel, windowCaption, windowLabel } from "../helpers";

describe("windowLabel", () => {
  it("names the 1-day window for what it is: the current UTC day, not the last 24 hours", () => {
    expect(windowLabel(1)).toBe("Today");
  });
  it("keeps the day count on longer windows, and names all time", () => {
    expect(windowLabel(7)).toBe("7D");
    expect(windowLabel(90)).toBe("90D");
    expect(windowLabel("all")).toBe("All time");
  });
});

describe("tileLabel", () => {
  it("reads as today's figure on the 1-day window", () => {
    expect(tileLabel(1, "Volume")).toBe("Today's volume");
    expect(tileLabel(1, "MM fees")).toBe("Today's MM fees");
    expect(tileLabel(1, "Average fee")).toBe("Today's average fee");
  });
  it("leads with the window on the others", () => {
    expect(tileLabel(7, "Volume")).toBe("7D volume");
    expect(tileLabel(30, "MM fees")).toBe("30D MM fees");
    expect(tileLabel("all", "Rebalances")).toBe("All time rebalances");
  });
});

describe("priorLabel", () => {
  it("compares today with yesterday, and a longer window with the one before it", () => {
    expect(priorLabel(1)).toBe("vs yesterday");
    expect(priorLabel(7)).toBe("vs prior 7d");
  });
});

describe("windowCaption", () => {
  it("says where the day starts, on every window", () => {
    expect(windowCaption(1)).toBe("Since 00:00 UTC, not the last 24 hours");
    expect(windowCaption(7)).toBe("UTC days, today included");
    expect(windowCaption("all")).toBe("UTC days");
  });
});
