import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config();
dotenv.config({ path: path.resolve(__dirname, "../.env") });

import nodemailer from "nodemailer";

let cachedTransporter = null;
let lastSmtpConfig = null;

const getClientUrl = () => {
    const raw = process.env.CLIENT_URL || "http://localhost:5173";
    const first = raw.split(",")[0].trim();
    return first.replace(/\/+$/, "");
};

/**
 * Robustly parses a sender string (e.g. "CollabX <noreply@technonjr.org>" or "noreply@technonjr.org")
 * into a structured { name, email } object.
 */
export const parseSender = (rawStr, defaultName = "CollabX", defaultEmail = "noreply@technonjr.org") => {
    if (!rawStr || typeof rawStr !== "string") {
        return { name: defaultName, email: defaultEmail };
    }
    const trimmed = rawStr.trim();
    const match = trimmed.match(/^(?:["']?([^<"']+)["']?\s*)?<([^>]+)>$/);
    if (match) {
        return {
            name: (match[1] || defaultName).trim(),
            email: match[2].trim().toLowerCase(),
        };
    }
    if (trimmed.includes("@")) {
        return {
            name: defaultName,
            email: trimmed.toLowerCase(),
        };
    }
    return { name: defaultName, email: defaultEmail };
};

export const formatSenderString = ({ name, email }) => {
    return name ? `${name} <${email}>` : email;
};

/**
 * Strict timeout guard to ensure outbound email calls never hang the server.
 */
export const withTimeout = (promise, ms = 7000, errorMsg = "Email request timed out") => {
    let timeoutId;
    const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error(errorMsg)), ms);
    });
    return Promise.race([
        promise.finally(() => clearTimeout(timeoutId)),
        timeoutPromise,
    ]);
};

/**
 * Normalizes email recipients (string, comma-separated, array of strings or objects)
 * into a clean array of email strings.
 */
const normalizeRecipients = (recipients) => {
    if (!recipients) return [];
    if (Array.isArray(recipients)) {
        return recipients
            .map((r) => {
                if (typeof r === "string") return r.trim();
                if (r && typeof r === "object" && r.email) return String(r.email).trim();
                return null;
            })
            .filter(Boolean);
    }
    if (typeof recipients === "string") {
        return recipients
            .split(",")
            .map((e) => e.trim())
            .filter(Boolean);
    }
    return [];
};

/**
 * Nodemailer SMTP Driver with short timeouts for cloud host compatibility
 */
const resolveSmtpHost = (user) => {
    const explicitHost = process.env.SMTP_HOST?.trim();
    if (explicitHost) return explicitHost;
    const normalizedUser = String(user || "").trim().toLowerCase();
    if (normalizedUser.endsWith("@gmail.com") || normalizedUser.endsWith("@googlemail.com")) {
        return "smtp.gmail.com";
    }
    return "";
};

const getSmtpTransporter = () => {
    const user = process.env.SMTP_USER?.trim();
    const pass = process.env.SMTP_PASS?.trim();
    const host = resolveSmtpHost(user);
    const port = Number(process.env.SMTP_PORT) || 587;
    const secure = port === 465 ? true : port === 587 ? false : process.env.SMTP_SECURE === "true";

    const currentConfigKey = `${host}:${port}:${user}:${secure}`;
    if (cachedTransporter && lastSmtpConfig === currentConfigKey) {
        return cachedTransporter;
    }

    cachedTransporter = nodemailer.createTransport({
        host,
        port,
        secure,
        auth: {
            user,
            pass,
        },
        connectionTimeout: 5000, // 5s max connect timeout
        greetingTimeout: 5000,   // 5s max greeting timeout
        socketTimeout: 7000,     // 7s max socket inactivity timeout
    });
    lastSmtpConfig = currentConfigKey;
    return cachedTransporter;
};

