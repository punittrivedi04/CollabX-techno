-- ========================================================
-- CollabX PostgreSQL Database Schema (Supabase / Production)
-- Single Canonical Schema Specification Covering All 15 Tables,
-- Triggers, Stored Functions, and Performance Indexes.
-- ========================================================

-- --------------------------------------------------------
-- 1. Users Table
-- --------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    name VARCHAR(150) NOT NULL,
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role VARCHAR(50) DEFAULT 'student',
    roll_no VARCHAR(50),
    phone VARCHAR(30),
    mentor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    role_classified BOOLEAN DEFAULT FALSE,
    is_verified BOOLEAN DEFAULT FALSE,
    is_active BOOLEAN DEFAULT TRUE,
    refresh_token_hash TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- --------------------------------------------------------
-- 2. Projects Table
-- --------------------------------------------------------
CREATE TABLE IF NOT EXISTS projects (
    id SERIAL PRIMARY KEY,
    title VARCHAR(255) NOT NULL,
    description TEXT,
    status VARCHAR(50) DEFAULT 'Planning',
    priority VARCHAR DEFAULT 'Medium',
    progress INTEGER DEFAULT 0,
    deadline TIMESTAMPTZ,
    owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    github_url TEXT,
    demo_url TEXT,
    ppt_url TEXT,
    is_on_leaderboard BOOLEAN DEFAULT FALSE,
    leaderboard_submitted_at TIMESTAMPTZ,
    mentor_review TEXT,
    reviewed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- --------------------------------------------------------
-- 3. Project Members Table (Squad Membership)
-- --------------------------------------------------------
CREATE TABLE IF NOT EXISTS project_members (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role VARCHAR(50) DEFAULT 'member',
    PRIMARY KEY (project_id, user_id)
);

-- --------------------------------------------------------
-- 3b. Project Mentors Table (Multi-Mentor Support)
-- --------------------------------------------------------
CREATE TABLE IF NOT EXISTS project_mentors (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    PRIMARY KEY (project_id, user_id)
);

-- --------------------------------------------------------
-- 4. Tasks Table
-- --------------------------------------------------------
CREATE TABLE IF NOT EXISTS tasks (
    id SERIAL PRIMARY KEY,
    project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
    title VARCHAR(255) NOT NULL,
    description TEXT,
    status VARCHAR(50) DEFAULT 'Todo',
    priority VARCHAR(50) DEFAULT 'Medium',
    assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    due_date TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- --------------------------------------------------------
-- 5. Notifications Table
-- --------------------------------------------------------
CREATE TABLE IF NOT EXISTS notifications (
    id SERIAL PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    title VARCHAR(255),
    message TEXT NOT NULL,
    type VARCHAR(50) DEFAULT 'info',
    link TEXT,
    metadata JSONB DEFAULT '{}'::jsonb,
    is_read BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- --------------------------------------------------------
-- 6. Messages Table (Official & Unofficial Channels)
-- --------------------------------------------------------
CREATE TABLE IF NOT EXISTS messages (
    id SERIAL PRIMARY KEY,
    project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
    sender_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    channel VARCHAR(20) DEFAULT 'official',
    content TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- --------------------------------------------------------
-- 7. Invitations Table (Squad & Mentor Invitations)
-- --------------------------------------------------------
CREATE TABLE IF NOT EXISTS invitations (
    id SERIAL PRIMARY KEY,
    project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
    recipient_email VARCHAR NOT NULL,
    recipient_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    sender_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    role VARCHAR DEFAULT 'member',
    status VARCHAR DEFAULT 'Pending',
    token VARCHAR,
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- --------------------------------------------------------
-- 8. Activities Table (Audit Log & Feed — Protected Against Cascade Wipes)
-- --------------------------------------------------------
CREATE TABLE IF NOT EXISTS activities (
    id SERIAL PRIMARY KEY,
    project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    action VARCHAR NOT NULL,
    description TEXT NOT NULL,
    entity_type VARCHAR,
    entity_id INTEGER,
    metadata JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- --------------------------------------------------------
-- 9. Announcements Table (Institute & Project Broadcasts)
-- --------------------------------------------------------
CREATE TABLE IF NOT EXISTS announcements (
    id SERIAL PRIMARY KEY,
    title VARCHAR(200) NOT NULL,
    content TEXT NOT NULL,
    target_role VARCHAR(30) DEFAULT 'all',
    project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- --------------------------------------------------------
-- 10. Project Stars Table (Leaderboard Voting & Endorsement)
-- --------------------------------------------------------
CREATE TABLE IF NOT EXISTS project_stars (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (project_id, user_id)
);

-- --------------------------------------------------------
-- 11. Member Removal Requests (Leader Requests -> Mentor Approval)
-- --------------------------------------------------------
CREATE TABLE IF NOT EXISTS member_removal_requests (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    target_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    requested_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reason TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'Pending',
    decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    decision_note TEXT,
    decided_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- --------------------------------------------------------
-- 12. Weekly Updates (Members & Mentors Collaborative Log)
-- --------------------------------------------------------
CREATE TABLE IF NOT EXISTS weekly_updates (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    done_this_week TEXT NOT NULL,
    planned_next_week TEXT,
    blockers TEXT,
    completion_pct INTEGER CHECK (completion_pct >= 0 AND completion_pct <= 100),
    week_start DATE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- --------------------------------------------------------
-- 13. Project Meetings & Calendar Events (Mentor Organized)
-- --------------------------------------------------------
CREATE TABLE IF NOT EXISTS project_meetings (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title VARCHAR(200) NOT NULL,
    description TEXT,
    meeting_type VARCHAR(30) DEFAULT 'meeting',
    scheduled_at TIMESTAMPTZ NOT NULL,
    duration_minutes INTEGER DEFAULT 30,
    meeting_link TEXT,
    location VARCHAR(200),
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reminder_24h_sent BOOLEAN DEFAULT FALSE,
    reminder_1h_sent BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- --------------------------------------------------------
-- 14. Hardware & Software Requirements
-- --------------------------------------------------------
CREATE TABLE IF NOT EXISTS hardware_requests (
    id SERIAL PRIMARY KEY,
    project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title VARCHAR(200) NOT NULL,
    requirement_type VARCHAR(30) DEFAULT 'Hardware',
    category VARCHAR(60) DEFAULT 'Other',
    quantity INTEGER DEFAULT 1,
    urgency VARCHAR(20) DEFAULT 'Medium',
    needed_by DATE,
    description TEXT,
    status VARCHAR(30) NOT NULL DEFAULT 'Open',
    verification_status VARCHAR(30) DEFAULT 'Verified',
    verified_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    verified_at TIMESTAMPTZ,
    fulfilled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    fulfilled_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- ========================================================
-- Triggers & Stored Functions
-- ========================================================

-- Trigger 1: Automatic updated_at timestamp maintenance for projects
CREATE OR REPLACE FUNCTION update_projects_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trigger_update_projects_updated_at ON projects;
CREATE TRIGGER trigger_update_projects_updated_at
    BEFORE UPDATE ON projects
    FOR EACH ROW
    EXECUTE FUNCTION update_projects_updated_at_column();

-- Trigger 2: Automatic progress calculation & status synchronization on task changes
CREATE OR REPLACE FUNCTION sync_project_progress()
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
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sync_project_progress ON tasks;
CREATE TRIGGER trg_sync_project_progress
    AFTER INSERT OR UPDATE OF status, project_id OR DELETE ON tasks
    FOR EACH ROW
    EXECUTE FUNCTION sync_project_progress();

-- ========================================================
-- Production Performance Indexes
-- ========================================================

-- 1. Project Indexes (5)
CREATE INDEX IF NOT EXISTS idx_projects_owner_id ON projects (owner_id);
CREATE INDEX IF NOT EXISTS idx_projects_leaderboard ON projects (is_on_leaderboard, status);
CREATE INDEX IF NOT EXISTS idx_projects_status_created ON projects (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_projects_leaderboard_rank ON projects (is_on_leaderboard, status, progress, leaderboard_submitted_at DESC);

-- 2. Stars & Squad Membership Indexes (4)
CREATE INDEX IF NOT EXISTS idx_project_stars_project ON project_stars (project_id);
CREATE INDEX IF NOT EXISTS idx_project_stars_user ON project_stars (user_id);
CREATE INDEX IF NOT EXISTS idx_project_members_project_user ON project_members (project_id, user_id);
CREATE INDEX IF NOT EXISTS idx_project_members_user_id ON project_members (user_id);
CREATE INDEX IF NOT EXISTS idx_project_mentors_project_id ON project_mentors (project_id);
CREATE INDEX IF NOT EXISTS idx_project_mentors_project_user ON project_mentors (project_id, user_id);
CREATE INDEX IF NOT EXISTS idx_project_mentors_user_id ON project_mentors (user_id);
CREATE INDEX IF NOT EXISTS idx_member_removal_project_status ON member_removal_requests (project_id, status);
CREATE INDEX IF NOT EXISTS idx_weekly_updates_project_created ON weekly_updates (project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_project_meetings_project_scheduled ON project_meetings (project_id, scheduled_at ASC);
CREATE INDEX IF NOT EXISTS idx_hardware_requests_status_created ON hardware_requests (status, created_at DESC);

-- 3. Tasks Indexes (3)
CREATE INDEX IF NOT EXISTS idx_tasks_project_status_assigned ON tasks (project_id, status, assigned_to);
CREATE INDEX IF NOT EXISTS idx_tasks_project_status ON tasks (project_id, status);
CREATE INDEX IF NOT EXISTS idx_tasks_assigned_status ON tasks (assigned_to, status);

-- 4. Real-time Messages & Activities Indexes (5)
CREATE INDEX IF NOT EXISTS idx_messages_project_channel_created ON messages (project_id, channel, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_project_created ON messages (project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activities_created_at ON activities (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activities_project_created ON activities (project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activities_user_created ON activities (user_id, created_at DESC);

-- 5. Notifications & Users Indexes (5)
CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications (user_id, is_read);
CREATE INDEX IF NOT EXISTS idx_users_mentor_id ON users (mentor_id);
CREATE INDEX IF NOT EXISTS idx_users_role_active ON users (role, is_active);
CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email));
CREATE INDEX IF NOT EXISTS idx_users_roll_no ON users (roll_no);

-- 6. Announcements Indexes (2)
CREATE INDEX IF NOT EXISTS idx_announcements_target_created ON announcements (target_role, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_announcements_project_created ON announcements (project_id, created_at DESC);

-- 7. Invitations Indexes (4)
CREATE INDEX IF NOT EXISTS idx_invitations_recipient_status ON invitations (recipient_id, status);
CREATE INDEX IF NOT EXISTS idx_invitations_project_status ON invitations (project_id, status);
CREATE INDEX IF NOT EXISTS idx_invitations_email_status ON invitations (LOWER(recipient_email), status);
CREATE INDEX IF NOT EXISTS idx_invitations_token ON invitations (token);

-- 8. Requirement Hub Verification Index & Safe Dedup Indexes
CREATE INDEX IF NOT EXISTS idx_hardware_requests_verify_status ON hardware_requests (verification_status, created_at DESC);

-- ========================================================
-- Idempotent Constraint & Audit Log Protection Upgrades
-- ========================================================
ALTER TABLE users ADD COLUMN IF NOT EXISTS mentor_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(30);
ALTER TABLE users ADD COLUMN IF NOT EXISTS role_classified BOOLEAN DEFAULT FALSE;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS is_on_leaderboard BOOLEAN DEFAULT FALSE;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS leaderboard_submitted_at TIMESTAMPTZ;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS mentor_review TEXT;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;
ALTER TABLE invitations ADD COLUMN IF NOT EXISTS token VARCHAR;
ALTER TABLE invitations ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE activities ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS link TEXT;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb;
ALTER TABLE hardware_requests ADD COLUMN IF NOT EXISTS requirement_type VARCHAR(30) DEFAULT 'Hardware';
ALTER TABLE hardware_requests ADD COLUMN IF NOT EXISTS verification_status VARCHAR(30) DEFAULT 'Verified';
ALTER TABLE hardware_requests ADD COLUMN IF NOT EXISTS verified_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE hardware_requests ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;
ALTER TABLE hardware_requests ADD COLUMN IF NOT EXISTS fulfilled_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE hardware_requests ADD COLUMN IF NOT EXISTS fulfilled_at TIMESTAMPTZ;

-- Upgrade any legacy TIMESTAMP WITHOUT TIME ZONE columns to unambiguous UTC TIMESTAMPTZ
-- Preserves pre-2026-12-01 UTC-stored rows as UTC and post-2026-12-01 IST-stored rows as Asia/Kolkata.
DO $$
DECLARE
    rec RECORD;
    tz_name TEXT := COALESCE(NULLIF(current_setting('TIMEZONE', true), ''), 'UTC');
    is_ist BOOLEAN := tz_name ILIKE 'Asia/%';
BEGIN
    FOR rec IN
        SELECT table_name, column_name
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND data_type = 'timestamp without time zone'
          AND table_name IN (
              'users', 'projects', 'project_mentors', 'tasks', 'notifications',
              'messages', 'invitations', 'activities', 'announcements',
              'project_stars', 'member_removal_requests', 'weekly_updates',
              'project_meetings', 'hardware_requests'
          )
    LOOP
        IF is_ist THEN
            EXECUTE format(
                'ALTER TABLE %I ALTER COLUMN %I TYPE TIMESTAMPTZ USING CASE WHEN %I >= TIMESTAMP ''2026-12-01 00:00:00'' THEN %I AT TIME ZONE ''Asia/Kolkata'' ELSE %I AT TIME ZONE ''UTC'' END',
                rec.table_name, rec.column_name, rec.column_name, rec.column_name, rec.column_name
            );
        ELSE
            EXECUTE format(
                'ALTER TABLE %I ALTER COLUMN %I TYPE TIMESTAMPTZ USING %I AT TIME ZONE ''UTC''',
                rec.table_name, rec.column_name, rec.column_name
            );
        END IF;
    END LOOP;
END $$;

-- Ensure historical activities & weekly_updates are preserved (ON DELETE SET NULL instead of CASCADE)
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'activities_project_id_fkey' AND confdeltype != 'n'
    ) THEN
        ALTER TABLE activities DROP CONSTRAINT activities_project_id_fkey;
        ALTER TABLE activities
            ADD CONSTRAINT activities_project_id_fkey
            FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL;
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'activities_user_id_fkey' AND confdeltype != 'n'
    ) THEN
        ALTER TABLE activities DROP CONSTRAINT activities_user_id_fkey;
        ALTER TABLE activities
            ADD CONSTRAINT activities_user_id_fkey
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'weekly_updates' AND column_name = 'author_id' AND is_nullable = 'NO'
    ) THEN
        ALTER TABLE weekly_updates ALTER COLUMN author_id DROP NOT NULL;
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'weekly_updates_author_id_fkey' AND confdeltype != 'n'
    ) THEN
        ALTER TABLE weekly_updates DROP CONSTRAINT weekly_updates_author_id_fkey;
        ALTER TABLE weekly_updates
            ADD CONSTRAINT weekly_updates_author_id_fkey
            FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE SET NULL;
    END IF;
END $$;

-- Protect historical activities rows from accidental deletion / TRUNCATE unless explicitly force-purged
-- Inside an authorized Admin force-purge transaction, set: SET LOCAL collabx.allow_audit_purge = 'true';
CREATE OR REPLACE FUNCTION protect_activities_audit_log()
RETURNS TRIGGER AS $$
BEGIN
    IF current_setting('collabx.allow_audit_purge', true) = 'true' THEN
        IF TG_OP = 'DELETE' THEN
            RETURN OLD;
        END IF;
        RETURN NULL;
    END IF;
    RAISE EXCEPTION 'Audit/activity logs are protected and cannot be deleted unless explicitly force-purged.';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_protect_activities_delete ON activities;
CREATE TRIGGER trg_protect_activities_delete
    BEFORE DELETE ON activities
    FOR EACH ROW
    EXECUTE FUNCTION protect_activities_audit_log();

DROP TRIGGER IF EXISTS trg_protect_activities_truncate ON activities;
CREATE TRIGGER trg_protect_activities_truncate
    BEFORE TRUNCATE ON activities
    FOR EACH STATEMENT
    EXECUTE FUNCTION protect_activities_audit_log();

-- One-time conditional backfill + removal of legacy projects.mentor_id (project_mentors is sole source of truth)
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'projects' AND column_name = 'mentor_id'
    ) THEN
        INSERT INTO project_mentors (project_id, user_id, created_at)
        SELECT id, mentor_id, COALESCE(updated_at, created_at, NOW())
        FROM projects
        WHERE mentor_id IS NOT NULL
        ON CONFLICT (project_id, user_id) DO NOTHING;

        DROP INDEX IF EXISTS idx_projects_mentor_id;
        ALTER TABLE projects DROP COLUMN IF EXISTS mentor_id;
    END IF;
END $$;
