import crypto from "crypto";
import pool, { ensureCollaborationTables } from "../config/db.js";
import { parsePositiveInt, pickAllowedFields } from "../utils/formatters.js";
import { isDirector } from "../middleware/directorGuard.js";
import { invalidateAllCaches } from "../utils/microCache.js";
import logActivity from "../utils/activityLogger.js";
import { sendInvitationEmail } from "../utils/sendEmail.js";
import { extractTargetLeaderId, reassignProjectTeamLeader } from "../utils/teamLeader.js";
import { filterPendingStudentInvites } from "../utils/inviteHelper.js";
import {
    addProjectMentorRecord,
    getProjectMentorIds,
    getProjectMentors,
    isUserProjectMentor,
    removeProjectMentorRecord,
} from "../utils/projectMentors.js";
import { formatRemovalRequestRow, getProjectRemovalRequests } from "../utils/removalRequests.js";
import { createNotification } from "../utils/notifications.js";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ALLOWED_MEMBER_ROLES = new Set(["member"]);
const MENTOR_ROLES = new Set(["mentor", "faculty"]);

const getBaseClientUrl = (req) => {
    const raw = process.env.CLIENT_URL || req?.get("origin") || "http://localhost:5173";
    return String(raw).split(",")[0].trim().replace(/\/+$/, "");
};

const evictUserFromProjectRooms = (req, projectId, targetUserId) => {
    const io = req.app.get("io");
    if (!io || !projectId || !targetUserId) return;
    io.in(`user:${targetUserId}`).socketsLeave([
        `project_${projectId}_official`,
        `project_${projectId}_unofficial`,
    ]);
};

/**
 * Strictly bind an invitation to the target invited account.
 * When recipient_id is present, BOTH user id AND registered email (if set) must match.
 */
export const isStrictRecipientMatch = (invitation, user) => {
    if (!invitation || !user) return false;
    const userId = Number(user.id);
    const userEmail = String(user.email || "").toLowerCase().trim();
    const recipientEmail = String(invitation.recipient_email || "").toLowerCase().trim();
    const hasRecipientId = invitation.recipient_id !== null && invitation.recipient_id !== undefined;

    if (hasRecipientId) {
        if (Number(invitation.recipient_id) !== userId) return false;
        if (recipientEmail && userEmail && recipientEmail !== userEmail) return false;
        return true;
    }

    return Boolean(recipientEmail && userEmail && recipientEmail === userEmail);
};

export const canUserAcceptInvitationRole = (invitationRole, user) => {
    const invRole = String(invitationRole || "member").toLowerCase().trim();
    const userRole = String(user?.role || "").toLowerCase().trim();
    if (invRole === "mentor") {
        return MENTOR_ROLES.has(userRole) && !isDirector(user);
    }
    return !MENTOR_ROLES.has(userRole) && !isDirector(user);
};

/**
 * Shared transactional acceptance for student invitations (both 'member' and 'leader').
 * Ensures a student becomes Team Leader (projects.owner_id) ONLY upon explicit consent/acceptance.
 */
export const acceptStudentInvitationRecord = async ({ invitation, user, req = null, viaLink = false }) => {
    const userId = Number(user.id);
    if (String(user.role || "student").toLowerCase().trim() !== "student") {
        return {
            status: 400,
            success: false,
            message: "Only student accounts can join or lead a project team as student members.",
        };
    }
    const invRole = String(invitation.role || "member").trim().toLowerCase();
    const isLeaderInvite = invRole === "leader" || invRole === "lead";

    const client = await pool.connect();
    let inTx = false;
    let projectTitle = invitation.project_title || "Project";
    let notifyLeaderId = null;
    let notifyMentorIds = [];
    let responseMessage = "Invitation accepted. You are now a member of the project.";

    try {
        await client.query("BEGIN");
        inTx = true;

        const invLockRes = await client.query(
            "SELECT status, expires_at FROM invitations WHERE id = $1 FOR UPDATE;",
            [invitation.id]
        );
        if (invLockRes.rows.length === 0) {
            await client.query("ROLLBACK");
            inTx = false;
            return { status: 404, success: false, message: "Invitation not found" };
        }
        const lockedInv = invLockRes.rows[0];
        if (lockedInv.status === "Accepted") {
            await client.query("ROLLBACK");
            inTx = false;
            return {
                status: 200,
                success: true,
                message: "This invitation has already been accepted.",
                projectId: invitation.project_id,
            };
        }
        if (lockedInv.status !== "Pending") {
            await client.query("ROLLBACK");
            inTx = false;
            return {
                status: 400,
                success: false,
                message: `Invitation has already been ${String(lockedInv.status || "").toLowerCase()}`,
            };
        }

        const projRes = await client.query(
            "SELECT id, title, owner_id FROM projects WHERE id = $1 FOR UPDATE;",
            [invitation.project_id]
        );
        if (projRes.rows.length === 0) {
            await client.query("ROLLBACK");
            inTx = false;
            return { status: 404, success: false, message: "Project no longer exists" };
        }

        const project = projRes.rows[0];
        projectTitle = project.title || projectTitle;
        notifyLeaderId = project.owner_id ? Number(project.owner_id) : null;
        notifyMentorIds = await getProjectMentorIds(project.id, client);

        if (isLeaderInvite) {
            if (!project.owner_id || Number(project.owner_id) === userId) {
                await client.query(
                    "UPDATE projects SET owner_id = $1, updated_at = NOW() WHERE id = $2;",
                    [userId, project.id]
                );
                await client.query(
                    "DELETE FROM project_members WHERE project_id = $1 AND user_id = $2;",
                    [project.id, userId]
                );
                // Supersede any other competing pending Team Leader invitations on this project
                await client.query(
                    `UPDATE invitations
                     SET status = 'Rejected'
                     WHERE project_id = $1
                       AND LOWER(COALESCE(role, 'member')) IN ('leader', 'lead')
                       AND status = 'Pending'
                       AND id != $2;`,
                    [project.id, invitation.id]
                );
                notifyLeaderId = userId;
                responseMessage = `Invitation accepted! You are now the Team Leader of "${projectTitle}".`;
            } else {
                // Another Team Leader is already active; enroll as regular squad member instead of overwriting
                await client.query(
                    `INSERT INTO project_members (project_id, user_id, role)
                     VALUES ($1, $2, 'member')
                     ON CONFLICT (project_id, user_id) DO NOTHING;`,
                    [project.id, userId]
                );
                responseMessage = `Joined "${projectTitle}" as a squad member.`;
            }
        } else if (project.owner_id && Number(project.owner_id) === userId) {
            responseMessage = "Confirmed! You are already the Team Leader of this project.";
        } else {
            const safeMemberRole = ALLOWED_MEMBER_ROLES.has(invRole) ? invRole : "member";
            await client.query(
                `INSERT INTO project_members (project_id, user_id, role)
                 VALUES ($1, $2, $3)
                 ON CONFLICT (project_id, user_id) DO NOTHING;`,
                [project.id, userId, safeMemberRole]
            );
            responseMessage = viaLink
                ? `Invitation accepted! Welcome to "${projectTitle}".`
                : `Invitation accepted! You are now a member of "${projectTitle}".`;
        }

        const cleanUserEmail = String(user.email || "").trim().toLowerCase();
        await client.query(
            `UPDATE invitations
             SET status = 'Accepted', recipient_id = COALESCE(recipient_id, $1)
             WHERE project_id = $2
               AND (
                   id = $3
                   OR (
                       status IN ('Pending', 'Expired')
                       AND LOWER(COALESCE(role, 'member')) != 'mentor'
                       AND (
                           recipient_id = $1
                           OR ($4 != '' AND LOWER(recipient_email) = LOWER($4))
                       )
                   )
               );`,
            [userId, project.id, invitation.id, cleanUserEmail]
        );

        await logActivity({
            projectId: project.id,
            userId,
            action: isLeaderInvite && notifyLeaderId === userId ? "TEAM_LEADER_ACCEPTED" : "INVITATION_ACCEPTED",
            description: `${user.name} accepted the ${isLeaderInvite ? "Team Leader" : "squad"} invitation for "${projectTitle}"${viaLink ? " via invite link" : ""}`,
            entityType: "Project",
            entityId: project.id,
            client,
        });

        const recipients = new Set();
        if (notifyLeaderId && notifyLeaderId !== userId) recipients.add(notifyLeaderId);
        for (const mid of notifyMentorIds) {
            if (mid && mid !== userId) recipients.add(mid);
        }

        const notifTitle = isLeaderInvite ? "Team Leader Accepted" : "New Team Member";
        const notifMsg = isLeaderInvite
            ? `${user.name} accepted the Team Leader invitation for "${projectTitle}".`
            : `${user.name} accepted your invitation and joined "${projectTitle}".`;

        for (const recId of recipients) {
            await client.query(
                `INSERT INTO notifications (user_id, title, message, type, is_read, created_at)
                 VALUES ($1, $2, $3, 'team_added', FALSE, NOW());`,
                [recId, notifTitle, notifMsg]
            );
        }

        await client.query("COMMIT");
        inTx = false;
    } catch (err) {
        if (inTx) {
            try {
                await client.query("ROLLBACK");
            } catch {
                // ignore rollback failure
            }
        }
        throw err;
    } finally {
        client.release();
    }

    invalidateAllCaches();

    const io = req?.app?.get("io");
    if (io) {
        const evt = { projectId: invitation.project_id, userId, action: "invitation_accepted" };
        io.to(`project_${invitation.project_id}_official`).emit("collabx_team_updated", evt);
        io.to(`project_${invitation.project_id}_official`).emit("collabx_projects_updated", evt);
        io.to(`user:${userId}`).emit("collabx_team_updated", evt);
        io.to(`user:${userId}`).emit("collabx_projects_updated", evt);
        for (const mid of notifyMentorIds) {
            io.to(`user:${mid}`).emit("collabx_team_updated", evt);
            io.to(`user:${mid}`).emit("collabx_projects_updated", evt);
        }
        if (notifyLeaderId && notifyLeaderId !== userId) {
            io.to(`user:${notifyLeaderId}`).emit("collabx_team_updated", evt);
        }
    }

    return {
        status: 200,
        success: true,
        message: responseMessage,
        projectId: invitation.project_id,
    };
};

