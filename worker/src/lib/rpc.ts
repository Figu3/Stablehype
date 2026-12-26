/**
 * Minimal JSON-RPC helpers for the paid Ethereum RPC (ROUTEMESH_RPC_URL).
 *
 * Used by the Clear V1 and Sève syncs instead of Etherscan, whose 3 req/s
 * free-tier cap is hit when several syncs fire on the same cron tick.
 */

export interface RpcTx {
  from: string;
  to: string;
}

export class RpcError extends Error {
  constructor(message: string, public code?: number) {
    super(message);
    this.name = "RpcError";
  }
}

/**
 * How long each try of a call may take. RouteMesh sometimes holds a call for about 15.2 s and then
 * answers it correctly: 72 of 558 calls timed from outside on 2026-12-19, in bursts, the rest in
 * about 0.2 s. A single 15 s limit cut those calls just short, which failed the cron that made
 * them. The first try now gives up early, since a fresh call is usually answered at once, and the
 * second outlasts the stall. Every call here is a read, so trying twice is safe.
 */
export const RPC_TIMEOUTS_MS = [8_000, 20_000];

const timedOut = (err: unknown) => err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");

async function rpcCall<T>(
  rpcUrl: string,
  method: string,
  params: unknown[],
  timeoutsMs: readonly number[] = RPC_TIMEOUTS_MS
): Promise<T> {
  type Reply = { result?: T; error?: { code: number; message: string } };
  const attempt = async (timeoutMs: number): Promise<Reply> => {
    const resp = await fetch(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!resp.ok) {
      throw new RpcError(`HTTP ${resp.status} from RPC on ${method}`);
    }
    return (await resp.json()) as Reply;
  };
  let json: Reply | undefined;
  for (let i = 0; json === undefined; i++) {
    try {
      json = await attempt(timeoutsMs[i]);
    } catch (err) {
      // Only a timeout is worth another try: any other failure is the provider's answer.
      if (!timedOut(err) || i === timeoutsMs.length - 1) throw err;
      console.warn(`[rpc] ${method} timed out after ${timeoutsMs[i]} ms, trying again`);
    }
  }
  if (json.error) {
    throw new RpcError(`${method}: ${json.error.message}`, json.error.code);
  }
  if (json.result === undefined) {
    throw new RpcError(`${method}: empty result`);
  }
  return json.result;
}

export async function rpcGetTipBlock(rpcUrl: string): Promise<number> {
  const hex = await rpcCall<string>(rpcUrl, "eth_blockNumber", []);
  const n = parseInt(hex, 16);
  if (isNaN(n)) throw new RpcError(`eth_blockNumber: bad hex ${hex}`);
  return n;
}

export interface RawLog {
  address: string;
  topics: string[];
  data: string;
  blockNumber: string;
  transactionHash: string;
  logIndex: string;
  blockTimestamp?: string;
}

/**
 * All logs for many addresses. Fails loudly: RouteMesh can
 * return HTTP 200 with a fault object in `result`, and an empty scan must never be
 * confused with a failed one.
 */
export async function rpcGetLogsMulti(
  rpcUrl: string,
  addresses: string[],
  fromBlock: number,
  toBlock: number
): Promise<RawLog[]> {
  const result = await rpcCall<unknown>(rpcUrl, "eth_getLogs", [
    {
      address: addresses,
      fromBlock: "0x" + fromBlock.toString(16),
      toBlock: "0x" + toBlock.toString(16),
    },
  ]);
  if (!Array.isArray(result)) {
    throw new RpcError(`eth_getLogs: result is not an array: ${JSON.stringify(result).slice(0, 200)}`);
  }
  return result as RawLog[];
}

/** Like rpcGetTx, but throws instead of returning null. */
export async function rpcGetTxStrict(rpcUrl: string, hash: string): Promise<RpcTx> {
  const tx = await rpcCall<{ from: string; to: string | null } | null>(rpcUrl, "eth_getTransactionByHash", [hash]);
  if (!tx) throw new RpcError(`eth_getTransactionByHash: no tx ${hash}`);
  return { from: tx.from.toLowerCase(), to: (tx.to ?? "").toLowerCase() };
}

