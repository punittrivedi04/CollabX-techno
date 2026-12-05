import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  Activity,
  ArrowLeft,
  ArrowRightLeft,
  Award,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Crown,
  Edit2,
  ExternalLink,
  FolderKanban,
  Globe,
  MessageSquare,
  Plus,
  Presentation,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";

import api from "../../services/api";
import {
  calculateProjectProgress,
  formatDate,
  getErrorMessage,
  getInitials,
  isValidHttpUrl,
  resolveProjectStatus,
  timeAgo,
} from "../../utils/portalHelpers";
import EmbeddedProjectChat from "../../components/portal/EmbeddedProjectChat";
import SearchableSelect from "../../components/portal/SearchableSelect";
import CalendarMeetingsSection from "../../components/portal/CalendarMeetingsSection";
import WeeklyUpdatesSection from "../../components/portal/WeeklyUpdatesSection";
import {
  ConfirmDialog,
  EmptyState,
  ErrorAlert,
  LoadingState,
  Modal,
  ProgressBar,
  SectionCard,
  SuccessAlert,
  portalInputClass,
  portalPrimaryBtnClass,
  portalSecondaryBtnClass,
} from "../../components/portal/PortalUI";

function NeutralPill({ label }) {
  return (
    <span className="inline-flex shrink-0 items-center rounded-md border border-black/12 bg-white px-2 py-0.5 text-[10px] font-bold text-neutral-800 dark:border-white/14 dark:bg-[#08080A] dark:text-neutral-200">
      {label}
    </span>
  );
}

