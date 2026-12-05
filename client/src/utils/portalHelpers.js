import {
  formatLocalDate,
  formatLocalDateTime,
  formatRelativeTimeLocal,
  formatIST,
} from "./formatTime";

export { formatIST };

export function getErrorMessage(error, fallback = "Something went wrong. Please try again.") {
  return (
    error?.response?.data?.message ||
    error?.message ||
    fallback
  );
}

export function getInitials(name = "User") {
  return String(name || "User")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || "")
    .join("") || "U";
}

export function formatDate(value) {
  return formatLocalDate(value);
}

export function formatDateTime(value) {
  return formatLocalDateTime(value);
}

export function formatRelativeTime(value) {
  return formatRelativeTimeLocal(value);
}

export function timeAgo(value) {
  return formatRelativeTime(value);
}

export function isValidHttpUrl(url) {
  if (!url || typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 500) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export const isPresentHttpUrl = isValidHttpUrl;

export const isCompletedTaskStatus = (status) =>
  ["completed", "done"].includes(String(status || "").trim().toLowerCase());

export function getTodayInputDate() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function calculateProjectProgress(item) {
  if (!item) return 0;
  if (typeof item === "number") return Math.min(100, Math.max(0, item));

  const total = Number(
    item.taskProgress?.total ??
    item.total_tasks ??
    item.totalTasks ??
    item.total ??
    0
  );
  const completed = Number(
    item.taskProgress?.completed ??
    item.completed_tasks ??
    item.completedTasks ??
    item.completed ??
    0
  );

  // Strict task progress formula: total_tasks > 0 ? Math.round((completed_tasks / total_tasks) * 100) : 0
  if (total > 0) {
    return Math.round((completed / total) * 100);
  }

  // If task count is 0, progress is strictly 0%
  const hasTaskData =
    item.taskProgress !== undefined ||
    item.total_tasks !== undefined ||
    item.totalTasks !== undefined ||
    item.total !== undefined;

  if (hasTaskData) {
    return 0;
  }

  // Fallback to item.progress if valid number (never hardcoded 100% just because status is Completed)
  if (typeof item.progress === "number" && Number.isFinite(item.progress)) {
    return Math.min(100, Math.max(0, item.progress));
  }

  return 0;
}

export function resolveProjectStatus(item) {
  if (!item) return "Planning";
  if (typeof item === "string") return item;

  const rawStatus = item.status || "Planning";
  const total = Number(
    item.taskProgress?.total ??
    item.total_tasks ??
    item.totalTasks ??
    item.total ??
    0
  );
  const completed = Number(
    item.taskProgress?.completed ??
    item.completed_tasks ??
    item.completedTasks ??
    item.completed ??
    0
  );

  const hasTaskData =
    item.taskProgress !== undefined ||
    item.total_tasks !== undefined ||
    item.totalTasks !== undefined ||
    item.total !== undefined;

  // If claimed "Completed" but tasks are not all completed, or 0 tasks exist, resolve to In Progress / Planning
  if (String(rawStatus).toLowerCase() === "completed" && hasTaskData) {
    if (total === 0 || completed < total) {
      return completed > 0 ? "In Progress" : "Planning";
    }
  }

  return rawStatus;
}

export function isProjectCompleted(item) {
  if (!item) return false;
  const status = resolveProjectStatus(item);
  return String(status).toLowerCase() === "completed";
}

/**
 * Resolve the clean in-app destination route for a clicked notification
 * according to the authenticated user's portal role.
 */
export function resolveNotificationRoute(notification, userRole = "student") {
  const role = String(userRole || "student").toLowerCase().trim();
  const normalizedRole =
    role === "faculty" ? "mentor" : role === "coordinator" ? "admin" : role || "student";
  const type = String(notification?.type || "").toLowerCase().trim();
  const rawLink = typeof notification?.link === "string" ? notification.link.trim() : "";
  const projectId =
    notification?.metadata?.projectId || notification?.projectId || notification?.project || null;

  const isDirectorRole = normalizedRole === "director";

  if (type.includes("requirement")) return "/requirements";
  if (type.includes("meeting")) return isDirectorRole ? "/weekly-updates" : "/calendar";
  if (type.includes("weekly_update")) return "/weekly-updates";
  if (type.includes("leaderboard")) return "/leaderboard";

  if (type.includes("task") || type === "reminder") {
    if (isDirectorRole) return "/director/reports";
    if (normalizedRole === "mentor") return "/mentor/tasks";
    return "/tasks";
  }

  if (
    type.includes("team") ||
    type.includes("removal") ||
    type.includes("mentor_") ||
    type === "invitation"
  ) {
    if (isDirectorRole) return "/director";
    if (normalizedRole === "mentor") {
      return projectId && !type.includes("declined") && type !== "mentor_invitation"
        ? `/mentor/teams/${projectId}`
        : "/mentor/teams";
    }
    if (normalizedRole === "admin") {
      return projectId ? `/admin/teams/${projectId}` : "/admin/teams";
    }
    return type === "invitation" || type.includes("invitation") ? "/notifications" : "/team";
  }

  if (type === "project_updated" || type.includes("project")) {
    if (isDirectorRole) return "/director/reports";
    if (normalizedRole === "mentor") {
      return projectId ? `/mentor/teams/${projectId}` : "/mentor/teams";
    }
    return "/projects";
  }

  if (type === "announcement") {
    if (normalizedRole === "mentor") return "/mentor/announcements";
    if (normalizedRole === "admin") return "/admin/announcements";
    if (isDirectorRole) return "/director";
    return "/dashboard";
  }

  if (rawLink && rawLink.startsWith("/")) {
    if (isDirectorRole && rawLink.startsWith("/calendar")) {
      return "/weekly-updates";
    }
    if (isDirectorRole && ["/tasks", "/projects", "/team", "/chat"].some((p) => rawLink.startsWith(p))) {
      return "/director/reports";
    }
    if (normalizedRole === "mentor" && rawLink === "/tasks") return "/mentor/tasks";
    if (normalizedRole === "mentor" && rawLink === "/team") return "/mentor/teams";
    if (normalizedRole === "admin" && rawLink === "/team") return "/admin/teams";
    return rawLink;
  }

  return null;
}
