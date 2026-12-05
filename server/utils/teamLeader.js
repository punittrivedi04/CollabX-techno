import pool from "../config/db.js";
import { parsePositiveInt } from "./formatters.js";
import { invalidateAllCaches } from "./microCache.js";
import logActivity from "./activityLogger.js";
import { getEffectiveRole } from "../middleware/auth.middleware.js";
import { isDirector } from "../middleware/directorGuard.js";
import { isUserProjectMentor } from "./projectMentors.js";

/**
 * Resolve and validate a target Team Leader ID from common request body field names.
 */
export const extractTargetLeaderId = (body = {}) => {
    if (!body || typeof body !== "object" || Array.isArray(body)) return null;
    const raw =
        body.newLeaderId ??
        body.newOwnerId ??
        body.teamLeaderId ??
        body.leaderId ??
        body.studentId ??
        body.userId ??
        body.new_leader_id ??
        body.new_owner_id;
    return parsePositiveInt(raw);
};

/**
 * Transactionally reassign Team Leader (projects.owner_id) to another active student
 * member of the project while preserving the previous Team Leader as a regular member.
 */
export const reassignProjectTeamLeader = async ({
    projectId,
    targetUserId,
    actor,
    io = null,
    req = null,
    requireAssignedMentorOnly = false,
    allowDirectStudentEnrollment = false,
}) => {
    const parsedProjectId = parsePositiveInt(projectId);
    const parsedTargetId = parsePositiveInt(targetUserId);

    if (!parsedProjectId || !parsedTargetId) {
        return {
            success: false,
            status: 400,
            message: "Valid project ID and target student ID are required.",
        };
    }

    if (!actor || isDirector(actor) || getEffectiveRole(actor) === "director") {
        return {
            success: false,
            status: 403,
            message: "Director operates in read-only executive mode. Team leadership changes are not permitted.",
        };
    }

    const actorId = Number(actor.id);
    const actorRole = getEffectiveRole(actor);
    const isAdmin = actorRole === "admin";
    const isMentorActor = actorRole === "mentor";

    const client = await pool.connect();
    let inTransaction = false;

    try {
        await client.query("BEGIN");
        inTransaction = true;

        const projRes = await client.query(
            "SELECT id, title, owner_id, status FROM projects WHERE id = $1 FOR UPDATE;",
            [parsedProjectId]
        );

        if (projRes.rows.length === 0) {
            await client.query("ROLLBACK");
            inTransaction = false;
            return { success: false, status: 404, message: "Project not found." };
        }

        const project = projRes.rows[0];
        if (!isAdmin && String(project.status || "").trim().toLowerCase() === "archived") {
            await client.query("ROLLBACK");
            inTransaction = false;
            return { success: false, status: 404, message: "Project not found." };
        }

        const isAssignedMentor =
            isMentorActor && (await isUserProjectMentor(parsedProjectId, actorId, client));
        const isCurrentOwner = project.owner_id && Number(project.owner_id) === actorId;

        if (requireAssignedMentorOnly) {
            if (!isAssignedMentor) {
                await client.query("ROLLBACK");
                inTransaction = false;
                return {
                    success: false,
                    status: 403,
                    message: "Forbidden. You are not the assigned Faculty Mentor for this team.",
                };
            }
        } else if (!isAdmin && !isCurrentOwner && !isAssignedMentor) {
            await client.query("ROLLBACK");
            inTransaction = false;
            return {
                success: false,
                status: 403,
                message: "Forbidden. Only the Assigned Mentor, current Team Leader, or an Administrator can reassign team leadership.",
            };
        }

        const previousLeaderId = project.owner_id ? Number(project.owner_id) : null;
        if (previousLeaderId && previousLeaderId === parsedTargetId) {
            await client.query("ROLLBACK");
            inTransaction = false;
            return {
                success: false,
                status: 400,
                message: "Selected student is already the Team Leader of this project.",
            };
        }

        // Target user must be an active, verified student (already in squad unless admin direct enrollment is enabled)
        const allowDirect = Boolean(allowDirectStudentEnrollment && isAdmin);
        const memberRes = allowDirect
            ? await client.query(
                  `SELECT u.id, u.name, u.email, u.roll_no, u.role, u.is_active, u.is_verified
                   FROM users u
                   WHERE u.id = $1;`,
                  [parsedTargetId]
              )
            : await client.query(
                  `SELECT u.id, u.name, u.email, u.roll_no, u.role, u.is_active, u.is_verified
                   FROM project_members pm
                   JOIN users u ON pm.user_id = u.id
                   WHERE pm.project_id = $1 AND pm.user_id = $2
                   FOR UPDATE OF pm;`,
                  [parsedProjectId, parsedTargetId]
              );

        if (memberRes.rows.length === 0) {
            await client.query("ROLLBACK");
            inTransaction = false;
            return {
                success: false,
                status: allowDirect ? 404 : 400,
                message: allowDirect
                    ? "Selected user was not found."
                    : "Team Leader can only be reassigned to an existing student member on this project.",
            };
        }

        const newLeader = memberRes.rows[0];
        const targetRole = String(newLeader.role || "student").toLowerCase().trim();
        if (targetRole !== "student") {
            await client.query("ROLLBACK");
            inTransaction = false;
            return {
                success: false,
                status: 400,
                message:
                    targetRole === "mentor" || targetRole === "faculty"
                        ? "A Faculty Mentor cannot be assigned as Team Leader. Team Leader must be a student."
                        : "Only student accounts can be assigned as Team Leader.",
            };
        }

        if (!newLeader.is_active || newLeader.is_verified === false) {
            await client.query("ROLLBACK");
            inTransaction = false;
            return {
                success: false,
                status: 400,
                message: "Selected user must be an active, verified student account.",
            };
        }

        let previousLeader = null;
        if (previousLeaderId && previousLeaderId !== parsedTargetId) {
            const prevUserRes = await client.query(
                "SELECT id, name, email, role, is_active FROM users WHERE id = $1;",
                [previousLeaderId]
            );
            previousLeader = prevUserRes.rows[0] || null;

            // Keep previous leader on the team as a regular member if they are still an active student
            if (
                previousLeader &&
                previousLeader.is_active &&
                String(previousLeader.role || "student").toLowerCase().trim() === "student"
            ) {
                await client.query(
                    `INSERT INTO project_members (project_id, user_id, role)
                     VALUES ($1, $2, 'member')
                     ON CONFLICT (project_id, user_id) DO UPDATE SET role = 'member';`,
                    [parsedProjectId, previousLeaderId]
                );
            }
        }

        // Normalize any stale 'leader' role markers in project_members and promote target in projects.owner_id
        await client.query(
            `UPDATE project_members
             SET role = 'member'
             WHERE project_id = $1 AND user_id != $2 AND LOWER(TRIM(COALESCE(role, ''))) = 'leader';`,
            [parsedProjectId, parsedTargetId]
        );

        await client.query(
            "DELETE FROM project_members WHERE project_id = $1 AND user_id = $2;",
            [parsedProjectId, parsedTargetId]
        );

        await client.query(
            "UPDATE projects SET owner_id = $1, updated_at = NOW() WHERE id = $2;",
            [parsedTargetId, parsedProjectId]
        );

        // Close any stale pending/expired invites for active members involved and supersede competing pending leader invites
        const activeIdsToClear = [parsedTargetId, ...(previousLeaderId ? [previousLeaderId] : [])];
        await client.query(
            `UPDATE invitations
             SET status = 'Accepted', recipient_id = COALESCE(recipient_id, $2)
             WHERE project_id = $1
               AND recipient_id = ANY($3::int[])
               AND status IN ('Pending', 'Expired')
               AND LOWER(COALESCE(role, 'member')) != 'mentor';`,
            [parsedProjectId, parsedTargetId, activeIdsToClear]
        );
        await client.query(
            `UPDATE invitations
             SET status = 'Rejected'
             WHERE project_id = $1
               AND LOWER(COALESCE(role, 'member')) IN ('leader', 'lead')
               AND status = 'Pending';`,
            [parsedProjectId]
        );

        const actorPrefix = isMentorActor
            ? `Mentor ${actor.name}`
            : isAdmin
                ? `Admin ${actor.name}`
                : actor.name;
        const fromLabel = previousLeader?.name ? ` from ${previousLeader.name}` : "";

        await logActivity({
            projectId: parsedProjectId,
            userId: actorId,
            action: "TEAM_LEADER_CHANGED",
            description: `${actorPrefix} reassigned Team Leader of "${project.title}"${fromLabel} to ${newLeader.name}`,
            entityType: "Project",
            entityId: parsedProjectId,
            metadata: {
                previousLeaderId,
                newLeaderId: newLeader.id,
                changedById: actorId,
                changedByRole: actorRole,
            },
            client,
        });

        const notificationsToEmit = [];

        if (newLeader.id !== actorId) {
            const { rows: newNotifRows } = await client.query(
                `INSERT INTO notifications (user_id, title, message, type, is_read, created_at)
                 VALUES ($1, 'Assigned as Team Leader', $2, 'team_leader_changed', FALSE, NOW())
                 RETURNING id, user_id, title, message, type, is_read, created_at;`,
                [
                    newLeader.id,
                    `${actorPrefix} assigned you as Team Leader for "${project.title}".`,
                ]
            );
            if (newNotifRows[0]) notificationsToEmit.push(newNotifRows[0]);
        }

        if (previousLeader && previousLeader.id !== actorId && previousLeader.id !== newLeader.id) {
            const { rows: prevNotifRows } = await client.query(
                `INSERT INTO notifications (user_id, title, message, type, is_read, created_at)
                 VALUES ($1, 'Team Leader Updated', $2, 'team_leader_changed', FALSE, NOW())
                 RETURNING id, user_id, title, message, type, is_read, created_at;`,
                [
                    previousLeader.id,
                    `${actorPrefix} reassigned Team Leader of "${project.title}" to ${newLeader.name}. You remain a squad member.`,
                ]
            );
            if (prevNotifRows[0]) notificationsToEmit.push(prevNotifRows[0]);
        }

        await client.query("COMMIT");
        inTransaction = false;

        invalidateAllCaches();

        if (io) {
            for (const n of notificationsToEmit) {
                io.to(`user:${n.user_id}`).emit("notification:new", {
                    id: n.id,
                    _id: n.id,
                    title: n.title,
                    message: n.message,
                    type: n.type,
                    project: parsedProjectId,
                    isRead: false,
                    createdAt: n.created_at,
                });
            }

            const eventPayload = {
                projectId: parsedProjectId,
                newLeaderId: newLeader.id,
                previousLeaderId,
                action: "leader_changed",
            };
            io.to(`project_${parsedProjectId}_official`).emit("collabx_team_updated", eventPayload);
            io.to(`project_${parsedProjectId}_official`).emit("collabx_projects_updated", eventPayload);
            io.to(`user:${newLeader.id}`).emit("collabx_team_updated", eventPayload);
            io.to(`user:${newLeader.id}`).emit("collabx_projects_updated", eventPayload);
            if (previousLeaderId) {
                io.to(`user:${previousLeaderId}`).emit("collabx_team_updated", eventPayload);
                io.to(`user:${previousLeaderId}`).emit("collabx_projects_updated", eventPayload);
            }
        }

        return {
            success: true,
            status: 200,
            message: `Team Leader reassigned to ${newLeader.name} successfully.`,
            project: {
                id: project.id,
                _id: project.id,
                title: project.title,
                owner_id: newLeader.id,
            },
            teamLeader: {
                id: newLeader.id,
                _id: newLeader.id,
                name: newLeader.name,
                email: newLeader.email,
                roll_no: newLeader.roll_no || "",
                role: "lead",
            },
            previousLeaderId,
        };
    } catch (error) {
        if (inTransaction) {
            try {
                await client.query("ROLLBACK");
            } catch {
                // ignore rollback failure
            }
        }
        throw error;
    } finally {
        client.release();
    }
};
