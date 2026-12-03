import pool from "../config/db.js";
import { escapeLikePattern, parsePositiveInt } from "../utils/formatters.js";
import { isDirector } from "../middleware/directorGuard.js";
import { getEffectiveRole } from "../middleware/auth.middleware.js";
import { NON_AUTH_ACTIVITY_PREDICATE } from "../utils/activityLogger.js";
import { isUserProjectMentor } from "../utils/projectMentors.js";

const formatActivityRow = (a) => ({
    id: a.id,
    _id: a.id,
    project: a.project_id
        ? {
              id: a.project_id,
              _id: a.project_id,
              name: a.project_title || `Project #${a.project_id}`,
              title: a.project_title || `Project #${a.project_id}`,
          }
        : null,
    projectId: a.project_id || null,
    projectTitle: a.project_title || null,
    user: a.user_id
        ? {
              id: a.user_id,
              _id: a.user_id,
              name: a.user_name || a.metadata?.name || "User",
              email: a.user_email || a.metadata?.email || "",
              role: a.user_role || a.metadata?.role || "student",
          }
        : null,
    action: a.action,
    description: a.description,
    entityType: a.entity_type,
    entityId: a.entity_id,
    email: a.metadata?.email || a.user_email || null,
    ip: a.metadata?.ip || null,
    userAgent: a.metadata?.userAgent || null,
    reason: a.metadata?.reason || null,
    timestampIST: a.metadata?.timestampIST || null,
    metadata: a.metadata || {},
    createdAt: a.created_at,
});

// GET ALL AUTHORIZED ACTIVITIES / LOGS
export const getAllActivities = async (req, res) => {
    try {
        const userId = req.user.id;
        const effectiveRole = getEffectiveRole(req.user);
        const isAdmin = effectiveRole === "admin";
        const isDirectorUser = effectiveRole === "director" || isDirector(req.user);
        const isMentor = effectiveRole === "mentor";

        const retrieveAll =
            String(req.query.all ?? "true").toLowerCase() === "true" ||
            String(req.query.limit || "").toLowerCase() === "all";
        const page = Math.min(10000, Math.max(1, parseInt(req.query.page, 10) || 1));
        const limit = retrieveAll
            ? null
            : Math.min(1000, Math.max(1, parseInt(req.query.limit, 10) || 100));
        const offset = limit ? (page - 1) * limit : 0;

        const scope = String(req.query.scope || (isAdmin ? "all" : "institute")).trim().toLowerCase();
        const actionFilter = typeof req.query.action === "string" ? req.query.action.trim().toUpperCase() : "";
        const entityFilter = typeof req.query.entityType === "string" ? req.query.entityType.trim() : "";
        const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 100) : "";
        const projectIdFilter = req.query.projectId ? parsePositiveInt(req.query.projectId) : null;

        if (req.query.projectId && !projectIdFilter) {
            return res.status(400).json({ success: false, message: "Valid projectId filter is required" });
        }

        const conditions = [];
        const params = [];

        if (isAdmin) {
            if (scope === "auth") {
                conditions.push("(a.entity_type = 'Auth' OR a.action IN ('LOGIN_SUCCESS', 'LOGIN_FAILED', 'LOGOUT'))");
            } else if (scope === "institute") {
                conditions.push(NON_AUTH_ACTIVITY_PREDICATE("a"));
            }
        } else if (isDirectorUser) {
            conditions.push(NON_AUTH_ACTIVITY_PREDICATE("a"));
        } else if (isMentor) {
            params.push(userId);
            const idx = params.length;
            conditions.push(NON_AUTH_ACTIVITY_PREDICATE("a"));
            conditions.push(`(
                a.user_id = $${idx}
                OR a.project_id IN (
                    SELECT p.id FROM projects p
                    WHERE (p.mentor_id = $${idx} OR EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = p.id AND pmn.user_id = $${idx}))
                      AND (p.status IS NULL OR LOWER(TRIM(p.status)) != 'archived')
                )
            )`);
        } else {
            params.push(userId);
            const idx = params.length;
            conditions.push(NON_AUTH_ACTIVITY_PREDICATE("a"));
            conditions.push(`(
                a.project_id IN (
                    SELECT p.id FROM projects p
                    WHERE (p.owner_id = $${idx} OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = $${idx}))
                      AND (p.status IS NULL OR LOWER(TRIM(p.status)) != 'archived')
                )
            )`);
        }

        if (projectIdFilter) {
            params.push(projectIdFilter);
            conditions.push(`a.project_id = $${params.length}`);
        }

        if (actionFilter) {
            params.push(actionFilter);
            conditions.push(`UPPER(COALESCE(a.action, '')) = $${params.length}`);
        }

        if (entityFilter) {
            params.push(entityFilter);
            conditions.push(`LOWER(COALESCE(a.entity_type, '')) = LOWER($${params.length})`);
        }

        if (search) {
            params.push(`%${escapeLikePattern(search)}%`);
            const idx = params.length;
            conditions.push(`(
                COALESCE(a.description, '') ILIKE $${idx} ESCAPE '\\'
                OR COALESCE(a.action, '') ILIKE $${idx} ESCAPE '\\'
                OR COALESCE(u.name, '') ILIKE $${idx} ESCAPE '\\'
                OR COALESCE(u.email, '') ILIKE $${idx} ESCAPE '\\'
                OR COALESCE(p.title, '') ILIKE $${idx} ESCAPE '\\'
                OR COALESCE(a.metadata->>'email', '') ILIKE $${idx} ESCAPE '\\'
                OR COALESCE(a.metadata->>'ip', '') ILIKE $${idx} ESCAPE '\\'
            )`);
        }

        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

        const countRes = await pool.query(
            `SELECT COUNT(*)::int AS total
             FROM activities a
             LEFT JOIN users u ON u.id = a.user_id
             LEFT JOIN projects p ON p.id = a.project_id
             ${whereClause};`,
            params
        );
        const total = Number(countRes.rows[0]?.total || 0);

        let limitSql = "";
        const dataParams = [...params];
        if (!retrieveAll && limit) {
            dataParams.push(limit, offset);
            limitSql = `LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`;
        }

        const { rows } = await pool.query(
            `SELECT a.*, u.name AS user_name, u.email AS user_email, u.role AS user_role,
                    p.title AS project_title
             FROM activities a
             LEFT JOIN users u ON u.id = a.user_id
             LEFT JOIN projects p ON p.id = a.project_id
             ${whereClause}
             ORDER BY a.created_at DESC, a.id DESC
             ${limitSql};`,
            dataParams
        );

        const formatted = rows.map(formatActivityRow);
        const effectiveLimit = limit || Math.max(total, 1);

        return res.status(200).json({
            success: true,
            count: formatted.length,
            total,
            activities: formatted,
            logs: formatted,
            data: formatted,
            pagination: {
                total,
                page: retrieveAll ? 1 : page,
                limit: effectiveLimit,
                totalPages: retrieveAll ? 1 : Math.max(1, Math.ceil(total / effectiveLimit)),
                hasNextPage: !retrieveAll && page * effectiveLimit < total,
                hasPreviousPage: !retrieveAll && page > 1,
            },
        });
    } catch (error) {
        console.error("Get All Activities Error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to fetch activity logs",
        });
    }
};

