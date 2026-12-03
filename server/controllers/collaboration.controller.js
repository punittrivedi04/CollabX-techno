import pool, { ensureCollaborationTables } from "../config/db.js";
import { parsePositiveInt, isPresentHttpUrl } from "../utils/formatters.js";
import { invalidateAllCaches } from "../utils/microCache.js";
import logActivity from "../utils/activityLogger.js";
import { getProjectMentorIds, isUserProjectMentor } from "../utils/projectMentors.js";

const VALID_MEETING_TYPES = new Set(["meeting", "milestone", "deadline"]);
const MENTOR_ROLES = new Set(["mentor", "faculty"]);

const getEffectiveRole = (user) => {
    const role = String(user?.role || "").toLowerCase().trim();
    if (role === "faculty") return "mentor";
    if (role === "coordinator") return "admin";
    return role || "student";
};

const isAdminRole = (user) => getEffectiveRole(user) === "admin";
const isMentorRole = (user) => MENTOR_ROLES.has(String(user?.role || "").toLowerCase().trim());

/**
 * Only Team Leader (project owner / leader role), assigned Faculty Mentor(s), or Admin
 * have write permissions for Weekly Updates and Calendar/Meetings.
 * Regular Team Members and Directors have strictly Read-Only access.
 */
const verifyCanManageProjectWorkspace = async (user, projectId) => {
    if (!user || !projectId) return false;
    const role = getEffectiveRole(user);
    if (role === "director") return false;
    if (role === "admin") return true;
    if (role === "mentor") return isUserProjectMentor(projectId, user.id);

    const { rows } = await pool.query(
        `SELECT 1
         FROM projects p
         WHERE p.id = $1
           AND (
               p.owner_id = $2
               OR EXISTS (
                   SELECT 1 FROM project_members pm
                   WHERE pm.project_id = p.id
                     AND pm.user_id = $2
                     AND LOWER(TRIM(COALESCE(pm.role, ''))) IN ('leader', 'lead', 'team leader', 'team_leader')
               )
           )
         LIMIT 1;`,
        [projectId, user.id]
    );
    return rows.length > 0;
};

const computeWeekStartDate = (rawWeekStart) => {
    if (rawWeekStart && /^\d{4}-\d{2}-\d{2}$/.test(String(rawWeekStart).trim())) {
        return String(rawWeekStart).trim();
    }
    const now = new Date();
    const day = now.getDay(); // 0 = Sun, 1 = Mon
    const diffToMon = day === 0 ? -6 : 1 - day;
    const monday = new Date(now);
    monday.setDate(now.getDate() + diffToMon);
    return `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, "0")}-${String(monday.getDate()).padStart(2, "0")}`;
};

const formatWeeklyUpdateRow = (row) => ({
    id: row.id,
    _id: row.id,
    projectId: row.project_id,
    projectTitle: row.project_title || "",
    authorId: row.author_id,
    author: row.author_id
        ? {
              id: row.author_id,
              _id: row.author_id,
              name: row.author_name || "Member",
              email: row.author_email || "",
              role: getEffectiveRole({ role: row.author_role }),
          }
        : null,
    isTeamLeader: Boolean(row.project_owner_id && Number(row.project_owner_id) === Number(row.author_id)),
    doneThisWeek: row.done_this_week || "",
    plannedNextWeek: row.planned_next_week || "",
    blockers: row.blockers || "",
    completionPct:
        row.completion_pct !== null && row.completion_pct !== undefined
            ? Number(row.completion_pct)
            : null,
    weekStart: row.week_start || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
});

const formatMeetingRow = (row) => ({
    id: row.id,
    _id: row.id,
    projectId: row.project_id,
    projectTitle: row.project_title || "",
    title: row.title,
    description: row.description || "",
    meetingType: row.meeting_type || "meeting",
    scheduledAt: row.scheduled_at,
    durationMinutes: Number(row.duration_minutes) || 30,
    meetingLink: row.meeting_link || "",
    location: row.location || "",
    createdById: row.created_by || null,
    createdBy: row.created_by
        ? {
              id: row.created_by,
              _id: row.created_by,
              name: row.creator_name || "Mentor",
              email: row.creator_email || "",
              role: getEffectiveRole({ role: row.creator_role }),
          }
        : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
});

const notifyUsersBatch = async ({ io, userIds, title, message, type, projectId, eventName, eventPayload }) => {
    for (const uid of userIds) {
        if (!uid) continue;
        try {
            const { rows } = await pool.query(
                `INSERT INTO notifications (user_id, title, message, type, is_read, created_at)
                 VALUES ($1, $2, $3, $4, FALSE, NOW())
                 RETURNING id, title, message, type, is_read, created_at;`,
                [uid, title, message, type]
            );
            if (io) {
                if (rows[0]) {
                    io.to(`user:${uid}`).emit("notification:new", {
                        id: rows[0].id,
                        _id: rows[0].id,
                        title: rows[0].title,
                        message: rows[0].message,
                        type: rows[0].type,
                        project: projectId,
                        isRead: false,
                        createdAt: rows[0].created_at,
                    });
                }
                if (eventName) {
                    io.to(`user:${uid}`).emit(eventName, eventPayload || { projectId });
                }
            }
        } catch (err) {
            console.warn("[Collaboration Notification Notice]", err.message);
        }
    }
};

