import pool, { ensureCollaborationTables } from "../config/db.js";
import { formatTask, parsePositiveInt, pickAllowedFields, isPresentHttpUrl } from "../utils/formatters.js";
import { readCache, invalidateAllCaches } from "../utils/microCache.js";
import { isDirector } from "../middleware/directorGuard.js";
import { getEffectiveRole } from "../middleware/auth.middleware.js";
import { getProjectMentorIds, isUserProjectMentor } from "../utils/projectMentors.js";
import logActivity from "../utils/activityLogger.js";
import { createNotification, notifyUsers } from "../utils/notifications.js";

const VALID_STATUSES = ["Todo", "In Progress", "In Review", "Completed"];
const VALID_PRIORITIES = ["Low", "Medium", "High"];
const MAX_TITLE_LEN = 150;
const MAX_DESC_LEN = 2000;

export const syncLeaderboardOnTaskChange = async (projectId, io) => {
    try {
        if (!projectId) return;
        const { rows } = await pool.query(
            `SELECT p.id, p.title, p.status, p.is_on_leaderboard, p.ppt_url, p.demo_url,
                    (SELECT COUNT(*)::int FROM tasks WHERE project_id = p.id) AS total_tasks,
                    (SELECT COUNT(*)::int FROM tasks WHERE project_id = p.id AND LOWER(TRIM(COALESCE(status, ''))) NOT IN ('completed', 'done')) AS pending_tasks
             FROM projects p
             WHERE p.id = $1;`,
            [projectId]
        );
        if (rows.length === 0) return;
        const proj = rows[0];

        // Only manage visibility if the project was submitted to the leaderboard
        if (!proj.is_on_leaderboard) return;

        const isCompletedStatus = String(proj.status || "").trim().toLowerCase() === "completed";
        const hasTasks = Number(proj.total_tasks || 0) >= 1;
        const noPending = Number(proj.pending_tasks || 0) === 0;
        const hasDeliverables = isPresentHttpUrl(proj.ppt_url) && isPresentHttpUrl(proj.demo_url);

        const qualifies = isCompletedStatus && hasTasks && noPending && hasDeliverables;

        // Invalidate microCache so getLeaderboard reflects current qualification
        invalidateAllCaches();

        // When a project already on the leaderboard has incomplete tasks or non-Completed status,
        // it is temporarily hidden from the public leaderboard. Its project_stars and is_on_leaderboard
        // flag are strictly preserved so it automatically re-shows with all stars once completed.
        if (io) {
            if (!qualifies) {
                // Temporarily hide from public leaderboard clients
                io.emit("leaderboard:project_withdrawn", { projectId });
            } else {
                // Re-qualify and make visible again with existing stars
                io.emit("leaderboard:new_project", { projectId, title: proj.title });
                const { rows: starRows } = await pool.query(
                    "SELECT COUNT(*)::int AS count FROM project_stars WHERE project_id = $1;",
                    [projectId]
                );
                io.emit("leaderboard:star_update", {
                    projectId,
                    starCount: Number(starRows[0]?.count || 0),
                });
            }
        }
    } catch (err) {
        console.error("syncLeaderboardOnTaskChange error:", err);
    }
};

const hasTaskAccess = async (task, user) => {
    if (!task || !user) return false;
    const userId = Number(user.id);
    const role = getEffectiveRole(user);
    const isAdmin = role === "admin";
    if (isAdmin) return true;

    if (role === "director" || isDirector(user)) return false;

    const projectId = task.project_id;
    if (!projectId) return false;

    // Check project owner and mentor
    let ownerId = task.project_owner_id !== undefined ? Number(task.project_owner_id) : null;

    if (ownerId === null) {
        const projRes = await pool.query(
            "SELECT owner_id FROM projects WHERE id = $1",
            [projectId]
        );
        if (projRes.rows.length > 0) {
            ownerId = Number(projRes.rows[0].owner_id);
        }
    }

    if (ownerId === userId || (await isUserProjectMentor(projectId, userId))) {
        return true;
    }

    // Must be an active member of the project in project_members
    const memberCheck = await pool.query(
        "SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2",
        [projectId, userId]
    );
    return memberCheck.rows.length > 0;
};

