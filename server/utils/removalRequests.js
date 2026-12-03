import pool, { ensureCollaborationTables } from "../config/db.js";

/**
 * Normalize a member_removal_requests row joined with user details.
 */
export const formatRemovalRequestRow = (row) => {
    if (!row) return null;
    return {
        id: row.id,
        _id: row.id,
        projectId: row.project_id,
        projectTitle: row.project_title || "",
        targetUserId: row.target_user_id,
        targetUser: row.target_user_id
            ? {
                  id: row.target_user_id,
                  _id: row.target_user_id,
                  name: row.target_name || "Member",
                  email: row.target_email || "",
                  roll_no: row.target_roll_no || "",
              }
            : null,
        requestedById: row.requested_by,
        requestedBy: row.requested_by
            ? {
                  id: row.requested_by,
                  _id: row.requested_by,
                  name: row.requester_name || "Team Leader",
                  email: row.requester_email || "",
              }
            : null,
        reason: row.reason || "",
        status: row.status || "Pending",
        decidedById: row.decided_by || null,
        decidedBy: row.decided_by
            ? {
                  id: row.decided_by,
                  _id: row.decided_by,
                  name: row.decider_name || "Mentor",
              }
            : null,
        decisionNote: row.decision_note || "",
        decidedAt: row.decided_at || null,
        createdAt: row.created_at,
    };
};

/**
 * Retrieve removal requests for a single project (Pending by default).
 */
export const getProjectRemovalRequests = async (projectId, { status = "Pending" } = {}) => {
    await ensureCollaborationTables();
    const params = [projectId];
    const statusClause = status && status !== "all" ? "AND r.status = $2" : "";
    if (status && status !== "all") {
        params.push(status);
    }

    const { rows } = await pool.query(
        `SELECT r.*,
                p.title AS project_title,
                tu.name AS target_name, tu.email AS target_email, tu.roll_no AS target_roll_no,
                ru.name AS requester_name, ru.email AS requester_email,
                du.name AS decider_name
         FROM member_removal_requests r
         LEFT JOIN projects p ON p.id = r.project_id
         LEFT JOIN users tu ON tu.id = r.target_user_id
         LEFT JOIN users ru ON ru.id = r.requested_by
         LEFT JOIN users du ON du.id = r.decided_by
         WHERE r.project_id = $1 ${statusClause}
         ORDER BY r.created_at DESC, r.id DESC;`,
        params
    );

    return rows.map(formatRemovalRequestRow);
};
