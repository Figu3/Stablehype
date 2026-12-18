import { describe, expect, it } from "vitest";
import { MAX_REMARKS_PER_TICK, REMARKS_CACHE_KEY, remarkRatios, syncRemarks, type V1Remark } from "../clear-v1-remarks";

const BASE = "0xd1b4d7f6f651c13b687a22fc97b718aad3a0e41d";
const META = "0x4ff500233d1898ae2ac5ad61296780ba35dcaed4";

/** Fake D1: the cache table lives in a Map, `changes` are the oracle's redemption price change rows. */
function fakeDb(changes: { block_number: number; date: string }[], cache = new Map<string, string>()) {
  const db = {
    prepare(sql: string) {
      let binds: unknown[] = [];
      const stmt = {
        bind(...b: unknown[]) { binds = b; return stmt; },
        async all() { return { results: sql.includes("clear_v1_events") ? changes : [] }; },
        async first() {
          const value = cache.get(binds[0] as string);
          return value === undefined ? null : { value, updated_at: 0 };
        },
        async run() { cache.set(binds[0] as string, binds[1] as string); return { meta: { changes: 1 } }; },
      };
      return stmt;
    },
  };
  return { db: db as unknown as D1Database, cache, stored: () => JSON.parse(cache.get(REMARKS_CACHE_KEY) ?? "[]") as V1Remark[] };
}

/** A reader that records the blocks it was asked for. */
function reader(at: (block: number) => Record<string, number | null>) {
  const blocks: number[] = [];
  return { blocks, read: async (block: number) => { blocks.push(block); return at(block); } };
}

describe("syncRemarks", () => {
  it("reads each reserve's share price the block before a change and at it, and stores both", async () => {
    const { db, stored } = fakeDb([{ block_number: 100, date: "2026-12-16" }]);
    const r = reader((b) => (b === 99 ? { [BASE]: 1.0192, [META]: 1.0128 } : { [BASE]: 1.0188, [META]: 1.0125 }));
    await syncRemarks(db, r.read);
    expect(r.blocks).toEqual([99, 100]);
    expect(stored()).toEqual([
      { block: 100, date: "2026-12-16", prices: { [BASE]: [1.0192, 1.0188], [META]: [1.0128, 1.0125] } },
    ]);
  });

  it("counts two changes in one block once: the block's move already holds both", async () => {
    const { db, stored } = fakeDb([{ block_number: 100, date: "2026-12-16" }, { block_number: 100, date: "2026-12-16" }]);
    const r = reader(() => ({ [BASE]: 1 }));
    await syncRemarks(db, r.read);
    expect(r.blocks).toEqual([99, 100]);
    expect(stored()).toHaveLength(1);
  });

  it("does not read a stored block again", async () => {
    const done: V1Remark[] = [{ block: 100, date: "2026-12-16", prices: { [BASE]: [1.0192, 1.0188] } }];
    const { db, stored } = fakeDb([{ block_number: 100, date: "2026-12-16" }], new Map([[REMARKS_CACHE_KEY, JSON.stringify(done)]]));
    const r = reader(() => ({ [BASE]: 2 }));
    await syncRemarks(db, r.read);
    expect(r.blocks).toEqual([]);
    expect(stored()).toEqual(done);
  });

  it("keeps a change whose read threw as unread, and reads it on the next tick", async () => {
    const { db, stored } = fakeDb([{ block_number: 100, date: "2026-12-16" }]);
    await syncRemarks(db, async () => { throw new Error("gateway_timeout"); });
    expect(stored()).toEqual([{ block: 100, date: "2026-12-16", prices: null }]);
    await syncRemarks(db, reader((b) => ({ [BASE]: b === 99 ? 1.0192 : 1.0188 })).read);
    expect(stored()).toEqual([{ block: 100, date: "2026-12-16", prices: { [BASE]: [1.0192, 1.0188] } }]);
  });

  it("keeps a reserve the chain could not price as unknown, without asking again", async () => {
    const { db, stored } = fakeDb([{ block_number: 100, date: "2026-12-16" }]);
    await syncRemarks(db, reader((b) => ({ [BASE]: b === 99 ? null : 1.0188, [META]: 1.01 })).read);
    expect(stored()[0].prices).toEqual({ [BASE]: null, [META]: [1.01, 1.01] });
    const again = reader(() => ({ [BASE]: 1 }));
    await syncRemarks(db, again.read);
    expect(again.blocks).toEqual([]);
  });

  it("reads a few changes a tick, newest first, and lists the rest as unread", async () => {
    const changes = Array.from({ length: MAX_REMARKS_PER_TICK + 2 }, (_, i) => ({ block_number: 100 + i * 10, date: "2026-12-16" }));
    const { db, stored } = fakeDb(changes);
    await syncRemarks(db, reader(() => ({ [BASE]: 1 })).read);
    const rows = stored();
    expect(rows.map((x) => x.block)).toEqual(changes.map((c) => c.block_number));
    expect(rows.filter((x) => x.prices === null).map((x) => x.block)).toEqual([100, 110]);
  });

  it("leaves the cache alone when there is nothing new", async () => {
    const { db, cache } = fakeDb([]);
    await syncRemarks(db, reader(() => ({})).read);
    expect(cache.has(REMARKS_CACHE_KEY)).toBe(false);
  });
});

describe("remarkRatios", () => {
  const remarks: V1Remark[] = [
    { block: 100, date: "2026-12-16", prices: { [BASE]: [1.02, 1.0098], [META]: null } },
    { block: 200, date: "2026-12-17", prices: null },
  ];
  it("gives a reserve its share price after a change over the one before", () => {
    expect(remarkRatios(remarks, BASE)[0]).toEqual({ date: "2026-12-16", ratio: 1.0098 / 1.02 });
  });
  it("is unknown for an unread change, an unpriced reserve and a reserve the read did not cover", () => {
    expect(remarkRatios(remarks, BASE)[1]).toEqual({ date: "2026-12-17", ratio: null });
    expect(remarkRatios(remarks, META)[0].ratio).toBeNull();
    expect(remarkRatios(remarks, "0xother")[0].ratio).toBeNull();
  });
});