// GET PROJECT ACTIVITIES
export const getProjectActivities = async (req, res) => {
    try {
        const projectId = parsePositiveInt(req.params.projectId);
        const userId = req.user.id;
        const role = String(req.user.role || "").toLowerCase();
        const isAdmin = role === "admin" || role === "coordinator" || isDirector(req.user);

        if (!projectId) {
            return res.status(400).json({
                success: false,
                message: "Valid project ID is required",
            });
        }

        // Verify project exists
        const projRes = await pool.query(
            "SELECT id, title, owner_id, mentor_id FROM projects WHERE id = $1",
            [projectId]
        );

        if (projRes.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Project not found",
            });
        }

        const project = projRes.rows[0];
        const isOwner = Number(project.owner_id) === Number(userId);
        const isMentor =
            Number(project.mentor_id) === Number(userId) ||
            (await isUserProjectMentor(projectId, userId));

        // Verify user access
        if (!isAdmin && !isOwner && !isMentor) {
            const memberCheck = await pool.query(
                "SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2",
                [projectId, userId]
            );
            if (memberCheck.rows.length === 0) {
                return res.status(403).json({
                    success: false,
                    message: "You do not have access to this project",
                });
            }
        }

        const retrieveAll =
            String(req.query.all || "").toLowerCase() === "true" ||
            String(req.query.limit || "").toLowerCase() === "all";
        const page = Math.min(10000, Math.max(1, parseInt(req.query.page, 10) || 1));
        const limit = retrieveAll
            ? null
            : Math.min(1000, Math.max(1, parseInt(req.query.limit, 10) || 50));
        const offset = limit ? (page - 1) * limit : 0;

        const countRes = await pool.query(
            `SELECT COUNT(*) AS total FROM activities WHERE project_id = $1 AND ${NON_AUTH_ACTIVITY_PREDICATE("")}`,
            [projectId]
        );
        const total = Number(countRes.rows[0]?.total || 0);

        const queryParams = retrieveAll ? [projectId] : [projectId, limit, offset];
        const limitSql = retrieveAll ? "" : "LIMIT $2 OFFSET $3";

        const { rows: activities } = await pool.query(
            `
            SELECT a.*, u.name as user_name, u.email as user_email, u.role as user_role,
                   p.title as project_title
            FROM activities a
            LEFT JOIN users u ON a.user_id = u.id
            LEFT JOIN projects p ON a.project_id = p.id
            WHERE a.project_id = $1
              AND ${NON_AUTH_ACTIVITY_PREDICATE("a")}
            ORDER BY a.created_at DESC, a.id DESC
            ${limitSql};
            `,
            queryParams
        );

        const formatted = activities.map(formatActivityRow);
        const effectiveLimit = limit || Math.max(total, 1);

        return res.status(200).json({
            success: true,
            count: formatted.length,
            total,
            activities: formatted,
            data: formatted,
            pagination: {
                total,
                page: retrieveAll ? 1 : page,
                limit: effectiveLimit,
                totalPages: retrieveAll ? 1 : Math.max(1, Math.ceil(total / effectiveLimit)),
                hasNextPage: !retrieveAll && page * effectiveLimit < total,
                hasPreviousPage: !retrieveAll && page > 1,
            },
        });
    } catch (error) {
        console.error("Activity Controller Error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to fetch project activities",
        });
    }
};

