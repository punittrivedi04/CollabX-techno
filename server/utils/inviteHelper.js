import crypto from "crypto";
import pool from "../config/db.js";
import { sendInvitationEmail } from "./sendEmail.js";

export const getBaseClientUrl = (req) => {
    const raw = process.env.CLIENT_URL || req?.get?.("origin") || "http://localhost:5173";
    return String(raw).split(",")[0].trim().replace(/\/+$/, "");
};

export const buildInvitationUrl = (req, token) =>
    `${getBaseClientUrl(req)}/team?invite=${token}`;

/**
 * Filter & deduplicate pending/expired student invitation rows cleanly at read time
 * without mutating existing database rows:
 * - Excludes students already active in projects.owner_id or project_members
 * - Excludes stale leader invites once projects.owner_id is already assigned
 * - Keeps at most one active/latest pending Team Leader invite when owner_id is null
 * - Deduplicates multiple pending rows per recipient (keeping latest created_at DESC)
 */
export const filterPendingStudentInvites = (
    rows = [],
    { projectOwnerId = null, projectOwnerEmail = "", activeMembers = [] } = {}
) => {
    const activeIds = new Set();
    const activeEmails = new Set();

    if (projectOwnerId) activeIds.add(Number(projectOwnerId));
    if (projectOwnerEmail) activeEmails.add(String(projectOwnerEmail).trim().toLowerCase());

    for (const m of Array.isArray(activeMembers) ? activeMembers : []) {
        const mid = m?.id ?? m?.user_id;
        if (mid) activeIds.add(Number(mid));
        const memail = String(m?.email || "").trim().toLowerCase();
        if (memail) activeEmails.add(memail);
    }

    const seenRecipients = new Set();
    let seenLeaderInvite = false;
    const filtered = [];

    for (const inv of Array.isArray(rows) ? rows : []) {
        const normRole = String(inv?.role || "member").trim().toLowerCase();
        if (normRole === "mentor") continue;

        const isLeaderRole = normRole === "leader" || normRole === "lead";
        const recId = inv?.recipient_id ? Number(inv.recipient_id) : null;
        const recEmail = String(inv?.recipient_user_email || inv?.recipient_email || "")
            .trim()
            .toLowerCase();

        // Already an active member or active Team Leader -> do not double-show in Pending Invitations
        if (recId && activeIds.has(recId)) continue;
        if (recEmail && activeEmails.has(recEmail)) continue;

        // If an active Team Leader is already assigned, never render stale pending leader invites
        if (isLeaderRole && projectOwnerId) continue;

        // Never allow multiple pending Team Leader badges simultaneously
        if (isLeaderRole) {
            if (seenLeaderInvite) continue;
            seenLeaderInvite = true;
        }

        const recipientKey = recId ? `id:${recId}` : recEmail ? `email:${recEmail}` : `inv:${inv?.id}`;
        if (seenRecipients.has(recipientKey)) continue;
        seenRecipients.add(recipientKey);

        filtered.push({
            ...inv,
            role: isLeaderRole ? "leader" : "member",
        });
    }

    return filtered;
};

/**
 * Create (or renew) an invitation record with a 48-hour cryptographic token
 * and dispatch the CollabX-branded invitation email asynchronously.
 * Never exposes the raw token in returned public summary unless explicitly requested.
 */
export const createAndSendStudentInvitation = async ({
    req = null,
    projectId,
    projectTitle,
    senderId,
    senderName,
    senderRoleLabel = "Faculty Mentor",
    recipientEmail,
    recipientId = null,
    recipientName = "",
    inviteRole = "member",
    initialStatus = "Pending",
}) => {
    const cleanEmail = String(recipientEmail || "").trim().toLowerCase();
    if (!cleanEmail || !projectId) return null;

    const safeRole = inviteRole === "leader" ? "leader" : "member";
    const token = crypto.randomBytes(32).toString("hex");
    const invitationUrl = buildInvitationUrl(req, token);

    let savedInvite = null;
    try {
        const existingRes = await pool.query(
            `SELECT id, status, expires_at
             FROM invitations
             WHERE project_id = $1 AND LOWER(recipient_email) = LOWER($2) AND status IN ('Pending', 'Expired')
             ORDER BY created_at DESC LIMIT 1;`,
            [projectId, cleanEmail]
        );

        if (existingRes.rows.length > 0) {
            const renewRes = await pool.query(
                `UPDATE invitations
                 SET token = $1,
                     role = $2,
                     status = $3,
                     recipient_id = COALESCE($4, recipient_id),
                     sender_id = $5,
                     expires_at = NOW() + INTERVAL '48 hours',
                     created_at = NOW()
                 WHERE id = $6
                 RETURNING id, project_id, recipient_email, recipient_id, sender_id, role, status, expires_at, created_at;`,
                [token, safeRole, initialStatus, recipientId, senderId, existingRes.rows[0].id]
            );
            savedInvite = renewRes.rows[0];
        } else {
            const insertRes = await pool.query(
                `INSERT INTO invitations (project_id, recipient_email, recipient_id, sender_id, role, status, token, expires_at, created_at)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, NOW() + INTERVAL '48 hours', NOW())
                 RETURNING id, project_id, recipient_email, recipient_id, sender_id, role, status, expires_at, created_at;`,
                [projectId, cleanEmail, recipientId, senderId, safeRole, initialStatus, token]
            );
            savedInvite = insertRes.rows[0];
        }
    } catch (err) {
        console.warn("[Invite Record Warning]", err.message);
        return null;
    }

    // Asynchronous non-blocking email dispatch (never fails caller flow if SMTP errors)
    sendInvitationEmail({
        to: cleanEmail,
        inviterName: senderName || "Faculty Mentor",
        inviterRole: senderRoleLabel,
        recipientName: recipientName || "",
        projectName: projectTitle || "Engineering Project",
        invitationUrl,
        role: safeRole,
    })
        .then((mailRes) => {
            if (!mailRes?.sent) {
                console.warn("[Mentor->Student Invite Email Notice]", mailRes?.reason);
            }
        })
        .catch((mailErr) => {
            console.warn("[Mentor->Student Invite Email Exception]", mailErr.message);
        });

    return {
        invitation: savedInvite,
        invitationUrl,
        emailQueued: true,
    };
};
