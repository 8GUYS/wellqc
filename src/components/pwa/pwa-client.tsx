"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { Download, Share, WifiOff, X } from "lucide-react";

const emptySubscribe = () => () => {};
const getServerFalse = () => false;
const getClientTrue = () => true;

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

function detectIosSafari(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return false;
  }
  const ua = navigator.userAgent || "";
  const isIosDevice =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  // Exclude Chrome/Firefox/Edge on iOS since only Safari supports Add to Home Screen
  const isSafari = /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
  return isIosDevice && isSafari;
}

export function PWAClient() {
  const isClient = useSyncExternalStore(emptySubscribe, getClientTrue, getServerFalse);
  const isIosSafari = useSyncExternalStore(emptySubscribe, detectIosSafari, getServerFalse);
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstallable, setIsInstallable] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  const [offlineDismissed, setOfflineDismissed] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(() => {
    if (typeof window !== "undefined") {
      try {
        return sessionStorage.getItem("wellqc_pwa_dismissed") === "true";
      } catch {}
    }
    return false;
  });
  const [isStandalone, setIsStandalone] = useState(() => {
    if (typeof window !== "undefined") {
      try {
        return Boolean(
          window.matchMedia("(display-mode: standalone)").matches ||
          (window.navigator as unknown as { standalone?: boolean })?.standalone === true
        );
      } catch {}
    }
    return false;
  });

  useEffect(() => {
    // 1. Service Worker registration (handle both pre-load and already-loaded states)
    let onWindowLoad: (() => void) | null = null;
    if (typeof window !== "undefined" && "serviceWorker" in navigator) {
      const isLocalhost =
        window.location.hostname === "localhost" ||
        window.location.hostname === "127.0.0.1" ||
        window.location.hostname.endsWith(".local");

      if (isLocalhost) {
        navigator.serviceWorker.getRegistrations().then((registrations) => {
          for (const reg of registrations) {
            reg.unregister();
          }
        });
        if ("caches" in window) {
          caches.keys().then((keys) => {
            for (const key of keys) {
              caches.delete(key);
            }
          });
        }
      } else {
        const registerSW = () => {
          navigator.serviceWorker
            .register("/sw.js", { scope: "/" })
            .then((reg) => {
              reg.addEventListener("updatefound", () => {
                const newWorker = reg.installing;
                if (newWorker) {
                  newWorker.addEventListener("statechange", () => {
                    if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
                      console.log("[WellQC PWA] New update ready.");
                    }
                  });
                }
              });
            })
            .catch((err) => {
              console.warn("[WellQC PWA] SW registration failed:", err);
            });
        };

        if (document.readyState === "complete") {
          registerSW();
        } else {
          onWindowLoad = registerSW;
          window.addEventListener("load", registerSW, { once: true });
        }
      }
    }

    // 2. Listen for Install Prompt (Chrome, Edge, Android) & completion
    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
      setIsInstallable(true);
    };
    const handleAppInstalled = () => {
      setIsInstallable(false);
      setIsStandalone(true);
      setDeferredPrompt(null);
    };
    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.addEventListener("appinstalled", handleAppInstalled);

    // 3. Online / Offline status monitoring with false-positive guard for WebKit/iOS Safari
    const verifyConnectivity = async () => {
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        try {
          // Hit uncached /api/health to guard against iOS WebKit false-positives
          const res = await fetch("/api/health", { method: "GET", cache: "no-store" });
          if (res.ok) {
            setIsOffline(false);
            return;
          }
        } catch {
          setIsOffline(true);
          return;
        }
        setIsOffline(true);
        return;
      }
      setIsOffline(false);
    };

    const handleOnline = () => {
      setIsOffline(false);
      setOfflineDismissed(false);
    };

    const handleOffline = () => {
      verifyConnectivity();
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    if (typeof navigator !== "undefined" && !navigator.onLine) {
      verifyConnectivity();
    }

    return () => {
      if (onWindowLoad) {
        window.removeEventListener("load", onWindowLoad);
      }
      window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
      window.removeEventListener("appinstalled", handleAppInstalled);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  const handleInstallClick = async () => {
    if (!deferredPrompt) return;
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === "accepted") {
        setIsInstallable(false);
      }
      setDeferredPrompt(null);
    } catch (err) {
      console.warn("[WellQC PWA] Install error:", err);
    }
  };

  const handleDismiss = () => {
    setBannerDismissed(true);
    try {
      sessionStorage.setItem("wellqc_pwa_dismissed", "true");
    } catch {}
  };

  const showInstallBanner =
    isClient && !isStandalone && !bannerDismissed && (isInstallable || isIosSafari);

  return (
    <>
      {/* Offline Toast Banner */}
      {isOffline && !offlineDismissed && (
        <div className="fixed top-0 left-0 right-0 z-50 bg-amber-500 text-black px-4 py-2 text-xs font-semibold flex items-center justify-between shadow-lg animate-in slide-in-from-top duration-200">
          <div className="flex items-center space-x-2 mx-auto">
            <WifiOff className="w-4 h-4 shrink-0" />
            <span>Offline Mode &bull; Connection lost — reconnect to sync well logs</span>
          </div>
          <button
            type="button"
            onClick={() => setOfflineDismissed(true)}
            className="p-1 text-black/80 hover:text-black rounded hover:bg-black/10 transition-colors shrink-0 ml-2"
            aria-label="Dismiss offline banner"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Responsive Floating Install Prompt (Android/Desktop + iOS Safari) */}
      {showInstallBanner && (
        <div className="fixed bottom-4 left-4 right-4 sm:left-auto sm:right-4 z-40 sm:max-w-sm bg-wellqc-panel/95 backdrop-blur-xl border border-cyan-500/30 rounded-2xl p-4 shadow-2xl text-wellqc-text font-sans animate-in slide-in-from-bottom-5 duration-300">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start space-x-3">
              <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-cyan-500 to-blue-600 flex items-center justify-center text-white shrink-0 shadow-md">
                {isInstallable ? <Download className="w-5 h-5" /> : <Share className="w-5 h-5" />}
              </div>
              <div className="space-y-1">
                <div className="flex items-center space-x-1.5">
                  <span className="text-xs font-bold text-white">Install WellQC+ App</span>
                  <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-cyan-500/20 text-cyan-300 border border-cyan-500/30">
                    PWA
                  </span>
                </div>
                {isInstallable ? (
                  <p className="text-[11px] text-wellqc-muted leading-tight">
                    Launch WellQC+ as a fast mobile &amp; desktop workstation with offline support.
                  </p>
                ) : (
                  <p className="text-[11px] text-wellqc-muted leading-tight">
                    Tap the <strong className="text-white">Share</strong> icon in Safari, then choose{" "}
                    <strong className="text-white">Add to Home Screen</strong>.
                  </p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={handleDismiss}
              className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-white/10 transition-colors"
              aria-label="Dismiss banner"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="mt-3.5 flex items-center justify-end space-x-2">
            <button
              type="button"
              onClick={handleDismiss}
              className="px-3 py-1.5 rounded-xl text-xs font-medium text-wellqc-muted hover:text-white transition-colors"
            >
              {isInstallable ? "Maybe Later" : "Got It"}
            </button>
            {isInstallable && (
              <button
                type="button"
                onClick={handleInstallClick}
                className="px-4 py-1.5 rounded-xl text-xs font-bold bg-cyan-500 hover:bg-cyan-400 text-black shadow-lg shadow-cyan-500/25 transition-all flex items-center space-x-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Install Workstation</span>
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
