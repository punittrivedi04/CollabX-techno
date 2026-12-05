import crypto from "crypto";
import pool, { ensureCollaborationTables } from "../config/db.js";
import {
    safeUser,
    formatTask,
    parsePositiveInt,
    escapeLikePattern,
    pickAllowedFields,
    isPresentHttpUrl,
} from "../utils/formatters.js";
import { readCache, invalidateAllCaches } from "../utils/microCache.js";
import logActivity, { formatActivityRow, NON_AUTH_ACTIVITY_PREDICATE } from "../utils/activityLogger.js";
import { createNotification } from "../utils/notifications.js";
import { sendAnnouncementEmail } from "../utils/sendEmail.js";
import { extractTargetLeaderId, reassignProjectTeamLeader } from "../utils/teamLeader.js";
import { buildInvitationUrl, createAndSendStudentInvitation, filterPendingStudentInvites } from "../utils/inviteHelper.js";
import {
    addProjectMentorRecord,
    getProjectMentorIds,
    getProjectMentors,
    getProjectMentorsMap,
    isUserProjectMentor,
    removeProjectMentorRecord,
} from "../utils/projectMentors.js";
import { formatRemovalRequestRow, getProjectRemovalRequests } from "../utils/removalRequests.js";

const VALID_TASK_STATUSES = ["Todo", "In Progress", "In Review", "Completed"];
const VALID_PRIORITIES = ["Low", "Medium", "High"];
const MAX_TITLE_LEN = 150;
const MAX_DESC_LEN = 2000;

const normalizeStatus = (status) => {
    if (!status) return null;
    const s = String(status).trim().toLowerCase();
    if (s === "todo" || s === "to do") return "Todo";
    if (s === "in_progress" || s === "in progress") return "In Progress";
    if (s === "in_review" || s === "in review") return "In Review";
    if (s === "completed" || s === "done" || s === "approved") return "Completed";
    return VALID_TASK_STATUSES.includes(status) ? status : null;
};

const normalizePriority = (priority) => {
    if (!priority) return "Medium";
    const p = String(priority).trim().toLowerCase();
    if (p === "low") return "Low";
    if (p === "medium") return "Medium";
    if (p === "high") return "High";
    return VALID_PRIORITIES.includes(priority) ? priority : "Medium";
};

const formatAnnouncementRow = (row) => ({
    id: row.id,
    _id: row.id,
    title: row.title,
    content: row.content,
    targetRole: row.target_role || "all",
    target_role: row.target_role || "all",
    projectId: row.project_id || null,
    project_id: row.project_id || null,
    projectTitle: row.project_title || null,
    scope: row.project_id ? "team" : "institute",
    createdBy: row.created_by
        ? {
            id: row.created_by,
            _id: row.created_by,
            name: row.creator_name || "Mentor",
            email: row.creator_email || "",
            role: row.creator_role || "mentor",
        }
        : null,
    createdAt: row.created_at,
});

// Check whether a student belongs to this mentor (direct users.mentor_id OR member/owner of a mentored project)
const isMentorAuthorizedForStudent = async (mentorId, studentId) => {
    const { rows } = await pool.query(
        `SELECT 1
         FROM users u
         WHERE u.id = $2
           AND LOWER(COALESCE(u.role, 'student')) = 'student'
           AND (
               u.mentor_id = $1
               OR EXISTS (
                   SELECT 1 FROM projects p
                   WHERE EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = p.id AND pmn.user_id = $1)
                     AND p.owner_id = $2
                     AND (p.status IS NULL OR LOWER(TRIM(p.status)) != 'archived')
               )
               OR EXISTS (
                   SELECT 1
                   FROM project_members pm
                   JOIN projects p ON p.id = pm.project_id
                   WHERE EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = p.id AND pmn.user_id = $1)
                     AND (p.status IS NULL OR LOWER(TRIM(p.status)) != 'archived')
                     AND pm.user_id = $2
               )
           )
         LIMIT 1;`,
        [mentorId, studentId]
    );
    return rows.length > 0;
};

// ==========================================
// 1. GET /api/mentor/overview
// ==========================================
export const getMentorOverview = async (req, res, next) => {
    try {
        const mentorId = req.user.id;
        const cacheKey = `mentor:overview:u:${mentorId}`;

        const overview = await readCache.getOrSet(cacheKey, async () => {
            const [projectsRes, studentsRes] = await Promise.all([
                pool.query(
                    `SELECT p.*, o.name AS owner_name, o.email AS owner_email, o.roll_no AS owner_roll_no,
                            (
                                SELECT COUNT(DISTINCT uid)::int FROM (
                                    SELECT pm.user_id AS uid FROM project_members pm WHERE pm.project_id = p.id
                                    UNION
                                    SELECT p.owner_id AS uid WHERE p.owner_id IS NOT NULL
                                ) sub
                            ) AS member_count,
                            (SELECT COUNT(*)::int FROM tasks t WHERE t.project_id = p.id) AS total_tasks,
                            (SELECT COUNT(*)::int FROM tasks t WHERE t.project_id = p.id AND LOWER(TRIM(COALESCE(t.status, ''))) IN ('completed', 'done')) AS completed_tasks
                     FROM projects p
                     LEFT JOIN users o ON o.id = p.owner_id
                     WHERE EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = p.id AND pmn.user_id = $1)
                       AND (p.status IS NULL OR LOWER(TRIM(p.status)) != 'archived')
                     ORDER BY p.updated_at DESC, p.id DESC;`,
                    [mentorId]
                ),
                pool.query(
                    `SELECT DISTINCT u.id, u.name, u.email, u.roll_no, u.role, u.phone, u.mentor_id, u.role_classified,
                            u.is_verified, u.is_active, u.created_at
                     FROM users u
                     WHERE LOWER(COALESCE(u.role, 'student')) = 'student'
                       AND (
                           u.mentor_id = $1
                           OR u.id IN (
                               SELECT owner_id FROM projects p
                               WHERE EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = p.id AND pmn.user_id = $1)
                                 AND owner_id IS NOT NULL
                                 AND (status IS NULL OR LOWER(TRIM(status)) != 'archived')
                           )
                           OR u.id IN (
                               SELECT pm.user_id FROM project_members pm
                               JOIN projects p ON p.id = pm.project_id
                               WHERE EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = p.id AND pmn.user_id = $1)
                                 AND (p.status IS NULL OR LOWER(TRIM(p.status)) != 'archived')
                           )
                       )
                     ORDER BY u.created_at DESC, u.id DESC;`,
                    [mentorId]
                ),
            ]);

            const projects = projectsRes.rows;
            const projectIds = projects.map((p) => p.id);
            const students = studentsRes.rows;

            let pendingTasks = 0;
            let completedTasks = 0;
            let pendingStudentTasks = [];
            let upcomingTaskDeadlines = [];
            let recentActivities = [];

            if (projectIds.length > 0) {
                const [taskStatsRes, pendingTasksRes, upcomingTaskRes, activitiesRes] = await Promise.all([
                    pool.query(
                        `SELECT
                            COUNT(*) FILTER (WHERE LOWER(TRIM(COALESCE(status, ''))) NOT IN ('completed', 'done'))::int AS pending_tasks,
                            COUNT(*) FILTER (WHERE LOWER(TRIM(COALESCE(status, ''))) IN ('completed', 'done'))::int AS completed_tasks
                         FROM tasks
                         WHERE project_id = ANY($1);`,
                        [projectIds]
                    ),
                    pool.query(
                        `SELECT t.*, p.title AS project_title,
                                u_a.name AS assignee_name, u_a.email AS assignee_email,
                                u_c.name AS creator_name, u_c.email AS creator_email
                         FROM tasks t
                         JOIN projects p ON p.id = t.project_id
                         LEFT JOIN users u_a ON u_a.id = t.assigned_to
                         LEFT JOIN users u_c ON u_c.id = t.created_by
                         WHERE t.project_id = ANY($1) AND LOWER(TRIM(COALESCE(t.status, ''))) NOT IN ('completed', 'done')
                         ORDER BY t.due_date ASC NULLS LAST, t.created_at DESC
                         LIMIT 15;`,
                        [projectIds]
                    ),
                    pool.query(
                        `SELECT t.id, t.title, t.status, t.priority, t.due_date, t.project_id,
                                p.title AS project_title, u_a.name AS assignee_name
                         FROM tasks t
                         JOIN projects p ON p.id = t.project_id
                         LEFT JOIN users u_a ON u_a.id = t.assigned_to
                         WHERE t.project_id = ANY($1)
                           AND t.due_date IS NOT NULL
                           AND t.due_date >= NOW()
                           AND LOWER(TRIM(COALESCE(t.status, ''))) NOT IN ('completed', 'done')
                         ORDER BY t.due_date ASC
                         LIMIT 10;`,
                        [projectIds]
                    ),
                    pool.query(
                        `SELECT a.*, u.name AS user_name, u.email AS user_email, u.role AS user_role,
                                p.title AS project_title
                         FROM activities a
                         LEFT JOIN users u ON u.id = a.user_id
                         LEFT JOIN projects p ON p.id = a.project_id
                         WHERE (a.project_id = ANY($1) OR a.user_id = $2)
                           AND ${NON_AUTH_ACTIVITY_PREDICATE("a")}
                         ORDER BY a.created_at DESC
                         LIMIT 20;`,
                        [projectIds, mentorId]
                    ),
                ]);

                pendingTasks = Number(taskStatsRes.rows[0]?.pending_tasks || 0);
                completedTasks = Number(taskStatsRes.rows[0]?.completed_tasks || 0);
                pendingStudentTasks = pendingTasksRes.rows.map((t) => formatTask(t));
                upcomingTaskDeadlines = upcomingTaskRes.rows.map((t) => ({
                    type: "task",
                    id: t.id,
                    title: t.title,
                    projectId: t.project_id,
                    projectTitle: t.project_title,
                    assigneeName: t.assignee_name || null,
                    status: t.status,
                    priority: t.priority,
                    deadline: t.due_date,
                }));
                recentActivities = activitiesRes.rows.map(formatActivityRow);
            } else {
                const actRes = await pool.query(
                    `SELECT a.*, u.name AS user_name, u.email AS user_email, u.role AS user_role,
                            p.title AS project_title
                     FROM activities a
                     LEFT JOIN users u ON u.id = a.user_id
                     LEFT JOIN projects p ON p.id = a.project_id
                     WHERE a.user_id = $1
                       AND ${NON_AUTH_ACTIVITY_PREDICATE("a")}
                     ORDER BY a.created_at DESC
                     LIMIT 20;`,
                    [mentorId]
                );
                recentActivities = actRes.rows.map(formatActivityRow);
            }

            const now = Date.now();
            const upcomingProjectDeadlines = projects
                .filter((p) => p.deadline && new Date(p.deadline).getTime() >= now && String(p.status || "").trim().toLowerCase() !== "completed")
                .map((p) => ({
                    type: "project",
                    id: p.id,
                    projectId: p.id,
                    title: p.title,
                    status: p.status,
                    priority: p.priority,
                    progress: Number(p.progress || 0),
                    deadline: p.deadline,
                }));

            const upcomingDeadlines = [...upcomingProjectDeadlines, ...upcomingTaskDeadlines]
                .sort((a, b) => new Date(a.deadline).getTime() - new Date(b.deadline).getTime())
                .slice(0, 15);

            const activeTeams = projects.map((p) => {
                const totalT = Number(p.total_tasks || 0);
                const compT = Number(p.completed_tasks || 0);
                const taskProgressRate = totalT > 0 ? Math.round((compT / totalT) * 100) : 0;
                const status = String(p.status).toLowerCase() === "completed" && (totalT === 0 || compT < totalT)
                    ? (compT > 0 ? "In Progress" : "Planning")
                    : p.status;
                return {
                    id: p.id,
                    _id: p.id,
                    projectId: p.id,
                    title: p.title,
                    name: p.title,
                    status,
                    priority: p.priority,
                    progress: taskProgressRate,
                    deadline: p.deadline,
                    teamLeader: p.owner_id
                        ? { id: p.owner_id, name: p.owner_name, email: p.owner_email, roll_no: p.owner_roll_no || "" }
                        : null,
                    memberCount: Number(p.member_count || 0),
                    taskProgress: {
                        total: totalT,
                        completed: compT,
                        pending: totalT - compT,
                        completionRate: taskProgressRate,
                    },
                };
            });

            const activeProjects = projects.filter((p) => String(p.status || "").trim().toLowerCase() !== "completed").length;
            const stats = {
                totalStudents: students.length,
                totalTeams: projects.length,
                activeProjects,
                pendingTasks,
                completedTasks,
            };

            return {
                ...stats,
                stats,
                upcomingDeadlines,
                recentStudents: students.slice(0, 8).map(safeUser),
                activeTeams,
                pendingStudentTasks,
                recentActivities,
            };
        });

        return res.status(200).json({
            success: true,
            ...overview,
            data: overview,
        });
    } catch (error) {
        next(error);
    }
};

