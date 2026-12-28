import { describe, expect, it } from "vitest";
import { toV1Transactions } from "../use-clear-transactions";
import type { ClearV1Event, ClearV1Leg } from "../use-clear-v1";

const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const USDT = "0xdac17f958d2ee523a2206206994597c13d831ec7";
const event = (o: Partial<ClearV1Event>): ClearV1Event => ({
  tx_hash: "0xa", log_index: 1, block_number: 10, timestamp: 1762000000, contract: "0xc", kind: "swap",
  event_name: "Swap", actor: "0xd", tx_from: "0xe", tx_to: "0xf", token_in: USDT, token_out: USDC,
  volume_token: USDC, volume_units: 420, ...o,
});

describe("toV1Transactions", () => {
  it("maps a swap with symbols and par amounts", () => {
    const [t] = toV1Transactions([event({})]);
    expect(t).toMatchObject({ v1: true, type: "swap", amountInUsd: 420 });
    expect(t.tokenIn.symbol).toBe("USDT");
    expect(t.tokenOut.symbol).toBe("USDC");
  });
  it("counts a swap logged by two reserves once", () => {
    expect(toV1Transactions([event({ log_index: 1 }), event({ log_index: 2 })])).toHaveLength(1);
  });
  it("shows a multi-leg swap from its first leg's input to its last leg's output", () => {
    // tx 0xff308bb4 (2026-11-20): GHO to bLP on Meta GHO, bLP withdrawn, then USDT to USDC on Base.
    // The API lists newest log first, so the last leg arrives first.
    const GHO = "0x40d16fc0246ad3160ccc09b8d0d3a2cd28ae6c2f";
    const BLP = "0xd1b4d7f6f651c13b687a22fc97b718aad3a0e41d";
    const r = toV1Transactions([
      event({ log_index: 230, token_in: USDT, token_out: USDC, volume_token: USDC, volume_units: 5347.19 }),
      event({ log_index: 219, token_in: GHO, token_out: BLP, volume_token: BLP, volume_units: 8153.48 }),
    ]);
    expect(r).toHaveLength(1);
    expect(r[0].tokenIn.symbol).toBe("GHO");
    expect(r[0].tokenOut.symbol).toBe("USDC");
    expect(r[0].amountInUsd).toBe(8153.48);
  });
  it("tags a known swapper by actor, then by tx sender, and leaves strangers untagged", () => {
    const arb = "0xa4719f7dd3bd2ab980c7938d90c6b29e12361d96";
    const c0ffee = "0xC0ffeEBABE5D496B2DDE509f9fa189C25cF29671";
    const r = toV1Transactions([
      event({ tx_hash: "0x1", actor: arb }),
      event({ tx_hash: "0x2", tx_from: c0ffee }),
      event({ tx_hash: "0x3" }),
    ]);
    expect(r.map((t) => t.tag?.label ?? null)).toEqual(["Flash arb bot", "c0ffeebabe.eth", null]);
  });
  it("tags an unknown sender that calls itself as a likely bot, and keeps a known tag over it", () => {
    const burner = "0x1111111111111111111111111111111111111111";
    const seve = "0x16d9ba632757914c3a1ba9291f23fa075f24c3bc";
    const r = toV1Transactions([
      event({ tx_hash: "0x1", tx_from: burner, tx_to: burner.toUpperCase().replace("0X", "0x") }),
      event({ tx_hash: "0x2", actor: seve, tx_from: burner, tx_to: burner }),
      event({ tx_hash: "0x3", tx_from: null, tx_to: null }),
    ]);
    expect(r.map((t) => t.tag?.label ?? null)).toEqual(["Likely bot", "Sève", null]);
    expect(r[0].tag?.kind).toBe("mev");
  });
  it("tags a user operation relayed by the Pimlico bundler", () => {
    const [t] = toV1Transactions([event({
      tx_from: "0x4337edb05773d3927c63f9a2734c15d03c5062bc", tx_to: "0x4337084d9e255ff0702461cf8895ce9e3b5ff108",
    })]);
    expect(t.tag).toEqual({ label: "Pimlico", kind: "relayer" });
    expect(t.origin?.label).toBe("ERC-4337");
  });
  it("names a swap's origin from the contract its tx called", () => {
    const kyber = "0x6131B5fAE19EA4f9D964eAc0408E4408b66337b5";
    const router = "0x0c431a85fdfedccf63692d47f34cce4db17566aa";
    const r = toV1Transactions([
      event({ tx_hash: "0x1", tx_to: kyber }),
      event({ tx_hash: "0x2", tx_to: router }),
      event({ tx_hash: "0x3", tx_to: "0xc" }), // the emitting reserve itself
      event({ tx_hash: "0x4", tx_to: "0x9008d19f58aabd9ed0d60971565aa8510560ab41" }),
      event({ tx_hash: "0x5", tx_to: "0xf" }),
      event({ tx_hash: "0x6", tx_to: null }),
    ]);
    expect(r.map((t) => t.origin ? `${t.origin.kind}:${t.origin.label}` : null)).toEqual([
      "integration:KyberSwap", "direct:Direct", "direct:Direct", "discovered:CoW", "other:Other", null,
    ]);
  });
  it("names KyberSwap when its executor charged a fee inside another app's tx", () => {
    const deFiSaver = "0x3727c31d4d4c5270290ffb20c4c358c84c0792c9";
    const r = toV1Transactions([
      event({ tx_hash: "0x1", tx_to: deFiSaver, via_kyber: 1 }),
      event({ tx_hash: "0x2", tx_to: "0xf", via_kyber: 1 }),
      event({ tx_hash: "0x3", tx_to: deFiSaver, via_kyber: 0 }),
    ]);
    expect(r.map((t) => [t.origin?.kind, t.origin?.label, t.origin?.via])).toEqual([
      ["integration", "KyberSwap", "DeFi Saver"],
      ["integration", "KyberSwap", null],
      ["discovered", "DeFi Saver", undefined],
    ]);
  });
  it("calls a self-calling sender or a known bot contract an arb bot, not Other", () => {
    const burner = "0x1111111111111111111111111111111111111111";
    const r = toV1Transactions([
      event({ tx_hash: "0x1", tx_from: burner, tx_to: burner }),
      event({ tx_hash: "0x2", tx_from: "0xe", tx_to: "0x0000000000be226afde21672a5e4adc45692e69d" }),
      event({ tx_hash: "0x3", tx_from: "0xe", tx_to: "0xe08d97e151473a848c3d9ca3f323cb720472d015" }),
    ]);
    expect(r.map((t) => `${t.origin?.kind}:${t.origin?.label}`)).toEqual(["bot:Arb bot", "bot:Arb bot", "bot:Arb bot"]);
  });
  it("puts the team's own swaps ahead of every other origin", () => {
    const seve = "0x16d9ba632757914c3a1ba9291f23fa075f24c3bc";
    const [t] = toV1Transactions([event({ tx_from: "0xe", tx_to: seve, via_kyber: 1 })]);
    expect(t.origin).toMatchObject({ kind: "team", label: "Sève" });
  });
  it("still tags a KyberSwap-routed swap for the activity feed", () => {
    const [t] = toV1Transactions([event({ tx_to: "0x6131b5fae19ea4f9d964eac0408e4408b66337b5" })]);
    expect(t.tag).toEqual({ label: "KyberSwap", kind: "aggregator" });
  });
  it("gives rebalances no origin", () => {
    const [t] = toV1Transactions([event({ kind: "rebalance" })]);
    expect(t.origin).toBeUndefined();
  });
  it("keeps distinct txs and maps rebalances", () => {
    const r = toV1Transactions([event({}), event({ tx_hash: "0xb", kind: "rebalance" })]);
    expect(r.map((t) => t.type)).toEqual(["swap", "rebalance"]);
  });
});