const collectProjectAudience = async (projectId, { includeAdmins = false, excludeUserId = null } = {}) => {
    const [projRes, membersRes, mentorIds, adminsRes] = await Promise.all([
        pool.query("SELECT id, title, owner_id FROM projects WHERE id = $1;", [projectId]),
        pool.query("SELECT user_id FROM project_members WHERE project_id = $1;", [projectId]),
        getProjectMentorIds(projectId),
        includeAdmins
            ? pool.query("SELECT id FROM users WHERE LOWER(COALESCE(role, '')) IN ('admin', 'coordinator') AND is_active = TRUE;")
            : Promise.resolve({ rows: [] }),
    ]);

    const project = projRes.rows[0] || null;
    const recipientIds = new Set();
    if (project?.owner_id) recipientIds.add(Number(project.owner_id));
    for (const m of membersRes.rows) recipientIds.add(Number(m.user_id));
    for (const mid of mentorIds) recipientIds.add(Number(mid));
    for (const a of adminsRes.rows) recipientIds.add(Number(a.id));
    if (excludeUserId) recipientIds.delete(Number(excludeUserId));

    return { project, recipientIds };
};

// ==========================================
// 1. WEEKLY UPDATES CONTROLLERS
// ==========================================

export const getProjectWeeklyUpdates = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const projectId = parsePositiveInt(req.params.projectId || req.params.id);
        if (!projectId) {
            return res.status(400).json({ success: false, message: "Valid project ID is required" });
        }

        const { rows } = await pool.query(
            `SELECT w.*, p.title AS project_title, p.owner_id AS project_owner_id,
                    u.name AS author_name, u.email AS author_email, u.role AS author_role
             FROM weekly_updates w
             JOIN projects p ON p.id = w.project_id
             LEFT JOIN users u ON u.id = w.author_id
             WHERE w.project_id = $1
             ORDER BY w.created_at DESC, w.id DESC;`,
            [projectId]
        );

        const updates = rows.map(formatWeeklyUpdateRow);
        return res.status(200).json({
            success: true,
            count: updates.length,
            updates,
            data: updates,
        });
    } catch (error) {
        next(error);
    }
};

export const createProjectWeeklyUpdate = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const projectId = parsePositiveInt(req.params.projectId || req.params.id);
        const userId = req.user.id;
        if (!projectId) {
            return res.status(400).json({ success: false, message: "Valid project ID is required" });
        }

        if (!(await verifyCanManageProjectWorkspace(req.user, projectId))) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. Only the Team Leader, assigned Faculty Mentor, or Administrator can post weekly updates.",
            });
        }

        const doneThisWeek = String(req.body?.doneThisWeek ?? req.body?.done_this_week ?? "").trim();
        const plannedNextWeek = String(req.body?.plannedNextWeek ?? req.body?.planned_next_week ?? "").trim();
        const blockers = String(req.body?.blockers ?? "").trim();
        const rawPct = req.body?.completionPct ?? req.body?.completion_pct;

        if (!doneThisWeek) {
            return res.status(400).json({
                success: false,
                message: "Please specify what was done this week.",
            });
        }
        if (doneThisWeek.length > 3000 || plannedNextWeek.length > 3000 || blockers.length > 2000) {
            return res.status(400).json({
                success: false,
                message: "Weekly update fields exceed maximum allowed length.",
            });
        }

        let completionPct = null;
        if (rawPct !== undefined && rawPct !== null && String(rawPct).trim() !== "") {
            const parsedPct = Number(rawPct);
            if (!Number.isFinite(parsedPct) || parsedPct < 0 || parsedPct > 100) {
                return res.status(400).json({
                    success: false,
                    message: "Overall completion (%) must be between 0 and 100.",
                });
            }
            completionPct = Math.round(parsedPct);
        }

        const weekStart = computeWeekStartDate(req.body?.weekStart || req.body?.week_start);

        const insertRes = await pool.query(
            `INSERT INTO weekly_updates (
                project_id, author_id, done_this_week, planned_next_week, blockers, completion_pct, week_start, created_at, updated_at
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW())
             RETURNING *;`,
            [projectId, userId, doneThisWeek, plannedNextWeek || null, blockers || null, completionPct, weekStart]
        );

        const { rows: fullRows } = await pool.query(
            `SELECT w.*, p.title AS project_title, p.owner_id AS project_owner_id,
                    u.name AS author_name, u.email AS author_email, u.role AS author_role
             FROM weekly_updates w
             JOIN projects p ON p.id = w.project_id
             LEFT JOIN users u ON u.id = w.author_id
             WHERE w.id = $1;`,
            [insertRes.rows[0].id]
        );
        const update = formatWeeklyUpdateRow(fullRows[0]);

        const { project, recipientIds } = await collectProjectAudience(projectId, {
            includeAdmins: true,
            excludeUserId: userId,
        });

        await logActivity({
            projectId,
            userId,
            action: "WEEKLY_UPDATE_POSTED",
            description: `${req.user.name} posted a weekly update for "${project?.title || `Project #${projectId}`}"${completionPct !== null ? ` (${completionPct}% completion)` : ""}`,
            entityType: "Project",
            entityId: update.id,
            metadata: { completionPct, weekStart },
        });

        const io = req.app?.get("io");
        if (io) {
            io.to(`project_${projectId}_official`).emit("collabx_weekly_updates_updated", {
                projectId,
                updateId: update.id,
                action: "created",
            });
        }

        await notifyUsersBatch({
            io,
            userIds: recipientIds,
            title: "New Weekly Update",
            message: `${req.user.name} posted a weekly update on "${project?.title || "project"}".`,
            type: "weekly_update",
            projectId,
            eventName: "collabx_weekly_updates_updated",
            eventPayload: { projectId, updateId: update.id, action: "created" },
        });

        invalidateAllCaches();

        return res.status(201).json({
            success: true,
            message: "Weekly update submitted successfully.",
            update,
            data: update,
        });
    } catch (error) {
        next(error);
    }
};

