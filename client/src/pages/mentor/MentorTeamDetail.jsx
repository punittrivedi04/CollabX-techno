import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  Activity,
  AlertCircle,
  ArrowLeft,
  ArrowRightLeft,
  Award,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Crown,
  Edit2,
  ExternalLink,
  FolderKanban,
  Globe,
  Lock,
  LogOut,
  Mail,
  MessageSquare,
  Plus,
  Presentation,
  RefreshCw,
  RotateCcw,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";

import api from "../../services/api";
import { useAuth } from "../../context/AuthContext";
import MentorChangeLeaderModal from "../../components/portal/MentorChangeLeaderModal";
import SearchableSelect from "../../components/portal/SearchableSelect";
import CalendarMeetingsSection from "../../components/portal/CalendarMeetingsSection";
import WeeklyUpdatesSection from "../../components/portal/WeeklyUpdatesSection";
import {
  calculateProjectProgress,
  formatDate,
  getErrorMessage,
  getInitials,
  getTodayInputDate,
  isValidHttpUrl,
  resolveProjectStatus,
  timeAgo,
} from "../../utils/portalHelpers";
import EmbeddedProjectChat from "../../components/portal/EmbeddedProjectChat";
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

function NeutralBadge({ children, className = "" }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-md border border-black/12 bg-white px-2 py-0.5 text-[10px] font-bold text-neutral-800 dark:border-white/14 dark:bg-[#08080A] dark:text-neutral-200 ${className}`}
    >
      {children}
    </span>
  );
}

