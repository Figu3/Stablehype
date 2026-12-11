import type { Metadata } from "next";
import Link from "next/link";
import { GasPanel } from "@/components/clear-protocol/v1/gas-panel";

export const metadata: Metadata = {
  title: "Clear Gas",
  description: "Gas spent by Clear Protocol's own wallets, day by day, and each wallet's runway.",
  alternates: { canonical: "/gas/" },
};

export default function GasPage() {
  return (
    <>
      <div className="space-y-4">
        <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <Link href="/" className="hover:text-foreground transition-colors">
            Dashboard
          </Link>
          <span>/</span>
          <span className="text-foreground">Gas</span>
        </nav>
        <div className="space-y-1">
          <h1 className="text-3xl font-bold tracking-tight">Gas</h1>
          <p className="text-sm text-muted-foreground">
            What the oracle keeper, the rebalancer agent and the admin wallets spend on gas, and how long their balances last.
          </p>
        </div>
      </div>
      <div className="mt-6">
        <GasPanel />
      </div>
    </>
  );
}
