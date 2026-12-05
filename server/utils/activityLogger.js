import pool from "../config/db.js";
import { formatServerDateTime, formatIST } from "./formatTime.js";

export const AUTH_AUDIT_ACTIONS = ["LOGIN_SUCCESS", "LOGIN_FAILED", "LOGOUT"];
const ALLOWED_AUTH_AUDIT_ACTIONS = new Set(AUTH_AUDIT_ACTIONS);

/**
 * Shared activity row formatter ensuring consistent actor details, project info, and IST timestamp.
 */
export const formatActivityRow = (a) => {
    if (!a) return null;
    const metadata = a.metadata && typeof a.metadata === "object" ? a.metadata : {};
    return {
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
                  name: a.user_name || metadata.name || "User",
                  email: a.user_email || metadata.email || "",
                  role: a.user_role || metadata.role || "student",
              }
            : null,
        action: a.action,
        description: a.description,
        entityType: a.entity_type,
        entityId: a.entity_id,
        email: metadata.email || a.user_email || null,
        ip: metadata.ip || null,
        userAgent: metadata.userAgent || null,
        reason: metadata.reason || null,
        timestampIST: metadata.timestampIST || (a.created_at ? formatIST(a.created_at) : null) || null,
        metadata,
        createdAt: a.created_at,
    };
};

/**
 * Shared SQL predicate excluding auth audit events from normal project/dashboard activity feeds.
 */
export const NON_AUTH_ACTIVITY_PREDICATE = (alias = "a") => {
    const colPrefix = alias ? `${alias}.` : "";
    return `(COALESCE(${colPrefix}entity_type, '') != 'Auth' AND COALESCE(${colPrefix}action, '') NOT IN ('LOGIN_SUCCESS', 'LOGIN_FAILED', 'LOGOUT'))`;
};

const extractClientIp = (req) => {
    if (!req) return "unknown";
    const forwarded = req.headers?.["x-forwarded-for"];
    if (typeof forwarded === "string" && forwarded.trim()) {
        return forwarded.split(",")[0].trim().slice(0, 64);
    }
    const rawIp = req.ip || req.socket?.remoteAddress || "unknown";
    return String(rawIp).replace(/^::ffff:/i, "").slice(0, 64);
};

const logActivity = async ({
    project = null,
    projectId = null,
    user = null,
    userId = null,
    action,
    description,
    entityType,
    entityId = null,
    metadata = {},
    client = null,
    allowAnonymous = false,
}) => {
    try {
        const rawProjectId = projectId ?? project;
        const pId =
            rawProjectId !== null && rawProjectId !== undefined && rawProjectId !== ""
                ? Number(rawProjectId)
                : null;
        const rawUserId = userId ?? user;
        const parsedUserId =
            rawUserId !== null && rawUserId !== undefined && rawUserId !== ""
                ? Number(rawUserId)
                : null;
        const hasValidUserId = parsedUserId !== null && !Number.isNaN(parsedUserId) && parsedUserId > 0;

        if (!hasValidUserId && !allowAnonymous) return null;

        const executor = client || pool;
        const { rows } = await executor.query(
            `
            INSERT INTO activities (project_id, user_id, action, description, entity_type, entity_id, metadata, created_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
            RETURNING *;
        `,
            [
                pId && !Number.isNaN(pId) ? pId : null,
                hasValidUserId ? parsedUserId : null,
                action,
                description,
                entityType || (pId ? "Project" : "System"),
                entityId !== null && entityId !== undefined && !Number.isNaN(Number(entityId))
                    ? Number(entityId)
                    : null,
                JSON.stringify(metadata || {}),
            ]
        );
        return rows[0];
    } catch (error) {
        console.error("Activity Logger Error:", error.message);
        return null;
    }
};

/**
 * Record authentication audit events (LOGIN_SUCCESS, LOGIN_FAILED, LOGOUT)
 * inside existing `activities` table with IP, User-Agent, and Asia/Kolkata timestamp.
 */
export const logAuthAudit = async ({
    req = null,
    userId = null,
    email = null,
    name = null,
    role = null,
    action,
    reason = null,
}) => {
    if (!ALLOWED_AUTH_AUDIT_ACTIONS.has(action)) return null;

    let resolvedEmail = email ? String(email).trim().toLowerCase().slice(0, 254) : null;
    let resolvedName = name ? String(name).trim().slice(0, 120) : null;
    let resolvedRole = role || null;

    const parsedUid = Number(userId);
    if (parsedUid > 0 && !Number.isNaN(parsedUid) && (!resolvedEmail || !resolvedName || !resolvedRole)) {
        try {
            const { rows: userRows } = await pool.query(
                "SELECT email, name, role FROM users WHERE id = $1 LIMIT 1",
                [parsedUid]
            );
            if (userRows[0]) {
                if (!resolvedEmail && userRows[0].email) {
                    resolvedEmail = String(userRows[0].email).trim().toLowerCase().slice(0, 254);
                }
                if (!resolvedName && userRows[0].name) {
                    resolvedName = String(userRows[0].name).trim().slice(0, 120);
                }
                if (!resolvedRole && userRows[0].role) {
                    resolvedRole = userRows[0].role;
                }
            }
        } catch {
            // Non-blocking audit metadata enrichment fallback
        }
    }

    const now = new Date();
    const ip = extractClientIp(req);
    const userAgent = String(req?.headers?.["user-agent"] || "unknown").slice(0, 300);
    const timestampISO = now.toISOString();
    const serverTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "local";
    const serverTimestamp = formatServerDateTime(now);
    const timestampIST = formatIST(now);
    const actorLabel = resolvedEmail || resolvedName || (parsedUid > 0 ? `User #${parsedUid}` : "User");

    let description = `Auth event ${action}`;
    if (action === "LOGIN_SUCCESS") {
        description = `${actorLabel} signed into CollabX`;
    } else if (action === "LOGIN_FAILED") {
        description = `Failed sign-in attempt${resolvedEmail ? ` for ${resolvedEmail}` : ""}${reason ? ` (${reason})` : ""}`;
    } else if (action === "LOGOUT") {
        description = `${actorLabel} signed out of CollabX`;
    }

    return logActivity({
        userId: parsedUid > 0 ? parsedUid : null,
        action,
        description,
        entityType: "Auth",
        entityId: parsedUid > 0 ? parsedUid : null,
        allowAnonymous: true,
        metadata: {
            event: action,
            email: resolvedEmail,
            name: resolvedName,
            role: resolvedRole,
            ip,
            userAgent,
            timestampISO,
            serverTimestamp,
            serverTimeZone,
            timestampIST,
            ...(reason ? { reason } : {}),
        },
    });
};

export default logActivity;
