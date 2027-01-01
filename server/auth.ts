import crypto from 'node:crypto';
import net from 'node:net';
import type { Request, Response, NextFunction } from 'express';
import type { NetworkRestrictionMode, StaffRole, StaffSession, StaffUser } from '../src/types/hotel.ts';

export interface StoredStaffRecord extends StaffUser {
  passwordHash: string;
  mfaSecretEncrypted?: string;
}

const SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET !== 'REPLACE_WITH_SECURE_RANDOM_SECRET'
    ? process.env.SESSION_SECRET
    : crypto.createHash('sha256').update(`gladmann-hotel-${process.cwd()}`).digest('hex');

const DATA_ENCRYPTION_KEY = crypto
  .createHash('sha256')
  .update(`gladmann-aes256-${process.env.ENCRYPTION_KEY || SESSION_SECRET}`)
  .digest();

export const SESSION_COOKIE_NAME = 'gladmann_session';
export const CSRF_COOKIE_NAME = 'gladmann_csrf';

export const PRIVILEGED_ROLES: StaffRole[] = [
  'Super Administrator',
  'Administrator',
  'Managing Director',
  'General Manager',
  'Operations Manager',
  'ICT',
  'Auditor',
  'Supervisor',
  'Cost Control',
];

export function isPrivilegedRole(role: StaffRole): boolean {
  return PRIVILEGED_ROLES.includes(role);
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

export function validatePasswordPolicy(password: string): string | null {
  if (typeof password !== 'string' || password.length < 10) {
    return 'Password must be at least 10 characters long.';
  }
  if (!/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password)) {
    return 'Password must include uppercase, lowercase, and numeric characters.';
  }
  if (!/[^A-Za-z0-9]/.test(password)) {
    return 'Password must include at least one special character (e.g. !@#$%).';
  }
  return null;
}

export function normalizeUsername(raw: unknown): string {
  return String(raw ?? '').trim().toLowerCase();
}

export function validateUsername(raw: unknown): string | null {
  const username = normalizeUsername(raw);
  if (!username) {
    return 'Username is required.';
  }
  if (username.includes('@')) {
    return 'Email addresses cannot be used as usernames. Choose a username using letters, numbers, dots, underscores, or hyphens.';
  }
  if (!/^[a-z0-9][a-z0-9._-]{1,39}$/.test(username)) {
    return 'Username must be 2–40 characters, start with a letter or number, and contain only lowercase letters, numbers, ".", "_", or "-".';
  }
  return null;
}

export function deriveUsernameFromEmail(email: string, fallbackCode?: string): string {
  const local = String(email || '')
    .trim()
    .toLowerCase()
    .split('@')[0]
    .replace(/[^a-z0-9._-]/g, '');
  if (/^[a-z0-9][a-z0-9._-]{1,39}$/.test(local)) return local;
  const code = String(fallbackCode || 'staff')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '');
  if (/^[a-z0-9][a-z0-9._-]{1,39}$/.test(code)) return code;
  return 'staff.user';
}

export function encryptSensitive(plaintext: string): string {
  if (!plaintext) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', DATA_ENCRYPTION_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

export function decryptSensitive(ciphertext: string | undefined | null): string {
  if (!ciphertext) return '';
  if (!ciphertext.startsWith('enc:v1:')) return ciphertext;
  try {
    const parts = ciphertext.split(':');
    if (parts.length !== 5) return '';
    const iv = Buffer.from(parts[2], 'base64url');
    const tag = Buffer.from(parts[3], 'base64url');
    const payload = Buffer.from(parts[4], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', DATA_ENCRYPTION_KEY, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(payload), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return '';
  }
}

export function maskSensitive(raw: string | undefined | null, visibleSuffix = 4): string {
  const clean = String(raw || '').trim();
  if (!clean) return '—';
  if (clean.length <= visibleSuffix) return '*'.repeat(clean.length);
  return `${'*'.repeat(Math.max(4, clean.length - visibleSuffix))}${clean.slice(-visibleSuffix)}`;
}

// RFC 6238 TOTP (30-second window, HMAC-SHA1)
export function generateMfaSecretHex(): string {
  return crypto.randomBytes(20).toString('hex');
}

export function generateTotpCode(secretHex: string, windowOffset = 0): string {
  const counter = Math.floor(Date.now() / 1000 / 30) + windowOffset;
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter), 0);
  const key = Buffer.from(secretHex, 'hex');
  const hmac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binCode =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binCode % 1_000_000).padStart(6, '0');
}