// 1. GET PROJECT TEAM
export const getProjectTeam = async (req, res, next) => {
    try {
        const projectId = parsePositiveInt(req.params.projectId);
        const userId = req.user.id;
        const role = String(req.user.role || "").toLowerCase();
        const isAdmin = role === "admin" || role === "coordinator";
        const isDirectorUser = role === "director" || isDirector(req.user);
        const hasOversight = isAdmin || isDirectorUser;

        if (!projectId) {
            return res.status(400).json({
                success: false,
                message: "Valid project ID is required",
            });
        }

        const projRes = await pool.query(`
            SELECT p.id, p.title, p.description, p.status, p.owner_id,
                   p.mentor_review, p.reviewed_at, p.ppt_url, p.demo_url, p.github_url,
                   u.name as owner_name, u.email as owner_email, u.roll_no as owner_roll_no
            FROM projects p
            LEFT JOIN users u ON p.owner_id = u.id
            WHERE p.id = $1;
        `, [projectId]);

        if (projRes.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Project not found",
            });
        }

        const project = projRes.rows[0];

        // Check project access
        const memberCheck = await pool.query(
            "SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2",
            [projectId, userId]
        );
        const isMember = memberCheck.rows.length > 0;
        const isOwner = Number(project.owner_id) === Number(userId);
        const isMentor = await isUserProjectMentor(projectId, userId);

        if (!hasOversight && !isOwner && !isMember && !isMentor) {
            return res.status(403).json({
                success: false,
                message: "You do not have access to view this project team",
            });
        }

        if (!hasOversight && project.status === "Archived") {
            return res.status(404).json({
                success: false,
                message: "Project team not found",
            });
        }

        const membersRes = await pool.query(`
            SELECT pm.role, u.id, u.name, u.email, u.roll_no, u.created_at
            FROM project_members pm
            JOIN users u ON pm.user_id = u.id
            WHERE pm.project_id = $1;
        `, [projectId]);

        const rawMembers = membersRes.rows.map((m) => ({
            id: m.id,
            _id: m.id,
            name: m.name,
            email: m.email,
            role: m.role || "member",
            roll_no: m.roll_no || "",
            createdAt: m.created_at,
        }));

        // Zero duplicate owner entries in members
        const cleanMembers = rawMembers.filter((m) => String(m.id) !== String(project.owner_id));

        const ownerObj = project.owner_id ? {
            id: project.owner_id,
            _id: project.owner_id,
            name: project.owner_name || "Lead",
            email: project.owner_email || "",
            roll_no: project.owner_roll_no || "",
            role: "lead",
        } : null;

        const totalTeamSize = cleanMembers.length + (ownerObj ? 1 : 0);

        const invitesRes = await pool.query(`
            SELECT i.*, u.name as sender_name, u.email as sender_email,
                   r.name as recipient_name, r.email as recipient_user_email, r.roll_no as recipient_roll_no
            FROM invitations i
            LEFT JOIN users u ON i.sender_id = u.id
            LEFT JOIN users r ON i.recipient_id = r.id
            WHERE i.project_id = $1 AND i.status IN ('Pending', 'Expired')
            ORDER BY i.created_at DESC;
        `, [projectId]);

        const cleanBaseUrl = getBaseClientUrl(req);

        const canManageInvites = isAdmin || isOwner || isMentor;

        const [projectMentors, removalRequests] = await Promise.all([
            getProjectMentors(projectId),
            getProjectRemovalRequests(projectId, { status: "Pending" }),
        ]);
        const assignedMentorIdsSet = new Set(projectMentors.map((m) => String(m.id)));
        const assignedMentorEmailsSet = new Set(
            projectMentors.map((m) => String(m.email || "").trim().toLowerCase()).filter(Boolean)
        );

        // Keep pending mentor requests intact (excluding already-assigned mentors), while filtering & deduplicating student invites against active roster
        const mentorInviteRows = invitesRes.rows.filter((i) => {
            if (String(i.role || "").trim().toLowerCase() !== "mentor") return false;
            if (i.recipient_id && assignedMentorIdsSet.has(String(i.recipient_id))) return false;
            const recEmail = String(i.recipient_email || "").trim().toLowerCase();
            if (recEmail && assignedMentorEmailsSet.has(recEmail)) return false;
            return true;
        });
        const studentInviteRows = filterPendingStudentInvites(invitesRes.rows, {
            projectOwnerId: project.owner_id,
            projectOwnerEmail: project.owner_email,
            activeMembers: cleanMembers,
        });
        const filteredInviteRows = [...mentorInviteRows, ...studentInviteRows];

        const formattedInvites = await Promise.all(
            filteredInviteRows.map(async (i) => {
                let token = i.token;
                if (canManageInvites && !token) {
                    token = crypto.randomBytes(32).toString("hex");
                    await pool.query("UPDATE invitations SET token = $1 WHERE id = $2", [token, i.id]).catch(() => { });
                }

                const expiresAt = i.expires_at || new Date(new Date(i.created_at).getTime() + 48 * 60 * 60 * 1000).toISOString();
                const isExpired = i.status === "Expired" || (expiresAt && new Date(expiresAt) <= new Date());
                const effectiveStatus = isExpired ? "Expired" : (i.status || "Pending");

                if (isExpired && i.status === "Pending") {
                    pool.query("UPDATE invitations SET status = 'Expired' WHERE id = $1", [i.id]).catch(() => { });
                }

                const invitationUrl = canManageInvites && token ? `${cleanBaseUrl}/team?invite=${token}` : undefined;

                return {
                    id: i.id,
                    _id: i.id,
                    recipientEmail: i.recipient_email,
                    recipient: {
                        id: i.recipient_id || null,
                        _id: i.recipient_id || null,
                        name: i.recipient_name || i.recipient_email,
                        email: i.recipient_user_email || i.recipient_email,
                        roll_no: i.recipient_roll_no || "",
                    },
                    role: i.role || "member",
                    status: effectiveStatus,
                    isExpired,
                    ...(canManageInvites ? { token, invitationUrl } : {}),
                    expiresAt,
                    sender: {
                        id: i.sender_id,
                        _id: i.sender_id,
                        name: i.sender_name,
                        email: i.sender_email,
                    },
                    createdAt: i.created_at,
                };
            })
        );

        const mentorObj = projectMentors[0]
            ? {
                id: projectMentors[0].id,
                _id: projectMentors[0].id,
                name: projectMentors[0].name || "Mentor",
                email: projectMentors[0].email || "",
            }
            : null;

        const teamData = {
            project: {
                id: project.id,
                _id: project.id,
                name: project.title,
                title: project.title,
                status: project.status,
                description: project.description || "",
                mentorReview: project.mentor_review || null,
                reviewedAt: project.reviewed_at || null,
                pptUrl: project.ppt_url || "",
                demoUrl: project.demo_url || "",
                githubUrl: project.github_url || "",
            },
            owner: ownerObj,
            mentor: mentorObj,
            mentors: projectMentors,
            members: cleanMembers,
            teamMembers: cleanMembers,
            totalMembers: totalTeamSize,
            memberCount: totalTeamSize,
            mentorReview: project.mentor_review || null,
            reviewedAt: project.reviewed_at || null,
            removalRequests,
        };

        return res.status(200).json({
            success: true,
            team: teamData,
            ...teamData,
            pendingInvitations: formattedInvites,
            invitations: formattedInvites,
            removalRequests,
        });
    } catch (error) {
        next(error);
    }
};

