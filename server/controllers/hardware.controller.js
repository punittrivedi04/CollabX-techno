import pool, { ensureCollaborationTables } from "../config/db.js";
import { parsePositiveInt, escapeLikePattern } from "../utils/formatters.js";
import { invalidateAllCaches } from "../utils/microCache.js";
import logActivity from "../utils/activityLogger.js";
import { getProjectMentorIds, getProjectMentorsMap, isUserProjectMentor } from "../utils/projectMentors.js";
import { toUtcIsoTimestamp } from "../utils/formatTime.js";
import { createNotification, notifyUsers } from "../utils/notifications.js";

const VALID_URGENCY = new Set(["Low", "Medium", "High", "Critical"]);
const VALID_STATUS = new Set(["Open", "Fulfilled", "Given", "Closed"]);
const VALID_REQ_TYPES = new Set(["Hardware", "Software", "Other"]);
const VALID_VERIFY_STATUS = new Set(["Pending Verification", "Verified", "Rejected"]);

const normalizeRole = (role) => {
    const r = String(role || "student").toLowerCase().trim();
    if (r === "faculty") return "mentor";
    if (r === "coordinator") return "admin";
    return r || "student";
};

/**
 * Notify all active Admin & Director accounts when a requirement becomes Verified
 * (either created directly by a Mentor/Admin or verified by a Faculty Mentor).
 */
const notifyVerifiedRequirementOversight = async ({
    requirementId,
    title,
    quantity,
    requirementType,
    projectId = null,
    actorId,
    actorName,
    actorRoleLabel = "Mentor",
    io = null,
}) => {
    const { rows: adminDirRows } = await pool.query(
        `SELECT id FROM users
         WHERE LOWER(COALESCE(role, '')) IN ('admin', 'coordinator', 'director')
           AND is_active = TRUE
           AND COALESCE(is_verified, TRUE) = TRUE
         LIMIT 100;`
    );
    return notifyUsers({
        userIds: adminDirRows.map((r) => r.id),
        title: "Verified Requirement Ready",
        message: `${actorRoleLabel} ${actorName} verified "${title}" (${quantity || 1}x ${requirementType || "Hardware"}) in Requirement Hub.`,
        type: "requirement_verified",
        link: "/requirements",
        projectId: projectId || null,
        metadata: { requirementId, projectId: projectId || null },
        excludeUserId: actorId,
        io,
    });
};

const formatRequestRow = (row, projectMentors = []) => ({
    id: row.id,
    _id: row.id,
    projectId: row.project_id || null,
    projectTitle: row.project_title || "",
    teamLeader: row.project_owner_id
        ? {
              id: row.project_owner_id,
              _id: row.project_owner_id,
              name: row.project_owner_name || "Team Leader",
              email: row.project_owner_email || "",
              roll_no: row.project_owner_roll_no || "",
          }
        : null,
    projectMentors: Array.isArray(projectMentors) ? projectMentors : [],
    requesterId: row.requester_id,
    requester: row.requester_id
        ? {
              id: row.requester_id,
              _id: row.requester_id,
              name: row.requester_name || "Member",
              email: row.requester_email || "",
              role: row.requester_role || "student",
              roll_no: row.requester_roll_no || "",
              mentorId: row.requester_mentor_id || null,
          }
        : null,
    title: row.title,
    requirementType: row.requirement_type || "Hardware",
    category: row.category || "Other",
    quantity: Number(row.quantity) || 1,
    urgency: row.urgency || "Medium",
    neededBy: row.needed_by || null,
    description: row.description || "",
    status: row.status || "Open",
    isGiven: String(row.status || "") === "Fulfilled" || String(row.status || "") === "Given",
    verificationStatus: row.verification_status || "Verified",
    verifiedById: row.verified_by || null,
    verifiedByName: row.verified_by_name || "",
    verifiedAt: toUtcIsoTimestamp(row.verified_at) || row.verified_at || null,
    fulfilledById: row.fulfilled_by || null,
    fulfilledByName: row.fulfilled_by_name || "",
    fulfilledByRole: row.fulfilled_by_role ? normalizeRole(row.fulfilled_by_role) : "",
    fulfilledAt: toUtcIsoTimestamp(row.fulfilled_at) || row.fulfilled_at || null,
    createdAt: toUtcIsoTimestamp(row.created_at) || row.created_at,
    updatedAt: toUtcIsoTimestamp(row.updated_at) || row.updated_at,
});

