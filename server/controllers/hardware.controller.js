import pool, { ensureCollaborationTables } from "../config/db.js";
import { parsePositiveInt } from "../utils/formatters.js";
import { invalidateAllCaches } from "../utils/microCache.js";
import logActivity from "../utils/activityLogger.js";
import { getProjectMentorIds } from "../utils/projectMentors.js";

const VALID_URGENCY = new Set(["Low", "Medium", "High", "Critical"]);
const VALID_STATUS = new Set(["Open", "Help Offered", "Fulfilled", "Closed"]);
const VALID_OFFER_TYPES = new Set(["Lend", "Share", "Donate", "Guidance"]);
const VALID_REQ_TYPES = new Set(["Hardware", "Software", "Other"]);
const VALID_VERIFY_STATUS = new Set(["Pending Verification", "Verified", "Rejected"]);

const normalizeRole = (role) => {
    const r = String(role || "student").toLowerCase().trim();
    if (r === "faculty") return "mentor";
    if (r === "coordinator") return "admin";
    return r || "student";
};

const formatOfferRow = (row) => ({
    id: row.id,
    _id: row.id,
    requestId: row.request_id,
    helperId: row.helper_id,
    helper: row.helper_id
        ? {
              id: row.helper_id,
              _id: row.helper_id,
              name: row.helper_name || "Member",
              email: row.helper_email || "",
              role: row.helper_role || "student",
              roll_no: row.helper_roll_no || "",
          }
        : null,
    offerType: row.offer_type || "Lend",
    message: row.message || "",
    contactInfo: row.contact_info || "",
    status: row.status || "Pending",
    createdAt: row.created_at,
});

