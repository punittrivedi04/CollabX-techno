import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Edit2,
  LoaderCircle,
  Plus,
  Search,
  Trash2,
  TrendingUp,
} from "lucide-react";

import api from "../services/api";
import { useAuth } from "../context/AuthContext";
import { formatLocalDate, formatRelativeTimeLocal } from "../utils/formatTime";
import { getErrorMessage, getInitials } from "../utils/portalHelpers";
import { getEffectiveRole } from "../utils/roles";
import {
  ConfirmDialog,
  ErrorAlert,
  SuccessAlert,
  portalInputClass,
} from "../components/portal/PortalUI";

const formatUTCDateStr = (utcDate) => {
  const y = utcDate.getUTCFullYear();
  const m = String(utcDate.getUTCMonth() + 1).padStart(2, "0");
  const d = String(utcDate.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
};

const getMondayStr = (date = new Date()) => {
  const now = new Date(date);
  const utcMidnight = new Date(
    Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()),
  );
  const day = utcMidnight.getUTCDay();
  const diff = day === 0 ? -6 : 1 - day;
  utcMidnight.setUTCDate(utcMidnight.getUTCDate() + diff);
  return formatUTCDateStr(utcMidnight);
};

const shiftWeek = (weekStr, deltaDays) => {
  const [y, m, d] = String(weekStr).split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return formatUTCDateStr(dt);
};

const ROLE_LABELS = {
  mentor: "Faculty Mentor",
  faculty: "Faculty Mentor",
  admin: "Administrator",
  coordinator: "Administrator",
  student: "Member",
};