// ==========================================
// 2. GET /api/mentor/students
// ==========================================
export const getMentorStudents = async (req, res, next) => {
    try {
        const mentorId = req.user.id;
        const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 100) : "";
        const teamId = req.query.teamId || req.query.projectId ? parsePositiveInt(req.query.teamId || req.query.projectId) : null;

        if ((req.query.teamId || req.query.projectId) && !teamId) {
            return res.status(400).json({ success: false, message: "Valid teamId/projectId filter is required" });
        }

        // If filtering by specific teamId, enforce ownership
        if (teamId) {
            const pCheck = await pool.query("SELECT id FROM projects WHERE id = $1", [teamId]);
            if (pCheck.rows.length === 0) {
                return res.status(404).json({ success: false, message: "Team/Project not found" });
            }
            const allowedMentor = await isUserProjectMentor(teamId, mentorId);
            if (!allowedMentor) {
                return res.status(403).json({ success: false, message: "You do not have access to this team" });
            }
        }

        const cacheKey = `mentor:students:u:${mentorId}:q:${search}:t:${teamId || ""}`;
        const students = await readCache.getOrSet(cacheKey, async () => {
            const conditions = [
                "LOWER(COALESCE(u.role, 'student')) = 'student'",
                `(
                    u.mentor_id = $1
                    OR u.id IN (
                        SELECT owner_id FROM projects p
                        WHERE EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = p.id AND pmn.user_id = $1)
                          AND owner_id IS NOT NULL AND (status IS NULL OR LOWER(TRIM(status)) != 'archived')
                    )
                    OR u.id IN (
                        SELECT pm.user_id FROM project_members pm
                        JOIN projects p ON p.id = pm.project_id
                        WHERE EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = p.id AND pmn.user_id = $1)
                          AND (p.status IS NULL OR LOWER(TRIM(p.status)) != 'archived')
                    )
                )`,
            ];
            const params = [mentorId];

            if (search) {
                params.push(`%${escapeLikePattern(search)}%`);
                const idx = params.length;
                conditions.push(`(u.name ILIKE $${idx} ESCAPE '\\' OR u.email ILIKE $${idx} ESCAPE '\\' OR COALESCE(u.roll_no, '') ILIKE $${idx} ESCAPE '\\')`);
            }

            if (teamId) {
                params.push(teamId);
                const idx = params.length;
                conditions.push(`EXISTS (
                    SELECT 1 FROM projects p
                    LEFT JOIN project_members pm ON pm.project_id = p.id
                    WHERE p.id = $${idx}
                      AND (
                          EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = p.id AND pmn.user_id = $1)
                          OR (NOT EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = p.id) AND u.mentor_id = $1)
                      )
                      AND (p.owner_id = u.id OR pm.user_id = u.id)
                )`);
            }

            const { rows: studentRows } = await pool.query(
                `SELECT DISTINCT u.id, u.name, u.email, u.roll_no, u.role, u.phone, u.mentor_id, u.role_classified,
                        u.is_verified, u.is_active, u.created_at
                 FROM users u
                 WHERE ${conditions.join(" AND ")}
                 ORDER BY u.name ASC
                 LIMIT 200;`,
                params
            );

            // Deduplicate students strictly by user ID
            const uniqueStudents = [];
            const seenStudentIds = new Set();
            for (const s of studentRows) {
                if (!seenStudentIds.has(s.id)) {
                    seenStudentIds.add(s.id);
                    uniqueStudents.push(s);
                }
            }

            if (uniqueStudents.length === 0) return [];
            const studentIds = uniqueStudents.map((s) => s.id);

            const queryParams = teamId ? [mentorId, studentIds, teamId] : [mentorId, studentIds];
            const teamProjectFilter = teamId ? "AND p.id = $3" : "";

            const [projectsRes, tasksRes] = await Promise.all([
                pool.query(
                    `SELECT DISTINCT p.id, p.title, p.status, p.progress, p.deadline, p.owner_id,
                            (p.owner_id = s.sid OR EXISTS (
                                SELECT 1 FROM project_members pm_leader
                                WHERE pm_leader.project_id = p.id AND pm_leader.user_id = s.sid AND LOWER(TRIM(pm_leader.role)) = 'leader'
                            )) AS is_leader,
                            s.sid AS student_id,
                            (SELECT COUNT(*)::int FROM tasks t WHERE t.project_id = p.id) AS total_tasks,
                            (SELECT COUNT(*)::int FROM tasks t WHERE t.project_id = p.id AND LOWER(TRIM(COALESCE(t.status, ''))) IN ('completed', 'done')) AS completed_tasks
                     FROM (
                         SELECT owner_id AS sid, id AS pid
                         FROM projects
                         WHERE (EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = projects.id AND pmn.user_id = $1) OR (NOT EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = projects.id) AND EXISTS (SELECT 1 FROM users u WHERE u.id = projects.owner_id AND u.mentor_id = $1)))
                           AND (status IS NULL OR LOWER(TRIM(status)) != 'archived')
                           AND owner_id = ANY($2)
                         UNION
                         SELECT pm.user_id AS sid, pm.project_id AS pid
                         FROM project_members pm
                         JOIN projects p ON p.id = pm.project_id
                         WHERE (EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = p.id AND pmn.user_id = $1) OR (NOT EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = p.id) AND EXISTS (SELECT 1 FROM users u WHERE u.id = pm.user_id AND u.mentor_id = $1)))
                           AND (p.status IS NULL OR LOWER(TRIM(p.status)) != 'archived')
                           AND pm.user_id = ANY($2)
                     ) s
                     JOIN projects p ON p.id = s.pid
                     WHERE 1=1 ${teamProjectFilter}
                     ORDER BY p.id ASC;`,
                    queryParams
                ),
                pool.query(
                    `SELECT t.assigned_to AS student_id,
                            COUNT(*)::int AS total_tasks,
                            COUNT(*) FILTER (WHERE LOWER(TRIM(COALESCE(t.status, ''))) IN ('completed', 'done'))::int AS completed_tasks,
                            COUNT(*) FILTER (WHERE LOWER(TRIM(COALESCE(t.status, ''))) NOT IN ('completed', 'done'))::int AS pending_tasks
                     FROM tasks t
                     JOIN projects p ON p.id = t.project_id
                     WHERE (EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = p.id AND pmn.user_id = $1) OR (NOT EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = p.id) AND EXISTS (SELECT 1 FROM users u WHERE u.id = t.assigned_to AND u.mentor_id = $1)))
                       AND (p.status IS NULL OR LOWER(TRIM(p.status)) != 'archived')
                       AND t.assigned_to = ANY($2)
                       ${teamProjectFilter}
                     GROUP BY t.assigned_to;`,
                    queryParams
                ),
            ]);

            const projectsByStudent = new Map();
            const seenStudentProjects = new Set();
            for (const row of projectsRes.rows) {
                const sId = Number(row.student_id);
                const pId = Number(row.id);
                const key = `${sId}:${pId}`;
                if (seenStudentProjects.has(key)) continue;
                seenStudentProjects.add(key);

                if (!projectsByStudent.has(sId)) projectsByStudent.set(sId, []);
                const totalT = Number(row.total_tasks || 0);
                const compT = Number(row.completed_tasks || 0);
                const taskProgressRate = totalT > 0 ? Math.round((compT / totalT) * 100) : 0;
                const status = String(row.status).toLowerCase() === "completed" && (totalT === 0 || compT < totalT)
                    ? (compT > 0 ? "In Progress" : "Planning")
                    : row.status;
                projectsByStudent.get(sId).push({
                    id: pId,
                    _id: pId,
                    title: row.title,
                    name: row.title,
                    status,
                    progress: taskProgressRate,
                    deadline: row.deadline,
                    isLeader: Boolean(row.is_leader),
                    taskProgress: {
                        total: totalT,
                        completed: compT,
                        pending: totalT - compT,
                        completionRate: taskProgressRate,
                    },
                });
            }

            const tasksByStudent = new Map();
            for (const row of tasksRes.rows) {
                const totalT = Number(row.total_tasks || 0);
                const compT = Number(row.completed_tasks || 0);
                tasksByStudent.set(row.student_id, {
                    total: totalT,
                    completed: compT,
                    totalTasks: totalT,
                    completedTasks: compT,
                    pending: Number(row.pending_tasks || 0),
                    completionRate: totalT > 0 ? Math.round((compT / totalT) * 100) : 0,
                });
            }

            return uniqueStudents.map((s) => {
                const teams = projectsByStudent.get(s.id) || [];
                const primaryTeam = teams[0] || null;
                const directTp = tasksByStudent.get(s.id) || null;

                // STRICTLY calculate from tasks directly assigned to this specific student (t.assigned_to = student.id).
                // Never fall back to team-wide or project-level task counts.
                const assignedTotal = directTp ? Number(directTp.totalTasks || directTp.total || 0) : 0;
                const assignedCompleted = directTp ? Number(directTp.completedTasks || directTp.completed || 0) : 0;
                const assignedPending = Math.max(0, assignedTotal - assignedCompleted);
                const assignedRate = assignedTotal > 0 ? Math.round((assignedCompleted / assignedTotal) * 100) : 0;

                const tp = {
                    total: assignedTotal,
                    completed: assignedCompleted,
                    pending: assignedPending,
                    completionRate: assignedRate,
                    totalTasks: assignedTotal,
                    completedTasks: assignedCompleted,
                    pendingTasks: assignedPending,
                };

                const projectCount = teams.length;
                const leaderProjectsCount = teams.filter((t) => t.isLeader).length;
                const isLeaderAny = leaderProjectsCount > 0;

                return {
                    ...safeUser(s),
                    team: primaryTeam,
                    project: primaryTeam,
                    teams,
                    projects: teams,
                    projectCount,
                    teamCount: projectCount,
                    leaderProjectsCount,
                    isLeader: isLeaderAny,
                    taskProgress: tp,
                    totalTasks: assignedTotal,
                    completedTasks: assignedCompleted,
                    pendingTasks: assignedPending,
                    completionRate: assignedRate,
                    taskProgressRate: assignedRate,
                };
            });
        });

        return res.status(200).json({
            success: true,
            count: students.length,
            students,
            data: students,
        });
    } catch (error) {
        next(error);
    }
};

// ==========================================
// 2b. GET /api/mentor/eligible-students
// ==========================================
export const getMentorEligibleStudents = async (req, res, next) => {
    try {
        const mentorId = req.user.id;
        const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 100) : "";

        const cacheKey = `mentor:eligible_students:u:${mentorId}:q:${search}`;
        const students = await readCache.getOrSet(cacheKey, async () => {
            const conditions = [
                "u.is_active = TRUE",
                "COALESCE(u.is_verified, TRUE) = TRUE",
                "LOWER(COALESCE(u.role, 'student')) = 'student'",
            ];
            const params = [mentorId];

            if (search) {
                params.push(`%${escapeLikePattern(search)}%`);
                const idx = params.length;
                conditions.push(
                    `(u.name ILIKE $${idx} ESCAPE '\\' OR u.email ILIKE $${idx} ESCAPE '\\' OR COALESCE(u.roll_no, '') ILIKE $${idx} ESCAPE '\\')`
                );
            }

            const { rows } = await pool.query(
                `SELECT u.id, u.name, u.email, u.roll_no, u.role, u.mentor_id,
                        (u.mentor_id = $1) AS is_assigned_to_me
                 FROM users u
                 WHERE ${conditions.join(" AND ")}
                 ORDER BY (u.mentor_id = $1) DESC, u.name ASC
                 LIMIT 500;`,
                params
            );

            return rows.map((u) => ({
                ...safeUser(u),
                isAssignedToMe: Boolean(u.is_assigned_to_me),
            }));
        });

        return res.status(200).json({
            success: true,
            count: students.length,
            students,
            data: students,
        });
    } catch (error) {
        next(error);
    }
};

