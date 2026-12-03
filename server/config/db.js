import pg from "pg";
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config();
dotenv.config({ path: path.resolve(__dirname, "../.env") });

const { Pool, types } = pg;

// Return PostgreSQL TIMESTAMP WITHOUT TIME ZONE (OID 1114) as raw string
// so node-postgres never shifts naive database timestamps by forcing UTC ('Z').
types.setTypeParser(1114, (str) => str);

// Optimized PostgreSQL pool tuned for campus concurrency & Supabase connection poolers
// max: 20 pooled connections, 30s idle timeout, 10s query statement timeout to prevent hung locks
const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
    max: 20,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    statement_timeout: 10000,
    query_timeout: 10000,
    allowExitOnIdle: false,
});

pool.on("error", (err) => {
    console.error("[PostgreSQL Pool] Unexpected error on idle client:", err.message);
});

// Wrapped query helper with duration measurement and slow query warnings (> 500ms in dev or when DEBUG_DB=true)
export const query = async (text, params) => {
    const start = Date.now();
    try {
        const result = await pool.query(text, params);
        const duration = Date.now() - start;
        if (duration > 500 && (process.env.NODE_ENV !== "production" || process.env.DEBUG_DB === "true")) {
            const preview = typeof text === "string" ? text.slice(0, 140).replace(/\s+/g, " ") : "Non-string SQL";
            console.warn(`[PostgreSQL Slow Query] ${duration}ms: ${preview}`);
        }
        return result;
    } catch (err) {
        throw err;
    }
};