const normalizeStatus = (status) => {
    if (!status) return "Todo";
    const s = String(status).trim().toLowerCase();
    if (s === "todo" || s === "to do") return "Todo";
    if (s === "in_progress" || s === "in progress") return "In Progress";
    if (s === "in_review" || s === "in review") return "In Review";
    if (s === "completed" || s === "done") return "Completed";
    return VALID_STATUSES.includes(status) ? status : "Todo";
};

const normalizePriority = (priority) => {
    if (!priority) return "Medium";
    const p = String(priority).trim().toLowerCase();
    if (p === "low") return "Low";
    if (p === "medium") return "Medium";
    if (p === "high") return "High";
    return VALID_PRIORITIES.includes(priority) ? priority : "Medium";
};

// 1. CREATE TASK
export const createTask = async (req, res, next) => {
    try {
        // Strict field allowlist: ignores injected created_by, owner_id, role, id, etc.
        const {
            title,
            description,
            projectId,
            assignedTo,
            status,
            priority,
            dueDate,
        } = pickAllowedFields(req.body, [
            "title",
            "description",
            "projectId",
            "assignedTo",
            "status",
            "priority",
            "dueDate",
        ]);

        if (!title || typeof title !== "string" || !title.trim()) {
            return res.status(400).json({
                success: false,
                message: "Task title is required",
            });
        }

        if (title.trim().length > MAX_TITLE_LEN) {
            return res.status(400).json({
                success: false,
                message: `Task title cannot exceed ${MAX_TITLE_LEN} characters`,
            });
        }

        let cleanDescription = "";
        if (description !== undefined && description !== null) {
            if (typeof description !== "string") {
                return res.status(400).json({
                    success: false,
                    message: "Task description must be a string",
                });
            }
            cleanDescription = description.trim();
            if (cleanDescription.length > MAX_DESC_LEN) {
                return res.status(400).json({
                    success: false,
                    message: `Task description cannot exceed ${MAX_DESC_LEN} characters`,
                });
            }
        }

        const projId = parsePositiveInt(projectId);
        if (!projId) {
            return res.status(400).json({
                success: false,
                message: "Valid projectId is required",
            });
        }

        let assigneeId = null;
        if (assignedTo !== undefined && assignedTo !== null && assignedTo !== "") {
            assigneeId = parsePositiveInt(assignedTo);
            if (!assigneeId) {
                return res.status(400).json({
                    success: false,
                    message: "Valid assignedTo user ID is required",
                });
            }
        }

        let parsedDueDate = null;
        if (dueDate !== undefined && dueDate !== null && dueDate !== "") {
            const d = new Date(dueDate);
            if (Number.isNaN(d.getTime())) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid dueDate format",
                });
            }
            parsedDueDate = d;
        }

        const userId = req.user.id;
        const role = String(req.user.role || "").toLowerCase();
        if (role === "director" || isDirector(req.user)) {
            return res.status(403).json({
                success: false,
                message: "Director operates in read-only executive mode. Task operations are not permitted.",
            });
        }
        const isAdmin = role === "admin" || role === "coordinator";

        // Check project access
        const projRes = await pool.query(
            "SELECT id, title, owner_id, status FROM projects WHERE id = $1",
            [projId]
        );
        if (projRes.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Project not found",
            });
        }

        const project = projRes.rows[0];
        if (!isAdmin && project.status === "Archived") {
            return res.status(404).json({
                success: false,
                message: "Project not found",
            });
        }
        const isOwner = Number(project.owner_id) === Number(userId);
        const isMentor = await isUserProjectMentor(projId, userId);

        if (!isAdmin && !isOwner && !isMentor) {
            const memberCheck = await pool.query(
                "SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2",
                [projId, userId]
            );
            if (memberCheck.rows.length === 0) {
                return res.status(403).json({
                    success: false,
                    message: "You do not have permission to add tasks to this project",
                });
            }
        }

        if (assigneeId) {
            const assigneeCheck = await pool.query(
                `SELECT u.id FROM users u
                 WHERE u.id = $1 AND u.is_active = TRUE
                   AND (
                       $1 = $2 OR
                       EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = $3 AND pmn.user_id = $1) OR
                       EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = $3 AND pm.user_id = $1)
                   );`,
                [assigneeId, project.owner_id, projId]
            );
            if (assigneeCheck.rows.length === 0) {
                return res.status(400).json({
                    success: false,
                    message: "Assigned user does not exist, is inactive, or is not an active member of this project",
                });
            }
        }

        const taskStatus = normalizeStatus(status);
        const taskPriority = normalizePriority(priority);
        const completedAt = taskStatus === "Completed" ? new Date() : null;

        // Anti-Double Submit Protection (4-second idempotency window per project, title, and creator)
        const duplicateTaskCheck = await pool.query(
            `SELECT t.*, p.title as project_title,
                    u_assignee.name as assignee_name, u_assignee.email as assignee_email,
                    u_creator.name as creator_name, u_creator.email as creator_email
             FROM tasks t
             LEFT JOIN projects p ON t.project_id = p.id
             LEFT JOIN users u_assignee ON t.assigned_to = u_assignee.id
             LEFT JOIN users u_creator ON t.created_by = u_creator.id
             WHERE t.project_id = $1 AND LOWER(TRIM(t.title)) = LOWER(TRIM($2))
               AND t.created_by = $3
               AND t.created_at > NOW() - INTERVAL '4 seconds'
             ORDER BY t.created_at DESC LIMIT 1;`,
            [projId, title.trim(), userId]
        );
        if (duplicateTaskCheck.rows.length > 0) {
            return res.status(200).json({
                success: true,
                message: "Task created successfully",
                task: formatTask(duplicateTaskCheck.rows[0]),
                data: formatTask(duplicateTaskCheck.rows[0]),
            });
        }

        const insertRes = await pool.query(`
            INSERT INTO tasks (project_id, title, description, status, priority, assigned_to, created_by, due_date, completed_at, created_at, updated_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), NOW())
            RETURNING *;
        `, [
            projId,
            title.trim(),
            cleanDescription,
            taskStatus,
            taskPriority,
            assigneeId,
            userId,
            parsedDueDate,
            completedAt,
        ]);

        const task = insertRes.rows[0];
        const io = req.app?.get("io");

        await logActivity({
            projectId: projId,
            userId,
            action: assigneeId ? "TASK_ASSIGNED" : "TASK_CREATED",
            description: `${req.user.name} created task "${task.title}" in "${project.title}"`,
            entityType: "Task",
            entityId: task.id,
            metadata: { assignedTo: assigneeId, status: taskStatus, priority: taskPriority },
        });

        if (assigneeId && Number(assigneeId) !== Number(userId)) {
            await createNotification({
                userId: assigneeId,
                title: "New Task Assigned",
                message: `${req.user.name} assigned you "${task.title}" in project "${project.title}".`,
                type: "task_assigned",
                link: "/tasks",
                projectId: projId,
                io,
            });
        }

        if (io) {
            io.to(`project_${projId}_official`).emit("collabx_tasks_updated", { projectId: projId, taskId: task.id, action: "created" });
        }

        invalidateAllCaches();
        await syncLeaderboardOnTaskChange(projId, io);

        // Fetch user info for response
        let assigneeObj = null;
        if (assigneeId) {
            const uRes = await pool.query("SELECT id, name, email FROM users WHERE id = $1", [assigneeId]);
            if (uRes.rows.length > 0) {
                assigneeObj = { id: uRes.rows[0].id, _id: uRes.rows[0].id, name: uRes.rows[0].name, email: uRes.rows[0].email };
            }
        }

        return res.status(201).json({
            success: true,
            message: "Task created successfully",
            task: formatTask(task, { id: project.id, _id: project.id, name: project.title, title: project.title }, assigneeObj, {
                id: req.user.id,
                _id: req.user.id,
                name: req.user.name,
                email: req.user.email,
            }),
        });
    } catch (error) {
        next(error);
    }
};