const parseNeededByDate = (neededByRaw) => {
    const raw = String(neededByRaw ?? "").trim();
    if (!raw) return { value: null };
    const datePart = raw.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) {
        return { error: "Invalid needed-by date format (expected YYYY-MM-DD)." };
    }
    const parsed = new Date(`${datePart}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== datePart) {
        return { error: "Invalid needed-by calendar date." };
    }
    return { value: datePart };
};

const fetchEnrichedRequestById = async (requestId) => {
    const { rows } = await pool.query(
        `SELECT hr.*,
                p.title AS project_title,
                p.owner_id AS project_owner_id,
                o.name AS project_owner_name,
                o.email AS project_owner_email,
                o.roll_no AS project_owner_roll_no,
                u.name AS requester_name, u.email AS requester_email, u.role AS requester_role, u.roll_no AS requester_roll_no, u.mentor_id AS requester_mentor_id,
                vu.name AS verified_by_name,
                fu.name AS fulfilled_by_name,
                fu.role AS fulfilled_by_role
         FROM hardware_requests hr
         LEFT JOIN projects p ON p.id = hr.project_id
         LEFT JOIN users o ON o.id = p.owner_id
         LEFT JOIN users u ON u.id = hr.requester_id
         LEFT JOIN users vu ON vu.id = hr.verified_by
         LEFT JOIN users fu ON fu.id = hr.fulfilled_by
         WHERE hr.id = $1;`,
        [requestId]
    );
    if (rows.length === 0) return null;
    const row = rows[0];
    const mentorsMap = row.project_id ? await getProjectMentorsMap([row.project_id]) : new Map();
    return formatRequestRow(
        row,
        row.project_id ? mentorsMap.get(Number(row.project_id)) || [] : []
    );
};

export const getHardwareRequests = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const userId = req.user.id;
        const userRole = normalizeRole(req.user.role);
        const { status, category, requirementType, verificationStatus, mine, search } = req.query;
        const parsedLimit = parsePositiveInt(req.query?.limit);
        const limit = parsedLimit ? Math.min(300, parsedLimit) : 50;
        const parsedOffset = Number.parseInt(String(req.query?.offset ?? "0"), 10);
        const offset = Number.isSafeInteger(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;

        const conditions = [];
        const params = [];

        // Strict team & mentor visibility isolation:
        // - Admin & Director can view all requirements across projects, teams, and mentors.
        // - Mentors ONLY see requirements for projects assigned to them via project_mentors
        //   (or items they requested when there is no conflicting external project mentor team).
        // - Students ONLY see requirements for projects where they are owner (Team Leader) or squad member,
        //   plus unlinked items they personally created.
        if (userRole === "mentor") {
            params.push(userId);
            const mentorParam = `$${params.length}`;
            conditions.push(`(
                (
                    hr.project_id IS NOT NULL
                    AND (
                        EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = hr.project_id AND pmn.user_id = ${mentorParam})
                        OR (
                            hr.requester_id = ${mentorParam}
                            AND NOT EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = hr.project_id)
                        )
                    )
                )
                OR (hr.project_id IS NULL AND hr.requester_id = ${mentorParam})
            )`);
        } else if (userRole === "student") {
            params.push(userId);
            const studentParam = `$${params.length}`;
            conditions.push(`(
                (
                    hr.project_id IS NOT NULL
                    AND (
                        p.owner_id = ${studentParam}
                        OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = hr.project_id AND pm.user_id = ${studentParam})
                    )
                )
                OR (hr.project_id IS NULL AND hr.requester_id = ${studentParam})
            )`);
        } else if (userRole !== "admin" && userRole !== "director") {
            return res.status(403).json({
                success: false,
                message: "Forbidden. You do not have access to Requirement Hub.",
            });
        }

        if (status && VALID_STATUS.has(String(status).trim())) {
            const rawStatus = String(status).trim();
            if (rawStatus === "Given" || rawStatus === "Fulfilled") {
                conditions.push(`hr.status IN ('Fulfilled', 'Given')`);
            } else {
                params.push(rawStatus);
                conditions.push(`hr.status = $${params.length}`);
            }
        }
        if (requirementType && VALID_REQ_TYPES.has(String(requirementType).trim())) {
            params.push(String(requirementType).trim());
            conditions.push(`LOWER(COALESCE(hr.requirement_type, 'Hardware')) = LOWER($${params.length})`);
        }
        if (verificationStatus && VALID_VERIFY_STATUS.has(String(verificationStatus).trim())) {
            params.push(String(verificationStatus).trim());
            conditions.push(`COALESCE(hr.verification_status, 'Verified') = $${params.length}`);
        }
        if (category && String(category).trim() !== "All") {
            params.push(String(category).trim());
            conditions.push(`LOWER(COALESCE(hr.category, 'other')) = LOWER($${params.length})`);
        }
        if (String(mine || "").toLowerCase() === "true") {
            params.push(userId);
            conditions.push(`hr.requester_id = $${params.length}`);
        }
        if (search && String(search).trim()) {
            const safeSearch = escapeLikePattern(String(search).trim().slice(0, 100));
            const term = `%${safeSearch}%`;
            params.push(term);
            const idx = `$${params.length}`;
            conditions.push(`(
                hr.title ILIKE ${idx} ESCAPE '\\'
                OR COALESCE(hr.description, '') ILIKE ${idx} ESCAPE '\\'
                OR COALESCE(hr.category, '') ILIKE ${idx} ESCAPE '\\'
                OR COALESCE(hr.requirement_type, '') ILIKE ${idx} ESCAPE '\\'
                OR COALESCE(p.title, '') ILIKE ${idx} ESCAPE '\\'
                OR COALESCE(o.name, '') ILIKE ${idx} ESCAPE '\\'
                OR COALESCE(u.name, '') ILIKE ${idx} ESCAPE '\\'
                OR EXISTS (
                    SELECT 1 FROM project_mentors pmn
                    JOIN users mu ON mu.id = pmn.user_id
                    WHERE pmn.project_id = hr.project_id AND mu.name ILIKE ${idx} ESCAPE '\\'
                )
            )`);
        }

        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
        params.push(limit, offset);
        const limitIdx = `$${params.length - 1}`;
        const offsetIdx = `$${params.length}`;

        const { rows } = await pool.query(
            `SELECT hr.id, hr.project_id, hr.requester_id, hr.title, hr.requirement_type, hr.category,
                    hr.quantity, hr.urgency, hr.needed_by, hr.description, hr.status,
                    hr.verification_status, hr.verified_by, hr.verified_at,
                    hr.fulfilled_by, hr.fulfilled_at, hr.created_at, hr.updated_at,
                    p.title AS project_title,
                    p.owner_id AS project_owner_id,
                    o.name AS project_owner_name,
                    o.email AS project_owner_email,
                    o.roll_no AS project_owner_roll_no,
                    u.name AS requester_name, u.email AS requester_email, u.role AS requester_role, u.roll_no AS requester_roll_no, u.mentor_id AS requester_mentor_id,
                    vu.name AS verified_by_name,
                    fu.name AS fulfilled_by_name,
                    fu.role AS fulfilled_by_role,
                    COUNT(*) OVER()::int AS total_count
             FROM hardware_requests hr
             LEFT JOIN projects p ON p.id = hr.project_id
             LEFT JOIN users o ON o.id = p.owner_id
             LEFT JOIN users u ON u.id = hr.requester_id
             LEFT JOIN users vu ON vu.id = hr.verified_by
             LEFT JOIN users fu ON fu.id = hr.fulfilled_by
             ${whereClause}
             ORDER BY
                 CASE COALESCE(hr.verification_status, 'Verified')
                     WHEN 'Pending Verification' THEN 1
                     WHEN 'Verified' THEN 2
                     ELSE 3
                 END,
                 CASE hr.status
                     WHEN 'Open' THEN 1
                     WHEN 'Fulfilled' THEN 2
                     WHEN 'Given' THEN 2
                     ELSE 3
                 END,
                 hr.created_at DESC, hr.id DESC
             LIMIT ${limitIdx} OFFSET ${offsetIdx};`,
            params
        );

        const totalCount = rows.length > 0 ? Number(rows[0].total_count || rows.length) : 0;
        const projectIds = [...new Set(rows.map((r) => r.project_id).filter(Boolean))];
        const mentorsMap = projectIds.length > 0 ? await getProjectMentorsMap(projectIds) : new Map();

        const requests = rows.map((r) =>
            formatRequestRow(
                r,
                r.project_id ? mentorsMap.get(Number(r.project_id)) || [] : []
            )
        );
        return res.status(200).json({
            success: true,
            count: requests.length,
            totalCount,
            limit,
            offset,
            hasMore: offset + requests.length < totalCount,
            requests,
            data: requests,
        });
    } catch (error) {
        next(error);
    }
};

export const getHardwareRequestById = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const requestId = parsePositiveInt(req.params.id);
        const userId = req.user.id;
        const userRole = normalizeRole(req.user.role);

        if (!requestId) {
            return res.status(400).json({ success: false, message: "Valid requirement ID is required." });
        }

        const existingRes = await pool.query(
            `SELECT hr.*, p.owner_id AS project_owner_id
             FROM hardware_requests hr
             LEFT JOIN projects p ON p.id = hr.project_id
             WHERE hr.id = $1;`,
            [requestId]
        );
        if (existingRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Requirement not found." });
        }
        const hwReq = existingRes.rows[0];

        if (!(await canViewHardwareRequest({ hwReq, userId, userRole }))) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. You can only view requirements belonging to your own team or mentored projects.",
            });
        }

        const request = await fetchEnrichedRequestById(requestId);
        return res.status(200).json({
            success: true,
            request,
            data: request,
        });
    } catch (error) {
        next(error);
    }
};

export const createHardwareRequest = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const userId = req.user.id;
        const userRole = normalizeRole(req.user.role);
        if (!["student", "mentor", "admin"].includes(userRole)) {
            return res.status(403).json({
                success: false,
                message: "Only students, mentors, or administrators can post requirements.",
            });
        }
        const isAutoVerified = userRole === "mentor" || userRole === "admin";
        const title = String(req.body?.title || "").trim();
        const rawReqType = String(req.body?.requirementType || req.body?.requirement_type || "Hardware").trim();
        const requirementType = VALID_REQ_TYPES.has(rawReqType) ? rawReqType : "Hardware";
        const category = String(req.body?.category || "Other").trim().slice(0, 60) || "Other";
        const quantity = Math.min(1000, Math.max(1, parsePositiveInt(req.body?.quantity) || 1));
        const rawUrgency = String(req.body?.urgency || req.body?.priority || "Medium").trim();
        const urgency = VALID_URGENCY.has(rawUrgency) ? rawUrgency : "Medium";
        const neededByRaw = String(req.body?.neededBy || req.body?.needed_by || "").trim();
        const description = String(req.body?.description ?? req.body?.notes ?? "").trim().slice(0, 2000);
        const projectId = parsePositiveInt(req.body?.projectId || req.body?.project_id) || null;

        if (!title || title.length < 2 || title.length > 200) {
            return res.status(400).json({
                success: false,
                message: "Requirement title is required (2–200 characters).",
            });
        }

        const parsedDate = parseNeededByDate(neededByRaw);
        if (parsedDate.error) {
            return res.status(400).json({ success: false, message: parsedDate.error });
        }
        const neededBy = parsedDate.value;

        if (userRole === "student") {
            const leaderCheck = await pool.query(
                `SELECT id
                 FROM projects p
                 WHERE (p.status IS NULL OR LOWER(TRIM(p.status)) != 'archived')
                   AND (
                       p.owner_id = $1
                       OR EXISTS (
                           SELECT 1 FROM project_members pm
                           WHERE pm.project_id = p.id
                             AND pm.user_id = $1
                             AND LOWER(TRIM(COALESCE(pm.role, ''))) IN ('leader', 'lead', 'team leader', 'team_leader')
                       )
                   )
                 LIMIT 1;`,
                [userId]
            );
            if (leaderCheck.rows.length === 0) {
                return res.status(403).json({
                    success: false,
                    message: "Only Team Leaders, Faculty Mentors, or Administrators can post requirements.",
                });
            }
            if (!projectId) {
                return res.status(400).json({
                    success: false,
                    message: "Please select a project where you are the Team Leader.",
                });
            }
        }

        if (projectId) {
            const projRes = await pool.query(
                `SELECT id, owner_id
                 FROM projects
                 WHERE id = $1 AND (status IS NULL OR LOWER(TRIM(status)) != 'archived');`,
                [projectId]
            );
            if (projRes.rows.length === 0) {
                return res.status(404).json({ success: false, message: "Selected project was not found." });
            }
            const proj = projRes.rows[0];
            if (userRole === "student") {
                let isProjectLeader = Number(proj.owner_id) === Number(userId);
                if (!isProjectLeader) {
                    const leaderMemRes = await pool.query(
                        `SELECT 1 FROM project_members
                         WHERE project_id = $1
                           AND user_id = $2
                           AND LOWER(TRIM(COALESCE(role, ''))) IN ('leader', 'lead', 'team leader', 'team_leader')
                         LIMIT 1;`,
                        [projectId, userId]
                    );
                    isProjectLeader = leaderMemRes.rows.length > 0;
                }
                if (!isProjectLeader) {
                    return res.status(403).json({
                        success: false,
                        message: "Only the Team Leader of this project can post a requirement for it.",
                    });
                }

                const mentorIds = await getProjectMentorIds(projectId);
                if (mentorIds.length === 0) {
                    return res.status(400).json({
                        success: false,
                        message: "Atleast 1 mentor needed in your project",
                    });
                }
            } else if (userRole === "mentor") {
                const isAssignedMentor = await isUserProjectMentor(projectId, userId);
                if (!isAssignedMentor) {
                    return res.status(403).json({
                        success: false,
                        message: "You can only link a requirement to a project assigned to you as Faculty Mentor.",
                    });
                }
            }
        }

        const verificationStatus = isAutoVerified ? "Verified" : "Pending Verification";
        const verifiedBy = isAutoVerified ? userId : null;
        const verifiedAt = isAutoVerified ? new Date().toISOString() : null;

        const insertRes = await pool.query(
            `INSERT INTO hardware_requests (
                project_id, requester_id, title, requirement_type, category, quantity, urgency,
                needed_by, description, status, verification_status, verified_by, verified_at, created_at, updated_at
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'Open', $10, $11, $12, NOW(), NOW())
             RETURNING *;`,
            [
                projectId,
                userId,
                title,
                requirementType,
                category,
                quantity,
                urgency,
                neededBy,
                description || null,
                verificationStatus,
                verifiedBy,
                verifiedAt,
            ]
        );

        const createdId = insertRes.rows[0].id;

        await logActivity({
            projectId: projectId || null,
            userId,
            action: "REQUIREMENT_REQUESTED",
            description: `${req.user.name} posted a ${requirementType} requirement: ${quantity}x ${title} (${verificationStatus})`,
            entityType: "Requirement",
            entityId: createdId,
            metadata: { requirementType, verificationStatus, projectId: projectId || null },
        });

        const io = req.app?.get("io");
        if (!isAutoVerified) {
            let mentorRecipientIds = projectId ? await getProjectMentorIds(projectId) : [];
            if (mentorRecipientIds.length === 0) {
                const { rows: allMentors } = await pool.query(
                    "SELECT id FROM users WHERE LOWER(COALESCE(role, '')) IN ('mentor', 'faculty') AND is_active = TRUE LIMIT 100;"
                );
                mentorRecipientIds = allMentors.map((m) => Number(m.id)).filter(Boolean);
            }
            await notifyUsers({
                userIds: mentorRecipientIds,
                title: "Requirement Verification Needed",
                message: `${req.user.name} requested ${requirementType}: "${title}". Verify in Requirement Hub so it can be published.`,
                type: "requirement_verify",
                link: "/requirements",
                projectId: projectId || null,
                metadata: { requirementId: createdId, projectId: projectId || null },
                excludeUserId: userId,
                io,
            });
        } else {
            await notifyVerifiedRequirementOversight({
                requirementId: createdId,
                title,
                quantity,
                requirementType,
                projectId: projectId || null,
                actorId: userId,
                actorName: req.user.name,
                actorRoleLabel: userRole === "admin" ? "Administrator" : "Mentor",
                io,
            });
        }

        if (io) {
            io.emit("collabx_hardware_updated", { requestId: createdId, action: "created" });
        }
        invalidateAllCaches();

        const request = await fetchEnrichedRequestById(createdId);
        return res.status(201).json({
            success: true,
            message:
                userRole === "mentor"
                    ? "Requirement posted and automatically verified for Admin & Director portals."
                    : userRole === "admin"
                      ? "Requirement posted to Requirement Hub."
                      : "Requirement submitted! Any Faculty Mentor must verify it before it becomes visible to everyone.",
            request,
            data: request,
        });
    } catch (error) {
        next(error);
    }
};

const canViewHardwareRequest = async ({ hwReq, userId, userRole }) => {
    if (!hwReq || !userId) return false;
    if (userRole === "admin" || userRole === "director") {
        return true;
    }
    const isCreator = Number(hwReq.requester_id) === Number(userId);
    if (userRole === "mentor") {
        if (hwReq.project_id) {
            const mentorIds = await getProjectMentorIds(hwReq.project_id);
            if (mentorIds.includes(Number(userId))) {
                return true;
            }
            return mentorIds.length === 0 && isCreator;
        }
        return isCreator;
    }
    if (userRole === "student") {
        if (hwReq.project_id) {
            if (hwReq.project_owner_id && Number(hwReq.project_owner_id) === Number(userId)) {
                return true;
            }
            const accessRes = await pool.query(
                `SELECT 1
                 FROM projects p
                 WHERE p.id = $1
                   AND (
                       p.owner_id = $2
                       OR EXISTS (
                           SELECT 1 FROM project_members pm
                           WHERE pm.project_id = p.id AND pm.user_id = $2
                       )
                   )
                 LIMIT 1;`,
                [hwReq.project_id, userId]
            );
            return accessRes.rows.length > 0;
        }
        return isCreator;
    }
    return false;
};

const canManageHardwareRequest = async ({ hwReq, userId, userRole }) => {
    if (!hwReq || !userId) return false;
    if (userRole === "admin") {
        return true;
    }
    if (userRole !== "mentor") {
        return false;
    }
    const isCreator = Number(hwReq.requester_id) === Number(userId);
    const isVerifier = Boolean(hwReq.verified_by && Number(hwReq.verified_by) === Number(userId));
    const isDirectMentee = Boolean(
        hwReq.requester_mentor_id && Number(hwReq.requester_mentor_id) === Number(userId)
    );
    if (hwReq.project_id) {
        const mentorIds = await getProjectMentorIds(hwReq.project_id);
        if (mentorIds.includes(Number(userId))) {
            return true;
        }
        return mentorIds.length === 0 && (isCreator || isVerifier || isDirectMentee);
    }
    return isCreator || isVerifier || isDirectMentee;
};

export const updateHardwareRequest = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const requestId = parsePositiveInt(req.params.id);
        const userId = req.user.id;
        const userRole = normalizeRole(req.user.role);

        if (userRole !== "admin" && userRole !== "mentor") {
            return res.status(403).json({
                success: false,
                message: "Forbidden. Only an Administrator or assigned Faculty Mentor can edit requirements.",
            });
        }
        if (!requestId) {
            return res.status(400).json({ success: false, message: "Valid requirement ID is required." });
        }

        const existingRes = await pool.query(
            `SELECT hr.*, u.mentor_id AS requester_mentor_id
             FROM hardware_requests hr
             LEFT JOIN users u ON u.id = hr.requester_id
             WHERE hr.id = $1;`,
            [requestId]
        );
        if (existingRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Requirement not found." });
        }
        const hwReq = existingRes.rows[0];

        if (!(await canManageHardwareRequest({ hwReq, userId, userRole }))) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. You can only edit requirements you requested or that belong to your mentored projects.",
            });
        }

        const hasTitle = Object.prototype.hasOwnProperty.call(req.body || {}, "title");
        const title = hasTitle ? String(req.body.title || "").trim() : String(hwReq.title || "").trim();
        if (!title || title.length < 2 || title.length > 200) {
            return res.status(400).json({
                success: false,
                message: "Requirement title is required (2–200 characters).",
            });
        }

        const rawReqType = String(
            req.body?.requirementType ?? req.body?.requirement_type ?? hwReq.requirement_type ?? "Hardware"
        ).trim();
        const requirementType = VALID_REQ_TYPES.has(rawReqType)
            ? rawReqType
            : hwReq.requirement_type || "Hardware";

        const hasCategory = Object.prototype.hasOwnProperty.call(req.body || {}, "category");
        const category = (
            hasCategory ? String(req.body.category || "").trim() : String(hwReq.category || "Other").trim()
        ).slice(0, 60) || "Other";

        const rawQty = req.body?.quantity;
        const quantity =
            rawQty !== undefined && rawQty !== null && String(rawQty).trim() !== ""
                ? Math.min(1000, Math.max(1, parsePositiveInt(rawQty) || 1))
                : Number(hwReq.quantity) || 1;

        const rawUrgency = String(
            req.body?.urgency ?? req.body?.priority ?? hwReq.urgency ?? "Medium"
        ).trim();
        const urgency = VALID_URGENCY.has(rawUrgency) ? rawUrgency : hwReq.urgency || "Medium";

        const hasDesc =
            Object.prototype.hasOwnProperty.call(req.body || {}, "description") ||
            Object.prototype.hasOwnProperty.call(req.body || {}, "notes");
        const description = (
            hasDesc
                ? String(req.body?.description ?? req.body?.notes ?? "")
                : String(hwReq.description || "")
        )
            .trim()
            .slice(0, 2000);

        const hasNeededBy =
            Object.prototype.hasOwnProperty.call(req.body || {}, "neededBy") ||
            Object.prototype.hasOwnProperty.call(req.body || {}, "needed_by");
        let neededBy = hwReq.needed_by || null;
        if (hasNeededBy) {
            const parsedDate = parseNeededByDate(req.body?.neededBy ?? req.body?.needed_by);
            if (parsedDate.error) {
                return res.status(400).json({ success: false, message: parsedDate.error });
            }
            neededBy = parsedDate.value;
        }

        const hasProjectId =
            Object.prototype.hasOwnProperty.call(req.body || {}, "projectId") ||
            Object.prototype.hasOwnProperty.call(req.body || {}, "project_id");
        let nextProjectId = hwReq.project_id || null;
        if (hasProjectId) {
            const rawPid = req.body?.projectId ?? req.body?.project_id;
            nextProjectId = rawPid ? parsePositiveInt(rawPid) : null;
            if (rawPid && !nextProjectId) {
                return res.status(400).json({ success: false, message: "Invalid project ID." });
            }
            if (nextProjectId) {
                const projRes = await pool.query(
                    `SELECT id, owner_id
                     FROM projects
                     WHERE id = $1 AND (status IS NULL OR LOWER(TRIM(status)) != 'archived');`,
                    [nextProjectId]
                );
                if (projRes.rows.length === 0) {
                    return res.status(404).json({ success: false, message: "Selected project was not found." });
                }
                const proj = projRes.rows[0];
                if (userRole === "mentor" && Number(nextProjectId) !== Number(hwReq.project_id || 0)) {
                    const isAssignedMentor = await isUserProjectMentor(nextProjectId, userId);
                    if (!isAssignedMentor) {
                        return res.status(403).json({
                            success: false,
                            message: "You can only link a requirement to a project assigned to you as Faculty Mentor.",
                        });
                    }
                }
            }
        }

        await pool.query(
            `UPDATE hardware_requests
             SET project_id = $1,
                 title = $2,
                 requirement_type = $3,
                 category = $4,
                 quantity = $5,
                 urgency = $6,
                 needed_by = $7,
                 description = $8,
                 updated_at = NOW()
             WHERE id = $9;`,
            [
                nextProjectId,
                title,
                requirementType,
                category,
                quantity,
                urgency,
                neededBy,
                description || null,
                requestId,
            ]
        );

        await logActivity({
            projectId: nextProjectId || null,
            userId,
            action: "REQUIREMENT_UPDATED",
            description: `${req.user.name} updated ${requirementType} requirement "${title}" (${quantity}x)`,
            entityType: "Requirement",
            entityId: requestId,
            metadata: {
                requirementType,
                category,
                quantity,
                urgency,
                projectId: nextProjectId || null,
            },
        });

        const io = req.app?.get("io");
        if (io) {
            io.emit("collabx_hardware_updated", { requestId, action: "updated" });
        }
        invalidateAllCaches();

        const updatedRequest = await fetchEnrichedRequestById(requestId);
        return res.status(200).json({
            success: true,
            message: "Requirement updated.",
            request: updatedRequest,
            data: updatedRequest,
        });
    } catch (error) {
        next(error);
    }
};

export const verifyHardwareRequest = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const requestId = parsePositiveInt(req.params.id);
        const userId = req.user.id;
        const userRole = normalizeRole(req.user.role);
        const decision = String(req.body?.decision || "verify").trim().toLowerCase();

        if (!requestId || !["verify", "approve", "reject"].includes(decision)) {
            return res.status(400).json({
                success: false,
                message: "Valid request ID and decision ('verify' or 'reject') are required.",
            });
        }
        if (userRole !== "mentor") {
            return res.status(403).json({
                success: false,
                message: "Only a Faculty Mentor can verify or reject student requirements.",
            });
        }

        const reqRes = await pool.query("SELECT * FROM hardware_requests WHERE id = $1;", [requestId]);
        if (reqRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Requirement request not found." });
        }
        const hwReq = reqRes.rows[0];
        const isAssignedMentor = hwReq.project_id
            ? await isUserProjectMentor(hwReq.project_id, userId)
            : false;
        if (!isAssignedMentor) {
            return res.status(403).json({
                success: false,
                message: "Only an assigned Faculty Mentor for this project can verify its requirement requests.",
            });
        }
        if (hwReq.status === "Fulfilled" || hwReq.status === "Given") {
            return res.status(400).json({
                success: false,
                message: "Cannot change verification status after a requirement has already been marked Given.",
            });
        }
        const nextVerification = decision === "reject" ? "Rejected" : "Verified";

        const updRes = await pool.query(
            `UPDATE hardware_requests
             SET verification_status = $1, verified_by = $2, verified_at = NOW(), updated_at = NOW()
             WHERE id = $3 AND COALESCE(status, 'Open') NOT IN ('Fulfilled', 'Given')
             RETURNING id;`,
            [nextVerification, userId, requestId]
        );
        if (updRes.rowCount === 0) {
            return res.status(409).json({
                success: false,
                message: "Requirement state changed concurrently; please refresh and try again.",
            });
        }

        const io = req.app?.get("io");
        await createNotification({
            userId: hwReq.requester_id,
            title: nextVerification === "Verified" ? "Requirement Verified & Published" : "Requirement Not Approved",
            message:
                nextVerification === "Verified"
                    ? `${req.user.name} verified your requirement "${hwReq.title}". It is now visible across Admin & Director portals!`
                    : `${req.user.name} declined verification for your requirement "${hwReq.title}".`,
            type: "requirement_verified",
            link: "/requirements",
            projectId: hwReq.project_id || null,
            metadata: { requirementId: requestId, decision: nextVerification },
            io,
        });

        if (nextVerification === "Verified") {
            await notifyVerifiedRequirementOversight({
                requirementId: requestId,
                title: hwReq.title,
                quantity: hwReq.quantity,
                requirementType: hwReq.requirement_type,
                projectId: hwReq.project_id || null,
                actorId: userId,
                actorName: req.user.name,
                actorRoleLabel: "Mentor",
                io,
            });
        }

        await logActivity({
            projectId: hwReq.project_id || null,
            userId,
            action: nextVerification === "Verified" ? "REQUIREMENT_VERIFIED" : "REQUIREMENT_REJECTED",
            description: `${req.user.name} ${nextVerification === "Verified" ? "verified" : "rejected"} requirement "${hwReq.title}"`,
            entityType: "Requirement",
            entityId: requestId,
        });

        if (io) {
            io.emit("collabx_hardware_updated", { requestId, action: "verified" });
        }
        invalidateAllCaches();

        return res.status(200).json({
            success: true,
            verificationStatus: nextVerification,
            message:
                nextVerification === "Verified"
                    ? "Requirement verified and published to Requirement Hub."
                    : "Requirement rejected.",
        });
    } catch (error) {
        next(error);
    }
};

export const updateHardwareRequestStatus = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const requestId = parsePositiveInt(req.params.id);
        const userId = req.user.id;
        const role = String(req.user.role || "").toLowerCase();
        const isAdmin = role === "admin" || role === "coordinator";
        const nextStatus = String(req.body?.status || "").trim();

        if (!isAdmin) {
            return res.status(403).json({
                success: false,
                message: "Only Administrators can update requirement status directly. Admin and Director use Mark Given.",
            });
        }
        if (!requestId || !VALID_STATUS.has(nextStatus)) {
            return res.status(400).json({ success: false, message: "Valid requestId and status are required." });
        }

        const reqRes = await pool.query("SELECT * FROM hardware_requests WHERE id = $1;", [requestId]);
        if (reqRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Hardware request not found." });
        }

        const hwReq = reqRes.rows[0];
        const normalizedStatus = nextStatus === "Given" ? "Fulfilled" : nextStatus;
        if (normalizedStatus === "Fulfilled") {
            await pool.query(
                "UPDATE hardware_requests SET status = 'Fulfilled', fulfilled_by = COALESCE(fulfilled_by, $1), fulfilled_at = COALESCE(fulfilled_at, NOW()), updated_at = NOW() WHERE id = $2;",
                [userId, requestId]
            );
        } else {
            await pool.query(
                "UPDATE hardware_requests SET status = $1, fulfilled_by = CASE WHEN $1 = 'Open' THEN NULL ELSE fulfilled_by END, fulfilled_at = CASE WHEN $1 = 'Open' THEN NULL ELSE fulfilled_at END, updated_at = NOW() WHERE id = $2;",
                [normalizedStatus, requestId]
            );
        }

        await logActivity({
            projectId: hwReq.project_id || null,
            userId,
            action: "REQUIREMENT_STATUS_UPDATED",
            description: `${req.user.name} changed requirement "${hwReq.title}" status to ${normalizedStatus}`,
            entityType: "Requirement",
            entityId: requestId,
            metadata: { previousStatus: hwReq.status, newStatus: normalizedStatus },
        });

        const io = req.app?.get("io");
        if (io) io.emit("collabx_hardware_updated", { requestId, action: "status_updated" });
        invalidateAllCaches();

        return res.status(200).json({ success: true, message: `Request marked as ${normalizedStatus}.` });
    } catch (error) {
        next(error);
    }
};

export const markHardwareRequestGiven = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const requestId = parsePositiveInt(req.params.id);
        const userId = req.user.id;
        const userRole = normalizeRole(req.user.role);
        const given = req.body?.given !== false;

        if (userRole !== "admin" && userRole !== "director") {
            return res.status(403).json({
                success: false,
                message: "Only an Administrator or Executive Director can mark requirements as Given.",
            });
        }
        if (!requestId) {
            return res.status(400).json({ success: false, message: "Valid requirement request ID is required." });
        }

        const reqRes = await pool.query(
            `SELECT hr.*, p.title AS project_title, p.owner_id AS project_owner_id
             FROM hardware_requests hr
             LEFT JOIN projects p ON p.id = hr.project_id
             WHERE hr.id = $1;`,
            [requestId]
        );
        if (reqRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Requirement request not found." });
        }
        const hwReq = reqRes.rows[0];

        if (String(hwReq.verification_status || "Verified") !== "Verified") {
            return res.status(400).json({
                success: false,
                message: "Only Mentor-verified requirements can be marked as Given.",
            });
        }

        const nextStatus = given ? "Fulfilled" : "Open";
        const { rows: updatedRows } = await pool.query(
            `UPDATE hardware_requests
             SET status = $1,
                 fulfilled_by = $2,
                 fulfilled_at = CASE WHEN $3 THEN NOW() ELSE NULL END,
                 updated_at = NOW()
             WHERE id = $4
               AND COALESCE(verification_status, 'Verified') = 'Verified'
               AND CASE WHEN $3 THEN COALESCE(status, 'Open') NOT IN ('Fulfilled', 'Given')
                        ELSE COALESCE(status, 'Open') IN ('Fulfilled', 'Given') END
             RETURNING *;`,
            [nextStatus, given ? userId : null, given, requestId]
        );
        if (updatedRows.length === 0) {
            return res.status(409).json({
                success: false,
                message: given
                    ? "Requirement is already marked Given or no longer Mentor-verified."
                    : "Requirement is already Open or no longer Mentor-verified.",
            });
        }
        const updatedRow = updatedRows[0];

        await logActivity({
            projectId: hwReq.project_id || null,
            userId,
            action: given ? "REQUIREMENT_GIVEN" : "REQUIREMENT_REOPENED",
            description: `${req.user.name} (${userRole === "director" ? "Director" : "Admin"}) ${
                given ? "marked requirement" : "reopened requirement"
            } "${hwReq.title}"${given ? " as Given" : ""}`,
            entityType: "Requirement",
            entityId: requestId,
            metadata: {
                status: nextStatus,
                given,
                actorRole: userRole,
                fulfilledAt: updatedRow?.fulfilled_at || null,
            },
        });

        const projectMentorIds = hwReq.project_id ? await getProjectMentorIds(hwReq.project_id) : [];
        const recipientIds = [
            ...new Set([hwReq.requester_id, hwReq.project_owner_id, ...projectMentorIds].filter(Boolean).map(Number)),
        ];
        const io = req.app?.get("io");
        await notifyUsers({
            userIds: recipientIds,
            title: given ? "Requirement Marked Given" : "Requirement Reopened",
            message: given
                ? `${req.user.name} marked requirement "${hwReq.title}" as Given.`
                : `${req.user.name} reopened requirement "${hwReq.title}".`,
            type: "requirement_given",
            link: "/requirements",
            projectId: hwReq.project_id || null,
            metadata: { requirementId: requestId, given },
            excludeUserId: userId,
            io,
        });

        if (io) {
            io.emit("collabx_hardware_updated", { requestId, action: given ? "given" : "reopened" });
        }
        invalidateAllCaches();

        return res.status(200).json({
            success: true,
            status: nextStatus,
            isGiven: given,
            fulfilledById: updatedRow?.fulfilled_by || null,
            fulfilledByName: given ? req.user.name : "",
            fulfilledByRole: given ? userRole : "",
            fulfilledAt: updatedRow?.fulfilled_at || null,
            message: given
                ? `"${hwReq.title}" marked as Given.`
                : `"${hwReq.title}" reopened.`,
        });
    } catch (error) {
        next(error);
    }
};

export const deleteHardwareRequest = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const requestId = parsePositiveInt(req.params.id);
        const userId = req.user.id;
        const userRole = normalizeRole(req.user.role);
        const isAdmin = userRole === "admin";
        const isMentor = userRole === "mentor";

        if (!isAdmin && !isMentor) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. You do not have permission to delete requirements.",
            });
        }
        if (!requestId) {
            return res.status(400).json({ success: false, message: "Valid requestId is required." });
        }

        const reqRes = await pool.query(
            `SELECT hr.*, u.role AS requester_role, u.mentor_id AS requester_mentor_id
             FROM hardware_requests hr
             LEFT JOIN users u ON u.id = hr.requester_id
             WHERE hr.id = $1;`,
            [requestId]
        );
        if (reqRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Hardware request not found." });
        }

        const hwReq = reqRes.rows[0];
        if (!(await canManageHardwareRequest({ hwReq, userId, userRole }))) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. You can only delete requirements you requested or that belong to your mentored projects.",
            });
        }

        await pool.query("DELETE FROM hardware_requests WHERE id = $1;", [requestId]);

        await logActivity({
            projectId: hwReq.project_id || null,
            userId,
            action: "REQUIREMENT_DELETED",
            description: `${req.user.name} deleted requirement "${hwReq.title}"`,
            entityType: "Requirement",
            entityId: requestId,
        });

        const io = req.app?.get("io");
        if (io) io.emit("collabx_hardware_updated", { requestId, action: "deleted" });
        invalidateAllCaches();

        return res.status(200).json({ success: true, message: "Requirement deleted." });
    } catch (error) {
        next(error);
    }
};
