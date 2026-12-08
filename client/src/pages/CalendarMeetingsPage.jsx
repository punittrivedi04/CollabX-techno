import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Calendar,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  Edit2,
  ExternalLink,
  LoaderCircle,
  MapPin,
  Plus,
  Trash2,
  Video,
} from "lucide-react";

import api from "../services/api";
import { useAuth } from "../context/AuthContext";
import {
  formatLocalDate,
  formatLocalDateTime,
  parseTimestamp,
} from "../utils/formatTime";
import {
  getErrorMessage,
  isCompletedTaskStatus,
  isValidHttpUrl,
} from "../utils/portalHelpers";
import { getEffectiveRole } from "../utils/roles";
import {
  ConfirmDialog,
  ErrorAlert,
  Modal,
  SuccessAlert,
  portalPrimaryBtnClass,
  portalSecondaryBtnClass,
} from "../components/portal/PortalUI";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const toDayKey = (date) => {
  if (!date || Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
};

const toTimeInputValue = (date) => {
  if (!date || Number.isNaN(date.getTime())) return "10:00";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
  return parts.startsWith("24:") ? `00:${parts.slice(3)}` : parts;
};

const TYPE_STYLES = {
  meeting: {
    label: "Meeting",
    dot: "bg-sky-600 dark:bg-sky-400",
    badge:
      "border-sky-200/80 bg-sky-50/80 text-sky-800 dark:border-sky-900/50 dark:bg-sky-950/40 dark:text-sky-300",
  },
  deadline: {
    label: "Deadline",
    dot: "bg-rose-600 dark:bg-rose-400",
    badge:
      "border-rose-200/80 bg-rose-50/80 text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300",
  },
  milestone: {
    label: "Milestone",
    dot: "bg-violet-600 dark:bg-violet-400",
    badge:
      "border-violet-200/80 bg-violet-50/80 text-violet-700 dark:border-violet-900/50 dark:bg-violet-950/40 dark:text-violet-300",
  },
  task: {
    label: "Task due",
    dot: "bg-neutral-500 dark:bg-neutral-400",
    badge:
      "border-black/10 bg-neutral-100 text-neutral-700 dark:border-white/15 dark:bg-[#101014] dark:text-neutral-300",
  },
};

export default function CalendarMeetingsPage() {
  const { user: currentUser } = useAuth();
  const effectiveRole = getEffectiveRole(currentUser);
  const isDirector = effectiveRole === "director";

  const [projects, setProjects] = useState([]);
  const [selectedProjectId, setSelectedProjectId] = useState("all");
  const [meetings, setMeetings] = useState([]);
  const [projectDeadlines, setProjectDeadlines] = useState([]);
  const [taskDeadlines, setTaskDeadlines] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const writableProjects = useMemo(
    () => projects.filter((p) => Boolean(p.canWrite)),
    [projects],
  );
  const writableProjectIds = useMemo(
    () => new Set(writableProjects.map((p) => String(p.id))),
    [writableProjects],
  );
  const canSchedule =
    !isDirector &&
    (selectedProjectId !== "all"
      ? writableProjectIds.has(String(selectedProjectId))
      : writableProjects.length > 0);

  const [nowTick] = useState(() => new Date());
  const todayKey = useMemo(() => toDayKey(nowTick), [nowTick]);

  const [viewMonth, setViewMonth] = useState(
    () => new Date(nowTick.getFullYear(), nowTick.getMonth(), 1),
  );
  const [selectedDayKey, setSelectedDayKey] = useState(() =>
    toDayKey(new Date()),
  );
  const [meetingsTab, setMeetingsTab] = useState("upcoming");

  const [showModal, setShowModal] = useState(false);
  const [editingMeeting, setEditingMeeting] = useState(null);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [confirmDeleteMeeting, setConfirmDeleteMeeting] = useState(null);
  const [modalError, setModalError] = useState("");
  const [form, setForm] = useState({
    projectId: "",
    title: "",
    meetingType: "meeting",
    date: toDayKey(new Date()),
    time: "10:00",
    durationMinutes: 30,
    meetingLink: "",
    location: "",
    description: "",
  });

  const loadCalendar = useCallback(async () => {
    try {
      setError("");
      const params =
        selectedProjectId !== "all" ? { projectId: selectedProjectId } : {};
      const res = await api.get("/meetings", { params });
      const data = res.data || {};
      setMeetings(Array.isArray(data.meetings) ? data.meetings : []);
      setProjectDeadlines(
        Array.isArray(data.projectDeadlines) ? data.projectDeadlines : [],
      );
      setTaskDeadlines(
        Array.isArray(data.taskDeadlines) ? data.taskDeadlines : [],
      );
      setProjects(Array.isArray(data.projects) ? data.projects : []);
    } catch (err) {
      setError(getErrorMessage(err, "Unable to load calendar & meetings."));
    } finally {
      setLoading(false);
    }
  }, [selectedProjectId]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const params =
          selectedProjectId !== "all" ? { projectId: selectedProjectId } : {};
        const res = await api.get("/meetings", { params });
        if (!active) return;
        const data = res.data || {};
        setMeetings(Array.isArray(data.meetings) ? data.meetings : []);
        setProjectDeadlines(
          Array.isArray(data.projectDeadlines) ? data.projectDeadlines : [],
        );
        setTaskDeadlines(
          Array.isArray(data.taskDeadlines) ? data.taskDeadlines : [],
        );
        setProjects(Array.isArray(data.projects) ? data.projects : []);
      } catch (err) {
        if (!active) return;
        setError(getErrorMessage(err, "Unable to load calendar & meetings."));
      } finally {
        if (active) setLoading(false);
      }
    })();

    const onUpdated = () => loadCalendar();
    window.addEventListener("collabx_meetings_updated", onUpdated);
    return () => {
      active = false;
      window.removeEventListener("collabx_meetings_updated", onUpdated);
    };
  }, [selectedProjectId, loadCalendar]);

  const itemsByDay = useMemo(() => {
    const map = new Map();
    const pushItem = (dayKey, item) => {
      if (!dayKey) return;
      if (!map.has(dayKey)) map.set(dayKey, []);
      map.get(dayKey).push(item);
    };

    for (const m of meetings) {
      const dt = parseTimestamp(m.scheduledAt);
      if (!dt) continue;
      pushItem(toDayKey(dt), {
        kind: m.meetingType || "meeting",
        id: `mtg-${m.id}`,
        title: m.title,
        projectTitle: m.projectTitle,
        description: m.description,
        durationMinutes: m.durationMinutes,
        meetingLink: m.meetingLink,
        location: m.location,
        timeLabel: formatLocalDateTime(m.scheduledAt),
      });
    }

    for (const p of projectDeadlines) {
      const dl = parseTimestamp(p.deadline);
      if (!dl) continue;
      pushItem(toDayKey(dl), {
        kind: "deadline",
        id: `proj-dl-${p.id}`,
        title: `Deadline: ${p.title}`,
        projectTitle: p.title,
        timeLabel: formatLocalDate(dl),
      });
    }

    for (const t of taskDeadlines) {
      if (isCompletedTaskStatus(t.status)) continue;
      const td = parseTimestamp(t.dueDate);
      if (!td) continue;
      pushItem(toDayKey(td), {
        kind: "task",
        id: `task-${t.id}`,
        title: `Task Due: ${t.title}`,
        projectTitle: t.projectTitle,
        description: `Assigned to ${t.assignedToName || "Unassigned"} · ${t.status || "Todo"}`,
        timeLabel: formatLocalDate(td),
      });
    }

    return map;
  }, [meetings, projectDeadlines, taskDeadlines]);

  const { upcomingMeetings, pastMeetings, nextUpMeeting } = useMemo(() => {
    const nowMs = nowTick.getTime();
    const upcoming = [];
    const past = [];
    for (const m of meetings) {
      const dt = parseTimestamp(m.scheduledAt);
      const ms = dt ? dt.getTime() : 0;
      if (ms >= nowMs - 5 * 60 * 1000) upcoming.push(m);
      else past.push(m);
    }
    upcoming.sort(
      (a, b) =>
        (parseTimestamp(a.scheduledAt)?.getTime() || 0) -
        (parseTimestamp(b.scheduledAt)?.getTime() || 0),
    );
    past.sort(
      (a, b) =>
        (parseTimestamp(b.scheduledAt)?.getTime() || 0) -
        (parseTimestamp(a.scheduledAt)?.getTime() || 0),
    );
    return {
      upcomingMeetings: upcoming,
      pastMeetings: past,
      nextUpMeeting: upcoming[0] || null,
    };
  }, [meetings, nowTick]);

  const calendarDays = useMemo(() => {
    const year = viewMonth.getFullYear();
    const month = viewMonth.getMonth();
    const firstOfMonth = new Date(year, month, 1);
    const monOffset = (firstOfMonth.getDay() + 6) % 7;
    const startDate = new Date(year, month, 1 - monOffset);

    const cells = [];
    for (let i = 0; i < 42; i += 1) {
      const d = new Date(startDate);
      d.setDate(startDate.getDate() + i);
      const key = toDayKey(d);
      cells.push({
        date: d,
        key,
        inCurrentMonth: d.getMonth() === month,
        isToday: key === todayKey,
        items: itemsByDay.get(key) || [],
      });
    }
    return cells;
  }, [viewMonth, todayKey, itemsByDay]);

  const selectedDateObj = useMemo(
    () => parseTimestamp(selectedDayKey) || new Date(),
    [selectedDayKey],
  );
  const selectedDayItems = itemsByDay.get(selectedDayKey) || [];

  const openScheduleModal = (
    prefillDateKey = selectedDayKey,
    meetingToEdit = null,
  ) => {
    if (!canSchedule) return;
    setModalError("");
    if (meetingToEdit) {
      const dt = parseTimestamp(meetingToEdit.scheduledAt) || new Date();
      setEditingMeeting(meetingToEdit);
      setForm({
        projectId: String(meetingToEdit.projectId || ""),
        title: meetingToEdit.title || "",
        meetingType: meetingToEdit.meetingType || "meeting",
        date: toDayKey(dt),
        time: toTimeInputValue(dt),
        durationMinutes: meetingToEdit.durationMinutes || 30,
        meetingLink: meetingToEdit.meetingLink || "",
        location: meetingToEdit.location || "",
        description: meetingToEdit.description || "",
      });
    } else {
      const defaultPid =
        selectedProjectId !== "all" &&
        writableProjectIds.has(String(selectedProjectId))
          ? String(selectedProjectId)
          : writableProjects[0]?.id
            ? String(writableProjects[0].id)
            : "";
      setEditingMeeting(null);
      setForm({
        projectId: defaultPid,
        title: "",
        meetingType: "meeting",
        date: prefillDateKey || todayKey,
        time: "10:00",
        durationMinutes: 30,
        meetingLink: "",
        location: "",
        description: "",
      });
    }
    setShowModal(true);
  };

  const handleSaveMeeting = async (e) => {
    e.preventDefault();
    if (!canSchedule || saving) return;

    const targetProjectId = editingMeeting
      ? editingMeeting.projectId
      : form.projectId;
    if (!targetProjectId) {
      setModalError("Please select a project.");
      return;
    }
    if (!form.title.trim()) {
      setModalError("Meeting title is required.");
      return;
    }

    const timePart = String(form.time || "10:00").trim().slice(0, 5);
    const scheduledLocal = parseTimestamp(`${form.date}T${timePart}:00+05:30`);
    if (!scheduledLocal || Number.isNaN(scheduledLocal.getTime())) {
      setModalError("Valid date and time required.");
      return;
    }

    setSaving(true);
    setModalError("");
    setSuccess("");
    try {
      const payload = {
        title: form.title.trim(),
        meetingType: form.meetingType,
        scheduledAt: scheduledLocal.toISOString(),
        durationMinutes: Number(form.durationMinutes) || 30,
        meetingLink: form.meetingLink.trim(),
        location: form.location.trim(),
        description: form.description.trim(),
      };

      if (editingMeeting) {
        await api.patch(
          `/projects/${targetProjectId}/meetings/${editingMeeting.id}`,
          payload,
        );
        setSuccess("Meeting updated successfully.");
      } else {
        await api.post(`/projects/${targetProjectId}/meetings`, payload);
        setSuccess("Meeting scheduled and team notified.");
      }

      setSelectedDayKey(form.date);
      setShowModal(false);
      await loadCalendar();
    } catch (err) {
      setModalError(getErrorMessage(err, "Unable to save meeting."));
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteMeeting = (meeting) => {
    if (!canSchedule || deletingId) return;
    setConfirmDeleteMeeting(meeting);
  };

  const executeDeleteMeeting = async () => {
    if (!canSchedule || !confirmDeleteMeeting || deletingId) return;
    const meeting = confirmDeleteMeeting;
    setDeletingId(meeting.id);
    setError("");
    setSuccess("");
    try {
      await api.delete(
        `/projects/${meeting.projectId}/meetings/${meeting.id}`,
      );
      setConfirmDeleteMeeting(null);
      setSuccess("Meeting cancelled.");
      await loadCalendar();
    } catch (err) {
      setConfirmDeleteMeeting(null);
      setError(getErrorMessage(err, "Unable to cancel meeting."));
    } finally {
      setDeletingId(null);
    }
  };

  const monthTitle = viewMonth.toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
  });
  const selectedWeekdayLabel = selectedDateObj.toLocaleDateString("en-US", {
    timeZone: "Asia/Kolkata",
    weekday: "long",
  });
  const selectedDateLabel = selectedDateObj.toLocaleDateString("en-US", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  const activeMeetingsList =
    meetingsTab === "upcoming" ? upcomingMeetings : pastMeetings;

  return (
    <div className="space-y-5 text-neutral-900 dark:text-white">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 rounded-2xl border border-black/10 bg-white px-6 py-5 shadow-2xs sm:flex-row sm:items-center dark:border-white/12 dark:bg-[#08080A]">
        <div className="flex items-start gap-3.5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-black/10 bg-neutral-50 text-neutral-800 dark:border-white/12 dark:bg-[#101014] dark:text-[#A3E635]">
            <CalendarDays size={20} />
          </div>
          <div>
            <h1 className="text-lg font-extrabold tracking-tight text-neutral-950 dark:text-white">
              Calendar &amp; Meetings
            </h1>
            <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
              Dedicated schedule across your projects. Whole team, mentors, and
              project manager are notified of new meetings, 24h and 1h before
              start.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={selectedProjectId}
            onChange={(e) => setSelectedProjectId(e.target.value)}
            className="rounded-xl border border-black/10 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-800 outline-none dark:border-white/12 dark:bg-[#101014] dark:text-white"
          >
            <option value="all">All Projects ({projects.length})</option>
            {projects.map((p) => (
              <option key={p.id} value={String(p.id)}>
                {p.title}
              </option>
            ))}
          </select>

          {canSchedule && (
            <button
              type="button"
              onClick={() => openScheduleModal(selectedDayKey)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-[#141A17] px-3.5 py-1.5 text-xs font-bold text-white transition hover:bg-neutral-800 dark:border dark:border-white/15 dark:bg-[#18181D]"
            >
              <Plus size={14} />
              <span>Schedule Meeting</span>
            </button>
          )}
        </div>
      </div>

      <ErrorAlert message={error} onDismiss={() => setError("")} />
      <SuccessAlert message={success} onDismiss={() => setSuccess("")} />

      {loading ? (
        <div className="flex items-center gap-2 rounded-2xl border border-black/10 bg-white px-6 py-8 text-xs font-semibold text-neutral-500 dark:border-white/12 dark:bg-[#08080A] dark:text-neutral-400">
          <LoaderCircle size={16} className="animate-spin" />
          <span>Loading calendar &amp; meetings...</span>
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[1.45fr_1fr]">
          {/* Monthly Grid */}
          <div className="rounded-2xl border border-black/10 bg-white p-5 shadow-2xs dark:border-white/12 dark:bg-[#08080A]">
            <div className="mb-4 flex items-center justify-between gap-2">
              <h2 className="text-base font-extrabold text-neutral-950 dark:text-white">
                {monthTitle}
              </h2>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    setViewMonth(
                      (m) => new Date(m.getFullYear(), m.getMonth() - 1, 1),
                    )
                  }
                  className="cursor-pointer rounded-xl border border-black/10 bg-white p-1.5 text-neutral-600 transition hover:bg-neutral-50 hover:text-neutral-950 dark:border-white/12 dark:bg-[#101014] dark:text-neutral-300"
                >
                  <ChevronLeft size={14} />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const t = new Date();
                    setViewMonth(new Date(t.getFullYear(), t.getMonth(), 1));
                    setSelectedDayKey(toDayKey(t));
                  }}
                  className="cursor-pointer rounded-xl border border-black/10 bg-white px-3 py-1 text-xs font-semibold text-neutral-800 transition hover:bg-neutral-50 dark:border-white/12 dark:bg-[#101014] dark:text-neutral-200"
                >
                  Today
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setViewMonth(
                      (m) => new Date(m.getFullYear(), m.getMonth() + 1, 1),
                    )
                  }
                  className="cursor-pointer rounded-xl border border-black/10 bg-white p-1.5 text-neutral-600 transition hover:bg-neutral-50 hover:text-neutral-950 dark:border-white/12 dark:bg-[#101014] dark:text-neutral-300"
                >
                  <ChevronRight size={14} />
                </button>
              </div>
            </div>

            <div className="overflow-hidden rounded-xl border border-black/10 dark:border-white/10">
              <div className="grid grid-cols-7 border-b border-black/10 bg-neutral-50/70 dark:border-white/10 dark:bg-[#101014]">
                {WEEKDAYS.map((day) => (
                  <div
                    key={day}
                    className="py-2 text-center text-[11px] font-bold text-neutral-500 dark:text-neutral-400"
                  >
                    {day}
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-7">
                {calendarDays.map((cell) => {
                  const hasMeeting = cell.items.some((item) =>
                    String(item.id).startsWith("mtg-"),
                  );
                  const isSelected = cell.key === selectedDayKey;
                  const distinctKinds = Array.from(
                    new Set(cell.items.map((item) => item.kind)),
                  ).slice(0, 4);

                  return (
                    <button
                      key={cell.key}
                      type="button"
                      onClick={() => setSelectedDayKey(cell.key)}
                      onDoubleClick={() => {
                        if (canSchedule) openScheduleModal(cell.key);
                      }}
                      className={`relative flex min-h-[68px] cursor-pointer flex-col items-start justify-between border-b border-r border-black/8 p-2 text-left transition dark:border-white/8 ${
                        hasMeeting
                          ? cell.inCurrentMonth
                            ? "bg-emerald-50/75 text-neutral-950 ring-1 ring-inset ring-emerald-600/25 hover:bg-emerald-50 dark:bg-[#13291E]/75 dark:text-[#DCFCE7] dark:ring-[#A3E635]/40 dark:hover:bg-[#193527]"
                            : "bg-emerald-50/40 text-emerald-900/70 hover:bg-emerald-50/60 dark:bg-[#13291E]/40 dark:text-[#6EE7B7]/65"
                          : !cell.inCurrentMonth
                            ? "bg-neutral-50/60 text-neutral-400 dark:bg-[#090B0A] dark:text-neutral-600"
                            : isSelected
                              ? "bg-neutral-100/80 text-neutral-950 dark:bg-[#14141A] dark:text-white"
                              : "bg-white text-neutral-900 hover:bg-neutral-50/80 dark:bg-[#08080A] dark:text-neutral-100 dark:hover:bg-[#101014]"
                      }`}
                    >
                      <span
                        className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold ${
                          hasMeeting
                            ? cell.inCurrentMonth
                              ? "bg-[#1E6B4B] text-white dark:bg-[#A3E635] dark:text-[#090D0B]"
                              : "bg-[#1E6B4B]/70 text-white dark:bg-[#A3E635]/70 dark:text-[#090D0B]"
                            : cell.isToday
                              ? "border border-black/15 bg-neutral-100 text-neutral-950 dark:border-white/20 dark:bg-white dark:text-neutral-950"
                              : ""
                        }`}
                      >
                        {cell.date.getDate()}
                      </span>

                      {distinctKinds.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1 pt-1">
                          {distinctKinds.map((kind) => (
                            <span
                              key={kind}
                              className={`h-1.5 w-1.5 rounded-full ${
                                (TYPE_STYLES[kind] || TYPE_STYLES.meeting).dot
                              }`}
                            />
                          ))}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-neutral-500 dark:text-neutral-400">
              <div className="flex flex-wrap items-center gap-3">
                {Object.entries(TYPE_STYLES).map(([key, cfg]) => (
                  <span key={key} className="inline-flex items-center gap-1.5">
                    <span className={`h-2 w-2 rounded-full ${cfg.dot}`} />
                    <span>{cfg.label}</span>
                  </span>
                ))}
              </div>
              {canSchedule && (
                <span>Tip: double-click a day to schedule on it</span>
              )}
            </div>
          </div>

          {/* Right Panels */}
          <div className="space-y-4">
            {/* Next Up */}
            <div className="rounded-2xl border border-black/10 bg-white p-4 shadow-2xs dark:border-white/12 dark:bg-[#08080A]">
              <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                Next Up
              </p>
              {nextUpMeeting ? (
                <div className="mt-1.5 space-y-1">
                  <p className="text-sm font-extrabold text-neutral-950 dark:text-white">
                    {nextUpMeeting.title}
                  </p>
                  <p className="text-xs font-medium text-neutral-600 dark:text-neutral-300">
                    {nextUpMeeting.projectTitle}
                  </p>
                  <p className="flex flex-wrap items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400">
                    <Clock size={12} />
                    <span>{formatLocalDateTime(nextUpMeeting.scheduledAt)}</span>
                    <span>· {nextUpMeeting.durationMinutes}m</span>
                  </p>
                  {isValidHttpUrl(nextUpMeeting.meetingLink) && (
                    <a
                      href={nextUpMeeting.meetingLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-1.5 inline-flex items-center gap-1 rounded-lg border border-black/10 bg-neutral-50 px-2.5 py-1 text-[11px] font-bold text-neutral-900 hover:bg-neutral-100 dark:border-white/12 dark:bg-[#101014] dark:text-white"
                    >
                      <Video size={12} />
                      <span>Join Meeting</span>
                      <ExternalLink size={11} />
                    </a>
                  )}
                </div>
              ) : (
                <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                  Nothing scheduled yet.
                </p>
              )}
            </div>

            {/* Selected Day */}
            <div className="rounded-2xl border border-black/10 bg-white p-4 shadow-2xs dark:border-white/12 dark:bg-[#08080A]">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-sm font-extrabold text-neutral-950 dark:text-white">
                    {selectedWeekdayLabel}
                  </p>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    {selectedDateLabel}
                    {selectedDayKey === todayKey ? " · today" : ""}
                  </p>
                </div>

                {canSchedule && (
                  <button
                    type="button"
                    onClick={() => openScheduleModal(selectedDayKey)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-xl border border-black/10 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-800 transition hover:bg-neutral-50 dark:border-white/12 dark:bg-[#101014] dark:text-white"
                  >
                    <Plus size={13} />
                    <span>Schedule</span>
                  </button>
                )}
              </div>

              <div className="mt-3 space-y-2">
                {selectedDayItems.length === 0 ? (
                  <p className="py-3 text-center text-xs text-neutral-500 dark:text-neutral-400">
                    Nothing on this day.
                  </p>
                ) : (
                  selectedDayItems.map((item) => {
                    const style = TYPE_STYLES[item.kind] || TYPE_STYLES.meeting;
                    return (
                      <div
                        key={item.id}
                        className="rounded-xl border border-black/8 bg-neutral-50/70 p-2.5 text-xs dark:border-white/10 dark:bg-[#101014]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-neutral-950 dark:text-white">
                            {item.title}
                          </span>
                          <span
                            className={`shrink-0 rounded-md border px-2 py-0.5 text-[10px] font-semibold ${style.badge}`}
                          >
                            {style.label}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-neutral-500 dark:text-neutral-400">
                          {item.projectTitle ? `${item.projectTitle} · ` : ""}
                          {item.timeLabel}
                        </p>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Meetings Card */}
            <div className="rounded-2xl border border-black/10 bg-white p-4 shadow-2xs dark:border-white/12 dark:bg-[#08080A]">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-extrabold text-neutral-950 dark:text-white">
                  Meetings
                </h3>

                <div className="inline-flex rounded-xl border border-black/10 bg-neutral-50/70 p-0.5 dark:border-white/10 dark:bg-[#101014]">
                  <button
                    type="button"
                    onClick={() => setMeetingsTab("upcoming")}
                    className={`cursor-pointer rounded-lg px-2.5 py-1 text-[11px] transition ${
                      meetingsTab === "upcoming"
                        ? "bg-[#141A17] font-bold text-white dark:bg-white dark:text-neutral-950"
                        : "font-medium text-neutral-600 dark:text-neutral-300"
                    }`}
                  >
                    Upcoming ({upcomingMeetings.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setMeetingsTab("past")}
                    className={`cursor-pointer rounded-lg px-2.5 py-1 text-[11px] transition ${
                      meetingsTab === "past"
                        ? "bg-[#141A17] font-bold text-white dark:bg-white dark:text-neutral-950"
                        : "font-medium text-neutral-600 dark:text-neutral-300"
                    }`}
                  >
                    Past ({pastMeetings.length})
                  </button>
                </div>
              </div>

              <div className="mt-3 max-h-[300px] space-y-2 overflow-y-auto pr-0.5">
                {activeMeetingsList.length === 0 ? (
                  <p className="py-4 text-center text-xs text-neutral-500 dark:text-neutral-400">
                    {meetingsTab === "upcoming"
                      ? "Nothing coming up."
                      : "No past meetings."}
                  </p>
                ) : (
                  activeMeetingsList.map((m) => {
                    const style =
                      TYPE_STYLES[m.meetingType] || TYPE_STYLES.meeting;
                    return (
                      <div
                        key={m.id}
                        className="rounded-xl border border-black/8 bg-neutral-50/70 p-3 text-xs dark:border-white/10 dark:bg-[#101014]"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-bold text-neutral-950 dark:text-white">
                                {m.title}
                              </span>
                              <span
                                className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${style.badge}`}
                              >
                                {style.label}
                              </span>
                            </div>
                            <p className="mt-0.5 text-[11px] font-semibold text-neutral-600 dark:text-neutral-300">
                              {m.projectTitle}
                            </p>
                            <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-neutral-500 dark:text-neutral-400">
                              <Calendar size={11} />
                              <span>{formatLocalDateTime(m.scheduledAt)}</span>
                              <span>· {m.durationMinutes}m</span>
                              {m.createdBy?.name && (
                                <span>· By {m.createdBy.name}</span>
                              )}
                            </p>
                          </div>

                          {!isDirector &&
                            writableProjectIds.has(String(m.projectId)) && (
                              <div className="flex shrink-0 items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => openScheduleModal(null, m)}
                                  className="cursor-pointer rounded-lg border border-black/10 bg-white p-1 text-neutral-600 hover:text-neutral-950 dark:border-white/15 dark:bg-[#08080A] dark:text-neutral-300"
                                >
                                  <Edit2 size={11} />
                                </button>
                                <button
                                  type="button"
                                  disabled={deletingId === m.id}
                                  onClick={() => handleDeleteMeeting(m)}
                                  className="cursor-pointer rounded-lg border border-rose-200 bg-rose-50/70 p-1 text-rose-600 hover:bg-rose-100 disabled:opacity-50 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-400"
                                >
                                  <Trash2 size={11} />
                                </button>
                              </div>
                            )}
                        </div>

                        {m.description && (
                          <p className="mt-1.5 text-[11px] text-neutral-600 dark:text-neutral-300">
                            {m.description}
                          </p>
                        )}

                        <div className="mt-1.5 flex flex-wrap items-center gap-2">
                          {isValidHttpUrl(m.meetingLink) && (
                            <a
                              href={m.meetingLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 font-bold text-[#1E6B4B] hover:underline dark:text-[#A3E635]"
                            >
                              <Video size={11} />
                              <span>Join Link</span>
                              <ExternalLink size={10} />
                            </a>
                          )}
                          {m.location && (
                            <span className="inline-flex items-center gap-1 text-[11px] text-neutral-500 dark:text-neutral-400">
                              <MapPin size={11} />
                              <span>{m.location}</span>
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <Modal
        open={showModal}
        onClose={() => !saving && setShowModal(false)}
        title={
          editingMeeting ? "Edit Scheduled Meeting" : "Schedule Project Meeting"
        }
        description="The whole team and project managers are notified immediately."
        footer={
          <>
            <button
              type="button"
              onClick={() => setShowModal(false)}
              disabled={saving}
              className={`${portalSecondaryBtnClass} rounded-xl`}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="standalone-schedule-meeting-form"
              disabled={saving || !form.title.trim()}
              className={`${portalPrimaryBtnClass} rounded-xl`}
            >
              {saving
                ? "Saving..."
                : editingMeeting
                  ? "Save Changes"
                  : "Schedule Meeting"}
            </button>
          </>
        }
      >
        <form
          id="standalone-schedule-meeting-form"
          onSubmit={handleSaveMeeting}
          className="space-y-4"
        >
          {modalError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-300">
              {modalError}
            </div>
          )}

          {!editingMeeting && (
            <div>
              <label className="mb-1 block text-xs font-bold text-[var(--text-secondary)]">
                Project *
              </label>
              <select
                required
                value={form.projectId}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, projectId: e.target.value }))
                }
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none"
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

          <div>
            <label className="mb-1 block text-xs font-bold text-[var(--text-secondary)]">
              Title *
            </label>
            <input
              type="text"
              required
              maxLength={200}
              value={form.title}
              onChange={(e) =>
                setForm((prev) => ({ ...prev, title: e.target.value }))
              }
              placeholder="Weekly Review / Architecture Sync"
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-bold text-[var(--text-secondary)]">
                Type
              </label>
              <select
                value={form.meetingType}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, meetingType: e.target.value }))
                }
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3 py-2.5 text-sm text-[var(--text-primary)] outline-none"
              >
                <option value="meeting">Meeting</option>
                <option value="milestone">Milestone</option>
                <option value="deadline">Deadline</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-[var(--text-secondary)]">
                Date
              </label>
              <input
                type="date"
                required
                value={form.date}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, date: e.target.value }))
                }
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3 py-2.5 text-sm text-[var(--text-primary)] outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-[var(--text-secondary)]">
                Time
              </label>
              <input
                type="time"
                required
                value={form.time}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, time: e.target.value }))
                }
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3 py-2.5 text-sm text-[var(--text-primary)] outline-none"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-bold text-[var(--text-secondary)]">
                Duration (minutes)
              </label>
              <input
                type="number"
                min={5}
                max={480}
                value={form.durationMinutes}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    durationMinutes: e.target.value,
                  }))
                }
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-[var(--text-secondary)]">
                Location (optional)
              </label>
              <input
                type="text"
                maxLength={200}
                value={form.location}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, location: e.target.value }))
                }
                placeholder="Lab 3 / Online"
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-bold text-[var(--text-secondary)]">
              Meeting Link (optional)
            </label>
            <input
              type="url"
              value={form.meetingLink}
              onChange={(e) =>
                setForm((prev) => ({ ...prev, meetingLink: e.target.value }))
              }
              placeholder="https://meet.google.com/..."
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-bold text-[var(--text-secondary)]">
              Agenda / Notes (optional)
            </label>
            <textarea
              rows={3}
              maxLength={2000}
              value={form.description}
              onChange={(e) =>
                setForm((prev) => ({ ...prev, description: e.target.value }))
              }
              placeholder="Discussion points & milestones..."
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none"
            />
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(confirmDeleteMeeting)}
        onClose={() => !deletingId && setConfirmDeleteMeeting(null)}
        onConfirm={executeDeleteMeeting}
        busy={Boolean(deletingId)}
        tone="danger"
        title="Cancel Scheduled Meeting"
        confirmLabel="Cancel Meeting"
        message={`Cancel and delete "${confirmDeleteMeeting?.title || "this scheduled meeting"}"? Team members will no longer see it on the calendar.`}
      />
    </div>
  );
}