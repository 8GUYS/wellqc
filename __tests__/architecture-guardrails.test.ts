import fs from "fs";
import path from "path";

const SRC_ROOT = path.resolve(__dirname, "..", "src");

function walkFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      results.push(full);
    }
  }
  return results;
}

// Single source of truth is `app-shell.tsx`.
// Existing legacy callers are frozen here so NO NEW page/component can ever
// introduce another duplicate `fetch("/api/auth/me")` call.
const ALLOWED_AUTH_ME_CALLERS = new Set([
  "src/components/layout/app-shell.tsx",
  // Frozen legacy files — shrink this set over time, never add to it:
  "src/app/activity/page.tsx",
  "src/app/admin/page.tsx",
  "src/app/qa-engine/page.tsx",
  "src/app/wells/[id]/page.tsx",
  "src/components/upload/upload-dropzone.tsx",
  "src/components/well-log/log-data-table.tsx",
]);

describe("Frontend Architecture Guardrails", () => {
  it("prevents new duplicate fetch('/api/auth/me') calls outside AppShell", () => {
    const files = walkFiles(SRC_ROOT);
    const violations: string[] = [];

    for (const file of files) {
      const rel = path
        .relative(path.resolve(__dirname, ".."), file)
        .replace(/\\/g, "/");
      const content = fs.readFileSync(file, "utf-8");
      if (/fetch\(\s*["'`]\/api\/auth\/me["'`]/.test(content)) {
        if (!ALLOWED_AUTH_ME_CALLERS.has(rel)) {
          violations.push(rel);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it("ensures printable NUPRC certificate HTML escapes interpolated values", () => {
    const certPath = path.resolve(
      __dirname,
      "..",
      "src/components/reports/audit-certificate-modal.tsx"
    );
    const content = fs.readFileSync(certPath, "utf-8");
    expect(content).toContain("function escapeHtml(");
    expect(content).toContain("escapeHtml(data.wellName)");
  });
});