// 2. SEND INVITATION (Supports both Student Team Member & Faculty Mentor Invitations)
export const sendInvitation = async (req, res, next) => {
    try {
        const projectId = parsePositiveInt(req.params.projectId);
        const userId = req.user.id;
        const role = String(req.user.role || "").toLowerCase();
        const isAdmin = role === "admin" || role === "coordinator";
        const {
            email,
            role: requestedInviteRole,
            mentorId,
            mentor_id,
        } = pickAllowedFields(req.body, ["email", "role", "mentorId", "mentor_id"]);

        const inviteType =
            String(requestedInviteRole || "").trim().toLowerCase() === "mentor" ||
                mentorId !== undefined ||
                mentor_id !== undefined
                ? "mentor"
                : "member";

        if (!projectId) {
            return res.status(400).json({
                success: false,
                message: "Valid project ID is required",
            });
        }

        const projRes = await pool.query("SELECT * FROM projects WHERE id = $1", [projectId]);
        if (projRes.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Project not found",
            });
        }

        const project = projRes.rows[0];
        let isLeader = Number(project.owner_id) === Number(userId);
        if (!isLeader && !isAdmin) {
            const leaderCheck = await pool.query(
                "SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2 AND LOWER(role) = 'leader';",
                [projectId, userId]
            );
            isLeader = leaderCheck.rows.length > 0;
        }
        const isMentorActor = MENTOR_ROLES.has(role);
        const isAssignedMentor =
            isMentorActor && (await isUserProjectMentor(projectId, userId));

        if (inviteType === "mentor") {
            if (!isAdmin && !isLeader && !isAssignedMentor) {
                return res.status(403).json({
                    success: false,
                    message: "Forbidden. Only the Assigned Mentor, current Team Leader, or an Administrator can invite a Faculty Mentor.",
                });
            }
        } else if (!isAdmin && !isLeader && !isAssignedMentor) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. Only the Assigned Mentor, current Team Leader, or an Administrator can invite squad members.",
            });
        }

        // Branch A: Student-driven Mentor Invitation (mentor must accept before assignment)
        if (inviteType === "mentor") {
            let mentorRow = null;
            const parsedMentorId = parsePositiveInt(mentorId ?? mentor_id);
            if (parsedMentorId) {
                const mRes = await pool.query(
                    "SELECT id, name, email, role, is_active FROM users WHERE id = $1",
                    [parsedMentorId]
                );
                mentorRow = mRes.rows[0] || null;
            } else if (typeof email === "string" && email.trim()) {
                const cleanEmail = email.trim().toLowerCase();
                if (cleanEmail.length > 254 || !EMAIL_PATTERN.test(cleanEmail)) {
                    return res.status(400).json({
                        success: false,
                        message: "Please provide a valid mentor email address",
                    });
                }
                const mRes = await pool.query(
                    "SELECT id, name, email, role, is_active FROM users WHERE LOWER(email) = LOWER($1)",
                    [cleanEmail]
                );
                mentorRow = mRes.rows[0] || null;
            } else {
                return res.status(400).json({
                    success: false,
                    message: "Please select a mentor or provide a mentor email",
                });
            }

            if (
                !mentorRow ||
                !mentorRow.is_active ||
                !MENTOR_ROLES.has(String(mentorRow.role || "").toLowerCase()) ||
                isDirector(mentorRow)
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Selected user must be an active registered Faculty Mentor",
                });
            }

            const alreadyProjectMentor = await isUserProjectMentor(projectId, mentorRow.id);
            if (alreadyProjectMentor) {
                return res.status(400).json({
                    success: false,
                    message: `${mentorRow.name} is already an assigned mentor for this project`,
                });
            }

            const pendingMentorCheck = await pool.query(
                `SELECT id FROM invitations
                 WHERE project_id = $1 AND recipient_id = $2 AND role = 'mentor' AND status = 'Pending'`,
                [projectId, mentorRow.id]
            );
            if (pendingMentorCheck.rows.length > 0) {
                return res.status(400).json({
                    success: false,
                    message: `A mentor invitation is already pending for ${mentorRow.name}`,
                });
            }

            const token = crypto.randomBytes(32).toString("hex");
            const insertRes = await pool.query(
                `INSERT INTO invitations (project_id, recipient_email, recipient_id, sender_id, role, status, token, expires_at, created_at)
                 VALUES ($1, $2, $3, $4, 'mentor', 'Pending', $5, NOW() + INTERVAL '48 hours', NOW())
                 RETURNING *;`,
                [projectId, mentorRow.email.toLowerCase(), mentorRow.id, userId, token]
            );

            const io = req.app.get("io");
            await createNotification({
                userId: mentorRow.id,
                title: "Mentor Invitation",
                message: `${req.user.name} invited you to mentor project "${project.title}". Accept or decline from your Mentor Portal within 48 hours.`,
                type: "mentor_invitation",
                link: "/notifications",
                projectId,
                io,
            });

            await logActivity({
                projectId,
                userId,
                action: "MENTOR_INVITED",
                description: `${req.user.name} sent a mentor invitation to ${mentorRow.name} for "${project.title}" (valid for 48 hours)`,
                entityType: "Invitation",
                entityId: insertRes.rows[0].id,
                metadata: { mentorId: mentorRow.id, mentorName: mentorRow.name },
            });

            invalidateAllCaches();

            const cleanBaseUrl = getBaseClientUrl(req);
            const invitationUrl = `${cleanBaseUrl}/team?invite=${token}`;

            // Non-blocking mentor invitation email delivery
            if (mentorRow?.email) {
                sendInvitationEmail({
                    to: mentorRow.email,
                    inviterName: req.user.name,
                    projectName: project.title,
                    invitationUrl,
                    role: "mentor",
                }).then((mailRes) => {
                    if (!mailRes?.sent) {
                        console.warn("[Mentor Invite Email Failure]", mailRes?.reason);
                    }
                }).catch((mailErr) => {
                    console.warn("[Mentor Invite Email Notice]", mailErr.message);
                });
            }

            return res.status(201).json({
                success: true,
                message: `Mentor invitation sent to ${mentorRow.name}. They will be assigned once they accept (valid for 48 hours).`,
                invitation: {
                    ...insertRes.rows[0],
                    token,
                    invitationUrl,
                    expiresAt: insertRes.rows[0].expires_at,
                    isExpired: false,
                    recipient: { id: mentorRow.id, name: mentorRow.name, email: mentorRow.email },
                },
            });
        }

        // Branch B: Standard Student Team Member Invitation
        if (!email || typeof email !== "string") {
            return res.status(400).json({
                success: false,
                message: "Project ID and valid email are required",
            });
        }

        const cleanEmail = email.trim().toLowerCase();
        if (cleanEmail.length > 254 || !EMAIL_PATTERN.test(cleanEmail)) {
            return res.status(400).json({
                success: false,
                message: "Please provide a valid email address",
            });
        }

        // Check if user already exists
        const userRes = await pool.query(
            "SELECT id, name, email, role, is_active, is_verified FROM users WHERE LOWER(email) = LOWER($1)",
            [cleanEmail]
        );
        const recipientUser = userRes.rows[0];

        if (recipientUser && String(recipientUser.role || "student").toLowerCase().trim() !== "student") {
            return res.status(400).json({
                success: false,
                message: "Only student accounts can be added or invited as student team members. Use Invite Mentor for Faculty Mentors.",
            });
        }

        if (isMentorActor) {
            if (
                !recipientUser ||
                !recipientUser.is_active ||
                recipientUser.is_verified === false ||
                String(recipientUser.role || "student").toLowerCase().trim() !== "student"
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Mentors can only invite existing, active, verified students registered on CollabX.",
                });
            }
        }

        if (recipientUser) {
            // Check if already in project
            if (Number(recipientUser.id) === Number(project.owner_id)) {
                return res.status(400).json({
                    success: false,
                    message: "User is already the project owner",
                });
            }

            const memberCheck = await pool.query(
                "SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2",
                [projectId, recipientUser.id]
            );
            if (memberCheck.rows.length > 0) {
                return res.status(400).json({
                    success: false,
                    message: "User is already a member of this project",
                });
            }
        }

        // Check existing pending / expired invitation
        const existingCheck = recipientUser
            ? await pool.query(
                "SELECT id, status, expires_at FROM invitations WHERE project_id = $1 AND (recipient_id = $2 OR LOWER(recipient_email) = LOWER($3)) AND status IN ('Pending', 'Expired')",
                [projectId, recipientUser.id, cleanEmail]
            )
            : await pool.query(
                "SELECT id, status, expires_at FROM invitations WHERE project_id = $1 AND LOWER(recipient_email) = LOWER($2) AND status IN ('Pending', 'Expired')",
                [projectId, cleanEmail]
            );

        const token = crypto.randomBytes(32).toString("hex");
        let savedInvite = null;

        if (existingCheck.rows.length > 0) {
            const existing = existingCheck.rows[0];
            const isExistingExpired = existing.status === "Expired" || (existing.expires_at && new Date(existing.expires_at) <= new Date());
            if (!isExistingExpired) {
                return res.status(400).json({
                    success: false,
                    message: "An active invitation is already pending for this email address (valid for 48 hours). You can re-send or copy the existing invite link.",
                });
            }

            // Existing invitation has expired -> renew it in place with a fresh token and 48-hour window
            const renewRes = await pool.query(`
                UPDATE invitations
                SET token = $1, status = 'Pending', expires_at = NOW() + INTERVAL '48 hours', created_at = NOW()
                WHERE id = $2
                RETURNING *;
            `, [token, existing.id]);
            savedInvite = renewRes.rows[0];
        } else {
            const insertRes = await pool.query(`
                INSERT INTO invitations (project_id, recipient_email, recipient_id, sender_id, role, status, token, expires_at, created_at)
                VALUES ($1, $2, $3, $4, 'member', 'Pending', $5, NOW() + INTERVAL '48 hours', NOW())
                RETURNING *;
            `, [projectId, cleanEmail, recipientUser ? recipientUser.id : null, userId, token]);
            savedInvite = insertRes.rows[0];
        }

        // If recipient user exists, create notification + emit socket event
        if (recipientUser) {
            await createNotification({
                userId: recipientUser.id,
                title: "Team Invitation",
                message: `You have been invited to join project "${project.title}" (invitation valid for 48 hours).`,
                type: "invitation",
                link: "/notifications",
                projectId,
                io: req.app?.get("io"),
            });
        }

        await logActivity({
            projectId,
            userId,
            action: "MEMBER_INVITED",
            description: `${req.user.name} sent an invitation to ${cleanEmail} for "${project.title}" (valid for 48 hours)`,
            entityType: "Invitation",
            entityId: savedInvite.id,
        });

        invalidateAllCaches();

        const cleanBaseUrl = getBaseClientUrl(req);
        const invitationUrl = `${cleanBaseUrl}/team?invite=${token}`;

        // Non-blocking squad member invitation email delivery
        if (cleanEmail) {
            sendInvitationEmail({
                to: cleanEmail,
                inviterName: req.user.name,
                inviterRole: isMentorActor ? "Faculty Mentor" : isAdmin ? "Administrator" : "Team Leader",
                projectName: project.title,
                invitationUrl,
                role: "member",
            }).then((mailRes) => {
                if (!mailRes?.sent) {
                    console.warn("[Squad Member Invite Email Failure]", mailRes?.reason);
                }
            }).catch((mailErr) => {
                console.warn("[Squad Member Invite Email Notice]", mailErr.message);
            });
        }

        const { token: _omittedToken, ...safeInviteMeta } = savedInvite || {};
        return res.status(201).json({
            success: true,
            message: "Invitation sent successfully (valid for 48 hours)",
            invitation: isMentorActor
                ? {
                    ...safeInviteMeta,
                    invitationUrl,
                    expiresAt: savedInvite.expires_at,
                    isExpired: false,
                    emailQueued: true,
                }
                : {
                    ...savedInvite,
                    token,
                    invitationUrl,
                    expiresAt: savedInvite.expires_at,
                    isExpired: false,
                },
        });
    } catch (error) {
        next(error);
    }
};