// ==========================================
// 3. GET /api/mentor/students/:id
// ==========================================
export const getMentorStudentById = async (req, res, next) => {
    try {
        const mentorId = req.user.id;
        const studentId = parsePositiveInt(req.params.id);
        if (!studentId) {
            return res.status(400).json({ success: false, message: "Valid student ID is required" });
        }

        const userCheck = await pool.query(
            `SELECT id, name, email, roll_no, role, phone, mentor_id, role_classified, is_verified, is_active, created_at
             FROM users WHERE id = $1;`,
            [studentId]
        );
        if (userCheck.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Student not found" });
        }

        const allowed = await isMentorAuthorizedForStudent(mentorId, studentId);
        if (!allowed) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. This student is not assigned to you.",
            });
        }

        const cacheKey = `mentor:student:u:${mentorId}:sid:${studentId}`;
        const detail = await readCache.getOrSet(cacheKey, async () => {
            const student = userCheck.rows[0];
            const [projectsRes, taskCountsRes, tasksRes] = await Promise.all([
                pool.query(
                    `SELECT DISTINCT p.*, o.name AS owner_name, o.email AS owner_email,
                            (p.owner_id = $2 OR EXISTS (
                                SELECT 1 FROM project_members pm2
                                WHERE pm2.project_id = p.id AND pm2.user_id = $2 AND LOWER(TRIM(pm2.role)) = 'leader'
                            )) AS is_leader,
                            (SELECT COUNT(*)::int FROM tasks t WHERE t.project_id = p.id) AS total_tasks,
                            (SELECT COUNT(*)::int FROM tasks t WHERE t.project_id = p.id AND LOWER(TRIM(COALESCE(t.status, ''))) IN ('completed', 'done')) AS completed_tasks
                     FROM projects p
                     LEFT JOIN users o ON o.id = p.owner_id
                     WHERE (EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = p.id AND pmn.user_id = $1) OR (NOT EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = p.id) AND EXISTS (SELECT 1 FROM users u WHERE u.id = $2 AND u.mentor_id = $1)))
                       AND (p.owner_id = $2 OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = $2))
                       AND (p.status IS NULL OR LOWER(TRIM(p.status)) != 'archived')
                     ORDER BY p.created_at DESC;`,
                    [mentorId, studentId]
                ),
                pool.query(
                    `SELECT COUNT(*)::int AS total_tasks,
                            COUNT(*) FILTER (WHERE LOWER(TRIM(COALESCE(t.status, ''))) IN ('completed', 'done'))::int AS completed_tasks,
                            COUNT(*) FILTER (WHERE LOWER(TRIM(COALESCE(t.status, ''))) NOT IN ('completed', 'done'))::int AS pending_tasks
                     FROM tasks t
                     JOIN projects p ON p.id = t.project_id
                     WHERE (EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = p.id AND pmn.user_id = $1) OR (NOT EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = p.id) AND EXISTS (SELECT 1 FROM users u WHERE u.id = $2 AND u.mentor_id = $1)))
                       AND (p.owner_id = $2 OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = $2))
                       AND (p.status IS NULL OR LOWER(TRIM(p.status)) != 'archived')
                       AND t.assigned_to = $2;`,
                    [mentorId, studentId]
                ),
                pool.query(
                    `SELECT DISTINCT t.*, p.title AS project_title,
                            u_a.name AS assignee_name, u_a.email AS assignee_email,
                            u_c.name AS creator_name, u_c.email AS creator_email
                     FROM tasks t
                     JOIN projects p ON p.id = t.project_id
                     LEFT JOIN users u_a ON u_a.id = t.assigned_to
                     LEFT JOIN users u_c ON u_c.id = t.created_by
                     WHERE (EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = p.id AND pmn.user_id = $1) OR (NOT EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = p.id) AND EXISTS (SELECT 1 FROM users u WHERE u.id = $2 AND u.mentor_id = $1)))
                       AND (p.owner_id = $2 OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = $2))
                       AND (p.status IS NULL OR LOWER(TRIM(p.status)) != 'archived')
                       AND t.assigned_to = $2
                     ORDER BY t.created_at DESC
                     LIMIT 100;`,
                    [mentorId, studentId]
                ),
            ]);

            const projectIds = projectsRes.rows.map((p) => p.id);
            const taskRows = tasksRes.rows;

            const activitiesRes = await pool.query(
                `SELECT a.*, u.name AS user_name, u.email AS user_email, u.role AS user_role,
                        p.title AS project_title
                 FROM activities a
                 LEFT JOIN users u ON u.id = a.user_id
                 LEFT JOIN projects p ON p.id = a.project_id
                 WHERE (
                     ($2::int[] IS NOT NULL AND a.project_id = ANY($2))
                     OR (a.user_id = $1 AND a.project_id IS NULL)
                 ) AND ${NON_AUTH_ACTIVITY_PREDICATE("a")}
                 ORDER BY a.created_at DESC
                 LIMIT 25;`,
                [studentId, projectIds.length > 0 ? projectIds : null]
            );

            const taskCountsRow = taskCountsRes.rows[0] || {};
            const totalTasks = Number(taskCountsRow.total_tasks || 0);
            const completedTasks = Number(taskCountsRow.completed_tasks || 0);
            const pendingTasks = Math.max(0, totalTasks - completedTasks);
            const completionRate = totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;

            const seenPids = new Set();
            const teams = [];
            for (const p of projectsRes.rows) {
                if (seenPids.has(p.id)) continue;
                seenPids.add(p.id);
                const totalT = Number(p.total_tasks || 0);
                const compT = Number(p.completed_tasks || 0);
                const taskProgressRate = totalT > 0 ? Math.round((compT / totalT) * 100) : 0;
                const status = String(p.status).toLowerCase() === "completed" && (totalT === 0 || compT < totalT)
                    ? (compT > 0 ? "In Progress" : "Planning")
                    : p.status;
                teams.push({
                    id: p.id,
                    _id: p.id,
                    title: p.title,
                    name: p.title,
                    status,
                    priority: p.priority,
                    progress: taskProgressRate,
                    deadline: p.deadline,
                    isLeader: Boolean(p.is_leader),
                    teamLeader: p.owner_id ? { id: p.owner_id, name: p.owner_name, email: p.owner_email } : null,
                    taskProgress: {
                        total: totalT,
                        completed: compT,
                        pending: totalT - compT,
                        completionRate: taskProgressRate,
                    },
                });
            }

            const projectCount = teams.length;
            const leaderProjectsCount = teams.filter((t) => t.isLeader).length;
            const isLeaderAny = leaderProjectsCount > 0;
            const formattedTasks = taskRows.map((t) => formatTask(t));

            return {
                student: safeUser(student),
                team: teams[0] || null,
                project: teams[0] || null,
                teams,
                projects: teams,
                projectCount,
                teamCount: projectCount,
                leaderProjectsCount,
                isLeader: isLeaderAny,
                tasks: formattedTasks,
                taskProgress: {
                    total: totalTasks,
                    completed: completedTasks,
                    totalTasks,
                    completedTasks,
                    pending: pendingTasks,
                    pendingTasks,
                    completionRate,
                },
                totalTasks,
                completedTasks,
                pendingTasks,
                completionRate,
                taskProgressRate: completionRate,
                recentActivities: activitiesRes.rows.map(formatActivityRow),
            };
        });

        return res.status(200).json({
            success: true,
            ...detail,
            data: detail,
        });
    } catch (error) {
        next(error);
    }
};

// ==========================================
// 4. GET /api/mentor/teams
// ==========================================
export const getMentorTeams = async (req, res, next) => {
    try {
        const mentorId = req.user.id;
        const parsedLimit = parsePositiveInt(req.query?.limit);
        const limit = parsedLimit ? Math.min(300, parsedLimit) : 200;
        const parsedOffset = Number.parseInt(String(req.query?.offset ?? "0"), 10);
        const offset = Number.isSafeInteger(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;
        const cacheKey = `mentor:teams:u:${mentorId}:l:${limit}:o:${offset}`;

        const result = await readCache.getOrSet(cacheKey, async () => {
            const { rows: projects } = await pool.query(
                `SELECT p.id, p.title, p.description, p.status, p.priority, p.deadline,
                        p.owner_id, p.github_url, p.demo_url, p.ppt_url, p.created_at, p.updated_at,
                        o.name AS owner_name, o.email AS owner_email, o.roll_no AS owner_roll_no,
                        COUNT(*) OVER()::int AS total_count
                 FROM projects p
                 LEFT JOIN users o ON o.id = p.owner_id
                 WHERE EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = p.id AND pmn.user_id = $1)
                   AND (p.status IS NULL OR LOWER(TRIM(p.status)) != 'archived')
                 ORDER BY p.updated_at DESC, p.id DESC
                 LIMIT $2 OFFSET $3;`,
                [mentorId, limit, offset]
            );

            if (projects.length === 0) return { teams: [], totalCount: 0 };
            const totalCount = Number(projects[0].total_count || projects.length);
            const projectIds = projects.map((p) => p.id);

            const [membersRes, taskStatsRes, mentorsMap] = await Promise.all([
                pool.query(
                    `SELECT pm.project_id, pm.role, u.id, u.name, u.email, u.roll_no, u.phone
                     FROM project_members pm
                     JOIN users u ON u.id = pm.user_id
                     WHERE pm.project_id = ANY($1)
                     ORDER BY u.name ASC;`,
                    [projectIds]
                ),
                pool.query(
                    `SELECT project_id,
                            COUNT(*)::int AS total_tasks,
                            COUNT(*) FILTER (WHERE LOWER(TRIM(COALESCE(status, ''))) IN ('completed', 'done'))::int AS completed_tasks
                     FROM tasks
                     WHERE project_id = ANY($1)
                     GROUP BY project_id;`,
                    [projectIds]
                ),
                getProjectMentorsMap(projectIds),
            ]);

            const taskStatsMap = new Map(taskStatsRes.rows.map((r) => [Number(r.project_id), r]));
            const membersByProject = new Map();
            for (const m of membersRes.rows) {
                if (!membersByProject.has(m.project_id)) membersByProject.set(m.project_id, []);
                membersByProject.get(m.project_id).push({
                    id: m.id,
                    _id: m.id,
                    name: m.name,
                    email: m.email,
                    roll_no: m.roll_no || "",
                    phone: m.phone || "",
                    role: m.role || "member",
                });
            }

            const teams = projects.map((p) => {
                const members = (membersByProject.get(p.id) || []).filter((m) => String(m.id) !== String(p.owner_id));
                const projectMentors = mentorsMap.get(p.id) || [];
                const teamLeader = p.owner_id
                    ? { id: p.owner_id, _id: p.owner_id, name: p.owner_name || "Lead", email: p.owner_email || "", roll_no: p.owner_roll_no || "", role: "lead" }
                    : null;
                const stats = taskStatsMap.get(Number(p.id));
                const totalT = stats ? Number(stats.total_tasks || 0) : 0;
                const compT = stats ? Number(stats.completed_tasks || 0) : 0;
                const resources = {
                    githubUrl: p.github_url || "",
                    demoUrl: p.demo_url || "",
                    pptUrl: p.ppt_url || "",
                };
                const taskProgressRate = totalT > 0 ? Math.round((compT / totalT) * 100) : 0;
                const status = String(p.status).toLowerCase() === "completed" && (totalT === 0 || compT < totalT)
                    ? (compT > 0 ? "In Progress" : "Planning")
                    : p.status;
                return {
                    id: p.id,
                    _id: p.id,
                    projectId: p.id,
                    title: p.title,
                    name: p.title,
                    description: p.description || "",
                    status,
                    priority: p.priority,
                    progress: taskProgressRate,
                    deadline: p.deadline,
                    mentor: projectMentors[0] || null,
                    mentors: projectMentors,
                    teamLeader,
                    owner: teamLeader,
                    members,
                    memberCount: members.length + (teamLeader ? 1 : 0),
                    resources,
                    deliverables: resources,
                    taskProgress: {
                        total: totalT,
                        completed: compT,
                        pending: totalT - compT,
                        completionRate: taskProgressRate,
                    },
                    createdAt: p.created_at,
                    updatedAt: p.updated_at,
                };
            });
            return { teams, totalCount };
        });

        return res.status(200).json({
            success: true,
            count: result.teams.length,
            totalCount: result.totalCount,
            limit,
            offset,
            hasMore: offset + result.teams.length < result.totalCount,
            teams: result.teams,
            data: result.teams,
        });
    } catch (error) {
        next(error);
    }
};

// ==========================================
// 5. GET /api/mentor/teams/:projectId
// ==========================================
export const getMentorTeamById = async (req, res, next) => {
    try {
        const mentorId = req.user.id;
        const projectId = parsePositiveInt(req.params.projectId);
        if (!projectId) {
            return res.status(400).json({ success: false, message: "Valid project ID is required" });
        }

        const projCheck = await pool.query(
            `SELECT p.*, o.name AS owner_name, o.email AS owner_email, o.roll_no AS owner_roll_no
             FROM projects p
             LEFT JOIN users o ON o.id = p.owner_id
             WHERE p.id = $1 AND (p.status != 'Archived' OR p.status IS NULL);`,
            [projectId]
        );
        if (projCheck.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Team/Project not found" });
        }

        const project = projCheck.rows[0];
        const allowedMentor = await isUserProjectMentor(projectId, mentorId);
        if (!allowedMentor) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. You are not an assigned mentor for this team.",
            });
        }

        const cacheKey = `mentor:team:u:${mentorId}:pid:${projectId}`;
        const detail = await readCache.getOrSet(cacheKey, async () => {
            const [membersRes, projectMentors, tasksRes, activitiesRes, invitesRes, removalRequests] = await Promise.all([
                pool.query(
                    `SELECT pm.role, u.id, u.name, u.email, u.roll_no, u.phone, u.is_active
                     FROM project_members pm
                     JOIN users u ON u.id = pm.user_id
                     WHERE pm.project_id = $1
                     ORDER BY u.name ASC;`,
                    [projectId]
                ),
                getProjectMentors(projectId),
                pool.query(
                    `SELECT t.*, p.title AS project_title,
                            u_a.name AS assignee_name, u_a.email AS assignee_email,
                            u_c.name AS creator_name, u_c.email AS creator_email
                     FROM tasks t
                     LEFT JOIN projects p ON p.id = t.project_id
                     LEFT JOIN users u_a ON u_a.id = t.assigned_to
                     LEFT JOIN users u_c ON u_c.id = t.created_by
                     WHERE t.project_id = $1
                     ORDER BY t.created_at DESC
                     LIMIT 200;`,
                    [projectId]
                ),
                pool.query(
                    `SELECT a.*, u.name AS user_name, u.email AS user_email, u.role AS user_role,
                            p.title AS project_title
                     FROM activities a
                     LEFT JOIN users u ON u.id = a.user_id
                     LEFT JOIN projects p ON p.id = a.project_id
                     WHERE a.project_id = $1
                       AND ${NON_AUTH_ACTIVITY_PREDICATE("a")}
                     ORDER BY a.created_at DESC
                     LIMIT 30;`,
                    [projectId]
                ),
                pool.query(
                    `SELECT i.id, i.project_id, i.recipient_id, i.recipient_email, i.role, i.status, i.token, i.expires_at, i.created_at,
                            r.name AS recipient_name, r.email AS recipient_user_email, r.roll_no AS recipient_roll_no
                     FROM invitations i
                     LEFT JOIN users r ON r.id = i.recipient_id
                     WHERE i.project_id = $1
                       AND i.status IN ('Pending', 'Expired')
                       AND LOWER(COALESCE(i.role, 'member')) != 'mentor'
                     ORDER BY i.created_at DESC, i.id DESC;`,
                    [projectId]
                ),
                getProjectRemovalRequests(projectId, { status: "Pending" }),
            ]);

            const filteredInviteRows = filterPendingStudentInvites(invitesRes.rows, {
                projectOwnerId: project.owner_id,
                projectOwnerEmail: project.owner_email,
                activeMembers: membersRes.rows,
            });

            const pendingInvitations = await Promise.all(
                filteredInviteRows.map(async (inv) => {
                    let token = inv.token;
                    if (!token) {
                        token = crypto.randomBytes(32).toString("hex");
                        await pool.query("UPDATE invitations SET token = $1 WHERE id = $2;", [token, inv.id]).catch(() => { });
                    }
                    const expiresAt = inv.expires_at || new Date(new Date(inv.created_at).getTime() + 48 * 60 * 60 * 1000).toISOString();
                    const isExpired = inv.status === "Expired" || (expiresAt && new Date(expiresAt) <= new Date());
                    const effectiveStatus = isExpired ? "Expired" : (inv.status || "Pending");
                    if (isExpired && inv.status === "Pending") {
                        pool.query("UPDATE invitations SET status = 'Expired' WHERE id = $1;", [inv.id]).catch(() => { });
                    }

                    return {
                        id: inv.id,
                        _id: inv.id,
                        projectId,
                        recipientEmail: inv.recipient_email,
                        recipient: {
                            id: inv.recipient_id || null,
                            _id: inv.recipient_id || null,
                            name: inv.recipient_name || inv.recipient_email,
                            email: inv.recipient_user_email || inv.recipient_email,
                            roll_no: inv.recipient_roll_no || "",
                        },
                        role: String(inv.role || "member").trim().toLowerCase(),
                        status: effectiveStatus,
                        isExpired,
                        invitationUrl: token ? buildInvitationUrl(req, token) : undefined,
                        expiresAt,
                        createdAt: inv.created_at,
                    };
                })
            );

            const teamLeader = project.owner_id
                ? {
                    id: project.owner_id,
                    _id: project.owner_id,
                    name: project.owner_name || "Lead",
                    email: project.owner_email || "",
                    roll_no: project.owner_roll_no || "",
                    role: "lead",
                }
                : null;

            const members = membersRes.rows
                .filter((m) => String(m.id) !== String(project.owner_id))
                .map((m) => ({
                    id: m.id,
                    _id: m.id,
                    name: m.name,
                    email: m.email,
                    roll_no: m.roll_no || "",
                    phone: m.phone || "",
                    is_active: Boolean(m.is_active),
                    role: m.role || "member",
                }));

            const formattedTasks = tasksRes.rows.map((t) => formatTask(t));
            const completedTasks = formattedTasks.filter((t) => t.status === "Completed").length;
            const totalTasks = formattedTasks.length;

            const resources = {
                githubUrl: project.github_url || "",
                demoUrl: project.demo_url || "",
                pptUrl: project.ppt_url || "",
            };

            const taskProgressRate = totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;
            const status = String(project.status).toLowerCase() === "completed" && (totalTasks === 0 || completedTasks < totalTasks)
                ? (completedTasks > 0 ? "In Progress" : "Planning")
                : project.status;

            const team = {
                id: project.id,
                _id: project.id,
                projectId: project.id,
                title: project.title,
                name: project.title,
                description: project.description || "",
                status,
                priority: project.priority,
                progress: taskProgressRate,
                deadline: project.deadline,
                mentor: projectMentors[0] || null,
                mentors: projectMentors,
                teamLeader,
                owner: teamLeader,
                members,
                memberCount: members.length + (teamLeader ? 1 : 0),
                resources,
                deliverables: resources,
                taskProgress: {
                    total: totalTasks,
                    completed: completedTasks,
                    pending: totalTasks - completedTasks,
                    completionRate: taskProgressRate,
                },
                mentorReview: project.mentor_review || null,
                reviewedAt: project.reviewed_at || null,
                createdAt: project.created_at,
                updatedAt: project.updated_at,
            };

            return {
                team,
                project: team,
                mentor: projectMentors[0] || null,
                mentors: projectMentors,
                members,
                teamLeader,
                pendingInvitations,
                resources,
                tasks: formattedTasks,
                recentActivities: activitiesRes.rows.map(formatActivityRow),
                mentorReview: project.mentor_review || null,
                reviewedAt: project.reviewed_at || null,
                removalRequests,
            };
        });

        return res.status(200).json({
            success: true,
            ...detail,
            data: detail,
        });
    } catch (error) {
        next(error);
    }
};

