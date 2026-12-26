import { describe, expect, it } from "vitest";
import {
  MEV_ADDRESSES, MEV_CTE, MEV_JSON, NATIVE_ETH, aggregateArb, botTxWhere, botAddresses, dollarTokens, isBotTx, nativeFlow, netFlows, priceFlows, rebalancerMargin, type ArbSwap,
} from "../clear-v1-arb";
import { V1_KNOWN_ACTORS, V1_STATIC } from "@shared/lib/clear-v1-config";

const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const USDT = "0xdac17f958d2ee523a2206206994597c13d831ec7";
const IOU_USDT = "0x20beb4673f12f6ac7f9c2927141b80937cca4048";
const BLP = "0xd1b4d7f6f651c13b687a22fc97b718aad3a0e41d";
// An untagged burner that calls itself. Made up: a real one goes stale the day it is tagged in
// V1_KNOWN_ACTORS, as 0xf1c1387c… did (2026-12-12).
const BOT = "0x0000000000000000000000000000000000b07e0a";
const POOL = "0xe0554a476a092703abdb3ef35c80e0d76d32939f";
const C0FFEE_EOA = "0xc0ffeebabe5d496b2dde509f9fa189c25cf29671";
const C0FFEE_CONTRACT = "0xe08d97e151473a848c3d9ca3f323cb720472d015";

const KYBER_ROUTER = "0x6131b5fae19ea4f9d964eac0408e4408b66337b5";
const TAGGED_BOT_EOA = "0x747f1f72d09605ad65d716e9b09983efdc5b4da3";
const NEW_BOT_CONTRACT = "0x00000000000000000000000000000000000b0751";
const BUILDER = "0x4838b106fce9647bdf1e7877bf73ce8b0bad5f97";
const WETH_DEPOSIT = "0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c";
const WETH_WITHDRAWAL = "0x7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65";

const topic = (a: string) => "0x" + a.slice(2).padStart(64, "0");
const transfer = (token: string, from: string, to: string, amount: bigint) => ({
  address: token, topics: [TRANSFER, topic(from), topic(to)], data: "0x" + amount.toString(16).padStart(64, "0"),
});
const wrap = (event: string, who: string, amount: bigint) => ({
  address: WETH, topics: [event, topic(who)], data: "0x" + amount.toString(16).padStart(64, "0"),
});
const hex = (n: bigint) => "0x" + n.toString(16);
const dollars = dollarTokens(V1_STATIC);

// Tx 0xfbf582a7…: 5,933.443103 USDT in, 5,927.740004 USDC out, 1.641825 iouUSDT minted.
const swap = (over: Partial<ArbSwap> = {}): ArbSwap => ({
  tx_hash: "0xa", timestamp: 100, actor: "0x0c431a85fdfedccf63692d47f34cce4db17566aa", tx_from: BOT, tx_to: BOT,
  token_in: USDT, token_out: USDC, amount_in_raw: "5933443103", amount_out_raw: "5927740004",
  volume_units: 5927.740004, fee_treasury_units: 1.09455, fee_lp_units: 0.547275, fee_trader_units: 0, ...over,
});

describe("netFlows", () => {
  it("nets what the bot's addresses gained and ignores the rest", () => {
    const flows = netFlows([
      transfer(USDC, BOT, POOL, 6_000_000n),
      transfer(USDC, POOL, BOT, 6_000_000n),
      transfer(WETH, POOL, BOT, 268759933931549n),
      transfer(USDT, POOL, C0FFEE_EOA, 5n),
    ], [BOT]);
    expect(flows).toEqual({ [WETH]: 268759933931549n });
  });
  it("skips a transfer between two of the bot's own addresses and an NFT transfer", () => {
    const nft = { address: WETH, topics: [TRANSFER, topic(POOL), topic(BOT), topic(BOT)], data: "0x" };
    expect(netFlows([transfer(WETH, C0FFEE_CONTRACT, C0FFEE_EOA, 9n), nft], [C0FFEE_EOA, C0FFEE_CONTRACT, BOT])).toEqual({});
  });
});

