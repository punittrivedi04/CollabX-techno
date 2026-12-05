import pg from "pg";
import dotenv from "dotenv";
import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { toUtcIsoTimestamp } from "../utils/formatTime.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config();
dotenv.config({ path: path.resolve(__dirname, "../.env") });

const { Pool, types } = pg;

// Track active PostgreSQL session timezone for any legacy TIMESTAMP WITHOUT TIME ZONE (OID 1114) columns.
// Once columns are migrated to TIMESTAMPTZ (OID 1184), PostgreSQL returns explicit timezone offsets natively.
let activeDbSessionTimeZone = "UTC";
const IST_ROLE_SWITCH_CUTOFF = "2026-12-01";

types.setTypeParser(1184, (str) => toUtcIsoTimestamp(str) || str);
types.setTypeParser(1114, (str) => {
    if (!str) return str;
    const raw = String(str).trim();
    const isIstSession = /kolkata|calcutta|ist/i.test(activeDbSessionTimeZone);
    const useIstForNaive = isIstSession && raw >= IST_ROLE_SWITCH_CUTOFF;
    return toUtcIsoTimestamp(raw, useIstForNaive ? "Asia/Kolkata" : "UTC") || str;
});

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

let tzDetectPromise = null;
const detectDbSessionTimeZone = () => {
    if (tzDetectPromise) return tzDetectPromise;
    tzDetectPromise = pool
        .query("SHOW TIMEZONE;")
        .then(({ rows }) => {
            if (rows[0]?.TimeZone) {
                activeDbSessionTimeZone = String(rows[0].TimeZone);
            }
        })
        .catch(() => {
            // keep safe UTC fallback if detection fails
        });
    return tzDetectPromise;
};
detectDbSessionTimeZone();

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

const SCHEMA_FILE_PATH = path.resolve(__dirname, "../schema.sql");
const CORE_COLLAB_TABLES = [
    "users",
    "projects",
    "project_members",
    "project_mentors",
    "tasks",
    "notifications",
    "messages",
    "invitations",
    "activities",
    "announcements",
    "project_stars",
    "member_removal_requests",
    "weekly_updates",
    "project_meetings",
    "hardware_requests",
];

let canonicalSchemaPromise = null;
let collaborationTablesPromise = null;

/**
 * Single source of truth: executes server/schema.sql idempotently for bootstrapping/migrations.
 */
const applyCanonicalSchema = async () => {
    if (canonicalSchemaPromise) return canonicalSchemaPromise;

    canonicalSchemaPromise = (async () => {
        const schemaSql = await fs.readFile(SCHEMA_FILE_PATH, "utf8");
        await pool.query(schemaSql);
    })().catch((err) => {
        canonicalSchemaPromise = null;
        console.error("[DB Schema] Failed applying server/schema.sql:", err.message);
        throw err;
    });

    return canonicalSchemaPromise;
};

export const ensureCollaborationTables = async () => {
    if (collaborationTablesPromise) return collaborationTablesPromise;

    collaborationTablesPromise = (async () => {
        const { rows } = await pool.query(
            `SELECT COUNT(*)::int AS table_count
             FROM pg_tables
             WHERE schemaname = 'public'
               AND tablename = ANY($1);`,
            [CORE_COLLAB_TABLES]
        );
        if (Number(rows[0]?.table_count || 0) < CORE_COLLAB_TABLES.length) {
            await applyCanonicalSchema();
        }
    })().catch((err) => {
        collaborationTablesPromise = null;
        throw err;
    });

    return collaborationTablesPromise;
};

export const ensureSchemaMigrations = async () => {
    await applyCanonicalSchema();
};

export const ensurePerformanceIndexes = async () => {
    await applyCanonicalSchema();
};

export default pool;
