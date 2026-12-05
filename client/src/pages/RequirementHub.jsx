import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Boxes,
  Check,
  CheckCircle2,
  Clock,
  Cpu,
  Laptop,
  LoaderCircle,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";

import api from "../services/api";
import { useAuth } from "../context/AuthContext";
import { formatLocalDate, formatLocalDateTime, formatRelativeTimeLocal } from "../utils/formatTime";
import { getErrorMessage } from "../utils/portalHelpers";
import { getEffectiveRole } from "../utils/roles";
import {
  ConfirmDialog,
  EmptyState,
  ErrorAlert,
  Modal,
  SuccessAlert,
  portalInputClass,
  portalPrimaryBtnClass,
  portalSecondaryBtnClass,
} from "../components/portal/PortalUI";

const HARDWARE_CATEGORIES = [
  "Microcontroller / Boards",
  "Sensors & Modules",
  "Power & Battery",
  "Robotics / Actuators",
  "Networking Hardware",
  "Testing Device",
  "Tools & Lab Equipment",
];

const SOFTWARE_CATEGORIES = [
  "Software License / IDE",
  "API Key / Cloud Credits",
  "Server / GPU Compute",
  "Dataset / Model Access",
  "UI / Design Asset",
  "SaaS / Dev Tooling",
];

const ALL_CATEGORIES = [
  "All",
  ...HARDWARE_CATEGORIES,
  ...SOFTWARE_CATEGORIES,
  "Other",
];

const URGENCY_STYLES = {
  Low: "border-black/12 bg-neutral-100 text-neutral-700 dark:border-white/15 dark:bg-[#101014] dark:text-neutral-300",
  Medium:
    "border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900/50 dark:bg-blue-950/40 dark:text-blue-300",
  High: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-300",
  Critical:
    "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300",
};

const STATUS_STYLES = {
  Open: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300",
  Fulfilled:
    "border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900/50 dark:bg-blue-950/40 dark:text-blue-300",
  Closed:
    "border-black/12 bg-neutral-100 text-neutral-600 dark:border-white/15 dark:bg-[#101014] dark:text-neutral-400",
};