export const updateProjectWeeklyUpdate = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const projectId = parsePositiveInt(req.params.projectId || req.params.id);
        const updateId = parsePositiveInt(req.params.updateId);
        const userId = req.user.id;
        if (!projectId || !updateId) {
            return res.status(400).json({ success: false, message: "Valid projectId and updateId are required." });
        }

        if (!(await verifyCanManageProjectWorkspace(req.user, projectId))) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. Only the Team Leader, assigned Faculty Mentor, or Administrator can modify weekly updates.",
            });
        }

        const existingRes = await pool.query(
            `SELECT w.*, p.title AS project_title
             FROM weekly_updates w
             JOIN projects p ON p.id = w.project_id
             WHERE w.id = $1 AND w.project_id = $2;`,
            [updateId, projectId]
        );
        if (existingRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Weekly update not found." });
        }

        // requireProjectMember already ensures caller is project owner, squad member, assigned mentor, or admin.
        // Both team members and mentors have write access to update weekly updates.
        const doneThisWeek = String(
            req.body?.doneThisWeek ?? req.body?.done_this_week ?? existingRes.rows[0].done_this_week ?? ""
        ).trim();
        const plannedNextWeek = String(
            req.body?.plannedNextWeek ?? req.body?.planned_next_week ?? existingRes.rows[0].planned_next_week ?? ""
        ).trim();
        const blockers = String(
            req.body?.blockers ?? existingRes.rows[0].blockers ?? ""
        ).trim();
        const rawPct = req.body?.completionPct ?? req.body?.completion_pct;

        if (!doneThisWeek) {
            return res.status(400).json({ success: false, message: "Done this week summary cannot be empty." });
        }

        let completionPct = existingRes.rows[0].completion_pct;
        if (rawPct !== undefined) {
            if (rawPct === null || String(rawPct).trim() === "") {
                completionPct = null;
            } else {
                const parsedPct = Number(rawPct);
                if (!Number.isFinite(parsedPct) || parsedPct < 0 || parsedPct > 100) {
                    return res.status(400).json({
                        success: false,
                        message: "Overall completion (%) must be between 0 and 100.",
                    });
                }
                completionPct = Math.round(parsedPct);
            }
        }

        await pool.query(
            `UPDATE weekly_updates
             SET done_this_week = $1,
                 planned_next_week = $2,
                 blockers = $3,
                 completion_pct = $4,
                 updated_at = NOW()
             WHERE id = $5 AND project_id = $6;`,
            [doneThisWeek, plannedNextWeek || null, blockers || null, completionPct, updateId, projectId]
        );

        const { rows: fullRows } = await pool.query(
            `SELECT w.*, p.title AS project_title, p.owner_id AS project_owner_id,
                    u.name AS author_name, u.email AS author_email, u.role AS author_role
             FROM weekly_updates w
             JOIN projects p ON p.id = w.project_id
             LEFT JOIN users u ON u.id = w.author_id
             WHERE w.id = $1;`,
            [updateId]
        );
        const update = formatWeeklyUpdateRow(fullRows[0]);

        await logActivity({
            projectId,
            userId,
            action: "WEEKLY_UPDATE_UPDATED",
            description: `${req.user.name} updated a weekly update on "${existingRes.rows[0].project_title}"`,
            entityType: "Project",
            entityId: updateId,
        });

        const io = req.app?.get("io");
        if (io) {
            io.to(`project_${projectId}_official`).emit("collabx_weekly_updates_updated", {
                projectId,
                updateId,
                action: "updated",
            });
        }
        invalidateAllCaches();

        return res.status(200).json({
            success: true,
            message: "Weekly update updated.",
            update,
            data: update,
        });
    } catch (error) {
        next(error);
    }
};