export function verifyTotpCode(secretHex: string, code: string): boolean {
  const clean = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean)) return false;
  for (const offset of [-1, 0, 1]) {
    if (generateTotpCode(secretHex, offset) === clean) {
      return true;
    }
  }
  return false;
}

interface MfaChallengePayload {
  uid: string;
  otpHash: string;
  exp: number;
  nonce: string;
}

export function createMfaChallenge(user: StoredStaffRecord): {
  challengeToken: string;
  otpCode: string;
  totpCode: string;
} {
  const otpCode = String(crypto.randomInt(100000, 999999));
  const otpHash = crypto.createHmac('sha256', SESSION_SECRET).update(`${user.id}:${otpCode}`).digest('hex');
  const payload: MfaChallengePayload = {
    uid: user.id,
    otpHash,
    exp: Date.now() + 1000 * 60 * 5,
    nonce: crypto.randomBytes(8).toString('hex'),
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  const secretHex = user.mfaSecretEncrypted ? decryptSensitive(user.mfaSecretEncrypted) : '';
  const totpCode = secretHex ? generateTotpCode(secretHex) : otpCode;
  return {
    challengeToken: `${encoded}.${sig}`,
    otpCode,
    totpCode,
  };
}

export function verifyMfaChallengeToken(
  token: string,
  code: string,
  getStaffById: (id: string) => StoredStaffRecord | undefined
): { valid: boolean; user?: StoredStaffRecord; reason?: string } {
  try {
    const [encoded, sig] = token.split('.');
    if (!encoded || !sig) return { valid: false, reason: 'Invalid MFA challenge token.' };
    const expected = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return { valid: false, reason: 'Tampered MFA challenge signature.' };
    }
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as MfaChallengePayload;
    if (!parsed.uid || !parsed.exp || parsed.exp < Date.now()) {
      return { valid: false, reason: 'MFA verification challenge has expired. Sign in again.' };
    }
    const user = getStaffById(parsed.uid);
    if (!user || !user.active) {
      return { valid: false, reason: 'Account unavailable.' };
    }
    const cleanCode = String(code || '').replace(/\s+/g, '');
    const submittedOtpHash = crypto
      .createHmac('sha256', SESSION_SECRET)
      .update(`${user.id}:${cleanCode}`)
      .digest('hex');
    const otpMatches =
      submittedOtpHash.length === parsed.otpHash.length &&
      crypto.timingSafeEqual(Buffer.from(submittedOtpHash), Buffer.from(parsed.otpHash));
    const secretHex = user.mfaSecretEncrypted ? decryptSensitive(user.mfaSecretEncrypted) : '';
    const totpMatches = secretHex ? verifyTotpCode(secretHex, cleanCode) : false;

    if (!otpMatches && !totpMatches) {
      return { valid: false, user, reason: 'Invalid 6-digit MFA verification code.' };
    }
    return { valid: true, user };
  } catch {
    return { valid: false, reason: 'Malformed MFA verification request.' };
  }
}

interface SessionPayload {
  uid: string;
  sid: string;
  role: StaffRole;
  csrf: string;
  exp: number;
}

