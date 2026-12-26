"use client";

import { useQuery } from "@tanstack/react-query";
import type { StablecoinListResponse } from "@shared/lib/types";
import { API_BASE } from "@/lib/api";

async function fetchStablecoins(): Promise<StablecoinListResponse> {
  const res = await fetch(`${API_BASE}/api/stablecoins`);
  if (!res.ok) throw new Error("Failed to fetch stablecoins");
  return res.json();
}

export function useStablecoins() {
  return useQuery({
    queryKey: ["stablecoins"],
    queryFn: fetchStablecoins,
    staleTime: 5 * 60 * 1000,
  });
}