export const deleteProjectWeeklyUpdate = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const projectId = parsePositiveInt(req.params.projectId || req.params.id);
        const updateId = parsePositiveInt(req.params.updateId);
        const userId = req.user.id;
        if (!projectId || !updateId) {
            return res.status(400).json({ success: false, message: "Valid projectId and updateId are required." });
        }

        if (!(await verifyCanManageProjectWorkspace(req.user, projectId))) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. Only the Team Leader, assigned Faculty Mentor, or Administrator can modify weekly updates.",
            });
        }

        const existingRes = await pool.query(
            "SELECT * FROM weekly_updates WHERE id = $1 AND project_id = $2;",
            [updateId, projectId]
        );
        if (existingRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Weekly update not found." });
        }

        if (!(await verifyCanManageProjectWorkspace(req.user, projectId))) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. Only the Team Leader, assigned Faculty Mentor, or Admin can delete this entry.",
            });
        }

        await pool.query("DELETE FROM weekly_updates WHERE id = $1 AND project_id = $2;", [updateId, projectId]);
        invalidateAllCaches();

        const io = req.app?.get("io");
        if (io) {
            io.to(`project_${projectId}_official`).emit("collabx_weekly_updates_updated", {
                projectId,
                updateId,
                action: "deleted",
            });
        }

        return res.status(200).json({
            success: true,
            message: "Weekly update deleted.",
        });
    } catch (error) {
        next(error);
    }
};

export const getCrossProjectWeeklyUpdates = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const userId = req.user.id;
        const role = getEffectiveRole(req.user);
        const filterProjectId = parsePositiveInt(req.query?.projectId);
        const allWeeks = String(req.query?.allWeeks || "").toLowerCase() === "true";
        const weekStart = computeWeekStartDate(req.query?.weekStart);
        const weekStartDate = new Date(`${weekStart}T00:00:00.000Z`);
        const weekEndDate = new Date(weekStartDate);
        weekEndDate.setUTCDate(weekEndDate.getUTCDate() + 6);
        const weekEnd = weekEndDate.toISOString().slice(0, 10);
        const weekNextMonday = new Date(weekStartDate);
        weekNextMonday.setUTCDate(weekNextMonday.getUTCDate() + 7);
        const weekEndExclusive = weekNextMonday.toISOString().slice(0, 10);

        const buildScope = (alias = "p", startIdx = 1) => {
            const p = [];
            let sql = `(${alias}.status != 'Archived' OR ${alias}.status IS NULL)`;
            if (role === "mentor") {
                p.push(userId);
                sql += ` AND (${alias}.mentor_id = $${startIdx + p.length - 1} OR EXISTS (SELECT 1 FROM project_mentors pm WHERE pm.project_id = ${alias}.id AND pm.user_id = $${startIdx + p.length - 1}))`;
            } else if (role === "student") {
                p.push(userId);
                sql += ` AND (${alias}.owner_id = $${startIdx + p.length - 1} OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = ${alias}.id AND pm.user_id = $${startIdx + p.length - 1}))`;
            }
            if (filterProjectId) {
                p.push(filterProjectId);
                sql += ` AND ${alias}.id = $${startIdx + p.length - 1}`;
            }
            return { sql, params: p };
        };

        const { sql: scopeSql, params: scopeParams } = buildScope("p", 1);

        const { sql: projOnlySql, params: projOnlyParams } = (() => {
            const p = [];
            let sql = `(p.status != 'Archived' OR p.status IS NULL)`;
            if (role === "mentor") {
                p.push(userId);
                sql += ` AND (p.mentor_id = $1 OR EXISTS (SELECT 1 FROM project_mentors pm WHERE pm.project_id = p.id AND pm.user_id = $1))`;
            } else if (role === "student") {
                p.push(userId);
                sql += ` AND (p.owner_id = $1 OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = $1))`;
            }
            return { sql, params: p };
        })();

        const weekFilterUpdateClause = allWeeks
            ? ""
            : ` AND (
                w.week_start = $${scopeParams.length + 1}::date
                OR (w.week_start IS NULL AND w.created_at >= $${scopeParams.length + 1}::date AND w.created_at < $${scopeParams.length + 2}::date)
              )`;
        const updateQueryParams = allWeeks
            ? scopeParams
            : [...scopeParams, weekStart, weekEndExclusive];

        const activityQueryParams = [...scopeParams, weekStart, weekEndExclusive];

        const [projectsRes, updatesRes, weekActivitiesRes, weekTasksRes] = await Promise.all([
            pool.query(
                `SELECT p.id, p.title, p.status, p.owner_id,
                        EXISTS (
                            SELECT 1 FROM project_members pm_lead
                            WHERE pm_lead.project_id = p.id
                              AND pm_lead.user_id = $${projOnlyParams.length + 1}
                              AND LOWER(TRIM(COALESCE(pm_lead.role, ''))) IN ('leader', 'lead', 'team leader', 'team_leader')
                        ) AS is_leader_member
                 FROM projects p
                 WHERE ${projOnlySql}
                 ORDER BY p.title ASC;`,
                [...projOnlyParams, userId]
            ),
            pool.query(
                `SELECT w.*, p.title AS project_title, p.owner_id AS project_owner_id,
                        u.name AS author_name, u.email AS author_email, u.role AS author_role
                 FROM weekly_updates w
                 JOIN projects p ON p.id = w.project_id
                 LEFT JOIN users u ON u.id = w.author_id
                 WHERE ${scopeSql}
                   ${weekFilterUpdateClause}
                 ORDER BY w.created_at DESC, w.id DESC
                 LIMIT 300;`,
                updateQueryParams
            ),
            pool.query(
                `SELECT a.id, a.project_id, a.user_id, a.action, a.description, a.entity_type, a.created_at,
                        p.title AS project_title,
                        u.name AS user_name, u.role AS user_role
                 FROM activities a
                 JOIN projects p ON p.id = a.project_id
                 LEFT JOIN users u ON u.id = a.user_id
                 WHERE ${scopeSql}
                   AND COALESCE(a.entity_type, '') != 'Auth'
                   AND a.created_at >= $${scopeParams.length + 1}::date
                   AND a.created_at < $${scopeParams.length + 2}::date
                 ORDER BY a.created_at DESC, a.id DESC
                 LIMIT 300;`,
                activityQueryParams
            ),
            pool.query(
                `SELECT t.id, t.project_id, t.title, t.status, t.priority, t.completed_at, t.updated_at, t.created_at,
                        p.title AS project_title,
                        u.name AS assignee_name
                 FROM tasks t
                 JOIN projects p ON p.id = t.project_id
                 LEFT JOIN users u ON u.id = t.assigned_to
                 WHERE ${scopeSql}
                   AND (
                       (t.updated_at >= $${scopeParams.length + 1}::date AND t.updated_at < $${scopeParams.length + 2}::date)
                       OR (t.created_at >= $${scopeParams.length + 1}::date AND t.created_at < $${scopeParams.length + 2}::date)
                   )
                 ORDER BY COALESCE(t.updated_at, t.created_at) DESC
                 LIMIT 200;`,
                activityQueryParams
            ),
        ]);

        const updates = updatesRes.rows.map(formatWeeklyUpdateRow);
        const weekActivities = weekActivitiesRes.rows.map((a) => ({
            id: a.id,
            projectId: a.project_id,
            projectTitle: a.project_title || "",
            action: a.action,
            description: a.description,
            entityType: a.entity_type || "Project",
            userName: a.user_name || "System",
            userRole: a.user_role || "student",
            createdAt: a.created_at,
        }));
        const weekTasks = weekTasksRes.rows.map((t) => ({
            id: t.id,
            projectId: t.project_id,
            projectTitle: t.project_title || "",
            title: t.title,
            status: t.status,
            priority: t.priority,
            assigneeName: t.assignee_name || "Unassigned",
            completedAt: t.completed_at,
            updatedAt: t.updated_at || t.created_at,
        }));

        const summary = {
            weeklyReportCount: updates.length,
            activityCount: weekActivities.length,
            tasksCompletedCount: weekTasks.filter(
                (t) => String(t.status || "").toLowerCase() === "completed"
            ).length,
            tasksTouchedCount: weekTasks.length,
        };

        return res.status(200).json({
            success: true,
            weekStart,
            weekEnd,
            count: updates.length,
            updates,
            projects: projectsRes.rows.map((p) => ({
                id: p.id,
                title: p.title,
                status: p.status,
                ownerId: p.owner_id || null,
                canWrite:
                    role === "director"
                        ? false
                        : role === "admin" || role === "mentor"
                          ? true
                          : Number(p.owner_id) === Number(userId) || Boolean(p.is_leader_member),
            })),
            weekActivities,
            weekTasks,
            summary,
            data: updates,
        });
    } catch (error) {
        next(error);
    }
};