const sendViaSmtp = async ({ to, subject, html, text, bcc }) => {
    const transporter = getSmtpTransporter();
    const from = (process.env.EMAIL_FROM || process.env.MAIL_FROM || "CollabX Techno NJR <noreply@technonjr.org>").trim();
    const plainText = text || (html ? html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() : "");

    const toEmails = normalizeRecipients(to);
    const bccEmails = normalizeRecipients(bcc);

    if (toEmails.length === 0 && bccEmails.length === 0) {
        return { sent: false, reason: "No recipient email addresses provided" };
    }

    const mailOptions = {
        from,
        to: toEmails.length > 0 ? toEmails.join(", ") : from,
        bcc: bccEmails.length > 0 ? bccEmails.join(", ") : undefined,
        subject,
        html,
        text: plainText,
    };

    const info = await withTimeout(
        transporter.sendMail(mailOptions),
        7000,
        "SMTP dispatch timed out after 7000ms"
    );

    return {
        sent: true,
        transport: "smtp",
        messageId: info?.messageId,
    };
};

const escapeEmailHtml = (value) =>
    String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");

const isSafeEmailHref = (value) => {
    if (!value || typeof value !== "string") return false;
    try {
        const parsed = new URL(value.trim());
        return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
        return false;
    }
};

const renderEmailShell = ({
    headline,
    subheadline = "Techno NJR Institute of Technology",
    bodyContent,
    badge = "COLLABX",
}) => {
    const safeHeadline = escapeEmailHtml(headline);
    const safeSubheadline = escapeEmailHtml(subheadline);
    const safeBadge = escapeEmailHtml(badge);
    return `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${safeHeadline}</title>
</head>
<body style="margin: 0; padding: 0; background-color: #09090b; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #f4f4f5;">
    <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #09090b; padding: 40px 10px;">
        <tr>
            <td align="center">
                <table width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 520px; background-color: #141417; border: 1px solid #27272a; border-radius: 20px; overflow: hidden; box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.7);">
                    <!-- Header -->
                    <tr>
                        <td align="center" style="padding: 35px 30px 20px; background: linear-gradient(180deg, #1c1917 0%, #141417 100%); border-bottom: 1px solid #27272a;">
                            <div style="display: inline-block; background-color: #dc2626; color: #ffffff; padding: 8px 18px; border-radius: 9999px; font-size: 11px; font-weight: 800; letter-spacing: 1.5px; text-transform: uppercase; margin-bottom: 12px;">
                                ${safeBadge}
                            </div>
                            <h1 style="margin: 0; font-size: 22px; font-weight: 700; color: #ffffff; letter-spacing: -0.5px;">${safeHeadline}</h1>
                            <p style="margin: 6px 0 0; font-size: 12px; color: #a1a1aa;">${safeSubheadline}</p>
                        </td>
                    </tr>

                    <!-- Body -->
                    <tr>
                        <td style="padding: 32px 30px;">
                            ${bodyContent}
                        </td>
                    </tr>

                    <!-- Footer -->
                    <tr>
                        <td style="padding: 20px 30px; background-color: #0c0a09; border-top: 1px solid #27272a; text-align: center;">
                            <p style="margin: 0; font-size: 11px; color: #52525b; line-height: 18px;">
                                © 2026 CollabX · Plan · Build · Achieve<br/>Techno NJR Institute of Technology
                            </p>
                        </td>
                    </tr>
                </table>
            </td>
        </tr>
    </table>
</body>
</html>
`;
};

/**
 * Universal core email sender using Nodemailer SMTP.
 * If SMTP is not configured, logs non-blocking dev notice and returns gracefully.
 */
export const sendEmail = async ({ to, subject, html, text, bcc }) => {
    try {
        const smtpUser = process.env.SMTP_USER?.trim();
        const hasSmtp = Boolean(
            resolveSmtpHost(smtpUser) &&
            smtpUser &&
            process.env.SMTP_PASS?.trim()
        );

        if (hasSmtp) {
            return await sendViaSmtp({ to, subject, html, text, bcc });
        }

        if (process.env.NODE_ENV !== "production") {
            const recipients = Array.isArray(to) ? to.join(", ") : to || (Array.isArray(bcc) ? bcc.join(", ") : bcc);
            const redactedSubject = String(subject || "").replace(/\b\d{4,8}\b/g, "******");
            console.log(`[CollabX Dev Mailer] (No SMTP configured) Recipient: ${recipients} | Subject: "${redactedSubject}"`);
        }
        return {
            sent: false,
            reason: "No SMTP transport configured in environment (set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS)",
        };
    } catch (err) {
        console.warn("[CollabX SMTP Mailer Exception]", err.message);
        return { sent: false, reason: err.message };
    }
};

