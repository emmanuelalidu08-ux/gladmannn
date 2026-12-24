import crypto from 'node:crypto';
import type { EmailOutboxJob, PasswordResetTokenRecord } from '../src/types/hotel.ts';
import { decryptSensitive, encryptSensitive } from './auth.ts';
import { getDbSnapshot, recordSecurityAudit, withTransaction } from './db.ts';
import { getRuntimeEnv } from './runtimeConfig.ts';
import type { HotelDatabase } from './seed.ts';

const RESET_TOKEN_TTL_HOURS = 24;
const MAX_OUTBOX_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 15_000;

let workerTimer: ReturnType<typeof setInterval> | null = null;
let workerRunning = false;

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function hashPasswordResetToken(rawToken: string): string {
  return crypto.createHash('sha256').update(String(rawToken || '')).digest('hex');
}

export function timingSafeTokenHashEqual(providedRawToken: string, storedHashHex: string): boolean {
  const providedHex = hashPasswordResetToken(providedRawToken);
  const a = Buffer.from(providedHex, 'hex');
  const b = Buffer.from(storedHashHex || '', 'hex');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

export function resolveSafeAppOrigin(requestOrigin?: string): string {
  const candidates = [getRuntimeEnv('APP_URL'), requestOrigin, `http://127.0.0.1:${process.env.PORT || 3000}`];
  for (const raw of candidates) {
    if (!raw || raw === 'MY_APP_URL') continue;
    try {
      const parsed = new URL(raw.trim());
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      // try next candidate
    }
  }
  return `http://127.0.0.1:${process.env.PORT || 3000}`;
}

export function createPasswordResetToken(
  staffId: string,
  email: string
): { record: PasswordResetTokenRecord; rawToken: string } {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + RESET_TOKEN_TTL_HOURS * 3_600_000).toISOString();
  const record: PasswordResetTokenRecord = {
    id: `prt_${now.getTime()}_${crypto.randomBytes(4).toString('hex')}`,
    staffId,
    email: email.trim().toLowerCase(),
    tokenHash: hashPasswordResetToken(rawToken),
    expiresAt,
    usedAt: null,
    createdAt: now.toISOString(),
  };
  return { record, rawToken };
}

/**
 * Atomically invalidates any prior unused reset tokens for the staff member,
 * stores a new SHA-256 hashed single-use token, and enqueues an outbox email job.
 * Call INSIDE withTransaction(db) so user creation and email queuing succeed or roll back together.
 */
