import { describe, expect, it } from "vitest";
import { mmExits, mmWindow, type MmRebalance } from "../seve-mm";
import type { Transfer } from "../../api/seve-conversions";

const USDC = "usdc", USDT = "usdt", USDG = "usdg";
const ISSUER = [USDG];
const tr = (txHash: string, timestamp: number, direction: "out" | "in", token: string, amount: number): Transfer =>
  ({ txHash, timestamp, token, direction, amount });

// Shaped on 2026-12-10, USDT redemption price 0.9996.
// 0xa: a rebalance whose USDT is sold on a Uniswap v4 pool in the same transaction (tx 0xdf2769c4).
// 0xb: a rebalance whose USDT goes to Paxos; USDG comes back in 0xc and is sold for USDC in 0xd.
const rebalances: MmRebalance[] = [
  { txHash: "0xa", timestamp: 100, amountIn: 10_794.00, amountOut: 10_798.32 },
  { txHash: "0xb", timestamp: 110, amountIn: 50_000.00, amountOut: 50_020.01 },
];
const transfers: Transfer[] = [
  tr("0xa", 100, "out", USDT, 10_796.16), tr("0xa", 100, "in", USDC, 10_791.11),
  tr("0xb", 110, "out", USDT, 50_010.00),
  tr("0xc", 200, "in", USDG, 50_009.98),
  tr("0xd", 210, "out", USDG, 50_009.98), tr("0xd", 210, "in", USDC, 50_017.82),
];
const gas = [{ timestamp: 100, usd: 0.33 }, { timestamp: 110, usd: 0.33 }];
const exits = mmExits(rebalances, transfers, ISSUER);

describe("mmExits", () => {
  it("calls a sale inside a rebalance transaction the DEX lane, and the issuer loop the issuer lane", () => {
    expect(exits.map((e) => [e.txHash, e.lane, e.kind])).toEqual([
      ["0xa", "dex", "swap"], ["0xc", "issuer", "mint"], ["0xd", "issuer", "swap"],
    ]);
    expect(exits[0].pnl).toBeCloseTo(-5.05, 6);
    expect(exits[1].pnl).toBeCloseTo(-0.02, 6);
    expect(exits[2].pnl).toBeCloseTo(7.84, 6);
  });
});

describe("mmWindow", () => {
  it("nets the haircut, the exit and gas, at par, lane by lane", () => {
    const m = mmWindow(rebalances, exits, gas, 0, 1_000);
    expect(m.dex.rebalances).toBe(1);
    expect(m.dex.volume).toBeCloseTo(10_794, 6);
    expect(m.dex.haircut).toBeCloseTo(4.32, 6);
    expect(m.dex.exit).toBeCloseTo(-5.05, 6);
    expect(m.dex.net).toBeCloseTo(-0.73, 6); // a DEX exit under the redemption price loses
    expect(m.issuer.rebalances).toBe(1);
    expect(m.issuer.haircut).toBeCloseTo(20.01, 6);
    expect(m.issuer.exit).toBeCloseTo(7.82, 6);
    expect(m.issuer.net).toBeCloseTo(27.83, 6);
    expect(m.gasUsd).toBeCloseTo(0.66, 6);
    expect(m.haircut).toBeCloseTo(24.33, 6); // what mmFees used to show
    expect(m.net).toBeCloseTo(26.44, 6);
    expect(m.volume).toBeCloseTo(60_794, 6);
  });

  it("books the haircut when the rebalance lands and the issuer leg when its payment lands", () => {
    const m = mmWindow(rebalances, exits, gas, 150, 1_000);
    expect(m.issuer.rebalances).toBe(0);
    expect(m.issuer.haircut).toBe(0);
    expect(m.issuer.exit).toBeCloseTo(7.82, 6);
    expect(m.gasUsd).toBe(0);
    expect(m.net).toBeCloseTo(7.82, 6);
  });

  it("leaves out what falls after the window", () => {
    const m = mmWindow(rebalances, exits, gas, 0, 150);
    expect(m.issuer.exit).toBe(0);
    expect(m.net).toBeCloseTo(-0.73 + 20.01 - 0.66, 6);
  });
});