/** `block` needs an archive node for anything but recent blocks, which RouteMesh is. */
export async function rpcEthCall(rpcUrl: string, to: string, data: string, block?: number): Promise<string> {
  return rpcCall<string>(rpcUrl, "eth_call", [{ to, data }, block === undefined ? "latest" : "0x" + block.toString(16)]);
}

export async function rpcGetBlockTimestampStrict(rpcUrl: string, blockNumber: number): Promise<number> {
  const block = await rpcCall<{ timestamp: string } | null>(rpcUrl, "eth_getBlockByNumber", [
    "0x" + blockNumber.toString(16),
    false,
  ]);
  if (!block?.timestamp) throw new RpcError(`eth_getBlockByNumber: no block ${blockNumber}`);
  return parseInt(block.timestamp, 16);
}

function hexToNumber(value: unknown, what: string): number {
  if (typeof value !== "string" || !/^0x[0-9a-f]+$/i.test(value)) {
    throw new RpcError(`${what}: bad value ${JSON.stringify(value).slice(0, 200)}`);
  }
  return parseInt(value, 16);
}

/** Sender nonce at the end of a block. Needs an archive node, which RouteMesh is. */
export async function rpcGetNonceAt(rpcUrl: string, address: string, blockNumber: number): Promise<number> {
  const result = await rpcCall<unknown>(rpcUrl, "eth_getTransactionCount", [address, "0x" + blockNumber.toString(16)]);
  return hexToNumber(result, "eth_getTransactionCount");
}

export interface RpcBlockTx {
  hash: string;
  from: string;
  to: string | null;
  value: string;
}

export async function rpcGetBlockWithTxs(
  rpcUrl: string,
  blockNumber: number
): Promise<{ timestamp: number; transactions: RpcBlockTx[] }> {
  const block = await rpcCall<{ timestamp?: string; transactions?: RpcBlockTx[] } | null>(
    rpcUrl, "eth_getBlockByNumber", ["0x" + blockNumber.toString(16), true]
  );
  if (!Array.isArray(block?.transactions)) throw new RpcError(`eth_getBlockByNumber: no block ${blockNumber}`);
  return { timestamp: hexToNumber(block.timestamp, "eth_getBlockByNumber"), transactions: block.transactions };
}

export interface RpcGasReceipt {
  gasUsed: number;
  effectiveGasPrice: number; // wei
  failed: boolean;
}

/** Like rpcGetReceipt, but throws instead of returning null, and reports reverts. */
export async function rpcGetReceiptStrict(rpcUrl: string, hash: string): Promise<RpcGasReceipt> {
  const r = await rpcCall<{ gasUsed?: string; effectiveGasPrice?: string; status?: string } | null>(
    rpcUrl, "eth_getTransactionReceipt", [hash]
  );
  if (!r) throw new RpcError(`eth_getTransactionReceipt: no receipt for ${hash}`);
  return {
    gasUsed: hexToNumber(r.gasUsed, "eth_getTransactionReceipt"),
    effectiveGasPrice: hexToNumber(r.effectiveGasPrice, "eth_getTransactionReceipt"),
    failed: hexToNumber(r.status, "eth_getTransactionReceipt") === 0,
  };
}

export interface RpcLogReceipt extends RpcGasReceipt {
  logs: { address: string; topics: string[]; data: string }[];
}

/** The receipt with its logs, to read what a tx moved. Throws instead of returning null. */
export async function rpcGetReceiptWithLogs(rpcUrl: string, hash: string): Promise<RpcLogReceipt> {
  const r = await rpcCall<{ gasUsed?: string; effectiveGasPrice?: string; status?: string; logs?: RpcLogReceipt["logs"] } | null>(
    rpcUrl, "eth_getTransactionReceipt", [hash]
  );
  if (!r || !Array.isArray(r.logs)) throw new RpcError(`eth_getTransactionReceipt: no receipt for ${hash}`);
  return {
    gasUsed: hexToNumber(r.gasUsed, "eth_getTransactionReceipt"),
    effectiveGasPrice: hexToNumber(r.effectiveGasPrice, "eth_getTransactionReceipt"),
    failed: hexToNumber(r.status, "eth_getTransactionReceipt") === 0,
    logs: r.logs,
  };
}