const SCHEMA_MIGRATION_QUERIES = [
    // Safe, non-destructive user table extensions
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS mentor_id INTEGER REFERENCES users(id) ON DELETE SET NULL;",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(30);",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS role_classified BOOLEAN DEFAULT FALSE;",
    // Safely mark existing non-student roles as classified without overwriting any role values
    `UPDATE users
     SET role_classified = TRUE
     WHERE LOWER(COALESCE(role, 'student')) != 'student'
       AND COALESCE(role_classified, FALSE) = FALSE;`,
    // Announcements table (institute-wide or project/team-scoped)
    `CREATE TABLE IF NOT EXISTS announcements (
        id SERIAL PRIMARY KEY,
        title VARCHAR(200) NOT NULL,
        content TEXT NOT NULL,
        target_role VARCHAR(30) DEFAULT 'all',
        project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT NOW()
    );`,
    // Global Leaderboard & Star Voting tables
    "ALTER TABLE projects ADD COLUMN IF NOT EXISTS is_on_leaderboard BOOLEAN DEFAULT FALSE;",
    "ALTER TABLE projects ADD COLUMN IF NOT EXISTS leaderboard_submitted_at TIMESTAMP WITHOUT TIME ZONE;",
    // Mentor Project Review columns
    "ALTER TABLE public.projects ADD COLUMN IF NOT EXISTS mentor_review TEXT;",
    "ALTER TABLE public.projects ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;",
    `CREATE TABLE IF NOT EXISTS project_stars (
        id SERIAL PRIMARY KEY,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(project_id, user_id)
    );`,
    // Calculate and synchronize projects.progress strictly from tasks
    `UPDATE projects p
     SET progress = CASE
         WHEN (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id) > 0 THEN
             ROUND(((SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.status = 'Completed')::numeric / 
                    (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id)::numeric) * 100)::int
         ELSE 0
     END;`,
    // Correct falsely marked "Completed" projects where tasks are incomplete or 0 tasks exist
    `UPDATE projects p
     SET status = 'In Progress'
     WHERE LOWER(TRIM(COALESCE(status, ''))) = 'completed'
       AND (
         (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id) = 0
         OR (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND LOWER(TRIM(COALESCE(t.status, ''))) NOT IN ('completed', 'done')) > 0
       );`,
    // Function & trigger to maintain synchronized task progress and status guards on tasks changes
    `CREATE OR REPLACE FUNCTION sync_project_progress()
     RETURNS TRIGGER AS $$
     DECLARE
         target_project_id INT;
         v_total INT;
         v_completed INT;
         v_progress INT;
     BEGIN
         target_project_id := COALESCE(NEW.project_id, OLD.project_id);
         IF target_project_id IS NOT NULL THEN
             SELECT 
                 COUNT(*)::int,
                 COUNT(*) FILTER (WHERE LOWER(TRIM(COALESCE(status, ''))) IN ('completed', 'done'))::int
             INTO v_total, v_completed
             FROM tasks
             WHERE project_id = target_project_id;

             IF v_total > 0 THEN
                 v_progress := ROUND((v_completed::numeric / v_total::numeric) * 100)::int;
             ELSE
                 v_progress := 0;
             END IF;

             IF (v_total = 0 OR v_completed < v_total) THEN
                 UPDATE projects
                 SET progress = v_progress,
                     status = CASE 
                         WHEN LOWER(TRIM(COALESCE(status, ''))) = 'completed' THEN 'In Progress'
                         ELSE status
                     END,
                     updated_at = NOW()
                 WHERE id = target_project_id;
             ELSE
                 UPDATE projects
                 SET progress = v_progress,
                     status = CASE 
                         WHEN v_total > 0 AND v_completed = v_total AND LOWER(TRIM(COALESCE(status, ''))) IN ('in progress', 'planning') THEN 'Completed'
                         ELSE status
                     END,
                     updated_at = NOW()
                 WHERE id = target_project_id;
             END IF;
         END IF;
         RETURN NULL;
     END;
     $$ LANGUAGE plpgsql;`,
    `DROP TRIGGER IF EXISTS trg_sync_project_progress ON tasks;`,
    `CREATE TRIGGER trg_sync_project_progress
     AFTER INSERT OR UPDATE OF status, project_id OR DELETE ON tasks
     FOR EACH ROW EXECUTE FUNCTION sync_project_progress();`,
    // Ensure invitations columns token and expires_at exist with 48h expiration
    "ALTER TABLE invitations ADD COLUMN IF NOT EXISTS token VARCHAR;",
    "ALTER TABLE invitations ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP;",
    `UPDATE invitations
     SET expires_at = created_at + INTERVAL '48 hours'
     WHERE expires_at IS NULL;`,
    `UPDATE invitations
     SET status = 'Expired'
     WHERE status = 'Pending' AND expires_at IS NOT NULL AND expires_at < NOW();`,
    // Multi-mentor join table + backfill from projects.mentor_id
    `CREATE TABLE IF NOT EXISTS project_mentors (
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT NOW(),
        PRIMARY KEY (project_id, user_id)
    );`,
    `INSERT INTO project_mentors (project_id, user_id, created_at)
     SELECT id, mentor_id, COALESCE(updated_at, created_at, NOW())
     FROM projects
     WHERE mentor_id IS NOT NULL
     ON CONFLICT (project_id, user_id) DO NOTHING;`,
    // Member Removal Approval Requests (Team Leader requests -> Mentor approves/rejects)
    `CREATE TABLE IF NOT EXISTS member_removal_requests (
        id SERIAL PRIMARY KEY,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        target_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        requested_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        reason TEXT,
        status VARCHAR(20) NOT NULL DEFAULT 'Pending',
        decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        decision_note TEXT,
        decided_at TIMESTAMP WITHOUT TIME ZONE,
        created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT NOW()
    );`,
    // Weekly Updates (Team Members + Mentors write access)
    `CREATE TABLE IF NOT EXISTS weekly_updates (
        id SERIAL PRIMARY KEY,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        done_this_week TEXT NOT NULL,
        planned_next_week TEXT,
        blockers TEXT,
        completion_pct INTEGER CHECK (completion_pct >= 0 AND completion_pct <= 100),
        week_start DATE,
        created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT NOW(),
        updated_at TIMESTAMP WITHOUT TIME ZONE DEFAULT NOW()
    );`,
    // Project Meetings & Calendar Events
    `CREATE TABLE IF NOT EXISTS project_meetings (
        id SERIAL PRIMARY KEY,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title VARCHAR(200) NOT NULL,
        description TEXT,
        meeting_type VARCHAR(30) DEFAULT 'meeting',
        scheduled_at TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        duration_minutes INTEGER DEFAULT 30,
        meeting_link TEXT,
        location VARCHAR(200),
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        reminder_24h_sent BOOLEAN DEFAULT FALSE,
        reminder_1h_sent BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT NOW(),
        updated_at TIMESTAMP WITHOUT TIME ZONE DEFAULT NOW()
    );`,
];