// 3. CANCEL INVITATION (Strict Owner/Sender/Admin Authorization - Prevents IDOR)
export const cancelInvitation = async (req, res, next) => {
    try {
        const projectId = parsePositiveInt(req.params.projectId);
        const invitationId = parsePositiveInt(req.params.invitationId);
        const userId = req.user.id;
        const role = String(req.user.role || "").toLowerCase();
        const isAdmin = role === "admin" || role === "coordinator";

        if (!projectId || !invitationId) {
            return res.status(400).json({
                success: false,
                message: "Valid project ID and invitation ID are required",
            });
        }

        const { rows } = await pool.query(`
            SELECT i.id, i.project_id, i.sender_id, i.role, i.recipient_email, p.owner_id, p.title as project_title
            FROM invitations i
            JOIN projects p ON i.project_id = p.id
            WHERE i.id = $1 AND i.project_id = $2;
        `, [invitationId, projectId]);

        if (rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Invitation not found",
            });
        }

        const inv = rows[0];
        const isProjectOwner = Number(inv.owner_id) === Number(userId);
        const isSender = Number(inv.sender_id) === Number(userId);
        const isAssignedMentor =
            MENTOR_ROLES.has(role) && (await isUserProjectMentor(projectId, userId));

        if (!isAdmin && !isProjectOwner && !isSender && !isAssignedMentor) {
            return res.status(403).json({
                success: false,
                message: "Only the project owner, assigned mentor, or invitation sender can cancel this invitation",
            });
        }

        await pool.query("DELETE FROM invitations WHERE id = $1 AND project_id = $2", [invitationId, projectId]);
        await logActivity({
            projectId,
            userId,
            action: "INVITATION_CANCELLED",
            description: `${req.user.name} cancelled the ${inv.role || "member"} invitation for ${inv.recipient_email} on "${inv.project_title}"`,
            entityType: "Invitation",
            entityId: invitationId,
        });
        invalidateAllCaches();

        return res.status(200).json({
            success: true,
            message: "Invitation removed successfully",
        });
    } catch (error) {
        next(error);
    }
};

// 3b. RE-SEND / RE-INVITE INVITATION (Resets token & 48-hour expiration window)
export const resendInvitation = async (req, res, next) => {
    try {
        const projectId = parsePositiveInt(req.params.projectId);
        const invitationId = parsePositiveInt(req.params.invitationId);
        const userId = req.user.id;
        const role = String(req.user.role || "").toLowerCase();
        const isAdmin = role === "admin" || role === "coordinator";

        if (!projectId || !invitationId) {
            return res.status(400).json({
                success: false,
                message: "Valid project ID and invitation ID are required",
            });
        }

        const { rows } = await pool.query(`
            SELECT i.id, i.project_id, i.recipient_email, i.recipient_id, i.role, p.owner_id, p.title as project_title
            FROM invitations i
            JOIN projects p ON i.project_id = p.id
            WHERE i.id = $1 AND i.project_id = $2;
        `, [invitationId, projectId]);

        if (rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Invitation not found",
            });
        }

        const inv = rows[0];
        const isProjectOwner = Number(inv.owner_id) === Number(userId);
        const isMentorActor = MENTOR_ROLES.has(role);
        const isAssignedMentor =
            isMentorActor && (await isUserProjectMentor(projectId, userId));

        if (!isAdmin && !isProjectOwner && !isAssignedMentor) {
            return res.status(403).json({
                success: false,
                message: "Only the project leader, assigned mentor, or an administrator can re-send invitations",
            });
        }

        const token = crypto.randomBytes(32).toString("hex");

        const updateRes = await pool.query(`
            UPDATE invitations
            SET token = $1,
                status = 'Pending',
                expires_at = NOW() + INTERVAL '48 hours',
                created_at = NOW()
            WHERE id = $2 AND project_id = $3
            RETURNING *;
        `, [token, invitationId, projectId]);

        const updated = updateRes.rows[0];

        if (inv.recipient_id) {
            await createNotification({
                userId: inv.recipient_id,
                title: "Team Invitation Renewed",
                message: `Your invitation to join project "${inv.project_title}" has been renewed with a fresh 48-hour link.`,
                type: "invitation",
                link: "/notifications",
                projectId,
                io: req.app?.get("io"),
            });
        }

        await logActivity({
            projectId,
            userId,
            action: "INVITATION_RESENT",
            description: `${req.user.name} renewed the invitation for ${inv.recipient_email} to join "${inv.project_title}" (fresh 48-hour window)`,
            entityType: "Invitation",
            entityId: invitationId,
        });

        invalidateAllCaches();

        const cleanBaseUrl = getBaseClientUrl(req);
        const invitationUrl = `${cleanBaseUrl}/team?invite=${token}`;

        if (inv.recipient_email) {
            sendInvitationEmail({
                to: inv.recipient_email,
                inviterName: req.user.name,
                inviterRole: isMentorActor ? "Faculty Mentor" : isAdmin ? "Administrator" : "Team Leader",
                projectName: inv.project_title,
                invitationUrl,
                role: String(inv.role || "member").toLowerCase() === "mentor"
                    ? "mentor"
                    : String(inv.role || "member").toLowerCase() === "leader"
                        ? "leader"
                        : "member",
            }).catch((mailErr) => {
                console.warn("[Resend Invite Email Notice]", mailErr.message);
            });
        }

        const { token: _omittedResendToken, ...safeUpdated } = updated || {};
        return res.status(200).json({
            success: true,
            message: "Invitation renewed! A fresh 48-hour link has been generated and emailed.",
            invitation: isMentorActor
                ? {
                    ...safeUpdated,
                    invitationUrl,
                    expiresAt: updated.expires_at,
                    status: "Pending",
                    isExpired: false,
                }
                : {
                    ...updated,
                    token,
                    invitationUrl,
                    expiresAt: updated.expires_at,
                    status: "Pending",
                    isExpired: false,
                },
        });
    } catch (error) {
        next(error);
    }
};