export default function MentorTeamDetail() {
  const { projectId } = useParams();
  const navigate = useNavigate();
  const { user: currentUser } = useAuth();
  const currentUserId = currentUser?.id || currentUser?._id;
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

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [removalDecisionBusyId, setRemovalDecisionBusyId] = useState(null);
  const [confirmRemoveMember, setConfirmRemoveMember] = useState(null);
  const [removingMember, setRemovingMember] = useState(false);
  const [confirmLeaveProject, setConfirmLeaveProject] = useState(false);
  const [leavingProject, setLeavingProject] = useState(false);

  // Assign / Edit / Delete Task modal state
  const [showTaskModal, setShowTaskModal] = useState(false);
  const [editingTask, setEditingTask] = useState(null);
  const [taskModalError, setTaskModalError] = useState("");
  const [confirmDeleteTask, setConfirmDeleteTask] = useState(null);
  const [deletingTask, setDeletingTask] = useState(false);
  const [taskForm, setTaskForm] = useState({
    title: "",
    description: "",
    assignedTo: "",
    status: "Todo",
    priority: "Medium",
    dueDate: "",
  });

  // Project-Level Mentor Review state
  const [projectReviewText, setProjectReviewText] = useState("");
  const [submittingReview, setSubmittingReview] = useState(false);

  // Team Leader Reassignment modal
  const [showChangeLeader, setShowChangeLeader] = useState(false);
  const [preselectedLeaderId, setPreselectedLeaderId] = useState("");

  // Invite Student modal
  const [showInviteStudent, setShowInviteStudent] = useState(false);
  const [inviteStudents, setInviteStudents] = useState([]);
  const [loadingInviteStudents, setLoadingInviteStudents] = useState(false);
  const [selectedInviteStudentId, setSelectedInviteStudentId] = useState("");
  const [inviteRole, setInviteRole] = useState("member");
  const [invitingStudent, setInvitingStudent] = useState(false);
  const [inviteModalError, setInviteModalError] = useState("");
  const [lastCreatedInvite, setLastCreatedInvite] = useState(null);
  const [copiedInviteKey, setCopiedInviteKey] = useState("");
  const [inviteActionId, setInviteActionId] = useState(null);
  const copyTimerRef = useRef(null);

  // Add Co-Mentor modal
  const [showAddMentor, setShowAddMentor] = useState(false);
  const [eligibleMentors, setEligibleMentors] = useState([]);
  const [loadingMentors, setLoadingMentors] = useState(false);
  const [selectedAddMentorId, setSelectedAddMentorId] = useState("");
  const [addingMentor, setAddingMentor] = useState(false);
  const [addMentorError, setAddMentorError] = useState("");
  const [allProjectActivities, setAllProjectActivities] = useState(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const openChangeLeader = (studentId = "") => {
    setPreselectedLeaderId(studentId ? String(studentId) : "");
    setShowChangeLeader(true);
  };

  const copyInviteLink = async (url, key = "modal") => {
    if (!url || String(url).includes("undefined")) {
      setError("Unable to copy invitation link. Please re-send the invite.");
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopiedInviteKey(key);
      setSuccess("Invitation link copied to clipboard!");
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedInviteKey(""), 2500);
    } catch {
      setError(`Unable to access clipboard. Copy manually: ${url}`);
    }
  };

  const openInviteStudent = async (preferredRole = null) => {
    setInviteModalError("");
    setSelectedInviteStudentId("");
    setLastCreatedInvite(null);
    setCopiedInviteKey("");
    const activeTeamLeader = Boolean(data?.teamLeader);
    const pendingList = Array.isArray(data?.pendingInvitations)
      ? data.pendingInvitations
      : [];
    const activePendingLeader = pendingList.some((inv) => {
      const r = String(inv.role || "member").trim().toLowerCase();
      return !inv.isExpired && inv.status === "Pending" && (r === "leader" || r === "lead");
    });
    const canInviteLeader = !activeTeamLeader && !activePendingLeader;
    setInviteRole(
      preferredRole === "leader" && canInviteLeader ? "leader" : "member",
    );
    setShowInviteStudent(true);
    setLoadingInviteStudents(true);
    try {
      const res = await api.get("/mentor/eligible-students");
      const list = Array.isArray(res.data?.students) ? res.data.students : [];
      setInviteStudents(list);
    } catch (err) {
      setInviteModalError(
        getErrorMessage(err, "Unable to load eligible students."),
      );
      setInviteStudents([]);
    } finally {
      setLoadingInviteStudents(false);
    }
  };

  const handleSendStudentInvite = async (e) => {
    e.preventDefault();
    if (invitingStudent) return;

    if (!selectedInviteStudentId) {
      setInviteModalError(
        "Please select an existing registered student from the dropdown.",
      );
      return;
    }

    setInvitingStudent(true);
    setInviteModalError("");
    try {
      const res = await api.post(`/mentor/teams/${projectId}/invitations`, {
        studentId: Number(selectedInviteStudentId),
        role: inviteRole,
      });
      const createdInv = res.data?.invitation || {};
      const msg =
        res.data?.message ||
        "Invitation email and portal notification sent (valid for 48 hours).";

      setLastCreatedInvite({
        recipientName: createdInv.recipient?.name || createdInv.recipientEmail,
        recipientEmail: createdInv.recipientEmail,
        invitationUrl: createdInv.invitationUrl || "",
        message: msg,
      });
      setSelectedInviteStudentId("");
      setSuccess(msg);
      window.dispatchEvent(new CustomEvent("collabx_team_updated"));
      await load();
    } catch (err) {
      setInviteModalError(
        getErrorMessage(err, "Unable to send student invitation."),
      );
    } finally {
      setInvitingStudent(false);
    }
  };

  const handleResendPendingInvite = async (inv) => {
    if (!inv?.id || inviteActionId) return;
    setInviteActionId(inv.id);
    setError("");
    try {
      const res = await api.post(
        `/team/${projectId}/invitations/${inv.id}/resend`,
      );
      setSuccess(
        res.data?.message || "Invitation renewed and emailed with a fresh 48-hour link.",
      );
      window.dispatchEvent(new CustomEvent("collabx_team_updated"));
      await load();
    } catch (err) {
      setError(getErrorMessage(err, "Unable to re-send invitation."));
    } finally {
      setInviteActionId(null);
    }
  };

  const handleCancelPendingInvite = async (inv) => {
    if (!inv?.id || inviteActionId) return;
    setInviteActionId(inv.id);
    setError("");
    try {
      const res = await api.delete(`/team/${projectId}/invitations/${inv.id}`);
      setSuccess(res.data?.message || "Invitation removed.");
      window.dispatchEvent(new CustomEvent("collabx_team_updated"));
      await load();
    } catch (err) {
      setError(getErrorMessage(err, "Unable to cancel invitation."));
    } finally {
      setInviteActionId(null);
    }
  };

  const openAddMentor = async () => {
    setAddMentorError("");
    setSelectedAddMentorId("");
    setShowAddMentor(true);
    setLoadingMentors(true);
    try {
      const res = await api.get("/users", { params: { role: "mentor" } });
      const list = res.data?.users || res.data?.data || [];
      setEligibleMentors(Array.isArray(list) ? list : []);
    } catch (err) {
      setAddMentorError(getErrorMessage(err, "Unable to load faculty mentors."));
      setEligibleMentors([]);
    } finally {
      setLoadingMentors(false);
    }
  };

  const handleAddMentor = async (e) => {
    e.preventDefault();
    if (addingMentor) return;
    if (!selectedAddMentorId) {
      setAddMentorError("Please select a Faculty Mentor to add.");
      return;
    }
    setAddingMentor(true);
    setAddMentorError("");
    setError("");
    setSuccess("");
    try {
      const res = await api.post(`/mentor/teams/${projectId}/mentors`, {
        mentorId: Number(selectedAddMentorId),
      });
      setSuccess(res.data?.message || "Faculty Mentor added to project.");
      setShowAddMentor(false);
      setSelectedAddMentorId("");
      window.dispatchEvent(new CustomEvent("collabx_team_updated"));
      await load();
    } catch (err) {
      setAddMentorError(getErrorMessage(err, "Unable to add mentor to project."));
    } finally {
      setAddingMentor(false);
    }
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [res, actRes] = await Promise.all([
        api.get(`/mentor/teams/${projectId}`),
        api
          .get(`/activities/project/${projectId}`, { params: { all: true } })
          .catch(() => null),
      ]);
      const payload = res.data?.data || res.data;
      setData(payload);
      if (actRes?.data?.success && Array.isArray(actRes.data.activities)) {
        setAllProjectActivities(actRes.data.activities);
      } else {
        setAllProjectActivities(null);
      }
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

  const openAssignTaskModal = () => {
    setEditingTask(null);
    setTaskModalError("");
    setTaskForm({
      title: "",
      description: "",
      assignedTo: "",
      status: "Todo",
      priority: "Medium",
      dueDate: "",
    });
    setShowTaskModal(true);
  };

  const openEditTaskModal = (task) => {
    setEditingTask(task);
    setTaskModalError("");
    setTaskForm({
      title: task.title || "",
      description: task.description || "",
      assignedTo: task.assignedTo?.id ? String(task.assignedTo.id) : "",
      status: task.status || "Todo",
      priority: task.priority || "Medium",
      dueDate: task.dueDate ? String(task.dueDate).slice(0, 10) : "",
    });
    setShowTaskModal(true);
  };

  const handleSaveTask = async (e) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setTaskModalError("");
    setError("");
    setSuccess("");
    try {
      const payload = {
        title: taskForm.title.trim(),
        description: taskForm.description.trim(),
        assignedTo: taskForm.assignedTo ? Number(taskForm.assignedTo) : null,
        priority: taskForm.priority,
        dueDate: taskForm.dueDate || null,
      };
      if (editingTask) {
        await api.patch(`/tasks/${editingTask.id}`, {
          ...payload,
          status: taskForm.status || "Todo",
        });
        setSuccess("Task updated successfully.");
      } else {
        await api.post("/mentor/tasks", {
          projectId: Number(projectId),
          ...payload,
        });
        setSuccess("Task assigned to team successfully.");
      }
      setShowTaskModal(false);
      setEditingTask(null);
      setTaskForm({
        title: "",
        description: "",
        assignedTo: "",
        status: "Todo",
        priority: "Medium",
        dueDate: "",
      });
      await load();
      window.dispatchEvent(new CustomEvent("collabx_tasks_updated"));
    } catch (err) {
      setTaskModalError(
        getErrorMessage(err, editingTask ? "Unable to update task." : "Unable to assign task."),
      );
    } finally {
      setSaving(false);
    }
  };

  const executeDeleteTask = async () => {
    if (!confirmDeleteTask || deletingTask) return;
    setDeletingTask(true);
    setError("");
    setSuccess("");
    try {
      await api.delete(`/tasks/${confirmDeleteTask.id}`);
      setSuccess(`Task "${confirmDeleteTask.title}" deleted successfully.`);
      setConfirmDeleteTask(null);
      await load();
      window.dispatchEvent(new CustomEvent("collabx_tasks_updated"));
    } catch (err) {
      setConfirmDeleteTask(null);
      setError(getErrorMessage(err, "Unable to delete task."));
    } finally {
      setDeletingTask(false);
    }
  };

  useEffect(() => {
    if (data?.team?.mentorReview) {
      setProjectReviewText(data.team.mentorReview);
    }
  }, [data?.team?.mentorReview]);

  const handleSubmitProjectReview = async (e) => {
    e.preventDefault();
    if (submittingReview) return;
    const reviewBody = projectReviewText.trim();
    if (!reviewBody || reviewBody.length < 5) {
      setError("Please provide a substantive review (minimum 5 characters).");
      return;
    }

    setSubmittingReview(true);
    setError("");
    setSuccess("");
    try {
      await api.post(`/mentor/teams/${projectId}/review`, {
        review: reviewBody,
      });
      setSuccess("Faculty Mentor project review submitted successfully.");
      await load();
    } catch (err) {
      setError(getErrorMessage(err, "Unable to submit mentor project review."));
    } finally {
      setSubmittingReview(false);
    }
  };

  const handleDecideRemovalRequest = async (requestId, decision) => {
    if (!requestId || removalDecisionBusyId) return;
    setRemovalDecisionBusyId(requestId);
    setError("");
    setSuccess("");
    try {
      const res = await api.patch(
        `/mentor/teams/${projectId}/removal-requests/${requestId}`,
        { decision },
      );
      setSuccess(
        res.data?.message ||
          (decision === "approve"
            ? "Student removal approved."
            : "Student removal request rejected."),
      );
      await load();
    } catch (err) {
      setError(
        getErrorMessage(err, "Unable to process member removal decision."),
      );
    } finally {
      setRemovalDecisionBusyId(null);
    }
  };

  const handleConfirmRemoveMember = async () => {
    if (!confirmRemoveMember || removingMember) return;
    setRemovingMember(true);
    setError("");
    setSuccess("");
    try {
      const res = await api.delete(
        `/mentor/teams/${projectId}/members/${confirmRemoveMember.id}`,
      );
      setSuccess(
        res.data?.message || `${confirmRemoveMember.name} removed from team.`,
      );
      setConfirmRemoveMember(null);
      await load();
      window.dispatchEvent(new CustomEvent("collabx_team_updated"));
      window.dispatchEvent(new CustomEvent("collabx_tasks_updated"));
    } catch (err) {
      setError(getErrorMessage(err, "Unable to remove team member."));
    } finally {
      setRemovingMember(false);
    }
  };

  const handleConfirmLeaveProject = async () => {
    if (leavingProject) return;
    setLeavingProject(true);
    setError("");
    setSuccess("");
    try {
      await api.post(`/mentor/teams/${projectId}/leave`);
      setConfirmLeaveProject(false);
      window.dispatchEvent(new CustomEvent("collabx_projects_updated"));
      window.dispatchEvent(new CustomEvent("collabx_team_updated"));
      navigate("/mentor/teams", { replace: true });
    } catch (err) {
      setError(getErrorMessage(err, "Unable to leave project."));
    } finally {
      setLeavingProject(false);
    }
  };

  if (loading) return <LoadingState label="Loading team details..." />;

  if (!data?.team) {
    return (
      <div className="space-y-4 text-neutral-950 dark:text-white">
        <ErrorAlert message={error || "Team not found or access denied."} />
        <Link
          to="/mentor/teams"
          className={`${portalSecondaryBtnClass} rounded-xl border-black/15 bg-white text-neutral-900 hover:border-black/35 hover:bg-neutral-50 dark:!border-white/15 dark:!bg-[#08080A] dark:!text-white dark:hover:!bg-[#141418]`}
        >
          <ArrowLeft size={15} strokeWidth={1.85} />
          <span>Back to My Teams</span>
        </Link>
      </div>
    );
  }

  const {
    team,
    teamLeader,
    members = [],
    mentors: payloadMentors,
    pendingInvitations = [],
    removalRequests = [],
    resources = {},
    tasks = [],
    recentActivities: payloadActivities = [],
  } = data;

  const recentActivities = Array.isArray(allProjectActivities)
    ? allProjectActivities
    : payloadActivities;

  const projectMentors =
    Array.isArray(payloadMentors) && payloadMentors.length > 0
      ? payloadMentors
      : Array.isArray(team?.mentors) && team.mentors.length > 0
        ? team.mentors
        : team?.mentor
          ? [team.mentor]
          : [];
  const assignedMentorIdsSet = new Set(
    projectMentors.map((m) => Number(m.id || m._id)).filter(Boolean),
  );

  const allTeamStudents = [
    ...(teamLeader ? [{ ...teamLeader, isLeader: true }] : []),
    ...(Array.isArray(members) ? members : []).map((m) => ({
      ...m,
      isLeader: false,
    })),
  ];

  const activeStudentIds = new Set(
    allTeamStudents.map((s) => Number(s.id)).filter(Boolean),
  );
  const activeStudentEmails = new Set(
    allTeamStudents
      .map((s) => String(s.email || "").trim().toLowerCase())
      .filter(Boolean),
  );

  const visiblePendingInvitations = (
    Array.isArray(pendingInvitations) ? pendingInvitations : []
  ).filter((inv) => {
    const recId = inv?.recipient?.id ? Number(inv.recipient.id) : null;
    const recEmail = String(
      inv?.recipient?.email || inv?.recipientEmail || "",
    )
      .trim()
      .toLowerCase();
    if (recId && activeStudentIds.has(recId)) return false;
    if (recEmail && activeStudentEmails.has(recEmail)) return false;
    const normRole = String(inv?.role || "member").trim().toLowerCase();
    if ((normRole === "leader" || normRole === "lead") && teamLeader) {
      return false;
    }
    return true;
  });

  const hasPendingLeaderInvite = visiblePendingInvitations.some((inv) => {
    const normRole = String(inv.role || "member").trim().toLowerCase();
    return (
      !inv.isExpired &&
      inv.status === "Pending" &&
      (normRole === "leader" || normRole === "lead")
    );
  });

  // Strict Gatekeeper for Mentor Review
  const allTasksCompleted =
    Array.isArray(tasks) &&
    tasks.length > 0 &&
    tasks.every((t) => t.status === "Completed");
  const isProjectCompleted =
    String(team.status || "").trim().toLowerCase() === "completed";
  const hasValidPpt = isValidHttpUrl(team.pptUrl || resources.pptUrl);
  const hasValidDemo = isValidHttpUrl(resources.demoUrl || team.demoUrl);
  const isFullyUploaded = hasValidPpt && hasValidDemo;
  const isReviewUnlocked =
    allTasksCompleted && isProjectCompleted && isFullyUploaded;

  const resourceLinks = [
    {
      label: "GitHub Repository",
      url: resources.githubUrl,
      icon: FolderKanban,
    },
    { label: "Live Demo / Drive Link", url: resources.demoUrl, icon: Globe },
    { label: "Presentation / PPT", url: resources.pptUrl, icon: Presentation },
  ];

  return (
    <div className="space-y-6 text-neutral-950 dark:text-white">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/mentor/teams"
          className={`${portalSecondaryBtnClass} rounded-xl border-black/15 bg-white text-neutral-900 hover:border-black/35 hover:bg-neutral-50 dark:!border-white/15 dark:!bg-[#08080A] dark:!text-white dark:hover:!bg-[#141418]`}
        >
          <ArrowLeft size={15} strokeWidth={1.85} />
          <span>Back to My Teams</span>
        </Link>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => openChangeLeader()}
            className={`${portalSecondaryBtnClass} cursor-pointer rounded-xl border-black/15 bg-white text-neutral-900 hover:border-black/35 hover:bg-neutral-50 dark:!border-white/15 dark:!bg-[#08080A] dark:!text-white dark:hover:!bg-[#141418]`}
          >
            <ArrowRightLeft size={14} strokeWidth={1.9} />
            <span>Change Team Leader</span>
          </button>
          <button
            type="button"
            onClick={() => setShowTaskModal(true)}
            className={`${portalPrimaryBtnClass} cursor-pointer rounded-xl dark:!border-white/15 dark:!bg-white dark:!text-black dark:hover:!bg-neutral-200`}
          >
            <Plus size={14} strokeWidth={2} />
            <span>Assign Task</span>
          </button>
        </div>
      </div>

      <ErrorAlert message={error} onDismiss={() => setError("")} />
      <SuccessAlert message={success} onDismiss={() => setSuccess("")} />

      {/* Team Hero */}
      <div className="rounded-2xl border border-black/12 bg-white p-5 shadow-2xs dark:border-white/12 dark:bg-[#08080A] sm:p-6">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-start">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-extrabold tracking-tight text-neutral-950 dark:text-white">
                {team.title}
              </h1>
              <NeutralBadge>{resolveProjectStatus(team)}</NeutralBadge>
              {team.priority && <NeutralBadge>{team.priority}</NeutralBadge>}
            </div>
            {team.description && (
              <p className="mt-2 max-w-3xl text-xs leading-relaxed text-neutral-600 dark:text-neutral-400 sm:text-sm">
                {team.description}
              </p>
            )}
          </div>

          <div className="shrink-0 rounded-xl border border-black/10 bg-neutral-50 px-4 py-3 text-xs dark:border-white/10 dark:bg-[#101014]">
            <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
              Project Deadline
            </p>
            <p className="mt-1 inline-flex items-center gap-1.5 text-sm font-extrabold tabular-nums text-neutral-950 dark:text-white">
              <CalendarClock size={14} strokeWidth={1.85} />
              <span>{formatDate(team.deadline)}</span>
            </p>
          </div>
        </div>

        <div className="mt-5">
          <p className="mb-1.5 tabular-nums text-xs font-bold text-neutral-700 dark:text-neutral-300">
            Overall Progress · {team.taskProgress?.completed || 0}/
            {team.taskProgress?.total || 0} Tasks Completed
          </p>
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
            className={`inline-flex cursor-pointer items-center gap-2 rounded-xl border px-4 py-2 text-xs font-bold shadow-2xs transition ${
              showChat
                ? "border-black/25 bg-neutral-950 text-white dark:border-white/25 dark:bg-white dark:text-black"
                : "border-black/15 bg-neutral-50 text-neutral-950 hover:border-black/35 hover:bg-white dark:border-white/15 dark:bg-[#101014] dark:text-white dark:hover:border-white/35 dark:hover:bg-[#14141A]"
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
          <EmbeddedProjectChat
            projectId={team.id}
            projectTitle={team.title}
          />
        </div>
      )}

      {/* Pending Member Removal Approval Requests */}
      {removalRequests.length > 0 && (
        <SectionCard
          title={`Pending Member Removal Requests (${removalRequests.length})`}
          subtitle="Team leaders require your mentor approval before removing any student member."
          className="border-amber-300 bg-amber-50/50 dark:!border-amber-800/50 dark:!bg-amber-950/20"
        >
          <div className="space-y-3">
            {removalRequests.map((reqItem) => {
              const busyReq = removalDecisionBusyId === reqItem.id;
              return (
                <div
                  key={reqItem.id}
                  className="flex flex-col justify-between gap-3 rounded-xl border border-amber-200 bg-white p-4 sm:flex-row sm:items-center dark:border-amber-900/40 dark:bg-[#08080A]"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-extrabold text-neutral-950 dark:text-white">
                      Remove {reqItem.targetUser?.name || "Student"}{" "}
                      <span className="font-normal text-neutral-500 dark:text-neutral-400">
                        ({reqItem.targetUser?.email})
                      </span>
                    </p>
                    <p className="mt-0.5 text-[11px] text-neutral-600 dark:text-neutral-400">
                      Requested by{" "}
                      <strong>{reqItem.requestedBy?.name || "Team Leader"}</strong>
                      {reqItem.reason ? ` · Reason: "${reqItem.reason}"` : ""}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busyReq}
                      onClick={() =>
                        handleDecideRemovalRequest(reqItem.id, "approve")
                      }
                      className="inline-flex cursor-pointer items-center gap-1 rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-bold text-white transition hover:bg-rose-700 disabled:opacity-50"
                    >
                      <Check size={13} />
                      <span>{busyReq ? "Working..." : "Approve & Remove"}</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyReq}
                      onClick={() =>
                        handleDecideRemovalRequest(reqItem.id, "reject")
                      }
                      className={`${portalSecondaryBtnClass} cursor-pointer rounded-xl px-3.5 py-2 text-xs`}
                    >
                      <X size={13} />
                      <span>Reject (Keep Student)</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </SectionCard>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Members + Active Team Leader */}
        <SectionCard
          title={`Team Members (${team.memberCount ?? allTeamStudents.length})`}
          subtitle="Active Team Leader badge and squad roster"
          action={
            <button
              type="button"
              onClick={() => openInviteStudent()}
              className={`${portalPrimaryBtnClass} cursor-pointer rounded-xl px-3 py-1.5 text-xs dark:!border-white/15 dark:!bg-white dark:!text-black dark:hover:!bg-neutral-200`}
            >
              <UserPlus size={13} strokeWidth={2} />
              <span>Invite Student</span>
            </button>
          }
          className="dark:!border-white/12 dark:!bg-[#08080A]"
        >
          <div className="space-y-2.5">
            {allTeamStudents.length === 0 ? (
              <EmptyState
                icon={Users}
                title="No accepted students on the team yet"
                description={
                  hasPendingLeaderInvite
                    ? "Invited students will appear here as soon as they accept their invitation."
                    : "Invite a registered student as Team Leader or Squad Member to start building the squad."
                }
                action={
                  !teamLeader && !hasPendingLeaderInvite ? (
                    <button
                      type="button"
                      onClick={() => openInviteStudent("leader")}
                      className={`${portalSecondaryBtnClass} rounded-xl px-3 py-1.5 text-xs`}
                    >
                      <Crown size={13} strokeWidth={2} />
                      <span>Invite Team Leader</span>
                    </button>
                  ) : null
                }
              />
            ) : (
              allTeamStudents.map((m) => (
                <div
                  key={m.id}
                  className={`flex items-center justify-between gap-3 rounded-xl border p-3.5 transition ${
                    m.isLeader
                      ? "border-black/20 bg-neutral-100/80 hover:border-black/40 dark:border-white/20 dark:bg-[#14141A] dark:hover:border-white/40"
                      : "border-black/10 bg-neutral-50 hover:border-black/35 hover:bg-white dark:border-white/10 dark:bg-[#101014] dark:hover:border-white/35 dark:hover:bg-[#14141A]"
                  }`}
                >
                  <Link
                    to={`/mentor/students/${m.id}`}
                    className="flex min-w-0 flex-1 items-center gap-3"
                  >
                    <div
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border text-xs font-extrabold ${
                        m.isLeader
                          ? "border-black/20 bg-[#0F172A] text-white dark:border-white/20 dark:bg-white dark:text-black"
                          : "border-black/12 bg-white text-[#0F172A] dark:border-white/12 dark:bg-[#08080A] dark:text-white"
                      }`}
                    >
                      {getInitials(m.name)}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="truncate text-xs font-extrabold text-[#0F172A] hover:underline dark:text-white">
                          {m.name}
                        </p>
                        {(m.roll_no || m.rollNumber) && (
                          <NeutralBadge>
                            <span className="font-mono">
                              Roll: {m.roll_no || m.rollNumber}
                            </span>
                          </NeutralBadge>
                        )}
                      </div>
                      <p className="truncate text-[11px] text-neutral-500 dark:text-neutral-400">
                        {m.email}{" "}
                        {m.roll_no || m.rollNumber
                          ? `· ${m.roll_no || m.rollNumber}`
                          : ""}
                      </p>
                    </div>
                  </Link>
                  <div className="flex shrink-0 items-center gap-2">
                    {m.isLeader ? (
                      <NeutralBadge className="border-black/20 bg-white dark:border-white/20 dark:bg-[#08080A]">
                        <Crown size={11} strokeWidth={1.9} />
                        <span>Team Leader</span>
                      </NeutralBadge>
                    ) : (
                      <NeutralBadge>Member</NeutralBadge>
                    )}
                    <button
                      type="button"
                      onClick={() => setConfirmRemoveMember(m)}
                      title={
                        m.isLeader
                          ? `Remove Team Leader ${m.name}`
                          : `Remove ${m.name} from team`
                      }
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-[11px] font-bold text-red-700 transition hover:bg-red-100 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300 dark:hover:bg-red-950/50"
                    >
                      <Trash2 size={12} strokeWidth={1.9} />
                      <span>Remove</span>
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          {visiblePendingInvitations.length > 0 && (
            <div className="mt-4 border-t border-black/10 pt-4 dark:border-white/10">
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
                  <Clock size={12} strokeWidth={2} />
                  <span>Pending Student Invitations ({visiblePendingInvitations.length})</span>
                </span>
              </div>

              <div className="space-y-2">
                {visiblePendingInvitations.map((inv) => {
                  const isExp = Boolean(inv.isExpired || inv.status === "Expired");
                  const isBusy = inviteActionId === inv.id;
                  const copied = copiedInviteKey === `inv-${inv.id}`;
                  const normInvRole = String(inv.role || "member").trim().toLowerCase();
                  const isLeaderInv = normInvRole === "leader" || normInvRole === "lead";
                  return (
                    <div
                      key={inv.id}
                      className="flex flex-col justify-between gap-2.5 rounded-xl border border-black/10 bg-[#FAFBF9] p-3 text-xs sm:flex-row sm:items-center dark:border-white/10 dark:bg-[#101014]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate font-bold text-[#0F172A] dark:text-white">
                            {inv.recipient?.name || inv.recipientEmail}
                          </span>
                          <NeutralBadge className="whitespace-nowrap">
                            {isLeaderInv ? "Team Leader" : "Member"}
                          </NeutralBadge>
                          <NeutralBadge
                            className={`whitespace-nowrap ${
                              isExp
                                ? "border-red-200 bg-red-50 text-red-700 dark:border-red-900/40 dark:bg-red-950/30 dark:text-red-300"
                                : "border-[#2E8B63]/30 bg-[#E3F3EB] text-[#1E6B4B]"
                            }`}
                          >
                            {isExp ? "Expired" : "Pending · 48h"}
                          </NeutralBadge>
                        </div>
                        <p className="mt-0.5 truncate text-[11px] text-neutral-500 dark:text-neutral-400">
                          {inv.recipientEmail}
                        </p>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {!isExp && inv.invitationUrl && (
                          <button
                            type="button"
                            onClick={() =>
                              copyInviteLink(inv.invitationUrl, `inv-${inv.id}`)
                            }
                            className={`${portalSecondaryBtnClass} cursor-pointer rounded-lg border-black/15 bg-white px-2.5 py-1 text-[11px] text-neutral-900 hover:border-[#1E6B4B] hover:text-[#1E6B4B] dark:!border-white/15 dark:!bg-[#08080A] dark:!text-white`}
                          >
                            {copied ? (
                              <Check size={12} strokeWidth={2.2} className="text-[#15803D]" />
                            ) : (
                              <Copy size={12} strokeWidth={1.9} />
                            )}
                            <span>{copied ? "Copied" : "Copy Link"}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleResendPendingInvite(inv)}
                          className={`${portalSecondaryBtnClass} cursor-pointer rounded-lg border-black/15 bg-white px-2.5 py-1 text-[11px] text-neutral-900 hover:border-black/35 disabled:opacity-50 dark:!border-white/15 dark:!bg-[#08080A] dark:!text-white`}
                        >
                          <RefreshCw
                            size={12}
                            strokeWidth={1.9}
                            className={isBusy ? "animate-spin" : ""}
                          />
                          <span>{isExp ? "Re-invite" : "Re-send"}</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleCancelPendingInvite(inv)}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-[11px] font-bold text-red-700 transition hover:bg-red-100 disabled:opacity-50 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300"
                        >
                          <Trash2 size={12} strokeWidth={1.9} />
                          <span>{isExp ? "Remove" : "Cancel"}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </SectionCard>

        {/* Project Mentors (Multiple Mentors Supported + Mentor Can Add Co-Mentor) */}
        <SectionCard
          title={`Project Mentors (${projectMentors.length})`}
          subtitle="Multiple faculty mentors can collaborate on this project"
          action={
            <button
              type="button"
              onClick={openAddMentor}
              className={`${portalPrimaryBtnClass} cursor-pointer rounded-xl px-3 py-1.5 text-xs dark:!border-white/15 dark:!bg-white dark:!text-black dark:hover:!bg-neutral-200`}
            >
              <UserPlus size={13} strokeWidth={2} />
              <span>Add Mentor</span>
            </button>
          }
          className="dark:!border-white/12 dark:!bg-[#08080A]"
        >
          {projectMentors.length === 0 ? (
            <EmptyState
              icon={Award}
              title="No mentors assigned"
              description="Add a Faculty Mentor to collaborate on this project."
            />
          ) : (
            <div className="space-y-2.5">
              {projectMentors.map((pm) => {
                const isSelf =
                  currentUserId && String(pm.id || pm._id) === String(currentUserId);
                return (
                  <div
                    key={pm.id || pm._id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-black/10 bg-neutral-50 p-3.5 dark:border-white/10 dark:bg-[#101014]"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-black/12 bg-white text-xs font-extrabold text-[#0F172A] dark:border-white/12 dark:bg-[#08080A] dark:text-white">
                        {getInitials(pm.name)}
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="truncate text-xs font-extrabold text-[#0F172A] dark:text-white">
                            {pm.name}
                          </p>
                          {isSelf && <NeutralBadge>You</NeutralBadge>}
                        </div>
                        <p className="truncate text-[11px] text-neutral-500 dark:text-neutral-400">
                          {pm.email}
                        </p>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <NeutralBadge>
                        <Award size={11} strokeWidth={1.9} />
                        <span>Mentor</span>
                      </NeutralBadge>
                      {isSelf && (
                        <button
                          type="button"
                          onClick={() => setConfirmLeaveProject(true)}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-[11px] font-bold text-red-700 transition hover:bg-red-100 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300 dark:hover:bg-red-950/50"
                        >
                          <LogOut size={12} strokeWidth={1.9} />
                          <span>Leave Project</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </SectionCard>

        {/* Drive Resources */}
        <SectionCard
          title="Drive Resources & Deliverables"
          subtitle="Submitted links and repositories"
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

      {/* Tasks List */}
      <SectionCard
        title={`Team Tasks (${tasks.length})`}
        subtitle="Track student task progress and milestone completion"
        className="dark:!border-white/12 dark:!bg-[#08080A]"
        action={
          <button
            type="button"
            onClick={openAssignTaskModal}
            className={`${portalPrimaryBtnClass} cursor-pointer rounded-xl dark:!border-white/15 dark:!bg-white dark:!text-black dark:hover:!bg-neutral-200`}
          >
            <Plus size={14} strokeWidth={2} />
            <span>Assign Task</span>
          </button>
        }
      >
        {tasks.length === 0 ? (
          <EmptyState
            icon={CheckCircle2}
            title="No tasks assigned yet"
            description="Assign tasks to your students to track milestones."
          />
        ) : (
          <div className="divide-y divide-black/10 dark:divide-white/10">
            {tasks.map((t) => (
              <div
                key={t.id}
                className="flex flex-col justify-between gap-3 py-3.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-xs font-extrabold text-neutral-950 dark:text-white">
                      {t.title}
                    </p>
                    {t.status && <NeutralBadge>{t.status}</NeutralBadge>}
                    {t.priority && <NeutralBadge>{t.priority}</NeutralBadge>}
                  </div>
                  {t.description && (
                    <p className="mt-1 text-xs text-neutral-600 dark:text-neutral-400">
                      {t.description}
                    </p>
                  )}
                  <p className="mt-1 tabular-nums text-[11px] text-neutral-500 dark:text-neutral-400">
                    Assigned to: {t.assignedTo?.name || "Unassigned"} · Due{" "}
                    {formatDate(t.dueDate)}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => openEditTaskModal(t)}
                    title={`Edit ${t.title}`}
                    className={`${portalSecondaryBtnClass} cursor-pointer rounded-xl px-2.5 py-1.5 text-[11px] dark:!border-white/15 dark:!bg-[#101014] dark:!text-white dark:hover:!bg-[#18181E]`}
                  >
                    <Edit2 size={12} strokeWidth={1.85} />
                    <span>Edit</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteTask(t)}
                    title={`Delete ${t.title}`}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-bold text-rose-600 transition hover:bg-rose-100 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-400 dark:hover:bg-rose-950/50"
                  >
                    <Trash2 size={12} strokeWidth={1.85} />
                    <span>Delete</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </SectionCard>

      {/* Dedicated Project-Level Mentor Review Section */}
      <div className="rounded-2xl border border-black/12 bg-white p-5 shadow-2xs dark:border-white/12 dark:bg-[#08080A] sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-black/10 pb-4 dark:border-white/10">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-black/12 bg-neutral-50 text-neutral-900 dark:border-white/12 dark:bg-[#101014] dark:text-white">
              <Award size={20} strokeWidth={1.85} />
            </div>
            <div>
              <span className="block text-[10px] font-bold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                Faculty Mentor Review
              </span>
              <h2 className="text-lg font-extrabold text-neutral-950 dark:text-white">
                Official Project Review &amp; Evaluation
              </h2>
            </div>
          </div>

          {isReviewUnlocked ? (
            <NeutralBadge>
              <CheckCircle2 size={12} strokeWidth={1.85} />
              <span>Review Unlocked</span>
            </NeutralBadge>
          ) : (
            <NeutralBadge>
              <Lock size={12} strokeWidth={1.85} />
              <span>Review Locked</span>
            </NeutralBadge>
          )}
        </div>

        {/* Existing Published Review Card */}
        {team.mentorReview && (
          <div className="mb-5 rounded-xl border border-black/10 bg-neutral-50 p-5 shadow-2xs dark:border-white/10 dark:bg-[#101014]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black/10 pb-3 text-xs dark:border-white/10">
              <div className="flex flex-wrap items-center gap-2">
                <NeutralBadge>
                  <CheckCircle2 size={11} strokeWidth={1.85} />
                  <span>Published Review</span>
                </NeutralBadge>
                <span className="font-medium text-neutral-500 dark:text-neutral-400">
                  {team.reviewedAt
                    ? `Evaluated on ${formatDate(team.reviewedAt)}`
                    : "Evaluation published"}
                </span>
              </div>
              <span className="text-[11px] font-semibold text-neutral-500 dark:text-neutral-400">
                Private to Squad, Mentor, &amp; Leadership
              </span>
            </div>
            <p className="mt-3.5 whitespace-pre-wrap text-sm font-medium leading-relaxed text-neutral-900 dark:text-neutral-100">
              {team.mentorReview}
            </p>
          </div>
        )}

        {/* Lock Notice or Review Submission Form */}
        {!isReviewUnlocked ? (
          <div className="rounded-xl border border-black/10 bg-neutral-50 p-4 dark:border-white/10 dark:bg-[#101014]">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-black/12 bg-white text-neutral-900 dark:border-white/12 dark:bg-[#08080A] dark:text-white">
                <Lock size={16} strokeWidth={1.85} />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
                  Mentor Project Review Locked
                </p>
                <p className="mt-0.5 text-xs text-neutral-600 dark:text-neutral-400">
                  The final project evaluation cannot be submitted until all
                  three conditions are satisfied:
                </p>
                <ul className="mt-3 space-y-2 text-xs font-semibold tabular-nums text-neutral-800 dark:text-neutral-200">
                  <li className="flex items-start gap-2">
                    {allTasksCompleted ? (
                      <CheckCircle2
                        size={15}
                        strokeWidth={1.85}
                        className="mt-0.5 shrink-0 text-neutral-950 dark:text-white"
                      />
                    ) : (
                      <AlertCircle
                        size={15}
                        strokeWidth={1.85}
                        className="mt-0.5 shrink-0 text-neutral-500 dark:text-neutral-400"
                      />
                    )}
                    <span>
                      1. All project tasks must be 100% completed (
                      {tasks.filter((t) => t.status === "Completed").length}/
                      {tasks.length} tasks completed — minimum 1 task required)
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    {isProjectCompleted ? (
                      <CheckCircle2
                        size={15}
                        strokeWidth={1.85}
                        className="mt-0.5 shrink-0 text-neutral-950 dark:text-white"
                      />
                    ) : (
                      <AlertCircle
                        size={15}
                        strokeWidth={1.85}
                        className="mt-0.5 shrink-0 text-neutral-500 dark:text-neutral-400"
                      />
                    )}
                    <span>
                      2. Project status must be explicitly set and saved as
                      &ldquo;Completed&rdquo; (Current:{" "}
                      {team.status || "Planning"})
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    {isFullyUploaded ? (
                      <CheckCircle2
                        size={15}
                        strokeWidth={1.85}
                        className="mt-0.5 shrink-0 text-neutral-950 dark:text-white"
                      />
                    ) : (
                      <AlertCircle
                        size={15}
                        strokeWidth={1.85}
                        className="mt-0.5 shrink-0 text-neutral-500 dark:text-neutral-400"
                      />
                    )}
                    <span>
                      3. Project must be fully uploaded (Both Presentation PPT
                      and Live Demo links present and valid)
                    </span>
                  </li>
                </ul>
              </div>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmitProjectReview} className="space-y-4">
            <div>
              <label className="mb-1.5 block text-[10px] font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
                {team.mentorReview
                  ? "Update Mentor Project Review"
                  : "Write Mentor Project Review"}
              </label>
              <textarea
                rows={4}
                required
                minLength={5}
                maxLength={5000}
                value={projectReviewText}
                onChange={(e) => setProjectReviewText(e.target.value)}
                placeholder="Write your comprehensive evaluation of this completed project, including deliverable quality, execution, feedback, and final assessment..."
                className="w-full resize-y rounded-xl border border-black/12 bg-neutral-50 px-4 py-3.5 text-sm font-medium text-neutral-950 outline-none transition focus:border-black/35 focus:bg-white dark:border-white/12 dark:bg-[#101014] dark:text-white dark:focus:border-white/35"
              />
              <p className="mt-1 text-[11px] text-neutral-500 dark:text-neutral-400">
                This evaluation will be visible exclusively to this
                project&apos;s student squad, assigned faculty mentor, Admin, and
                Director.
              </p>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={
                  submittingReview || projectReviewText.trim().length < 5
                }
                className={`${portalPrimaryBtnClass} cursor-pointer rounded-xl dark:!border-white/15 dark:!bg-white dark:!text-black dark:hover:!bg-neutral-200 disabled:cursor-not-allowed disabled:opacity-50`}
              >
                {submittingReview ? (
                  <RotateCcw className="animate-spin" size={14} strokeWidth={1.85} />
                ) : (
                  <Award size={14} strokeWidth={1.85} />
                )}
                <span>
                  {team.mentorReview
                    ? "Update Project Review"
                    : "Submit Final Project Review"}
                </span>
              </button>
            </div>
          </form>
        )}
      </div>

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

      <SectionCard
        title={`Team Activity Logs (${recentActivities.length})`}
        subtitle="Complete activity history for this project"
        className="dark:!border-white/12 dark:!bg-[#08080A]"
      >
        {recentActivities.length === 0 ? (
          <EmptyState icon={Activity} title="No activities logged yet" />
        ) : (
          <div className="max-h-[460px] divide-y divide-black/10 overflow-y-auto pr-1 scrollbar-thin dark:divide-white/10">
            {recentActivities.map((act) => (
              <div
                key={act.id}
                className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0"
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-neutral-950 dark:text-white">
                    {act.description}
                  </p>
                  <p className="mt-0.5 text-[11px] text-neutral-500 dark:text-neutral-400">
                    {act.action}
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

      {/* Assign Task Modal */}
      <Modal
        open={showTaskModal}
        onClose={() => {
          if (!saving) {
            setShowTaskModal(false);
            setEditingTask(null);
            setTaskModalError("");
          }
        }}
        title={editingTask ? "Edit Team Task" : "Assign Task to Team"}
        description={
          editingTask
            ? `Update task details inside "${team.title}".`
            : `Create and assign a new deliverable inside "${team.title}".`
        }
      >
        <form onSubmit={handleSaveTask} className="space-y-4">
          <ErrorAlert
            message={taskModalError}
            onDismiss={() => setTaskModalError("")}
          />
          <div>
            <label className="mb-1.5 block text-[10px] font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
              Task Title *
            </label>
            <input
              required
              maxLength={150}
              value={taskForm.title}
              onChange={(e) =>
                setTaskForm({ ...taskForm, title: e.target.value })
              }
              placeholder="e.g., Finalize Database Schema & ER Diagram"
              className={`${portalInputClass} rounded-xl dark:!border-white/12 dark:!bg-[#101014] dark:!text-white dark:placeholder:!text-neutral-500`}
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[10px] font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
              Description
            </label>
            <textarea
              rows={3}
              maxLength={2000}
              value={taskForm.description}
              onChange={(e) =>
                setTaskForm({ ...taskForm, description: e.target.value })
              }
              placeholder="Outline requirements and acceptance criteria..."
              className={`${portalInputClass} rounded-xl dark:!border-white/12 dark:!bg-[#101014] dark:!text-white dark:placeholder:!text-neutral-500`}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-[10px] font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
                Assign Student
              </label>
              <select
                value={taskForm.assignedTo}
                onChange={(e) =>
                  setTaskForm({ ...taskForm, assignedTo: e.target.value })
                }
                className={`${portalInputClass} rounded-xl dark:!border-white/12 dark:!bg-[#101014] dark:!text-white`}
              >
                <option value="">Unassigned (Any Member)</option>
                {allTeamStudents.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} {s.isLeader ? "(Leader)" : ""}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-[10px] font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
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
          </div>
          <div className={`grid gap-3 ${editingTask ? "sm:grid-cols-2" : ""}`}>
            {editingTask && (
              <div>
                <label className="mb-1.5 block text-[10px] font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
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
            )}
            <div>
              <label className="mb-1.5 block text-[10px] font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
                Due Date
              </label>
              <input
                type="date"
                {...(!editingTask ? { min: getTodayInputDate() } : {})}
                value={taskForm.dueDate}
                onChange={(e) =>
                  setTaskForm({ ...taskForm, dueDate: e.target.value })
                }
                className={`${portalInputClass} rounded-xl dark:!border-white/12 dark:!bg-[#101014] dark:!text-white`}
              />
            </div>
          </div>
          <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              onClick={() => {
                setShowTaskModal(false);
                setEditingTask(null);
                setTaskModalError("");
              }}
              className={`${portalSecondaryBtnClass} w-full justify-center rounded-xl dark:!border-white/15 dark:!bg-[#101014] dark:!text-white sm:w-auto`}
            >
              <span>Cancel</span>
            </button>
            <button
              type="submit"
              disabled={saving}
              className={`${portalPrimaryBtnClass} w-full justify-center rounded-xl dark:!border-white/15 dark:!bg-white dark:!text-black dark:hover:!bg-neutral-200 sm:w-auto`}
            >
              <span>
                {saving
                  ? editingTask
                    ? "Saving..."
                    : "Assigning..."
                  : editingTask
                    ? "Save Changes"
                    : "Assign Task"}
              </span>
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(confirmDeleteTask)}
        title="Delete Task"
        message={`Are you sure you want to delete "${confirmDeleteTask?.title}" from "${team.title}"? This action cannot be undone.`}
        confirmLabel="Delete Task"
        tone="danger"
        busy={deletingTask}
        onConfirm={executeDeleteTask}
        onClose={() => !deletingTask && setConfirmDeleteTask(null)}
      />

      <MentorChangeLeaderModal
        open={showChangeLeader}
        onClose={() => setShowChangeLeader(false)}
        project={{
          id: team.id,
          title: team.title,
          teamLeader,
          members,
        }}
        preselectedStudentId={preselectedLeaderId}
        onInviteLeader={
          !teamLeader && !hasPendingLeaderInvite
            ? () => {
                setShowChangeLeader(false);
                openInviteStudent("leader");
              }
            : undefined
        }
        onSuccess={(payload) => {
          setSuccess(
            payload?.message || "Team Leader reassigned successfully.",
          );
          load();
        }}
      />

      <Modal
        open={showInviteStudent}
        onClose={() => {
          if (!invitingStudent) setShowInviteStudent(false);
        }}
        title={lastCreatedInvite ? "Student Invitation Sent" : "Invite Student to Team"}
        description={`Send a CollabX email invitation with a 48-hour join link for "${team.title}".`}
        size="max-w-xl"
        allowOverflow
        footer={
          lastCreatedInvite ? (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setLastCreatedInvite(null);
                  setInviteModalError("");
                }}
                className={portalSecondaryBtnClass}
              >
                Invite Another Student
              </button>
              <button
                type="button"
                onClick={() => setShowInviteStudent(false)}
                className={portalPrimaryBtnClass}
              >
                Done
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowInviteStudent(false)}
                disabled={invitingStudent}
                className={portalSecondaryBtnClass}
              >
                Cancel
              </button>
              <button
                type="submit"
                form="mentor-invite-student-form"
                disabled={invitingStudent || !selectedInviteStudentId}
                className={portalPrimaryBtnClass}
              >
                <Mail size={14} strokeWidth={2} />
                <span>
                  {invitingStudent ? "Sending Invite..." : "Send Email Invite"}
                </span>
              </button>
            </div>
          )
        }
      >
        {lastCreatedInvite ? (
          <div className="space-y-4">
            <div className="rounded-2xl border border-[#2E8B63]/30 bg-[#E3F3EB]/70 p-4 text-xs text-[#141A18]">
              <div className="flex items-start gap-2.5">
                <CheckCircle2
                  size={16}
                  strokeWidth={2.2}
                  className="mt-0.5 shrink-0 text-[#15803D]"
                />
                <div>
                  <p className="font-bold text-[#141A18]">
                    {lastCreatedInvite.message}
                  </p>
                  <p className="mt-1 text-[11px] text-[#42504B]">
                    Invited student:{" "}
                    <strong>
                      {lastCreatedInvite.recipientName ||
                        lastCreatedInvite.recipientEmail}
                    </strong>{" "}
                    ({lastCreatedInvite.recipientEmail})
                  </p>
                </div>
              </div>
            </div>

            {lastCreatedInvite.invitationUrl && (
              <div className="space-y-2 rounded-2xl border border-[#D4DFD7] bg-[#FAFBF9] p-3.5">
                <label className="block text-[11px] font-bold uppercase tracking-wider text-[#0F172A]">
                  Direct Invite Link (Bound to Invited Student · 48h)
                </label>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <input
                    type="text"
                    readOnly
                    value={lastCreatedInvite.invitationUrl}
                    onFocus={(e) => e.target.select()}
                    className={`${portalInputClass} flex-1 font-mono text-[11px] text-[#0F172A]`}
                  />
                  <button
                    type="button"
                    onClick={() =>
                      copyInviteLink(lastCreatedInvite.invitationUrl, "modal")
                    }
                    className={`${portalPrimaryBtnClass} shrink-0 cursor-pointer rounded-xl px-4 py-2 text-xs`}
                  >
                    {copiedInviteKey === "modal" ? (
                      <Check size={14} strokeWidth={2.2} />
                    ) : (
                      <Copy size={14} strokeWidth={2} />
                    )}
                    <span>
                      {copiedInviteKey === "modal"
                        ? "Link Copied!"
                        : "Copy Invite Link"}
                    </span>
                  </button>
                </div>
                <p className="text-[11px] text-[#5C6B66]">
                  Only {lastCreatedInvite.recipientEmail} can accept this invite link.
                </p>
              </div>
            )}
          </div>
        ) : (
          <form
            id="mentor-invite-student-form"
            onSubmit={handleSendStudentInvite}
            className="space-y-4"
          >
            {inviteModalError && <ErrorAlert message={inviteModalError} />}

            <div>
              <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-[#0F172A]">
                Invitation Role
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setInviteModalError("");
                    setInviteRole("member");
                  }}
                  className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition ${
                    inviteRole === "member"
                      ? "border-[#141A17] bg-[#141A17] text-[#BEF264]"
                      : "border-[#D4DFD7] bg-white text-[#42504B] hover:border-[#15803D]"
                  }`}
                >
                  <Users size={13} strokeWidth={2} />
                  <span>Squad Member</span>
                </button>
                <button
                  type="button"
                  disabled={Boolean(teamLeader || hasPendingLeaderInvite)}
                  onClick={() => {
                    setInviteModalError("");
                    setInviteRole("leader");
                  }}
                  title={
                    teamLeader
                      ? "Project already has an active Team Leader"
                      : hasPendingLeaderInvite
                        ? "Cancel the existing pending Team Leader invite first"
                        : "Invite student as Team Leader"
                  }
                  className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition ${
                    Boolean(teamLeader || hasPendingLeaderInvite)
                      ? "cursor-not-allowed border-[#E4EDE7] bg-[#F5F7F5] text-[#8E9E97]"
                      : inviteRole === "leader"
                        ? "cursor-pointer border-[#141A17] bg-[#141A17] text-[#BEF264]"
                        : "cursor-pointer border-[#D4DFD7] bg-white text-[#42504B] hover:border-[#15803D]"
                  }`}
                >
                  <Crown size={13} strokeWidth={2} />
                  <span>Team Leader</span>
                </button>
              </div>
              {(teamLeader || hasPendingLeaderInvite) && (
                <p className="mt-1 text-[11px] text-[#5C6B66]">
                  {teamLeader
                    ? "Active Team Leader assigned — use Change Team Leader to reassign."
                    : "A Team Leader invite is pending. Cancel it below to invite a different Team Leader."}
                </p>
              )}
            </div>

            <div>
              <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-[#0F172A]">
                Select Eligible Student
              </label>
              <SearchableSelect
                options={inviteStudents
                  .filter((s) => {
                    const alreadyMember = allTeamStudents.some(
                      (member) => Number(member.id) === Number(s.id),
                    );
                    const alreadyPending = visiblePendingInvitations.some(
                      (inv) =>
                        !inv.isExpired &&
                        inv.status === "Pending" &&
                        (Number(inv.recipient?.id) === Number(s.id) ||
                          String(inv.recipientEmail || "").toLowerCase() ===
                            String(s.email || "").toLowerCase()),
                    );
                    return !alreadyMember && !alreadyPending;
                  })
                  .map((s) => ({
                    value: String(s.id),
                    label: s.name || s.email,
                    sublabel: s.roll_no ? `${s.email} · ${s.roll_no}` : s.email,
                    badge: s.isAssignedToMe ? "Assigned" : null,
                    keywords: `${s.name || ""} ${s.email || ""} ${s.roll_no || ""}`,
                  }))}
                value={selectedInviteStudentId}
                onChange={(val) => {
                  setInviteModalError("");
                  setSelectedInviteStudentId(val);
                }}
                disabled={loadingInviteStudents || invitingStudent}
                placeholder={
                  loadingInviteStudents
                    ? "Loading eligible students..."
                    : "Search and select a student..."
                }
                searchPlaceholder="Search by name, email, or roll no..."
                emptyMessage="No additional eligible students found."
                allowEmpty
              />
              <p className="mt-2 text-[11px] text-[#5C6B66]">
                Invites are strictly limited to active, verified students registered on CollabX. CollabX sends an invitation email and generates a 48-hour copyable join link bound to that student.
              </p>
            </div>
          </form>
        )}
      </Modal>

      {/* Add Co-Mentor Modal */}
      <Modal
        open={showAddMentor}
        onClose={() => !addingMentor && setShowAddMentor(false)}
        title="Add Faculty Mentor to Project"
        description={`Assign another Faculty Mentor to collaborate on "${team.title}".`}
        size="max-w-lg"
        allowOverflow
        footer={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAddMentor(false)}
              disabled={addingMentor}
              className={portalSecondaryBtnClass}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="mentor-add-mentor-form"
              disabled={addingMentor || !selectedAddMentorId}
              className={portalPrimaryBtnClass}
            >
              <UserPlus size={14} strokeWidth={2} />
              <span>{addingMentor ? "Adding Mentor..." : "Add Mentor"}</span>
            </button>
          </div>
        }
      >
        <form
          id="mentor-add-mentor-form"
          onSubmit={handleAddMentor}
          className="space-y-4"
        >
          {addMentorError && <ErrorAlert message={addMentorError} />}
          <div>
            <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-[#0F172A] dark:text-neutral-300">
              Select Faculty Mentor
            </label>
            <SearchableSelect
              options={eligibleMentors
                .filter((m) => !assignedMentorIdsSet.has(Number(m.id)))
                .map((m) => ({
                  value: String(m.id),
                  label: m.name || m.email,
                  sublabel: m.email,
                  keywords: `${m.name || ""} ${m.email || ""}`,
                }))}
              value={selectedAddMentorId}
              onChange={(val) => {
                setAddMentorError("");
                setSelectedAddMentorId(val);
              }}
              disabled={loadingMentors || addingMentor}
              placeholder={
                loadingMentors
                  ? "Loading faculty mentors..."
                  : "Search and select a Faculty Mentor..."
              }
              searchPlaceholder="Search by mentor name or email..."
              emptyMessage="No additional active faculty mentors available."
              allowEmpty
            />
            <p className="mt-2 text-[11px] text-[#5C6B66] dark:text-neutral-400">
              The selected mentor will immediately gain full mentor access to this project, tasks, and official team chat.
            </p>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(confirmRemoveMember)}
        onClose={() => !removingMember && setConfirmRemoveMember(null)}
        onConfirm={handleConfirmRemoveMember}
        busy={removingMember}
        tone="danger"
        title={
          confirmRemoveMember?.isLeader
            ? "Remove Team Leader"
            : "Remove Team Member"
        }
        confirmLabel={
          confirmRemoveMember?.isLeader ? "Remove Team Leader" : "Remove Student"
        }
        message={
          confirmRemoveMember?.isLeader
            ? `Remove Team Leader ${confirmRemoveMember.name} from "${team.title}"? Open tasks assigned to them will become unassigned, you can assign or invite a new Team Leader afterward, and all historical activity logs remain intact.`
            : `Remove ${confirmRemoveMember?.name || "this student"} from "${team.title}"? Open tasks assigned to them will become unassigned, while historical activity logs and weekly updates remain preserved.`
        }
      />

      <ConfirmDialog
        open={confirmLeaveProject}
        onClose={() => !leavingProject && setConfirmLeaveProject(false)}
        onConfirm={handleConfirmLeaveProject}
        busy={leavingProject}
        tone="danger"
        title="Leave Project as Mentor"
        confirmLabel="Leave Project"
        message={`Are you sure you want to leave "${team.title}"? You will stop mentoring this team, and any open tasks assigned to you will become unassigned, while your historical activity logs and weekly updates stay preserved.`}
      />
    </div>
  );
}