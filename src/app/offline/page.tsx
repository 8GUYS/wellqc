"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { WifiOff, RefreshCw, ShieldCheck, CheckCircle2 } from "lucide-react";
import { WellQCLogo } from "@/components/ui/wellqc-logo";

type ConnectionState = "offline" | "checking" | "online";

export default function OfflinePage() {
  const router = useRouter();
  const [connState, setConnState] = useState<ConnectionState>("offline");
  const [statusMessage, setStatusMessage] = useState<string>(
    "Waiting for network connection..."
  );

  const checkAndReconnect = useCallback(async () => {
    if (typeof window === "undefined") return;
    setConnState("checking");
    setStatusMessage("Checking connection to WellQC+ servers...");

    try {
      const res = await fetch("/api/health", {
        method: "GET",
        cache: "no-store",
      });
      if (res.ok) {
        setConnState("online");
        setStatusMessage("Connection restored — returning to workstation...");
        window.setTimeout(() => {
          if (window.history.length > 1 && document.referrer) {
            router.back();
          } else {
            router.replace("/");
          }
        }, 500);
        return;
      }
    } catch {
      // Still offline
    }

    setConnState("offline");
    setStatusMessage("Still offline — please check Wi-Fi or mobile data.");
  }, [router]);

  useEffect(() => {
    const handleOnline = () => {
      void checkAndReconnect();
    };
    window.addEventListener("online", handleOnline);
    return () => {
      window.removeEventListener("online", handleOnline);
    };
  }, [checkAndReconnect]);

  return (
    <div className="min-h-screen bg-wellqc-dark text-wellqc-text flex flex-col items-center justify-center p-4 selection:bg-cyan-500/30 font-sans">
      <div className="w-full max-w-md bg-wellqc-panel border border-wellqc-border rounded-2xl p-6 sm:p-8 shadow-2xl text-center space-y-5">
        <div className="flex justify-center">
          <WellQCLogo className="h-10 w-auto" />
        </div>

        <div
          className={`w-14 h-14 rounded-2xl border flex items-center justify-center mx-auto transition-colors ${connState === "online"
            ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-400"
            : "bg-amber-500/10 border-amber-500/30 text-amber-500"
            }`}
        >
          {connState === "online" ? (
            <CheckCircle2 className="w-7 h-7" />
          ) : (
            <WifiOff className="w-7 h-7" />
          )}
        </div>

        <div className="space-y-2">
          <h1 className="text-xl font-bold tracking-tight text-white">
            {connState === "online" ? "Back Online" : "Workstation Offline"}
          </h1>
          <p className="text-xs sm:text-sm text-wellqc-muted leading-relaxed">
            You are currently disconnected from the internet. WellQC+ will
            automatically reconnect as soon as your network returns.
          </p>
        </div>

        <div className="p-3.5 rounded-xl bg-wellqc-card border border-wellqc-border text-left flex items-start space-x-3 text-xs">
          <ShieldCheck className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <span className="font-semibold text-slate-200">
              NUPRC Non-Retention Privacy
            </span>
            <p className="text-[11px] text-wellqc-muted leading-normal">
              For subsurface data confidentiality, proprietary LAS well logs and
              live QA telemetry are not cached offline on this device. Reconnect
              to upload, inspect, or export well assets.
            </p>
          </div>
        </div>

        <p className="text-[11px] font-mono text-wellqc-muted">
          {statusMessage}
        </p>

        <div className="pt-1 flex flex-col gap-2.5">
          <button
            type="button"
            disabled={connState === "checking" || connState === "online"}
            onClick={() => void checkAndReconnect()}
            className="w-full py-2.5 px-4 rounded-xl text-xs font-bold bg-cyan-500 hover:bg-cyan-400 disabled:opacity-60 text-black shadow-lg shadow-cyan-500/20 transition-all flex items-center justify-center space-x-2 cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${connState === "checking" ? "animate-spin" : ""
                }`}
            />
            <span>
              {connState === "checking"
                ? "Checking Connection..."
                : connState === "online"
                  ? "Reconnecting..."
                  : "Check Connection"}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