// 4. GET MY INVITATIONS
export const getMyInvitations = async (req, res, next) => {
    try {
        const userId = req.user.id;
        const userEmail = req.user.email;

        if (isDirector(req.user)) {
            return res.status(200).json({
                success: true,
                count: 0,
                invitations: [],
                data: [],
            });
        }

        // Auto-expire overdue invitations
        await pool.query(`
            UPDATE invitations
            SET status = 'Expired'
            WHERE status = 'Pending' AND expires_at IS NOT NULL AND expires_at <= NOW();
        `).catch(() => { });

        const { rows } = await pool.query(`
            SELECT i.*, p.title as project_name, p.owner_id,
                   m.mentor_id, m.mentor_name, m.mentor_email,
                   u.name as sender_name, u.email as sender_email, u.role as sender_role
            FROM invitations i
            JOIN projects p ON i.project_id = p.id
            JOIN users u ON i.sender_id = u.id
            LEFT JOIN LATERAL (
                SELECT mu.id AS mentor_id, mu.name AS mentor_name, mu.email AS mentor_email
                FROM project_mentors pmn
                JOIN users mu ON mu.id = pmn.user_id
                WHERE pmn.project_id = p.id
                ORDER BY pmn.created_at ASC, pmn.user_id ASC
                LIMIT 1
            ) m ON TRUE
            WHERE (
                i.recipient_id = $1
                OR (i.recipient_id IS NULL AND LOWER(i.recipient_email) = LOWER($2))
            )
              AND i.status = 'Pending'
              AND (i.expires_at IS NULL OR i.expires_at > NOW())
              AND (p.status IS NULL OR LOWER(TRIM(p.status)) != 'archived')
              AND (p.owner_id IS NULL OR p.owner_id != $1)
              AND NOT EXISTS (
                  SELECT 1 FROM project_members pm
                  WHERE pm.project_id = i.project_id AND pm.user_id = $1
              )
              AND (
                  LOWER(COALESCE(i.role, 'member')) != 'mentor'
                  OR NOT EXISTS (
                      SELECT 1 FROM project_mentors pmn
                      WHERE pmn.project_id = i.project_id AND pmn.user_id = $1
                  )
              )
              AND (
                  LOWER(COALESCE(i.role, 'member')) NOT IN ('leader', 'lead')
                  OR p.owner_id IS NULL
              )
            ORDER BY i.created_at DESC, i.id DESC;
        `, [userId, userEmail]);

        const formatted = rows.map((i) => ({
            id: i.id,
            _id: i.id,
            recipientId: i.recipient_id || null,
            project: {
                id: i.project_id,
                _id: i.project_id,
                name: i.project_name,
                title: i.project_name,
                mentor: i.mentor_id
                    ? { id: i.mentor_id, name: i.mentor_name || "Faculty Mentor", email: i.mentor_email || "" }
                    : null,
            },
            sender: {
                id: i.sender_id,
                _id: i.sender_id,
                name: i.sender_name,
                email: i.sender_email,
                role: i.sender_role || "",
            },
            role: String(i.role || "member").trim().toLowerCase(),
            status: i.status,
            expiresAt: i.expires_at,
            createdAt: i.created_at,
        }));

        return res.status(200).json({
            success: true,
            count: formatted.length,
            invitations: formatted,
            data: formatted,
        });
    } catch (error) {
        next(error);
    }
};

// 5. ACCEPT INVITATION
export const acceptInvitation = async (req, res, next) => {
    try {
        const invitationId = parsePositiveInt(req.params.invitationId);
        const userId = req.user.id;
        const userEmail = req.user.email;

        if (!invitationId) {
            return res.status(400).json({
                success: false,
                message: "Valid invitation ID is required",
            });
        }

        const { rows } = await pool.query(`
            SELECT * FROM invitations
            WHERE id = $1
        `, [invitationId]);

        if (rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Invitation not found",
            });
        }

        const invitation = rows[0];

        if (!isStrictRecipientMatch(invitation, req.user)) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. This invitation is strictly bound to another user account.",
            });
        }

        if (!canUserAcceptInvitationRole(invitation.role, req.user)) {
            return res.status(403).json({
                success: false,
                message: String(invitation.role || "").toLowerCase() === "mentor"
                    ? "Only an active Faculty Mentor can accept a mentor invitation"
                    : "Only the invited student account can accept a student team invitation",
            });
        }

        // 48-Hour Expiration Check
        const isExpired = invitation.status === "Expired" || (invitation.expires_at && new Date(invitation.expires_at) <= new Date());
        if (isExpired) {
            if (invitation.status !== "Expired") {
                await pool.query("UPDATE invitations SET status = 'Expired' WHERE id = $1", [invitation.id]);
            }
            return res.status(400).json({
                success: false,
                message: "This invitation has expired (valid for 48 hours). Please ask the team leader to resend your invite.",
                expired: true,
            });
        }

        if (invitation.status !== "Pending") {
            return res.status(400).json({
                success: false,
                message: `Invitation has already been ${invitation.status.toLowerCase()}`,
            });
        }

        // Mentor invitation acceptance -> officially assigns mentor in project_mentors
        if (String(invitation.role || "").toLowerCase() === "mentor") {
            if (!MENTOR_ROLES.has(String(req.user.role || "").toLowerCase()) || isDirector(req.user)) {
                return res.status(403).json({
                    success: false,
                    message: "Only an active Faculty Mentor can accept a mentor invitation",
                });
            }

            const client = await pool.connect();
            try {
                await client.query("BEGIN");
                const projRes = await client.query(
                    "SELECT id, title, owner_id FROM projects WHERE id = $1 FOR UPDATE;",
                    [invitation.project_id]
                );
                if (projRes.rows.length === 0) {
                    await client.query("ROLLBACK");
                    return res.status(404).json({ success: false, message: "Project no longer exists" });
                }
                const project = projRes.rows[0];

                await addProjectMentorRecord({
                    projectId: project.id,
                    mentorId: userId,
                    addedBy: invitation.sender_id,
                    client,
                });
                await client.query(
                    "UPDATE invitations SET status = 'Accepted', recipient_id = $1 WHERE id = $2;",
                    [userId, invitationId]
                );

                await logActivity({
                    projectId: project.id,
                    userId,
                    action: "MENTOR_INVITATION_ACCEPTED",
                    description: `${req.user.name} accepted the mentor invitation for "${project.title}"`,
                    entityType: "Project",
                    entityId: project.id,
                    client,
                });

                const membersRes = await client.query(
                    `SELECT DISTINCT uid FROM (
                        SELECT owner_id AS uid FROM projects WHERE id = $1 AND owner_id IS NOT NULL
                        UNION
                        SELECT user_id AS uid FROM project_members WHERE project_id = $1
                        UNION
                        SELECT user_id AS uid FROM project_mentors WHERE project_id = $1 AND user_id != $2
                    ) t;`,
                    [project.id, userId]
                );

                for (const m of membersRes.rows) {
                    await client.query(
                        `INSERT INTO notifications (user_id, title, message, type, is_read, created_at)
                         VALUES ($1, 'Mentor Assigned', $2, 'mentor_assignment', FALSE, NOW());`,
                        [m.uid, `${req.user.name} accepted the mentor invitation and is now mentoring "${project.title}".`]
                    );
                }

                await client.query("COMMIT");
            } catch (txErr) {
                await client.query("ROLLBACK");
                throw txErr;
            } finally {
                client.release();
            }

            invalidateAllCaches();

            return res.status(200).json({
                success: true,
                message: "Mentor invitation accepted. You are now an assigned mentor for this project.",
            });
        }

        const outcome = await acceptStudentInvitationRecord({
            invitation,
            user: req.user,
            req,
            viaLink: false,
        });

        return res.status(outcome.status).json({
            success: outcome.success,
            message: outcome.message,
            ...(outcome.projectId ? { projectId: outcome.projectId } : {}),
        });
    } catch (error) {
        next(error);
    }
};

// 6. REJECT INVITATION
export const rejectInvitation = async (req, res, next) => {
    try {
        const invitationId = parsePositiveInt(req.params.invitationId);

        if (!invitationId) {
            return res.status(400).json({
                success: false,
                message: "Valid invitation ID is required",
            });
        }

        const { rows } = await pool.query(`
            SELECT * FROM invitations
            WHERE id = $1
        `, [invitationId]);

        if (rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Invitation not found",
            });
        }

        const invitation = rows[0];

        if (!isStrictRecipientMatch(invitation, req.user)) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. This invitation is strictly bound to another user account.",
            });
        }

        if (!canUserAcceptInvitationRole(invitation.role, req.user)) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. You cannot decline an invitation issued for a different portal role.",
            });
        }

        if (invitation.status !== "Pending") {
            return res.status(400).json({
                success: false,
                message: `Invitation has already been ${invitation.status.toLowerCase()}`,
            });
        }

        await pool.query("UPDATE invitations SET status = 'Rejected' WHERE id = $1", [invitationId]);

        const isMentorInv = String(invitation.role || "").toLowerCase() === "mentor";
        const pRes = await pool.query("SELECT title FROM projects WHERE id = $1", [invitation.project_id]);
        const projectTitle = pRes.rows[0]?.title || "your project";

        await logActivity({
            projectId: invitation.project_id,
            userId: req.user.id,
            action: isMentorInv ? "MENTOR_INVITATION_REJECTED" : "INVITATION_REJECTED",
            description: `${req.user.name} declined the ${isMentorInv ? "mentor" : "team"} invitation for "${projectTitle}"`,
            entityType: "Invitation",
            entityId: invitationId,
        });

        if (invitation.sender_id && Number(invitation.sender_id) !== Number(req.user.id)) {
            await createNotification({
                userId: invitation.sender_id,
                title: isMentorInv ? "Mentor Invitation Declined" : "Team Invitation Declined",
                message: isMentorInv
                    ? `${req.user.name} declined the mentor invitation for "${projectTitle}". You can invite another mentor.`
                    : `${req.user.name} declined your invitation to join "${projectTitle}".`,
                type: isMentorInv ? "mentor_invitation" : "invitation",
                link: "/team",
                projectId: invitation.project_id,
                io: req.app?.get("io"),
            });
        }

        invalidateAllCaches();

        return res.status(200).json({
            success: true,
            message: "Invitation rejected",
        });
    } catch (error) {
        next(error);
    }
};