const formatRequestRow = (row, offers = []) => ({
    id: row.id,
    _id: row.id,
    projectId: row.project_id || null,
    projectTitle: row.project_title || "",
    requesterId: row.requester_id,
    requester: row.requester_id
        ? {
              id: row.requester_id,
              _id: row.requester_id,
              name: row.requester_name || "Member",
              email: row.requester_email || "",
              role: row.requester_role || "student",
              roll_no: row.requester_roll_no || "",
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
    verificationStatus: row.verification_status || "Verified",
    verifiedById: row.verified_by || null,
    verifiedByName: row.verified_by_name || "",
    verifiedAt: row.verified_at || null,
    fulfilledById: row.fulfilled_by || null,
    fulfilledByName: row.fulfilled_by_name || "",
    offers,
    offerCount: offers.length,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
});

export const getHardwareRequests = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const userId = req.user.id;
        const userRole = normalizeRole(req.user.role);
        const { status, category, requirementType, verificationStatus, mine, search } = req.query;

        const conditions = [];
        const params = [];

        // Students ONLY see Verified requirements OR their own unverified/rejected requests.
        // Any Mentor / Admin / Director sees all requests including Pending Verification.
        if (userRole === "student") {
            params.push(userId);
            conditions.push(`(COALESCE(hr.verification_status, 'Verified') = 'Verified' OR hr.requester_id = $${params.length})`);
        }

        if (status && VALID_STATUS.has(String(status).trim())) {
            params.push(String(status).trim());
            conditions.push(`hr.status = $${params.length}`);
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
            const term = `%${String(search).trim()}%`;
            params.push(term);
            conditions.push(
                `(hr.title ILIKE $${params.length} OR COALESCE(hr.description, '') ILIKE $${params.length} OR COALESCE(hr.category, '') ILIKE $${params.length} OR COALESCE(hr.requirement_type, '') ILIKE $${params.length} OR COALESCE(p.title, '') ILIKE $${params.length})`
            );
        }

        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

        const { rows } = await pool.query(
            `SELECT hr.*,
                    p.title AS project_title,
                    u.name AS requester_name, u.email AS requester_email, u.role AS requester_role, u.roll_no AS requester_roll_no,
                    vu.name AS verified_by_name,
                    fu.name AS fulfilled_by_name
             FROM hardware_requests hr
             LEFT JOIN projects p ON p.id = hr.project_id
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
                     WHEN 'Help Offered' THEN 2
                     WHEN 'Fulfilled' THEN 3
                     ELSE 4
                 END,
                 hr.created_at DESC, hr.id DESC
             LIMIT 300;`,
            params
        );

        const requestIds = rows.map((r) => r.id);
        const offersByReq = new Map();

        if (requestIds.length > 0) {
            const { rows: offerRows } = await pool.query(
                `SELECT ho.*,
                        hu.name AS helper_name, hu.email AS helper_email, hu.role AS helper_role, hu.roll_no AS helper_roll_no
                 FROM hardware_offers ho
                 LEFT JOIN users hu ON hu.id = ho.helper_id
                 WHERE ho.request_id = ANY($1)
                 ORDER BY ho.created_at DESC, ho.id DESC;`,
                [requestIds]
            );
            for (const o of offerRows) {
                if (!offersByReq.has(o.request_id)) offersByReq.set(o.request_id, []);
                offersByReq.get(o.request_id).push(formatOfferRow(o));
            }
        }

        const requests = rows.map((r) => formatRequestRow(r, offersByReq.get(r.id) || []));
        return res.status(200).json({
            success: true,
            count: requests.length,
            requests,
            data: requests,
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
        const isAutoVerified = userRole === "mentor" || userRole === "admin";
        const title = String(req.body?.title || "").trim();
        const rawReqType = String(req.body?.requirementType || req.body?.requirement_type || "Hardware").trim();
        const requirementType = VALID_REQ_TYPES.has(rawReqType) ? rawReqType : "Hardware";
        const category = String(req.body?.category || "Other").trim().slice(0, 60) || "Other";
        const quantity = Math.min(1000, Math.max(1, parsePositiveInt(req.body?.quantity) || 1));
        const rawUrgency = String(req.body?.urgency || "Medium").trim();
        const urgency = VALID_URGENCY.has(rawUrgency) ? rawUrgency : "Medium";
        const neededByRaw = String(req.body?.neededBy || req.body?.needed_by || "").trim();
        const description = String(req.body?.description || "").trim().slice(0, 2000);
        const projectId = parsePositiveInt(req.body?.projectId || req.body?.project_id) || null;

        if (!title || title.length < 2 || title.length > 200) {
            return res.status(400).json({
                success: false,
                message: "Requirement title is required (2–200 characters).",
            });
        }

        let neededBy = null;
        if (neededByRaw) {
            const parsed = new Date(neededByRaw);
            if (Number.isNaN(parsed.getTime())) {
                return res.status(400).json({ success: false, message: "Invalid needed-by date." });
            }
            neededBy = neededByRaw.slice(0, 10);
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
        const { rows: fullRows } = await pool.query(
            `SELECT hr.*,
                    p.title AS project_title,
                    u.name AS requester_name, u.email AS requester_email, u.role AS requester_role, u.roll_no AS requester_roll_no,
                    vu.name AS verified_by_name
             FROM hardware_requests hr
             LEFT JOIN projects p ON p.id = hr.project_id
             LEFT JOIN users u ON u.id = hr.requester_id
             LEFT JOIN users vu ON vu.id = hr.verified_by
             WHERE hr.id = $1;`,
            [createdId]
        );

        if (projectId) {
            await logActivity({
                projectId,
                userId,
                action: "REQUIREMENT_REQUESTED",
                description: `${req.user.name} posted a ${requirementType} requirement: ${quantity}x ${title} (${verificationStatus})`,
                entityType: "Project",
                entityId: createdId,
            });
        }

        const io = req.app?.get("io");
        if (!isAutoVerified) {
            let mentorRecipientIds = projectId ? await getProjectMentorIds(projectId) : [];
            if (mentorRecipientIds.length === 0) {
                const { rows: allMentors } = await pool.query(
                    "SELECT id FROM users WHERE LOWER(COALESCE(role, '')) IN ('mentor', 'faculty') AND is_active = TRUE LIMIT 100;"
                );
                mentorRecipientIds = allMentors.map((m) => Number(m.id)).filter(Boolean);
            }
            for (const mid of mentorRecipientIds) {
                const nRes = await pool.query(
                    `INSERT INTO notifications (user_id, title, message, type, is_read, created_at)
                     VALUES ($1, 'Requirement Verification Needed', $2, 'requirement_verify', FALSE, NOW())
                     RETURNING id, title, message, type, is_read, created_at;`,
                    [
                        mid,
                        `${req.user.name} requested ${requirementType}: "${title}". Verify in Requirement Hub so it can be published.`,
                    ]
                );
                if (io && nRes.rows[0]) {
                    io.to(`user:${mid}`).emit("notification:new", {
                        id: nRes.rows[0].id,
                        _id: nRes.rows[0].id,
                        title: nRes.rows[0].title,
                        message: nRes.rows[0].message,
                        type: nRes.rows[0].type,
                        isRead: false,
                        createdAt: nRes.rows[0].created_at,
                    });
                }
            }
        }

        if (io) {
            io.emit("collabx_hardware_updated", { requestId: createdId, action: "created" });
        }
        invalidateAllCaches();

        const request = formatRequestRow(fullRows[0], []);
        return res.status(201).json({
            success: true,
            message: isAutoVerified
                ? "Requirement posted to Requirement Hub."
                : "Requirement submitted! Any Faculty Mentor must verify it before it becomes visible to everyone.",
            request,
            data: request,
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
        if (userRole !== "mentor" && userRole !== "admin") {
            return res.status(403).json({
                success: false,
                message: "Only a Faculty Mentor or Administrator can verify student requirements.",
            });
        }

        const reqRes = await pool.query("SELECT * FROM hardware_requests WHERE id = $1;", [requestId]);
        if (reqRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Requirement request not found." });
        }
        const hwReq = reqRes.rows[0];
        const nextVerification = decision === "reject" ? "Rejected" : "Verified";

        await pool.query(
            `UPDATE hardware_requests
             SET verification_status = $1, verified_by = $2, verified_at = NOW(), updated_at = NOW()
             WHERE id = $3;`,
            [nextVerification, userId, requestId]
        );

        const notifRes = await pool.query(
            `INSERT INTO notifications (user_id, title, message, type, is_read, created_at)
             VALUES ($1, $2, $3, 'requirement_verified', FALSE, NOW())
             RETURNING id, title, message, type, is_read, created_at;`,
            [
                hwReq.requester_id,
                nextVerification === "Verified" ? "Requirement Verified & Published" : "Requirement Not Approved",
                nextVerification === "Verified"
                    ? `${req.user.name} verified your requirement "${hwReq.title}". It is now visible across Requirement Hub so others can help!`
                    : `${req.user.name} declined verification for your requirement "${hwReq.title}".`,
            ]
        );

        if (hwReq.project_id) {
            await logActivity({
                projectId: hwReq.project_id,
                userId,
                action: nextVerification === "Verified" ? "REQUIREMENT_VERIFIED" : "REQUIREMENT_REJECTED",
                description: `${req.user.name} ${nextVerification === "Verified" ? "verified" : "rejected"} requirement "${hwReq.title}"`,
                entityType: "Project",
                entityId: requestId,
            });
        }

        const io = req.app?.get("io");
        if (io) {
            if (notifRes.rows[0]) {
                io.to(`user:${hwReq.requester_id}`).emit("notification:new", {
                    id: notifRes.rows[0].id,
                    _id: notifRes.rows[0].id,
                    title: notifRes.rows[0].title,
                    message: notifRes.rows[0].message,
                    type: notifRes.rows[0].type,
                    isRead: false,
                    createdAt: notifRes.rows[0].created_at,
                });
            }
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

export const offerHardwareHelp = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const requestId = parsePositiveInt(req.params.id);
        const helperId = req.user.id;
        if (!requestId) {
            return res.status(400).json({ success: false, message: "Valid request ID is required." });
        }

        const reqRes = await pool.query(
            `SELECT hr.*, u.name AS requester_name
             FROM hardware_requests hr
             LEFT JOIN users u ON u.id = hr.requester_id
             WHERE hr.id = $1;`,
            [requestId]
        );
        if (reqRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Hardware request not found." });
        }

        const hwReq = reqRes.rows[0];
        if (String(hwReq.verification_status || "Verified") !== "Verified") {
            return res.status(400).json({
                success: false,
                message: "This requirement must be verified by a Faculty Mentor before offers can be submitted.",
            });
        }
        if (Number(hwReq.requester_id) === Number(helperId)) {
            return res.status(400).json({
                success: false,
                message: "You cannot offer help on your own requirement.",
            });
        }
        if (hwReq.status === "Fulfilled" || hwReq.status === "Closed") {
            return res.status(400).json({
                success: false,
                message: `This requirement is already ${hwReq.status.toLowerCase()}.`,
            });
        }

        const rawType = String(req.body?.offerType || req.body?.offer_type || "Lend").trim();
        const offerType = VALID_OFFER_TYPES.has(rawType) ? rawType : "Lend";
        const message = String(req.body?.message || "").trim().slice(0, 1500);
        const contactInfo = String(req.body?.contactInfo || req.body?.contact_info || "").trim().slice(0, 200);

        if (!message) {
            return res.status(400).json({
                success: false,
                message: "Please write a short message describing how you can help.",
            });
        }

        const insertRes = await pool.query(
            `INSERT INTO hardware_offers (request_id, helper_id, offer_type, message, contact_info, status, created_at)
             VALUES ($1, $2, $3, $4, $5, 'Pending', NOW())
             RETURNING *;`,
            [requestId, helperId, offerType, message, contactInfo || null]
        );

        if (hwReq.status === "Open") {
            await pool.query(
                "UPDATE hardware_requests SET status = 'Help Offered', updated_at = NOW() WHERE id = $1;",
                [requestId]
            );
        }

        const notifRes = await pool.query(
            `INSERT INTO notifications (user_id, title, message, type, is_read, created_at)
             VALUES ($1, 'Hardware Help Offered', $2, 'hardware_offer', FALSE, NOW())
             RETURNING id, title, message, type, is_read, created_at;`,
            [
                hwReq.requester_id,
                `${req.user.name} offered to help with your hardware request "${hwReq.title}" (${offerType}). Check Hardware Hub to connect!`,
            ]
        );

        const io = req.app?.get("io");
        if (io) {
            if (notifRes.rows[0]) {
                io.to(`user:${hwReq.requester_id}`).emit("notification:new", {
                    id: notifRes.rows[0].id,
                    _id: notifRes.rows[0].id,
                    title: notifRes.rows[0].title,
                    message: notifRes.rows[0].message,
                    type: notifRes.rows[0].type,
                    isRead: false,
                    createdAt: notifRes.rows[0].created_at,
                });
            }
            io.emit("collabx_hardware_updated", { requestId, action: "offer_added" });
        }

        invalidateAllCaches();

        return res.status(201).json({
            success: true,
            message: "Your help offer has been sent to the requester.",
            offer: formatOfferRow({
                ...insertRes.rows[0],
                helper_name: req.user.name,
                helper_email: req.user.email,
                helper_role: req.user.role,
                helper_roll_no: req.user.roll_no,
            }),
        });
    } catch (error) {
        next(error);
    }
};

export const respondHardwareOffer = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const requestId = parsePositiveInt(req.params.id);
        const offerId = parsePositiveInt(req.params.offerId);
        const userId = req.user.id;
        const role = String(req.user.role || "").toLowerCase();
        const isAdmin = role === "admin" || role === "coordinator";
        const decision = String(req.body?.decision || "").trim().toLowerCase();

        if (!requestId || !offerId || !["accept", "decline"].includes(decision)) {
            return res.status(400).json({
                success: false,
                message: "Valid requestId, offerId, and decision ('accept' | 'decline') are required.",
            });
        }

        const reqRes = await pool.query("SELECT * FROM hardware_requests WHERE id = $1;", [requestId]);
        if (reqRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Hardware request not found." });
        }
        const hwReq = reqRes.rows[0];
        if (!isAdmin && Number(hwReq.requester_id) !== Number(userId)) {
            return res.status(403).json({
                success: false,
                message: "Only the requester or an admin can respond to offers.",
            });
        }

        const offerRes = await pool.query(
            "SELECT * FROM hardware_offers WHERE id = $1 AND request_id = $2;",
            [offerId, requestId]
        );
        if (offerRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Help offer not found." });
        }
        const offer = offerRes.rows[0];

        const nextOfferStatus = decision === "accept" ? "Accepted" : "Declined";
        await pool.query("UPDATE hardware_offers SET status = $1 WHERE id = $2;", [
            nextOfferStatus,
            offerId,
        ]);

        if (decision === "accept") {
            await pool.query(
                "UPDATE hardware_requests SET status = 'Fulfilled', fulfilled_by = $1, updated_at = NOW() WHERE id = $2;",
                [offer.helper_id, requestId]
            );
        }

        const notifRes = await pool.query(
            `INSERT INTO notifications (user_id, title, message, type, is_read, created_at)
             VALUES ($1, $2, $3, 'hardware_offer_response', FALSE, NOW())
             RETURNING id, title, message, type, is_read, created_at;`,
            [
                offer.helper_id,
                decision === "accept" ? "Hardware Offer Accepted" : "Hardware Offer Update",
                decision === "accept"
                    ? `${req.user.name} accepted your help offer for "${hwReq.title}".`
                    : `${req.user.name} declined your offer for "${hwReq.title}".`,
            ]
        );

        const io = req.app?.get("io");
        if (io) {
            if (notifRes.rows[0]) {
                io.to(`user:${offer.helper_id}`).emit("notification:new", {
                    id: notifRes.rows[0].id,
                    _id: notifRes.rows[0].id,
                    title: notifRes.rows[0].title,
                    message: notifRes.rows[0].message,
                    type: notifRes.rows[0].type,
                    isRead: false,
                    createdAt: notifRes.rows[0].created_at,
                });
            }
            io.emit("collabx_hardware_updated", { requestId, action: "offer_responded" });
        }

        invalidateAllCaches();

        return res.status(200).json({
            success: true,
            message: decision === "accept" ? "Offer accepted and request marked Fulfilled." : "Offer declined.",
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

        if (!requestId || !VALID_STATUS.has(nextStatus)) {
            return res.status(400).json({ success: false, message: "Valid requestId and status are required." });
        }

        const reqRes = await pool.query("SELECT * FROM hardware_requests WHERE id = $1;", [requestId]);
        if (reqRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Hardware request not found." });
        }
        if (!isAdmin && Number(reqRes.rows[0].requester_id) !== Number(userId)) {
            return res.status(403).json({ success: false, message: "Forbidden." });
        }

        await pool.query(
            "UPDATE hardware_requests SET status = $1, updated_at = NOW() WHERE id = $2;",
            [nextStatus, requestId]
        );

        const io = req.app?.get("io");
        if (io) io.emit("collabx_hardware_updated", { requestId, action: "status_updated" });
        invalidateAllCaches();

        return res.status(200).json({ success: true, message: `Request marked as ${nextStatus}.` });
    } catch (error) {
        next(error);
    }
};

export const deleteHardwareRequest = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const requestId = parsePositiveInt(req.params.id);
        const userId = req.user.id;
        const role = String(req.user.role || "").toLowerCase();
        const isAdmin = role === "admin" || role === "coordinator";
        if (!requestId) {
            return res.status(400).json({ success: false, message: "Valid requestId is required." });
        }

        const reqRes = await pool.query("SELECT * FROM hardware_requests WHERE id = $1;", [requestId]);
        if (reqRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Hardware request not found." });
        }
        if (!isAdmin && Number(reqRes.rows[0].requester_id) !== Number(userId)) {
            return res.status(403).json({ success: false, message: "Only the requester or an admin can delete this request." });
        }

        await pool.query("DELETE FROM hardware_requests WHERE id = $1;", [requestId]);
        const io = req.app?.get("io");
        if (io) io.emit("collabx_hardware_updated", { requestId, action: "deleted" });
        invalidateAllCaches();

        return res.status(200).json({ success: true, message: "Hardware request removed." });
    } catch (error) {
        next(error);
    }
};
