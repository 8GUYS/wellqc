"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ActivityListItem } from "@/lib/api-types";
import { safeReadJson } from "@/lib/http-client";
import { Bell, Building2, LogOut, Menu, User } from "lucide-react";
import { TourGuideButton } from "@/components/dashboard/dashboard-tour";
import { WellQCIcon } from "@/components/ui/wellqc-logo";

interface HeaderProps {
  currentRole?: string;
  onRoleChange?: (newRole: string) => void;
  currentUser: {
    name: string;
    email: string;
    department: string;
    organizationId?: string | null;
    organizationName?: string | null;
    orgRole?: string;
    role?: string;
    tier?: string;
    avatarUrl?: string;
    freeChecksUsed?: number;
  };
  onLogout: () => void;
  onToggleMobileNav?: () => void;
}

export function Header({
  currentUser,
  onLogout,
  onToggleMobileNav,
}: HeaderProps) {
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [activities, setActivities] = useState<ActivityListItem[]>([]);

  useEffect(() => {
    let cancelled = false;

    async function loadActivities() {
      if ((currentUser.role || "").toUpperCase() !== "ADMIN") return;
      try {
        const response = await fetch("/api/activity", { cache: "no-store" });
        const res = await safeReadJson<{ activities: ActivityListItem[] }>(response);

        if (!cancelled && res.ok && res.data) {
          setActivities((res.data.activities || []).slice(0, 5));
        }
      } catch {
        if (!cancelled) {
          setActivities([]);
        }
      }
    }

    loadActivities();

    return () => {
      cancelled = true;
    };
  }, [currentUser.role]);

  const avatarSrc = currentUser.avatarUrl || "";

  return (
    <header className="h-14 md:h-12 bg-wellqc-panel border-b border-wellqc-border px-3 md:px-4 flex items-center justify-between sticky top-0 z-20 select-none">
      {/* Left section: Mobile menu toggle + compact mobile brand */}
      <div className="flex items-center space-x-2.5 min-w-0">
        <button
          onClick={onToggleMobileNav}
          className="md:hidden min-w-[38px] min-h-[38px] flex items-center justify-center rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 border border-slate-700/80 focus:outline-none active:scale-95 transition-all"
          aria-label="Toggle Navigation Menu"
        >
          <Menu className="w-4 h-4" />
        </button>
        <Link
          href="/upload"
          className="md:hidden flex items-center space-x-2 min-w-0"
          aria-label="WellQC+ Home"
        >
          <div className="w-7 h-7 rounded-lg border border-slate-700/80 bg-slate-900 flex items-center justify-center shrink-0">
            <WellQCIcon size={17} />
          </div>
          <span className="text-sm font-black tracking-tight text-white font-mono truncate">
            Well<span className="text-cyan-400">QC</span>
            <span className="text-emerald-400">+</span>
          </span>
        </Link>
      </div>

      {/* Right section: Workspace + System telemetry + Notifications + User context */}
      <div className="flex items-center space-x-2 md:space-x-3">
        {/* Active Company Workspace Pill */}
        {currentUser.organizationName && (
          <Link
            href="/profile"
            className="hidden sm:inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-lg bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 font-mono text-[10px] font-bold transition-colors max-w-[180px]"
            title={`Company Workspace: ${currentUser.organizationName}`}
          >
            <Building2 className="w-3 h-3 shrink-0" />
            <span className="truncate">{currentUser.organizationName}</span>
          </Link>
        )}

        {/* Tier Badge (Paid / Licensed Users Only) */}
        {(currentUser.tier || "FREE").toUpperCase() !== "FREE" && (
          <span className="flex items-center space-x-1 px-2 py-0.5 rounded-lg bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-mono text-[9px] font-bold">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
            <span>{(currentUser.tier || "PRO").toUpperCase()}</span>
          </span>
        )}

        {/* Interactive Tour Guide Button */}
        <TourGuideButton
          onClick={() => {
            window.dispatchEvent(new Event("wellqc_launch_tour"));
          }}
        />

        {/* Audit / Activity Popover - Admin Only */}
        {(currentUser.role || "").toUpperCase() === "ADMIN" && (
          <div className="relative">
            <button
              onClick={() => setNotificationsOpen(!notificationsOpen)}
              className="p-1.5 text-slate-400 hover:text-slate-200 hover:bg-slate-800 rounded-lg transition-colors relative"
              aria-label="Activity Feed"
            >
              <Bell className="w-3.5 h-3.5" />
              {activities.length > 0 && (
                <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-cyan-400" />
              )}
            </button>

            {notificationsOpen && (
              <div className="absolute right-0 mt-1.5 w-[calc(100vw-2rem)] sm:w-80 max-w-sm bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl p-3 z-50 text-slate-200 font-mono">
                <div className="flex items-center justify-between pb-2 border-b border-slate-800 text-xs font-semibold">
                  <span>Recent Audit Trail</span>
                  <span className="text-[10px] text-cyan-400">{activities.length} Events</span>
                </div>
                <div className="py-2 space-y-2 text-xs max-h-64 overflow-y-auto">
                  {activities.length === 0 ? (
                    <div className="p-2 text-center text-slate-500 text-[11px]">
                      No activities recorded.
                    </div>
                  ) : (
                    activities.map((activity) => (
                      <div
                        key={activity.id}
                        className="p-2 rounded-xl bg-slate-950/60 border border-slate-800 space-y-0.5"
                      >
                        <div className="font-semibold text-slate-300 text-[11px]">
                          {activity.action.replace(/_/g, " ")}
                        </div>
                        <div className="text-slate-500 text-[10px] truncate">{activity.details}</div>
                        <div className="text-[9px] text-slate-600">{activity.timestamp}</div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* User Profile Context */}
        <div className="flex items-center space-x-2 pl-2 border-l border-wellqc-border">
          <Link
            href="/profile"
            className="flex items-center space-x-2.5 group hover:opacity-95 transition-opacity"
            title="User Profile & Settings"
            aria-label={`User profile and settings for ${currentUser.name}`}
          >
            <div className="relative">
              {avatarSrc ? (
                <img
                  src={avatarSrc}
                  alt={currentUser.name}
                  className="w-7 h-7 rounded-full object-cover ring-2 ring-cyan-500/30 group-hover:ring-cyan-400 transition-all shadow-sm"
                  onError={(e) => {
                    (e.target as HTMLElement).style.display = "none";
                  }}
                />
              ) : (
                <div className="w-7 h-7 rounded-full bg-slate-800 border border-slate-700/80 flex items-center justify-center ring-1 ring-slate-700 group-hover:ring-cyan-400 group-hover:border-cyan-500/40 transition-all shadow-sm">
                  <User className="w-3.5 h-3.5 text-slate-300 group-hover:text-cyan-300" aria-hidden="true" />
                </div>
              )}
              <span className="absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-500 ring-1 ring-slate-900" aria-hidden="true" />
            </div>
            <div className="hidden sm:block text-left font-mono">
              <div className="text-xs font-semibold text-slate-200 group-hover:text-cyan-300 leading-none">
                {currentUser.name}
              </div>
              <div className="text-[9px] text-slate-400 leading-none mt-1">
                {currentUser.department}
              </div>
            </div>
          </Link>

          <button
            type="button"
            onClick={onLogout}
            title="Sign out of workstation"
            aria-label="Sign out of workstation"
            className="p-2 text-slate-400 hover:text-red-400 hover:bg-slate-800/80 rounded-lg transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    </header>
  );
}
