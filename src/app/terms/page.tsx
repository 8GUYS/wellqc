import type { Metadata } from "next";
import Link from "next/link";
import { FileCheck2, ArrowLeft, ShieldCheck } from "lucide-react";
import { WellQCLogo } from "@/components/ui/wellqc-logo";

export const metadata: Metadata = {
  title: "Terms of Service | WellQC+",
  description:
    "WellQC+ Enterprise Terms of Service covering subsurface data ownership, NUPRC PIA 2021 non-retention, licensing, and acceptable use.",
};

export default function TermsOfServicePage() {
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
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-cyan-500/10 border border-cyan-500/30 text-cyan-300 text-xs font-mono font-semibold">
            <FileCheck2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Enterprise Software &amp; Subsurface Data Terms</span>
          </div>
          <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
            Terms of Service
          </h1>
          <p className="text-xs font-mono text-slate-400">
            Effective Date: December 2026 &bull; WellQCPlus Subsurface Analytics Inc.
          </p>
        </div>

        <section className="space-y-2.5">
          <h2 className="text-lg font-bold text-white">1. Acceptance &amp; Confidentiality (NDA)</h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            By accessing or using WellQC+, you agree to these Terms of Service, our{" "}
            <Link href="/privacy" className="text-cyan-400 hover:underline">
              Privacy Policy
            </Link>
            , and the platform Non-Disclosure Agreement (NDA) executed prior to entering any
            authenticated workspace.
          </p>
        </section>

        <section className="space-y-2.5">
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400" aria-hidden="true" />
            <span>2. Subsurface Data Ownership &amp; NUPRC Sovereignty</span>
          </h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            You retain 100% ownership and control of all LAS 2.0/3.0 well logs, curve matrices, and
            petrophysical reports uploaded to WellQC+. In accordance with the Nigerian Petroleum
            Industry Act (PIA) 2021 and NUPRC NDR confidentiality mandates, WellQC+ acts solely as a
            transient processing tool and guarantees owner-initiated permanent deletion across both
            active databases and Cloudflare R2 object storage.
          </p>
        </section>

        <section className="space-y-2.5">
          <h2 className="text-lg font-bold text-white">3. Licensing &amp; Billing</h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            Paid tiers (Pro, Team, and Enterprise) are billed through Paystack. Invited company
            users must hold an active paid workspace license before uploading LAS datasets.
            Subscriptions may be upgraded or managed from{" "}
            <Link href="/pricing" className="text-cyan-400 hover:underline">
              Pricing
            </Link>{" "}
            or your{" "}
            <Link href="/profile" className="text-cyan-400 hover:underline">
              Profile
            </Link>
            .
          </p>
        </section>

        <section className="space-y-2.5">
          <h2 className="text-lg font-bold text-white">4. Engineering Advisory Disclaimer</h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            WellQC+ automated anomaly detection, despiking, null imputation, and Form WQC-08-A
            certificates are engineering decision-support tools. Qualified petrophysicists and
            subsurface engineers remain responsible for final technical sign-off prior to drilling,
            completion, or regulatory submission.
          </p>
        </section>

        <section className="space-y-2.5">
          <h2 className="text-lg font-bold text-white">5. Acceptable Use &amp; Security</h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            You agree not to attempt unauthorized access to other tenants&apos; workspaces, bypass
            rate limits, upload malicious payloads, or reverse-engineer platform infrastructure.
            Security researchers should report vulnerabilities responsibly via{" "}
            <a
              href="/.well-known/security.txt"
              className="text-cyan-400 hover:underline font-mono text-xs"
            >
              /.well-known/security.txt
            </a>
            .
          </p>
        </section>
      </main>
    </div>
  );
}