export function enqueueStaffWelcomeEmail(
  db: HotelDatabase,
  params: {
    staffId: string;
    staffCode: string;
    username?: string;
    name: string;
    email: string;
    role: EmailOutboxJob['role'];
    branchId: string;
    appOrigin: string;
  }
): EmailOutboxJob {
  if (!Array.isArray(db.passwordResetTokens)) db.passwordResetTokens = [];
  if (!Array.isArray(db.emailOutbox)) db.emailOutbox = [];

  const nowIso = new Date().toISOString();

  // Invalidate any prior unused reset tokens for this account
  for (const t of db.passwordResetTokens) {
    if (t.staffId === params.staffId && !t.usedAt) {
      t.usedAt = nowIso;
    }
  }

  const { record: tokenRecord, rawToken } = createPasswordResetToken(params.staffId, params.email);
  db.passwordResetTokens.unshift(tokenRecord);

  const branch = db.branches.find((b) => b.id === params.branchId);
  const branchName = branch ? `${branch.name} (${branch.code})` : params.branchId;
  const safeOrigin = resolveSafeAppOrigin(params.appOrigin);

  const job: EmailOutboxJob = {
    id: `emj_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
    jobType: 'staff_welcome_reset',
    recipientEmail: params.email.trim().toLowerCase(),
    recipientName: params.name,
    username: params.username,
    staffId: params.staffId,
    staffCode: params.staffCode,
    role: params.role,
    branchName,
    loginUrl: `${safeOrigin}/`,
    resetUrlBase: `${safeOrigin}/reset-password`,
    resetTokenId: tokenRecord.id,
    // Encrypted at rest strictly until delivery completes, then deleted immediately.
    encryptedResetToken: encryptSensitive(rawToken),
    status: 'Pending',
    attempts: 0,
    maxAttempts: MAX_OUTBOX_ATTEMPTS,
    nextAttemptAt: nowIso,
    lastError: null,
    providerMessageId: null,
    createdAt: nowIso,
    sentAt: null,
  };

  db.emailOutbox.unshift(job);
  return job;
}

export interface RenderedEmailTemplate {
  subject: string;
  html: string;
  text: string;
}

/**
 * Generates the branded HTML and plain-text onboarding email.
 * Never embeds any initial/temporary password in plaintext — only a single-use
 * time-limited password reset link plus the login page URL.
 */
export function buildStaffWelcomeEmail(params: {
  recipientName: string;
  username?: string;
  staffCode: string;
  role: string;
  branchName: string;
  loginUrl: string;
  resetUrl: string;
  expiresInHours?: number;
}): RenderedEmailTemplate {
  const ttl = params.expiresInHours ?? RESET_TOKEN_TTL_HOURS;
  const safeName = escapeHtml(params.recipientName);
  const safeUsername = params.username ? escapeHtml(params.username) : '';
  const safeCode = escapeHtml(params.staffCode);
  const safeRole = escapeHtml(params.role);
  const safeBranch = escapeHtml(params.branchName);
  const safeLoginUrl = escapeHtml(params.loginUrl);
  const safeResetUrl = escapeHtml(params.resetUrl);

  const subject = `Welcome to Gladmann Hotel HMS — Set Your Password (${params.staffCode})`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F6F8;font-family:Arial,Helvetica,sans-serif;color:#1E293B;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;width:100%;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:8px;overflow:hidden;">
          <tr>
            <td style="background:#0B192C;padding:24px 32px;border-bottom:3px solid #C59B43;">
              <p style="margin:0;font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#D6B265;font-weight:bold;">
                Gladmann Hotel Group
              </p>
              <h1 style="margin:6px 0 0;font-size:20px;color:#FFFFFF;font-weight:700;">
                Your Staff Account Is Ready
              </h1>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 32px;font-size:14px;line-height:1.6;">
              <p style="margin:0 0 16px;">Hello <strong>${safeName}</strong>,</p>
              <p style="margin:0 0 16px;">
                An administrator has provisioned your staff account on the <strong>Gladmann Hotel Management System (HMS)</strong>.
                For your security, please reset your initial password before signing in for the first time.
              </p>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#F8F9FA;border:1px solid #E2E8F0;border-radius:6px;margin:16px 0 24px;">
                <tr>
                  <td style="padding:14px 18px;font-size:13px;">
                    ${safeUsername ? `<p style="margin:0 0 6px;"><strong>Sign-In Username:</strong> <span style="font-family:monospace;">${safeUsername}</span></p>` : ''}
                    <p style="margin:0 0 6px;"><strong>Staff Code:</strong> <span style="font-family:monospace;">${safeCode}</span></p>
                    <p style="margin:0 0 6px;"><strong>Role / User Group:</strong> ${safeRole}</p>
                    <p style="margin:0;"><strong>Branch:</strong> ${safeBranch}</p>
                  </td>
                </tr>
              </table>
              <table role="presentation" cellspacing="0" cellpadding="0" style="margin:0 0 20px;">
                <tr>
                  <td style="background:#0B192C;border-radius:6px;">
                    <a href="${safeResetUrl}" style="display:inline-block;padding:12px 24px;color:#FFFFFF;text-decoration:none;font-weight:bold;font-size:14px;">
                      Reset Your Password
                    </a>
                  </td>
                </tr>
              </table>
              <p style="margin:0 0 12px;font-size:13px;color:#475569;">
                After setting your new password, sign in here:<br />
                <a href="${safeLoginUrl}" style="color:#A8802B;font-weight:bold;text-decoration:underline;">${safeLoginUrl}</a>
              </p>
              <p style="margin:16px 0 0;font-size:12px;color:#64748B;border-top:1px solid #E2E8F0;padding-top:16px;">
                <strong>Security Notice:</strong> This password reset link is single-use and expires in <strong>${ttl} hours</strong>.
                Never share your password or verification link with anyone. If you did not expect this email, contact IT / Super Administration immediately.
              </p>
            </td>
          </tr>
          <tr>
            <td style="background:#F8F9FA;padding:14px 32px;font-size:11px;color:#64748B;text-align:center;border-top:1px solid #E2E8F0;">
              Gladmann Hotel Management System &bull; Automated Security Notification
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    `Hello ${params.recipientName},`,
    '',
    'An administrator has created your account on the Gladmann Hotel Management System (HMS).',
    'For your security, please reset your initial password before signing in.',
    '',
    ...(params.username ? [`Sign-In Username: ${params.username}`] : []),
    `Staff Code: ${params.staffCode}`,
    `Role: ${params.role}`,
    `Branch: ${params.branchName}`,
    '',
    `1. Reset your password (single-use link, expires in ${ttl} hours):`,
    params.resetUrl,
    '',
    '2. Sign in at the HMS login page:',
    params.loginUrl,
    '',
    'Security Notice: Never share your password or this link. If you were not expecting this account, contact your Super Administrator immediately.',
  ].join('\n');

  return { subject, html, text };
}

interface ProviderSendResult {
  delivered: boolean;
  skipped?: boolean;
  messageId?: string;
  error?: string;
}

async function sendEmailViaProvider(params: {
  to: string;
  subject: string;
  html: string;
  text: string;
}): Promise<ProviderSendResult> {
  const apiKey = getRuntimeEnv('RESEND_API_KEY').trim();
  const from = (getRuntimeEnv('EMAIL_FROM') || 'Gladmann Hotel HMS <noreply@gladmannhotel.ng>').trim();
  const replyTo = getRuntimeEnv('EMAIL_REPLY_TO').trim();

  if (!apiKey || apiKey === 'REPLACE_WITH_RESEND_API_KEY') {
    // Graceful dev fallback: do not loop retries when no provider key is configured
    return {
      delivered: false,
      skipped: true,
      messageId: 'dev-email-skipped',
      error: 'RESEND_API_KEY is not configured; email delivery skipped in this environment.',
    };
  }

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [params.to],
        ...(replyTo ? { reply_to: replyTo } : {}),
        subject: params.subject,
        html: params.html,
        text: params.text,
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return {
        delivered: false,
        error: `Email provider returned HTTP ${res.status}${errText ? `: ${errText.slice(0, 140)}` : ''}`,
      };
    }

    const body = (await res.json().catch(() => ({}))) as { id?: string };
    return { delivered: true, messageId: body.id || 'resend-ok' };
  } catch (err) {
    return {
      delivered: false,
      error: err instanceof Error ? err.message.slice(0, 180) : 'Network error calling email provider.',
    };
  }
}

export async function processEmailOutboxJob(jobId: string): Promise<void> {
  // 1. Read job snapshot without holding the DB write lock during network I/O
  const snapshot = getDbSnapshot();
  const job = (snapshot.emailOutbox || []).find((j) => j.id === jobId);
  if (!job || job.status !== 'Pending') return;

  const rawToken = job.encryptedResetToken ? decryptSensitive(job.encryptedResetToken) : '';
  if (!rawToken) {
    await withTransaction((db) => {
      const target = (db.emailOutbox || []).find((j) => j.id === jobId);
      if (!target) return;
      target.status = 'Failed';
      target.lastError = 'Missing reset token payload.';
      delete target.encryptedResetToken;
      const staff = db.staff.find((s) => s.id === target.staffId);
      if (staff) staff.onboardingEmailStatus = 'Failed';
    });
    return;
  }

  const resetUrl = `${job.resetUrlBase}?token=${encodeURIComponent(rawToken)}`;
  const email = buildStaffWelcomeEmail({
    recipientName: job.recipientName,
    username: job.username,
    staffCode: job.staffCode,
    role: job.role,
    branchName: job.branchName,
    loginUrl: job.loginUrl,
    resetUrl,
  });

  const outcome = await sendEmailViaProvider({
    to: job.recipientEmail,
    subject: email.subject,
    html: email.html,
    text: email.text,
  });

  const now = Date.now();
  const nowIso = new Date(now).toISOString();

  await withTransaction((db) => {
    const target = (db.emailOutbox || []).find((j) => j.id === jobId);
    if (!target) return;

    target.attempts += 1;
    const staff = db.staff.find((s) => s.id === target.staffId);

    if (outcome.delivered) {
      target.status = 'Sent';
      target.sentAt = nowIso;
      target.lastError = null;
      target.providerMessageId = outcome.messageId || null;
      // Scrub encrypted token immediately after delivery
      delete target.encryptedResetToken;
      if (staff) staff.onboardingEmailStatus = 'Sent';

      recordSecurityAudit(db, {
        actorStaffId: 'system_email_worker',
        actorName: 'HMS Email Worker',
        actorRole: 'System',
        branchId: staff?.branchId || 'br_vi',
        action: 'Onboarding Email Sent',
        resourceType: 'StaffUser',
        resourceId: target.staffCode,
        summary: `Sent welcome & password-reset link email to ${target.recipientEmail} (msgId=${target.providerMessageId}).`,
      });
      return;
    }

    if (outcome.skipped) {
      target.status = 'Failed';
      target.lastError = outcome.error || 'Email provider not configured.';
      delete target.encryptedResetToken;
      if (staff) staff.onboardingEmailStatus = 'Skipped';
      return;
    }

    // Transient provider error -> bounded exponential backoff + jitter
    if (target.attempts >= target.maxAttempts) {
      target.status = 'Failed';
      target.lastError = outcome.error || 'Max retry attempts reached.';
      delete target.encryptedResetToken;
      if (staff) staff.onboardingEmailStatus = 'Failed';

      recordSecurityAudit(db, {
        actorStaffId: 'system_email_worker',
        actorName: 'HMS Email Worker',
        actorRole: 'System',
        branchId: staff?.branchId || 'br_vi',
        action: 'Onboarding Email Failed',
        resourceType: 'StaffUser',
        resourceId: target.staffCode,
        summary: `Failed to deliver welcome email to ${target.recipientEmail} after ${target.attempts} attempts.`,
      });
    } else {
      const backoffMs = RETRY_BASE_DELAY_MS * Math.pow(3, target.attempts - 1);
      const jitterMs = Math.floor(Math.random() * 2_000);
      target.nextAttemptAt = new Date(now + backoffMs + jitterMs).toISOString();
      target.lastError = outcome.error || 'Transient email delivery failure.';
    }
  });
}

export async function processDueEmailOutboxJobs(): Promise<void> {
  if (workerRunning) return;
  workerRunning = true;
  try {
    const nowMs = Date.now();
    const snapshot = getDbSnapshot();
    const dueIds = (snapshot.emailOutbox || [])
      .filter((j) => j.status === 'Pending' && new Date(j.nextAttemptAt).getTime() <= nowMs)
      .slice(0, 10)
      .map((j) => j.id);

    for (const id of dueIds) {
      await processEmailOutboxJob(id);
    }
  } catch (err) {
    console.error('Email outbox worker error:', err);
  } finally {
    workerRunning = false;
  }
}

/**
 * Triggers immediate non-blocking background delivery right after a transaction commits.
 */
export function scheduleOutboxDispatch(jobId: string): void {
  setImmediate(() => {
    processEmailOutboxJob(jobId).catch((err) => {
      console.error('Async welcome email dispatch error:', err);
    });
  });
}

export function startEmailOutboxWorker(): void {
  if (workerTimer) return;
  workerTimer = setInterval(() => {
    processDueEmailOutboxJobs().catch((err) => {
      console.error('Scheduled email outbox sweep error:', err);
    });
  }, 30_000);
  workerTimer.unref?.();
}
