import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Calendar,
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

import api from "../../services/api";
import { formatLocalDate, formatLocalDateTime, parseTimestamp } from "../../utils/formatTime";
import { getErrorMessage, isCompletedTaskStatus, isValidHttpUrl } from "../../utils/portalHelpers";
import { ConfirmDialog, Modal, portalPrimaryBtnClass, portalSecondaryBtnClass } from "./PortalUI";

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
    dot: "bg-blue-600 dark:bg-blue-400",
    badge:
      "border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900/50 dark:bg-blue-950/40 dark:text-blue-300",
  },
  deadline: {
    label: "Deadline",
    dot: "bg-red-600 dark:bg-red-400",
    badge:
      "border-red-200 bg-red-50 text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300",
  },
  milestone: {
    label: "Milestone",
    dot: "bg-purple-600 dark:bg-purple-400",
    badge:
      "border-purple-200 bg-purple-50 text-purple-700 dark:border-purple-900/50 dark:bg-purple-950/40 dark:text-purple-300",
  },
  task: {
    label: "Task due",
    dot: "bg-neutral-500 dark:bg-neutral-400",
    badge:
      "border-black/12 bg-neutral-100 text-neutral-700 dark:border-white/15 dark:bg-[#101014] dark:text-neutral-300",
  },
};