describe("netFlows with WETH wraps", () => {
  // Tx 0x5322f157…: the bot wraps 0.003545843967567059 ETH and unwraps 0.003073548659274079 to pay the builder.
  it("counts the WETH the bot wraps and unwraps, which emit no Transfer", () => {
    const flows = netFlows([
      wrap(WETH_DEPOSIT, BOT, 3545843967567059n),
      wrap(WETH_WITHDRAWAL, BOT, 3073548659274079n),
    ], [BOT]);
    expect(flows).toEqual({ [WETH]: 472295308292980n });
  });
  it("ignores a wrap by another address and a Deposit event of another contract", () => {
    const other = { ...wrap(WETH_DEPOSIT, BOT, 5n), address: USDC };
    expect(netFlows([wrap(WETH_DEPOSIT, POOL, 7n), other], [BOT])).toEqual({});
  });
});

describe("nativeFlow", () => {
  const GAS = 422318907329173n;
  it("is zero when the sender only paid gas and the unwrapped ETH went to the builder", () => {
    const diff = {
      pre: { [TAGGED_BOT_EOA]: { balance: hex(10n ** 17n) }, [BUILDER]: { balance: hex(5n) } },
      post: { [TAGGED_BOT_EOA]: { balance: hex(10n ** 17n - GAS) }, [BUILDER]: { balance: hex(5n + 3073548659274079n) } },
    };
    expect(nativeFlow(diff, [TAGGED_BOT_EOA, NEW_BOT_CONTRACT], GAS)).toBe(0n);
  });
  it("counts the ETH a bot address keeps, gas apart", () => {
    const diff = {
      pre: { [BOT]: { balance: hex(10n ** 17n) } },
      post: { [BOT]: { balance: hex(10n ** 17n - GAS + 2n * 10n ** 15n) } },
    };
    expect(nativeFlow(diff, [BOT], GAS)).toBe(2n * 10n ** 15n);
  });
  it("counts ETH landing on an address the tx created, and reads an unchanged balance as zero", () => {
    const diff = {
      pre: { [BOT]: { balance: hex(9n) } },
      post: { [BOT]: {}, [NEW_BOT_CONTRACT]: { balance: hex(4n) } },
    };
    expect(nativeFlow(diff, [BOT, NEW_BOT_CONTRACT], 0n)).toBe(4n);
  });
});

describe("priceFlows", () => {
  it("prices the ETH a bot kept at the ETH price", () => {
    expect(priceFlows({ [NATIVE_ETH]: 10n ** 15n }, dollars, 3000)).toEqual({ grossUsd: 3, unpriced: 0 });
  });
  it("prices WETH at the ETH price and stablecoins and IOUs at $1", () => {
    const r = priceFlows({ [WETH]: 10n ** 15n, [IOU_USDT]: 1_500_000n, [USDT]: -1n }, dollars, 3000);
    expect(r.grossUsd).toBeCloseTo(3 + 1.5 - 0.000001, 9);
    expect(r.unpriced).toBe(0);
  });
  it("leaves an LP token and an unknown token unpriced", () => {
    expect(priceFlows({ [BLP]: 10n ** 18n, "0xdead": 5n }, dollars, 3000)).toEqual({ grossUsd: 0, unpriced: 2 });
  });
});

describe("bot identity", () => {
  it("runs on fixtures tagged as the tests below take them to be", () => {
    for (const a of [BOT, NEW_BOT_CONTRACT]) expect(V1_KNOWN_ACTORS[a]).toBeUndefined();
    for (const a of [TAGGED_BOT_EOA, C0FFEE_EOA, C0FFEE_CONTRACT]) expect(V1_KNOWN_ACTORS[a]?.kind).toBe("mev");
    expect(V1_KNOWN_ACTORS[KYBER_ROUTER]?.kind).toBe("aggregator");
  });
  it("counts the known contract of a known bot, not a router", () => {
    expect(botAddresses({ actor: C0FFEE_CONTRACT, tx_from: C0FFEE_EOA, tx_to: C0FFEE_CONTRACT })).toEqual([C0FFEE_EOA, C0FFEE_CONTRACT]);
    expect(botAddresses({ actor: "0x0c431a85fdfedccf63692d47f34cce4db17566aa", tx_from: BOT, tx_to: BOT })).toEqual([BOT]);
  });
  it("counts the untagged contract a tagged bot sender calls, since that bot deploys new ones", () => {
    expect(botAddresses({ actor: NEW_BOT_CONTRACT, tx_from: TAGGED_BOT_EOA, tx_to: NEW_BOT_CONTRACT }))
      .toEqual([TAGGED_BOT_EOA, NEW_BOT_CONTRACT]);
  });
  it("does not count a tagged router a bot sender calls, nor an untagged contract an untagged sender calls", () => {
    expect(botAddresses({ actor: null, tx_from: C0FFEE_EOA, tx_to: KYBER_ROUTER })).toEqual([C0FFEE_EOA]);
    expect(botAddresses({ actor: null, tx_from: BOT, tx_to: NEW_BOT_CONTRACT })).toEqual([BOT]);
  });
  it("takes a self-calling sender for a bot, and not a user going through a router", () => {
    expect(isBotTx({ actor: null, tx_from: BOT, tx_to: BOT })).toBe(true);
    expect(isBotTx({ actor: BOT, tx_from: BOT, tx_to: "0x6131b5fae19ea4f9d964eac0408e4408b66337b5" })).toBe(false);
  });
});