// 6b. ACCEPT INVITATION BY TOKEN (Used for invite links: /team?invite=<token>)
export const acceptInvitationByToken = async (req, res, next) => {
    try {
        const userId = req.user.id;
        const { token } = req.body;

        if (!token || typeof token !== "string" || !token.trim()) {
            return res.status(400).json({
                success: false,
                message: "Valid invitation token is required",
            });
        }

        const cleanToken = token.trim();

        const { rows } = await pool.query(`
            SELECT i.*, p.title as project_title, p.owner_id
            FROM invitations i
            JOIN projects p ON i.project_id = p.id
            WHERE i.token = $1;
        `, [cleanToken]);

        if (rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Invalid invitation link",
            });
        }

        const invitation = rows[0];

        // 1. Strict target-binding check BEFORE leaking invitation status or projectId
        if (!isStrictRecipientMatch(invitation, req.user)) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. This invitation link was issued to a different registered account.",
            });
        }

        // 2. Role safety check
        if (!canUserAcceptInvitationRole(invitation.role, req.user)) {
            return res.status(403).json({
                success: false,
                message: String(invitation.role || "").toLowerCase() === "mentor"
                    ? "Only an active Faculty Mentor can accept a mentor invitation"
                    : "Only the invited student account can accept this team invitation link.",
            });
        }

        // 3. 48-Hour Expiration Check
        const isExpired = invitation.status === "Expired" || (invitation.expires_at && new Date(invitation.expires_at) <= new Date());
        if (isExpired) {
            if (invitation.status !== "Expired") {
                await pool.query("UPDATE invitations SET status = 'Expired' WHERE id = $1", [invitation.id]);
            }
            return res.status(400).json({
                success: false,
                message: "This invitation link has expired (valid for 48 hours). Please ask the team leader or mentor to resend your invite.",
                expired: true,
            });
        }

        if (invitation.status === "Rejected") {
            return res.status(400).json({
                success: false,
                message: "This invitation was declined. Please ask your team leader or mentor to re-send a fresh invite.",
            });
        }

        if (invitation.status === "Accepted") {
            return res.status(200).json({
                success: true,
                message: "This invitation has already been accepted.",
                projectId: invitation.project_id,
            });
        }

        // Branch A: Mentor invitation acceptance via link -> officially assigns mentor in project_mentors
        if (String(invitation.role || "").toLowerCase() === "mentor") {
            if (!MENTOR_ROLES.has(String(req.user.role || "").toLowerCase()) || isDirector(req.user)) {
                return res.status(403).json({
                    success: false,
                    message: "Only an active Faculty Mentor can accept a mentor invitation",
                });
            }

            const client = await pool.connect();
            try {
                await client.query("BEGIN");
                const projRes = await client.query(
                    "SELECT id, title, owner_id FROM projects WHERE id = $1 FOR UPDATE;",
                    [invitation.project_id]
                );
                if (projRes.rows.length === 0) {
                    await client.query("ROLLBACK");
                    return res.status(404).json({ success: false, message: "Project no longer exists" });
                }
                const project = projRes.rows[0];

                await addProjectMentorRecord({
                    projectId: project.id,
                    mentorId: userId,
                    addedBy: invitation.sender_id,
                    client,
                });
                await client.query(
                    "UPDATE invitations SET status = 'Accepted', recipient_id = $1 WHERE id = $2;",
                    [userId, invitation.id]
                );

                await logActivity({
                    projectId: project.id,
                    userId,
                    action: "MENTOR_INVITATION_ACCEPTED",
                    description: `${req.user.name} accepted the mentor invitation for "${project.title}" via invite link`,
                    entityType: "Project",
                    entityId: project.id,
                    client,
                });

                const membersRes = await client.query(
                    `SELECT DISTINCT uid FROM (
                        SELECT owner_id AS uid FROM projects WHERE id = $1 AND owner_id IS NOT NULL
                        UNION
                        SELECT user_id AS uid FROM project_members WHERE project_id = $1
                        UNION
                        SELECT user_id AS uid FROM project_mentors WHERE project_id = $1 AND user_id != $2
                    ) t;`,
                    [project.id, userId]
                );

                for (const m of membersRes.rows) {
                    await client.query(
                        `INSERT INTO notifications (user_id, title, message, type, is_read, created_at)
                         VALUES ($1, 'Mentor Assigned', $2, 'mentor_assignment', FALSE, NOW());`,
                        [m.uid, `${req.user.name} accepted the mentor invitation and is now mentoring "${project.title}".`]
                    );
                }

                await client.query("COMMIT");
            } catch (txErr) {
                await client.query("ROLLBACK");
                throw txErr;
            } finally {
                client.release();
            }

            invalidateAllCaches();

            return res.status(200).json({
                success: true,
                message: "Mentor invitation accepted. You are now an assigned mentor for this project.",
                projectId: invitation.project_id,
            });
        }

        // Branch B: Standard student member / Team Leader invitation acceptance via link
        const outcome = await acceptStudentInvitationRecord({
            invitation,
            user: req.user,
            req,
            viaLink: true,
        });

        return res.status(outcome.status).json({
            success: outcome.success,
            message: outcome.message,
            ...(outcome.projectId ? { projectId: outcome.projectId } : {}),
        });
    } catch (error) {
        next(error);
    }
};

