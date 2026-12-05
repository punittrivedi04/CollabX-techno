import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Edit2,
  LoaderCircle,
  Plus,
  Trash2,
  TrendingUp,
} from "lucide-react";

import api from "../../services/api";
import { ConfirmDialog } from "./PortalUI";
import { formatLocalDate, formatRelativeTimeLocal } from "../../utils/formatTime";
import { getErrorMessage, getInitials } from "../../utils/portalHelpers";

const ROLE_LABELS = {
  mentor: "Faculty Mentor",
  faculty: "Faculty Mentor",
  admin: "Administrator",
  coordinator: "Administrator",
  student: "Member",
};

const EMPTY_FORM = {
  doneThisWeek: "",
  plannedNextWeek: "",
  blockers: "",
  completionPct: "",
};

export default function WeeklyUpdatesSection({
  projectId,
  canWrite = true,
  variant = "portal", // "student" | "portal"
}) {
  const [updates, setUpdates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [composerOpen, setComposerOpen] = useState(true);
  const [editingUpdate, setEditingUpdate] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  const loadUpdates = useCallback(async () => {
    if (!projectId) return;
    try {
      setError("");
      const res = await api.get(`/projects/${projectId}/weekly-updates`);
      const list = res.data?.updates || res.data?.data || [];
      setUpdates(Array.isArray(list) ? list : []);
    } catch (err) {
      setError(getErrorMessage(err, "Unable to load weekly updates."));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    let active = true;
    if (!projectId) return undefined;
    (async () => {
      try {
        const res = await api.get(`/projects/${projectId}/weekly-updates`);
        if (!active) return;
        const list = res.data?.updates || res.data?.data || [];
        setUpdates(Array.isArray(list) ? list : []);
      } catch (err) {
        if (!active) return;
        setError(getErrorMessage(err, "Unable to load weekly updates."));
      } finally {
        if (active) setLoading(false);
      }
    })();

    const onUpdated = (e) => {
      const targetId = e?.detail?.projectId;
      if (!targetId || String(targetId) === String(projectId)) {
        loadUpdates();
      }
    };
    window.addEventListener("collabx_weekly_updates_updated", onUpdated);
    return () => {
      active = false;
      window.removeEventListener("collabx_weekly_updates_updated", onUpdated);
    };
  }, [projectId, loadUpdates]);

  const handleStartEdit = (entry) => {
    setEditingUpdate(entry);
    setComposerOpen(true);
    setForm({
      doneThisWeek: entry.doneThisWeek || "",
      plannedNextWeek: entry.plannedNextWeek || "",
      blockers: entry.blockers || "",
      completionPct:
        entry.completionPct !== null && entry.completionPct !== undefined
          ? String(entry.completionPct)
          : "",
    });
    setError("");
  };

  const handleCancelEdit = () => {
    setEditingUpdate(null);
    setForm(EMPTY_FORM);
    setError("");
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!canWrite || submitting) return;

    const doneText = form.doneThisWeek.trim();
    if (!doneText) {
      setError("Please describe what was done this week.");
      return;
    }

    setSubmitting(true);
    setError("");
    try {
      const payload = {
        doneThisWeek: doneText,
        plannedNextWeek: form.plannedNextWeek.trim(),
        blockers: form.blockers.trim(),
        completionPct:
          form.completionPct.trim() !== "" ? Number(form.completionPct) : null,
      };

      if (editingUpdate) {
        await api.patch(
          `/projects/${projectId}/weekly-updates/${editingUpdate.id}`,
          payload,
        );
      } else {
        await api.post(`/projects/${projectId}/weekly-updates`, payload);
      }

      setEditingUpdate(null);
      setForm(EMPTY_FORM);
      await loadUpdates();
      window.dispatchEvent(
        new CustomEvent("collabx_weekly_updates_updated", {
          detail: { projectId },
        }),
      );
    } catch (err) {
      setError(getErrorMessage(err, "Unable to save weekly update."));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = (entryId) => {
    if (!canWrite || deletingId) return;
    setConfirmDeleteId(entryId);
  };

  const executeDelete = async () => {
    if (!canWrite || !confirmDeleteId || deletingId) return;
    const entryId = confirmDeleteId;
    setDeletingId(entryId);
    setError("");
    try {
      await api.delete(`/projects/${projectId}/weekly-updates/${entryId}`);
      if (editingUpdate?.id === entryId) {
        handleCancelEdit();
      }
      setConfirmDeleteId(null);
      await loadUpdates();
      window.dispatchEvent(
        new CustomEvent("collabx_weekly_updates_updated", {
          detail: { projectId },
        }),
      );
    } catch (err) {
      setError(getErrorMessage(err, "Unable to delete weekly update."));
    } finally {
      setDeletingId(null);
    }
  };

  const isStudentVariant = variant === "student";
  const shellClass = isStudentVariant
    ? "space-y-4 rounded-[28px] border border-[#D4DFD7] dark:border-[#1F2C26] bg-[#FAFBF9] dark:bg-[#111815] p-6 shadow-2xs"
    : "space-y-4 rounded-2xl border border-black/12 bg-white p-5 shadow-2xs dark:border-white/12 dark:bg-[#08080A] sm:p-6";

  const accentBtnClass = isStudentVariant
    ? "inline-flex items-center justify-center gap-2 rounded-xl bg-[#141A17] px-5 py-2.5 text-sm font-bold text-[#BEF264] shadow-xs transition hover:bg-[#1E6B4B] hover:text-white dark:border dark:border-[#2E4237] dark:bg-[#1B2822] dark:text-[#A3E635] dark:hover:border-[#A3E635] dark:hover:bg-[#A3E635] dark:hover:text-[#090D0B] disabled:cursor-not-allowed disabled:opacity-50"
    : "inline-flex items-center justify-center gap-2 rounded-xl bg-neutral-950 px-5 py-2.5 text-xs font-bold text-white shadow-2xs transition hover:bg-neutral-800 dark:bg-white dark:text-black dark:hover:bg-neutral-200 disabled:cursor-not-allowed disabled:opacity-50";

  const inputClass = isStudentVariant
    ? "w-full rounded-xl border border-[#D4DFD7] bg-white px-3.5 py-2.5 text-sm text-[#141A18] outline-none transition placeholder:text-[#8E9E97] focus:border-[#2E8B63] dark:border-[#24322B] dark:bg-[#0C120F] dark:text-slate-100 dark:focus:border-[#22C55E]"
    : "w-full rounded-xl border border-black/12 bg-neutral-50 px-3.5 py-2.5 text-xs font-medium text-neutral-950 outline-none transition focus:border-black/35 focus:bg-white dark:border-white/12 dark:bg-[#101014] dark:text-white dark:focus:border-white/35";

  return (
    <section className={shellClass}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-extrabold tracking-tight text-neutral-950 dark:text-white">
            Weekly updates
          </h2>
          <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
            Team members and assigned mentors can post and update weekly progress notes.
          </p>
        </div>
        <span className="rounded-full border border-black/10 bg-black/[0.03] px-3 py-1 text-xs font-bold text-neutral-700 dark:border-white/15 dark:bg-white/[0.04] dark:text-neutral-200">
          {updates.length} update{updates.length === 1 ? "" : "s"}
        </span>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-semibold text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
          {error}
        </div>
      )}

      {canWrite && (
        <div className="rounded-2xl border border-black/10 bg-white p-4 shadow-2xs dark:border-white/12 dark:bg-[#0C120F]/70 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setComposerOpen((prev) => !prev)}
              className="inline-flex cursor-pointer items-center gap-1.5 text-sm font-extrabold text-[#1E6B4B] hover:underline dark:text-[#A3E635]"
            >
              {composerOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              <Plus size={14} />
              <span>
                {editingUpdate
                  ? "Editing weekly update"
                  : "Post this week's update"}
              </span>
            </button>

            {editingUpdate && (
              <button
                type="button"
                onClick={handleCancelEdit}
                className="cursor-pointer rounded-lg border border-black/15 px-2.5 py-1 text-[11px] font-bold text-neutral-700 hover:bg-neutral-100 dark:border-white/15 dark:text-neutral-300 dark:hover:bg-white/10"
              >
                Cancel edit
              </button>
            )}
          </div>

          {composerOpen && (
            <form onSubmit={handleSubmit} className="mt-4 space-y-4">
              <div className="grid gap-4 md:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs font-bold text-neutral-700 dark:text-neutral-300">
                    What was done this week? (be specific)
                  </label>
                  <textarea
                    rows={3}
                    required
                    maxLength={3000}
                    value={form.doneThisWeek}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        doneThisWeek: e.target.value,
                      }))
                    }
                    placeholder="Completed API routes, integrated UI components, tested edge cases..."
                    className={inputClass}
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-bold text-neutral-700 dark:text-neutral-300">
                    Planned for next week
                  </label>
                  <textarea
                    rows={3}
                    maxLength={3000}
                    value={form.plannedNextWeek}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        plannedNextWeek: e.target.value,
                      }))
                    }
                    placeholder="Finish integration tests, deploy staging build..."
                    className={inputClass}
                  />
                </div>
              </div>

              <div className="grid gap-4 md:grid-cols-2 md:items-start">
                <div>
                  <label className="mb-1.5 block text-xs font-bold text-neutral-700 dark:text-neutral-300">
                    Blockers (anything slowing you down)
                  </label>
                  <textarea
                    rows={2}
                    maxLength={2000}
                    value={form.blockers}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, blockers: e.target.value }))
                    }
                    placeholder="Waiting on API credentials, need mentor review on schema..."
                    className={inputClass}
                  />
                </div>

                <div className="space-y-3">
                  <div>
                    <label className="mb-1.5 block text-xs font-bold text-neutral-700 dark:text-neutral-300">
                      Overall completion (%)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={form.completionPct}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          completionPct: e.target.value,
                        }))
                      }
                      placeholder="0 - 100"
                      className={inputClass}
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="submit"
                      disabled={submitting || !form.doneThisWeek.trim()}
                      className={`${accentBtnClass} cursor-pointer`}
                    >
                      {submitting && (
                        <LoaderCircle size={14} className="animate-spin" />
                      )}
                      <span>
                        {submitting
                          ? "Saving..."
                          : editingUpdate
                            ? "Update entry"
                            : "Submit update"}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            </form>
          )}
        </div>
      )}

      {/* Updates List */}
      {loading ? (
        <div className="flex items-center gap-2 py-4 text-xs font-semibold text-neutral-500 dark:text-neutral-400">
          <LoaderCircle size={15} className="animate-spin" />
          <span>Loading weekly updates...</span>
        </div>
      ) : updates.length === 0 ? (
        <p className="py-2 text-xs font-medium text-neutral-500 dark:text-neutral-400">
          No updates yet.
        </p>
      ) : (
        <div className="space-y-3">
          {updates.map((entry) => {
            const rawRole = String(entry.author?.role || "student").toLowerCase();
            const roleLabel = entry.isTeamLeader
              ? "Team Leader"
              : ROLE_LABELS[rawRole] || "Member";
            const isEdited =
              entry.updatedAt &&
              entry.createdAt &&
              new Date(entry.updatedAt).getTime() -
                new Date(entry.createdAt).getTime() >
                5000;

            return (
              <div
                key={entry.id}
                className="rounded-2xl border border-black/10 bg-white p-4 shadow-2xs dark:border-white/10 dark:bg-[#101014]"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-black/10 bg-neutral-100 text-[11px] font-extrabold text-neutral-900 dark:border-white/15 dark:bg-[#08080A] dark:text-white">
                      {getInitials(entry.author?.name || "Member")}
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-extrabold text-neutral-950 dark:text-white">
                          {entry.author?.name || "Team Member"}
                        </span>
                        <span
                          className={`rounded-md border px-2 py-0.5 text-[10px] font-bold ${
                            rawRole === "mentor" || rawRole === "faculty"
                              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                              : entry.isTeamLeader
                                ? "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300"
                                : "border-black/10 bg-neutral-100 text-neutral-700 dark:border-white/15 dark:bg-[#08080A] dark:text-neutral-300"
                          }`}
                        >
                          {roleLabel}
                        </span>
                        {entry.weekStart && (
                          <span className="text-[11px] text-neutral-500 dark:text-neutral-400">
                            Week of {formatLocalDate(entry.weekStart)}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                        {formatRelativeTimeLocal(entry.createdAt)}
                        {isEdited ? " · Edited" : ""}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {entry.completionPct !== null &&
                      entry.completionPct !== undefined && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-[#2E8B63]/30 bg-[#E3F3EB] px-2.5 py-0.5 text-[11px] font-extrabold text-[#1E6B4B] dark:border-[#22C55E]/40 dark:bg-[#13291E] dark:text-[#6EE7B7]">
                          <TrendingUp size={11} />
                          <span>{entry.completionPct}% complete</span>
                        </span>
                      )}

                    {canWrite && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleStartEdit(entry)}
                          title="Edit weekly update"
                          className="cursor-pointer rounded-lg border border-black/12 bg-white p-1.5 text-neutral-600 transition hover:border-black/30 hover:text-neutral-950 dark:border-white/12 dark:bg-[#08080A] dark:text-neutral-300 dark:hover:text-white"
                        >
                          <Edit2 size={12} />
                        </button>
                        <button
                          type="button"
                          disabled={deletingId === entry.id}
                          onClick={() => handleDelete(entry.id)}
                          title="Delete weekly update"
                          className="cursor-pointer rounded-lg border border-red-200 bg-red-50 p-1.5 text-red-600 transition hover:bg-red-100 disabled:opacity-50 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-400"
                        >
                          <Trash2 size={12} />
                        </button>
                      </>
                    )}
                  </div>
                </div>

                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <div className="rounded-xl border border-black/8 bg-neutral-50/70 p-3 dark:border-white/8 dark:bg-[#08080A]">
                    <p className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                      <CheckCircle2 size={11} className="text-[#1E6B4B] dark:text-[#4ADE80]" />
                      <span>Done this week</span>
                    </p>
                    <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-neutral-900 dark:text-neutral-100">
                      {entry.doneThisWeek}
                    </p>
                  </div>

                  {entry.plannedNextWeek && (
                    <div className="rounded-xl border border-black/8 bg-neutral-50/70 p-3 dark:border-white/8 dark:bg-[#08080A]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                        Planned next week
                      </p>
                      <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-neutral-900 dark:text-neutral-100">
                        {entry.plannedNextWeek}
                      </p>
                    </div>
                  )}
                </div>

                {entry.blockers && (
                  <div className="mt-2.5 rounded-xl border border-amber-300/60 bg-amber-50/70 p-3 dark:border-amber-800/40 dark:bg-amber-950/20">
                    <p className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                      <AlertTriangle size={11} />
                      <span>Blockers</span>
                    </p>
                    <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-amber-950 dark:text-amber-100">
                      {entry.blockers}
                    </p>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirmDeleteId)}
        onClose={() => !deletingId && setConfirmDeleteId(null)}
        onConfirm={executeDelete}
        busy={Boolean(deletingId)}
        tone="danger"
        title="Delete Weekly Update"
        confirmLabel="Delete Update"
        message="Delete this weekly update entry? This action cannot be undone."
      />
    </section>
  );
}
