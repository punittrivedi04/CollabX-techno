import pool from "../config/db.js";
import { parsePositiveInt } from "./formatters.js";

/**
 * Shared notification creator & batch dispatcher for CollabX.
 * Inserts parameterized rows into `notifications` (with optional link & metadata)
 * and emits real-time `notification:new` events via Socket.IO.
 */
export const createNotification = async ({
    userId,
    title = "Notification",
    message,
    type = "info",
    link = null,
    metadata = null,
    projectId = null,
    client = null,
    io = null,
}) => {
    const uid = parsePositiveInt(userId);
    if (!uid || !message) return null;

    const cleanMeta =
        metadata && typeof metadata === "object" && !Array.isArray(metadata)
            ? metadata
            : projectId
              ? { projectId: parsePositiveInt(projectId) }
              : {};

    if (projectId && !cleanMeta.projectId) {
        const pid = parsePositiveInt(projectId);
        if (pid) cleanMeta.projectId = pid;
    }

    try {
        const executor = client || pool;
        const { rows } = await executor.query(
            `INSERT INTO notifications (user_id, title, message, type, link, metadata, is_read, created_at)
             VALUES ($1, $2, $3, $4, $5, $6::jsonb, FALSE, NOW())
             RETURNING id, user_id, title, message, type, link, metadata, is_read, created_at;`,
            [uid, String(title || "Notification").slice(0, 255), String(message), String(type || "info").slice(0, 50), link || null, JSON.stringify(cleanMeta)]
        );
        const created = rows[0] || null;
        if (io && created) {
            emitNotificationSocket(io, created, projectId || cleanMeta.projectId || null);
        }
        return created;
    } catch (err) {
        console.warn("[Notification Dispatch Notice]", err.message);
        return null;
    }
};

export const emitNotificationSocket = (io, created, projectId = null) => {
    if (!io || !created?.user_id) return;
    io.to(`user:${created.user_id}`).emit("notification:new", {
        id: created.id,
        _id: created.id,
        title: created.title || "Notification",
        message: created.message,
        type: created.type || "info",
        link: created.link || null,
        metadata: created.metadata || {},
        ...(projectId ? { project: projectId, projectId } : {}),
        isRead: false,
        createdAt: created.created_at,
    });
};

export const notifyUsers = async ({
    userIds = [],
    title = "Notification",
    message,
    type = "info",
    link = null,
    metadata = null,
    projectId = null,
    excludeUserId = null,
    client = null,
    io = null,
    eventName = null,
    eventPayload = null,
}) => {
    const exclude = parsePositiveInt(excludeUserId);
    const uniqueIds = [
        ...new Set(
            (userIds || [])
                .map(parsePositiveInt)
                .filter((id) => id && (!exclude || id !== exclude))
        ),
    ];
    if (uniqueIds.length === 0 || !message) return [];

    const createdList = [];
    for (const uid of uniqueIds) {
        const created = await createNotification({
            userId: uid,
            title,
            message,
            type,
            link,
            metadata,
            projectId,
            client,
            io,
        });
        if (created) createdList.push(created);
        if (io && eventName) {
            io.to(`user:${uid}`).emit(eventName, eventPayload || (projectId ? { projectId } : {}));
        }
    }
    return createdList;
};

export default createNotification;