export default function CalendarMeetingsSection({
  projectId,
  canSchedule = false,
  variant = "portal",
}) {
  const [meetings, setMeetings] = useState([]);
  const [projectDeadline, setProjectDeadline] = useState(null);
  const [taskDeadlines, setTaskDeadlines] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [nowTick] = useState(() => new Date());
  const todayKey = useMemo(() => toDayKey(nowTick), [nowTick]);

  const [viewMonth, setViewMonth] = useState(
    () => new Date(nowTick.getFullYear(), nowTick.getMonth(), 1),
  );
  const [selectedDayKey, setSelectedDayKey] = useState(() => toDayKey(new Date()));
  const [meetingsTab, setMeetingsTab] = useState("upcoming");

  // Schedule / Edit modal states
  const [showModal, setShowModal] = useState(false);
  const [editingMeeting, setEditingMeeting] = useState(null);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [confirmDeleteMeetingId, setConfirmDeleteMeetingId] = useState(null);
  const [modalError, setModalError] = useState("");
  const [form, setForm] = useState({
    title: "",
    meetingType: "meeting",
    date: toDayKey(new Date()),
    time: "10:00",
    durationMinutes: 30,
    meetingLink: "",
    location: "",
    description: "",
  });

  const loadCalendarData = useCallback(async () => {
    if (!projectId) return;
    try {
      setError("");
      const res = await api.get(`/projects/${projectId}/meetings`);
      const payload = res.data?.data || res.data || {};
      setMeetings(Array.isArray(payload.meetings) ? payload.meetings : []);
      setProjectDeadline(payload.projectDeadline || null);
      setTaskDeadlines(
        Array.isArray(payload.taskDeadlines) ? payload.taskDeadlines : [],
      );
    } catch (err) {
      setError(getErrorMessage(err, "Unable to load calendar & meetings."));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    let active = true;
    if (!projectId) return undefined;
    (async () => {
      try {
        const res = await api.get(`/projects/${projectId}/meetings`);
        if (!active) return;
        const payload = res.data?.data || res.data || {};
        setMeetings(Array.isArray(payload.meetings) ? payload.meetings : []);
        setProjectDeadline(payload.projectDeadline || null);
        setTaskDeadlines(
          Array.isArray(payload.taskDeadlines) ? payload.taskDeadlines : [],
        );
      } catch (err) {
        if (!active) return;
        setError(getErrorMessage(err, "Unable to load calendar & meetings."));
      } finally {
        if (active) setLoading(false);
      }
    })();

    const onUpdated = (e) => {
      const targetId = e?.detail?.projectId;
      if (!targetId || String(targetId) === String(projectId)) {
        loadCalendarData();
      }
    };
    window.addEventListener("collabx_meetings_updated", onUpdated);
    return () => {
      active = false;
      window.removeEventListener("collabx_meetings_updated", onUpdated);
    };
  }, [projectId, loadCalendarData]);

  // Unified calendar items indexed by YYYY-MM-DD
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
        description: m.description,
        scheduledAt: m.scheduledAt,
        durationMinutes: m.durationMinutes,
        meetingLink: m.meetingLink,
        location: m.location,
        createdBy: m.createdBy,
        rawMeeting: m,
        timeLabel: formatLocalDateTime(m.scheduledAt),
      });
    }

    if (projectDeadline) {
      const dl = parseTimestamp(projectDeadline);
      if (dl) {
        pushItem(toDayKey(dl), {
          kind: "deadline",
          id: "project-deadline",
          title: "Project Submission Deadline",
          timeLabel: formatLocalDate(dl),
        });
      }
    }

    for (const t of taskDeadlines) {
      if (isCompletedTaskStatus(t.status)) continue;
      const td = parseTimestamp(t.dueDate);
      if (!td) continue;
      pushItem(toDayKey(td), {
        kind: "task",
        id: `task-${t.id}`,
        title: `Task Due: ${t.title}`,
        description: `Assigned to ${t.assignedToName || "Unassigned"} · ${t.status || "Todo"}`,
        timeLabel: formatLocalDate(td),
      });
    }

    return map;
  }, [meetings, projectDeadline, taskDeadlines]);

  // Partition meetings into Upcoming & Past
  const { upcomingMeetings, pastMeetings, nextUpMeeting } = useMemo(() => {
    const nowMs = nowTick.getTime();
    const upcoming = [];
    const past = [];
    for (const m of meetings) {
      const dt = parseTimestamp(m.scheduledAt);
      const ms = dt ? dt.getTime() : 0;
      if (ms >= nowMs - 5 * 60 * 1000) {
        upcoming.push(m);
      } else {
        past.push(m);
      }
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

  // Build 42-day Monday-first grid for current viewMonth
  const calendarDays = useMemo(() => {
    const year = viewMonth.getFullYear();
    const month = viewMonth.getMonth();
    const firstOfMonth = new Date(year, month, 1);
    const monOffset = (firstOfMonth.getDay() + 6) % 7; // Mon=0 ... Sun=6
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

  const selectedDateObj = useMemo(() => {
    const parsed = parseTimestamp(selectedDayKey);
    return parsed || new Date();
  }, [selectedDayKey]);

  const selectedDayItems = itemsByDay.get(selectedDayKey) || [];

  const openScheduleModal = (prefillDateKey = selectedDayKey, meetingToEdit = null) => {
    if (!canSchedule) return;
    setModalError("");
    if (meetingToEdit) {
      const dt = parseTimestamp(meetingToEdit.scheduledAt) || new Date();
      setEditingMeeting(meetingToEdit);
      setForm({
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
      setEditingMeeting(null);
      setForm({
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

    if (!form.title.trim()) {
      setModalError("Meeting title is required.");
      return;
    }
    if (!form.date || !form.time) {
      setModalError("Please select both a date and time.");
      return;
    }

    const scheduledLocal = parseTimestamp(`${form.date}T${form.time}:00+05:30`);
    if (!scheduledLocal || Number.isNaN(scheduledLocal.getTime())) {
      setModalError("Invalid date or time.");
      return;
    }

    setSaving(true);
    setModalError("");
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
          `/projects/${projectId}/meetings/${editingMeeting.id}`,
          payload,
        );
      } else {
        await api.post(`/projects/${projectId}/meetings`, payload);
      }

      setSelectedDayKey(form.date);
      setShowModal(false);
      await loadCalendarData();
      window.dispatchEvent(
        new CustomEvent("collabx_meetings_updated", { detail: { projectId } }),
      );
    } catch (err) {
      setModalError(getErrorMessage(err, "Unable to save meeting."));
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteMeeting = (meetingId) => {
    if (!canSchedule || deletingId) return;
    setConfirmDeleteMeetingId(meetingId);
  };

  const executeDeleteMeeting = async () => {
    if (!canSchedule || !confirmDeleteMeetingId || deletingId) return;
    const meetingId = confirmDeleteMeetingId;
    setDeletingId(meetingId);
    setError("");
    try {
      await api.delete(`/projects/${projectId}/meetings/${meetingId}`);
      setConfirmDeleteMeetingId(null);
      await loadCalendarData();
      window.dispatchEvent(
        new CustomEvent("collabx_meetings_updated", { detail: { projectId } }),
      );
    } catch (err) {
      setError(getErrorMessage(err, "Unable to delete meeting."));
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

  const isStudentVariant = variant === "student";
  const wrapperClass = isStudentVariant
    ? "space-y-4 rounded-[28px] border border-[#D4DFD7] dark:border-[#1F2C26] bg-[#FAFBF9] dark:bg-[#111815] p-6 shadow-2xs"
    : "space-y-4 rounded-2xl border border-black/12 bg-white p-5 shadow-2xs dark:border-white/12 dark:bg-[#08080A] sm:p-6";

  const activeMeetingsList =
    meetingsTab === "upcoming" ? upcomingMeetings : pastMeetings;

  return (
    <section className={wrapperClass}>
      {/* Header Row matching Screenshot 1 */}
      <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
        <h2 className="text-lg font-extrabold tracking-tight text-neutral-950 dark:text-white">
          Calendar &amp; meetings
        </h2>
        <p className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400">
          The whole team, mentors, and project manager are notified of new items, 24h and 1h before meetings, and on deadlines.
        </p>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-semibold text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 py-6 text-xs font-semibold text-neutral-500 dark:text-neutral-400">
          <LoaderCircle size={15} className="animate-spin" />
          <span>Loading calendar &amp; meetings...</span>
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[1.35fr_1fr]">
          {/* Left Side: Monthly Calendar Grid */}
          <div className="rounded-2xl border border-black/10 bg-white p-4 shadow-2xs dark:border-white/10 dark:bg-[#0C120F]">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className="text-base font-extrabold text-neutral-950 dark:text-white">
                {monthTitle}
              </h3>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    setViewMonth(
                      (m) => new Date(m.getFullYear(), m.getMonth() - 1, 1),
                    )
                  }
                  aria-label="Previous month"
                  className="cursor-pointer rounded-lg border border-black/12 bg-white p-1.5 text-neutral-700 hover:bg-neutral-100 dark:border-white/15 dark:bg-[#101014] dark:text-neutral-300 dark:hover:bg-white/10"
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
                  className="cursor-pointer rounded-lg border border-black/12 bg-white px-2.5 py-1 text-xs font-bold text-neutral-800 hover:bg-neutral-100 dark:border-white/15 dark:bg-[#101014] dark:text-neutral-200 dark:hover:bg-white/10"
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
                  aria-label="Next month"
                  className="cursor-pointer rounded-lg border border-black/12 bg-white p-1.5 text-neutral-700 hover:bg-neutral-100 dark:border-white/15 dark:bg-[#101014] dark:text-neutral-300 dark:hover:bg-white/10"
                >
                  <ChevronRight size={14} />
                </button>
              </div>
            </div>

            {/* Mon - Sun Grid */}
            <div className="overflow-hidden rounded-xl border border-black/10 dark:border-white/10">
              <div className="grid grid-cols-7 border-b border-black/10 bg-neutral-50 dark:border-white/10 dark:bg-[#101014]">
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
                      className={`relative flex min-h-[60px] cursor-pointer flex-col items-start justify-between border-b border-r border-black/8 p-1.5 text-left transition dark:border-white/8 ${
                        hasMeeting
                          ? cell.inCurrentMonth
                            ? "bg-[#E3F3EB]/80 text-[#141A18] ring-1 ring-inset ring-[#1E6B4B]/40 hover:bg-[#D4ECDF] dark:bg-[#13291E]/75 dark:text-[#DCFCE7] dark:ring-[#A3E635]/50 dark:hover:bg-[#193527]"
                            : "bg-[#E3F3EB]/45 text-[#1E6B4B]/75 hover:bg-[#D4ECDF]/60 dark:bg-[#13291E]/40 dark:text-[#6EE7B7]/65"
                          : !cell.inCurrentMonth
                            ? "bg-neutral-50/70 text-neutral-400 dark:bg-[#090B0A] dark:text-neutral-600"
                            : "bg-white text-neutral-900 hover:bg-neutral-50 dark:bg-[#0C120F] dark:text-neutral-100 dark:hover:bg-[#121A16]"
                      }`}
                    >
                      <span
                        className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold ${
                          hasMeeting
                            ? cell.inCurrentMonth
                              ? "bg-[#1E6B4B] text-white dark:bg-[#A3E635] dark:text-[#090D0B]"
                              : "bg-[#1E6B4B]/70 text-white dark:bg-[#A3E635]/70 dark:text-[#090D0B]"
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

            {/* Dot Legend */}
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

          {/* Right Side: NEXT UP + Selected Day + Upcoming/Past Meetings */}
          <div className="space-y-4">
            {/* NEXT UP Highlight Card */}
            <div className="rounded-2xl bg-[#141A17] p-4 text-white shadow-sm dark:bg-gradient-to-br dark:from-[#163022] dark:to-[#0E1E16] dark:border dark:border-[#2E4237]">
              <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#BEF264] dark:text-[#A3E635]">
                Next Up
              </p>
              {nextUpMeeting ? (
                <div className="mt-1.5 space-y-1">
                  <p className="text-sm font-extrabold">{nextUpMeeting.title}</p>
                  <p className="flex flex-wrap items-center gap-2 text-xs text-white/90">
                    <Clock size={12} />
                    <span>{formatLocalDateTime(nextUpMeeting.scheduledAt)}</span>
                    <span>· {nextUpMeeting.durationMinutes}m</span>
                  </p>
                  {isValidHttpUrl(nextUpMeeting.meetingLink) && (
                    <a
                      href={nextUpMeeting.meetingLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-1.5 inline-flex items-center gap-1 rounded-lg bg-white/15 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-white/25"
                    >
                      <Video size={12} />
                      <span>Join Meeting</span>
                      <ExternalLink size={11} />
                    </a>
                  )}
                </div>
              ) : (
                <p className="mt-1 text-xs font-medium text-white/90">
                  Nothing scheduled yet.{" "}
                  {canSchedule
                    ? "Schedule a meeting or milestone below."
                    : "Scheduled mentor meetings will appear here."}
                </p>
              )}
            </div>

            {/* Selected Day Card */}
            <div className="rounded-2xl border border-black/10 bg-white p-4 shadow-2xs dark:border-white/10 dark:bg-[#0C120F]">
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
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-[#141A17] px-3 py-1.5 text-xs font-bold text-[#BEF264] transition hover:bg-[#1E6B4B] hover:text-white dark:bg-[#A3E635] dark:text-[#090D0B] dark:hover:bg-[#84CC16]"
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
                        className="rounded-xl border border-black/8 bg-neutral-50 p-2.5 text-xs dark:border-white/10 dark:bg-[#101014]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-neutral-950 dark:text-white">
                            {item.title}
                          </span>
                          <span
                            className={`shrink-0 rounded-md border px-2 py-0.5 text-[10px] font-bold ${style.badge}`}
                          >
                            {style.label}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-neutral-500 dark:text-neutral-400">
                          {item.timeLabel}
                          {item.durationMinutes ? ` · ${item.durationMinutes} min` : ""}
                        </p>
                        {item.description && (
                          <p className="mt-1 text-[11px] text-neutral-600 dark:text-neutral-300">
                            {item.description}
                          </p>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Meetings Card: Upcoming / Past Tabs */}
            <div className="rounded-2xl border border-black/10 bg-white p-4 shadow-2xs dark:border-white/10 dark:bg-[#0C120F]">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-extrabold text-neutral-950 dark:text-white">
                  Meetings
                </h3>

                <div className="inline-flex rounded-lg border border-black/10 bg-neutral-50 p-0.5 dark:border-white/10 dark:bg-[#101014]">
                  <button
                    type="button"
                    onClick={() => setMeetingsTab("upcoming")}
                    className={`cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-bold transition ${
                      meetingsTab === "upcoming"
                        ? "bg-[#141A17] text-[#BEF264] dark:bg-[#A3E635] dark:text-[#090D0B]"
                        : "text-neutral-600 hover:text-neutral-950 dark:text-neutral-300 dark:hover:text-white"
                    }`}
                  >
                    Upcoming ({upcomingMeetings.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setMeetingsTab("past")}
                    className={`cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-bold transition ${
                      meetingsTab === "past"
                        ? "bg-[#141A17] text-[#BEF264] dark:bg-[#A3E635] dark:text-[#090D0B]"
                        : "text-neutral-600 hover:text-neutral-950 dark:text-neutral-300 dark:hover:text-white"
                    }`}
                  >
                    Past ({pastMeetings.length})
                  </button>
                </div>
              </div>

              <div className="mt-3 max-h-[260px] space-y-2 overflow-y-auto pr-0.5">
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
                        className="rounded-xl border border-black/8 bg-neutral-50 p-3 text-xs dark:border-white/10 dark:bg-[#101014]"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-bold text-neutral-950 dark:text-white">
                                {m.title}
                              </span>
                              <span
                                className={`rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${style.badge}`}
                              >
                                {style.label}
                              </span>
                            </div>
                            <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-neutral-500 dark:text-neutral-400">
                              <Calendar size={11} />
                              <span>{formatLocalDateTime(m.scheduledAt)}</span>
                              <span>· {m.durationMinutes}m</span>
                              {m.createdBy?.name && (
                                <span>· Organized by {m.createdBy.name}</span>
                              )}
                            </p>
                          </div>

                          {canSchedule && (
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                onClick={() => openScheduleModal(null, m)}
                                title="Edit meeting"
                                className="cursor-pointer rounded-md border border-black/10 bg-white p-1 text-neutral-600 hover:text-neutral-950 dark:border-white/15 dark:bg-[#08080A] dark:text-neutral-300"
                              >
                                <Edit2 size={11} />
                              </button>
                              <button
                                type="button"
                                disabled={deletingId === m.id}
                                onClick={() => handleDeleteMeeting(m.id)}
                                title="Cancel meeting"
                                className="cursor-pointer rounded-md border border-red-200 bg-red-50 p-1 text-red-600 hover:bg-red-100 disabled:opacity-50 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-400"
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

      {/* Schedule / Edit Meeting Modal (Mentor & Admin only) */}
      <Modal
        open={showModal}
        onClose={() => !saving && setShowModal(false)}
        title={editingMeeting ? "Edit Scheduled Meeting" : "Schedule Project Meeting"}
        description="The team and project managers are notified immediately when a meeting is organized."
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
              form="schedule-meeting-form"
              disabled={saving || !form.title.trim()}
              className={`${portalPrimaryBtnClass} rounded-xl`}
            >
              {saving && <LoaderCircle size={13} className="animate-spin" />}
              <span>
                {saving
                  ? "Saving..."
                  : editingMeeting
                    ? "Save Changes"
                    : "Schedule Meeting"}
              </span>
            </button>
          </>
        }
      >
        <form
          id="schedule-meeting-form"
          onSubmit={handleSaveMeeting}
          className="space-y-4"
        >
          {modalError && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
              {modalError}
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-bold text-[var(--text-secondary)]">
              Title
            </label>
            <input
              type="text"
              required
              maxLength={200}
              value={form.title}
              onChange={(e) =>
                setForm((prev) => ({ ...prev, title: e.target.value }))
              }
              placeholder="Sprint Check-in / Architecture Review"
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--border-strong)]"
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
                Room / Location (optional)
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
              placeholder="Topics to cover, milestones to review..."
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none"
            />
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(confirmDeleteMeetingId)}
        onClose={() => !deletingId && setConfirmDeleteMeetingId(null)}
        onConfirm={executeDeleteMeeting}
        busy={Boolean(deletingId)}
        tone="danger"
        title="Cancel Scheduled Meeting"
        confirmLabel="Cancel Meeting"
        message="Cancel and delete this scheduled meeting? Team members will no longer see it on the project calendar."
      />
    </section>
  );
}
