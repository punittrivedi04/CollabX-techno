import pool, { ensureCollaborationTables } from "../config/db.js";
import { formatProject, parsePositiveInt, isSafeHttpUrl, isPresentHttpUrl, pickAllowedFields } from "../utils/formatters.js";
import { getEffectiveRole } from "../middleware/auth.middleware.js";
import { isDirector } from "../middleware/directorGuard.js";
import { readCache, invalidateAllCaches } from "../utils/microCache.js";
import logActivity from "../utils/activityLogger.js";
import { purgeProjectAndDependents } from "../utils/projectCleanup.js";
import { createAndSendStudentInvitation } from "../utils/inviteHelper.js";
import {
    addProjectMentorRecord,
    getProjectMentors,
    getProjectMentorsMap,
    isUserProjectMentor,
    getProjectMentorIds,
} from "../utils/projectMentors.js";
import { createNotification, notifyUsers } from "../utils/notifications.js";

const VALID_STATUSES = ["Planning", "In Progress", "Completed", "On Hold", "Archived"];
const VALID_PRIORITIES = ["Low", "Medium", "High"];
const MAX_TITLE_LEN = 150;
const MAX_DESC_LEN = 2000;

// 1. CREATE PROJECT
export const createProject = async (req, res, next) => {
    try {
        // Strict field allowlist: student cannot override owner_id or mentor_id directly;
        // mentor assigns an eligible student as Team Leader (owner_id) and links themselves as mentor_id.
        const {
            name,
            title,
            description,
            status,
            priority,
            deadline,
            githubUrl,
            demoUrl,
            pptUrl,
            progress,
            teamMembers,
            inviteEmails,
            mentorId,
            mentor_id,
            teamLeaderId,
            team_leader_id,
            leaderId,
            leader_id,
            ownerId: bodyOwnerId,
            owner_id: bodyOwnerSnakeId,
        } = pickAllowedFields(req.body, [
            "name",
            "title",
            "description",
            "status",
            "priority",
            "deadline",
            "githubUrl",
            "demoUrl",
            "pptUrl",
            "progress",
            "teamMembers",
            "inviteEmails",
            "mentorId",
            "mentor_id",
            "teamLeaderId",
            "team_leader_id",
            "leaderId",
            "leader_id",
            "ownerId",
            "owner_id",
        ]);

        const rawTitle = title !== undefined ? title : name;
        const projectTitle = typeof rawTitle === "string" ? rawTitle.trim() : "";
        if (!projectTitle) {
            return res.status(400).json({
                success: false,
                message: "Project title/name is required",
            });
        }
        if (projectTitle.length > MAX_TITLE_LEN) {
            return res.status(400).json({
                success: false,
                message: `Project title cannot exceed ${MAX_TITLE_LEN} characters`,
            });
        }

        const cleanDesc = description !== undefined && description !== null ? String(description).trim() : "";
        if (cleanDesc.length > MAX_DESC_LEN) {
            return res.status(400).json({
                success: false,
                message: `Project description cannot exceed ${MAX_DESC_LEN} characters`,
            });
        }

        const cleanGithub = githubUrl !== undefined && githubUrl !== null ? String(githubUrl).trim() : "";
        const cleanDemo = demoUrl !== undefined && demoUrl !== null ? String(demoUrl).trim() : "";
        const cleanPpt = pptUrl !== undefined && pptUrl !== null ? String(pptUrl).trim() : "";

        if (!isSafeHttpUrl(cleanGithub) || !isSafeHttpUrl(cleanDemo) || !isSafeHttpUrl(cleanPpt)) {
            return res.status(400).json({
                success: false,
                message: "Deliverable URLs must be valid http:// or https:// links (max 500 chars)",
            });
        }

        let projectDeadline = null;
        if (deadline !== undefined && deadline !== null && deadline !== "") {
            const parsed = new Date(deadline);
            if (Number.isNaN(parsed.getTime())) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid deadline date format",
                });
            }
            projectDeadline = parsed;
        }

        if (status !== undefined && String(status).toLowerCase() === "completed") {
            return res.status(400).json({
                success: false,
                message: "Cannot mark a new project as Completed: project must have at least 1 task, and all tasks must be completed.",
            });
        }

        const projectStatus = VALID_STATUSES.includes(status) ? status : "Planning";
        const projectPriority = VALID_PRIORITIES.includes(priority) ? priority : "Medium";
        const projectProgress = 0; // New projects strictly start with 0% progress

        // Role check: Director operates in read-only mode. Students/mentors/admins can create new projects.
        const effectiveRole = getEffectiveRole(req.user);
        if (effectiveRole === "director" || isDirector(req.user)) {
            return res.status(403).json({
                success: false,
                message: "Director operates in read-only executive mode. Project creation is not permitted.",
            });
        }

        let ownerId = req.user.id;
        let ownerInfo = {
            id: req.user.id,
            _id: req.user.id,
            name: req.user.name,
            email: req.user.email,
            roll_no: req.user.roll_no || "",
        };
        let assignedMentorId = null;

        const rawLeaderInput =
            teamLeaderId ?? team_leader_id ?? leaderId ?? leader_id ?? bodyOwnerId ?? bodyOwnerSnakeId;

        let invitedLeaderUser = null;

        if (effectiveRole === "mentor") {
            // Creating mentor is automatically linked & authorized on the project.
            // Selected Team Leader receives a formal invitation and assumes owner_id upon acceptance.
            assignedMentorId = req.user.id;

            const requestedLeaderId = parsePositiveInt(rawLeaderInput);
            if (!requestedLeaderId) {
                return res.status(400).json({
                    success: false,
                    message: "Please select an eligible student to invite as Team Leader.",
                });
            }

            const { rows: leaderRows } = await pool.query(
                `SELECT id, name, email, roll_no, role, is_active, is_verified
                 FROM users
                 WHERE id = $1;`,
                [requestedLeaderId]
            );
            const leaderUser = leaderRows[0];
            if (
                !leaderUser ||
                !leaderUser.is_active ||
                leaderUser.is_verified === false ||
                String(leaderUser.role || "student").toLowerCase().trim() !== "student"
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Selected Team Leader must be an active, verified student account.",
                });
            }

            invitedLeaderUser = {
                id: leaderUser.id,
                _id: leaderUser.id,
                name: leaderUser.name,
                email: leaderUser.email,
                roll_no: leaderUser.roll_no || "",
            };
            ownerId = null;
            ownerInfo = null;
        } else if (effectiveRole === "admin") {
            if (rawLeaderInput !== undefined && rawLeaderInput !== null && rawLeaderInput !== "") {
                const requestedLeaderId = parsePositiveInt(rawLeaderInput);
                if (!requestedLeaderId) {
                    return res.status(400).json({
                        success: false,
                        message: "Valid teamLeaderId is required.",
                    });
                }
                const { rows: leaderRows } = await pool.query(
                    `SELECT id, name, email, roll_no, role, is_active, is_verified
                     FROM users
                     WHERE id = $1;`,
                    [requestedLeaderId]
                );
                const leaderUser = leaderRows[0];
                if (
                    !leaderUser ||
                    !leaderUser.is_active ||
                    leaderUser.is_verified === false ||
                    String(leaderUser.role || "student").toLowerCase().trim() !== "student"
                ) {
                    return res.status(400).json({
                        success: false,
                        message: "A Faculty Mentor or non-student cannot be assigned as Team Leader. Team Leader must be an active, verified student account.",
                    });
                }
                ownerId = leaderUser.id;
                ownerInfo = {
                    id: leaderUser.id,
                    _id: leaderUser.id,
                    name: leaderUser.name,
                    email: leaderUser.email,
                    roll_no: leaderUser.roll_no || "",
                };
            } else {
                ownerId = null;
                ownerInfo = null;
            }
        }

        // Anti-Double Submit / Race Condition Protection (5-second idempotency window per owner & title)
        const duplicateCheck = await pool.query(
            `SELECT * FROM projects
             WHERE owner_id IS NOT DISTINCT FROM $1
               AND LOWER(TRIM(title)) = LOWER(TRIM($2))
               AND created_at > NOW() - INTERVAL '5 seconds'
               AND (
                   $3::int IS NULL
                   OR EXISTS (SELECT 1 FROM project_mentors pm WHERE pm.project_id = projects.id AND pm.user_id = $3)
               )
             ORDER BY created_at DESC LIMIT 1;`,
            [ownerId, projectTitle, assignedMentorId]
        );
        if (duplicateCheck.rows.length > 0) {
            const dupMentors = await getProjectMentors(duplicateCheck.rows[0].id);
            return res.status(200).json({
                success: true,
                message: "Project created successfully",
                project: formatProject(duplicateCheck.rows[0], [], ownerInfo, dupMentors),
                data: formatProject(duplicateCheck.rows[0], [], ownerInfo, dupMentors),
            });
        }

        const insertRes = await pool.query(`
            INSERT INTO projects (title, description, status, priority, progress, deadline, owner_id, github_url, demo_url, ppt_url, created_at, updated_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW(), NOW())
            RETURNING *;
        `, [
            projectTitle,
            cleanDesc,
            projectStatus,
            projectPriority,
            projectProgress,
            projectDeadline,
            ownerId,
            cleanGithub,
            cleanDemo,
            cleanPpt,
        ]);

        const project = insertRes.rows[0];

        if (assignedMentorId) {
            await addProjectMentorRecord({
                projectId: project.id,
                mentorId: assignedMentorId,
                addedBy: req.user.id,
            });
        }

        // If teamMembers provided (array of user IDs), validate active eligible students.
        // For mentors: NEVER force-add unconsented students into project_members; send Pending invitations instead.
        const addedMembers = [];
        const invitedMembers = [];
        if (Array.isArray(teamMembers) && teamMembers.length > 0) {
            const excludedLeaderId = invitedLeaderUser?.id || ownerId;
            const candidateIds = [
                ...new Set(
                    teamMembers
                        .slice(0, 50)
                        .map((id) => parsePositiveInt(id))
                        .filter((id) => id && id !== excludedLeaderId && id !== assignedMentorId)
                ),
            ];
            if (candidateIds.length > 0) {
                const memberQuery =
                    "SELECT id, name, email, roll_no FROM users WHERE id = ANY($1) AND is_active = TRUE AND COALESCE(is_verified, TRUE) = TRUE AND LOWER(COALESCE(role, 'student')) = 'student';";
                const validUsersRes = await pool.query(memberQuery, [candidateIds]);
                for (const row of validUsersRes.rows) {
                    const userSummary = {
                        id: row.id,
                        _id: row.id,
                        name: row.name,
                        email: row.email,
                        roll_no: row.roll_no || "",
                        role: "member",
                    };
                    if (effectiveRole === "mentor") {
                        invitedMembers.push(userSummary);
                    } else {
                        await pool.query(`
                            INSERT INTO project_members (project_id, user_id, role)
                            VALUES ($1, $2, 'member')
                            ON CONFLICT (project_id, user_id) DO NOTHING;
                        `, [project.id, row.id]);
                        addedMembers.push(userSummary);
                    }
                }
            }
        }

        const io = req.app?.get("io");

        // Optional Student-Driven Mentor Invitation: never assigns projects.mentor_id directly; mentor must accept
        let mentorInvitation = null;
        const rawMentorId = mentorId ?? mentor_id;
        if (
            effectiveRole !== "mentor" &&
            rawMentorId !== undefined &&
            rawMentorId !== null &&
            rawMentorId !== ""
        ) {
            const parsedMentorId = parsePositiveInt(rawMentorId);
            if (parsedMentorId && parsedMentorId !== ownerId) {
                const mentorRes = await pool.query(
                    `SELECT id, name, email, role, is_active
                     FROM users
                     WHERE id = $1 AND is_active = TRUE AND LOWER(role) IN ('mentor', 'faculty');`,
                    [parsedMentorId]
                );
                if (mentorRes.rows.length > 0) {
                    const targetMentor = mentorRes.rows[0];
                    const invRes = await pool.query(
                        `INSERT INTO invitations (project_id, recipient_email, recipient_id, sender_id, role, status, created_at)
                         VALUES ($1, $2, $3, $4, 'mentor', 'Pending', NOW())
                         RETURNING id, project_id, recipient_email, recipient_id, role, status, created_at;`,
                        [project.id, targetMentor.email.toLowerCase(), targetMentor.id, ownerId]
                    );
                    mentorInvitation = {
                        ...invRes.rows[0],
                        mentor: { id: targetMentor.id, name: targetMentor.name, email: targetMentor.email },
                    };

                    await createNotification({
                        userId: targetMentor.id,
                        title: "Mentor Invitation",
                        message: `${req.user.name} invited you to mentor project "${project.title}". Accept or decline from your Mentor Dashboard.`,
                        type: "mentor_invitation",
                        link: "/notifications",
                        projectId: project.id,
                        io,
                    });
                }
            }
        }

        const inviteRecipientsSummary = [];

        if (effectiveRole === "mentor") {
            await logActivity({
                projectId: project.id,
                userId: req.user.id,
                action: "MENTOR_PROJECT_CREATED",
                description: `Mentor ${req.user.name} created project "${project.title}" and invited ${invitedLeaderUser.name} as Team Leader`,
                entityType: "Project",
                entityId: project.id,
                metadata: {
                    mentorId: req.user.id,
                    invitedTeamLeaderId: invitedLeaderUser.id,
                    invitedMemberCount: invitedMembers.length,
                },
            });

            // 1. Dispatch formal CollabX invite link & notification to invited Team Leader (no forced addition)
            const leaderInviteRes = await createAndSendStudentInvitation({
                req,
                projectId: project.id,
                projectTitle: project.title,
                senderId: req.user.id,
                senderName: req.user.name,
                senderRoleLabel: "Faculty Mentor",
                recipientEmail: invitedLeaderUser.email,
                recipientId: invitedLeaderUser.id,
                recipientName: invitedLeaderUser.name,
                inviteRole: "leader",
                initialStatus: "Pending",
            });
            if (leaderInviteRes) {
                inviteRecipientsSummary.push({
                    id: invitedLeaderUser.id,
                    name: invitedLeaderUser.name,
                    email: invitedLeaderUser.email,
                    role: "leader",
                    emailQueued: true,
                });
            }

            const leaderNotif = await pool.query(
                `INSERT INTO notifications (user_id, title, message, type, is_read, created_at)
                 VALUES ($1, 'Team Leader Invitation', $2, 'invitation', FALSE, NOW())
                 RETURNING id, title, message, type, is_read, created_at;`,
                [
                    invitedLeaderUser.id,
                    `Mentor ${req.user.name} invited you to lead project "${project.title}" as Team Leader. Accept or decline on Team / Projects within 48 hours.`,
                ]
            );
            if (io && leaderNotif.rows[0]) {
                io.to(`user:${invitedLeaderUser.id}`).emit("notification:new", {
                    id: leaderNotif.rows[0].id,
                    _id: leaderNotif.rows[0].id,
                    title: leaderNotif.rows[0].title,
                    message: leaderNotif.rows[0].message,
                    type: leaderNotif.rows[0].type,
                    project: project.id,
                    isRead: false,
                    createdAt: leaderNotif.rows[0].created_at,
                });
            }

            // 2. Dispatch formal CollabX invite link & notification to each invited student member (no forced addition)
            for (const m of invitedMembers) {
                const memInviteRes = await createAndSendStudentInvitation({
                    req,
                    projectId: project.id,
                    projectTitle: project.title,
                    senderId: req.user.id,
                    senderName: req.user.name,
                    senderRoleLabel: "Faculty Mentor",
                    recipientEmail: m.email,
                    recipientId: m.id,
                    recipientName: m.name,
                    inviteRole: "member",
                    initialStatus: "Pending",
                });
                if (memInviteRes) {
                    inviteRecipientsSummary.push({
                        id: m.id,
                        name: m.name,
                        email: m.email,
                        role: "member",
                        emailQueued: true,
                    });
                }

                const memNotif = await pool.query(
                    `INSERT INTO notifications (user_id, title, message, type, is_read, created_at)
                     VALUES ($1, 'Team Invitation', $2, 'invitation', FALSE, NOW())
                     RETURNING id, title, message, type, is_read, created_at;`,
                    [
                        m.id,
                        `Mentor ${req.user.name} invited you to join project "${project.title}" as a squad member. Accept or decline on Team / Projects within 48 hours.`,
                    ]
                );
                if (io && memNotif.rows[0]) {
                    io.to(`user:${m.id}`).emit("notification:new", {
                        id: memNotif.rows[0].id,
                        _id: memNotif.rows[0].id,
                        title: memNotif.rows[0].title,
                        message: memNotif.rows[0].message,
                        type: memNotif.rows[0].type,
                        project: project.id,
                        isRead: false,
                        createdAt: memNotif.rows[0].created_at,
                    });
                }
            }

            // 3. Optional extra student inviteEmails (only registered active verified students)
            if (Array.isArray(inviteEmails) && inviteEmails.length > 0) {
                const alreadyHandledEmails = new Set([
                    String(invitedLeaderUser.email || "").toLowerCase(),
                    ...invitedMembers.map((m) => String(m.email || "").toLowerCase()),
                ]);
                const cleanEmailList = [
                    ...new Set(
                        inviteEmails
                            .slice(0, 20)
                            .map((e) => (typeof e === "string" ? e.trim().toLowerCase() : ""))
                            .filter((e) => e && e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && !alreadyHandledEmails.has(e))
                    ),
                ];

                for (const invEmail of cleanEmailList) {
                    const userLookup = await pool.query(
                        "SELECT id, name, email, role, is_active, is_verified FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1;",
                        [invEmail]
                    );
                    const recUser = userLookup.rows[0] || null;
                    if (
                        !recUser ||
                        !recUser.is_active ||
                        recUser.is_verified === false ||
                        String(recUser.role || "student").toLowerCase().trim() !== "student"
                    ) {
                        continue;
                    }
                    const emailInviteRes = await createAndSendStudentInvitation({
                        req,
                        projectId: project.id,
                        projectTitle: project.title,
                        senderId: req.user.id,
                        senderName: req.user.name,
                        senderRoleLabel: "Faculty Mentor",
                        recipientEmail: invEmail,
                        recipientId: recUser ? recUser.id : null,
                        recipientName: recUser ? recUser.name : "",
                        inviteRole: "member",
                        initialStatus: "Pending",
                    });
                    if (emailInviteRes) {
                        inviteRecipientsSummary.push({
                            id: recUser ? recUser.id : null,
                            name: recUser ? recUser.name : invEmail,
                            email: invEmail,
                            role: "member",
                            emailQueued: true,
                        });
                    }
                    if (recUser) {
                        const invNotif = await pool.query(
                            `INSERT INTO notifications (user_id, title, message, type, is_read, created_at)
                             VALUES ($1, 'Team Invitation', $2, 'invitation', FALSE, NOW())
                             RETURNING id, title, message, type, is_read, created_at;`,
                            [
                                recUser.id,
                                `Mentor ${req.user.name} invited you to join project "${project.title}" (valid for 48 hours).`,
                            ]
                        );
                        if (io && invNotif.rows[0]) {
                            io.to(`user:${recUser.id}`).emit("notification:new", {
                                id: invNotif.rows[0].id,
                                _id: invNotif.rows[0].id,
                                title: invNotif.rows[0].title,
                                message: invNotif.rows[0].message,
                                type: invNotif.rows[0].type,
                                project: project.id,
                                isRead: false,
                                createdAt: invNotif.rows[0].created_at,
                            });
                        }
                    }
                }
            }

            if (io) {
                io.to(`user:${invitedLeaderUser.id}`).emit("collabx_projects_updated", { projectId: project.id });
                io.to(`user:${invitedLeaderUser.id}`).emit("collabx_team_updated", { projectId: project.id });
                for (const m of invitedMembers) {
                    io.to(`user:${m.id}`).emit("collabx_projects_updated", { projectId: project.id });
                    io.to(`user:${m.id}`).emit("collabx_team_updated", { projectId: project.id });
                }
            }
        }

        if (effectiveRole !== "mentor") {
            await logActivity({
                projectId: project.id,
                userId: req.user.id,
                action: "PROJECT_CREATED",
                description: `${req.user.name} created project "${project.title}"`,
                entityType: "Project",
                entityId: project.id,
                metadata: {
                    role: effectiveRole,
                    ownerId,
                    addedMemberCount: addedMembers.length,
                    mentorInvited: Boolean(mentorInvitation),
                },
            });

            if (addedMembers.length > 0) {
                await notifyUsers({
                    userIds: addedMembers.map((m) => m.id),
                    title: "Added to Project Team",
                    message: `${req.user.name} added you to project "${project.title}".`,
                    type: "team_added",
                    link: "/projects",
                    projectId: project.id,
                    excludeUserId: req.user.id,
                    io,
                });
            }
        }

        invalidateAllCaches();

        const createdMentors = assignedMentorId
            ? [
                  {
                      id: req.user.id,
                      _id: req.user.id,
                      name: req.user.name,
                      email: req.user.email,
                      roll_no: req.user.roll_no || "",
                      phone: req.user.phone || "",
                      isPrimary: true,
                  },
              ]
            : [];

        return res.status(201).json({
            success: true,
            message: mentorInvitation
                ? "Project created and mentor invitation sent! The mentor will be assigned once they accept."
                : effectiveRole === "mentor"
                    ? `Project "${project.title}" created! Invitations sent to ${invitedLeaderUser.name} (Team Leader)${invitedMembers.length > 0 ? ` and ${invitedMembers.length} member(s)` : ""}. Students join once they accept.`
                    : "Project created successfully",
            mentorInvitation,
            ...(effectiveRole === "mentor"
                ? {
                      inviteSummary: {
                          dispatchedCount: inviteRecipientsSummary.length,
                          recipients: inviteRecipientsSummary,
                      },
                  }
                : {}),
            project: formatProject(project, addedMembers, ownerInfo, createdMentors),
        });
    } catch (error) {
        next(error);
    }
};

