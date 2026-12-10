import type { Metadata } from "next";
import Link from "next/link";
import { ShieldCheck, ArrowLeft, Lock, Database, Trash2, Download } from "lucide-react";
import { WellQCLogo } from "@/components/ui/wellqc-logo";

export const metadata: Metadata = {
  title: "Privacy Policy | WellQC+",
  description:
    "WellQC+ Privacy Policy aligned with the Nigeria Data Protection Act (NDPA 2023), GDPR, ISO/IEC 27001, and NUPRC PIA 2021 non-retention standards.",
};

export default function PrivacyPolicyPage() {
  return (
    <div className="min-h-screen bg-wellqc-dark text-wellqc-text font-sans">
      <header className="border-b border-wellqc-border bg-wellqc-panel/80 backdrop-blur-md sticky top-0 z-20">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 py-4 flex items-center justify-between">
          <Link href="/" aria-label="WellQC+ Home">
            <WellQCLogo iconSize={26} showTagline={false} />
          </Link>
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-xs font-mono text-slate-300 hover:text-cyan-400 transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Back to Home</span>
          </Link>
        </div>
      </header>

      <main id="main-content" className="max-w-4xl mx-auto px-4 sm:px-6 py-10 sm:py-14 space-y-8">
        <div className="space-y-3 border-b border-wellqc-border pb-6">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-xs font-mono font-semibold">
            <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
            <span>NDPA 2023 • GDPR • NUPRC PIA 2021 Aligned</span>
          </div>
          <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
            Privacy Policy &amp; Data Protection Notice
          </h1>
          <p className="text-xs font-mono text-slate-400">
            Effective Date: December 2026 &bull; Controller: WellQCPlus Subsurface Analytics Inc.
          </p>
        </div>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            <Lock className="w-4 h-4 text-cyan-400" aria-hidden="true" />
            <span>1. Regulatory Frameworks</span>
          </h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            WellQC+ processes account and petrophysical workspace data in alignment with the{" "}
            <strong className="text-white">Nigeria Data Protection Act (NDPA 2023)</strong>, the{" "}
            <strong className="text-white">EU General Data Protection Regulation (GDPR)</strong>,{" "}
            <strong className="text-white">ISO/IEC 27001 / 27701</strong> security and privacy
            controls, and the{" "}
            <strong className="text-white">
              Nigerian Upstream Petroleum Regulatory Commission (NUPRC) / Petroleum Industry Act
              (PIA) 2021
            </strong>{" "}
            confidentiality guidelines for Nigerian subsurface well log assets.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            <Database className="w-4 h-4 text-cyan-400" aria-hidden="true" />
            <span>2. Data We Collect &amp; Essential Cookies</span>
          </h2>
          <ul className="list-disc pl-5 space-y-2 text-sm text-slate-300 leading-relaxed">
            <li>
              <strong className="text-white">Account &amp; Workspace Information:</strong> Name,
              work email, department, company workspace membership, role, and NDA acceptance
              timestamp.
            </li>
            <li>
              <strong className="text-white">Transient Subsurface Well Logs:</strong> LAS 2.0/3.0
              files, extracted curve summaries, quality audit reports, and custom mnemonic aliases
              scoped strictly to your user account or Company Workspace.
            </li>
            <li>
              <strong className="text-white">Essential Cookies Only:</strong> We use a single{" "}
              <code className="text-cyan-300">HttpOnly</code>, cryptographically signed session
              cookie (<code className="text-cyan-300">wellqc_session</code>) strictly required for
              authentication. We do <strong>not</strong> deploy third-party advertising trackers or
              cross-site behavioral cookies.
            </li>
            <li>
              <strong className="text-white">Offline / PWA Confidentiality:</strong> Our Progressive
              Web App Service Worker intentionally bypasses all{" "}
              <code className="text-cyan-300">/api/*</code> routes so proprietary well logs are
              never cached offline on local devices.
            </li>
          </ul>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            <Trash2 className="w-4 h-4 text-emerald-400" aria-hidden="true" />
            <span>3. NUPRC Non-Retention &amp; Immediate Purge</span>
          </h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            Subsurface well logs uploaded to WellQC+ remain the sole property of the operator or
            designated national repository. WellQC+ operates as a transient processing environment: we
            never mine, sell, train public models on, or redistribute customer well logs. You can
            permanently purge any individual well or batch of wells at any time from{" "}
            <strong className="text-white">Well Library</strong> or{" "}
            <strong className="text-white">Data Upload</strong>, which immediately deletes both
            database records and encrypted Cloudflare R2 object blobs.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            <Download className="w-4 h-4 text-cyan-400" aria-hidden="true" />
            <span>4. Your Rights (NDPA 2023 &amp; GDPR)</span>
          </h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            You have the right to access, rectify, export (data portability), and erase your
            personal data. Authenticated users can download a machine-readable JSON archive of their
            account data or permanently delete their account directly from{" "}
            <Link href="/profile" className="text-cyan-400 hover:underline font-medium">
              Profile &amp; Settings
            </Link>
            .
          </p>
        </section>

        <section className="space-y-3 border-t border-wellqc-border pt-6">
          <h2 className="text-lg font-bold text-white">5. Security Incidents &amp; Contact</h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            For data protection requests, Data Processing Agreements (DPA), or security incident
            reports (ISO/IEC 27035), review{" "}
            <a
              href="/.well-known/security.txt"
              className="text-cyan-400 hover:underline font-mono text-xs"
            >
              /.well-known/security.txt
            </a>{" "}
            or contact our Data Protection Officer at{" "}
            <a
              href="mailto:security@wellqc.com"
              className="text-cyan-400 hover:underline font-medium"
            >
              security@wellqc.com
            </a>
            .
          </p>
        </section>
      </main>
    </div>
  );
}
