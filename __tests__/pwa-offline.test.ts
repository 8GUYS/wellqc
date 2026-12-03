import fs from "fs";
import path from "path";
import manifest from "@/app/manifest";

const ROOT = path.resolve(__dirname, "..");

describe("PWA Manifest, Service Worker & Offline Mode", () => {
  it("exports a valid standalone PWA manifest with root start_url and existing PNG icons", () => {
    const m = manifest();
    expect(m.id).toBe("/");
    expect(m.start_url).toBe("/");
    expect(m.scope).toBe("/");
    expect(m.display).toBe("standalone");
    expect(m.name).toContain("WellQC");

    const icons = m.icons ?? [];
    const has192 = icons.some((i) => i.sizes === "192x192" && i.type === "image/png");
    const has512 = icons.some((i) => i.sizes === "512x512" && i.type === "image/png");
    expect(has192).toBe(true);
    expect(has512).toBe(true);

    // Every icon referenced by the manifest must physically exist in public/
    for (const icon of icons) {
      const iconPath = path.join(ROOT, "public", icon.src.replace(/^\//, ""));
      expect(fs.existsSync(iconPath)).toBe(true);
    }
  });

  it("maintains a single manifest source of truth (no stale public/manifest.json)", () => {
    const staleManifest = path.join(ROOT, "public", "manifest.json");
    expect(fs.existsSync(staleManifest)).toBe(false);
  });

  it("registers the service worker safely even after window.load and supports iOS Safari", () => {
    const pwaClientPath = path.join(ROOT, "src/components/pwa/pwa-client.tsx");
    const content = fs.readFileSync(pwaClientPath, "utf-8");

    expect(content).toContain('document.readyState === "complete"');
    expect(content).toContain('navigator.serviceWorker');
    expect(content).toContain('detectIosSafari');
    expect(content).toContain('Add to Home Screen');
    expect(content).toContain('left-4 right-4 sm:left-auto');
    expect(content).toContain('/api/health');
  });

  it("configures public/sw.js with safe precaching, NUPRC API bypass, and self-contained offline fallback", () => {
    const swPath = path.join(ROOT, "public/sw.js");
    const content = fs.readFileSync(swPath, "utf-8");

    expect(content).toContain("Promise.allSettled");
    expect(content).toContain('url.pathname.startsWith("/api/")');
    expect(content).toContain("INLINE_OFFLINE_HTML");
    expect(content).toContain('window.addEventListener("online"');
    expect(content).not.toContain(".catch(() => cached)");
  });

  it("serves /sw.js with no-cache headers in next.config.ts", () => {
    const nextConfigPath = path.join(ROOT, "next.config.ts");
    const content = fs.readFileSync(nextConfigPath, "utf-8");

    expect(content).toContain("source: '/sw.js'");
    expect(content).toContain("no-cache, no-store, must-revalidate");
    expect(content).toContain("Service-Worker-Allowed");
  });

  it("renders honest NUPRC non-retention copy and auto-reconnect on /offline", () => {
    const offlinePagePath = path.join(ROOT, "src/app/offline/page.tsx");
    const content = fs.readFileSync(offlinePagePath, "utf-8");

    expect(content).toContain("NUPRC Non-Retention Privacy");
    expect(content).toContain('window.addEventListener("online"');
    expect(content).toContain('fetch("/api/health"');
    expect(content).not.toContain("automatically sync once your connection is restored");
  });
});