// ==========================================
// 6b. POST /api/mentor/teams/:projectId/review
// Project-Level Mentor Review (Strict Unlock Condition)
// ==========================================
export const submitMentorProjectReview = async (req, res, next) => {
    try {
        const mentorId = req.user.id;
        const projectId = parsePositiveInt(req.params.projectId);
        if (!projectId) {
            return res.status(400).json({ success: false, message: "Valid project ID is required" });
        }

        const reviewText = String(req.body.review ?? req.body.mentorReview ?? req.body.feedback ?? "").trim();
        if (!reviewText || reviewText.length < 5) {
            return res.status(400).json({
                success: false,
                message: "Please provide a substantive review (minimum 5 characters).",
            });
        }
        if (reviewText.length > 5000) {
            return res.status(400).json({
                success: false,
                message: "Review text cannot exceed 5000 characters.",
            });
        }

        const projRes = await pool.query(
            `SELECT p.*, o.name AS owner_name, o.email AS owner_email
             FROM projects p
             LEFT JOIN users o ON o.id = p.owner_id
             WHERE p.id = $1 AND (p.status != 'Archived' OR p.status IS NULL);`,
            [projectId]
        );
        if (projRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Team/Project not found" });
        }

        const project = projRes.rows[0];
        if (!(await isUserProjectMentor(projectId, mentorId))) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. You are not an assigned Faculty Mentor for this project.",
            });
        }

        // Strict Multi-Condition Unlock Validation:
        // 1. All tasks 100% completed (at least 1 task must exist)
        const taskStats = await pool.query(
            `SELECT COUNT(*)::int as total_tasks,
                    COUNT(CASE WHEN status = 'Completed' THEN 1 END)::int as completed_tasks
             FROM tasks WHERE project_id = $1;`,
            [projectId]
        );
        const { total_tasks, completed_tasks } = taskStats.rows[0];
        if (total_tasks === 0 || completed_tasks !== total_tasks) {
            return res.status(400).json({
                success: false,
                message: "Review locked: All project tasks must be 100% completed (at least 1 task required) before a mentor review can be submitted.",
            });
        }

        // 2. Project status must be explicitly 'Completed'
        if (String(project.status || "").trim().toLowerCase() !== "completed") {
            return res.status(400).json({
                success: false,
                message: "Review locked: The project status must be saved as 'Completed' before a mentor review can be submitted.",
            });
        }

        // 3. Fully uploaded: Both PPT and Live Demo links must be present and valid
        const hasPpt = isPresentHttpUrl(project.ppt_url);
        const hasDemo = isPresentHttpUrl(project.demo_url);
        if (!hasPpt || !hasDemo) {
            return res.status(400).json({
                success: false,
                message: "Review locked: Both Presentation Slides (PPT) and Live Demo links must be uploaded before a mentor review can be submitted.",
            });
        }

        // Persist mentor review and reviewed_at timestamp
        const { rows: updatedRows } = await pool.query(
            `UPDATE projects
             SET mentor_review = $1, reviewed_at = NOW(), updated_at = NOW()
             WHERE id = $2
             RETURNING id, title, status, mentor_review, reviewed_at, updated_at;`,
            [reviewText, projectId]
        );

        const updatedProject = updatedRows[0];
        invalidateAllCaches();

        // Audit log
        await logActivity({
            projectId,
            userId: mentorId,
            action: "MENTOR_PROJECT_REVIEWED",
            description: `Faculty Mentor ${req.user.name} reviewed and finalized project "${project.title}"`,
            entityType: "project",
            entityId: projectId,
        });

        // Notify Project Owner and Squad Members
        const membersRes = await pool.query(
            "SELECT user_id FROM project_members WHERE project_id = $1",
            [projectId]
        );
        const recipientIds = new Set();
        if (project.owner_id) recipientIds.add(project.owner_id);
        membersRes.rows.forEach((m) => recipientIds.add(m.user_id));
        recipientIds.delete(mentorId);

        const io = req.app?.get("io");
        for (const uid of recipientIds) {
            await createNotification({
                userId: uid,
                title: "Faculty Mentor Review Published",
                message: `Faculty Mentor ${req.user.name} has submitted the official project review for "${project.title}".`,
                type: "mentor_review",
                link: "/projects",
                projectId,
                io,
            });
        }

        if (io) {
            io.to(`project:${projectId}`).emit("project:mentor_reviewed", {
                projectId,
                mentorReview: updatedProject.mentor_review,
                reviewedAt: updatedProject.reviewed_at,
                mentor: {
                    id: req.user.id,
                    name: req.user.name,
                    email: req.user.email,
                },
            });
        }

        return res.status(200).json({
            success: true,
            message: "Project review submitted successfully.",
            mentorReview: updatedProject.mentor_review,
            reviewedAt: updatedProject.reviewed_at,
            project: updatedProject,
        });
    } catch (error) {
        next(error);
    }
};