describe("bot tx query", () => {
  // D1 allows 100 bound parameters a query. One "?" per tagged address in three IN lists passed
  // that at 34 addresses and took /api/clear-v1-arb and the bot cron down (2026-12-08).
  it("binds the tagged addresses once, however many there are", () => {
    const sql = `${MEV_CTE} SELECT 1 FROM clear_v1_events e WHERE ${botTxWhere("e.")}`;
    expect(sql.split("?").length - 1).toBe(1);
    expect(JSON.parse(MEV_JSON)).toEqual(MEV_ADDRESSES);
    expect(MEV_ADDRESSES.length * 3).toBeGreaterThan(100);
  });
  it("matches a self-calling sender or a tagged address on any of the three columns", () => {
    expect(botTxWhere()).toBe(
      "(tx_from = tx_to OR tx_from IN (SELECT a FROM mev) OR tx_to IN (SELECT a FROM mev) OR actor IN (SELECT a FROM mev))");
    expect(botTxWhere("e.")).toContain("e.actor IN (SELECT a FROM mev)");
  });
});

describe("rebalancerMargin", () => {
  it("is the spread left after the IOUs", () => {
    expect(rebalancerMargin(swap(), dollars)).toBeCloseTo(5933.443103 - 5927.740004 - 1.641825, 6);
  });
  it("is null when a leg is an LP token", () => {
    expect(rebalancerMargin(swap({ token_out: BLP }), dollars)).toBeNull();
  });
});

describe("aggregateArb", () => {
  it("sums per bot and in total, with profit only over txs whose receipt is read", () => {
    const swaps = [
      swap(),
      swap({ tx_hash: "0xb", timestamp: 200 }),
      swap({ tx_hash: "0xc", tx_from: C0FFEE_EOA, tx_to: C0FFEE_CONTRACT, actor: C0FFEE_CONTRACT }),
    ];
    const r = aggregateArb(swaps, [{ tx_hash: "0xa", eth_usd: 3000, gas_eth: 0.0001, gross_usd: 0.8 }], dollars);
    expect(r.bots.map((b) => [b.address, b.label, b.known, b.txs])).toEqual([
      [BOT, "Likely bot", false, 2],
      [C0FFEE_EOA, "c0ffeebabe.eth", true, 1],
    ]);
    const bot = r.bots[0];
    expect(bot.lastTimestamp).toBe(200);
    expect(bot.profitTxs).toBe(1);
    expect(bot.botNetUsd).toBeCloseTo(0.5, 9);
    expect(bot.botNetBps).toBeCloseTo((0.5 / 5927.740004) * 10_000, 6);
    expect(bot.protocolUsd).toBeCloseTo(2 * 1.641825, 6);
    expect(bot.protocolBps).toBeCloseTo((1.641825 / 5927.740004) * 10_000, 6);
    expect(r.bots[1].botNetBps).toBeNull();
    expect(r.totals.txs).toBe(3);
    expect(r.totals.rebalancerUsd).toBeCloseTo(3 * 4.061274, 5);
  });
  it("counts a two-leg tx once, at its largest leg, with both legs' fees", () => {
    const r = aggregateArb([swap(), swap({ volume_units: 100 })], [], dollars);
    expect(r.totals.txs).toBe(1);
    expect(r.totals.volumeUsd).toBeCloseTo(5927.740004, 6);
    expect(r.totals.treasuryUsd).toBeCloseTo(2 * 1.09455, 6);
  });
});
