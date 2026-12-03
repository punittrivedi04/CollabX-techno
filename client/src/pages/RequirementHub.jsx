import { useCallback, useEffect, useState } from "react";
import {
  Boxes,
  Check,
  CheckCircle2,
  Clock,
  Cpu,
  HandHelping,
  Laptop,
  LoaderCircle,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";

import api from "../services/api";
import { useAuth } from "../context/AuthContext";
import { formatLocalDate, formatRelativeTimeLocal } from "../utils/formatTime";
import { getErrorMessage } from "../utils/portalHelpers";
import { getEffectiveRole } from "../utils/roles";
import {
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
  "Help Offered":
    "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-300",
  Fulfilled:
    "border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900/50 dark:bg-blue-950/40 dark:text-blue-300",
  Closed:
    "border-black/12 bg-neutral-100 text-neutral-600 dark:border-white/15 dark:bg-[#101014] dark:text-neutral-400",
};

export default function RequirementHub() {
  const { user: currentUser } = useAuth();
  const currentUserId = currentUser?.id || currentUser?._id;
  const effectiveRole = getEffectiveRole(currentUser);
  const isDirector = effectiveRole === "director";
  const isAdmin = effectiveRole === "admin";
  const isMentorOrAdmin = effectiveRole === "mentor" || isAdmin;

  const [requests, setRequests] = useState([]);
  const [projects, setProjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const [typeFilter, setTypeFilter] = useState("All");
  const [statusFilter, setStatusFilter] = useState("All");
  const [categoryFilter, setCategoryFilter] = useState("All");
  const [search, setSearch] = useState("");

  // Request Modal
  const [showRequestModal, setShowRequestModal] = useState(false);
  const [submittingReq, setSubmittingReq] = useState(false);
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

  // Offer Help Modal
  const [offerTarget, setOfferTarget] = useState(null);
  const [submittingOffer, setSubmittingOffer] = useState(false);
  const [offerForm, setOfferForm] = useState({
    offerType: "Lend",
    message: "",
    contactInfo: "",
  });

  const [busyActionId, setBusyActionId] = useState(null);

  const loadData = useCallback(async () => {
    try {
      setError("");
      const params = {};
      if (typeFilter !== "All") params.requirementType = typeFilter;
      if (statusFilter === "Mine") params.mine = "true";
      else if (statusFilter === "Pending Verification")
        params.verificationStatus = "Pending Verification";
      else if (statusFilter !== "All") params.status = statusFilter;
      if (categoryFilter !== "All") params.category = categoryFilter;
      if (search.trim()) params.search = search.trim();

      const [reqRes, projRes] = await Promise.all([
        api.get("/requirements", { params }),
        api.get("/projects").catch(() => ({ data: { projects: [] } })),
      ]);
      setRequests(
        Array.isArray(reqRes.data?.requests) ? reqRes.data.requests : [],
      );
      setProjects(
        Array.isArray(projRes.data?.projects) ? projRes.data.projects : [],
      );
    } catch (err) {
      setError(getErrorMessage(err, "Unable to load requirements."));
    } finally {
      setLoading(false);
    }
  }, [typeFilter, statusFilter, categoryFilter, search]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const params = {};
        if (typeFilter !== "All") params.requirementType = typeFilter;
        if (statusFilter === "Mine") params.mine = "true";
        else if (statusFilter === "Pending Verification")
          params.verificationStatus = "Pending Verification";
        else if (statusFilter !== "All") params.status = statusFilter;
        if (categoryFilter !== "All") params.category = categoryFilter;
        if (search.trim()) params.search = search.trim();

        const [reqRes, projRes] = await Promise.all([
          api.get("/requirements", { params }),
          api.get("/projects").catch(() => ({ data: { projects: [] } })),
        ]);
        if (!active) return;
        setRequests(
          Array.isArray(reqRes.data?.requests) ? reqRes.data.requests : [],
        );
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

    const onUpdated = () => loadData();
    window.addEventListener("collabx_hardware_updated", onUpdated);
    return () => {
      active = false;
      window.removeEventListener("collabx_hardware_updated", onUpdated);
    };
  }, [typeFilter, statusFilter, categoryFilter, search, loadData]);

  const handleCreateRequest = async (e) => {
    e.preventDefault();
    if (submittingReq || isDirector) return;
    setSubmittingReq(true);
    setError("");
    setSuccess("");
    try {
      const res = await api.post("/requirements", {
        title: reqForm.title.trim(),
        requirementType: reqForm.requirementType,
        category: reqForm.category,
        quantity: Number(reqForm.quantity) || 1,
        urgency: reqForm.urgency,
        projectId: reqForm.projectId ? Number(reqForm.projectId) : null,
        neededBy: reqForm.neededBy || null,
        description: reqForm.description.trim(),
      });
      setSuccess(
        res.data?.message ||
          (isMentorOrAdmin
            ? "Requirement posted to Requirement Hub."
            : "Requirement submitted for Mentor verification."),
      );
      setShowRequestModal(false);
      setReqForm({
        title: "",
        requirementType: "Hardware",
        category: "Microcontroller / Boards",
        quantity: 1,
        urgency: "Medium",
        projectId: "",
        neededBy: "",
        description: "",
      });
      await loadData();
    } catch (err) {
      setError(getErrorMessage(err, "Failed to submit requirement."));
    } finally {
      setSubmittingReq(false);
    }
  };

  const handleVerifyRequest = async (requestId, decision) => {
    if (!isMentorOrAdmin || busyActionId) return;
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

  const handleOfferHelp = async (e) => {
    e.preventDefault();
    if (submittingOffer || !offerTarget || isDirector) return;
    setSubmittingOffer(true);
    setError("");
    setSuccess("");
    try {
      const res = await api.post(`/requirements/${offerTarget.id}/offer`, {
        offerType: offerForm.offerType,
        message: offerForm.message.trim(),
        contactInfo: offerForm.contactInfo.trim(),
      });
      setSuccess(res.data?.message || "Help offer sent to requester!");
      setOfferTarget(null);
      setOfferForm({ offerType: "Lend", message: "", contactInfo: "" });
      await loadData();
    } catch (err) {
      setError(getErrorMessage(err, "Unable to submit help offer."));
    } finally {
      setSubmittingOffer(false);
    }
  };

  const handleRespondOffer = async (requestId, offerId, decision) => {
    if (busyActionId || isDirector) return;
    setBusyActionId(offerId);
    setError("");
    setSuccess("");
    try {
      const res = await api.patch(
        `/requirements/${requestId}/offers/${offerId}`,
        { decision },
      );
      setSuccess(res.data?.message || "Offer updated.");
      await loadData();
    } catch (err) {
      setError(getErrorMessage(err, "Unable to respond to offer."));
    } finally {
      setBusyActionId(null);
    }
  };

  const handleUpdateStatus = async (requestId, nextStatus) => {
    if (busyActionId || isDirector) return;
    setBusyActionId(requestId);
    setError("");
    setSuccess("");
    try {
      const res = await api.patch(`/requirements/${requestId}/status`, {
        status: nextStatus,
      });
      setSuccess(res.data?.message || `Marked as ${nextStatus}.`);
      await loadData();
    } catch (err) {
      setError(getErrorMessage(err, "Unable to update status."));
    } finally {
      setBusyActionId(null);
    }
  };

  const handleDelete = async (requestId) => {
    if (busyActionId || isDirector) return;
    if (!window.confirm("Remove this requirement from Requirement Hub?")) return;
    setBusyActionId(requestId);
    setError("");
    setSuccess("");
    try {
      const res = await api.delete(`/requirements/${requestId}`);
      setSuccess(res.data?.message || "Requirement removed.");
      await loadData();
    } catch (err) {
      setError(getErrorMessage(err, "Unable to delete requirement."));
    } finally {
      setBusyActionId(null);
    }
  };

  const pendingVerificationRequests = requests.filter(
    (r) => r.verificationStatus === "Pending Verification",
  );

  const modalCategories =
    reqForm.requirementType === "Software"
      ? [...SOFTWARE_CATEGORIES, "Other"]
      : reqForm.requirementType === "Hardware"
        ? [...HARDWARE_CATEGORIES, "Other"]
        : [...HARDWARE_CATEGORIES, ...SOFTWARE_CATEGORIES, "Other"];

  const statusTabs = isMentorOrAdmin
    ? [
        "All",
        "Pending Verification",
        "Open",
        "Help Offered",
        "Fulfilled",
        "Mine",
      ]
    : ["All", "Open", "Help Offered", "Fulfilled", "Mine"];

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
              Ask for hardware boards, sensors, software licenses, APIs, datasets, or lab tools. Student requests require verification by any Faculty Mentor before appearing publicly to everyone.
            </p>
          </div>
        </div>

        {!isDirector && (
          <button
            type="button"
            onClick={() => setShowRequestModal(true)}
            className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-full bg-[#141A17] px-5 py-2.5 text-sm font-bold text-[#BEF264] shadow-xs transition hover:bg-[#1E6B4B] hover:text-white dark:border dark:border-[#2E4237] dark:bg-[#1B2822] dark:text-[#A3E635] dark:hover:border-[#A3E635] dark:hover:bg-[#A3E635] dark:hover:text-[#090D0B]"
          >
            <Plus size={16} />
            <span>Post Requirement</span>
          </button>
        )}
      </div>

      <ErrorAlert message={error} onDismiss={() => setError("")} />
      <SuccessAlert message={success} onDismiss={() => setSuccess("")} />

      {/* Mentor Verification Queue Banner */}
      {isMentorOrAdmin && pendingVerificationRequests.length > 0 && (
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
              Student requests stay hidden from other teams until any Faculty Mentor verifies them.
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
      ) : requests.length === 0 ? (
        <div className="rounded-2xl border border-black/12 bg-white p-8 dark:border-white/12 dark:bg-[#08080A]">
          <EmptyState
            icon={Boxes}
            title="No requirements match"
            description="Post a hardware or software requirement whenever your team needs tools, boards, licenses, APIs, or lab gear."
          />
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {requests.map((reqItem) => {
            const isMine =
              String(reqItem.requesterId) === String(currentUserId);
            const canManage = isMine || isAdmin;
            const isVerified = reqItem.verificationStatus === "Verified";
            const isPendingVerify =
              reqItem.verificationStatus === "Pending Verification";
            const isRejectedVerify = reqItem.verificationStatus === "Rejected";
            const canOffer =
              !isDirector &&
              !isMine &&
              isVerified &&
              reqItem.status !== "Fulfilled" &&
              reqItem.status !== "Closed";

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
                          STATUS_STYLES[reqItem.status] || STATUS_STYLES.Open
                        }`}
                      >
                        {reqItem.status}
                      </span>
                    </div>
                  </div>

                  {/* Verification Status Strip */}
                  {isPendingVerify ? (
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-300/70 bg-amber-50/70 px-3 py-2 text-[11px] font-semibold text-amber-800 dark:border-amber-800/50 dark:bg-amber-950/20 dark:text-amber-300">
                      <span className="inline-flex items-center gap-1.5">
                        <Clock size={12} />
                        Pending Mentor Verification — hidden from other teams until a mentor verifies.
                      </span>
                    </div>
                  ) : isRejectedVerify ? (
                    <div className="rounded-xl border border-rose-300/70 bg-rose-50/70 px-3 py-2 text-[11px] font-semibold text-rose-700 dark:border-rose-800/50 dark:bg-rose-950/20 dark:text-rose-300">
                      Verification declined by Mentor.
                    </div>
                  ) : reqItem.verifiedByName ? (
                    <p className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#1E6B4B] dark:text-[#A3E635]">
                      <ShieldCheck size={12} />
                      <span>Verified by {reqItem.verifiedByName}</span>
                    </p>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-neutral-600 dark:text-neutral-400">
                    <span className="rounded-md border border-black/10 bg-neutral-50 px-2 py-0.5 font-semibold dark:border-white/10 dark:bg-[#101014]">
                      {reqItem.category}
                    </span>
                    {reqItem.neededBy && (
                      <span>Needed by: {formatLocalDate(reqItem.neededBy)}</span>
                    )}
                    {reqItem.fulfilledByName && (
                      <span className="inline-flex items-center gap-1 font-bold text-[#1E6B4B] dark:text-[#A3E635]">
                        <CheckCircle2 size={12} />
                        Helped by {reqItem.fulfilledByName}
                      </span>
                    )}
                  </div>

                  {reqItem.description && (
                    <p className="rounded-xl border border-black/8 bg-neutral-50 p-3 text-xs leading-relaxed text-neutral-700 dark:border-white/10 dark:bg-[#101014] dark:text-neutral-300">
                      {reqItem.description}
                    </p>
                  )}

                  {/* Community Help Offers */}
                  {Array.isArray(reqItem.offers) &&
                    reqItem.offers.length > 0 && (
                      <div className="space-y-2 border-t border-black/10 pt-3 dark:border-white/10">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                          Help Offers ({reqItem.offers.length})
                        </p>
                        {reqItem.offers.map((offer) => (
                          <div
                            key={offer.id}
                            className="rounded-xl border border-black/8 bg-neutral-50 p-2.5 text-xs dark:border-white/10 dark:bg-[#101014]"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-bold text-neutral-950 dark:text-white">
                                {offer.helper?.name || "Member"} ·{" "}
                                <span className="text-[#1E6B4B] dark:text-[#A3E635]">
                                  {offer.offerType}
                                </span>
                              </span>
                              <span className="rounded-md border border-black/10 bg-white px-2 py-0.5 text-[10px] font-bold dark:border-white/15 dark:bg-[#08080A]">
                                {offer.status}
                              </span>
                            </div>
                            <p className="mt-1 text-[11px] text-neutral-700 dark:text-neutral-300">
                              {offer.message}
                            </p>
                            {offer.contactInfo && (
                              <p className="mt-0.5 text-[11px] font-semibold text-neutral-500 dark:text-neutral-400">
                                Contact: {offer.contactInfo}
                              </p>
                            )}
                            {canManage &&
                              !isDirector &&
                              offer.status === "Pending" && (
                                <div className="mt-2 flex flex-wrap gap-1.5">
                                  <button
                                    type="button"
                                    disabled={busyActionId === offer.id}
                                    onClick={() =>
                                      handleRespondOffer(
                                        reqItem.id,
                                        offer.id,
                                        "accept",
                                      )
                                    }
                                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-[#1E6B4B] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#155038] disabled:opacity-50"
                                  >
                                    <Check size={11} />
                                    <span>Accept Help</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busyActionId === offer.id}
                                    onClick={() =>
                                      handleRespondOffer(
                                        reqItem.id,
                                        offer.id,
                                        "decline",
                                      )
                                    }
                                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-black/15 bg-white px-2.5 py-1 text-[11px] font-bold text-neutral-700 hover:bg-neutral-100 disabled:opacity-50 dark:border-white/15 dark:bg-[#08080A] dark:text-neutral-300"
                                  >
                                    <X size={11} />
                                    <span>Decline</span>
                                  </button>
                                </div>
                              )}
                          </div>
                        ))}
                      </div>
                    )}
                </div>

                {/* Actions Row */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-black/10 pt-3 dark:border-white/10">
                  {canOffer ? (
                    <button
                      type="button"
                      onClick={() => {
                        setOfferTarget(reqItem);
                        setOfferForm({
                          offerType: "Lend",
                          message: "",
                          contactInfo: currentUser?.email || "",
                        });
                      }}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-[#141A17] px-3.5 py-2 text-xs font-bold text-[#BEF264] transition hover:bg-[#1E6B4B] hover:text-white dark:bg-[#A3E635] dark:text-[#090D0B] dark:hover:bg-[#84CC16]"
                    >
                      <HandHelping size={14} />
                      <span>I Can Help</span>
                    </button>
                  ) : isMentorOrAdmin && isPendingVerify ? (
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
                  ) : (
                    <span className="text-[11px] text-neutral-500 dark:text-neutral-400">
                      {isMine ? "Your request" : reqItem.status}
                    </span>
                  )}

                  {canManage && !isDirector && (
                    <div className="flex items-center gap-1.5">
                      {isVerified && reqItem.status !== "Fulfilled" && (
                        <button
                          type="button"
                          disabled={busyActionId === reqItem.id}
                          onClick={() =>
                            handleUpdateStatus(reqItem.id, "Fulfilled")
                          }
                          className={`${portalSecondaryBtnClass} cursor-pointer rounded-xl px-3 py-1.5 text-[11px]`}
                        >
                          <CheckCircle2 size={12} />
                          <span>Mark Fulfilled</span>
                        </button>
                      )}
                      {isVerified && reqItem.status === "Fulfilled" && (
                        <button
                          type="button"
                          disabled={busyActionId === reqItem.id}
                          onClick={() => handleUpdateStatus(reqItem.id, "Open")}
                          className={`${portalSecondaryBtnClass} cursor-pointer rounded-xl px-3 py-1.5 text-[11px]`}
                        >
                          <span>Reopen</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busyActionId === reqItem.id}
                        onClick={() => handleDelete(reqItem.id)}
                        title="Delete requirement"
                        className="cursor-pointer rounded-xl border border-red-200 bg-red-50 p-1.5 text-red-600 hover:bg-red-100 disabled:opacity-50 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-400"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Request Requirement Modal */}
      <Modal
        open={showRequestModal}
        onClose={() => !submittingReq && setShowRequestModal(false)}
        title="Post Project Requirement"
        description={
          isMentorOrAdmin
            ? "Request hardware, software, APIs, licenses, or resources."
            : "Request any hardware, software, API, dataset, or resource. A Faculty Mentor will verify your request before it is shared publicly."
        }
        footer={
          <>
            <button
              type="button"
              onClick={() => setShowRequestModal(false)}
              disabled={submittingReq}
              className={`${portalSecondaryBtnClass} rounded-xl`}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="request-requirement-form"
              disabled={submittingReq || !reqForm.title.trim()}
              className={`${portalPrimaryBtnClass} rounded-xl`}
            >
              {submittingReq ? "Submitting..." : "Submit Requirement"}
            </button>
          </>
        }
      >
        <form
          id="request-requirement-form"
          onSubmit={handleCreateRequest}
          className="space-y-4"
        >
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
                Project (optional)
              </label>
              <select
                value={reqForm.projectId}
                onChange={(e) =>
                  setReqForm((prev) => ({ ...prev, projectId: e.target.value }))
                }
                className={`${portalInputClass} rounded-xl`}
              >
                <option value="">General / Not linked to project</option>
                {projects.map((p) => (
                  <option key={p.id || p._id} value={p.id || p._id}>
                    {p.title || p.name}
                  </option>
                ))}
              </select>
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

      {/* Offer Help Modal */}
      <Modal
        open={Boolean(offerTarget)}
        onClose={() => !submittingOffer && setOfferTarget(null)}
        title={`Offer Help: ${offerTarget?.title || ""}`}
        description={`Send an offer to ${offerTarget?.requester?.name || "the requester"} letting them know how you can help.`}
        footer={
          <>
            <button
              type="button"
              onClick={() => setOfferTarget(null)}
              disabled={submittingOffer}
              className={`${portalSecondaryBtnClass} rounded-xl`}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="offer-requirement-help-form"
              disabled={submittingOffer || !offerForm.message.trim()}
              className={`${portalPrimaryBtnClass} rounded-xl`}
            >
              {submittingOffer ? "Sending..." : "Send Help Offer"}
            </button>
          </>
        }
      >
        <form
          id="offer-requirement-help-form"
          onSubmit={handleOfferHelp}
          className="space-y-4"
        >
          <div>
            <label className="mb-1 block text-xs font-bold text-[var(--text-secondary)]">
              How Can You Help?
            </label>
            <select
              value={offerForm.offerType}
              onChange={(e) =>
                setOfferForm((prev) => ({ ...prev, offerType: e.target.value }))
              }
              className={`${portalInputClass} rounded-xl`}
            >
              <option value="Lend">Lend / Grant Access</option>
              <option value="Share">Share License / Lab Gear</option>
              <option value="Donate">Provide / Spare Available</option>
              <option value="Guidance">Alternative / Setup Guidance</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-bold text-[var(--text-secondary)]">
              Message to Requester *
            </label>
            <textarea
              rows={3}
              required
              maxLength={1500}
              value={offerForm.message}
              onChange={(e) =>
                setOfferForm((prev) => ({ ...prev, message: e.target.value }))
              }
              placeholder="Explain how you can assist or share this hardware/software resource..."
              className={`${portalInputClass} rounded-xl`}
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-bold text-[var(--text-secondary)]">
              Contact Info (Phone / Email / Room)
            </label>
            <input
              type="text"
              maxLength={200}
              value={offerForm.contactInfo}
              onChange={(e) =>
                setOfferForm((prev) => ({
                  ...prev,
                  contactInfo: e.target.value,
                }))
              }
              placeholder="Phone or Lab room number"
              className={`${portalInputClass} rounded-xl`}
            />
          </div>
        </form>
      </Modal>
    </div>
  );
}