// 2. GET PROJECTS (Strict Project Isolation + Bounded 3s Micro Cache)
export const getProjects = async (req, res, next) => {
    try {
        await ensureCollaborationTables();
        const userId = req.user.id;
        const role = String(req.user.role || "student").toLowerCase().trim();
        const isDirectorUser = role === "director" || isDirector(req.user);
        const isAdmin = role === "admin" || role === "coordinator";
        const hasArchivedOversight = isAdmin || isDirectorUser;
        const parsedLimit = parsePositiveInt(req.query?.limit);
        const limit = parsedLimit ? Math.min(500, parsedLimit) : 500;
        const parsedOffset = Number.parseInt(String(req.query?.offset ?? "0"), 10);
        const offset = Number.isSafeInteger(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;
        const cacheKey = `projects:u:${userId}:r:${role}:d:${isDirectorUser ? 1 : 0}:l:${limit}:o:${offset}`;

        const result = await readCache.getOrSet(cacheKey, async () => {
            const projectColumns = `
                p.id, p.title, p.description, p.status, p.priority, p.progress,
                p.deadline, p.owner_id, p.github_url, p.demo_url, p.ppt_url,
                p.is_on_leaderboard, p.leaderboard_submitted_at, p.mentor_review, p.reviewed_at,
                p.created_at, p.updated_at,
                u.name AS owner_name, u.email AS owner_email,
                COUNT(*) OVER()::int AS total_count
            `;
            let projectsQuery;
            let queryParams;

            if (hasArchivedOversight) {
                projectsQuery = `
                    SELECT ${projectColumns}
                    FROM projects p
                    LEFT JOIN users u ON p.owner_id = u.id
                    ORDER BY p.created_at DESC, p.id DESC
                    LIMIT $1 OFFSET $2;
                `;
                queryParams = [limit, offset];
            } else {
                projectsQuery = `
                    SELECT ${projectColumns}
                    FROM projects p
                    LEFT JOIN users u ON p.owner_id = u.id
                    WHERE (
                        p.owner_id = $1
                        OR EXISTS (SELECT 1 FROM project_mentors pmn WHERE pmn.project_id = p.id AND pmn.user_id = $1)
                        OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = $1)
                    )
                    AND (p.status != 'Archived' OR p.status IS NULL)
                    ORDER BY p.created_at DESC, p.id DESC
                    LIMIT $2 OFFSET $3;
                `;
                queryParams = [userId, limit, offset];
            }

            const { rows: projects } = await pool.query(projectsQuery, queryParams);
            if (projects.length === 0) {
                return { projects: [], totalCount: 0 };
            }

            const totalCount = Number(projects[0].total_count || projects.length);
            const projectIds = projects.map((p) => p.id);
            const [membersRes, taskStatsRes, mentorsMap] = await Promise.all([
                pool.query(`
                    SELECT pm.project_id, pm.role, u.id, u.name, u.email, u.roll_no
                    FROM project_members pm
                    JOIN users u ON pm.user_id = u.id
                    WHERE pm.project_id = ANY($1);
                `, [projectIds]),
                pool.query(`
                    SELECT project_id,
                           COUNT(*)::int AS total_tasks,
                           COUNT(*) FILTER (WHERE LOWER(TRIM(COALESCE(status, ''))) IN ('completed', 'done'))::int AS completed_tasks
                    FROM tasks
                    WHERE project_id = ANY($1)
                    GROUP BY project_id;
                `, [projectIds]),
                getProjectMentorsMap(projectIds),
            ]);

            const taskStatsByProject = new Map();
            for (const ts of taskStatsRes.rows) {
                taskStatsByProject.set(Number(ts.project_id), ts);
            }

            const membersByProject = new Map();
            for (const m of membersRes.rows) {
                if (!membersByProject.has(m.project_id)) {
                    membersByProject.set(m.project_id, []);
                }
                membersByProject.get(m.project_id).push({
                    id: m.id,
                    _id: m.id,
                    name: m.name,
                    email: m.email,
                    role: m.role,
                    roll_no: m.roll_no,
                });
            }

            const formattedProjects = projects.map((p) => {
                const rawMembers = membersByProject.get(p.id) || [];
                const cleanMembers = rawMembers.filter((m) => String(m.id) !== String(p.owner_id));
                const ownerObj = p.owner_id ? {
                    id: p.owner_id,
                    _id: p.owner_id,
                    name: p.owner_name || "Lead",
                    email: p.owner_email || "",
                } : null;
                const stats = taskStatsByProject.get(Number(p.id));
                const enriched = {
                    ...p,
                    total_tasks: stats ? Number(stats.total_tasks) : 0,
                    completed_tasks: stats ? Number(stats.completed_tasks) : 0,
                };

                return formatProject(enriched, cleanMembers, ownerObj, mentorsMap.get(p.id) || []);
            });
            return { projects: formattedProjects, totalCount };
        });

        return res.status(200).json({
            success: true,
            count: result.projects.length,
            totalCount: result.totalCount,
            limit,
            offset,
            hasMore: offset + result.projects.length < result.totalCount,
            projects: result.projects,
            data: result.projects,
        });
    } catch (error) {
        next(error);
    }
};

// 3. GET PROJECT BY ID
export const getProjectById = async (req, res, next) => {
    try {
        const projectId = parsePositiveInt(req.params.id);
        if (!projectId) {
            return res.status(400).json({
                success: false,
                message: "Valid project ID is required",
            });
        }

        const { rows } = await pool.query(`
            SELECT p.*, u.name as owner_name, u.email as owner_email,
                   (SELECT COUNT(*)::int FROM tasks t WHERE t.project_id = p.id) AS total_tasks,
                   (SELECT COUNT(*)::int FROM tasks t WHERE t.project_id = p.id AND t.status = 'Completed') AS completed_tasks
            FROM projects p
            LEFT JOIN users u ON p.owner_id = u.id
            WHERE p.id = $1;
        `, [projectId]);

        if (rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Project not found",
            });
        }

        const project = rows[0];
        const userId = req.user.id;
        const role = String(req.user.role || "").toLowerCase();
        const isAdmin = role === "admin" || role === "coordinator";
        const isDirectorUser = role === "director" || isDirector(req.user);

        // Check membership
        const memberCheck = await pool.query(
            "SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2",
            [projectId, userId]
        );
        const isMember = memberCheck.rows.length > 0;
        const isOwner = Number(project.owner_id) === Number(userId);
        const isMentor = await isUserProjectMentor(projectId, userId);

        if (!isAdmin && !isDirectorUser && !isOwner && !isMember && !isMentor) {
            return res.status(403).json({
                success: false,
                message: "You do not have access to this project",
            });
        }

        // Students and mentors cannot view Archived projects; Admin and Director have oversight visibility
        if (!isAdmin && !isDirectorUser && project.status === "Archived") {
            return res.status(404).json({
                success: false,
                message: "Project not found",
            });
        }

        const [membersRes, projectMentors] = await Promise.all([
            pool.query(`
                SELECT pm.role, u.id, u.name, u.email, u.roll_no
                FROM project_members pm
                JOIN users u ON pm.user_id = u.id
                WHERE pm.project_id = $1;
            `, [projectId]),
            getProjectMentors(projectId),
        ]);

        const rawMembers = membersRes.rows.map((m) => ({
            id: m.id,
            _id: m.id,
            name: m.name,
            email: m.email,
            role: m.role,
            roll_no: m.roll_no,
        }));

        const cleanMembers = rawMembers.filter((m) => String(m.id) !== String(project.owner_id));

        const ownerObj = project.owner_id ? {
            id: project.owner_id,
            _id: project.owner_id,
            name: project.owner_name || "Lead",
            email: project.owner_email || "",
        } : null;

        return res.status(200).json({
            success: true,
            project: formatProject(project, cleanMembers, ownerObj, projectMentors),
        });
    } catch (error) {
        next(error);
    }
};