export function signSessionToken(user: StaffUser, sessionId: string, csrfToken: string, ttlMs = 1000 * 60 * 60 * 8): string {
  const payload: SessionPayload = {
    uid: user.id,
    sid: sessionId,
    role: user.role,
    csrf: csrfToken,
    exp: Date.now() + ttlMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function generateCsrfToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

export function verifySessionToken(token: string): SessionPayload | null {
  try {
    const [encoded, sig] = token.split('.');
    if (!encoded || !sig) return null;
    const expected = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed.uid || !parsed.sid || !parsed.exp || parsed.exp < Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function extractTokenFromRequest(req: Request): { token: string | null; viaBearer: boolean } {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return { token: authHeader.slice(7).trim(), viaBearer: true };
  }
  const cookieHeader = req.headers.cookie;
  if (cookieHeader) {
    const cookies = cookieHeader.split(';');
    for (const part of cookies) {
      const idx = part.indexOf('=');
      if (idx === -1) continue;
      const name = part.slice(0, idx).trim();
      const val = part.slice(idx + 1).trim();
      if (name === SESSION_COOKIE_NAME) {
        return { token: decodeURIComponent(val), viaBearer: false };
      }
    }
  }
  return { token: null, viaBearer: false };
}

export function normalizeClientIp(rawIp: string | undefined | null): string {
  let clean = String(rawIp || '').trim();
  if (!clean) return '127.0.0.1';
  if (clean.startsWith('[') && clean.includes(']')) {
    clean = clean.slice(1, clean.indexOf(']'));
  } else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(clean)) {
    clean = clean.split(':')[0];
  }
  const zoneIdx = clean.indexOf('%');
  if (zoneIdx !== -1) clean = clean.slice(0, zoneIdx);
  if (clean.toLowerCase().startsWith('::ffff:')) {
    const v4 = clean.slice(7);
    if (net.isIPv4(v4)) clean = v4;
  }
  if (clean === '::1') return '127.0.0.1';
  return clean;
}

function ipToBigInt(ip: string): { version: 4 | 6; value: bigint } | null {
  const norm = normalizeClientIp(ip);
  const ver = net.isIP(norm);
  if (ver === 4) {
    const parts = norm.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    let val = 0n;
    for (const part of parts) {
      val = (val << 8n) + BigInt(part);
    }
    return { version: 4, value: val };
  }
  if (ver === 6) {
    const [head, tail] = norm.split('::');
    if (norm.split('::').length > 2) return null;
    const expandHalf = (part: string) =>
      part
        ? part.split(':').flatMap((seg) => {
            if (seg.includes('.') && net.isIPv4(seg)) {
              const b = seg.split('.').map(Number);
              return [((b[0] << 8) | b[1]).toString(16), ((b[2] << 8) | b[3]).toString(16)];
            }
            return [seg];
          })
        : [];
    const headSegs = expandHalf(head || '');
    const tailSegs = tail !== undefined ? expandHalf(tail) : [];
    const missing = 8 - (headSegs.length + tailSegs.length);
    if (tail === undefined && missing !== 0) return null;
    if (tail !== undefined && missing < 0) return null;
    const full = [...headSegs, ...Array(Math.max(0, missing)).fill('0'), ...tailSegs];
    if (full.length !== 8) return null;
    let val = 0n;
    for (const seg of full) {
      const n = Number.parseInt(seg || '0', 16);
      if (!Number.isInteger(n) || n < 0 || n > 0xffff) return null;
      val = (val << 16n) + BigInt(n);
    }
    return { version: 6, value: val };
  }
  return null;
}

export function isValidStaticIp(raw: string): boolean {
  const clean = normalizeClientIp(raw);
  return net.isIP(clean) !== 0;
}

export function isValidLanCidr(raw: string): boolean {
  const trimmed = String(raw || '').trim();
  const slashIdx = trimmed.indexOf('/');
  if (slashIdx === -1) return false;
  const ipPart = trimmed.slice(0, slashIdx).trim();
  const prefixStr = trimmed.slice(slashIdx + 1).trim();
  if (!/^\d+$/.test(prefixStr)) return false;
  const prefix = Number(prefixStr);
  const parsed = ipToBigInt(ipPart);
  if (!parsed) return false;
  const maxBits = parsed.version === 4 ? 32 : 128;
  return prefix >= 0 && prefix <= maxBits;
}

export function ipMatchesCidr(clientIp: string, cidrOrIp: string): boolean {
  const cleanTarget = String(cidrOrIp || '').trim();
  if (!cleanTarget) return false;
  if (!cleanTarget.includes('/')) {
    return normalizeClientIp(clientIp) === normalizeClientIp(cleanTarget);
  }
  const [netIp, prefixStr] = cleanTarget.split('/');
  const prefix = Number(prefixStr);
  const clientParsed = ipToBigInt(clientIp);
  const netParsed = ipToBigInt(netIp);
  if (!clientParsed || !netParsed || clientParsed.version !== netParsed.version) return false;
  const bits = clientParsed.version === 4 ? 32 : 128;
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > bits) return false;
  if (prefix === 0) return true;
  const shift = BigInt(bits - prefix);
  return (clientParsed.value >> shift) === (netParsed.value >> shift);
}

export function evaluateStaffNetworkAccess(
  user: Pick<StaffUser, 'name' | 'networkRestrictionMode' | 'allowedStaticIps' | 'allowedLanCidrs'>,
  rawClientIp: string
): { allowed: boolean; clientIp: string; mode: NetworkRestrictionMode; reason?: string } {
  const clientIp = normalizeClientIp(rawClientIp);
  const mode: NetworkRestrictionMode = user.networkRestrictionMode || 'Unrestricted';
  if (mode === 'Unrestricted') {
    return { allowed: true, clientIp, mode };
  }

  const staticIps = (user.allowedStaticIps || []).map((ip) => normalizeClientIp(ip)).filter(Boolean);
  const lanCidrs = (user.allowedLanCidrs || []).map((c) => c.trim()).filter(Boolean);

  const staticMatch = staticIps.some((allowedIp) => allowedIp === clientIp);
  const lanMatch = lanCidrs.some((cidr) => ipMatchesCidr(clientIp, cidr));

  if (mode === 'Static IP') {
    if (staticMatch) return { allowed: true, clientIp, mode };
    return {
      allowed: false,
      clientIp,
      mode,
      reason: `Access restricted to approved Static IP (${staticIps.join(', ') || 'none configured'}). Your current IP (${clientIp}) is blocked.`,
    };
  }
  if (mode === 'LAN') {
    if (lanMatch) return { allowed: true, clientIp, mode };
    return {
      allowed: false,
      clientIp,
      mode,
      reason: `Access restricted to approved LAN subnet (${lanCidrs.join(', ') || 'none configured'}). Your current IP (${clientIp}) is outside the LAN.`,
    };
  }
  // 'Static IP & LAN': allow access if client matches either approved static IP OR approved LAN subnet
  if (staticMatch || lanMatch) {
    return { allowed: true, clientIp, mode };
  }
  return {
    allowed: false,
    clientIp,
    mode,
    reason: `Access restricted to approved Static IP or LAN network. Your current IP (${clientIp}) is not authorized.`,
  };
}

export function extractDeviceMetadata(req: Request): { ipAddress: string; deviceLabel: string } {
  const fwd = req.headers['x-forwarded-for'];
  const rawIp = Array.isArray(fwd)
    ? fwd[0]
    : typeof fwd === 'string' && fwd.trim()
      ? fwd.split(',')[0].trim()
      : req.ip || '127.0.0.1';
  const ipAddress = normalizeClientIp(rawIp);
  const ua = String(req.headers['user-agent'] || 'Web Workstation');
  let browser = 'Browser';
  if (ua.includes('Electron')) browser = 'Gladmann Desktop App';
  else if (ua.includes('Edg')) browser = 'Edge';
  else if (ua.includes('Chrome')) browser = 'Chrome';
  else if (ua.includes('Firefox')) browser = 'Firefox';
  else if (ua.includes('Safari')) browser = 'Safari';
  else if (ua.includes('curl')) browser = 'CLI/API Client';
  let os = 'Workstation';
  if (ua.includes('Windows')) os = 'Windows';
  else if (ua.includes('Mac OS')) os = 'macOS';
  else if (ua.includes('Android')) os = 'Android';
  else if (ua.includes('iPhone') || ua.includes('iPad')) os = 'iOS';
  else if (ua.includes('Linux')) os = 'Linux';
  return { ipAddress, deviceLabel: `${browser} on ${os}` };
}

export function sanitizePlainText(input: unknown, maxLen = 500): string {
  return String(input ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, maxLen);
}

export function hasDangerousKeys(obj: unknown): boolean {
  if (!obj || typeof obj !== 'object') return false;
  for (const key of Object.keys(obj as Record<string, unknown>)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      return true;
    }
    const val = (obj as Record<string, unknown>)[key];
    if (val && typeof val === 'object' && hasDangerousKeys(val)) {
      return true;
    }
  }
  return false;
}

