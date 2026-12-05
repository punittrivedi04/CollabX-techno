import cron from "node-cron";
import pool, { ensureCollaborationTables } from "../config/db.js";
import { getProjectMentorIds } from "../utils/projectMentors.js";
import { parseTimestamp, formatIST } from "../utils/formatTime.js";
import { createNotification } from "../utils/notifications.js";

let isRunning = false;
let scheduledTask = null;

const sendNotificationSafe = async (io, recipientId, title, message, type = "reminder", link = "/calendar", projectId = null) =>
    createNotification({
        userId: recipientId,
        title,
        message,
        type,
        link,
        projectId,
        io,
    });

export const checkMeetingReminders = async (io) => {
    try {
        await ensureCollaborationTables();

        const { rows: upcomingMeetings } = await pool.query(`
            SELECT pm.id, pm.project_id, pm.title, pm.scheduled_at, pm.meeting_type,
                   pm.reminder_24h_sent, pm.reminder_1h_sent,
                   p.title AS project_title, p.owner_id
            FROM project_meetings pm
            JOIN projects p ON pm.project_id = p.id
            WHERE pm.scheduled_at > NOW()
              AND pm.scheduled_at <= NOW() + INTERVAL '24 hours'
              AND (pm.reminder_24h_sent = FALSE OR pm.reminder_1h_sent = FALSE)
            LIMIT 50;
        `);

        if (upcomingMeetings.length === 0) return;

        const adminRes = await pool.query(
            `SELECT id FROM users WHERE LOWER(COALESCE(role, '')) IN ('admin', 'coordinator') AND is_active = TRUE;`
        );
        const adminIds = adminRes.rows.map((r) => Number(r.id)).filter(Boolean);

        const nowMs = Date.now();
        for (const mtg of upcomingMeetings) {
            const parsedSched = parseTimestamp(mtg.scheduled_at);
            if (!parsedSched) continue;
            const schedMs = parsedSched.getTime();
            const diffHours = (schedMs - nowMs) / (1000 * 60 * 60);
            const send1h = diffHours > 0 && diffHours <= 1.25 && !mtg.reminder_1h_sent;
            const send24h = diffHours > 1.25 && diffHours <= 24.5 && !mtg.reminder_24h_sent;
            if (!send1h && !send24h) continue;

            const [memberRes, mentorIds] = await Promise.all([
                pool.query("SELECT user_id FROM project_members WHERE project_id = $1;", [mtg.project_id]),
                getProjectMentorIds(mtg.project_id),
            ]);

            const recipients = new Set(adminIds);
            if (mtg.owner_id) recipients.add(Number(mtg.owner_id));
            for (const row of memberRes.rows) recipients.add(Number(row.user_id));
            for (const mid of mentorIds) recipients.add(Number(mid));

            const windowLabel = send1h ? "in 1 hour" : "within 24 hours";
            const whenText = formatIST(parsedSched) || parsedSched.toISOString();
            const notifTitle = send1h ? "Meeting Starting Soon (1h)" : "Upcoming Meeting Reminder (24h)";
            const notifMsg = `"${mtg.title}" for "${mtg.project_title}" starts ${windowLabel} (${whenText}).`;

            for (const uid of recipients) {
                if (!uid) continue;
                await sendNotificationSafe(io, uid, notifTitle, notifMsg, "meeting_reminder", "/calendar", mtg.project_id);
            }

            if (send1h) {
                await pool.query(
                    "UPDATE project_meetings SET reminder_1h_sent = TRUE WHERE id = $1;",
                    [mtg.id]
                );
            } else if (send24h) {
                await pool.query(
                    "UPDATE project_meetings SET reminder_24h_sent = TRUE WHERE id = $1;",
                    [mtg.id]
                );
            }
        }
    } catch (error) {
        console.error("Meeting Reminder Job Error:", error.message);
    }
};

export const checkTaskReminders = async (io) => {
    if (isRunning) return;
    isRunning = true;

    try {
        await checkMeetingReminders(io);

        // Find tasks due within 24 hours that are not completed
        const { rows: dueTasks } = await pool.query(`
            SELECT t.id, t.title, t.due_date, t.assigned_to, t.created_by, t.project_id,
                   p.title as project_title
            FROM tasks t
            JOIN projects p ON t.project_id = p.id
            WHERE t.status != 'Completed'
              AND t.due_date IS NOT NULL
              AND t.due_date <= NOW() + INTERVAL '24 hours'
              AND t.due_date >= NOW()
            LIMIT 50;
        `);

        for (const task of dueTasks) {
            const recipientId = task.assigned_to || task.created_by;
            if (!recipientId) continue;

            const dueText = formatIST(task.due_date, {
                hour: undefined,
                minute: undefined,
                second: undefined,
                hour12: undefined,
            }) || String(task.due_date);
            const message = `Task "${task.title}" is due soon (${dueText}).`;

            // Check if reminder was already sent today
            const existingNotif = await pool.query(`
                SELECT 1 FROM notifications
                WHERE user_id = $1 AND message = $2 AND created_at >= NOW() - INTERVAL '24 hours'
            `, [recipientId, message]);

            if (existingNotif.rows.length === 0) {
                await sendNotificationSafe(io, recipientId, "Task Reminder", message, "reminder", "/tasks", task.project_id);
            }
        }
    } catch (error) {
        console.error("Task Reminder Job Error:", error.message);
    } finally {
        isRunning = false;
    }
};

export const startTaskReminderJob = (io) => {
    if (scheduledTask) return scheduledTask;

    // Run every 15 minutes so 24h and 1h meeting/task reminders fire reliably
    scheduledTask = cron.schedule("*/15 * * * *", () => {
        checkTaskReminders(io);
    });
    return scheduledTask;
};