// ==========================================
// 2. CALENDAR & MEETINGS CONTROLLERS
// ==========================================

const verifyCanOrganizeMeeting = async (user, projectId) =>
    verifyCanManageProjectWorkspace(user, projectId);

export const getProjectMeetings = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const projectId = parsePositiveInt(req.params.projectId || req.params.id);
        if (!projectId) {
            return res.status(400).json({ success: false, message: "Valid project ID is required" });
        }

        const [projRes, meetingsRes, tasksRes] = await Promise.all([
            pool.query("SELECT id, title, deadline, status FROM projects WHERE id = $1;", [projectId]),
            pool.query(
                `SELECT m.*, p.title AS project_title,
                        u.name AS creator_name, u.email AS creator_email, u.role AS creator_role
                 FROM project_meetings m
                 JOIN projects p ON p.id = m.project_id
                 LEFT JOIN users u ON u.id = m.created_by
                 WHERE m.project_id = $1
                 ORDER BY m.scheduled_at ASC, m.id ASC;`,
                [projectId]
            ),
            pool.query(
                `SELECT t.id, t.title, t.status, t.priority, t.due_date,
                        u.name AS assigned_to_name
                 FROM tasks t
                 LEFT JOIN users u ON u.id = t.assigned_to
                 WHERE t.project_id = $1 AND t.due_date IS NOT NULL
                 ORDER BY t.due_date ASC;`,
                [projectId]
            ),
        ]);

        const project = projRes.rows[0] || null;
        const meetings = meetingsRes.rows.map(formatMeetingRow);
        const taskDeadlines = tasksRes.rows.map((t) => ({
            id: t.id,
            title: t.title,
            status: t.status,
            priority: t.priority,
            dueDate: t.due_date,
            assignedToName: t.assigned_to_name || "Unassigned",
        }));

        return res.status(200).json({
            success: true,
            count: meetings.length,
            meetings,
            projectDeadline: project?.deadline || null,
            projectTitle: project?.title || "",
            taskDeadlines,
            data: {
                meetings,
                projectDeadline: project?.deadline || null,
                projectTitle: project?.title || "",
                taskDeadlines,
            },
        });
    } catch (error) {
        next(error);
    }
};

