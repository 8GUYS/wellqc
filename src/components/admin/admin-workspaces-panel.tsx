"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Building2,
  Plus,
  RefreshCw,
  Search,
  Users,
  Database,
  Layers,
  Pencil,
  Trash2,
  UserPlus,
  UserMinus,
  CheckCircle2,
  AlertCircle,
  X,
  Mail,
} from "lucide-react";

interface AdminOrgMember {
  id: string;
  name: string;
  email: string;
  orgRole: string;
  tier: string;
}

export interface AdminOrganizationItem {
  id: string;
  name: string;
  slug: string;
  planTier: string;
  maxSeats: number;
  seatsUsed: number;
  wellCount: number;
  aliasCount: number;
  pendingInvites: number;
  createdAt: string;
  members: AdminOrgMember[];
}

interface AdminWorkspacesPanelProps {
  onQuickInvite?: (company: string, planTier: "PRO" | "TEAM" | "ENTERPRISE") => void;
}

export function AdminWorkspacesPanel({ onQuickInvite }: AdminWorkspacesPanelProps) {
  const [organizations, setOrganizations] = useState<AdminOrganizationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusMsg, setStatusMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // Create form state
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newName, setNewName] = useState("");
  const [newTier, setNewTier] = useState<"PRO" | "TEAM" | "ENTERPRISE">("TEAM");
  const [newMaxSeats, setNewMaxSeats] = useState(10);
  const [newOwnerEmail, setNewOwnerEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Edit / Member / Delete state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editTier, setEditTier] = useState<"PRO" | "TEAM" | "ENTERPRISE">("TEAM");
  const [editMaxSeats, setEditMaxSeats] = useState(10);
  const [addMemberEmail, setAddMemberEmail] = useState("");
  const [addMemberRole, setAddMemberRole] = useState<"MEMBER" | "ORG_ADMIN">("MEMBER");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const loadOrganizations = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/organizations", { cache: "no-store" });
      if (res.ok) {
        const json = await res.json();
        setOrganizations(Array.isArray(json.organizations) ? json.organizations : []);
      }
    } catch {
      setStatusMsg({ type: "error", text: "Failed to load operator workspaces." });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/admin/organizations", { cache: "no-store" });
        if (active && res.ok) {
          const json = await res.json();
          setOrganizations(Array.isArray(json.organizations) ? json.organizations : []);
        }
      } catch {
        if (active) setStatusMsg({ type: "error", text: "Failed to load operator workspaces." });
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setSubmitting(true);
    setStatusMsg(null);
    try {
      const res = await fetch("/api/admin/organizations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newName.trim(),
          planTier: newTier,
          maxSeats: newMaxSeats,
          ownerEmail: newOwnerEmail.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.detail || "Failed to create workspace.");
      setStatusMsg({ type: "success", text: json.message || "Workspace created." });
      setNewName("");
      setNewOwnerEmail("");
      setShowCreateForm(false);
      await loadOrganizations();
    } catch (err) {
      setStatusMsg({
        type: "error",
        text: err instanceof Error ? err.message : "Could not create workspace.",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const startEdit = (org: AdminOrganizationItem) => {
    setEditingId(org.id);
    setEditName(org.name);
    setEditTier(
      org.planTier === "ENTERPRISE"
        ? "ENTERPRISE"
        : org.planTier === "PRO"
          ? "PRO"
          : "TEAM"
    );
    setEditMaxSeats(org.maxSeats || 10);
    setAddMemberEmail("");
    setAddMemberRole("MEMBER");
    setConfirmDeleteId(null);
  };

  const handleUpdate = async (orgId: string, extra?: Record<string, unknown>) => {
    setSubmitting(true);
    setStatusMsg(null);
    try {
      const body = extra ?? {
        name: editName.trim(),
        planTier: editTier,
        maxSeats: editMaxSeats,
        addMemberEmail: addMemberEmail.trim() || undefined,
        addMemberRole,
      };
      const res = await fetch(`/api/admin/organizations/${encodeURIComponent(orgId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.detail || "Failed to update workspace.");
      setStatusMsg({ type: "success", text: json.message || "Workspace updated." });
      setAddMemberEmail("");
      if (!extra) setEditingId(null);
      await loadOrganizations();
    } catch (err) {
      setStatusMsg({
        type: "error",
        text: err instanceof Error ? err.message : "Could not update workspace.",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (orgId: string) => {
    setSubmitting(true);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/admin/organizations/${encodeURIComponent(orgId)}`, {
        method: "DELETE",
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.detail || "Failed to delete workspace.");
      setStatusMsg({ type: "success", text: json.message || "Workspace deleted." });
      setConfirmDeleteId(null);
      await loadOrganizations();
    } catch (err) {
      setStatusMsg({
        type: "error",
        text: err instanceof Error ? err.message : "Could not delete workspace.",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const filtered = organizations.filter((org) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      org.name.toLowerCase().includes(q) ||
      org.slug.toLowerCase().includes(q) ||
      org.planTier.toLowerCase().includes(q) ||
      org.members.some((m) => m.email.toLowerCase().includes(q) || m.name.toLowerCase().includes(q))
    );
  });

  const totalSeatsUsed = organizations.reduce((acc, o) => acc + o.seatsUsed, 0);
  const totalSharedWells = organizations.reduce((acc, o) => acc + o.wellCount, 0);

  return (
    <div className="space-y-4 font-mono text-xs">
      {/* Header & KPI Bar */}
      <div className="bg-wellqc-panel border border-wellqc-border p-4 rounded space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-wellqc-border pb-3">
          <div>
            <h2 className="text-sm font-bold text-white uppercase tracking-wider flex items-center gap-2">
              <Building2 className="w-4 h-4 text-cyan-400" />
              Company Workspaces &amp; Multi-Tenant Operator CRUD
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Create, configure, assign seats, and manage shared operator workspaces across all client organizations.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowCreateForm((prev) => !prev)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-cyan-600 hover:bg-cyan-500 text-slate-950 font-bold text-xs transition-all cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Workspace</span>
            </button>
            <button
              type="button"
              onClick={loadOrganizations}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs border border-slate-700 transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin text-cyan-400" : ""}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <div className="bg-slate-950/60 border border-slate-800 rounded p-3">
            <div className="text-[10px] text-slate-400 uppercase tracking-wider">Active Workspaces</div>
            <div className="text-xl font-bold text-white mt-1">{organizations.length}</div>
          </div>
          <div className="bg-slate-950/60 border border-slate-800 rounded p-3">
            <div className="text-[10px] text-cyan-400 uppercase tracking-wider">Assigned Seats</div>
            <div className="text-xl font-bold text-cyan-300 mt-1">{totalSeatsUsed}</div>
          </div>
          <div className="bg-slate-950/60 border border-slate-800 rounded p-3">
            <div className="text-[10px] text-emerald-400 uppercase tracking-wider">Shared Operator Wells</div>
            <div className="text-xl font-bold text-emerald-300 mt-1">{totalSharedWells}</div>
          </div>
        </div>

        {/* Create Workspace Inline Form */}
        {showCreateForm && (
          <form
            onSubmit={handleCreate}
            className="p-4 rounded-xl bg-slate-950/80 border border-cyan-500/35 space-y-3"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-cyan-300 uppercase">Create Operator Workspace</span>
              <button
                type="button"
                onClick={() => setShowCreateForm(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-[10px] text-slate-400 mb-1">Operator / Company Name *</label>
                <input
                  type="text"
                  required
                  minLength={2}
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. Seplat Energy PLC"
                  className="w-full bg-slate-900 border border-slate-700 rounded px-3 py-1.5 text-xs text-white focus:outline-none focus:border-cyan-500"
                />
              </div>
              <div>
                <label className="block text-[10px] text-slate-400 mb-1">License Tier</label>
                <select
                  value={newTier}
                  onChange={(e) => {
                    const val = e.target.value as "PRO" | "TEAM" | "ENTERPRISE";
                    setNewTier(val);
                    setNewMaxSeats(val === "PRO" ? 1 : val === "TEAM" ? 10 : 50);
                  }}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-cyan-500"
                >
                  <option value="PRO">PRO (1 Seat)</option>
                  <option value="TEAM">TEAM (10 Seats)</option>
                  <option value="ENTERPRISE">ENTERPRISE (Custom)</option>
                </select>
              </div>
              <div>
                <label className="block text-[10px] text-slate-400 mb-1">Max Seats</label>
                <input
                  type="number"
                  min={1}
                  max={500}
                  value={newMaxSeats}
                  onChange={(e) => setNewMaxSeats(Math.max(1, Number(e.target.value) || 1))}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-cyan-500"
                />
              </div>
            </div>
            <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-3">
              <div className="flex-1">
                <label className="block text-[10px] text-slate-400 mb-1">
                  Initial ORG_ADMIN Email (Optional — existing user)
                </label>
                <input
                  type="email"
                  value={newOwnerEmail}
                  onChange={(e) => setNewOwnerEmail(e.target.value)}
                  placeholder="lead.petrophysicist@operator.com"
                  className="w-full bg-slate-900 border border-slate-700 rounded px-3 py-1.5 text-xs text-white focus:outline-none focus:border-cyan-500"
                />
              </div>
              <button
                type="submit"
                disabled={submitting || !newName.trim()}
                className="px-4 py-1.5 rounded bg-cyan-500 hover:bg-cyan-400 disabled:bg-slate-700 text-slate-950 font-bold text-xs cursor-pointer shrink-0"
              >
                {submitting ? "Creating..." : "Create Workspace"}
              </button>
            </div>
          </form>
        )}

        {/* Search */}
        <div className="relative max-w-sm">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search workspace, slug, or member email..."
            className="w-full bg-slate-950 border border-slate-700 rounded pl-8 pr-3 py-1.5 text-xs text-white placeholder-slate-500 outline-none focus:border-cyan-500"
          />
        </div>
      </div>

      {statusMsg && (
        <div
          className={`p-3 rounded border text-xs flex items-center justify-between ${
            statusMsg.type === "success"
              ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
              : "bg-rose-500/10 border-rose-500/30 text-rose-300"
          }`}
        >
          <div className="flex items-center gap-2">
            {statusMsg.type === "success" ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{statusMsg.text}</span>
          </div>
          <button type="button" onClick={() => setStatusMsg(null)} className="text-slate-400 hover:text-white cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Workspace Cards */}
      {loading ? (
        <div className="bg-wellqc-panel border border-wellqc-border rounded p-8 text-center text-slate-400 flex items-center justify-center gap-2">
          <RefreshCw className="w-4 h-4 animate-spin text-cyan-400" />
          <span>Loading operator workspaces...</span>
        </div>
      ) : filtered.length === 0 ? (
        <div className="bg-wellqc-panel border border-wellqc-border rounded p-8 text-center text-slate-400 space-y-2">
          <p className="font-semibold text-slate-300">No company workspaces found.</p>
          <p className="text-[11px] text-slate-500">
            Click &quot;New Workspace&quot; above or issue a Client Invite to automatically provision an operator workspace.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((org) => {
            const isEditing = editingId === org.id;
            const isConfirmingDelete = confirmDeleteId === org.id;
            const normalizedTier: "PRO" | "TEAM" | "ENTERPRISE" =
              org.planTier === "ENTERPRISE" ? "ENTERPRISE" : org.planTier === "PRO" ? "PRO" : "TEAM";

            return (
              <div
                key={org.id}
                className="bg-wellqc-panel border border-wellqc-border rounded p-4 space-y-3 hover:border-slate-700 transition-colors"
              >
                <div className="flex flex-col md:flex-row md:items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-white text-sm">{org.name}</span>
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                        {org.planTier}
                      </span>
                      <span className="text-[10px] text-slate-500">slug: {org.slug}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-400 pt-0.5">
                      <span className="inline-flex items-center gap-1">
                        <Users className="w-3.5 h-3.5 text-cyan-400" />
                        Seats: <strong className="text-white">{org.seatsUsed}/{org.maxSeats}</strong>
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Database className="w-3.5 h-3.5 text-emerald-400" />
                        Wells: <strong className="text-white">{org.wellCount}</strong>
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Layers className="w-3.5 h-3.5 text-purple-400" />
                        Aliases: <strong className="text-white">{org.aliasCount}</strong>
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Mail className="w-3.5 h-3.5 text-amber-400" />
                        Pending Invites: <strong className="text-white">{org.pendingInvites}</strong>
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {onQuickInvite && (
                      <button
                        type="button"
                        onClick={() => onQuickInvite(org.name, normalizedTier)}
                        className="px-2.5 py-1.5 rounded bg-purple-600/20 hover:bg-purple-600/35 border border-purple-500/40 text-purple-200 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <UserPlus className="w-3 h-3" />
                        <span>Invite Client</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => (isEditing ? setEditingId(null) : startEdit(org))}
                      className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Pencil className="w-3 h-3 text-cyan-400" />
                      <span>{isEditing ? "Close" : "Edit"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(isConfirmingDelete ? null : org.id)}
                      className="px-2.5 py-1.5 rounded bg-rose-950/60 hover:bg-rose-900/80 border border-rose-800/60 text-rose-300 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>Delete</span>
                    </button>
                  </div>
                </div>

                {/* Inline Delete Confirmation */}
                {isConfirmingDelete && (
                  <div className="p-3 rounded bg-rose-950/40 border border-rose-500/40 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <span className="text-rose-200">
                      Delete <strong>{org.name}</strong>? Members will be detached and pending invites revoked; all uploaded wells are preserved.
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => handleDelete(org.id)}
                        className="px-3 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white font-bold text-[11px] cursor-pointer"
                      >
                        Confirm Delete
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="px-3 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                {/* Inline Edit Panel */}
                {isEditing && (
                  <div className="p-3.5 rounded bg-slate-950/80 border border-cyan-500/35 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                      <div className="sm:col-span-2">
                        <label className="block text-[10px] text-slate-400 mb-1">Workspace Name</label>
                        <input
                          type="text"
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-cyan-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] text-slate-400 mb-1">Plan Tier</label>
                        <select
                          value={editTier}
                          onChange={(e) => setEditTier(e.target.value as "PRO" | "TEAM" | "ENTERPRISE")}
                          className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-cyan-500"
                        >
                          <option value="PRO">PRO</option>
                          <option value="TEAM">TEAM</option>
                          <option value="ENTERPRISE">ENTERPRISE</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[10px] text-slate-400 mb-1">Max Seats</label>
                        <input
                          type="number"
                          min={1}
                          max={500}
                          value={editMaxSeats}
                          onChange={(e) => setEditMaxSeats(Math.max(1, Number(e.target.value) || 1))}
                          className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-cyan-500"
                        />
                      </div>
                    </div>

                    {/* Assign existing user into this workspace */}
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-800">
                      <div className="sm:col-span-2">
                        <label className="block text-[10px] text-slate-400 mb-1">
                          Assign Existing User by Email (Optional)
                        </label>
                        <input
                          type="email"
                          value={addMemberEmail}
                          onChange={(e) => setAddMemberEmail(e.target.value)}
                          placeholder="engineer@operator.com"
                          className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-cyan-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] text-slate-400 mb-1">Workspace Role</label>
                        <select
                          value={addMemberRole}
                          onChange={(e) => setAddMemberRole(e.target.value as "MEMBER" | "ORG_ADMIN")}
                          className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-cyan-500"
                        >
                          <option value="MEMBER">MEMBER</option>
                          <option value="ORG_ADMIN">ORG_ADMIN</option>
                        </select>
                      </div>
                      <div className="flex items-end">
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => handleUpdate(org.id)}
                          className="w-full py-1.5 px-3 rounded bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs cursor-pointer"
                        >
                          {submitting ? "Saving..." : "Save Changes"}
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* Members chips */}
                {org.members.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-2 border-t border-wellqc-border/40">
                    {org.members.map((m) => (
                      <div
                        key={m.id}
                        className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-slate-950/80 border border-slate-800 text-[11px]"
                      >
                        <span className="text-white font-semibold">{m.name}</span>
                        <span className="text-slate-400">({m.email})</span>
                        <span className="text-[9px] px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 font-bold">
                          {m.orgRole}
                        </span>
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => handleUpdate(org.id, { removeMemberId: m.id })}
                          title={`Remove ${m.email} from ${org.name}`}
                          className="text-rose-400 hover:text-rose-300 cursor-pointer ml-0.5"
                        >
                          <UserMinus className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