export function sanitizeStaffUser(record: StoredStaffRecord): StaffUser {
  return {
    id: record.id,
    staffCode: record.staffCode,
    username: record.username || deriveUsernameFromEmail(record.email, record.staffCode),
    name: record.name,
    email: record.email,
    role: record.role,
    department: record.department,
    supervisorUnit: record.supervisorUnit,
    assignedUnit: record.assignedUnit,
    salesPoint: record.salesPoint,
    shiftAssignment: record.shiftAssignment,
    branchId: record.branchId || 'br_vi',
    assignedBranchIds: record.assignedBranchIds,
    canReviewReports: record.canReviewReports,
    mfaEnabled: record.mfaEnabled ?? isPrivilegedRole(record.role),
    networkRestrictionMode: record.networkRestrictionMode || 'Unrestricted',
    allowedStaticIps: Array.isArray(record.allowedStaticIps) ? record.allowedStaticIps : [],
    allowedLanCidrs: Array.isArray(record.allowedLanCidrs) ? record.allowedLanCidrs : [],
    lockedUntil: record.lockedUntil ?? null,
    failedLoginCount: record.failedLoginCount ?? 0,
    lastLoginAt: record.lastLoginAt ?? null,
    passwordUpdatedAt: record.passwordUpdatedAt ?? null,
    mustChangePassword: Boolean(record.mustChangePassword),
    onboardingEmailStatus: record.onboardingEmailStatus,
    active: record.active,
  };
}