// 7. REMOVE TEAM MEMBER (Admin removes immediately; Team Leader submits Mentor Approval Request)
export const removeTeamMember = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const projectId = parsePositiveInt(req.params.projectId);
        const memberId = parsePositiveInt(req.params.memberId);
        const userId = req.user.id;
        const role = String(req.user.role || "").toLowerCase();
        const isAdmin = role === "admin" || role === "coordinator";
        const reason = String(req.body?.reason || req.query?.reason || "").trim().slice(0, 500);

        if (!projectId || !memberId) {
            return res.status(400).json({
                success: false,
                message: "Valid project ID and member ID are required",
            });
        }

        const projRes = await pool.query("SELECT * FROM projects WHERE id = $1", [projectId]);
        if (projRes.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Project not found",
            });
        }

        const project = projRes.rows[0];
        let isLeader = Number(project.owner_id) === Number(userId);
        if (!isLeader && !isAdmin) {
            const leaderCheck = await pool.query(
                "SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2 AND LOWER(role) = 'leader';",
                [projectId, userId]
            );
            isLeader = leaderCheck.rows.length > 0;
        }

        if (role === "mentor" || role === "faculty" || (!isAdmin && !isLeader)) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. Only the current Team Leader or an Administrator can initiate member removal.",
            });
        }

        if (Number(project.owner_id) === Number(memberId)) {
            return res.status(400).json({
                success: false,
                message: "Cannot remove the project owner from the team",
            });
        }

        const memberRes = await pool.query(
            `SELECT u.id, u.name, u.email, u.roll_no
             FROM project_members pm
             JOIN users u ON u.id = pm.user_id
             WHERE pm.project_id = $1 AND pm.user_id = $2;`,
            [projectId, memberId]
        );
        if (memberRes.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Student is not currently a member of this project",
            });
        }
        const targetMember = memberRes.rows[0];

        // Student / Team Leader MUST obtain Faculty Mentor approval when at least one active mentor is assigned;
        // if NO active mentor exists on the project, Team Leader can remove the student directly.
        if (!isAdmin) {
            const mentorIds = await getProjectMentorIds(projectId);
            if (mentorIds.length > 0) {
                const existingReqRes = await pool.query(
                `SELECT r.*, p.title AS project_title,
                        tu.name AS target_name, tu.email AS target_email, tu.roll_no AS target_roll_no,
                        ru.name AS requester_name, ru.email AS requester_email
                 FROM member_removal_requests r
                 LEFT JOIN projects p ON p.id = r.project_id
                 LEFT JOIN users tu ON tu.id = r.target_user_id
                 LEFT JOIN users ru ON ru.id = r.requested_by
                 WHERE r.project_id = $1 AND r.target_user_id = $2 AND r.status = 'Pending'
                 ORDER BY r.created_at DESC
                 LIMIT 1;`,
                [projectId, memberId]
            );

            if (existingReqRes.rows.length > 0) {
                return res.status(200).json({
                    success: true,
                    pendingApproval: true,
                    alreadyPending: true,
                    request: formatRemovalRequestRow(existingReqRes.rows[0]),
                    message: `A removal request for ${targetMember.name} is already pending Faculty Mentor approval.`,
                });
            }

            const insertRes = await pool.query(
                `INSERT INTO member_removal_requests (project_id, target_user_id, requested_by, reason, status, created_at)
                 VALUES ($1, $2, $3, $4, 'Pending', NOW())
                 RETURNING *;`,
                [projectId, memberId, userId, reason || null]
            );
            const createdRow = insertRes.rows[0];

            const notifTitle = "Member Removal Permission Request";
            const notifMessage = `${req.user.name} requested permission to remove ${targetMember.name} from "${project.title}".${reason ? ` Reason: ${reason}` : ""} Review this request in Mentor Portal.`;

            const io = req.app.get("io");
            for (const mentorId of mentorIds) {
                const notifRes = await pool.query(
                    `INSERT INTO notifications (user_id, title, message, type, is_read, created_at)
                     VALUES ($1, $2, $3, 'removal_request', FALSE, NOW())
                     RETURNING id, title, message, type, is_read, created_at;`,
                    [mentorId, notifTitle, notifMessage]
                );
                if (io) {
                    if (notifRes.rows[0]) {
                        io.to(`user:${mentorId}`).emit("notification:new", {
                            id: notifRes.rows[0].id,
                            _id: notifRes.rows[0].id,
                            title: notifRes.rows[0].title,
                            message: notifRes.rows[0].message,
                            type: notifRes.rows[0].type,
                            project: projectId,
                            isRead: false,
                            createdAt: notifRes.rows[0].created_at,
                        });
                    }
                    io.to(`user:${mentorId}`).emit("collabx_team_updated", {
                        projectId,
                        memberId,
                        action: "removal_requested",
                    });
                }
            }

            await logActivity({
                projectId,
                userId,
                action: "MEMBER_REMOVAL_REQUESTED",
                description: `${req.user.name} requested mentor permission to remove ${targetMember.name} from "${project.title}"`,
                entityType: "Team",
                entityId: createdRow.id,
                metadata: { targetUserId: memberId, targetUserName: targetMember.name, reason: reason || null },
            });

            invalidateAllCaches();
            if (io) {
                io.to(`project_${projectId}_official`).emit("collabx_team_updated", {
                    projectId,
                    memberId,
                    action: "removal_requested",
                });
            }

                return res.status(202).json({
                    success: true,
                    pendingApproval: true,
                    request: formatRemovalRequestRow({
                        ...createdRow,
                        project_title: project.title,
                        target_name: targetMember.name,
                        target_email: targetMember.email,
                        target_roll_no: targetMember.roll_no,
                        requester_name: req.user.name,
                        requester_email: req.user.email,
                    }),
                    message: `Removal request for ${targetMember.name} sent to project mentor(s). The student will only be removed after mentor approval.`,
                });
            }
        }

        const client = await pool.connect();
        try {
            await client.query("BEGIN;");

            await client.query(
                "DELETE FROM project_members WHERE project_id = $1 AND user_id = $2",
                [projectId, memberId]
            );

            await client.query(
                `UPDATE member_removal_requests
                 SET status = 'Approved', decided_by = $3, decided_at = NOW()
                 WHERE project_id = $1 AND target_user_id = $2 AND status = 'Pending';`,
                [projectId, memberId, userId]
            );

            // Explicitly unassign any tasks belonging to this project assigned to the removed member inside same transaction
            await client.query(
                "UPDATE tasks SET assigned_to = NULL, updated_at = NOW() WHERE project_id = $1 AND assigned_to = $2;",
                [projectId, memberId]
            );

            await client.query("COMMIT;");
        } catch (txErr) {
            await client.query("ROLLBACK;");
            throw txErr;
        } finally {
            client.release();
        }

        await logActivity({
            projectId,
            userId,
            action: "MEMBER_REMOVED",
            description: `${isAdmin ? "Admin" : "Team Leader"} ${req.user.name} removed ${targetMember.name} from "${project.title}"`,
            entityType: "Team",
            entityId: memberId,
            metadata: { targetUserId: memberId, targetUserName: targetMember.name },
        });

        const io = req.app.get("io");
        await createNotification({
            userId: memberId,
            title: "Removed from Project",
            message: `${req.user.name} removed you from "${project.title}".`,
            type: "team_removal",
            link: "/projects",
            projectId,
            io,
        });

        invalidateAllCaches();
        evictUserFromProjectRooms(req, projectId, memberId);

        if (io) {
            io.to(`user:${memberId}`).emit("collabx_tasks_updated", { projectId, memberId, action: "removed" });
            io.to(`user:${memberId}`).emit("collabx_projects_updated", { projectId, memberId, action: "removed" });
            io.to(`user:${memberId}`).emit("collabx_team_updated", { projectId, memberId, action: "removed" });
            io.to(`project_${projectId}_official`).emit("collabx_tasks_updated", { projectId, memberId, action: "unassigned" });
            io.to(`project_${projectId}_official`).emit("collabx_team_updated", { projectId, memberId });
        }

        return res.status(200).json({
            success: true,
            message: "Team member removed successfully",
        });
    } catch (error) {
        next(error);
    }
};

// 7a. CANCEL PENDING MEMBER REMOVAL REQUEST (Leader or Admin)
export const cancelRemovalRequest = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const projectId = parsePositiveInt(req.params.projectId);
        const requestId = parsePositiveInt(req.params.requestId);
        const userId = req.user.id;
        const role = String(req.user.role || "").toLowerCase();
        const isAdmin = role === "admin" || role === "coordinator";

        if (!projectId || !requestId) {
            return res.status(400).json({ success: false, message: "Valid projectId and requestId are required" });
        }

        const reqRes = await pool.query(
            `SELECT r.*, p.title AS project_title, p.owner_id, tu.name AS target_name
             FROM member_removal_requests r
             JOIN projects p ON p.id = r.project_id
             LEFT JOIN users tu ON tu.id = r.target_user_id
             WHERE r.id = $1 AND r.project_id = $2;`,
            [requestId, projectId]
        );
        if (reqRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Removal request not found" });
        }

        const row = reqRes.rows[0];
        if (!isAdmin && Number(row.owner_id) !== Number(userId) && Number(row.requested_by) !== Number(userId)) {
            return res.status(403).json({ success: false, message: "Forbidden. Only the Team Leader or Admin can cancel this request." });
        }

        if (row.status !== "Pending") {
            return res.status(400).json({ success: false, message: `Request is already ${row.status.toLowerCase()}.` });
        }

        await pool.query(
            "UPDATE member_removal_requests SET status = 'Cancelled', decided_by = $1, decided_at = NOW() WHERE id = $2;",
            [userId, requestId]
        );

        await logActivity({
            projectId,
            userId,
            action: "MEMBER_REMOVAL_CANCELLED",
            description: `${req.user.name} cancelled the removal request for ${row.target_name || "member"} in "${row.project_title}"`,
            entityType: "Team",
            entityId: requestId,
        });

        invalidateAllCaches();
        const io = req.app.get("io");
        if (io) {
            io.to(`project_${projectId}_official`).emit("collabx_team_updated", { projectId, action: "removal_cancelled" });
        }

        return res.status(200).json({
            success: true,
            message: "Member removal request cancelled.",
        });
    } catch (error) {
        next(error);
    }
};