/**
 * 1. OTP Verification Email (Signup, Password Reset, Email Verification)
 */
export const sendOtpEmail = async ({ to, name = "CollabX User", otp, purpose = "signup" }) => {
    try {
        if (process.env.NODE_ENV !== "production") {
            console.log(`[CollabX Dev OTP] (${purpose}) ${to} -> ****** (redacted)`);
        }

        const isReset = purpose === "reset_password";
        const subject = isReset
            ? `CollabX Password Reset Code: ${otp}`
            : `CollabX Verification Code: ${otp}`;

        const headline = isReset ? "Password Reset Request" : "Verify Your Email";
        const subheadline = isReset
            ? "Use the verification code below to securely reset your password."
            : "Welcome to CollabX! Use the verification code below to activate your account.";
        const safeName = escapeEmailHtml(name);
        const safeOtp = escapeEmailHtml(otp);

        const bodyContent = `
            <p style="margin: 0 0 16px; font-size: 14px; line-height: 22px; color: #d4d4d8;">
                Hello <strong style="color: #ffffff;">${safeName}</strong>,
            </p>
            <p style="margin: 0 0 24px; font-size: 14px; line-height: 22px; color: #a1a1aa;">
                ${subheadline}
            </p>

            <!-- OTP Display Card -->
            <div style="background-color: #1c1917; border: 1px solid #3f3f46; border-radius: 14px; padding: 22px 20px; text-align: center; margin: 25px 0;">
                <span style="display: block; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 2px; color: #f43f5e; margin-bottom: 8px;">
                    One-Time Verification Code
                </span>
                <div style="font-size: 36px; font-weight: 800; letter-spacing: 10px; color: #ffffff; font-family: monospace; padding-left: 10px;">
                    ${safeOtp}
                </div>
                <span style="display: inline-block; margin-top: 10px; font-size: 12px; color: #fb7185; background-color: rgba(225, 29, 72, 0.1); border: 1px solid rgba(225, 29, 72, 0.2); padding: 4px 12px; border-radius: 9999px;">
                    ⏱ Valid for 2 minutes only
                </span>
            </div>

            <p style="margin: 20px 0 0; font-size: 12px; line-height: 18px; color: #71717a; text-align: center;">
                If you did not request this verification code, you can safely ignore this email. Someone may have entered your email address by mistake.
            </p>
        `;

        const html = renderEmailShell({
            headline,
            subheadline: "Techno NJR Institute of Technology",
            bodyContent,
        });

        return await sendEmail({ to, subject, html });
    } catch (err) {
        console.warn("[sendOtpEmail notice]", err.message);
        return { sent: false, reason: err.message };
    }
};

/**
 * 2. Welcome Email on Account Creation
 */
export const sendWelcomeEmail = async ({ to, name = "CollabX User", role = "student" }) => {
    try {
        if (process.env.NODE_ENV !== "production") {
            console.log(`[CollabX Dev Welcome Email] to: ${to}, name: ${name}, role: ${role}`);
        }

        const clientUrl = getClientUrl();
        const roleLabel = escapeEmailHtml(role ? role.toUpperCase() : "STUDENT");
        const subject = "Welcome to CollabX!";
        const headline = `Welcome to CollabX, ${name}!`;

        const bodyContent = `
            <p style="margin: 0 0 16px; font-size: 14px; line-height: 22px; color: #d4d4d8;">
                Your account at <strong style="color: #ffffff;">Techno NJR Institute of Technology</strong> has been created with role <span style="background-color: #27272a; color: #38bdf8; padding: 2px 8px; border-radius: 4px; font-size: 12px; font-weight: 700;">${roleLabel}</span>.
            </p>
            <p style="margin: 0 0 24px; font-size: 14px; line-height: 22px; color: #a1a1aa;">
                You have access to engineering project sprints, squad collaboration, mentor guidance, and real-time team channels.
            </p>

            <div style="background-color: #1c1917; border: 1px solid #27272a; border-radius: 12px; padding: 18px 20px; margin: 20px 0;">
                <h4 style="margin: 0 0 10px; color: #ffffff; font-size: 13px; text-transform: uppercase; letter-spacing: 1px;">What you can do on CollabX:</h4>
                <ul style="margin: 0; padding-left: 20px; color: #a1a1aa; font-size: 13px; line-height: 20px;">
                    <li style="margin-bottom: 6px;">Manage project deliverables and milestone tasks</li>
                    <li style="margin-bottom: 6px;">Collaborate with squad peers and receive mentor reviews</li>
                    <li style="margin-bottom: 6px;">Participate in campus-wide engineering leaderboards</li>
                    <li>Stay updated with instant team announcements & notifications</li>
                </ul>
            </div>

            <div style="text-align: center; margin: 30px 0 10px;">
                <a href="${clientUrl}/login" style="display: inline-block; background-color: #dc2626; color: #ffffff; text-decoration: none; padding: 12px 28px; border-radius: 10px; font-size: 14px; font-weight: 700; letter-spacing: 0.5px;">
                    Open CollabX Workspace →
                </a>
            </div>
        `;

        const html = renderEmailShell({
            headline,
            subheadline: "Engineering Collaboration Platform",
            bodyContent,
        });

        return await sendEmail({ to, subject, html });
    } catch (err) {
        console.warn("[sendWelcomeEmail notice]", err.message);
        return { sent: false, reason: err.message };
    }
};