// ==========================================
// 6. PATCH /api/mentor/teams/:projectId/leader
// Assigned Faculty Mentor can reassign Team Leader among students on their team
// ==========================================
export const switchTeamLeader = async (req, res, next) => {
    try {
        const projectId = parsePositiveInt(req.params.projectId);
        const targetUserId = extractTargetLeaderId(req.body);

        if (!projectId || !targetUserId) {
            return res.status(400).json({
                success: false,
                message: "Valid projectId and target student ID (newLeaderId) are required.",
            });
        }

        const result = await reassignProjectTeamLeader({
            projectId,
            targetUserId,
            actor: req.user,
            io: req.app?.get("io"),
            req,
            requireAssignedMentorOnly: true,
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

// ==========================================
// 6c. POST /api/mentor/teams/:projectId/invitations
// Assigned Faculty Mentor invites a student to join their mentored project
// ==========================================
export const inviteMentorTeamStudent = async (req, res, next) => {
    try {
        const mentorId = req.user.id;
        const projectId = parsePositiveInt(req.params.projectId);
        const { studentId, userId, role: requestedRole } = pickAllowedFields(req.body, [
            "studentId",
            "userId",
            "role",
        ]);

        const normalizedReqRole = String(requestedRole || "member").trim().toLowerCase();
        const inviteRole =
            normalizedReqRole === "leader" || normalizedReqRole === "lead" ? "leader" : "member";

        if (!projectId) {
            return res.status(400).json({ success: false, message: "Valid projectId is required" });
        }

        const parsedStudentId = parsePositiveInt(studentId ?? userId);
        if (!parsedStudentId) {
            return res.status(400).json({
                success: false,
                message: "Please select an existing, verified student registered on CollabX.",
            });
        }

        const projRes = await pool.query(
            "SELECT id, title, owner_id, status FROM projects WHERE id = $1 AND (status IS NULL OR LOWER(TRIM(status)) != 'archived');",
            [projectId]
        );
        if (projRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Team/Project not found" });
        }

        const project = projRes.rows[0];
        if (!(await isUserProjectMentor(projectId, mentorId))) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. You can only invite students to projects assigned to you.",
            });
        }

        const uRes = await pool.query(
            "SELECT id, name, email, roll_no, role, is_active, is_verified FROM users WHERE id = $1 LIMIT 1;",
            [parsedStudentId]
        );
        const targetUser = uRes.rows[0] || null;
        if (!targetUser) {
            return res.status(404).json({ success: false, message: "Selected student not found" });
        }
        if (
            !targetUser.is_active ||
            targetUser.is_verified === false ||
            String(targetUser.role || "student").toLowerCase().trim() !== "student"
        ) {
            return res.status(400).json({
                success: false,
                message: "Only active, verified student accounts registered on CollabX can be invited.",
            });
        }

        const cleanEmail = String(targetUser.email || "").trim().toLowerCase();
        if (!cleanEmail) {
            return res.status(400).json({
                success: false,
                message: "Selected student does not have a valid registered email address.",
            });
        }

        if (Number(targetUser.id) === Number(project.owner_id)) {
            return res.status(400).json({
                success: false,
                message: `${targetUser.name} is already the Team Leader of this project.`,
            });
        }
        const memberCheck = await pool.query(
            "SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2 LIMIT 1;",
            [projectId, targetUser.id]
        );
        if (memberCheck.rows.length > 0) {
            return res.status(400).json({
                success: false,
                message: `${targetUser.name} is already a member of this team.`,
            });
        }

        const existingActive = await pool.query(
            `SELECT id, status, expires_at
             FROM invitations
             WHERE project_id = $1
               AND (recipient_id = $2 OR LOWER(recipient_email) = LOWER($3))
               AND status = 'Pending'
               AND (expires_at IS NULL OR expires_at > NOW())
               AND ($4::boolean = FALSE OR LOWER(COALESCE(role, 'member')) NOT IN ('leader', 'lead'))
             LIMIT 1;`,
            [projectId, targetUser.id, cleanEmail, Boolean(project.owner_id && inviteRole !== "leader")]
        );
        if (existingActive.rows.length > 0) {
            return res.status(400).json({
                success: false,
                message: "An active invitation is already pending for this student (valid for 48 hours). You can copy or re-send it from Team Members.",
            });
        }

        if (inviteRole === "leader") {
            if (project.owner_id) {
                return res.status(400).json({
                    success: false,
                    message: "This project already has an active Team Leader. Use Change Team Leader to reassign leadership.",
                });
            }
            const existingPendingLeader = await pool.query(
                `SELECT id
                 FROM invitations
                 WHERE project_id = $1
                   AND LOWER(COALESCE(role, 'member')) IN ('leader', 'lead')
                   AND status = 'Pending'
                   AND (expires_at IS NULL OR expires_at > NOW())
                 LIMIT 1;`,
                [projectId]
            );
            if (existingPendingLeader.rows.length > 0) {
                return res.status(400).json({
                    success: false,
                    message: "A Team Leader invitation is already pending on this project. Cancel it first before inviting another Team Leader.",
                });
            }
        }

        const inviteResult = await createAndSendStudentInvitation({
            req,
            projectId,
            projectTitle: project.title,
            senderId: mentorId,
            senderName: req.user.name,
            senderRoleLabel: "Faculty Mentor",
            recipientEmail: cleanEmail,
            recipientId: targetUser.id,
            recipientName: targetUser.name,
            inviteRole,
            initialStatus: "Pending",
        });

        if (!inviteResult?.invitation) {
            return res.status(500).json({ success: false, message: "Unable to create invitation" });
        }

        const io = req.app?.get("io");
        await createNotification({
            userId: targetUser.id,
            title: inviteRole === "leader" ? "Team Leader Invitation" : "Team Invitation",
            message:
                inviteRole === "leader"
                    ? `Faculty Mentor ${req.user.name} invited you to lead project "${project.title}" as Team Leader (valid for 48 hours).`
                    : `Faculty Mentor ${req.user.name} invited you to join project "${project.title}" (valid for 48 hours).`,
            type: "invitation",
            link: "/notifications",
            projectId,
            io,
        });

        await logActivity({
            projectId,
            userId: mentorId,
            action: inviteRole === "leader" ? "TEAM_LEADER_INVITED" : "MEMBER_INVITED",
            description: `Mentor ${req.user.name} sent a ${inviteRole === "leader" ? "Team Leader" : "squad"} invitation to ${cleanEmail} for "${project.title}" (valid for 48 hours)`,
            entityType: "Invitation",
            entityId: inviteResult.invitation.id,
        });

        invalidateAllCaches();

        return res.status(201).json({
            success: true,
            message: `Invitation email and notification sent to ${targetUser.name} (valid for 48 hours).`,
            invitation: {
                id: inviteResult.invitation.id,
                _id: inviteResult.invitation.id,
                projectId,
                recipientEmail: inviteResult.invitation.recipient_email,
                role: inviteResult.invitation.role,
                status: inviteResult.invitation.status,
                expiresAt: inviteResult.invitation.expires_at,
                isExpired: false,
                invitationUrl: inviteResult.invitationUrl,
                emailQueued: Boolean(inviteResult.emailQueued),
                recipient: {
                    id: targetUser.id,
                    name: targetUser.name,
                    email: targetUser.email,
                    roll_no: targetUser.roll_no || "",
                },
            },
        });
    } catch (error) {
        next(error);
    }
};

// ==========================================
// 6d. POST /api/mentor/teams/:projectId/mentors
// Assigned Faculty Mentor adds another Faculty Mentor to the same project
// ==========================================
export const addMentorToProject = async (req, res, next) => {
    const client = await pool.connect();
    let inTx = false;
    try {
        const actorMentorId = req.user.id;
        const projectId = parsePositiveInt(req.params.projectId);
        const { mentorId, mentor_id, email } = pickAllowedFields(req.body, [
            "mentorId",
            "mentor_id",
            "email",
        ]);

        if (!projectId) {
            return res.status(400).json({ success: false, message: "Valid projectId is required" });
        }

        const projRes = await pool.query(
            "SELECT id, title, owner_id, status FROM projects WHERE id = $1 AND (status IS NULL OR LOWER(TRIM(status)) != 'archived');",
            [projectId]
        );
        if (projRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Team/Project not found" });
        }

        const project = projRes.rows[0];
        if (!(await isUserProjectMentor(projectId, actorMentorId))) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. Only an assigned mentor on this project can add another mentor.",
            });
        }

        let targetMentor = null;
        const parsedMentorId = parsePositiveInt(mentorId ?? mentor_id);
        if (parsedMentorId) {
            const mRes = await pool.query(
                "SELECT id, name, email, roll_no, phone, role, is_active, is_verified FROM users WHERE id = $1 LIMIT 1;",
                [parsedMentorId]
            );
            targetMentor = mRes.rows[0] || null;
        } else if (typeof email === "string" && email.trim()) {
            const mRes = await pool.query(
                "SELECT id, name, email, roll_no, phone, role, is_active, is_verified FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1;",
                [email.trim().toLowerCase()]
            );
            targetMentor = mRes.rows[0] || null;
        } else {
            return res.status(400).json({
                success: false,
                message: "Please select an active Faculty Mentor to add.",
            });
        }

        const targetRole = String(targetMentor?.role || "").trim().toLowerCase();
        if (
            !targetMentor ||
            !targetMentor.is_active ||
            targetMentor.is_verified === false ||
            (targetRole !== "mentor" && targetRole !== "faculty")
        ) {
            return res.status(400).json({
                success: false,
                message: "Selected user must be an active, verified Faculty Mentor account.",
            });
        }

        if (await isUserProjectMentor(projectId, targetMentor.id)) {
            return res.status(400).json({
                success: false,
                message: `${targetMentor.name} is already a mentor for this project.`,
            });
        }

        await client.query("BEGIN");
        inTx = true;

        await addProjectMentorRecord({
            projectId,
            mentorId: targetMentor.id,
            addedBy: actorMentorId,
            client,
        });

        await client.query(
            `UPDATE invitations
             SET status = 'Accepted', recipient_id = COALESCE(recipient_id, $2)
             WHERE project_id = $1
               AND LOWER(COALESCE(role, 'member')) = 'mentor'
               AND status IN ('Pending', 'Expired')
               AND (recipient_id = $2 OR LOWER(recipient_email) = LOWER($3));`,
            [projectId, targetMentor.id, targetMentor.email]
        );

        await logActivity({
            projectId,
            userId: actorMentorId,
            action: "MENTOR_ADDED",
            description: `Mentor ${req.user.name} added ${targetMentor.name} as a co-mentor for "${project.title}"`,
            entityType: "Project",
            entityId: projectId,
            metadata: {
                addedByMentorId: actorMentorId,
                addedMentorId: targetMentor.id,
                addedMentorName: targetMentor.name,
            },
            client,
        });

        const membersRes = await client.query(
            `SELECT DISTINCT uid FROM (
                SELECT owner_id AS uid FROM projects WHERE id = $1 AND owner_id IS NOT NULL
                UNION
                SELECT user_id AS uid FROM project_members WHERE project_id = $1
                UNION
                SELECT user_id AS uid FROM project_mentors WHERE project_id = $1
            ) t WHERE uid IS NOT NULL AND uid != $2;`,
            [projectId, actorMentorId]
        );

        const createdNotifs = [];
        for (const r of membersRes.rows) {
            const uid = Number(r.uid);
            const isAddedTarget = uid === Number(targetMentor.id);
            const created = await createNotification({
                userId: uid,
                title: isAddedTarget ? "Added as Project Mentor" : "New Co-Mentor Added",
                message: isAddedTarget
                    ? `${req.user.name} added you as a Faculty Mentor for project "${project.title}".`
                    : `${req.user.name} added Faculty Mentor ${targetMentor.name} to project "${project.title}".`,
                type: "mentor_assignment",
                client,
            });
            if (created) createdNotifs.push(created);
        }

        await client.query("COMMIT");
        inTx = false;

        invalidateAllCaches();

        const io = req.app?.get("io");
        if (io) {
            for (const n of createdNotifs) {
                io.to(`user:${n.user_id}`).emit("notification:new", {
                    id: n.id,
                    _id: n.id,
                    title: n.title,
                    message: n.message,
                    type: n.type,
                    project: projectId,
                    isRead: false,
                    createdAt: n.created_at,
                });
            }
            const evt = { projectId, mentorId: targetMentor.id, action: "mentor_added" };
            io.to(`user:${targetMentor.id}`).emit("collabx_projects_updated", evt);
            io.to(`user:${targetMentor.id}`).emit("collabx_team_updated", evt);
            io.to(`project_${projectId}_official`).emit("collabx_team_updated", evt);
            io.to(`project_${projectId}_official`).emit("collabx_projects_updated", evt);
        }

        const mentors = await getProjectMentors(projectId);

        return res.status(201).json({
            success: true,
            message: `${targetMentor.name} has been added as a mentor for "${project.title}".`,
            mentor: {
                id: targetMentor.id,
                _id: targetMentor.id,
                name: targetMentor.name,
                email: targetMentor.email,
                roll_no: targetMentor.roll_no || "",
                phone: targetMentor.phone || "",
            },
            mentors,
        });
    } catch (error) {
        if (inTx) {
            try {
                await client.query("ROLLBACK");
            } catch {
                // ignore
            }
        }
        next(error);
    } finally {
        client.release();
    }
};

