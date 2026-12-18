import { describe, expect, it } from "vitest";
import { byTag } from "../helpers";

describe("the tag shown in the Terminal's By column", () => {
  const lifi = { label: "LI.FI", kind: "aggregator" as const };
  const bot = { label: "Arb bot", kind: "mev" as const };

  it("leaves an aggregator out of a swap row: the Origin column already names it", () => {
    expect(byTag(lifi, true)).toBeNull();
  });
  it("keeps an aggregator on a row with no origin, such as a rebalance", () => {
    expect(byTag(lifi, false)).toEqual(lifi);
  });
  it("keeps any other tag, and shows none when there is none", () => {
    expect(byTag(bot, true)).toEqual(bot);
    expect(byTag(bot, false)).toEqual(bot);
    expect(byTag(null, false)).toBeNull();
    expect(byTag(undefined, true)).toBeNull();
  });
});