// 2. GET TASKS (Strict Isolation + Bounded 3s Micro Cache)
export const getTasks = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const userId = req.user.id;
        const role = String(req.user.role || "student").toLowerCase().trim();
        const isAdmin = role === "admin" || role === "coordinator";
        const isDirectorUser = role === "director" || isDirector(req.user);
        const hasArchivedOversight = isAdmin || isDirectorUser;
        const { projectId, status } = req.query;

        let parsedProjectId = null;
        if (projectId !== undefined && projectId !== "") {
            parsedProjectId = parsePositiveInt(projectId);
            if (!parsedProjectId) {
                return res.status(400).json({
                    success: false,
                    message: "Valid projectId filter is required",
                });
            }

            if (!hasArchivedOversight) {
                const accessRes = await pool.query(
                    `SELECT 1 FROM projects p
                     WHERE p.id = $1 AND (
                         p.owner_id = $2 OR
                         EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = p.id AND pmn.user_id = $2) OR
                         EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = $2)
                     );`,
                    [parsedProjectId, userId]
                );
                if (accessRes.rows.length === 0) {
                    return res.status(403).json({
                        success: false,
                        message: "You do not have permission to view tasks for this project",
                    });
                }
            }
        }

        const normalizedStatus = status ? normalizeStatus(status) : "";
        const cacheKey = `tasks:u:${userId}:r:${role}:p:${parsedProjectId || "all"}:s:${normalizedStatus || "all"}`;

        const formattedTasks = await readCache.getOrSet(cacheKey, async () => {
            let query = `
                SELECT t.*, p.title as project_title, p.owner_id as project_owner_id,
                       u_assignee.name as assignee_name, u_assignee.email as assignee_email,
                       u_creator.name as creator_name, u_creator.email as creator_email
                FROM tasks t
                LEFT JOIN projects p ON t.project_id = p.id
                LEFT JOIN users u_assignee ON t.assigned_to = u_assignee.id
                LEFT JOIN users u_creator ON t.created_by = u_creator.id
                WHERE (
                    $1::boolean = TRUE OR
                    p.owner_id = $2 OR
                    p.id IN (SELECT project_id FROM project_mentors WHERE user_id = $2) OR
                    p.id IN (SELECT project_id FROM project_members WHERE user_id = $2)
                )
                AND ($1::boolean = TRUE OR p.status != 'Archived' OR p.status IS NULL)
            `;
            const params = [hasArchivedOversight, userId];
            let paramIdx = 3;

            if (parsedProjectId) {
                query += ` AND t.project_id = $${paramIdx}`;
                params.push(parsedProjectId);
                paramIdx++;
            }

            if (normalizedStatus) {
                query += ` AND t.status = $${paramIdx}`;
                params.push(normalizedStatus);
                paramIdx++;
            }

            query += " ORDER BY t.created_at DESC;";

            const { rows: tasks } = await pool.query(query, params);
            return tasks.map((t) => formatTask(t));
        });

        return res.status(200).json({
            success: true,
            count: formattedTasks.length,
            tasks: formattedTasks,
            data: formattedTasks,
        });
    } catch (error) {
        next(error);
    }
};