export const createProjectMeeting = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const projectId = parsePositiveInt(req.params.projectId || req.params.id);
        const userId = req.user.id;
        if (!projectId) {
            return res.status(400).json({ success: false, message: "Valid project ID is required" });
        }

        if (!(await verifyCanOrganizeMeeting(req.user, projectId))) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. Only the Team Leader, assigned Faculty Mentor, or Administrator can organize project meetings.",
            });
        }

        const title = String(req.body?.title || "").trim();
        const description = String(req.body?.description ?? req.body?.agenda ?? "").trim();
        const rawType = String(req.body?.meetingType || req.body?.meeting_type || "meeting").trim().toLowerCase();
        const meetingType = VALID_MEETING_TYPES.has(rawType) ? rawType : "meeting";
        const scheduledAtRaw = String(req.body?.scheduledAt ?? req.body?.scheduled_at ?? "").trim();
        const durationMinutes = parsePositiveInt(req.body?.durationMinutes ?? req.body?.duration_minutes) || 30;
        const meetingLink = String(req.body?.meetingLink ?? req.body?.meeting_link ?? "").trim();
        const location = String(req.body?.location ?? "").trim().slice(0, 200);

        if (!title || title.length < 2 || title.length > 200) {
            return res.status(400).json({
                success: false,
                message: "Meeting title is required (2–200 characters).",
            });
        }

        const parsedDate = new Date(scheduledAtRaw);
        if (!scheduledAtRaw || Number.isNaN(parsedDate.getTime())) {
            return res.status(400).json({
                success: false,
                message: "Valid meeting date and time is required.",
            });
        }

        if (meetingLink && !isPresentHttpUrl(meetingLink)) {
            return res.status(400).json({
                success: false,
                message: "Meeting link must be a valid http(s) URL.",
            });
        }

        const insertRes = await pool.query(
            `INSERT INTO project_meetings (
                project_id, title, description, meeting_type, scheduled_at, duration_minutes,
                meeting_link, location, created_by, created_at, updated_at
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), NOW())
             RETURNING *;`,
            [
                projectId,
                title,
                description.slice(0, 2000) || null,
                meetingType,
                parsedDate.toISOString(),
                Math.min(480, Math.max(5, durationMinutes)),
                meetingLink || null,
                location || null,
                userId,
            ]
        );

        const { rows: fullRows } = await pool.query(
            `SELECT m.*, p.title AS project_title,
                    u.name AS creator_name, u.email AS creator_email, u.role AS creator_role
             FROM project_meetings m
             JOIN projects p ON p.id = m.project_id
             LEFT JOIN users u ON u.id = m.created_by
             WHERE m.id = $1;`,
            [insertRes.rows[0].id]
        );
        const meeting = formatMeetingRow(fullRows[0]);

        const { project, recipientIds } = await collectProjectAudience(projectId, {
            includeAdmins: true,
            excludeUserId: userId,
        });

        await logActivity({
            projectId,
            userId,
            action: "MEETING_SCHEDULED",
            description: `${req.user.name} scheduled ${meetingType} "${title}" for "${project?.title || `Project #${projectId}`}" on ${parsedDate.toLocaleString()}`,
            entityType: "Project",
            entityId: meeting.id,
            metadata: { meetingType, scheduledAt: meeting.scheduledAt },
        });

        const io = req.app?.get("io");
        if (io) {
            io.to(`project_${projectId}_official`).emit("collabx_meetings_updated", {
                projectId,
                meetingId: meeting.id,
                action: "created",
            });
        }

        await notifyUsersBatch({
            io,
            userIds: recipientIds,
            title: "New Meeting Scheduled",
            message: `${req.user.name} scheduled "${title}" for "${project?.title || "project"}" on ${parsedDate.toLocaleString()}.`,
            type: "meeting_scheduled",
            projectId,
            eventName: "collabx_meetings_updated",
            eventPayload: { projectId, meetingId: meeting.id, action: "created" },
        });

        invalidateAllCaches();

        return res.status(201).json({
            success: true,
            message: "Meeting scheduled and team notified.",
            meeting,
            data: meeting,
        });
    } catch (error) {
        next(error);
    }
};

