import { useCallback, useEffect, useState } from "react";
import { Check, Clock, LoaderCircle, Mail, ShieldCheck, X } from "lucide-react";

import api from "../../services/api";
import { useAuth } from "../../context/AuthContext";
import { getSocket } from "../../services/socket";
import { parseTimestamp } from "../../utils/formatTime";

const getError = (err, fallback = "Unable to process invitation.") =>
  err?.response?.data?.message || err?.message || fallback;

/**
 * Displays pending project/team invitations addressed to the currently signed-in student
 * on /team and /projects so they can Accept & Join or Decline directly in-portal.
 */
export default function PendingInvitationsBanner({
  onAccepted,
  onRejected,
  onError,
  className = "",
}) {
  const { user } = useAuth();
  const role = String(user?.role || "").toLowerCase().trim();
  const isDirector = role === "director";
  const isMentor = role === "mentor" || role === "faculty";

  const [invitations, setInvitations] = useState([]);
  const [busyId, setBusyId] = useState(null);

  const loadInvitations = useCallback(async () => {
    if (!user || isDirector || isMentor) {
      setInvitations([]);
      return;
    }

    try {
      const res = await api.get("/team/invitations/received");
      const raw = res.data?.invitations || res.data?.data || [];
      const studentInvites = (Array.isArray(raw) ? raw : []).filter(
        (inv) => String(inv.role || "member").toLowerCase() !== "mentor",
      );
      setInvitations(studentInvites);
    } catch {
      // Non-critical background widget; do not disrupt page load
    }
  }, [user, isDirector, isMentor]);

  useEffect(() => {
    loadInvitations();
  }, [loadInvitations]);

  useEffect(() => {
    const refresh = () => loadInvitations();
    window.addEventListener("collabx_team_updated", refresh);
    window.addEventListener("collabx_projects_updated", refresh);

    const socket = getSocket();
    const handleNotification = (notif) => {
      const type = String(notif?.type || "").toLowerCase();
      if (
        type === "invitation" ||
        type === "team_added" ||
        type === "project_created" ||
        type === "team_leader_changed"
      ) {
        loadInvitations();
      }
    };

    socket?.on("notification:new", handleNotification);
    return () => {
      window.removeEventListener("collabx_team_updated", refresh);
      window.removeEventListener("collabx_projects_updated", refresh);
      socket?.off("notification:new", handleNotification);
    };
  }, [loadInvitations]);

  const handleRespond = async (inv, action) => {
    if (!inv?.id || busyId) return;
    setBusyId(inv.id);
    try {
      const res = await api.patch(`/team/invitations/${inv.id}/${action}`);
      setInvitations((prev) => prev.filter((item) => item.id !== inv.id));
      window.dispatchEvent(new CustomEvent("collabx_projects_updated"));
      window.dispatchEvent(new CustomEvent("collabx_team_updated"));

      if (action === "accept") {
        onAccepted?.(inv, res.data);
      } else {
        onRejected?.(inv, res.data);
      }
    } catch (err) {
      onError?.(
        getError(
          err,
          action === "accept"
            ? "Unable to accept invitation."
            : "Unable to decline invitation.",
        ),
      );
      loadInvitations();
    } finally {
      setBusyId(null);
    }
  };

  if (!user || isDirector || isMentor || invitations.length === 0) {
    return null;
  }

  return (
    <div
      className={`rounded-[26px] border border-[#2E8B63]/35 dark:border-[#22C55E]/35 bg-[#E3F3EB]/75 dark:bg-[#11241B] p-5 shadow-2xs ${className}`}
    >
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#141A17] text-[#BEF264] dark:bg-[#A3E635] dark:text-[#090D0B]">
            <Mail size={16} strokeWidth={2.1} />
          </div>
          <div>
            <h2 className="text-sm font-extrabold tracking-tight text-[#141A18] dark:text-slate-100">
              Pending Project &amp; Team Invitations ({invitations.length})
            </h2>
            <p className="text-xs text-[#42504B] dark:text-[#94A89D]">
              Accept an invitation below to join the squad and unlock team deliverables.
            </p>
          </div>
        </div>
      </div>

      <div className="space-y-3">
        {invitations.map((inv) => {
          const busy = busyId === inv.id;
          const normRole = String(inv.role || "member").trim().toLowerCase();
          const isLeaderInvite = normRole === "leader" || normRole === "lead";
          const senderRoleLower = String(inv.sender?.role || "").toLowerCase();
          const senderIsMentor =
            senderRoleLower === "mentor" || senderRoleLower === "faculty";
          const mentorName =
            inv.project?.mentor?.name || (senderIsMentor ? inv.sender?.name : "");
          const expDate = inv.expiresAt ? parseTimestamp(inv.expiresAt) : null;
          const hoursLeft = expDate
            ? Math.max(1, Math.round((expDate.getTime() - Date.now()) / 3600000))
            : null;

          return (
            <div
              key={inv.id}
              className="flex flex-col justify-between gap-3 rounded-2xl border border-[#C5D8CB] dark:border-[#253B30] bg-white dark:bg-[#0D1411] p-4 sm:flex-row sm:items-center"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-sm font-extrabold text-[#141A18] dark:text-slate-100">
                    {inv.project?.title || inv.project?.name || "Engineering Project"}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full border border-[#2E8B63]/30 bg-[#E3F3EB] px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#1E6B4B] dark:border-[#22C55E]/40 dark:bg-[#13291E] dark:text-[#6EE7B7]">
                    {isLeaderInvite ? "Team Leader" : "Squad Member"}
                  </span>
                  {hoursLeft !== null && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#5C6B66] dark:text-[#94A89D]">
                      <Clock size={11} />
                      <span>
                        {hoursLeft > 24
                          ? `Expires in ${Math.round(hoursLeft / 24)}d`
                          : `Expires in ${hoursLeft}h`}
                      </span>
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#5C6B66] dark:text-[#94A89D]">
                  {inv.sender?.name && (
                    <span>
                      Invited by{" "}
                      <strong className="text-[#141A18] dark:text-slate-200">
                        {inv.sender.name}
                      </strong>
                      {senderIsMentor ? " (Faculty Mentor)" : ""}
                    </span>
                  )}
                  {mentorName && !senderIsMentor && (
                    <span className="inline-flex items-center gap-1">
                      <ShieldCheck size={12} className="text-[#15803D]" />
                      <span>Mentor: {mentorName}</span>
                    </span>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={Boolean(busyId)}
                  onClick={() => handleRespond(inv, "accept")}
                  className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-full bg-[#141A17] px-4 py-2 text-xs font-bold text-[#BEF264] shadow-2xs transition hover:bg-[#1E6B4B] hover:text-white disabled:cursor-not-allowed disabled:opacity-50 dark:bg-[#A3E635] dark:text-[#090D0B] dark:hover:bg-[#22C55E]"
                >
                  {busy ? (
                    <LoaderCircle size={13} className="animate-spin" />
                  ) : (
                    <Check size={13} strokeWidth={2.5} />
                  )}
                  <span>{busy ? "Joining..." : "Accept & Join"}</span>
                </button>

                <button
                  type="button"
                  disabled={Boolean(busyId)}
                  onClick={() => handleRespond(inv, "reject")}
                  className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-full border border-[#D4DFD7] dark:border-[#2A3B32] bg-white dark:bg-[#121A16] px-3.5 py-2 text-xs font-bold text-[#42504B] dark:text-slate-300 transition hover:border-red-300 hover:bg-red-50 hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:border-red-900 dark:hover:bg-red-950/40 dark:hover:text-red-400"
                >
                  <X size={13} />
                  <span>Decline</span>
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