/**
 * 3. Account Approved & Activated Email (Sent after Admin reviews & classifies account)
 */
export const sendAccountApprovalEmail = async ({ to, name = "CollabX User", role = "student" }) => {
    try {
        if (process.env.NODE_ENV !== "production") {
            console.log(`[CollabX Dev Approval Email] to: ${to}, name: ${name}, role: ${role}`);
        }

        const clientUrl = getClientUrl();
        const roleLabel = escapeEmailHtml(role ? role.toUpperCase() : "STUDENT");
        const safeName = escapeEmailHtml(name);
        const subject = "Your CollabX Account Has Been Approved!";
        const headline = "Account Approved & Activated";

        const bodyContent = `
            <p style="margin: 0 0 16px; font-size: 14px; line-height: 22px; color: #d4d4d8;">
                Hello <strong style="color: #ffffff;">${safeName}</strong>,
            </p>
            <p style="margin: 0 0 20px; font-size: 14px; line-height: 22px; color: #a1a1aa;">
                Great news! Your CollabX registration has been reviewed, approved, and officially classified by an administrator.
            </p>

            <div style="background-color: #1c1917; border: 1px solid #22c55e; border-radius: 14px; padding: 20px; text-align: center; margin: 24px 0;">
                <span style="display: block; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 1.5px; color: #4ade80; margin-bottom: 6px;">
                    Assigned Portal Role
                </span>
                <div style="font-size: 24px; font-weight: 800; color: #ffffff; letter-spacing: 1px;">
                    ${roleLabel}
                </div>
                <p style="margin: 8px 0 0; font-size: 12px; color: #a1a1aa;">
                    Your account is now fully active. You can log in using your registered credentials.
                </p>
            </div>

            <div style="text-align: center; margin: 30px 0 15px;">
                <a href="${clientUrl}/login" style="display: inline-block; background-color: #dc2626; color: #ffffff; text-decoration: none; padding: 12px 28px; border-radius: 10px; font-size: 14px; font-weight: 700;">
                    Log In to CollabX →
                </a>
            </div>
        `;

        const html = renderEmailShell({
            headline,
            subheadline: "CollabX Account Notification",
            bodyContent,
        });

        return await sendEmail({ to, subject, html });
    } catch (err) {
        console.warn("[sendAccountApprovalEmail notice]", err.message);
        return { sent: false, reason: err.message };
    }
};

/**
 * 4. Announcement Email (Campus / Team Announcements)
 * Supports single email or an array of recipient emails.
 * When multiple recipients are specified, batches them safely via BCC so user emails are never disclosed.
 */