export default function AdminTeamDetail() {
  const { projectId } = useParams();
  // Chat stays collapsed by default; all team details remain visible in a single scroll
  const [showChat, setShowChat] = useState(false);
  const chatSectionRef = useRef(null);

  const handleToggleChat = () => {
    setShowChat((prev) => {
      const next = !prev;
      if (next) {
        requestAnimationFrame(() => {
          const el = chatSectionRef.current;
          if (!el) return;
          const rect = el.getBoundingClientRect();
          const headerOffset = 88;
          const isClippedBelow = rect.bottom > window.innerHeight;
          const isAboveHeader = rect.top < headerOffset;
          if (isAboveHeader) {
            window.scrollTo({
              top: Math.max(0, window.scrollY + rect.top - headerOffset),
              behavior: "smooth",
            });
          } else if (isClippedBelow) {
            const desiredDelta = Math.min(
              rect.bottom - window.innerHeight + 24,
              rect.top - headerOffset,
            );
            if (desiredDelta > 0) {
              window.scrollBy({ top: desiredDelta, behavior: "smooth" });
            }
          }
        });
      }
      return next;
    });
  };

  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [mentors, setMentors] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const [showReassign, setShowReassign] = useState(false);
  const [selectedMentorId, setSelectedMentorId] = useState("");
  const [showAddMentor, setShowAddMentor] = useState(false);
  const [addMentorId, setAddMentorId] = useState("");
  const [removingMentorId, setRemovingMentorId] = useState(null);

  // Project Delete state
  const [showDeleteProject, setShowDeleteProject] = useState(false);
  const [deletingProject, setDeletingProject] = useState(false);

  // Direct Team Membership & Leader state
  const [showAddMember, setShowAddMember] = useState(false);
  const [availableStudents, setAvailableStudents] = useState([]);
  const [loadingStudents, setLoadingStudents] = useState(false);
  const [selectedStudentId, setSelectedStudentId] = useState("");
  const [addingMember, setAddingMember] = useState(false);
  const [memberToRemove, setMemberToRemove] = useState(null);
  const [replacementLeaderId, setReplacementLeaderId] = useState("");
  const [removingMember, setRemovingMember] = useState(false);
  const [showAssignLeader, setShowAssignLeader] = useState(false);
  const [leaderCandidates, setLeaderCandidates] = useState([]);
  const [loadingLeaderCandidates, setLoadingLeaderCandidates] = useState(false);
  const [selectedLeaderId, setSelectedLeaderId] = useState("");
  const [assigningLeader, setAssigningLeader] = useState(false);

  // Deliverables update state
  const [showEditDeliverables, setShowEditDeliverables] = useState(false);
  const [deliverablesForm, setDeliverablesForm] = useState({
    githubUrl: "",
    demoUrl: "",
    pptUrl: "",
  });
  const [savingDeliverables, setSavingDeliverables] = useState(false);

  // Task management state
  const [showTaskModal, setShowTaskModal] = useState(false);
  const [editingTask, setEditingTask] = useState(null);
  const [taskForm, setTaskForm] = useState({
    title: "",
    description: "",
    priority: "Medium",
    status: "Todo",
    assignedTo: "",
    dueDate: "",
  });
  const [savingTask, setSavingTask] = useState(false);
  const [taskToDelete, setTaskToDelete] = useState(null);
  const [deletingTask, setDeletingTask] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [teamRes, mentorsRes, activitiesRes] = await Promise.all([
        api.get(`/admin/teams/${projectId}`),
        api.get("/admin/mentors"),
        api
          .get(`/activities/project/${projectId}`, { params: { all: true } })
          .catch(() => null),
      ]);
      const payload = teamRes.data?.data || teamRes.data;
      const allProjectActivities = Array.isArray(
        activitiesRes?.data?.activities,
      )
        ? activitiesRes.data.activities
        : Array.isArray(payload?.recentActivities)
          ? payload.recentActivities
          : [];
      setData({
        ...payload,
        recentActivities: allProjectActivities,
      });
      setMentors(
        (Array.isArray(mentorsRes.data?.mentors)
          ? mentorsRes.data.mentors
          : []
        ).filter((m) => m.is_active !== false),
      );
      setSelectedMentorId(
        payload?.team?.mentor?.id ? String(payload.team.mentor.id) : "",
      );
    } catch (err) {
      setError(getErrorMessage(err, "Unable to load team details."));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    setShowChat(false);
    load();
  }, [load]);

  const handleReassignMentor = async (e) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError("");
    setSuccess("");
    try {
      await api.patch(`/admin/projects/${projectId}/reassign-mentor`, {
        mentor_id: selectedMentorId ? Number(selectedMentorId) : null,
      });
      setSuccess(
        "Project mentor reassigned cleanly. Tasks, chats, and Drive resources remain intact.",
      );
      setShowReassign(false);
      await load();
    } catch (err) {
      setError(getErrorMessage(err, "Unable to reassign project mentor."));
    } finally {
      setSaving(false);
    }
  };

  const handleAddMentor = async (e) => {
    e.preventDefault();
    if (saving || !addMentorId) return;
    setSaving(true);
    setError("");
    setSuccess("");
    try {
      const res = await api.post(`/admin/projects/${projectId}/mentors`, {
        mentorId: Number(addMentorId),
      });
      setSuccess(
        res.data?.message || "Faculty mentor added to project successfully.",
      );
      setShowAddMentor(false);
      setAddMentorId("");
      await load();
    } catch (err) {
      setError(getErrorMessage(err, "Unable to add mentor to project."));
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveMentor = async (mentorId) => {
    if (!mentorId || removingMentorId) return;
    setRemovingMentorId(mentorId);
    setError("");
    setSuccess("");
    try {
      const res = await api.delete(
        `/admin/projects/${projectId}/mentors/${mentorId}`,
      );
      setSuccess(
        res.data?.message || "Mentor removed from project successfully.",
      );
      await load();
    } catch (err) {
      setError(getErrorMessage(err, "Unable to remove mentor from project."));
    } finally {
      setRemovingMentorId(null);
    }
  };

  const handleDeleteProject = async () => {
    if (deletingProject) return;
    setDeletingProject(true);
    setError("");
    try {
      await api.delete(`/projects/${projectId}`);
      navigate("/admin/teams", { replace: true });
    } catch (err) {
      setError(getErrorMessage(err, "Unable to delete project."));
      setDeletingProject(false);
      setShowDeleteProject(false);
    }
  };

  const isEligibleStudentUser = (u) => {
    if (!u || u.is_active === false || u.is_verified === false) return false;
    return String(u.role || "student").toLowerCase().trim() === "student";
  };

  const handleOpenAddMember = async () => {
    setShowAddMember(true);
    setSelectedStudentId("");
    setLoadingStudents(true);
    try {
      const res = await api.get("/admin/students", { params: { limit: 200 } });
      const list = Array.isArray(res.data?.students) ? res.data.students : [];
      const enrolledIds = new Set([
        ...(data?.team?.owner?.id ? [Number(data.team.owner.id)] : []),
        ...(data?.team?.teamLeader?.id ? [Number(data.team.teamLeader.id)] : []),
        ...(Array.isArray(data?.team?.members)
          ? data.team.members.map((m) => Number(m.id))
          : []),
      ]);
      const candidates = list.filter(
        (s) => isEligibleStudentUser(s) && !enrolledIds.has(Number(s.id)),
      );
      setAvailableStudents(candidates);
      if (candidates.length > 0) {
        setSelectedStudentId(String(candidates[0].id));
      }
    } catch {
      setAvailableStudents([]);
    } finally {
      setLoadingStudents(false);
    }
  };

  const handleAddMember = async (e) => {
    e.preventDefault();
    if (addingMember || !selectedStudentId) return;
    setAddingMember(true);
    setError("");
    setSuccess("");
    try {
      await api.post(`/admin/teams/${projectId}/members`, {
        userId: Number(selectedStudentId),
        role: "member",
      });
      setSuccess("Student added to team cleanly.");
      setShowAddMember(false);
      await load();
    } catch (err) {
      setError(getErrorMessage(err, "Unable to add member to team."));
    } finally {
      setAddingMember(false);
    }
  };

  const handleOpenAssignLeader = async () => {
    setShowAssignLeader(true);
    setSelectedLeaderId("");
    setLoadingLeaderCandidates(true);
    try {
      const res = await api.get("/admin/students", { params: { limit: 200 } });
      const list = Array.isArray(res.data?.students) ? res.data.students : [];
      const currentLeaderId = Number(
        data?.team?.teamLeader?.id || data?.team?.owner?.id || 0,
      );
      const squadIds = new Set(
        (Array.isArray(data?.team?.members) ? data.team.members : []).map((m) =>
          Number(m.id),
        ),
      );
      const eligible = list
        .filter(
          (s) =>
            isEligibleStudentUser(s) &&
            Number(s.id) !== currentLeaderId,
        )
        .sort((a, b) => {
          const aInSquad = squadIds.has(Number(a.id)) ? 0 : 1;
          const bInSquad = squadIds.has(Number(b.id)) ? 0 : 1;
          if (aInSquad !== bInSquad) return aInSquad - bInSquad;
          return String(a.name || "").localeCompare(String(b.name || ""));
        })
        .map((s) => ({
          ...s,
          inSquad: squadIds.has(Number(s.id)),
        }));
      setLeaderCandidates(eligible);
      if (eligible.length > 0) {
        setSelectedLeaderId(String(eligible[0].id));
      }
    } catch {
      setLeaderCandidates([]);
    } finally {
      setLoadingLeaderCandidates(false);
    }
  };

  const handleAssignLeader = async (e) => {
    e.preventDefault();
    if (assigningLeader || !selectedLeaderId) return;
    setAssigningLeader(true);
    setError("");
    setSuccess("");
    try {
      const res = await api.patch(`/admin/teams/${projectId}/leader`, {
        teamLeaderId: Number(selectedLeaderId),
      });
      setSuccess(res.data?.message || "Team Leader updated successfully.");
      setShowAssignLeader(false);
      await load();
    } catch (err) {
      setError(getErrorMessage(err, "Unable to assign Team Leader."));
    } finally {
      setAssigningLeader(false);
    }
  };

  const handlePromoteMemberToLeader = async (member) => {
    if (assigningLeader || !member?.id) return;
    setAssigningLeader(true);
    setError("");
    setSuccess("");
    try {
      const res = await api.patch(`/admin/teams/${projectId}/leader`, {
        teamLeaderId: Number(member.id),
      });
      setSuccess(res.data?.message || `${member.name} is now Team Leader.`);
      await load();
    } catch (err) {
      setError(getErrorMessage(err, "Unable to assign Team Leader."));
    } finally {
      setAssigningLeader(false);
    }
  };

  const handleRemoveMember = async () => {
    if (removingMember || !memberToRemove) return;
    setRemovingMember(true);
    setError("");
    setSuccess("");
    try {
      const payload =
        memberToRemove.isLeader && replacementLeaderId
          ? { newLeaderId: Number(replacementLeaderId) }
          : undefined;
      const res = await api.delete(
        `/admin/teams/${projectId}/members/${memberToRemove.id}`,
        payload ? { data: payload } : undefined,
      );
      setSuccess(
        res.data?.message ||
          (memberToRemove.isLeader
            ? "Team Leader removed cleanly."
            : "Team member removed cleanly."),
      );
      setMemberToRemove(null);
      setReplacementLeaderId("");
      await load();
    } catch (err) {
      setError(getErrorMessage(err, "Unable to remove team member."));
    } finally {
      setRemovingMember(false);
    }
  };

  const handleOpenEditDeliverables = () => {
    setDeliverablesForm({
      githubUrl: data?.deliverables?.githubUrl || data?.resources?.githubUrl || "",
      demoUrl: data?.deliverables?.demoUrl || data?.resources?.demoUrl || "",
      pptUrl: data?.deliverables?.pptUrl || data?.resources?.pptUrl || "",
    });
    setShowEditDeliverables(true);
  };

  const handleSaveDeliverables = async (e) => {
    e.preventDefault();
    if (savingDeliverables) return;
    setSavingDeliverables(true);
    setError("");
    setSuccess("");
    try {
      await api.put(`/projects/${projectId}`, deliverablesForm);
      setSuccess("Project deliverable links updated cleanly.");
      setShowEditDeliverables(false);
      await load();
    } catch (err) {
      setError(getErrorMessage(err, "Unable to update project deliverables."));
    } finally {
      setSavingDeliverables(false);
    }
  };

  const handleOpenCreateTask = () => {
    setEditingTask(null);
    setTaskForm({
      title: "",
      description: "",
      priority: "Medium",
      status: "Todo",
      assignedTo: data?.team?.teamLeader?.id ? String(data.team.teamLeader.id) : "",
      dueDate: "",
    });
    setShowTaskModal(true);
  };

  const handleOpenEditTask = (t) => {
    setEditingTask(t);
    setTaskForm({
      title: t.title || "",
      description: t.description || "",
      priority: ["Low", "Medium", "High"].includes(t.priority) ? t.priority : "Medium",
      status: ["Todo", "In Progress", "In Review", "Completed"].includes(t.status) ? t.status : "Todo",
      assignedTo: t.assignedTo?.id ? String(t.assignedTo.id) : "",
      dueDate: t.dueDate ? String(t.dueDate).split("T")[0] : "",
    });
    setShowTaskModal(true);
  };

  const handleSaveTask = async (e) => {
    e.preventDefault();
    if (savingTask) return;
    setSavingTask(true);
    setError("");
    setSuccess("");
    try {
      const payload = {
        title: taskForm.title.trim(),
        description: taskForm.description ? taskForm.description.trim() : "",
        priority: taskForm.priority,
        status: taskForm.status,
        assignedTo: taskForm.assignedTo ? Number(taskForm.assignedTo) : null,
        dueDate: taskForm.dueDate || null,
      };
      if (editingTask) {
        await api.put(`/tasks/${editingTask.id}`, payload);
        setSuccess("Task updated successfully.");
      } else {
        await api.post("/tasks", {
          ...payload,
          projectId: Number(projectId),
        });
        setSuccess("Task created successfully.");
      }
      setShowTaskModal(false);
      await load();
    } catch (err) {
      setError(getErrorMessage(err, "Unable to save task."));
    } finally {
      setSavingTask(false);
    }
  };

  const handleDeleteTask = async () => {
    if (deletingTask || !taskToDelete) return;
    setDeletingTask(true);
    setError("");
    setSuccess("");
    try {
      await api.delete(`/tasks/${taskToDelete.id}`);
      setSuccess("Task deleted successfully.");
      setTaskToDelete(null);
      await load();
    } catch (err) {
      setError(getErrorMessage(err, "Unable to delete task."));
    } finally {
      setDeletingTask(false);
    }
  };

  if (loading) return <LoadingState label="Loading team & project details..." />;

  if (!data?.team) {
    return (
      <div className="space-y-4 text-neutral-950 dark:text-white">
        <ErrorAlert message={error || "Team/Project not found."} />
        <Link
          to="/admin/teams"
          className={`${portalSecondaryBtnClass} rounded-xl border-black/15 bg-white text-neutral-900 hover:border-black/35 hover:bg-neutral-50 dark:!border-white/15 dark:!bg-[#08080A] dark:!text-white dark:hover:!bg-[#141418]`}
        >
          <ArrowLeft size={15} strokeWidth={1.85} />
          <span>Back to Teams</span>
        </Link>
      </div>
    );
  }

  const { team, resources = {}, tasks = [], recentActivities = [] } = data;
  const assignedMentors =
    Array.isArray(team.mentors) && team.mentors.length > 0
      ? team.mentors
      : team.mentor
        ? [team.mentor]
        : [];
  const assignedMentorIds = new Set(assignedMentors.map((m) => Number(m.id)));
  const availableMentorsToAdd = mentors.filter(
    (m) => !assignedMentorIds.has(Number(m.id)),
  );
  const memberCount =
    Number(team.memberCount) ||
    (Array.isArray(team.members) ? team.members.length : 0);
  const completedTasksCount = Number(team.taskProgress?.completed) || 0;
  const totalTasksCount = Number(team.taskProgress?.total) || 0;
  const pendingTasksCount = Number(team.taskProgress?.pending) || 0;

  const resourceLinks = [
    {
      label: "GitHub Repository",
      url: resources.githubUrl,
      icon: FolderKanban,
    },
    {
      label: "Live Demo / Drive Folder",
      url: resources.demoUrl,
      icon: Globe,
    },
    {
      label: "Presentation / PPT Link",
      url: resources.pptUrl,
      icon: Presentation,
    },
  ];

  return (
    <div className="space-y-6 text-neutral-950 dark:text-white">
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/admin/teams"
          className={`${portalSecondaryBtnClass} rounded-xl border-black/15 bg-white text-neutral-900 hover:border-black/35 hover:bg-neutral-50 dark:!border-white/15 dark:!bg-[#08080A] dark:!text-white dark:hover:!bg-[#141418]`}
        >
          <ArrowLeft size={15} strokeWidth={1.85} />
          <span>Back to Teams</span>
        </Link>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setAddMentorId(
                availableMentorsToAdd[0]?.id
                  ? String(availableMentorsToAdd[0].id)
                  : "",
              );
              setShowAddMentor(true);
            }}
            className={`${portalSecondaryBtnClass} cursor-pointer rounded-xl border-black/15 bg-white text-neutral-900 hover:border-black/35 hover:bg-neutral-50 dark:!border-white/15 dark:!bg-[#08080A] dark:!text-white dark:hover:!bg-[#141418]`}
          >
            <UserPlus size={14} strokeWidth={1.85} />
            <span>Add Mentor</span>
          </button>
          <button
            type="button"
            onClick={() => setShowReassign(true)}
            className={`${portalSecondaryBtnClass} cursor-pointer rounded-xl border-black/15 bg-white text-neutral-900 hover:border-black/35 hover:bg-neutral-50 dark:!border-white/15 dark:!bg-[#08080A] dark:!text-white dark:hover:!bg-[#141418]`}
          >
            <ArrowRightLeft size={14} strokeWidth={1.85} />
            <span>Reassign Mentor</span>
          </button>
          <button
            type="button"
            onClick={() => setShowDeleteProject(true)}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2 text-xs font-bold text-rose-700 transition hover:bg-rose-100 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300 dark:hover:bg-rose-900/60"
          >
            <Trash2 size={14} strokeWidth={1.85} />
            <span>Delete Project</span>
          </button>
        </div>
      </div>

      <ErrorAlert message={error} onDismiss={() => setError("")} />
      <SuccessAlert message={success} onDismiss={() => setSuccess("")} />

      {/* Header Summary Card */}
      <div className="rounded-2xl border border-black/12 bg-white p-6 shadow-2xs dark:border-white/12 dark:bg-[#08080A]">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-start">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-extrabold tracking-tight text-neutral-950 dark:text-white">
                {team.title}
              </h1>
              <NeutralPill label={resolveProjectStatus(team)} />
              {team.priority && <NeutralPill label={team.priority} />}
            </div>
            {team.description && (
              <p className="mt-2 max-w-3xl text-sm leading-relaxed text-neutral-600 dark:text-neutral-400">
                {team.description}
              </p>
            )}
          </div>

          <div className="flex flex-wrap gap-3 text-xs">
            <div className="rounded-xl border border-black/10 bg-neutral-50 px-4 py-3 dark:border-white/10 dark:bg-[#101014]">
              <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                Assigned {assignedMentors.length > 1 ? `Mentors (${assignedMentors.length})` : "Mentor"}
              </p>
              {assignedMentors.length > 0 ? (
                <div className="mt-1.5 flex flex-wrap gap-2">
                  {assignedMentors.map((mentor) => (
                    <div
                      key={mentor.id}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-black/10 bg-white px-2.5 py-1 text-xs font-bold text-neutral-950 dark:border-white/15 dark:bg-[#08080A] dark:text-white"
                    >
                      <Link
                        to={`/admin/mentors/${mentor.id}`}
                        className="inline-flex items-center gap-1 hover:underline"
                      >
                        <Award size={12} strokeWidth={1.85} />
                        <span>{mentor.name}</span>
                      </Link>
                      <button
                        type="button"
                        onClick={() => handleRemoveMentor(mentor.id)}
                        disabled={removingMentorId === mentor.id}
                        title="Remove mentor from project"
                        className="ml-1 inline-flex cursor-pointer items-center text-red-600 hover:text-red-700 disabled:opacity-50 dark:text-red-400 dark:hover:text-red-300"
                      >
                        <Trash2 size={12} strokeWidth={2} />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="mt-1 text-sm font-semibold text-neutral-500 dark:text-neutral-400">
                  Unassigned
                </p>
              )}
            </div>

            <div className="rounded-xl border border-black/10 bg-neutral-50 px-4 py-3 dark:border-white/10 dark:bg-[#101014]">
              <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                Deadline
              </p>
              <p className="mt-1 inline-flex items-center gap-1.5 text-sm font-extrabold tabular-nums text-neutral-950 dark:text-white">
                <CalendarClock size={14} strokeWidth={1.85} />
                <span>{formatDate(team.deadline)}</span>
              </p>
            </div>
          </div>
        </div>

        <div className="mt-5">
          <div className="mb-1.5 flex items-center justify-between text-xs font-bold tabular-nums">
            <span className="text-neutral-600 dark:text-neutral-400">
              Project Progress · {completedTasksCount}/{totalTasksCount} Tasks
              Completed
            </span>
          </div>
          <ProgressBar
            value={calculateProjectProgress(team)}
            showLabel
            height="h-2"
          />
        </div>

        {/* Optional Official Team Chat Toggle */}
        <div className="mt-5 flex flex-wrap gap-2 border-t border-black/10 pt-4 dark:border-white/10">
          <button
            type="button"
            onClick={handleToggleChat}
            aria-expanded={showChat}
            className={`inline-flex cursor-pointer items-center gap-2 rounded-xl border px-4 py-2 text-xs font-bold transition ${
              showChat
                ? "border-black/25 bg-neutral-950 text-white dark:border-white/25 dark:bg-white dark:text-black"
                : "border-black/15 bg-neutral-50 text-neutral-900 hover:border-black/35 hover:bg-neutral-100 dark:border-white/15 dark:bg-[#101014] dark:text-white dark:hover:border-white/35 dark:hover:bg-[#18181E]"
            }`}
          >
            <MessageSquare size={14} strokeWidth={1.85} className="shrink-0" />
            <span>
              {showChat ? "Hide Official Team Chat" : "Official Team Chat"}
            </span>
            {showChat ? (
              <ChevronUp size={14} strokeWidth={1.85} className="shrink-0" />
            ) : (
              <ChevronDown size={14} strokeWidth={1.85} className="shrink-0" />
            )}
          </button>
        </div>
      </div>

      {showChat && (
        <div ref={chatSectionRef} className="scroll-mt-24">
          <EmbeddedProjectChat projectId={team.id} projectTitle={team.title} />
        </div>
      )}

      {/* Members & Deliverables */}
      <div className="grid gap-6 lg:grid-cols-2">
        <SectionCard
          title={`Team Roster (${memberCount})`}
          subtitle="Student Team Leader and enrolled students (mentors cannot lead squads)"
          action={
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleOpenAssignLeader}
                className={`${portalSecondaryBtnClass} cursor-pointer rounded-xl px-3 py-1.5 text-xs dark:!border-white/15 dark:!bg-[#101014] dark:!text-white dark:hover:!bg-[#18181E]`}
              >
                <Crown size={13} strokeWidth={1.85} />
                <span>{team.teamLeader ? "Change Leader" : "Assign Leader"}</span>
              </button>
              <button
                type="button"
                onClick={handleOpenAddMember}
                className={`${portalSecondaryBtnClass} cursor-pointer rounded-xl px-3 py-1.5 text-xs dark:!border-white/15 dark:!bg-[#101014] dark:!text-white dark:hover:!bg-[#18181E]`}
              >
                <UserPlus size={13} strokeWidth={1.85} />
                <span>Add Member</span>
              </button>
            </div>
          }
          className="dark:!border-white/12 dark:!bg-[#08080A]"
        >
          <div className="space-y-2.5">
            {team.teamLeader ? (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-black/15 bg-neutral-50 p-3.5 transition hover:border-black/35 dark:border-white/15 dark:bg-[#101014] dark:hover:border-white/35">
                <Link
                  to={`/admin/students/${team.teamLeader.id}`}
                  className="flex min-w-0 flex-1 items-center gap-3"
                >
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-neutral-950 text-xs font-extrabold text-white dark:bg-white dark:text-black">
                    {getInitials(team.teamLeader.name)}
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="truncate text-xs font-extrabold text-neutral-950 dark:text-white">
                        {team.teamLeader.name}
                      </p>
                      {(team.teamLeader.roll_no ||
                        team.teamLeader.rollNumber) && (
                        <span className="rounded-md border border-black/10 bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold text-neutral-700 dark:border-white/12 dark:bg-[#08080A] dark:text-neutral-300">
                          Roll:{" "}
                          {team.teamLeader.roll_no ||
                            team.teamLeader.rollNumber}
                        </span>
                      )}
                    </div>
                    <p className="truncate text-[11px] text-neutral-500 dark:text-neutral-400">
                      {team.teamLeader.email}
                      {team.teamLeader.roll_no || team.teamLeader.rollNumber
                        ? ` · ${
                            team.teamLeader.roll_no ||
                            team.teamLeader.rollNumber
                          }`
                        : ""}
                    </p>
                  </div>
                </Link>
                <div className="flex shrink-0 items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 rounded-md border border-black/12 bg-white px-2.5 py-1 text-[11px] font-bold text-neutral-900 dark:border-white/14 dark:bg-[#08080A] dark:text-white">
                    <Crown size={12} strokeWidth={1.9} />
                    <span>Leader</span>
                  </span>
                  <button
                    type="button"
                    title="Change Team Leader"
                    onClick={handleOpenAssignLeader}
                    className="cursor-pointer rounded-lg border border-black/10 bg-white p-1.5 text-neutral-600 transition hover:border-black/30 hover:text-neutral-950 dark:border-white/12 dark:bg-[#08080A] dark:text-neutral-300 dark:hover:border-white/30 dark:hover:text-white"
                  >
                    <ArrowRightLeft size={13} strokeWidth={1.85} />
                  </button>
                  <button
                    type="button"
                    title={`Remove Team Leader ${team.teamLeader.name}`}
                    onClick={() => {
                      setReplacementLeaderId("");
                      setMemberToRemove({ ...team.teamLeader, isLeader: true });
                    }}
                    className="cursor-pointer rounded-lg border border-transparent p-1.5 text-neutral-400 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 dark:text-neutral-500 dark:hover:border-rose-900/50 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                  >
                    <Trash2 size={13} strokeWidth={1.85} />
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-amber-300 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/20 dark:text-amber-200">
                <span className="font-semibold">
                  No student Team Leader assigned yet.
                </span>
                <button
                  type="button"
                  onClick={handleOpenAssignLeader}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-bold text-amber-900 transition hover:bg-amber-100 dark:border-amber-500/40 dark:bg-[#101014] dark:text-amber-200 dark:hover:bg-amber-950/40"
                >
                  <Crown size={12} strokeWidth={1.85} />
                  <span>Assign Leader</span>
                </button>
              </div>
            )}

            {(team.members || []).map((m) => (
              <div
                key={m.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-black/10 bg-neutral-50 p-3.5 transition hover:border-black/35 dark:border-white/10 dark:bg-[#101014] dark:hover:border-white/35"
              >
                <Link
                  to={`/admin/students/${m.id}`}
                  className="flex min-w-0 flex-1 items-center gap-3"
                >
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-black/12 bg-white text-[11px] font-bold text-neutral-900 dark:border-white/12 dark:bg-[#08080A] dark:text-white">
                    {getInitials(m.name)}
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="truncate text-xs font-bold text-neutral-950 dark:text-white">
                        {m.name}
                      </p>
                      {(m.roll_no || m.rollNumber) && (
                        <span className="rounded-md border border-black/10 bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold text-neutral-700 dark:border-white/12 dark:bg-[#08080A] dark:text-neutral-300">
                          Roll: {m.roll_no || m.rollNumber}
                        </span>
                      )}
                    </div>
                    <p className="truncate text-[11px] text-neutral-500 dark:text-neutral-400">
                      {m.email}
                      {m.roll_no || m.rollNumber
                        ? ` · ${m.roll_no || m.rollNumber}`
                        : ""}
                    </p>
                  </div>
                </Link>
                <div className="flex shrink-0 items-center gap-1.5">
                  <span className="rounded-md border border-black/10 bg-white px-2 py-0.5 text-[11px] font-semibold capitalize text-neutral-700 dark:border-white/12 dark:bg-[#08080A] dark:text-neutral-300">
                    {m.role || "Member"}
                  </span>
                  <button
                    type="button"
                    disabled={assigningLeader}
                    title={`Make ${m.name} Team Leader`}
                    onClick={() => handlePromoteMemberToLeader(m)}
                    className="cursor-pointer rounded-lg border border-black/10 bg-white p-1.5 text-neutral-600 transition hover:border-black/30 hover:text-neutral-950 disabled:opacity-50 dark:border-white/12 dark:bg-[#08080A] dark:text-neutral-300 dark:hover:border-white/30 dark:hover:text-white"
                  >
                    <Crown size={13} strokeWidth={1.85} />
                  </button>
                  <button
                    type="button"
                    title={`Remove ${m.name} from team`}
                    onClick={() => {
                      setReplacementLeaderId("");
                      setMemberToRemove({ ...m, isLeader: false });
                    }}
                    className="cursor-pointer rounded-lg border border-transparent p-1.5 text-neutral-400 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 dark:text-neutral-500 dark:hover:border-rose-900/50 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                  >
                    <Trash2 size={13} strokeWidth={1.85} />
                  </button>
                </div>
              </div>
            ))}

            {!team.teamLeader && (team.members || []).length === 0 && (
              <EmptyState icon={Users} title="No team members listed" />
            )}
          </div>
        </SectionCard>

        <SectionCard
          title="Drive Resources & Deliverables"
          subtitle="Project repositories, decks, and demos"
          action={
            <button
              type="button"
              onClick={handleOpenEditDeliverables}
              className={`${portalSecondaryBtnClass} cursor-pointer rounded-xl px-3 py-1.5 text-xs dark:!border-white/15 dark:!bg-[#101014] dark:!text-white dark:hover:!bg-[#18181E]`}
            >
              <Edit2 size={13} strokeWidth={1.85} />
              <span>Edit Links</span>
            </button>
          }
          className="dark:!border-white/12 dark:!bg-[#08080A]"
        >
          <div className="space-y-3">
            {resourceLinks.map((res) => {
              const Icon = res.icon;
              const valid = isValidHttpUrl(res.url);
              return (
                <div
                  key={res.label}
                  className="flex items-center justify-between gap-3 rounded-xl border border-black/10 bg-neutral-50 p-4 dark:border-white/10 dark:bg-[#101014]"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-black/12 bg-white text-neutral-900 dark:border-white/12 dark:bg-[#08080A] dark:text-white">
                      <Icon size={16} strokeWidth={1.85} />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-neutral-950 dark:text-white">
                        {res.label}
                      </p>
                      <p className="truncate text-[11px] text-neutral-500 dark:text-neutral-400">
                        {valid ? res.url : "Not submitted yet"}
                      </p>
                    </div>
                  </div>
                  {valid && (
                    <a
                      href={res.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-black/15 bg-white px-3 py-1.5 text-[11px] font-bold text-neutral-900 transition hover:border-black/35 dark:border-white/15 dark:bg-[#08080A] dark:text-white dark:hover:border-white/35"
                    >
                      <span>Open</span>
                      <ExternalLink size={12} strokeWidth={1.85} />
                    </a>
                  )}
                </div>
              );
            })}
          </div>
        </SectionCard>
      </div>

      {/* Faculty Mentor Project Review */}
      {team.mentorReview && (
        <div className="rounded-2xl border border-black/12 bg-white p-6 shadow-2xs dark:border-white/12 dark:bg-[#08080A]">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-black/10 pb-3 text-xs dark:border-white/10">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-md border border-black/12 bg-neutral-100 px-2.5 py-1 font-bold text-neutral-900 dark:border-white/14 dark:bg-[#101014] dark:text-white">
                <Award size={14} strokeWidth={1.85} />
                <span>Official Faculty Mentor Review</span>
              </span>
              <span className="font-medium text-neutral-500 dark:text-neutral-400">
                {team.reviewedAt
                  ? `Evaluated on ${formatDate(team.reviewedAt)}`
                  : "Verified Evaluation"}
              </span>
            </div>
            <span className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400">
              Restricted: Team, Mentor &amp; Leadership Only
            </span>
          </div>
          <div className="mt-4">
            <p className="whitespace-pre-wrap text-sm font-medium leading-relaxed text-neutral-950 dark:text-neutral-100">
              {team.mentorReview}
            </p>
            {team.mentor?.name && (
              <p className="mt-3 text-xs font-bold text-neutral-500 dark:text-neutral-400">
                — {team.mentor.name} (Faculty Mentor)
              </p>
            )}
          </div>
        </div>
      )}

      {/* Tasks List */}
      <SectionCard
        title={`Project Tasks (${tasks.length})`}
        subtitle={`${completedTasksCount} completed · ${pendingTasksCount} pending`}
        action={
          <button
            type="button"
            onClick={handleOpenCreateTask}
            className={`${portalSecondaryBtnClass} cursor-pointer rounded-xl px-3 py-1.5 text-xs dark:!border-white/15 dark:!bg-[#101014] dark:!text-white dark:hover:!bg-[#18181E]`}
          >
            <Plus size={13} strokeWidth={1.85} />
            <span>Add Task</span>
          </button>
        }
        className="dark:!border-white/12 dark:!bg-[#08080A]"
      >
        {tasks.length === 0 ? (
          <EmptyState
            icon={CheckCircle2}
            title="No tasks yet"
            description="Tasks created for this team will appear here."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-xs">
              <thead className="border-b border-black/10 text-[11px] font-bold uppercase tracking-wider text-neutral-500 dark:border-white/10 dark:text-neutral-400">
                <tr>
                  <th className="py-2.5 pr-4">Task</th>
                  <th className="px-3 py-2.5">Assignee</th>
                  <th className="px-3 py-2.5">Priority</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5 tabular-nums">Due Date</th>
                  <th className="py-2.5 pl-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/10 dark:divide-white/10">
                {tasks.map((t) => (
                  <tr key={t.id}>
                    <td className="py-3 pr-4">
                      <p className="font-bold text-neutral-950 dark:text-white">
                        {t.title}
                      </p>
                      {t.description && (
                        <p className="mt-0.5 line-clamp-1 text-[11px] text-neutral-500 dark:text-neutral-400">
                          {t.description}
                        </p>
                      )}
                    </td>
                    <td className="px-3 py-3 text-neutral-700 dark:text-neutral-300">
                      {t.assignedTo?.name || "Unassigned"}
                    </td>
                    <td className="px-3 py-3">
                      <NeutralPill label={t.priority || "Normal"} />
                    </td>
                    <td className="px-3 py-3">
                      <NeutralPill label={t.status || "Pending"} />
                    </td>
                    <td className="px-3 py-3 tabular-nums text-neutral-500 dark:text-neutral-400">
                      {formatDate(t.dueDate)}
                    </td>
                    <td className="py-3 pl-3 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          title="Edit Task"
                          onClick={() => handleOpenEditTask(t)}
                          className="cursor-pointer rounded-lg border border-black/10 bg-white p-1.5 text-neutral-600 transition hover:border-black/30 hover:text-neutral-950 dark:border-white/10 dark:bg-[#101014] dark:text-neutral-300 dark:hover:text-white"
                        >
                          <Edit2 size={13} strokeWidth={1.85} />
                        </button>
                        <button
                          type="button"
                          title="Delete Task"
                          onClick={() => setTaskToDelete(t)}
                          className="cursor-pointer rounded-lg border border-black/10 bg-white p-1.5 text-neutral-600 transition hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 dark:border-white/10 dark:bg-[#101014] dark:text-neutral-300 dark:hover:border-rose-900/50 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                        >
                          <Trash2 size={13} strokeWidth={1.85} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      {/* Calendar & Meetings + Weekly Updates */}
      <CalendarMeetingsSection
        projectId={projectId}
        canSchedule={true}
        variant="portal"
      />

      <WeeklyUpdatesSection
        projectId={projectId}
        canWrite={true}
        variant="portal"
      />

      {/* Project Activities */}
      <SectionCard
        title={`Project Activity Logs (${recentActivities.length})`}
        className="dark:!border-white/12 dark:!bg-[#08080A]"
      >
        {recentActivities.length === 0 ? (
          <EmptyState icon={Activity} title="No project activities logged yet" />
        ) : (
          <div className="max-h-[480px] divide-y divide-black/10 overflow-y-auto pr-1 dark:divide-white/10">
            {recentActivities.map((act) => (
              <div
                key={act.id}
                className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0"
              >
                <div>
                  <p className="text-xs font-semibold text-neutral-950 dark:text-white">
                    {act.description}
                  </p>
                  <p className="mt-0.5 text-[11px] text-neutral-500 dark:text-neutral-400">
                    {act.user?.name || "System"} · {act.action}
                  </p>
                </div>
                <span className="shrink-0 text-[11px] text-neutral-500 dark:text-neutral-400">
                  {timeAgo(act.createdAt)}
                </span>
              </div>
            ))}
          </div>
        )}
      </SectionCard>

      {/* Reassign Mentor Modal */}
      <Modal
        open={showReassign}
        onClose={() => !saving && setShowReassign(false)}
        title="Reassign Project Mentor"
        description={`Change the faculty mentor for "${team.title}". All tasks, chats, team members, and resources stay intact.`}
        footer={
          <>
            <button
              type="button"
              onClick={() => setShowReassign(false)}
              disabled={saving}
              className={`${portalSecondaryBtnClass} rounded-xl dark:!border-white/15 dark:!bg-[#101014] dark:!text-white`}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="reassign-mentor-form"
              disabled={saving}
              className={`${portalPrimaryBtnClass} rounded-xl dark:!border-white/15 dark:!bg-white dark:!text-black dark:hover:!bg-neutral-200`}
            >
              <span>
                {saving ? "Reassigning..." : "Confirm Reassignment"}
              </span>
            </button>
          </>
        }
      >
        <form
          id="reassign-mentor-form"
          onSubmit={handleReassignMentor}
          className="min-h-[280px] space-y-4"
        >
          <div>
            <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
              Target Faculty Mentor
            </label>
            <SearchableSelect
              options={mentors.map((m) => ({
                value: String(m.id),
                label: m.name,
              }))}
              value={selectedMentorId}
              onChange={setSelectedMentorId}
              placeholder="Search a Faculty Mentor by name..."
              searchPlaceholder="Type mentor name..."
              allowEmpty
              emptyOptionLabel="Unassign Mentor"
            />
          </div>
        </form>
      </Modal>

      {/* Add Co-Mentor Modal */}
      <Modal
        open={showAddMentor}
        onClose={() => !saving && setShowAddMentor(false)}
        title="Add Faculty Mentor"
        description={`Assign an additional faculty mentor to "${team.title}".`}
        footer={
          <>
            <button
              type="button"
              onClick={() => setShowAddMentor(false)}
              disabled={saving}
              className={`${portalSecondaryBtnClass} rounded-xl dark:!border-white/15 dark:!bg-[#101014] dark:!text-white`}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="add-mentor-form"
              disabled={saving || !addMentorId}
              className={`${portalPrimaryBtnClass} rounded-xl dark:!border-white/15 dark:!bg-white dark:!text-black dark:hover:!bg-neutral-200`}
            >
              <span>{saving ? "Adding..." : "Add Mentor"}</span>
            </button>
          </>
        }
      >
        <form
          id="add-mentor-form"
          onSubmit={handleAddMentor}
          className="min-h-[260px] space-y-4"
        >
          <div>
            <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
              Faculty Mentor
            </label>
            <SearchableSelect
              options={availableMentorsToAdd.map((m) => ({
                value: String(m.id),
                label: m.name,
              }))}
              value={addMentorId}
              onChange={setAddMentorId}
              placeholder="Search an unassigned Faculty Mentor..."
              searchPlaceholder="Type mentor name..."
            />
          </div>
        </form>
      </Modal>

      {/* Delete Project Confirmation */}
      <ConfirmDialog
        open={showDeleteProject}
        title="Delete Project Permanently"
        message={`Are you sure you want to permanently delete "${team.title}"? All project tasks, member associations, deliverables, and team chat channels will be permanently removed. This action cannot be undone.`}
        confirmLabel="Delete Project"
        tone="danger"
        busy={deletingProject}
        onConfirm={handleDeleteProject}
        onClose={() => !deletingProject && setShowDeleteProject(false)}
      />

      {/* Add Team Member Modal */}
      <Modal
        open={showAddMember}
        onClose={() => !addingMember && setShowAddMember(false)}
        title="Add Team Member"
        description={`Enroll an active student directly into "${team.title}" without requiring an invitation link.`}
        footer={
          <>
            <button
              type="button"
              onClick={() => setShowAddMember(false)}
              disabled={addingMember}
              className={`${portalSecondaryBtnClass} rounded-xl dark:!border-white/15 dark:!bg-[#101014] dark:!text-white`}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="admin-add-member-form"
              disabled={addingMember || !selectedStudentId}
              className={`${portalPrimaryBtnClass} rounded-xl dark:!border-white/15 dark:!bg-white dark:!text-black dark:hover:!bg-neutral-200`}
            >
              <span>{addingMember ? "Adding..." : "Add to Squad"}</span>
            </button>
          </>
        }
      >
        <form
          id="admin-add-member-form"
          onSubmit={handleAddMember}
          className="min-h-[220px] space-y-4"
        >
          <div>
            <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
              Select Eligible Student *
            </label>
            {loadingStudents ? (
              <p className="text-xs text-neutral-500">Loading student directory...</p>
            ) : availableStudents.length === 0 ? (
              <p className="text-xs text-neutral-500">
                No unassigned active students available.
              </p>
            ) : (
              <SearchableSelect
                options={availableStudents.map((s) => ({
                  value: String(s.id),
                  label: `${s.name} (${s.email}${s.roll_no ? ` · Roll: ${s.roll_no}` : ""})`,
                }))}
                value={selectedStudentId}
                onChange={setSelectedStudentId}
                placeholder="Search and select student..."
                searchPlaceholder="Type name or roll number..."
              />
            )}
          </div>
        </form>
      </Modal>

      {/* Assign / Change Team Leader Modal */}
      <Modal
        open={showAssignLeader}
        onClose={() => !assigningLeader && setShowAssignLeader(false)}
        title={team.teamLeader ? "Change Team Leader" : "Assign Team Leader"}
        description={`Select an active verified student to lead "${team.title}". Faculty Mentors can never be assigned as Team Leader.`}
        footer={
          <>
            <button
              type="button"
              onClick={() => setShowAssignLeader(false)}
              disabled={assigningLeader}
              className={`${portalSecondaryBtnClass} rounded-xl dark:!border-white/15 dark:!bg-[#101014] dark:!text-white`}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="admin-assign-leader-form"
              disabled={assigningLeader || !selectedLeaderId}
              className={`${portalPrimaryBtnClass} rounded-xl dark:!border-white/15 dark:!bg-white dark:!text-black dark:hover:!bg-neutral-200`}
            >
              <span>
                {assigningLeader
                  ? "Saving..."
                  : team.teamLeader
                    ? "Update Leader"
                    : "Assign Leader"}
              </span>
            </button>
          </>
        }
      >
        <form
          id="admin-assign-leader-form"
          onSubmit={handleAssignLeader}
          className="min-h-[220px] space-y-4"
        >
          <div>
            <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
              Select Eligible Student *
            </label>
            {loadingLeaderCandidates ? (
              <p className="text-xs text-neutral-500">Loading student directory...</p>
            ) : leaderCandidates.length === 0 ? (
              <p className="text-xs text-neutral-500">
                No other active verified students available.
              </p>
            ) : (
              <SearchableSelect
                options={leaderCandidates.map((s) => ({
                  value: String(s.id),
                  label: `${s.name}${s.inSquad ? " [In Squad]" : ""} (${s.email}${s.roll_no ? ` · Roll: ${s.roll_no}` : ""})`,
                }))}
                value={selectedLeaderId}
                onChange={setSelectedLeaderId}
                placeholder="Search and select student leader..."
                searchPlaceholder="Type student name, email, or roll..."
              />
            )}
          </div>
        </form>
      </Modal>

      {/* Remove Regular Team Member Confirmation */}
      <ConfirmDialog
        open={Boolean(memberToRemove && !memberToRemove.isLeader)}
        title="Remove Team Member"
        message={`Are you sure you want to remove ${memberToRemove?.name} from "${team.title}"? Any active tasks assigned to this member will be unassigned.`}
        confirmLabel="Remove Member"
        tone="danger"
        busy={removingMember}
        onConfirm={handleRemoveMember}
        onClose={() => !removingMember && setMemberToRemove(null)}
      />

      {/* Remove Team Leader Modal (with optional replacement student) */}
      <Modal
        open={Boolean(memberToRemove?.isLeader)}
        onClose={() => {
          if (!removingMember) {
            setMemberToRemove(null);
            setReplacementLeaderId("");
          }
        }}
        title="Remove Team Leader"
        description={`Removing ${memberToRemove?.name} from "${team.title}" will unassign their active tasks and clear their leadership role.`}
        footer={
          <>
            <button
              type="button"
              onClick={() => {
                setMemberToRemove(null);
                setReplacementLeaderId("");
              }}
              disabled={removingMember}
              className={`${portalSecondaryBtnClass} rounded-xl dark:!border-white/15 dark:!bg-[#101014] dark:!text-white`}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleRemoveMember}
              disabled={removingMember}
              className="inline-flex cursor-pointer items-center justify-center rounded-xl border border-rose-600 bg-rose-600 px-4 py-2 text-xs font-bold text-white transition hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span>
                {removingMember
                  ? "Removing..."
                  : replacementLeaderId
                    ? "Remove & Promote Replacement"
                    : "Remove Team Leader"}
              </span>
            </button>
          </>
        }
      >
        <div className="space-y-4">
          <p className="text-xs text-neutral-600 dark:text-neutral-300">
            Optionally choose an enrolled student below to promote immediately as the new Team Leader, or leave it blank to remove without a replacement.
          </p>
          <div>
            <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
              Replacement Team Leader (Optional)
            </label>
            <select
              value={replacementLeaderId}
              onChange={(e) => setReplacementLeaderId(e.target.value)}
              disabled={removingMember}
              className={`${portalInputClass} rounded-xl dark:!border-white/15 dark:!bg-[#101014] dark:!text-white`}
            >
              <option value="">Leave Team Leader unassigned</option>
              {(team.members || []).map((m) => (
                <option key={m.id} value={String(m.id)}>
                  {m.name} ({m.email}
                  {m.roll_no ? ` · Roll: ${m.roll_no}` : ""})
                </option>
              ))}
            </select>
          </div>
        </div>
      </Modal>

      {/* Edit Deliverables Modal */}
      <Modal
        open={showEditDeliverables}
        onClose={() => !savingDeliverables && setShowEditDeliverables(false)}
        title="Edit Deliverables & Resources"
        description={`Update official GitHub repository, live demo URL, and presentation deck for "${team.title}".`}
        footer={
          <>
            <button
              type="button"
              onClick={() => setShowEditDeliverables(false)}
              disabled={savingDeliverables}
              className={`${portalSecondaryBtnClass} rounded-xl dark:!border-white/15 dark:!bg-[#101014] dark:!text-white`}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="admin-deliverables-form"
              disabled={savingDeliverables}
              className={`${portalPrimaryBtnClass} rounded-xl dark:!border-white/15 dark:!bg-white dark:!text-black dark:hover:!bg-neutral-200`}
            >
              <span>{savingDeliverables ? "Saving..." : "Save Deliverables"}</span>
            </button>
          </>
        }
      >
        <form
          id="admin-deliverables-form"
          onSubmit={handleSaveDeliverables}
          className="space-y-4"
        >
          <div>
            <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
              GitHub Repository URL
            </label>
            <input
              type="url"
              value={deliverablesForm.githubUrl}
              onChange={(e) =>
                setDeliverablesForm({
                  ...deliverablesForm,
                  githubUrl: e.target.value,
                })
              }
              placeholder="https://github.com/organization/repo"
              className={`${portalInputClass} rounded-xl dark:!border-white/12 dark:!bg-[#101014] dark:!text-white`}
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
              Live Demo / Drive Folder URL
            </label>
            <input
              type="url"
              value={deliverablesForm.demoUrl}
              onChange={(e) =>
                setDeliverablesForm({
                  ...deliverablesForm,
                  demoUrl: e.target.value,
                })
              }
              placeholder="https://collabx-demo.vercel.app or Google Drive"
              className={`${portalInputClass} rounded-xl dark:!border-white/12 dark:!bg-[#101014] dark:!text-white`}
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
              Presentation / PPT URL
            </label>
            <input
              type="url"
              value={deliverablesForm.pptUrl}
              onChange={(e) =>
                setDeliverablesForm({
                  ...deliverablesForm,
                  pptUrl: e.target.value,
                })
              }
              placeholder="https://docs.google.com/presentation/..."
              className={`${portalInputClass} rounded-xl dark:!border-white/12 dark:!bg-[#101014] dark:!text-white`}
            />
          </div>
        </form>
      </Modal>

      {/* Add / Edit Task Modal */}
      <Modal
        open={showTaskModal}
        onClose={() => !savingTask && setShowTaskModal(false)}
        title={editingTask ? "Edit Project Task" : "Add Project Task"}
        description={`Manage task details, assignee, and milestones for "${team.title}".`}
        footer={
          <>
            <button
              type="button"
              onClick={() => setShowTaskModal(false)}
              disabled={savingTask}
              className={`${portalSecondaryBtnClass} rounded-xl dark:!border-white/15 dark:!bg-[#101014] dark:!text-white`}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="admin-task-form"
              disabled={savingTask || !taskForm.title.trim()}
              className={`${portalPrimaryBtnClass} rounded-xl dark:!border-white/15 dark:!bg-white dark:!text-black dark:hover:!bg-neutral-200`}
            >
              <span>
                {savingTask
                  ? "Saving..."
                  : editingTask
                    ? "Update Task"
                    : "Create Task"}
              </span>
            </button>
          </>
        }
      >
        <form
          id="admin-task-form"
          onSubmit={handleSaveTask}
          className="space-y-4"
        >
          <div>
            <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
              Task Title *
            </label>
            <input
              required
              value={taskForm.title}
              onChange={(e) =>
                setTaskForm({ ...taskForm, title: e.target.value })
              }
              placeholder="e.g., Implement secure token auth"
              className={`${portalInputClass} rounded-xl dark:!border-white/12 dark:!bg-[#101014] dark:!text-white`}
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
              Description
            </label>
            <textarea
              rows={3}
              value={taskForm.description}
              onChange={(e) =>
                setTaskForm({ ...taskForm, description: e.target.value })
              }
              placeholder="Task details and acceptance criteria..."
              className={`${portalInputClass} rounded-xl dark:!border-white/12 dark:!bg-[#101014] dark:!text-white`}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
                Priority
              </label>
              <select
                value={taskForm.priority}
                onChange={(e) =>
                  setTaskForm({ ...taskForm, priority: e.target.value })
                }
                className={`${portalInputClass} rounded-xl dark:!border-white/12 dark:!bg-[#101014] dark:!text-white`}
              >
                <option value="Low">Low</option>
                <option value="Medium">Medium</option>
                <option value="High">High</option>
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
                Status
              </label>
              <select
                value={taskForm.status}
                onChange={(e) =>
                  setTaskForm({ ...taskForm, status: e.target.value })
                }
                className={`${portalInputClass} rounded-xl dark:!border-white/12 dark:!bg-[#101014] dark:!text-white`}
              >
                <option value="Todo">Todo</option>
                <option value="In Progress">In Progress</option>
                <option value="In Review">In Review</option>
                <option value="Completed">Completed</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
                Assignee
              </label>
              <select
                value={taskForm.assignedTo}
                onChange={(e) =>
                  setTaskForm({ ...taskForm, assignedTo: e.target.value })
                }
                className={`${portalInputClass} rounded-xl dark:!border-white/12 dark:!bg-[#101014] dark:!text-white`}
              >
                <option value="">Unassigned</option>
                {team.teamLeader && (
                  <option value={String(team.teamLeader.id)}>
                    {team.teamLeader.name} (Leader)
                  </option>
                )}
                {(team.members || []).map((m) => (
                  <option key={m.id} value={String(m.id)}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
                Due Date
              </label>
              <input
                type="date"
                value={taskForm.dueDate}
                onChange={(e) =>
                  setTaskForm({ ...taskForm, dueDate: e.target.value })
                }
                className={`${portalInputClass} rounded-xl dark:!border-white/12 dark:!bg-[#101014] dark:!text-white`}
              />
            </div>
          </div>
        </form>
      </Modal>

      {/* Delete Task Confirmation */}
      <ConfirmDialog
        open={Boolean(taskToDelete)}
        title="Delete Task"
        message={`Are you sure you want to permanently delete task "${taskToDelete?.title}"? This cannot be undone.`}
        confirmLabel="Delete Task"
        tone="danger"
        busy={deletingTask}
        onConfirm={handleDeleteTask}
        onClose={() => !deletingTask && setTaskToDelete(null)}
      />
    </div>
  );
}