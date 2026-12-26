/**
 * Clear Stability Index (CSI) types.
 *
 * A composite 0-100 score for the 6 Clear oracle stablecoins combining:
 *   - Peg stability (25%)
 *   - Dependency risk (20%)
 *   - DEX liquidity (20%)
 *   - Redemption backstop (20%)
 *   - Bluechip rating (15%)
 */

export interface CsiWeights {
  pegScore: number;
  dependencyRisk: number;
  dexLiquidity: number;
  redemptionBackstop: number;
  bluechip: number;
}