// ==========================================
// 7. POST /api/mentor/tasks
// ==========================================
export const createMentorTask = async (req, res, next) => {
    try {
        const mentorId = req.user.id;
        const {
            title,
            description,
            projectId,
            project_id,
            assignedTo,
            assigned_to,
            priority,
            dueDate,
            due_date,
        } = pickAllowedFields(req.body, [
            "title",
            "description",
            "projectId",
            "project_id",
            "assignedTo",
            "assigned_to",
            "priority",
            "dueDate",
            "due_date",
        ]);

        if (typeof title !== "string" || !title.trim() || title.trim().length > MAX_TITLE_LEN) {
            return res.status(400).json({
                success: false,
                message: `Task title is required and cannot exceed ${MAX_TITLE_LEN} characters`,
            });
        }

        const cleanDescription = description !== undefined && description !== null ? String(description).trim() : "";
        if (cleanDescription.length > MAX_DESC_LEN) {
            return res.status(400).json({
                success: false,
                message: `Task description cannot exceed ${MAX_DESC_LEN} characters`,
            });
        }

        const parsedProjectId = parsePositiveInt(projectId ?? project_id);
        if (!parsedProjectId) {
            return res.status(400).json({ success: false, message: "Valid projectId is required" });
        }

        const projRes = await pool.query(
            "SELECT id, title, owner_id FROM projects WHERE id = $1 AND (status != 'Archived' OR status IS NULL);",
            [parsedProjectId]
        );
        if (projRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Team/Project not found" });
        }

        const project = projRes.rows[0];
        if (!(await isUserProjectMentor(parsedProjectId, mentorId))) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. You can only assign tasks to teams mentored by you.",
            });
        }

        let assigneeId = null;
        let assigneeObj = null;
        const rawAssignee = assignedTo ?? assigned_to;
        if (rawAssignee !== undefined && rawAssignee !== null && rawAssignee !== "") {
            assigneeId = parsePositiveInt(rawAssignee);
            if (!assigneeId) {
                return res.status(400).json({ success: false, message: "Valid assignedTo user ID is required" });
            }

            // Ensure assignee belongs to this authorized project (owner or member)
            const assigneeCheck = await pool.query(
                `SELECT u.id, u.name, u.email
                 FROM users u
                 WHERE u.id = $1 AND u.is_active = TRUE
                   AND (
                       $1 = $2
                       OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = $3 AND pm.user_id = $1)
                   );`,
                [assigneeId, project.owner_id, parsedProjectId]
            );
            if (assigneeCheck.rows.length === 0) {
                return res.status(403).json({
                    success: false,
                    message: "Tasks can only be assigned to active student members of this team",
                });
            }
            assigneeObj = {
                id: assigneeCheck.rows[0].id,
                _id: assigneeCheck.rows[0].id,
                name: assigneeCheck.rows[0].name,
                email: assigneeCheck.rows[0].email,
            };
        }

        let parsedDueDate = null;
        const rawDueDate = dueDate ?? due_date;
        if (rawDueDate !== undefined && rawDueDate !== null && rawDueDate !== "") {
            const d = new Date(rawDueDate);
            if (Number.isNaN(d.getTime())) {
                return res.status(400).json({ success: false, message: "Invalid dueDate format" });
            }
            parsedDueDate = d;
        }

        const taskPriority = normalizePriority(priority);
        const { rows } = await pool.query(
            `INSERT INTO tasks (project_id, title, description, status, priority, assigned_to, created_by, due_date, created_at, updated_at)
             VALUES ($1, $2, $3, 'Todo', $4, $5, $6, $7, NOW(), NOW())
             RETURNING *;`,
            [parsedProjectId, title.trim(), cleanDescription, taskPriority, assigneeId, mentorId, parsedDueDate]
        );

        const createdTask = rows[0];
        const io = req.app.get("io");

        await logActivity({
            projectId: parsedProjectId,
            userId: mentorId,
            action: "MENTOR_TASK_ASSIGNED",
            description: `Mentor ${req.user.name} assigned task "${createdTask.title}" in "${project.title}"`,
            entityType: "Task",
            entityId: createdTask.id,
            metadata: { assignedTo: assigneeId, priority: taskPriority },
        });

        if (assigneeId) {
            await createNotification({
                userId: assigneeId,
                title: "New Task Assigned by Mentor",
                message: `${req.user.name} assigned you "${createdTask.title}" in project "${project.title}".`,
                type: "task_assigned",
                link: "/tasks",
                projectId: parsedProjectId,
                io,
            });
        }

        invalidateAllCaches();

        const formatted = formatTask(
            createdTask,
            { id: project.id, _id: project.id, name: project.title, title: project.title },
            assigneeObj,
            { id: req.user.id, _id: req.user.id, name: req.user.name, email: req.user.email }
        );

        return res.status(201).json({
            success: true,
            message: "Task assigned successfully",
            task: formatted,
            data: formatted,
        });
    } catch (error) {
        next(error);
    }
};

// ==========================================
// 8. PATCH /api/mentor/tasks/:id/review
// ==========================================
export const reviewMentorTask = async (req, res, next) => {
    try {
        const mentorId = req.user.id;
        const taskId = parsePositiveInt(req.params.id);
        if (!taskId) {
            return res.status(400).json({ success: false, message: "Valid task ID is required" });
        }

        const { status, decision, approved, feedback, comment, notes } = pickAllowedFields(req.body, [
            "status",
            "decision",
            "approved",
            "feedback",
            "comment",
            "notes",
        ]);

        const { rows: taskRows } = await pool.query(
            `SELECT t.*, p.title AS project_title
             FROM tasks t
             JOIN projects p ON p.id = t.project_id
             WHERE t.id = $1;`,
            [taskId]
        );
        if (taskRows.length === 0) {
            return res.status(404).json({ success: false, message: "Task not found" });
        }

        const existingTask = taskRows[0];
        if (!(await isUserProjectMentor(existingTask.project_id, mentorId))) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. You can only review tasks belonging to your assigned teams.",
            });
        }

        let nextStatus = null;
        if (typeof approved === "boolean") {
            nextStatus = approved ? "Completed" : "In Progress";
        } else if (typeof decision === "string" && decision.trim()) {
            const d = decision.trim().toLowerCase();
            if (d === "approve" || d === "approved" || d === "complete" || d === "completed") {
                nextStatus = "Completed";
            } else if (d === "reject" || d === "rejected" || d === "request_changes" || d === "rework") {
                nextStatus = "In Progress";
            }
        } else if (status !== undefined) {
            nextStatus = normalizeStatus(status);
        }

        if (!nextStatus) {
            return res.status(400).json({
                success: false,
                message: "Provide a valid review decision ('approve' | 'request_changes'), boolean approved, or valid status",
            });
        }

        const reviewFeedback = String(feedback ?? comment ?? notes ?? "").trim().slice(0, 1000);
        const completedAt = nextStatus === "Completed" ? new Date() : null;

        const { rows: updatedRows } = await pool.query(
            `UPDATE tasks
             SET status = $1,
                 completed_at = $2,
                 updated_at = NOW()
             WHERE id = $3
             RETURNING *;`,
            [nextStatus, completedAt, taskId]
        );

        const updatedTask = updatedRows[0];
        const io = req.app.get("io");

        await logActivity({
            projectId: existingTask.project_id,
            userId: mentorId,
            action: "MENTOR_TASK_REVIEWED",
            description: `Mentor ${req.user.name} reviewed task "${existingTask.title}" -> ${nextStatus}`,
            entityType: "Task",
            entityId: taskId,
            metadata: {
                previousStatus: existingTask.status,
                newStatus: nextStatus,
                feedback: reviewFeedback || null,
                reviewedAt: new Date().toISOString(),
            },
        });

        if (existingTask.assigned_to) {
            const suffix = reviewFeedback ? ` Feedback: ${reviewFeedback}` : "";
            await createNotification({
                userId: existingTask.assigned_to,
                title: "Task Reviewed by Mentor",
                message: `${req.user.name} marked "${existingTask.title}" as ${nextStatus}.${suffix}`,
                type: "task_review",
                link: "/tasks",
                projectId: existingTask.project_id,
                io,
            });
        }

        invalidateAllCaches();

        const formatted = formatTask({
            ...updatedTask,
            project_title: existingTask.project_title,
        });

        return res.status(200).json({
            success: true,
            message: `Task reviewed and marked as ${nextStatus}`,
            task: formatted,
            review: {
                status: nextStatus,
                feedback: reviewFeedback || null,
                reviewedBy: req.user.id,
            },
        });
    } catch (error) {
        next(error);
    }
};

// ==========================================
// 9. GET /api/mentor/announcements & POST /api/mentor/announcements
// ==========================================
export const getMentorAnnouncements = async (req, res, next) => {
    try {
        const mentorId = req.user.id;
        const cacheKey = `mentor:announcements:u:${mentorId}`;

        const announcements = await readCache.getOrSet(cacheKey, async () => {
            const { rows } = await pool.query(
                `SELECT a.*, u.name AS creator_name, u.email AS creator_email, u.role AS creator_role,
                        p.title AS project_title
                 FROM announcements a
                 LEFT JOIN users u ON u.id = a.created_by
                 LEFT JOIN projects p ON p.id = a.project_id
                 WHERE (a.project_id IS NULL AND a.target_role IN ('all', 'mentor'))
                    OR a.project_id IN (
                        SELECT id FROM projects p
                        WHERE EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = p.id AND pmn.user_id = $1)
                          AND (p.status != 'Archived' OR p.status IS NULL)
                    )
                 ORDER BY a.created_at DESC
                 LIMIT 100;`,
                [mentorId]
            );
            return rows.map(formatAnnouncementRow);
        });

        return res.status(200).json({
            success: true,
            count: announcements.length,
            announcements,
            data: announcements,
        });
    } catch (error) {
        next(error);
    }
};

export const createMentorAnnouncement = async (req, res, next) => {
    try {
        const mentorId = req.user.id;
        const { title, content, projectId, project_id } = pickAllowedFields(req.body, [
            "title",
            "content",
            "projectId",
            "project_id",
        ]);

        if (typeof title !== "string" || title.trim().length < 2 || title.trim().length > 200) {
            return res.status(400).json({ success: false, message: "Announcement title must be 2 to 200 characters" });
        }

        if (typeof content !== "string" || content.trim().length < 2 || content.trim().length > 5000) {
            return res.status(400).json({ success: false, message: "Announcement content must be 2 to 5000 characters" });
        }

        const parsedProjectId = parsePositiveInt(projectId ?? project_id);
        if (!parsedProjectId) {
            return res.status(400).json({
                success: false,
                message: "Valid projectId is required for mentor team announcements",
            });
        }

        const projRes = await pool.query(
            "SELECT id, title, owner_id FROM projects WHERE id = $1 AND (status != 'Archived' OR status IS NULL);",
            [parsedProjectId]
        );
        if (projRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Team/Project not found" });
        }

        const project = projRes.rows[0];
        if (!(await isUserProjectMentor(parsedProjectId, mentorId))) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. You can only post announcements to teams assigned to you.",
            });
        }

        const { rows } = await pool.query(
            `INSERT INTO announcements (title, content, target_role, project_id, created_by, created_at)
             VALUES ($1, $2, 'student', $3, $4, NOW())
             RETURNING *;`,
            [title.trim(), content.trim(), parsedProjectId, mentorId]
        );
        const created = rows[0];

        // Notify team members + owner
        const membersRes = await pool.query(
            `SELECT DISTINCT uid FROM (
                SELECT owner_id AS uid FROM projects WHERE id = $1 AND owner_id IS NOT NULL
                UNION
                SELECT user_id AS uid FROM project_members WHERE project_id = $1
            ) t;`,
            [parsedProjectId]
        );

        const io = req.app.get("io");
        await Promise.all([
            logActivity({
                projectId: parsedProjectId,
                userId: mentorId,
                action: "MENTOR_ANNOUNCEMENT_CREATED",
                description: `Mentor ${req.user.name} posted team announcement "${created.title}" to "${project.title}"`,
                entityType: "Announcement",
                entityId: created.id,
            }),
            ...membersRes.rows.map((r) =>
                createNotification({
                    userId: r.uid,
                    title: `Announcement: ${created.title}`,
                    message: `${req.user.name} (${project.title}): ${created.content.slice(0, 200)}`,
                    type: "announcement",
                    io,
                })
            ),
        ]);

        invalidateAllCaches();

        // Non-blocking team announcement email dispatch
        (async () => {
            try {
                const emailsRes = await pool.query(
                    `SELECT DISTINCT u.email FROM users u
                     WHERE u.is_active = TRUE AND u.email IS NOT NULL AND (
                         u.id IN (SELECT owner_id FROM projects WHERE id = $1 AND owner_id IS NOT NULL)
                         OR u.id IN (SELECT user_id FROM project_members WHERE project_id = $1)
                     );`,
                    [parsedProjectId]
                );
                const emails = emailsRes.rows.map((r) => r.email).filter(Boolean);
                if (emails.length > 0) {
                    const mailRes = await sendAnnouncementEmail({
                        to: emails,
                        title: created.title,
                        content: created.content,
                        authorName: req.user.name,
                        authorRole: "Faculty Mentor",
                        projectTitle: project.title,
                    });
                    if (!mailRes?.sent) {
                        console.warn("[Mentor Announcement Email Notice]", mailRes?.reason);
                    }
                }
            } catch (mailErr) {
                console.warn("[Mentor Announcement Email Notice]", mailErr.message);
            }
        })();

        const formatted = formatAnnouncementRow({
            ...created,
            project_title: project.title,
            creator_name: req.user.name,
            creator_email: req.user.email,
            creator_role: req.user.role,
        });

        return res.status(201).json({
            success: true,
            message: "Team announcement posted successfully",
            announcement: formatted,
            data: formatted,
        });
    } catch (error) {
        next(error);
    }
};

