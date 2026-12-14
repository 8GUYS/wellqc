"use client";

import { useEffect, useState } from "react";
import {
  Building2,
  Users,
  Database,
  Layers,
  UserPlus,
  Copy,
  Check,
  ShieldCheck,
  AlertCircle,
  CheckCircle2,
  RefreshCw,
  Pencil,
  Trash2,
  UserMinus,
  Shield,
  X,
} from "lucide-react";
import { WorkspaceShareChooser } from "./workspace-share-chooser";

interface OrgMember {
  id: string;
  name: string;
  email: string;
  department: string;
  orgRole: string;
  tier: string;
  avatarUrl: string;
  joinedAt: string;
}

interface OrgPendingInvite {
  id: string;
  email: string;
  contactName: string;
  planTier: string;
  expiresAt: string;
  inviteUrl: string;
}

interface OrgWorkspacePayload {
  organization: {
    id: string;
    name: string;
    slug: string;
    planTier: string;
    maxSeats: number;
    createdAt: string;
  } | null;
  orgRole: string;
  canInvite: boolean;
  members: OrgMember[];
  pendingInvites: OrgPendingInvite[];
  stats: {
    wellCount: number;
    aliasCount: number;
    seatsUsed: number;
    maxSeats: number;
  };
}

export function CompanyWorkspaceCard() {
  const [data, setData] = useState<OrgWorkspacePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [orgNameInput, setOrgNameInput] = useState("");
  const [shareWellIds, setShareWellIds] = useState<string[]>([]);
  const [shareAliasIds, setShareAliasIds] = useState<string[]>([]);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [latestInviteUrl, setLatestInviteUrl] = useState<string | null>(null);

  // Rename & Delete CRUD state
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameInput, setRenameInput] = useState("");
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);

  const loadWorkspace = async () => {
    try {
      const res = await fetch("/api/organization/me", { cache: "no-store" });
      if (res.ok) {
        const json = await res.json();
        setData(json);
        if (json.organization?.name) {
          setRenameInput(json.organization.name);
        }
      }
    } catch {
      // ignore transient network errors
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/organization/me", { cache: "no-store" });
        if (active && res.ok) {
          const json = await res.json();
          setData(json);
          if (json.organization?.name) {
            setRenameInput(json.organization.name);
          }
        }
      } catch {
        // ignore transient network errors
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const handleCopy = async (urlPath: string, id: string) => {
    const full =
      typeof window !== "undefined" && urlPath.startsWith("/")
        ? `${window.location.origin}${urlPath}`
        : urlPath;
    try {
      await navigator.clipboard.writeText(full);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // clipboard unavailable
    }
  };

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!orgNameInput.trim()) return;
    setSubmitting(true);
    setStatusMsg(null);
    try {
      const res = await fetch("/api/organization/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: orgNameInput.trim(),
          wellIds: shareWellIds,
          aliasIds: shareAliasIds,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.detail || "Failed to create company workspace.");
      setStatusMsg({ type: "success", text: json.message || "Company Workspace created!" });
      setOrgNameInput("");
      window.dispatchEvent(new Event("wellqc_user_updated"));
      await loadWorkspace();
    } catch (err) {
      setStatusMsg({
        type: "error",
        text: err instanceof Error ? err.message : "Could not create workspace.",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleRenameWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameInput.trim()) return;
    setSubmitting(true);
    setStatusMsg(null);
    try {
      const res = await fetch("/api/organization", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: renameInput.trim() }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.detail || "Failed to rename workspace.");
      setStatusMsg({ type: "success", text: json.message || "Workspace renamed." });
      setIsRenaming(false);
      window.dispatchEvent(new Event("wellqc_user_updated"));
      await loadWorkspace();
    } catch (err) {
      setStatusMsg({
        type: "error",
        text: err instanceof Error ? err.message : "Could not rename workspace.",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteWorkspace = async () => {
    setSubmitting(true);
    setStatusMsg(null);
    try {
      // Pillar 3 (HITL): Step 1 — preview disband impact & acquire single-use signed approval token
      const previewRes = await fetch("/api/organization/disband/preview", { method: "POST" });
      const previewJson = await previewRes.json();
      if (!previewRes.ok || !previewJson.approvalToken) {
        throw new Error(previewJson.detail || "Failed to obtain approval token to disband workspace.");
      }

      // Pillar 3 (HITL): Step 2 — execute with signed approval token
      const res = await fetch("/api/organization", {
        method: "DELETE",
        headers: {
          "X-Approval-Token": previewJson.approvalToken,
          "X-Require-Approval": "1",
        },
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.detail || "Failed to disband workspace.");
      setStatusMsg({ type: "success", text: json.message || "Workspace disbanded." });
      setConfirmDeleteOpen(false);
      window.dispatchEvent(new Event("wellqc_user_updated"));
      await loadWorkspace();
    } catch (err) {
      setStatusMsg({
        type: "error",
        text: err instanceof Error ? err.message : "Could not disband workspace.",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleMemberRole = async (member: OrgMember) => {
    const nextRole = member.orgRole === "ORG_ADMIN" ? "MEMBER" : "ORG_ADMIN";
    setBusyActionId(`role-${member.id}`);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/organization/members/${encodeURIComponent(member.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orgRole: nextRole }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.detail || "Failed to update member role.");
      setStatusMsg({ type: "success", text: json.message || `Updated role to ${nextRole}.` });
      await loadWorkspace();
    } catch (err) {
      setStatusMsg({
        type: "error",
        text: err instanceof Error ? err.message : "Could not update member role.",
      });
    } finally {
      setBusyActionId(null);
    }
  };

  const handleRemoveMember = async (member: OrgMember) => {
    setBusyActionId(`rem-${member.id}`);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/organization/members/${encodeURIComponent(member.id)}`, {
        method: "DELETE",
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.detail || "Failed to remove member.");
      setStatusMsg({ type: "success", text: json.message || `Removed ${member.name}.` });
      window.dispatchEvent(new Event("wellqc_user_updated"));
      await loadWorkspace();
    } catch (err) {
      setStatusMsg({
        type: "error",
        text: err instanceof Error ? err.message : "Could not remove member.",
      });
    } finally {
      setBusyActionId(null);
    }
  };

  const handleRevokeInvite = async (invite: OrgPendingInvite) => {
    setBusyActionId(`inv-${invite.id}`);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/organization/invites/${encodeURIComponent(invite.id)}`, {
        method: "DELETE",
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.detail || "Failed to revoke invite.");
      setStatusMsg({ type: "success", text: json.message || `Revoked invite for ${invite.email}.` });
      await loadWorkspace();
    } catch (err) {
      setStatusMsg({
        type: "error",
        text: err instanceof Error ? err.message : "Could not revoke invite.",
      });
    } finally {
      setBusyActionId(null);
    }
  };

  const handleInviteTeammate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteEmail.trim()) return;
    setSubmitting(true);
    setStatusMsg(null);
    setLatestInviteUrl(null);
    try {
      const res = await fetch("/api/organization/invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: inviteEmail.trim(),
          contactName: inviteName.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.detail || "Failed to invite teammate.");
      setStatusMsg({ type: "success", text: json.message || "Invitation link generated!" });
      if (json.invite?.inviteUrl) {
        setLatestInviteUrl(json.invite.inviteUrl);
      }
      setInviteEmail("");
      setInviteName("");
      await loadWorkspace();
    } catch (err) {
      setStatusMsg({
        type: "error",
        text: err instanceof Error ? err.message : "Could not send invitation.",
      });
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="bg-wellqc-card border border-wellqc-border rounded-2xl p-8 flex items-center justify-center gap-2 text-xs font-mono text-slate-400">
        <RefreshCw className="w-4 h-4 animate-spin text-cyan-400" />
        <span>Loading Company Workspace...</span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {statusMsg && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-mono flex items-center justify-between gap-3 ${
            statusMsg.type === "success"
              ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
              : "bg-rose-500/10 border-rose-500/30 text-rose-300"
          }`}
        >
          <div className="flex items-center gap-2">
            {statusMsg.type === "success" ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
            )}
            <span>{statusMsg.text}</span>
          </div>
          {latestInviteUrl && (
            <button
              type="button"
              onClick={() => handleCopy(latestInviteUrl, "latest")}
              className="px-2.5 py-1 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-200 font-bold text-[11px] flex items-center gap-1 shrink-0 cursor-pointer"
            >
              {copiedId === "latest" ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
              <span>{copiedId === "latest" ? "Copied Link" : "Copy Invite Link"}</span>
            </button>
          )}
        </div>
      )}

      {!data?.organization ? (
        <div className="bg-wellqc-card border border-wellqc-border rounded-2xl p-6 space-y-5 shadow-xl">
          <div className="flex items-start gap-3">
            <div className="p-2.5 rounded-xl bg-cyan-500/15 border border-cyan-500/30 text-cyan-400 shrink-0">
              <Building2 className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white">Create a Company Workspace</h2>
              <p className="text-xs text-slate-400 mt-1 leading-relaxed max-w-xl">
                Group engineers from the same petroleum operator into a shared multi-tenant workspace so teammates can share selected wells, 3D borehole dossiers, QA audits, and company custom alias dictionaries.
              </p>
            </div>
          </div>

          <form onSubmit={handleCreateWorkspace} className="space-y-4 max-w-2xl">
            <div className="flex flex-col sm:flex-row gap-3">
              <input
                type="text"
                required
                minLength={2}
                maxLength={150}
                value={orgNameInput}
                onChange={(e) => setOrgNameInput(e.target.value)}
                placeholder="e.g. Seplat Energy, Shell Nigeria, Chevron Subsurface"
                className="flex-1 bg-wellqc-panel border border-wellqc-border rounded-xl px-3.5 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500"
              />
              <button
                type="submit"
                disabled={submitting || !orgNameInput.trim()}
                className="px-5 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 disabled:bg-slate-700 text-slate-950 font-mono font-bold text-xs transition-all cursor-pointer shrink-0"
              >
                {submitting ? "Creating..." : "Create Workspace"}
              </button>
            </div>

            <WorkspaceShareChooser
              selectedWellIds={shareWellIds}
              selectedAliasIds={shareAliasIds}
              onChange={({ wellIds, aliasIds }) => {
                setShareWellIds(wellIds);
                setShareAliasIds(aliasIds);
              }}
            />
          </form>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left: Workspace Overview, Rename/Disband & Teammates CRUD */}
          <div className="lg:col-span-7 bg-wellqc-card border border-wellqc-border rounded-2xl p-5 sm:p-6 space-y-5 shadow-xl">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-wellqc-border pb-4">
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <div className="p-2.5 rounded-xl bg-cyan-500/15 border border-cyan-500/30 text-cyan-400 shrink-0">
                  <Building2 className="w-5 h-5" />
                </div>
                <div className="min-w-0 flex-1">
                  {isRenaming ? (
                    <form onSubmit={handleRenameWorkspace} className="flex items-center gap-2">
                      <input
                        type="text"
                        required
                        minLength={2}
                        maxLength={150}
                        value={renameInput}
                        onChange={(e) => setRenameInput(e.target.value)}
                        className="flex-1 bg-wellqc-panel border border-cyan-500/60 rounded-lg px-2.5 py-1 text-xs text-white focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={submitting}
                        className="px-2.5 py-1 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-mono font-bold text-[11px] cursor-pointer"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setIsRenaming(false);
                          setRenameInput(data.organization?.name || "");
                        }}
                        className="p-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                        title="Cancel rename"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </form>
                  ) : (
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="text-base font-extrabold text-white truncate">{data.organization.name}</h2>
                      <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-mono text-[10px] font-bold uppercase">
                        {data.organization.planTier}
                      </span>
                    </div>
                  )}
                  <p className="text-[11px] font-mono text-slate-400 mt-0.5">
                    Shared Multi-Tenant Operator Workspace • Your Role:{" "}
                    <span className="text-cyan-300 font-bold">{data.orgRole}</span>
                  </p>
                </div>
              </div>

              {data.canInvite && !isRenaming && (
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setRenameInput(data.organization?.name || "");
                      setIsRenaming(true);
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-wellqc-panel hover:bg-slate-800 border border-wellqc-border text-slate-300 hover:text-white text-[11px] font-mono flex items-center gap-1 transition-colors cursor-pointer"
                    title="Rename Workspace"
                  >
                    <Pencil className="w-3 h-3 text-cyan-400" />
                    <span>Rename</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteOpen((prev) => !prev)}
                    className="px-2.5 py-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-300 text-[11px] font-mono flex items-center gap-1 transition-colors cursor-pointer"
                    title="Disband Workspace"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>Disband</span>
                  </button>
                </div>
              )}
            </div>

            {confirmDeleteOpen && (
              <div className="p-3.5 rounded-xl bg-rose-950/40 border border-rose-500/40 space-y-2.5 text-xs font-mono">
                <p className="text-rose-200 leading-relaxed">
                  Disband <strong>{data.organization.name}</strong>? All members will return to solo accounts and pending invites will be revoked. Your uploaded wells and aliases will be safely preserved.
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDeleteWorkspace}
                    disabled={submitting}
                    className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold text-[11px] cursor-pointer"
                  >
                    {submitting ? "Disbanding..." : "Confirm Disband Workspace"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteOpen(false)}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {/* KPI Stats */}
            <div className="grid grid-cols-3 gap-3 font-mono">
              <div className="p-3 rounded-xl bg-wellqc-panel border border-wellqc-border">
                <div className="flex items-center gap-1.5 text-[10px] text-slate-400 uppercase">
                  <Users className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Seats</span>
                </div>
                <div className="text-lg font-black text-white mt-1">
                  {data.stats.seatsUsed}
                  <span className="text-xs text-slate-500 font-normal">/{data.stats.maxSeats}</span>
                </div>
              </div>
              <div className="p-3 rounded-xl bg-wellqc-panel border border-wellqc-border">
                <div className="flex items-center gap-1.5 text-[10px] text-slate-400 uppercase">
                  <Database className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Shared Wells</span>
                </div>
                <div className="text-lg font-black text-white mt-1">{data.stats.wellCount}</div>
              </div>
              <div className="p-3 rounded-xl bg-wellqc-panel border border-wellqc-border">
                <div className="flex items-center gap-1.5 text-[10px] text-slate-400 uppercase">
                  <Layers className="w-3.5 h-3.5 text-purple-400" />
                  <span>Shared Aliases</span>
                </div>
                <div className="text-lg font-black text-white mt-1">{data.stats.aliasCount}</div>
              </div>
            </div>

            {/* Teammates List with Role & Remove Controls */}
            <div className="space-y-2.5">
              <div className="text-[11px] font-mono uppercase font-bold tracking-wider text-slate-400">
                Workspace Members ({data.members.length})
              </div>
              <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                {data.members.map((m) => (
                  <div
                    key={m.id}
                    className="p-3 rounded-xl bg-wellqc-panel/80 border border-wellqc-border flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-white truncate">{m.name}</div>
                      <div className="text-[11px] font-mono text-slate-400 truncate">{m.email}</div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className={`px-2 py-0.5 rounded-lg font-mono text-[10px] font-bold border ${
                          m.orgRole === "ORG_ADMIN"
                            ? "bg-cyan-500/15 border-cyan-500/35 text-cyan-300"
                            : "bg-slate-800 border-slate-700 text-slate-300"
                        }`}
                      >
                        {m.orgRole}
                      </span>
                      {data.canInvite && (
                        <>
                          <button
                            type="button"
                            disabled={busyActionId === `role-${m.id}`}
                            onClick={() => handleToggleMemberRole(m)}
                            title={m.orgRole === "ORG_ADMIN" ? "Demote to MEMBER" : "Promote to ORG_ADMIN"}
                            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-cyan-300 transition-colors cursor-pointer disabled:opacity-50"
                          >
                            <Shield className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={busyActionId === `rem-${m.id}`}
                            onClick={() => handleRemoveMember(m)}
                            title={`Remove ${m.name} from workspace`}
                            className="p-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-300 transition-colors cursor-pointer disabled:opacity-50"
                          >
                            <UserMinus className="w-3 h-3" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Right: Invite Teammates & Pending Invites Management */}
          <div className="lg:col-span-5 bg-wellqc-card border border-wellqc-border rounded-2xl p-5 sm:p-6 space-y-5 shadow-xl">
            <div className="flex items-center gap-2.5 border-b border-wellqc-border pb-3">
              <UserPlus className="w-4 h-4 text-cyan-400" />
              <h3 className="text-sm font-bold text-white">Invite Operator Teammate</h3>
            </div>

            {data.canInvite ? (
              <form onSubmit={handleInviteTeammate} className="space-y-3">
                <div>
                  <label className="block text-[11px] font-mono text-slate-400 mb-1">
                    Teammate Corporate Email *
                  </label>
                  <input
                    type="email"
                    required
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    placeholder="colleague@operator.com"
                    className="w-full bg-wellqc-panel border border-wellqc-border rounded-xl px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-mono text-slate-400 mb-1">
                    Full Name (Optional)
                  </label>
                  <input
                    type="text"
                    value={inviteName}
                    onChange={(e) => setInviteName(e.target.value)}
                    placeholder="e.g. Amina Bello"
                    className="w-full bg-wellqc-panel border border-wellqc-border rounded-xl px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500"
                  />
                </div>
                <button
                  type="submit"
                  disabled={submitting || !inviteEmail.trim()}
                  className="w-full py-2.5 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-500 hover:from-cyan-400 hover:to-blue-400 disabled:from-slate-700 disabled:to-slate-700 text-slate-950 font-mono font-extrabold text-xs transition-all cursor-pointer shadow-md"
                >
                  {submitting ? "Generating Invite..." : "Generate Workspace Invite Link"}
                </button>
              </form>
            ) : (
              <div className="p-3.5 rounded-xl bg-wellqc-panel border border-wellqc-border text-xs font-mono text-slate-400 flex items-start gap-2.5">
                <ShieldCheck className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
                <span>
                  You are a member of <strong className="text-white">{data.organization.name}</strong>. Contact your workspace administrator to invite additional teammates.
                </span>
              </div>
            )}

            {/* Pending Invites with Copy + Revoke */}
            {data.pendingInvites.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-wellqc-border">
                <div className="text-[10px] font-mono uppercase font-bold text-slate-400">
                  Pending Invitations ({data.pendingInvites.length})
                </div>
                <div className="space-y-2 max-h-56 overflow-y-auto">
                  {data.pendingInvites.map((inv) => (
                    <div
                      key={inv.id}
                      className="p-2.5 rounded-xl bg-wellqc-panel border border-wellqc-border flex items-center justify-between gap-2 text-xs font-mono"
                    >
                      <div className="min-w-0">
                        <div className="text-slate-200 truncate">{inv.email}</div>
                        <div className="text-[10px] text-slate-500">
                          Exp: {new Date(inv.expiresAt).toLocaleDateString()}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleCopy(inv.inviteUrl, inv.id)}
                          className="px-2 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/30 text-cyan-300 text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                        >
                          {copiedId === inv.id ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                          <span>{copiedId === inv.id ? "Copied" : "Copy"}</span>
                        </button>
                        {data.canInvite && (
                          <button
                            type="button"
                            disabled={busyActionId === `inv-${inv.id}`}
                            onClick={() => handleRevokeInvite(inv)}
                            title="Revoke invitation"
                            className="p-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-300 cursor-pointer disabled:opacity-50"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
