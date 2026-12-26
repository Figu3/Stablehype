// --- Flag-based classification ---

/** Backing mechanism */
export type BackingType = "rwa-backed" | "crypto-backed" | "algorithmic";

/** Peg currency */
export type PegCurrency = "USD" | "EUR" | "GBP" | "CHF" | "BRL" | "RUB" | "GOLD" | "VAR" | "OTHER";

/** Governance model */
export type GovernanceType = "centralized" | "centralized-dependent" | "decentralized";

export interface StablecoinFlags {
  backing: BackingType;
  pegCurrency: PegCurrency;
  governance: GovernanceType;
  yieldBearing: boolean;
  rwa: boolean; // real-world-asset backed (treasuries, bonds, etc.)
  navToken: boolean; // price appreciates over time as yield accrues (not pegged to $1) — exclude from peg deviation metrics
}

export type ProofOfReservesType = "independent-audit" | "real-time" | "self-reported";

export interface ProofOfReserves {
  type: ProofOfReservesType;
  url: string;
  provider?: string;
}

export interface StablecoinLink {
  label: string;
  url: string;
}

export interface Jurisdiction {
  country: string;
  regulator?: string;
  license?: string;
}

/** How a stablecoin can be redeemed */
export type RedemptionType =
  | "direct"          // Direct 1:1 fiat/stablecoin redemption with the issuer
  | "cdp"             // Redeem for $1 of collateral via CDP mechanism
  | "psm"             // Peg Stability Module swap (1:1 with another stablecoin)
  | "nav"             // NAV-based redemption (yield-bearing / RWA tokens)
  | "secondary-only"; // No direct redemption — secondary market only

export interface Redemption {
  type: RedemptionType;
  feeBps?: number;    // Redemption fee in basis points (e.g. 10 = 0.10%). Omit if zero or unknown.
  note?: string;      // Short note about conditions, minimums, KYC, etc.
}

export interface StablecoinMeta {
  id: string; // DefiLlama numeric ID
  name: string;
  symbol: string;
  flags: StablecoinFlags;
  collateral?: string;
  pegMechanism?: string;
  goldOunces?: number; // troy ounces of gold per token (for gold-pegged stablecoins)
  proofOfReserves?: ProofOfReserves;
  links?: StablecoinLink[];
  jurisdiction?: Jurisdiction;
  redemption?: Redemption;
}

// --- API data types (DefiLlama responses) ---

export interface StablecoinData {
  id: string;
  name: string;
  symbol: string;
  geckoId: string | null;
  pegType: string;
  pegMechanism: string;
  price: number | null;
  priceSource: string;
  circulating: Record<string, number>;
  circulatingPrevDay: Record<string, number>;
  circulatingPrevWeek: Record<string, number>;
  circulatingPrevMonth: Record<string, number>;
  chainCirculating: Record<
    string,
    { current: number; circulatingPrevDay: number; circulatingPrevWeek: number; circulatingPrevMonth: number }
  >;
  chains: string[];
}

export interface StablecoinListResponse {
  peggedAssets: StablecoinData[];
  /** Live FX fallback rates from ECB, keyed by pegType (e.g. peggedEUR: 1.08) */
  fxFallbackRates?: Record<string, number>;
}

// --- Bluechip safety rating types ---

export interface BluechipSmidge {
  stability: string | null;
  management: string | null;
  implementation: string | null;
  decentralization: string | null;
  governance: string | null;
  externals: string | null;
}

export interface BluechipRating {
  grade: string;               // "A+", "B-", "D", etc.
  slug: string;                // "usdc" — for building report URL
  collateralization: number;   // e.g. 100
  smartContractAudit: boolean;
  dateOfRating: string;        // ISO date
  dateLastChange: string | null;
  smidge: BluechipSmidge;      // Plain-text summaries (HTML stripped)
}

// --- Depeg event types ---

export interface DepegEvent {
  id: number;
  stablecoinId: string;
  symbol: string;
  pegType: string;
  direction: "above" | "below";
  peakDeviationBps: number;
  startedAt: number;
  endedAt: number | null;
  startPrice: number;
  peakPrice: number | null;
  recoveryPrice: number | null;
  pegReference: number;
  source: "live" | "backfill";
  startBlock: number | null;
  endBlock: number | null;
}
