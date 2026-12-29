/** Clear Stability Index (CSI) weights, shown on its methodology page. */

import type { CsiWeights } from "./csi-types";

export const CSI_WEIGHTS: CsiWeights = {
  pegScore: 0.25,
  dependencyRisk: 0.20,
  dexLiquidity: 0.20,
  redemptionBackstop: 0.20,
  bluechip: 0.15,
};
