"use client";

import type { ReactNode } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ClearV1Overview } from "@/hooks/use-clear-v1";
import { OracleFeeds } from "./oracle-feeds";
import { PoolsTable } from "./pools-table";

/** The control center's homepage tabs. The investor site shows the overview alone, with no tab bar. */
export function ControlTabs({ overview, overviewContent }: {
  overview: ClearV1Overview | undefined; overviewContent: ReactNode;
}) {
  return (
    <Tabs defaultValue="overview">
      <TabsList variant="line" className="max-w-full overflow-x-auto overflow-y-hidden justify-start">
        <TabsTrigger value="overview" className="text-sm">Overview</TabsTrigger>
        <TabsTrigger value="pools" className="text-sm">Pools</TabsTrigger>
      </TabsList>

      <TabsContent value="overview" className="space-y-8 pt-4">
        {overviewContent}
      </TabsContent>

      <TabsContent value="pools" className="space-y-8 pt-4">
        {overview && <PoolsTable overview={overview} />}
        {overview?.state && <OracleFeeds state={overview.state} />}
      </TabsContent>
    </Tabs>
  );
}