// ==========================================
// 10. MENTOR INVITATIONS (/api/mentor/invitations)
// ==========================================
export const getMentorInvitations = async (req, res, next) => {
    try {
        const mentorId = req.user.id;
        const mentorEmail = req.user.email;
        const cacheKey = `mentor:invitations:u:${mentorId}`;

        const invitations = await readCache.getOrSet(cacheKey, async () => {
            const { rows } = await pool.query(
                `SELECT i.id, i.project_id, i.role, i.status, i.created_at,
                        p.title AS project_title, p.description AS project_description, p.status AS project_status,
                        s.id AS sender_id, s.name AS sender_name, s.email AS sender_email,
                        (
                            SELECT COUNT(DISTINCT uid)::int FROM (
                                SELECT pm.user_id AS uid FROM project_members pm WHERE pm.project_id = p.id
                                UNION
                                SELECT p.owner_id AS uid WHERE p.owner_id IS NOT NULL
                            ) sub
                        ) AS member_count
                 FROM invitations i
                 JOIN projects p ON p.id = i.project_id
                 LEFT JOIN users s ON s.id = i.sender_id
                 WHERE i.role = 'mentor'
                   AND i.status = 'Pending'
                   AND (i.recipient_id = $1 OR LOWER(i.recipient_email) = LOWER($2))
                 ORDER BY i.created_at DESC
                 LIMIT 50;`,
                [mentorId, mentorEmail]
            );

            return rows.map((r) => ({
                id: r.id,
                _id: r.id,
                projectId: r.project_id,
                project: {
                    id: r.project_id,
                    title: r.project_title,
                    description: r.project_description || "",
                    status: r.project_status,
                    memberCount: Number(r.member_count || 0),
                },
                sender: r.sender_id
                    ? { id: r.sender_id, name: r.sender_name, email: r.sender_email }
                    : null,
                role: r.role,
                status: r.status,
                createdAt: r.created_at,
            }));
        });

        return res.status(200).json({
            success: true,
            count: invitations.length,
            invitations,
            data: invitations,
        });
    } catch (error) {
        next(error);
    }
};

export const acceptMentorInvitation = async (req, res, next) => {
    const client = await pool.connect();
    let inTransaction = false;
    try {
        const invitationId = parsePositiveInt(req.params.invitationId);
        const mentorId = req.user.id;
        const mentorEmail = req.user.email;

        if (!invitationId) {
            return res.status(400).json({ success: false, message: "Valid invitation ID is required" });
        }

        await client.query("BEGIN");
        inTransaction = true;

        const invRes = await client.query(
            `SELECT * FROM invitations
             WHERE id = $1
               AND role = 'mentor'
               AND (recipient_id = $2 OR LOWER(recipient_email) = LOWER($3))
             FOR UPDATE;`,
            [invitationId, mentorId, mentorEmail]
        );
        if (invRes.rows.length === 0) {
            await client.query("ROLLBACK");
            inTransaction = false;
            return res.status(404).json({ success: false, message: "Mentor invitation not found" });
        }

        const invitation = invRes.rows[0];
        if (invitation.status !== "Pending") {
            await client.query("ROLLBACK");
            inTransaction = false;
            return res.status(400).json({
                success: false,
                message: `Invitation has already been ${invitation.status.toLowerCase()}`,
            });
        }

        const projRes = await client.query(
            "SELECT id, title, owner_id FROM projects WHERE id = $1 FOR UPDATE;",
            [invitation.project_id]
        );
        if (projRes.rows.length === 0) {
            await client.query("ROLLBACK");
            inTransaction = false;
            return res.status(404).json({ success: false, message: "Project no longer exists" });
        }

        const project = projRes.rows[0];

        await addProjectMentorRecord({
            projectId: project.id,
            mentorId,
            addedBy: invitation.sender_id,
            client,
        });
        await client.query(
            "UPDATE invitations SET status = 'Accepted', recipient_id = $1 WHERE id = $2;",
            [mentorId, invitationId]
        );

        await logActivity({
            projectId: project.id,
            userId: mentorId,
            action: "MENTOR_INVITATION_ACCEPTED",
            description: `Mentor ${req.user.name} accepted mentorship for "${project.title}"`,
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
            [project.id, mentorId]
        );

        const createdNotifs = [];
        for (const m of membersRes.rows) {
            const created = await createNotification({
                userId: m.uid,
                title: "Mentor Accepted Invitation",
                message: `${req.user.name} accepted your mentor invitation and is now officially assigned to "${project.title}".`,
                type: "mentor_assignment",
                client,
            });
            if (created) createdNotifs.push(created);
        }

        await client.query("COMMIT");
        inTransaction = false;

        const io = req.app.get("io");
        if (io) {
            for (const n of createdNotifs) {
                io.to(`user:${n.user_id}`).emit("notification:new", {
                    id: n.id,
                    _id: n.id,
                    title: n.title,
                    message: n.message,
                    type: n.type,
                    project: project.id,
                    isRead: false,
                    createdAt: n.created_at,
                });
            }
        }

        invalidateAllCaches();

        return res.status(200).json({
            success: true,
            message: `You are now the assigned mentor for "${project.title}".`,
            projectId: project.id,
        });
    } catch (error) {
        if (inTransaction) {
            try {
                await client.query("ROLLBACK");
            } catch {
                // ignore
            }
        }
        next(error);
    } finally {
        client.release();
    }
};

export const rejectMentorInvitation = async (req, res, next) => {
    try {
        const invitationId = parsePositiveInt(req.params.invitationId);
        const mentorId = req.user.id;
        const mentorEmail = req.user.email;

        if (!invitationId) {
            return res.status(400).json({ success: false, message: "Valid invitation ID is required" });
        }

        const invRes = await pool.query(
            `SELECT i.*, p.title AS project_title
             FROM invitations i
             LEFT JOIN projects p ON p.id = i.project_id
             WHERE i.id = $1
               AND i.role = 'mentor'
               AND (i.recipient_id = $2 OR LOWER(i.recipient_email) = LOWER($3));`,
            [invitationId, mentorId, mentorEmail]
        );
        if (invRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Mentor invitation not found" });
        }

        const invitation = invRes.rows[0];
        if (invitation.status !== "Pending") {
            return res.status(400).json({
                success: false,
                message: `Invitation has already been ${invitation.status.toLowerCase()}`,
            });
        }

        await pool.query("UPDATE invitations SET status = 'Rejected' WHERE id = $1;", [invitationId]);

        await logActivity({
            projectId: invitation.project_id,
            userId: mentorId,
            action: "MENTOR_INVITATION_REJECTED",
            description: `Mentor ${req.user.name} declined mentorship for "${invitation.project_title || "project"}"`,
            entityType: "Invitation",
            entityId: invitationId,
        });

        if (invitation.sender_id) {
            const io = req.app.get("io");
            await createNotification({
                userId: invitation.sender_id,
                title: "Mentor Invitation Declined",
                message: `${req.user.name} declined the mentor invitation for "${invitation.project_title || "your project"}". You can invite another mentor from your Team page.`,
                type: "mentor_invitation",
                link: "/team",
                projectId: invitation.project_id,
                io,
            });
        }

        invalidateAllCaches();

        return res.status(200).json({
            success: true,
            message: "Mentor invitation declined",
        });
    } catch (error) {
        next(error);
    }
};

// ==========================================
// 11. MEMBER REMOVAL APPROVAL WORKFLOW
// ==========================================
export const getMentorRemovalRequests = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const mentorId = req.user.id;

        const { rows } = await pool.query(
            `SELECT r.*,
                    p.title AS project_title,
                    tu.name AS target_name, tu.email AS target_email, tu.roll_no AS target_roll_no,
                    ru.name AS requester_name, ru.email AS requester_email,
                    du.name AS decider_name
             FROM member_removal_requests r
             JOIN projects p ON p.id = r.project_id
             LEFT JOIN users tu ON tu.id = r.target_user_id
             LEFT JOIN users ru ON ru.id = r.requested_by
             LEFT JOIN users du ON du.id = r.decided_by
             WHERE r.status = 'Pending'
               AND (p.status != 'Archived' OR p.status IS NULL)
               AND EXISTS (
                   SELECT 1 FROM project_mentors pm
                   WHERE pm.project_id = p.id AND pm.user_id = $1
               )
             ORDER BY r.created_at DESC, r.id DESC;`,
            [mentorId]
        );

        const requests = rows.map(formatRemovalRequestRow);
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

export const decideMemberRemovalRequest = async (req, res, next) => {
    const client = await pool.connect();
    let inTx = false;
    try {
        await ensureCollaborationTables();
        const mentorId = req.user.id;
        const projectId = parsePositiveInt(req.params.projectId);
        const requestId = parsePositiveInt(req.params.requestId);
        const rawDecision = String(req.body?.decision || req.body?.action || "").trim().toLowerCase();
        const note = String(req.body?.note || req.body?.decisionNote || "").trim().slice(0, 500);

        if (!projectId || !requestId) {
            return res.status(400).json({
                success: false,
                message: "Valid projectId and requestId are required.",
            });
        }

        if (!["approve", "approved", "reject", "rejected", "decline"].includes(rawDecision)) {
            return res.status(400).json({
                success: false,
                message: "decision must be either 'approve' or 'reject'.",
            });
        }

        const isApproved = rawDecision === "approve" || rawDecision === "approved";

        if (!(await isUserProjectMentor(projectId, mentorId))) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. Only an assigned project mentor can decide this removal request.",
            });
        }

        await client.query("BEGIN");
        inTx = true;

        const reqRes = await client.query(
            `SELECT r.*, p.title AS project_title, p.owner_id,
                    tu.name AS target_name, tu.email AS target_email,
                    ru.name AS requester_name
             FROM member_removal_requests r
             JOIN projects p ON p.id = r.project_id
             LEFT JOIN users tu ON tu.id = r.target_user_id
             LEFT JOIN users ru ON ru.id = r.requested_by
             WHERE r.id = $1 AND r.project_id = $2
             FOR UPDATE OF r;`,
            [requestId, projectId]
        );

        if (reqRes.rows.length === 0) {
            await client.query("ROLLBACK");
            inTx = false;
            return res.status(404).json({ success: false, message: "Removal request not found." });
        }

        const requestRow = reqRes.rows[0];
        if (requestRow.status !== "Pending") {
            await client.query("ROLLBACK");
            inTx = false;
            return res.status(400).json({
                success: false,
                message: `Removal request has already been ${String(requestRow.status || "").toLowerCase()}.`,
            });
        }

        const nextStatus = isApproved ? "Approved" : "Rejected";
        await client.query(
            `UPDATE member_removal_requests
             SET status = $1, decided_by = $2, decision_note = $3, decided_at = NOW()
             WHERE id = $4;`,
            [nextStatus, mentorId, note || null, requestId]
        );

        if (isApproved) {
            if (Number(requestRow.owner_id) === Number(requestRow.target_user_id)) {
                await client.query("ROLLBACK");
                inTx = false;
                return res.status(400).json({
                    success: false,
                    message: "Cannot remove the current Team Leader from the project.",
                });
            }

            await client.query(
                "DELETE FROM project_members WHERE project_id = $1 AND user_id = $2;",
                [projectId, requestRow.target_user_id]
            );

            await client.query(
                "UPDATE tasks SET assigned_to = NULL, updated_at = NOW() WHERE project_id = $1 AND assigned_to = $2;",
                [projectId, requestRow.target_user_id]
            );
        }

        const actionName = isApproved ? "MEMBER_REMOVAL_APPROVED" : "MEMBER_REMOVAL_REJECTED";
        const actionDesc = isApproved
            ? `Mentor ${req.user.name} approved removing ${requestRow.target_name || "member"} from "${requestRow.project_title}"`
            : `Mentor ${req.user.name} rejected the request to remove ${requestRow.target_name || "member"} from "${requestRow.project_title}"`;

        await logActivity({
            projectId,
            userId: mentorId,
            action: actionName,
            description: actionDesc,
            entityType: "Team",
            entityId: requestRow.target_user_id,
            metadata: {
                requestId,
                targetUserId: requestRow.target_user_id,
                requestedBy: requestRow.requested_by,
                decision: nextStatus,
                note: note || null,
            },
            client,
        });

        await client.query("COMMIT");
        inTx = false;

        const io = req.app?.get("io");
        const targetName = requestRow.target_name || "Team member";
        const projectTitle = requestRow.project_title || "your project";

        if (requestRow.requested_by && Number(requestRow.requested_by) !== Number(mentorId)) {
            await createNotification({
                userId: requestRow.requested_by,
                title: isApproved ? "Member Removal Approved" : "Member Removal Rejected",
                message: isApproved
                    ? `${req.user.name} approved your request to remove ${targetName} from "${projectTitle}".`
                    : `${req.user.name} rejected your request to remove ${targetName} from "${projectTitle}".${note ? ` Note: ${note}` : ""}`,
                type: isApproved ? "removal_approved" : "removal_rejected",
                io,
            });
        }

        if (isApproved && requestRow.target_user_id) {
            await createNotification({
                userId: requestRow.target_user_id,
                title: "Removed From Project",
                message: `Your membership in "${projectTitle}" ended following mentor approval.`,
                type: "team_removed",
                io,
            });
        }

        const mentorIds = await getProjectMentorIds(projectId);
        if (io) {
            io.to(`project_${projectId}_official`).emit("collabx_team_updated", {
                projectId,
                memberId: requestRow.target_user_id,
                action: isApproved ? "removal_approved" : "removal_rejected",
            });
            if (isApproved) {
                io.to(`user:${requestRow.target_user_id}`).emit("collabx_tasks_updated", {
                    projectId,
                    memberId: requestRow.target_user_id,
                    action: "removed",
                });
                io.to(`user:${requestRow.target_user_id}`).emit("collabx_projects_updated", {
                    projectId,
                    memberId: requestRow.target_user_id,
                    action: "removed",
                });
                io.to(`user:${requestRow.target_user_id}`).emit("collabx_team_updated", {
                    projectId,
                    memberId: requestRow.target_user_id,
                    action: "removed",
                });
                io.to(`project_${projectId}_official`).emit("collabx_tasks_updated", {
                    projectId,
                    memberId: requestRow.target_user_id,
                    action: "unassigned",
                });
                io.in(`user:${requestRow.target_user_id}`).socketsLeave([
                    `project_${projectId}_official`,
                    `project_${projectId}_unofficial`,
                ]);
            }
            for (const mid of mentorIds) {
                io.to(`user:${mid}`).emit("collabx_team_updated", { projectId });
            }
        }

        invalidateAllCaches();

        return res.status(200).json({
            success: true,
            status: nextStatus,
            message: isApproved
                ? `${targetName} has been removed from "${projectTitle}".`
                : `Removal request for ${targetName} rejected. Student remains in "${projectTitle}".`,
        });
    } catch (error) {
        if (inTx) {
            try {
                await client.query("ROLLBACK");
            } catch {
                // ignore
            }
        }
        next(error);
    } finally {
        client.release();
    }
};