export default function WeeklyUpdatesPage() {
  const { user: currentUser } = useAuth();
  const effectiveRole = getEffectiveRole(currentUser);
  const isDirector = effectiveRole === "director";

  const [projects, setProjects] = useState([]);
  const [selectedProjectId, setSelectedProjectId] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [weekStart, setWeekStart] = useState(() => getMondayStr());
  const [weekEnd, setWeekEnd] = useState(() => shiftWeek(getMondayStr(), 6));
  const [allWeeks, setAllWeeks] = useState(
    () => getEffectiveRole(currentUser) === "director",
  );

  const writableProjects = useMemo(
    () => projects.filter((p) => Boolean(p.canWrite)),
    [projects],
  );
  const writableProjectIds = useMemo(
    () => new Set(writableProjects.map((p) => String(p.id))),
    [writableProjects],
  );
  const canWrite =
    !isDirector &&
    (selectedProjectId !== "all"
      ? writableProjectIds.has(String(selectedProjectId))
      : writableProjects.length > 0);

  const [updates, setUpdates] = useState([]);
  const [weekActivities, setWeekActivities] = useState([]);
  const [weekTasks, setWeekTasks] = useState([]);

  const normalizedSearch = searchQuery.trim().toLowerCase();
  const filteredUpdates = useMemo(() => {
    if (!normalizedSearch) return updates;
    return updates.filter((entry) => {
      const mentorNames = Array.isArray(entry.mentors)
        ? entry.mentors.map((m) => m.name).join(" ")
        : entry.mentor?.name || "";
      const haystack = [
        entry.projectTitle,
        entry.teamLeader?.name,
        mentorNames,
        entry.author?.name,
        entry.doneThisWeek,
        entry.plannedNextWeek,
        entry.blockers,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(normalizedSearch);
    });
  }, [updates, normalizedSearch]);

  const filteredWeekTasks = useMemo(() => {
    if (!normalizedSearch) return weekTasks;
    return weekTasks.filter((t) =>
      [t.title, t.projectTitle, t.assigneeName, t.status]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(normalizedSearch),
    );
  }, [weekTasks, normalizedSearch]);

  const filteredWeekActivities = useMemo(() => {
    if (!normalizedSearch) return weekActivities;
    return weekActivities.filter((a) =>
      [a.description, a.projectTitle, a.userName, a.action]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(normalizedSearch),
    );
  }, [weekActivities, normalizedSearch]);

  const [summary, setSummary] = useState({
    weeklyReportCount: 0,
    activityCount: 0,
    tasksCompletedCount: 0,
    tasksTouchedCount: 0,
  });

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const [composerOpen, setComposerOpen] = useState(true);
  const [editingEntry, setEditingEntry] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [confirmDeleteEntry, setConfirmDeleteEntry] = useState(null);
  const [form, setForm] = useState({
    projectId: "",
    doneThisWeek: "",
    plannedNextWeek: "",
    blockers: "",
    completionPct: "",
  });

  const loadWeeklyData = useCallback(async () => {
    try {
      setError("");
      const params = { weekStart };
      if (allWeeks) params.allWeeks = "true";
      if (selectedProjectId !== "all") params.projectId = selectedProjectId;

      const res = await api.get("/weekly-updates", { params });
      const data = res.data || {};
      const listProjects = Array.isArray(data.projects) ? data.projects : [];
      setProjects(listProjects);
      setUpdates(Array.isArray(data.updates) ? data.updates : []);
      setWeekActivities(
        Array.isArray(data.weekActivities) ? data.weekActivities : [],
      );
      setWeekTasks(Array.isArray(data.weekTasks) ? data.weekTasks : []);
      setWeekEnd(data.weekEnd || shiftWeek(weekStart, 6));
      if (data.summary) setSummary(data.summary);

      const writableList = listProjects.filter((p) => Boolean(p.canWrite));
      setForm((prev) => ({
        ...prev,
        projectId:
          prev.projectId &&
          writableList.some((p) => String(p.id) === String(prev.projectId))
            ? prev.projectId
            : selectedProjectId !== "all" &&
                writableList.some(
                  (p) => String(p.id) === String(selectedProjectId),
                )
              ? String(selectedProjectId)
              : writableList[0]?.id
                ? String(writableList[0].id)
                : "",
      }));
    } catch (err) {
      setError(getErrorMessage(err, "Unable to load weekly updates."));
    } finally {
      setLoading(false);
    }
  }, [weekStart, allWeeks, selectedProjectId]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const params = { weekStart };
        if (allWeeks) params.allWeeks = "true";
        if (selectedProjectId !== "all") params.projectId = selectedProjectId;

        const res = await api.get("/weekly-updates", { params });
        if (!active) return;
        const data = res.data || {};
        const listProjects = Array.isArray(data.projects) ? data.projects : [];
        setProjects(listProjects);
        setUpdates(Array.isArray(data.updates) ? data.updates : []);
        setWeekActivities(
          Array.isArray(data.weekActivities) ? data.weekActivities : [],
        );
        setWeekTasks(Array.isArray(data.weekTasks) ? data.weekTasks : []);
        setWeekEnd(data.weekEnd || shiftWeek(weekStart, 6));
        if (data.summary) setSummary(data.summary);

        const writableList = listProjects.filter((p) => Boolean(p.canWrite));
        setForm((prev) => ({
          ...prev,
          projectId:
            prev.projectId &&
            writableList.some((p) => String(p.id) === String(prev.projectId))
              ? prev.projectId
              : selectedProjectId !== "all" &&
                  writableList.some(
                    (p) => String(p.id) === String(selectedProjectId),
                  )
                ? String(selectedProjectId)
                : writableList[0]?.id
                  ? String(writableList[0].id)
                  : "",
        }));
      } catch (err) {
        if (!active) return;
        setError(getErrorMessage(err, "Unable to load weekly updates."));
      } finally {
        if (active) setLoading(false);
      }
    })();

    const onUpdated = () => loadWeeklyData();
    window.addEventListener("collabx_weekly_updates_updated", onUpdated);
    return () => {
      active = false;
      window.removeEventListener("collabx_weekly_updates_updated", onUpdated);
    };
  }, [weekStart, allWeeks, selectedProjectId, loadWeeklyData]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!canWrite || submitting) return;

    const targetPid = editingEntry ? editingEntry.projectId : form.projectId;
    if (!targetPid) {
      setError("Please select a project for this weekly update.");
      return;
    }
    if (!form.doneThisWeek.trim()) {
      setError("Please specify what was done this week.");
      return;
    }

    setSubmitting(true);
    setError("");
    setSuccess("");
    try {
      const pctText = String(form.completionPct ?? "").trim();
      const payload = {
        doneThisWeek: form.doneThisWeek.trim(),
        plannedNextWeek: form.plannedNextWeek.trim(),
        blockers: form.blockers.trim(),
        completionPct: pctText !== "" ? Number(pctText) : null,
        ...(editingEntry ? {} : { weekStart }),
      };

      if (editingEntry) {
        const res = await api.patch(
          `/projects/${targetPid}/weekly-updates/${editingEntry.id}`,
          payload,
        );
        const updatedItem = res.data?.update || res.data?.data || null;
        if (updatedItem) {
          setUpdates((prev) =>
            prev.map((item) =>
              String(item.id) === String(editingEntry.id) ? updatedItem : item,
            ),
          );
        }
        setSuccess(res.data?.message || "Weekly update modified.");
      } else {
        await api.post(`/projects/${targetPid}/weekly-updates`, payload);
        setSuccess("Weekly update submitted.");
      }

      setEditingEntry(null);
      setForm((prev) => ({
        ...prev,
        doneThisWeek: "",
        plannedNextWeek: "",
        blockers: "",
        completionPct: "",
      }));
      await loadWeeklyData();
    } catch (err) {
      setError(getErrorMessage(err, "Unable to save weekly update."));
    } finally {
      setSubmitting(false);
    }
  };

  const handleEdit = (entry) => {
    setError("");
    setSuccess("");
    setEditingEntry(entry);
    setComposerOpen(true);
    setForm({
      projectId: String(entry.projectId || ""),
      doneThisWeek: entry.doneThisWeek || "",
      plannedNextWeek: entry.plannedNextWeek || "",
      blockers: entry.blockers || "",
      completionPct:
        entry.completionPct !== null && entry.completionPct !== undefined
          ? String(entry.completionPct)
          : "",
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleDelete = (entry) => {
    if (!canWrite || deletingId) return;
    setConfirmDeleteEntry(entry);
  };

  const executeDelete = async () => {
    if (!canWrite || !confirmDeleteEntry || deletingId) return;
    const entry = confirmDeleteEntry;
    setDeletingId(entry.id);
    setError("");
    setSuccess("");
    try {
      await api.delete(
        `/projects/${entry.projectId}/weekly-updates/${entry.id}`,
      );
      if (editingEntry?.id === entry.id) setEditingEntry(null);
      setConfirmDeleteEntry(null);
      setSuccess("Weekly update deleted.");
      await loadWeeklyData();
    } catch (err) {
      setConfirmDeleteEntry(null);
      setError(getErrorMessage(err, "Unable to delete weekly update."));
    } finally {
      setDeletingId(null);
    }
  };

  const displayWeekEnd = useMemo(
    () => weekEnd || shiftWeek(weekStart, 6),
    [weekEnd, weekStart],
  );

  return (
    <div className="space-y-5 text-neutral-900 dark:text-white">
      {/* Header & Controls Toolbar */}
      <div className="space-y-4 rounded-2xl border border-black/10 bg-white px-6 py-5 shadow-2xs dark:border-white/12 dark:bg-[#08080A]">
        <div className="flex items-start gap-3.5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-black/10 bg-neutral-50 text-neutral-800 dark:border-white/12 dark:bg-[#101014] dark:text-[#A3E635]">
            <ClipboardList size={20} />
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="text-lg font-extrabold tracking-tight text-neutral-950 dark:text-white">
              Weekly Updates &amp; Progress Digest
            </h1>
            <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
              See everything updated across the entire week — team &amp; mentor
              progress reports plus completed tasks and workspace logs.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-black/8 pt-3.5 dark:border-white/10">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search
                size={13}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search project, leader, mentor..."
                className="w-56 rounded-xl border border-black/10 bg-white py-1.5 pl-8 pr-3 text-xs font-medium text-neutral-900 outline-none focus:border-black/25 dark:border-white/12 dark:bg-[#101014] dark:text-white dark:focus:border-white/25"
              />
            </div>

            <select
              value={selectedProjectId}
              onChange={(e) => {
                const val = e.target.value;
                setSelectedProjectId(val);
                if (val !== "all") {
                  setForm((prev) => ({ ...prev, projectId: val }));
                }
              }}
              className="rounded-xl border border-black/10 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-800 outline-none dark:border-white/12 dark:bg-[#101014] dark:text-white"
            >
              <option value="all">All Projects ({projects.length})</option>
              {projects.map((p) => (
                <option key={p.id} value={String(p.id)}>
                  {p.title}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1 rounded-xl border border-black/10 bg-white p-1 dark:border-white/12 dark:bg-[#101014]">
              <button
                type="button"
                onClick={() => {
                  setAllWeeks(false);
                  setWeekStart((w) => shiftWeek(w, -7));
                }}
                aria-label="Previous week"
                className="cursor-pointer rounded-lg p-1 text-neutral-600 transition hover:bg-neutral-100 hover:text-neutral-950 dark:text-neutral-300 dark:hover:bg-white/10"
              >
                <ChevronLeft size={14} />
              </button>
              <button
                type="button"
                onClick={() => {
                  setAllWeeks(false);
                  setWeekStart(getMondayStr());
                }}
                className={`cursor-pointer rounded-lg px-2.5 py-1 text-xs transition ${
                  !allWeeks
                    ? "border border-[#2E8B63]/30 bg-[#E3F3EB] font-bold text-[#1E6B4B] dark:border-[#A3E635]/35 dark:bg-[#13291E] dark:text-[#A3E635]"
                    : "font-medium text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-white/10"
                }`}
              >
                {formatLocalDate(weekStart)} – {formatLocalDate(displayWeekEnd)}
              </button>
              <button
                type="button"
                onClick={() => {
                  setAllWeeks(false);
                  setWeekStart((w) => shiftWeek(w, 7));
                }}
                aria-label="Next week"
                className="cursor-pointer rounded-lg p-1 text-neutral-600 transition hover:bg-neutral-100 hover:text-neutral-950 dark:text-neutral-300 dark:hover:bg-white/10"
              >
                <ChevronRight size={14} />
              </button>
            </div>

            <button
              type="button"
              onClick={() => setAllWeeks((prev) => !prev)}
              className={`cursor-pointer rounded-xl border px-3 py-1.5 text-xs transition ${
                allWeeks
                  ? "border-[#2E8B63]/30 bg-[#E3F3EB] font-bold text-[#1E6B4B] dark:border-[#A3E635]/35 dark:bg-[#13291E] dark:text-[#A3E635]"
                  : "border-black/10 bg-white font-semibold text-neutral-600 hover:bg-neutral-50 dark:border-white/12 dark:bg-[#101014] dark:text-neutral-300"
              }`}
            >
              {allWeeks ? "Showing All Weeks" : "All Weeks Reports"}
            </button>
          </div>
        </div>
      </div>

      <ErrorAlert message={error} onDismiss={() => setError("")} />
      <SuccessAlert message={success} onDismiss={() => setSuccess("")} />

      {/* Weekly Metrics Summary */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <div className="rounded-2xl border border-black/10 bg-white px-5 py-4 shadow-2xs dark:border-white/12 dark:bg-[#08080A]">
          <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
            Weekly Reports
          </p>
          <p className="mt-1.5 text-2xl font-extrabold text-neutral-950 dark:text-white">
            {summary.weeklyReportCount ?? updates.length}
          </p>
        </div>
        <div className="rounded-2xl border border-black/10 bg-white px-5 py-4 shadow-2xs dark:border-white/12 dark:bg-[#08080A]">
          <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
            Tasks Completed
          </p>
          <p className="mt-1.5 text-2xl font-extrabold text-[#1E6B4B] dark:text-[#A3E635]">
            {summary.tasksCompletedCount ?? 0}
          </p>
        </div>
        <div className="rounded-2xl border border-black/10 bg-white px-5 py-4 shadow-2xs dark:border-white/12 dark:bg-[#08080A]">
          <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
            Tasks Updated
          </p>
          <p className="mt-1.5 text-2xl font-extrabold text-neutral-950 dark:text-white">
            {summary.tasksTouchedCount ?? weekTasks.length}
          </p>
        </div>
        <div className="rounded-2xl border border-black/10 bg-white px-5 py-4 shadow-2xs dark:border-white/12 dark:bg-[#08080A]">
          <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
            Week Activity Logs
          </p>
          <p className="mt-1.5 text-2xl font-extrabold text-neutral-950 dark:text-white">
            {summary.activityCount ?? weekActivities.length}
          </p>
        </div>
      </div>

      {/* Weekly Update Composer */}
      {canWrite && (
        <div className="rounded-2xl border border-black/10 bg-white p-5 shadow-2xs dark:border-white/12 dark:bg-[#08080A]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setComposerOpen((p) => !p)}
              className="inline-flex cursor-pointer items-center gap-1.5 text-sm font-bold text-neutral-950 hover:opacity-80 dark:text-white"
            >
              {composerOpen ? (
                <ChevronDown size={15} />
              ) : (
                <ChevronRight size={15} />
              )}
              <Plus size={14} />
              <span>
                {editingEntry
                  ? "Editing weekly update"
                  : "Post this week's update"}
              </span>
            </button>

            {editingEntry && (
              <button
                type="button"
                onClick={() => {
                  setEditingEntry(null);
                  setForm((prev) => ({
                    ...prev,
                    doneThisWeek: "",
                    plannedNextWeek: "",
                    blockers: "",
                    completionPct: "",
                  }));
                }}
                className="cursor-pointer rounded-xl border border-black/10 px-3 py-1 text-xs font-semibold text-neutral-700 dark:border-white/12 dark:text-neutral-300"
              >
                Cancel edit
              </button>
            )}
          </div>

          {composerOpen && (
            <form onSubmit={handleSubmit} className="mt-4 space-y-4">
              {!editingEntry && (
                <div className="max-w-sm">
                  <label className="mb-1 block text-xs font-semibold text-neutral-700 dark:text-neutral-300">
                    Project *
                  </label>
                  <select
                    required
                    value={form.projectId}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, projectId: e.target.value }))
                    }
                    className={`${portalInputClass} rounded-xl`}
                  >
                    <option value="">Select project...</option>
                    {writableProjects.map((p) => (
                      <option key={p.id} value={String(p.id)}>
                        {p.title}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid gap-4 md:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-neutral-700 dark:text-neutral-300">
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
                    placeholder="Completed deliverables, fixed bugs, tested integration..."
                    className={`${portalInputClass} rounded-xl`}
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-neutral-700 dark:text-neutral-300">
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
                    placeholder="Upcoming sprint tasks, testing milestones..."
                    className={`${portalInputClass} rounded-xl`}
                  />
                </div>
              </div>

              <div className="grid gap-4 md:grid-cols-2 md:items-start">
                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-neutral-700 dark:text-neutral-300">
                    Blockers (anything slowing you down)
                  </label>
                  <textarea
                    rows={2}
                    maxLength={2000}
                    value={form.blockers}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, blockers: e.target.value }))
                    }
                    placeholder="Hardware pending, waiting on mentor review..."
                    className={`${portalInputClass} rounded-xl`}
                  />
                </div>

                <div className="space-y-3">
                  <div>
                    <label className="mb-1.5 block text-xs font-semibold text-neutral-700 dark:text-neutral-300">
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
                      className={`${portalInputClass} rounded-xl`}
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={submitting || !form.doneThisWeek.trim()}
                    className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-[#141A17] px-4 py-2 text-xs font-bold text-white transition hover:bg-neutral-800 disabled:opacity-50 dark:border dark:border-white/15 dark:bg-[#18181D]"
                  >
                    {submitting && (
                      <LoaderCircle size={14} className="animate-spin" />
                    )}
                    <span>
                      {editingEntry ? "Save Updated Entry" : "Submit update"}
                    </span>
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 rounded-2xl border border-black/10 bg-white px-6 py-8 text-xs font-semibold text-neutral-500 dark:border-white/12 dark:bg-[#08080A] dark:text-neutral-400">
          <LoaderCircle size={16} className="animate-spin" />
          <span>Loading weekly updates &amp; digest...</span>
        </div>
      ) : (
        <div className="space-y-5">
          {/* Posted Weekly Reports */}
          <div className="rounded-2xl border border-black/10 bg-white p-5 shadow-2xs dark:border-white/12 dark:bg-[#08080A]">
            <h2 className="text-sm font-extrabold text-neutral-950 dark:text-white">
              Weekly Progress Reports ({filteredUpdates.length})
            </h2>
            {filteredUpdates.length === 0 ? (
              <p className="mt-1.5 text-xs text-neutral-500 dark:text-neutral-400">
                {normalizedSearch
                  ? "No weekly update reports match your search filter."
                  : "No weekly update reports posted for this period yet."}
              </p>
            ) : (
              <div className="mt-4 space-y-3">
                {filteredUpdates.map((entry) => {
                  const rawRole = String(
                    entry.author?.role || "student",
                  ).toLowerCase();
                  const roleLabel = entry.isTeamLeader
                    ? "Team Leader"
                    : ROLE_LABELS[rawRole] || "Member";
                  const mentorNames =
                    Array.isArray(entry.mentors) && entry.mentors.length > 0
                      ? entry.mentors.map((m) => m.name).join(", ")
                      : entry.mentor?.name || "";
                  return (
                    <div
                      key={entry.id}
                      className="rounded-xl border border-black/10 bg-neutral-50/70 p-4 dark:border-white/10 dark:bg-[#101014]"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-black/10 bg-white text-[11px] font-bold dark:border-white/12 dark:bg-[#08080A]">
                            {getInitials(entry.author?.name || "M")}
                          </div>
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-xs font-bold text-neutral-950 dark:text-white">
                                {entry.author?.name || "Member"}
                              </span>
                              <span className="text-[11px] text-neutral-500 dark:text-neutral-400">
                                · {roleLabel} · {entry.projectTitle}
                              </span>
                              {entry.weekStart && (
                                <span className="text-[11px] text-neutral-500 dark:text-neutral-400">
                                  · Week of {formatLocalDate(entry.weekStart)}
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-neutral-500 dark:text-neutral-400">
                              <span>
                                {formatRelativeTimeLocal(entry.createdAt)}
                              </span>
                              {entry.teamLeader?.name && (
                                <span>
                                  Leader:{" "}
                                  <strong className="font-semibold text-neutral-700 dark:text-neutral-200">
                                    {entry.teamLeader.name}
                                  </strong>
                                </span>
                              )}
                              <span>
                                Mentor:{" "}
                                <strong className="font-semibold text-neutral-700 dark:text-neutral-200">
                                  {mentorNames || "Unassigned"}
                                </strong>
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          {entry.completionPct !== null &&
                            entry.completionPct !== undefined && (
                              <span className="inline-flex items-center gap-1 rounded-md border border-black/10 bg-white px-2 py-0.5 text-[11px] font-bold text-[#1E6B4B] dark:border-white/12 dark:bg-[#08080A] dark:text-[#A3E635]">
                                <TrendingUp size={11} />
                                {entry.completionPct}%
                              </span>
                            )}
                          {!isDirector &&
                            writableProjectIds.has(String(entry.projectId)) && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleEdit(entry)}
                                  className="cursor-pointer rounded-lg border border-black/10 bg-white p-1.5 text-neutral-600 hover:bg-neutral-100 dark:border-white/12 dark:bg-[#08080A] dark:text-neutral-300"
                                >
                                  <Edit2 size={12} />
                                </button>
                                <button
                                  type="button"
                                  disabled={deletingId === entry.id}
                                  onClick={() => handleDelete(entry)}
                                  className="cursor-pointer rounded-lg border border-rose-200 bg-rose-50/70 p-1.5 text-rose-600 hover:bg-rose-100/70 dark:border-rose-900/40 dark:bg-rose-950/25 dark:text-rose-400"
                                >
                                  <Trash2 size={12} />
                                </button>
                              </>
                            )}
                        </div>
                      </div>

                      <div className="mt-3 grid gap-3 sm:grid-cols-2">
                        <div className="rounded-xl border border-black/8 bg-white p-3 dark:border-white/8 dark:bg-[#08080A]">
                          <p className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-neutral-500">
                            <CheckCircle2
                              size={11}
                              className="text-[#1E6B4B] dark:text-[#A3E635]"
                            />
                            Done this week
                          </p>
                          <p className="mt-1 whitespace-pre-wrap text-xs">
                            {entry.doneThisWeek}
                          </p>
                        </div>
                        {entry.plannedNextWeek && (
                          <div className="rounded-xl border border-black/8 bg-white p-3 dark:border-white/8 dark:bg-[#08080A]">
                            <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-500">
                              Planned next week
                            </p>
                            <p className="mt-1 whitespace-pre-wrap text-xs">
                              {entry.plannedNextWeek}
                            </p>
                          </div>
                        )}
                      </div>

                      {entry.blockers && (
                        <div className="mt-2.5 rounded-xl border border-amber-200 bg-amber-50/70 p-2.5 text-xs dark:border-amber-900/40 dark:bg-amber-950/20">
                          <span className="inline-flex items-center gap-1 font-bold text-amber-800 dark:text-amber-300">
                            <AlertTriangle size={11} /> Blockers:{" "}
                          </span>
                          <span className="text-amber-950 dark:text-amber-100">
                            {entry.blockers}
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Whole-Week Digest */}
          <div className="grid gap-5 lg:grid-cols-2">
            <div className="rounded-2xl border border-black/10 bg-white p-5 shadow-2xs dark:border-white/12 dark:bg-[#08080A]">
              <h2 className="text-sm font-extrabold text-neutral-950 dark:text-white">
                Tasks Updated This Week ({filteredWeekTasks.length})
              </h2>
              {filteredWeekTasks.length === 0 ? (
                <p className="mt-1.5 text-xs text-neutral-500 dark:text-neutral-400">
                  No tasks created or updated in this week window.
                </p>
              ) : (
                <div className="mt-3 max-h-[420px] divide-y divide-black/10 overflow-y-auto pr-1 dark:divide-white/10">
                  {filteredWeekTasks.map((t) => (
                    <div key={t.id} className="py-2.5 first:pt-0 last:pb-0">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-bold">{t.title}</p>
                        <span className="text-[11px] font-semibold text-neutral-500 dark:text-neutral-400">
                          {t.status}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-neutral-500 dark:text-neutral-400">
                        {t.projectTitle} · {t.assigneeName} ·{" "}
                        {formatRelativeTimeLocal(t.updatedAt)}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-2xl border border-black/10 bg-white p-5 shadow-2xs dark:border-white/12 dark:bg-[#08080A]">
              <h2 className="flex items-center gap-2 text-sm font-extrabold text-neutral-950 dark:text-white">
                <Activity size={15} />
                <span>
                  All Project Logs This Week ({filteredWeekActivities.length})
                </span>
              </h2>
              {filteredWeekActivities.length === 0 ? (
                <p className="mt-1.5 text-xs text-neutral-500 dark:text-neutral-400">
                  No workspace activity logged during this week.
                </p>
              ) : (
                <div className="mt-3 max-h-[420px] divide-y divide-black/10 overflow-y-auto pr-1 dark:divide-white/10">
                  {filteredWeekActivities.map((act) => (
                    <div
                      key={act.id}
                      className="flex items-start justify-between gap-2 py-2.5 first:pt-0 last:pb-0"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold">
                          {act.description}
                        </p>
                        <p className="mt-0.5 text-[11px] text-neutral-500 dark:text-neutral-400">
                          {act.projectTitle} · {act.userName} · {act.action}
                        </p>
                      </div>
                      <span className="shrink-0 text-[11px] text-neutral-500">
                        {formatRelativeTimeLocal(act.createdAt)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirmDeleteEntry)}
        onClose={() => !deletingId && setConfirmDeleteEntry(null)}
        onConfirm={executeDelete}
        busy={Boolean(deletingId)}
        tone="danger"
        title="Delete Weekly Update"
        confirmLabel="Delete Update"
        message="Delete this weekly update entry? This action cannot be undone."
      />
    </div>
  );
}