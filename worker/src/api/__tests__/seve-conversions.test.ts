import { describe, expect, it } from "vitest";
import { pairConversions, type Transfer } from "../seve-conversions";

const USDC = "usdc", USDT = "usdt", USDG = "usdg";
const ISSUER = [USDG];
let n = 0;
const t = (direction: "out" | "in", token: string, amount: number): Transfer =>
  ({ txHash: `0x${++n}`, timestamp: n, token, direction, amount });

describe("pairConversions", () => {
  it("reads the 16 Nov loop: USDT mints USDG, USDG is burnt for USDC", () => {
    const { conversions, unpaired } = pairConversions([
      t("out", USDT, 19_473.503839), t("in", USDG, 19_473.46),
      t("out", USDG, 19_473.46), t("in", USDC, 19_473.880321),
    ], ISSUER);
    expect(unpaired).toBe(0);
    expect(conversions.map((c) => [c.kind, c.tokenIn, c.tokenOut])).toEqual([
      ["mint", USDT, USDG], ["burn", USDG, USDC],
    ]);
    expect(conversions[0].amountIn).toBeCloseTo(19_473.503839, 6);
    expect(conversions[1].amountOut).toBeCloseTo(19_473.880321, 6);
  });

  it("pairs a market sale whose receipt is logged before its send, in the same tx (2026-12-10, 0x39b8c5e6)", () => {
    // The pool pays the USDC out before it pulls the USDG in: the receipt comes first in log order.
    const tx = (h: string, gIn: number, cOut: number): Transfer[] => [
      { txHash: h, timestamp: 1, token: USDC, direction: "in", amount: cOut },
      { txHash: h, timestamp: 1, token: USDG, direction: "out", amount: gIn },
    ];
    const { conversions, unpaired } = pairConversions([
      ...tx("0xs1", 60_773.83, 60_783.355239), ...tx("0xs2", 60_772.55, 60_781.388313),
    ], ISSUER);
    expect(unpaired).toBe(0);
    expect(conversions.map((c) => [c.txHash, c.kind])).toEqual([["0xs1", "swap"], ["0xs2", "swap"]]);
    expect(conversions[1].amountIn).toBeCloseTo(60_772.55, 6);
    expect(conversions[1].amountOut).toBeCloseTo(60_781.388313, 6);
  });

  it("splits a tx that sends USDT to Paxos and sells the rest on a pool (2026-12-11, 0x1f6e90fc)", () => {
    // One tx: 50,020 USDT to the Paxos deposit address, 4,328 USDT sold on Uniswap v4 for 4,325 USDC.
    // Paxos mints the USDG later. Only the pool leg is the swap; the Paxos leg pairs with the mint.
    const h = "0x1f6e90fc";
    const { conversions, unpaired } = pairConversions([
      { txHash: h, timestamp: 1, token: USDT, direction: "out", amount: 50_020.012006 },
      { txHash: h, timestamp: 1, token: USDT, direction: "out", amount: 4_328.249242 },
      { txHash: h, timestamp: 1, token: USDC, direction: "in", amount: 4_325.190053 },
      { txHash: "0xmint", timestamp: 2, token: USDG, direction: "in", amount: 50_019.9 },
    ], ISSUER);
    expect(unpaired).toBe(0);
    expect(conversions.map((c) => [c.txHash, c.kind, c.amountIn])).toEqual([
      [h, "swap", 4_328.249242], ["0xmint", "mint", 50_020.012006],
    ]);
  });

  it("pairs two sends paid back at once", () => {
    const { conversions } = pairConversions([
      t("out", USDT, 15_687.08), t("out", USDT, 3_798.98), t("in", USDG, 19_486.02),
    ], ISSUER);
    expect(conversions).toHaveLength(1);
    expect(conversions[0].amountIn).toBeCloseTo(19_486.06, 6);
  });

  it("pairs two sends paid back one by one, in either order", () => {
    const { conversions, unpaired } = pairConversions([
      t("out", USDT, 15_687.08), t("out", USDT, 3_798.98),
      t("in", USDG, 3_798.95), t("in", USDG, 15_687.05),
    ], ISSUER);
    expect(unpaired).toBe(0);
    expect(conversions.map((c) => c.amountIn)).toEqual([3_798.98, 15_687.08]);
  });

  it("counts a receipt that matches no send instead of guessing", () => {
    const { conversions, unpaired } = pairConversions([t("out", USDT, 10_000), t("in", USDC, 219.91)], ISSUER);
    expect(conversions).toHaveLength(0);
    expect(unpaired).toBe(1);
  });

  it("calls USDG sold for USDC inside one transaction a swap, not a burn", () => {
    const tx = "0xc6461678";
    const { conversions } = pairConversions([
      { txHash: tx, timestamp: 1, token: USDG, direction: "out", amount: 19_473.46 },
      { txHash: tx, timestamp: 1, token: USDC, direction: "in", amount: 19_473.880321 },
    ], ISSUER);
    expect(conversions.map((c) => [c.kind, c.tokenIn, c.tokenOut])).toEqual([["swap", USDG, USDC]]);
  });

  it("pairs a same-transaction swap whatever the amounts, ahead of an older send that fits better", () => {
    const tx = "0x910b8ba1";
    const { conversions, unpaired } = pairConversions([
      t("out", USDG, 2_501.8),
      { txHash: tx, timestamp: 2, token: USDT, direction: "out", amount: 2_505 },
      { txHash: tx, timestamp: 2, token: USDC, direction: "in", amount: 2_490 },
    ], ISSUER);
    expect(unpaired).toBe(0);
    expect(conversions.map((c) => [c.kind, c.tokenIn, c.amountIn])).toEqual([["swap", USDT, 2_505]]);
  });

  it("calls a cross-transaction exchange of two non-issuer stablecoins a conversion", () => {
    const { conversions } = pairConversions([t("out", USDT, 1_000), t("in", USDC, 1_000.1)], ISSUER);
    expect(conversions[0].kind).toBe("convert");
  });
});
