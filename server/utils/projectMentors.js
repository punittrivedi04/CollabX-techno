import pool, { ensureCollaborationTables } from "../config/db.js";
import { parsePositiveInt } from "./formatters.js";

/**
 * Shared helper utilities for multi-mentor project assignments (`project_mentors` + `projects.mentor_id`).
 */

export const isUserProjectMentor = async (projectId, userId, clientOrPool = pool) => {
    const pid = parsePositiveInt(projectId);
    const uid = parsePositiveInt(userId);
    if (!pid || !uid) return false;
    if (clientOrPool === pool) await ensureCollaborationTables();

    const { rows } = await clientOrPool.query(
        `SELECT 1
         FROM projects p
         WHERE p.id = $1
           AND (
               p.mentor_id = $2
               OR EXISTS (
                   SELECT 1 FROM project_mentors pm
                   WHERE pm.project_id = p.id AND pm.user_id = $2
               )
           )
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
        `SELECT DISTINCT uid FROM (
            SELECT mentor_id AS uid FROM projects WHERE id = $1 AND mentor_id IS NOT NULL
            UNION
            SELECT user_id AS uid FROM project_mentors WHERE project_id = $1
        ) t WHERE uid IS NOT NULL;`,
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
        `SELECT DISTINCT ON (src.project_id, u.id)
                src.project_id,
                src.is_primary,
                src.added_by,
                src.assigned_at,
                u.id,
                u.name,
                u.email,
                u.roll_no,
                u.phone
         FROM (
             SELECT pm.project_id, pm.user_id, (p.mentor_id = pm.user_id) AS is_primary, pm.added_by, pm.created_at AS assigned_at
             FROM project_mentors pm
             JOIN projects p ON p.id = pm.project_id
             WHERE pm.project_id = ANY($1)
             UNION ALL
             SELECT p.id AS project_id, p.mentor_id AS user_id, TRUE AS is_primary, NULL::int AS added_by, p.created_at AS assigned_at
             FROM projects p
             WHERE p.id = ANY($1) AND p.mentor_id IS NOT NULL
         ) src
         JOIN users u ON u.id = src.user_id
         ORDER BY src.project_id, u.id, src.is_primary DESC, src.assigned_at ASC NULLS LAST;`,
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
        `UPDATE projects
         SET mentor_id = COALESCE(mentor_id, $1),
             updated_at = NOW()
         WHERE id = $2;`,
        [mid, pid]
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
        `UPDATE projects
         SET mentor_id = CASE
                 WHEN mentor_id = $1 THEN $2
                 ELSE mentor_id
             END,
             updated_at = NOW()
         WHERE id = $3;`,
        [mid, nextPrimaryMentorId, pid]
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
