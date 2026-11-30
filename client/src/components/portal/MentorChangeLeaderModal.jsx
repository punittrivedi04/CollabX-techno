import { useEffect, useMemo, useState } from "react";
import { ArrowRightLeft, Crown, LoaderCircle, Users } from "lucide-react";

import api from "../../services/api";
import { getErrorMessage } from "../../utils/portalHelpers";
import SearchableSelect from "./SearchableSelect";
import {
  ErrorAlert,
  Modal,
  portalPrimaryBtnClass,
  portalSecondaryBtnClass,
} from "./PortalUI";

export default function MentorChangeLeaderModal({
  open,
  onClose,
  project,
  preselectedStudentId = "",
  onInviteLeader,
  onSuccess,
}) {
  const [selectedLeaderId, setSelectedLeaderId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const currentLeader = project?.teamLeader || project?.owner || null;
  const currentLeaderId = currentLeader?.id ? String(currentLeader.id) : "";

  const eligibleMembers = useMemo(() => {
    const rawMembers = Array.isArray(project?.members) ? project.members : [];
    return rawMembers.filter(
      (m) => m && m.id && String(m.id) !== currentLeaderId,
    );
  }, [project?.members, currentLeaderId]);

  const memberOptions = useMemo(
    () =>
      eligibleMembers.map((m) => ({
        value: String(m.id),
        label: m.name,
        sublabel: `${m.email || ""}${m.roll_no || m.rollNumber ? ` · ${m.roll_no || m.rollNumber}` : ""}`,
        badge: m.roll_no || m.rollNumber || "Member",
        keywords: `${m.name || ""} ${m.email || ""} ${m.roll_no || m.rollNumber || ""}`,
      })),
    [eligibleMembers],
  );

  useEffect(() => {
    if (!open) return;
    setError("");
    const pre = preselectedStudentId ? String(preselectedStudentId) : "";
    if (pre && eligibleMembers.some((m) => String(m.id) === pre)) {
      setSelectedLeaderId(pre);
    } else if (eligibleMembers.length > 0) {
      setSelectedLeaderId(String(eligibleMembers[0].id));
    } else {
      setSelectedLeaderId("");
    }
  }, [open, preselectedStudentId, eligibleMembers]);

  const selectedMember = useMemo(
    () => eligibleMembers.find((m) => String(m.id) === String(selectedLeaderId)) || null,
    [eligibleMembers, selectedLeaderId],
  );

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (saving || !project?.id) return;
    if (!selectedLeaderId) {
      setError("Please select a student member to assign as Team Leader.");
      return;
    }

    setSaving(true);
    setError("");

    try {
      const res = await api.patch(`/mentor/teams/${project.id}/leader`, {
        newLeaderId: Number(selectedLeaderId),
      });
      window.dispatchEvent(new CustomEvent("collabx_projects_updated"));
      window.dispatchEvent(new CustomEvent("collabx_team_updated"));
      onSuccess?.(res.data);
      onClose?.();
    } catch (err) {
      setError(getErrorMessage(err, "Unable to reassign Team Leader."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => !saving && onClose?.()}
      title="Reassign Team Leader"
      description={
        project?.title
          ? `Transfer Team Leader role on "${project.title}" to another student on this team.`
          : "Transfer Team Leader role to another student on this team."
      }
      size="max-w-md"
      allowOverflow
      footer={
        <>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className={`${portalSecondaryBtnClass} rounded-xl dark:!border-white/15 dark:!bg-[#101014] dark:!text-white`}
          >
            Cancel
          </button>
          {eligibleMembers.length > 0 && (
            <button
              type="submit"
              form="mentor-change-leader-form"
              disabled={saving || !selectedLeaderId}
              className={`${portalPrimaryBtnClass} justify-center rounded-xl dark:!border-white/15 dark:!bg-white dark:!text-black dark:hover:!bg-neutral-200 disabled:cursor-not-allowed`}
            >
              {saving ? (
                <LoaderCircle size={14} className="animate-spin" />
              ) : (
                <ArrowRightLeft size={14} strokeWidth={2} />
              )}
              <span>{saving ? "Reassigning..." : "Confirm Team Leader"}</span>
            </button>
          )}
        </>
      }
    >
      <form
        id="mentor-change-leader-form"
        onSubmit={handleSubmit}
        className="space-y-4"
      >
        <ErrorAlert message={error} onDismiss={() => setError("")} />

        <div className="rounded-2xl border border-[#D4DFD7] bg-[#FAFBF9] p-3.5">
          <p className="text-[10px] font-bold uppercase tracking-wider text-[#5C6B66]">
            Current Team Leader
          </p>
          <div className="mt-1.5 flex items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#141A17] text-[#BEF264]">
              <Crown size={15} strokeWidth={2} />
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-extrabold text-[#0F172A]">
                {currentLeader?.name || "Unassigned"}
              </p>
              {currentLeader?.email && (
                <p className="truncate text-[11px] text-[#5C6B66]">
                  {currentLeader.email}
                  {currentLeader.roll_no || currentLeader.rollNumber
                    ? ` · ${currentLeader.roll_no || currentLeader.rollNumber}`
                    : ""}
                </p>
              )}
            </div>
          </div>
        </div>

        {eligibleMembers.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[#C5D4CA] bg-[#FAFBF9] p-4 text-center">
            <Users size={22} className="mx-auto text-[#5C6B66]" />
            <p className="mt-2 text-xs font-bold text-[#0F172A]">
              No other student members on this team yet
            </p>
            <p className="mt-1 text-[11px] text-[#5C6B66]">
              At least one other student member must accept and join this project roster before Team Leader can be reassigned.
            </p>
            {onInviteLeader && (
              <button
                type="button"
                onClick={onInviteLeader}
                className={`${portalPrimaryBtnClass} mt-3 inline-flex rounded-xl px-4 py-2 text-xs`}
              >
                <Crown size={13} strokeWidth={2} />
                <span>Invite Team Leader</span>
              </button>
            )}
          </div>
        ) : (
          <>
            <div>
              <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-[#0F172A]">
                New Team Leader *
              </label>
              <SearchableSelect
                options={memberOptions}
                value={selectedLeaderId}
                onChange={(val) => {
                  setError("");
                  setSelectedLeaderId(val);
                }}
                placeholder="Choose a student member..."
                searchPlaceholder="Search team members..."
                emptyMessage="No matching team members found"
              />
            </div>

            {selectedMember && (
              <p className="rounded-xl border border-[#D4DFD7] bg-[#EFF4F0] px-3.5 py-2.5 text-[11px] font-medium leading-relaxed text-[#141A18]">
                <strong>{selectedMember.name}</strong> will become the new Team Leader with full leader controls
                {currentLeader?.name ? (
                  <>
                    , and <strong>{currentLeader.name}</strong> will remain on the team as a regular member.
                  </>
                ) : (
                  "."
                )}
              </p>
            )}
          </>
        )}
      </form>
    </Modal>
  );
}