// 3. GET TASK BY ID (Strict Squad/Project Isolation)
export const getTaskById = async (req, res, next) => {
    try {
        const taskId = parsePositiveInt(req.params.id);
        if (!taskId) {
            return res.status(400).json({
                success: false,
                message: "Valid task ID is required",
            });
        }

        const { rows } = await pool.query(`
            SELECT t.*, p.title as project_title, p.owner_id as project_owner_id,
                   u_assignee.name as assignee_name, u_assignee.email as assignee_email,
                   u_creator.name as creator_name, u_creator.email as creator_email
            FROM tasks t
            LEFT JOIN projects p ON t.project_id = p.id
            LEFT JOIN users u_assignee ON t.assigned_to = u_assignee.id
            LEFT JOIN users u_creator ON t.created_by = u_creator.id
            WHERE t.id = $1;
        `, [taskId]);

        if (rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Task not found",
            });
        }

        const task = rows[0];
        const allowed = await hasTaskAccess(task, req.user);
        if (!allowed) {
            return res.status(403).json({
                success: false,
                message: "You do not have permission to view this task",
            });
        }

        return res.status(200).json({
            success: true,
            task: formatTask(task),
        });
    } catch (error) {
        next(error);
    }
};

// 4. UPDATE TASK (Strict Squad/Project Authorization - Prevents IDOR)
export const updateTask = async (req, res, next) => {
    try {
        const taskId = parsePositiveInt(req.params.id);
        if (!taskId) {
            return res.status(400).json({
                success: false,
                message: "Valid task ID is required",
            });
        }

        const { rows: taskRows } = await pool.query(`
            SELECT t.*, p.owner_id as project_owner_id
            FROM tasks t
            LEFT JOIN projects p ON t.project_id = p.id
            WHERE t.id = $1;
        `, [taskId]);

        if (taskRows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Task not found",
            });
        }

        const existingTask = taskRows[0];
        const allowed = await hasTaskAccess(existingTask, req.user);
        if (!allowed) {
            return res.status(403).json({
                success: false,
                message: "You do not have permission to update this task",
            });
        }

        // Strict field allowlist: ignores injected created_by, project_id, owner_id, role, id, etc.
        const {
            title,
            description,
            status,
            priority,
            assignedTo,
            dueDate,
        } = pickAllowedFields(req.body, [
            "title",
            "description",
            "status",
            "priority",
            "assignedTo",
            "dueDate",
        ]);

        // Leader / Mentor / Admin authorization for editing task details
        const userId = Number(req.user.id);
        const role = getEffectiveRole(req.user);
        if (role === "director" || isDirector(req.user)) {
            return res.status(403).json({
                success: false,
                message: "Director operates in read-only executive mode. Task modifications are not permitted.",
            });
        }
        const isAdmin = role === "admin";
        const isOwner = Number(existingTask.project_owner_id) === userId;
        const isMentor = await isUserProjectMentor(existingTask.project_id, userId);

        let isLeader = isOwner;
        if (!isLeader && !isAdmin && !isMentor) {
            const leaderCheck = await pool.query(
                "SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2 AND LOWER(TRIM(COALESCE(role, ''))) IN ('leader', 'lead', 'team leader', 'team_leader');",
                [existingTask.project_id, userId]
            );
            isLeader = leaderCheck.rows.length > 0;
        }

        const isEditingDetails =
            title !== undefined ||
            description !== undefined ||
            priority !== undefined ||
            assignedTo !== undefined ||
            dueDate !== undefined;

        // Regular project members are permitted to update task status in their squad,
        // while editing full metadata (title, description, priority, assignee, due date) requires Leader, Mentor, or Admin
        if (isEditingDetails && !isAdmin && !isLeader && !isMentor) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. Only the Team Leader, Assigned Mentor, or Administrator can edit task details.",
            });
        }

        let newTitle = existingTask.title;
        if (title !== undefined) {
            if (typeof title !== "string" || !title.trim()) {
                return res.status(400).json({
                    success: false,
                    message: "Task title cannot be empty",
                });
            }
            if (title.trim().length > MAX_TITLE_LEN) {
                return res.status(400).json({
                    success: false,
                    message: `Task title cannot exceed ${MAX_TITLE_LEN} characters`,
                });
            }
            newTitle = title.trim();
        }

        let newDescription = existingTask.description;
        if (description !== undefined) {
            const cleanDesc = description === null ? "" : String(description).trim();
            if (cleanDesc.length > MAX_DESC_LEN) {
                return res.status(400).json({
                    success: false,
                    message: `Task description cannot exceed ${MAX_DESC_LEN} characters`,
                });
            }
            newDescription = cleanDesc;
        }

        const newStatus = status !== undefined ? normalizeStatus(status) : existingTask.status;
        const newPriority = priority !== undefined ? normalizePriority(priority) : existingTask.priority;

        let newAssignedTo = existingTask.assigned_to;
        if (assignedTo !== undefined) {
            if (assignedTo === null || assignedTo === "") {
                newAssignedTo = null;
            } else {
                const parsedAssignee = parsePositiveInt(assignedTo);
                if (!parsedAssignee) {
                    return res.status(400).json({
                        success: false,
                        message: "Valid assignedTo user ID is required",
                    });
                }
                const assigneeCheck = await pool.query(
                    `SELECT u.id FROM users u
                     WHERE u.id = $1 AND u.is_active = TRUE
                       AND (
                           $1 = $2 OR
                           EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = $3 AND pmn.user_id = $1) OR
                           EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = $3 AND pm.user_id = $1)
                       );`,
                    [parsedAssignee, existingTask.project_owner_id, existingTask.project_id]
                );
                if (assigneeCheck.rows.length === 0) {
                    return res.status(400).json({
                        success: false,
                        message: "Assigned user does not exist, is inactive, or is not an active member of this project",
                    });
                }
                newAssignedTo = parsedAssignee;
            }
        }

        let newDueDate = existingTask.due_date;
        if (dueDate !== undefined) {
            if (dueDate === null || dueDate === "") {
                newDueDate = null;
            } else {
                const d = new Date(dueDate);
                if (Number.isNaN(d.getTime())) {
                    return res.status(400).json({
                        success: false,
                        message: "Invalid dueDate format",
                    });
                }
                newDueDate = d;
            }
        }

        const completedAt = newStatus === "Completed" ? (existingTask.completed_at || new Date()) : (newStatus !== "Completed" ? null : existingTask.completed_at);

        const updateRes = await pool.query(`
            UPDATE tasks
            SET title = $1,
                description = $2,
                status = $3,
                priority = $4,
                assigned_to = $5,
                due_date = $6,
                completed_at = $7,
                updated_at = NOW()
            WHERE id = $8
            RETURNING *;
        `, [
            newTitle,
            newDescription,
            newStatus,
            newPriority,
            newAssignedTo,
            newDueDate,
            completedAt,
            taskId,
        ]);

        const updated = updateRes.rows[0];
        const io = req.app?.get("io");

        // Fetch join info & mentor audience for notifications and response
        const [joinRes, mentorIds] = await Promise.all([
            pool.query(`
                SELECT p.title as project_title, p.owner_id as project_owner_id,
                       u_assignee.name as assignee_name, u_assignee.email as assignee_email
                FROM projects p
                LEFT JOIN users u_assignee ON u_assignee.id = $2
                WHERE p.id = $1;
            `, [updated.project_id, updated.assigned_to]),
            getProjectMentorIds(updated.project_id),
        ]);

        const extra = joinRes.rows[0] || {};
        const projTitle = extra.project_title || `Project #${updated.project_id}`;
        const statusChanged = newStatus !== existingTask.status;
        const assigneeChanged = newAssignedTo && Number(newAssignedTo) !== Number(existingTask.assigned_to);
        const justCompleted = statusChanged && newStatus === "Completed";

        await logActivity({
            projectId: updated.project_id,
            userId,
            action: justCompleted ? "TASK_COMPLETED" : "TASK_UPDATED",
            description: justCompleted
                ? `${req.user.name} completed task "${updated.title}" in "${projTitle}"`
                : `${req.user.name} updated task "${updated.title}" (${newStatus}) in "${projTitle}"`,
            entityType: "Task",
            entityId: taskId,
            metadata: { previousStatus: existingTask.status, newStatus, assignedTo: updated.assigned_to },
        });

        if (assigneeChanged && Number(newAssignedTo) !== Number(userId)) {
            await createNotification({
                userId: newAssignedTo,
                title: "Task Assigned to You",
                message: `${req.user.name} assigned "${updated.title}" to you in "${projTitle}".`,
                type: "task_assigned",
                link: "/tasks",
                projectId: updated.project_id,
                io,
            });
        }

        if (statusChanged) {
            const audienceIds = [
                extra.project_owner_id,
                updated.assigned_to,
                ...(justCompleted || newStatus === "In Review" ? mentorIds : []),
            ].filter((id) => !assigneeChanged || Number(id) !== Number(newAssignedTo));
            await notifyUsers({
                userIds: audienceIds,
                title: justCompleted ? "Task Completed" : "Task Status Updated",
                message: `${req.user.name} marked "${updated.title}" as ${newStatus} in "${projTitle}".`,
                type: "task_updated",
                link: "/tasks",
                projectId: updated.project_id,
                excludeUserId: userId,
                io,
            });
        }

        if (io) {
            io.to(`project_${updated.project_id}_official`).emit("collabx_tasks_updated", { projectId: updated.project_id, taskId, action: "updated" });
        }

        invalidateAllCaches();
        await syncLeaderboardOnTaskChange(updated.project_id, io);

        const populated = { ...updated, ...extra };

        return res.status(200).json({
            success: true,
            message: "Task updated successfully",
            task: formatTask(populated),
        });
    } catch (error) {
        next(error);
    }
};