// ==========================================
// 11. POST /api/mentor/teams/:projectId/leave
// Allows an assigned Faculty Mentor to voluntarily leave a project while preserving all historical logs/updates/tasks.
// ==========================================
export const leaveMentorProject = async (req, res, next) => {
    const client = await pool.connect();
    let inTx = false;
    try {
        await ensureCollaborationTables();
        const mentorId = req.user.id;
        const projectId = parsePositiveInt(req.params.projectId);

        if (!projectId) {
            return res.status(400).json({ success: false, message: "Valid projectId is required." });
        }

        const projRes = await pool.query(
            "SELECT id, title, owner_id, status FROM projects WHERE id = $1;",
            [projectId]
        );
        if (projRes.rows.length === 0 || String(projRes.rows[0].status || "").toLowerCase() === "archived") {
            return res.status(404).json({ success: false, message: "Team/Project not found." });
        }
        const project = projRes.rows[0];

        const assigned = await isUserProjectMentor(projectId, mentorId);
        if (!assigned) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. You are not an assigned mentor for this project.",
            });
        }

        await client.query("BEGIN");
        inTx = true;

        await removeProjectMentorRecord({ projectId, mentorId, client });

        // Explicitly unassign only tasks currently assigned to the leaving mentor; keep all task history, updates & activities intact
        await client.query(
            "UPDATE tasks SET assigned_to = NULL, updated_at = NOW() WHERE project_id = $1 AND assigned_to = $2;",
            [projectId, mentorId]
        );

        await client.query(
            `UPDATE invitations
             SET status = 'Rejected'
             WHERE project_id = $1 AND LOWER(COALESCE(role, 'member')) = 'mentor' AND status = 'Pending' AND recipient_id = $2;`,
            [projectId, mentorId]
        );

        await logActivity({
            projectId,
            userId: mentorId,
            action: "MENTOR_LEFT",
            description: `Faculty Mentor ${req.user.name} left project "${project.title}"`,
            entityType: "Project",
            entityId: projectId,
            metadata: { mentorId, mentorName: req.user.name },
            client,
        });

        const recipientsRes = await client.query(
            `SELECT DISTINCT uid FROM (
                SELECT owner_id AS uid FROM projects WHERE id = $1 AND owner_id IS NOT NULL
                UNION
                SELECT user_id AS uid FROM project_mentors WHERE project_id = $1
            ) t WHERE uid IS NOT NULL AND uid != $2;`,
            [projectId, mentorId]
        );

        const createdNotifs = [];
        for (const r of recipientsRes.rows) {
            const n = await createNotification({
                userId: Number(r.uid),
                title: "Faculty Mentor Left Project",
                message: `Faculty Mentor ${req.user.name} left project "${project.title}". All historical logs and updates remain intact.`,
                type: "mentor_unassigned",
                client,
            });
            if (n) createdNotifs.push(n);
        }

        await client.query("COMMIT");
        inTx = false;

        invalidateAllCaches();

        const io = req.app?.get("io");
        if (io) {
            io.in(`user:${mentorId}`).socketsLeave([
                `project_${projectId}_official`,
                `project_${projectId}_unofficial`,
            ]);
            for (const n of createdNotifs) {
                io.to(`user:${n.user_id}`).emit("notification:new", {
                    id: n.id,
                    _id: n.id,
                    title: n.title,
                    message: n.message,
                    type: n.type,
                    project: projectId,
                    isRead: false,
                    createdAt: n.created_at,
                });
            }
            const evt = { projectId, mentorId, action: "mentor_left" };
            io.to(`user:${mentorId}`).emit("collabx_projects_updated", evt);
            io.to(`user:${mentorId}`).emit("collabx_team_updated", evt);
            io.to(`project_${projectId}_official`).emit("collabx_team_updated", evt);
            io.to(`project_${projectId}_official`).emit("collabx_projects_updated", evt);
        }

        const remainingMentors = await getProjectMentors(projectId);

        return res.status(200).json({
            success: true,
            message: `You have left "${project.title}". Your historical contributions and logs remain intact.`,
            remainingMentors,
        });
    } catch (error) {
        if (inTx) {
            try {
                await client.query("ROLLBACK");
            } catch {
                // ignore
            }
        }
        next(error);
    } finally {
        client.release();
    }
};

// ==========================================
// 12. DELETE /api/mentor/teams/:projectId/members/:memberId
// Allows an assigned Faculty Mentor to remove any student member or even Team Leader directly.
// ==========================================
export const removeMentorTeamMember = async (req, res, next) => {
    const client = await pool.connect();
    let inTx = false;
    try {
        await ensureCollaborationTables();
        const mentorId = req.user.id;
        const projectId = parsePositiveInt(req.params.projectId);
        const memberId = parsePositiveInt(req.params.memberId);

        if (!projectId || !memberId) {
            return res.status(400).json({ success: false, message: "Valid projectId and memberId are required." });
        }

        const projRes = await pool.query(
            "SELECT id, title, owner_id, status FROM projects WHERE id = $1;",
            [projectId]
        );
        if (projRes.rows.length === 0 || String(projRes.rows[0].status || "").toLowerCase() === "archived") {
            return res.status(404).json({ success: false, message: "Team/Project not found." });
        }
        const project = projRes.rows[0];

        const assigned = await isUserProjectMentor(projectId, mentorId);
        if (!assigned) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. Only an assigned Faculty Mentor can remove members from this team.",
            });
        }

        if (Number(memberId) === Number(mentorId) || (await isUserProjectMentor(projectId, memberId))) {
            return res.status(400).json({
                success: false,
                message: "Use the Leave Project action to remove yourself as a mentor.",
            });
        }

        const targetRes = await pool.query(
            "SELECT id, name, email, role FROM users WHERE id = $1;",
            [memberId]
        );
        if (targetRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "User not found." });
        }
        const targetUser = targetRes.rows[0];
        const targetRole = String(targetUser.role || "student").toLowerCase().trim();
        if (["mentor", "faculty", "admin", "coordinator", "director"].includes(targetRole)) {
            return res.status(400).json({
                success: false,
                message: "Only student members or Team Leaders can be removed through this action.",
            });
        }

        const isRemovingLeader = Number(project.owner_id) === Number(memberId);
        const memberCheck = await pool.query(
            "SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2 LIMIT 1;",
            [projectId, memberId]
        );
        if (!isRemovingLeader && memberCheck.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "This student is not an active member of the team.",
            });
        }

        await client.query("BEGIN");
        inTx = true;

        await client.query(
            "DELETE FROM project_members WHERE project_id = $1 AND user_id = $2;",
            [projectId, memberId]
        );

        if (isRemovingLeader) {
            await client.query(
                "UPDATE projects SET owner_id = NULL, updated_at = NOW() WHERE id = $1 AND owner_id = $2;",
                [projectId, memberId]
            );
        }

        await client.query(
            `UPDATE member_removal_requests
             SET status = 'Approved',
                 decided_by = $3,
                 decision_note = COALESCE(decision_note, 'Removed directly by Faculty Mentor'),
                 decided_at = NOW()
             WHERE project_id = $1 AND target_user_id = $2 AND status = 'Pending';`,
            [projectId, memberId, mentorId]
        );

        await client.query(
            `UPDATE invitations
             SET status = 'Rejected'
             WHERE project_id = $1 AND status = 'Pending' AND LOWER(COALESCE(role, 'member')) != 'mentor'
               AND (recipient_id = $2 OR LOWER(recipient_email) = LOWER($3));`,
            [projectId, memberId, targetUser.email]
        );

        await client.query(
            "UPDATE tasks SET assigned_to = NULL, updated_at = NOW() WHERE project_id = $1 AND assigned_to = $2;",
            [projectId, memberId]
        );

        await logActivity({
            projectId,
            userId: mentorId,
            action: "MEMBER_REMOVED",
            description: `Faculty Mentor ${req.user.name} removed ${isRemovingLeader ? "Team Leader" : "student"} ${targetUser.name} from "${project.title}"`,
            entityType: "Team",
            entityId: memberId,
            metadata: {
                removedUserId: memberId,
                removedUserName: targetUser.name,
                wasLeader: isRemovingLeader,
                removedByMentorId: mentorId,
            },
            client,
        });

        const removedNotif = await createNotification({
            userId: memberId,
            title: isRemovingLeader ? "Removed as Team Leader" : "Removed from Project Team",
            message: `Faculty Mentor ${req.user.name} removed you${isRemovingLeader ? " as Team Leader" : ""} from "${project.title}".`,
            type: "team_removal",
            client,
        });

        const teamNotifyRes = await client.query(
            `SELECT DISTINCT uid FROM (
                SELECT owner_id AS uid FROM projects WHERE id = $1 AND owner_id IS NOT NULL
                UNION
                SELECT user_id AS uid FROM project_members WHERE project_id = $1
                UNION
                SELECT user_id AS uid FROM project_mentors WHERE project_id = $1
            ) t WHERE uid IS NOT NULL AND uid != $2 AND uid != $3;`,
            [projectId, mentorId, memberId]
        );

        const otherNotifs = [];
        for (const r of teamNotifyRes.rows) {
            const n = await createNotification({
                userId: Number(r.uid),
                title: isRemovingLeader ? "Team Leader Removed" : "Team Member Removed",
                message: isRemovingLeader
                    ? `Faculty Mentor ${req.user.name} removed Team Leader ${targetUser.name} from "${project.title}". A new Team Leader can now be assigned or invited.`
                    : `Faculty Mentor ${req.user.name} removed ${targetUser.name} from "${project.title}".`,
                type: "team_update",
                client,
            });
            if (n) otherNotifs.push(n);
        }

        await client.query("COMMIT");
        inTx = false;

        invalidateAllCaches();

        const io = req.app?.get("io");
        if (io) {
            io.in(`user:${memberId}`).socketsLeave([
                `project_${projectId}_official`,
                `project_${projectId}_unofficial`,
            ]);
            const allNotifs = removedNotif ? [removedNotif, ...otherNotifs] : otherNotifs;
            for (const n of allNotifs) {
                io.to(`user:${n.user_id}`).emit("notification:new", {
                    id: n.id,
                    _id: n.id,
                    title: n.title,
                    message: n.message,
                    type: n.type,
                    project: projectId,
                    isRead: false,
                    createdAt: n.created_at,
                });
            }
            io.to(`user:${memberId}`).emit("collabx_tasks_updated", { projectId, memberId, action: "removed" });
            io.to(`user:${memberId}`).emit("collabx_projects_updated", { projectId, memberId, action: "removed" });
            io.to(`user:${memberId}`).emit("collabx_team_updated", { projectId, memberId, action: "removed" });
            io.to(`project_${projectId}_official`).emit("collabx_tasks_updated", { projectId, memberId, action: "unassigned" });
            io.to(`project_${projectId}_official`).emit("collabx_team_updated", { projectId, memberId, action: "removed" });
        }

        return res.status(200).json({
            success: true,
            wasLeader: isRemovingLeader,
            message: `${targetUser.name}${isRemovingLeader ? " (Team Leader)" : ""} removed from "${project.title}". Historical activity logs remain intact.`,
        });
    } catch (error) {
        if (inTx) {
            try {
                await client.query("ROLLBACK");
            } catch {
                // ignore
            }
        }
        next(error);
    } finally {
        client.release();
    }
};