export interface AuthedRequest extends Request {
  staffUser?: StaffUser;
  sessionId?: string;
  csrfToken?: string;
}

export function createAuthMiddleware(
  getStaffById: (id: string) => StoredStaffRecord | undefined,
  getSessionById?: (sid: string) => StaffSession | undefined,
  touchSession?: (sid: string, idleMinutes: number) => void,
  getIdleMinutes?: () => number
) {
  return (allowedRoles?: StaffRole[]) => {
    return (req: AuthedRequest, res: Response, next: NextFunction) => {
      if (hasDangerousKeys(req.body)) {
        res.status(400).json({ error: 'Rejected unsafe payload keys.' });
        return;
      }

      const { token, viaBearer } = extractTokenFromRequest(req);
      if (!token) {
        res.status(401).json({ error: 'Authentication required. Please sign in to the staff portal.' });
        return;
      }
      const payload = verifySessionToken(token);
      if (!payload) {
        res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
        return;
      }

      if (getSessionById) {
        const session = getSessionById(payload.sid);
        if (session) {
          const nowMs = Date.now();
          if (session.revoked) {
            res.status(401).json({ error: 'This workstation session was revoked. Please sign in again.' });
            return;
          }
          if (new Date(session.expiresAt).getTime() < nowMs || new Date(session.idleExpiresAt).getTime() < nowMs) {
            res.status(401).json({ error: 'Session timed out due to inactivity or shift limit. Please sign in again.' });
            return;
          }
          if (touchSession) {
            touchSession(session.id, getIdleMinutes ? getIdleMinutes() : 30);
          }
        }
      }

      // CSRF protection on mutating requests when authenticated via browser cookie without Bearer token
      const method = req.method.toUpperCase();
      if (!viaBearer && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
        const csrfHeader = String(req.headers['x-csrf-token'] || '');
        if (!csrfHeader || csrfHeader !== payload.csrf) {
          res.status(403).json({ error: 'CSRF security validation failed. Refresh and try again.' });
          return;
        }
      }

      const user = getStaffById(payload.uid);
      if (!user || !user.active) {
        res.status(403).json({ error: 'Staff account is inactive or no longer authorized.' });
        return;
      }
      if (user.lockedUntil && new Date(user.lockedUntil).getTime() > Date.now()) {
        res.status(423).json({ error: 'Account temporarily locked due to security policy.' });
        return;
      }
      if (allowedRoles && allowedRoles.length > 0 && !allowedRoles.includes(user.role)) {
        res.status(403).json({ error: `Role "${user.role}" is not authorized for this operation.` });
        return;
      }

      const { ipAddress } = extractDeviceMetadata(req);
      const netCheck = evaluateStaffNetworkAccess(user, ipAddress);
      if (!netCheck.allowed) {
        res.status(403).json({ error: netCheck.reason || 'Access denied by IP/LAN network restriction policy.' });
        return;
      }

      req.staffUser = sanitizeStaffUser(user);
      req.sessionId = payload.sid;
      req.csrfToken = payload.csrf;
      next();
    };
  };
}