describe("toV1Transactions path", () => {
  const BLP = "0xd1b4d7f6f651c13b687a22fc97b718aad3a0e41d";
  const USDS = "0xdc035d45d973e3ec169d2276ddab16f1e407384f";
  const USDG = "0xe343167631d89b6ffc58b88d6b7fb0228795491d";
  const GHO = "0x40d16fc0246ad3160ccc09b8d0d3a2cd28ae6c2f";
  const leg = (log_index: number, kind: "deposit" | "withdraw", ...tokens: string[]): ClearV1Leg => ({ tx_hash: "0xa", log_index, kind, tokens });
  const path = (events: ClearV1Event[], legs?: ClearV1Leg[]) =>
    toV1Transactions(events, undefined, legs)[0].path.map((stop) => stop.map((t) => t.symbol).join(" + ")).join(" > ");

  it("ends on the asset bLP was withdrawn as (tx 0xdc6e575a)", () => {
    const [t] = toV1Transactions(
      [event({ log_index: 449, token_in: USDS, token_out: BLP, volume_token: BLP, volume_units: 39381.11, volume_usd: 40126.5 })],
      undefined, [leg(453, "withdraw", USDT)]);
    expect(t.path.map((s) => s.map((x) => x.symbol))).toEqual([["USDS"], ["bLP"], ["USDT"]]);
    expect(t.amountInUsd).toBe(40126.5);
  });
  it("ends on both assets of a proportional withdrawal (tx 0xda9c07e7)", () => {
    expect(path([event({ log_index: 376, token_in: USDS, token_out: BLP })], [leg(381, "withdraw", USDC, USDT)])).toBe("USDS > bLP > USDC + USDT");
  });
  const split = (legs: ClearV1Leg[]) =>
    toV1Transactions([event({ log_index: 376, token_in: USDS, token_out: BLP })], undefined, legs)[0].path[2].map((t) => [t.symbol, t.share]);
  it("gives each coin's share of a two-coin payout (tx 0xda9c07e7)", () => {
    const [usdc, usdt] = split([{ ...leg(381, "withdraw", USDC, USDT), amounts: [11011.62, 5712.48] }]);
    expect([usdc[0], usdt[0]]).toEqual(["USDC", "USDT"]);
    expect(usdc[1]).toBeCloseTo(0.6584, 4);
    expect(usdt[1]).toBeCloseTo(0.3416, 4);
  });
  it("adds up several withdrawals before taking the shares", () => {
    expect(split([{ ...leg(381, "withdraw", USDC, USDT), amounts: [10, 20] }, { ...leg(390, "withdraw", USDC), amounts: [10] }]))
      .toEqual([["USDC", 0.5], ["USDT", 0.5]]);
  });
  it("hides a coin under 1% of the payout (tx 0xb143c7a3)", () => {
    expect(split([{ ...leg(381, "withdraw", USDC, USDT), amounts: [0.003, 32.91] }])).toEqual([["USDT", undefined]]);
  });
  it("shows both coins without shares when the Worker sends no amounts", () => {
    expect(split([leg(381, "withdraw", USDC, USDT)])).toEqual([["USDC", undefined], ["USDT", undefined]]);
  });
  it("starts from the asset deposited for bLP (tx 0x604ebd9a)", () => {
    expect(path([event({ log_index: 491, token_in: BLP, token_out: USDG })], [leg(484, "deposit", USDT)])).toBe("USDT > bLP > USDG");
  });
  it("joins a withdrawal to the next swap (tx 0xff308bb4)", () => {
    expect(path([
      event({ log_index: 230, token_in: USDT, token_out: USDC }),
      event({ log_index: 219, token_in: GHO, token_out: BLP }),
    ], [leg(223, "withdraw", USDC, USDT)])).toBe("GHO > bLP > USDC + USDT > USDC");
  });
  it("ignores a later dust deposit and its withdrawal (tx 0xc8c936cc)", () => {
    expect(path([event({ log_index: 380, token_in: USDS, token_out: BLP })],
      [leg(389, "withdraw", USDT), leg(401, "deposit", USDC), leg(405, "withdraw", USDT)])).toBe("USDS > bLP > USDT");
  });
  it("shows the same swap repeated in one tx once", () => {
    expect(path([event({ log_index: 3 }), event({ log_index: 1 })])).toBe("USDT > USDC");
  });
  it("leaves out liquidity that no swap leg touches", () => {
    expect(path([event({ log_index: 30 })], [leg(11, "deposit", USDT)])).toBe("USDT > USDC");
  });
  it("completes a rebalance that ends in bLP (tx 0xd75d1d95)", () => {
    expect(path([event({ kind: "rebalance", log_index: 1, token_in: USDG, token_out: BLP })], [leg(2, "withdraw", USDT)])).toBe("USDG > bLP > USDT");
  });
  it("keeps the swap's own ends when the Worker sends no legs", () => {
    expect(path([event({ token_in: USDS, token_out: BLP })])).toBe("USDS > bLP");
  });
  it("falls back to first in, last out when legs do not connect", () => {
    expect(path([event({ log_index: 1, token_in: USDT, token_out: USDC }), event({ log_index: 2, token_in: GHO, token_out: BLP })])).toBe("USDT > bLP");
  });
});
