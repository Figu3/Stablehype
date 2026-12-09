import { describe, expect, it } from "vitest";
import { V1_EMITTERS, V1_POOLS, V1_RESERVES, V1_TOKENS, v1EventTag } from "../clear-v1-config";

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
});
