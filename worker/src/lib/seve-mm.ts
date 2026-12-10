import { pairConversions, type Transfer } from "../api/seve-conversions";
import { SEVE_ISSUER_TOKENS, SEVE_SAFES, V1_BASE_RESERVE } from "@shared/lib/clear-v1-config";

/**
 * What the market maker, Sève, really makes on its Base rebalances, at par, after gas.
 *
 * A rebalance pays Sève the redemption haircut in units: it supplies USDC and gets 1 / redemptionIn
 * USDT for it (`mmFees`). That is not yet a gain: the USDT still has to be turned back into USDC.
 * Sève does it in one of two lanes, and they do not earn the same:
 * - dex: the rebalance transaction itself sells the USDT on a pool (a Uniswap v4 sale since
 *   2026-12-10). It earns the haircut less what the pool pays under par, which can be a loss: on
 *   2026-12-10 the pool paid 0.99953 for USDT bought at the 0.9996 redemption price, -1.0 bp.
 * - issuer: the USDT goes to Paxos, USDG comes back about par, and USDG is sold or burnt for USDC.
 *
 * The haircut is booked when the rebalance lands, an exit when its payment lands, so a payment still
 * out at the end of a window leaves only its haircut in it. Gas is the rebalancer agent's.
 */

export interface MmRebalance {
  txHash: string;
  timestamp: number;
  /** Units supplied to the reserve and taken from it, each a $1 stablecoin. */
  amountIn: number;
  amountOut: number;
}

export interface MmExit {
  txHash: string;
  timestamp: number;
  lane: "dex" | "issuer";
  kind: "swap" | "mint" | "burn" | "convert";
  /** What came back less what went out, in $1 units. */
  pnl: number;
}

export interface MmGas {
  timestamp: number;
  usd: number;
}

/** Sève's conversions as exits, each in its lane. `transfers` in chain order. */
export function mmExits(rebalances: MmRebalance[], transfers: Transfer[], issuerTokens: readonly string[] = SEVE_ISSUER_TOKENS): MmExit[] {
  const rebalanceTxs = new Set(rebalances.map((r) => r.txHash));
  return pairConversions(transfers, issuerTokens).conversions.map((c) => ({
    txHash: c.txHash,
    timestamp: c.timestamp,
    lane: c.kind === "swap" && rebalanceTxs.has(c.txHash) ? "dex" : "issuer",
    kind: c.kind,
    pnl: c.amountOut - c.amountIn,
  }));
}

export interface MmLane {
  rebalances: number;
  volume: number;
  haircut: number;
  exit: number;
  net: number;
}

export interface MmResult {
  /** Units supplied, over every rebalance in the window. */
  volume: number;
  /** The redemption haircut, before any exit: the old `mmFees`. */
  haircut: number;
  dex: MmLane;
  issuer: MmLane;
  gasUsd: number;
  /** haircut + exits - gas. */
  net: number;
}

const lane = (): MmLane => ({ rebalances: 0, volume: 0, haircut: 0, exit: 0, net: 0 });

export interface MmInputs {
  rebalances: MmRebalance[];
  exits: MmExit[];
  gas: MmGas[];
}

/**
 * Sève's Base rebalances (a Safe shows up as the actor, an EOA as tx_from), its conversions from
 * seve_transfers and the rebalancer agent's gas (`clear_v1_gas_txs`, category rebalance), all
 * history: a payment that lands in a window may pair with a send made before it.
 */
export async function loadMm(db: D1Database, decimalsOf: (token: string) => number | undefined): Promise<MmInputs> {
  const safes = SEVE_SAFES.map((s) => s.address);
  const marks = safes.map(() => "?").join(", ");
  const [rebalanceRows, transferRows, gasRows] = await Promise.all([
    db.prepare(
      `SELECT tx_hash, timestamp, token_in, token_out, amount_in_raw, amount_out_raw FROM clear_v1_events
       WHERE kind = 'rebalance' AND contract = ? AND (actor IN (${marks}) OR tx_from IN (${marks}))
         AND amount_in_raw IS NOT NULL AND amount_out_raw IS NOT NULL
       ORDER BY block_number, log_index`,
    ).bind(V1_BASE_RESERVE, ...safes, ...safes)
      .all<{ tx_hash: string; timestamp: number; token_in: string; token_out: string; amount_in_raw: string; amount_out_raw: string }>(),
    db.prepare(
      `SELECT tx_hash, timestamp, token, direction, amount_raw FROM seve_transfers ORDER BY block_number, log_index`,
    ).all<{ tx_hash: string; timestamp: number; token: string; direction: "out" | "in"; amount_raw: string }>(),
    db.prepare(`SELECT timestamp, COALESCE(gas_cost_usd, 0) usd FROM clear_v1_gas_txs WHERE category = 'rebalance'`)
      .all<MmGas>(),
  ]);
  const units = (raw: string, token: string) => {
    const d = decimalsOf(token);
    return d === undefined ? null : Number(BigInt(raw)) / 10 ** d;
  };
  const rebalances: MmRebalance[] = [];
  for (const r of rebalanceRows.results) {
    const amountIn = units(r.amount_in_raw, r.token_in), amountOut = units(r.amount_out_raw, r.token_out);
    if (amountIn !== null && amountOut !== null) rebalances.push({ txHash: r.tx_hash, timestamp: r.timestamp, amountIn, amountOut });
  }
  const transfers: Transfer[] = [];
  for (const t of transferRows.results) {
    const amount = units(t.amount_raw, t.token);
    if (amount !== null) transfers.push({ txHash: t.tx_hash, timestamp: t.timestamp, token: t.token, direction: t.direction, amount });
  }
  return { rebalances, exits: mmExits(rebalances, transfers), gas: gasRows.results };
}

/** Sève's result over `since <= timestamp < until`. */
export function mmWindow(rebalances: MmRebalance[], exits: MmExit[], gas: MmGas[], since: number, until: number): MmResult {
  const inWindow = (t: number) => t >= since && t < until;
  const dexTxs = new Set(exits.filter((e) => e.lane === "dex").map((e) => e.txHash));
  const lanes = { dex: lane(), issuer: lane() };
  for (const r of rebalances) {
    if (!inWindow(r.timestamp)) continue;
    const l = lanes[dexTxs.has(r.txHash) ? "dex" : "issuer"];
    l.rebalances += 1;
    l.volume += r.amountIn;
    l.haircut += r.amountOut - r.amountIn;
  }
  for (const e of exits) if (inWindow(e.timestamp)) lanes[e.lane].exit += e.pnl;
  for (const l of Object.values(lanes)) l.net = l.haircut + l.exit;
  const gasUsd = gas.reduce((a, g) => a + (inWindow(g.timestamp) ? g.usd : 0), 0);
  return {
    volume: lanes.dex.volume + lanes.issuer.volume,
    haircut: lanes.dex.haircut + lanes.issuer.haircut,
    ...lanes,
    gasUsd,
    net: lanes.dex.net + lanes.issuer.net - gasUsd,
  };
}