export const sendAnnouncementEmail = async ({
    to,
    title,
    content,
    authorName = "CollabX Administration",
    authorRole = "Admin",
    projectTitle = null,
}) => {
    try {
        const clientUrl = getClientUrl();
        const subject = projectTitle
            ? `[CollabX Team Announcement] ${title}`
            : `[CollabX Announcement] ${title}`;

        const headline = projectTitle
            ? `Team Announcement: ${projectTitle}`
            : "CollabX Campus Announcement";

        const subheadline = projectTitle
            ? `Posted by ${authorName} (${authorRole})`
            : `Published by ${authorName} (${authorRole})`;

        const cleanContent = escapeEmailHtml(content || "").replace(/\n/g, "<br/>");
        const safeTitle = escapeEmailHtml(title);
        const safeAuthorName = escapeEmailHtml(authorName);
        const safeAuthorRole = escapeEmailHtml(authorRole);
        const safeProjectTitle = projectTitle ? escapeEmailHtml(projectTitle) : null;

        const bodyContent = `
            <div style="margin-bottom: 20px;">
                <h2 style="margin: 0 0 12px; font-size: 18px; color: #ffffff; font-weight: 700;">
                    ${safeTitle}
                </h2>
                <div style="background-color: #1c1917; border-left: 4px solid #dc2626; border-radius: 0 10px 10px 0; padding: 16px 20px; margin: 16px 0; color: #e4e4e7; font-size: 14px; line-height: 24px;">
                    ${cleanContent}
                </div>
            </div>

            <p style="margin: 16px 0 0; font-size: 12px; color: #71717a;">
                Published by <strong style="color: #a1a1aa;">${safeAuthorName}</strong> · ${safeAuthorRole}
                ${safeProjectTitle ? ` · Project: <strong style="color: #a1a1aa;">${safeProjectTitle}</strong>` : ""}
            </p>

            <div style="text-align: center; margin: 28px 0 10px;">
                <a href="${clientUrl}/dashboard" style="display: inline-block; background-color: #27272a; border: 1px solid #3f3f46; color: #ffffff; text-decoration: none; padding: 10px 24px; border-radius: 8px; font-size: 13px; font-weight: 600;">
                    Open CollabX Dashboard →
                </a>
            </div>
        `;

        const html = renderEmailShell({
            headline,
            subheadline,
            bodyContent,
            badge: projectTitle ? "TEAM ANNOUNCEMENT" : "ANNOUNCEMENT",
        });

        if (Array.isArray(to)) {
            const rawList = to.map((e) => String(e).trim().toLowerCase()).filter(Boolean);
            const uniqueRecipients = [...new Set(rawList)];

            if (uniqueRecipients.length === 0) {
                return { sent: false, reason: "No recipient emails provided" };
            }

            if (uniqueRecipients.length === 1) {
                return await sendEmail({ to: uniqueRecipients[0], subject, html });
            }

            const BATCH_SIZE = 40;
            let successCount = 0;

            for (let i = 0; i < uniqueRecipients.length; i += BATCH_SIZE) {
                const chunk = uniqueRecipients.slice(i, i + BATCH_SIZE);
                const res = await sendEmail({ bcc: chunk, subject, html });
                if (res?.sent) successCount += chunk.length;
            }

            return { sent: true, count: successCount, total: uniqueRecipients.length };
        }

        return await sendEmail({ to, subject, html });
    } catch (err) {
        console.warn("[sendAnnouncementEmail notice]", err.message);
        return { sent: false, reason: err.message };
    }
};

/**
 * 5. General Notification Email
 */
export const sendNotificationEmail = async ({
    to,
    subject = "CollabX System Notification",
    headline = "System Notification",
    message,
    link,
    linkText = "View Details",
}) => {
    try {
        const safeMsg = escapeEmailHtml(message || "").replace(/\n/g, "<br/>");
        const safeLinkText = escapeEmailHtml(linkText);
        const validHref = isSafeEmailHref(link) ? escapeEmailHtml(link.trim()) : null;
        const bodyContent = `
            <p style="margin: 0 0 20px; font-size: 14px; line-height: 24px; color: #d4d4d8;">
                ${safeMsg}
            </p>
            ${validHref ? `
            <div style="text-align: center; margin: 25px 0 10px;">
                <a href="${validHref}" style="display: inline-block; background-color: #dc2626; color: #ffffff; text-decoration: none; padding: 10px 24px; border-radius: 8px; font-size: 13px; font-weight: 700;">
                    ${safeLinkText} →
                </a>
            </div>
            ` : ""}
        `;

        const html = renderEmailShell({
            headline,
            subheadline: "CollabX Notification",
            bodyContent,
        });

        return await sendEmail({ to, subject, html });
    } catch (err) {
        console.warn("[sendNotificationEmail notice]", err.message);
        return { sent: false, reason: err.message };
    }
};

