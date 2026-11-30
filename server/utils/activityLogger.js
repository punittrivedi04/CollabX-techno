import pool from "../config/db.js";
import { formatServerDateTime, formatIST } from "./formatTime.js";

export const AUTH_AUDIT_ACTIONS = ["LOGIN_SUCCESS", "LOGIN_FAILED", "LOGOUT"];
const ALLOWED_AUTH_AUDIT_ACTIONS = new Set(AUTH_AUDIT_ACTIONS);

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
    role = null,
    action,
    reason = null,
}) => {
    if (!ALLOWED_AUTH_AUDIT_ACTIONS.has(action)) return null;

    const now = new Date();
    const ip = extractClientIp(req);
    const userAgent = String(req?.headers?.["user-agent"] || "unknown").slice(0, 300);
    const timestampISO = now.toISOString();
    const serverTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "local";
    const serverTimestamp = formatServerDateTime(now);
    const timestampIST = formatIST(now);
    const normalizedEmail = email ? String(email).trim().toLowerCase().slice(0, 254) : null;

    let description = `Auth event ${action}`;
    if (action === "LOGIN_SUCCESS") {
        description = `${normalizedEmail || `User #${userId}`} signed into CollabX`;
    } else if (action === "LOGIN_FAILED") {
        description = `Failed sign-in attempt${normalizedEmail ? ` for ${normalizedEmail}` : ""}${reason ? ` (${reason})` : ""}`;
    } else if (action === "LOGOUT") {
        description = `${normalizedEmail || (userId ? `User #${userId}` : "User")} signed out of CollabX`;
    }

    return logActivity({
        userId: userId || null,
        action,
        description,
        entityType: "Auth",
        entityId: userId || null,
        allowAnonymous: true,
        metadata: {
            event: action,
            email: normalizedEmail,
            role: role || null,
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