export const updateProjectMeeting = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const projectId = parsePositiveInt(req.params.projectId || req.params.id);
        const meetingId = parsePositiveInt(req.params.meetingId);
        const userId = req.user.id;
        if (!projectId || !meetingId) {
            return res.status(400).json({ success: false, message: "Valid projectId and meetingId are required." });
        }

        if (!(await verifyCanOrganizeMeeting(req.user, projectId))) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. Only the Team Leader, assigned Faculty Mentor, or Administrator can modify project meetings.",
            });
        }

        const existingRes = await pool.query(
            `SELECT m.*, p.title AS project_title
             FROM project_meetings m
             JOIN projects p ON p.id = m.project_id
             WHERE m.id = $1 AND m.project_id = $2;`,
            [meetingId, projectId]
        );
        if (existingRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Meeting not found." });
        }
        const prev = existingRes.rows[0];

        const title = String(req.body?.title ?? prev.title ?? "").trim();
        const description = String(req.body?.description ?? req.body?.agenda ?? prev.description ?? "").trim();
        const rawType = String(req.body?.meetingType ?? req.body?.meeting_type ?? prev.meeting_type ?? "meeting")
            .trim()
            .toLowerCase();
        const meetingType = VALID_MEETING_TYPES.has(rawType) ? rawType : "meeting";
        const scheduledAtRaw = req.body?.scheduledAt ?? req.body?.scheduled_at ?? prev.scheduled_at;
        const parsedDate = new Date(scheduledAtRaw);
        const durationMinutes =
            parsePositiveInt(req.body?.durationMinutes ?? req.body?.duration_minutes) ||
            Number(prev.duration_minutes) ||
            30;
        const meetingLink = String(req.body?.meetingLink ?? req.body?.meeting_link ?? prev.meeting_link ?? "").trim();
        const location = String(req.body?.location ?? prev.location ?? "").trim().slice(0, 200);

        if (!title || title.length < 2 || title.length > 200) {
            return res.status(400).json({ success: false, message: "Meeting title must be 2–200 characters." });
        }
        if (Number.isNaN(parsedDate.getTime())) {
            return res.status(400).json({ success: false, message: "Valid meeting date and time is required." });
        }
        if (meetingLink && !isPresentHttpUrl(meetingLink)) {
            return res.status(400).json({ success: false, message: "Meeting link must be a valid http(s) URL." });
        }

        const timeChanged =
            new Date(prev.scheduled_at).getTime() !== parsedDate.getTime();

        await pool.query(
            `UPDATE project_meetings
             SET title = $1,
                 description = $2,
                 meeting_type = $3,
                 scheduled_at = $4,
                 duration_minutes = $5,
                 meeting_link = $6,
                 location = $7,
                 reminder_24h_sent = CASE WHEN $8 THEN FALSE ELSE reminder_24h_sent END,
                 reminder_1h_sent = CASE WHEN $8 THEN FALSE ELSE reminder_1h_sent END,
                 updated_at = NOW()
             WHERE id = $9 AND project_id = $10;`,
            [
                title,
                description.slice(0, 2000) || null,
                meetingType,
                parsedDate.toISOString(),
                Math.min(480, Math.max(5, durationMinutes)),
                meetingLink || null,
                location || null,
                timeChanged,
                meetingId,
                projectId,
            ]
        );

        const { rows: fullRows } = await pool.query(
            `SELECT m.*, p.title AS project_title,
                    u.name AS creator_name, u.email AS creator_email, u.role AS creator_role
             FROM project_meetings m
             JOIN projects p ON p.id = m.project_id
             LEFT JOIN users u ON u.id = m.created_by
             WHERE m.id = $1;`,
            [meetingId]
        );
        const meeting = formatMeetingRow(fullRows[0]);

        await logActivity({
            projectId,
            userId,
            action: "MEETING_UPDATED",
            description: `${req.user.name} updated "${title}" for "${prev.project_title}"`,
            entityType: "Project",
            entityId: meetingId,
        });

        const { recipientIds } = await collectProjectAudience(projectId, {
            includeAdmins: true,
            excludeUserId: userId,
        });
        const io = req.app?.get("io");
        if (io) {
            io.to(`project_${projectId}_official`).emit("collabx_meetings_updated", {
                projectId,
                meetingId,
                action: "updated",
            });
        }
        await notifyUsersBatch({
            io,
            userIds: recipientIds,
            title: "Meeting Updated",
            message: `${req.user.name} updated "${title}" (${parsedDate.toLocaleString()}) on "${prev.project_title}".`,
            type: "meeting_updated",
            projectId,
            eventName: "collabx_meetings_updated",
            eventPayload: { projectId, meetingId, action: "updated" },
        });

        invalidateAllCaches();

        return res.status(200).json({
            success: true,
            message: "Meeting updated.",
            meeting,
            data: meeting,
        });
    } catch (error) {
        next(error);
    }
};