/**
 * 6. Team & Mentor Invitation Email (Supports Student Member, Team Leader, & Faculty Mentor invites)
 */
export const sendInvitationEmail = async ({
    to,
    inviterName = "A team leader",
    inviterRole = "",
    recipientName = "",
    projectName = "Engineering Project",
    invitationUrl,
    role = "member",
}) => {
    try {
        const normalizedRole = String(role || "member").trim().toLowerCase();
        const isMentor = normalizedRole === "mentor";
        const isLeader = normalizedRole === "leader";

        const safeProjectName = escapeEmailHtml(projectName);
        const safeInviterName = escapeEmailHtml(inviterName);
        const safeInviterRole = escapeEmailHtml(inviterRole);
        const safeRecipientName = escapeEmailHtml(recipientName);
        const safeUrl = String(invitationUrl || "").trim();

        const subject = isMentor
            ? `Invitation to Mentor Project: "${projectName}" on CollabX`
            : isLeader
                ? `You're assigned as Team Leader for "${projectName}" on CollabX`
                : `You're invited to join squad "${projectName}" on CollabX`;

        const headline = isMentor
            ? "Mentor Project Invitation"
            : isLeader
                ? "Team Leader Assignment & Invite"
                : "Squad Team Invitation";
        const roleLabel = isMentor
            ? "Faculty Mentor"
            : isLeader
                ? "Team Leader"
                : "Squad Member";
        const badge = isLeader ? "TEAM LEADER" : "INVITATION";

        const inviterPrefix = safeInviterRole ? `${safeInviterRole} ` : "";
        const actionPhrase = isLeader
            ? "has assigned you as Team Leader for the project"
            : "has invited you to join the project";

        const bodyContent = `
            <p style="margin: 0 0 16px; font-size: 14px; line-height: 22px; color: #d4d4d8;">
                Hello${safeRecipientName ? ` <strong style="color: #ffffff;">${safeRecipientName}</strong>` : ""},
            </p>
            <p style="margin: 0 0 20px; font-size: 14px; line-height: 22px; color: #a1a1aa;">
                ${inviterPrefix}<strong style="color: #ffffff;">${safeInviterName}</strong> ${actionPhrase} <strong style="color: #ffffff;">"${safeProjectName}"</strong> as a <span style="background-color: #27272a; color: #38bdf8; padding: 2px 8px; border-radius: 4px; font-size: 12px; font-weight: 700;">${roleLabel}</span> on CollabX.
            </p>

            <div style="background-color: #1c1917; border: 1px solid #3f3f46; border-radius: 12px; padding: 18px 20px; margin: 24px 0; text-align: center;">
                <span style="display: inline-block; font-size: 12px; color: #fbbf24; background-color: rgba(245, 158, 11, 0.1); border: 1px solid rgba(245, 158, 11, 0.2); padding: 4px 12px; border-radius: 9999px; margin-bottom: 12px;">
                    ⏳ Invitation link valid for 48 hours only
                </span>
                <p style="margin: 0; font-size: 13px; color: #a1a1aa;">
                    ${isLeader
                        ? "Click the button below to confirm your Team Leader workspace and open the project:"
                        : "Click the button below to review and accept the team invitation:"}
                </p>
            </div>

            <div style="text-align: center; margin: 28px 0 15px;">
                <a href="${safeUrl}" style="display: inline-block; background-color: #dc2626; color: #ffffff; text-decoration: none; padding: 12px 28px; border-radius: 10px; font-size: 14px; font-weight: 700;">
                    ${isLeader ? "Open Project Workspace →" : "Accept Invitation & Join →"}
                </a>
            </div>

            <p style="margin: 20px 0 0; font-size: 11px; color: #71717a; text-align: center; word-break: break-all;">
                Or copy and paste this link in your browser:<br/>
                <a href="${safeUrl}" style="color: #94a3b8; text-decoration: underline;">${safeUrl}</a>
            </p>
        `;

        const html = renderEmailShell({
            headline,
            subheadline: "Project Squad Collaboration",
            bodyContent,
            badge,
        });

        return await sendEmail({ to, subject, html });
    } catch (err) {
        console.warn("[sendInvitationEmail notice]", err.message);
        return { sent: false, reason: err.message };
    }
};

export default sendOtpEmail;