import { describe, expect, it } from "vitest";
import { aprTitle } from "../lp-apr";

const apr = {
  address: "0xd1b4d7f6f651c13b687a22fc97b718aad3a0e41d", lpFees: 48.38, days: 7, apr: 1.1667,
  navApr: -0.7864, navDays: 7, navStart: 1.0190416, navEnd: 1.0188879, remarkApr: -2.0862, otherApr: 0.1331,
};

describe("aprTitle", () => {
  it("names what redemption price changes did, apart from fees and from deposits, withdrawals and rebalances", () => {
    expect(aprTitle(apr).split("\n")).toEqual([
      "Share price 1.01904 to 1.01889 over 7 days: -0.79% a year",
      "Swap and flash-loan fees: 1.17% ($48 over 7 days)",
      "Oracle redemption price changes: -2.09%",
      "Deposits, withdrawals and rebalances: 0.13%",
    ]);
  });
  it("has no line for them when no price changed", () => {
    expect(aprTitle({ ...apr, remarkApr: 0 })).not.toContain("Oracle");
  });
  it("has no line for them from a Worker that does not measure them yet, or while one is unread", () => {
    expect(aprTitle({ ...apr, remarkApr: undefined })).not.toContain("Oracle");
    expect(aprTitle({ ...apr, remarkApr: null, otherApr: null }).split("\n")).toHaveLength(2);
  });
});