// 5. DELETE TASK (Strict Squad/Project Authorization - Prevents IDOR)
export const deleteTask = async (req, res, next) => {
    try {
        const taskId = parsePositiveInt(req.params.id);
        if (!taskId) {
            return res.status(400).json({
                success: false,
                message: "Valid task ID is required",
            });
        }

        const { rows } = await pool.query(`
            SELECT t.*, p.owner_id as project_owner_id
            FROM tasks t
            LEFT JOIN projects p ON t.project_id = p.id
            WHERE t.id = $1;
        `, [taskId]);

        if (rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Task not found",
            });
        }

        const existingTask = rows[0];
        const allowed = await hasTaskAccess(existingTask, req.user);
        if (!allowed) {
            return res.status(403).json({
                success: false,
                message: "You do not have permission to delete this task",
            });
        }

        const userId = Number(req.user.id);
        const role = getEffectiveRole(req.user);
        if (role === "director" || isDirector(req.user)) {
            return res.status(403).json({
                success: false,
                message: "Director operates in read-only executive mode. Task deletions are not permitted.",
            });
        }
        const isAdmin = role === "admin";
        const isOwner = Number(existingTask.project_owner_id) === userId;
        const isMentor = await isUserProjectMentor(existingTask.project_id, userId);

        let isLeader = isOwner;
        if (!isLeader && !isAdmin && !isMentor) {
            const leaderCheck = await pool.query(
                "SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2 AND LOWER(TRIM(COALESCE(role, ''))) IN ('leader', 'lead', 'team leader', 'team_leader');",
                [existingTask.project_id, userId]
            );
            isLeader = leaderCheck.rows.length > 0;
        }

        if (!isAdmin && !isLeader && !isMentor) {
            return res.status(403).json({
                success: false,
                message: "Forbidden. Only the Team Leader, Assigned Mentor, or Administrator can delete this task.",
            });
        }

        const affectedProjectId = existingTask.project_id;
        await pool.query("DELETE FROM tasks WHERE id = $1", [taskId]);

        await logActivity({
            projectId: affectedProjectId,
            userId,
            action: "TASK_DELETED",
            description: `${req.user.name} deleted task "${existingTask.title}"`,
            entityType: "Task",
            entityId: taskId,
        });

        const io = req.app?.get("io");
        if (io && affectedProjectId) {
            io.to(`project_${affectedProjectId}_official`).emit("collabx_tasks_updated", { projectId: affectedProjectId, taskId, action: "deleted" });
        }
        invalidateAllCaches();
        await syncLeaderboardOnTaskChange(affectedProjectId, io);

        return res.status(200).json({
            success: true,
            message: "Task deleted successfully",
        });
    } catch (error) {
        next(error);
    }
};
