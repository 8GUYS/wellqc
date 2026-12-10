"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  UploadCloud,
  Database,
  ShieldCheck,
  FileText,
  Menu,
} from "lucide-react";
import { Sidebar } from "@/components/ui/sidebar";
import { Header } from "@/components/ui/header";
import { WorkspaceInviteBanner } from "@/components/workspace/workspace-invite-banner";
import { AppUser, UserContext } from "@/components/layout/user-context";
import { clearUserLocalData, fetchMe, resetMeCache } from "@/lib/user-local-data";

const DashboardTour = dynamic(
  () => import("@/components/dashboard/dashboard-tour").then((mod) => mod.DashboardTour),
  { ssr: false }
);

export function AppShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [currentRole, setCurrentRole] = useState("USER");
  const [currentUser, setCurrentUser] = useState<AppUser | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [isTourOpen, setIsTourOpen] = useState(false);

  useEffect(() => {
    let active = true;

    async function loadUser(forceRefresh = false) {
      try {
        if (forceRefresh) resetMeCache();
        const meData = await fetchMe<{ user?: AppUser & { ndaAcceptedAt?: string | null; freeChecksUsed?: number } }>();
        if (!meData?.user) {
          if (active) router.replace("/login");
          return;
        }
        const user = meData.user;
        if (!active) return;

        // Option A: NDA Gatekeeper Enforcement
        // If user has not accepted NDA and is not currently on /nda, redirect to /nda
        if (!user.ndaAcceptedAt && pathname !== "/nda") {
          router.replace("/nda");
          return;
        }

        // Enterprise License Enforcement: redirect unlicensed non-admin accounts to /pricing
        const normalizedTier = (user.tier || "").toUpperCase();
        const normalizedRole = (user.role || "").toUpperCase();
        const isLicensedAccount =
          normalizedRole === "ADMIN" ||
          ["PRO", "TEAM", "ENTERPRISE"].includes(normalizedTier);
        if (
          !isLicensedAccount &&
          pathname !== "/pricing" &&
          pathname !== "/profile" &&
          pathname !== "/upload" &&
          pathname !== "/nda"
        ) {
          router.replace("/pricing?license=required");
          return;
        }

        // Multi-tenant isolation: if a different account is active, clear all per-user browser storage
        try {
          const activeUserId = user.id || "";
          const lastUserId = localStorage.getItem("wellqc_active_user_id");
          if (lastUserId && activeUserId && lastUserId !== activeUserId) {
            clearUserLocalData({ keepActiveUserId: true });
          }
          if (activeUserId) {
            localStorage.setItem("wellqc_active_user_id", activeUserId);
          }
        } catch { }

        const resolvedAvatar = user.avatarUrl || "";

        setCurrentRole(user.role || "USER");
        setCurrentUser({
          id: user.id,
          name: user.name,
          email: user.email,
          department: user.department || "Subsurface Analytics",
          organizationId: user.organizationId || null,
          organizationName: user.organizationName || null,
          orgRole: user.orgRole || "MEMBER",
          role: (user.role || "USER").toUpperCase(),
          tier: (user.tier || "FREE").toUpperCase(),
          avatarUrl: resolvedAvatar,
          freeChecksUsed: user.freeChecksUsed ?? 0,
          ndaAcceptedAt: user.ndaAcceptedAt || null,
        });
      } catch {
        if (active) router.replace("/login");
      }
    }

    loadUser();

    function handleUserUpdated() {
      void loadUser(true);
    }

    window.addEventListener("wellqc_user_updated", handleUserUpdated);
    return () => {
      active = false;
      window.removeEventListener("wellqc_user_updated", handleUserUpdated);
    };
  }, [router, pathname]);

  useEffect(() => {
    let ignore = false;

    if (typeof window !== "undefined") {
      const searchParams = new URLSearchParams(window.location.search);
      if (searchParams.get("tour") === "true") {
        Promise.resolve().then(() => {
          if (!ignore) setIsTourOpen(true);
        });
      }
    }

    const handleLaunchTour = () => {
      setIsTourOpen(true);
    };

    window.addEventListener("wellqc_launch_tour", handleLaunchTour);
    return () => {
      ignore = true;
      window.removeEventListener("wellqc_launch_tour", handleLaunchTour);
    };
  }, []);

  const handleLogout = async () => {
    clearUserLocalData();
    resetMeCache();
    await fetch("/api/auth/logout", { method: "POST" });
    router.replace("/");
    router.refresh();
  };


  if (!currentUser) return <div className="min-h-screen bg-wellqc-dark" />;

  return (
    <UserContext.Provider value={currentUser}>
    <div className="flex min-h-screen bg-wellqc-dark text-wellqc-text">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:px-4 focus:py-2 focus:rounded-xl focus:bg-cyan-500 focus:text-slate-950 focus:font-mono focus:text-xs focus:font-bold focus:shadow-2xl"
      >
        Skip to main content
      </a>
      <Sidebar
        currentRole={currentRole}
        mobileOpen={mobileNavOpen}
        onCloseMobileNav={() => setMobileNavOpen(false)}
      />
      <div className="flex-1 flex flex-col min-w-0">
        <Header
          currentRole={currentRole}
          onRoleChange={setCurrentRole}
          currentUser={currentUser}
          onLogout={handleLogout}
          onToggleMobileNav={() => setMobileNavOpen((prev) => !prev)}
        />
        <WorkspaceInviteBanner />
        <main id="main-content" className="flex-1 p-3 sm:p-4 md:p-5 pb-20 md:pb-5 bg-wellqc-dark">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Quick-Navigation Bar (One-Handed Workstation Access) */}
      <nav
        aria-label="Mobile quick navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-30 bg-wellqc-panel/95 backdrop-blur-xl border-t border-wellqc-border px-1.5 pt-1.5 pb-safe shadow-[0_-8px_24px_rgba(0,0,0,0.3)]"
      >
        <div className="grid grid-cols-5 gap-1">
          {[
            { label: "Upload", href: "/upload", icon: UploadCloud },
            { label: "Wells", href: "/wells", icon: Database },
            { label: "QA 3D", href: "/qa-engine", icon: ShieldCheck },
            { label: "Reports", href: "/reports", icon: FileText },
          ].map((item) => {
            const Icon = item.icon;
            const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl font-mono text-[10px] font-bold transition-all active:scale-95 ${
                  active
                    ? "bg-cyan-500/15 text-cyan-400 border border-cyan-500/30"
                    : "text-slate-400 hover:text-slate-200 border border-transparent"
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </Link>
            );
          })}
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            className="flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl font-mono text-[10px] font-bold text-slate-400 hover:text-slate-200 border border-transparent transition-all active:scale-95"
            aria-label="Open full navigation menu"
          >
            <Menu className="w-4 h-4 shrink-0" />
            <span>More</span>
          </button>
        </div>
      </nav>

      {isTourOpen && <DashboardTour isOpen={isTourOpen} onClose={() => setIsTourOpen(false)} />}
    </div>
    </UserContext.Provider>
  );
}