const PERFORMANCE_INDEX_QUERIES = [
    // Project indexes
    "CREATE INDEX IF NOT EXISTS idx_projects_owner_id ON projects (owner_id);",
    "CREATE INDEX IF NOT EXISTS idx_projects_mentor_id ON projects (mentor_id);",
    "CREATE INDEX IF NOT EXISTS idx_projects_leaderboard ON projects (is_on_leaderboard, status);",
    "CREATE INDEX IF NOT EXISTS idx_projects_status_created ON projects (status, created_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_projects_leaderboard_rank ON projects (is_on_leaderboard, status, progress, leaderboard_submitted_at DESC);",

    // Stars & Squad membership
    "CREATE INDEX IF NOT EXISTS idx_project_stars_project ON project_stars (project_id);",
    "CREATE INDEX IF NOT EXISTS idx_project_stars_user ON project_stars (user_id);",
    "CREATE INDEX IF NOT EXISTS idx_project_members_project_user ON project_members (project_id, user_id);",
    "CREATE INDEX IF NOT EXISTS idx_project_members_user_id ON project_members (user_id);",
    "CREATE INDEX IF NOT EXISTS idx_project_mentors_project_user ON project_mentors (project_id, user_id);",
    "CREATE INDEX IF NOT EXISTS idx_project_mentors_user_id ON project_mentors (user_id);",

    // Tasks indexes
    "CREATE INDEX IF NOT EXISTS idx_tasks_project_status_assigned ON tasks (project_id, status, assigned_to);",
    "CREATE INDEX IF NOT EXISTS idx_tasks_project_status ON tasks (project_id, status);",
    "CREATE INDEX IF NOT EXISTS idx_tasks_assigned_status ON tasks (assigned_to, status);",

    // Real-time messages & activities
    "CREATE INDEX IF NOT EXISTS idx_messages_project_channel_created ON messages (project_id, channel, created_at);",
    "CREATE INDEX IF NOT EXISTS idx_messages_project_created ON messages (project_id, created_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_activities_created_at ON activities (created_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_activities_project_created ON activities (project_id, created_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_activities_user_created ON activities (user_id, created_at DESC);",

    // Notifications & Users
    "CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications (user_id, is_read);",
    "CREATE INDEX IF NOT EXISTS idx_users_mentor_id ON users (mentor_id);",
    "CREATE INDEX IF NOT EXISTS idx_users_role_active ON users (role, is_active);",
    "CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email));",
    "CREATE INDEX IF NOT EXISTS idx_users_roll_no ON users (roll_no);",

    // Announcements
    "CREATE INDEX IF NOT EXISTS idx_announcements_target_created ON announcements (target_role, created_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_announcements_project_created ON announcements (project_id, created_at DESC);",

    // Invitations
    "CREATE INDEX IF NOT EXISTS idx_invitations_recipient_status ON invitations (recipient_id, status);",
    "CREATE INDEX IF NOT EXISTS idx_invitations_project_status ON invitations (project_id, status);",
    "CREATE INDEX IF NOT EXISTS idx_invitations_email_status ON invitations (LOWER(recipient_email), status);",
    "CREATE INDEX IF NOT EXISTS idx_invitations_token ON invitations (token);",
    "CREATE INDEX IF NOT EXISTS idx_member_removal_project_status ON member_removal_requests (project_id, status);",
    "CREATE INDEX IF NOT EXISTS idx_weekly_updates_project_created ON weekly_updates (project_id, created_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_project_meetings_project_scheduled ON project_meetings (project_id, scheduled_at ASC);",
];

let collaborationTablesPromise = null;