export const deleteProjectMeeting = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const projectId = parsePositiveInt(req.params.projectId || req.params.id);
        const meetingId = parsePositiveInt(req.params.meetingId);
        const userId = req.user.id;
        if (!projectId || !meetingId) {
            return res.status(400).json({ success: false, message: "Valid projectId and meetingId are required." });
        }

        if (!(await verifyCanOrganizeMeeting(req.user, projectId))) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. Only the Team Leader, assigned Faculty Mentor, or Administrator can cancel project meetings.",
            });
        }

        const existingRes = await pool.query(
            `SELECT m.*, p.title AS project_title
             FROM project_meetings m
             JOIN projects p ON p.id = m.project_id
             WHERE m.id = $1 AND m.project_id = $2;`,
            [meetingId, projectId]
        );
        if (existingRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Meeting not found." });
        }
        const prev = existingRes.rows[0];

        await pool.query("DELETE FROM project_meetings WHERE id = $1 AND project_id = $2;", [meetingId, projectId]);

        await logActivity({
            projectId,
            userId,
            action: "MEETING_CANCELLED",
            description: `${req.user.name} cancelled "${prev.title}" on "${prev.project_title}"`,
            entityType: "Project",
            entityId: meetingId,
        });

        invalidateAllCaches();
        const io = req.app?.get("io");
        if (io) {
            io.to(`project_${projectId}_official`).emit("collabx_meetings_updated", {
                projectId,
                meetingId,
                action: "deleted",
            });
        }

        return res.status(200).json({
            success: true,
            message: "Meeting cancelled.",
        });
    } catch (error) {
        next(error);
    }
};

export const getCrossProjectMeetings = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const userId = req.user.id;
        const role = getEffectiveRole(req.user);
        const filterProjectId = parsePositiveInt(req.query?.projectId);

        const params = [];
        let scopeWhere = "(p.status != 'Archived' OR p.status IS NULL)";
        if (role === "mentor") {
            params.push(userId);
            scopeWhere += ` AND (p.mentor_id = $${params.length} OR EXISTS (SELECT 1 FROM project_mentors pm WHERE pm.project_id = p.id AND pm.user_id = $${params.length}))`;
        } else if (role === "student") {
            params.push(userId);
            scopeWhere += ` AND (p.owner_id = $${params.length} OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = $${params.length}))`;
        }

        const projectListParams = [...params];
        const projectListWhere = scopeWhere;

        if (filterProjectId) {
            params.push(filterProjectId);
            scopeWhere += ` AND p.id = $${params.length}`;
        }

        const [projectsRes, meetingsRes, deadlinesRes, tasksRes] = await Promise.all([
            pool.query(
                `SELECT p.id, p.title, p.status, p.owner_id,
                        EXISTS (
                            SELECT 1 FROM project_members pm_lead
                            WHERE pm_lead.project_id = p.id
                              AND pm_lead.user_id = $${projectListParams.length + 1}
                              AND LOWER(TRIM(COALESCE(pm_lead.role, ''))) IN ('leader', 'lead', 'team leader', 'team_leader')
                        ) AS is_leader_member
                 FROM projects p
                 WHERE ${projectListWhere}
                 ORDER BY p.title ASC;`,
                [...projectListParams, userId]
            ),
            pool.query(
                `SELECT m.*, p.title AS project_title,
                        u.name AS creator_name, u.email AS creator_email, u.role AS creator_role
                 FROM project_meetings m
                 JOIN projects p ON p.id = m.project_id
                 LEFT JOIN users u ON u.id = m.created_by
                 WHERE ${scopeWhere}
                 ORDER BY m.scheduled_at ASC, m.id ASC
                 LIMIT 500;`,
                params
            ),
            pool.query(
                `SELECT p.id, p.title, p.deadline, p.status
                 FROM projects p
                 WHERE ${scopeWhere}
                   AND p.deadline IS NOT NULL
                 ORDER BY p.deadline ASC;`,
                params
            ),
            pool.query(
                `SELECT t.id, t.project_id, t.title, t.status, t.priority, t.due_date,
                        p.title AS project_title,
                        u.name AS assigned_to_name
                 FROM tasks t
                 JOIN projects p ON p.id = t.project_id
                 LEFT JOIN users u ON u.id = t.assigned_to
                 WHERE ${scopeWhere}
                   AND t.due_date IS NOT NULL
                 ORDER BY t.due_date ASC
                 LIMIT 500;`,
                params
            ),
        ]);

        const meetings = meetingsRes.rows.map(formatMeetingRow);
        const projectDeadlines = deadlinesRes.rows.map((p) => ({
            id: p.id,
            title: p.title,
            deadline: p.deadline,
            status: p.status,
        }));
        const taskDeadlines = tasksRes.rows.map((t) => ({
            id: t.id,
            projectId: t.project_id,
            projectTitle: t.project_title || "",
            title: t.title,
            status: t.status,
            priority: t.priority,
            dueDate: t.due_date,
            assignedToName: t.assigned_to_name || "Unassigned",
        }));

        return res.status(200).json({
            success: true,
            count: meetings.length,
            meetings,
            projectDeadlines,
            taskDeadlines,
            projects: projectsRes.rows.map((p) => ({
                id: p.id,
                title: p.title,
                status: p.status,
                ownerId: p.owner_id || null,
                canWrite:
                    role === "director"
                        ? false
                        : role === "admin" || role === "mentor"
                          ? true
                          : Number(p.owner_id) === Number(userId) || Boolean(p.is_leader_member),
            })),
            data: meetings,
        });
    } catch (error) {
        next(error);
    }
};