export interface RpcBalanceDiff {
  pre: Record<string, { balance?: string }>;
  post: Record<string, { balance?: string }>;
}

const isAccountMap = (v: unknown): v is RpcBalanceDiff["pre"] => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The ETH balances a tx changed, from a prestateTracer diff. Code and storage are left out:
 * with them one reply weighs hundreds of kilobytes. Throws instead of returning null.
 */
export async function rpcTraceBalanceDiff(rpcUrl: string, hash: string): Promise<RpcBalanceDiff> {
  const r = await rpcCall<Partial<RpcBalanceDiff> | null>(rpcUrl, "debug_traceTransaction", [
    hash, { tracer: "prestateTracer", tracerConfig: { diffMode: true, disableCode: true, disableStorage: true } },
  ], [30_000]); // a trace is slow by nature: one long try, as before
  if (!r || !isAccountMap(r.pre) || !isAccountMap(r.post)) {
    throw new RpcError(`debug_traceTransaction: no balance diff for ${hash}`);
  }
  return { pre: r.pre, post: r.post };
}

const CHAINLINK_ETH_USD = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419";
const LATEST_ROUND_DATA = "0xfeaf968c";
const CHAINLINK_ETH_USD_DECIMALS = 8;
const CHAINLINK_MAX_AGE_SECONDS = 2 * 3600; // the feed heartbeat is 1h

/**
 * ETH/USD from Chainlink over the RPC, so a cron needs no Etherscan call. Throws, never guesses.
 * With `block`, the price as of that block: the round's age is then not checked against now.
 */
export async function fetchEthPriceChainlink(rpcUrl: string, block?: number): Promise<number> {
  const raw: unknown = await rpcEthCall(rpcUrl, CHAINLINK_ETH_USD, LATEST_ROUND_DATA, block);
  if (typeof raw !== "string" || !/^0x[0-9a-f]{320}$/i.test(raw)) {
    throw new RpcError(`latestRoundData: bad result ${JSON.stringify(raw).slice(0, 200)}`);
  }
  const wordAt = (i: number) => BigInt("0x" + raw.slice(2 + i * 64, 2 + (i + 1) * 64));
  const answer = Number(wordAt(1));
  const updatedAt = Number(wordAt(3));
  if (answer <= 0) throw new RpcError(`latestRoundData: bad answer ${answer}`);
  if (block === undefined && Date.now() / 1000 - updatedAt > CHAINLINK_MAX_AGE_SECONDS) {
    throw new RpcError(`latestRoundData: stale round, updated at ${updatedAt}`);
  }
  return answer / 10 ** CHAINLINK_ETH_USD_DECIMALS;
}

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

const topicOf = (address: string | null) => (address ? "0x" + address.slice(2).toLowerCase().padStart(64, "0") : null);

/** ERC-20 transfers of `tokens`, from `from` or into `to` (null: anyone). Fails loudly, like rpcGetLogsMulti. */
export async function rpcGetTransfers(
  rpcUrl: string,
  tokens: string[],
  from: string | null,
  to: string | null,
  fromBlock: number,
  toBlock: number
): Promise<RawLog[]> {
  const result = await rpcCall<unknown>(rpcUrl, "eth_getLogs", [
    {
      address: tokens,
      topics: [TRANSFER_TOPIC, topicOf(from), topicOf(to)],
      fromBlock: "0x" + fromBlock.toString(16),
      toBlock: "0x" + toBlock.toString(16),
    },
  ]);
  if (!Array.isArray(result)) {
    throw new RpcError(`eth_getLogs: result is not an array: ${JSON.stringify(result).slice(0, 200)}`);
  }
  return result as RawLog[];
}