export const ensureCollaborationTables = async () => {
    if (collaborationTablesPromise) return collaborationTablesPromise;

    collaborationTablesPromise = (async () => {
        const queries = [
            `CREATE TABLE IF NOT EXISTS project_mentors (
                project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
                created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT NOW(),
                PRIMARY KEY (project_id, user_id)
            );`,
            `INSERT INTO project_mentors (project_id, user_id, created_at)
             SELECT id, mentor_id, COALESCE(updated_at, created_at, NOW())
             FROM projects
             WHERE mentor_id IS NOT NULL
             ON CONFLICT (project_id, user_id) DO NOTHING;`,
            "CREATE INDEX IF NOT EXISTS idx_project_mentors_project_user ON project_mentors (project_id, user_id);",
            "CREATE INDEX IF NOT EXISTS idx_project_mentors_user_id ON project_mentors (user_id);",
            `CREATE TABLE IF NOT EXISTS member_removal_requests (
                id SERIAL PRIMARY KEY,
                project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                target_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                requested_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                reason TEXT,
                status VARCHAR(20) NOT NULL DEFAULT 'Pending',
                decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
                decision_note TEXT,
                decided_at TIMESTAMP WITHOUT TIME ZONE,
                created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT NOW()
            );`,
            `CREATE TABLE IF NOT EXISTS weekly_updates (
                id SERIAL PRIMARY KEY,
                project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                done_this_week TEXT NOT NULL,
                planned_next_week TEXT,
                blockers TEXT,
                completion_pct INTEGER CHECK (completion_pct >= 0 AND completion_pct <= 100),
                week_start DATE,
                created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT NOW(),
                updated_at TIMESTAMP WITHOUT TIME ZONE DEFAULT NOW()
            );`,
            `CREATE TABLE IF NOT EXISTS project_meetings (
                id SERIAL PRIMARY KEY,
                project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                title VARCHAR(200) NOT NULL,
                description TEXT,
                meeting_type VARCHAR(30) DEFAULT 'meeting',
                scheduled_at TIMESTAMP WITHOUT TIME ZONE NOT NULL,
                duration_minutes INTEGER DEFAULT 30,
                meeting_link TEXT,
                location VARCHAR(200),
                created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
                reminder_24h_sent BOOLEAN DEFAULT FALSE,
                reminder_1h_sent BOOLEAN DEFAULT FALSE,
                created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT NOW(),
                updated_at TIMESTAMP WITHOUT TIME ZONE DEFAULT NOW()
            );`,
            `CREATE TABLE IF NOT EXISTS hardware_requests (
                id SERIAL PRIMARY KEY,
                project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
                requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                title VARCHAR(200) NOT NULL,
                category VARCHAR(60) DEFAULT 'Other',
                quantity INTEGER DEFAULT 1,
                urgency VARCHAR(20) DEFAULT 'Medium',
                needed_by DATE,
                description TEXT,
                status VARCHAR(30) NOT NULL DEFAULT 'Open',
                fulfilled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
                created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT NOW(),
                updated_at TIMESTAMP WITHOUT TIME ZONE DEFAULT NOW()
            );`,
            `CREATE TABLE IF NOT EXISTS hardware_offers (
                id SERIAL PRIMARY KEY,
                request_id INTEGER NOT NULL REFERENCES hardware_requests(id) ON DELETE CASCADE,
                helper_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                offer_type VARCHAR(40) DEFAULT 'Lend',
                message TEXT,
                contact_info VARCHAR(200),
                status VARCHAR(20) NOT NULL DEFAULT 'Pending',
                created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT NOW()
            );`,
            "ALTER TABLE hardware_requests ADD COLUMN IF NOT EXISTS requirement_type VARCHAR(30) DEFAULT 'Hardware';",
            "ALTER TABLE hardware_requests ADD COLUMN IF NOT EXISTS verification_status VARCHAR(30) DEFAULT 'Verified';",
            "ALTER TABLE hardware_requests ADD COLUMN IF NOT EXISTS verified_by INTEGER REFERENCES users(id) ON DELETE SET NULL;",
            "ALTER TABLE hardware_requests ADD COLUMN IF NOT EXISTS verified_at TIMESTAMP WITHOUT TIME ZONE;",
            "CREATE INDEX IF NOT EXISTS idx_member_removal_project_status ON member_removal_requests (project_id, status);",
            "CREATE INDEX IF NOT EXISTS idx_weekly_updates_project_created ON weekly_updates (project_id, created_at DESC);",
            "CREATE INDEX IF NOT EXISTS idx_project_meetings_project_scheduled ON project_meetings (project_id, scheduled_at ASC);",
            "CREATE INDEX IF NOT EXISTS idx_hardware_requests_status_created ON hardware_requests (status, created_at DESC);",
            "CREATE INDEX IF NOT EXISTS idx_hardware_requests_verify_status ON hardware_requests (verification_status, created_at DESC);",
            "CREATE INDEX IF NOT EXISTS idx_hardware_offers_request_id ON hardware_offers (request_id, created_at DESC);",
        ];
        for (const sql of queries) {
            await pool.query(sql);
        }
    })().catch((err) => {
        collaborationTablesPromise = null;
        throw err;
    });

    return collaborationTablesPromise;
};

export const ensureSchemaMigrations = async () => {
    for (const sql of SCHEMA_MIGRATION_QUERIES) {
        try {
            await pool.query(sql);
        } catch (err) {
            console.error("[DB Migration] Failed step:", err.message);
            throw err;
        }
    }
};

export const ensurePerformanceIndexes = async () => {
    for (const sql of PERFORMANCE_INDEX_QUERIES) {
        try {
            await pool.query(sql);
        } catch (err) {
            console.warn("[DB Index] Skipped index creation:", err.message);
        }
    }
};

export default pool;