// GET AUTH AUDIT LOGS (Strictly Admin only - reads existing activities table)
export const getAuthAuditLogs = async (req, res) => {
    try {
        if (getEffectiveRole(req.user) !== "admin") {
            return res.status(403).json({
                success: false,
                message: "Access denied. Only administrators can view authentication audit logs.",
            });
        }
        const retrieveAll =
            String(req.query.all || "").toLowerCase() === "true" ||
            String(req.query.limit || "").toLowerCase() === "all";
        const page = Math.min(10000, Math.max(1, parseInt(req.query.page, 10) || 1));
        const limit = retrieveAll
            ? null
            : Math.min(1000, Math.max(1, parseInt(req.query.limit, 10) || 100));
        const offset = limit ? (page - 1) * limit : 0;
        const actionFilter = typeof req.query.action === "string" ? req.query.action.trim().toUpperCase() : "";

        const validActions = ["LOGIN_SUCCESS", "LOGIN_FAILED", "LOGOUT"];
        const params = [];
        let whereClause = "(a.entity_type = 'Auth' OR a.action IN ('LOGIN_SUCCESS', 'LOGIN_FAILED', 'LOGOUT'))";

        if (validActions.includes(actionFilter)) {
            params.push(actionFilter);
            whereClause = `a.action = $${params.length}`;
        }

        const countRes = await pool.query(
            `SELECT COUNT(*) AS total FROM activities a WHERE ${whereClause};`,
            params
        );
        const total = Number(countRes.rows[0]?.total || 0);

        const dataParams = retrieveAll ? [...params] : [...params, limit, offset];
        const limitSql = retrieveAll ? "" : `LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`;

        const { rows } = await pool.query(
            `
            SELECT a.*, u.name AS user_name, u.email AS user_email, u.role AS user_role
            FROM activities a
            LEFT JOIN users u ON u.id = a.user_id
            WHERE ${whereClause}
            ORDER BY a.created_at DESC, a.id DESC
            ${limitSql};
            `,
            dataParams
        );

        const logs = rows.map((a) => ({
            id: a.id,
            _id: a.id,
            action: a.action,
            description: a.description,
            entityType: a.entity_type || "Auth",
            user: a.user_id
                ? {
                      id: a.user_id,
                      _id: a.user_id,
                      name: a.user_name || "User",
                      email: a.user_email || a.metadata?.email || "",
                      role: a.user_role || a.metadata?.role || "student",
                  }
                : null,
            email: a.metadata?.email || a.user_email || null,
            ip: a.metadata?.ip || null,
            userAgent: a.metadata?.userAgent || null,
            reason: a.metadata?.reason || null,
            timestampIST: a.metadata?.timestampIST || null,
            metadata: a.metadata || {},
            createdAt: a.created_at,
        }));

        const effectiveLimit = limit || Math.max(total, 1);

        return res.status(200).json({
            success: true,
            count: logs.length,
            total,
            logs,
            data: logs,
            pagination: {
                total,
                page: retrieveAll ? 1 : page,
                limit: effectiveLimit,
                totalPages: retrieveAll ? 1 : Math.max(1, Math.ceil(total / effectiveLimit)),
                hasNextPage: !retrieveAll && page * effectiveLimit < total,
                hasPreviousPage: !retrieveAll && page > 1,
            },
        });
    } catch (error) {
        console.error("Get Auth Audit Logs Error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to fetch authentication audit logs",
        });
    }
};
