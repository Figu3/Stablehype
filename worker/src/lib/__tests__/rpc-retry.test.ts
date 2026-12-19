import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rpcGetLogsMulti, rpcGetTipBlock } from "../rpc";

const ok = (result: unknown) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
const timeout = () => new DOMException("The operation was aborted due to timeout", "TimeoutError");
/** Each entry answers one fetch: a Response, or an error to reject with. */
const answers = (...list: (Response | Error)[]) => {
  const fetchMock = vi.fn(async () => {
    const next = list.shift();
    if (!next) throw new Error("no answer left");
    if (next instanceof Error) throw next;
    return next;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("rpc calls against a provider that sometimes stalls", () => {
  beforeEach(() => void vi.spyOn(console, "warn").mockImplementation(() => {}));

  it("tries again when a call times out, and returns the second answer", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = answers(timeout(), ok("0x10"));
    await expect(rpcGetTipBlock("u")).resolves.toBe(16);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // The retry is logged, so a stall shows in the Worker's logs even though the cron succeeds.
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/eth_blockNumber timed out after \d+ ms/));
  });

  it("gives the second try longer than the 15.2 s the provider can hold a call", async () => {
    const limit = vi.spyOn(AbortSignal, "timeout");
    answers(timeout(), ok("0x10"));
    await rpcGetTipBlock("u");
    const [first, second] = limit.mock.calls.map(([ms]) => ms);
    expect(first).toBeLessThan(15_000);
    expect(second).toBeGreaterThan(15_200);
  });

  it("gives up after the second timeout", async () => {
    const fetchMock = answers(timeout(), timeout(), ok("0x10"));
    await expect(rpcGetTipBlock("u")).rejects.toThrow(/timeout/i);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("tries again when the answer's body times out while it is read", async () => {
    const stalled = new Response(null);
    vi.spyOn(stalled, "json").mockRejectedValue(timeout());
    const fetchMock = answers(stalled, ok([{ address: "0x1" }]));
    await expect(rpcGetLogsMulti("u", ["0x1"], 1, 2)).resolves.toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not try again on an answer that is an error: the provider did respond", async () => {
    const rpcError = answers(new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "range too large" } })), ok("0x10"));
    await expect(rpcGetTipBlock("u")).rejects.toThrow(/range too large/);
    expect(rpcError).toHaveBeenCalledTimes(1);

    const httpError = answers(new Response("busy", { status: 503 }), ok("0x10"));
    await expect(rpcGetTipBlock("u")).rejects.toThrow(/HTTP 503/);
    expect(httpError).toHaveBeenCalledTimes(1);
  });

  it("does not try again on a network error that is not a timeout", async () => {
    const fetchMock = answers(new TypeError("fetch failed"), ok("0x10"));
    await expect(rpcGetTipBlock("u")).rejects.toThrow(/fetch failed/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