// 7b. REMOVE PROJECT MENTOR (Strictly Admin only — students cannot remove mentors)
export const removeProjectMentor = async (req, res, next) => {
    try {
        const projectId = parsePositiveInt(req.params.projectId);
        const requestedMentorId = parsePositiveInt(req.params.mentorId || req.body?.mentorId || req.query?.mentorId);
        const userId = req.user.id;
        const role = String(req.user.role || "").toLowerCase();
        const isAdmin = role === "admin" || role === "coordinator";

        if (!projectId) {
            return res.status(400).json({
                success: false,
                message: "Valid project ID is required",
            });
        }

        if (!isAdmin) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. Only an Administrator can remove a Faculty Mentor from a project.",
            });
        }

        const projRes = await pool.query(
            `SELECT p.*
             FROM projects p
             WHERE p.id = $1`,
            [projectId]
        );

        if (projRes.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Project not found",
            });
        }

        const project = projRes.rows[0];
        const projectMentors = await getProjectMentors(projectId);
        const targetMentor = requestedMentorId
            ? projectMentors.find((m) => Number(m.id) === Number(requestedMentorId))
            : projectMentors[0] || null;

        if (!targetMentor) {
            return res.status(400).json({
                success: false,
                message: requestedMentorId
                    ? "Selected mentor is not assigned to this project"
                    : "This project does not have an assigned mentor to remove",
            });
        }

        const removedMentorId = Number(targetMentor.id);
        const removedMentorName = targetMentor.name || "Faculty Mentor";

        const client = await pool.connect();
        try {
            await client.query("BEGIN;");

            await removeProjectMentorRecord({
                projectId,
                mentorId: removedMentorId,
                client,
            });

            // Explicitly unassign any tasks belonging to this project assigned to the removed mentor
            await client.query(
                "UPDATE tasks SET assigned_to = NULL, updated_at = NOW() WHERE project_id = $1 AND assigned_to = $2;",
                [projectId, removedMentorId]
            );

            // Cancel any pending mentor invitations for the removed mentor on this project
            await client.query(
                "UPDATE invitations SET status = 'Rejected' WHERE project_id = $1 AND role = 'mentor' AND status = 'Pending' AND recipient_id = $2;",
                [projectId, removedMentorId]
            );

            await client.query("COMMIT;");
        } catch (txErr) {
            await client.query("ROLLBACK;");
            throw txErr;
        } finally {
            client.release();
        }

        // Evict previous mentor from real-time project rooms
        evictUserFromProjectRooms(req, projectId, removedMentorId);

        // Send notification to the removed mentor
        const notifRes = await pool.query(
            `INSERT INTO notifications (user_id, title, message, type, is_read, created_at)
             VALUES ($1, 'Mentor Unassigned', $2, 'mentor_unassigned', FALSE, NOW())
             RETURNING id, title, message, type, is_read, created_at;`,
            [
                removedMentorId,
                `You have been unassigned as Faculty Mentor from project "${project.title}".`,
            ]
        );

        const io = req.app.get("io");
        if (io && notifRes.rows[0]) {
            io.to(`user:${removedMentorId}`).emit("notification:new", {
                id: notifRes.rows[0].id,
                _id: notifRes.rows[0].id,
                title: notifRes.rows[0].title,
                message: notifRes.rows[0].message,
                type: notifRes.rows[0].type,
                project: projectId,
                isRead: false,
                createdAt: notifRes.rows[0].created_at,
            });
        }

        // Notify team members that mentor was removed
        const membersRes = await pool.query(
            `SELECT DISTINCT uid FROM (
                SELECT owner_id AS uid FROM projects WHERE id = $1 AND owner_id IS NOT NULL
                UNION
                SELECT user_id AS uid FROM project_members WHERE project_id = $1
            ) t WHERE uid != $2;`,
            [projectId, userId]
        );

        for (const m of membersRes.rows) {
            const teamNotif = await pool.query(
                `INSERT INTO notifications (user_id, title, message, type, is_read, created_at)
                 VALUES ($1, 'Mentor Removed', $2, 'mentor_removed', FALSE, NOW())
                 RETURNING id, title, message, type, is_read, created_at;`,
                [
                    m.uid,
                    `${req.user.name} removed Faculty Mentor ${removedMentorName} from "${project.title}".`,
                ]
            );
            if (io && teamNotif.rows[0]) {
                io.to(`user:${m.uid}`).emit("notification:new", {
                    id: teamNotif.rows[0].id,
                    _id: teamNotif.rows[0].id,
                    title: teamNotif.rows[0].title,
                    message: teamNotif.rows[0].message,
                    type: teamNotif.rows[0].type,
                    project: projectId,
                    isRead: false,
                    createdAt: teamNotif.rows[0].created_at,
                });
            }
        }

        await logActivity({
            projectId,
            userId,
            action: "MENTOR_REMOVED",
            description: `${req.user.name} removed Faculty Mentor ${removedMentorName} from "${project.title}"`,
            entityType: "Project",
            entityId: projectId,
            metadata: { previousMentorId: removedMentorId, previousMentorName: removedMentorName },
        });

        invalidateAllCaches();

        if (io) {
            io.to(`user:${removedMentorId}`).emit("collabx_tasks_updated", { projectId, mentorId: removedMentorId, action: "mentor_removed" });
            io.to(`user:${removedMentorId}`).emit("collabx_projects_updated", { projectId, mentorId: removedMentorId, action: "mentor_removed" });
            io.to(`user:${removedMentorId}`).emit("collabx_team_updated", { projectId, mentorId: removedMentorId, action: "mentor_removed" });
            io.to(`project_${projectId}_official`).emit("collabx_tasks_updated", { projectId, action: "mentor_removed" });
            io.to(`project_${projectId}_official`).emit("collabx_team_updated", { projectId, action: "mentor_removed" });
        }

        return res.status(200).json({
            success: true,
            message: `Faculty Mentor ${removedMentorName} has been removed from "${project.title}".`,
        });
    } catch (error) {
        next(error);
    }
};

// 8. LEAVE PROJECT
export const leaveProject = async (req, res, next) => {
    try {
        const projectId = parsePositiveInt(req.params.projectId);
        const userId = req.user.id;

        if (!projectId) {
            return res.status(400).json({
                success: false,
                message: "Valid project ID is required",
            });
        }

        const projRes = await pool.query("SELECT * FROM projects WHERE id = $1", [projectId]);
        if (projRes.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Project not found",
            });
        }

        if (Number(projRes.rows[0].owner_id) === Number(userId)) {
            return res.status(400).json({
                success: false,
                message: "Project owner cannot leave the project without transferring ownership first",
            });
        }

        const client = await pool.connect();
        try {
            await client.query("BEGIN;");

            await client.query(
                "DELETE FROM project_members WHERE project_id = $1 AND user_id = $2",
                [projectId, userId]
            );

            await client.query(
                `UPDATE member_removal_requests
                 SET status = 'Approved', decided_by = $3, decision_note = COALESCE(decision_note, 'Student left project voluntarily'), decided_at = NOW()
                 WHERE project_id = $1 AND target_user_id = $2 AND status = 'Pending';`,
                [projectId, userId, userId]
            );

            await client.query(
                `UPDATE invitations
                 SET status = 'Rejected'
                 WHERE project_id = $1 AND recipient_id = $2 AND status = 'Pending' AND LOWER(COALESCE(role, 'member')) != 'mentor';`,
                [projectId, userId]
            );

            // Explicitly unassign any tasks belonging to this project assigned to the departing member inside same transaction
            await client.query(
                "UPDATE tasks SET assigned_to = NULL, updated_at = NOW() WHERE project_id = $1 AND assigned_to = $2;",
                [projectId, userId]
            );

            await client.query("COMMIT;");
        } catch (txErr) {
            await client.query("ROLLBACK;");
            throw txErr;
        } finally {
            client.release();
        }

        await logActivity({
            projectId,
            userId,
            action: "MEMBER_LEFT",
            description: `${req.user.name} left project "${projRes.rows[0].title}" voluntarily`,
            entityType: "Team",
            entityId: projectId,
            metadata: { userId, projectId },
        });

        const io = req.app.get("io");
        const ownerId = projRes.rows[0]?.owner_id ? Number(projRes.rows[0].owner_id) : null;
        if (ownerId && ownerId !== Number(userId)) {
            await createNotification({
                userId: ownerId,
                title: "Team Member Left",
                message: `${req.user.name} left your project "${projRes.rows[0].title}".`,
                type: "team_update",
                link: "/team",
                projectId,
                io,
            });
        }

        invalidateAllCaches();
        evictUserFromProjectRooms(req, projectId, userId);

        if (io) {
            io.to(`user:${userId}`).emit("collabx_tasks_updated", { projectId, userId, action: "left" });
            io.to(`user:${userId}`).emit("collabx_projects_updated", { projectId, userId, action: "left" });
            io.to(`user:${userId}`).emit("collabx_team_updated", { projectId, userId, action: "left" });
            io.to(`project_${projectId}_official`).emit("collabx_tasks_updated", { projectId, userId, action: "unassigned" });
            io.to(`project_${projectId}_official`).emit("collabx_team_updated", { projectId, userId });
        }

        return res.status(200).json({
            success: true,
            message: "You have left the project",
        });
    } catch (error) {
        next(error);
    }
};

// 9. TRANSFER OWNERSHIP / REASSIGN TEAM LEADER
export const transferOwnership = async (req, res, next) => {
    try {
        const projectId = parsePositiveInt(req.params.projectId);
        const targetUserId = extractTargetLeaderId(req.body);

        if (!projectId || !targetUserId) {
            return res.status(400).json({
                success: false,
                message: "Valid project ID and target student ID are required",
            });
        }

        const result = await reassignProjectTeamLeader({
            projectId,
            targetUserId,
            actor: req.user,
            io: req.app?.get("io"),
            req,
            requireAssignedMentorOnly: false,
        });

        if (!result.success) {
            return res.status(result.status || 400).json({
                success: false,
                message: result.message,
            });
        }

        return res.status(200).json({
            success: true,
            message: result.message,
            project: result.project,
            teamLeader: result.teamLeader,
            previousLeaderId: result.previousLeaderId,
        });
    } catch (error) {
        next(error);
    }
};
