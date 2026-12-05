import pool, { ensureCollaborationTables } from "../config/db.js";
import { parsePositiveInt } from "./formatters.js";

/**
 * Shared helper utilities for project_mentors as the sole source of truth for project mentors.
 */

export const isUserProjectMentor = async (projectId, userId, clientOrPool = pool) => {
    const pid = parsePositiveInt(projectId);
    const uid = parsePositiveInt(userId);
    if (!pid || !uid) return false;
    if (clientOrPool === pool) await ensureCollaborationTables();

    const { rows } = await clientOrPool.query(
        `SELECT 1
         FROM project_mentors
         WHERE project_id = $1 AND user_id = $2
         LIMIT 1;`,
        [pid, uid]
    );
    return rows.length > 0;
};

export const getProjectMentorIds = async (projectId, clientOrPool = pool) => {
    const pid = parsePositiveInt(projectId);
    if (!pid) return [];
    if (clientOrPool === pool) await ensureCollaborationTables();

    const { rows } = await clientOrPool.query(
        `SELECT user_id AS uid
         FROM project_mentors
         WHERE project_id = $1
         ORDER BY created_at ASC, user_id ASC;`,
        [pid]
    );
    return rows.map((r) => Number(r.uid)).filter(Boolean);
};

export const getProjectMentorsMap = async (projectIds, clientOrPool = pool) => {
    const map = new Map();
    const cleanIds = [...new Set((projectIds || []).map(parsePositiveInt).filter(Boolean))];
    if (cleanIds.length === 0) return map;
    if (clientOrPool === pool) await ensureCollaborationTables();

    const { rows } = await clientOrPool.query(
        `SELECT pm.project_id,
                (ROW_NUMBER() OVER (PARTITION BY pm.project_id ORDER BY pm.created_at ASC NULLS LAST, pm.user_id ASC) = 1) AS is_primary,
                pm.added_by,
                pm.created_at AS assigned_at,
                u.id,
                u.name,
                u.email,
                u.roll_no,
                u.phone
         FROM project_mentors pm
         JOIN users u ON u.id = pm.user_id
         WHERE pm.project_id = ANY($1)
         ORDER BY pm.project_id, pm.created_at ASC NULLS LAST, pm.user_id ASC;`,
        [cleanIds]
    );

    for (const r of rows) {
        if (!map.has(r.project_id)) map.set(r.project_id, []);
        map.get(r.project_id).push({
            id: r.id,
            _id: r.id,
            name: r.name || "Faculty Mentor",
            email: r.email || "",
            roll_no: r.roll_no || "",
            phone: r.phone || "",
            isPrimary: Boolean(r.is_primary),
            addedBy: r.added_by || null,
            assignedAt: r.assigned_at || null,
        });
    }

    for (const [pid, list] of map.entries()) {
        list.sort((a, b) => {
            if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
            return String(a.name || "").localeCompare(String(b.name || ""));
        });
        map.set(pid, list);
    }

    return map;
};

export const getProjectMentors = async (projectId, clientOrPool = pool) => {
    const pid = parsePositiveInt(projectId);
    if (!pid) return [];
    const map = await getProjectMentorsMap([pid], clientOrPool);
    return map.get(pid) || [];
};

export const addProjectMentorRecord = async ({ projectId, mentorId, addedBy = null, client = null }) => {
    const pid = parsePositiveInt(projectId);
    const mid = parsePositiveInt(mentorId);
    const adder = parsePositiveInt(addedBy);
    if (!pid || !mid) return false;

    const executor = client || pool;
    await executor.query(
        `INSERT INTO project_mentors (project_id, user_id, added_by, created_at)
         VALUES ($1, $2, $3, NOW())
         ON CONFLICT (project_id, user_id) DO NOTHING;`,
        [pid, mid, adder]
    );

    await executor.query(
        "UPDATE projects SET updated_at = NOW() WHERE id = $1;",
        [pid]
    );

    return true;
};

export const removeProjectMentorRecord = async ({ projectId, mentorId, client = null }) => {
    const pid = parsePositiveInt(projectId);
    const mid = parsePositiveInt(mentorId);
    if (!pid || !mid) return { removed: false, nextPrimaryMentorId: null };

    const executor = client || pool;
    await executor.query(
        "DELETE FROM project_mentors WHERE project_id = $1 AND user_id = $2;",
        [pid, mid]
    );

    const { rows: remaining } = await executor.query(
        `SELECT user_id
         FROM project_mentors
         WHERE project_id = $1
         ORDER BY created_at ASC, user_id ASC
         LIMIT 1;`,
        [pid]
    );
    const nextPrimaryMentorId = remaining[0]?.user_id ? Number(remaining[0].user_id) : null;

    await executor.query(
        "UPDATE projects SET updated_at = NOW() WHERE id = $1;",
        [pid]
    );

    return { removed: true, nextPrimaryMentorId };
};

export default {
    isUserProjectMentor,
    getProjectMentorIds,
    getProjectMentorsMap,
    getProjectMentors,
    addProjectMentorRecord,
    removeProjectMentorRecord,
};
