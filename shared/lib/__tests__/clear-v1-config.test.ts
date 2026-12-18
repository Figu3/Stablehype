import { describe, expect, it } from "vitest";
import { V1_BASE_RESERVE, V1_EMITTERS, V1_POOLS, V1_RESERVES, V1_TOKENS, v1EventTag, v1SwapOrigin } from "../clear-v1-config";

describe("clear v1 config", () => {
  it("lists 38 unique lowercase emitters", () => {
    expect(V1_EMITTERS).toHaveLength(38);
    expect(new Set(V1_EMITTERS).size).toBe(38);
    for (const a of V1_EMITTERS) expect(a).toBe(a.toLowerCase());
  });
  it("knows decimals for every pool coin", () => {
    for (const p of V1_POOLS) for (const c of p.coins) expect(V1_TOKENS[c]).toBeDefined();
  });
  it("has one base and three meta reserves", () => {
    expect(V1_RESERVES.filter((r) => r.kind === "base")).toHaveLength(1);
    expect(V1_RESERVES.filter((r) => r.kind === "meta")).toHaveLength(4);
  });
  it("gives every reserve swap legs that are known tokens", () => {
    for (const r of V1_RESERVES) {
      expect(r.legs.length).toBeGreaterThanOrEqual(2);
      for (const l of r.legs) expect(V1_TOKENS[l]).toBeDefined();
    }
  });

  it("tags the rebalance arb bot deployed by 0xd90a0eaa by its contracts and by its four executors", () => {
    const contracts = ["0x800c715a9d1798e9131db2592fb50f2476980149", "0xb9114302d5b0440aeafc0cb9566aeaa6ad5621da"];
    const executors = [
      "0x141906b91802a0116daa2cf0b3c2289dbf96941e", "0x17a29f098475ec5ea6f45a62aace90ed64523840",
      "0xb3989ce97e4e732313739766feb2bbc374a8758f", "0xe520c14cda99f0f76493fa776db595511eab38ae",
    ];
    // 2026-12-09, tx 0xa6eab886: the contract is the rebalance's actor.
    for (const c of contracts) expect(v1EventTag(c, executors[0], c)).toEqual({ label: "Arb bot", kind: "mev" });
    // Its next contract is matched on the executor that sends the tx.
    const next = "0x00000000000000000000000000000000000000aa";
    for (const e of executors) expect(v1EventTag(next, e, next)).toEqual({ label: "Arb bot", kind: "mev" });
  });

  it("tags the flash arb bots first seen from 13 to 17 Dec 2026 by contract and by sender, so their swaps are not Unlabeled", () => {
    const BOT = { label: "Arb bot", kind: "mev" };
    // [contract the tx calls, EOAs that send it]. Sample txs: 0x78a98bf0, 0xd327e37e, 0xf274c24b,
    // 0x303f2a32, 0xaf0b3183 (swaps) and 0x9b92009c (rebalance).
    const bots: [string, string[]][] = [
      ["0x2bef7f3be172d8f6af434f50aea5bbdd66a6ccb5", ["0xfd3f6f730f12d4868ba690c3897b7a65b7e75705"]],
      ["0xcb067a268cd89ed0f5757d5167118aef6a9c0c19", ["0xf62b10b2a9c717f4a1e8a327d4494cf972aaa156"]],
      ["0x18aabd2c7af86d1d0b6c3a67245a815ca20e94c6", ["0xf62b10b2a9c717f4a1e8a327d4494cf972aaa156"]],
      // Third contract of the operator 0xd90a0eaa, with a new executor.
      ["0xb6ded2bf6cc9e62a36cca3e17ab2b95ba022946b", ["0x112e1223a9d731b83bd5fb9b312bce22ad2da78c"]],
      ["0x501a4c3a6060980a5227a8bb49a31adc8305f853", ["0xaadd0433322a55c359b695fd2d0e3a59b07d666a", "0x8163936e34f43a1205acd9fd47ac49db28b86a1d"]],
      ["0x6eda38a7805588cafe64545ec439ebe9b0f1966f", ["0xc0c0ababe80d8f2664d953cfb2c8e664b4d29b3d"]],
    ];
    const other = "0x00000000000000000000000000000000000000aa";
    for (const [contract, senders] of bots) {
      // The contract alone, whoever sends the tx.
      expect(v1SwapOrigin({ tx_to: contract, tx_from: other, contract: V1_BASE_RESERVE })).toMatchObject({ kind: "bot" });
      expect(v1EventTag(contract, other, contract)).toEqual(BOT);
      // Each sender alone, so the operator's next contract is matched on tx_from.
      for (const sender of senders) {
        expect(v1SwapOrigin({ tx_to: other, tx_from: sender, contract: V1_BASE_RESERVE })).toMatchObject({ kind: "bot" });
        expect(v1EventTag(other, sender, other)).toEqual(BOT);
      }
    }
  });

  describe("events that are not swaps and enter through another contract", () => {
    const ROUTER = "0x0c431a85fdfedccf63692d47f34cce4db17566aa"; // Clear's router: the actor of a routed deposit
    const user = "0x00000000000000000000000000000000000000cc";

    it("names the router or app the tx called", () => {
      // tx 0x07fb8482: a deposit and a withdrawal on Base, entered through LiFiDiamond.
      expect(v1EventTag(ROUTER, user, "0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae")).toEqual({ label: "LI.FI", kind: "aggregator" });
      // tx 0xc830910d: a Diamond on LI.FI's code that hands the tokens to LiFiDiamond.
      expect(v1EventTag(ROUTER, user, "0xb300000b72deaeb607a12d5f54773d1c19c7028d")).toEqual({ label: "LI.FI", kind: "aggregator" });
      // tx 0x5c108075: the verified contract UTB, which goes on through Rango.
      expect(v1EventTag(ROUTER, user, "0x1b6257cae4192e62b629efca21771be3d759183d")).toEqual({ label: "UTB", kind: "aggregator" });
    });

    it("calls an account abstraction or Safe relay entry a relayer, not an aggregator", () => {
      expect(v1EventTag(ROUTER, user, "0x0000000071727de22e5e9d8baf0edac6f37da032")).toEqual({ label: "ERC-4337", kind: "relayer" });
      expect(v1EventTag(ROUTER, user, "0x781388759eacb9892f60d77d9a99c9be2f7f4ada")).toEqual({ label: "Safe relay", kind: "relayer" });
    });

    it("keeps a known actor or sender ahead of the router's name", () => {
      const bot = "0x2bef7f3be172d8f6af434f50aea5bbdd66a6ccb5";
      expect(v1EventTag(bot, user, "0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae")).toEqual({ label: "Arb bot", kind: "mev" });
      // Pimlico's bundler sends the tx to the EntryPoint.
      expect(v1EventTag(ROUTER, "0x4337edb05773d3927c63f9a2734c15d03c5062bc", "0x4337084d9e255ff0702461cf8895ce9e3b5ff108")).toEqual({ label: "Pimlico", kind: "relayer" });
    });

    it("does not change where a swap is said to come from", () => {
      const lifi = "0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae";
      expect(v1SwapOrigin({ tx_to: lifi, tx_from: user, contract: V1_BASE_RESERVE })).toMatchObject({ label: "LI.FI", kind: "discovered" });
      expect(v1SwapOrigin({ tx_to: lifi, tx_from: user, contract: V1_BASE_RESERVE, via_kyber: true })).toMatchObject({ label: "KyberSwap", via: "LI.FI" });
    });

    it("tags the Morpho flash arb account of 2026-12-10 and its sender", () => {
      // tx 0x732a2d22: a delegated account called by another EOA, so it is not a self-call.
      const account = "0xeeffee156b62fe9fb22c11b05925a7bc460a75f9";
      const sender = "0x83153f62667b508fac7f46648da7b5ce2b78ca8a";
      expect(v1EventTag(ROUTER, user, account)).toEqual({ label: "Arb bot", kind: "mev" });
      expect(v1EventTag(ROUTER, sender, user)).toEqual({ label: "Arb bot", kind: "mev" });
    });

    it("tags the test wallet funded by the Mithras wallet as the team", () => {
      const wallet = "0xff6f24873e14239c65354534326558b35fe0d8f3";
      expect(v1EventTag(wallet, wallet, V1_BASE_RESERVE)).toEqual({ label: "Team", kind: "team" });
      expect(v1SwapOrigin({ tx_to: ROUTER, tx_from: wallet, contract: V1_BASE_RESERVE })).toMatchObject({ kind: "team" });
    });
  });

  it("tags the USDT to USDC flash arb bot of 2026-12-10 by its contract and by its five senders", () => {
    const bot = "0x000000001e8ad2efc972e8c158889206ec2464b7";
    const senders = [
      "0x8f4f3abce1c65cd5207f480172da4b580b0f205a", "0xb7a327ace52a8abf0cfbdad8621b56eb30009d2c",
      "0xda16cfd76971ddcbcb84dbb300b8e7014e159331", "0x63a43f18785acad2ca75c0e54de10ebe1289ff84",
      "0x4d1f886a448a6afad70c40b9a5568b1e14303e13",
    ];
    // tx 0x88b4e364: the bot contract is the swap's actor and tx_to.
    expect(v1EventTag(bot, "0x00000000000000000000000000000000000000bb", bot)).toEqual({ label: "Arb bot", kind: "mev" });
    const next = "0x00000000000000000000000000000000000000aa";
    for (const s of senders) expect(v1EventTag(next, s, next)).toEqual({ label: "Arb bot", kind: "mev" });
  });

  it("tags the team's admin senders and the séquestre Safe", () => {
    const none = "0x00000000000000000000000000000000000000cc";
    expect(v1EventTag(null, "0x66482da957945361d0d17d629fbfd83f9843e1a4", none)).toEqual({ label: "Deployer", kind: "team" });
    expect(v1EventTag(null, "0xea785b9eb31b08bb6cb13ef558eaba2b0014d37a", none)).toEqual({ label: "Guardian", kind: "keeper" });
    expect(v1EventTag(null, "0x79603115df2ba00659adc63192325cf104ca529c", none)?.kind).toBe("team");
    // A relayed deposit names the Safe, not the relayer that sent the tx.
    expect(v1EventTag("0xd8841457f2cacb395e092ef3b08bdf7860eb5016", "0x46565eedb0bb948ae787dd105cce300f736da28e", none))
      .toEqual({ label: "Séquestre", kind: "team" });
    expect(v1EventTag(null, "0x46565eedb0bb948ae787dd105cce300f736da28e", none)).toEqual({ label: "Safe relay", kind: "relayer" });
  });
});
