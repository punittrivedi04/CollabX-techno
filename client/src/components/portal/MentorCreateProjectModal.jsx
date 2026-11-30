import { useEffect, useMemo, useState } from "react";
import { Check, Crown, FolderPlus, LoaderCircle, Search, Users, X } from "lucide-react";

import api from "../../services/api";
import { getErrorMessage, getTodayInputDate } from "../../utils/portalHelpers";
import SearchableSelect from "./SearchableSelect";
import {
  ErrorAlert,
  Modal,
  portalInputClass,
  portalPrimaryBtnClass,
  portalSecondaryBtnClass,
} from "./PortalUI";

const EMPTY_FORM = {
  name: "",
  description: "",
  status: "Planning",
  priority: "Medium",
  deadline: "",
  teamLeaderId: "",
  teamMembers: [],
};

export default function MentorCreateProjectModal({ open, onClose, onCreated }) {
  const [form, setForm] = useState(EMPTY_FORM);
  const [students, setStudents] = useState([]);
  const [loadingStudents, setLoadingStudents] = useState(false);
  const [memberSearch, setMemberSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const todayStr = getTodayInputDate();

  useEffect(() => {
    if (!open) return;
    setForm(EMPTY_FORM);
    setMemberSearch("");
    setError("");

    let active = true;
    const loadStudents = async () => {
      setLoadingStudents(true);
      try {
        const res = await api.get("/mentor/eligible-students");
        if (!active) return;
        const list = res.data?.students || res.data?.data || [];
        setStudents(Array.isArray(list) ? list : []);
      } catch {
        try {
          const fallback = await api.get("/users", { params: { role: "student" } });
          if (!active) return;
          const list = fallback.data?.users || fallback.data?.data || [];
          setStudents(Array.isArray(list) ? list : []);
        } catch (err) {
          if (active) {
            setError(getErrorMessage(err, "Unable to load eligible students."));
          }
        }
      } finally {
        if (active) setLoadingStudents(false);
      }
    };

    loadStudents();
    return () => {
      active = false;
    };
  }, [open]);

  const leaderOptions = useMemo(
    () =>
      students.map((s) => ({
        value: String(s.id),
        label: s.name,
        sublabel: `${s.email}${s.roll_no ? ` · ${s.roll_no}` : ""}`,
        badge: s.isAssignedToMe ? "Your Cohort" : s.roll_no || "Student",
        keywords: `${s.name || ""} ${s.email || ""} ${s.roll_no || ""}`,
      })),
    [students],
  );

  const memberCandidates = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    return students.filter((s) => {
      if (String(s.id) === String(form.teamLeaderId)) return false;
      if (!q) return true;
      return (
        String(s.name || "").toLowerCase().includes(q) ||
        String(s.email || "").toLowerCase().includes(q) ||
        String(s.roll_no || "").toLowerCase().includes(q)
      );
    });
  }, [students, form.teamLeaderId, memberSearch]);

  const handleLeaderChange = (nextLeaderId) => {
    setError("");
    setForm((prev) => ({
      ...prev,
      teamLeaderId: nextLeaderId,
      teamMembers: prev.teamMembers.filter((id) => String(id) !== String(nextLeaderId)),
    }));
  };

  const toggleMember = (studentId) => {
    const sid = String(studentId);
    setForm((prev) => {
      const exists = prev.teamMembers.includes(sid);
      return {
        ...prev,
        teamMembers: exists
          ? prev.teamMembers.filter((id) => id !== sid)
          : [...prev.teamMembers, sid],
      };
    });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (saving) return;

    const projectName = form.name.trim();
    if (!projectName) {
      setError("Project title is required.");
      return;
    }
    if (!form.teamLeaderId) {
      setError("Please select an eligible student as Team Leader.");
      return;
    }
    if (form.deadline && form.deadline < todayStr) {
      setError(`Project deadline cannot be earlier than today (${todayStr}).`);
      return;
    }

    setSaving(true);
    setError("");

    try {
      const payload = {
        name: projectName,
        title: projectName,
        description: form.description.trim(),
        status: form.status,
        priority: form.priority,
        deadline: form.deadline || null,
        teamLeaderId: Number(form.teamLeaderId),
        teamMembers: form.teamMembers
          .filter((id) => String(id) !== String(form.teamLeaderId))
          .map((id) => Number(id)),
      };

      const res = await api.post("/projects", payload);
      window.dispatchEvent(new CustomEvent("collabx_projects_updated"));
      window.dispatchEvent(new CustomEvent("collabx_team_updated"));
      onCreated?.(res.data?.project, res.data?.message);
      onClose?.();
    } catch (err) {
      setError(getErrorMessage(err, "Unable to create project."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => !saving && onClose?.()}
      title="Create New Project & Send Team Invites"
      description="Create a mentored project linked to you as Faculty Mentor, and invite your chosen Team Leader and initial squad members."
      size="max-w-xl"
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
          <button
            type="submit"
            form="mentor-create-project-form"
            disabled={saving || !form.name.trim() || !form.teamLeaderId}
            className={`${portalPrimaryBtnClass} justify-center rounded-xl dark:!border-white/15 dark:!bg-white dark:!text-black dark:hover:!bg-neutral-200 disabled:cursor-not-allowed`}
          >
            {saving ? (
              <LoaderCircle size={14} className="animate-spin" />
            ) : (
              <FolderPlus size={14} strokeWidth={2} />
            )}
            <span>{saving ? "Creating & Sending..." : "Create Project & Send Invites"}</span>
          </button>
        </>
      }
    >
      <form
        id="mentor-create-project-form"
        onSubmit={handleSubmit}
        className="space-y-4"
      >
        <ErrorAlert message={error} onDismiss={() => setError("")} />

        <div>
          <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-[#0F172A]">
            Project Title *
          </label>
          <input
            required
            maxLength={150}
            value={form.name}
            onChange={(e) => {
              setError("");
              setForm({ ...form, name: e.target.value });
            }}
            placeholder="e.g., Campus Smart Attendance Portal"
            className={`${portalInputClass} text-[#0F172A]`}
          />
        </div>

        <div>
          <label className="mb-1.5 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#0F172A]">
            <Crown size={13} className="text-[#15803D]" />
            <span>Invite Team Leader (Student) *</span>
          </label>
          <SearchableSelect
            options={leaderOptions}
            value={form.teamLeaderId}
            onChange={handleLeaderChange}
            disabled={loadingStudents}
            placeholder={
              loadingStudents
                ? "Loading eligible students..."
                : "Select a student to lead this team..."
            }
            searchPlaceholder="Search student by name, email, or roll no..."
            emptyMessage="No eligible student accounts found"
          />
          <p className="mt-1 text-[11px] text-[#5C6B66]">
            The selected student receives an invitation via email and in their CollabX portal (/team &amp; /projects) to accept the Team Leader role.
          </p>
        </div>

        <div>
          <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-[#0F172A]">
            Description
          </label>
          <textarea
            rows={3}
            maxLength={2000}
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            placeholder="Outline the project scope, milestones, and expected outcomes..."
            className={`${portalInputClass} resize-y text-[#0F172A]`}
          />
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-[#0F172A]">
              Initial Status
            </label>
            <select
              value={form.status}
              onChange={(e) => setForm({ ...form, status: e.target.value })}
              className={`${portalInputClass} text-[#0F172A]`}
            >
              <option value="Planning">Planning</option>
              <option value="In Progress">In Progress</option>
              <option value="On Hold">On Hold</option>
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-[#0F172A]">
              Priority
            </label>
            <select
              value={form.priority}
              onChange={(e) => setForm({ ...form, priority: e.target.value })}
              className={`${portalInputClass} text-[#0F172A]`}
            >
              <option value="Low">Low</option>
              <option value="Medium">Medium</option>
              <option value="High">High</option>
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-[#0F172A]">
              Deadline
            </label>
            <input
              type="date"
              min={todayStr}
              value={form.deadline}
              onChange={(e) => {
                setError("");
                setForm({ ...form, deadline: e.target.value });
              }}
              className={`${portalInputClass} text-[#0F172A]`}
            />
          </div>
        </div>

        <div className="rounded-2xl border border-[#D4DFD7] bg-[#FAFBF9] p-3.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <label className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#0F172A]">
                <Users size={13} className="text-[#15803D]" />
                <span>Initial Team Members (Optional)</span>
              </label>
              <p className="mt-0.5 text-[11px] text-[#5C6B66]">
                Selected squad members also receive a CollabX email invitation with a direct team link.
              </p>
            </div>
            {form.teamMembers.length > 0 && (
              <span className="rounded-full border border-[#2E8B63]/30 bg-[#E3F3EB] px-2.5 py-0.5 text-[10px] font-bold text-[#1E6B4B]">
                {form.teamMembers.length} selected
              </span>
            )}
          </div>

          <div className="relative mt-2">
            <Search
              size={14}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#5C6B66]"
            />
            <input
              type="text"
              value={memberSearch}
              onChange={(e) => setMemberSearch(e.target.value)}
              placeholder="Filter students to add as squad members..."
              className="w-full rounded-xl border border-[#D4DFD7] bg-white py-1.5 pl-8 pr-8 text-xs font-medium text-[#0F172A] outline-none transition focus:border-[#15803D] focus:ring-2 focus:ring-[#22C55E]/20"
            />
            {memberSearch && (
              <button
                type="button"
                onClick={() => setMemberSearch("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#5C6B66] hover:text-[#0F172A]"
              >
                <X size={13} />
              </button>
            )}
          </div>

          <div className="mt-2 max-h-36 space-y-1 overflow-y-auto pr-1 scrollbar-thin">
            {loadingStudents ? (
              <p className="py-3 text-center text-xs text-[#5C6B66]">
                Loading students...
              </p>
            ) : memberCandidates.length === 0 ? (
              <p className="py-3 text-center text-xs text-[#5C6B66]">
                {students.length <= 1
                  ? "No additional students available."
                  : "No matching students found."}
              </p>
            ) : (
              memberCandidates.slice(0, 60).map((s) => {
                const selected = form.teamMembers.includes(String(s.id));
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => toggleMember(s.id)}
                    className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-1.5 text-left text-xs transition ${
                      selected
                        ? "border-[#2E8B63]/40 bg-[#E3F3EB]/75 text-[#141A18]"
                        : "border-transparent bg-white text-[#0F172A] hover:border-[#D4DFD7]"
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="truncate font-bold">{s.name}</p>
                      <p className="truncate text-[10px] text-[#5C6B66]">
                        {s.email}
                        {s.roll_no ? ` · ${s.roll_no}` : ""}
                      </p>
                    </div>
                    <span
                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition ${
                        selected
                          ? "border-[#141A17] bg-[#141A17] text-[#BEF264]"
                          : "border-[#C5D4CA] bg-white"
                      }`}
                    >
                      {selected && <Check size={11} strokeWidth={2.5} />}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </form>
    </Modal>
  );
}