// 4. UPDATE PROJECT
export const updateProject = async (req, res, next) => {
    try {
        const projectId = parsePositiveInt(req.params.id);
        if (!projectId) {
            return res.status(400).json({
                success: false,
                message: "Valid project ID is required",
            });
        }

        const { rows } = await pool.query("SELECT * FROM projects WHERE id = $1", [projectId]);
        if (rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Project not found",
            });
        }

        const existingProject = rows[0];
        const userId = req.user.id;
        const role = String(req.user.role || "").toLowerCase();

        if (role === "director" || isDirector(req.user)) {
            return res.status(403).json({
                success: false,
                message: "Director operates in read-only executive mode. Modifications are not permitted.",
            });
        }

        const isAdmin = role === "admin" || role === "coordinator";
        const isOwner = Number(existingProject.owner_id) === Number(userId);

        let isLeader = isOwner;
        if (!isLeader && !isAdmin) {
            const leaderCheck = await pool.query(
                "SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2 AND LOWER(role) = 'leader';",
                [projectId, userId]
            );
            isLeader = leaderCheck.rows.length > 0;
        }

        if (!isAdmin && !isLeader) {
            return res.status(403).json({
                success: false,
                message: "Only the project leader/owner or an administrator can update this project",
            });
        }

        if (!isAdmin && existingProject.status === "Archived") {
            return res.status(404).json({
                success: false,
                message: "Project not found",
            });
        }

        if (!isAdmin && req.body?.status === "Archived") {
            return res.status(403).json({
                success: false,
                message: "Forbidden. Only an administrator can archive a project.",
            });
        }

        // Strict field allowlist: ignores injected owner_id, mentor_id, role, created_by, id, etc.
        const {
            name,
            title,
            description,
            status,
            priority,
            deadline,
            githubUrl,
            demoUrl,
            pptUrl,
            progress,
        } = pickAllowedFields(req.body, [
            "name",
            "title",
            "description",
            "status",
            "priority",
            "deadline",
            "githubUrl",
            "demoUrl",
            "pptUrl",
            "progress",
        ]);

        let newTitle = existingProject.title;
        const rawTitle = title !== undefined ? title : name;
        if (rawTitle !== undefined) {
            if (typeof rawTitle !== "string" || !rawTitle.trim()) {
                return res.status(400).json({
                    success: false,
                    message: "Project title/name cannot be empty",
                });
            }
            if (rawTitle.trim().length > MAX_TITLE_LEN) {
                return res.status(400).json({
                    success: false,
                    message: `Project title cannot exceed ${MAX_TITLE_LEN} characters`,
                });
            }
            newTitle = rawTitle.trim();
        }

        let newDescription = existingProject.description;
        if (description !== undefined) {
            const cleanDesc = description === null ? "" : String(description).trim();
            if (cleanDesc.length > MAX_DESC_LEN) {
                return res.status(400).json({
                    success: false,
                    message: `Project description cannot exceed ${MAX_DESC_LEN} characters`,
                });
            }
            newDescription = cleanDesc;
        }

        // Query current task counts for completion validation & strict progress calculation
        const taskStatsRes = await pool.query(`
            SELECT COUNT(*)::int AS total_tasks,
                   COUNT(*) FILTER (WHERE status = 'Completed')::int AS completed_tasks
            FROM tasks
            WHERE project_id = $1
        `, [projectId]);
        const totalTasks = Number(taskStatsRes.rows[0]?.total_tasks || 0);
        const completedTasks = Number(taskStatsRes.rows[0]?.completed_tasks || 0);

        const newStatus = status !== undefined && VALID_STATUSES.includes(status) ? status : existingProject.status;

        // Strict Completion Guard: Block setting status = 'Completed' unless total_tasks >= 1 AND completed_tasks === total_tasks
        if (status !== undefined && String(status).toLowerCase() === "completed") {
            if (totalTasks === 0) {
                return res.status(400).json({
                    success: false,
                    message: "Cannot mark project as Completed: at least 1 task must exist and be completed (current: 0 tasks).",
                });
            }
            if (completedTasks !== totalTasks) {
                return res.status(400).json({
                    success: false,
                    message: `Cannot mark project as Completed: all project tasks must be completed first (${completedTasks}/${totalTasks} completed).`,
                });
            }
        }

        const newPriority = priority !== undefined && VALID_PRIORITIES.includes(priority) ? priority : existingProject.priority;
        // Strictly compute progress from actual task counts: total_tasks > 0 ? Math.round((completed_tasks / total_tasks) * 100) : 0
        const newProgress = totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;

        let newDeadline = existingProject.deadline;
        if (deadline !== undefined) {
            if (deadline === null || deadline === "") {
                newDeadline = null;
            } else {
                const parsed = new Date(deadline);
                if (Number.isNaN(parsed.getTime())) {
                    return res.status(400).json({
                        success: false,
                        message: "Invalid deadline date format",
                    });
                }
                newDeadline = parsed;
            }
        }

        const newGithub = githubUrl !== undefined ? (githubUrl === null ? "" : String(githubUrl).trim()) : existingProject.github_url;
        const newDemo = demoUrl !== undefined ? (demoUrl === null ? "" : String(demoUrl).trim()) : existingProject.demo_url;
        const newPpt = pptUrl !== undefined ? (pptUrl === null ? "" : String(pptUrl).trim()) : existingProject.ppt_url;

        if (!isSafeHttpUrl(newGithub) || !isSafeHttpUrl(newDemo) || !isSafeHttpUrl(newPpt)) {
            return res.status(400).json({
                success: false,
                message: "Deliverable URLs must be valid http:// or https:// links (max 500 chars)",
            });
        }

        // Leaderboard rule enforcement:
        // A project on the leaderboard must have status === 'Completed', all tasks completed, and valid PPT & Demo deliverables.
        // If it temporarily has incomplete tasks or non-Completed status, it is automatically hidden from public leaderboard
        // visibility while preserving its existing project_stars and is_on_leaderboard flag.
        const isCompleted = String(newStatus).toLowerCase() === "completed" && totalTasks >= 1 && completedTasks === totalTasks;
        const hasBothDeliverables = isPresentHttpUrl(newPpt) && isPresentHttpUrl(newDemo);
        const qualifiesForLeaderboard = isCompleted && hasBothDeliverables;

        // updated_at automatically updated by PostgreSQL trigger
        const updateRes = await pool.query(`
            UPDATE projects
            SET title = $1,
                description = $2,
                status = $3,
                priority = $4,
                progress = $5,
                deadline = $6,
                github_url = $7,
                demo_url = $8,
                ppt_url = $9,
                updated_at = NOW()
            WHERE id = $10
            RETURNING *;
        `, [
            newTitle,
            newDescription,
            newStatus,
            newPriority,
            newProgress,
            newDeadline,
            newGithub,
            newDemo,
            newPpt,
            projectId,
        ]);

        const updated = updateRes.rows[0];
        const io = req.app?.get("io");

        await logActivity({
            projectId,
            userId,
            action: "PROJECT_UPDATED",
            description: `${req.user.name} updated project "${updated.title}" (${newStatus})`,
            entityType: "Project",
            entityId: projectId,
            metadata: {
                previousStatus: existingProject.status,
                newStatus,
                progress: newProgress,
            },
        });

        const statusChanged = newStatus !== existingProject.status;
        const deliverablesChanged =
            newGithub !== existingProject.github_url ||
            newDemo !== existingProject.demo_url ||
            newPpt !== existingProject.ppt_url;

        const [membersRes, mentorIds] = await Promise.all([
            pool.query(`
                SELECT pm.role, u.id, u.name, u.email, u.roll_no
                FROM project_members pm
                JOIN users u ON pm.user_id = u.id
                WHERE pm.project_id = $1;
            `, [projectId]),
            getProjectMentorIds(projectId),
        ]);

        if (statusChanged || deliverablesChanged) {
            const audienceIds = [
                updated.owner_id,
                ...membersRes.rows.map((m) => m.id),
                ...mentorIds,
            ];
            await notifyUsers({
                userIds: audienceIds,
                title: statusChanged ? "Project Status Updated" : "Project Deliverables Updated",
                message: statusChanged
                    ? `${req.user.name} updated "${updated.title}" status to ${newStatus}.`
                    : `${req.user.name} updated project links/deliverables for "${updated.title}".`,
                type: "project_updated",
                link: "/projects",
                projectId,
                excludeUserId: userId,
                io,
            });
        }

        invalidateAllCaches();

        if (existingProject.is_on_leaderboard) {
            if (io) {
                if (!qualifiesForLeaderboard) {
                    // Temporarily hide from public leaderboard
                    io.emit("leaderboard:project_withdrawn", { projectId });
                } else {
                    // Re-qualify and make visible again with existing stars
                    io.emit("leaderboard:new_project", { projectId, title: updated.title });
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
        }

        const cleanMembers = membersRes.rows
            .map((m) => ({ id: m.id, _id: m.id, name: m.name, email: m.email, role: m.role, roll_no: m.roll_no }))
            .filter((m) => String(m.id) !== String(updated.owner_id));

        return res.status(200).json({
            success: true,
            message: "Project updated successfully",
            project: formatProject(updated, cleanMembers),
        });
    } catch (error) {
        next(error);
    }
};

// 5. DELETE PROJECT (Full Transactional Cleanup for Leader & Admin flows)
export const deleteProject = async (req, res, next) => {
    try {
        const role = String(req.user.role || "").toLowerCase();
        if (role === "director" || isDirector(req.user)) {
            return res.status(403).json({
                success: false,
                message: "Director operates in read-only executive mode. Deletions are not permitted.",
            });
        }

        const projectId = parsePositiveInt(req.params.id);
        if (!projectId) {
            return res.status(400).json({
                success: false,
                message: "Valid project ID is required",
            });
        }

        const io = req.app?.get("io");
        const result = await purgeProjectAndDependents({
            projectId,
            user: req.user,
            io,
        });

        if (!result.success) {
            return res.status(result.status || 400).json({
                success: false,
                message: result.message,
            });
        }

        return res.status(200).json({
            success: true,
            message: "Project and all associated tasks, squad members, and invitations deleted successfully",
            project: result.project,
        });
    } catch (error) {
        next(error);
    }
};
