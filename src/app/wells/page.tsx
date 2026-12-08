"use client";

import { AppShell } from "@/components/layout/app-shell";
import { WellTable } from "@/components/wells/well-table";

export default function WellAssetsManagementPage() {
  return (
    <AppShell>
      <div className="pb-20">
        <WellTable mode="library" />
      </div>
    </AppShell>
  );
}