export default function RequirementHub() {
  const { user: currentUser } = useAuth();
  const currentUserId = currentUser?.id || currentUser?._id;
  const effectiveRole = getEffectiveRole(currentUser);
  const isStudent = effectiveRole === "student";
  const isDirector = effectiveRole === "director";
  const isAdmin = effectiveRole === "admin";
  const isMentor = effectiveRole === "mentor";
  const canMarkGiven = isAdmin || isDirector;

  const [requests, setRequests] = useState([]);
  const [projects, setProjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const [typeFilter, setTypeFilter] = useState("All");
  const [statusFilter, setStatusFilter] = useState("All");
  const [categoryFilter, setCategoryFilter] = useState("All");
  const [search, setSearch] = useState("");

  // Request Modal (Create & Edit)
  const [showRequestModal, setShowRequestModal] = useState(false);
  const [editingRequest, setEditingRequest] = useState(null);
  const [submittingReq, setSubmittingReq] = useState(false);
  const [modalError, setModalError] = useState("");
  const [reqForm, setReqForm] = useState({
    title: "",
    requirementType: "Hardware",
    category: "Microcontroller / Boards",
    quantity: 1,
    urgency: "Medium",
    projectId: "",
    neededBy: "",
    description: "",
  });

  const leaderProjects = useMemo(() => {
    if (!isStudent || !currentUserId) return [];
    const uid = String(currentUserId);
    return projects.filter((p) => {
      if (!p) return false;
      const ownerId = String(p.owner_id || p.owner?.id || p.owner?._id || p.owner || "");
      if (ownerId && ownerId === uid) return true;
      const list = Array.isArray(p.members)
        ? p.members
        : Array.isArray(p.teamMembers)
          ? p.teamMembers
          : [];
      return list.some(
        (m) =>
          String(m?._id || m?.id || m?.user?._id || m?.user || m) === uid &&
          ["leader", "lead", "team leader", "team_leader"].includes(
            String(m?.role || "").toLowerCase().trim(),
          ),
      );
    });
  }, [isStudent, projects, currentUserId]);

  const isTeamLeader = isStudent && leaderProjects.length > 0;
  const canPostRequirement = isAdmin || isMentor || isTeamLeader;
  const modalProjects = isStudent ? leaderProjects : projects;

  const projectHasMentor = useCallback((proj) => {
    if (!proj) return false;
    if (Array.isArray(proj.mentors) && proj.mentors.length > 0) return true;
    if (proj.mentor && (proj.mentor.id || proj.mentor._id)) return true;
    return false;
  }, []);

  const selectedModalProject = useMemo(
    () =>
      modalProjects.find(
        (p) => String(p.id || p._id) === String(reqForm.projectId),
      ) || null,
    [modalProjects, reqForm.projectId],
  );

  const selectedProjectMissingMentor =
    isStudent &&
    Boolean(selectedModalProject) &&
    !projectHasMentor(selectedModalProject);

  const [busyActionId, setBusyActionId] = useState(null);
  const [confirmDeleteItem, setConfirmDeleteItem] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [totalCount, setTotalCount] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);

  const loadData = useCallback(async ({ append = false, offset = 0 } = {}) => {
    try {
      setError("");
      const params = { limit: 50, offset };
      if (typeFilter !== "All") params.requirementType = typeFilter;
      if (statusFilter === "Mine") params.mine = "true";
      else if (statusFilter === "Pending Verification")
        params.verificationStatus = "Pending Verification";
      else if (statusFilter === "Given") params.status = "Fulfilled";
      else if (statusFilter !== "All") params.status = statusFilter;
      if (categoryFilter !== "All") params.category = categoryFilter;
      if (search.trim()) params.search = search.trim();

      const [reqRes, projRes] = await Promise.all([
        api.get("/requirements", { params }),
        append ? Promise.resolve(null) : api.get("/projects", { params: { limit: 500 } }).catch(() => ({ data: { projects: [] } })),
      ]);
      const nextList = Array.isArray(reqRes.data?.requests) ? reqRes.data.requests : [];
      setRequests((prev) => {
        if (!append) return nextList;
        const seen = new Set(prev.map((r) => r.id));
        return [...prev, ...nextList.filter((r) => !seen.has(r.id))];
      });
      setHasMore(Boolean(reqRes.data?.hasMore));
      setTotalCount(Number(reqRes.data?.totalCount ?? nextList.length));
      if (projRes) {
        setProjects(
          Array.isArray(projRes.data?.projects) ? projRes.data.projects : [],
        );
      }
    } catch (err) {
      setError(getErrorMessage(err, "Unable to load requirements."));
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [typeFilter, statusFilter, categoryFilter, search]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const params = { limit: 50, offset: 0 };
        if (typeFilter !== "All") params.requirementType = typeFilter;
        if (statusFilter === "Mine") params.mine = "true";
        else if (statusFilter === "Pending Verification")
          params.verificationStatus = "Pending Verification";
        else if (statusFilter === "Given") params.status = "Fulfilled";
        else if (statusFilter !== "All") params.status = statusFilter;
        if (categoryFilter !== "All") params.category = categoryFilter;
        if (search.trim()) params.search = search.trim();

        const [reqRes, projRes] = await Promise.all([
          api.get("/requirements", { params }),
          api.get("/projects", { params: { limit: 500 } }).catch(() => ({ data: { projects: [] } })),
        ]);
        if (!active) return;
        const nextList = Array.isArray(reqRes.data?.requests) ? reqRes.data.requests : [];
        setRequests(nextList);
        setHasMore(Boolean(reqRes.data?.hasMore));
        setTotalCount(Number(reqRes.data?.totalCount ?? nextList.length));
        setProjects(
          Array.isArray(projRes.data?.projects) ? projRes.data.projects : [],
        );
      } catch (err) {
        if (!active) return;
        setError(getErrorMessage(err, "Unable to load requirements."));
      } finally {
        if (active) setLoading(false);
      }
    })();

    const onUpdated = () => loadData({ append: false, offset: 0 });
    window.addEventListener("collabx_hardware_updated", onUpdated);
    return () => {
      active = false;
      window.removeEventListener("collabx_hardware_updated", onUpdated);
    };
  }, [typeFilter, statusFilter, categoryFilter, search, loadData]);

  const resetRequestForm = useCallback(
    (defaultProjectId = "") => ({
      title: "",
      requirementType: "Hardware",
      category: "Microcontroller / Boards",
      quantity: 1,
      urgency: "Medium",
      projectId: defaultProjectId,
      neededBy: "",
      description: "",
    }),
    [],
  );

  const openRequestModal = () => {
    if (!canPostRequirement) return;
    setEditingRequest(null);
    setModalError("");
    const defaultPid = isStudent
      ? String(leaderProjects[0]?.id || leaderProjects[0]?._id || "")
      : "";
    setReqForm(resetRequestForm(defaultPid));
    setShowRequestModal(true);
  };

  const canModifyCardItem = useCallback(
    (reqItem) => {
      if (!reqItem || !currentUserId) return { canEdit: false, canDelete: false };
      const uid = String(currentUserId);
      const isMine = String(reqItem.requesterId) === uid;
      if (isAdmin) {
        return { canEdit: true, canDelete: true };
      }
      if (!isMentor) {
        return { canEdit: false, canDelete: false };
      }
      const hasProjectMentors =
        Array.isArray(reqItem.projectMentors) && reqItem.projectMentors.length > 0;
      const inReqMentors =
        hasProjectMentors &&
        reqItem.projectMentors.some((m) => String(m?.id || m?._id) === uid);
      const inMyMentoredProjects =
        Boolean(reqItem.projectId) &&
        projects.some((p) => String(p.id || p._id) === String(reqItem.projectId));
      const isDirectStudentMentor =
        Boolean(reqItem.requester?.mentorId) &&
        String(reqItem.requester.mentorId) === uid;
      const isVerifier =
        Boolean(reqItem.verifiedById) && String(reqItem.verifiedById) === uid;

      const allowed = reqItem.projectId
        ? inReqMentors ||
          inMyMentoredProjects ||
          (!hasProjectMentors && (isMine || isVerifier || isDirectStudentMentor))
        : isMine || isVerifier || isDirectStudentMentor;
      return {
        canEdit: allowed,
        canDelete: allowed,
      };
    },
    [currentUserId, isMentor, isAdmin, projects],
  );

  const openEditModal = (reqItem) => {
    const { canEdit } = canModifyCardItem(reqItem);
    if (!canEdit) return;
    setEditingRequest(reqItem);
    setModalError("");
    setReqForm({
      title: reqItem.title || "",
      requirementType: reqItem.requirementType || "Hardware",
      category: reqItem.category || "Other",
      quantity: Number(reqItem.quantity) || 1,
      urgency: reqItem.urgency || "Medium",
      projectId: reqItem.projectId ? String(reqItem.projectId) : "",
      neededBy: reqItem.neededBy ? String(reqItem.neededBy).slice(0, 10) : "",
      description: reqItem.description || "",
    });
    setShowRequestModal(true);
  };

  const handleCreateRequest = async (e) => {
    e.preventDefault();
    const isEditing = Boolean(editingRequest);
    if (submittingReq) return;
    if (isEditing) {
      if (!canModifyCardItem(editingRequest).canEdit) {
        return;
      }
    } else if (!canPostRequirement) {
      return;
    }
    setModalError("");
    setError("");
    setSuccess("");

    if (!isEditing && isStudent) {
      if (!selectedModalProject) {
        setModalError("Please select your Team Leader project.");
        return;
      }
      if (!projectHasMentor(selectedModalProject)) {
        setModalError("Atleast 1 mentor needed in your project");
        return;
      }
    }

    setSubmittingReq(true);
    try {
      const payload = {
        title: reqForm.title.trim(),
        requirementType: reqForm.requirementType,
        category: reqForm.category,
        quantity: Number(reqForm.quantity) || 1,
        urgency: reqForm.urgency,
        projectId: reqForm.projectId ? Number(reqForm.projectId) : null,
        neededBy: reqForm.neededBy || null,
        description: reqForm.description.trim(),
      };

      if (isEditing) {
        const res = await api.patch(`/requirements/${editingRequest.id}`, payload);
        const updatedReq = res.data?.request || res.data?.data || null;
        if (updatedReq) {
          setRequests((prev) =>
            prev.map((item) => (String(item.id) === String(editingRequest.id) ? updatedReq : item)),
          );
        }
        setSuccess(res.data?.message || "Requirement updated.");
        setEditingRequest(null);
        setShowRequestModal(false);
        setReqForm(resetRequestForm());
        await loadData({ append: false, offset: 0 });
      } else {
        const res = await api.post("/requirements", payload);
        setSuccess(
          res.data?.message ||
            (isMentor
              ? "Requirement posted directly to Admin & Director portals as Verified."
              : isAdmin
                ? "Requirement posted to Requirement Hub."
                : "Requirement submitted for Mentor verification."),
        );
        setShowRequestModal(false);
        setReqForm(resetRequestForm());
        await loadData({ append: false, offset: 0 });
      }
    } catch (err) {
      setModalError(
        getErrorMessage(
          err,
          isEditing ? "Failed to update requirement." : "Failed to submit requirement.",
        ),
      );
    } finally {
      setSubmittingReq(false);
    }
  };

  const handleVerifyRequest = async (requestId, decision) => {
    if (!isMentor || busyActionId) return;
    setBusyActionId(requestId);
    setError("");
    setSuccess("");
    try {
      const res = await api.patch(`/requirements/${requestId}/verify`, {
        decision,
      });
      setSuccess(
        res.data?.message ||
          (decision === "verify"
            ? "Requirement verified and published."
            : "Requirement rejected."),
      );
      await loadData();
    } catch (err) {
      setError(getErrorMessage(err, "Unable to verify requirement."));
    } finally {
      setBusyActionId(null);
    }
  };

  const handleMarkGiven = async (requestId, given = true) => {
    if (busyActionId || !canMarkGiven) return;
    setBusyActionId(requestId);
    setError("");
    setSuccess("");
    try {
      const res = await api.patch(`/requirements/${requestId}/given`, {
        given,
      });
      setSuccess(
        res.data?.message ||
          (given ? "Marked as Given." : "Requirement reopened."),
      );
      await loadData();
    } catch (err) {
      setError(getErrorMessage(err, "Unable to update Given status."));
    } finally {
      setBusyActionId(null);
    }
  };

  const handleDelete = (reqItem) => {
    if (busyActionId) return;
    const { canDelete } = canModifyCardItem(reqItem);
    if (!canDelete) return;
    setConfirmDeleteItem(reqItem);
  };

  const executeDelete = async () => {
    if (!confirmDeleteItem || busyActionId) return;
    const { canDelete } = canModifyCardItem(confirmDeleteItem);
    if (!canDelete) return;
    const requestId = confirmDeleteItem.id;
    setBusyActionId(requestId);
    setError("");
    setSuccess("");
    try {
      const res = await api.delete(`/requirements/${requestId}`);
      setConfirmDeleteItem(null);
      setRequests((prev) => prev.filter((item) => String(item.id) !== String(requestId)));
      setTotalCount((prev) => Math.max(0, Number(prev || 1) - 1));
      setSuccess(res.data?.message || "Requirement deleted.");
      await loadData({ append: false, offset: 0 });
    } catch (err) {
      setConfirmDeleteItem(null);
      setError(getErrorMessage(err, "Unable to delete requirement."));
    } finally {
      setBusyActionId(null);
    }
  };

  const accessibleProjectIds = useMemo(
    () => new Set(projects.map((p) => String(p?.id || p?._id || "")).filter(Boolean)),
    [projects],
  );

  const visibleRequests = useMemo(() => {
    if (isAdmin || isDirector) return requests;
    if (!currentUserId) return [];
    const uid = String(currentUserId);

    return requests.filter((reqItem) => {
      if (!reqItem) return false;
      const isMine = String(reqItem.requesterId) === uid;
      const pid = reqItem.projectId ? String(reqItem.projectId) : "";

      if (isMentor) {
        if (!pid) return isMine;
        const mentors = Array.isArray(reqItem.projectMentors) ? reqItem.projectMentors : [];
        if (mentors.some((m) => String(m?.id || m?._id) === uid)) return true;
        if (accessibleProjectIds.has(pid)) return true;
        return mentors.length === 0 && isMine;
      }

      if (isStudent) {
        if (!pid) return isMine;
        return (
          accessibleProjectIds.has(pid) ||
          String(reqItem.teamLeader?.id || reqItem.teamLeader?._id || "") === uid
        );
      }

      return false;
    });
  }, [requests, isAdmin, isDirector, isMentor, isStudent, currentUserId, accessibleProjectIds]);

  const pendingVerificationRequests = visibleRequests.filter(
    (r) => r.verificationStatus === "Pending Verification",
  );

  const baseModalCategories =
    reqForm.requirementType === "Software"
      ? [...SOFTWARE_CATEGORIES, "Other"]
      : reqForm.requirementType === "Hardware"
        ? [...HARDWARE_CATEGORIES, "Other"]
        : [...HARDWARE_CATEGORIES, ...SOFTWARE_CATEGORIES, "Other"];
  const modalCategories =
    reqForm.category && !baseModalCategories.includes(reqForm.category)
      ? [reqForm.category, ...baseModalCategories]
      : baseModalCategories;

  const statusTabs = isMentor
    ? ["All", "Pending Verification", "Open", "Given", "Mine"]
    : canMarkGiven
      ? ["All", "Pending Verification", "Open", "Given", ...(isAdmin ? ["Mine"] : [])]
      : ["All", "Open", "Given", "Mine"];

  return (
    <div className="space-y-6 text-neutral-950 dark:text-white">
      {/* Header Banner */}
      <div className="flex flex-col justify-between gap-4 rounded-[28px] border border-[#D4DFD7] bg-[#FAFBF9] p-6 shadow-2xs sm:flex-row sm:items-center dark:border-white/12 dark:bg-[#08080A]">
        <div className="flex items-start gap-3.5">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-[#D4DFD7] bg-[#EFF4F0] text-[#1E6B4B] dark:border-white/15 dark:bg-[#101014] dark:text-[#A3E635]">
            <Boxes size={22} />
          </div>
          <div>
            <h1 className="text-xl font-extrabold tracking-tight text-neutral-950 dark:text-white">
              Requirement Hub (Hardware &amp; Software)
            </h1>
            <p className="mt-1 text-xs text-neutral-600 dark:text-neutral-400">
              Students/Team Leaders submit hardware or software requirements for Faculty Mentor verification; Mentors can also post verified requirements directly to Admin &amp; Director portals so they can mark them Given.
            </p>
          </div>
        </div>

        {canPostRequirement && (
          <button
            type="button"
            onClick={openRequestModal}
            className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-full bg-[#141A17] px-5 py-2.5 text-sm font-bold text-[#BEF264] shadow-xs transition hover:bg-[#1E6B4B] hover:text-white dark:border dark:border-[#2E4237] dark:bg-[#1B2822] dark:text-[#A3E635] dark:hover:border-[#A3E635] dark:hover:bg-[#A3E635] dark:hover:text-[#090D0B]"
          >
            <Plus size={16} />
            <span>Post Requirement</span>
          </button>
        )}
      </div>

      <ErrorAlert message={error} onDismiss={() => setError("")} />
      <SuccessAlert message={success} onDismiss={() => setSuccess("")} />

      {/* Mentor Verification Queue Banner (Mentors only; Admin & Director see only Mentor-approved items) */}
      {isMentor && pendingVerificationRequests.length > 0 && (
        <div className="space-y-3 rounded-2xl border border-amber-300 bg-amber-50/60 p-5 dark:border-amber-800/50 dark:bg-amber-950/20">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck
                size={18}
                className="text-amber-700 dark:text-amber-300"
              />
              <h2 className="text-sm font-extrabold text-amber-950 dark:text-amber-200">
                Pending Mentor Verification ({pendingVerificationRequests.length})
              </h2>
            </div>
            <span className="text-xs text-amber-800 dark:text-amber-300">
              Student requests stay hidden from Admin &amp; Director portals until verified by their Faculty Mentor.
            </span>
          </div>

          <div className="space-y-2.5">
            {pendingVerificationRequests.map((reqItem) => {
              const busyReq = busyActionId === reqItem.id;
              return (
                <div
                  key={reqItem.id}
                  className="flex flex-col justify-between gap-3 rounded-xl border border-amber-200 bg-white p-4 sm:flex-row sm:items-center dark:border-amber-900/40 dark:bg-[#08080A]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-extrabold text-neutral-950 dark:text-white">
                        {reqItem.title}
                      </span>
                      <span className="rounded-md border border-black/12 bg-neutral-100 px-2 py-0.5 text-[10px] font-bold dark:border-white/15 dark:bg-[#101014]">
                        {reqItem.requirementType} · Qty {reqItem.quantity}
                      </span>
                      <span
                        className={`rounded-md border px-2 py-0.5 text-[10px] font-bold ${
                          URGENCY_STYLES[reqItem.urgency] || URGENCY_STYLES.Medium
                        }`}
                      >
                        {reqItem.urgency}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-neutral-600 dark:text-neutral-400">
                      Requested by{" "}
                      <strong>{reqItem.requester?.name || "Student"}</strong>
                      {reqItem.projectTitle ? ` · ${reqItem.projectTitle}` : ""}
                      {reqItem.description ? ` — ${reqItem.description}` : ""}
                    </p>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busyReq}
                      onClick={() => handleVerifyRequest(reqItem.id, "verify")}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-xl bg-[#1E6B4B] px-3.5 py-2 text-xs font-bold text-white transition hover:bg-[#155038] disabled:opacity-50"
                    >
                      <Check size={13} />
                      <span>{busyReq ? "Working..." : "Verify & Publish"}</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyReq}
                      onClick={() => handleVerifyRequest(reqItem.id, "reject")}
                      className={`${portalSecondaryBtnClass} cursor-pointer rounded-xl px-3.5 py-2 text-xs`}
                    >
                      <X size={13} />
                      <span>Reject</span>
                    </button>
                    {canModifyCardItem(reqItem).canEdit && (
                      <button
                        type="button"
                        disabled={busyReq}
                        onClick={() => openEditModal(reqItem)}
                        title="Edit requirement"
                        className="inline-flex cursor-pointer items-center gap-1 rounded-xl border border-black/15 bg-white px-2.5 py-2 text-xs font-bold text-neutral-800 transition hover:bg-neutral-50 disabled:opacity-50 dark:border-white/15 dark:bg-[#101014] dark:text-neutral-200"
                      >
                        <Pencil size={12} />
                        <span>Edit</span>
                      </button>
                    )}
                    {canModifyCardItem(reqItem).canDelete && (
                      <button
                        type="button"
                        disabled={busyReq}
                        onClick={() => handleDelete(reqItem)}
                        title="Delete requirement"
                        className="inline-flex cursor-pointer items-center gap-1 rounded-xl border border-red-200 bg-red-50 px-2.5 py-2 text-xs font-bold text-red-600 transition hover:bg-red-100 disabled:opacity-50 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-400"
                      >
                        <Trash2 size={12} />
                        <span>Delete</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Filter Bar */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {statusTabs.map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setStatusFilter(tab)}
                className={`cursor-pointer rounded-full border px-3.5 py-1.5 text-xs font-bold transition ${
                  statusFilter === tab
                    ? "border-[#141A17] bg-[#141A17] text-[#BEF264] dark:border-[#A3E635] dark:bg-[#A3E635] dark:text-[#090D0B]"
                    : "border-black/12 bg-white text-neutral-700 hover:bg-neutral-50 dark:border-white/15 dark:bg-[#08080A] dark:text-neutral-300"
                }`}
              >
                {tab === "Mine" ? "My Requests" : tab}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {["All", "Hardware", "Software", "Other"].map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTypeFilter(t)}
                className={`cursor-pointer rounded-lg border px-3 py-1.5 text-xs font-bold transition ${
                  typeFilter === t
                    ? "border-[#1E6B4B] bg-[#E3F3EB] text-[#1E6B4B] dark:border-[#A3E635] dark:bg-[#13291E] dark:text-[#A3E635]"
                    : "border-black/12 bg-white text-neutral-600 dark:border-white/15 dark:bg-[#08080A] dark:text-neutral-300"
                }`}
              >
                {t === "All" ? "All Types" : t}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="rounded-xl border border-black/12 bg-white px-3 py-2 text-xs font-semibold text-neutral-900 outline-none dark:border-white/15 dark:bg-[#08080A] dark:text-white"
          >
            {ALL_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c === "All" ? "All Categories" : c}
              </option>
            ))}
          </select>

          <div className="relative w-full sm:w-72">
            <Search
              size={14}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400"
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search software, hardware, project..."
              className="w-full rounded-xl border border-black/12 bg-white py-2 pl-9 pr-3 text-xs font-medium text-neutral-900 outline-none focus:border-black/35 dark:border-white/15 dark:bg-[#08080A] dark:text-white"
            />
          </div>
        </div>
      </div>

      {/* Requirements List */}
      {loading ? (
        <div className="flex items-center gap-2 py-8 text-sm font-semibold text-neutral-500">
          <LoaderCircle size={18} className="animate-spin" />
          <span>Loading Requirement Hub...</span>
        </div>
      ) : visibleRequests.length === 0 ? (
        <div className="rounded-2xl border border-black/12 bg-white p-8 dark:border-white/12 dark:bg-[#08080A]">
          <EmptyState
            icon={Boxes}
            title="No requirements match"
            description="Post a hardware or software requirement whenever your team needs tools, boards, licenses, APIs, or lab gear."
          />
        </div>
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2">
          {visibleRequests.map((reqItem) => {
            const isMine =
              Boolean(currentUserId && reqItem.requesterId) &&
              String(reqItem.requesterId) === String(currentUserId);
            const { canEdit, canDelete } = canModifyCardItem(reqItem);
            const isVerified = reqItem.verificationStatus === "Verified";
            const isPendingVerify =
              reqItem.verificationStatus === "Pending Verification";
            const isRejectedVerify = reqItem.verificationStatus === "Rejected";
            const isGiven =
              reqItem.isGiven ||
              reqItem.status === "Fulfilled" ||
              reqItem.status === "Given";
            const mentorNames = Array.isArray(reqItem.projectMentors) && reqItem.projectMentors.length > 0
              ? reqItem.projectMentors.map((m) => m.name).filter(Boolean).join(", ")
              : "";
            const requesterRole = String(reqItem.requester?.role || "").toLowerCase();
            const isMentorRequester =
              requesterRole === "mentor" || requesterRole === "faculty";
            const displayMentor =
              mentorNames ||
              (isMentorRequester ? reqItem.requester?.name : "") ||
              reqItem.verifiedByName ||
              "Unassigned";

            return (
              <div
                key={reqItem.id}
                className="flex flex-col justify-between gap-4 rounded-2xl border border-black/12 bg-white p-5 shadow-2xs dark:border-white/12 dark:bg-[#08080A]"
              >
                <div className="space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center gap-1 rounded-md border border-black/12 bg-neutral-50 px-2 py-0.5 text-[10px] font-bold dark:border-white/15 dark:bg-[#101014]">
                          {reqItem.requirementType === "Software" ? (
                            <Laptop size={11} />
                          ) : (
                            <Cpu size={11} />
                          )}
                          <span>{reqItem.requirementType || "Hardware"}</span>
                        </span>
                        <h3 className="text-base font-extrabold text-neutral-950 dark:text-white">
                          {reqItem.title}
                        </h3>
                        <span className="rounded-md border border-black/12 bg-neutral-100 px-2 py-0.5 text-[11px] font-bold dark:border-white/15 dark:bg-[#101014]">
                          Qty: {reqItem.quantity}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-neutral-500 dark:text-neutral-400">
                        Requested by{" "}
                        <strong className="text-neutral-800 dark:text-neutral-200">
                          {reqItem.requester?.name || "Member"}
                        </strong>
                        {reqItem.requester?.roll_no
                          ? ` (${reqItem.requester.roll_no})`
                          : ""}
                        {reqItem.projectTitle
                          ? ` · Project: ${reqItem.projectTitle}`
                          : ""}
                        {" · "}
                        {formatRelativeTimeLocal(reqItem.createdAt)}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`rounded-md border px-2 py-0.5 text-[10px] font-bold ${
                          URGENCY_STYLES[reqItem.urgency] || URGENCY_STYLES.Medium
                        }`}
                      >
                        {reqItem.urgency}
                      </span>
                      <span
                        className={`rounded-md border px-2 py-0.5 text-[10px] font-bold ${
                          isGiven
                            ? STATUS_STYLES.Fulfilled
                            : STATUS_STYLES[reqItem.status] || STATUS_STYLES.Open
                        }`}
                      >
                        {isGiven ? "Given" : reqItem.status}
                      </span>
                    </div>
                  </div>

                  {/* Project / Team Leader / Mentor Context Strip */}
                  {(reqItem.projectTitle ||
                    reqItem.teamLeader ||
                    mentorNames ||
                    isMentorRequester ||
                    reqItem.verifiedByName) && (
                    <div className="grid gap-1.5 rounded-xl border border-black/10 bg-neutral-50/80 px-3 py-2 text-[11px] sm:grid-cols-3 dark:border-white/10 dark:bg-[#101014]">
                      <div className="min-w-0">
                        <span className="font-bold text-neutral-500 dark:text-neutral-400">
                          Project:{" "}
                        </span>
                        <span className="font-semibold text-neutral-900 dark:text-white">
                          {reqItem.projectTitle || (isMentorRequester ? "Faculty / General" : "—")}
                        </span>
                      </div>
                      <div className="min-w-0">
                        <span className="font-bold text-neutral-500 dark:text-neutral-400">
                          Team Leader:{" "}
                        </span>
                        <span className="font-semibold text-neutral-900 dark:text-white">
                          {reqItem.teamLeader?.name || "—"}
                        </span>
                      </div>
                      <div className="min-w-0">
                        <span className="font-bold text-neutral-500 dark:text-neutral-400">
                          Mentor:{" "}
                        </span>
                        <span className="font-semibold text-neutral-900 dark:text-white">
                          {displayMentor}
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Verification Status Strip */}
                  {isPendingVerify ? (
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-300/70 bg-amber-50/70 px-3 py-2 text-[11px] font-semibold text-amber-800 dark:border-amber-800/50 dark:bg-amber-950/20 dark:text-amber-300">
                      <span className="inline-flex items-center gap-1.5">
                        <Clock size={12} />
                        Pending Mentor Verification
                      </span>
                    </div>
                  ) : isRejectedVerify ? (
                    <div className="rounded-xl border border-rose-300/70 bg-rose-50/70 px-3 py-2 text-[11px] font-semibold text-rose-700 dark:border-rose-800/50 dark:bg-rose-950/20 dark:text-rose-300">
                      Verification declined by Mentor.
                    </div>
                  ) : reqItem.verifiedByName ? (
                    <p className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#1E6B4B] dark:text-[#A3E635]">
                      <ShieldCheck size={12} />
                      <span>
                        Verified by {reqItem.verifiedByName}
                        {reqItem.verifiedAt ? ` · ${formatLocalDateTime(reqItem.verifiedAt)}` : ""}
                      </span>
                    </p>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-neutral-600 dark:text-neutral-400">
                    <span className="rounded-md border border-black/10 bg-neutral-50 px-2 py-0.5 font-semibold dark:border-white/10 dark:bg-[#101014]">
                      {reqItem.category}
                    </span>
                    {reqItem.neededBy && (
                      <span>Needed by: {formatLocalDate(reqItem.neededBy)}</span>
                    )}
                    {(isGiven || reqItem.fulfilledByName) && (
                      <span className="inline-flex items-center gap-1 font-bold text-[#1E6B4B] dark:text-[#A3E635]">
                        <CheckCircle2 size={12} />
                        {reqItem.fulfilledByName
                          ? `Given by ${reqItem.fulfilledByName}${reqItem.fulfilledByRole ? ` (${reqItem.fulfilledByRole})` : ""}${reqItem.fulfilledAt ? ` · ${formatLocalDateTime(reqItem.fulfilledAt)}` : ""}`
                          : "Given"}
                      </span>
                    )}
                  </div>

                  {reqItem.description && (
                    <p className="rounded-xl border border-black/8 bg-neutral-50 p-3 text-xs leading-relaxed text-neutral-700 dark:border-white/10 dark:bg-[#101014] dark:text-neutral-300">
                      {reqItem.description}
                    </p>
                  )}
                </div>

                {/* Actions Row */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-black/10 pt-3 dark:border-white/10">
                  {isMentor && isPendingVerify ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busyActionId === reqItem.id}
                        onClick={() =>
                          handleVerifyRequest(reqItem.id, "verify")
                        }
                        className="inline-flex cursor-pointer items-center gap-1 rounded-xl bg-[#1E6B4B] px-3 py-1.5 text-xs font-bold text-white"
                      >
                        <Check size={12} />
                        <span>Verify</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyActionId === reqItem.id}
                        onClick={() =>
                          handleVerifyRequest(reqItem.id, "reject")
                        }
                        className={`${portalSecondaryBtnClass} cursor-pointer rounded-xl px-3 py-1.5 text-xs`}
                      >
                        <X size={12} />
                        <span>Reject</span>
                      </button>
                    </div>
                  ) : canMarkGiven && isVerified ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {!isGiven ? (
                        <button
                          type="button"
                          disabled={busyActionId === reqItem.id}
                          onClick={() => handleMarkGiven(reqItem.id, true)}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-[#1E6B4B] px-3.5 py-2 text-xs font-bold text-white shadow-xs transition hover:bg-[#155038] disabled:opacity-50"
                        >
                          <CheckCircle2 size={14} />
                          <span>{busyActionId === reqItem.id ? "Saving..." : "Mark Given"}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={busyActionId === reqItem.id}
                          onClick={() => handleMarkGiven(reqItem.id, false)}
                          className={`${portalSecondaryBtnClass} cursor-pointer rounded-xl px-3 py-1.5 text-[11px]`}
                        >
                          <span>Reopen</span>
                        </button>
                      )}
                    </div>
                  ) : (
                    <span className="text-[11px] text-neutral-500 dark:text-neutral-400">
                      {isMine ? "Your request" : isGiven ? "Given" : reqItem.status}
                    </span>
                  )}

                  {(canEdit || canDelete) && (
                    <div className="flex items-center gap-1.5">
                      {canEdit && (
                        <button
                          type="button"
                          disabled={busyActionId === reqItem.id}
                          onClick={() => openEditModal(reqItem)}
                          title="Edit requirement"
                          className="inline-flex cursor-pointer items-center gap-1 rounded-xl border border-black/15 bg-white px-2.5 py-1.5 text-xs font-bold text-neutral-800 transition hover:border-black/35 hover:bg-neutral-50 disabled:opacity-50 dark:border-white/15 dark:bg-[#101014] dark:text-neutral-200 dark:hover:border-white/35 dark:hover:bg-[#18181D]"
                        >
                          <Pencil size={12} />
                          <span>Edit</span>
                        </button>
                      )}
                      {canDelete && (
                        <button
                          type="button"
                          disabled={busyActionId === reqItem.id}
                          onClick={() => handleDelete(reqItem)}
                          title="Delete requirement"
                          className="inline-flex cursor-pointer items-center gap-1 rounded-xl border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs font-bold text-red-600 transition hover:bg-red-100 disabled:opacity-50 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-400"
                        >
                          <Trash2 size={12} />
                          <span>Delete</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
          </div>
          {hasMore && (
            <div className="flex items-center justify-center pt-2">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => {
                  setLoadingMore(true);
                  loadData({ append: true, offset: requests.length });
                }}
                className={`${portalSecondaryBtnClass} cursor-pointer rounded-full px-5 py-2 text-xs`}
              >
                {loadingMore ? "Loading..." : `Load more (${requests.length} of ${totalCount})`}
              </button>
            </div>
          )}
        </>
      )}

      {/* Request / Edit Requirement Modal */}
      <Modal
        open={showRequestModal}
        onClose={() => {
          if (!submittingReq) {
            setShowRequestModal(false);
            setEditingRequest(null);
          }
        }}
        title={editingRequest ? "Edit Requirement" : "Post Project Requirement"}
        description={
          editingRequest
            ? "Update your requirement title, category, type, quantity, urgency, or specifications."
            : isMentor
              ? "Post a requirement directly to Admin & Director portals (automatically marked Verified), optionally linked to one of your mentored projects."
              : isAdmin
                ? "Request hardware, software, APIs, licenses, or resources."
                : "Request any hardware, software, API, dataset, or resource. Your Faculty Mentor will verify your request before forwarding it to Admin & Director portals."
        }
        footer={
          <>
            <button
              type="button"
              onClick={() => {
                setShowRequestModal(false);
                setEditingRequest(null);
              }}
              disabled={submittingReq}
              className={`${portalSecondaryBtnClass} rounded-xl`}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="request-requirement-form"
              disabled={
                submittingReq ||
                !reqForm.title.trim() ||
                (!editingRequest &&
                  isStudent &&
                  (!reqForm.projectId || selectedProjectMissingMentor))
              }
              className={`${portalPrimaryBtnClass} rounded-xl`}
            >
              {submittingReq
                ? editingRequest
                  ? "Saving..."
                  : "Submitting..."
                : editingRequest
                  ? "Save Changes"
                  : "Submit Requirement"}
            </button>
          </>
        }
      >
        <form
          id="request-requirement-form"
          onSubmit={handleCreateRequest}
          className="space-y-4"
        >
          <ErrorAlert message={modalError} onDismiss={() => setModalError("")} />
          <div>
            <label className="mb-1 block text-xs font-bold text-[var(--text-secondary)]">
              Requirement Title / Item *
            </label>
            <input
              type="text"
              required
              maxLength={200}
              value={reqForm.title}
              onChange={(e) =>
                setReqForm((prev) => ({ ...prev, title: e.target.value }))
              }
              placeholder="e.g., ESP32 Board / OpenAI API Key / Figma Pro Seat / GPU Instance"
              className={`${portalInputClass} rounded-xl`}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-bold text-[var(--text-secondary)]">
                Requirement Type
              </label>
              <select
                value={reqForm.requirementType}
                onChange={(e) => {
                  const nextType = e.target.value;
                  setReqForm((prev) => ({
                    ...prev,
                    requirementType: nextType,
                    category:
                      nextType === "Software"
                        ? SOFTWARE_CATEGORIES[0]
                        : nextType === "Hardware"
                          ? HARDWARE_CATEGORIES[0]
                          : "Other",
                  }));
                }}
                className={`${portalInputClass} rounded-xl`}
              >
                <option value="Hardware">Hardware</option>
                <option value="Software">Software</option>
                <option value="Other">Other / Mixed</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-[var(--text-secondary)]">
                Category
              </label>
              <select
                value={reqForm.category}
                onChange={(e) =>
                  setReqForm((prev) => ({ ...prev, category: e.target.value }))
                }
                className={`${portalInputClass} rounded-xl`}
              >
                {modalCategories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-bold text-[var(--text-secondary)]">
                Quantity
              </label>
              <input
                type="number"
                min={1}
                max={1000}
                value={reqForm.quantity}
                onChange={(e) =>
                  setReqForm((prev) => ({ ...prev, quantity: e.target.value }))
                }
                className={`${portalInputClass} rounded-xl`}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-[var(--text-secondary)]">
                Urgency
              </label>
              <select
                value={reqForm.urgency}
                onChange={(e) =>
                  setReqForm((prev) => ({ ...prev, urgency: e.target.value }))
                }
                className={`${portalInputClass} rounded-xl`}
              >
                {["Low", "Medium", "High", "Critical"].map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-bold text-[var(--text-secondary)]">
                {isStudent ? "Team Project *" : "Project (optional)"}
              </label>
              <select
                required={isStudent}
                value={reqForm.projectId}
                onChange={(e) => {
                  setModalError("");
                  setReqForm((prev) => ({ ...prev, projectId: e.target.value }));
                }}
                className={`${portalInputClass} rounded-xl`}
              >
                {!isStudent && (
                  <option value="">General / Not linked to project</option>
                )}
                {isStudent && modalProjects.length === 0 && (
                  <option value="">No led projects found</option>
                )}
                {editingRequest?.projectId &&
                  !modalProjects.some(
                    (p) => String(p.id || p._id) === String(editingRequest.projectId),
                  ) && (
                    <option value={String(editingRequest.projectId)}>
                      {editingRequest.projectTitle || `Project #${editingRequest.projectId}`}
                    </option>
                  )}
                {modalProjects.map((p) => (
                  <option key={p.id || p._id} value={p.id || p._id}>
                    {p.title || p.name}
                  </option>
                ))}
              </select>
              {selectedProjectMissingMentor && (
                <p className="mt-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] font-bold text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-300">
                  Atleast 1 mentor needed in your project
                </p>
              )}
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-[var(--text-secondary)]">
                Needed By (optional)
              </label>
              <input
                type="date"
                value={reqForm.neededBy}
                onChange={(e) =>
                  setReqForm((prev) => ({ ...prev, neededBy: e.target.value }))
                }
                className={`${portalInputClass} rounded-xl`}
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-bold text-[var(--text-secondary)]">
              Specifications / Purpose
            </label>
            <textarea
              rows={3}
              maxLength={2000}
              value={reqForm.description}
              onChange={(e) =>
                setReqForm((prev) => ({ ...prev, description: e.target.value }))
              }
              placeholder="Explain specs, version, licenses, or how it will be used..."
              className={`${portalInputClass} rounded-xl`}
            />
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(confirmDeleteItem)}
        onClose={() => !busyActionId && setConfirmDeleteItem(null)}
        onConfirm={executeDelete}
        busy={Boolean(busyActionId)}
        tone="danger"
        title="Delete Requirement"
        confirmLabel="Delete"
        message={
          confirmDeleteItem?.title
            ? `Delete "${confirmDeleteItem.title}" from Requirement Hub? This action cannot be undone.`
            : "Delete this requirement from Requirement Hub?"
        }
      />
    </div>
  );
}
