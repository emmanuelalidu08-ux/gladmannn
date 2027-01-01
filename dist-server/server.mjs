// server.ts
import fs4 from "node:fs";
import path4 from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import express2 from "express";

// server/routes.ts
import express from "express";

// src/lib/supervisorScope.ts
var SCOPE_MAP = {
  "Front Desk & Rooms": {
    unit: "Front Desk & Rooms",
    departments: ["Front Desk", "Accommodation", "Events/Hall", "Other Services"],
    inventoryDepartments: ["Front Desk"],
    operationalUnits: ["Front Desk"],
    salesPoints: ["Front Desk", "Events & Hall"],
    canAccessCentralStoreAll: false,
    canViewOccupancy: true,
    canViewRevenue: true,
    canViewInventoryTrends: false,
    canViewAllFinance: false
  },
  "Restaurant & Bar POS": {
    unit: "Restaurant & Bar POS",
    departments: ["Restaurant", "Bar"],
    inventoryDepartments: ["Restaurant", "Bar"],
    operationalUnits: ["Main Restaurant", "Bar", "Pool Bar"],
    salesPoints: ["Main Restaurant", "Sky Lounge Bar", "Pool Bar"],
    canAccessCentralStoreAll: false,
    canViewOccupancy: false,
    canViewRevenue: true,
    canViewInventoryTrends: true,
    canViewAllFinance: false
  },
  "Laundry Desk": {
    unit: "Laundry Desk",
    departments: ["Laundry"],
    inventoryDepartments: ["Laundry"],
    operationalUnits: ["Laundry Desk"],
    salesPoints: ["Laundry Desk"],
    canAccessCentralStoreAll: false,
    canViewOccupancy: false,
    canViewRevenue: true,
    canViewInventoryTrends: true,
    canViewAllFinance: false
  },
  Housekeeping: {
    unit: "Housekeeping",
    departments: ["Housekeeping"],
    inventoryDepartments: ["Housekeeping"],
    operationalUnits: ["Housekeeping"],
    salesPoints: [],
    canAccessCentralStoreAll: false,
    canViewOccupancy: false,
    canViewRevenue: false,
    canViewInventoryTrends: true,
    canViewAllFinance: false
  },
  "Inventory & Store": {
    unit: "Inventory & Store",
    departments: ["Inventory"],
    inventoryDepartments: ["Restaurant", "Bar", "Housekeeping", "Laundry", "Front Desk", "Inventory"],
    operationalUnits: ["Inventory & Store"],
    salesPoints: [],
    canAccessCentralStoreAll: true,
    canViewOccupancy: false,
    canViewRevenue: false,
    canViewInventoryTrends: true,
    canViewAllFinance: false
  },
  "Finance & Accounts": {
    unit: "Finance & Accounts",
    departments: ["Finance"],
    inventoryDepartments: [],
    operationalUnits: ["Finance & Accounts"],
    salesPoints: [],
    canAccessCentralStoreAll: false,
    canViewOccupancy: true,
    canViewRevenue: true,
    canViewInventoryTrends: false,
    canViewAllFinance: true
  },
  "Maintenance & Utilities": {
    unit: "Maintenance & Utilities",
    departments: ["Maintenance"],
    inventoryDepartments: ["Maintenance"],
    operationalUnits: ["Maintenance & Utilities"],
    salesPoints: [],
    canAccessCentralStoreAll: false,
    canViewOccupancy: false,
    canViewRevenue: false,
    canViewInventoryTrends: true,
    canViewAllFinance: false
  }
};
function getSupervisorScope(unit) {
  if (unit && SCOPE_MAP[unit]) {
    return SCOPE_MAP[unit];
  }
  return SCOPE_MAP["Front Desk & Rooms"];
}
function getEffectiveStaffUnit(staff) {
  if (staff.assignedUnit) return staff.assignedUnit;
  if (staff.salesPoint === "Sky Lounge Bar") return "Bar";
  if (staff.salesPoint === "Pool Bar") return "Pool Bar";
  if (staff.salesPoint === "Main Restaurant" || staff.department === "Restaurant") return "Main Restaurant";
  if (staff.department === "Bar") return "Bar";
  if (staff.department === "Laundry") return "Laundry Desk";
  if (staff.department === "Housekeeping") return "Housekeeping";
  if (staff.department === "Inventory") return "Inventory & Store";
  if (staff.department === "Maintenance") return "Maintenance & Utilities";
  if (staff.department === "Finance") return "Finance & Accounts";
  return "Front Desk";
}
function isLaundryReceptionist(staff) {
  return staff.role === "Receptionist" && (staff.department === "Laundry" || staff.assignedUnit === "Laundry Desk" || staff.salesPoint === "Laundry Desk");
}
function isBarWaiter(staff) {
  if (staff.role !== "Waiter") return false;
  return staff.department === "Bar" || staff.assignedUnit === "Bar" || staff.assignedUnit === "Pool Bar" || staff.salesPoint === "Sky Lounge Bar" || staff.salesPoint === "Pool Bar";
}
function getWaiterDepartment(staff) {
  if (staff.role !== "Waiter") return null;
  return isBarWaiter(staff) ? "Bar" : "Restaurant";
}
function getWaiterAllowedSalesPoints(staff) {
  if (staff.role !== "Waiter") return [];
  return isBarWaiter(staff) ? ["Sky Lounge Bar", "Pool Bar"] : ["Main Restaurant"];
}
function getWaiterAllowedUnits(staff) {
  if (staff.role !== "Waiter") return [];
  return isBarWaiter(staff) ? ["Bar", "Pool Bar"] : ["Main Restaurant"];
}
function isStaffInSupervisorScope(staff, scope) {
  const effectiveUnit = getEffectiveStaffUnit(staff);
  if (scope.operationalUnits.includes(effectiveUnit)) return true;
  if (scope.departments.includes(staff.department)) return true;
  if (staff.role === "Supervisor" && staff.supervisorUnit === scope.unit) return true;
  return false;
}

// src/lib/shiftHandover.ts
var HANDOVER_POS_UNITS = [
  "Main Restaurant",
  "Bar",
  "Pool Bar",
  "Laundry Desk"
];
var HANDOVER_INVENTORY_UNITS = ["Inventory & Store"];
function getDepartmentForHandoverUnit(unit) {
  if (unit === "Main Restaurant") return "Restaurant";
  if (unit === "Bar" || unit === "Pool Bar") return "Bar";
  if (unit === "Laundry Desk") return "Laundry";
  if (unit === "Inventory & Store") return "Inventory";
  if (unit === "Housekeeping") return "Housekeeping";
  if (unit === "Finance & Accounts") return "Finance";
  return "Front Desk";
}
function doesHandoverTargetUser(handover, user, preferredUnit) {
  if (handover.status !== "Pending Acknowledgment") return false;
  if (handover.outgoingStaffId === user.id) return false;
  if (handover.incomingStaffId) {
    return handover.incomingStaffId === user.id;
  }
  if (user.role === "Super Administrator" || user.role === "Administrator" || user.role === "Managing Director" || user.role === "General Manager" || user.role === "Auditor" || user.role === "Cost Control") {
    return false;
  }
  if (preferredUnit && handover.unit !== preferredUnit) {
    return false;
  }
  if (handover.moduleScope === "Inventory") {
    if (user.role === "Inventory") return true;
    if (user.role === "Supervisor") {
      return getSupervisorScope(user.supervisorUnit).operationalUnits.includes("Inventory & Store");
    }
    return false;
  }
  if (user.role === "Waiter") {
    const allowedUnits = getWaiterAllowedUnits(user);
    return allowedUnits.includes(handover.unit);
  }
  if (user.role === "Receptionist") {
    return isLaundryReceptionist(user) && handover.unit === "Laundry Desk";
  }
  if (user.role === "Supervisor") {
    return getSupervisorScope(user.supervisorUnit).operationalUnits.includes(handover.unit);
  }
  return false;
}
function getBlockingHandoverForUser(handovers, user, moduleScope, allowedUnits) {
  if (!Array.isArray(handovers) || handovers.length === 0) return null;
  for (const hov of handovers) {
    if (hov.moduleScope !== moduleScope) continue;
    if (hov.status !== "Pending Acknowledgment") continue;
    if (allowedUnits && allowedUnits.length > 0 && !allowedUnits.includes(hov.unit)) {
      continue;
    }
    if (doesHandoverTargetUser(hov, user)) {
      return hov;
    }
  }
  return null;
}

// server/auth.ts
import crypto from "node:crypto";
import net from "node:net";
var SESSION_SECRET = process.env.SESSION_SECRET && process.env.SESSION_SECRET !== "REPLACE_WITH_SECURE_RANDOM_SECRET" ? process.env.SESSION_SECRET : crypto.createHash("sha256").update(`gladmann-hotel-${process.cwd()}`).digest("hex");
var DATA_ENCRYPTION_KEY = crypto.createHash("sha256").update(`gladmann-aes256-${process.env.ENCRYPTION_KEY || SESSION_SECRET}`).digest();
var SESSION_COOKIE_NAME = "gladmann_session";
var CSRF_COOKIE_NAME = "gladmann_csrf";
var PRIVILEGED_ROLES = [
  "Super Administrator",
  "Administrator",
  "Managing Director",
  "General Manager",
  "Operations Manager",
  "ICT",
  "Auditor",
  "Supervisor",
  "Cost Control"
];
function isPrivilegedRole(role) {
  return PRIVILEGED_ROLES.includes(role);
}
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}
function verifyPassword(password, storedHash) {
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, "hex");
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}
function validatePasswordPolicy(password) {
  if (typeof password !== "string" || password.length < 10) {
    return "Password must be at least 10 characters long.";
  }
  if (!/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password)) {
    return "Password must include uppercase, lowercase, and numeric characters.";
  }
  if (!/[^A-Za-z0-9]/.test(password)) {
    return "Password must include at least one special character (e.g. !@#$%).";
  }
  return null;
}
function normalizeUsername(raw) {
  return String(raw ?? "").trim().toLowerCase();
}
function validateUsername(raw) {
  const username = normalizeUsername(raw);
  if (!username) {
    return "Username is required.";
  }
  if (username.includes("@")) {
    return "Email addresses cannot be used as usernames. Choose a username using letters, numbers, dots, underscores, or hyphens.";
  }
  if (!/^[a-z0-9][a-z0-9._-]{1,39}$/.test(username)) {
    return 'Username must be 2\u201340 characters, start with a letter or number, and contain only lowercase letters, numbers, ".", "_", or "-".';
  }
  return null;
}
function deriveUsernameFromEmail(email, fallbackCode) {
  const local = String(email || "").trim().toLowerCase().split("@")[0].replace(/[^a-z0-9._-]/g, "");
  if (/^[a-z0-9][a-z0-9._-]{1,39}$/.test(local)) return local;
  const code = String(fallbackCode || "staff").trim().toLowerCase().replace(/[^a-z0-9._-]/g, "");
  if (/^[a-z0-9][a-z0-9._-]{1,39}$/.test(code)) return code;
  return "staff.user";
}
function encryptSensitive(plaintext) {
  if (!plaintext) return "";
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", DATA_ENCRYPTION_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString("base64url")}:${tag.toString("base64url")}:${encrypted.toString("base64url")}`;
}
function decryptSensitive(ciphertext) {
  if (!ciphertext) return "";
  if (!ciphertext.startsWith("enc:v1:")) return ciphertext;
  try {
    const parts = ciphertext.split(":");
    if (parts.length !== 5) return "";
    const iv = Buffer.from(parts[2], "base64url");
    const tag = Buffer.from(parts[3], "base64url");
    const payload = Buffer.from(parts[4], "base64url");
    const decipher = crypto.createDecipheriv("aes-256-gcm", DATA_ENCRYPTION_KEY, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(payload), decipher.final()]);
    return decrypted.toString("utf8");
  } catch {
    return "";
  }
}
function maskSensitive(raw, visibleSuffix = 4) {
  const clean = String(raw || "").trim();
  if (!clean) return "\u2014";
  if (clean.length <= visibleSuffix) return "*".repeat(clean.length);
  return `${"*".repeat(Math.max(4, clean.length - visibleSuffix))}${clean.slice(-visibleSuffix)}`;
}
function generateMfaSecretHex() {
  return crypto.randomBytes(20).toString("hex");
}
function generateTotpCode(secretHex, windowOffset = 0) {
  const counter = Math.floor(Date.now() / 1e3 / 30) + windowOffset;
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter), 0);
  const key = Buffer.from(secretHex, "hex");
  const hmac = crypto.createHmac("sha1", key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 15;
  const binCode = (hmac[offset] & 127) << 24 | (hmac[offset + 1] & 255) << 16 | (hmac[offset + 2] & 255) << 8 | hmac[offset + 3] & 255;
  return String(binCode % 1e6).padStart(6, "0");
}
function verifyTotpCode(secretHex, code) {
  const clean = String(code || "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(clean)) return false;
  for (const offset of [-1, 0, 1]) {
    if (generateTotpCode(secretHex, offset) === clean) {
      return true;
    }
  }
  return false;
}
function createMfaChallenge(user) {
  const otpCode = String(crypto.randomInt(1e5, 999999));
  const otpHash = crypto.createHmac("sha256", SESSION_SECRET).update(`${user.id}:${otpCode}`).digest("hex");
  const payload = {
    uid: user.id,
    otpHash,
    exp: Date.now() + 1e3 * 60 * 5,
    nonce: crypto.randomBytes(8).toString("hex")
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(encoded).digest("base64url");
  const secretHex = user.mfaSecretEncrypted ? decryptSensitive(user.mfaSecretEncrypted) : "";
  const totpCode = secretHex ? generateTotpCode(secretHex) : otpCode;
  return {
    challengeToken: `${encoded}.${sig}`,
    otpCode,
    totpCode
  };
}
function verifyMfaChallengeToken(token, code, getStaffById) {
  try {
    const [encoded, sig] = token.split(".");
    if (!encoded || !sig) return { valid: false, reason: "Invalid MFA challenge token." };
    const expected = crypto.createHmac("sha256", SESSION_SECRET).update(encoded).digest("base64url");
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return { valid: false, reason: "Tampered MFA challenge signature." };
    }
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (!parsed.uid || !parsed.exp || parsed.exp < Date.now()) {
      return { valid: false, reason: "MFA verification challenge has expired. Sign in again." };
    }
    const user = getStaffById(parsed.uid);
    if (!user || !user.active) {
      return { valid: false, reason: "Account unavailable." };
    }
    const cleanCode = String(code || "").replace(/\s+/g, "");
    const submittedOtpHash = crypto.createHmac("sha256", SESSION_SECRET).update(`${user.id}:${cleanCode}`).digest("hex");
    const otpMatches = submittedOtpHash.length === parsed.otpHash.length && crypto.timingSafeEqual(Buffer.from(submittedOtpHash), Buffer.from(parsed.otpHash));
    const secretHex = user.mfaSecretEncrypted ? decryptSensitive(user.mfaSecretEncrypted) : "";
    const totpMatches = secretHex ? verifyTotpCode(secretHex, cleanCode) : false;
    if (!otpMatches && !totpMatches) {
      return { valid: false, user, reason: "Invalid 6-digit MFA verification code." };
    }
    return { valid: true, user };
  } catch {
    return { valid: false, reason: "Malformed MFA verification request." };
  }
}
function signSessionToken(user, sessionId, csrfToken, ttlMs = 1e3 * 60 * 60 * 8) {
  const payload = {
    uid: user.id,
    sid: sessionId,
    role: user.role,
    csrf: csrfToken,
    exp: Date.now() + ttlMs
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}
function generateCsrfToken() {
  return crypto.randomBytes(24).toString("base64url");
}
function verifySessionToken(token) {
  try {
    const [encoded, sig] = token.split(".");
    if (!encoded || !sig) return null;
    const expected = crypto.createHmac("sha256", SESSION_SECRET).update(encoded).digest("base64url");
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (!parsed.uid || !parsed.sid || !parsed.exp || parsed.exp < Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
function extractTokenFromRequest(req) {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    return { token: authHeader.slice(7).trim(), viaBearer: true };
  }
  const cookieHeader = req.headers.cookie;
  if (cookieHeader) {
    const cookies = cookieHeader.split(";");
    for (const part of cookies) {
      const idx = part.indexOf("=");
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
function normalizeClientIp(rawIp) {
  let clean = String(rawIp || "").trim();
  if (!clean) return "127.0.0.1";
  if (clean.startsWith("[") && clean.includes("]")) {
    clean = clean.slice(1, clean.indexOf("]"));
  } else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(clean)) {
    clean = clean.split(":")[0];
  }
  const zoneIdx = clean.indexOf("%");
  if (zoneIdx !== -1) clean = clean.slice(0, zoneIdx);
  if (clean.toLowerCase().startsWith("::ffff:")) {
    const v4 = clean.slice(7);
    if (net.isIPv4(v4)) clean = v4;
  }
  if (clean === "::1") return "127.0.0.1";
  return clean;
}
function ipToBigInt(ip) {
  const norm = normalizeClientIp(ip);
  const ver = net.isIP(norm);
  if (ver === 4) {
    const parts = norm.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    let val = 0n;
    for (const part of parts) {
      val = (val << 8n) + BigInt(part);
    }
    return { version: 4, value: val };
  }
  if (ver === 6) {
    const [head, tail] = norm.split("::");
    if (norm.split("::").length > 2) return null;
    const expandHalf = (part) => part ? part.split(":").flatMap((seg) => {
      if (seg.includes(".") && net.isIPv4(seg)) {
        const b = seg.split(".").map(Number);
        return [(b[0] << 8 | b[1]).toString(16), (b[2] << 8 | b[3]).toString(16)];
      }
      return [seg];
    }) : [];
    const headSegs = expandHalf(head || "");
    const tailSegs = tail !== void 0 ? expandHalf(tail) : [];
    const missing = 8 - (headSegs.length + tailSegs.length);
    if (tail === void 0 && missing !== 0) return null;
    if (tail !== void 0 && missing < 0) return null;
    const full = [...headSegs, ...Array(Math.max(0, missing)).fill("0"), ...tailSegs];
    if (full.length !== 8) return null;
    let val = 0n;
    for (const seg of full) {
      const n = Number.parseInt(seg || "0", 16);
      if (!Number.isInteger(n) || n < 0 || n > 65535) return null;
      val = (val << 16n) + BigInt(n);
    }
    return { version: 6, value: val };
  }
  return null;
}
function isValidStaticIp(raw) {
  const clean = normalizeClientIp(raw);
  return net.isIP(clean) !== 0;
}
function isValidLanCidr(raw) {
  const trimmed = String(raw || "").trim();
  const slashIdx = trimmed.indexOf("/");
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
function ipMatchesCidr(clientIp, cidrOrIp) {
  const cleanTarget = String(cidrOrIp || "").trim();
  if (!cleanTarget) return false;
  if (!cleanTarget.includes("/")) {
    return normalizeClientIp(clientIp) === normalizeClientIp(cleanTarget);
  }
  const [netIp, prefixStr] = cleanTarget.split("/");
  const prefix = Number(prefixStr);
  const clientParsed = ipToBigInt(clientIp);
  const netParsed = ipToBigInt(netIp);
  if (!clientParsed || !netParsed || clientParsed.version !== netParsed.version) return false;
  const bits = clientParsed.version === 4 ? 32 : 128;
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > bits) return false;
  if (prefix === 0) return true;
  const shift = BigInt(bits - prefix);
  return clientParsed.value >> shift === netParsed.value >> shift;
}
function evaluateStaffNetworkAccess(user, rawClientIp) {
  const clientIp = normalizeClientIp(rawClientIp);
  const mode = user.networkRestrictionMode || "Unrestricted";
  if (mode === "Unrestricted") {
    return { allowed: true, clientIp, mode };
  }
  const staticIps = (user.allowedStaticIps || []).map((ip) => normalizeClientIp(ip)).filter(Boolean);
  const lanCidrs = (user.allowedLanCidrs || []).map((c) => c.trim()).filter(Boolean);
  const staticMatch = staticIps.some((allowedIp) => allowedIp === clientIp);
  const lanMatch = lanCidrs.some((cidr) => ipMatchesCidr(clientIp, cidr));
  if (mode === "Static IP") {
    if (staticMatch) return { allowed: true, clientIp, mode };
    return {
      allowed: false,
      clientIp,
      mode,
      reason: `Access restricted to approved Static IP (${staticIps.join(", ") || "none configured"}). Your current IP (${clientIp}) is blocked.`
    };
  }
  if (mode === "LAN") {
    if (lanMatch) return { allowed: true, clientIp, mode };
    return {
      allowed: false,
      clientIp,
      mode,
      reason: `Access restricted to approved LAN subnet (${lanCidrs.join(", ") || "none configured"}). Your current IP (${clientIp}) is outside the LAN.`
    };
  }
  if (staticMatch || lanMatch) {
    return { allowed: true, clientIp, mode };
  }
  return {
    allowed: false,
    clientIp,
    mode,
    reason: `Access restricted to approved Static IP or LAN network. Your current IP (${clientIp}) is not authorized.`
  };
}
function extractDeviceMetadata(req) {
  const fwd = req.headers["x-forwarded-for"];
  const rawIp = Array.isArray(fwd) ? fwd[0] : typeof fwd === "string" && fwd.trim() ? fwd.split(",")[0].trim() : req.ip || "127.0.0.1";
  const ipAddress = normalizeClientIp(rawIp);
  const ua = String(req.headers["user-agent"] || "Web Workstation");
  let browser = "Browser";
  if (ua.includes("Electron")) browser = "Gladmann Desktop App";
  else if (ua.includes("Edg")) browser = "Edge";
  else if (ua.includes("Chrome")) browser = "Chrome";
  else if (ua.includes("Firefox")) browser = "Firefox";
  else if (ua.includes("Safari")) browser = "Safari";
  else if (ua.includes("curl")) browser = "CLI/API Client";
  let os = "Workstation";
  if (ua.includes("Windows")) os = "Windows";
  else if (ua.includes("Mac OS")) os = "macOS";
  else if (ua.includes("Android")) os = "Android";
  else if (ua.includes("iPhone") || ua.includes("iPad")) os = "iOS";
  else if (ua.includes("Linux")) os = "Linux";
  return { ipAddress, deviceLabel: `${browser} on ${os}` };
}
function sanitizePlainText(input, maxLen = 500) {
  return String(input ?? "").replace(/[\u0000-\u001F\u007F]/g, " ").replace(/[<>]/g, "").trim().slice(0, maxLen);
}
function hasDangerousKeys(obj) {
  if (!obj || typeof obj !== "object") return false;
  for (const key of Object.keys(obj)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      return true;
    }
    const val = obj[key];
    if (val && typeof val === "object" && hasDangerousKeys(val)) {
      return true;
    }
  }
  return false;
}
function sanitizeStaffUser(record) {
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
    branchId: record.branchId || "br_vi",
    assignedBranchIds: record.assignedBranchIds,
    canReviewReports: record.canReviewReports,
    mfaEnabled: record.mfaEnabled ?? isPrivilegedRole(record.role),
    networkRestrictionMode: record.networkRestrictionMode || "Unrestricted",
    allowedStaticIps: Array.isArray(record.allowedStaticIps) ? record.allowedStaticIps : [],
    allowedLanCidrs: Array.isArray(record.allowedLanCidrs) ? record.allowedLanCidrs : [],
    lockedUntil: record.lockedUntil ?? null,
    failedLoginCount: record.failedLoginCount ?? 0,
    lastLoginAt: record.lastLoginAt ?? null,
    passwordUpdatedAt: record.passwordUpdatedAt ?? null,
    mustChangePassword: Boolean(record.mustChangePassword),
    onboardingEmailStatus: record.onboardingEmailStatus,
    active: record.active
  };
}
function createAuthMiddleware(getStaffById, getSessionById, touchSession, getIdleMinutes) {
  return (allowedRoles) => {
    return (req, res, next) => {
      if (hasDangerousKeys(req.body)) {
        res.status(400).json({ error: "Rejected unsafe payload keys." });
        return;
      }
      const { token, viaBearer } = extractTokenFromRequest(req);
      if (!token) {
        res.status(401).json({ error: "Authentication required. Please sign in to the staff portal." });
        return;
      }
      const payload = verifySessionToken(token);
      if (!payload) {
        res.status(401).json({ error: "Session expired or invalid. Please sign in again." });
        return;
      }
      if (getSessionById) {
        const session = getSessionById(payload.sid);
        if (session) {
          const nowMs = Date.now();
          if (session.revoked) {
            res.status(401).json({ error: "This workstation session was revoked. Please sign in again." });
            return;
          }
          if (new Date(session.expiresAt).getTime() < nowMs || new Date(session.idleExpiresAt).getTime() < nowMs) {
            res.status(401).json({ error: "Session timed out due to inactivity or shift limit. Please sign in again." });
            return;
          }
          if (touchSession) {
            touchSession(session.id, getIdleMinutes ? getIdleMinutes() : 30);
          }
        }
      }
      const method = req.method.toUpperCase();
      if (!viaBearer && !["GET", "HEAD", "OPTIONS"].includes(method)) {
        const csrfHeader = String(req.headers["x-csrf-token"] || "");
        if (!csrfHeader || csrfHeader !== payload.csrf) {
          res.status(403).json({ error: "CSRF security validation failed. Refresh and try again." });
          return;
        }
      }
      const user = getStaffById(payload.uid);
      if (!user || !user.active) {
        res.status(403).json({ error: "Staff account is inactive or no longer authorized." });
        return;
      }
      if (user.lockedUntil && new Date(user.lockedUntil).getTime() > Date.now()) {
        res.status(423).json({ error: "Account temporarily locked due to security policy." });
        return;
      }
      if (allowedRoles && allowedRoles.length > 0 && !allowedRoles.includes(user.role)) {
        res.status(403).json({ error: `Role "${user.role}" is not authorized for this operation.` });
        return;
      }
      const { ipAddress } = extractDeviceMetadata(req);
      const netCheck = evaluateStaffNetworkAccess(user, ipAddress);
      if (!netCheck.allowed) {
        res.status(403).json({ error: netCheck.reason || "Access denied by IP/LAN network restriction policy." });
        return;
      }
      req.staffUser = sanitizeStaffUser(user);
      req.sessionId = payload.sid;
      req.csrfToken = payload.csrf;
      next();
    };
  };
}

// server/db.ts
import fs2 from "node:fs";
import path2 from "node:path";

// server/time.ts
var HOTEL_TIMEZONE = "Africa/Lagos";
var HOTEL_CURRENCY = "NGN";
var SHIFT_WINDOW_LABEL = "24h Shift (07:30 - 07:30 WAT)";
function getLagosDateString(date = /* @__PURE__ */ new Date()) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: HOTEL_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  });
  return formatter.format(date);
}
function getLagosShiftDate(date = /* @__PURE__ */ new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: HOTEL_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).formatToParts(date);
  const pick = (type) => parts.find((p) => p.type === type)?.value || "00";
  const calendarDate = `${pick("year")}-${pick("month")}-${pick("day")}`;
  const hour = Number(pick("hour")) % 24;
  const minute = Number(pick("minute"));
  if (hour < 7 || hour === 7 && minute < 30) {
    return addDaysToDateString(calendarDate, -1);
  }
  return calendarDate;
}
function getLagosShiftDateFromIso(iso, fallbackDate) {
  if (iso) {
    const dt = new Date(iso);
    if (!Number.isNaN(dt.getTime())) {
      return getLagosShiftDate(dt);
    }
  }
  return fallbackDate || getLagosShiftDate();
}
function addDaysToDateString(dateStr, days) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}
function diffDays(startStr, endStr) {
  const [sy, sm, sd] = startStr.split("-").map(Number);
  const [ey, em, ed] = endStr.split("-").map(Number);
  const startMs = Date.UTC(sy, sm - 1, sd);
  const endMs = Date.UTC(ey, em - 1, ed);
  return Math.round((endMs - startMs) / (1e3 * 60 * 60 * 24));
}
function datesOverlap(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

// server/seedExtensions.ts
function buildScheduledCheckOutIso(checkOutDate) {
  return `${checkOutDate}T14:00:00+01:00`;
}
function createExtendedSeedData() {
  const today = getLagosShiftDate();
  const yesterday = addDaysToDateString(today, -1);
  const twoDaysAgo = addDaysToDateString(today, -2);
  const tomorrow = addDaysToDateString(today, 1);
  const inTwoDays = addDaysToDateString(today, 2);
  const inThreeDays = addDaysToDateString(today, 3);
  const defaultPass = hashPassword("Gladmann2026!");
  const branches = [
    {
      id: "br_vi",
      code: "LOS-VI",
      name: "Gladmann Hotel Victoria Island (Flagship)",
      city: "Lagos",
      address: "14 Adeola Odeku Street, Victoria Island, Lagos",
      phone: "+234 800 452 3626",
      email: "vi.concierge@gladmannhotel.ng",
      active: true,
      enabledDepartments: [
        "Accommodation",
        "Front Desk",
        "Restaurant",
        "Bar",
        "Laundry",
        "Housekeeping",
        "Inventory",
        "Finance",
        "Events/Hall",
        "Other Services"
      ],
      hallCount: 2,
      pendingExtensionRule: "Enforce 2PM Cutoff Until Approved",
      createdAt: `${twoDaysAgo}T08:00:00+01:00`
    },
    {
      id: "br_abj",
      code: "ABJ-MT",
      name: "Gladmann Hotel Maitama Executive Annex",
      city: "Abuja",
      address: "28 Gana Street, Maitama District, Abuja",
      phone: "+234 809 711 0400",
      email: "maitama@gladmannhotel.ng",
      active: true,
      enabledDepartments: [
        "Accommodation",
        "Front Desk",
        "Restaurant",
        "Bar",
        "Laundry",
        "Housekeeping",
        "Inventory",
        "Finance",
        "Events/Hall",
        "Other Services"
      ],
      hallCount: 1,
      pendingExtensionRule: "Hold Keycard Until Reviewed",
      createdAt: `${twoDaysAgo}T08:00:00+01:00`
    }
  ];
  const extraStaff = [
    {
      id: "stf_md1",
      staffCode: "GLM-MD-01",
      name: "Chief Oladipo Adebayo",
      email: "md@gladmannhotel.ng",
      role: "Managing Director",
      department: "Finance",
      assignedUnit: "Finance & Accounts",
      salesPoint: "Front Desk",
      shiftAssignment: SHIFT_WINDOW_LABEL,
      branchId: "br_vi",
      assignedBranchIds: ["br_vi", "br_abj"],
      canReviewReports: true,
      mfaEnabled: true,
      mfaSecretEncrypted: encryptSensitive(generateMfaSecretHex()),
      active: true,
      passwordHash: defaultPass,
      passwordUpdatedAt: `${yesterday}T09:00:00+01:00`
    },
    {
      id: "stf_gm1",
      staffCode: "GLM-GM-01",
      name: "Amina Mohammed",
      email: "gm@gladmannhotel.ng",
      role: "General Manager",
      department: "Accommodation",
      assignedUnit: "Front Desk",
      salesPoint: "Front Desk",
      shiftAssignment: SHIFT_WINDOW_LABEL,
      branchId: "br_vi",
      assignedBranchIds: ["br_vi", "br_abj"],
      canReviewReports: true,
      mfaEnabled: true,
      mfaSecretEncrypted: encryptSensitive(generateMfaSecretHex()),
      active: true,
      passwordHash: defaultPass,
      passwordUpdatedAt: `${yesterday}T09:00:00+01:00`
    },
    {
      id: "stf_abj_sup1",
      staffCode: "GLM-SV-07",
      name: "Sadiq Bello",
      email: "frontdesk.abj@gladmannhotel.ng",
      role: "Supervisor",
      department: "Front Desk",
      supervisorUnit: "Front Desk & Rooms",
      assignedUnit: "Front Desk",
      salesPoint: "Front Desk",
      shiftAssignment: SHIFT_WINDOW_LABEL,
      branchId: "br_abj",
      mfaEnabled: true,
      mfaSecretEncrypted: encryptSensitive(generateMfaSecretHex()),
      active: true,
      passwordHash: defaultPass
    },
    {
      id: "stf_abj_rc1",
      staffCode: "GLM-RC-02",
      name: "Hauwa Musa",
      email: "reception.abj@gladmannhotel.ng",
      role: "Receptionist",
      department: "Front Desk",
      assignedUnit: "Front Desk",
      salesPoint: "Front Desk",
      shiftAssignment: SHIFT_WINDOW_LABEL,
      branchId: "br_abj",
      mfaEnabled: false,
      active: true,
      passwordHash: defaultPass
    },
    {
      id: "stf_abj_wt1",
      staffCode: "GLM-WT-02",
      name: "Damilola Fashola",
      email: "pos.abj@gladmannhotel.ng",
      role: "Waiter",
      department: "Restaurant",
      assignedUnit: "Main Restaurant",
      salesPoint: "Main Restaurant",
      shiftAssignment: SHIFT_WINDOW_LABEL,
      branchId: "br_abj",
      mfaEnabled: false,
      active: true,
      passwordHash: defaultPass
    },
    {
      id: "stf_sup_mnt",
      staffCode: "GLM-SV-08",
      name: "Engr. Tunde Bakare",
      email: "maintenance.sup@gladmannhotel.ng",
      role: "Supervisor",
      department: "Maintenance",
      supervisorUnit: "Maintenance & Utilities",
      assignedUnit: "Maintenance & Utilities",
      shiftAssignment: SHIFT_WINDOW_LABEL,
      branchId: "br_vi",
      mfaEnabled: true,
      mfaSecretEncrypted: encryptSensitive(generateMfaSecretHex()),
      active: true,
      passwordHash: defaultPass,
      passwordUpdatedAt: `${yesterday}T09:00:00+01:00`
    }
  ];
  const extraRooms = [
    {
      id: "rm_abj_101",
      branchId: "br_abj",
      roomNumber: "M-101",
      floor: 1,
      categoryId: "cat_deluxe",
      roomType: "Deluxe King",
      rateNgn: 145e3,
      description: "Maitama executive king suite with work lounge.",
      capacity: 2,
      amenities: ["King Bed", "High-Speed Wi-Fi", "RFID Keycard"],
      photoUrl: "/src/assets/images/room_deluxe_king_1794833977896.jpg",
      status: "Occupied",
      activeReservationId: "res_abj_1",
      activeFolioId: "fol_abj_1",
      activeRfidCardId: "rfid_abj_1",
      notes: "Corporate diplomat stay."
    },
    {
      id: "rm_abj_102",
      branchId: "br_abj",
      roomNumber: "M-102",
      floor: 1,
      categoryId: "cat_exec",
      roomType: "Executive Suite",
      rateNgn: 21e4,
      description: "Corner executive suite overlooking Maitama Hills.",
      capacity: 2,
      amenities: ["Separate Lounge", "Espresso Machine", "RFID Keycard"],
      photoUrl: "/src/assets/images/room_executive_suite_1794833977896.jpg",
      status: "Available",
      activeReservationId: null,
      activeFolioId: null,
      activeRfidCardId: null,
      notes: "Ready for walk-in or guest branch transfer."
    },
    {
      id: "rm_abj_201",
      branchId: "br_abj",
      roomNumber: "M-201",
      floor: 2,
      categoryId: "cat_pres",
      roomType: "Diplomatic Residence",
      rateNgn: 38e4,
      description: "Two-bedroom Abuja diplomatic floor suite.",
      capacity: 4,
      amenities: ["Private Conference Table", "VIP Concierge", "RFID Keycard"],
      photoUrl: "/src/assets/images/room_presidential_1794833977896.jpg",
      status: "Available",
      activeReservationId: null,
      activeFolioId: null,
      activeRfidCardId: null,
      notes: ""
    },
    // Extra VI rooms for 5-guest ABC Limited corporate block
    {
      id: "rm_401",
      branchId: "br_vi",
      roomNumber: "401",
      floor: 4,
      categoryId: "cat_deluxe",
      roomType: "Deluxe King",
      rateNgn: 165e3,
      description: "Corporate wing king room.",
      capacity: 2,
      amenities: ["King Bed", "High-Speed Wi-Fi", "RFID Keycard"],
      photoUrl: "/src/assets/images/room_deluxe_king_1794833977896.jpg",
      status: "Occupied",
      activeReservationId: "res_corp_1",
      activeFolioId: "fol_corp_1",
      activeRfidCardId: "rfid_corp_1",
      notes: "ABC Limited delegate 1"
    },
    {
      id: "rm_402",
      branchId: "br_vi",
      roomNumber: "402",
      floor: 4,
      categoryId: "cat_deluxe",
      roomType: "Deluxe King",
      rateNgn: 165e3,
      description: "Corporate wing king room.",
      capacity: 2,
      amenities: ["King Bed", "High-Speed Wi-Fi", "RFID Keycard"],
      photoUrl: "/src/assets/images/room_deluxe_king_1794833977896.jpg",
      status: "Occupied",
      activeReservationId: "res_corp_2",
      activeFolioId: "fol_corp_2",
      activeRfidCardId: "rfid_corp_2",
      notes: "ABC Limited delegate 2"
    },
    {
      id: "rm_403",
      branchId: "br_vi",
      roomNumber: "403",
      floor: 4,
      categoryId: "cat_deluxe",
      roomType: "Deluxe King",
      rateNgn: 165e3,
      description: "Corporate wing king room.",
      capacity: 2,
      amenities: ["King Bed", "High-Speed Wi-Fi", "RFID Keycard"],
      photoUrl: "/src/assets/images/room_deluxe_king_1794833977896.jpg",
      status: "Occupied",
      activeReservationId: "res_corp_3",
      activeFolioId: "fol_corp_3",
      activeRfidCardId: "rfid_corp_3",
      notes: "ABC Limited delegate 3"
    },
    {
      id: "rm_404",
      branchId: "br_vi",
      roomNumber: "404",
      floor: 4,
      categoryId: "cat_exec",
      roomType: "Executive Suite",
      rateNgn: 22e4,
      description: "Corporate wing executive suite.",
      capacity: 2,
      amenities: ["Separate Lounge", "High-Speed Wi-Fi", "RFID Keycard"],
      photoUrl: "/src/assets/images/room_executive_suite_1794833977896.jpg",
      status: "Occupied",
      activeReservationId: "res_corp_4",
      activeFolioId: "fol_corp_4",
      activeRfidCardId: "rfid_corp_4",
      notes: "ABC Limited delegate 4"
    },
    {
      id: "rm_405",
      branchId: "br_vi",
      roomNumber: "405",
      floor: 4,
      categoryId: "cat_exec",
      roomType: "Executive Suite",
      rateNgn: 22e4,
      description: "Corporate wing executive suite.",
      capacity: 2,
      amenities: ["Separate Lounge", "High-Speed Wi-Fi", "RFID Keycard"],
      photoUrl: "/src/assets/images/room_executive_suite_1794833977896.jpg",
      status: "Occupied",
      activeReservationId: "res_corp_5",
      activeFolioId: "fol_corp_5",
      activeRfidCardId: "rfid_corp_5",
      notes: "ABC Limited delegate 5"
    }
  ];
  const corporateAccounts = [
    {
      id: "corp_abc",
      accountNumber: "CORP-1001",
      branchId: "br_vi",
      organizationName: "ABC Limited",
      contactPerson: "Mrs. Funmi Akintola (Head of Admin)",
      contactEmail: "travel@abclimited.ng",
      contactPhone: "+234 803 555 0199",
      agreedRateDiscountPct: 10,
      creditLimitNgn: 5e6,
      paymentTerms: "Net 15",
      surchargeType: "Both",
      surchargePct: 5,
      surchargeFixedNgn: 25e3,
      surchargeNgn: 25e3,
      surchargeDescription: "5% Corporate Service Charge + \u20A625,000 Executive Shuttle Fee",
      surchargeUpdatedByName: "Adaobi Okafor",
      surchargeUpdatedAt: `${twoDaysAgo}T09:00:00+01:00`,
      status: "Active",
      notes: "Annual corporate retreat & 5-delegate accommodation contract.",
      createdByName: "Adaobi Okafor",
      createdAt: `${twoDaysAgo}T09:00:00+01:00`
    }
  ];
  const corpDelegates = [
    { idx: 1, rmId: "rm_401", rmNum: "401", name: "Engr. Babatunde Salami", rate: 148500, fnb: 32e3, lnd: 12e3 },
    { idx: 2, rmId: "rm_402", rmNum: "402", name: "Nkechi Okoli", rate: 148500, fnb: 24500, lnd: 8500 },
    { idx: 3, rmId: "rm_403", rmNum: "403", name: "Yusuf Abdullahi", rate: 148500, fnb: 19e3, lnd: 0 },
    { idx: 4, rmId: "rm_404", rmNum: "404", name: "Dr. Efe Omoregie", rate: 198e3, fnb: 41e3, lnd: 15e3 },
    { idx: 5, rmId: "rm_405", rmNum: "405", name: "Chidinma Nwosu", rate: 198e3, fnb: 27500, lnd: 9500 }
  ];
  const extraReservations = [
    {
      id: "res_abj_1",
      branchId: "br_abj",
      bookingRef: "GLM-ABJ-201",
      source: "front_desk",
      guestName: "Mallam Ibrahim Gusau",
      guestPhone: "+234 802 900 1122",
      guestEmail: "igusau@abujaventures.ng",
      idType: "National ID (NIN)",
      idNumber: maskSensitive("91827364551"),
      idNumberEncrypted: encryptSensitive("91827364551"),
      guestCount: 1,
      categoryId: "cat_deluxe",
      roomId: "rm_abj_101",
      roomNumber: "M-101",
      checkInDate: yesterday,
      checkOutDate: tomorrow,
      scheduledCheckOutAt: buildScheduledCheckOutIso(tomorrow),
      extensionStatus: "None",
      extensions: [],
      nights: 2,
      nightlyRateNgn: 145e3,
      roomSubtotalNgn: 29e4,
      discountNgn: 0,
      discountReason: "",
      depositNgn: 15e4,
      status: "Checked In",
      folioId: "fol_abj_1",
      createdAt: `${yesterday}T12:00:00+01:00`,
      checkedInAt: `${yesterday}T14:15:00+01:00`,
      checkedOutAt: null,
      createdByStaffId: "stf_abj_rc1",
      createdByName: "Hauwa Musa"
    }
  ];
  const extraFolios = [
    {
      id: "fol_abj_1",
      branchId: "br_abj",
      folioNumber: "FOL-ABJ-101",
      reservationId: "res_abj_1",
      roomId: "rm_abj_101",
      roomNumber: "M-101",
      guestName: "Mallam Ibrahim Gusau",
      guestPhone: "+234 802 900 1122",
      guestEmail: "igusau@abujaventures.ng",
      status: "Open",
      totalChargesNgn: 318e3,
      totalPaymentsNgn: 15e4,
      totalDiscountsNgn: 0,
      totalAdjustmentsNgn: 0,
      balanceNgn: 168e3,
      openedAt: `${yesterday}T14:15:00+01:00`,
      closedAt: null
    }
  ];
  const extraFolioEntries = [
    {
      id: "fe_abj_1",
      branchId: "br_abj",
      folioId: "fol_abj_1",
      entryType: "Charge",
      department: "Accommodation",
      salesPoint: "Front Desk",
      description: "Maitama Deluxe King (2 nights @ \u20A6145,000)",
      amountNgn: 29e4,
      paymentMethod: "N/A",
      transactionRef: "GLM-ABJ-201",
      staffId: "stf_abj_rc1",
      staffName: "Hauwa Musa",
      createdAt: `${yesterday}T14:15:00+01:00`
    },
    {
      id: "fe_abj_2",
      branchId: "br_abj",
      folioId: "fol_abj_1",
      entryType: "Payment",
      department: "Front Desk",
      salesPoint: "Front Desk",
      description: "Check-in deposit via POS Terminal",
      amountNgn: 15e4,
      paymentMethod: "POS",
      transactionRef: "TX-ABJ-901",
      staffId: "stf_abj_rc1",
      staffName: "Hauwa Musa",
      createdAt: `${yesterday}T14:16:00+01:00`
    },
    {
      id: "fe_abj_3",
      branchId: "br_abj",
      folioId: "fol_abj_1",
      entryType: "Charge",
      department: "Restaurant",
      salesPoint: "Main Restaurant",
      description: "Dinner Room Service (Maitama Grill Platter)",
      amountNgn: 28e3,
      paymentMethod: "Room Charge",
      transactionRef: "POS-ABJ-301",
      staffId: "stf_abj_wt1",
      staffName: "Damilola Fashola",
      createdAt: `${yesterday}T20:10:00+01:00`
    }
  ];
  const extraRfidCards = [
    {
      id: "rfid_abj_1",
      branchId: "br_abj",
      cardUid: "RFID-ABJ-4011",
      label: "Maitama Key M-101",
      roomId: "rm_abj_101",
      roomNumber: "M-101",
      reservationId: "res_abj_1",
      guestName: "Mallam Ibrahim Gusau",
      status: "Active",
      expiresAt: buildScheduledCheckOutIso(tomorrow),
      issuedAt: `${yesterday}T14:15:00+01:00`,
      revokedAt: null,
      issuedByName: "Hauwa Musa"
    }
  ];
  for (const d of corpDelegates) {
    const resId = `res_corp_${d.idx}`;
    const folId = `fol_corp_${d.idx}`;
    const cardId = `rfid_corp_${d.idx}`;
    const nights = 2;
    const roomSub = d.rate * nights;
    const totalCharges = roomSub + d.fnb + d.lnd + (d.idx === 1 ? 25e3 : 0);
    const deposit = d.idx <= 2 ? 15e4 : 0;
    extraReservations.push({
      id: resId,
      branchId: "br_vi",
      bookingRef: `GLM-CORP-${400 + d.idx}`,
      source: "front_desk",
      guestName: d.name,
      guestPhone: `+234 803 770 040${d.idx}`,
      guestEmail: `delegate${d.idx}@abclimited.ng`,
      idType: "Corporate Staff ID",
      idNumber: maskSensitive(`ABC-ID-009${d.idx}`),
      idNumberEncrypted: encryptSensitive(`ABC-ID-009${d.idx}`),
      guestCount: 1,
      categoryId: d.idx >= 4 ? "cat_exec" : "cat_deluxe",
      roomId: d.rmId,
      roomNumber: d.rmNum,
      checkInDate: yesterday,
      checkOutDate: tomorrow,
      scheduledCheckOutAt: buildScheduledCheckOutIso(tomorrow),
      extensionStatus: "None",
      extensions: [],
      corporateAccountId: "corp_abc",
      corporateAccountNumber: "CORP-1001",
      corporateOrganizationName: "ABC Limited",
      nights,
      nightlyRateNgn: d.rate,
      roomSubtotalNgn: roomSub,
      discountNgn: 0,
      discountReason: "Corporate 10% Agreed Rate Applied",
      depositNgn: deposit,
      status: "Checked In",
      folioId: folId,
      createdAt: `${yesterday}T11:00:00+01:00`,
      checkedInAt: `${yesterday}T14:00:00+01:00`,
      checkedOutAt: null,
      createdByStaffId: "stf_rec1",
      createdByName: "Chinedu Eze"
    });
    extraFolios.push({
      id: folId,
      branchId: "br_vi",
      folioNumber: `FOL-CORP-${400 + d.idx}`,
      reservationId: resId,
      roomId: d.rmId,
      roomNumber: d.rmNum,
      guestName: d.name,
      guestPhone: `+234 803 770 040${d.idx}`,
      guestEmail: `delegate${d.idx}@abclimited.ng`,
      corporateAccountId: "corp_abc",
      corporateAccountNumber: "CORP-1001",
      corporateOrganizationName: "ABC Limited",
      ...d.idx === 1 ? {
        surchargeType: "Fixed",
        surchargePct: 0,
        surchargeFixedNgn: 25e3,
        surchargeAmountNgn: 25e3,
        surchargeDescription: "Executive Airport Shuttle & Boardroom Catering Fee",
        surchargeUpdatedByName: "Adaobi Okafor",
        surchargeUpdatedAt: `${yesterday}T14:05:00+01:00`,
        surchargeAuditLog: [
          {
            id: "slog_seed_1",
            previousType: "None",
            previousPct: 0,
            previousFixedNgn: 0,
            newType: "Fixed",
            newPct: 0,
            newFixedNgn: 25e3,
            calculatedAmountNgn: 25e3,
            subtotalNgn: roomSub + d.fnb + d.lnd,
            note: "Initial corporate delegate shuttle & boardroom fee",
            actorStaffId: "stf_gm",
            actorName: "Adaobi Okafor",
            actorRole: "Super Administrator",
            createdAt: `${yesterday}T14:05:00+01:00`
          }
        ]
      } : {},
      status: "Open",
      totalChargesNgn: totalCharges,
      totalPaymentsNgn: deposit,
      totalDiscountsNgn: 0,
      totalAdjustmentsNgn: 0,
      balanceNgn: totalCharges - deposit,
      openedAt: `${yesterday}T14:00:00+01:00`,
      closedAt: null
    });
    extraFolioEntries.push({
      id: `fe_corp_rm_${d.idx}`,
      branchId: "br_vi",
      folioId: folId,
      entryType: "Charge",
      department: "Accommodation",
      salesPoint: "Front Desk",
      description: `Corporate Room Charge (${nights} nights @ \u20A6${d.rate.toLocaleString("en-NG")})`,
      amountNgn: roomSub,
      paymentMethod: "Corporate Account",
      transactionRef: `GLM-CORP-${400 + d.idx}`,
      staffId: "stf_rec1",
      staffName: "Chinedu Eze",
      createdAt: `${yesterday}T14:00:00+01:00`
    });
    if (d.fnb > 0) {
      extraFolioEntries.push({
        id: `fe_corp_fnb_${d.idx}`,
        branchId: "br_vi",
        folioId: folId,
        entryType: "Charge",
        department: "Restaurant",
        salesPoint: "Main Restaurant",
        description: `Delegate Dining & Refreshments (Rm ${d.rmNum})`,
        amountNgn: d.fnb,
        paymentMethod: "Room Charge",
        transactionRef: `POS-CORP-${400 + d.idx}`,
        staffId: "stf_wait1",
        staffName: "Toluwanimi Adeyemi",
        createdAt: `${yesterday}T20:30:00+01:00`
      });
    }
    if (d.lnd > 0) {
      extraFolioEntries.push({
        id: `fe_corp_lnd_${d.idx}`,
        branchId: "br_vi",
        folioId: folId,
        entryType: "Charge",
        department: "Laundry",
        salesPoint: "Laundry Desk",
        description: `Express Press & Suit Valet (Rm ${d.rmNum})`,
        amountNgn: d.lnd,
        paymentMethod: "Room Charge",
        transactionRef: `LND-CORP-${400 + d.idx}`,
        staffId: "stf_rec1",
        staffName: "Chinedu Eze",
        createdAt: `${today}T09:10:00+01:00`
      });
    }
    if (d.idx === 1) {
      extraFolioEntries.push({
        id: `fe_corp_sur_1`,
        branchId: "br_vi",
        folioId: folId,
        entryType: "Charge",
        department: "Other Services",
        salesPoint: "Front Desk",
        description: "Corporate Surcharge [Fixed \u20A625,000]: Executive Airport Shuttle & Boardroom Catering Fee",
        amountNgn: 25e3,
        paymentMethod: "Corporate Account",
        transactionRef: "CORP-1001-SUR",
        staffId: "stf_gm",
        staffName: "Adaobi Okafor",
        isCorporateSurcharge: true,
        surchargeMeta: {
          type: "Fixed",
          pct: 0,
          fixedNgn: 25e3,
          subtotalNgn: roomSub + d.fnb + d.lnd
        },
        createdAt: `${yesterday}T14:05:00+01:00`
      });
    }
    if (deposit > 0) {
      extraFolioEntries.push({
        id: `fe_corp_pay_${d.idx}`,
        branchId: "br_vi",
        folioId: folId,
        entryType: "Payment",
        department: "Front Desk",
        salesPoint: "Front Desk",
        description: "ABC Limited Corporate Group Advance Allocation",
        amountNgn: deposit,
        paymentMethod: "Corporate Account",
        transactionRef: "CORP-PAY-1001",
        corporatePaymentRef: "CORP-PAY-1001",
        staffId: "stf_rec1",
        staffName: "Chinedu Eze",
        createdAt: `${yesterday}T14:20:00+01:00`
      });
    }
    extraRfidCards.push({
      id: cardId,
      branchId: "br_vi",
      cardUid: `RFID-VI-400${d.idx}`,
      label: `Corporate Key ${d.rmNum}`,
      roomId: d.rmId,
      roomNumber: d.rmNum,
      reservationId: resId,
      guestName: d.name,
      status: "Active",
      expiresAt: buildScheduledCheckOutIso(tomorrow),
      issuedAt: `${yesterday}T14:00:00+01:00`,
      revokedAt: null,
      issuedByName: "Chinedu Eze"
    });
  }
  const threeDaysAgo = addDaysToDateString(today, -3);
  extraReservations.push(
    {
      id: "res_cl_credit",
      branchId: "br_vi",
      bookingRef: "GLM-CL-089",
      source: "online",
      guestName: "Barr. Obinna Nwankwo",
      guestPhone: "+234 805 441 9912",
      guestEmail: "obinna@nwankwolegal.ng",
      idType: "International Passport",
      idNumber: maskSensitive("A09887123"),
      idNumberEncrypted: encryptSensitive("A09887123"),
      guestCount: 1,
      categoryId: "cat_deluxe",
      roomId: "rm_102",
      roomNumber: "102",
      checkInDate: threeDaysAgo,
      checkOutDate: yesterday,
      scheduledCheckOutAt: buildScheduledCheckOutIso(yesterday),
      extensionStatus: "None",
      extensions: [],
      nights: 2,
      nightlyRateNgn: 165e3,
      roomSubtotalNgn: 33e4,
      discountNgn: 15e3,
      discountReason: "Loyalty early-bird credit",
      depositNgn: 4e5,
      status: "Checked Out",
      folioId: "fol_cl_credit",
      createdAt: `${threeDaysAgo}T11:00:00+01:00`,
      checkedInAt: `${threeDaysAgo}T14:05:00+01:00`,
      checkedOutAt: `${yesterday}T11:20:00+01:00`,
      createdByStaffId: "stf_rec1",
      createdByName: "Chinedu Eze"
    },
    {
      id: "res_cl_debit",
      branchId: "br_vi",
      bookingRef: "GLM-CL-090",
      source: "front_desk",
      guestName: "Engr. Kolawole Adeosun",
      guestPhone: "+234 809 300 4411",
      guestEmail: "k.adeosun@abclimited.ng",
      idType: "Corporate Staff ID",
      idNumber: maskSensitive("ABC-ID-0042"),
      idNumberEncrypted: encryptSensitive("ABC-ID-0042"),
      guestCount: 1,
      categoryId: "cat_exec",
      roomId: "rm_201",
      roomNumber: "201",
      checkInDate: threeDaysAgo,
      checkOutDate: yesterday,
      scheduledCheckOutAt: buildScheduledCheckOutIso(yesterday),
      extensionStatus: "None",
      extensions: [],
      corporateAccountId: "corp_abc",
      corporateAccountNumber: "CORP-1001",
      corporateOrganizationName: "ABC Limited",
      nights: 2,
      nightlyRateNgn: 198e3,
      roomSubtotalNgn: 396e3,
      discountNgn: 0,
      discountReason: "",
      depositNgn: 28e4,
      status: "Checked Out",
      folioId: "fol_cl_debit",
      createdAt: `${threeDaysAgo}T13:10:00+01:00`,
      checkedInAt: `${threeDaysAgo}T15:00:00+01:00`,
      checkedOutAt: `${yesterday}T13:05:00+01:00`,
      createdByStaffId: "stf_rec1",
      createdByName: "Chinedu Eze"
    }
  );
  extraFolios.push(
    {
      id: "fol_cl_credit",
      branchId: "br_vi",
      folioNumber: "FOL-CL-089",
      reservationId: "res_cl_credit",
      roomId: "rm_102",
      roomNumber: "102",
      guestName: "Barr. Obinna Nwankwo",
      guestPhone: "+234 805 441 9912",
      guestEmail: "obinna@nwankwolegal.ng",
      status: "Closed",
      totalChargesNgn: 37e4,
      totalPaymentsNgn: 4e5,
      totalDiscountsNgn: 15e3,
      totalAdjustmentsNgn: 0,
      balanceNgn: -45e3,
      openedAt: `${threeDaysAgo}T14:05:00+01:00`,
      closedAt: `${yesterday}T11:20:00+01:00`
    },
    {
      id: "fol_cl_debit",
      branchId: "br_vi",
      folioNumber: "FOL-CL-090",
      reservationId: "res_cl_debit",
      roomId: "rm_201",
      roomNumber: "201",
      guestName: "Engr. Kolawole Adeosun",
      guestPhone: "+234 809 300 4411",
      guestEmail: "k.adeosun@abclimited.ng",
      corporateAccountId: "corp_abc",
      corporateAccountNumber: "CORP-1001",
      corporateOrganizationName: "ABC Limited",
      surchargeType: "Both",
      surchargePct: 5,
      surchargeFixedNgn: 12e3,
      surchargeAmountNgn: 33500,
      surchargeDescription: "5% Corporate Service + \u20A612,000 Airport Drop",
      surchargeUpdatedByName: "Adaobi Okafor",
      surchargeUpdatedAt: `${yesterday}T12:40:00+01:00`,
      status: "Closed",
      totalChargesNgn: 463500,
      totalPaymentsNgn: 28e4,
      totalDiscountsNgn: 0,
      totalAdjustmentsNgn: 0,
      balanceNgn: 183500,
      openedAt: `${threeDaysAgo}T15:00:00+01:00`,
      closedAt: `${yesterday}T13:05:00+01:00`
    }
  );
  extraFolioEntries.push(
    {
      id: "fe_cl_c1",
      branchId: "br_vi",
      folioId: "fol_cl_credit",
      entryType: "Charge",
      department: "Accommodation",
      salesPoint: "Front Desk",
      description: "Deluxe King (2 nights @ \u20A6165,000)",
      amountNgn: 33e4,
      paymentMethod: "N/A",
      transactionRef: "GLM-CL-089",
      staffId: "stf_rec1",
      staffName: "Chinedu Eze",
      createdAt: `${threeDaysAgo}T14:05:00+01:00`
    },
    {
      id: "fe_cl_c2",
      branchId: "br_vi",
      folioId: "fol_cl_credit",
      entryType: "Charge",
      department: "Restaurant",
      salesPoint: "Main Restaurant",
      description: "Pepper Soup & Grilled Fish Dinner",
      amountNgn: 4e4,
      paymentMethod: "Room Charge",
      transactionRef: "POS-CL-891",
      staffId: "stf_wait1",
      staffName: "Toluwanimi Adeyemi",
      createdAt: `${twoDaysAgo}T20:15:00+01:00`
    },
    {
      id: "fe_cl_c3",
      branchId: "br_vi",
      folioId: "fol_cl_credit",
      entryType: "Discount",
      department: "Front Desk",
      salesPoint: "Front Desk",
      description: "Early-bird reservation loyalty discount",
      amountNgn: 15e3,
      paymentMethod: "N/A",
      transactionRef: "DSC-CL-089",
      staffId: "stf_fin1",
      staffName: "Folake Balogun",
      createdAt: `${yesterday}T10:50:00+01:00`
    },
    {
      id: "fe_cl_c4",
      branchId: "br_vi",
      folioId: "fol_cl_credit",
      entryType: "Payment",
      department: "Front Desk",
      salesPoint: "Front Desk",
      description: "Advance Deposit via Bank Transfer (Unused credit remaining)",
      amountNgn: 4e5,
      paymentMethod: "Bank Transfer",
      transactionRef: "TX-CL-8901",
      staffId: "stf_rec1",
      staffName: "Chinedu Eze",
      createdAt: `${threeDaysAgo}T14:10:00+01:00`
    },
    {
      id: "fe_cl_d1",
      branchId: "br_vi",
      folioId: "fol_cl_debit",
      entryType: "Charge",
      department: "Accommodation",
      salesPoint: "Front Desk",
      description: "Executive Suite (2 nights @ \u20A6198,000)",
      amountNgn: 396e3,
      paymentMethod: "Corporate Account",
      transactionRef: "GLM-CL-090",
      staffId: "stf_rec1",
      staffName: "Chinedu Eze",
      createdAt: `${threeDaysAgo}T15:00:00+01:00`
    },
    {
      id: "fe_cl_d2",
      branchId: "br_vi",
      folioId: "fol_cl_debit",
      entryType: "Charge",
      department: "Laundry",
      salesPoint: "Laundry Desk",
      description: "Dry Clean Agbada & Executive Shirts",
      amountNgn: 34e3,
      paymentMethod: "Room Charge",
      transactionRef: "LND-CL-902",
      staffId: "stf_lnd1",
      staffName: "Bamidele Yusuf",
      createdAt: `${twoDaysAgo}T18:00:00+01:00`
    },
    {
      id: "fe_cl_d3",
      branchId: "br_vi",
      folioId: "fol_cl_debit",
      entryType: "Charge",
      department: "Other Services",
      salesPoint: "Front Desk",
      description: "Corporate Surcharge [Both: 5% (\u20A621,500) + Fixed \u20A612,000]: 5% Corporate Service + \u20A612,000 Airport Drop",
      amountNgn: 33500,
      paymentMethod: "Corporate Account",
      transactionRef: "CORP-SUR-090",
      staffId: "stf_gm",
      staffName: "Adaobi Okafor",
      isCorporateSurcharge: true,
      surchargeMeta: {
        type: "Both",
        pct: 5,
        fixedNgn: 12e3,
        subtotalNgn: 43e4
      },
      createdAt: `${yesterday}T12:40:00+01:00`
    },
    {
      id: "fe_cl_d4",
      branchId: "br_vi",
      folioId: "fol_cl_debit",
      entryType: "Payment",
      department: "Front Desk",
      salesPoint: "Front Desk",
      description: "Partial settlement at checkout (POS Terminal)",
      amountNgn: 28e4,
      paymentMethod: "POS",
      transactionRef: "TX-CL-9004",
      staffId: "stf_rec1",
      staffName: "Chinedu Eze",
      createdAt: `${yesterday}T13:00:00+01:00`
    }
  );
  const corporatePayments = [
    {
      id: "cpay_1",
      paymentRef: "CORP-PAY-1001",
      branchId: "br_vi",
      corporateAccountId: "corp_abc",
      corporateAccountNumber: "CORP-1001",
      organizationName: "ABC Limited",
      totalAmountNgn: 3e5,
      paymentMethod: "Bank Transfer",
      referenceNote: "Initial 50% group advance transfer from ABC Limited Zenith Bank",
      allocations: [
        {
          folioId: "fol_corp_1",
          folioNumber: "FOL-CORP-401",
          guestName: "Engr. Babatunde Salami",
          roomNumber: "401",
          allocatedNgn: 15e4
        },
        {
          folioId: "fol_corp_2",
          folioNumber: "FOL-CORP-402",
          guestName: "Nkechi Okoli",
          roomNumber: "402",
          allocatedNgn: 15e4
        }
      ],
      postedByStaffId: "stf_rec1",
      postedByName: "Chinedu Eze",
      createdAt: `${yesterday}T14:20:00+01:00`
    }
  ];
  const halls = [
    {
      id: "hall_vi_grand",
      branchId: "br_vi",
      name: "Victoria Grand Ballroom",
      capacity: 350,
      hourlyRateNgn: 18e4,
      dailyRateNgn: 12e5,
      amenities: ["4K LED Wall", "Line Array Audio", "VIP Green Room", "Dual Chiller AC"],
      status: "Available"
    },
    {
      id: "hall_vi_board",
      branchId: "br_vi",
      name: "Eko Executive Boardroom",
      capacity: 40,
      hourlyRateNgn: 65e3,
      dailyRateNgn: 42e4,
      amenities: ["Video Conferencing", "Acoustic Glass", "Espresso Bar"],
      status: "Available"
    },
    {
      id: "hall_abj_diplomat",
      branchId: "br_abj",
      name: "Maitama Diplomatic Pavilion",
      capacity: 180,
      hourlyRateNgn: 14e4,
      dailyRateNgn: 92e4,
      amenities: ["Simultaneous Translation Booth", "VIP Reception", "Stage Lighting"],
      status: "Available"
    }
  ];
  const eventBookings = [
    {
      id: "evt_1",
      eventRef: "EVT-2611-01",
      branchId: "br_vi",
      hallId: "hall_vi_grand",
      hallName: "Victoria Grand Ballroom",
      hallCapacity: 350,
      clientName: "Dr. Mrs. Oluremi Peters",
      clientPhone: "+234 809 221 8844",
      clientEmail: "events@finbridge.ng",
      organizationName: "FinBridge Capital PLC",
      eventType: "Annual General Summit & Gala Dinner",
      eventDate: inThreeDays,
      startTime: "09:00",
      endTime: "20:00",
      durationHours: 11,
      guestCount: 220,
      status: "Deposit Paid",
      serviceLines: [
        {
          id: "esl_1",
          category: "Hall Rental",
          department: "Events/Hall",
          description: "Victoria Grand Ballroom Full-Day Charter",
          amountNgn: 12e5,
          paidNgn: 6e5
        },
        {
          id: "esl_2",
          category: "Food & Catering",
          department: "Restaurant",
          description: "220-Guest 3-Course Banquet & Tea Breaks",
          amountNgn: 165e4,
          paidNgn: 5e5
        },
        {
          id: "esl_3",
          category: "Drinks & Beverages",
          department: "Bar",
          description: "Open Mocktail, Wine & Premium Spirits Package",
          amountNgn: 55e4,
          paidNgn: 15e4
        }
      ],
      totalCostNgn: 34e5,
      amountPaidNgn: 125e4,
      outstandingBalanceNgn: 215e4,
      payments: [
        {
          id: "evpay_1",
          receiptRef: "EVT-RCP-101",
          amountNgn: 125e4,
          paymentMethod: "Bank Transfer",
          allocations: [
            { serviceLineId: "esl_1", category: "Hall Rental", department: "Events/Hall", amountNgn: 6e5 },
            { serviceLineId: "esl_2", category: "Food & Catering", department: "Restaurant", amountNgn: 5e5 },
            { serviceLineId: "esl_3", category: "Drinks & Beverages", department: "Bar", amountNgn: 15e4 }
          ],
          staffId: "stf_sup_fd",
          staffName: "Uchechi Eze",
          createdAt: `${yesterday}T15:30:00+01:00`
        }
      ],
      notes: "Stage setup begins 06:30 WAT on event morning.",
      createdByStaffId: "stf_sup_fd",
      createdByName: "Uchechi Eze",
      createdAt: `${yesterday}T14:00:00+01:00`
    }
  ];
  const damagedStockReports = [
    {
      id: "dmg_1",
      reportRef: "DMG-2611-01",
      branchId: "br_vi",
      itemId: "inv_water",
      itemName: "Eva Table Water (75cl Case)",
      sku: "SKU-BAR-01",
      category: "Damaged",
      quantity: 3,
      unit: "cases",
      location: "Central Store",
      department: "Bar",
      dateIdentified: today,
      reason: "Forklift pallet puncture cracked 3 cases during morning offloading.",
      reportedByStaffId: "stf_inv1",
      reportedByName: "Ibrahim Danjuma",
      evidenceName: "pallet_damage_inspection.jpg",
      evidenceDataUrl: "",
      estimatedValueNgn: 13500,
      status: "Pending Audit Approval",
      reviewedByStaffId: null,
      reviewedByName: null,
      reviewNote: "",
      rejectionReason: "",
      createdAt: `${today}T08:40:00+01:00`,
      resolvedAt: null
    },
    {
      id: "dmg_2",
      reportRef: "DMG-2611-02",
      branchId: "br_vi",
      itemId: "inv_hennessy",
      itemName: "Hennessy VSOP (70cl)",
      sku: "SKU-BAR-02",
      category: "Damaged",
      quantity: 1,
      unit: "bottles",
      location: "Department",
      department: "Bar",
      dateIdentified: yesterday,
      reason: "Bottle seal fractured and shattered during Sky Lounge bar restock.",
      reportedByStaffId: "stf_cc1",
      reportedByName: "Kikelomo Adesina",
      evidenceName: "sky_lounge_breakage_note.txt",
      evidenceDataUrl: "",
      estimatedValueNgn: 68e3,
      status: "Approved & Written Off",
      reviewedByStaffId: "stf_aud1",
      reviewedByName: "Chukwudi Nnamdi",
      reviewNote: "Verified broken neck seal against CCTV log; approved store write-off.",
      rejectionReason: "",
      createdAt: `${yesterday}T17:15:00+01:00`,
      resolvedAt: `${yesterday}T19:05:00+01:00`
    }
  ];
  const marketLists = [
    {
      id: "mkt_1",
      listRef: "MKT-2611-01",
      branchId: "br_vi",
      title: "Daily Kitchen Perishables & Bar Restock Market List",
      department: "Restaurant",
      listDate: today,
      items: [
        {
          itemName: "Ofada Rice & Sauce Pack (Portions)",
          inventoryItemId: "inv_rice",
          unit: "portions",
          qty: 40,
          marketPriceNgn: 2400,
          actualPaidPriceNgn: 2500,
          supplierName: "Eko Agro Wholesale Ltd"
        },
        {
          itemName: "Fresh Atlantic Croaker & Prawns",
          inventoryItemId: "inv_seafood",
          unit: "kg",
          qty: 18,
          marketPriceNgn: 11e3,
          actualPaidPriceNgn: 11200,
          supplierName: "Makoko Fresh Catch Co."
        }
      ],
      totalEstimatedNgn: 294e3,
      totalActualNgn: 301600,
      varianceNgn: 7600,
      status: "Verified by Cost Control",
      createdByName: "Ibrahim Danjuma",
      verifiedByName: "Kikelomo Adesina",
      createdAt: `${today}T07:50:00+01:00`
    }
  ];
  const extraInventoryItems = [
    {
      id: "inv_abj_water",
      branchId: "br_abj",
      sku: "ABJ-BAR-01",
      name: "Maitama Bottled Water (75cl Case)",
      department: "Bar",
      category: "Beverages",
      unit: "cases",
      storeStock: 42,
      departmentStock: 12,
      currentStock: 42,
      reorderLevel: 10,
      departmentReorderLevel: 4,
      unitCostNgn: 4500
    },
    {
      id: "inv_abj_rice",
      branchId: "br_abj",
      sku: "ABJ-KIT-01",
      name: "Abuja Basmati & Spices Pack",
      department: "Restaurant",
      category: "Dry Store & Grains",
      unit: "portions",
      storeStock: 60,
      departmentStock: 18,
      currentStock: 60,
      reorderLevel: 15,
      departmentReorderLevel: 6,
      unitCostNgn: 2800
    }
  ];
  const extraPosTerminals = [
    {
      id: "term_abj_1",
      branchId: "br_abj",
      terminalId: "ABJ-FD-01",
      label: "Maitama Front Desk POS",
      provider: "Paystack Terminal",
      salesPoint: "Front Desk",
      status: "Online",
      settledCountToday: 3,
      settledVolumeTodayNgn: 245e3,
      lastBatchAt: `${today}T09:10:00+01:00`
    },
    {
      id: "term_abj_2",
      branchId: "br_abj",
      terminalId: "ABJ-RST-01",
      label: "Maitama Dining POS",
      provider: "Moniepoint POS",
      salesPoint: "Main Restaurant",
      status: "Online",
      settledCountToday: 5,
      settledVolumeTodayNgn: 112e3,
      lastBatchAt: `${today}T10:25:00+01:00`
    }
  ];
  const extraPosOrders = [
    {
      id: "pos_abj_1",
      branchId: "br_abj",
      orderRef: "POS-ABJ-301",
      department: "Restaurant",
      salesPoint: "Main Restaurant",
      tableOrRoom: "Room M-101",
      folioId: "fol_abj_1",
      roomNumber: "M-101",
      guestName: "Mallam Ibrahim Gusau",
      items: [
        {
          itemId: "menu_grill",
          name: "Maitama Charcoal Grill Platter",
          qty: 1,
          unitPriceNgn: 28e3,
          lineTotalNgn: 28e3
        }
      ],
      subtotalNgn: 28e3,
      discountNgn: 0,
      totalNgn: 28e3,
      paymentMethod: "Room Charge",
      folioChargeStatus: "Posted to Folio",
      status: "Settled",
      staffId: "stf_abj_wt1",
      staffName: "Damilola Fashola",
      createdAt: `${yesterday}T20:10:00+01:00`,
      settledAt: `${yesterday}T20:15:00+01:00`
    }
  ];
  const extraLedgerTransactions = [
    {
      id: "tx_abj_1",
      branchId: "br_abj",
      txRef: "TX-ABJ-901",
      dateLagos: yesterday,
      department: "Accommodation",
      salesPoint: "Front Desk",
      txType: "Revenue",
      paymentMethod: "POS",
      amountNgn: 15e4,
      description: "Maitama M-101 Check-in Deposit",
      folioId: "fol_abj_1",
      reservationId: "res_abj_1",
      staffId: "stf_abj_rc1",
      staffName: "Hauwa Musa",
      createdAt: `${yesterday}T14:16:00+01:00`
    },
    {
      id: "tx_abj_2",
      branchId: "br_abj",
      txRef: "TX-ABJ-902",
      dateLagos: today,
      department: "Restaurant",
      salesPoint: "Main Restaurant",
      txType: "Revenue",
      paymentMethod: "POS",
      amountNgn: 64e3,
      description: "Maitama Executive Breakfast & Lunch Settlement",
      folioId: null,
      reservationId: null,
      staffId: "stf_abj_wt1",
      staffName: "Damilola Fashola",
      createdAt: `${today}T10:30:00+01:00`
    },
    // Event revenue allocations (posted once per department, zero duplication)
    {
      id: "tx_evt_1",
      branchId: "br_vi",
      txRef: "EVT-RCP-101-H",
      dateLagos: yesterday,
      department: "Events/Hall",
      salesPoint: "Events & Hall",
      txType: "Revenue",
      paymentMethod: "Bank Transfer",
      amountNgn: 6e5,
      description: "FinBridge Gala Deposit \u2014 Hall Rental Allocation (EVT-2611-01)",
      folioId: null,
      reservationId: null,
      sourceEventId: "evt_1",
      staffId: "stf_sup_fd",
      staffName: "Uchechi Eze",
      createdAt: `${yesterday}T15:30:00+01:00`
    },
    {
      id: "tx_evt_2",
      branchId: "br_vi",
      txRef: "EVT-RCP-101-R",
      dateLagos: yesterday,
      department: "Restaurant",
      salesPoint: "Events & Hall",
      txType: "Revenue",
      paymentMethod: "Bank Transfer",
      amountNgn: 5e5,
      description: "FinBridge Gala Deposit \u2014 Food & Catering Allocation (EVT-2611-01)",
      folioId: null,
      reservationId: null,
      sourceEventId: "evt_1",
      staffId: "stf_sup_fd",
      staffName: "Uchechi Eze",
      createdAt: `${yesterday}T15:30:00+01:00`
    },
    {
      id: "tx_evt_3",
      branchId: "br_vi",
      txRef: "EVT-RCP-101-B",
      dateLagos: yesterday,
      department: "Bar",
      salesPoint: "Events & Hall",
      txType: "Revenue",
      paymentMethod: "Bank Transfer",
      amountNgn: 15e4,
      description: "FinBridge Gala Deposit \u2014 Drinks & Beverages Allocation (EVT-2611-01)",
      folioId: null,
      reservationId: null,
      sourceEventId: "evt_1",
      staffId: "stf_sup_fd",
      staffName: "Uchechi Eze",
      createdAt: `${yesterday}T15:30:00+01:00`
    }
  ];
  const extraShiftReports = [
    {
      id: "shf_abj_1",
      branchId: "br_abj",
      shiftRef: "SHF-ABJ-01",
      staffId: "stf_abj_wt1",
      staffName: "Damilola Fashola",
      department: "Restaurant",
      salesPoint: "Main Restaurant",
      shiftDate: today,
      shiftType: "Morning",
      status: "Open",
      expectedCashNgn: 0,
      expectedPosNgn: 64e3,
      expectedTransferNgn: 0,
      expectedFolioNgn: 28e3,
      expectedCorporateNgn: 0,
      expectedOtherNgn: 0,
      declaredCashNgn: 0,
      declaredPosNgn: 64e3,
      declaredTransferNgn: 0,
      varianceNgn: 0,
      notes: "Maitama morning service active.",
      openedAt: `${today}T07:30:00+01:00`,
      submittedAt: null
    }
  ];
  const branchTransfers = [
    {
      id: "trf_1",
      transferRef: "TRF-2611-01",
      transferType: "Staff",
      subjectId: "stf_abj_rc1",
      subjectName: "Hauwa Musa",
      fromBranchId: "br_vi",
      fromBranchName: "Gladmann Hotel Victoria Island (Flagship)",
      toBranchId: "br_abj",
      toBranchName: "Gladmann Hotel Maitama Executive Annex",
      effectiveDate: twoDaysAgo,
      reason: "Assigned to lead Maitama Annex Front Desk launch desk.",
      status: "Approved & Completed",
      initiatedByStaffId: "stf_sup_fd",
      initiatedByName: "Uchechi Eze",
      approvedByStaffId: "stf_sup_fd",
      approvedByName: "Uchechi Eze",
      createdAt: `${twoDaysAgo}T09:00:00+01:00`,
      resolvedAt: `${twoDaysAgo}T09:15:00+01:00`
    }
  ];
  const executiveReviews = [
    {
      id: "exr_1",
      reviewRef: "EXR-2611-01",
      executiveStaffId: "stf_md1",
      executiveName: "Chief Oladipo Adebayo",
      executiveRole: "Managing Director",
      branchId: "br_vi",
      branchName: "Gladmann Hotel Victoria Island (Flagship)",
      reportScope: "Weekly Revenue & Corporate Receivables Summary",
      decision: "Acknowledged",
      comment: "Strong FinBridge gala deposit and ABC Limited corporate occupancy; monitor F&B food cost margins.",
      createdAt: `${yesterday}T18:00:00+01:00`
    }
  ];
  const securityAuditTrails = [
    {
      id: "saud_1",
      auditRef: "SEC-2611-01",
      actorStaffId: "stf_gm",
      actorName: "Adaobi Okafor",
      actorRole: "Super Administrator",
      branchId: "br_vi",
      action: "Multi-Branch & Security Baseline Enforced",
      resourceType: "SecurityPolicy",
      resourceId: "pol_default",
      summary: "Enabled MFA for privileged roles, AES-256-GCM field encryption, and 2:00 PM automated RFID checkout.",
      ipAddress: "10.24.0.10",
      createdAt: `${yesterday}T08:00:00+01:00`
    },
    {
      id: "saud_2",
      auditRef: "SEC-2611-02",
      actorStaffId: "stf_aud1",
      actorName: "Chukwudi Nnamdi",
      actorRole: "Auditor",
      branchId: "br_vi",
      action: "Damaged Stock Write-Off Approved",
      resourceType: "DamagedStockReport",
      resourceId: "dmg_2",
      summary: "Approved write-off DMG-2611-02 (1 bottle Hennessy VSOP, \u20A668,000) after verifying breakage evidence.",
      ipAddress: "10.24.0.18",
      createdAt: `${yesterday}T19:05:00+01:00`
    }
  ];
  const sessions = [];
  const loginAttempts = [
    {
      id: "lga_1",
      email: "md@gladmannhotel.ng",
      staffId: "stf_md1",
      staffName: "Chief Oladipo Adebayo",
      success: true,
      mfaStage: "Complete",
      reason: "Password + MFA verified",
      ipAddress: "102.89.32.14",
      deviceLabel: "Chrome on macOS",
      createdAt: `${yesterday}T17:55:00+01:00`
    }
  ];
  const backups = [];
  const purchaseRequests = [
    {
      id: "pr_1",
      prRef: "PR-2611-01",
      branchId: "br_vi",
      itemId: "inv_3",
      itemName: "Glenfiddich 18YO Single Malt",
      sku: "BAR-SPR-03",
      unit: "bottles",
      department: "Bar",
      quantity: 12,
      estimatedUnitCostNgn: 15e4,
      estimatedTotalNgn: 18e5,
      supplierName: "Vintages & Spirits Nigeria Ltd",
      reason: "Sky Lounge weekend VIP stock replenishment below reorder threshold.",
      dateNeeded: tomorrow,
      requestedByStaffId: "stf_inv1",
      requestedByName: "Ibrahim Danjuma",
      status: "Pending",
      currentStage: "Auditor",
      auditTrail: [
        {
          id: "prat_1",
          stage: "Auditor",
          action: "Submitted",
          actorStaffId: "stf_inv1",
          actorName: "Ibrahim Danjuma",
          actorRole: "Inventory",
          comment: "Submitted purchase request for Bar VIP stock.",
          createdAt: `${today}T08:15:00+01:00`
        }
      ],
      createdAt: `${today}T08:15:00+01:00`,
      updatedAt: `${today}T08:15:00+01:00`
    },
    {
      id: "pr_2",
      prRef: "PR-2611-02",
      branchId: "br_vi",
      itemId: "inv_1",
      itemName: "Prime Nigerian Beef Tenderloin",
      sku: "KIT-PRO-01",
      unit: "kg",
      department: "Restaurant",
      quantity: 35,
      estimatedUnitCostNgn: 11500,
      estimatedTotalNgn: 402500,
      supplierName: "Lagos Prime Meats Ltd",
      reason: "FinBridge Gala banquet catering & Main Restaurant weekend prep.",
      dateNeeded: tomorrow,
      requestedByStaffId: "stf_inv1",
      requestedByName: "Ibrahim Danjuma",
      status: "Partially Approved",
      currentStage: "Cost Control",
      auditTrail: [
        {
          id: "prat_2",
          stage: "Auditor",
          action: "Submitted",
          actorStaffId: "stf_inv1",
          actorName: "Ibrahim Danjuma",
          actorRole: "Inventory",
          comment: "Requested 35kg tenderloin for banquet order EVT-2611-01.",
          createdAt: `${yesterday}T16:10:00+01:00`
        },
        {
          id: "prat_3",
          stage: "Auditor",
          action: "Approved",
          actorStaffId: "stf_aud1",
          actorName: "Chukwudi Nnamdi",
          actorRole: "Auditor",
          comment: "Quantity reconciled with FinBridge 220-pax menu sheet.",
          createdAt: `${today}T08:45:00+01:00`
        }
      ],
      createdAt: `${yesterday}T16:10:00+01:00`,
      updatedAt: `${today}T08:45:00+01:00`
    },
    {
      id: "pr_3",
      prRef: "PR-2611-03",
      branchId: "br_vi",
      itemId: "inv_5",
      itemName: "Ariel Industrial Detergent (20kg)",
      sku: "LND-CHM-01",
      unit: "drums",
      department: "Laundry",
      quantity: 6,
      estimatedUnitCostNgn: 42e3,
      estimatedTotalNgn: 252e3,
      supplierName: "CleanPro Commercial Supplies",
      reason: "Monthly Laundry & Housekeeping chemical restock.",
      dateNeeded: today,
      requestedByStaffId: "stf_inv1",
      requestedByName: "Ibrahim Danjuma",
      status: "Approved",
      currentStage: "Completed",
      auditTrail: [
        {
          id: "prat_4",
          stage: "Auditor",
          action: "Submitted",
          actorStaffId: "stf_inv1",
          actorName: "Ibrahim Danjuma",
          actorRole: "Inventory",
          comment: "Routine monthly restock requisition.",
          createdAt: `${twoDaysAgo}T09:00:00+01:00`
        },
        {
          id: "prat_5",
          stage: "Auditor",
          action: "Approved",
          actorStaffId: "stf_aud1",
          actorName: "Chukwudi Nnamdi",
          actorRole: "Auditor",
          comment: "Stock balance verified low in Central Store.",
          createdAt: `${twoDaysAgo}T11:15:00+01:00`
        },
        {
          id: "prat_6",
          stage: "Cost Control",
          action: "Approved",
          actorStaffId: "stf_cc1",
          actorName: "Kikelomo Adesina",
          actorRole: "Cost Control",
          comment: "Unit price matches contracted vendor rate.",
          createdAt: `${twoDaysAgo}T14:20:00+01:00`
        },
        {
          id: "prat_7",
          stage: "Admin-Finance",
          action: "Approved",
          actorStaffId: "stf_fin1",
          actorName: "Folake Balogun",
          actorRole: "Administrator",
          comment: "Budget allocation cleared under Laundry consumables.",
          createdAt: `${yesterday}T09:30:00+01:00`
        },
        {
          id: "prat_8",
          stage: "General Manager",
          action: "Approved",
          actorStaffId: "stf_gm1",
          actorName: "Amina Mohammed",
          actorRole: "General Manager",
          comment: "Approved for immediate procurement and store receiving.",
          createdAt: `${yesterday}T12:10:00+01:00`
        }
      ],
      createdAt: `${twoDaysAgo}T09:00:00+01:00`,
      updatedAt: `${yesterday}T12:10:00+01:00`
    }
  ];
  const notifications = [
    {
      id: "ntf_1",
      notifRef: "NTF-2611-01",
      branchId: "br_vi",
      category: "Purchase Request",
      title: "Purchase Request PR-2611-01 Awaiting Auditor Review",
      message: "Ibrahim Danjuma requested 12 bottles of Glenfiddich 18YO Single Malt (\u20A61,800,000).",
      targetRoles: ["Auditor"],
      targetDepartment: "Inventory",
      targetTab: "inventory",
      resourceType: "PurchaseRequest",
      resourceId: "pr_1",
      readByStaffIds: [],
      createdAt: `${today}T08:15:00+01:00`
    },
    {
      id: "ntf_2",
      notifRef: "NTF-2611-02",
      branchId: "br_vi",
      category: "Purchase Request",
      title: "PR-2611-02 Cleared Auditor \u2014 Cost Control Review Needed",
      message: "35 kg Prime Nigerian Beef Tenderloin (\u20A6402,500) is ready for Cost Control approval.",
      targetRoles: ["Cost Control"],
      targetDepartment: "Inventory",
      targetTab: "inventory",
      resourceType: "PurchaseRequest",
      resourceId: "pr_2",
      readByStaffIds: [],
      createdAt: `${today}T08:45:00+01:00`
    },
    {
      id: "ntf_3",
      notifRef: "NTF-2611-03",
      branchId: "br_vi",
      category: "Purchase Request",
      title: "PR-2611-03 Fully Approved \u2014 Ready for PO / Store Receiving",
      message: "6 drums Ariel Industrial Detergent approved by GM. Ready to convert to PO or receive into Central Store.",
      targetRoles: ["Inventory", "Supervisor", "Administrator", "Super Administrator"],
      targetDepartment: "Inventory",
      targetTab: "inventory",
      resourceType: "PurchaseRequest",
      resourceId: "pr_3",
      readByStaffIds: [],
      createdAt: `${yesterday}T12:10:00+01:00`
    },
    {
      id: "ntf_mnt_1",
      notifRef: "NTF-2611-04",
      branchId: "br_vi",
      category: "Maintenance",
      title: "Maintenance Purchase MPR-2611-01 Awaiting Auditor Review",
      message: "Engr. Tunde Bakare requested 3,000 Liters Diesel Bulk (\u20A63,540,000) for standby power.",
      targetRoles: ["Auditor"],
      targetDepartment: "Maintenance",
      targetTab: "maintenance",
      resourceType: "MaintenancePurchaseRequest",
      resourceId: "mpr_1",
      readByStaffIds: [],
      createdAt: `${today}T08:30:00+01:00`
    },
    {
      id: "ntf_mnt_2",
      notifRef: "NTF-2611-05",
      branchId: "br_vi",
      category: "Maintenance",
      title: "MPR-2611-02 Cleared Auditor \u2014 Forwarded to General Manager",
      message: "300 kg Bulk Cooking Gas refill (\u20A6375,000) reviewed by Auditor; awaiting GM authorization.",
      targetRoles: ["General Manager"],
      targetDepartment: "Maintenance",
      targetTab: "maintenance",
      resourceType: "MaintenancePurchaseRequest",
      resourceId: "mpr_2",
      readByStaffIds: [],
      createdAt: `${today}T09:10:00+01:00`
    },
    {
      id: "ntf_mnt_3",
      notifRef: "NTF-2611-06",
      branchId: "br_vi",
      category: "Maintenance",
      title: "MPR-2611-03 Approved by GM \u2014 Forwarded to Accountant",
      message: "Chiller Capacitor & R410A Refrigerant (\u20A6380,000) cleared Auditor & GM; awaiting Accountant approval.",
      targetRoles: ["Administrator", "Supervisor"],
      targetDepartment: "Maintenance",
      targetTab: "maintenance",
      resourceType: "MaintenancePurchaseRequest",
      resourceId: "mpr_3",
      readByStaffIds: [],
      createdAt: `${today}T09:40:00+01:00`
    }
  ];
  const utilityLogs = [
    {
      id: "utl_1",
      logRef: "UTL-2611-01",
      branchId: "br_vi",
      category: "Electricity",
      entryType: "Reading",
      logDate: yesterday,
      unit: "kWh",
      meterOrTankLabel: "EKEDC Grid + Main Sub-Meter",
      openingReading: 41820,
      closingReading: 42380,
      quantityDelta: 560,
      unitCostNgn: 215,
      totalCostNgn: 120400,
      supplierOrSource: "EKEDC Commercial Feeder B",
      invoiceOrMeterRef: "MTR-VI-42380",
      notes: "24h hospitality load across main building and chiller plant.",
      recordedByStaffId: "stf_sup_mnt",
      recordedByName: "Engr. Tunde Bakare",
      auditorVerified: true,
      auditorVerifiedByName: "Chukwudi Nnamdi",
      auditorVerifiedAt: `${today}T07:55:00+01:00`,
      auditorNote: "Verified against EKEDC AMR meter portal.",
      createdAt: `${yesterday}T23:30:00+01:00`
    },
    {
      id: "utl_2",
      logRef: "UTL-2611-02",
      branchId: "br_vi",
      category: "Cooking Gas",
      entryType: "Receipt",
      logDate: twoDaysAgo,
      unit: "kg",
      meterOrTankLabel: "Main Kitchen Bulk LPG Skid",
      openingReading: 120,
      closingReading: 370,
      quantityDelta: 250,
      unitCostNgn: 1250,
      totalCostNgn: 312500,
      supplierOrSource: "Lagos CleanGas Energy Ltd",
      invoiceOrMeterRef: "LPG-WAY-8841",
      notes: "250kg bulk cylinder bank replenishment weighed on arrival.",
      recordedByStaffId: "stf_sup_mnt",
      recordedByName: "Engr. Tunde Bakare",
      auditorVerified: true,
      auditorVerifiedByName: "Chukwudi Nnamdi",
      auditorVerifiedAt: `${twoDaysAgo}T17:10:00+01:00`,
      auditorNote: "Waybill and pressure gauge scale verified.",
      createdAt: `${twoDaysAgo}T15:40:00+01:00`
    },
    {
      id: "utl_3",
      logRef: "UTL-2611-03",
      branchId: "br_vi",
      category: "Cooking Gas",
      entryType: "Consumption",
      logDate: yesterday,
      unit: "kg",
      meterOrTankLabel: "Main Kitchen Bulk LPG Skid",
      openingReading: 370,
      closingReading: 318,
      quantityDelta: 52,
      unitCostNgn: 1250,
      totalCostNgn: 65e3,
      supplierOrSource: "Main Kitchen & Banquet Burners",
      invoiceOrMeterRef: "GAS-LOG-091",
      notes: "Includes banquet prep for upcoming corporate summit.",
      recordedByStaffId: "stf_sup_mnt",
      recordedByName: "Engr. Tunde Bakare",
      auditorVerified: false,
      createdAt: `${yesterday}T22:15:00+01:00`
    },
    {
      id: "utl_4",
      logRef: "UTL-2611-04",
      branchId: "br_vi",
      category: "Generator Fuel",
      entryType: "Receipt",
      logDate: yesterday,
      unit: "Liters",
      meterOrTankLabel: "500kVA Perkins Tank A",
      openingReading: 950,
      closingReading: 2950,
      quantityDelta: 2e3,
      unitCostNgn: 1180,
      totalCostNgn: 236e4,
      supplierOrSource: "Ardova Commercial Diesel Supply",
      invoiceOrMeterRef: "AGO-DLV-3319",
      notes: "2,000L diesel offloaded; dipstick calibrated pre and post discharge.",
      recordedByStaffId: "stf_sup_mnt",
      recordedByName: "Engr. Tunde Bakare",
      auditorVerified: true,
      auditorVerifiedByName: "Chukwudi Nnamdi",
      auditorVerifiedAt: `${yesterday}T16:45:00+01:00`,
      auditorNote: "Dipstick delta confirmed +2,000L matching invoice AGO-DLV-3319.",
      createdAt: `${yesterday}T15:20:00+01:00`
    },
    {
      id: "utl_5",
      logRef: "UTL-2611-05",
      branchId: "br_vi",
      category: "Generator Fuel",
      entryType: "Consumption",
      logDate: today,
      unit: "Liters",
      meterOrTankLabel: "500kVA Perkins Tank A",
      openingReading: 2950,
      closingReading: 2770,
      quantityDelta: 180,
      runtimeHours: 9.5,
      unitCostNgn: 1180,
      totalCostNgn: 212400,
      supplierOrSource: "Night Grid Outage Standby Run",
      invoiceOrMeterRef: "GEN-HR-4129",
      notes: "9.5 hours continuous runtime at 18.9 L/hr average load.",
      recordedByStaffId: "stf_sup_mnt",
      recordedByName: "Engr. Tunde Bakare",
      auditorVerified: false,
      createdAt: `${today}T07:45:00+01:00`
    }
  ];
  const maintenanceRepairs = [
    {
      id: "rep_1",
      repairRef: "REP-2611-01",
      branchId: "br_vi",
      assetOrLocation: "Presidential Wing Chiller AHU-2",
      category: "HVAC & Cooling",
      priority: "High",
      issueDescription: "Compressor suction pressure drop triggering intermittent warm airflow on 3rd floor.",
      actionTaken: "Flushed condenser coils, replaced contactor relay, and rebalanced refrigerant loop.",
      technicianName: "Engr. Tunde Bakare & Musa HVAC",
      partsCostNgn: 48e3,
      laborCostNgn: 25e3,
      totalCostNgn: 73e3,
      status: "Completed",
      reportedByStaffId: "stf_sup_mnt",
      reportedByName: "Engr. Tunde Bakare",
      createdAt: `${yesterday}T10:15:00+01:00`,
      completedAt: `${yesterday}T15:30:00+01:00`
    },
    {
      id: "rep_2",
      repairRef: "REP-2611-02",
      branchId: "br_vi",
      assetOrLocation: "500kVA Perkins Main Generator",
      category: "Generator & Power",
      priority: "Medium",
      issueDescription: "Scheduled 250-hour preventive maintenance and AVR voltage trim.",
      actionTaken: "Replaced dual fuel filters, 15W-40 oil service, and stabilized output at 415V 50Hz.",
      technicianName: "PowerTech Service Engineers",
      partsCostNgn: 85e3,
      laborCostNgn: 35e3,
      totalCostNgn: 12e4,
      status: "Verified by Audit",
      reportedByStaffId: "stf_sup_mnt",
      reportedByName: "Engr. Tunde Bakare",
      auditorVerifiedByName: "Chukwudi Nnamdi",
      auditorVerifiedAt: `${twoDaysAgo}T18:20:00+01:00`,
      auditorComment: "Old oil filter cartridges inspected; test load log confirmed.",
      createdAt: `${twoDaysAgo}T09:30:00+01:00`,
      completedAt: `${twoDaysAgo}T14:40:00+01:00`
    },
    {
      id: "rep_3",
      repairRef: "REP-2611-03",
      branchId: "br_vi",
      assetOrLocation: "Room 204 Bathroom Mixer",
      category: "Plumbing",
      priority: "Medium",
      issueDescription: "Slow hot water thermostatic response reported during housekeeping inspection.",
      actionTaken: "Descaling thermostatic cartridge; replacement check valve ordered.",
      technicianName: "Segun Plumbing Team",
      partsCostNgn: 18500,
      laborCostNgn: 8e3,
      totalCostNgn: 26500,
      status: "In Progress",
      reportedByStaffId: "stf_sup_mnt",
      reportedByName: "Engr. Tunde Bakare",
      createdAt: `${today}T08:10:00+01:00`,
      completedAt: null
    }
  ];
  const maintenancePurchaseRequests = [
    {
      id: "mpr_1",
      mprRef: "MPR-2611-01",
      branchId: "br_vi",
      category: "Generator Fuel",
      itemName: "Automotive Gas Oil (Diesel Bulk)",
      unit: "Liters",
      quantity: 3e3,
      estimatedUnitCostNgn: 1180,
      estimatedTotalNgn: 354e4,
      vendorName: "Ardova Commercial Diesel Supply",
      urgency: "Urgent",
      reason: "Maintain minimum 5,000L standby reserve ahead of upcoming FinBridge Gala & weekend high occupancy.",
      dateNeeded: tomorrow,
      requestedByStaffId: "stf_sup_mnt",
      requestedByName: "Engr. Tunde Bakare",
      status: "Pending",
      currentStage: "Auditor",
      auditTrail: [
        {
          id: "mpra_1",
          stage: "Auditor",
          action: "Submitted",
          actorStaffId: "stf_sup_mnt",
          actorName: "Engr. Tunde Bakare",
          actorRole: "Supervisor (Maintenance & Utilities)",
          comment: "Submitted to Auditor for tank level verification and procurement review.",
          createdAt: `${today}T08:30:00+01:00`
        }
      ],
      createdAt: `${today}T08:30:00+01:00`,
      updatedAt: `${today}T08:30:00+01:00`
    },
    {
      id: "mpr_2",
      mprRef: "MPR-2611-02",
      branchId: "br_vi",
      category: "Cooking Gas",
      itemName: "Bulk LPG Cooking Gas Refill",
      unit: "kg",
      quantity: 300,
      estimatedUnitCostNgn: 1250,
      estimatedTotalNgn: 375e3,
      vendorName: "Lagos CleanGas Energy Ltd",
      urgency: "Normal",
      reason: "Replenish kitchen LPG skid for banquet & daily restaurant service.",
      dateNeeded: tomorrow,
      requestedByStaffId: "stf_sup_mnt",
      requestedByName: "Engr. Tunde Bakare",
      status: "Partially Approved",
      currentStage: "General Manager",
      auditTrail: [
        {
          id: "mpra_2",
          stage: "Auditor",
          action: "Submitted",
          actorStaffId: "stf_sup_mnt",
          actorName: "Engr. Tunde Bakare",
          actorRole: "Supervisor (Maintenance & Utilities)",
          comment: "LPG tank currently at 318kg; scheduled top-up requested.",
          createdAt: `${today}T08:05:00+01:00`
        },
        {
          id: "mpra_3",
          stage: "Auditor",
          action: "Approved",
          actorStaffId: "stf_aud1",
          actorName: "Chukwudi Nnamdi",
          actorRole: "Auditor",
          comment: "LPG consumption rate (52kg/day) and supplier unit rate verified. Forwarded to GM.",
          createdAt: `${today}T09:10:00+01:00`
        }
      ],
      createdAt: `${today}T08:05:00+01:00`,
      updatedAt: `${today}T09:10:00+01:00`
    },
    {
      id: "mpr_3",
      mprRef: "MPR-2611-03",
      branchId: "br_vi",
      category: "Spare Parts & Tools",
      itemName: "Chiller Capacitor Bank & R410A Refrigerant",
      unit: "sets",
      quantity: 4,
      estimatedUnitCostNgn: 95e3,
      estimatedTotalNgn: 38e4,
      vendorName: "CoolAir Engineering Spares",
      urgency: "Urgent",
      reason: "Preventive replacement spares for AHU-1 and AHU-2 backup loops.",
      dateNeeded: today,
      requestedByStaffId: "stf_sup_mnt",
      requestedByName: "Engr. Tunde Bakare",
      status: "Partially Approved",
      currentStage: "Accountant",
      auditTrail: [
        {
          id: "mpra_4",
          stage: "Auditor",
          action: "Submitted",
          actorStaffId: "stf_sup_mnt",
          actorName: "Engr. Tunde Bakare",
          actorRole: "Supervisor (Maintenance & Utilities)",
          comment: "Critical HVAC spares needed to prevent wing downtime.",
          createdAt: `${yesterday}T14:00:00+01:00`
        },
        {
          id: "mpra_5",
          stage: "Auditor",
          action: "Approved",
          actorStaffId: "stf_aud1",
          actorName: "Chukwudi Nnamdi",
          actorRole: "Auditor",
          comment: "Spares count and unit price validated against historical invoices.",
          createdAt: `${yesterday}T17:30:00+01:00`
        },
        {
          id: "mpra_6",
          stage: "General Manager",
          action: "Approved",
          actorStaffId: "stf_gm1",
          actorName: "Amina Mohammed",
          actorRole: "General Manager",
          comment: "Operational approval granted. Forwarded to Accountant for payment release.",
          createdAt: `${today}T09:40:00+01:00`
        }
      ],
      createdAt: `${yesterday}T14:00:00+01:00`,
      updatedAt: `${today}T09:40:00+01:00`
    }
  ];
  return {
    branches,
    extraStaff,
    extraRooms,
    extraReservations,
    extraFolios,
    extraFolioEntries,
    extraRfidCards,
    extraInventoryItems,
    extraPosTerminals,
    extraPosOrders,
    extraLedgerTransactions,
    extraShiftReports,
    corporateAccounts,
    corporatePayments,
    halls,
    eventBookings,
    damagedStockReports,
    marketLists,
    purchaseRequests,
    utilityLogs,
    maintenanceRepairs,
    maintenancePurchaseRequests,
    notifications,
    branchTransfers,
    executiveReviews,
    securityAuditTrails,
    sessions,
    loginAttempts,
    backups,
    securityPolicy: {
      mfaRequiredForPrivileged: true,
      sessionIdleTimeoutMinutes: 30,
      sessionAbsoluteHours: 8,
      maxFailedLoginAttempts: 5,
      lockoutDurationMinutes: 15,
      minPasswordLength: 10,
      automatedCheckoutTimeWat: "14:00 WAT (2:00 PM)"
    },
    isPrivilegedRole,
    inTwoDays
  };
}

// server/seedModules.ts
function createSeedModulesData(today, yesterday) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const generators = [
    {
      id: "gen_1",
      branchId: "br_vi",
      code: "GEN-01",
      name: "Generator 1 (60 kVA Cummins)",
      ratedCapacityKva: 60,
      fuelConsumptionLph: 14,
      tankCapacityLiters: 400,
      currentTankLiters: 248,
      status: "Standby",
      totalRuntimeHours: 18,
      totalFuelDischargedLiters: 500,
      totalFuelConsumedCalculatedLiters: 252,
      notes: "Primary daytime backup generator servicing Front Desk, Kitchen, and Floors 1\u20133.",
      createdAt: nowIso
    },
    {
      id: "gen_2",
      branchId: "br_vi",
      code: "GEN-02",
      name: "Generator 2 (100 kVA Perkins)",
      ratedCapacityKva: 100,
      fuelConsumptionLph: 22,
      tankCapacityLiters: 600,
      currentTankLiters: 314,
      status: "Standby",
      totalRuntimeHours: 13,
      totalFuelDischargedLiters: 600,
      totalFuelConsumedCalculatedLiters: 286,
      notes: "Heavy-duty night/events generator servicing HVAC chillers, Hall, and full property load.",
      createdAt: nowIso
    }
  ];
  const fuelLedger = [
    {
      id: "fuel_1",
      entryRef: "FUL-2612-01",
      branchId: "br_vi",
      entryType: "Received",
      logDate: yesterday,
      generatorId: null,
      generatorName: "Central Fuel Tank",
      quantityLiters: 2e3,
      openingTankLiters: 500,
      closingTankLiters: 2500,
      unitCostNgn: 1180,
      totalCostNgn: 236e4,
      supplierOrReceiver: "TotalEnergies Commercial Depot",
      invoiceRef: "INV-TE-4421",
      notes: "Bulk diesel delivery verified by dipstick gauge.",
      recordedByStaffId: "stf_mnt1",
      recordedByName: "Maintenance Supervisor",
      auditorVerified: true,
      auditorVerifiedByName: "Internal Auditor",
      auditorVerifiedAt: nowIso,
      createdAt: nowIso
    },
    {
      id: "fuel_2",
      entryRef: "FUL-2612-02",
      branchId: "br_vi",
      entryType: "Discharged",
      logDate: yesterday,
      generatorId: "gen_1",
      generatorName: "Generator 1 (60 kVA Cummins)",
      quantityLiters: 300,
      openingTankLiters: 2500,
      closingTankLiters: 2200,
      unitCostNgn: 1180,
      totalCostNgn: 354e3,
      supplierOrReceiver: "Generator 1 (60 kVA Cummins)",
      invoiceRef: "ISS-G1-01",
      notes: "Discharged from central reserve to Generator 1.",
      recordedByStaffId: "stf_mnt1",
      recordedByName: "Maintenance Supervisor",
      auditorVerified: true,
      auditorVerifiedByName: "Internal Auditor",
      auditorVerifiedAt: nowIso,
      createdAt: nowIso
    },
    {
      id: "fuel_3",
      entryRef: "FUL-2612-03",
      branchId: "br_vi",
      entryType: "Run Log",
      logDate: today,
      generatorId: "gen_1",
      generatorName: "Generator 1 (60 kVA Cummins)",
      quantityLiters: 112,
      runtimeHours: 8,
      fuelConsumptionRateLph: 14,
      calculatedConsumptionLiters: 112,
      openingTankLiters: 360,
      closingTankLiters: 248,
      unitCostNgn: 1180,
      totalCostNgn: 132160,
      supplierOrReceiver: "Generator 1 Auto-Calc",
      invoiceRef: "RUN-G1-01",
      notes: "Auto-calculated: 8 hrs \xD7 14 L/hr = 112 L.",
      recordedByStaffId: "stf_mnt1",
      recordedByName: "Maintenance Supervisor",
      auditorVerified: false,
      createdAt: nowIso
    }
  ];
  const maintenanceStoreItems = [
    {
      id: "mstore_1",
      branchId: "br_vi",
      sku: "MNT-FUEL-01",
      name: "Automotive Gas Oil (Diesel)",
      category: "Fuel",
      unit: "Liters",
      currentStock: 1900,
      reorderLevel: 500,
      unitCostNgn: 1180,
      location: "Fuel Farm Bay A",
      supplierName: "TotalEnergies Commercial",
      notes: "Bulk diesel reserve for Generator 1 & Generator 2.",
      updatedAt: nowIso
    },
    {
      id: "mstore_2",
      branchId: "br_vi",
      sku: "MNT-GAS-01",
      name: "Industrial LPG Cooking Gas (50kg Cylinder)",
      category: "Gas",
      unit: "Cylinders",
      currentStock: 12,
      reorderLevel: 4,
      unitCostNgn: 68500,
      location: "Gas Cage Exterior",
      supplierName: "Oando Gas Supply",
      notes: "Sealed cylinders for kitchen & boiler.",
      updatedAt: nowIso
    },
    {
      id: "mstore_3",
      branchId: "br_vi",
      sku: "MNT-HDW-01",
      name: "Stainless Mortise Door Lockset",
      category: "Hardware",
      unit: "Sets",
      currentStock: 14,
      reorderLevel: 5,
      unitCostNgn: 24500,
      location: "Maintenance Rack B2",
      supplierName: "Julius Berger Hardware Hub",
      notes: "Replacement hardware for guestroom & service doors.",
      updatedAt: nowIso
    },
    {
      id: "mstore_4",
      branchId: "br_vi",
      sku: "MNT-ELC-01",
      name: "15W Warm LED Recessed Downlight",
      category: "Electrical",
      unit: "Pieces",
      currentStock: 42,
      reorderLevel: 15,
      unitCostNgn: 4800,
      location: "Electrical Bin A1",
      supplierName: "Alaba Commercial Electricals",
      notes: "Standard corridor and guestroom ceiling fitting.",
      updatedAt: nowIso
    },
    {
      id: "mstore_5",
      branchId: "br_vi",
      sku: "MNT-PLB-01",
      name: "Chromed Mixer Tap Cartridge",
      category: "Plumbing",
      unit: "Pieces",
      currentStock: 18,
      reorderLevel: 6,
      unitCostNgn: 9200,
      location: "Plumbing Shelf C1",
      supplierName: "Lagos Sanitary Supplies",
      notes: "Fits Deluxe King & Executive Suite basin mixers.",
      updatedAt: nowIso
    },
    {
      id: "mstore_6",
      branchId: "br_vi",
      sku: "MNT-HVAC-01",
      name: "R410A Refrigerant Gas (11.3kg)",
      category: "HVAC & Cooling",
      unit: "Canisters",
      currentStock: 3,
      reorderLevel: 4,
      unitCostNgn: 95e3,
      location: "HVAC Store Bay D",
      supplierName: "CoolTech Engineering Ltd",
      notes: "Low stock \u2014 raise maintenance purchase request soon.",
      updatedAt: nowIso
    }
  ];
  const maintenanceStoreMovements = [
    {
      id: "msmv_1",
      moveRef: "MSV-2612-01",
      branchId: "br_vi",
      itemId: "mstore_3",
      itemName: "Stainless Mortise Door Lockset",
      category: "Hardware",
      movementType: "Receipt",
      quantityDelta: 14,
      previousStock: 0,
      newStock: 14,
      unitCostNgn: 24500,
      totalCostNgn: 343e3,
      issuedTo: "Maintenance Store",
      supplierName: "Julius Berger Hardware Hub",
      notes: "Opening hardware stock balance.",
      staffId: "stf_mnt1",
      staffName: "Maintenance Supervisor",
      createdAt: nowIso
    }
  ];
  const housekeepingInventoryItems = [
    {
      id: "hki_1",
      branchId: "br_vi",
      code: "HK-LIN-01",
      name: "King Egyptian Cotton Bedsheet (400TC)",
      category: "Linen & Bedding",
      unit: "Pieces",
      totalStock: 120,
      inUseStock: 68,
      storeStock: 48,
      damagedStock: 4,
      writtenOffTotal: 0,
      reorderLevel: 30,
      unitValueNgn: 18500,
      condition: "Good",
      location: "Floor 2 Linen Closet & Main HK Store",
      notes: "Par level 3\xD7 per occupied King room.",
      updatedAt: nowIso
    },
    {
      id: "hki_2",
      branchId: "br_vi",
      code: "HK-PIL-01",
      name: "Hypoallergenic Hotel Pillows",
      category: "Pillows & Cases",
      unit: "Pieces",
      totalStock: 140,
      inUseStock: 92,
      storeStock: 45,
      damagedStock: 3,
      writtenOffTotal: 0,
      reorderLevel: 25,
      unitValueNgn: 12e3,
      condition: "Good",
      location: "Main Housekeeping Store",
      notes: "Standard plush pillows.",
      updatedAt: nowIso
    },
    {
      id: "hki_3",
      branchId: "br_vi",
      code: "HK-PIL-02",
      name: "White Satin Stripe Pillowcases",
      category: "Pillows & Cases",
      unit: "Pieces",
      totalStock: 260,
      inUseStock: 140,
      storeStock: 112,
      damagedStock: 8,
      writtenOffTotal: 0,
      reorderLevel: 50,
      unitValueNgn: 4200,
      condition: "Fair",
      location: "Main Housekeeping Store",
      notes: "Inspect edges after high-temp laundry wash.",
      updatedAt: nowIso
    },
    {
      id: "hki_4",
      branchId: "br_vi",
      code: "HK-BED-01",
      name: "Orthopedic King Bed & Mattress Set",
      category: "Beds & Mattresses",
      unit: "Sets",
      totalStock: 24,
      inUseStock: 22,
      storeStock: 2,
      damagedStock: 0,
      writtenOffTotal: 0,
      reorderLevel: 2,
      unitValueNgn: 48e4,
      condition: "Good",
      location: "Guest Floors 1\u20135",
      notes: "Rotate mattresses quarterly.",
      updatedAt: nowIso
    },
    {
      id: "hki_5",
      branchId: "br_vi",
      code: "HK-FRN-01",
      name: "Walnut Executive Side Tables",
      category: "Furniture & Tables",
      unit: "Pieces",
      totalStock: 38,
      inUseStock: 34,
      storeStock: 3,
      damagedStock: 1,
      writtenOffTotal: 0,
      reorderLevel: 4,
      unitValueNgn: 65e3,
      condition: "Good",
      location: "Guestrooms & Lobby Reserve",
      notes: "Solid finish bedside and lounge tables.",
      updatedAt: nowIso
    },
    {
      id: "hki_6",
      branchId: "br_vi",
      code: "HK-TWL-01",
      name: "Luxury Bath Towels (650 GSM)",
      category: "Towels & Bath",
      unit: "Pieces",
      totalStock: 180,
      inUseStock: 96,
      storeStock: 78,
      damagedStock: 6,
      writtenOffTotal: 0,
      reorderLevel: 40,
      unitValueNgn: 7800,
      condition: "Good",
      location: "Main Housekeeping Store",
      notes: "Monogrammed Gladmann bath sheets.",
      updatedAt: nowIso
    },
    {
      id: "hki_7",
      branchId: "br_vi",
      code: "HK-AMN-01",
      name: "Guest Welcome Vanity & Toiletries Kit",
      category: "Guest Amenities",
      unit: "Kits",
      totalStock: 320,
      inUseStock: 40,
      storeStock: 280,
      damagedStock: 0,
      writtenOffTotal: 0,
      reorderLevel: 80,
      unitValueNgn: 3500,
      condition: "Good",
      location: "Amenities Cabinet A",
      notes: "Shampoo, shower gel, dental kit, comb & soap.",
      updatedAt: nowIso
    }
  ];
  const housekeepingWriteOffs = [
    {
      id: "hkwo_1",
      writeOffRef: "HKW-2612-01",
      branchId: "br_vi",
      itemId: "hki_3",
      itemName: "White Satin Stripe Pillowcases",
      category: "Pillows & Cases",
      sourceBucket: "damagedStock",
      quantity: 5,
      unitValueNgn: 4200,
      estimatedLossNgn: 21e3,
      reason: "Stained Beyond Recovery",
      conditionNote: "Permanent dye bleed from room laundry cycle; unserviceable for guest rooms.",
      requestedByStaffId: "stf_hk1",
      requestedByName: "Housekeeping Supervisor",
      status: "Pending",
      createdAt: nowIso
    }
  ];
  return {
    generators,
    fuelLedger,
    centralFuelTankLiters: 1900,
    maintenanceStoreItems,
    maintenanceStoreMovements,
    housekeepingInventoryItems,
    housekeepingWriteOffs
  };
}

// server/seed.ts
function createSeedDatabase() {
  const today = getLagosShiftDate();
  const yesterday = addDaysToDateString(today, -1);
  const twoDaysAgo = addDaysToDateString(today, -2);
  const threeDaysAgo = addDaysToDateString(today, -3);
  const fiveDaysAgo = addDaysToDateString(today, -5);
  const tomorrow = addDaysToDateString(today, 1);
  const inTwoDays = addDaysToDateString(today, 2);
  const inFourDays = addDaysToDateString(today, 4);
  const defaultPass = hashPassword("Gladmann2026!");
  const staff = [
    {
      id: "stf_gm",
      staffCode: "GLM-SA-01",
      name: "Adaobi Okafor",
      email: "superadmin@gladmannhotel.ng",
      role: "Super Administrator",
      department: "Finance",
      assignedUnit: "Finance & Accounts",
      salesPoint: "Front Desk",
      shiftAssignment: SHIFT_WINDOW_LABEL,
      branchId: "br_vi",
      active: true,
      passwordHash: defaultPass
    },
    {
      id: "stf_fin1",
      staffCode: "GLM-AD-01",
      name: "Folake Balogun",
      email: "admin@gladmannhotel.ng",
      role: "Administrator",
      department: "Finance",
      assignedUnit: "Finance & Accounts",
      salesPoint: "Front Desk",
      shiftAssignment: SHIFT_WINDOW_LABEL,
      branchId: "br_vi",
      active: true,
      passwordHash: defaultPass
    },
    {
      id: "stf_ad2",
      staffCode: "GLM-AD-02",
      name: "Emeka Nwankwo",
      email: "ops.admin@gladmannhotel.ng",
      role: "Administrator",
      department: "Accommodation",
      assignedUnit: "Front Desk",
      salesPoint: "Front Desk",
      shiftAssignment: SHIFT_WINDOW_LABEL,
      branchId: "br_vi",
      active: true,
      passwordHash: defaultPass
    },
    {
      id: "stf_aud1",
      staffCode: "GLM-AU-01",
      name: "Chukwudi Nnamdi",
      email: "auditor@gladmannhotel.ng",
      role: "Auditor",
      department: "Finance",
      assignedUnit: "Finance & Accounts",
      salesPoint: "Front Desk",
      shiftAssignment: SHIFT_WINDOW_LABEL,
      branchId: "br_vi",
      active: true,
      passwordHash: defaultPass
    },
    {
      id: "stf_hk1",
      staffCode: "GLM-SV-01",
      name: "Ngozi Nwosu",
      email: "supervisor@gladmannhotel.ng",
      role: "Supervisor",
      department: "Housekeeping",
      supervisorUnit: "Housekeeping",
      assignedUnit: "Housekeeping",
      shiftAssignment: SHIFT_WINDOW_LABEL,
      branchId: "br_vi",
      active: true,
      passwordHash: defaultPass
    },
    {
      id: "stf_lnd1",
      staffCode: "GLM-SV-02",
      name: "Bamidele Yusuf",
      email: "laundry.sup@gladmannhotel.ng",
      role: "Supervisor",
      department: "Laundry",
      supervisorUnit: "Laundry Desk",
      assignedUnit: "Laundry Desk",
      salesPoint: "Laundry Desk",
      shiftAssignment: SHIFT_WINDOW_LABEL,
      branchId: "br_vi",
      active: true,
      passwordHash: defaultPass
    },
    {
      id: "stf_pos_sup",
      staffCode: "GLM-SV-03",
      name: "Tunde Ogunleye",
      email: "pos.sup@gladmannhotel.ng",
      role: "Supervisor",
      department: "Restaurant",
      supervisorUnit: "Restaurant & Bar POS",
      assignedUnit: "Main Restaurant",
      salesPoint: "Main Restaurant",
      shiftAssignment: SHIFT_WINDOW_LABEL,
      branchId: "br_vi",
      active: true,
      passwordHash: defaultPass
    },
    {
      id: "stf_fd_sup",
      staffCode: "GLM-SV-04",
      name: "Uchechi Eze",
      email: "frontdesk.sup@gladmannhotel.ng",
      role: "Supervisor",
      department: "Front Desk",
      supervisorUnit: "Front Desk & Rooms",
      assignedUnit: "Front Desk",
      salesPoint: "Front Desk",
      shiftAssignment: SHIFT_WINDOW_LABEL,
      branchId: "br_vi",
      active: true,
      passwordHash: defaultPass
    },
    {
      id: "stf_fd1",
      staffCode: "GLM-RC-01",
      name: "Chinedu Eze",
      email: "reception@gladmannhotel.ng",
      role: "Receptionist",
      department: "Front Desk",
      assignedUnit: "Front Desk",
      salesPoint: "Front Desk",
      shiftAssignment: SHIFT_WINDOW_LABEL,
      branchId: "br_vi",
      active: true,
      passwordHash: defaultPass
    },
    {
      id: "stf_fd2",
      staffCode: "GLM-RC-02",
      name: "Kemi Adewale",
      email: "reception2@gladmannhotel.ng",
      role: "Receptionist",
      department: "Front Desk",
      assignedUnit: "Front Desk",
      salesPoint: "Front Desk",
      shiftAssignment: SHIFT_WINDOW_LABEL,
      branchId: "br_vi",
      active: true,
      passwordHash: defaultPass
    },
    {
      id: "stf_lnd_rec1",
      staffCode: "GLM-RC-03",
      username: "laundry.reception",
      name: "Halima Bello",
      email: "laundry.reception@gladmannhotel.ng",
      role: "Receptionist",
      department: "Laundry",
      assignedUnit: "Laundry Desk",
      salesPoint: "Laundry Desk",
      shiftAssignment: SHIFT_WINDOW_LABEL,
      branchId: "br_vi",
      active: true,
      passwordHash: defaultPass
    },
    {
      id: "stf_pos1",
      staffCode: "GLM-WT-01",
      name: "Toluwanimi Adeyemi",
      email: "waiter@gladmannhotel.ng",
      role: "Waiter",
      department: "Restaurant",
      assignedUnit: "Main Restaurant",
      salesPoint: "Main Restaurant",
      shiftAssignment: SHIFT_WINDOW_LABEL,
      branchId: "br_vi",
      active: true,
      passwordHash: defaultPass
    },
    {
      id: "stf_pos2",
      staffCode: "GLM-WT-02",
      name: "Samuel Osei",
      email: "waiter.bar@gladmannhotel.ng",
      role: "Waiter",
      department: "Bar",
      assignedUnit: "Bar",
      salesPoint: "Sky Lounge Bar",
      shiftAssignment: SHIFT_WINDOW_LABEL,
      branchId: "br_vi",
      active: true,
      passwordHash: defaultPass
    },
    {
      id: "stf_inv1",
      staffCode: "GLM-IN-01",
      name: "Ibrahim Danjuma",
      email: "inventory@gladmannhotel.ng",
      role: "Inventory",
      department: "Inventory",
      assignedUnit: "Inventory & Store",
      shiftAssignment: SHIFT_WINDOW_LABEL,
      branchId: "br_vi",
      active: true,
      passwordHash: defaultPass
    },
    {
      id: "stf_cc1",
      staffCode: "GLM-CC-01",
      name: "Kikelomo Adesina",
      email: "costcontrol@gladmannhotel.ng",
      role: "Cost Control",
      department: "Finance",
      assignedUnit: "Finance & Accounts",
      shiftAssignment: SHIFT_WINDOW_LABEL,
      branchId: "br_vi",
      active: true,
      passwordHash: defaultPass
    },
    {
      id: "stf_ict1",
      staffCode: "GLM-IT-01",
      username: "ict.vi",
      name: "Chukwudi Okafor",
      email: "ict@gladmannhotel.ng",
      role: "ICT",
      department: "Other Services",
      assignedUnit: "Front Desk",
      shiftAssignment: SHIFT_WINDOW_LABEL,
      branchId: "br_vi",
      assignedBranchIds: ["br_vi"],
      active: true,
      mfaEnabled: true,
      passwordHash: defaultPass
    },
    {
      id: "stf_ops1",
      staffCode: "GLM-OM-01",
      username: "ops.vi",
      name: "Bolanle Ogunleye",
      email: "ops@gladmannhotel.ng",
      role: "Operations Manager",
      department: "Accommodation",
      assignedUnit: "Housekeeping",
      shiftAssignment: SHIFT_WINDOW_LABEL,
      branchId: "br_vi",
      assignedBranchIds: ["br_vi", "br_ik"],
      canReviewReports: true,
      active: true,
      mfaEnabled: true,
      passwordHash: defaultPass
    }
  ];
  const categories = [
    {
      id: "cat_classic",
      name: "Classic Twin",
      code: "CL-TW",
      baseRateNgn: 115e3,
      capacity: 2,
      description: "Refined twin-bedded accommodation tailored for corporate delegates and short stays with acoustic glazing and marble bath.",
      amenities: ["High-Speed Fibre Wi-Fi", "Dual Twin Beds", "Smart Climate Control", "Nespresso Bar", "RFID Keycard"],
      imageUrl: "/src/assets/images/room_deluxe_king_1794833977896.jpg"
    },
    {
      id: "cat_deluxe",
      name: "Deluxe King",
      code: "DL-KG",
      baseRateNgn: 145e3,
      capacity: 2,
      description: "Signature king bedroom with travertine surfaces, tufted navy headboard, warm brass lighting, and skyline views.",
      amenities: ["King Egyptian Cotton Bed", "Rain Shower", "Executive Desk", "In-Room Safe", "RFID Keycard"],
      imageUrl: "/src/assets/images/room_deluxe_king_1794833977896.jpg"
    },
    {
      id: "cat_exec",
      name: "Executive Suite",
      code: "EX-ST",
      baseRateNgn: 265e3,
      capacity: 3,
      description: "Corner suite featuring a separate walnut-paneled living salon, guest powder room, and complimentary Sky Lounge access.",
      amenities: ["Separate Living Salon", "Sky Lounge Access", "Soaking Tub", "Butler Pantry", "Airport Chauffeur Option"],
      imageUrl: "/src/assets/images/room_executive_suite_1794833978142.jpg"
    },
    {
      id: "cat_pres",
      name: "Presidential Penthouse",
      code: "PR-PH",
      baseRateNgn: 62e4,
      capacity: 4,
      description: "Top-floor sanctuary with private skyline terrace, dining salon for eight, marble fireplace, and dedicated concierge.",
      amenities: ["Private Skyline Terrace", "Dedicated Concierge", "Private Dining Salon", "Complimentary Laundry", "VIP RFID Access"],
      imageUrl: "/src/assets/images/room_presidential_penthouse_1794833977729.jpg"
    }
  ];
  const rooms = [
    {
      id: "rm_101",
      roomNumber: "101",
      floor: 1,
      categoryId: "cat_classic",
      roomType: "Classic Twin",
      rateNgn: 115e3,
      description: categories[0].description,
      capacity: 2,
      amenities: categories[0].amenities,
      photoUrl: categories[0].imageUrl,
      status: "Available",
      activeReservationId: null,
      activeFolioId: null,
      activeRfidCardId: null,
      notes: "Courtyard wing"
    },
    {
      id: "rm_102",
      roomNumber: "102",
      floor: 1,
      categoryId: "cat_classic",
      roomType: "Classic Twin",
      rateNgn: 115e3,
      description: categories[0].description,
      capacity: 2,
      amenities: categories[0].amenities,
      photoUrl: categories[0].imageUrl,
      status: "Awaiting Cleaning",
      activeReservationId: null,
      activeFolioId: null,
      activeRfidCardId: null,
      notes: "Early checkout completed at 08:30"
    },
    {
      id: "rm_103",
      roomNumber: "103",
      floor: 1,
      categoryId: "cat_classic",
      roomType: "Classic Twin",
      rateNgn: 115e3,
      description: categories[0].description,
      capacity: 2,
      amenities: categories[0].amenities,
      photoUrl: categories[0].imageUrl,
      status: "Available",
      activeReservationId: null,
      activeFolioId: null,
      activeRfidCardId: null,
      notes: ""
    },
    {
      id: "rm_201",
      roomNumber: "201",
      floor: 2,
      categoryId: "cat_deluxe",
      roomType: "Deluxe King",
      rateNgn: 145e3,
      description: categories[1].description,
      capacity: 2,
      amenities: categories[1].amenities,
      photoUrl: categories[1].imageUrl,
      status: "Occupied",
      activeReservationId: "res_seed_1",
      activeFolioId: "fol_seed_1",
      activeRfidCardId: "rfid_1",
      notes: "VIP corporate guest"
    },
    {
      id: "rm_202",
      roomNumber: "202",
      floor: 2,
      categoryId: "cat_deluxe",
      roomType: "Deluxe King",
      rateNgn: 145e3,
      description: categories[1].description,
      capacity: 2,
      amenities: categories[1].amenities,
      photoUrl: categories[1].imageUrl,
      status: "Occupied",
      activeReservationId: "res_seed_2",
      activeFolioId: "fol_seed_2",
      activeRfidCardId: "rfid_2",
      notes: "Checking out today"
    },
    {
      id: "rm_203",
      roomNumber: "203",
      floor: 2,
      categoryId: "cat_deluxe",
      roomType: "Deluxe King",
      rateNgn: 145e3,
      description: categories[1].description,
      capacity: 2,
      amenities: categories[1].amenities,
      photoUrl: categories[1].imageUrl,
      status: "Reserved",
      activeReservationId: "res_seed_4",
      activeFolioId: null,
      activeRfidCardId: null,
      notes: "Arriving today 15:00 WAT"
    },
    {
      id: "rm_204",
      roomNumber: "204",
      floor: 2,
      categoryId: "cat_deluxe",
      roomType: "Deluxe King",
      rateNgn: 145e3,
      description: categories[1].description,
      capacity: 2,
      amenities: categories[1].amenities,
      photoUrl: categories[1].imageUrl,
      status: "Under Maintenance",
      activeReservationId: null,
      activeFolioId: null,
      activeRfidCardId: null,
      notes: "HVAC thermostat calibration scheduled"
    },
    {
      id: "rm_301",
      roomNumber: "301",
      floor: 3,
      categoryId: "cat_exec",
      roomType: "Executive Suite",
      rateNgn: 265e3,
      description: categories[2].description,
      capacity: 3,
      amenities: categories[2].amenities,
      photoUrl: categories[2].imageUrl,
      status: "Occupied",
      activeReservationId: "res_seed_3",
      activeFolioId: "fol_seed_3",
      activeRfidCardId: "rfid_3",
      notes: "Ocean skyline corner"
    },
    {
      id: "rm_302",
      roomNumber: "302",
      floor: 3,
      categoryId: "cat_exec",
      roomType: "Executive Suite",
      rateNgn: 265e3,
      description: categories[2].description,
      capacity: 3,
      amenities: categories[2].amenities,
      photoUrl: categories[2].imageUrl,
      status: "Available",
      activeReservationId: null,
      activeFolioId: null,
      activeRfidCardId: null,
      notes: ""
    },
    {
      id: "rm_303",
      roomNumber: "303",
      floor: 3,
      categoryId: "cat_exec",
      roomType: "Executive Suite",
      rateNgn: 265e3,
      description: categories[2].description,
      capacity: 3,
      amenities: categories[2].amenities,
      photoUrl: categories[2].imageUrl,
      status: "Inspected",
      activeReservationId: null,
      activeFolioId: null,
      activeRfidCardId: null,
      notes: "Housekeeping QA passed"
    },
    {
      id: "rm_401",
      roomNumber: "401",
      floor: 4,
      categoryId: "cat_pres",
      roomType: "Presidential Penthouse",
      rateNgn: 62e4,
      description: categories[3].description,
      capacity: 4,
      amenities: categories[3].amenities,
      photoUrl: categories[3].imageUrl,
      status: "Available",
      activeReservationId: null,
      activeFolioId: null,
      activeRfidCardId: null,
      notes: "Penthouse East"
    },
    {
      id: "rm_402",
      roomNumber: "402",
      floor: 4,
      categoryId: "cat_pres",
      roomType: "Presidential Penthouse",
      rateNgn: 62e4,
      description: categories[3].description,
      capacity: 4,
      amenities: categories[3].amenities,
      photoUrl: categories[3].imageUrl,
      status: "Reserved",
      activeReservationId: "res_seed_5",
      activeFolioId: null,
      activeRfidCardId: null,
      notes: "Diplomatic delegation arrival"
    }
  ];
  const reservations = [
    {
      id: "res_seed_1",
      bookingRef: "GLM-2611-0101",
      source: "front_desk",
      guestName: "Olumide Babatunde",
      guestPhone: "+234 803 555 0142",
      guestEmail: "o.babatunde@lagoscapital.ng",
      idType: "International Passport",
      idNumber: "A09482711",
      guestCount: 1,
      categoryId: "cat_deluxe",
      roomId: "rm_201",
      roomNumber: "201",
      checkInDate: yesterday,
      checkOutDate: inTwoDays,
      nights: 3,
      nightlyRateNgn: 145e3,
      roomSubtotalNgn: 435e3,
      discountNgn: 0,
      discountReason: "",
      depositNgn: 2e5,
      status: "Checked In",
      folioId: "fol_seed_1",
      createdAt: `${twoDaysAgo}T14:20:00+01:00`,
      checkedInAt: `${yesterday}T14:15:00+01:00`,
      checkedOutAt: null,
      createdByStaffId: "stf_fd1",
      createdByName: "Chinedu Eze"
    },
    {
      id: "res_seed_2",
      bookingRef: "GLM-2611-0102",
      source: "online",
      guestName: "Amara Chukwu",
      guestPhone: "+234 809 321 7740",
      guestEmail: "amara@atelierlagos.com",
      idType: "NIN Slip",
      idNumber: "NIN-44891203",
      guestCount: 2,
      categoryId: "cat_deluxe",
      roomId: "rm_202",
      roomNumber: "202",
      checkInDate: twoDaysAgo,
      checkOutDate: today,
      nights: 2,
      nightlyRateNgn: 145e3,
      roomSubtotalNgn: 29e4,
      discountNgn: 15e3,
      discountReason: "Corporate negotiated rate",
      depositNgn: 15e4,
      status: "Checked In",
      folioId: "fol_seed_2",
      createdAt: `${threeDaysAgo}T11:05:00+01:00`,
      checkedInAt: `${twoDaysAgo}T15:00:00+01:00`,
      checkedOutAt: null,
      createdByStaffId: "stf_fd1",
      createdByName: "Chinedu Eze"
    },
    {
      id: "res_seed_3",
      bookingRef: "GLM-2611-0103",
      source: "walk_in",
      guestName: "Dr. Kolawole Martins",
      guestPhone: "+234 802 908 1122",
      guestEmail: "kmartins@westafricamed.org",
      idType: "Driver License",
      idNumber: "LAG-992014K",
      guestCount: 2,
      categoryId: "cat_exec",
      roomId: "rm_301",
      roomNumber: "301",
      checkInDate: yesterday,
      checkOutDate: tomorrow,
      nights: 2,
      nightlyRateNgn: 265e3,
      roomSubtotalNgn: 53e4,
      discountNgn: 0,
      discountReason: "",
      depositNgn: 3e5,
      status: "Checked In",
      folioId: "fol_seed_3",
      createdAt: `${yesterday}T13:10:00+01:00`,
      checkedInAt: `${yesterday}T13:25:00+01:00`,
      checkedOutAt: null,
      createdByStaffId: "stf_fd1",
      createdByName: "Chinedu Eze"
    },
    {
      id: "res_seed_4",
      bookingRef: "GLM-2611-0104",
      source: "online",
      guestName: "Sadiq Bello",
      guestPhone: "+234 818 400 8821",
      guestEmail: "sadiq.bello@northernenergy.ng",
      idType: "International Passport",
      idNumber: "B1120934",
      guestCount: 1,
      categoryId: "cat_deluxe",
      roomId: "rm_203",
      roomNumber: "203",
      checkInDate: today,
      checkOutDate: inTwoDays,
      nights: 2,
      nightlyRateNgn: 145e3,
      roomSubtotalNgn: 29e4,
      discountNgn: 0,
      discountReason: "",
      depositNgn: 145e3,
      status: "Confirmed",
      folioId: null,
      createdAt: `${yesterday}T18:40:00+01:00`,
      checkedInAt: null,
      checkedOutAt: null,
      createdByStaffId: null,
      createdByName: "Online Guest Portal"
    },
    {
      id: "res_seed_5",
      bookingRef: "GLM-2611-0105",
      source: "front_desk",
      guestName: "Elena Vance",
      guestPhone: "+44 7700 900412",
      guestEmail: "e.vance@meridianadvisory.co.uk",
      idType: "Diplomatic Passport",
      idNumber: "UK-DP-7712",
      guestCount: 2,
      categoryId: "cat_pres",
      roomId: "rm_402",
      roomNumber: "402",
      checkInDate: tomorrow,
      checkOutDate: inFourDays,
      nights: 3,
      nightlyRateNgn: 62e4,
      roomSubtotalNgn: 186e4,
      discountNgn: 0,
      discountReason: "",
      depositNgn: 62e4,
      status: "Confirmed",
      folioId: null,
      createdAt: `${twoDaysAgo}T09:30:00+01:00`,
      checkedInAt: null,
      checkedOutAt: null,
      createdByStaffId: "stf_gm",
      createdByName: "Adaobi Okafor"
    },
    {
      id: "res_seed_past",
      bookingRef: "GLM-2611-0098",
      source: "front_desk",
      guestName: "Tunde Bakare",
      guestPhone: "+234 805 221 9001",
      guestEmail: "tunde@bakareholdings.ng",
      idType: "NIN Slip",
      idNumber: "NIN-77412098",
      guestCount: 1,
      categoryId: "cat_classic",
      roomId: "rm_102",
      roomNumber: "102",
      checkInDate: threeDaysAgo,
      checkOutDate: today,
      nights: 3,
      nightlyRateNgn: 115e3,
      roomSubtotalNgn: 345e3,
      discountNgn: 0,
      discountReason: "",
      depositNgn: 115e3,
      status: "Checked Out",
      folioId: "fol_seed_past",
      createdAt: `${fiveDaysAgo}T10:00:00+01:00`,
      checkedInAt: `${threeDaysAgo}T14:00:00+01:00`,
      checkedOutAt: `${today}T08:30:00+01:00`,
      createdByStaffId: "stf_fd1",
      createdByName: "Chinedu Eze"
    }
  ];
  const folioEntries = [
    // Folio 1 (Room 201)
    {
      id: "fe_1",
      folioId: "fol_seed_1",
      entryType: "Charge",
      department: "Accommodation",
      salesPoint: "Front Desk",
      description: "Deluxe King Room 201 (3 nights @ \u20A6145,000)",
      amountNgn: 435e3,
      paymentMethod: "Room Charge",
      transactionRef: "TX-2611-1001",
      staffId: "stf_fd1",
      staffName: "Chinedu Eze",
      createdAt: `${yesterday}T14:15:00+01:00`
    },
    {
      id: "fe_2",
      folioId: "fol_seed_1",
      entryType: "Payment",
      department: "Accommodation",
      salesPoint: "Front Desk",
      description: "Check-in deposit (POS Card)",
      amountNgn: 2e5,
      paymentMethod: "POS",
      transactionRef: "TX-2611-1002",
      staffId: "stf_fd1",
      staffName: "Chinedu Eze",
      createdAt: `${yesterday}T14:16:00+01:00`
    },
    {
      id: "fe_3",
      folioId: "fol_seed_1",
      entryType: "Charge",
      department: "Restaurant",
      salesPoint: "Main Restaurant",
      description: "POS Order ORD-1001 (Grilled Prawns & Jollof Risotto)",
      amountNgn: 42e3,
      paymentMethod: "Room Charge",
      transactionRef: "TX-2611-1003",
      staffId: "stf_pos1",
      staffName: "Toluwanimi Adeyemi",
      createdAt: `${yesterday}T20:10:00+01:00`
    },
    // Folio 2 (Room 202 - due out today)
    {
      id: "fe_4",
      folioId: "fol_seed_2",
      entryType: "Charge",
      department: "Accommodation",
      salesPoint: "Front Desk",
      description: "Deluxe King Room 202 (2 nights @ \u20A6145,000)",
      amountNgn: 29e4,
      paymentMethod: "Room Charge",
      transactionRef: "TX-2611-1004",
      staffId: "stf_fd1",
      staffName: "Chinedu Eze",
      createdAt: `${twoDaysAgo}T15:00:00+01:00`
    },
    {
      id: "fe_5",
      folioId: "fol_seed_2",
      entryType: "Discount",
      department: "Accommodation",
      salesPoint: "Front Desk",
      description: "Corporate negotiated rate allowance",
      amountNgn: 15e3,
      paymentMethod: "N/A",
      transactionRef: "TX-2611-1005",
      staffId: "stf_fd1",
      staffName: "Chinedu Eze",
      createdAt: `${twoDaysAgo}T15:01:00+01:00`
    },
    {
      id: "fe_6",
      folioId: "fol_seed_2",
      entryType: "Payment",
      department: "Accommodation",
      salesPoint: "Front Desk",
      description: "Advance transfer deposit",
      amountNgn: 15e4,
      paymentMethod: "Bank Transfer",
      transactionRef: "TX-2611-1006",
      staffId: "stf_fd1",
      staffName: "Chinedu Eze",
      createdAt: `${twoDaysAgo}T15:02:00+01:00`
    },
    {
      id: "fe_7",
      folioId: "fol_seed_2",
      entryType: "Charge",
      department: "Laundry",
      salesPoint: "Laundry Desk",
      description: "Laundry Order LND-401 (2x Business Suit Dry Clean)",
      amountNgn: 18e3,
      paymentMethod: "Room Charge",
      transactionRef: "TX-2611-1007",
      staffId: "stf_lnd1",
      staffName: "Bamidele Yusuf",
      createdAt: `${yesterday}T11:30:00+01:00`
    },
    // Folio 3 (Room 301)
    {
      id: "fe_8",
      folioId: "fol_seed_3",
      entryType: "Charge",
      department: "Accommodation",
      salesPoint: "Front Desk",
      description: "Executive Suite 301 (2 nights @ \u20A6265,000)",
      amountNgn: 53e4,
      paymentMethod: "Room Charge",
      transactionRef: "TX-2611-1008",
      staffId: "stf_fd1",
      staffName: "Chinedu Eze",
      createdAt: `${yesterday}T13:25:00+01:00`
    },
    {
      id: "fe_9",
      folioId: "fol_seed_3",
      entryType: "Payment",
      department: "Accommodation",
      salesPoint: "Front Desk",
      description: "Walk-in deposit (POS Card)",
      amountNgn: 3e5,
      paymentMethod: "POS",
      transactionRef: "TX-2611-1009",
      staffId: "stf_fd1",
      staffName: "Chinedu Eze",
      createdAt: `${yesterday}T13:26:00+01:00`
    },
    {
      id: "fe_10",
      folioId: "fol_seed_3",
      entryType: "Charge",
      department: "Bar",
      salesPoint: "Sky Lounge Bar",
      description: "POS Order ORD-1002 (Single Malt & Artisan Platter)",
      amountNgn: 68e3,
      paymentMethod: "Room Charge",
      transactionRef: "TX-2611-1010",
      staffId: "stf_pos1",
      staffName: "Toluwanimi Adeyemi",
      createdAt: `${today}T00:15:00+01:00`
    },
    // Closed past folio
    {
      id: "fe_11",
      folioId: "fol_seed_past",
      entryType: "Charge",
      department: "Accommodation",
      salesPoint: "Front Desk",
      description: "Classic Twin Room 102 (3 nights @ \u20A6115,000)",
      amountNgn: 345e3,
      paymentMethod: "Room Charge",
      transactionRef: "TX-2611-0991",
      staffId: "stf_fd1",
      staffName: "Chinedu Eze",
      createdAt: `${threeDaysAgo}T14:00:00+01:00`
    },
    {
      id: "fe_12",
      folioId: "fol_seed_past",
      entryType: "Payment",
      department: "Accommodation",
      salesPoint: "Front Desk",
      description: "Check-in deposit",
      amountNgn: 115e3,
      paymentMethod: "Bank Transfer",
      transactionRef: "TX-2611-0992",
      staffId: "stf_fd1",
      staffName: "Chinedu Eze",
      createdAt: `${threeDaysAgo}T14:02:00+01:00`
    },
    {
      id: "fe_13",
      folioId: "fol_seed_past",
      entryType: "Payment",
      department: "Accommodation",
      salesPoint: "Front Desk",
      description: "Final checkout settlement (POS)",
      amountNgn: 23e4,
      paymentMethod: "POS",
      transactionRef: "TX-2611-1011",
      staffId: "stf_fd1",
      staffName: "Chinedu Eze",
      createdAt: `${today}T08:30:00+01:00`
    }
  ];
  const folios = [
    {
      id: "fol_seed_1",
      folioNumber: "FOL-2611-0101",
      reservationId: "res_seed_1",
      roomId: "rm_201",
      roomNumber: "201",
      guestName: "Olumide Babatunde",
      guestPhone: "+234 803 555 0142",
      guestEmail: "o.babatunde@lagoscapital.ng",
      status: "Open",
      totalChargesNgn: 477e3,
      totalPaymentsNgn: 2e5,
      totalDiscountsNgn: 0,
      totalAdjustmentsNgn: 0,
      balanceNgn: 277e3,
      openedAt: `${yesterday}T14:15:00+01:00`,
      closedAt: null
    },
    {
      id: "fol_seed_2",
      folioNumber: "FOL-2611-0102",
      reservationId: "res_seed_2",
      roomId: "rm_202",
      roomNumber: "202",
      guestName: "Amara Chukwu",
      guestPhone: "+234 809 321 7740",
      guestEmail: "amara@atelierlagos.com",
      status: "Open",
      totalChargesNgn: 308e3,
      totalPaymentsNgn: 15e4,
      totalDiscountsNgn: 15e3,
      totalAdjustmentsNgn: 0,
      balanceNgn: 143e3,
      openedAt: `${twoDaysAgo}T15:00:00+01:00`,
      closedAt: null
    },
    {
      id: "fol_seed_3",
      folioNumber: "FOL-2611-0103",
      reservationId: "res_seed_3",
      roomId: "rm_301",
      roomNumber: "301",
      guestName: "Dr. Kolawole Martins",
      guestPhone: "+234 802 908 1122",
      guestEmail: "kmartins@westafricamed.org",
      status: "Open",
      totalChargesNgn: 598e3,
      totalPaymentsNgn: 3e5,
      totalDiscountsNgn: 0,
      totalAdjustmentsNgn: 0,
      balanceNgn: 298e3,
      openedAt: `${yesterday}T13:25:00+01:00`,
      closedAt: null
    },
    {
      id: "fol_seed_past",
      folioNumber: "FOL-2611-0098",
      reservationId: "res_seed_past",
      roomId: "rm_102",
      roomNumber: "102",
      guestName: "Tunde Bakare",
      guestPhone: "+234 805 221 9001",
      guestEmail: "tunde@bakareholdings.ng",
      status: "Closed",
      totalChargesNgn: 345e3,
      totalPaymentsNgn: 345e3,
      totalDiscountsNgn: 0,
      totalAdjustmentsNgn: 0,
      balanceNgn: 0,
      openedAt: `${threeDaysAgo}T14:00:00+01:00`,
      closedAt: `${today}T08:30:00+01:00`
    }
  ];
  const menuItems = [
    {
      id: "mnu_1",
      name: "Chargrilled Atlantic Prawns & Jollof Risotto",
      department: "Restaurant",
      salesPoint: "Main Restaurant",
      category: "Mains",
      priceNgn: 28e3,
      active: true,
      linkedInventoryId: "inv_1",
      linkedInventoryQty: 1
    },
    {
      id: "mnu_2",
      name: "Dry-Aged Ribeye & Peppercorn Jus",
      department: "Restaurant",
      salesPoint: "Main Restaurant",
      category: "Mains",
      priceNgn: 42e3,
      active: true,
      linkedInventoryId: "inv_2",
      linkedInventoryQty: 1
    },
    {
      id: "mnu_3",
      name: "Lagos Lobster Bisque",
      department: "Restaurant",
      salesPoint: "Main Restaurant",
      category: "Starters",
      priceNgn: 14e3,
      active: true,
      linkedInventoryId: null,
      linkedInventoryQty: 0
    },
    {
      id: "mnu_4",
      name: "Suya-Spiced Lamb Chops",
      department: "Restaurant",
      salesPoint: "Main Restaurant",
      category: "Mains",
      priceNgn: 31e3,
      active: true,
      linkedInventoryId: null,
      linkedInventoryQty: 0
    },
    {
      id: "mnu_5",
      name: "Executive Breakfast Buffet",
      department: "Restaurant",
      salesPoint: "Main Restaurant",
      category: "Breakfast",
      priceNgn: 18500,
      active: true,
      linkedInventoryId: null,
      linkedInventoryQty: 0
    },
    {
      id: "mnu_6",
      name: "Glenfiddich 18YO (Glass)",
      department: "Bar",
      salesPoint: "Sky Lounge Bar",
      category: "Spirits",
      priceNgn: 32e3,
      active: true,
      linkedInventoryId: "inv_3",
      linkedInventoryQty: 1
    },
    {
      id: "mnu_7",
      name: "Victoria Island Old Fashioned",
      department: "Bar",
      salesPoint: "Sky Lounge Bar",
      category: "Cocktails",
      priceNgn: 16e3,
      active: true,
      linkedInventoryId: "inv_3",
      linkedInventoryQty: 1
    },
    {
      id: "mnu_8",
      name: "Veuve Clicquot Brut NV (Bottle)",
      department: "Bar",
      salesPoint: "Sky Lounge Bar",
      category: "Champagne",
      priceNgn: 195e3,
      active: true,
      linkedInventoryId: "inv_4",
      linkedInventoryQty: 1
    },
    {
      id: "mnu_9",
      name: "Artisan Tapas & Charcuterie Board",
      department: "Bar",
      salesPoint: "Sky Lounge Bar",
      category: "Small Plates",
      priceNgn: 36e3,
      active: true,
      linkedInventoryId: null,
      linkedInventoryQty: 0
    },
    {
      id: "mnu_10",
      name: "Chilled Chapman Pitcher",
      department: "Bar",
      salesPoint: "Pool Bar",
      category: "Mocktails",
      priceNgn: 12e3,
      active: true,
      linkedInventoryId: null,
      linkedInventoryQty: 0
    },
    {
      id: "mnu_11",
      name: "Poolside Club Sandwich & Fries",
      department: "Restaurant",
      salesPoint: "Pool Bar",
      category: "Light Bites",
      priceNgn: 16500,
      active: true,
      linkedInventoryId: null,
      linkedInventoryQty: 0
    }
  ];
  const posOrders = [
    {
      id: "ord_1",
      orderRef: "ORD-1001",
      department: "Restaurant",
      salesPoint: "Main Restaurant",
      tableOrRoom: "Room 201",
      folioId: "fol_seed_1",
      roomNumber: "201",
      guestName: "Olumide Babatunde",
      items: [
        { itemId: "mnu_1", name: "Chargrilled Atlantic Prawns & Jollof Risotto", qty: 1, unitPriceNgn: 28e3, lineTotalNgn: 28e3 },
        { itemId: "mnu_3", name: "Lagos Lobster Bisque", qty: 1, unitPriceNgn: 14e3, lineTotalNgn: 14e3 }
      ],
      subtotalNgn: 42e3,
      discountNgn: 0,
      totalNgn: 42e3,
      paymentMethod: "Room Charge",
      status: "Settled",
      staffId: "stf_pos1",
      staffName: "Toluwanimi Adeyemi",
      createdAt: `${yesterday}T20:10:00+01:00`,
      settledAt: `${yesterday}T20:10:00+01:00`
    },
    {
      id: "ord_2",
      orderRef: "ORD-1002",
      department: "Bar",
      salesPoint: "Sky Lounge Bar",
      tableOrRoom: "Room 301",
      folioId: "fol_seed_3",
      roomNumber: "301",
      guestName: "Dr. Kolawole Martins",
      items: [
        { itemId: "mnu_6", name: "Glenfiddich 18YO (Glass)", qty: 1, unitPriceNgn: 32e3, lineTotalNgn: 32e3 },
        { itemId: "mnu_9", name: "Artisan Tapas & Charcuterie Board", qty: 1, unitPriceNgn: 36e3, lineTotalNgn: 36e3 }
      ],
      subtotalNgn: 68e3,
      discountNgn: 0,
      totalNgn: 68e3,
      paymentMethod: "Room Charge",
      status: "Settled",
      staffId: "stf_pos1",
      staffName: "Toluwanimi Adeyemi",
      createdAt: `${today}T00:15:00+01:00`,
      settledAt: `${today}T00:15:00+01:00`
    },
    {
      id: "ord_3",
      orderRef: "ORD-1003",
      department: "Restaurant",
      salesPoint: "Main Restaurant",
      tableOrRoom: "Table 04",
      folioId: null,
      roomNumber: null,
      guestName: "Walk-in Guest",
      items: [
        { itemId: "mnu_5", name: "Executive Breakfast Buffet", qty: 2, unitPriceNgn: 18500, lineTotalNgn: 37e3 }
      ],
      subtotalNgn: 37e3,
      discountNgn: 0,
      totalNgn: 37e3,
      paymentMethod: "POS",
      terminalPayment: {
        terminalId: "TID-20410922",
        terminalLabel: "Main Restaurant Paystack #01",
        provider: "Paystack Terminal",
        rrn: "432009184421",
        authCode: "849201",
        cardScheme: "Mastercard",
        maskedPan: "**** 4829",
        settledAt: `${today}T09:10:00+01:00`
      },
      status: "Preparing",
      staffId: "stf_pos1",
      staffName: "Toluwanimi Adeyemi",
      createdAt: `${today}T09:10:00+01:00`,
      settledAt: `${today}T09:10:00+01:00`
    },
    {
      id: "ord_4",
      orderRef: "ORD-1004",
      department: "Bar",
      salesPoint: "Pool Bar",
      tableOrRoom: "Cabana 2",
      folioId: null,
      roomNumber: null,
      guestName: "Walk-in Guest",
      items: [
        { itemId: "mnu_10", name: "Chilled Chapman Pitcher", qty: 2, unitPriceNgn: 12e3, lineTotalNgn: 24e3 }
      ],
      subtotalNgn: 24e3,
      discountNgn: 0,
      totalNgn: 24e3,
      paymentMethod: "Cash",
      voidStatus: "Flagged for Void",
      voidReason: "Guest changed order from 2x Chapman Pitcher to bottle service before kitchen pour.",
      status: "Pending",
      staffId: "stf_pos1",
      staffName: "Toluwanimi Adeyemi",
      createdAt: `${today}T11:20:00+01:00`,
      settledAt: `${today}T11:20:00+01:00`
    },
    {
      id: "ord_5",
      orderRef: "ORD-1005",
      department: "Restaurant",
      salesPoint: "Main Restaurant",
      tableOrRoom: "Room 201",
      folioId: "fol_seed_1",
      roomNumber: "201",
      guestName: "Olumide Babatunde",
      items: [
        { itemId: "mnu_4", name: "Suya-Spiced Lamb Chops", qty: 1, unitPriceNgn: 31e3, lineTotalNgn: 31e3 }
      ],
      subtotalNgn: 31e3,
      discountNgn: 0,
      totalNgn: 31e3,
      paymentMethod: "Room Charge",
      folioChargeStatus: "Pending Front Desk Receipt",
      status: "Served",
      staffId: "stf_pos2",
      staffName: "Samuel Osei",
      createdAt: `${today}T12:10:00+01:00`,
      settledAt: null
    }
  ];
  const pendingFolioCharges = [
    {
      id: "fchg_1",
      chargeRef: "FCHG-2611-01",
      sourceType: "POS",
      sourceOrderId: "ord_5",
      sourceOrderRef: "ORD-1005",
      department: "Restaurant",
      salesPoint: "Main Restaurant",
      folioId: "fol_seed_1",
      roomNumber: "201",
      guestName: "Olumide Babatunde",
      description: "POS Order ORD-1005 (1x Suya-Spiced Lamb Chops)",
      items: [
        { itemId: "mnu_4", name: "Suya-Spiced Lamb Chops", qty: 1, unitPriceNgn: 31e3, lineTotalNgn: 31e3 }
      ],
      amountNgn: 31e3,
      submittedByStaffId: "stf_pos2",
      submittedByName: "Samuel Osei",
      status: "Pending Front Desk Receipt",
      reviewedByStaffId: null,
      reviewedByName: null,
      rejectionReason: "",
      createdAt: `${today}T12:10:00+01:00`,
      resolvedAt: null
    }
  ];
  const laundryServices = [
    { id: "lnd_svc_1", name: "2-Piece Business Suit (Dry Clean)", category: "Dry Clean", priceNgn: 9e3, active: true },
    { id: "lnd_svc_2", name: "Dress Shirt / Blouse (Wash & Press)", category: "Wash & Fold", priceNgn: 3500, active: true },
    { id: "lnd_svc_3", name: "Agbada / Traditional Attire (Delicate)", category: "Dry Clean", priceNgn: 12500, active: true },
    { id: "lnd_svc_4", name: "Express 2-Hour Steam Press", category: "Express Press", priceNgn: 5e3, active: true },
    { id: "lnd_svc_5", name: "Casual Laundry Bag (Per Kg)", category: "Wash & Fold", priceNgn: 4500, active: true }
  ];
  const laundryOrders = [
    {
      id: "lnd_1",
      orderRef: "LND-401",
      guestName: "Amara Chukwu",
      roomNumber: "202",
      folioId: "fol_seed_2",
      items: [
        { itemId: "lnd_svc_1", name: "2-Piece Business Suit (Dry Clean)", qty: 2, unitPriceNgn: 9e3, lineTotalNgn: 18e3 }
      ],
      totalNgn: 18e3,
      paymentMethod: "Room Charge",
      status: "Ready",
      staffId: "stf_lnd1",
      staffName: "Bamidele Yusuf",
      createdAt: `${yesterday}T11:30:00+01:00`,
      updatedAt: `${today}T08:15:00+01:00`
    },
    {
      id: "lnd_2",
      orderRef: "LND-402",
      guestName: "Olumide Babatunde",
      roomNumber: "201",
      folioId: "fol_seed_1",
      items: [
        { itemId: "lnd_svc_2", name: "Dress Shirt / Blouse (Wash & Press)", qty: 3, unitPriceNgn: 3500, lineTotalNgn: 10500 }
      ],
      totalNgn: 10500,
      paymentMethod: "Cash",
      status: "Washing",
      staffId: "stf_lnd1",
      staffName: "Bamidele Yusuf",
      createdAt: `${today}T09:45:00+01:00`,
      updatedAt: `${today}T10:05:00+01:00`
    }
  ];
  const inventoryItems = [
    {
      id: "inv_1",
      sku: "FB-PRW-01",
      name: "Fresh Atlantic King Prawns (Portion)",
      department: "Restaurant",
      unit: "portions",
      storeStock: 60,
      departmentStock: 14,
      currentStock: 60,
      reorderLevel: 20,
      departmentReorderLevel: 10,
      unitCostNgn: 9500
    },
    {
      id: "inv_2",
      sku: "FB-RIB-02",
      name: "Dry-Aged Ribeye Cuts (300g)",
      department: "Restaurant",
      unit: "cuts",
      storeStock: 28,
      departmentStock: 5,
      currentStock: 28,
      reorderLevel: 15,
      departmentReorderLevel: 8,
      unitCostNgn: 16500
    },
    {
      id: "inv_3",
      sku: "BAR-GLF-18",
      name: "Glenfiddich 18YO Single Malt (Shots)",
      department: "Bar",
      unit: "shots",
      storeStock: 36,
      departmentStock: 12,
      currentStock: 36,
      reorderLevel: 12,
      departmentReorderLevel: 6,
      unitCostNgn: 11e3
    },
    {
      id: "inv_4",
      sku: "BAR-VCB-01",
      name: "Veuve Clicquot Brut NV (750ml)",
      department: "Bar",
      unit: "bottles",
      storeStock: 10,
      departmentStock: 2,
      currentStock: 10,
      reorderLevel: 8,
      departmentReorderLevel: 4,
      unitCostNgn: 118e3
    },
    {
      id: "inv_5",
      sku: "HK-LIN-01",
      name: "Egyptian Cotton King Linen Set",
      department: "Housekeeping",
      unit: "sets",
      storeStock: 45,
      departmentStock: 16,
      currentStock: 45,
      reorderLevel: 15,
      departmentReorderLevel: 8,
      unitCostNgn: 38e3
    },
    {
      id: "inv_6",
      sku: "LND-SOL-01",
      name: "Eco Dry-Clean Solvent (Litres)",
      department: "Laundry",
      unit: "litres",
      storeStock: 24,
      departmentStock: 6,
      currentStock: 24,
      reorderLevel: 12,
      departmentReorderLevel: 6,
      unitCostNgn: 6200
    }
  ];
  const stockRequisitions = [
    {
      id: "sreq_1",
      reqRef: "REQ-2611-01",
      itemId: "inv_2",
      itemName: "Dry-Aged Ribeye Cuts (300g) (+1 more)",
      department: "Restaurant",
      quantityRequested: 18,
      items: [
        {
          id: "rln_1",
          itemId: "inv_2",
          sku: "FB-RIB-02",
          itemName: "Dry-Aged Ribeye Cuts (300g)",
          unit: "cuts",
          quantityRequested: 10,
          quantityReleased: 0,
          unitCostNgn: 16500,
          status: "Pending",
          decisionByName: null,
          decisionAt: null
        },
        {
          id: "rln_2",
          itemId: "inv_1",
          sku: "FB-PRW-01",
          itemName: "Fresh Atlantic King Prawns (Portion)",
          unit: "portions",
          quantityRequested: 8,
          quantityReleased: 0,
          unitCostNgn: 9500,
          status: "Pending",
          decisionByName: null,
          decisionAt: null
        }
      ],
      estimatedCostNgn: 241e3,
      requestedByStaffId: "stf_pos1",
      requestedByName: "Toluwanimi Adeyemi",
      notes: "Weekend dinner service kitchen prep requisition",
      status: "Pending",
      approvedByName: null,
      createdAt: `${today}T08:00:00+01:00`,
      resolvedAt: null
    },
    {
      id: "sreq_2",
      reqRef: "REQ-2611-02",
      itemId: "inv_4",
      itemName: "Veuve Clicquot Brut NV (750ml) (+1 more)",
      department: "Bar",
      quantityRequested: 12,
      items: [
        {
          id: "rln_3",
          itemId: "inv_4",
          sku: "BAR-VCB-01",
          itemName: "Veuve Clicquot Brut NV (750ml)",
          unit: "bottles",
          quantityRequested: 4,
          quantityReleased: 0,
          unitCostNgn: 118e3,
          status: "Pending",
          decisionByName: null,
          decisionAt: null
        },
        {
          id: "rln_4",
          itemId: "inv_3",
          sku: "BAR-GLF-18",
          itemName: "Glenfiddich 18YO Single Malt (Shots)",
          unit: "shots",
          quantityRequested: 8,
          quantityReleased: 0,
          unitCostNgn: 11e3,
          status: "Pending",
          decisionByName: null,
          decisionAt: null
        }
      ],
      estimatedCostNgn: 56e4,
      requestedByStaffId: "stf_pos2",
      requestedByName: "Samuel Osei",
      notes: "Sky Lounge Bar VIP table stock",
      status: "Pending",
      approvedByName: null,
      createdAt: `${today}T09:15:00+01:00`,
      resolvedAt: null
    }
  ];
  const purchaseCommitments = [
    {
      id: "po_1",
      poRef: "PO-2611-001",
      supplierName: "Eko Prime Meats & Seafood Ltd",
      department: "Restaurant",
      description: "Weekly prime seafood & dry-aged beef supply commitment",
      amountNgn: 68e4,
      status: "Approved",
      createdByName: "Ibrahim Danjuma",
      approvedByName: "Adaobi Okafor",
      createdAt: `${yesterday}T16:00:00+01:00`
    },
    {
      id: "po_2",
      poRef: "PO-2611-002",
      supplierName: "Victoria Island Fine Cellars",
      department: "Bar",
      description: "Champagne & single malt replenishment allocation",
      amountNgn: 1416e3,
      status: "Pending",
      createdByName: "Ibrahim Danjuma",
      approvedByName: null,
      createdAt: `${today}T09:20:00+01:00`
    }
  ];
  const inventoryMovements = [
    {
      id: "imv_1",
      itemId: "inv_1",
      itemName: "Fresh Atlantic King Prawns (Portion)",
      department: "Restaurant",
      location: "Department",
      movementType: "Deduction",
      quantityDelta: -1,
      previousStock: 15,
      newStock: 14,
      reference: "ORD-1001",
      unitCostNgn: 9500,
      staffName: "Toluwanimi Adeyemi",
      createdAt: `${yesterday}T20:10:00+01:00`
    },
    {
      id: "imv_2",
      itemId: "inv_3",
      itemName: "Glenfiddich 18YO Single Malt (Shots)",
      department: "Bar",
      location: "Department",
      movementType: "Deduction",
      quantityDelta: -1,
      previousStock: 13,
      newStock: 12,
      reference: "ORD-1002",
      unitCostNgn: 11e3,
      staffName: "Toluwanimi Adeyemi",
      createdAt: `${today}T00:15:00+01:00`
    },
    {
      id: "imv_rel_1",
      itemId: "inv_1",
      itemName: "Fresh Atlantic King Prawns (Portion)",
      department: "Restaurant",
      location: "Central Store",
      movementType: "Store Release",
      quantityDelta: -15,
      previousStock: 75,
      newStock: 60,
      reference: "REQ-2611-00",
      unitCostNgn: 9500,
      notes: "Released from Central Store to Main Restaurant cold-room",
      staffName: "Ibrahim Danjuma",
      createdAt: `${yesterday}T11:30:00+01:00`
    },
    {
      id: "imv_rel_1_dept",
      itemId: "inv_1",
      itemName: "Fresh Atlantic King Prawns (Portion)",
      department: "Restaurant",
      location: "Department",
      movementType: "Requisition",
      quantityDelta: 15,
      previousStock: 0,
      newStock: 15,
      reference: "REQ-2611-00",
      unitCostNgn: 9500,
      staffName: "Ibrahim Danjuma",
      createdAt: `${yesterday}T11:30:00+01:00`
    },
    {
      id: "imv_rel_2",
      itemId: "inv_3",
      itemName: "Glenfiddich 18YO Single Malt (Shots)",
      department: "Bar",
      location: "Central Store",
      movementType: "Store Release",
      quantityDelta: -12,
      previousStock: 48,
      newStock: 36,
      reference: "REQ-2611-00",
      unitCostNgn: 11e3,
      notes: "Released from Central Store to Sky Lounge Bar",
      staffName: "Ibrahim Danjuma",
      createdAt: `${yesterday}T11:30:00+01:00`
    },
    {
      id: "imv_rel_3",
      itemId: "inv_5",
      itemName: "Egyptian Cotton King Linen Set",
      department: "Housekeeping",
      location: "Central Store",
      movementType: "Store Release",
      quantityDelta: -10,
      previousStock: 55,
      newStock: 45,
      reference: "REQ-2611-00",
      unitCostNgn: 38e3,
      notes: "Issued from Central Store to Housekeeping floor linen pantry",
      staffName: "Ibrahim Danjuma",
      createdAt: `${yesterday}T10:15:00+01:00`
    },
    {
      id: "imv_rel_4",
      itemId: "inv_6",
      itemName: "Eco Dry-Clean Solvent (Litres)",
      department: "Laundry",
      location: "Central Store",
      movementType: "Store Release",
      quantityDelta: -6,
      previousStock: 30,
      newStock: 24,
      reference: "REQ-2611-00",
      unitCostNgn: 6200,
      notes: "Issued from Central Store to Laundry Desk",
      staffName: "Ibrahim Danjuma",
      createdAt: `${yesterday}T09:40:00+01:00`
    },
    {
      id: "imv_grn_1",
      itemId: "inv_1",
      itemName: "Fresh Atlantic King Prawns (Portion)",
      department: "Restaurant",
      location: "Central Store",
      movementType: "Restock",
      quantityDelta: 40,
      previousStock: 35,
      newStock: 75,
      reference: "GRN-2611-01",
      supplierName: "Eko Prime Meats & Seafood Ltd",
      unitCostNgn: 9500,
      notes: "Multi-item Central Store delivery verified",
      staffName: "Ibrahim Danjuma",
      createdAt: `${twoDaysAgo}T14:20:00+01:00`
    },
    {
      id: "imv_grn_2",
      itemId: "inv_3",
      itemName: "Glenfiddich 18YO Single Malt (Shots)",
      department: "Bar",
      location: "Central Store",
      movementType: "Restock",
      quantityDelta: 24,
      previousStock: 24,
      newStock: 48,
      reference: "GRN-2611-01",
      supplierName: "Eko Prime Meats & Seafood Ltd",
      unitCostNgn: 11e3,
      notes: "Multi-item Central Store delivery verified",
      staffName: "Ibrahim Danjuma",
      createdAt: `${twoDaysAgo}T14:20:00+01:00`
    },
    {
      id: "imv_grn_3",
      itemId: "inv_5",
      itemName: "Egyptian Cotton King Linen Set",
      department: "Housekeeping",
      location: "Central Store",
      movementType: "Restock",
      quantityDelta: 30,
      previousStock: 25,
      newStock: 55,
      reference: "GRN-2611-02",
      supplierName: "Lagos Luxury Textiles Ltd",
      unitCostNgn: 38e3,
      notes: "Linen replenishment batch received into Central Store",
      staffName: "Ibrahim Danjuma",
      createdAt: `${threeDaysAgo}T12:00:00+01:00`
    }
  ];
  const ledgerTransactions = [
    {
      id: "ltx_1",
      txRef: "TX-2611-0980",
      dateLagos: fiveDaysAgo,
      department: "Accommodation",
      salesPoint: "Front Desk",
      txType: "Revenue",
      paymentMethod: "Bank Transfer",
      amountNgn: 53e4,
      description: "Executive Suite corporate block settlement",
      folioId: null,
      reservationId: null,
      staffId: "stf_fd1",
      staffName: "Chinedu Eze",
      createdAt: `${fiveDaysAgo}T16:10:00+01:00`
    },
    {
      id: "ltx_2",
      txRef: "TX-2611-0985",
      dateLagos: threeDaysAgo,
      department: "Restaurant",
      salesPoint: "Main Restaurant",
      txType: "Revenue",
      paymentMethod: "POS",
      amountNgn: 184e3,
      description: "Dinner service private dining settlement",
      folioId: null,
      reservationId: null,
      staffId: "stf_pos1",
      staffName: "Toluwanimi Adeyemi",
      createdAt: `${threeDaysAgo}T21:30:00+01:00`
    },
    {
      id: "ltx_3",
      txRef: "TX-2611-0992",
      dateLagos: threeDaysAgo,
      department: "Accommodation",
      salesPoint: "Front Desk",
      txType: "Revenue",
      paymentMethod: "Bank Transfer",
      amountNgn: 115e3,
      description: "Room 102 check-in deposit (Tunde Bakare)",
      folioId: "fol_seed_past",
      reservationId: "res_seed_past",
      staffId: "stf_fd1",
      staffName: "Chinedu Eze",
      createdAt: `${threeDaysAgo}T14:02:00+01:00`
    },
    {
      id: "ltx_4",
      txRef: "TX-2611-1005",
      dateLagos: twoDaysAgo,
      department: "Accommodation",
      salesPoint: "Front Desk",
      txType: "Discount",
      paymentMethod: "N/A",
      amountNgn: 15e3,
      description: "Corporate negotiated rate allowance (Room 202)",
      folioId: "fol_seed_2",
      reservationId: "res_seed_2",
      staffId: "stf_fd1",
      staffName: "Chinedu Eze",
      createdAt: `${twoDaysAgo}T15:01:00+01:00`
    },
    {
      id: "ltx_5",
      txRef: "TX-2611-1006",
      dateLagos: twoDaysAgo,
      department: "Accommodation",
      salesPoint: "Front Desk",
      txType: "Revenue",
      paymentMethod: "Bank Transfer",
      amountNgn: 15e4,
      description: "Room 202 advance transfer deposit (Amara Chukwu)",
      folioId: "fol_seed_2",
      reservationId: "res_seed_2",
      staffId: "stf_fd1",
      staffName: "Chinedu Eze",
      createdAt: `${twoDaysAgo}T15:02:00+01:00`
    },
    {
      id: "ltx_6",
      txRef: "TX-2611-1002",
      dateLagos: yesterday,
      department: "Accommodation",
      salesPoint: "Front Desk",
      txType: "Revenue",
      paymentMethod: "POS",
      amountNgn: 2e5,
      description: "Room 201 check-in deposit (Olumide Babatunde)",
      folioId: "fol_seed_1",
      reservationId: "res_seed_1",
      staffId: "stf_fd1",
      staffName: "Chinedu Eze",
      createdAt: `${yesterday}T14:16:00+01:00`
    },
    {
      id: "ltx_7",
      txRef: "TX-2611-1009",
      dateLagos: yesterday,
      department: "Accommodation",
      salesPoint: "Front Desk",
      txType: "Revenue",
      paymentMethod: "POS",
      amountNgn: 3e5,
      description: "Room 301 walk-in deposit (Dr. Kolawole Martins)",
      folioId: "fol_seed_3",
      reservationId: "res_seed_3",
      staffId: "stf_fd1",
      staffName: "Chinedu Eze",
      createdAt: `${yesterday}T13:26:00+01:00`
    },
    {
      id: "ltx_8",
      txRef: "TX-2611-1010B",
      dateLagos: yesterday,
      department: "Bar",
      salesPoint: "Sky Lounge Bar",
      txType: "Revenue",
      paymentMethod: "Cash",
      amountNgn: 94e3,
      description: "Sky Lounge Bar evening walk-in sales",
      folioId: null,
      reservationId: null,
      staffId: "stf_pos1",
      staffName: "Toluwanimi Adeyemi",
      createdAt: `${yesterday}T22:40:00+01:00`
    },
    {
      id: "ltx_9",
      txRef: "TX-2611-1011",
      dateLagos: today,
      department: "Accommodation",
      salesPoint: "Front Desk",
      txType: "Revenue",
      paymentMethod: "POS",
      amountNgn: 23e4,
      description: "Room 102 final checkout settlement (Tunde Bakare)",
      folioId: "fol_seed_past",
      reservationId: "res_seed_past",
      staffId: "stf_fd1",
      staffName: "Chinedu Eze",
      createdAt: `${today}T08:30:00+01:00`
    },
    {
      id: "ltx_10",
      txRef: "TX-2611-1012",
      dateLagos: today,
      department: "Restaurant",
      salesPoint: "Main Restaurant",
      txType: "Revenue",
      paymentMethod: "POS",
      amountNgn: 37e3,
      description: "POS Order ORD-1003 (Executive Breakfast Buffet x2)",
      folioId: null,
      reservationId: null,
      staffId: "stf_pos1",
      staffName: "Toluwanimi Adeyemi",
      createdAt: `${today}T09:10:00+01:00`
    },
    {
      id: "ltx_11",
      txRef: "TX-2611-1013",
      dateLagos: today,
      department: "Laundry",
      salesPoint: "Laundry Desk",
      txType: "Revenue",
      paymentMethod: "Cash",
      amountNgn: 10500,
      description: "Laundry Order LND-402 cash settlement",
      folioId: null,
      reservationId: null,
      staffId: "stf_lnd1",
      staffName: "Bamidele Yusuf",
      createdAt: `${today}T09:45:00+01:00`
    },
    {
      id: "ltx_12",
      txRef: "TX-2611-1014",
      dateLagos: today,
      department: "Bar",
      salesPoint: "Pool Bar",
      txType: "Revenue",
      paymentMethod: "Cash",
      amountNgn: 24e3,
      description: "POS Order ORD-1004 (Chilled Chapman Pitcher x2)",
      folioId: null,
      reservationId: null,
      staffId: "stf_pos1",
      staffName: "Toluwanimi Adeyemi",
      createdAt: `${today}T11:20:00+01:00`
    },
    {
      id: "ltx_13",
      txRef: "TX-2611-1015",
      dateLagos: yesterday,
      department: "Accommodation",
      salesPoint: "Front Desk",
      txType: "Refund",
      paymentMethod: "Bank Transfer",
      amountNgn: 25e3,
      description: "Partial deposit refund for cancelled airport shuttle",
      folioId: null,
      reservationId: null,
      staffId: "stf_fin1",
      staffName: "Folake Balogun",
      createdAt: `${yesterday}T17:15:00+01:00`
    }
  ];
  const expenses = [
    {
      id: "exp_1",
      expenseRef: "EXP-2611-01",
      department: "Housekeeping",
      category: "Utilities & Diesel",
      description: "Standby generator AGO diesel replenishment (500L)",
      amountNgn: 625e3,
      paymentMethod: "Bank Transfer",
      recordedByName: "Folake Balogun",
      dateLagos: yesterday,
      createdAt: `${yesterday}T10:30:00+01:00`
    },
    {
      id: "exp_2",
      expenseRef: "EXP-2611-02",
      department: "Restaurant",
      category: "Fresh Produce",
      description: "Morning market fresh herbs, citrus & local greens",
      amountNgn: 48500,
      paymentMethod: "Cash",
      recordedByName: "Toluwanimi Adeyemi",
      dateLagos: today,
      createdAt: `${today}T07:20:00+01:00`
    }
  ];
  const approvals = [
    {
      id: "app_1",
      reqRef: "APR-2611-01",
      requestType: "Discount",
      department: "Front Desk",
      title: "15% Diplomatic Stay Discount \u2014 Room 402",
      description: "Requested 15% multi-night diplomatic concession on Penthouse reservation GLM-2611-0105",
      amountNgn: 279e3,
      targetId: "res_seed_5",
      requestedByStaffId: "stf_fd1",
      requestedByName: "Chinedu Eze",
      status: "Pending",
      reviewedByName: null,
      reviewNotes: "",
      createdAt: `${today}T08:50:00+01:00`,
      resolvedAt: null
    },
    {
      id: "app_2",
      reqRef: "APR-2611-02",
      requestType: "Purchase Commitment",
      department: "Bar",
      title: "Approve PO-2611-002 \u2014 Fine Cellars",
      description: "Veuve Clicquot & Glenfiddich replenishment commitment",
      amountNgn: 1416e3,
      targetId: "po_2",
      requestedByStaffId: "stf_inv1",
      requestedByName: "Ibrahim Danjuma",
      status: "Pending",
      reviewedByName: null,
      reviewNotes: "",
      createdAt: `${today}T09:20:00+01:00`,
      resolvedAt: null
    }
  ];
  const shiftReports = [
    {
      id: "shf_1",
      shiftRef: "SHF-2611-FD-24H",
      staffId: "stf_fd1",
      staffName: "Chinedu Eze",
      department: "Front Desk",
      salesPoint: "Front Desk",
      shiftDate: today,
      status: "Open",
      expectedCashNgn: 0,
      expectedPosNgn: 23e4,
      expectedTransferNgn: 0,
      declaredCashNgn: 0,
      declaredPosNgn: 0,
      declaredTransferNgn: 0,
      varianceNgn: 0,
      notes: "24h Front Desk shift active (07:30 - 07:30 WAT)",
      openedAt: `${today}T07:30:00+01:00`,
      submittedAt: null
    },
    {
      id: "shf_2",
      shiftRef: "SHF-2611-FB-24H",
      staffId: "stf_pos1",
      staffName: "Toluwanimi Adeyemi",
      department: "Restaurant",
      salesPoint: "Main Restaurant",
      shiftDate: today,
      status: "Open",
      expectedCashNgn: 24e3,
      expectedPosNgn: 37e3,
      expectedTransferNgn: 0,
      declaredCashNgn: 0,
      declaredPosNgn: 0,
      declaredTransferNgn: 0,
      varianceNgn: 0,
      notes: "24h Restaurant & Pool Bar cycle (07:30 - 07:30 WAT)",
      openedAt: `${today}T07:30:00+01:00`,
      submittedAt: null
    },
    {
      id: "shf_3",
      shiftRef: "SHF-2611-BAR-24H",
      staffId: "stf_pos2",
      staffName: "Samuel Osei",
      department: "Bar",
      salesPoint: "Sky Lounge Bar",
      shiftDate: today,
      status: "Open",
      expectedCashNgn: 0,
      expectedPosNgn: 0,
      expectedTransferNgn: 0,
      declaredCashNgn: 0,
      declaredPosNgn: 0,
      declaredTransferNgn: 0,
      varianceNgn: 0,
      notes: "24h Sky Lounge Bar shift (07:30 - 07:30 WAT)",
      openedAt: `${today}T07:30:00+01:00`,
      submittedAt: null
    },
    {
      id: "shf_4",
      shiftRef: "SHF-2611-FD-YD",
      staffId: "stf_fd1",
      staffName: "Chinedu Eze",
      department: "Front Desk",
      salesPoint: "Front Desk",
      shiftDate: yesterday,
      status: "Submitted",
      expectedCashNgn: 0,
      expectedPosNgn: 5e5,
      expectedTransferNgn: 0,
      declaredCashNgn: 0,
      declaredPosNgn: 5e5,
      declaredTransferNgn: 0,
      varianceNgn: 0,
      notes: "Yesterday 24h Front Desk cycle reconciled cleanly at 07:30 WAT",
      openedAt: `${yesterday}T07:30:00+01:00`,
      submittedAt: `${today}T07:28:00+01:00`
    },
    {
      id: "shf_5",
      shiftRef: "SHF-2611-FD-YD2",
      staffId: "stf_fd2",
      staffName: "Kemi Adewale",
      department: "Front Desk",
      salesPoint: "Front Desk",
      shiftDate: yesterday,
      status: "Submitted",
      expectedCashNgn: 45e3,
      expectedPosNgn: 145e3,
      expectedTransferNgn: 115e3,
      declaredCashNgn: 45e3,
      declaredPosNgn: 145e3,
      declaredTransferNgn: 115e3,
      varianceNgn: 0,
      notes: "24h arrivals desk handover (07:30 - 07:30 WAT)",
      openedAt: `${yesterday}T07:30:00+01:00`,
      submittedAt: `${today}T07:25:00+01:00`
    },
    {
      id: "shf_6",
      shiftRef: "SHF-2611-WT-YD",
      staffId: "stf_pos1",
      staffName: "Toluwanimi Adeyemi",
      department: "Bar",
      salesPoint: "Sky Lounge Bar",
      shiftDate: yesterday,
      status: "Submitted",
      expectedCashNgn: 94e3,
      expectedPosNgn: 0,
      expectedTransferNgn: 0,
      declaredCashNgn: 94e3,
      declaredPosNgn: 0,
      declaredTransferNgn: 0,
      varianceNgn: 0,
      notes: "Sky Lounge 24h cash handover (07:30 - 07:30 WAT)",
      openedAt: `${yesterday}T07:30:00+01:00`,
      submittedAt: `${today}T07:20:00+01:00`
    },
    {
      id: "shf_7",
      shiftRef: "SHF-2611-FD-2D",
      staffId: "stf_fd1",
      staffName: "Chinedu Eze",
      department: "Front Desk",
      salesPoint: "Front Desk",
      shiftDate: twoDaysAgo,
      status: "Reconciled",
      expectedCashNgn: 0,
      expectedPosNgn: 0,
      expectedTransferNgn: 15e4,
      declaredCashNgn: 0,
      declaredPosNgn: 0,
      declaredTransferNgn: 15e4,
      varianceNgn: 0,
      notes: "24h shift reconciled \u2014 Advance deposit Rm 202 settled",
      openedAt: `${twoDaysAgo}T07:30:00+01:00`,
      submittedAt: `${yesterday}T07:25:00+01:00`
    }
  ];
  const rfidCards = [
    {
      id: "rfid_1",
      cardUid: "GLM-RF-8841A",
      label: "Room 201 Primary Keycard",
      boundRoomId: "rm_201",
      boundRoomNumber: "201",
      boundByName: "ICT Officer",
      boundAt: `${threeDaysAgo}T09:00:00+01:00`,
      lockSyncStatus: "Synced",
      roomId: "rm_201",
      roomNumber: "201",
      reservationId: "res_seed_1",
      guestName: "Olumide Babatunde",
      status: "Active",
      issuedAt: `${yesterday}T14:15:00+01:00`,
      revokedAt: null,
      issuedByName: "Automated Check-In Rule"
    },
    {
      id: "rfid_2",
      cardUid: "GLM-RF-8842B",
      label: "Room 202 Primary Keycard",
      boundRoomId: "rm_202",
      boundRoomNumber: "202",
      boundByName: "ICT Officer",
      boundAt: `${threeDaysAgo}T09:05:00+01:00`,
      lockSyncStatus: "Synced",
      roomId: "rm_202",
      roomNumber: "202",
      reservationId: "res_seed_2",
      guestName: "Amara Chukwu",
      status: "Active",
      issuedAt: `${twoDaysAgo}T15:00:00+01:00`,
      revokedAt: null,
      issuedByName: "Automated Check-In Rule"
    },
    {
      id: "rfid_3",
      cardUid: "GLM-RF-8843C",
      label: "Room 301 Primary Keycard",
      boundRoomId: "rm_301",
      boundRoomNumber: "301",
      boundByName: "ICT Officer",
      boundAt: `${threeDaysAgo}T09:10:00+01:00`,
      lockSyncStatus: "Synced",
      roomId: "rm_301",
      roomNumber: "301",
      reservationId: "res_seed_3",
      guestName: "Dr. Kolawole Martins",
      status: "Active",
      issuedAt: `${yesterday}T13:25:00+01:00`,
      revokedAt: null,
      issuedByName: "Automated Check-In Rule"
    },
    {
      id: "rfid_4",
      cardUid: "GLM-RF-8844D",
      label: "Keycard #04 (Revoked \u2014 ICT Clearance Needed)",
      boundRoomId: null,
      boundRoomNumber: null,
      boundByName: "ICT Officer",
      boundAt: null,
      lockSyncStatus: "Deactivated",
      roomId: null,
      roomNumber: null,
      reservationId: null,
      guestName: null,
      status: "Revoked",
      issuedAt: `${threeDaysAgo}T14:00:00+01:00`,
      revokedAt: `${today}T08:30:00+01:00`,
      issuedByName: "ICT Officer"
    },
    {
      id: "rfid_5",
      cardUid: "GLM-RF-8845E",
      label: "Room 101 Pre-Bound Keycard",
      boundRoomId: "rm_101",
      boundRoomNumber: "101",
      boundByName: "ICT Officer",
      boundAt: `${twoDaysAgo}T10:00:00+01:00`,
      lockSyncStatus: "Standby",
      roomId: null,
      roomNumber: null,
      reservationId: null,
      guestName: null,
      status: "Standby",
      issuedAt: null,
      revokedAt: null,
      issuedByName: null
    },
    {
      id: "rfid_6",
      cardUid: "GLM-RF-8846F",
      label: "Room 102 Pre-Bound Keycard",
      boundRoomId: "rm_102",
      boundRoomNumber: "102",
      boundByName: "ICT Officer",
      boundAt: `${twoDaysAgo}T10:05:00+01:00`,
      lockSyncStatus: "Standby",
      roomId: null,
      roomNumber: null,
      reservationId: null,
      guestName: null,
      status: "Standby",
      issuedAt: null,
      revokedAt: null,
      issuedByName: null
    }
  ];
  const rfidAccessLogs = [
    {
      id: "rlog_1",
      cardUid: "GLM-RF-8841A",
      roomNumber: "201",
      guestName: "Olumide Babatunde",
      eventType: "Door Scan",
      staffId: "stf_fd1",
      staffName: "Chinedu Eze",
      staffRole: "Receptionist",
      result: "Granted",
      reason: "Active guest stay verified",
      scannedAt: `${today}T07:45:00+01:00`
    },
    {
      id: "rlog_2",
      cardUid: "GLM-RF-8844D",
      roomNumber: "102",
      guestName: "Tunde Bakare",
      eventType: "Door Scan",
      staffId: "stf_fd1",
      staffName: "Chinedu Eze",
      staffRole: "Receptionist",
      result: "Denied",
      reason: "Keycard revoked upon checkout settlement",
      scannedAt: `${today}T08:35:00+01:00`
    },
    {
      id: "rlog_3",
      cardUid: "GLM-RF-8842B",
      roomNumber: "305",
      guestName: "Ngozi Okonkwo",
      eventType: "Keycard Issued",
      staffId: "stf_fd_sup",
      staffName: "Uchechi Eze",
      staffRole: "Supervisor",
      result: "Granted",
      reason: "Guest check-in keycard encoded for Room 305",
      scannedAt: `${today}T06:50:00+01:00`
    },
    {
      id: "rlog_4",
      cardUid: "GLM-RF-8843C",
      roomNumber: "402",
      guestName: "Amina Yusuf",
      eventType: "Door Scan",
      staffId: "stf_ad2",
      staffName: "Emeka Nwankwo",
      staffRole: "Administrator",
      result: "Granted",
      reason: "Active guest RFID access verified",
      scannedAt: `${today}T09:12:00+01:00`
    },
    {
      id: "rlog_5",
      cardUid: "GLM-RF-8844D",
      roomNumber: "102",
      guestName: "Tunde Bakare",
      eventType: "Keycard Revoked",
      staffId: "stf_fd1",
      staffName: "Chinedu Eze",
      staffRole: "Receptionist",
      result: "Denied",
      reason: "Keycard revoked upon guest check-out",
      scannedAt: `${today}T08:30:00+01:00`
    }
  ];
  const activityLogs = [
    {
      id: "act_1",
      action: "Checkout & RFID Revocation",
      department: "Front Desk",
      actorName: "Chinedu Eze",
      actorRole: "Receptionist",
      details: "Settled Folio FOL-2611-0098 (Room 102), revoked GLM-RF-8844D, marked Room 102 Awaiting Cleaning",
      createdAt: `${today}T08:30:00+01:00`
    },
    {
      id: "act_2",
      action: "POS Order Created",
      department: "Restaurant",
      actorName: "Toluwanimi Adeyemi",
      actorRole: "Waiter",
      details: "Created ORD-1003 (\u20A637,000 via POS) at Main Restaurant",
      createdAt: `${today}T09:10:00+01:00`
    }
  ];
  const shiftLogs = [
    {
      id: "slg_1",
      logRef: "SLG-2611-01",
      logDate: today,
      shiftPeriod: SHIFT_WINDOW_LABEL,
      unit: "Front Desk",
      assignedStaffIds: ["stf_fd1", "stf_fd_sup"],
      assignedStaffNames: ["Chinedu Eze", "Uchechi Eze"],
      title: "VIP Check-In Preparation & Pending Folio Audit",
      activities: "Verified passport & NIN pre-registrations for incoming Executive Suite reservations. Audited open folios for Rooms 201, 202, and 301 and encoded spare RFID keycard stock.",
      handoverNotes: "Room 103 has 1 pending Sky Lounge charge in the receipt queue; confirm guest signature before 07:30 WAT shift rollover.",
      status: "Active",
      recordedByStaffId: "stf_fd_sup",
      recordedByName: "Uchechi Eze",
      recordedByRole: "Supervisor (Front Desk & Rooms)",
      reviewedByName: null,
      createdAt: `${today}T08:15:00+01:00`,
      updatedAt: `${today}T08:15:00+01:00`
    },
    {
      id: "slg_2",
      logRef: "SLG-2611-02",
      logDate: today,
      shiftPeriod: SHIFT_WINDOW_LABEL,
      unit: "Housekeeping",
      assignedStaffIds: ["stf_hk1"],
      assignedStaffNames: ["Ngozi Nwosu"],
      title: "Floor 1 & 2 Turnover Inspection & Linen Count",
      activities: "Completed 07:30 WAT shift briefing with room attendants. Inspected Room 101 and cleared Room 102 turnover following checkout. Verified fresh towel and amenity caddy levels per floor.",
      handoverNotes: "Room 204 plumbing valve check scheduled with maintenance before afternoon arrival window.",
      status: "Active",
      recordedByStaffId: "stf_hk1",
      recordedByName: "Ngozi Nwosu",
      recordedByRole: "Supervisor (Housekeeping)",
      reviewedByName: null,
      createdAt: `${today}T09:00:00+01:00`,
      updatedAt: `${today}T09:00:00+01:00`
    },
    {
      id: "slg_3",
      logRef: "SLG-2611-03",
      logDate: today,
      shiftPeriod: SHIFT_WINDOW_LABEL,
      unit: "Main Restaurant",
      assignedStaffIds: ["stf_pos1", "stf_pos_sup"],
      assignedStaffNames: ["Toluwanimi Adeyemi", "Tunde Ogunleye"],
      title: "Breakfast Buffet Service & Lunch Prep Briefing",
      activities: "Supervised continental & Nigerian breakfast service for 18 in-house guests. Verified Atlantic prawn & ribeye par levels on restaurant floor stock and submitted store requisition for evening covers.",
      handoverNotes: "Pool Bar chilled tonic & citrus restock delivered; evening grill menu specials briefed.",
      status: "Active",
      recordedByStaffId: "stf_pos_sup",
      recordedByName: "Tunde Ogunleye",
      recordedByRole: "Supervisor (Restaurant & Bar POS)",
      reviewedByName: null,
      createdAt: `${today}T10:30:00+01:00`,
      updatedAt: `${today}T10:30:00+01:00`
    },
    {
      id: "slg_4",
      logRef: "SLG-2611-04",
      logDate: yesterday,
      shiftPeriod: SHIFT_WINDOW_LABEL,
      unit: "Bar",
      assignedStaffIds: ["stf_pos2", "stf_pos1"],
      assignedStaffNames: ["Samuel Osei", "Toluwanimi Adeyemi"],
      title: "Sky Lounge 24h Service & Cellar Par Check",
      activities: "Managed lounge service and VIP bottle presentations across the 07:30 - 07:30 WAT cycle. Verified POS terminal batch close and balanced Sky Lounge cash float without variance.",
      handoverNotes: "Single Malt reserve running close to floor reorder threshold; morning supervisor to confirm store release.",
      status: "Handed Over",
      recordedByStaffId: "stf_pos_sup",
      recordedByName: "Tunde Ogunleye",
      recordedByRole: "Supervisor (Restaurant & Bar POS)",
      reviewedByName: null,
      createdAt: `${yesterday}T23:15:00+01:00`,
      updatedAt: `${today}T07:25:00+01:00`
    },
    {
      id: "slg_5",
      logRef: "SLG-2611-05",
      logDate: twoDaysAgo,
      shiftPeriod: SHIFT_WINDOW_LABEL,
      unit: "Laundry Desk",
      assignedStaffIds: ["stf_lnd1"],
      assignedStaffNames: ["Bamidele Yusuf"],
      title: "Express Press Turnaround & Detergent Store Release",
      activities: "Logged 6 guest laundry dockets with zero damage claims. Verified steam press pressure calibration and reconciled detergent usage against floor stock.",
      handoverNotes: "All express orders delivered before SLA cutoff.",
      status: "Reviewed",
      recordedByStaffId: "stf_lnd1",
      recordedByName: "Bamidele Yusuf",
      recordedByRole: "Supervisor (Laundry Desk)",
      reviewedByName: "Chukwudi Nnamdi",
      createdAt: `${twoDaysAgo}T15:20:00+01:00`,
      updatedAt: `${yesterday}T07:45:00+01:00`
    }
  ];
  const shiftHandovers = [
    {
      id: "hov_1",
      handoverRef: "HOV-2611-01",
      shiftDate: yesterday,
      shiftPeriod: SHIFT_WINDOW_LABEL,
      moduleScope: "POS",
      department: "Bar",
      unit: "Bar",
      outgoingStaffId: "stf_pos1",
      outgoingStaffName: "Toluwanimi Adeyemi",
      outgoingStaffRole: "Waiter",
      incomingStaffId: "stf_pos2",
      incomingStaffName: "Samuel Osei",
      summaryReport: "Closed Sky Lounge 24h bar shift with \u20A6148,500 POS and Cash sales settled. Terminal batch settled cleanly at 07:15 WAT.",
      cashFloatNgn: 2e4,
      stockAndEquipmentStatus: "Moniepoint terminal TID-20410945 online (98% battery). Glenfiddich floor stock at 12 shots.",
      pendingTasks: "Follow up with Central Store on REQ-2611-02 champagne restock.",
      status: "Acknowledged",
      acknowledgedByStaffId: "stf_pos2",
      acknowledgedByName: "Samuel Osei",
      acknowledgmentNote: "Float \u20A620,000 counted and terminal verified.",
      discrepancyFlagged: false,
      submittedAt: `${today}T07:20:00+01:00`,
      acknowledgedAt: `${today}T07:32:00+01:00`
    },
    {
      id: "hov_2",
      handoverRef: "HOV-2611-02",
      shiftDate: yesterday,
      shiftPeriod: SHIFT_WINDOW_LABEL,
      moduleScope: "Inventory",
      department: "Inventory",
      unit: "Inventory & Store",
      outgoingStaffId: "stf_ad2",
      outgoingStaffName: "Emeka Nwankwo",
      outgoingStaffRole: "Administrator",
      incomingStaffId: "stf_inv1",
      incomingStaffName: "Ibrahim Danjuma",
      summaryReport: "Completed GRN-2611-01 & GRN-2611-02 cold-room check and verified bin card physical balances for seafood and linen bays.",
      cashFloatNgn: 15e3,
      stockAndEquipmentStatus: "Walk-in freezer holding -18\xB0C. Central Store padlock & bin card ledger sealed.",
      pendingTasks: "Inspect and release Restaurant REQ-2611-01 and Bar REQ-2611-02 items.",
      status: "Acknowledged",
      acknowledgedByStaffId: "stf_inv1",
      acknowledgedByName: "Ibrahim Danjuma",
      acknowledgmentNote: "Physical cold-room stock matches bin card closing balances.",
      discrepancyFlagged: false,
      submittedAt: `${yesterday}T19:15:00+01:00`,
      acknowledgedAt: `${yesterday}T19:28:00+01:00`
    },
    {
      id: "hov_3",
      handoverRef: "HOV-2611-03",
      shiftDate: today,
      shiftPeriod: SHIFT_WINDOW_LABEL,
      moduleScope: "POS",
      department: "Restaurant",
      unit: "Main Restaurant",
      outgoingStaffId: "stf_pos_sup",
      outgoingStaffName: "Tunde Ogunleye",
      outgoingStaffRole: "Supervisor",
      incomingStaffId: "stf_pos1",
      incomingStaffName: "Toluwanimi Adeyemi",
      summaryReport: "Handing over Main Restaurant POS station for current 07:30 \u2013 07:30 WAT cycle. Breakfast cover settled; Paystack TID-20410922 printed EOD summary with zero variance.",
      cashFloatNgn: 25e3,
      stockAndEquipmentStatus: "Paystack Terminal #01 online with fresh thermal paper roll. Kitchen cold-room holds 14 King Prawn portions.",
      pendingTasks: "Confirm dinner table 04 reservation setup and track REQ-2611-01 release from Store.",
      status: "Pending Acknowledgment",
      acknowledgedByStaffId: null,
      acknowledgedByName: null,
      acknowledgmentNote: "",
      discrepancyFlagged: false,
      submittedAt: `${today}T07:28:00+01:00`,
      acknowledgedAt: null
    },
    {
      id: "hov_4",
      handoverRef: "HOV-2611-04",
      shiftDate: today,
      shiftPeriod: SHIFT_WINDOW_LABEL,
      moduleScope: "Inventory",
      department: "Inventory",
      unit: "Inventory & Store",
      outgoingStaffId: "stf_ad2",
      outgoingStaffName: "Emeka Nwankwo",
      outgoingStaffRole: "Administrator",
      incomingStaffId: "stf_inv1",
      incomingStaffName: "Ibrahim Danjuma",
      summaryReport: "Overnight Central Store security seal intact. Morning seafood and champagne requisition slips queued for individual line verification and release.",
      cashFloatNgn: 15e3,
      stockAndEquipmentStatus: "All 6 Central Store SKUs reconciled. Cold-room & dry store keys placed in Storekeeper lockbox.",
      pendingTasks: "Review REQ-2611-01 (Restaurant) & REQ-2611-02 (Bar) line by line and release available quantities.",
      status: "Pending Acknowledgment",
      acknowledgedByStaffId: null,
      acknowledgedByName: null,
      acknowledgmentNote: "",
      discrepancyFlagged: false,
      submittedAt: `${today}T07:29:00+01:00`,
      acknowledgedAt: null
    }
  ];
  const auditFindings = [
    {
      id: "aud_1",
      auditRef: "AUD-2611-01",
      shiftDate: yesterday,
      category: "Shift Variance",
      severity: "Low",
      targetRef: "SHF-2611-FD-YD",
      department: "Front Desk",
      title: "24h Shift Closeout Verified (07:30 - 07:30 WAT)",
      notes: "Front Desk POS terminal settlement (\u20A6500,000) matched Folios & Ledger transactions at 07:30 WAT rollover with \u20A60 variance.",
      status: "Cleared",
      auditorStaffId: "stf_aud1",
      auditorName: "Chukwudi Nnamdi",
      resolvedByName: "Chukwudi Nnamdi",
      createdAt: `${today}T07:40:00+01:00`,
      resolvedAt: `${today}T07:45:00+01:00`
    },
    {
      id: "aud_2",
      auditRef: "AUD-2611-02",
      shiftDate: today,
      category: "Folio Integrity",
      severity: "Medium",
      targetRef: "FCHG-2611-01",
      department: "Bar",
      title: "Pending Room Charge Awaiting Front Desk Receipt",
      notes: "Sky Lounge room charge for Room 103 remains in Front Desk receipt queue. Verify signed guest bill before night audit closeout.",
      status: "Open",
      auditorStaffId: "stf_aud1",
      auditorName: "Chukwudi Nnamdi",
      resolvedByName: null,
      createdAt: `${today}T10:15:00+01:00`,
      resolvedAt: null
    },
    {
      id: "aud_3",
      auditRef: "AUD-2611-03",
      shiftDate: today,
      category: "Revenue & Discount",
      severity: "Medium",
      targetRef: "APR-2611-01",
      department: "Front Desk",
      title: "15% Diplomatic Stay Discount Threshold Review",
      notes: "Pending \u20A6279,000 diplomatic discount on Penthouse GLM-2611-0105 queued for Administrator approval. Confirm diplomatic ID documentation on file.",
      status: "Open",
      auditorStaffId: "stf_aud1",
      auditorName: "Chukwudi Nnamdi",
      resolvedByName: null,
      createdAt: `${today}T09:30:00+01:00`,
      resolvedAt: null
    }
  ];
  const posTerminals = [
    {
      id: "term_1",
      terminalId: "TID-20410901",
      label: "Front Desk Terminal #01",
      provider: "Zenith NIBSS",
      salesPoint: "Front Desk",
      status: "Online",
      settledCountToday: 1,
      settledVolumeTodayNgn: 23e4,
      lastBatchAt: `${today}T08:30:00+01:00`
    },
    {
      id: "term_2",
      terminalId: "TID-20410922",
      label: "Main Restaurant Paystack #01",
      provider: "Paystack Terminal",
      salesPoint: "Main Restaurant",
      status: "Online",
      settledCountToday: 1,
      settledVolumeTodayNgn: 37e3,
      lastBatchAt: `${today}T09:10:00+01:00`
    },
    {
      id: "term_3",
      terminalId: "TID-20410945",
      label: "Sky Lounge Moniepoint #01",
      provider: "Moniepoint POS",
      salesPoint: "Sky Lounge Bar",
      status: "Online",
      settledCountToday: 0,
      settledVolumeTodayNgn: 0,
      lastBatchAt: `${yesterday}T23:55:00+01:00`
    },
    {
      id: "term_4",
      terminalId: "TID-20410968",
      label: "Pool Bar Opay Handheld #01",
      provider: "Opay Business",
      salesPoint: "Pool Bar",
      status: "Online",
      settledCountToday: 0,
      settledVolumeTodayNgn: 0,
      lastBatchAt: `${yesterday}T19:00:00+01:00`
    },
    {
      id: "term_5",
      terminalId: "TID-20410984",
      label: "Laundry Desk GTBank #01",
      provider: "GTBank Terminal",
      salesPoint: "Laundry Desk",
      status: "Online",
      settledCountToday: 0,
      settledVolumeTodayNgn: 0,
      lastBatchAt: `${yesterday}T18:10:00+01:00`
    }
  ];
  const posCatalogLogs = [
    {
      id: "clog_1",
      logRef: "CAT-2611-01",
      action: "Added",
      salesPoint: "Main Restaurant",
      department: "Restaurant",
      itemId: "mnu_4",
      itemName: "Suya-Spiced Lamb Chops",
      category: "Mains",
      priceNgn: 31e3,
      reason: "Added signature grilled suya-spiced lamb chops to Main Restaurant dinner menu",
      actorStaffId: "stf_gm",
      actorName: "Adaobi Okafor",
      actorRole: "Super Administrator",
      createdAt: `${yesterday}T10:00:00+01:00`
    },
    {
      id: "clog_2",
      logRef: "CAT-2611-02",
      action: "Removed",
      salesPoint: "Sky Lounge Bar",
      department: "Bar",
      itemId: "mnu_legacy_1",
      itemName: "Seasonal Craft Hibiscus Spritz",
      category: "Cocktails",
      priceNgn: 13500,
      reason: "Discontinued seasonal hibiscus batch pending fresh botanical restock",
      actorStaffId: "stf_fin1",
      actorName: "Folake Balogun",
      actorRole: "Administrator",
      createdAt: `${yesterday}T14:25:00+01:00`
    }
  ];
  const voidRequests = [
    {
      id: "vrd_1",
      voidRef: "VOID-2611-01",
      sourceType: "POS",
      sourceId: "ord_4",
      sourceRef: "ORD-1004",
      department: "Bar",
      salesPoint: "Pool Bar",
      amountNgn: 24e3,
      paymentMethod: "Cash",
      flagReason: "Guest changed order from 2x Chapman Pitcher to bottle service before kitchen pour.",
      flaggedByStaffId: "stf_pos1",
      flaggedByName: "Toluwanimi Adeyemi",
      flaggedByRole: "Waiter",
      status: "Pending Void",
      adminNote: "",
      reviewedByStaffId: null,
      reviewedByName: null,
      reviewedByRole: null,
      createdAt: `${today}T11:25:00+01:00`,
      resolvedAt: null
    }
  ];
  const recipeCostings = [
    {
      id: "cst_1",
      costRef: "CST-2611-01",
      menuItemId: "mnu_1",
      menuItemName: "Chargrilled Atlantic Prawns & Jollof Risotto",
      department: "Restaurant",
      salesPoint: "Main Restaurant",
      category: "Mains",
      portionSizeLabel: "1 Plated Portion (320g Prawns + 180g Risotto)",
      yieldPortions: 1,
      ingredients: [
        {
          id: "ing_1",
          inventoryItemId: "inv_1",
          ingredientName: "Fresh Atlantic King Prawns (Portion)",
          measurementQty: 1,
          measurementUnit: "portions",
          unitCostNgn: 9500,
          lineCostNgn: 9500
        },
        {
          id: "ing_2",
          inventoryItemId: null,
          ingredientName: "Arborio & Basmati Jollof Base",
          measurementQty: 180,
          measurementUnit: "g",
          unitCostNgn: 8.5,
          lineCostNgn: 1530
        },
        {
          id: "ing_3",
          inventoryItemId: null,
          ingredientName: "Herb Garlic Compound Butter & Olive Oil",
          measurementQty: 45,
          measurementUnit: "g",
          unitCostNgn: 16,
          lineCostNgn: 720
        }
      ],
      totalIngredientCostNgn: 11750,
      overheadAndPrepNgn: 1250,
      totalCostPerPortionNgn: 13e3,
      currentSellingPriceNgn: 28e3,
      proposedSellingPriceNgn: 28e3,
      foodCostPct: 46.4,
      grossMarginNgn: 15e3,
      notes: "Standardized plating weight: 4 jumbo king prawns per portion over smoked tomato risotto.",
      approvals: {
        auditor: {
          approved: true,
          actorStaffId: "stf_aud1",
          actorName: "Chukwudi Nnamdi",
          approvedAt: `${yesterday}T11:10:00+01:00`,
          note: "Cost verified against Central Store GRN invoice."
        },
        administrator: {
          approved: true,
          actorStaffId: "stf_fin1",
          actorName: "Folake Balogun",
          approvedAt: `${yesterday}T12:05:00+01:00`,
          note: "Selling margin approved for Main Restaurant."
        },
        posSupervisor: {
          approved: true,
          actorStaffId: "stf_pos_sup",
          actorName: "Tunde Ogunleye",
          approvedAt: `${yesterday}T12:40:00+01:00`,
          note: "Portion yield confirmed with Executive Chef."
        }
      },
      status: "Approved & Active",
      rejectionReason: "",
      createdByStaffId: "stf_cc1",
      createdByName: "Kikelomo Adesina",
      updatedAt: `${yesterday}T12:40:00+01:00`,
      activatedAt: `${yesterday}T12:40:00+01:00`
    },
    {
      id: "cst_2",
      costRef: "CST-2611-02",
      menuItemId: "mnu_4",
      menuItemName: "Suya-Spiced Lamb Chops",
      department: "Restaurant",
      salesPoint: "Main Restaurant",
      category: "Mains",
      portionSizeLabel: "4 French-Trimmed Chops (340g) + Yaji Jus",
      yieldPortions: 1,
      ingredients: [
        {
          id: "ing_4",
          inventoryItemId: null,
          ingredientName: "French-Trimmed Lamb Rack Cut",
          measurementQty: 340,
          measurementUnit: "g",
          unitCostNgn: 29,
          lineCostNgn: 9860
        },
        {
          id: "ing_5",
          inventoryItemId: null,
          ingredientName: "House Roasted Yaji & Groundnut Spice",
          measurementQty: 35,
          measurementUnit: "g",
          unitCostNgn: 22,
          lineCostNgn: 770
        },
        {
          id: "ing_6",
          inventoryItemId: null,
          ingredientName: "Charred Sweet Plantain & Mint Reduction",
          measurementQty: 140,
          measurementUnit: "g",
          unitCostNgn: 7.5,
          lineCostNgn: 1050
        }
      ],
      totalIngredientCostNgn: 11680,
      overheadAndPrepNgn: 1420,
      totalCostPerPortionNgn: 13100,
      currentSellingPriceNgn: 31e3,
      proposedSellingPriceNgn: 34500,
      foodCostPct: 38,
      grossMarginNgn: 21400,
      notes: "Proposed price adjustment to reflect imported lamb rack restock cost (38.0% food cost target).",
      approvals: {
        auditor: {
          approved: true,
          actorStaffId: "stf_aud1",
          actorName: "Chukwudi Nnamdi",
          approvedAt: `${today}T09:15:00+01:00`,
          note: "Vendor weight & yield reconciliation verified."
        },
        administrator: {
          approved: false,
          actorStaffId: null,
          actorName: null,
          approvedAt: null,
          note: ""
        },
        posSupervisor: {
          approved: true,
          actorStaffId: "stf_pos_sup",
          actorName: "Tunde Ogunleye",
          approvedAt: `${today}T09:40:00+01:00`,
          note: "4-chop portioning verified at pass."
        }
      },
      status: "Pending Approvals",
      rejectionReason: "",
      createdByStaffId: "stf_cc1",
      createdByName: "Kikelomo Adesina",
      updatedAt: `${today}T09:40:00+01:00`,
      activatedAt: null
    },
    {
      id: "cst_3",
      costRef: "CST-2611-03",
      menuItemId: "mnu_6",
      menuItemName: "Glenfiddich 18YO (Glass)",
      department: "Bar",
      salesPoint: "Sky Lounge Bar",
      category: "Spirits",
      portionSizeLabel: "50ml Standard Jigger Pour + Artisanal Ice Sphere",
      yieldPortions: 1,
      ingredients: [
        {
          id: "ing_7",
          inventoryItemId: "inv_3",
          ingredientName: "Glenfiddich 18YO Single Malt (50ml Pour)",
          measurementQty: 50,
          measurementUnit: "ml",
          unitCostNgn: 220,
          lineCostNgn: 11e3
        },
        {
          id: "ing_8",
          inventoryItemId: null,
          ingredientName: "Crystal Block Ice Sphere & Dehydrated Citrus",
          measurementQty: 1,
          measurementUnit: "pcs",
          unitCostNgn: 450,
          lineCostNgn: 450
        }
      ],
      totalIngredientCostNgn: 11450,
      overheadAndPrepNgn: 550,
      totalCostPerPortionNgn: 12e3,
      currentSellingPriceNgn: 32e3,
      proposedSellingPriceNgn: 35e3,
      foodCostPct: 34.3,
      grossMarginNgn: 23e3,
      notes: "Standardized 50ml calibrated pour across Sky Lounge Bar (14 pours per 700ml bottle).",
      approvals: {
        auditor: {
          approved: false,
          actorStaffId: null,
          actorName: null,
          approvedAt: null,
          note: ""
        },
        administrator: {
          approved: false,
          actorStaffId: null,
          actorName: null,
          approvedAt: null,
          note: ""
        },
        posSupervisor: {
          approved: false,
          actorStaffId: null,
          actorName: null,
          approvedAt: null,
          note: ""
        }
      },
      status: "Pending Approvals",
      rejectionReason: "",
      createdByStaffId: "stf_cc1",
      createdByName: "Kikelomo Adesina",
      updatedAt: `${today}T10:15:00+01:00`,
      activatedAt: null
    }
  ];
  const ext = createExtendedSeedData();
  for (const s of staff) {
    s.branchId = s.branchId || "br_vi";
    s.mfaEnabled = isPrivilegedRole(s.role);
    if (s.mfaEnabled && !s.mfaSecretEncrypted) {
      s.mfaSecretEncrypted = encryptSensitive(generateMfaSecretHex());
    }
  }
  for (const r of rooms) r.branchId = r.branchId || "br_vi";
  for (const res of reservations) {
    res.branchId = res.branchId || "br_vi";
    res.scheduledCheckOutAt = res.scheduledCheckOutAt || buildScheduledCheckOutIso(res.checkOutDate);
    if (res.idNumber && !res.idNumberEncrypted) {
      res.idNumberEncrypted = encryptSensitive(res.idNumber);
      res.idNumber = maskSensitive(res.idNumber);
    }
  }
  for (const f of folios) f.branchId = f.branchId || "br_vi";
  for (const fe of folioEntries) fe.branchId = fe.branchId || "br_vi";
  for (const pc of pendingFolioCharges) pc.branchId = pc.branchId || "br_vi";
  for (const po of posOrders) po.branchId = po.branchId || "br_vi";
  for (const lo of laundryOrders) {
    lo.branchId = lo.branchId || "br_vi";
    lo.customerType = lo.roomNumber ? "In-House Guest" : "Outside Customer";
  }
  for (const iv of inventoryItems) iv.branchId = iv.branchId || "br_vi";
  for (const rq of stockRequisitions) rq.branchId = rq.branchId || "br_vi";
  for (const po of purchaseCommitments) po.branchId = po.branchId || "br_vi";
  for (const mv of inventoryMovements) mv.branchId = mv.branchId || "br_vi";
  for (const tx of ledgerTransactions) tx.branchId = tx.branchId || "br_vi";
  for (const ex of expenses) ex.branchId = ex.branchId || "br_vi";
  for (const ap of approvals) ap.branchId = ap.branchId || "br_vi";
  for (const sh of shiftReports) {
    sh.branchId = sh.branchId || "br_vi";
    sh.shiftType = sh.shiftType || "24h Shift";
  }
  for (const sl of shiftLogs) sl.branchId = sl.branchId || "br_vi";
  for (const hv of shiftHandovers) hv.branchId = hv.branchId || "br_vi";
  for (const af of auditFindings) af.branchId = af.branchId || "br_vi";
  for (const pt of posTerminals) pt.branchId = pt.branchId || "br_vi";
  for (const vr of voidRequests) vr.branchId = vr.branchId || "br_vi";
  for (const rc of rfidCards) {
    rc.branchId = rc.branchId || "br_vi";
    if (rc.status === "Active" && rc.reservationId && !rc.expiresAt) {
      const linked = reservations.find((r) => r.id === rc.reservationId);
      if (linked) rc.expiresAt = buildScheduledCheckOutIso(linked.checkOutDate);
    }
  }
  for (const rl of rfidAccessLogs) rl.branchId = rl.branchId || "br_vi";
  for (const al of activityLogs) al.branchId = al.branchId || "br_vi";
  return {
    branches: ext.branches,
    branchTransfers: ext.branchTransfers,
    executiveReviews: ext.executiveReviews,
    staff: [...staff, ...ext.extraStaff],
    sessions: ext.sessions,
    loginAttempts: ext.loginAttempts,
    securityAuditTrails: ext.securityAuditTrails,
    backups: ext.backups,
    securityPolicy: ext.securityPolicy,
    categories,
    rooms: [...rooms, ...ext.extraRooms],
    reservations: [...reservations, ...ext.extraReservations],
    roomChanges: [],
    folios: [...folios, ...ext.extraFolios],
    folioEntries: [...folioEntries, ...ext.extraFolioEntries],
    pendingFolioCharges,
    corporateAccounts: ext.corporateAccounts,
    corporatePayments: ext.corporatePayments,
    halls: ext.halls,
    eventBookings: ext.eventBookings,
    menuItems,
    posOrders: [...posOrders, ...ext.extraPosOrders],
    laundryServices,
    laundryOrders,
    inventoryItems: [...inventoryItems, ...ext.extraInventoryItems],
    stockRequisitions,
    damagedStockReports: ext.damagedStockReports,
    marketLists: ext.marketLists,
    purchaseCommitments,
    purchaseRequests: ext.purchaseRequests,
    goodsReceivedNotes: [],
    inventoryMovements,
    utilityLogs: ext.utilityLogs,
    ...createSeedModulesData(today, yesterday),
    maintenanceRepairs: ext.maintenanceRepairs,
    maintenancePurchaseRequests: ext.maintenancePurchaseRequests,
    ledgerTransactions: [...ledgerTransactions, ...ext.extraLedgerTransactions],
    expenses,
    approvals,
    shiftReports: [...shiftReports, ...ext.extraShiftReports],
    shiftLogs,
    shiftHandovers,
    auditFindings,
    posTerminals: [...posTerminals, ...ext.extraPosTerminals],
    posCatalogLogs,
    voidRequests,
    recipeCostings,
    rfidCards: [...rfidCards, ...ext.extraRfidCards],
    rfidAccessLogs,
    activityLogs,
    notifications: ext.notifications,
    counters: {
      booking: 106,
      roomChange: 1,
      folio: 104,
      folioCharge: 2,
      tx: 1016,
      order: 1006,
      laundry: 403,
      req: 3,
      grn: 4,
      po: 3,
      purchaseReq: 4,
      expense: 3,
      approval: 3,
      shift: 9,
      shiftLog: 6,
      handover: 5,
      audit: 4,
      catalogLog: 3,
      voidReq: 2,
      costing: 4,
      damaged: 3,
      corporate: 1002,
      corpPay: 1002,
      event: 2,
      transfer: 2,
      execReview: 2,
      secAudit: 3,
      backup: 1,
      marketList: 2,
      notification: 7,
      utilityLog: 6,
      repair: 4,
      maintenancePr: 4,
      generator: 3,
      fuelEntry: 4,
      maintStoreMove: 2,
      hkWriteOff: 2
    }
  };
}

// server/dataProtection.ts
import crypto4 from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// server/supabaseClient.ts
import crypto3 from "node:crypto";
import { createClient } from "@supabase/supabase-js";

// server/runtimeConfig.ts
import crypto2 from "node:crypto";

// server/systemSettings.ts
import dns from "node:dns/promises";
import net2 from "node:net";
var ALLOWED_EXTERNAL_SITE_CATEGORIES = [
  "OTA / Booking Channel",
  "Corporate Portal",
  "Webhook Endpoint",
  "CRM & Analytics",
  "Custom Integration"
];
var DEFAULT_WEBHOOK_EVENTS = [
  "reservation.created",
  "guest.checked_in",
  "guest.checked_out",
  "payment.received",
  "void.approved"
];
var ALLOWED_STORAGE_MIMES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "text/plain",
  "text/csv",
  "text/markdown",
  "application/json"
];
var ALLOWED_CUSTOM_SECTIONS = [
  "general",
  "external",
  "storage",
  "email",
  "payments",
  "security",
  "custom"
];
var ALLOWED_CUSTOM_VALUE_TYPES = [
  "text",
  "number",
  "boolean",
  "url",
  "json"
];
var ALLOWED_ENV_CATEGORIES = [
  "Supabase Storage",
  "Email & Notifications",
  "AI Services",
  "Payments",
  "Core & Security",
  "Custom Integration"
];
function normalizeWebhookEventName(raw) {
  const cleaned = String(raw || "").trim().toLowerCase().replace(/[^a-z0-9_.-]/g, "").slice(0, 48);
  if (cleaned.length < 2) return null;
  return cleaned;
}
function validateEnvVarName(raw) {
  const cleaned = String(raw || "").trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(cleaned)) {
    throw new Error(
      "Environment variable name must start with a letter and use only uppercase letters, digits, and underscores (e.g. STRIPE_SECRET_KEY)."
    );
  }
  return cleaned;
}
function validateCustomSettingKey(raw) {
  const cleaned = String(raw || "").trim();
  if (!/^[a-zA-Z][a-zA-Z0-9_.-]{1,63}$/.test(cleaned)) {
    throw new Error(
      "Setting key must start with a letter and use only letters, digits, dots, underscores, or hyphens."
    );
  }
  return cleaned;
}
function coerceCustomSettingValue(valueType, raw) {
  if (valueType === "boolean") {
    if (typeof raw === "boolean") return raw;
    const str = String(raw ?? "").trim().toLowerCase();
    return str === "true" || str === "1" || str === "yes";
  }
  if (valueType === "number") {
    const n = Number(raw);
    if (!Number.isFinite(n)) {
      throw new Error("Provide a valid numeric value.");
    }
    return n;
  }
  if (valueType === "url") {
    const str = String(raw ?? "").trim();
    if (!str) return "";
    return validateSafeExternalUrl(str, false);
  }
  if (valueType === "json") {
    const str = typeof raw === "string" ? raw.trim() : JSON.stringify(raw ?? {});
    if (!str) return "{}";
    try {
      const parsed = JSON.parse(str);
      return JSON.stringify(parsed);
    } catch {
      throw new Error("Value must be valid JSON.");
    }
  }
  return String(raw ?? "").trim().slice(0, 1e3);
}
function createDefaultPaymentGateways() {
  return [
    {
      id: "pg_paystack",
      provider: "Paystack",
      enabled: true,
      mode: "Test",
      settlementCurrency: "NGN",
      envSecretName: "PAYSTACK_SECRET_KEY",
      notes: "Primary online card & transfer gateway."
    },
    {
      id: "pg_flutterwave",
      provider: "Flutterwave",
      enabled: false,
      mode: "Test",
      settlementCurrency: "NGN",
      envSecretName: "FLUTTERWAVE_SECRET_KEY",
      notes: "Secondary online checkout provider."
    },
    {
      id: "pg_moniepoint",
      provider: "Moniepoint POS",
      enabled: true,
      mode: "Live",
      settlementCurrency: "NGN"
    },
    {
      id: "pg_opay",
      provider: "Opay Business",
      enabled: true,
      mode: "Live",
      settlementCurrency: "NGN"
    },
    {
      id: "pg_zenith",
      provider: "Zenith NIBSS",
      enabled: true,
      mode: "Live",
      settlementCurrency: "NGN"
    },
    {
      id: "pg_gtb",
      provider: "GTBank Terminal",
      enabled: true,
      mode: "Live",
      settlementCurrency: "NGN"
    }
  ];
}
function createDefaultSystemSettings() {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  return {
    general: {
      appName: "Gladmann Hotel Management System",
      primaryDomain: process.env.APP_URL && process.env.APP_URL !== "MY_APP_URL" ? process.env.APP_URL.trim() : "https://gladmannhotel.ng",
      supportEmail: "it-support@gladmannhotel.ng",
      supportPhone: "+234 800 GLADMANN",
      timezone: "Africa/Lagos",
      currency: "NGN",
      standardCheckOutTimeWat: "14:00",
      publicBookingEnabled: true,
      maintenanceMode: false,
      maintenanceMessage: ""
    },
    storage: {
      provider: getRuntimeEnvInfo("SUPABASE_URL", "VITE_SUPABASE_URL").status === "configured" && getRuntimeEnvInfo("SUPABASE_ANON_KEY", "VITE_SUPABASE_ANON_KEY").status === "configured" ? "Hybrid" : "Local Encrypted Store",
      maxUploadSizeMb: 5,
      maxImageDimensionPx: 1280,
      allowedMimeTypes: [...ALLOWED_STORAGE_MIMES],
      useSignedUrls: false,
      signedUrlExpirySeconds: 3600
    },
    email: {
      senderName: "Gladmann Hotel HMS",
      fromAddress: "noreply@gladmannhotel.ng",
      replyToAddress: "it-support@gladmannhotel.ng",
      welcomeEmailEnabled: true,
      deliveryMode: getRuntimeEnvInfo("RESEND_API_KEY").status === "configured" ? "Live Send" : "Queue Only"
    },
    paymentGateways: createDefaultPaymentGateways(),
    externalSites: [],
    customWebhookEvents: [],
    storageProfiles: [],
    emailProfiles: [],
    customEnvVars: [],
    customSettings: [],
    security: {
      mfaRequiredForPrivileged: true,
      sessionIdleTimeoutMinutes: 30,
      maxFailedLoginAttempts: 5,
      allowedCorsOrigins: []
    },
    updatedAt: nowIso,
    updatedByName: "System Default"
  };
}
function ensureSystemSettings(raw) {
  const defaults = createDefaultSystemSettings();
  if (!raw) return defaults;
  return {
    general: {
      ...defaults.general,
      ...raw.general || {}
    },
    storage: {
      ...defaults.storage,
      ...raw.storage || {},
      allowedMimeTypes: Array.isArray(raw.storage?.allowedMimeTypes) && raw.storage.allowedMimeTypes.length > 0 ? raw.storage.allowedMimeTypes.filter((m) => ALLOWED_STORAGE_MIMES.includes(m)) : defaults.storage.allowedMimeTypes
    },
    email: {
      ...defaults.email,
      ...raw.email || {}
    },
    paymentGateways: Array.isArray(raw.paymentGateways) ? raw.paymentGateways : defaults.paymentGateways,
    externalSites: Array.isArray(raw.externalSites) ? raw.externalSites : [],
    customWebhookEvents: Array.isArray(raw.customWebhookEvents) ? raw.customWebhookEvents : [],
    storageProfiles: Array.isArray(raw.storageProfiles) ? raw.storageProfiles : [],
    emailProfiles: Array.isArray(raw.emailProfiles) ? raw.emailProfiles : [],
    customEnvVars: Array.isArray(raw.customEnvVars) ? raw.customEnvVars : [],
    customSettings: Array.isArray(raw.customSettings) ? raw.customSettings : [],
    security: {
      ...defaults.security,
      ...raw.security || {},
      allowedCorsOrigins: Array.isArray(raw.security?.allowedCorsOrigins) ? raw.security.allowedCorsOrigins : []
    },
    updatedAt: raw.updatedAt || defaults.updatedAt,
    updatedByName: raw.updatedByName || defaults.updatedByName
  };
}
function checkEnvItem(name, category, description, required, fallbackName, meta) {
  const info = getRuntimeEnvInfo(name, fallbackName);
  return {
    id: meta?.id,
    name,
    category,
    description,
    required,
    status: info.status,
    source: info.source,
    hasDbOverride: info.hasDbOverride,
    keyFingerprint: info.keyFingerprint,
    fallbackUsed: info.fallbackKeyUsed,
    isCustom: meta?.isCustom
  };
}
function getEnvironmentIntegrationChecklist(customEnvVars = []) {
  const builtIns = [
    checkEnvItem(
      "SUPABASE_URL",
      "Supabase Storage",
      "Supabase project HTTPS endpoint for storage and metadata inserts.",
      true,
      "VITE_SUPABASE_URL"
    ),
    checkEnvItem(
      "SUPABASE_ANON_KEY",
      "Supabase Storage",
      "Supabase anon key used by the initialized server client.",
      true,
      "VITE_SUPABASE_ANON_KEY"
    ),
    checkEnvItem(
      "SUPABASE_STORAGE_BUCKET",
      "Supabase Storage",
      "Target bucket name for uploaded department photos and files.",
      false,
      "VITE_SUPABASE_STORAGE_BUCKET"
    ),
    checkEnvItem(
      "SUPABASE_PHOTOS_TABLE",
      "Supabase Storage",
      "Database table recording uploaded file URLs, branch IDs, and captions.",
      false,
      "VITE_SUPABASE_PHOTOS_TABLE"
    ),
    checkEnvItem(
      "SUPABASE_PROJECT_REF",
      "Supabase Storage",
      "Optional Supabase project ref (auto-detected from SUPABASE_URL).",
      false
    ),
    checkEnvItem(
      "SUPABASE_ACCESS_TOKEN",
      "Supabase Storage",
      "Optional Personal Access Token for automatic Management API storage setup.",
      false
    ),
    checkEnvItem(
      "SUPABASE_DATABASE_URL",
      "Supabase Storage",
      "Optional Postgres connection string for automatic direct SQL storage setup.",
      false
    ),
    checkEnvItem(
      "RESEND_API_KEY",
      "Email & Notifications",
      "Server-side Resend API key for automated onboarding and password reset emails.",
      false
    ),
    checkEnvItem(
      "EMAIL_FROM",
      "Email & Notifications",
      "Verified sender address used on outbound HMS emails.",
      false
    ),
    checkEnvItem(
      "EMAIL_REPLY_TO",
      "Email & Notifications",
      "Reply-To address for staff and guest email replies.",
      false
    ),
    checkEnvItem(
      "GEMINI_API_KEY",
      "AI Services",
      "Optional server-side API key if AI-powered features are enabled.",
      false
    ),
    checkEnvItem(
      "PAYSTACK_SECRET_KEY",
      "Payments",
      "Server-side Paystack secret key for online payment verification and webhooks.",
      false
    ),
    checkEnvItem(
      "FLUTTERWAVE_SECRET_KEY",
      "Payments",
      "Server-side Flutterwave secret key for online settlement verification.",
      false
    ),
    checkEnvItem(
      "SESSION_SECRET",
      "Core & Security",
      "HMAC-SHA256 secret signing staff session tokens across restarts.",
      true
    ),
    checkEnvItem(
      "APP_URL",
      "Core & Security",
      "Canonical public origin URL used in welcome emails and webhook references.",
      false
    ),
    checkEnvItem(
      "PORT",
      "Core & Security",
      "HTTP listening port (managed automatically by Render / hosting runtime).",
      false
    )
  ];
  const builtInNames = new Set(builtIns.map((b) => b.name));
  const extras = [];
  for (const def of customEnvVars) {
    if (builtInNames.has(def.name)) continue;
    extras.push(
      checkEnvItem(def.name, def.category, def.description, def.required, void 0, {
        id: def.id,
        isCustom: true
      })
    );
  }
  return [...builtIns, ...extras];
}
function isBlockedIpAddress(ip) {
  const normalized = ip.toLowerCase();
  if (normalized === "::1" || normalized === "::" || normalized.startsWith("fe80:") || normalized.startsWith("fc") || normalized.startsWith("fd")) {
    return true;
  }
  const v4Match = normalized.startsWith("::ffff:") ? normalized.slice(7) : normalized;
  if (net2.isIPv4(v4Match)) {
    const parts = v4Match.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
  }
  return false;
}
function validateSafeExternalUrl(rawUrl, requireHttps = true) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return "";
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Enter a valid URL starting with https://.");
  }
  if (requireHttps && parsed.protocol !== "https:") {
    throw new Error("Webhook and external integration URLs must use https://.");
  }
  if (!requireHttps && parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("URL must use https:// or http://.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Embedded credentials in URLs are not permitted.");
  }
  const hostname = parsed.hostname.toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local") || hostname.endsWith(".internal") || hostname === "metadata.google.internal") {
    throw new Error("Local, private, and internal hostnames are not permitted.");
  }
  if (net2.isIP(hostname) && isBlockedIpAddress(hostname)) {
    throw new Error("Private, loopback, and link-local IP addresses are not permitted.");
  }
  return parsed.toString();
}
async function assertSafePublicWebhookTarget(rawUrl) {
  const validated = validateSafeExternalUrl(rawUrl, true);
  const parsed = new URL(validated);
  const hostname = parsed.hostname;
  if (net2.isIP(hostname)) {
    if (isBlockedIpAddress(hostname)) {
      throw new Error("Webhook destination resolves to a blocked internal IP address.");
    }
    return parsed;
  }
  let addresses;
  try {
    addresses = await dns.lookup(hostname, { all: true });
  } catch {
    throw new Error(`Could not resolve webhook hostname "${hostname}".`);
  }
  if (!addresses.length) {
    throw new Error(`Webhook hostname "${hostname}" did not resolve to a public IP.`);
  }
  for (const entry of addresses) {
    if (isBlockedIpAddress(entry.address)) {
      throw new Error("Webhook destination resolves to a blocked private or loopback address.");
    }
  }
  return parsed;
}

// server/runtimeConfig.ts
var PROTECTED_BOOTSTRAP_KEYS = /* @__PURE__ */ new Set([
  "ENCRYPTION_KEY",
  "SESSION_SECRET",
  "GLADMANN_DATA_DIR",
  "PORT",
  "HOST",
  "NODE_ENV"
]);
var MANAGED_CREDENTIAL_CATALOG = [
  {
    key: "SUPABASE_URL",
    category: "Supabase Storage",
    label: "Supabase Project URL",
    description: "HTTPS endpoint for Supabase Storage buckets and metadata inserts.",
    isSecret: false,
    required: true,
    fallbackKey: "VITE_SUPABASE_URL"
  },
  {
    key: "SUPABASE_ANON_KEY",
    category: "Supabase Storage",
    label: "Supabase Anon / Publishable Key",
    description: "API key used by the dynamically initialized server Supabase client.",
    isSecret: true,
    required: true,
    fallbackKey: "VITE_SUPABASE_ANON_KEY"
  },
  {
    key: "SUPABASE_STORAGE_BUCKET",
    category: "Supabase Storage",
    label: "Supabase Storage Bucket",
    description: "Target storage bucket for department photos and repair attachments.",
    isSecret: false,
    required: false,
    fallbackKey: "VITE_SUPABASE_STORAGE_BUCKET"
  },
  {
    key: "SUPABASE_PHOTOS_TABLE",
    category: "Supabase Storage",
    label: "Supabase Photos Table",
    description: "Database table storing uploaded photo URLs, branch IDs, and captions.",
    isSecret: false,
    required: false,
    fallbackKey: "VITE_SUPABASE_PHOTOS_TABLE"
  },
  {
    key: "SUPABASE_PROJECT_REF",
    category: "Supabase Storage",
    label: "Supabase Project Ref (Optional)",
    description: "Short Supabase project ID; auto-detected from SUPABASE_URL if left empty.",
    isSecret: false,
    required: false
  },
  {
    key: "SUPABASE_ACCESS_TOKEN",
    category: "Supabase Storage",
    label: "Supabase Personal Access Token (Auto-Setup)",
    description: "Optional admin token for the Management API to auto-create buckets, tables, and RLS policies. May be revoked after setup.",
    isSecret: true,
    required: false
  },
  {
    key: "SUPABASE_DATABASE_URL",
    category: "Supabase Storage",
    label: "Supabase Postgres Database URL (Auto-Setup)",
    description: "Optional Postgres connection string used as an alternative or fallback to run automatic storage schema setup.",
    isSecret: true,
    required: false
  },
  {
    key: "SUPABASE_SERVICE_ROLE_KEY",
    category: "Supabase Storage",
    label: "Supabase Service Role Key (Server Backups & Sync)",
    description: "Server-only privileged key used for encrypted off-site backups, immutable audit log replication, and sync writes. Never exposed to browser code.",
    isSecret: true,
    required: false
  },
  {
    key: "RESEND_API_KEY",
    category: "Email & Notifications",
    label: "Resend API Key",
    description: "API key for automated staff onboarding and password reset emails.",
    isSecret: true,
    required: false
  },
  {
    key: "EMAIL_FROM",
    category: "Email & Notifications",
    label: "Outbound From Address",
    description: "Verified sender header used on transactional HMS emails.",
    isSecret: false,
    required: false
  },
  {
    key: "EMAIL_REPLY_TO",
    category: "Email & Notifications",
    label: "Outbound Reply-To Address",
    description: "Address where staff and guest replies are routed.",
    isSecret: false,
    required: false
  },
  {
    key: "PAYSTACK_SECRET_KEY",
    category: "Payments",
    label: "Paystack Secret Key",
    description: "Server-side secret for Paystack payment verification and webhooks.",
    isSecret: true,
    required: false
  },
  {
    key: "FLUTTERWAVE_SECRET_KEY",
    category: "Payments",
    label: "Flutterwave Secret Key",
    description: "Server-side secret for Flutterwave settlement verification.",
    isSecret: true,
    required: false
  },
  {
    key: "GEMINI_API_KEY",
    category: "AI Services",
    label: "Gemini API Key",
    description: "Optional server-side API key if AI features are enabled.",
    isSecret: true,
    required: false
  },
  {
    key: "APP_URL",
    category: "Core & Security",
    label: "Canonical Public App URL",
    description: "Public origin URL embedded in onboarding emails and webhook metadata.",
    isSecret: false,
    required: false
  }
];
var MANAGED_CATALOG_MAP = new Map(MANAGED_CREDENTIAL_CATALOG.map((d) => [d.key, d]));
var runtimeVault = /* @__PURE__ */ new Map();
var reloadListeners = /* @__PURE__ */ new Set();
var lastBootstrappedAt = null;
function onRuntimeConfigReload(listener) {
  reloadListeners.add(listener);
  return () => {
    reloadListeners.delete(listener);
  };
}
function notifyReloadListeners() {
  for (const listener of reloadListeners) {
    try {
      listener();
    } catch (err) {
      console.error("Runtime config reload listener failed:", err);
    }
  }
}
function classifyEnvValue(raw) {
  const val = String(raw || "").trim();
  if (!val) return "missing";
  if (val.includes("YOUR_PROJECT_REF") || val.includes("YOUR_SUPABASE_ANON_KEY") || val.includes("REPLACE_WITH_") || val === "MY_GEMINI_API_KEY" || val === "MY_APP_URL") {
    return "placeholder";
  }
  return "configured";
}
function isSecretCredentialKey(key) {
  const catalog = MANAGED_CATALOG_MAP.get(key);
  if (catalog) return catalog.isSecret;
  return /(KEY|SECRET|TOKEN|PASSWORD|PASS|CREDENTIAL|PRIVATE|DSN|APIKEY|SIGNING|AUTH)/i.test(key);
}
function computeCredentialFingerprint(value) {
  const clean = String(value || "").trim();
  if (!clean) return "";
  return crypto2.createHash("sha256").update(clean).digest("hex").slice(0, 12);
}
function maskCredentialPreview(value, isSecret) {
  const clean = String(value || "").trim();
  if (!clean) return "";
  if (!isSecret) {
    return clean.length > 72 ? `${clean.slice(0, 69)}...` : clean;
  }
  if (clean.length <= 4) return "\u2022\u2022\u2022\u2022";
  return `\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022${clean.slice(-4)}`;
}
function getEncryptionKeySource() {
  const enc = String(process.env.ENCRYPTION_KEY || "").trim();
  if (enc && !enc.includes("REPLACE_WITH_")) return "ENCRYPTION_KEY";
  const sess = String(process.env.SESSION_SECRET || "").trim();
  if (sess && !sess.includes("REPLACE_WITH_")) return "SESSION_SECRET";
  return "derived-dev";
}
function syncRuntimeConfigFromDb(db) {
  const secrets = db.systemSecrets || {};
  const nextVault = /* @__PURE__ */ new Map();
  for (const [rawKey, record] of Object.entries(secrets)) {
    if (!record || typeof record !== "object") continue;
    const key = rawKey.trim().toUpperCase();
    if (!key || PROTECTED_BOOTSTRAP_KEYS.has(key)) continue;
    const decrypted = decryptSensitive(record.encryptedValue).trim();
    if (!decrypted) continue;
    const catalog = MANAGED_CATALOG_MAP.get(key);
    nextVault.set(key, {
      key,
      value: decrypted,
      category: record.category || catalog?.category || "Custom Integration",
      label: record.label || catalog?.label || key,
      description: record.description || catalog?.description || "Database-stored runtime override.",
      isSecret: catalog ? catalog.isSecret : Boolean(record.isSecret),
      keyFingerprint: record.keyFingerprint || computeCredentialFingerprint(decrypted),
      updatedAt: record.updatedAt || (/* @__PURE__ */ new Date()).toISOString(),
      updatedByName: record.updatedByName || "Super Administrator"
    });
  }
  runtimeVault.clear();
  for (const [k, v] of nextVault.entries()) {
    runtimeVault.set(k, v);
  }
  lastBootstrappedAt = (/* @__PURE__ */ new Date()).toISOString();
  notifyReloadListeners();
}
function bootstrapRuntimeConfig(loadDb2) {
  const db = loadDb2();
  syncRuntimeConfigFromDb(db);
  return buildRuntimeCredentialsPayload(db);
}
function getRuntimeEnvInfo(key, fallbackKey) {
  const normalized = key.trim().toUpperCase();
  const catalog = MANAGED_CATALOG_MAP.get(normalized);
  const effectiveFallback = fallbackKey || catalog?.fallbackKey;
  const dbEntry = !PROTECTED_BOOTSTRAP_KEYS.has(normalized) ? runtimeVault.get(normalized) : void 0;
  const primaryEnvRaw = String(process.env[normalized] || "").trim();
  const primaryEnvStatus = classifyEnvValue(primaryEnvRaw);
  const fallbackEnvRaw = effectiveFallback ? String(process.env[effectiveFallback] || "").trim() : "";
  const fallbackEnvStatus = effectiveFallback ? classifyEnvValue(fallbackEnvRaw) : "missing";
  const hasEnvFallback = primaryEnvStatus === "configured" || fallbackEnvStatus === "configured";
  if (dbEntry && dbEntry.value) {
    const dbStatus = classifyEnvValue(dbEntry.value);
    return {
      value: dbEntry.value,
      source: "database",
      status: dbStatus,
      hasDbOverride: true,
      hasEnvFallback,
      fallbackKeyUsed: null,
      updatedAt: dbEntry.updatedAt,
      updatedByName: dbEntry.updatedByName,
      keyFingerprint: dbEntry.keyFingerprint
    };
  }
  if (primaryEnvStatus === "configured") {
    return {
      value: primaryEnvRaw,
      source: "env",
      status: "configured",
      hasDbOverride: false,
      hasEnvFallback: true,
      fallbackKeyUsed: null,
      updatedAt: null,
      updatedByName: null,
      keyFingerprint: computeCredentialFingerprint(primaryEnvRaw)
    };
  }
  if (effectiveFallback && fallbackEnvStatus === "configured") {
    return {
      value: fallbackEnvRaw,
      source: "env",
      status: "configured",
      hasDbOverride: false,
      hasEnvFallback: true,
      fallbackKeyUsed: effectiveFallback,
      updatedAt: null,
      updatedByName: null,
      keyFingerprint: computeCredentialFingerprint(fallbackEnvRaw)
    };
  }
  if (primaryEnvStatus === "placeholder" || fallbackEnvStatus === "placeholder") {
    return {
      value: primaryEnvRaw || fallbackEnvRaw,
      source: "placeholder",
      status: "placeholder",
      hasDbOverride: false,
      hasEnvFallback: false,
      fallbackKeyUsed: primaryEnvStatus === "placeholder" ? null : effectiveFallback || null,
      updatedAt: null,
      updatedByName: null,
      keyFingerprint: null
    };
  }
  return {
    value: "",
    source: "missing",
    status: "missing",
    hasDbOverride: false,
    hasEnvFallback: false,
    fallbackKeyUsed: null,
    updatedAt: null,
    updatedByName: null,
    keyFingerprint: null
  };
}
function getRuntimeEnv(key, fallbackKey) {
  const info = getRuntimeEnvInfo(key, fallbackKey);
  if (info.status === "placeholder") return "";
  return info.value;
}
function validateRuntimeCredentialKey(rawKey) {
  const normalized = validateEnvVarName(rawKey);
  if (PROTECTED_BOOTSTRAP_KEYS.has(normalized)) {
    throw new Error(
      `"${normalized}" is a protected server bootstrap key and must be configured in server environment variables, not the database.`
    );
  }
  return normalized;
}
function validateRuntimeCredentialValue(key, rawValue) {
  const value = String(rawValue ?? "").trim();
  if (!value) {
    throw new Error(`Provide a non-empty value for "${key}". To clear an override, use Revert to Env.`);
  }
  if (value.length > 4096) {
    throw new Error(`Value for "${key}" exceeds the maximum length of 4096 characters.`);
  }
  if (/[\r\n\0]/.test(value)) {
    throw new Error(`Value for "${key}" cannot contain newline or null characters.`);
  }
  if (classifyEnvValue(value) === "placeholder") {
    throw new Error(`Replace placeholder text with a real value for "${key}".`);
  }
  if (key === "SUPABASE_PROJECT_REF") {
    if (!/^[a-z0-9]{10,32}$/i.test(value)) {
      throw new Error("SUPABASE_PROJECT_REF must be a 10\u201332 character alphanumeric Supabase project ID.");
    }
    return value.toLowerCase();
  }
  if (key === "SUPABASE_DATABASE_URL") {
    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      throw new Error("SUPABASE_DATABASE_URL must be a valid postgres:// or postgresql:// connection string.");
    }
    if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
      throw new Error("SUPABASE_DATABASE_URL must start with postgres:// or postgresql://.");
    }
    const host = parsed.hostname.toLowerCase();
    if (!host || host === "localhost" || host === "127.0.0.1" || host === "::1" || host.startsWith("10.") || host.startsWith("192.168.") || host.startsWith("169.254.") || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) {
      throw new Error("SUPABASE_DATABASE_URL cannot point to a private or loopback host.");
    }
    if (!host.endsWith(".supabase.co") && !host.endsWith(".supabase.com") && !host.endsWith(".supabase.net")) {
      throw new Error("SUPABASE_DATABASE_URL must point to a Supabase database host (*.supabase.co / *.supabase.com / *.supabase.net).");
    }
    return value;
  }
  if (key.endsWith("_URL")) {
    return validateSafeExternalUrl(value, key === "SUPABASE_URL");
  }
  if (key === "EMAIL_REPLY_TO" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
    throw new Error("EMAIL_REPLY_TO must be a valid email address.");
  }
  if (key === "EMAIL_FROM") {
    const bare = value.match(/<([^>]+)>/)?.[1]?.trim() || value;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(bare)) {
      throw new Error('EMAIL_FROM must be an email address or "Display Name <email@domain.com>".');
    }
  }
  return value;
}
function setEncryptedSecretOnDb(db, params) {
  const key = validateRuntimeCredentialKey(params.key);
  const validatedValue = validateRuntimeCredentialValue(key, params.value);
  const catalog = MANAGED_CATALOG_MAP.get(key);
  const isSecret = catalog !== void 0 ? catalog.isSecret : typeof params.isSecret === "boolean" ? params.isSecret : isSecretCredentialKey(key);
  if (!db.systemSecrets || typeof db.systemSecrets !== "object") {
    db.systemSecrets = {};
  }
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const existing = db.systemSecrets[key];
  const record = {
    key,
    category: params.category || existing?.category || catalog?.category || "Custom Integration",
    label: (params.label || existing?.label || catalog?.label || key).trim().slice(0, 100),
    description: (params.description || existing?.description || catalog?.description || "Database-stored runtime override.").trim().slice(0, 240),
    isSecret,
    encryptedValue: encryptSensitive(validatedValue),
    keyFingerprint: computeCredentialFingerprint(validatedValue),
    updatedAt: nowIso,
    updatedByStaffId: params.actorStaffId,
    updatedByName: params.actorName
  };
  db.systemSecrets[key] = record;
  return record;
}
function buildRuntimeCredentialsPayload(db) {
  const storedSecrets = db.systemSecrets || {};
  const customEnvVars = db.systemSettings?.customEnvVars || [];
  const keyOrder = [];
  const seen = /* @__PURE__ */ new Set();
  const addKey = (k) => {
    const up = k.trim().toUpperCase();
    if (!up || seen.has(up)) return;
    seen.add(up);
    keyOrder.push(up);
  };
  for (const def of MANAGED_CREDENTIAL_CATALOG) addKey(def.key);
  for (const k of Object.keys(storedSecrets)) addKey(k);
  for (const custom of customEnvVars) addKey(custom.name);
  const customDefMap = new Map(customEnvVars.map((c) => [c.name.trim().toUpperCase(), c]));
  const credentials = keyOrder.map((key) => {
    const catalog = MANAGED_CATALOG_MAP.get(key);
    const stored = storedSecrets[key];
    const customDef = customDefMap.get(key);
    const isProtected = PROTECTED_BOOTSTRAP_KEYS.has(key);
    const info = getRuntimeEnvInfo(key, catalog?.fallbackKey);
    const isSecret = catalog ? catalog.isSecret : stored ? Boolean(stored.isSecret) : isSecretCredentialKey(key);
    return {
      key,
      category: catalog?.category || stored?.category || customDef?.category || "Custom Integration",
      label: catalog?.label || stored?.label || key,
      description: catalog?.description || stored?.description || customDef?.description || "Server-side runtime configuration variable.",
      isSecret,
      required: catalog?.required ?? customDef?.required ?? false,
      protected: isProtected,
      status: info.status,
      source: info.source,
      hasDbOverride: info.hasDbOverride,
      hasEnvFallback: info.hasEnvFallback,
      fallbackKeyUsed: info.fallbackKeyUsed,
      maskedPreview: info.status === "configured" ? maskCredentialPreview(info.value, isSecret) : "",
      keyFingerprint: info.keyFingerprint,
      updatedAt: stored?.updatedAt || info.updatedAt,
      updatedByName: stored?.updatedByName || info.updatedByName
    };
  });
  return {
    credentials,
    summary: {
      total: credentials.length,
      dbOverrides: credentials.filter((c) => c.source === "database").length,
      envFallbacks: credentials.filter((c) => c.source === "env").length,
      missing: credentials.filter((c) => c.status !== "configured").length,
      lastBootstrappedAt,
      encryptionKeySource: getEncryptionKeySource()
    },
    protectedKeys: Array.from(PROTECTED_BOOTSTRAP_KEYS)
  };
}

// server/supabaseClient.ts
var DEFAULT_STORAGE_BUCKET = "department-photos";
var DEFAULT_PHOTOS_TABLE = "department_photos";
var cachedClient = null;
var cachedSignature = "";
function isValidHttpUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}
function isPlaceholder(value) {
  return !value || value.includes("YOUR_PROJECT_REF") || value.includes("YOUR_SUPABASE_ANON_KEY") || value.includes("REPLACE_WITH_");
}
function readSupabaseEnv() {
  const urlInfo = getRuntimeEnvInfo("SUPABASE_URL", "VITE_SUPABASE_URL");
  const keyInfo = getRuntimeEnvInfo("SUPABASE_ANON_KEY", "VITE_SUPABASE_ANON_KEY");
  const bucketInfo = getRuntimeEnvInfo("SUPABASE_STORAGE_BUCKET", "VITE_SUPABASE_STORAGE_BUCKET");
  const tableInfo = getRuntimeEnvInfo("SUPABASE_PHOTOS_TABLE", "VITE_SUPABASE_PHOTOS_TABLE");
  return {
    url: urlInfo.value.trim().replace(/\/+$/, ""),
    anonKey: keyInfo.value.trim(),
    bucket: bucketInfo.status !== "placeholder" && bucketInfo.value.trim() ? bucketInfo.value.trim() : DEFAULT_STORAGE_BUCKET,
    tableName: tableInfo.status !== "placeholder" && tableInfo.value.trim() ? tableInfo.value.trim() : DEFAULT_PHOTOS_TABLE,
    urlSource: urlInfo.source,
    keySource: keyInfo.source
  };
}
function extractProjectRefFromUrl(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    const match = /^([a-z0-9]{10,32})\.supabase\.(?:co|in|net)$/i.exec(host);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}
function getSupabaseConfig() {
  const { url, anonKey, bucket, tableName, urlSource, keySource } = readSupabaseEnv();
  const hasUrl = Boolean(url) && !isPlaceholder(url) && isValidHttpUrl(url);
  const hasAnonKey = Boolean(anonKey) && !isPlaceholder(anonKey);
  const projectRefInfo = getRuntimeEnvInfo("SUPABASE_PROJECT_REF");
  const accessTokenInfo = getRuntimeEnvInfo("SUPABASE_ACCESS_TOKEN");
  const databaseUrlInfo = getRuntimeEnvInfo("SUPABASE_DATABASE_URL");
  const explicitRef = projectRefInfo.status === "configured" && /^[a-z0-9]{10,32}$/i.test(projectRefInfo.value.trim()) ? projectRefInfo.value.trim().toLowerCase() : null;
  const projectRef = explicitRef || (hasUrl ? extractProjectRefFromUrl(url) : null);
  return {
    configured: hasUrl && hasAnonKey,
    hasUrl,
    hasAnonKey,
    bucket,
    tableName,
    urlSource,
    keySource,
    projectRef,
    hasAccessToken: accessTokenInfo.status === "configured",
    accessTokenSource: accessTokenInfo.source,
    hasDatabaseUrl: databaseUrlInfo.status === "configured",
    databaseUrlSource: databaseUrlInfo.source
  };
}
function isSupabaseConfigured() {
  return getSupabaseConfig().configured;
}
function getSupabaseClient() {
  const { url, anonKey } = readSupabaseEnv();
  const hasValidUrl = Boolean(url) && !isPlaceholder(url) && isValidHttpUrl(url);
  const hasValidKey = Boolean(anonKey) && !isPlaceholder(anonKey);
  if (!hasValidUrl || !hasValidKey) {
    return null;
  }
  const signature = crypto3.createHash("sha256").update(url).update("\0").update(anonKey).digest("hex");
  if (!cachedClient || cachedSignature !== signature) {
    cachedClient = createClient(url, anonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false
      }
    });
    cachedSignature = signature;
  }
  return cachedClient;
}
function requireSupabaseClient() {
  const client = getSupabaseClient();
  if (!client) {
    throw new SupabaseConfigError(
      "Supabase is not configured. Add SUPABASE_URL and SUPABASE_ANON_KEY in System Settings \u2192 API Keys & Env Vars or set them in your server environment variables."
    );
  }
  return client;
}
var SupabaseConfigError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "SupabaseConfigError";
  }
};
function resetSupabaseClientCache() {
  cachedClient = null;
  cachedSignature = "";
  cachedAdminClient = null;
  cachedAdminSignature = "";
}
var cachedAdminClient = null;
var cachedAdminSignature = "";
function hasSupabaseServiceRoleKey() {
  const info = getRuntimeEnvInfo("SUPABASE_SERVICE_ROLE_KEY");
  return info.status === "configured" && Boolean(info.value.trim()) && !isPlaceholder(info.value.trim());
}
function getSupabaseAdminClient() {
  const { url } = readSupabaseEnv();
  const serviceInfo = getRuntimeEnvInfo("SUPABASE_SERVICE_ROLE_KEY");
  const serviceKey = serviceInfo.status === "configured" ? serviceInfo.value.trim() : "";
  if (url && !isPlaceholder(url) && isValidHttpUrl(url) && serviceKey && !isPlaceholder(serviceKey)) {
    const sig = crypto3.createHash("sha256").update(url).update("\0admin\0").update(serviceKey).digest("hex");
    if (!cachedAdminClient || cachedAdminSignature !== sig) {
      cachedAdminClient = createClient(url, serviceKey, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false
        }
      });
      cachedAdminSignature = sig;
    }
    return cachedAdminClient;
  }
  return getSupabaseClient();
}
function getPublicRealtimeConfig() {
  const { url, anonKey } = readSupabaseEnv();
  const enabled = Boolean(url) && Boolean(anonKey) && !isPlaceholder(url) && !isPlaceholder(anonKey) && isValidHttpUrl(url);
  if (!enabled) {
    return { enabled: false, url: "", anonKey: "", tables: [] };
  }
  return {
    enabled: true,
    url,
    anonKey,
    tables: [
      "hms_sync_records",
      "hms_immutable_audit_log",
      "hms_backup_manifests",
      "hms_system_health_events"
    ]
  };
}
onRuntimeConfigReload(() => {
  resetSupabaseClientCache();
});

// server/dataProtection.ts
var SCHEMA_VERSION = "2027.01";
var OFFSITE_DB_BUCKET = "hms-backups";
var OFFSITE_ATT_BUCKET = "hms-attachment-backups";
var DATA_DIR = process.env.GLADMANN_DATA_DIR ? path.resolve(process.env.GLADMANN_DATA_DIR) : path.resolve(process.cwd(), "data");
var BACKUP_DIR = path.join(DATA_DIR, "backups");
var STAGING_DIR = path.join(DATA_DIR, "staging");
function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}
function safeFilePath(baseDir, filename) {
  const leaf = path.basename(String(filename || "").trim());
  if (!leaf || leaf.includes("..") || leaf.includes("/") || leaf.includes("\\")) {
    throw new Error("Invalid backup filename.");
  }
  const resolved = path.resolve(baseDir, leaf);
  if (!resolved.startsWith(path.resolve(baseDir) + path.sep)) {
    throw new Error("Backup path escapes vault directory.");
  }
  return resolved;
}
function defaultBackupSchedule() {
  const envMinutes = Number(process.env.GLADMANN_BACKUP_INTERVAL_MINUTES || 360);
  const intervalMinutes = Number.isFinite(envMinutes) && envMinutes >= 15 ? Math.min(10080, Math.floor(envMinutes)) : 360;
  const now = Date.now();
  return {
    enabled: true,
    intervalMinutes,
    attachmentIntervalMinutes: Math.max(intervalMinutes, 1440),
    retentionCount: 20,
    offsiteReplicationEnabled: true,
    lastRunAt: null,
    lastSuccessfulBackupAt: null,
    lastSuccessfulAttachmentBackupAt: null,
    nextScheduledBackupAt: new Date(now + intervalMinutes * 6e4).toISOString(),
    nextScheduledAttachmentBackupAt: new Date(now + Math.max(intervalMinutes, 1440) * 6e4).toISOString(),
    lastError: null
  };
}
function ensureDataProtectionState(db) {
  if (!Array.isArray(db.immutableAuditLogs)) db.immutableAuditLogs = [];
  if (!Array.isArray(db.stagingRestores)) db.stagingRestores = [];
  if (!Array.isArray(db.healthAlerts)) db.healthAlerts = [];
  if (!Array.isArray(db.backups)) db.backups = [];
  if (!db.processedIdempotencyKeys || typeof db.processedIdempotencyKeys !== "object") {
    db.processedIdempotencyKeys = {};
  }
  if (!Array.isArray(db.pendingSupabaseSync)) db.pendingSupabaseSync = [];
  if (!db.backupSchedule) db.backupSchedule = defaultBackupSchedule();
  if (!db.syncMeta) {
    db.syncMeta = {
      dbVersion: 1,
      lastSyncAttemptAt: null,
      lastSuccessfulSyncAt: null,
      lastSyncError: null
    };
  }
  if (!db.counters) db.counters = {};
  if (typeof db.counters.immutableAudit !== "number") {
    db.counters.immutableAudit = db.immutableAuditLogs.length + 1;
  }
  if (typeof db.counters.stagingRestore !== "number") {
    db.counters.stagingRestore = db.stagingRestores.length + 1;
  }
  if (typeof db.counters.healthAlert !== "number") {
    db.counters.healthAlert = db.healthAlerts.length + 1;
  }
}
function computeAuditHash(payload) {
  return crypto4.createHash("sha256").update(
    JSON.stringify({
      prevHash: payload.prevHash,
      auditRef: payload.auditRef,
      entityType: payload.entityType,
      entityId: payload.entityId,
      action: payload.action,
      actorStaffId: payload.actorStaffId,
      originalValue: payload.originalValue,
      modifiedValue: payload.modifiedValue,
      reason: payload.reason,
      createdAt: payload.createdAt
    })
  ).digest("hex");
}
function recordImmutableAudit(db, params) {
  ensureDataProtectionState(db);
  const seq = (db.counters.immutableAudit = (db.counters.immutableAudit || 1) + 1) - 1;
  const auditRef = `IAUD-2701-${String(seq).padStart(4, "0")}`;
  const prevHash = db.immutableAuditLogs[0]?.entryHash || "GENESIS";
  const createdAt = (/* @__PURE__ */ new Date()).toISOString();
  const originalValue = params.originalValue ?? null;
  const modifiedValue = params.modifiedValue ?? null;
  const reason = String(params.reason || "").trim().slice(0, 400);
  const entryHash = computeAuditHash({
    prevHash,
    auditRef,
    entityType: params.entityType,
    entityId: params.entityId,
    action: params.action,
    actorStaffId: params.actor.id,
    originalValue,
    modifiedValue,
    reason,
    createdAt
  });
  const entry = {
    id: `iaud_${Date.now()}_${seq}`,
    auditRef,
    entityType: params.entityType,
    entityId: params.entityId,
    action: params.action,
    actorStaffId: params.actor.id,
    actorName: params.actor.name,
    actorRole: params.actor.role,
    branchId: params.actor.branchId || "br_vi",
    originalValue,
    modifiedValue,
    reason,
    prevHash,
    entryHash,
    ipAddress: params.ipAddress || "127.0.0.1",
    createdAt
  };
  db.immutableAuditLogs.unshift(entry);
  if (db.immutableAuditLogs.length > 2e3) {
    try {
      ensureDir(BACKUP_DIR);
      const overflow = db.immutableAuditLogs.splice(2e3);
      const archiveFile = path.join(BACKUP_DIR, "immutable-audit-archive.jsonl");
      const line = overflow.map((e) => encryptSensitive(JSON.stringify(e))).join("\n") + "\n";
      fs.appendFileSync(archiveFile, line, "utf8");
    } catch {
      db.immutableAuditLogs = db.immutableAuditLogs.slice(0, 2e3);
    }
  }
  replicateAuditEntryToSupabase(entry).catch(() => void 0);
  return entry;
}
function verifyImmutableAuditChain(logs) {
  if (!Array.isArray(logs) || logs.length === 0) {
    return { verified: true, checkedCount: 0, brokenAtRef: null };
  }
  const chronological = [...logs].reverse();
  let expectedPrev = chronological[0].prevHash || "GENESIS";
  for (let i = 0; i < chronological.length; i += 1) {
    const item = chronological[i];
    if (i > 0 && item.prevHash !== expectedPrev) {
      return { verified: false, checkedCount: i + 1, brokenAtRef: item.auditRef };
    }
    const recomputed = computeAuditHash({
      prevHash: item.prevHash,
      auditRef: item.auditRef,
      entityType: item.entityType,
      entityId: item.entityId,
      action: item.action,
      actorStaffId: item.actorStaffId,
      originalValue: item.originalValue,
      modifiedValue: item.modifiedValue,
      reason: item.reason,
      createdAt: item.createdAt
    });
    if (recomputed !== item.entryHash) {
      return { verified: false, checkedCount: i + 1, brokenAtRef: item.auditRef };
    }
    expectedPrev = item.entryHash;
  }
  return { verified: true, checkedCount: chronological.length, brokenAtRef: null };
}
function pushDataHealthAlert(db, params) {
  ensureDataProtectionState(db);
  const seq = (db.counters.healthAlert = (db.counters.healthAlert || 1) + 1) - 1;
  const alert = {
    id: `hlth_${Date.now()}_${seq}`,
    alertRef: `ALT-2701-${String(seq).padStart(3, "0")}`,
    severity: params.severity,
    category: params.category,
    title: params.title.slice(0, 140),
    detail: params.detail.slice(0, 500),
    branchId: params.branchId || "all",
    acknowledged: false,
    acknowledgedByName: null,
    acknowledgedAt: null,
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  db.healthAlerts.unshift(alert);
  if (db.healthAlerts.length > 250) {
    db.healthAlerts = db.healthAlerts.slice(0, 250);
  }
  if (params.notifySuperAdmin !== false) {
    if (!Array.isArray(db.notifications)) db.notifications = [];
    if (typeof db.counters.notification !== "number") {
      db.counters.notification = db.notifications.length + 1;
    }
    const nSeq = db.counters.notification++;
    db.notifications.unshift({
      id: `ntf_${Date.now()}_${nSeq}`,
      notifRef: `NTF-2611-${String(nSeq).padStart(2, "0")}`,
      branchId: "br_vi",
      category: "System",
      title: `[Data Health] ${alert.title}`,
      message: alert.detail,
      targetRoles: ["Super Administrator"],
      targetTab: "data_health",
      resourceType: "DataHealthAlert",
      resourceId: alert.alertRef,
      readByStaffIds: [],
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    });
    if (db.notifications.length > 200) {
      db.notifications = db.notifications.slice(0, 200);
    }
  }
  replicateHealthAlertToSupabase(alert).catch(() => void 0);
  return alert;
}
function checkIdempotencyKey(db, key) {
  ensureDataProtectionState(db);
  const clean = String(key || "").trim();
  if (!clean) return null;
  const existing = db.processedIdempotencyKeys[clean];
  if (!existing) return null;
  return {
    found: true,
    statusCode: existing.statusCode,
    responseSummary: existing.responseSummary
  };
}
function storeIdempotencyKey(db, params) {
  ensureDataProtectionState(db);
  const clean = String(params.key || "").trim().slice(0, 128);
  if (!clean) return;
  db.processedIdempotencyKeys[clean] = {
    endpoint: params.endpoint,
    actorStaffId: params.actorStaffId,
    statusCode: params.statusCode,
    responseSummary: params.responseSummary,
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  const keys = Object.keys(db.processedIdempotencyKeys);
  if (keys.length > 5e3) {
    keys.sort(
      (a, b) => (db.processedIdempotencyKeys[a]?.createdAt || "").localeCompare(
        db.processedIdempotencyKeys[b]?.createdAt || ""
      )
    ).slice(0, keys.length - 5e3).forEach((oldKey) => {
      delete db.processedIdempotencyKeys[oldKey];
    });
  }
  const client = getSupabaseAdminClient();
  if (client) {
    Promise.resolve(
      client.from("hms_idempotency_keys").upsert({
        idempotency_key: clean,
        endpoint: params.endpoint,
        actor_staff_id: params.actorStaffId || null,
        status_code: params.statusCode,
        response_summary: params.responseSummary
      })
    ).catch(() => void 0);
  }
}
async function replicateAuditEntryToSupabase(entry) {
  const client = getSupabaseAdminClient();
  if (!client || !hasSupabaseServiceRoleKey()) return;
  await client.from("hms_immutable_audit_log").insert({
    audit_ref: entry.auditRef,
    entity_type: entry.entityType,
    entity_id: entry.entityId,
    action: entry.action,
    actor_staff_id: entry.actorStaffId,
    actor_name: entry.actorName,
    actor_role: entry.actorRole,
    branch_id: entry.branchId,
    original_value: entry.originalValue,
    modified_value: entry.modifiedValue,
    reason: entry.reason,
    prev_hash: entry.prevHash,
    entry_hash: entry.entryHash,
    ip_address: entry.ipAddress,
    created_at: entry.createdAt
  });
}
async function replicateHealthAlertToSupabase(alert) {
  const client = getSupabaseAdminClient();
  if (!client || !hasSupabaseServiceRoleKey()) return;
  await client.from("hms_system_health_events").upsert({
    alert_ref: alert.alertRef,
    severity: alert.severity,
    category: alert.category,
    title: alert.title,
    detail: alert.detail,
    branch_id: alert.branchId,
    acknowledged: alert.acknowledged,
    acknowledged_by_name: alert.acknowledgedByName,
    acknowledged_at: alert.acknowledgedAt,
    created_at: alert.createdAt
  });
}
async function syncSnapshotBatchToSupabase(db, entities) {
  ensureDataProtectionState(db);
  db.syncMeta.lastSyncAttemptAt = (/* @__PURE__ */ new Date()).toISOString();
  const client = getSupabaseAdminClient();
  if (!client || !isSupabaseConfigured()) {
    return { synced: 0, failed: 0, error: null };
  }
  if (!hasSupabaseServiceRoleKey()) {
    db.syncMeta.lastSyncError = "Add SUPABASE_SERVICE_ROLE_KEY in System Settings for server-to-Supabase write replication.";
    return { synced: 0, failed: 0, error: db.syncMeta.lastSyncError };
  }
  let synced = 0;
  let failed = 0;
  let lastError = null;
  const rows = entities.slice(0, 50).map((item) => {
    const serialized = JSON.stringify(item.payload);
    return {
      entity_type: item.entityType,
      record_id: item.recordId,
      branch_id: item.branchId || "br_vi",
      department: item.department || null,
      version: db.syncMeta.dbVersion,
      checksum_sha256: crypto4.createHash("sha256").update(serialized).digest("hex"),
      payload: item.payload,
      is_voided: Boolean(item.isVoided),
      updated_by_staff_id: item.updatedByStaffId || null,
      updated_by_name: item.updatedByName || null,
      updated_at: (/* @__PURE__ */ new Date()).toISOString()
    };
  });
  if (rows.length > 0) {
    try {
      const { error } = await client.from("hms_sync_records").upsert(rows, { onConflict: "entity_type,record_id" });
      if (error) {
        failed = rows.length;
        lastError = error.message;
      } else {
        synced = rows.length;
        db.syncMeta.lastSuccessfulSyncAt = (/* @__PURE__ */ new Date()).toISOString();
        db.syncMeta.lastSyncError = null;
      }
    } catch (err) {
      failed = rows.length;
      lastError = err instanceof Error ? err.message : "Supabase sync failed.";
    }
  }
  if (lastError) {
    db.syncMeta.lastSyncError = lastError;
  }
  return { synced, failed, error: lastError };
}
async function syncAllDepartmentsSummaryToSupabase(db, actor) {
  ensureDataProtectionState(db);
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const payload = [
    {
      entityType: "management_report",
      recordId: "dept_summary_live",
      department: "Executive",
      payload: {
        dbVersion: db.syncMeta.dbVersion,
        reservations: db.reservations.length,
        folios: db.folios.length,
        ledgerTransactions: db.ledgerTransactions.length,
        inventoryItems: db.inventoryItems.length,
        requisitions: db.stockRequisitions.length,
        laundryOrders: db.laundryOrders.length,
        posOrders: db.posOrders.length,
        restaurantSales: db.posOrders.filter((o) => o.salesPoint === "Main Restaurant").length,
        barSales: db.posOrders.filter(
          (o) => o.salesPoint === "Sky Lounge Bar" || o.salesPoint === "Pool Bar"
        ).length,
        updatedAt: now
      },
      updatedByStaffId: actor?.id,
      updatedByName: actor?.name || "Sync Engine"
    },
    ...db.ledgerTransactions.slice(0, 15).map((tx) => ({
      entityType: "ledger_transaction",
      recordId: tx.id,
      branchId: tx.branchId || "br_vi",
      department: tx.department,
      payload: {
        txRef: tx.txRef,
        txType: tx.txType,
        amountNgn: tx.amountNgn,
        paymentMethod: tx.paymentMethod,
        voided: Boolean(tx.voided)
      },
      isVoided: Boolean(tx.voided),
      updatedByStaffId: tx.staffId,
      updatedByName: tx.staffName
    })),
    ...db.reservations.slice(0, 15).map((r) => ({
      entityType: "reservation",
      recordId: r.id,
      branchId: r.branchId || "br_vi",
      department: "Front Desk",
      payload: {
        bookingRef: r.bookingRef,
        status: r.status,
        checkInDate: r.checkInDate,
        checkOutDate: r.checkOutDate
      }
    })),
    ...db.inventoryItems.slice(0, 15).map((i) => ({
      entityType: "inventory_item",
      recordId: i.id,
      branchId: i.branchId || "br_vi",
      department: i.department,
      payload: {
        sku: i.sku,
        name: i.name,
        storeStock: i.storeStock ?? i.currentStock,
        departmentStock: i.departmentStock ?? 0
      },
      isVoided: i.voidStatus === "Voided"
    })),
    ...db.stockRequisitions.slice(0, 10).map((sr) => ({
      entityType: "requisition",
      recordId: sr.id,
      branchId: sr.branchId || "br_vi",
      department: sr.department,
      payload: { reqRef: sr.reqRef, status: sr.status }
    })),
    ...db.laundryOrders.slice(0, 10).map((lo) => ({
      entityType: "laundry_order",
      recordId: lo.id,
      branchId: lo.branchId || "br_vi",
      department: "Laundry",
      payload: {
        orderRef: lo.orderRef,
        totalNgn: lo.totalNgn,
        status: lo.status
      },
      isVoided: lo.voidStatus === "Voided"
    })),
    ...db.posOrders.slice(0, 15).map((po) => ({
      entityType: "pos_order",
      recordId: po.id,
      branchId: po.branchId || "br_vi",
      department: po.department,
      payload: {
        orderRef: po.orderRef,
        salesPoint: po.salesPoint,
        totalNgn: po.totalNgn,
        paymentMethod: po.paymentMethod
      },
      isVoided: po.voidStatus === "Voided"
    }))
  ];
  const result = await syncSnapshotBatchToSupabase(db, payload);
  if (result.error) {
    return { ok: false, syncedCount: 0, message: result.error };
  }
  return {
    ok: true,
    syncedCount: result.synced,
    message: result.synced > 0 ? `Synchronized ${result.synced} records across all departments to Supabase.` : "Supabase not configured yet \u2014 real-time sync is running via local server SSE."
  };
}
async function replicateBackupToOffsite(params) {
  const bucket = params.record.backupType === "attachments" ? OFFSITE_ATT_BUCKET : OFFSITE_DB_BUCKET;
  const storagePath = `${params.record.backupType || "database"}/${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}/${params.record.filename}`;
  const client = getSupabaseAdminClient();
  if (!client || !isSupabaseConfigured()) {
    return { synced: false, bucket, path: null, error: "Supabase not configured." };
  }
  try {
    const buffer = Buffer.from(params.encryptedContent, "utf8");
    const { error: uploadErr } = await client.storage.from(bucket).upload(storagePath, buffer, {
      contentType: "application/octet-stream",
      upsert: false
    });
    if (uploadErr) {
      return { synced: false, bucket, path: null, error: uploadErr.message };
    }
    if (hasSupabaseServiceRoleKey()) {
      await client.from("hms_backup_manifests").upsert(
        {
          backup_ref: params.record.backupRef,
          backup_type: params.record.backupType || "database",
          trigger_mode: params.record.triggerMode || "Manual",
          storage_bucket: bucket,
          storage_path: storagePath,
          checksum_sha256: params.record.checksumSha256,
          encrypted: params.record.encrypted,
          size_bytes: params.record.sizeBytes,
          schema_version: params.record.schemaVersion || SCHEMA_VERSION,
          record_counts: params.record.recordCounts,
          status: params.record.status || "Succeeded",
          error_message: null,
          created_by_staff_id: params.record.createdByStaffId,
          created_by_name: params.record.createdByName,
          notes: params.record.notes,
          created_at: params.record.createdAt
        },
        { onConflict: "backup_ref" }
      );
    }
    return { synced: true, bucket, path: storagePath, error: null };
  } catch (err) {
    return {
      synced: false,
      bucket,
      path: null,
      error: err instanceof Error ? err.message : "Off-site replication failed."
    };
  }
}
function buildAttachmentBackupEnvelope(db) {
  const attachments = (db.departmentAttachments || []).map((a) => ({
    id: a.id,
    attachmentRef: a.attachmentRef,
    branchId: a.branchId,
    department: a.department,
    sourceRef: a.sourceRef,
    title: a.title,
    fileName: a.fileName,
    mimeType: a.mimeType,
    dataUrl: a.dataUrl,
    caption: a.caption,
    uploadedByName: a.uploadedByName,
    uploadedAt: a.uploadedAt
  }));
  const repairAttachments = (db.maintenanceRepairs || []).filter((r) => Array.isArray(r.attachments) && r.attachments.length > 0).map((r) => ({
    repairRef: r.repairRef,
    attachments: r.attachments
  }));
  const bundle = {
    schemaVersion: SCHEMA_VERSION,
    backupType: "attachments",
    createdAt: (/* @__PURE__ */ new Date()).toISOString(),
    supabaseConfig: {
      bucket: getSupabaseConfig().bucket,
      tableName: getSupabaseConfig().tableName
    },
    departmentAttachments: attachments,
    repairAttachments
  };
  const serialized = JSON.stringify(bundle);
  const checksumSha256 = crypto4.createHash("sha256").update(serialized).digest("hex");
  const encryptedEnvelope = encryptSensitive(serialized);
  return {
    serialized,
    count: attachments.length + repairAttachments.reduce((s, r) => s + (r.attachments?.length || 0), 0),
    checksumSha256,
    encryptedEnvelope
  };
}
function buildFullDatabaseBackupEnvelope(db) {
  const serialized = JSON.stringify({
    ...db,
    __backupMeta: {
      schemaVersion: SCHEMA_VERSION,
      includesConfig: true,
      configRedacted: true,
      application: "Gladmann Hotel HMS",
      createdAt: (/* @__PURE__ */ new Date()).toISOString(),
      supabaseBucket: getSupabaseConfig().bucket,
      supabaseTable: getSupabaseConfig().tableName
    }
  });
  const checksumSha256 = crypto4.createHash("sha256").update(serialized).digest("hex");
  const encryptedEnvelope = encryptSensitive(serialized);
  return { serialized, checksumSha256, encryptedEnvelope };
}
var DIFF_COLLECTIONS = [
  { key: "reservations", label: "Room Bookings" },
  { key: "folios", label: "Guest Folios" },
  { key: "folioEntries", label: "Folio Payments & Charges" },
  { key: "ledgerTransactions", label: "Ledger Transactions" },
  { key: "posOrders", label: "Restaurant & Bar Sales" },
  { key: "laundryOrders", label: "Laundry Records" },
  { key: "inventoryItems", label: "Inventory SKUs" },
  { key: "stockRequisitions", label: "Store Requisitions" },
  { key: "expenses", label: "Expenses" },
  { key: "corporatePayments", label: "Corporate Payments" },
  { key: "eventBookings", label: "Event Bookings" }
];
function computeCollectionDiffs(liveDb, stagingDb) {
  return DIFF_COLLECTIONS.map(({ key, label }) => {
    const liveArr = Array.isArray(liveDb[key]) ? liveDb[key] : [];
    const stagArr = Array.isArray(stagingDb[key]) ? stagingDb[key] : [];
    const liveMap = new Map(liveArr.filter((i) => i?.id).map((i) => [String(i.id), JSON.stringify(i)]));
    const stagMap = new Map(stagArr.filter((i) => i?.id).map((i) => [String(i.id), JSON.stringify(i)]));
    let addedInStaging = 0;
    let missingInStaging = 0;
    let modifiedCount = 0;
    for (const [id, stagJson] of stagMap.entries()) {
      const liveJson = liveMap.get(id);
      if (!liveJson) addedInStaging += 1;
      else if (liveJson !== stagJson) modifiedCount += 1;
    }
    for (const id of liveMap.keys()) {
      if (!stagMap.has(id)) missingInStaging += 1;
    }
    return {
      collection: String(key),
      label,
      liveCount: liveArr.length,
      stagingCount: stagArr.length,
      addedInStaging,
      missingInStaging,
      modifiedCount
    };
  });
}
function stageBackupForReview(liveDb, params) {
  ensureDataProtectionState(liveDb);
  const targetMeta = liveDb.backups.find((b) => b.id === params.backupId);
  if (!targetMeta) {
    throw new Error("Selected backup snapshot was not found.");
  }
  if (targetMeta.backupType === "attachments") {
    throw new Error("Attachment backups are verified separately and cannot be staged as database restores.");
  }
  const fullPath = safeFilePath(BACKUP_DIR, targetMeta.filename);
  if (!fs.existsSync(fullPath)) {
    throw new Error("Encrypted backup file is missing from vault storage.");
  }
  const encrypted = fs.readFileSync(fullPath, "utf8");
  const decrypted = decryptSensitive(encrypted);
  if (!decrypted) {
    throw new Error("Failed to decrypt backup snapshot (key or integrity mismatch).");
  }
  const checksum = crypto4.createHash("sha256").update(decrypted).digest("hex");
  if (checksum !== targetMeta.checksumSha256) {
    throw new Error("Backup integrity check failed (SHA-256 checksum mismatch).");
  }
  const parsed = JSON.parse(decrypted);
  const diffs = computeCollectionDiffs(liveDb, parsed);
  ensureDir(STAGING_DIR);
  const seq = (liveDb.counters.stagingRestore = (liveDb.counters.stagingRestore || 1) + 1) - 1;
  const stagingRef = `STG-2701-${String(seq).padStart(3, "0")}`;
  const stagingFilename = `${stagingRef.toLowerCase()}_${Date.now()}.staging.enc`;
  const stagingPath = safeFilePath(STAGING_DIR, stagingFilename);
  fs.writeFileSync(stagingPath, encrypted, "utf8");
  const session = {
    id: `stg_${Date.now()}_${seq}`,
    stagingRef,
    sourceBackupId: targetMeta.id,
    sourceBackupRef: targetMeta.backupRef,
    pitrTargetTimestamp: params.pitrTargetTimestamp || null,
    filename: stagingFilename,
    checksumSha256: checksum,
    status: "Ready for Review",
    diffs,
    createdByStaffId: params.actor.id,
    createdByName: params.actor.name,
    appliedByName: null,
    appliedAt: null,
    notes: String(params.notes || `Staged from ${targetMeta.backupRef} for isolated verification`).slice(0, 300),
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  liveDb.stagingRestores.unshift(session);
  recordImmutableAudit(liveDb, {
    entityType: "StagingRestore",
    entityId: stagingRef,
    action: "Staged Backup into Isolated Environment",
    actor: params.actor,
    originalValue: { liveDbVersion: liveDb.syncMeta?.dbVersion || 1 },
    modifiedValue: {
      sourceBackupRef: targetMeta.backupRef,
      pitrTargetTimestamp: session.pitrTargetTimestamp,
      diffsCount: diffs.filter((d) => d.addedInStaging || d.missingInStaging || d.modifiedCount).length
    },
    reason: session.notes
  });
  const client = getSupabaseAdminClient();
  if (client && hasSupabaseServiceRoleKey()) {
    Promise.resolve(
      client.from("hms_staging_restores").upsert({
        staging_ref: session.stagingRef,
        source_backup_ref: session.sourceBackupRef,
        pitr_target_timestamp: session.pitrTargetTimestamp,
        diff_summary: session.diffs,
        status: session.status,
        created_by_staff_id: session.createdByStaffId,
        created_by_name: session.createdByName,
        notes: session.notes
      })
    ).catch(() => void 0);
  }
  return session;
}
function loadStagedDatabase(session) {
  const stagingPath = safeFilePath(STAGING_DIR, session.filename);
  if (!fs.existsSync(stagingPath)) {
    throw new Error("Staged recovery file is missing.");
  }
  const encrypted = fs.readFileSync(stagingPath, "utf8");
  const decrypted = decryptSensitive(encrypted);
  if (!decrypted) {
    throw new Error("Failed to decrypt staged recovery snapshot.");
  }
  const checksum = crypto4.createHash("sha256").update(decrypted).digest("hex");
  if (checksum !== session.checksumSha256) {
    throw new Error("Staged recovery checksum mismatch.");
  }
  const parsed = JSON.parse(decrypted);
  delete parsed.__backupMeta;
  return parsed;
}
function deleteStagingSnapshotFile(filename) {
  try {
    const target = safeFilePath(STAGING_DIR, filename);
    if (fs.existsSync(target)) {
      fs.unlinkSync(target);
    }
  } catch {
  }
}
var ALLOWED_MERGE_COLLECTIONS = new Set(
  DIFF_COLLECTIONS.map((c) => String(c.key))
);
function buildDataHealthOverview(db) {
  ensureDataProtectionState(db);
  const supaCfg = getSupabaseConfig();
  const auditChain = verifyImmutableAuditChain(db.immutableAuditLogs || []);
  return {
    schedule: db.backupSchedule,
    sync: {
      supabaseConfigured: supaCfg.configured,
      hasServiceRoleKey: hasSupabaseServiceRoleKey(),
      realtimeEnabled: supaCfg.configured,
      lastSyncAttemptAt: db.syncMeta.lastSyncAttemptAt,
      lastSuccessfulSyncAt: db.syncMeta.lastSuccessfulSyncAt,
      pendingReplicationCount: (db.pendingSupabaseSync || []).length,
      failedReplicationCount: (db.pendingSupabaseSync || []).filter((q) => q.attempts > 0).length,
      lastSyncError: db.syncMeta.lastSyncError,
      totalIdempotencyKeys: Object.keys(db.processedIdempotencyKeys || {}).length,
      dbVersion: db.syncMeta.dbVersion || 1
    },
    backups: db.backups || [],
    stagingRestores: db.stagingRestores || [],
    alerts: db.healthAlerts || [],
    immutableAuditLogs: (db.immutableAuditLogs || []).slice(0, 200),
    auditChain,
    pitrGuidance: {
      supported: Boolean(supaCfg.projectRef),
      projectRef: supaCfg.projectRef,
      note: supaCfg.projectRef ? `Supabase project "${supaCfg.projectRef}" supports Point-in-Time Recovery (PITR) on Pro/Enterprise plans with the PITR add-on enabled.` : "Configure SUPABASE_URL to enable Supabase Point-in-Time Recovery guidance and off-site replication."
    },
    provisionSqlAvailable: true
  };
}

// server/db.ts
var DATA_DIR2 = process.env.GLADMANN_DATA_DIR ? path2.resolve(process.env.GLADMANN_DATA_DIR) : path2.resolve(process.cwd(), "data");
var BACKUP_DIR2 = path2.join(DATA_DIR2, "backups");
var DB_FILE = path2.join(DATA_DIR2, "gladmann-db.json");
var memoryDb = null;
var writeQueue = Promise.resolve();
function generateNextGrnNumber(db) {
  if (!db.counters) db.counters = {};
  let maxSeq = Number(db.counters.grn || 1) - 1;
  for (const grn of db.goodsReceivedNotes || []) {
    const m = /^GRN-2611-(\d+)$/i.exec(grn.grnNumber || "");
    if (m) maxSeq = Math.max(maxSeq, Number(m[1]));
  }
  for (const mv of db.inventoryMovements || []) {
    const m = /^GRN-2611-(\d+)$/i.exec(mv.reference || "");
    if (m) maxSeq = Math.max(maxSeq, Number(m[1]));
  }
  const nextSeq = maxSeq + 1;
  db.counters.grn = nextSeq + 1;
  return `GRN-2611-${String(nextSeq).padStart(2, "0")}`;
}
function recordSecurityAudit(db, params) {
  if (!Array.isArray(db.securityAuditTrails)) db.securityAuditTrails = [];
  if (!db.counters) db.counters = {};
  if (typeof db.counters.secAudit !== "number") {
    db.counters.secAudit = db.securityAuditTrails.length + 1;
  }
  const seq = db.counters.secAudit++;
  db.securityAuditTrails.unshift({
    id: `saud_${Date.now()}_${seq}`,
    auditRef: `SEC-2611-${String(seq).padStart(3, "0")}`,
    actorStaffId: params.actorStaffId,
    actorName: params.actorName,
    actorRole: params.actorRole,
    branchId: params.branchId || "br_vi",
    action: params.action,
    resourceType: params.resourceType,
    resourceId: params.resourceId,
    summary: params.summary,
    ipAddress: params.ipAddress || "127.0.0.1",
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  });
  if (db.securityAuditTrails.length > 1e3) {
    db.securityAuditTrails = db.securityAuditTrails.slice(0, 1e3);
  }
}
function ensureStaffUsernames(staff) {
  let changed = false;
  const taken = /* @__PURE__ */ new Set();
  for (const s of staff) {
    if (s.username) {
      const normalized = normalizeUsername(s.username);
      if (normalized && !normalized.includes("@") && !taken.has(normalized)) {
        if (s.username !== normalized) {
          s.username = normalized;
          changed = true;
        }
        taken.add(normalized);
        continue;
      }
      s.username = void 0;
      changed = true;
    }
  }
  for (const s of staff) {
    if (s.username && taken.has(s.username)) continue;
    const base = deriveUsernameFromEmail(s.email, s.staffCode);
    let candidate = base;
    let suffix = 2;
    while (taken.has(candidate)) {
      candidate = `${base.slice(0, 36)}${suffix}`;
      suffix += 1;
    }
    s.username = candidate;
    taken.add(candidate);
    changed = true;
  }
  return changed;
}
function loadDb() {
  if (memoryDb) return memoryDb;
  if (!fs2.existsSync(DATA_DIR2)) {
    fs2.mkdirSync(DATA_DIR2, { recursive: true });
  }
  if (fs2.existsSync(DB_FILE)) {
    try {
      const raw = fs2.readFileSync(DB_FILE, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.rooms) && Array.isArray(parsed.staff)) {
        let mutated = false;
        const fresh = createSeedDatabase();
        const validRoles = /* @__PURE__ */ new Set([
          "Super Administrator",
          "Administrator",
          "Managing Director",
          "General Manager",
          "Operations Manager",
          "ICT",
          "Supervisor",
          "Auditor",
          "Cost Control",
          "Receptionist",
          "Waiter",
          "Inventory"
        ]);
        const hasAuditor = parsed.staff.some((s) => s.role === "Auditor");
        const hasCostControl = parsed.staff.some((s) => s.role === "Cost Control");
        const hasMd = parsed.staff.some((s) => s.role === "Managing Director");
        const hasGm = parsed.staff.some((s) => s.role === "General Manager");
        const hasIct = parsed.staff.some((s) => s.role === "ICT");
        const hasOpsManager = parsed.staff.some((s) => s.role === "Operations Manager");
        const hasMaintenanceSup = parsed.staff.some(
          (s) => s.role === "Supervisor" && s.supervisorUnit === "Maintenance & Utilities"
        );
        const hasLaundryReceptionist = parsed.staff.some((s) => isLaundryReceptionist(s));
        const needsStaffMigration = parsed.staff.some((s) => !validRoles.has(s.role) || !s.staffCode) || parsed.staff.some((s) => s.role === "Supervisor" && !s.supervisorUnit) || !hasAuditor || !hasCostControl || !hasMd || !hasGm || !hasIct || !hasOpsManager || !hasMaintenanceSup || !hasLaundryReceptionist;
        if (needsStaffMigration) {
          for (const freshMember of fresh.staff) {
            const existing = parsed.staff.find(
              (s) => s.id === freshMember.id || s.email === freshMember.email
            );
            if (!existing) {
              parsed.staff.push(freshMember);
            } else {
              if (!validRoles.has(existing.role) || !existing.staffCode) {
                Object.assign(existing, freshMember);
              } else if (existing.role === "Supervisor" && !existing.supervisorUnit) {
                existing.supervisorUnit = freshMember.supervisorUnit || "Housekeeping";
              }
            }
          }
          for (const s of parsed.staff) {
            if (s.role === "Supervisor" && !s.supervisorUnit) {
              if (s.department === "Front Desk" || s.department === "Accommodation") {
                s.supervisorUnit = "Front Desk & Rooms";
              } else if (s.department === "Restaurant" || s.department === "Bar") {
                s.supervisorUnit = "Restaurant & Bar POS";
              } else if (s.department === "Laundry") s.supervisorUnit = "Laundry Desk";
              else if (s.department === "Inventory") s.supervisorUnit = "Inventory & Store";
              else if (s.department === "Maintenance") s.supervisorUnit = "Maintenance & Utilities";
              else if (s.department === "Finance") s.supervisorUnit = "Finance & Accounts";
              else s.supervisorUnit = "Housekeeping";
            }
          }
          mutated = true;
        }
        for (const s of parsed.staff) {
          if (!s.branchId) {
            s.branchId = "br_vi";
            mutated = true;
          }
          if ((s.role === "Managing Director" || s.role === "General Manager") && !s.assignedBranchIds) {
            s.assignedBranchIds = ["br_vi", "br_abj"];
            s.canReviewReports = true;
            mutated = true;
          }
          if (s.mfaEnabled === void 0) {
            s.mfaEnabled = isPrivilegedRole(s.role);
            mutated = true;
          }
          if (s.mfaEnabled && !s.mfaSecretEncrypted) {
            s.mfaSecretEncrypted = encryptSensitive(generateMfaSecretHex());
            mutated = true;
          }
          if (!s.networkRestrictionMode) {
            s.networkRestrictionMode = "Unrestricted";
            s.allowedStaticIps = Array.isArray(s.allowedStaticIps) ? s.allowedStaticIps : [];
            s.allowedLanCidrs = Array.isArray(s.allowedLanCidrs) ? s.allowedLanCidrs : [];
            mutated = true;
          }
        }
        if (ensureStaffUsernames(parsed.staff)) {
          mutated = true;
        }
        if (!Array.isArray(parsed.branches) || parsed.branches.length === 0) {
          parsed.branches = fresh.branches;
          for (const r of fresh.rooms) {
            if (!parsed.rooms.some((x) => x.id === r.id)) parsed.rooms.push(r);
          }
          for (const r of fresh.reservations) {
            if (!parsed.reservations.some((x) => x.id === r.id)) parsed.reservations.push(r);
          }
          for (const f of fresh.folios) {
            if (!parsed.folios.some((x) => x.id === f.id)) parsed.folios.push(f);
          }
          for (const fe of fresh.folioEntries) {
            if (!parsed.folioEntries.some((x) => x.id === fe.id)) parsed.folioEntries.push(fe);
          }
          for (const rc of fresh.rfidCards) {
            if (!parsed.rfidCards.some((x) => x.id === rc.id)) parsed.rfidCards.push(rc);
          }
          for (const iv of fresh.inventoryItems) {
            if (!parsed.inventoryItems.some((x) => x.id === iv.id)) parsed.inventoryItems.push(iv);
          }
          for (const pt of fresh.posTerminals) {
            if (!parsed.posTerminals.some((x) => x.id === pt.id)) parsed.posTerminals.push(pt);
          }
          for (const po of fresh.posOrders) {
            if (!parsed.posOrders.some((x) => x.id === po.id)) parsed.posOrders.push(po);
          }
          for (const tx of fresh.ledgerTransactions) {
            if (!parsed.ledgerTransactions.some((x) => x.id === tx.id)) {
              parsed.ledgerTransactions.push(tx);
            }
          }
          for (const sh of fresh.shiftReports) {
            if (!parsed.shiftReports.some((x) => x.id === sh.id)) parsed.shiftReports.push(sh);
          }
          mutated = true;
        }
        if (!Array.isArray(parsed.corporateAccounts)) {
          parsed.corporateAccounts = fresh.corporateAccounts;
          parsed.corporatePayments = fresh.corporatePayments;
          mutated = true;
        }
        if (!Array.isArray(parsed.corporatePayments)) {
          parsed.corporatePayments = fresh.corporatePayments;
          mutated = true;
        }
        if (!Array.isArray(parsed.halls)) {
          parsed.halls = fresh.halls;
          mutated = true;
        }
        if (!Array.isArray(parsed.eventBookings)) {
          parsed.eventBookings = fresh.eventBookings;
          mutated = true;
        }
        if (!Array.isArray(parsed.damagedStockReports)) {
          parsed.damagedStockReports = fresh.damagedStockReports;
          mutated = true;
        }
        if (!Array.isArray(parsed.marketLists)) {
          parsed.marketLists = fresh.marketLists;
          mutated = true;
        }
        if (!Array.isArray(parsed.purchaseRequests)) {
          parsed.purchaseRequests = fresh.purchaseRequests;
          mutated = true;
        }
        if (!Array.isArray(parsed.utilityLogs)) {
          parsed.utilityLogs = fresh.utilityLogs;
          mutated = true;
        }
        if (!Array.isArray(parsed.maintenanceRepairs)) {
          parsed.maintenanceRepairs = fresh.maintenanceRepairs;
          mutated = true;
        }
        if (!Array.isArray(parsed.maintenancePurchaseRequests)) {
          parsed.maintenancePurchaseRequests = fresh.maintenancePurchaseRequests;
          mutated = true;
        }
        if (!Array.isArray(parsed.generators)) {
          parsed.generators = fresh.generators;
          mutated = true;
        }
        if (!Array.isArray(parsed.fuelLedger)) {
          parsed.fuelLedger = fresh.fuelLedger;
          mutated = true;
        }
        if (typeof parsed.centralFuelTankLiters !== "number") {
          parsed.centralFuelTankLiters = fresh.centralFuelTankLiters ?? 1900;
          mutated = true;
        }
        if (!Array.isArray(parsed.maintenanceStoreItems)) {
          parsed.maintenanceStoreItems = fresh.maintenanceStoreItems;
          mutated = true;
        }
        if (!Array.isArray(parsed.maintenanceStoreMovements)) {
          parsed.maintenanceStoreMovements = fresh.maintenanceStoreMovements;
          mutated = true;
        }
        if (!Array.isArray(parsed.housekeepingInventoryItems)) {
          parsed.housekeepingInventoryItems = fresh.housekeepingInventoryItems;
          mutated = true;
        }
        if (!Array.isArray(parsed.housekeepingWriteOffs)) {
          parsed.housekeepingWriteOffs = fresh.housekeepingWriteOffs;
          mutated = true;
        }
        for (const br of parsed.branches || []) {
          if (Array.isArray(br.enabledDepartments) && !br.enabledDepartments.includes("Maintenance")) {
            br.enabledDepartments.push("Maintenance");
            mutated = true;
          }
        }
        if (!Array.isArray(parsed.notifications)) {
          parsed.notifications = fresh.notifications;
          mutated = true;
        } else {
          for (const n of fresh.notifications) {
            if (!parsed.notifications.some((x) => x.id === n.id)) {
              parsed.notifications.push(n);
              mutated = true;
            }
          }
        }
        for (const corp of parsed.corporateAccounts || []) {
          if (!corp.surchargeType) {
            if (corp.id === "corp_abc") {
              corp.surchargeType = "Both";
              corp.surchargePct = 5;
              corp.surchargeFixedNgn = corp.surchargeNgn || 25e3;
            } else {
              corp.surchargeType = (corp.surchargeNgn || 0) > 0 ? "Fixed" : "None";
              corp.surchargePct = 0;
              corp.surchargeFixedNgn = corp.surchargeNgn || 0;
            }
            mutated = true;
          }
        }
        if (!parsed.folios.some((f) => f.id === "fol_cl_credit" || f.id === "fol_cl_debit")) {
          for (const res of fresh.reservations.filter((r) => r.id.startsWith("res_cl_"))) {
            if (!parsed.reservations.some((x) => x.id === res.id)) parsed.reservations.push(res);
          }
          for (const fol of fresh.folios.filter((f) => f.id.startsWith("fol_cl_"))) {
            if (!parsed.folios.some((x) => x.id === fol.id)) parsed.folios.push(fol);
          }
          for (const fe of fresh.folioEntries.filter((e) => e.id.startsWith("fe_cl_"))) {
            if (!parsed.folioEntries.some((x) => x.id === fe.id)) parsed.folioEntries.push(fe);
          }
          mutated = true;
        }
        if (!Array.isArray(parsed.branchTransfers)) {
          parsed.branchTransfers = fresh.branchTransfers;
          mutated = true;
        }
        if (!Array.isArray(parsed.executiveReviews)) {
          parsed.executiveReviews = fresh.executiveReviews;
          mutated = true;
        }
        if (!Array.isArray(parsed.sessions)) {
          parsed.sessions = [];
          mutated = true;
        }
        if (!Array.isArray(parsed.loginAttempts)) {
          parsed.loginAttempts = fresh.loginAttempts;
          mutated = true;
        }
        if (!Array.isArray(parsed.securityAuditTrails)) {
          parsed.securityAuditTrails = fresh.securityAuditTrails;
          mutated = true;
        }
        if (!Array.isArray(parsed.backups)) {
          parsed.backups = [];
          mutated = true;
        }
        if (!parsed.securityPolicy) {
          parsed.securityPolicy = fresh.securityPolicy;
          mutated = true;
        }
        const tagBranch = (arr) => {
          if (!Array.isArray(arr)) return;
          for (const item of arr) {
            if (item && !item.branchId) {
              item.branchId = "br_vi";
              mutated = true;
            }
          }
        };
        tagBranch(parsed.rooms);
        tagBranch(parsed.reservations);
        tagBranch(parsed.folios);
        tagBranch(parsed.folioEntries);
        tagBranch(parsed.pendingFolioCharges);
        tagBranch(parsed.posOrders);
        tagBranch(parsed.laundryOrders);
        tagBranch(parsed.inventoryItems);
        tagBranch(parsed.stockRequisitions);
        tagBranch(parsed.purchaseCommitments);
        tagBranch(parsed.purchaseRequests);
        tagBranch(parsed.inventoryMovements);
        tagBranch(parsed.ledgerTransactions);
        tagBranch(parsed.expenses);
        tagBranch(parsed.approvals);
        tagBranch(parsed.shiftReports);
        tagBranch(parsed.shiftLogs);
        tagBranch(parsed.shiftHandovers);
        tagBranch(parsed.auditFindings);
        tagBranch(parsed.posTerminals);
        tagBranch(parsed.voidRequests);
        tagBranch(parsed.rfidCards);
        tagBranch(parsed.rfidAccessLogs);
        tagBranch(parsed.activityLogs);
        tagBranch(parsed.notifications);
        for (const res of parsed.reservations) {
          if (!res.scheduledCheckOutAt && res.checkOutDate) {
            res.scheduledCheckOutAt = buildScheduledCheckOutIso(res.checkOutDate);
            mutated = true;
          }
          if (res.idNumber && !res.idNumberEncrypted) {
            res.idNumberEncrypted = encryptSensitive(res.idNumber);
            res.idNumber = maskSensitive(res.idNumber);
            mutated = true;
          }
        }
        for (const rc of parsed.rfidCards) {
          if (rc.status === "Active" && rc.reservationId && !rc.expiresAt) {
            const linked = parsed.reservations.find((r) => r.id === rc.reservationId);
            if (linked) {
              rc.expiresAt = linked.scheduledCheckOutAt || buildScheduledCheckOutIso(linked.checkOutDate);
              mutated = true;
            }
          }
          if (rc.status === "Active" && rc.roomId && rc.boundRoomId === void 0) {
            rc.boundRoomId = rc.roomId;
            rc.boundRoomNumber = rc.roomNumber;
            rc.boundByName = rc.issuedByName || "ICT Officer";
            rc.boundAt = rc.issuedAt || (/* @__PURE__ */ new Date()).toISOString();
            rc.lockSyncStatus = "Synced";
            mutated = true;
          }
          if (rc.lockSyncStatus === void 0) {
            rc.lockSyncStatus = rc.status === "Active" ? "Synced" : rc.status === "Standby" ? "Standby" : "Deactivated";
            mutated = true;
          }
        }
        if (Array.isArray(parsed.rfidAccessLogs)) {
          for (const rl of parsed.rfidAccessLogs) {
            if (!rl.eventType) {
              const r = String(rl.reason || "").toLowerCase();
              rl.eventType = r.includes("auto") || r.includes("2:00 pm") ? "Auto-Expired" : "Door Scan";
              mutated = true;
            }
            if (rl.staffName === void 0) {
              const linkedCard = parsed.rfidCards?.find((c) => c.cardUid === rl.cardUid);
              const issuerName = linkedCard?.issuedByName || (rl.eventType === "Auto-Expired" ? "Automated 2:00 PM Scheduler" : "Chinedu Eze");
              const issuerStaff = parsed.staff?.find((s) => s.name === issuerName);
              rl.staffId = issuerStaff?.id || (rl.eventType === "Auto-Expired" ? "system_scheduler" : null);
              rl.staffName = issuerName;
              rl.staffRole = issuerStaff?.role || (rl.eventType === "Auto-Expired" ? "System" : "Receptionist");
              mutated = true;
            }
          }
        }
        if (Array.isArray(parsed.inventoryMovements)) {
          for (const mv of parsed.inventoryMovements) {
            if (!mv.shiftDate && mv.createdAt) {
              mv.shiftDate = getLagosShiftDateFromIso(mv.createdAt);
              mutated = true;
            }
          }
        }
        if (!Array.isArray(parsed.roomChanges)) {
          parsed.roomChanges = [];
          mutated = true;
        }
        if (!Array.isArray(parsed.goodsReceivedNotes)) {
          parsed.goodsReceivedNotes = [];
          mutated = true;
        }
        if (parsed.goodsReceivedNotes.length === 0 && Array.isArray(parsed.inventoryMovements)) {
          const restockGroups = /* @__PURE__ */ new Map();
          for (const mv of parsed.inventoryMovements) {
            if (mv.movementType === "Restock" && mv.reference) {
              const list = restockGroups.get(mv.reference) || [];
              list.push(mv);
              restockGroups.set(mv.reference, list);
            }
          }
          if (restockGroups.size > 0) {
            for (const [ref, mvs] of restockGroups.entries()) {
              const first = mvs[0];
              const items = mvs.map((mv) => {
                const inv = parsed.inventoryItems?.find((i) => i.id === mv.itemId);
                const qty = Math.abs(mv.quantityDelta);
                const unitCost = mv.unitCostNgn ?? inv?.unitCostNgn ?? 0;
                return {
                  itemId: mv.itemId,
                  sku: inv?.sku || mv.itemId,
                  itemName: mv.itemName,
                  department: mv.department,
                  unit: inv?.unit || "units",
                  quantity: qty,
                  unitCostNgn: unitCost,
                  lineTotalNgn: qty * unitCost,
                  previousStoreStock: mv.previousStock,
                  newStoreStock: mv.newStock
                };
              });
              const totalUnits = items.reduce((s, l) => s + l.quantity, 0);
              const totalValueNgn = items.reduce((s, l) => s + l.lineTotalNgn, 0);
              parsed.goodsReceivedNotes.push({
                id: `grn_legacy_${ref.replace(/[^a-zA-Z0-9]/g, "_")}`,
                grnNumber: ref,
                branchId: first.branchId || "br_vi",
                source: "Direct Receipt",
                supplierName: first.supplierName || "Approved Vendor",
                receivedDate: (first.createdAt || "").slice(0, 10),
                notes: first.notes || "",
                items,
                totalUnits,
                totalValueNgn,
                status: "Issued",
                createdByStaffId: first.staffId || "staff_inv",
                createdByName: first.staffName,
                createdAt: first.createdAt,
                voidRequest: null,
                voidResolution: null,
                auditTrail: [
                  {
                    id: `grna_${ref}`,
                    action: "Issued",
                    actorStaffId: first.staffId || "staff_inv",
                    actorName: first.staffName,
                    actorRole: "Inventory",
                    note: `GRN ${ref} issued for ${totalUnits} unit(s).`,
                    createdAt: first.createdAt
                  }
                ]
              });
            }
            parsed.goodsReceivedNotes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
            mutated = true;
          }
        }
        if (!Array.isArray(parsed.pendingFolioCharges)) {
          parsed.pendingFolioCharges = fresh.pendingFolioCharges;
          mutated = true;
        }
        if (!Array.isArray(parsed.shiftLogs)) {
          parsed.shiftLogs = fresh.shiftLogs;
          mutated = true;
        }
        if (!Array.isArray(parsed.auditFindings)) {
          parsed.auditFindings = fresh.auditFindings;
          mutated = true;
        }
        if (!Array.isArray(parsed.posTerminals)) {
          parsed.posTerminals = fresh.posTerminals;
          mutated = true;
        }
        if (!Array.isArray(parsed.posCatalogLogs)) {
          parsed.posCatalogLogs = fresh.posCatalogLogs;
          mutated = true;
        }
        if (!Array.isArray(parsed.voidRequests)) {
          parsed.voidRequests = fresh.voidRequests;
          mutated = true;
        }
        if (!Array.isArray(parsed.recipeCostings)) {
          parsed.recipeCostings = fresh.recipeCostings;
          mutated = true;
        }
        if (!Array.isArray(parsed.shiftHandovers)) {
          parsed.shiftHandovers = fresh.shiftHandovers;
          mutated = true;
        }
        if (parsed.counters) {
          const counterKeys = Object.keys(fresh.counters);
          for (const key of counterKeys) {
            if (typeof parsed.counters[key] !== "number") {
              parsed.counters[key] = Number(fresh.counters[key] ?? 1);
              mutated = true;
            }
          }
          let maxGrn = Number(parsed.counters.grn || 1) - 1;
          for (const grn of parsed.goodsReceivedNotes || []) {
            const m = /^GRN-2611-(\d+)$/i.exec(grn.grnNumber || "");
            if (m) maxGrn = Math.max(maxGrn, Number(m[1]));
          }
          for (const mv of parsed.inventoryMovements || []) {
            const m = /^GRN-2611-(\d+)$/i.exec(mv.reference || "");
            if (m) maxGrn = Math.max(maxGrn, Number(m[1]));
          }
          if ((parsed.counters.grn || 1) <= maxGrn) {
            parsed.counters.grn = maxGrn + 1;
            mutated = true;
          }
        }
        if (Array.isArray(parsed.inventoryItems)) {
          for (const item of parsed.inventoryItems) {
            if (typeof item.storeStock !== "number" || typeof item.departmentStock !== "number") {
              const seedMatch = fresh.inventoryItems.find((fi) => fi.id === item.id);
              item.storeStock = seedMatch ? seedMatch.storeStock : Math.max(20, item.currentStock || 20);
              item.departmentStock = seedMatch ? seedMatch.departmentStock : Math.max(0, item.currentStock || 5);
              item.departmentReorderLevel = seedMatch?.departmentReorderLevel ?? Math.max(4, Math.floor(item.reorderLevel / 2));
              item.currentStock = item.storeStock;
              mutated = true;
            }
          }
        }
        const legacyShifts = /* @__PURE__ */ new Set([
          "All Shifts",
          "Day (08:00 - 17:00)",
          "Morning (07:00 - 15:00)",
          "Evening (15:00 - 23:00)",
          "Afternoon (15:00 - 23:00)",
          "Night (23:00 - 07:00)",
          "Morning (06:30 - 14:30)",
          "Evening (16:00 - 00:00)"
        ]);
        for (const s of parsed.staff) {
          if (!s.shiftAssignment || legacyShifts.has(s.shiftAssignment)) {
            s.shiftAssignment = SHIFT_WINDOW_LABEL;
            mutated = true;
          }
          if (!s.assignedUnit) {
            const match = fresh.staff.find((fsMember) => fsMember.id === s.id);
            if (match?.assignedUnit) s.assignedUnit = match.assignedUnit;
            else if (s.salesPoint === "Sky Lounge Bar") s.assignedUnit = "Bar";
            else if (s.salesPoint === "Pool Bar") s.assignedUnit = "Pool Bar";
            else if (s.salesPoint === "Main Restaurant" || s.department === "Restaurant") {
              s.assignedUnit = "Main Restaurant";
            } else if (s.department === "Bar") s.assignedUnit = "Bar";
            else if (s.department === "Laundry") s.assignedUnit = "Laundry Desk";
            else if (s.department === "Housekeeping") s.assignedUnit = "Housekeeping";
            else if (s.department === "Inventory") s.assignedUnit = "Inventory & Store";
            else if (s.department === "Maintenance") s.assignedUnit = "Maintenance & Utilities";
            else if (s.department === "Finance") s.assignedUnit = "Finance & Accounts";
            else s.assignedUnit = "Front Desk";
            mutated = true;
          }
        }
        const prevAuditLen = Array.isArray(parsed.immutableAuditLogs) ? parsed.immutableAuditLogs.length : -1;
        ensureDataProtectionState(parsed);
        if (prevAuditLen === -1) mutated = true;
        if (mutated) {
          persistSync(parsed);
        }
        memoryDb = parsed;
        return memoryDb;
      }
    } catch {
    }
  }
  memoryDb = createSeedDatabase();
  ensureStaffUsernames(memoryDb.staff);
  ensureDataProtectionState(memoryDb);
  persistSync(memoryDb);
  return memoryDb;
}
function persistSync(db) {
  if (!fs2.existsSync(DATA_DIR2)) {
    fs2.mkdirSync(DATA_DIR2, { recursive: true });
  }
  const tmpFile = `${DB_FILE}.tmp`;
  fs2.writeFileSync(tmpFile, JSON.stringify(db, null, 2), "utf8");
  fs2.renameSync(tmpFile, DB_FILE);
}
function getDbSnapshot() {
  return loadDb();
}
async function withTransaction(fn) {
  let result;
  let dbVersion = 1;
  const task = writeQueue.then(async () => {
    const db = loadDb();
    const clone = structuredClone(db);
    ensureDataProtectionState(clone);
    result = await fn(clone);
    clone.syncMeta.dbVersion = (clone.syncMeta.dbVersion || 1) + 1;
    dbVersion = clone.syncMeta.dbVersion;
    memoryDb = clone;
    persistSync(clone);
  });
  writeQueue = task.then(
    () => void 0,
    () => void 0
  );
  await task;
  broadcastStateUpdate(dbVersion);
  return result;
}
function applyAutomatedCheckoutSweepOnDb(db, now = /* @__PURE__ */ new Date()) {
  let processed = 0;
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  for (const res of db.reservations) {
    if (res.status !== "Checked In") continue;
    const cutoffIso = res.scheduledCheckOutAt || buildScheduledCheckOutIso(res.checkOutDate);
    const cutoffMs = new Date(cutoffIso).getTime();
    if (Number.isNaN(cutoffMs) || nowMs < cutoffMs) continue;
    const branch = db.branches.find((b) => b.id === (res.branchId || "br_vi"));
    const pendingRule = branch?.pendingExtensionRule || "Enforce 2PM Cutoff Until Approved";
    if (res.extensionStatus === "Pending Approval" && pendingRule === "Hold Keycard Until Reviewed") {
      continue;
    }
    res.status = "Checked Out";
    res.checkedOutAt = nowIso;
    res.autoCheckedOut = true;
    const room = db.rooms.find((r) => r.id === res.roomId);
    if (room) {
      room.status = "Awaiting Cleaning";
      room.activeReservationId = null;
      room.activeFolioId = null;
      room.activeRfidCardId = null;
      room.notes = `Auto-checked out at 2:00 PM WAT (${res.checkOutDate}). Ready for housekeeping inspection.`;
    }
    for (const card of db.rfidCards) {
      if (card.reservationId === res.id && card.status === "Active") {
        card.status = "Expired";
        card.autoExpired = true;
        card.lockSyncStatus = "Deactivated";
        card.revokedAt = nowIso;
        db.rfidAccessLogs.unshift({
          id: `rflog_${Date.now()}_${processed}`,
          branchId: res.branchId || "br_vi",
          cardUid: card.cardUid,
          roomNumber: res.roomNumber,
          guestName: res.guestName,
          eventType: "Auto-Expired",
          staffId: "system_scheduler",
          staffName: "Automated 2:00 PM Scheduler",
          staffRole: "System",
          result: "Denied",
          reason: "Automated 2:00 PM checkout expiration completed",
          scannedAt: nowIso
        });
      }
    }
    const folio = res.folioId ? db.folios.find((f) => f.id === res.folioId) : null;
    if (folio && folio.balanceNgn <= 0) {
      folio.status = "Closed";
      folio.closedAt = nowIso;
    }
    db.activityLogs.unshift({
      id: `act_auto_${Date.now()}_${processed}`,
      branchId: res.branchId || "br_vi",
      action: "Automated 2:00 PM Checkout & RFID Deactivation",
      department: "Front Desk",
      actorName: "Automated 2:00 PM Scheduler",
      actorRole: "System",
      details: `${res.bookingRef} (${res.guestName} \xB7 Rm ${res.roomNumber}) checked out at 2:00 PM cutoff; RFID expired and room set to Awaiting Cleaning.`,
      createdAt: nowIso
    });
    recordSecurityAudit(db, {
      actorStaffId: "system_2pm",
      actorName: "Automated 2:00 PM Checkout Engine",
      actorRole: "System",
      branchId: res.branchId || "br_vi",
      action: "Auto Checkout & RFID Keycard Expired",
      resourceType: "Reservation",
      resourceId: res.bookingRef,
      summary: `Room ${res.roomNumber} (${res.guestName}) processed at 2:00 PM cutoff; RFID deactivated.`
    });
    processed += 1;
  }
  return processed;
}
async function runAutomatedCheckoutSweep() {
  const db = loadDb();
  const nowMs = Date.now();
  const hasDue = db.reservations.some((res) => {
    if (res.status !== "Checked In") return false;
    const cutoffMs = new Date(res.scheduledCheckOutAt || buildScheduledCheckOutIso(res.checkOutDate)).getTime();
    return !Number.isNaN(cutoffMs) && nowMs >= cutoffMs;
  });
  if (!hasDue) return 0;
  return withTransaction((draft) => applyAutomatedCheckoutSweepOnDb(draft));
}
async function createEncryptedBackup(actor, notes, options) {
  const backupType = options?.backupType || "database";
  const triggerMode = options?.triggerMode || "Manual";
  let encryptedContent = "";
  let record;
  try {
    record = await withTransaction((db) => {
      ensureDataProtectionState(db);
      if (!fs2.existsSync(BACKUP_DIR2)) {
        fs2.mkdirSync(BACKUP_DIR2, { recursive: true });
      }
      if (typeof db.counters.backup !== "number") db.counters.backup = db.backups.length + 1;
      const seq = db.counters.backup++;
      const prefix = backupType === "attachments" ? "ATT-2701" : "BKP-2701";
      const backupRef = `${prefix}-${String(seq).padStart(3, "0")}`;
      const filename = `${backupRef.toLowerCase()}_${Date.now()}.gladmann.enc`;
      const fullPath = path2.join(BACKUP_DIR2, filename);
      let checksumSha256 = "";
      let attachmentCount = 0;
      if (backupType === "attachments") {
        const env = buildAttachmentBackupEnvelope(db);
        checksumSha256 = env.checksumSha256;
        encryptedContent = env.encryptedEnvelope;
        attachmentCount = env.count;
      } else {
        const env = buildFullDatabaseBackupEnvelope(db);
        checksumSha256 = env.checksumSha256;
        encryptedContent = env.encryptedEnvelope;
        attachmentCount = (db.departmentAttachments || []).length;
      }
      fs2.writeFileSync(fullPath, encryptedContent, "utf8");
      const nowIso = (/* @__PURE__ */ new Date()).toISOString();
      const snap = {
        id: `bkp_${Date.now()}_${seq}`,
        backupRef,
        filename,
        backupType,
        triggerMode,
        schemaVersion: "2027.01",
        includesConfig: true,
        offsiteSynced: false,
        offsiteBucket: backupType === "attachments" ? "hms-attachment-backups" : "hms-backups",
        offsitePath: null,
        offsiteError: null,
        status: "Succeeded",
        errorMessage: null,
        createdByStaffId: actor.id,
        createdByName: actor.name,
        checksumSha256,
        encrypted: true,
        sizeBytes: Buffer.byteLength(encryptedContent, "utf8"),
        recordCounts: {
          branches: db.branches.length,
          reservations: db.reservations.length,
          folios: db.folios.length,
          ledgerTransactions: db.ledgerTransactions.length,
          inventoryItems: db.inventoryItems.length,
          auditEntries: db.securityAuditTrails.length,
          attachments: attachmentCount
        },
        notes: notes || (backupType === "attachments" ? "Encrypted file & document backup bundle" : "Encrypted database, schema & redacted configuration snapshot"),
        createdAt: nowIso
      };
      db.backups.unshift(snap);
      const sched = db.backupSchedule;
      sched.lastRunAt = nowIso;
      sched.lastError = null;
      if (backupType === "attachments") {
        sched.lastSuccessfulAttachmentBackupAt = nowIso;
        sched.nextScheduledAttachmentBackupAt = new Date(
          Date.now() + sched.attachmentIntervalMinutes * 6e4
        ).toISOString();
      } else {
        sched.lastSuccessfulBackupAt = nowIso;
        sched.nextScheduledBackupAt = new Date(
          Date.now() + sched.intervalMinutes * 6e4
        ).toISOString();
      }
      const maxKeep = Math.max(5, Math.min(200, sched.retentionCount || 20));
      const sameType = db.backups.filter((b) => (b.backupType || "database") === backupType);
      if (sameType.length > maxKeep) {
        const toDrop = new Set(sameType.slice(maxKeep).map((b) => b.id));
        for (const old of sameType.slice(maxKeep)) {
          try {
            const p = path2.join(BACKUP_DIR2, path2.basename(old.filename));
            if (fs2.existsSync(p)) fs2.unlinkSync(p);
          } catch {
          }
        }
        db.backups = db.backups.filter((b) => !toDrop.has(b.id));
      }
      recordSecurityAudit(db, {
        actorStaffId: actor.id,
        actorName: actor.name,
        actorRole: actor.role,
        branchId: actor.branchId || "br_vi",
        action: backupType === "attachments" ? "Encrypted Attachment Backup Created" : "Encrypted Database Backup Created",
        resourceType: "BackupSnapshot",
        resourceId: backupRef,
        summary: `Created ${triggerMode.toLowerCase()} ${backupType} backup ${filename} (SHA-256: ${checksumSha256.slice(0, 16)}...)`
      });
      recordImmutableAudit(db, {
        entityType: "BackupSnapshot",
        entityId: backupRef,
        action: `${triggerMode} ${backupType === "attachments" ? "Attachment" : "Database"} Backup`,
        actor,
        originalValue: null,
        modifiedValue: {
          backupRef,
          backupType,
          triggerMode,
          sizeBytes: snap.sizeBytes,
          checksumPrefix: checksumSha256.slice(0, 16),
          recordCounts: snap.recordCounts
        },
        reason: snap.notes
      });
      return snap;
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Unexpected backup creation failure.";
    await withTransaction((db) => {
      ensureDataProtectionState(db);
      db.backupSchedule.lastRunAt = (/* @__PURE__ */ new Date()).toISOString();
      db.backupSchedule.lastError = errMsg;
      pushDataHealthAlert(db, {
        severity: "critical",
        category: "backup",
        title: `${backupType === "attachments" ? "Attachment" : "Database"} Backup Failed`,
        detail: `${triggerMode} backup failed: ${errMsg}`,
        notifySuperAdmin: true
      });
    }).catch(() => void 0);
    throw err;
  }
  const scheduleCfg = loadDb().backupSchedule;
  if (scheduleCfg?.offsiteReplicationEnabled !== false) {
    const offsite = await replicateBackupToOffsite({ record, encryptedContent });
    await withTransaction((db) => {
      const target = db.backups.find((b) => b.id === record.id);
      if (target) {
        target.offsiteSynced = offsite.synced;
        target.offsiteBucket = offsite.bucket;
        target.offsitePath = offsite.path;
        target.offsiteError = offsite.error;
        record = { ...target };
      }
      if (!offsite.synced && offsite.error && offsite.error !== "Supabase not configured.") {
        pushDataHealthAlert(db, {
          severity: "warning",
          category: "backup",
          title: "Off-Site Backup Replication Failed",
          detail: `Local backup ${record.backupRef} succeeded, but off-site upload to "${offsite.bucket}" failed: ${offsite.error}`,
          notifySuperAdmin: true
        });
      }
    }).catch(() => void 0);
  }
  return record;
}
async function stageBackupRestore(params) {
  return withTransaction((db) => stageBackupForReview(db, params));
}
async function discardStagingRestore(stagingId, actor) {
  return withTransaction((db) => {
    ensureDataProtectionState(db);
    const session = db.stagingRestores.find((s) => s.id === stagingId);
    if (!session) throw new Error("Staging restore session was not found.");
    if (session.status === "Applied") {
      throw new Error("Cannot discard a session that has already been applied.");
    }
    session.status = "Discarded";
    deleteStagingSnapshotFile(session.filename);
    recordImmutableAudit(db, {
      entityType: "StagingRestore",
      entityId: session.stagingRef,
      action: "Discarded Staging Restore Session",
      actor,
      originalValue: { status: "Ready for Review", sourceBackupRef: session.sourceBackupRef },
      modifiedValue: { status: "Discarded" },
      reason: "Administrator discarded isolated staging session; live production untouched."
    });
    return session;
  });
}
async function applyStagingRestore(params) {
  if (String(params.confirmation || "").trim().toUpperCase() !== "RESTORE-GLADMANN") {
    throw new Error("Confirmation code must be exactly RESTORE-GLADMANN to apply a staged restore.");
  }
  const cleanReason = String(params.reason || "").trim();
  if (cleanReason.length < 10) {
    throw new Error("Provide a clear recovery justification (at least 10 characters).");
  }
  const safety = await createEncryptedBackup(
    params.actor,
    `Pre-restore safety snapshot before applying staging session ${params.stagingId}`,
    { backupType: "database", triggerMode: "Pre-Restore Safety" }
  );
  let restoredRef = "";
  let mergedCollections = [];
  await withTransaction((currentDb) => {
    ensureDataProtectionState(currentDb);
    const session = currentDb.stagingRestores.find((s) => s.id === params.stagingId);
    if (!session) throw new Error("Staging restore session was not found.");
    if (session.status !== "Ready for Review") {
      throw new Error(`Staging session is "${session.status}" and cannot be applied.`);
    }
    const stagedDb = loadStagedDatabase(session);
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    if (params.mode === "selective") {
      const requested = Array.isArray(params.collections) ? params.collections : [];
      const validCols = requested.filter((c) => ALLOWED_MERGE_COLLECTIONS.has(c));
      if (validCols.length === 0) {
        throw new Error("Select at least one collection to merge from staging.");
      }
      for (const col of validCols) {
        const key = col;
        const liveArr = Array.isArray(currentDb[key]) ? currentDb[key] : [];
        const stagArr = Array.isArray(stagedDb[key]) ? stagedDb[key] : [];
        const existingIds = new Set(liveArr.filter((i) => i?.id).map((i) => String(i.id)));
        const restoredMissing = stagArr.filter((i) => i?.id && !existingIds.has(String(i.id)));
        currentDb[key] = [...restoredMissing, ...liveArr];
      }
      mergedCollections = validCols;
    } else {
      const preservedBackups = currentDb.backups;
      const preservedSessions = currentDb.sessions;
      const preservedImmutable = currentDb.immutableAuditLogs;
      const preservedStaging = currentDb.stagingRestores;
      const preservedAlerts = currentDb.healthAlerts;
      const preservedIdempotency = currentDb.processedIdempotencyKeys;
      const preservedSchedule = currentDb.backupSchedule;
      const preservedVersion = currentDb.syncMeta?.dbVersion || 1;
      for (const k of Object.keys(currentDb)) {
        delete currentDb[k];
      }
      Object.assign(currentDb, stagedDb);
      currentDb.backups = preservedBackups;
      currentDb.sessions = preservedSessions;
      currentDb.immutableAuditLogs = preservedImmutable;
      currentDb.stagingRestores = preservedStaging;
      currentDb.healthAlerts = preservedAlerts;
      currentDb.processedIdempotencyKeys = preservedIdempotency;
      currentDb.backupSchedule = preservedSchedule;
      ensureDataProtectionState(currentDb);
      currentDb.syncMeta.dbVersion = preservedVersion + 1;
      mergedCollections = ["ALL"];
    }
    const updatedSession = currentDb.stagingRestores.find((s) => s.id === params.stagingId);
    if (updatedSession) {
      updatedSession.status = "Applied";
      updatedSession.appliedByName = params.actor.name;
      updatedSession.appliedAt = nowIso;
    }
    deleteStagingSnapshotFile(session.filename);
    restoredRef = session.stagingRef;
    recordSecurityAudit(currentDb, {
      actorStaffId: params.actor.id,
      actorName: params.actor.name,
      actorRole: params.actor.role,
      branchId: params.actor.branchId || "br_vi",
      action: `Staged Recovery Applied (${params.mode === "selective" ? "Selective Merge" : "Controlled Full Restore"})`,
      resourceType: "StagingRestore",
      resourceId: session.stagingRef,
      summary: `Applied ${session.stagingRef} from ${session.sourceBackupRef} (Safety: ${safety.backupRef}). Collections: ${mergedCollections.join(", ")}.`
    });
    recordImmutableAudit(currentDb, {
      entityType: "StagingRestore",
      entityId: session.stagingRef,
      action: params.mode === "selective" ? "Selective Merge from Staging" : "Controlled Full Restore from Staging",
      actor: params.actor,
      originalValue: { safetyBackupRef: safety.backupRef },
      modifiedValue: {
        sourceBackupRef: session.sourceBackupRef,
        mode: params.mode,
        mergedCollections
      },
      reason: cleanReason
    });
  });
  return { restoredRef, safetyBackupRef: safety.backupRef, mode: params.mode, mergedCollections };
}
async function restoreEncryptedBackup(backupId, actor) {
  const staged = await stageBackupRestore({
    backupId,
    actor,
    notes: "Staged via administrator recovery workflow"
  });
  const applied = await applyStagingRestore({
    stagingId: staged.id,
    actor,
    mode: "full",
    reason: `Administrator-controlled restore of ${staged.sourceBackupRef} via staging ${staged.stagingRef}`,
    confirmation: "RESTORE-GLADMANN"
  });
  return { restoredRef: applied.restoredRef, safetyBackupRef: applied.safetyBackupRef };
}
var backupSchedulerTimer = null;
var SCHEDULER_ACTOR = {
  id: "system_backup_scheduler",
  name: "Automated Backup Scheduler",
  role: "System",
  branchId: "br_vi"
};
function startBackupScheduler() {
  if (backupSchedulerTimer) return;
  const tick = async () => {
    try {
      const db = loadDb();
      ensureDataProtectionState(db);
      const sched = db.backupSchedule;
      if (!sched.enabled) return;
      const nowMs = Date.now();
      const dbDue = !sched.nextScheduledBackupAt || new Date(sched.nextScheduledBackupAt).getTime() <= nowMs;
      if (dbDue) {
        await createEncryptedBackup(
          SCHEDULER_ACTOR,
          "Scheduled automated database, schema & redacted configuration backup",
          { backupType: "database", triggerMode: "Scheduled" }
        );
      }
      const attDue = !sched.nextScheduledAttachmentBackupAt || new Date(sched.nextScheduledAttachmentBackupAt).getTime() <= nowMs;
      if (attDue) {
        await createEncryptedBackup(
          SCHEDULER_ACTOR,
          "Scheduled automated file & attachment backup bundle",
          { backupType: "attachments", triggerMode: "Scheduled" }
        );
      }
    } catch (err) {
      console.error("Automated backup scheduler error:", err);
    }
  };
  backupSchedulerTimer = setInterval(() => {
    void tick();
  }, 5 * 6e4);
  backupSchedulerTimer.unref?.();
}
function touchActiveSession(sessionId, idleMinutes = 30) {
  const db = loadDb();
  const sess = db.sessions.find((s) => s.id === sessionId);
  if (sess && !sess.revoked) {
    const now = Date.now();
    sess.lastActivityAt = new Date(now).toISOString();
    sess.idleExpiresAt = new Date(now + idleMinutes * 6e4).toISOString();
  }
}
function recalculateFolio(db, folioId) {
  const folio = db.folios.find((f) => f.id === folioId);
  if (!folio) return null;
  const entries = db.folioEntries.filter((e) => e.folioId === folioId && e.voidStatus !== "Voided");
  let charges = 0;
  let payments = 0;
  let discounts = 0;
  let adjustments = 0;
  for (const entry of entries) {
    if (entry.entryType === "Charge") charges += entry.amountNgn;
    else if (entry.entryType === "Payment") payments += entry.amountNgn;
    else if (entry.entryType === "Discount") discounts += entry.amountNgn;
    else if (entry.entryType === "Adjustment") adjustments += entry.amountNgn;
    else if (entry.entryType === "Refund") payments -= entry.amountNgn;
  }
  folio.totalChargesNgn = Math.round(charges);
  folio.totalPaymentsNgn = Math.round(payments);
  folio.totalDiscountsNgn = Math.round(discounts);
  folio.totalAdjustmentsNgn = Math.round(adjustments);
  folio.balanceNgn = Math.round(charges + adjustments - discounts - payments);
  return folio;
}
function getPublicCatalog() {
  const db = loadDb();
  const activeBranches = db.branches.filter((b) => b.active);
  const availabilitySummary = db.categories.map((cat) => {
    const catRooms = db.rooms.filter((r) => r.categoryId === cat.id);
    const availableNow = catRooms.filter((r) => r.status === "Available" || r.status === "Inspected").length;
    return {
      categoryId: cat.id,
      totalRooms: catRooms.length,
      availableNow
    };
  });
  return {
    hotelName: "Gladmann Hotel",
    timezone: HOTEL_TIMEZONE,
    currency: HOTEL_CURRENCY,
    branches: activeBranches.map((b) => ({ id: b.id, code: b.code, name: b.name, city: b.city })),
    categories: db.categories,
    availabilitySummary,
    menuHighlights: db.menuItems.filter((m) => m.active).slice(0, 6)
  };
}
function getAllowedBranchIdsForUser(db, viewer) {
  if (!viewer) return null;
  if (viewer.role === "Super Administrator" || viewer.role === "Auditor") {
    return null;
  }
  if (viewer.role === "Managing Director" || viewer.role === "General Manager" || viewer.role === "Operations Manager") {
    const ids = viewer.assignedBranchIds && viewer.assignedBranchIds.length > 0 ? viewer.assignedBranchIds : [viewer.branchId || "br_vi"];
    const activeIds = ids.filter(
      (id) => db.branches.some((b) => b.id === id && b.active !== false)
    );
    return new Set(activeIds);
  }
  if (viewer.role === "Supervisor") {
    return /* @__PURE__ */ new Set([viewer.branchId || "br_vi"]);
  }
  return /* @__PURE__ */ new Set([viewer.branchId || "br_vi"]);
}
function getManagementSnapshot(viewer) {
  const db = loadDb();
  const allowedBranches = getAllowedBranchIdsForUser(db, viewer);
  const inBranch = (arr) => {
    if (!allowedBranches) return arr;
    return arr.filter((item) => allowedBranches.has(item.branchId || "br_vi"));
  };
  const canViewSecurityAdmin = !viewer || viewer.role === "Super Administrator" || viewer.role === "Auditor";
  const canViewOwnSessions = Boolean(viewer);
  const canSeeMaskedReservation = (res) => ({
    ...res,
    idNumberEncrypted: void 0,
    idNumber: res.idNumber || maskSensitive(decryptSensitive(res.idNumberEncrypted))
  });
  const filterNotificationsForViewer = (list) => {
    if (!viewer) return [];
    return inBranch(list).filter((n) => {
      if (viewer.role === "Super Administrator") return true;
      return n.targetRoles.includes(viewer.role);
    });
  };
  const branchFiltered = {
    branches: allowedBranches ? db.branches.filter((b) => allowedBranches.has(b.id)) : db.branches,
    branchTransfers: !allowedBranches || viewer?.role === "Super Administrator" || viewer?.role === "Auditor" || viewer?.role === "Supervisor" ? db.branchTransfers : db.branchTransfers.filter(
      (t) => allowedBranches.has(t.fromBranchId) || allowedBranches.has(t.toBranchId)
    ),
    executiveReviews: allowedBranches ? db.executiveReviews.filter((r) => allowedBranches.has(r.branchId)) : db.executiveReviews,
    categories: db.categories,
    rooms: inBranch(db.rooms),
    reservations: inBranch(db.reservations).map(canSeeMaskedReservation),
    roomChanges: inBranch(db.roomChanges || []),
    folios: inBranch(db.folios),
    folioEntries: inBranch(db.folioEntries),
    pendingFolioCharges: inBranch(db.pendingFolioCharges || []),
    corporateAccounts: inBranch(db.corporateAccounts || []),
    corporatePayments: inBranch(db.corporatePayments || []),
    halls: inBranch(db.halls || []),
    eventBookings: inBranch(db.eventBookings || []),
    menuItems: db.menuItems,
    posOrders: inBranch(db.posOrders),
    laundryServices: db.laundryServices,
    laundryOrders: inBranch(db.laundryOrders),
    inventoryItems: inBranch(db.inventoryItems),
    stockRequisitions: inBranch(db.stockRequisitions),
    damagedStockReports: inBranch(db.damagedStockReports || []),
    marketLists: inBranch(db.marketLists || []),
    purchaseCommitments: inBranch(db.purchaseCommitments),
    purchaseRequests: inBranch(db.purchaseRequests || []),
    goodsReceivedNotes: inBranch(db.goodsReceivedNotes || []),
    inventoryMovements: inBranch(db.inventoryMovements),
    utilityLogs: inBranch(db.utilityLogs || []),
    generators: inBranch(db.generators || []),
    fuelLedger: inBranch(db.fuelLedger || []),
    centralFuelTankLiters: db.centralFuelTankLiters ?? 0,
    maintenanceRepairs: inBranch(db.maintenanceRepairs || []),
    maintenancePurchaseRequests: inBranch(db.maintenancePurchaseRequests || []),
    maintenanceStoreItems: inBranch(db.maintenanceStoreItems || []),
    maintenanceStoreMovements: inBranch(db.maintenanceStoreMovements || []),
    housekeepingInventoryItems: inBranch(db.housekeepingInventoryItems || []),
    housekeepingWriteOffs: inBranch(db.housekeepingWriteOffs || []),
    departmentAttachments: !viewer || viewer.role === "Super Administrator" || viewer.role === "Managing Director" || viewer.role === "General Manager" || viewer.role === "Operations Manager" || viewer.role === "Auditor" || viewer.role === "Administrator" || viewer.role === "Supervisor" && viewer.supervisorUnit === "Finance & Accounts" ? inBranch(db.departmentAttachments || []) : [],
    ledgerTransactions: inBranch(db.ledgerTransactions),
    expenses: inBranch(db.expenses),
    approvals: inBranch(db.approvals),
    shiftReports: inBranch(db.shiftReports),
    shiftLogs: inBranch(db.shiftLogs || []),
    shiftHandovers: inBranch(db.shiftHandovers || []),
    auditFindings: inBranch(db.auditFindings || []),
    posTerminals: inBranch(db.posTerminals || []),
    posCatalogLogs: db.posCatalogLogs || [],
    voidRequests: inBranch(db.voidRequests || []),
    recipeCostings: db.recipeCostings || [],
    // RFID Keycard Control strictly restricted to ICT alone
    rfidCards: !viewer || viewer.role === "ICT" ? inBranch(db.rfidCards) : [],
    rfidAccessLogs: !viewer || viewer.role === "ICT" ? inBranch(db.rfidAccessLogs) : [],
    activityLogs: inBranch(db.activityLogs),
    notifications: filterNotificationsForViewer(db.notifications || []),
    staffUsers: viewer?.role === "Super Administrator" || viewer?.role === "Supervisor" ? db.staff.map(sanitizeStaffUser) : viewer?.role === "ICT" ? db.staff.filter((s) => (s.branchId || "br_vi") === (viewer.branchId || "br_vi")).map(sanitizeStaffUser) : db.staff.filter((s) => !allowedBranches || allowedBranches.has(s.branchId || "br_vi")).map(sanitizeStaffUser),
    sessions: canViewSecurityAdmin ? db.sessions : canViewOwnSessions && viewer ? db.sessions.filter((s) => s.staffId === viewer.id) : [],
    loginAttempts: canViewSecurityAdmin ? db.loginAttempts : [],
    securityAuditTrails: canViewSecurityAdmin ? db.securityAuditTrails : viewer?.role === "Managing Director" || viewer?.role === "General Manager" ? db.securityAuditTrails.filter((t) => !allowedBranches || allowedBranches.has(t.branchId)) : [],
    backups: viewer?.role === "Super Administrator" ? db.backups : [],
    securityPolicy: db.securityPolicy,
    integrationStatus: {
      firebaseConfigured: false,
      storageMode: "Node.js Atomic JSON Ledger + AES-256-GCM Encrypted Vault",
      timezone: HOTEL_TIMEZONE,
      currency: HOTEL_CURRENCY,
      encryptionAlgorithm: "AES-256-GCM + scrypt + RFC-6238 TOTP"
    }
  };
  if (viewer && isLaundryReceptionist(viewer)) {
    return {
      ...branchFiltered,
      categories: [],
      rooms: branchFiltered.rooms.filter((r) => r.status === "Occupied" && Boolean(r.activeFolioId)),
      reservations: [],
      roomChanges: [],
      folios: branchFiltered.folios.filter((f) => f.status === "Open"),
      folioEntries: [],
      pendingFolioCharges: [],
      corporateAccounts: [],
      corporatePayments: [],
      halls: [],
      eventBookings: [],
      menuItems: [],
      posOrders: [],
      inventoryItems: [],
      stockRequisitions: [],
      damagedStockReports: [],
      marketLists: [],
      purchaseCommitments: [],
      purchaseRequests: [],
      goodsReceivedNotes: [],
      inventoryMovements: [],
      utilityLogs: [],
      maintenanceRepairs: [],
      maintenancePurchaseRequests: [],
      departmentAttachments: [],
      recipeCostings: [],
      rfidCards: [],
      rfidAccessLogs: [],
      ledgerTransactions: branchFiltered.ledgerTransactions.filter(
        (tx) => tx.department === "Laundry"
      ),
      expenses: [],
      approvals: [],
      shiftReports: branchFiltered.shiftReports.filter((sh) => sh.department === "Laundry"),
      shiftLogs: branchFiltered.shiftLogs.filter((sl) => sl.unit === "Laundry Desk"),
      shiftHandovers: branchFiltered.shiftHandovers.filter(
        (hv) => hv.moduleScope === "POS" && hv.unit === "Laundry Desk"
      ),
      auditFindings: [],
      posTerminals: branchFiltered.posTerminals.filter((t) => t.salesPoint === "Laundry Desk"),
      posCatalogLogs: [],
      voidRequests: branchFiltered.voidRequests.filter((vr) => vr.department === "Laundry"),
      activityLogs: branchFiltered.activityLogs.filter((a) => a.department === "Laundry")
    };
  }
  if (viewer?.role === "Receptionist") {
    return {
      ...branchFiltered,
      laundryServices: [],
      laundryOrders: [],
      inventoryItems: [],
      stockRequisitions: [],
      damagedStockReports: [],
      marketLists: [],
      purchaseCommitments: [],
      purchaseRequests: [],
      goodsReceivedNotes: [],
      inventoryMovements: [],
      utilityLogs: [],
      maintenanceRepairs: [],
      maintenancePurchaseRequests: [],
      departmentAttachments: [],
      recipeCostings: [],
      rfidCards: [],
      rfidAccessLogs: [],
      shiftLogs: branchFiltered.shiftLogs.filter(
        (sl) => sl.unit === "Front Desk" || sl.unit === "Finance & Accounts"
      ),
      shiftHandovers: branchFiltered.shiftHandovers.filter(
        (hv) => hv.unit === "Front Desk" || hv.unit === "Finance & Accounts"
      )
    };
  }
  if (viewer?.role === "Waiter") {
    const waiterDept = getWaiterDepartment(viewer);
    const allowedPoints = getWaiterAllowedSalesPoints(viewer);
    const allowedUnits = getWaiterAllowedUnits(viewer);
    return {
      ...branchFiltered,
      categories: [],
      rooms: branchFiltered.rooms.filter((r) => r.status === "Occupied" && Boolean(r.activeFolioId)),
      reservations: [],
      roomChanges: [],
      folios: branchFiltered.folios.filter((f) => f.status === "Open"),
      folioEntries: [],
      pendingFolioCharges: [],
      corporateAccounts: [],
      corporatePayments: [],
      halls: [],
      eventBookings: [],
      menuItems: branchFiltered.menuItems.filter((m) => allowedPoints.includes(m.salesPoint)),
      posOrders: branchFiltered.posOrders.filter(
        (o) => o.department === waiterDept && allowedPoints.includes(o.salesPoint)
      ),
      laundryServices: [],
      laundryOrders: [],
      inventoryItems: branchFiltered.inventoryItems.filter((item) => item.department === waiterDept),
      stockRequisitions: branchFiltered.stockRequisitions.filter(
        (req) => req.department === waiterDept
      ),
      damagedStockReports: branchFiltered.damagedStockReports.filter(
        (d) => d.department === waiterDept
      ),
      marketLists: [],
      purchaseCommitments: [],
      purchaseRequests: branchFiltered.purchaseRequests.filter(
        (pr) => pr.department === waiterDept
      ),
      goodsReceivedNotes: [],
      inventoryMovements: branchFiltered.inventoryMovements.filter(
        (mv) => mv.department === waiterDept
      ),
      utilityLogs: [],
      maintenanceRepairs: [],
      maintenancePurchaseRequests: [],
      departmentAttachments: [],
      recipeCostings: [],
      rfidCards: [],
      rfidAccessLogs: [],
      ledgerTransactions: branchFiltered.ledgerTransactions.filter(
        (tx) => tx.department === waiterDept
      ),
      expenses: [],
      approvals: [],
      shiftReports: branchFiltered.shiftReports.filter((sh) => sh.department === waiterDept),
      shiftLogs: branchFiltered.shiftLogs.filter((sl) => allowedUnits.includes(sl.unit)),
      shiftHandovers: branchFiltered.shiftHandovers.filter(
        (hv) => hv.moduleScope === "POS" && allowedUnits.includes(hv.unit)
      ),
      auditFindings: [],
      posTerminals: branchFiltered.posTerminals.filter((t) => allowedPoints.includes(t.salesPoint)),
      posCatalogLogs: [],
      voidRequests: branchFiltered.voidRequests.filter(
        (vr) => vr.department === waiterDept && vr.salesPoint !== "Central Store" && allowedPoints.includes(vr.salesPoint)
      ),
      activityLogs: branchFiltered.activityLogs.filter((a) => a.department === waiterDept)
    };
  }
  if (!viewer || viewer.role !== "Supervisor") {
    return branchFiltered;
  }
  const scope = getSupervisorScope(viewer.supervisorUnit);
  const hasDept = (dept) => scope.departments.includes(dept);
  const hasInvDept = (dept) => scope.canAccessCentralStoreAll || scope.inventoryDepartments.includes(dept);
  const hasSalesPoint = (sp) => scope.salesPoints.includes(sp);
  const isFrontDeskSup = scope.unit === "Front Desk & Rooms";
  const isPosSup = scope.unit === "Restaurant & Bar POS";
  const isLaundrySup = scope.unit === "Laundry Desk";
  const isHousekeepingSup = scope.unit === "Housekeeping";
  const isFinanceSup = scope.unit === "Finance & Accounts";
  const isMaintenanceSup = scope.unit === "Maintenance & Utilities";
  return {
    ...branchFiltered,
    // Supervisors have exclusive branch transfer authority across all branches for staff/guests
    branches: db.branches,
    categories: isFrontDeskSup || isFinanceSup ? branchFiltered.categories : [],
    rooms: isFrontDeskSup || isHousekeepingSup || isFinanceSup ? branchFiltered.rooms : isPosSup || isLaundrySup ? branchFiltered.rooms.filter((r) => r.status === "Occupied" && Boolean(r.activeFolioId)) : [],
    reservations: isFrontDeskSup || isFinanceSup ? branchFiltered.reservations : [],
    roomChanges: isFrontDeskSup || isFinanceSup ? branchFiltered.roomChanges : [],
    folios: isFrontDeskSup || isFinanceSup ? branchFiltered.folios : isPosSup || isLaundrySup ? branchFiltered.folios.filter((f) => f.status === "Open") : [],
    folioEntries: isFrontDeskSup || isFinanceSup ? branchFiltered.folioEntries : [],
    pendingFolioCharges: isFrontDeskSup ? branchFiltered.pendingFolioCharges : [],
    corporateAccounts: isFrontDeskSup || isFinanceSup ? branchFiltered.corporateAccounts : [],
    corporatePayments: isFrontDeskSup || isFinanceSup ? branchFiltered.corporatePayments : [],
    halls: isFrontDeskSup || isFinanceSup ? branchFiltered.halls : [],
    eventBookings: isFrontDeskSup || isFinanceSup ? branchFiltered.eventBookings : [],
    menuItems: isPosSup ? branchFiltered.menuItems : [],
    posOrders: isPosSup || isFinanceSup ? branchFiltered.posOrders : [],
    laundryServices: isLaundrySup ? branchFiltered.laundryServices : [],
    laundryOrders: isLaundrySup || isFinanceSup ? branchFiltered.laundryOrders : [],
    inventoryItems: isFinanceSup ? branchFiltered.inventoryItems : branchFiltered.inventoryItems.filter((item) => hasInvDept(item.department)),
    stockRequisitions: isFinanceSup ? branchFiltered.stockRequisitions : branchFiltered.stockRequisitions.filter((req) => hasInvDept(req.department)),
    damagedStockReports: isFinanceSup ? branchFiltered.damagedStockReports : branchFiltered.damagedStockReports.filter((d) => hasInvDept(d.department)),
    purchaseCommitments: scope.canAccessCentralStoreAll || isFinanceSup ? branchFiltered.purchaseCommitments : branchFiltered.purchaseCommitments.filter((po) => hasDept(po.department)),
    purchaseRequests: scope.canAccessCentralStoreAll || isFinanceSup ? branchFiltered.purchaseRequests : branchFiltered.purchaseRequests.filter((pr) => hasInvDept(pr.department)),
    goodsReceivedNotes: scope.canAccessCentralStoreAll || isFinanceSup ? branchFiltered.goodsReceivedNotes : [],
    inventoryMovements: isFinanceSup ? branchFiltered.inventoryMovements : branchFiltered.inventoryMovements.filter((mv) => hasInvDept(mv.department)),
    utilityLogs: isMaintenanceSup || isFinanceSup ? branchFiltered.utilityLogs : [],
    maintenanceRepairs: isMaintenanceSup || isFinanceSup ? branchFiltered.maintenanceRepairs : [],
    maintenancePurchaseRequests: isMaintenanceSup || isFinanceSup ? branchFiltered.maintenancePurchaseRequests : [],
    departmentAttachments: isFinanceSup ? branchFiltered.departmentAttachments : [],
    ledgerTransactions: isFinanceSup ? branchFiltered.ledgerTransactions : branchFiltered.ledgerTransactions.filter((tx) => hasDept(tx.department)),
    expenses: isFinanceSup ? branchFiltered.expenses : branchFiltered.expenses.filter((exp) => hasDept(exp.department)),
    approvals: isFinanceSup ? branchFiltered.approvals : branchFiltered.approvals.filter((apr) => hasDept(apr.department)),
    shiftReports: isFinanceSup ? branchFiltered.shiftReports : branchFiltered.shiftReports.filter((sh) => hasDept(sh.department)),
    shiftLogs: branchFiltered.shiftLogs.filter((log) => scope.operationalUnits.includes(log.unit)),
    shiftHandovers: isFinanceSup ? branchFiltered.shiftHandovers : branchFiltered.shiftHandovers.filter(
      (hov) => scope.operationalUnits.includes(hov.unit) || hasDept(hov.department)
    ),
    auditFindings: isFinanceSup ? branchFiltered.auditFindings : branchFiltered.auditFindings.filter((af) => hasDept(af.department)),
    posTerminals: isFinanceSup ? branchFiltered.posTerminals : branchFiltered.posTerminals.filter((t) => hasSalesPoint(t.salesPoint)),
    posCatalogLogs: isPosSup ? branchFiltered.posCatalogLogs : [],
    voidRequests: isFinanceSup ? branchFiltered.voidRequests : branchFiltered.voidRequests.filter((vr) => hasDept(vr.department)),
    recipeCostings: isPosSup ? branchFiltered.recipeCostings : [],
    // RFID Keycard Control is strictly removed from Front Desk Supervisor dashboard
    rfidCards: [],
    rfidAccessLogs: [],
    activityLogs: isFinanceSup ? branchFiltered.activityLogs : branchFiltered.activityLogs.filter((al) => hasDept(al.department)),
    staffUsers: branchFiltered.staffUsers.filter(
      (s) => s.id === viewer.id || isStaffInSupervisorScope(s, scope)
    )
  };
}
var sseListeners = /* @__PURE__ */ new Set();
function subscribeSse(listener) {
  sseListeners.add(listener);
  return () => {
    sseListeners.delete(listener);
  };
}
function broadcastStateUpdate(dbVersion) {
  const payload = { updatedAt: (/* @__PURE__ */ new Date()).toISOString(), dbVersion: dbVersion ?? loadDb().syncMeta?.dbVersion ?? 1 };
  for (const listener of sseListeners) {
    try {
      listener("hotel_sync", payload);
    } catch {
    }
  }
}
function broadcastRfidEvent(log) {
  for (const listener of sseListeners) {
    try {
      listener("rfid_access", log);
    } catch {
    }
  }
}

// server/supabaseProvision.ts
import { Client } from "pg";
var ALLOWED_MIME_SET = new Set(ALLOWED_STORAGE_MIMES);
var ALLOWED_DB_HOST_SUFFIXES = [".supabase.co", ".supabase.com", ".supabase.net"];
function validateSupabaseBucketName(raw) {
  const cleaned = String(raw || "").trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(cleaned)) {
    throw new Error(
      "Invalid Supabase bucket name. Use 1\u201363 letters, numbers, hyphens, or underscores."
    );
  }
  return cleaned;
}
function validateSupabaseTableName(raw) {
  const cleaned = String(raw || "").trim();
  if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(cleaned)) {
    throw new Error(
      "Invalid metadata table name. Use 1\u201363 letters, numbers, or underscores starting with a letter."
    );
  }
  return cleaned;
}
function validateSupabaseProjectRef(raw) {
  const cleaned = String(raw || "").trim().toLowerCase();
  if (!/^[a-z0-9]{10,32}$/.test(cleaned)) {
    throw new Error("Invalid Supabase project ref. Expected a 10\u201332 character alphanumeric ID.");
  }
  return cleaned;
}
function validateSupabasePostgresUrl(raw) {
  const value = String(raw || "").trim();
  if (!value) {
    throw new Error("Postgres connection string is empty.");
  }
  if (/[\r\n\0]/.test(value)) {
    throw new Error("Postgres connection string cannot contain newline or null characters.");
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("Invalid Postgres connection string format.");
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error("Postgres connection string must start with postgres:// or postgresql://.");
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || host === "localhost" || host === "127.0.0.1" || host === "::1" || host.startsWith("10.") || host.startsWith("192.168.") || host.startsWith("169.254.") || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) {
    throw new Error("Postgres connection string cannot target a private or loopback address.");
  }
  if (!ALLOWED_DB_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    throw new Error(
      "Postgres connection string must target a Supabase host (*.supabase.co, *.supabase.com, or *.supabase.net)."
    );
  }
  return value;
}
function sanitizeAllowedMimeTypes(mimes) {
  const filtered = Array.from(
    new Set(
      (Array.isArray(mimes) ? mimes : []).map((m) => String(m || "").trim().toLowerCase()).filter((m) => ALLOWED_MIME_SET.has(m))
    )
  );
  return filtered.length > 0 ? filtered : [...ALLOWED_STORAGE_MIMES];
}
function redactSecrets(message, secrets) {
  let out = String(message || "").slice(0, 400);
  out = out.replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, "postgresql://[redacted]");
  for (const secret of secrets) {
    const clean = secret.trim();
    if (clean.length >= 6) {
      out = out.split(clean).join("[redacted]");
    }
  }
  return out;
}
function buildSupabaseStorageProvisionSql(params) {
  const safeBucket = validateSupabaseBucketName(params.bucket);
  const safeTable = validateSupabaseTableName(params.tableName);
  const safeMimes = sanitizeAllowedMimeTypes(params.allowedMimeTypes);
  const safeMaxMb = Math.min(10, Math.max(1, Math.floor(Number(params.maxUploadSizeMb) || 5)));
  const maxBytes = safeMaxMb * 1024 * 1024;
  const isPublic = params.useSignedUrls ? "false" : "true";
  const mimeArrayLiteral = safeMimes.map((m) => `'${m}'`).join(", ");
  const policyBucketSlug = safeBucket.replace(/[^a-zA-Z0-9_]/g, "_");
  return `
-- 1. Create or update Storage bucket (images + text files)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  '${safeBucket}',
  '${safeBucket}',
  ${isPublic},
  ${maxBytes},
  array[${mimeArrayLiteral}]::text[]
)
on conflict (id) do update set
  name = excluded.name,
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- 2. Create metadata table (idempotent)
create extension if not exists pgcrypto;

create table if not exists public.${safeTable} (
  id uuid primary key default gen_random_uuid(),
  file_url text not null,
  storage_path text not null unique,
  branch_id text not null,
  caption text not null default '',
  file_name text not null,
  mime_type text not null,
  file_size_bytes integer not null,
  department text,
  uploaded_by_staff_id text,
  uploaded_by_name text,
  created_at timestamptz not null default now()
);

-- Upgrade existing tables safely (ensure missing columns & remove legacy image-only check constraint)
alter table public.${safeTable}
  add column if not exists department text,
  add column if not exists uploaded_by_staff_id text,
  add column if not exists uploaded_by_name text;

alter table public.${safeTable}
  drop constraint if exists ${safeTable}_mime_type_check,
  drop constraint if exists ${safeTable}_file_size_bytes_check;

alter table public.${safeTable}
  add constraint ${safeTable}_mime_type_check
    check (mime_type in (${mimeArrayLiteral})),
  add constraint ${safeTable}_file_size_bytes_check
    check (file_size_bytes > 0 and file_size_bytes <= ${maxBytes});

create index if not exists idx_${safeTable}_branch_created
  on public.${safeTable} (branch_id, created_at desc);

-- 3. Schema & table grants for Supabase URL + Anon Key runtime
grant usage on schema public to anon, authenticated;
grant select, insert, delete on table public.${safeTable} to anon, authenticated;

-- 4. Table RLS policies (anon + authenticated)
alter table public.${safeTable} enable row level security;

drop policy if exists "Authenticated users can read ${safeTable}" on public.${safeTable};
drop policy if exists "Authenticated users can insert ${safeTable}" on public.${safeTable};
drop policy if exists "hms_${safeTable}_select" on public.${safeTable};
create policy "hms_${safeTable}_select"
  on public.${safeTable} for select
  to anon, authenticated
  using (true);

drop policy if exists "hms_${safeTable}_insert" on public.${safeTable};
create policy "hms_${safeTable}_insert"
  on public.${safeTable} for insert
  to anon, authenticated
  with check (
    mime_type in (${mimeArrayLiteral})
    and file_size_bytes > 0
    and file_size_bytes <= ${maxBytes}
  );

drop policy if exists "hms_${safeTable}_delete" on public.${safeTable};
create policy "hms_${safeTable}_delete"
  on public.${safeTable} for delete
  to anon, authenticated
  using (true);

-- 5. Storage bucket RLS policies (anon + authenticated)
drop policy if exists "Authenticated users can upload department photos" on storage.objects;
drop policy if exists "Public read access for department photos" on storage.objects;
drop policy if exists "hms_${policyBucketSlug}_read" on storage.objects;
create policy "hms_${policyBucketSlug}_read"
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = '${safeBucket}');

drop policy if exists "hms_${policyBucketSlug}_insert" on storage.objects;
create policy "hms_${policyBucketSlug}_insert"
  on storage.objects for insert
  to anon, authenticated
  with check (bucket_id = '${safeBucket}');

drop policy if exists "hms_${policyBucketSlug}_update" on storage.objects;
create policy "hms_${policyBucketSlug}_update"
  on storage.objects for update
  to anon, authenticated
  using (bucket_id = '${safeBucket}')
  with check (bucket_id = '${safeBucket}');

drop policy if exists "hms_${policyBucketSlug}_delete" on storage.objects;
create policy "hms_${policyBucketSlug}_delete"
  on storage.objects for delete
  to anon, authenticated
  using (bucket_id = '${safeBucket}');

-- 6. Reload PostgREST schema cache so API probes succeed immediately
notify pgrst, 'reload schema';
`.trim();
}
async function runViaManagementApi(params) {
  const safeRef = validateSupabaseProjectRef(params.projectRef);
  const endpoint = `https://api.supabase.com/v1/projects/${safeRef}/database/query`;
  const response = await fetch(endpoint, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(15e3),
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify({ query: params.sql })
  });
  if (!response.ok) {
    let detail = `HTTP ${response.status}`;
    try {
      const body = await response.json();
      if (body?.message) detail = `${detail}: ${body.message}`;
      else if (body?.error) detail = `${detail}: ${body.error}`;
    } catch {
    }
    throw new Error(detail);
  }
}
async function runViaPostgres(params) {
  const safeUrl = validateSupabasePostgresUrl(params.databaseUrl);
  const client = new Client({
    connectionString: safeUrl,
    connectionTimeoutMillis: 1e4,
    query_timeout: 15e3,
    statement_timeout: 15e3,
    ssl: { rejectUnauthorized: true }
  });
  try {
    await client.connect();
    await client.query(params.sql);
  } finally {
    await client.end().catch(() => void 0);
  }
}
async function verifyProvisionedResources(bucket, tableName) {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return {
      ran: false,
      ok: false,
      storageOk: false,
      storageMessage: "SUPABASE_URL and SUPABASE_ANON_KEY are required for live verification.",
      tableOk: false,
      tableMessage: "Verification skipped."
    };
  }
  let storageOk = false;
  let storageMessage = "";
  let tableOk = false;
  let tableMessage = "";
  try {
    const { error } = await supabase.storage.from(bucket).list("", { limit: 1 });
    if (error) {
      storageMessage = error.message;
    } else {
      storageOk = true;
      storageMessage = `Bucket "${bucket}" reachable.`;
    }
  } catch (err) {
    storageMessage = err instanceof Error ? err.message : "Bucket verification failed.";
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const { error } = await supabase.from(tableName).select("id").limit(1);
      if (!error) {
        tableOk = true;
        tableMessage = `Table "${tableName}" reachable.`;
        break;
      }
      tableMessage = error.message;
      if (attempt === 0 && /schema cache/i.test(error.message)) {
        await new Promise((resolve) => setTimeout(resolve, 1200));
        continue;
      }
      break;
    } catch (err) {
      tableMessage = err instanceof Error ? err.message : "Table verification failed.";
      break;
    }
  }
  return {
    ran: true,
    ok: storageOk && tableOk,
    storageOk,
    storageMessage,
    tableOk,
    tableMessage
  };
}
async function provisionSupabaseStorage(params) {
  const cfg = getSupabaseConfig();
  const safeBucket = validateSupabaseBucketName(params.bucket || cfg.bucket);
  const safeTable = validateSupabaseTableName(params.tableName || cfg.tableName);
  const safeMimes = sanitizeAllowedMimeTypes(params.allowedMimeTypes);
  const safeMaxMb = Math.min(10, Math.max(1, Math.floor(Number(params.maxUploadSizeMb) || 5)));
  const useSignedUrls = Boolean(params.useSignedUrls);
  const mode = params.mode || "auto";
  const resolvedProjectRefRaw = (params.projectRef || cfg.projectRef || "").trim();
  const safeProjectRef = resolvedProjectRefRaw ? validateSupabaseProjectRef(resolvedProjectRefRaw) : null;
  const accessToken = (params.transientAccessToken || getRuntimeEnv("SUPABASE_ACCESS_TOKEN") || "").trim();
  const databaseUrl = (params.transientDatabaseUrl || getRuntimeEnv("SUPABASE_DATABASE_URL") || "").trim();
  if (accessToken && /[\r\n\0]/.test(accessToken)) {
    throw new Error("Supabase Personal Access Token cannot contain newline or null characters.");
  }
  if (accessToken.length > 512) {
    throw new Error("Supabase Personal Access Token exceeds maximum length.");
  }
  const sql = buildSupabaseStorageProvisionSql({
    bucket: safeBucket,
    tableName: safeTable,
    allowedMimeTypes: safeMimes,
    maxUploadSizeMb: safeMaxMb,
    useSignedUrls
  });
  const secretsToRedact = [accessToken, databaseUrl];
  const steps = [];
  let methodUsed = null;
  const shouldTryMgmt = mode === "auto" || mode === "management-api";
  const shouldTryPg = mode === "auto" || mode === "postgres";
  if (shouldTryMgmt) {
    if (!accessToken) {
      steps.push({
        method: "management-api",
        status: "skipped",
        message: "No SUPABASE_ACCESS_TOKEN provided or stored."
      });
    } else if (!safeProjectRef) {
      steps.push({
        method: "management-api",
        status: "skipped",
        message: "No Supabase Project Ref detected. Set SUPABASE_URL or SUPABASE_PROJECT_REF."
      });
    } else {
      try {
        await runViaManagementApi({
          projectRef: safeProjectRef,
          accessToken,
          sql
        });
        methodUsed = "management-api";
        steps.push({
          method: "management-api",
          status: "ok",
          message: `Provisioned bucket "${safeBucket}", table "public.${safeTable}", and RLS policies via Supabase Management API.`
        });
      } catch (err) {
        steps.push({
          method: "management-api",
          status: "failed",
          message: redactSecrets(
            err instanceof Error ? err.message : "Management API request failed.",
            secretsToRedact
          )
        });
      }
    }
  }
  if (!methodUsed && shouldTryPg) {
    if (!databaseUrl) {
      steps.push({
        method: "postgres",
        status: "skipped",
        message: "No SUPABASE_DATABASE_URL provided or stored."
      });
    } else {
      try {
        await runViaPostgres({ databaseUrl, sql });
        methodUsed = "postgres";
        steps.push({
          method: "postgres",
          status: "ok",
          message: `Provisioned bucket "${safeBucket}", table "public.${safeTable}", and RLS policies via direct Postgres connection.`
        });
      } catch (err) {
        steps.push({
          method: "postgres",
          status: "failed",
          message: redactSecrets(
            err instanceof Error ? err.message : "Direct Postgres setup failed.",
            secretsToRedact
          )
        });
      }
    }
  }
  if (!methodUsed) {
    const failed = steps.filter((s) => s.status === "failed");
    const message2 = failed.length > 0 ? `Automatic Supabase setup failed (${failed.map((f) => `${f.method}: ${f.message}`).join(" | ")}).` : "Add a Supabase Personal Access Token (SUPABASE_ACCESS_TOKEN) or Postgres Database URL (SUPABASE_DATABASE_URL) in the Encrypted Vault or the one-time setup fields.";
    return {
      ok: false,
      methodUsed: null,
      bucket: safeBucket,
      tableName: safeTable,
      projectRef: safeProjectRef,
      enabledMimeTypes: safeMimes,
      maxUploadSizeMb: safeMaxMb,
      useSignedUrls,
      steps,
      verification: {
        ran: false,
        ok: false,
        storageOk: false,
        storageMessage: "",
        tableOk: false,
        tableMessage: ""
      },
      message: message2
    };
  }
  const verification = await verifyProvisionedResources(safeBucket, safeTable);
  const message = verification.ok ? `Supabase Storage "${safeBucket}" and table "public.${safeTable}" are configured and verified via ${methodUsed === "management-api" ? "Management API" : "Postgres"}.` : `SQL completed via ${methodUsed === "management-api" ? "Management API" : "Postgres"}, but live verification reported a warning. Give PostgREST a moment and click Test Storage Connection.`;
  return {
    ok: true,
    methodUsed,
    bucket: safeBucket,
    tableName: safeTable,
    projectRef: safeProjectRef,
    enabledMimeTypes: safeMimes,
    maxUploadSizeMb: safeMaxMb,
    useSignedUrls,
    steps,
    verification,
    message
  };
}

// server/supabaseUpload.ts
import crypto5 from "node:crypto";
var IMAGE_MIME_TYPES = /* @__PURE__ */ new Set([
  "image/jpeg",
  "image/png",
  "image/webp"
]);
var TEXT_MIME_TYPES = /* @__PURE__ */ new Set([
  "text/plain",
  "text/csv",
  "text/markdown",
  "application/json"
]);
var ALLOWED_MIME_TYPES = /* @__PURE__ */ new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "text/plain",
  "text/csv",
  "text/markdown",
  "application/json"
]);
var EXTENSION_TO_TEXT_MIME = {
  ".txt": "text/plain",
  ".log": "text/plain",
  ".csv": "text/csv",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".json": "application/json"
};
var ALLOWED_EXTENSIONS = /* @__PURE__ */ new Set([
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".txt",
  ".log",
  ".csv",
  ".md",
  ".markdown",
  ".json"
]);
var MIME_TO_EXTENSION = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "text/plain": ".txt",
  "text/csv": ".csv",
  "text/markdown": ".md",
  "application/json": ".json"
};
var DEFAULT_MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
var ABSOLUTE_MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
var DEFAULT_SIGNED_URL_SECONDS = 3600;
var MIN_SIGNED_URL_SECONDS = 60;
var MAX_SIGNED_URL_SECONDS = 86400;
function sanitizeCaption(value, maxLength = 300) {
  return String(value || "").replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLength);
}
function sanitizeBranchSegment(branchId) {
  const cleaned = String(branchId || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-").replace(/-+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
  if (!cleaned) {
    throw new Error("A valid branchId is required before uploading.");
  }
  return cleaned;
}
function sanitizeUploadFileName(rawName, mimeType) {
  const canonicalExt = MIME_TO_EXTENSION[mimeType];
  const fallbackBase = TEXT_MIME_TYPES.has(mimeType) ? "document" : "photo";
  const leaf = String(rawName || fallbackBase).replace(/[\u0000-\u001F\u007F]/g, "").split(/[/\\]/).pop() || fallbackBase;
  const withoutExt = leaf.replace(/\.[^.]*$/, "");
  const safeBase = withoutExt.normalize("NFKD").replace(/[\u0300-\u036F]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return `${safeBase || fallbackBase}${canonicalExt}`;
}
function detectImageMagicMimeType(buffer) {
  if (buffer.length < 3) return null;
  if (buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) {
    return "image/jpeg";
  }
  if (buffer.length >= 8 && buffer[0] === 137 && buffer[1] === 80 && buffer[2] === 78 && buffer[3] === 71 && buffer[4] === 13 && buffer[5] === 10 && buffer[6] === 26 && buffer[7] === 10) {
    return "image/png";
  }
  if (buffer.length >= 12 && buffer[0] === 82 && buffer[1] === 73 && buffer[2] === 70 && buffer[3] === 70 && buffer[8] === 87 && buffer[9] === 69 && buffer[10] === 66 && buffer[11] === 80) {
    return "image/webp";
  }
  return null;
}
function isSafeUtf8TextBuffer(buffer) {
  if (buffer.includes(0)) return false;
  if (buffer.length >= 2 && buffer[0] === 77 && buffer[1] === 90) return false;
  if (buffer.length >= 4 && buffer[0] === 127 && buffer[1] === 69 && buffer[2] === 76 && buffer[3] === 70) {
    return false;
  }
  if (buffer.length >= 4 && buffer[0] === 80 && buffer[1] === 75 && buffer[2] === 3 && buffer[3] === 4) {
    return false;
  }
  if (detectImageMagicMimeType(buffer)) return false;
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    decoder.decode(buffer);
    return true;
  } catch {
    return false;
  }
}
function normalizeDeclaredMime(rawMime, ext) {
  const lower = rawMime.trim().toLowerCase();
  if (lower === "image/jpg") return "image/jpeg";
  if (lower === "text/x-markdown") return "text/markdown";
  if (lower === "application/csv" || lower === "text/comma-separated-values") return "text/csv";
  if (!lower || lower === "application/octet-stream") {
    if (ext && EXTENSION_TO_TEXT_MIME[ext]) return EXTENSION_TO_TEXT_MIME[ext];
  }
  if (lower === "text/plain" && (ext === ".md" || ext === ".markdown" || ext === ".csv" || ext === ".json")) {
    return EXTENSION_TO_TEXT_MIME[ext];
  }
  return lower;
}
function validateAndDecodeUploadFile(input, maxSizeBytes = DEFAULT_MAX_UPLOAD_BYTES, policyAllowedMimes) {
  const effectiveMaxBytes = Math.min(
    ABSOLUTE_MAX_UPLOAD_BYTES,
    Math.max(1024, Math.floor(maxSizeBytes))
  );
  const lowerName = String(input.fileName || "").toLowerCase();
  const dotIdx = lowerName.lastIndexOf(".");
  const ext = dotIdx >= 0 ? lowerName.slice(dotIdx) : "";
  if (ext && !ALLOWED_EXTENSIONS.has(ext)) {
    throw new Error(
      `Unsupported file extension "${ext}". Use images (.jpg, .png, .webp) or text files (.txt, .csv, .md, .json).`
    );
  }
  const rawDataUrl = typeof input.dataUrl === "string" ? input.dataUrl.trim() : "";
  const rawBase64 = typeof input.base64 === "string" ? input.base64.trim() : "";
  let declaredMime = String(input.mimeType || "").trim().toLowerCase();
  let encodedPayload = rawBase64;
  if (rawDataUrl) {
    const match = /^data:([^;,]+)(?:;[^;,]+)*;base64,([A-Za-z0-9+/=\s]+)$/i.exec(rawDataUrl);
    if (!match) {
      throw new Error("Invalid file dataUrl format. Expected a base64-encoded data URL.");
    }
    declaredMime = match[1].toLowerCase();
    encodedPayload = match[2];
  }
  declaredMime = normalizeDeclaredMime(declaredMime, ext);
  if (!ALLOWED_MIME_TYPES.has(declaredMime)) {
    throw new Error(
      "Only JPEG, PNG, WebP images and TXT, CSV, Markdown, or JSON text files are permitted."
    );
  }
  const allowedSet = Array.isArray(policyAllowedMimes) && policyAllowedMimes.length > 0 ? new Set(policyAllowedMimes.filter((m) => ALLOWED_MIME_TYPES.has(m))) : ALLOWED_MIME_TYPES;
  const stripped = encodedPayload.replace(/\s+/g, "");
  if (!stripped || !/^[A-Za-z0-9+/]+={0,2}$/.test(stripped)) {
    throw new Error("Uploaded file payload is empty or contains invalid base64 characters.");
  }
  const estimatedBytes = Math.floor(stripped.length * 3 / 4);
  if (estimatedBytes > effectiveMaxBytes * 1.05) {
    throw new Error(
      `File exceeds the ${(effectiveMaxBytes / (1024 * 1024)).toFixed(0)} MB upload limit.`
    );
  }
  const buffer = Buffer.from(stripped, "base64");
  if (buffer.length === 0) {
    throw new Error("Decoded file is empty.");
  }
  if (buffer.length > effectiveMaxBytes) {
    throw new Error(
      `File exceeds the ${(effectiveMaxBytes / (1024 * 1024)).toFixed(0)} MB upload limit.`
    );
  }
  if (IMAGE_MIME_TYPES.has(declaredMime)) {
    const detectedMime = detectImageMagicMimeType(buffer);
    if (!detectedMime) {
      throw new Error("File content does not match a valid JPEG, PNG, or WebP image signature.");
    }
    if (!allowedSet.has(detectedMime)) {
      throw new Error(`Image format "${detectedMime}" is currently disabled in Storage Settings.`);
    }
    return {
      buffer,
      mimeType: detectedMime,
      safeFileName: sanitizeUploadFileName(input.fileName, detectedMime),
      fileKind: "image"
    };
  }
  const textMime = declaredMime;
  if (!allowedSet.has(textMime)) {
    throw new Error(`Text file format "${textMime}" is currently disabled in Storage Settings.`);
  }
  if (!isSafeUtf8TextBuffer(buffer)) {
    throw new Error("File content must be valid plain UTF-8 text with no binary data.");
  }
  if (textMime === "application/json") {
    try {
      JSON.parse(buffer.toString("utf8"));
    } catch {
      throw new Error("Uploaded JSON file contains invalid JSON syntax.");
    }
  }
  return {
    buffer,
    mimeType: textMime,
    safeFileName: sanitizeUploadFileName(input.fileName, textMime),
    fileKind: "text"
  };
}
async function handleSupabaseFileUpload(input, options) {
  const supabase = options?.client ?? requireSupabaseClient();
  const config = getSupabaseConfig();
  const bucket = options?.bucket || config.bucket;
  const tableName = options?.tableName || config.tableName;
  const { buffer, mimeType, safeFileName, fileKind } = validateAndDecodeUploadFile(
    input,
    options?.maxSizeBytes ?? DEFAULT_MAX_UPLOAD_BYTES,
    options?.allowedMimeTypes
  );
  const safeBranch = sanitizeBranchSegment(input.branchId);
  const safeCaption = sanitizeCaption(input.caption, 300);
  const safeDepartment = input.department ? sanitizeCaption(input.department, 80) : "";
  const safeStaffName = input.uploadedByName ? sanitizeCaption(input.uploadedByName, 120) : "";
  const now = /* @__PURE__ */ new Date();
  const year = String(now.getUTCFullYear());
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  const folder = fileKind === "image" ? "images" : "text";
  const storagePath = `${safeBranch}/${folder}/${year}/${month}/${crypto5.randomUUID()}-${safeFileName}`;
  const { error: uploadError } = await supabase.storage.from(bucket).upload(storagePath, buffer, {
    contentType: mimeType,
    cacheControl: "3600",
    upsert: false
  });
  if (uploadError) {
    console.error("Supabase Storage upload error:", uploadError.message);
    throw new Error("Failed to upload file to Supabase Storage.");
  }
  let fileUrl = "";
  if (input.useSignedUrl) {
    const rawExpiry = Number(input.signedUrlExpiresInSeconds ?? DEFAULT_SIGNED_URL_SECONDS);
    const expiresIn = Number.isFinite(rawExpiry) ? Math.min(MAX_SIGNED_URL_SECONDS, Math.max(MIN_SIGNED_URL_SECONDS, Math.floor(rawExpiry))) : DEFAULT_SIGNED_URL_SECONDS;
    const { data: signedData, error: signedError } = await supabase.storage.from(bucket).createSignedUrl(storagePath, expiresIn);
    if (signedError || !signedData?.signedUrl) {
      await supabase.storage.from(bucket).remove([storagePath]).catch(() => void 0);
      console.error("Supabase signed URL error:", signedError?.message);
      throw new Error("File uploaded, but generating a signed access URL failed.");
    }
    fileUrl = signedData.signedUrl;
  } else {
    const { data: publicData } = supabase.storage.from(bucket).getPublicUrl(storagePath);
    fileUrl = publicData?.publicUrl || "";
  }
  if (!fileUrl || !/^https?:\/\//i.test(fileUrl)) {
    await supabase.storage.from(bucket).remove([storagePath]).catch(() => void 0);
    throw new Error("Supabase Storage returned an invalid file URL.");
  }
  const recordPayload = {
    file_url: fileUrl,
    storage_path: storagePath,
    branch_id: safeBranch,
    caption: safeCaption,
    file_name: safeFileName,
    mime_type: mimeType,
    file_size_bytes: buffer.length,
    ...safeDepartment ? { department: safeDepartment } : {},
    ...input.uploadedByStaffId ? { uploaded_by_staff_id: input.uploadedByStaffId } : {},
    ...safeStaffName ? { uploaded_by_name: safeStaffName } : {}
  };
  const { data: inserted, error: insertError } = await supabase.from(tableName).insert(recordPayload).select().single();
  if (insertError) {
    await supabase.storage.from(bucket).remove([storagePath]).catch(() => void 0);
    console.error("Supabase DB insert error:", insertError.message);
    throw new Error("File upload was rolled back because saving the database record failed.");
  }
  return inserted;
}

// server/emailNotifications.ts
import crypto6 from "node:crypto";
var RESET_TOKEN_TTL_HOURS = 24;
var MAX_OUTBOX_ATTEMPTS = 3;
var RETRY_BASE_DELAY_MS = 15e3;
var workerTimer = null;
var workerRunning = false;
function escapeHtml(raw) {
  return String(raw ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function hashPasswordResetToken(rawToken) {
  return crypto6.createHash("sha256").update(String(rawToken || "")).digest("hex");
}
function timingSafeTokenHashEqual(providedRawToken, storedHashHex) {
  const providedHex = hashPasswordResetToken(providedRawToken);
  const a = Buffer.from(providedHex, "hex");
  const b = Buffer.from(storedHashHex || "", "hex");
  if (a.length !== b.length || a.length === 0) return false;
  return crypto6.timingSafeEqual(a, b);
}
function resolveSafeAppOrigin(requestOrigin) {
  const candidates = [getRuntimeEnv("APP_URL"), requestOrigin, `http://127.0.0.1:${process.env.PORT || 3e3}`];
  for (const raw of candidates) {
    if (!raw || raw === "MY_APP_URL") continue;
    try {
      const parsed = new URL(raw.trim());
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return parsed.origin;
      }
    } catch {
    }
  }
  return `http://127.0.0.1:${process.env.PORT || 3e3}`;
}
function createPasswordResetToken(staffId, email) {
  const rawToken = crypto6.randomBytes(32).toString("base64url");
  const now = /* @__PURE__ */ new Date();
  const expiresAt = new Date(now.getTime() + RESET_TOKEN_TTL_HOURS * 36e5).toISOString();
  const record = {
    id: `prt_${now.getTime()}_${crypto6.randomBytes(4).toString("hex")}`,
    staffId,
    email: email.trim().toLowerCase(),
    tokenHash: hashPasswordResetToken(rawToken),
    expiresAt,
    usedAt: null,
    createdAt: now.toISOString()
  };
  return { record, rawToken };
}
function enqueueStaffWelcomeEmail(db, params) {
  if (!Array.isArray(db.passwordResetTokens)) db.passwordResetTokens = [];
  if (!Array.isArray(db.emailOutbox)) db.emailOutbox = [];
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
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
  const job = {
    id: `emj_${Date.now()}_${crypto6.randomBytes(4).toString("hex")}`,
    jobType: "staff_welcome_reset",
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
    status: "Pending",
    attempts: 0,
    maxAttempts: MAX_OUTBOX_ATTEMPTS,
    nextAttemptAt: nowIso,
    lastError: null,
    providerMessageId: null,
    createdAt: nowIso,
    sentAt: null
  };
  db.emailOutbox.unshift(job);
  return job;
}
function buildStaffWelcomeEmail(params) {
  const ttl = params.expiresInHours ?? RESET_TOKEN_TTL_HOURS;
  const safeName = escapeHtml(params.recipientName);
  const safeUsername = params.username ? escapeHtml(params.username) : "";
  const safeCode = escapeHtml(params.staffCode);
  const safeRole = escapeHtml(params.role);
  const safeBranch = escapeHtml(params.branchName);
  const safeLoginUrl = escapeHtml(params.loginUrl);
  const safeResetUrl = escapeHtml(params.resetUrl);
  const subject = `Welcome to Gladmann Hotel HMS \u2014 Set Your Password (${params.staffCode})`;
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
                    ${safeUsername ? `<p style="margin:0 0 6px;"><strong>Sign-In Username:</strong> <span style="font-family:monospace;">${safeUsername}</span></p>` : ""}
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
    "",
    "An administrator has created your account on the Gladmann Hotel Management System (HMS).",
    "For your security, please reset your initial password before signing in.",
    "",
    ...params.username ? [`Sign-In Username: ${params.username}`] : [],
    `Staff Code: ${params.staffCode}`,
    `Role: ${params.role}`,
    `Branch: ${params.branchName}`,
    "",
    `1. Reset your password (single-use link, expires in ${ttl} hours):`,
    params.resetUrl,
    "",
    "2. Sign in at the HMS login page:",
    params.loginUrl,
    "",
    "Security Notice: Never share your password or this link. If you were not expecting this account, contact your Super Administrator immediately."
  ].join("\n");
  return { subject, html, text };
}
async function sendEmailViaProvider(params) {
  const apiKey = getRuntimeEnv("RESEND_API_KEY").trim();
  const from = (getRuntimeEnv("EMAIL_FROM") || "Gladmann Hotel HMS <noreply@gladmannhotel.ng>").trim();
  const replyTo = getRuntimeEnv("EMAIL_REPLY_TO").trim();
  if (!apiKey || apiKey === "REPLACE_WITH_RESEND_API_KEY") {
    return {
      delivered: false,
      skipped: true,
      messageId: "dev-email-skipped",
      error: "RESEND_API_KEY is not configured; email delivery skipped in this environment."
    };
  }
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        from,
        to: [params.to],
        ...replyTo ? { reply_to: replyTo } : {},
        subject: params.subject,
        html: params.html,
        text: params.text
      })
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      return {
        delivered: false,
        error: `Email provider returned HTTP ${res.status}${errText ? `: ${errText.slice(0, 140)}` : ""}`
      };
    }
    const body = await res.json().catch(() => ({}));
    return { delivered: true, messageId: body.id || "resend-ok" };
  } catch (err) {
    return {
      delivered: false,
      error: err instanceof Error ? err.message.slice(0, 180) : "Network error calling email provider."
    };
  }
}
async function processEmailOutboxJob(jobId) {
  const snapshot = getDbSnapshot();
  const job = (snapshot.emailOutbox || []).find((j) => j.id === jobId);
  if (!job || job.status !== "Pending") return;
  const rawToken = job.encryptedResetToken ? decryptSensitive(job.encryptedResetToken) : "";
  if (!rawToken) {
    await withTransaction((db) => {
      const target = (db.emailOutbox || []).find((j) => j.id === jobId);
      if (!target) return;
      target.status = "Failed";
      target.lastError = "Missing reset token payload.";
      delete target.encryptedResetToken;
      const staff = db.staff.find((s) => s.id === target.staffId);
      if (staff) staff.onboardingEmailStatus = "Failed";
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
    resetUrl
  });
  const outcome = await sendEmailViaProvider({
    to: job.recipientEmail,
    subject: email.subject,
    html: email.html,
    text: email.text
  });
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  await withTransaction((db) => {
    const target = (db.emailOutbox || []).find((j) => j.id === jobId);
    if (!target) return;
    target.attempts += 1;
    const staff = db.staff.find((s) => s.id === target.staffId);
    if (outcome.delivered) {
      target.status = "Sent";
      target.sentAt = nowIso;
      target.lastError = null;
      target.providerMessageId = outcome.messageId || null;
      delete target.encryptedResetToken;
      if (staff) staff.onboardingEmailStatus = "Sent";
      recordSecurityAudit(db, {
        actorStaffId: "system_email_worker",
        actorName: "HMS Email Worker",
        actorRole: "System",
        branchId: staff?.branchId || "br_vi",
        action: "Onboarding Email Sent",
        resourceType: "StaffUser",
        resourceId: target.staffCode,
        summary: `Sent welcome & password-reset link email to ${target.recipientEmail} (msgId=${target.providerMessageId}).`
      });
      return;
    }
    if (outcome.skipped) {
      target.status = "Failed";
      target.lastError = outcome.error || "Email provider not configured.";
      delete target.encryptedResetToken;
      if (staff) staff.onboardingEmailStatus = "Skipped";
      return;
    }
    if (target.attempts >= target.maxAttempts) {
      target.status = "Failed";
      target.lastError = outcome.error || "Max retry attempts reached.";
      delete target.encryptedResetToken;
      if (staff) staff.onboardingEmailStatus = "Failed";
      recordSecurityAudit(db, {
        actorStaffId: "system_email_worker",
        actorName: "HMS Email Worker",
        actorRole: "System",
        branchId: staff?.branchId || "br_vi",
        action: "Onboarding Email Failed",
        resourceType: "StaffUser",
        resourceId: target.staffCode,
        summary: `Failed to deliver welcome email to ${target.recipientEmail} after ${target.attempts} attempts.`
      });
    } else {
      const backoffMs = RETRY_BASE_DELAY_MS * Math.pow(3, target.attempts - 1);
      const jitterMs = Math.floor(Math.random() * 2e3);
      target.nextAttemptAt = new Date(now + backoffMs + jitterMs).toISOString();
      target.lastError = outcome.error || "Transient email delivery failure.";
    }
  });
}
async function processDueEmailOutboxJobs() {
  if (workerRunning) return;
  workerRunning = true;
  try {
    const nowMs = Date.now();
    const snapshot = getDbSnapshot();
    const dueIds = (snapshot.emailOutbox || []).filter((j) => j.status === "Pending" && new Date(j.nextAttemptAt).getTime() <= nowMs).slice(0, 10).map((j) => j.id);
    for (const id of dueIds) {
      await processEmailOutboxJob(id);
    }
  } catch (err) {
    console.error("Email outbox worker error:", err);
  } finally {
    workerRunning = false;
  }
}
function scheduleOutboxDispatch(jobId) {
  setImmediate(() => {
    processEmailOutboxJob(jobId).catch((err) => {
      console.error("Async welcome email dispatch error:", err);
    });
  });
}
function startEmailOutboxWorker() {
  if (workerTimer) return;
  workerTimer = setInterval(() => {
    processDueEmailOutboxJobs().catch((err) => {
      console.error("Scheduled email outbox sweep error:", err);
    });
  }, 3e4);
  workerTimer.unref?.();
}

// server/routesModules.ts
var ALL_DEPARTMENTS = [
  "Accommodation",
  "Front Desk",
  "Restaurant",
  "Bar",
  "Laundry",
  "Housekeeping",
  "Inventory",
  "Maintenance",
  "Finance",
  "Events/Hall",
  "Other Services"
];
var MAINTENANCE_STORE_CATEGORIES = [
  "Hardware",
  "Fuel",
  "Gas",
  "Electrical",
  "Plumbing",
  "HVAC & Cooling",
  "Paints & Civil",
  "Tools",
  "Spare Parts",
  "Other"
];
var HOUSEKEEPING_CATEGORIES = [
  "Linen & Bedding",
  "Pillows & Cases",
  "Beds & Mattresses",
  "Furniture & Tables",
  "Towels & Bath",
  "Guest Amenities",
  "Curtains & Decor",
  "Cleaning Supplies"
];
var HOUSEKEEPING_WRITE_OFF_REASONS = [
  "Damaged / Torn",
  "Worn Out",
  "Stained Beyond Recovery",
  "Lost / Missing",
  "Broken Furniture",
  "Expired Amenity"
];
function registerModuleRoutes(router, requireStaff) {
  router.patch(
    "/staff/branches/:id/departments",
    requireStaff(["Super Administrator", "ICT"]),
    async (req, res) => {
      const actor = req.staffUser;
      const targetBranchId = String(req.params.id || "").trim();
      if (actor.role === "ICT" && targetBranchId !== (actor.branchId || "br_vi")) {
        res.status(403).json({
          error: "ICT can only enable or disable departments for their assigned branch."
        });
        return;
      }
      const { department, enabled, reason, enabledDepartments } = req.body ?? {};
      try {
        const branch = await withTransaction((db) => {
          const target = db.branches.find((b) => b.id === targetBranchId);
          if (!target) throw new Error("Branch not found.");
          if (!Array.isArray(target.enabledDepartments)) {
            target.enabledDepartments = [...ALL_DEPARTMENTS];
          }
          if (!target.departmentStatusMeta) {
            target.departmentStatusMeta = {};
          }
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          let summary = "";
          if (department !== void 0) {
            if (!ALL_DEPARTMENTS.includes(department)) {
              throw new Error(`Unknown department "${String(department)}".`);
            }
            const dept = department;
            const turnOn = Boolean(enabled);
            if (turnOn) {
              if (!target.enabledDepartments.includes(dept)) {
                target.enabledDepartments.push(dept);
              }
            } else {
              target.enabledDepartments = target.enabledDepartments.filter((d) => d !== dept);
            }
            target.departmentStatusMeta[dept] = {
              enabled: turnOn,
              updatedByName: actor.name,
              updatedAt: nowIso,
              ...reason ? { reason: sanitizePlainText(reason, 200) } : {}
            };
            summary = `${actor.name} turned ${turnOn ? "ON" : "OFF"} department "${dept}" for ${target.name}${reason ? ` (${sanitizePlainText(reason, 120)})` : ""}.`;
          } else if (Array.isArray(enabledDepartments)) {
            const validList = Array.from(
              new Set(
                enabledDepartments.filter(
                  (d) => ALL_DEPARTMENTS.includes(d)
                )
              )
            );
            target.enabledDepartments = validList;
            for (const dept of ALL_DEPARTMENTS) {
              target.departmentStatusMeta[dept] = {
                enabled: validList.includes(dept),
                updatedByName: actor.name,
                updatedAt: nowIso
              };
            }
            summary = `${actor.name} updated active departments for ${target.name} (${validList.length}/${ALL_DEPARTMENTS.length} enabled).`;
          } else {
            throw new Error("Provide either { department, enabled } or { enabledDepartments }.");
          }
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: target.id,
            action: "Branch Department Toggle Updated",
            resourceType: "HotelBranch",
            resourceId: target.code,
            summary,
            ipAddress: req.ip
          });
          return target;
        });
        res.json({ branch });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to update department toggle."
        });
      }
    }
  );
  router.patch(
    "/staff/cost-control/market-lists/:id/status",
    requireStaff([
      "Super Administrator",
      "Administrator",
      "Cost Control",
      "Auditor",
      "General Manager",
      "Operations Manager"
    ]),
    async (req, res) => {
      const actor = req.staffUser;
      const { status } = req.body ?? {};
      if (!["Verified by Cost Control", "Approved"].includes(status)) {
        res.status(400).json({ error: 'Status must be "Verified by Cost Control" or "Approved".' });
        return;
      }
      try {
        const marketList = await withTransaction((db) => {
          const list = (db.marketLists || []).find((m) => m.id === req.params.id);
          if (!list) throw new Error("Market list not found.");
          if (list.status === "Received") {
            throw new Error("This market list has already been completely received.");
          }
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          if (status === "Verified by Cost Control") {
            list.status = "Verified by Cost Control";
            list.verifiedByName = actor.name;
          } else {
            list.status = "Approved";
            if (!list.verifiedByName) list.verifiedByName = actor.name;
            list.approvedByName = actor.name;
            list.approvedAt = nowIso;
          }
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: list.branchId || "br_vi",
            action: `Market List ${status}`,
            resourceType: "MarketListRecord",
            resourceId: list.listRef,
            summary: `${actor.name} marked market list ${list.listRef} (${list.title}) as ${status}.`,
            ipAddress: req.ip
          });
          return list;
        });
        res.json({ marketList });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to update market list status."
        });
      }
    }
  );
  router.post(
    "/staff/cost-control/market-lists/:id/receive-grn",
    requireStaff(["Super Administrator", "Administrator", "Inventory", "Cost Control", "Supervisor"]),
    async (req, res) => {
      const actor = req.staffUser;
      if (actor.role === "Supervisor" && actor.supervisorUnit !== "Inventory & Store" && actor.supervisorUnit !== "Finance & Accounts") {
        res.status(403).json({
          error: "Only Inventory, Cost Control, or Finance/Store Supervisors can receive market list GRNs."
        });
        return;
      }
      const { lines, supplierName, notes } = req.body ?? {};
      if (!Array.isArray(lines) || lines.length === 0) {
        res.status(400).json({
          error: "Select at least one market list item line and quantity to receive."
        });
        return;
      }
      try {
        const outcome = await withTransaction((db) => {
          const list = (db.marketLists || []).find((m) => m.id === req.params.id);
          if (!list) throw new Error("Market list not found.");
          if (list.status !== "Approved" && list.status !== "Partially Received") {
            throw new Error(
              `Market list ${list.listRef} is "${list.status}". Only Approved or Partially Received market lists can be received via GRN.`
            );
          }
          if (!Array.isArray(db.goodsReceivedNotes)) db.goodsReceivedNotes = [];
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const grnNumber = generateNextGrnNumber(db);
          const grnLines = [];
          let totalUnits = 0;
          let totalValueNgn = 0;
          for (const rawLine of lines) {
            const idx = Number(rawLine.lineIndex);
            if (!Number.isInteger(idx) || idx < 0 || idx >= list.items.length) {
              throw new Error(`Invalid market list line index: ${rawLine.lineIndex}`);
            }
            const mlItem = list.items[idx];
            const alreadyReceived = Number(mlItem.receivedQty || 0);
            const alreadyPending = Number(mlItem.pendingQty || 0);
            const remaining = Math.max(0, Number((mlItem.qty - alreadyReceived - alreadyPending).toFixed(2)));
            const receiveQty = Number(rawLine.quantity);
            if (!Number.isFinite(receiveQty) || receiveQty <= 0) {
              throw new Error(`Quantity to receive for "${mlItem.itemName}" must be greater than zero.`);
            }
            if (receiveQty > remaining + 1e-4) {
              throw new Error(
                `Cannot receive ${receiveQty} ${mlItem.unit} of "${mlItem.itemName}". Remaining receivable quantity is ${remaining} ${mlItem.unit} (ordered: ${mlItem.qty}, received: ${alreadyReceived}, pending audit: ${alreadyPending}).`
              );
            }
            const unitCost = rawLine.actualUnitCostNgn !== void 0 && Number(rawLine.actualUnitCostNgn) >= 0 ? Math.round(Number(rawLine.actualUnitCostNgn)) : Math.round(Number(mlItem.actualPaidPriceNgn || mlItem.marketPriceNgn || 0));
            const lineTotal = Math.round(receiveQty * unitCost);
            const matchedInv = mlItem.inventoryItemId ? db.inventoryItems.find((i) => i.id === mlItem.inventoryItemId) : db.inventoryItems.find(
              (i) => (i.branchId || "br_vi") === (list.branchId || "br_vi") && i.name.toLowerCase() === mlItem.itemName.toLowerCase()
            );
            const prevStock = matchedInv?.storeStock ?? matchedInv?.currentStock ?? 0;
            grnLines.push({
              itemId: matchedInv?.id || mlItem.inventoryItemId || "",
              sku: matchedInv?.sku || `MKT-${String(idx + 1).padStart(2, "0")}`,
              itemName: mlItem.itemName,
              department: list.department,
              unit: mlItem.unit,
              quantity: Number(receiveQty.toFixed(2)),
              unitCostNgn: unitCost,
              lineTotalNgn: lineTotal,
              previousStoreStock: prevStock,
              newStoreStock: prevStock + Number(receiveQty.toFixed(2)),
              marketListLineIndex: idx
            });
            mlItem.pendingQty = Number((alreadyPending + receiveQty).toFixed(2));
            totalUnits += Number(receiveQty.toFixed(2));
            totalValueNgn += lineTotal;
          }
          const resolvedSupplier = sanitizePlainText(
            supplierName || list.items[Number(lines[0].lineIndex)]?.supplierName || "Market List Supplier",
            120
          );
          const grn = {
            id: `grn_${Date.now()}_${Math.floor(Math.random() * 1e3)}`,
            grnNumber,
            branchId: list.branchId || "br_vi",
            source: "Market List",
            marketListId: list.id,
            marketListRef: list.listRef,
            supplierName: resolvedSupplier,
            receivedDate: getLagosDateString(),
            notes: sanitizePlainText(
              notes || `Market list receipt (${grnLines.length} item${grnLines.length === 1 ? "" : "s"}) awaiting Auditor approval`,
              240
            ),
            items: grnLines,
            totalUnits: Number(totalUnits.toFixed(2)),
            totalValueNgn: Math.round(totalValueNgn),
            status: "Pending Auditor Approval",
            createdByStaffId: actor.id,
            createdByName: actor.name,
            createdAt: nowIso,
            auditTrail: [
              {
                id: `grna_${Date.now()}`,
                action: "Submitted for Audit",
                actorStaffId: actor.id,
                actorName: actor.name,
                actorRole: actor.role,
                note: `Submitted ${grnLines.length} item(s) from ${list.listRef} (${totalUnits} units, \u20A6${totalValueNgn.toLocaleString("en-NG")}) for Auditor approval.`,
                createdAt: nowIso
              }
            ]
          };
          db.goodsReceivedNotes.unshift(grn);
          if (!Array.isArray(list.receivedGrnRefs)) list.receivedGrnRefs = [];
          list.receivedGrnRefs.unshift(grnNumber);
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: list.branchId || "br_vi",
            action: "Market List GRN Submitted",
            resourceType: "GoodsReceivedNote",
            resourceId: grnNumber,
            summary: `${actor.name} received ${grnLines.length} line(s) from ${list.listRef} under ${grnNumber} (Pending Auditor Approval).`,
            ipAddress: req.ip
          });
          return { grn, marketList: list };
        });
        res.status(201).json(outcome);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to create market list GRN."
        });
      }
    }
  );
  router.post(
    "/staff/inventory/grn/:id/audit-review",
    requireStaff(["Auditor", "Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      const { decision, comment } = req.body ?? {};
      if (decision !== "Approved" && decision !== "Rejected") {
        res.status(400).json({ error: 'Decision must be "Approved" or "Rejected".' });
        return;
      }
      try {
        const grn = await withTransaction((db) => {
          const target = (db.goodsReceivedNotes || []).find((g) => g.id === req.params.id);
          if (!target) throw new Error("Goods Received Note not found.");
          if (target.status !== "Pending Auditor Approval") {
            throw new Error(`GRN ${target.grnNumber} is "${target.status}", not pending Auditor approval.`);
          }
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const cleanComment = sanitizePlainText(comment || "", 240);
          const list = target.marketListId ? (db.marketLists || []).find((m) => m.id === target.marketListId) : void 0;
          if (decision === "Approved") {
            const shiftDate = getLagosShiftDateFromIso(nowIso);
            const openShift = db.shiftReports.find(
              (s) => s.staffId === actor.id && s.shiftDate === shiftDate && s.status === "Open"
            );
            for (const line of target.items) {
              let inv = line.itemId ? db.inventoryItems.find((i) => i.id === line.itemId) : db.inventoryItems.find(
                (i) => (i.branchId || "br_vi") === (target.branchId || "br_vi") && i.name.toLowerCase() === line.itemName.toLowerCase()
              );
              if (!inv) {
                inv = {
                  id: `inv_${Date.now()}_${Math.floor(Math.random() * 1e3)}`,
                  branchId: target.branchId || "br_vi",
                  sku: line.sku || `SKU-${Date.now().toString().slice(-5)}`,
                  name: line.itemName,
                  department: line.department,
                  unit: line.unit,
                  storeStock: 0,
                  departmentStock: 0,
                  currentStock: 0,
                  reorderLevel: 5,
                  departmentReorderLevel: 3,
                  unitCostNgn: line.unitCostNgn
                };
                db.inventoryItems.push(inv);
                line.itemId = inv.id;
              }
              const prevStore = inv.storeStock ?? inv.currentStock ?? 0;
              const nextStore = Number((prevStore + line.quantity).toFixed(2));
              inv.storeStock = nextStore;
              inv.currentStock = nextStore;
              if (line.unitCostNgn > 0) inv.unitCostNgn = line.unitCostNgn;
              line.previousStoreStock = prevStore;
              line.newStoreStock = nextStore;
              db.inventoryMovements.unshift({
                id: `imv_grn_${Date.now()}_${Math.floor(Math.random() * 1e3)}`,
                branchId: target.branchId || "br_vi",
                itemId: inv.id,
                itemName: inv.name,
                department: inv.department,
                location: "Central Store",
                movementType: "Restock",
                quantityDelta: line.quantity,
                previousStock: prevStore,
                newStock: nextStore,
                reference: target.grnNumber,
                supplierName: target.supplierName,
                unitCostNgn: line.unitCostNgn,
                notes: `Auditor approved Market List GRN (${target.marketListRef || target.grnNumber})${cleanComment ? ` \u2014 ${cleanComment}` : ""}`,
                staffId: actor.id,
                staffName: actor.name,
                shiftDate,
                shiftRef: openShift?.shiftRef || `24H-${shiftDate}`,
                issuedTo: "Central Store",
                createdAt: nowIso
              });
              if (list && typeof line.marketListLineIndex === "number") {
                const mlLine = list.items[line.marketListLineIndex];
                if (mlLine) {
                  mlLine.pendingQty = Math.max(0, Number(((mlLine.pendingQty || 0) - line.quantity).toFixed(2)));
                  mlLine.receivedQty = Number(((mlLine.receivedQty || 0) + line.quantity).toFixed(2));
                  mlLine.inventoryItemId = inv.id;
                }
              }
            }
            if (list) {
              const allReceived = list.items.every(
                (it) => Number(it.receivedQty || 0) >= Number(it.qty) - 1e-4
              );
              list.status = allReceived ? "Received" : "Partially Received";
            }
            target.status = "Approved";
          } else {
            if (list) {
              for (const line of target.items) {
                if (typeof line.marketListLineIndex === "number") {
                  const mlLine = list.items[line.marketListLineIndex];
                  if (mlLine) {
                    mlLine.pendingQty = Math.max(0, Number(((mlLine.pendingQty || 0) - line.quantity).toFixed(2)));
                  }
                }
              }
            }
            target.status = "Rejected";
          }
          target.auditorApproval = {
            decision,
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            comment: cleanComment,
            resolvedAt: nowIso
          };
          target.auditTrail.push({
            id: `grna_${Date.now()}_aud`,
            action: decision === "Approved" ? "Auditor Approved" : "Auditor Rejected",
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            note: cleanComment || `GRN ${decision} by Auditor.`,
            createdAt: nowIso
          });
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: target.branchId || "br_vi",
            action: `GRN ${decision} by Auditor`,
            resourceType: "GoodsReceivedNote",
            resourceId: target.grnNumber,
            summary: `${actor.name} ${decision.toLowerCase()} GRN ${target.grnNumber} (${target.totalUnits} units, \u20A6${target.totalValueNgn.toLocaleString("en-NG")}).`,
            ipAddress: req.ip
          });
          return target;
        });
        res.json({ grn });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to review GRN."
        });
      }
    }
  );
  router.post(
    "/staff/maintenance/generators",
    requireStaff(["Auditor"]),
    async (req, res) => {
      const actor = req.staffUser;
      const { name, ratedCapacityKva, fuelConsumptionLph, tankCapacityLiters, currentTankLiters, status, notes } = req.body ?? {};
      const cleanName = sanitizePlainText(name, 100);
      const lph = Number(fuelConsumptionLph);
      const kva = Number(ratedCapacityKva);
      const tankCap = Number(tankCapacityLiters);
      if (!cleanName || !Number.isFinite(lph) || lph <= 0) {
        res.status(400).json({ error: "Generator name and positive rated fuel consumption (L/hr) are required." });
        return;
      }
      try {
        const generator = await withTransaction((db) => {
          if (!Array.isArray(db.generators)) db.generators = [];
          if (!db.counters) db.counters = {};
          if (typeof db.counters.generator !== "number") {
            db.counters.generator = db.generators.length + 1;
          }
          const seq = db.counters.generator++;
          const created = {
            id: `gen_${Date.now()}_${seq}`,
            branchId: actor.branchId || "br_vi",
            code: `GEN-${String(seq).padStart(2, "0")}`,
            name: cleanName,
            ratedCapacityKva: Number.isFinite(kva) && kva > 0 ? Math.round(kva) : 60,
            fuelConsumptionLph: Number(lph.toFixed(2)),
            tankCapacityLiters: Number.isFinite(tankCap) && tankCap > 0 ? Math.round(tankCap) : 400,
            currentTankLiters: Math.max(0, Number(currentTankLiters || 0)),
            status: ["Standby", "Running", "Maintenance"].includes(status) ? status : "Standby",
            totalRuntimeHours: 0,
            totalFuelDischargedLiters: 0,
            totalFuelConsumedCalculatedLiters: 0,
            notes: sanitizePlainText(notes || "", 240),
            createdAt: (/* @__PURE__ */ new Date()).toISOString()
          };
          db.generators.push(created);
          return created;
        });
        res.status(201).json({ generator });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to add generator."
        });
      }
    }
  );
  router.patch(
    "/staff/maintenance/generators/:id",
    requireStaff(["Auditor", "Super Administrator", "Administrator", "Supervisor"]),
    async (req, res) => {
      const actor = req.staffUser;
      const { name, ratedCapacityKva, fuelConsumptionLph, tankCapacityLiters, status, notes } = req.body ?? {};
      const editsSpecs = name !== void 0 || ratedCapacityKva !== void 0 || fuelConsumptionLph !== void 0 || tankCapacityLiters !== void 0 || notes !== void 0;
      if (editsSpecs && actor.role !== "Auditor") {
        res.status(403).json({ error: "Editing generator specifications is restricted to the Audit Dashboard (Auditor)." });
        return;
      }
      if (actor.role === "Supervisor" && actor.supervisorUnit !== "Maintenance & Utilities") {
        res.status(403).json({ error: "Only Maintenance & Utilities Supervisor or Auditor can update generator status." });
        return;
      }
      try {
        const generator = await withTransaction((db) => {
          const target = (db.generators || []).find((g) => g.id === req.params.id);
          if (!target) throw new Error("Generator not found.");
          if (name) target.name = sanitizePlainText(name, 100);
          if (ratedCapacityKva !== void 0 && Number(ratedCapacityKva) > 0) {
            target.ratedCapacityKva = Math.round(Number(ratedCapacityKva));
          }
          if (fuelConsumptionLph !== void 0 && Number(fuelConsumptionLph) > 0) {
            target.fuelConsumptionLph = Number(Number(fuelConsumptionLph).toFixed(2));
          }
          if (tankCapacityLiters !== void 0 && Number(tankCapacityLiters) > 0) {
            target.tankCapacityLiters = Math.round(Number(tankCapacityLiters));
          }
          if (["Standby", "Running", "Maintenance"].includes(status)) {
            target.status = status;
          }
          if (notes !== void 0) target.notes = sanitizePlainText(notes, 240);
          return target;
        });
        res.json({ generator });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to update generator."
        });
      }
    }
  );
  router.post(
    "/staff/maintenance/fuel-ledger",
    requireStaff(["Super Administrator", "Administrator", "Supervisor"]),
    async (req, res) => {
      const actor = req.staffUser;
      if (actor.role === "Supervisor" && actor.supervisorUnit !== "Maintenance & Utilities") {
        res.status(403).json({ error: "Only Maintenance & Utilities Supervisor or Admin can log fuel operations." });
        return;
      }
      const {
        entryType,
        generatorId,
        quantityLiters,
        runtimeHours,
        unitCostNgn,
        supplierOrReceiver,
        invoiceRef,
        logDate,
        notes
      } = req.body ?? {};
      if (!["Received", "Discharged", "Run Log"].includes(entryType)) {
        res.status(400).json({ error: "Entry type must be Received, Discharged, or Run Log." });
        return;
      }
      try {
        const result = await withTransaction((db) => {
          if (!Array.isArray(db.generators)) db.generators = [];
          if (!Array.isArray(db.fuelLedger)) db.fuelLedger = [];
          if (typeof db.centralFuelTankLiters !== "number") db.centralFuelTankLiters = 0;
          if (!db.counters) db.counters = {};
          if (typeof db.counters.fuelEntry !== "number") {
            db.counters.fuelEntry = db.fuelLedger.length + 1;
          }
          const seq = db.counters.fuelEntry++;
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const unitCost = Math.max(0, Math.round(Number(unitCostNgn || 0)));
          const entryRef = `FUL-2612-${String(seq).padStart(2, "0")}`;
          let opening = db.centralFuelTankLiters;
          let closing = opening;
          let qty = 0;
          let calcConsumption;
          let runHrs;
          let genRate;
          let genName = "Central Fuel Tank";
          let resolvedGenId = null;
          let autoNote = sanitizePlainText(notes || "", 240);
          if (entryType === "Received") {
            qty = Number(quantityLiters);
            if (!Number.isFinite(qty) || qty <= 0) {
              throw new Error("Fuel received quantity must be greater than zero.");
            }
            closing = Number((opening + qty).toFixed(2));
            db.centralFuelTankLiters = closing;
          } else if (entryType === "Discharged") {
            const gen = db.generators.find((g) => g.id === generatorId);
            if (!gen) throw new Error("Select a valid generator (e.g., Generator 1 or Generator 2) to discharge fuel to.");
            qty = Number(quantityLiters);
            if (!Number.isFinite(qty) || qty <= 0) {
              throw new Error("Fuel discharged quantity must be greater than zero.");
            }
            if (qty > db.centralFuelTankLiters + 1e-4) {
              throw new Error(
                `Insufficient fuel in Central Fuel Tank (${db.centralFuelTankLiters.toFixed(1)} L available). Receive fuel first.`
              );
            }
            opening = db.centralFuelTankLiters;
            closing = Number((opening - qty).toFixed(2));
            db.centralFuelTankLiters = closing;
            gen.currentTankLiters = Number((gen.currentTankLiters + qty).toFixed(2));
            gen.totalFuelDischargedLiters = Number((gen.totalFuelDischargedLiters + qty).toFixed(2));
            resolvedGenId = gen.id;
            genName = gen.name;
          } else {
            const gen = db.generators.find((g) => g.id === generatorId);
            if (!gen) throw new Error("Select the generator that ran (e.g., Generator 1 or Generator 2).");
            runHrs = Number(runtimeHours);
            if (!Number.isFinite(runHrs) || runHrs <= 0) {
              throw new Error("Runtime hours must be greater than zero.");
            }
            genRate = gen.fuelConsumptionLph;
            calcConsumption = Number((runHrs * gen.fuelConsumptionLph).toFixed(2));
            qty = calcConsumption;
            opening = gen.currentTankLiters;
            closing = Math.max(0, Number((opening - calcConsumption).toFixed(2)));
            const deficit = calcConsumption > opening ? Number((calcConsumption - opening).toFixed(2)) : 0;
            gen.currentTankLiters = closing;
            gen.totalRuntimeHours = Number((gen.totalRuntimeHours + runHrs).toFixed(2));
            gen.totalFuelConsumedCalculatedLiters = Number(
              (gen.totalFuelConsumedCalculatedLiters + calcConsumption).toFixed(2)
            );
            resolvedGenId = gen.id;
            genName = gen.name;
            autoNote = `Auto-calculated: ${runHrs} hrs \xD7 ${gen.fuelConsumptionLph} L/hr = ${calcConsumption} L${deficit > 0 ? ` (tank shortfall: ${deficit} L)` : ""}${autoNote ? ` \u2014 ${autoNote}` : ""}`;
          }
          const entry = {
            id: `fuel_${Date.now()}_${seq}`,
            entryRef,
            branchId: actor.branchId || "br_vi",
            entryType,
            logDate: logDate || getLagosDateString(),
            generatorId: resolvedGenId,
            generatorName: genName,
            quantityLiters: Number(qty.toFixed(2)),
            ...runHrs !== void 0 ? { runtimeHours: runHrs } : {},
            ...genRate !== void 0 ? { fuelConsumptionRateLph: genRate } : {},
            ...calcConsumption !== void 0 ? { calculatedConsumptionLiters: calcConsumption } : {},
            openingTankLiters: opening,
            closingTankLiters: closing,
            unitCostNgn: unitCost,
            totalCostNgn: Math.round(qty * unitCost),
            supplierOrReceiver: sanitizePlainText(supplierOrReceiver || genName || "Central Reserve", 120),
            invoiceRef: sanitizePlainText(invoiceRef || "", 80),
            notes: autoNote,
            recordedByStaffId: actor.id,
            recordedByName: actor.name,
            auditorVerified: false,
            createdAt: nowIso
          };
          db.fuelLedger.unshift(entry);
          return { entry, centralFuelTankLiters: db.centralFuelTankLiters };
        });
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to record fuel ledger entry."
        });
      }
    }
  );
  router.patch(
    "/staff/maintenance/fuel-ledger/:id/verify",
    requireStaff(["Auditor", "Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      try {
        const entry = await withTransaction((db) => {
          const target = (db.fuelLedger || []).find((f) => f.id === req.params.id);
          if (!target) throw new Error("Fuel ledger entry not found.");
          target.auditorVerified = true;
          target.auditorVerifiedByName = actor.name;
          target.auditorVerifiedAt = (/* @__PURE__ */ new Date()).toISOString();
          return target;
        });
        res.json({ entry });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to verify fuel entry."
        });
      }
    }
  );
  router.post(
    "/staff/maintenance/store/items",
    requireStaff(["Auditor", "Super Administrator", "Administrator", "Supervisor"]),
    async (req, res) => {
      const actor = req.staffUser;
      const { id, name, category, unit, currentStock, reorderLevel, unitCostNgn, location, supplierName, notes } = req.body ?? {};
      if (id && actor.role !== "Auditor") {
        res.status(403).json({
          error: "Editing Maintenance Store items has been moved to the Audit Dashboard (Auditor only). Flag the item with a reason for Audit Void instead."
        });
        return;
      }
      if (!id && actor.role === "Supervisor" && actor.supervisorUnit !== "Maintenance & Utilities") {
        res.status(403).json({ error: "Only Maintenance & Utilities Supervisor, Auditor, or Admin can add Maintenance Store items." });
        return;
      }
      const cleanName = sanitizePlainText(name, 120);
      if (!cleanName || !MAINTENANCE_STORE_CATEGORIES.includes(category)) {
        res.status(400).json({ error: "Item name and a valid Maintenance Store category are required." });
        return;
      }
      try {
        const item = await withTransaction((db) => {
          if (!Array.isArray(db.maintenanceStoreItems)) db.maintenanceStoreItems = [];
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          if (id) {
            const existing = db.maintenanceStoreItems.find((i) => i.id === id);
            if (!existing) throw new Error("Maintenance store item not found.");
            existing.name = cleanName;
            existing.category = category;
            existing.unit = sanitizePlainText(unit || existing.unit, 30);
            existing.reorderLevel = Math.max(0, Number(reorderLevel ?? existing.reorderLevel));
            existing.unitCostNgn = Math.max(0, Math.round(Number(unitCostNgn ?? existing.unitCostNgn)));
            existing.location = sanitizePlainText(location ?? existing.location, 100);
            existing.supplierName = sanitizePlainText(supplierName ?? existing.supplierName, 120);
            existing.notes = sanitizePlainText(notes ?? existing.notes, 240);
            existing.updatedAt = nowIso;
            recordSecurityAudit(db, {
              actorStaffId: actor.id,
              actorName: actor.name,
              actorRole: actor.role,
              branchId: existing.branchId || actor.branchId || "br_vi",
              action: "Maintenance Store Item Metadata Updated (Audit)",
              resourceType: "MaintenanceStoreItem",
              resourceId: existing.sku,
              summary: `Auditor ${actor.name} updated Maintenance Store item ${existing.sku} (${existing.name}).`,
              ipAddress: req.ip
            });
            return existing;
          }
          const seq = db.maintenanceStoreItems.length + 1;
          const catPrefix = String(category).replace(/[^A-Za-z]/g, "").slice(0, 3).toUpperCase();
          const created = {
            id: `mstore_${Date.now()}_${seq}`,
            branchId: actor.branchId || "br_vi",
            sku: `MNT-${catPrefix}-${String(seq).padStart(2, "0")}`,
            name: cleanName,
            category,
            unit: sanitizePlainText(unit || "Pieces", 30),
            currentStock: Math.max(0, Number(currentStock || 0)),
            reorderLevel: Math.max(0, Number(reorderLevel ?? 5)),
            unitCostNgn: Math.max(0, Math.round(Number(unitCostNgn || 0))),
            location: sanitizePlainText(location || "Maintenance Store", 100),
            supplierName: sanitizePlainText(supplierName || "Local Supplier", 120),
            notes: sanitizePlainText(notes || "", 240),
            updatedAt: nowIso
          };
          db.maintenanceStoreItems.unshift(created);
          return created;
        });
        res.status(id ? 200 : 201).json({ item });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to save Maintenance Store item."
        });
      }
    }
  );
  router.post(
    "/staff/maintenance/store/movements",
    requireStaff(["Super Administrator", "Administrator", "Supervisor"]),
    async (req, res) => {
      const actor = req.staffUser;
      if (actor.role === "Supervisor" && actor.supervisorUnit !== "Maintenance & Utilities") {
        res.status(403).json({ error: "Only Maintenance & Utilities Supervisor or Admin can move Maintenance Store stock." });
        return;
      }
      const { itemId, movementType, quantity, unitCostNgn, issuedTo, supplierName, purchaseRequestRef, notes } = req.body ?? {};
      if (movementType === "Adjustment") {
        res.status(403).json({
          error: "Direct stock adjustments are disabled across all branches. Flag the item with a reason for Audit Void review instead."
        });
        return;
      }
      if (!["Receipt", "Issue", "Purchase Receipt"].includes(movementType)) {
        res.status(400).json({ error: "Valid movementType is required (Receipt, Purchase Receipt, or Issue)." });
        return;
      }
      const qty = Number(quantity);
      if (!Number.isFinite(qty) || qty <= 0) {
        res.status(400).json({ error: "Quantity must be greater than zero." });
        return;
      }
      try {
        const result = await withTransaction((db) => {
          if (!Array.isArray(db.maintenanceStoreItems)) db.maintenanceStoreItems = [];
          if (!Array.isArray(db.maintenanceStoreMovements)) db.maintenanceStoreMovements = [];
          if (!db.counters) db.counters = {};
          if (typeof db.counters.maintStoreMove !== "number") {
            db.counters.maintStoreMove = db.maintenanceStoreMovements.length + 1;
          }
          const item = db.maintenanceStoreItems.find((i) => i.id === itemId);
          if (!item) throw new Error("Maintenance store item not found.");
          const prevStock = item.currentStock;
          let delta = qty;
          let nextStock = prevStock;
          if (movementType === "Issue") {
            if (qty > prevStock + 1e-4) {
              throw new Error(`Insufficient stock for "${item.name}" (${prevStock} ${item.unit} available).`);
            }
            delta = -qty;
            nextStock = Number((prevStock - qty).toFixed(2));
          } else {
            delta = qty;
            nextStock = Number((prevStock + qty).toFixed(2));
          }
          item.currentStock = nextStock;
          const cost = unitCostNgn !== void 0 && Number(unitCostNgn) >= 0 ? Math.round(Number(unitCostNgn)) : item.unitCostNgn;
          if ((movementType === "Receipt" || movementType === "Purchase Receipt") && cost > 0) {
            item.unitCostNgn = cost;
          }
          item.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
          const seq = db.counters.maintStoreMove++;
          const movement = {
            id: `msmv_${Date.now()}_${seq}`,
            moveRef: `MSV-2612-${String(seq).padStart(2, "0")}`,
            branchId: item.branchId || actor.branchId || "br_vi",
            itemId: item.id,
            itemName: item.name,
            category: item.category,
            movementType,
            quantityDelta: Number(delta.toFixed(2)),
            previousStock: prevStock,
            newStock: nextStock,
            unitCostNgn: cost,
            totalCostNgn: Math.round(qty * cost),
            issuedTo: sanitizePlainText(issuedTo || (movementType === "Issue" ? "Maintenance Job" : "Maintenance Store"), 120),
            ...supplierName ? { supplierName: sanitizePlainText(supplierName, 120) } : {},
            ...purchaseRequestRef ? { purchaseRequestRef: sanitizePlainText(purchaseRequestRef, 60) } : {},
            notes: sanitizePlainText(notes || "", 240),
            staffId: actor.id,
            staffName: actor.name,
            createdAt: item.updatedAt
          };
          db.maintenanceStoreMovements.unshift(movement);
          return { item, movement };
        });
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to record Maintenance Store movement."
        });
      }
    }
  );
  router.post(
    "/staff/housekeeping/inventory/items",
    requireStaff([
      "Super Administrator",
      "Administrator",
      "Operations Manager",
      "General Manager",
      "Supervisor"
    ]),
    async (req, res) => {
      const actor = req.staffUser;
      if (actor.role === "Supervisor" && actor.supervisorUnit !== "Housekeeping") {
        res.status(403).json({ error: "Only Housekeeping Supervisor, Operations Manager, GM, or Admin can manage housekeeping inventory." });
        return;
      }
      const {
        id,
        name,
        category,
        unit,
        storeStock,
        inUseStock,
        damagedStock,
        reorderLevel,
        unitValueNgn,
        condition,
        location,
        notes
      } = req.body ?? {};
      const cleanName = sanitizePlainText(name, 120);
      if (!cleanName || !HOUSEKEEPING_CATEGORIES.includes(category)) {
        res.status(400).json({ error: "Item name and a valid housekeeping category are required." });
        return;
      }
      if (id) {
        res.status(403).json({
          error: "Direct editing of inventory or stock is disabled for all staff in every branch. Flag the item with a reason for Audit Void review instead."
        });
        return;
      }
      try {
        const item = await withTransaction((db) => {
          if (!Array.isArray(db.housekeepingInventoryItems)) db.housekeepingInventoryItems = [];
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const sStock = Math.max(0, Math.round(Number(storeStock || 0)));
          const uStock = Math.max(0, Math.round(Number(inUseStock || 0)));
          const dStock = Math.max(0, Math.round(Number(damagedStock || 0)));
          const seq = db.housekeepingInventoryItems.length + 1;
          const prefix = String(category).replace(/[^A-Za-z]/g, "").slice(0, 3).toUpperCase();
          const created = {
            id: `hki_${Date.now()}_${seq}`,
            branchId: actor.branchId || "br_vi",
            code: `HK-${prefix}-${String(seq).padStart(2, "0")}`,
            name: cleanName,
            category,
            unit: sanitizePlainText(unit || "Pieces", 30),
            totalStock: sStock + uStock + dStock,
            inUseStock: uStock,
            storeStock: sStock,
            damagedStock: dStock,
            writtenOffTotal: 0,
            reorderLevel: Math.max(0, Math.round(Number(reorderLevel ?? 10))),
            unitValueNgn: Math.max(0, Math.round(Number(unitValueNgn || 0))),
            condition: ["Good", "Fair", "Needs Replacement"].includes(condition) ? condition : "Good",
            location: sanitizePlainText(location || "Main Housekeeping Store", 120),
            notes: sanitizePlainText(notes || "", 240),
            updatedAt: nowIso
          };
          db.housekeepingInventoryItems.unshift(created);
          return created;
        });
        res.status(id ? 200 : 201).json({ item });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to save housekeeping item."
        });
      }
    }
  );
  router.post(
    "/staff/housekeeping/inventory/adjust",
    requireStaff([
      "Super Administrator",
      "Administrator",
      "Operations Manager",
      "General Manager",
      "Supervisor"
    ]),
    async (_req, res) => {
      res.status(403).json({
        error: "Direct inventory/stock adjustments are disabled for all staff in every branch. Flag the item with a reason for Audit Void review, or submit a Write-Off Request."
      });
    }
  );
  router.post(
    "/staff/housekeeping/write-offs",
    requireStaff([
      "Super Administrator",
      "Administrator",
      "Operations Manager",
      "General Manager",
      "Supervisor",
      "Inventory"
    ]),
    async (req, res) => {
      const actor = req.staffUser;
      const { itemId, sourceBucket, quantity, reason, conditionNote } = req.body ?? {};
      const qty = Math.round(Number(quantity));
      if (!Number.isFinite(qty) || qty <= 0) {
        res.status(400).json({ error: "Write-off quantity must be a positive whole number." });
        return;
      }
      if (!["storeStock", "inUseStock", "damagedStock"].includes(sourceBucket)) {
        res.status(400).json({ error: "Select source stock bucket (storeStock, inUseStock, or damagedStock)." });
        return;
      }
      if (!HOUSEKEEPING_WRITE_OFF_REASONS.includes(reason)) {
        res.status(400).json({ error: "Select a valid write-off reason." });
        return;
      }
      try {
        const writeOff = await withTransaction((db) => {
          if (!Array.isArray(db.housekeepingInventoryItems)) db.housekeepingInventoryItems = [];
          if (!Array.isArray(db.housekeepingWriteOffs)) db.housekeepingWriteOffs = [];
          if (!db.counters) db.counters = {};
          if (typeof db.counters.hkWriteOff !== "number") {
            db.counters.hkWriteOff = db.housekeepingWriteOffs.length + 1;
          }
          const item = db.housekeepingInventoryItems.find((i) => i.id === itemId);
          if (!item) throw new Error("Housekeeping item not found.");
          const available = item[sourceBucket];
          if (qty > available) {
            throw new Error(
              `Cannot request write-off for ${qty} ${item.unit}. Only ${available} ${item.unit} available in ${sourceBucket}.`
            );
          }
          const seq = db.counters.hkWriteOff++;
          const created = {
            id: `hkwo_${Date.now()}_${seq}`,
            writeOffRef: `HKW-2612-${String(seq).padStart(2, "0")}`,
            branchId: item.branchId || actor.branchId || "br_vi",
            itemId: item.id,
            itemName: item.name,
            category: item.category,
            sourceBucket,
            quantity: qty,
            unitValueNgn: item.unitValueNgn,
            estimatedLossNgn: qty * item.unitValueNgn,
            reason,
            conditionNote: sanitizePlainText(conditionNote || "", 300),
            requestedByStaffId: actor.id,
            requestedByName: actor.name,
            status: "Pending",
            createdAt: (/* @__PURE__ */ new Date()).toISOString()
          };
          db.housekeepingWriteOffs.unshift(created);
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: created.branchId,
            action: "Housekeeping Write-Off Submitted",
            resourceType: "HousekeepingWriteOffRequest",
            resourceId: created.writeOffRef,
            summary: `${actor.name} requested write-off of ${qty} \xD7 ${item.name} (\u20A6${created.estimatedLossNgn.toLocaleString("en-NG")}) \u2014 awaiting Auditor / Operations Manager / GM approval.`,
            ipAddress: req.ip
          });
          return created;
        });
        res.status(201).json({ writeOff });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to submit write-off request."
        });
      }
    }
  );
  router.post(
    "/staff/housekeeping/write-offs/:id/review",
    requireStaff(["Auditor", "Operations Manager", "General Manager", "Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      const { decision, comment } = req.body ?? {};
      if (decision !== "Approved" && decision !== "Rejected") {
        res.status(400).json({ error: 'Decision must be "Approved" or "Rejected".' });
        return;
      }
      try {
        const writeOff = await withTransaction((db) => {
          const target = (db.housekeepingWriteOffs || []).find((w) => w.id === req.params.id);
          if (!target) throw new Error("Housekeeping write-off request not found.");
          if (target.status !== "Pending") {
            throw new Error(`Write-off ${target.writeOffRef} is already ${target.status}.`);
          }
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          if (decision === "Approved") {
            const item = (db.housekeepingInventoryItems || []).find((i) => i.id === target.itemId);
            if (!item) throw new Error("Associated housekeeping inventory item not found.");
            const avail = item[target.sourceBucket];
            if (target.quantity > avail) {
              throw new Error(
                `Cannot approve write-off: only ${avail} ${item.unit} currently remain in ${target.sourceBucket}.`
              );
            }
            item[target.sourceBucket] = avail - target.quantity;
            item.totalStock = item.storeStock + item.inUseStock + item.damagedStock;
            item.writtenOffTotal += target.quantity;
            item.updatedAt = nowIso;
          }
          target.status = decision;
          target.reviewedByStaffId = actor.id;
          target.reviewedByName = actor.name;
          target.reviewedByRole = actor.role;
          target.reviewComment = sanitizePlainText(comment || "", 240);
          target.reviewedAt = nowIso;
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: target.branchId,
            action: `Housekeeping Write-Off ${decision}`,
            resourceType: "HousekeepingWriteOffRequest",
            resourceId: target.writeOffRef,
            summary: `${actor.name} (${actor.role}) ${decision.toLowerCase()} write-off ${target.writeOffRef} (${target.quantity} \xD7 ${target.itemName}, \u20A6${target.estimatedLossNgn.toLocaleString("en-NG")}).`,
            ipAddress: req.ip
          });
          return target;
        });
        res.json({ writeOff });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to review housekeeping write-off."
        });
      }
    }
  );
}

// server/routesExtensions.ts
function computeCorporateSurcharge(subtotalNgn, surchargeType, surchargePct, surchargeFixedNgn) {
  const cleanSub = Math.max(0, Math.round(subtotalNgn));
  const pct = Math.max(0, Math.min(100, Number(surchargePct || 0)));
  const fixed = Math.max(0, Math.round(Number(surchargeFixedNgn || 0)));
  if (surchargeType === "None") {
    return { pctAmountNgn: 0, fixedAmountNgn: 0, totalAmountNgn: 0 };
  }
  const pctAmountNgn = surchargeType === "Percentage" || surchargeType === "Both" ? Math.round(cleanSub * pct / 100) : 0;
  const fixedAmountNgn = surchargeType === "Fixed" || surchargeType === "Both" ? fixed : 0;
  return {
    pctAmountNgn,
    fixedAmountNgn,
    totalAmountNgn: pctAmountNgn + fixedAmountNgn
  };
}
function formatSurchargeRateLabel(surchargeType, pct, fixedNgn, pctAmt) {
  if (surchargeType === "Percentage") {
    return `Percentage ${pct}%`;
  }
  if (surchargeType === "Fixed") {
    return `Fixed \u20A6${Math.round(fixedNgn).toLocaleString("en-NG")}`;
  }
  if (surchargeType === "Both") {
    return `Both: ${pct}% (\u20A6${pctAmt.toLocaleString("en-NG")}) + Fixed \u20A6${Math.round(fixedNgn).toLocaleString("en-NG")}`;
  }
  return "None";
}
function pushStaffNotification(db, params) {
  if (!Array.isArray(db.notifications)) db.notifications = [];
  if (typeof db.counters.notification !== "number") {
    db.counters.notification = db.notifications.length + 1;
  }
  const seq = db.counters.notification++;
  db.notifications.unshift({
    id: `ntf_${Date.now()}_${seq}`,
    notifRef: `NTF-2611-${String(seq).padStart(2, "0")}`,
    branchId: params.branchId || "br_vi",
    category: params.category,
    title: params.title,
    message: params.message,
    targetRoles: params.targetRoles,
    targetDepartment: params.targetDepartment,
    targetTab: params.targetTab,
    resourceType: params.resourceType,
    resourceId: params.resourceId,
    readByStaffIds: [],
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  });
  if (db.notifications.length > 200) {
    db.notifications = db.notifications.slice(0, 200);
  }
}
function registerExtendedRoutes(router, requireStaff) {
  router.get("/staff/security/mfa-setup", requireStaff(), (req, res) => {
    const db = getDbSnapshot();
    const record = db.staff.find((s) => s.id === req.staffUser.id);
    if (!record) {
      res.status(404).json({ error: "Staff record not found." });
      return;
    }
    const secretHex = record.mfaSecretEncrypted ? decryptSensitive(record.mfaSecretEncrypted) : "";
    const currentTotp = secretHex ? generateTotpCode(secretHex) : "";
    res.json({
      mfaEnabled: Boolean(record.mfaEnabled),
      secretPreview: secretHex ? `${secretHex.slice(0, 8)}...${secretHex.slice(-6)}` : "",
      currentTotp
    });
  });
  router.post(
    "/staff/security/sessions/:id/revoke",
    requireStaff(),
    async (req, res) => {
      try {
        const revoked = await withTransaction((db) => {
          const target = db.sessions.find((s) => s.id === req.params.id);
          if (!target) throw new Error("Session not found.");
          if (target.staffId !== req.staffUser.id && req.staffUser.role !== "Super Administrator") {
            throw new Error("Only Super Administrator may revoke another user workstation session.");
          }
          target.revoked = true;
          target.revokedByName = req.staffUser.name;
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: req.staffUser.branchId,
            action: "Workstation Session Revoked",
            resourceType: "StaffSession",
            resourceId: target.id,
            summary: `Revoked ${target.deviceLabel} session belonging to ${target.staffName}`,
            ipAddress: req.ip
          });
          return target;
        });
        res.json({ session: revoked });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to revoke session." });
      }
    }
  );
  router.post(
    "/staff/security/unlock-user",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const { userId } = req.body ?? {};
      if (!userId) {
        res.status(400).json({ error: "userId is required." });
        return;
      }
      try {
        const unlocked = await withTransaction((db) => {
          const target = db.staff.find((s) => s.id === userId);
          if (!target) throw new Error("Staff account not found.");
          target.lockedUntil = null;
          target.failedLoginCount = 0;
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: target.branchId || "br_vi",
            action: "Locked Account Unlocked",
            resourceType: "StaffUser",
            resourceId: target.staffCode,
            summary: `Unlocked ${target.name} (${target.email}) after security lockout review.`,
            ipAddress: req.ip
          });
          return target.email;
        });
        res.json({ ok: true, email: unlocked });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to unlock user." });
      }
    }
  );
  router.post(
    "/staff/security/policy",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const {
        mfaRequiredForPrivileged,
        sessionIdleTimeoutMinutes,
        sessionAbsoluteHours,
        maxFailedLoginAttempts,
        lockoutDurationMinutes
      } = req.body ?? {};
      try {
        const policy = await withTransaction((db) => {
          if (typeof mfaRequiredForPrivileged === "boolean") {
            db.securityPolicy.mfaRequiredForPrivileged = mfaRequiredForPrivileged;
          }
          if (sessionIdleTimeoutMinutes) {
            db.securityPolicy.sessionIdleTimeoutMinutes = Math.max(5, Math.min(240, Number(sessionIdleTimeoutMinutes)));
          }
          if (sessionAbsoluteHours) {
            db.securityPolicy.sessionAbsoluteHours = Math.max(1, Math.min(24, Number(sessionAbsoluteHours)));
          }
          if (maxFailedLoginAttempts) {
            db.securityPolicy.maxFailedLoginAttempts = Math.max(3, Math.min(10, Number(maxFailedLoginAttempts)));
          }
          if (lockoutDurationMinutes) {
            db.securityPolicy.lockoutDurationMinutes = Math.max(5, Math.min(120, Number(lockoutDurationMinutes)));
          }
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: req.staffUser.branchId,
            action: "Security Policy Updated",
            resourceType: "SecurityPolicy",
            resourceId: "pol_default",
            summary: `Updated MFA/Session/Lockout controls (Idle: ${db.securityPolicy.sessionIdleTimeoutMinutes}m, Lockout: ${db.securityPolicy.maxFailedLoginAttempts} tries).`,
            ipAddress: req.ip
          });
          return db.securityPolicy;
        });
        res.json({ securityPolicy: policy });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to update policy." });
      }
    }
  );
  router.post(
    "/staff/security/backups",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const notes = sanitizePlainText(req.body?.notes || "Manual encrypted vault snapshot", 240);
      try {
        const backup = await createEncryptedBackup(req.staffUser, notes);
        res.status(201).json({ backup });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : "Backup creation failed." });
      }
    }
  );
  router.post(
    "/staff/security/backups/:id/restore",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const confirmation = String(req.body?.confirmation || "").trim();
      if (confirmation !== "RESTORE-GLADMANN") {
        res.status(400).json({
          error: "Enter confirmation phrase RESTORE-GLADMANN to restore encrypted database backup."
        });
        return;
      }
      try {
        const outcome = await restoreEncryptedBackup(req.params.id, req.staffUser);
        res.json(outcome);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Restore failed." });
      }
    }
  );
  router.post(
    "/staff/branches",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const { code, name, city, address, phone, email, enabledDepartments, hallCount, pendingExtensionRule } = req.body ?? {};
      const cleanName = sanitizePlainText(name, 120);
      const cleanCode = sanitizePlainText(code, 20).toUpperCase();
      const cleanCity = sanitizePlainText(city, 60);
      if (!cleanName || !cleanCode || !cleanCity) {
        res.status(400).json({ error: "Branch code, name, and city are required." });
        return;
      }
      try {
        const branch = await withTransaction((db) => {
          if (db.branches.some((b) => b.code === cleanCode)) {
            throw new Error(`Branch code ${cleanCode} already exists.`);
          }
          const created = {
            id: `br_${cleanCode.toLowerCase().replace(/[^a-z0-9]/g, "_")}_${Date.now().toString().slice(-4)}`,
            code: cleanCode,
            name: cleanName,
            city: cleanCity,
            address: sanitizePlainText(address || `${cleanCity}, Nigeria`, 200),
            phone: sanitizePlainText(phone || "+234 800 452 3626", 40),
            email: sanitizePlainText(email || `${cleanCode.toLowerCase()}@gladmannhotel.ng`, 120),
            active: true,
            enabledDepartments: Array.isArray(enabledDepartments) && enabledDepartments.length > 0 ? enabledDepartments : [
              "Accommodation",
              "Front Desk",
              "Restaurant",
              "Bar",
              "Laundry",
              "Housekeeping",
              "Inventory",
              "Finance",
              "Events/Hall"
            ],
            hallCount: Math.max(0, Number(hallCount || 1)),
            pendingExtensionRule: pendingExtensionRule === "Hold Keycard Until Reviewed" ? "Hold Keycard Until Reviewed" : "Enforce 2PM Cutoff Until Approved",
            createdAt: (/* @__PURE__ */ new Date()).toISOString()
          };
          db.branches.push(created);
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: created.id,
            action: "Hotel Branch Created",
            resourceType: "HotelBranch",
            resourceId: created.code,
            summary: `Established branch ${created.name} (${created.code}) in ${created.city}.`,
            ipAddress: req.ip
          });
          return created;
        });
        res.status(201).json({ branch });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to create branch." });
      }
    }
  );
  router.patch(
    "/staff/branches/:id",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const { name, city, address, phone, email, active, enabledDepartments, pendingExtensionRule } = req.body ?? {};
      try {
        const branch = await withTransaction((db) => {
          const target = db.branches.find((b) => b.id === req.params.id);
          if (!target) throw new Error("Branch not found.");
          if (name) target.name = sanitizePlainText(name, 120);
          if (city) target.city = sanitizePlainText(city, 60);
          if (address !== void 0) target.address = sanitizePlainText(address, 200);
          if (phone !== void 0) target.phone = sanitizePlainText(phone, 40);
          if (email !== void 0) target.email = sanitizePlainText(email, 120);
          if (typeof active === "boolean") target.active = active;
          if (Array.isArray(enabledDepartments) && enabledDepartments.length > 0) {
            target.enabledDepartments = enabledDepartments;
          }
          if (pendingExtensionRule === "Enforce 2PM Cutoff Until Approved" || pendingExtensionRule === "Hold Keycard Until Reviewed") {
            target.pendingExtensionRule = pendingExtensionRule;
          }
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: target.id,
            action: "Hotel Branch Updated",
            resourceType: "HotelBranch",
            resourceId: target.code,
            summary: `Updated branch ${target.name} (Active: ${target.active}, Rule: ${target.pendingExtensionRule}).`,
            ipAddress: req.ip
          });
          return target;
        });
        res.json({ branch });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to update branch." });
      }
    }
  );
  router.post(
    "/staff/branches/assign-executive",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const { staffId, assignedBranchIds, canReviewReports } = req.body ?? {};
      if (!staffId || !Array.isArray(assignedBranchIds)) {
        res.status(400).json({ error: "staffId and assignedBranchIds array are required." });
        return;
      }
      try {
        const updated = await withTransaction((db) => {
          const member = db.staff.find((s) => s.id === staffId);
          if (!member) throw new Error("Executive staff account not found.");
          if (member.role !== "Managing Director" && member.role !== "General Manager") {
            throw new Error("Executive branch access configuration applies to Managing Director or General Manager accounts.");
          }
          member.assignedBranchIds = assignedBranchIds.filter(
            (bid) => db.branches.some((b) => b.id === bid)
          );
          if (member.assignedBranchIds.length > 0) {
            member.branchId = member.assignedBranchIds[0];
          }
          if (typeof canReviewReports === "boolean") {
            member.canReviewReports = canReviewReports;
          }
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: member.branchId,
            action: "Executive Branch Access Configured",
            resourceType: "StaffUser",
            resourceId: member.staffCode,
            summary: `Configured ${member.name} (${member.role}) access to [${member.assignedBranchIds.join(", ")}], Review Permission: ${member.canReviewReports}.`,
            ipAddress: req.ip
          });
          return member;
        });
        res.json({ ok: true, assignedBranchIds: updated.assignedBranchIds, canReviewReports: updated.canReviewReports });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to assign branches." });
      }
    }
  );
  router.post(
    "/staff/executive-reviews",
    requireStaff(["General Manager", "Super Administrator"]),
    async (req, res) => {
      const { branchId, reportScope, decision, comment } = req.body ?? {};
      const cleanComment = sanitizePlainText(comment, 400);
      if (!cleanComment) {
        res.status(400).json({ error: "Enter a review comment or observation." });
        return;
      }
      try {
        const review = await withTransaction((db) => {
          const actorRecord = db.staff.find((s) => s.id === req.staffUser.id);
          if ((req.staffUser.role === "Managing Director" || req.staffUser.role === "General Manager") && actorRecord?.canReviewReports === false) {
            throw new Error("Your executive account is currently configured as View-Only without report-review permission.");
          }
          const targetBranchId = branchId || req.staffUser.branchId || "br_vi";
          const targetBranchObj = targetBranchId === "ALL" ? null : db.branches.find((b) => b.id === targetBranchId);
          const branchName = targetBranchId === "ALL" ? "Consolidated Group (All Assigned Branches)" : targetBranchObj?.name || targetBranchId;
          if (targetBranchId !== "ALL" && (req.staffUser.role === "Managing Director" || req.staffUser.role === "General Manager") && (actorRecord?.assignedBranchIds && !actorRecord.assignedBranchIds.includes(targetBranchId) || !targetBranchObj || targetBranchObj.active === false)) {
            throw new Error("This branch is either deactivated or not assigned to your executive dashboard.");
          }
          if (typeof db.counters.execReview !== "number") {
            db.counters.execReview = db.executiveReviews.length + 1;
          }
          const seq = db.counters.execReview++;
          const reviewRef = `EXR-2611-${String(seq).padStart(2, "0")}`;
          const created = {
            id: `exr_${Date.now()}_${seq}`,
            reviewRef,
            executiveStaffId: req.staffUser.id,
            executiveName: req.staffUser.name,
            executiveRole: req.staffUser.role,
            branchId: targetBranchId,
            branchName,
            reportScope: sanitizePlainText(reportScope || "Executive Financial & Operations Report", 120),
            decision: ["Acknowledged", "Flagged for Action", "Approved"].includes(decision) ? decision : "Acknowledged",
            comment: cleanComment,
            createdAt: (/* @__PURE__ */ new Date()).toISOString()
          };
          db.executiveReviews.unshift(created);
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: targetBranchId === "ALL" ? req.staffUser.branchId : targetBranchId,
            action: `Executive Report ${created.decision}`,
            resourceType: "ExecutiveReportReview",
            resourceId: reviewRef,
            summary: `${req.staffUser.role} ${req.staffUser.name} ${created.decision.toLowerCase()} ${created.reportScope} (${branchName}): ${cleanComment}`,
            ipAddress: req.ip
          });
          return created;
        });
        res.status(201).json({ review });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to submit executive review." });
      }
    }
  );
  router.post(
    "/staff/transfers/staff",
    requireStaff(["Supervisor"]),
    async (req, res) => {
      const { staffId, toBranchId, effectiveDate, reason } = req.body ?? {};
      const cleanReason = sanitizePlainText(reason, 280);
      if (!staffId || !toBranchId || cleanReason.length < 4) {
        res.status(400).json({ error: "Select staff member, receiving branch, and transfer reason." });
        return;
      }
      try {
        const transfer = await withTransaction((db) => {
          const member = db.staff.find((s) => s.id === staffId);
          if (!member) throw new Error("Staff member not found.");
          if (member.role === "Managing Director" || member.role === "General Manager") {
            throw new Error("Executive MD/GM branch assignments can only be modified by the Super Administrator.");
          }
          const toBranch = db.branches.find((b) => b.id === toBranchId && b.active);
          if (!toBranch) throw new Error("Receiving branch is not found or inactive.");
          const fromBranchId = member.branchId || "br_vi";
          if (fromBranchId === toBranchId) {
            throw new Error("Staff member is already assigned to the selected receiving branch.");
          }
          const fromBranch = db.branches.find((b) => b.id === fromBranchId);
          if (typeof db.counters.transfer !== "number") {
            db.counters.transfer = db.branchTransfers.length + 1;
          }
          const seq = db.counters.transfer++;
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const trf = {
            id: `trf_${Date.now()}_${seq}`,
            transferRef: `TRF-2611-${String(seq).padStart(2, "0")}`,
            transferType: "Staff",
            subjectId: member.id,
            subjectName: member.name,
            fromBranchId,
            fromBranchName: fromBranch?.name || fromBranchId,
            toBranchId: toBranch.id,
            toBranchName: toBranch.name,
            effectiveDate: effectiveDate || getLagosDateString(),
            reason: cleanReason,
            status: "Approved & Completed",
            initiatedByStaffId: req.staffUser.id,
            initiatedByName: req.staffUser.name,
            approvedByStaffId: req.staffUser.id,
            approvedByName: req.staffUser.name,
            createdAt: nowIso,
            resolvedAt: nowIso
          };
          member.branchId = toBranch.id;
          db.branchTransfers.unshift(trf);
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: fromBranchId,
            action: "Staff Branch Transfer Approved",
            resourceType: "BranchTransfer",
            resourceId: trf.transferRef,
            summary: `Supervisor ${req.staffUser.name} transferred ${member.name} (${member.staffCode}) from ${trf.fromBranchName} to ${trf.toBranchName}. Reason: ${cleanReason}`,
            ipAddress: req.ip
          });
          return trf;
        });
        res.status(201).json({ transfer });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Staff branch transfer failed." });
      }
    }
  );
  router.post(
    "/staff/transfers/guest",
    requireStaff(["Supervisor"]),
    async (req, res) => {
      const { reservationId, toBranchId, targetRoomId, reason } = req.body ?? {};
      const cleanReason = sanitizePlainText(reason, 280);
      if (!reservationId || !toBranchId || cleanReason.length < 4) {
        res.status(400).json({ error: "Select guest reservation, receiving branch, and transfer reason." });
        return;
      }
      try {
        const transfer = await withTransaction((db) => {
          const reservation = db.reservations.find((r) => r.id === reservationId);
          if (!reservation) throw new Error("Guest reservation not found.");
          if (reservation.status !== "Checked In" && reservation.status !== "Confirmed") {
            throw new Error("Only active Confirmed or Checked-In guests can be transferred between branches.");
          }
          const toBranch = db.branches.find((b) => b.id === toBranchId && b.active);
          if (!toBranch) throw new Error("Receiving branch is not found or inactive.");
          const fromBranchId = reservation.branchId || "br_vi";
          if (fromBranchId === toBranchId) {
            throw new Error("Guest is already registered at the selected receiving branch.");
          }
          const fromBranch = db.branches.find((b) => b.id === fromBranchId);
          const receivingRoom = targetRoomId ? db.rooms.find(
            (r) => r.id === targetRoomId && r.branchId === toBranch.id && (r.status === "Available" || r.status === "Inspected")
          ) : db.rooms.find(
            (r) => r.branchId === toBranch.id && (r.status === "Available" || r.status === "Inspected")
          );
          if (!receivingRoom) {
            throw new Error(`No available room found at ${toBranch.name} to receive this guest.`);
          }
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const oldRoom = db.rooms.find((r) => r.id === reservation.roomId);
          if (oldRoom && oldRoom.activeReservationId === reservation.id) {
            oldRoom.status = reservation.status === "Checked In" ? "Awaiting Cleaning" : "Available";
            oldRoom.activeReservationId = null;
            oldRoom.activeFolioId = null;
            oldRoom.activeRfidCardId = null;
            oldRoom.notes = `Guest transferred to ${toBranch.name} (${receivingRoom.roomNumber}).`;
          }
          for (const card of db.rfidCards) {
            if (card.reservationId === reservation.id && card.status === "Active") {
              card.status = card.boundRoomId === oldRoom?.id ? "Standby" : "Revoked";
              card.lockSyncStatus = "Deactivated";
              card.revokedAt = nowIso;
              card.roomId = null;
              card.roomNumber = null;
              card.reservationId = null;
              card.guestName = null;
              card.expiresAt = null;
            }
          }
          reservation.branchId = toBranch.id;
          reservation.roomId = receivingRoom.id;
          reservation.roomNumber = receivingRoom.roomNumber;
          receivingRoom.status = reservation.status === "Checked In" ? "Occupied" : "Reserved";
          receivingRoom.activeReservationId = reservation.id;
          receivingRoom.activeFolioId = reservation.folioId;
          receivingRoom.notes = `Transferred from ${fromBranch?.name || fromBranchId} \xB7 ${cleanReason}`;
          let balanceNgn = 0;
          if (reservation.folioId) {
            const folio = db.folios.find((f) => f.id === reservation.folioId);
            if (folio) {
              folio.branchId = toBranch.id;
              folio.roomId = receivingRoom.id;
              folio.roomNumber = receivingRoom.roomNumber;
              balanceNgn = folio.balanceNgn;
            }
          }
          if (typeof db.counters.transfer !== "number") {
            db.counters.transfer = db.branchTransfers.length + 1;
          }
          const seq = db.counters.transfer++;
          const trf = {
            id: `trf_${Date.now()}_${seq}`,
            transferRef: `TRF-2611-${String(seq).padStart(2, "0")}`,
            transferType: "Guest",
            subjectId: reservation.id,
            subjectName: reservation.guestName,
            fromBranchId,
            fromBranchName: fromBranch?.name || fromBranchId,
            toBranchId: toBranch.id,
            toBranchName: toBranch.name,
            effectiveDate: getLagosDateString(),
            reason: cleanReason,
            folioId: reservation.folioId,
            reservationId: reservation.id,
            transferredBalanceNgn: balanceNgn,
            newRoomNumber: receivingRoom.roomNumber,
            status: "Approved & Completed",
            initiatedByStaffId: req.staffUser.id,
            initiatedByName: req.staffUser.name,
            approvedByStaffId: req.staffUser.id,
            approvedByName: req.staffUser.name,
            createdAt: nowIso,
            resolvedAt: nowIso
          };
          db.branchTransfers.unshift(trf);
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: fromBranchId,
            action: "Guest Branch Transfer Approved",
            resourceType: "BranchTransfer",
            resourceId: trf.transferRef,
            summary: `Supervisor ${req.staffUser.name} transferred guest ${reservation.guestName} (${reservation.bookingRef}) to ${toBranch.name} Rm ${receivingRoom.roomNumber} with \u20A6${balanceNgn.toLocaleString("en-NG")} carried balance.`,
            ipAddress: req.ip
          });
          return trf;
        });
        res.status(201).json({ transfer });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Guest transfer failed." });
      }
    }
  );
  router.post(
    "/staff/reservations/run-auto-checkout",
    requireStaff(["Super Administrator", "Administrator", "Supervisor", "Receptionist"]),
    async (req, res) => {
      try {
        const count = await withTransaction((db) => applyAutomatedCheckoutSweepOnDb(db));
        res.json({ processedCount: count });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Auto-checkout sweep failed." });
      }
    }
  );
  router.post(
    "/staff/reservations/:id/extend",
    requireStaff(["Super Administrator", "Administrator", "Supervisor", "Receptionist"]),
    async (req, res) => {
      const { additionalDays, reason } = req.body ?? {};
      const days = Math.round(Number(additionalDays || 0));
      const cleanReason = sanitizePlainText(reason || "Guest stay extension requested at reception", 240);
      if (days < 1 || days > 30) {
        res.status(400).json({ error: "Additional days must be between 1 and 30." });
        return;
      }
      try {
        const outcome = await withTransaction((db) => {
          const reservation = db.reservations.find((r) => r.id === req.params.id);
          if (!reservation) throw new Error("Reservation not found.");
          if (reservation.status !== "Checked In" && reservation.status !== "Confirmed") {
            throw new Error("Only Confirmed or Checked-In stays can be extended.");
          }
          const prevDate = reservation.checkOutDate;
          const prevCutoff = reservation.scheduledCheckOutAt || buildScheduledCheckOutIso(prevDate);
          const newDate = addDaysToDateString(prevDate, days);
          const newCutoff = buildScheduledCheckOutIso(newDate);
          const extraCharge = days * reservation.nightlyRateNgn;
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const requiresApproval = days > 3 && req.staffUser.role === "Receptionist";
          if (!Array.isArray(reservation.extensions)) reservation.extensions = [];
          const extRec = {
            id: `ext_${Date.now()}`,
            extensionRef: `EXT-${reservation.bookingRef}-${reservation.extensions.length + 1}`,
            additionalDays: days,
            previousCheckOutDate: prevDate,
            newCheckOutDate: newDate,
            previousScheduledCheckOutAt: prevCutoff,
            newScheduledCheckOutAt: newCutoff,
            additionalChargeNgn: extraCharge,
            reason: cleanReason,
            status: requiresApproval ? "Pending Approval" : "Approved & Applied",
            requestedByStaffId: req.staffUser.id,
            requestedByName: req.staffUser.name,
            authorizedByName: requiresApproval ? null : req.staffUser.name,
            createdAt: nowIso,
            resolvedAt: requiresApproval ? null : nowIso
          };
          reservation.extensions.unshift(extRec);
          if (requiresApproval) {
            reservation.extensionStatus = "Pending Approval";
            const aprSeq = db.counters.approval++;
            db.approvals.unshift({
              id: `apr_${Date.now()}_${aprSeq}`,
              branchId: reservation.branchId || "br_vi",
              reqRef: `APR-2611-${String(aprSeq).padStart(2, "0")}`,
              requestType: "Stay Extension",
              department: "Front Desk",
              title: `Stay Extension +${days} days (${reservation.guestName} \xB7 Rm ${reservation.roomNumber})`,
              description: `Extend ${reservation.bookingRef} from ${prevDate} to ${newDate} (+\u20A6${extraCharge.toLocaleString("en-NG")}). Reason: ${cleanReason}`,
              amountNgn: extraCharge,
              targetId: `${reservation.id}:${extRec.id}`,
              requestedByStaffId: req.staffUser.id,
              requestedByName: req.staffUser.name,
              status: "Pending",
              reviewedByName: null,
              reviewNotes: "",
              createdAt: nowIso,
              resolvedAt: null
            });
            recordSecurityAudit(db, {
              actorStaffId: req.staffUser.id,
              actorName: req.staffUser.name,
              actorRole: req.staffUser.role,
              branchId: reservation.branchId || "br_vi",
              action: "Stay Extension Queued for Approval",
              resourceType: "Reservation",
              resourceId: reservation.bookingRef,
              summary: `Requested +${days} day extension awaiting authorization; RFID cutoff remains ${prevCutoff}.`,
              ipAddress: req.ip
            });
            return { reservation, extension: extRec, pendingApproval: true };
          }
          reservation.checkOutDate = newDate;
          reservation.scheduledCheckOutAt = newCutoff;
          reservation.nights += days;
          reservation.roomSubtotalNgn += extraCharge;
          reservation.extensionStatus = "Extended";
          for (const card of db.rfidCards) {
            if (card.reservationId === reservation.id && (card.status === "Active" || card.status === "Expired")) {
              card.status = "Active";
              card.autoExpired = false;
              card.revokedAt = null;
              card.expiresAt = newCutoff;
            }
          }
          if (reservation.folioId) {
            const txSeq = db.counters.tx++;
            const txRef = `TX-${String(txSeq).padStart(4, "0")}`;
            db.folioEntries.unshift({
              id: `fe_${Date.now()}_${txSeq}`,
              branchId: reservation.branchId || "br_vi",
              folioId: reservation.folioId,
              entryType: "Charge",
              department: "Accommodation",
              salesPoint: "Front Desk",
              description: `Stay Extension (+${days} nights to ${newDate} 2:00 PM WAT)`,
              amountNgn: extraCharge,
              paymentMethod: "N/A",
              transactionRef: txRef,
              staffId: req.staffUser.id,
              staffName: req.staffUser.name,
              createdAt: nowIso
            });
            recalculateFolio(db, reservation.folioId);
          }
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: reservation.branchId || "br_vi",
            action: "Stay Extension Applied & RFID Extended",
            resourceType: "Reservation",
            resourceId: reservation.bookingRef,
            summary: `Extended ${reservation.guestName} (Rm ${reservation.roomNumber}) by +${days} day(s) to ${newDate} 14:00 WAT (+\u20A6${extraCharge.toLocaleString("en-NG")}).`,
            ipAddress: req.ip
          });
          return { reservation, extension: extRec, pendingApproval: false };
        });
        res.json(outcome);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to extend stay." });
      }
    }
  );
  router.post(
    "/staff/inventory/damaged",
    requireStaff(["Super Administrator", "Administrator", "Supervisor", "Inventory", "Cost Control", "Waiter"]),
    async (req, res) => {
      const { itemId, category, quantity, location, dateIdentified, reason, evidenceName, evidenceDataUrl } = req.body ?? {};
      const qty = Math.max(0, Number(quantity || 0));
      const cleanReason = sanitizePlainText(reason, 320);
      if (!itemId || qty <= 0 || cleanReason.length < 4) {
        res.status(400).json({ error: "Select stock item, positive quantity, and detailed reason." });
        return;
      }
      try {
        const report = await withTransaction((db) => {
          const item = db.inventoryItems.find((i) => i.id === itemId);
          if (!item) throw new Error("Inventory item not found.");
          const loc = location === "Department" ? "Department" : "Central Store";
          const available = loc === "Department" ? item.departmentStock : item.storeStock;
          if (qty > available) {
            throw new Error(`Reported quantity (${qty}) exceeds current ${loc} stock (${available} ${item.unit}).`);
          }
          if (typeof db.counters.damaged !== "number") {
            db.counters.damaged = db.damagedStockReports.length + 1;
          }
          const seq = db.counters.damaged++;
          const created = {
            id: `dmg_${Date.now()}_${seq}`,
            reportRef: `DMG-2611-${String(seq).padStart(2, "0")}`,
            branchId: item.branchId || req.staffUser.branchId || "br_vi",
            itemId: item.id,
            itemName: item.name,
            sku: item.sku,
            category: ["Damaged", "Expired", "Spoiled", "Missing / Unaccounted", "Unusable"].includes(category) ? category : "Damaged",
            quantity: qty,
            unit: item.unit,
            location: loc,
            department: item.department,
            dateIdentified: dateIdentified || getLagosDateString(),
            reason: cleanReason,
            reportedByStaffId: req.staffUser.id,
            reportedByName: req.staffUser.name,
            evidenceName: sanitizePlainText(evidenceName || "Inspection Evidence Attached", 140),
            evidenceDataUrl: typeof evidenceDataUrl === "string" && evidenceDataUrl.startsWith("data:image/") ? evidenceDataUrl.slice(0, 25e4) : "",
            estimatedValueNgn: Math.round(qty * item.unitCostNgn),
            status: "Pending Audit Approval",
            reviewedByStaffId: null,
            reviewedByName: null,
            reviewNote: "",
            rejectionReason: "",
            createdAt: (/* @__PURE__ */ new Date()).toISOString(),
            resolvedAt: null
          };
          db.damagedStockReports.unshift(created);
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: created.branchId,
            action: "Damaged/Expired Stock Reported",
            resourceType: "DamagedStockReport",
            resourceId: created.reportRef,
            summary: `Flagged ${qty} ${item.unit} of ${item.name} (${created.category}) worth \u20A6${created.estimatedValueNgn.toLocaleString("en-NG")} for Auditor approval.`,
            ipAddress: req.ip
          });
          return created;
        });
        res.status(201).json({ report });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to submit damaged stock report." });
      }
    }
  );
  router.post(
    "/staff/inventory/damaged/:id/review",
    requireStaff(["Auditor"]),
    async (req, res) => {
      const { decision, reviewNote, rejectionReason } = req.body ?? {};
      if (decision !== "Approve" && decision !== "Reject") {
        res.status(400).json({ error: "Decision must be Approve or Reject." });
        return;
      }
      if (decision === "Reject" && sanitizePlainText(rejectionReason, 240).length < 4) {
        res.status(400).json({ error: "Provide a clear reason when rejecting a stock write-off." });
        return;
      }
      try {
        const report = await withTransaction((db) => {
          const target = db.damagedStockReports.find((d) => d.id === req.params.id);
          if (!target) throw new Error("Damaged stock report not found.");
          if (target.status !== "Pending Audit Approval") {
            throw new Error(`Report ${target.reportRef} has already been resolved.`);
          }
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          target.reviewedByStaffId = req.staffUser.id;
          target.reviewedByName = req.staffUser.name;
          target.reviewNote = sanitizePlainText(reviewNote || "", 280);
          target.resolvedAt = nowIso;
          if (decision === "Reject") {
            target.status = "Rejected";
            target.rejectionReason = sanitizePlainText(rejectionReason, 280);
            recordSecurityAudit(db, {
              actorStaffId: req.staffUser.id,
              actorName: req.staffUser.name,
              actorRole: req.staffUser.role,
              branchId: target.branchId,
              action: "Damaged Stock Write-Off Rejected",
              resourceType: "DamagedStockReport",
              resourceId: target.reportRef,
              summary: `Auditor rejected write-off ${target.reportRef} (${target.itemName}): ${target.rejectionReason}`,
              ipAddress: req.ip
            });
            return target;
          }
          const item = db.inventoryItems.find((i) => i.id === target.itemId);
          if (!item) throw new Error("Linked inventory item not found.");
          const prevStock = target.location === "Department" ? item.departmentStock : item.storeStock;
          if (target.quantity > prevStock) {
            throw new Error(`Insufficient ${target.location} balance to write off ${target.quantity} ${item.unit}.`);
          }
          const nextStock = prevStock - target.quantity;
          if (target.location === "Department") {
            item.departmentStock = nextStock;
          } else {
            item.storeStock = nextStock;
            item.currentStock = nextStock;
          }
          target.status = "Approved & Written Off";
          const dmgShiftDate = getLagosShiftDateFromIso(nowIso);
          const dmgOpenShift = db.shiftReports.find(
            (s) => s.staffId === req.staffUser.id && s.shiftDate === dmgShiftDate && s.status === "Open"
          );
          db.inventoryMovements.unshift({
            id: `imv_dmg_${Date.now()}`,
            branchId: target.branchId,
            itemId: item.id,
            itemName: item.name,
            department: target.department,
            location: target.location,
            movementType: "Write-Off",
            quantityDelta: -target.quantity,
            previousStock: prevStock,
            newStock: nextStock,
            reference: target.reportRef,
            unitCostNgn: item.unitCostNgn,
            notes: `Auditor approved ${target.category} write-off: ${target.reason}`,
            staffId: req.staffUser.id,
            staffName: req.staffUser.name,
            shiftDate: dmgShiftDate,
            shiftRef: dmgOpenShift?.shiftRef || `24H-${dmgShiftDate}`,
            issuedTo: `${target.department} (${target.location})`,
            createdAt: nowIso
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: target.branchId,
            action: "Damaged Stock Write-Off Approved",
            resourceType: "DamagedStockReport",
            resourceId: target.reportRef,
            summary: `Auditor ${req.staffUser.name} approved write-off of ${target.quantity} ${target.unit} ${target.itemName} (\u20A6${target.estimatedValueNgn.toLocaleString("en-NG")}) from ${target.location}.`,
            ipAddress: req.ip
          });
          return target;
        });
        res.json({ report });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to review damaged stock report." });
      }
    }
  );
  router.post(
    "/staff/cost-control/market-lists",
    requireStaff(["Cost Control", "Inventory", "Supervisor", "Administrator", "Super Administrator"]),
    async (req, res) => {
      const { title, department, listDate, items } = req.body ?? {};
      if (!title || !Array.isArray(items) || items.length === 0) {
        res.status(400).json({ error: "Market list title and at least one item line are required." });
        return;
      }
      try {
        const list = await withTransaction((db) => {
          if (typeof db.counters.marketList !== "number") {
            db.counters.marketList = db.marketLists.length + 1;
          }
          const seq = db.counters.marketList++;
          const normalized = items.map((line) => ({
            itemName: sanitizePlainText(line.itemName, 120),
            inventoryItemId: line.inventoryItemId || null,
            unit: sanitizePlainText(line.unit || "units", 30),
            qty: Math.max(0.1, Number(line.qty || 1)),
            marketPriceNgn: Math.max(0, Math.round(Number(line.marketPriceNgn || 0))),
            actualPaidPriceNgn: Math.max(0, Math.round(Number(line.actualPaidPriceNgn || line.marketPriceNgn || 0))),
            supplierName: sanitizePlainText(line.supplierName || "Local Wholesale Market", 100)
          }));
          const totalEstimatedNgn = Math.round(
            normalized.reduce((s, i) => s + i.qty * i.marketPriceNgn, 0)
          );
          const totalActualNgn = Math.round(
            normalized.reduce((s, i) => s + i.qty * i.actualPaidPriceNgn, 0)
          );
          const created = {
            id: `mkt_${Date.now()}_${seq}`,
            listRef: `MKT-2611-${String(seq).padStart(2, "0")}`,
            branchId: req.staffUser.branchId || "br_vi",
            title: sanitizePlainText(title, 140),
            department: department || "Restaurant",
            listDate: listDate || getLagosDateString(),
            items: normalized,
            totalEstimatedNgn,
            totalActualNgn,
            varianceNgn: totalActualNgn - totalEstimatedNgn,
            status: req.staffUser.role === "Cost Control" ? "Verified by Cost Control" : "Draft",
            createdByName: req.staffUser.name,
            verifiedByName: req.staffUser.role === "Cost Control" ? req.staffUser.name : null,
            createdAt: (/* @__PURE__ */ new Date()).toISOString()
          };
          db.marketLists.unshift(created);
          return created;
        });
        res.status(201).json({ marketList: list });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to save market list." });
      }
    }
  );
  router.post(
    "/staff/corporate-accounts",
    requireStaff(["Super Administrator", "Administrator", "Supervisor", "Receptionist"]),
    async (req, res) => {
      const {
        organizationName,
        contactPerson,
        contactEmail,
        contactPhone,
        agreedRateDiscountPct,
        creditLimitNgn,
        paymentTerms,
        surchargeType,
        surchargePct,
        surchargeFixedNgn,
        surchargeNgn,
        surchargeDescription,
        notes
      } = req.body ?? {};
      const cleanOrg = sanitizePlainText(organizationName, 140);
      if (!cleanOrg) {
        res.status(400).json({ error: "Corporate organization name is required." });
        return;
      }
      try {
        const account = await withTransaction((db) => {
          if (typeof db.counters.corporate !== "number") {
            db.counters.corporate = 1002;
          }
          const seq = db.counters.corporate++;
          const resolvedType = ["None", "Percentage", "Fixed", "Both"].includes(surchargeType) ? surchargeType : Number(surchargeNgn || surchargeFixedNgn || 0) > 0 ? "Fixed" : "None";
          const cleanPct = resolvedType === "Percentage" || resolvedType === "Both" ? Math.max(0, Math.min(100, Number(surchargePct || 0))) : 0;
          const cleanFixed = resolvedType === "Fixed" || resolvedType === "Both" ? Math.max(0, Math.round(Number(surchargeFixedNgn ?? surchargeNgn ?? 0))) : 0;
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const created = {
            id: `corp_${Date.now()}_${seq}`,
            accountNumber: `CORP-${seq}`,
            branchId: req.staffUser.branchId || "br_vi",
            organizationName: cleanOrg,
            contactPerson: sanitizePlainText(contactPerson || "Corporate Admin", 100),
            contactEmail: sanitizePlainText(contactEmail || "", 120),
            contactPhone: sanitizePlainText(contactPhone || "", 40),
            agreedRateDiscountPct: Math.max(0, Math.min(50, Number(agreedRateDiscountPct || 0))),
            creditLimitNgn: Math.max(0, Math.round(Number(creditLimitNgn || 2e6))),
            paymentTerms: ["Net 15", "Net 30", "Prepaid", "On Checkout"].includes(paymentTerms) ? paymentTerms : "Net 15",
            surchargeType: resolvedType,
            surchargePct: cleanPct,
            surchargeFixedNgn: cleanFixed,
            surchargeNgn: cleanFixed,
            surchargeDescription: sanitizePlainText(surchargeDescription || "", 160),
            surchargeUpdatedByName: req.staffUser.name,
            surchargeUpdatedAt: nowIso,
            status: "Active",
            notes: sanitizePlainText(notes || "", 280),
            createdByName: req.staffUser.name,
            createdAt: nowIso
          };
          db.corporateAccounts.unshift(created);
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: created.branchId,
            action: "Corporate Account Created",
            resourceType: "CorporateAccount",
            resourceId: created.accountNumber,
            summary: `Registered corporate account ${created.organizationName} (${created.accountNumber}, surcharge: ${resolvedType} ${cleanPct}% / \u20A6${cleanFixed.toLocaleString("en-NG")}).`,
            ipAddress: req.ip
          });
          return created;
        });
        res.status(201).json({ account });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to create corporate account." });
      }
    }
  );
  router.patch(
    "/staff/corporate-accounts/:id",
    requireStaff(["Super Administrator", "Administrator", "Supervisor"]),
    async (req, res) => {
      if (req.staffUser.role === "Supervisor" && req.staffUser.supervisorUnit !== "Front Desk & Rooms" && req.staffUser.supervisorUnit !== "Finance & Accounts") {
        res.status(403).json({ error: "Only authorized Front Desk / Finance / Admin staff can modify corporate surcharge terms." });
        return;
      }
      const {
        agreedRateDiscountPct,
        creditLimitNgn,
        paymentTerms,
        surchargeType,
        surchargePct,
        surchargeFixedNgn,
        surchargeDescription,
        status,
        notes
      } = req.body ?? {};
      try {
        const account = await withTransaction((db) => {
          const corp = db.corporateAccounts.find((c) => c.id === req.params.id);
          if (!corp) throw new Error("Corporate account not found.");
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          if (agreedRateDiscountPct !== void 0) {
            corp.agreedRateDiscountPct = Math.max(0, Math.min(50, Number(agreedRateDiscountPct || 0)));
          }
          if (creditLimitNgn !== void 0) {
            corp.creditLimitNgn = Math.max(0, Math.round(Number(creditLimitNgn || 0)));
          }
          if (["Net 15", "Net 30", "Prepaid", "On Checkout"].includes(paymentTerms)) {
            corp.paymentTerms = paymentTerms;
          }
          if (["Active", "Suspended"].includes(status)) {
            corp.status = status;
          }
          if (notes !== void 0) corp.notes = sanitizePlainText(notes, 280);
          if (surchargeType !== void 0 || surchargePct !== void 0 || surchargeFixedNgn !== void 0) {
            const resolvedType = ["None", "Percentage", "Fixed", "Both"].includes(surchargeType) ? surchargeType : corp.surchargeType || "None";
            const cleanPct = resolvedType === "Percentage" || resolvedType === "Both" ? Math.max(0, Math.min(100, Number(surchargePct ?? corp.surchargePct ?? 0))) : 0;
            const cleanFixed = resolvedType === "Fixed" || resolvedType === "Both" ? Math.max(0, Math.round(Number(surchargeFixedNgn ?? corp.surchargeFixedNgn ?? 0))) : 0;
            corp.surchargeType = resolvedType;
            corp.surchargePct = cleanPct;
            corp.surchargeFixedNgn = cleanFixed;
            corp.surchargeNgn = cleanFixed;
            if (surchargeDescription !== void 0) {
              corp.surchargeDescription = sanitizePlainText(surchargeDescription, 160);
            }
            corp.surchargeUpdatedByName = req.staffUser.name;
            corp.surchargeUpdatedAt = nowIso;
            db.activityLogs.unshift({
              id: `act_cs_${Date.now()}`,
              branchId: corp.branchId,
              action: "Corporate Account Surcharge Updated",
              department: "Finance",
              actorName: req.staffUser.name,
              actorRole: req.staffUser.role,
              details: `${corp.organizationName} (${corp.accountNumber}): Surcharge set to ${resolvedType} (${cleanPct}% + \u20A6${cleanFixed.toLocaleString("en-NG")})`,
              createdAt: nowIso
            });
            recordSecurityAudit(db, {
              actorStaffId: req.staffUser.id,
              actorName: req.staffUser.name,
              actorRole: req.staffUser.role,
              branchId: corp.branchId,
              action: "Corporate Surcharge Policy Configured",
              resourceType: "CorporateAccount",
              resourceId: corp.accountNumber,
              summary: `Updated surcharge terms on ${corp.organizationName}: ${resolvedType} (${cleanPct}% + \u20A6${cleanFixed.toLocaleString("en-NG")}).`,
              ipAddress: req.ip
            });
          }
          return corp;
        });
        res.json({ account });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to update corporate account." });
      }
    }
  );
  function applySurchargeToFolioRecord(db, folio, params, actor, ipAddress) {
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const prevType = folio.surchargeType || "None";
    const prevPct = folio.surchargePct || 0;
    const prevFixed = folio.surchargeFixedNgn || 0;
    db.folioEntries = db.folioEntries.filter(
      (e) => !(e.folioId === folio.id && e.isCorporateSurcharge)
    );
    const baseSubtotalNgn = db.folioEntries.filter((e) => e.folioId === folio.id && e.voidStatus !== "Voided" && e.entryType === "Charge").reduce((sum, e) => sum + e.amountNgn, 0);
    const calc = computeCorporateSurcharge(
      baseSubtotalNgn,
      params.surchargeType,
      params.surchargePct,
      params.surchargeFixedNgn
    );
    const cleanDesc = sanitizePlainText(params.description || folio.surchargeDescription || "Corporate Folio Surcharge", 140) || "Corporate Folio Surcharge";
    folio.surchargeType = params.surchargeType;
    folio.surchargePct = params.surchargeType === "Percentage" || params.surchargeType === "Both" ? params.surchargePct : 0;
    folio.surchargeFixedNgn = params.surchargeType === "Fixed" || params.surchargeType === "Both" ? params.surchargeFixedNgn : 0;
    folio.surchargeAmountNgn = calc.totalAmountNgn;
    folio.surchargeDescription = cleanDesc;
    folio.surchargeUpdatedByName = actor.name;
    folio.surchargeUpdatedAt = nowIso;
    if (!Array.isArray(folio.surchargeAuditLog)) folio.surchargeAuditLog = [];
    folio.surchargeAuditLog.unshift({
      id: `slog_${Date.now()}`,
      previousType: prevType,
      previousPct: prevPct,
      previousFixedNgn: prevFixed,
      newType: folio.surchargeType,
      newPct: folio.surchargePct,
      newFixedNgn: folio.surchargeFixedNgn,
      calculatedAmountNgn: calc.totalAmountNgn,
      subtotalNgn: baseSubtotalNgn,
      note: sanitizePlainText(params.note || "", 180),
      actorStaffId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      createdAt: nowIso
    });
    if (params.surchargeType !== "None" && calc.totalAmountNgn > 0) {
      const rateLabel = formatSurchargeRateLabel(
        folio.surchargeType,
        folio.surchargePct,
        folio.surchargeFixedNgn,
        calc.pctAmountNgn
      );
      db.folioEntries.push({
        id: `fe_cs_${Date.now()}`,
        branchId: folio.branchId || "br_vi",
        folioId: folio.id,
        entryType: "Charge",
        department: "Other Services",
        salesPoint: "Front Desk",
        description: `Corporate Surcharge [${rateLabel}]: ${cleanDesc}`,
        amountNgn: calc.totalAmountNgn,
        paymentMethod: "Corporate Account",
        transactionRef: `${folio.corporateAccountNumber || folio.folioNumber}-SUR`,
        staffId: actor.id,
        staffName: actor.name,
        isCorporateSurcharge: true,
        surchargeMeta: {
          type: folio.surchargeType,
          pct: folio.surchargePct,
          fixedNgn: folio.surchargeFixedNgn,
          subtotalNgn: baseSubtotalNgn
        },
        createdAt: nowIso
      });
    }
    recalculateFolio(db, folio.id);
    db.activityLogs.unshift({
      id: `act_fsur_${Date.now()}`,
      branchId: folio.branchId || "br_vi",
      action: "Corporate Folio Surcharge Updated",
      department: "Front Desk",
      actorName: actor.name,
      actorRole: actor.role,
      details: `${folio.folioNumber} (${folio.guestName}): ${params.surchargeType} (${folio.surchargePct}% on \u20A6${baseSubtotalNgn.toLocaleString("en-NG")} + \u20A6${folio.surchargeFixedNgn.toLocaleString("en-NG")}) = \u20A6${calc.totalAmountNgn.toLocaleString("en-NG")}`,
      createdAt: nowIso
    });
    recordSecurityAudit(db, {
      actorStaffId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      branchId: folio.branchId || "br_vi",
      action: "Folio Corporate Surcharge Modified",
      resourceType: "Folio",
      resourceId: folio.folioNumber,
      summary: `Applied ${params.surchargeType} surcharge (\u20A6${calc.totalAmountNgn.toLocaleString("en-NG")}) on ${folio.folioNumber}.`,
      ipAddress
    });
    return folio;
  }
  router.patch(
    "/staff/folios/:id/surcharge",
    requireStaff(["Super Administrator", "Administrator", "Supervisor"]),
    async (req, res) => {
      if (req.staffUser.role === "Supervisor" && req.staffUser.supervisorUnit !== "Front Desk & Rooms" && req.staffUser.supervisorUnit !== "Finance & Accounts") {
        res.status(403).json({
          error: "Only authorized Administrators or Front Desk/Finance Supervisors may configure folio surcharges."
        });
        return;
      }
      const { surchargeType, surchargePct, surchargeFixedNgn, surchargeDescription, note } = req.body ?? {};
      const resolvedType = ["None", "Percentage", "Fixed", "Both"].includes(surchargeType) ? surchargeType : "Fixed";
      try {
        const folio = await withTransaction((db) => {
          const target = db.folios.find((f) => f.id === req.params.id);
          if (!target) throw new Error("Guest folio not found.");
          if (target.status === "Closed") throw new Error("Cannot alter surcharge on a closed folio.");
          return applySurchargeToFolioRecord(
            db,
            target,
            {
              surchargeType: resolvedType,
              surchargePct: Math.max(0, Math.min(100, Number(surchargePct || 0))),
              surchargeFixedNgn: Math.max(0, Math.round(Number(surchargeFixedNgn || 0))),
              description: surchargeDescription,
              note
            },
            req.staffUser,
            req.ip
          );
        });
        res.json({ folio });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to update folio surcharge." });
      }
    }
  );
  router.post(
    "/staff/corporate-accounts/:id/link-folio",
    requireStaff(["Super Administrator", "Administrator", "Supervisor", "Receptionist"]),
    async (req, res) => {
      const { folioId, applyAgreedDiscount, applySurcharge } = req.body ?? {};
      if (!folioId) {
        res.status(400).json({ error: "folioId is required." });
        return;
      }
      try {
        const result = await withTransaction((db) => {
          const corp = db.corporateAccounts.find((c) => c.id === req.params.id);
          if (!corp) throw new Error("Corporate account not found.");
          const folio = db.folios.find((f) => f.id === folioId);
          if (!folio) throw new Error("Guest folio not found.");
          if (folio.status === "Closed") throw new Error("Cannot link a closed folio.");
          folio.corporateAccountId = corp.id;
          folio.corporateAccountNumber = corp.accountNumber;
          folio.corporateOrganizationName = corp.organizationName;
          const reservation = db.reservations.find((r) => r.id === folio.reservationId);
          if (reservation) {
            reservation.corporateAccountId = corp.id;
            reservation.corporateAccountNumber = corp.accountNumber;
            reservation.corporateOrganizationName = corp.organizationName;
          }
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          if (applyAgreedDiscount && corp.agreedRateDiscountPct > 0 && folio.totalChargesNgn > 0) {
            const discAmt = Math.round(folio.totalChargesNgn * corp.agreedRateDiscountPct / 100);
            db.folioEntries.unshift({
              id: `fe_cd_${Date.now()}`,
              branchId: folio.branchId || corp.branchId,
              folioId: folio.id,
              entryType: "Discount",
              department: "Accommodation",
              salesPoint: "Front Desk",
              description: `Corporate Agreed Discount (${corp.agreedRateDiscountPct}% \xB7 ${corp.accountNumber})`,
              amountNgn: discAmt,
              paymentMethod: "Corporate Account",
              transactionRef: `${corp.accountNumber}-DISC`,
              staffId: req.staffUser.id,
              staffName: req.staffUser.name,
              createdAt: nowIso
            });
          }
          if (applySurcharge) {
            const corpType = corp.surchargeType || ((corp.surchargeNgn || 0) > 0 ? "Fixed" : "None");
            const corpPct = corp.surchargePct || 0;
            const corpFixed = corp.surchargeFixedNgn ?? corp.surchargeNgn ?? 0;
            if (corpType !== "None" && (corpPct > 0 || corpFixed > 0)) {
              applySurchargeToFolioRecord(
                db,
                folio,
                {
                  surchargeType: corpType,
                  surchargePct: corpPct,
                  surchargeFixedNgn: corpFixed,
                  description: corp.surchargeDescription || `Corporate Surcharge (${corp.accountNumber})`,
                  note: `Inherited corporate terms from ${corp.accountNumber}`
                },
                req.staffUser,
                req.ip
              );
            }
          }
          recalculateFolio(db, folio.id);
          return folio;
        });
        res.json({ folio: result });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to link folio." });
      }
    }
  );
  router.post(
    "/staff/corporate-accounts/:id/group-payment",
    requireStaff(["Super Administrator", "Administrator", "Supervisor", "Receptionist"]),
    async (req, res) => {
      const { paymentMethod, referenceNote, allocations, terminalPayment } = req.body ?? {};
      if (!Array.isArray(allocations) || allocations.length === 0) {
        res.status(400).json({ error: "Specify at least one guest folio allocation." });
        return;
      }
      try {
        const payment = await withTransaction((db) => {
          const corp = db.corporateAccounts.find((c) => c.id === req.params.id);
          if (!corp) throw new Error("Corporate account not found.");
          const cleanNote = sanitizePlainText(referenceNote || "", 220);
          if (typeof db.counters.corpPay !== "number") db.counters.corpPay = 1002;
          const seq = db.counters.corpPay++;
          const paymentRef = `CORP-PAY-${seq}`;
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const method = ["Cash", "POS", "Bank Transfer", "Corporate Account", "Complimentary", "Other"].includes(paymentMethod) ? paymentMethod : "Bank Transfer";
          const normalizedAllocations = [];
          let totalAmountNgn = 0;
          for (const alloc of allocations) {
            const amt = Math.round(Number(alloc.amountNgn || 0));
            if (amt <= 0) continue;
            const folio = db.folios.find(
              (f) => f.id === alloc.folioId && f.corporateAccountId === corp.id
            );
            if (!folio) throw new Error(`Folio ${alloc.folioId} is not linked to ${corp.organizationName}.`);
            if (folio.status === "Closed") {
              throw new Error(`Folio ${folio.folioNumber} is already closed and cannot accept new postings.`);
            }
            if (amt > folio.balanceNgn) {
              throw new Error(
                `Allocation \u20A6${amt.toLocaleString("en-NG")} exceeds outstanding balance (\u20A6${folio.balanceNgn.toLocaleString("en-NG")}) on ${folio.folioNumber}.`
              );
            }
            db.folioEntries.unshift({
              id: `fe_cp_${Date.now()}_${folio.id}`,
              branchId: folio.branchId || corp.branchId,
              folioId: folio.id,
              entryType: "Payment",
              department: "Front Desk",
              salesPoint: "Front Desk",
              description: `Corporate Group Settlement (${corp.organizationName} \xB7 ${paymentRef})`,
              amountNgn: amt,
              paymentMethod: method,
              transactionRef: paymentRef,
              corporatePaymentRef: paymentRef,
              terminalPayment: method === "POS" ? terminalPayment : void 0,
              staffId: req.staffUser.id,
              staffName: req.staffUser.name,
              createdAt: nowIso
            });
            recalculateFolio(db, folio.id);
            normalizedAllocations.push({
              folioId: folio.id,
              folioNumber: folio.folioNumber,
              guestName: folio.guestName,
              roomNumber: folio.roomNumber,
              allocatedNgn: amt
            });
            totalAmountNgn += amt;
          }
          if (totalAmountNgn <= 0 || normalizedAllocations.length === 0) {
            throw new Error("Enter positive allocation amounts for at least one folio.");
          }
          const created = {
            id: `cpay_${Date.now()}_${seq}`,
            paymentRef,
            branchId: corp.branchId,
            corporateAccountId: corp.id,
            corporateAccountNumber: corp.accountNumber,
            organizationName: corp.organizationName,
            totalAmountNgn,
            paymentMethod: method,
            terminalPayment: method === "POS" ? terminalPayment : void 0,
            referenceNote: cleanNote || `Consolidated group settlement across ${normalizedAllocations.length} folios`,
            allocations: normalizedAllocations,
            postedByStaffId: req.staffUser.id,
            postedByName: req.staffUser.name,
            createdAt: nowIso
          };
          db.corporatePayments.unshift(created);
          const txSeq = db.counters.tx++;
          db.ledgerTransactions.unshift({
            id: `tx_cp_${Date.now()}_${txSeq}`,
            branchId: corp.branchId,
            txRef: paymentRef,
            dateLagos: getLagosDateString(),
            department: "Front Desk",
            salesPoint: "Front Desk",
            txType: "Revenue",
            paymentMethod: method,
            amountNgn: totalAmountNgn,
            description: `Corporate Group Payment (${corp.organizationName} \xB7 ${normalizedAllocations.length} folios)`,
            folioId: null,
            reservationId: null,
            corporateAccountId: corp.id,
            terminalPayment: method === "POS" ? terminalPayment : void 0,
            staffId: req.staffUser.id,
            staffName: req.staffUser.name,
            createdAt: nowIso
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: corp.branchId,
            action: "Corporate Group Payment Allocated",
            resourceType: "CorporatePayment",
            resourceId: paymentRef,
            summary: `Posted \u20A6${totalAmountNgn.toLocaleString("en-NG")} (${method}) for ${corp.organizationName} across ${normalizedAllocations.length} guest folios.`,
            ipAddress: req.ip
          });
          return created;
        });
        res.status(201).json({ payment });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to post corporate payment." });
      }
    }
  );
  router.post(
    "/staff/events",
    requireStaff(["Super Administrator", "Administrator", "Supervisor"]),
    async (req, res) => {
      const {
        hallId,
        clientName,
        clientPhone,
        clientEmail,
        organizationName,
        eventType,
        eventDate,
        startTime,
        endTime,
        durationHours,
        guestCount,
        serviceLines,
        notes
      } = req.body ?? {};
      if (!hallId || !clientName || !eventDate || !Array.isArray(serviceLines) || serviceLines.length === 0) {
        res.status(400).json({ error: "Hall, client name, event date, and at least one service line are required." });
        return;
      }
      try {
        const booking = await withTransaction((db) => {
          const hall = db.halls.find((h) => h.id === hallId);
          if (!hall) throw new Error("Selected event hall not found.");
          const conflict = db.eventBookings.find(
            (eb) => eb.hallId === hall.id && eb.eventDate === eventDate && eb.status !== "Cancelled"
          );
          if (conflict) {
            throw new Error(`${hall.name} already has booking ${conflict.eventRef} on ${eventDate}.`);
          }
          if (typeof db.counters.event !== "number") db.counters.event = db.eventBookings.length + 1;
          const seq = db.counters.event++;
          const normalizedLines = serviceLines.map((l, idx) => ({
            id: `esl_${Date.now()}_${idx}`,
            category: l.category || "Hall Rental",
            department: l.category === "Food & Catering" ? "Restaurant" : l.category === "Drinks & Beverages" ? "Bar" : l.category === "Accommodation" ? "Accommodation" : l.category === "Laundry" ? "Laundry" : l.category === "Hall Rental" ? "Events/Hall" : "Other Services",
            description: sanitizePlainText(l.description || l.category, 160),
            amountNgn: Math.max(0, Math.round(Number(l.amountNgn || 0))),
            paidNgn: 0
          }));
          const totalCostNgn = normalizedLines.reduce((s, l) => s + l.amountNgn, 0);
          const created = {
            id: `evt_${Date.now()}_${seq}`,
            eventRef: `EVT-2611-${String(seq).padStart(2, "0")}`,
            branchId: hall.branchId,
            hallId: hall.id,
            hallName: hall.name,
            hallCapacity: hall.capacity,
            clientName: sanitizePlainText(clientName, 120),
            clientPhone: sanitizePlainText(clientPhone || "", 40),
            clientEmail: sanitizePlainText(clientEmail || "", 120),
            organizationName: sanitizePlainText(organizationName || "", 120),
            eventType: sanitizePlainText(eventType || "Corporate Event", 100),
            eventDate,
            startTime: startTime || "09:00",
            endTime: endTime || "18:00",
            durationHours: Math.max(1, Number(durationHours || 8)),
            guestCount: Math.max(1, Number(guestCount || 50)),
            status: "Confirmed",
            serviceLines: normalizedLines,
            totalCostNgn,
            amountPaidNgn: 0,
            outstandingBalanceNgn: totalCostNgn,
            payments: [],
            notes: sanitizePlainText(notes || "", 280),
            createdByStaffId: req.staffUser.id,
            createdByName: req.staffUser.name,
            createdAt: (/* @__PURE__ */ new Date()).toISOString()
          };
          db.eventBookings.unshift(created);
          return created;
        });
        res.status(201).json({ booking });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to create event booking." });
      }
    }
  );
  router.post(
    "/staff/events/:id/payments",
    requireStaff(["Super Administrator", "Administrator", "Supervisor"]),
    async (req, res) => {
      const { paymentMethod, allocations, terminalPayment } = req.body ?? {};
      if (!Array.isArray(allocations) || allocations.length === 0) {
        res.status(400).json({ error: "Specify payment allocations for one or more event service lines." });
        return;
      }
      try {
        const booking = await withTransaction((db) => {
          const target = db.eventBookings.find((e) => e.id === req.params.id);
          if (!target) throw new Error("Event booking not found.");
          const method = ["Cash", "POS", "Bank Transfer", "Corporate Account", "Complimentary", "Other"].includes(paymentMethod) ? paymentMethod : "Bank Transfer";
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const receiptRef = `EVT-RCP-${Date.now().toString().slice(-4)}`;
          const applied = [];
          let paymentTotal = 0;
          for (const alloc of allocations) {
            const amt = Math.round(Number(alloc.amountNgn || 0));
            if (amt <= 0) continue;
            const line = target.serviceLines.find((s) => s.id === alloc.serviceLineId);
            if (!line) throw new Error("Event service line not found.");
            const remaining = line.amountNgn - line.paidNgn;
            if (amt > remaining) {
              throw new Error(
                `Payment \u20A6${amt.toLocaleString("en-NG")} exceeds remaining balance (\u20A6${remaining.toLocaleString("en-NG")}) on ${line.category}.`
              );
            }
            line.paidNgn += amt;
            paymentTotal += amt;
            applied.push({
              serviceLineId: line.id,
              category: line.category,
              department: line.department,
              amountNgn: amt
            });
            const txSeq = db.counters.tx++;
            db.ledgerTransactions.unshift({
              id: `tx_evt_${Date.now()}_${txSeq}`,
              branchId: target.branchId,
              txRef: `${receiptRef}-${line.department.slice(0, 3).toUpperCase()}`,
              dateLagos: getLagosDateString(),
              department: line.department,
              salesPoint: "Events & Hall",
              txType: "Revenue",
              paymentMethod: method,
              amountNgn: amt,
              description: `${target.eventRef} (${target.clientName}) \u2014 ${line.category} Allocation`,
              folioId: null,
              reservationId: null,
              sourceEventId: target.id,
              terminalPayment: method === "POS" ? terminalPayment : void 0,
              staffId: req.staffUser.id,
              staffName: req.staffUser.name,
              createdAt: nowIso
            });
          }
          if (paymentTotal <= 0) throw new Error("Total payment allocation must be greater than zero.");
          target.payments.unshift({
            id: `evpay_${Date.now()}`,
            receiptRef,
            amountNgn: paymentTotal,
            paymentMethod: method,
            terminalPayment: method === "POS" ? terminalPayment : void 0,
            allocations: applied,
            staffId: req.staffUser.id,
            staffName: req.staffUser.name,
            createdAt: nowIso
          });
          target.amountPaidNgn = target.serviceLines.reduce((s, l) => s + l.paidNgn, 0);
          target.outstandingBalanceNgn = Math.max(0, target.totalCostNgn - target.amountPaidNgn);
          if (target.outstandingBalanceNgn === 0) target.status = "Completed";
          else target.status = "Deposit Paid";
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: target.branchId,
            action: "Event Payment Allocated to Departments",
            resourceType: "EventBooking",
            resourceId: target.eventRef,
            summary: `Posted \u20A6${paymentTotal.toLocaleString("en-NG")} (${method}) on ${target.eventRef} allocated across ${applied.length} department(s).`,
            ipAddress: req.ip
          });
          return target;
        });
        res.json({ booking });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to post event payment." });
      }
    }
  );
  router.post(
    "/staff/shifts/:id/review",
    requireStaff(["Auditor", "Supervisor", "Super Administrator", "Administrator"]),
    async (req, res) => {
      const { decision, comment, flaggedTransactionRefs } = req.body ?? {};
      const cleanComment = sanitizePlainText(comment || "", 320);
      try {
        const shift = await withTransaction((db) => {
          const target = db.shiftReports.find((s) => s.id === req.params.id);
          if (!target) throw new Error("Shift record not found.");
          target.status = decision === "Clarification Requested" ? "Clarification Requested" : "Reviewed";
          target.reviewedByStaffId = req.staffUser.id;
          target.reviewedByName = req.staffUser.name;
          target.reviewedAt = (/* @__PURE__ */ new Date()).toISOString();
          target.reviewComment = cleanComment || "Shift reconciliation & channel receipts reviewed.";
          if (Array.isArray(flaggedTransactionRefs)) {
            target.flaggedTransactionRefs = flaggedTransactionRefs.map(String);
          }
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: target.branchId || "br_vi",
            action: `Shift Record ${target.status}`,
            resourceType: "ShiftReport",
            resourceId: target.shiftRef,
            summary: `${req.staffUser.name} (${req.staffUser.role}) marked ${target.shiftRef} as ${target.status}. ${cleanComment}`,
            ipAddress: req.ip
          });
          return target;
        });
        res.json({ shift });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to review shift." });
      }
    }
  );
  router.post(
    "/staff/shifts/:id/flag-tx",
    requireStaff(["Auditor", "Supervisor", "Super Administrator", "Administrator"]),
    async (req, res) => {
      const { txRef, comment } = req.body ?? {};
      const cleanComment = sanitizePlainText(comment || "", 260);
      if (!txRef || cleanComment.length < 4) {
        res.status(400).json({ error: "Transaction reference and flagging comment are required." });
        return;
      }
      try {
        const result = await withTransaction((db) => {
          const shift = db.shiftReports.find((s) => s.id === req.params.id);
          if (!shift) throw new Error("Shift record not found.");
          const tx = db.ledgerTransactions.find((t) => t.txRef === txRef || t.id === txRef);
          if (tx) {
            tx.flaggedForAudit = true;
            tx.flagComment = `${req.staffUser.name}: ${cleanComment}`;
          }
          if (!Array.isArray(shift.flaggedTransactionRefs)) shift.flaggedTransactionRefs = [];
          if (!shift.flaggedTransactionRefs.includes(txRef)) {
            shift.flaggedTransactionRefs.push(txRef);
          }
          const auditSeq = db.counters.audit++;
          db.auditFindings.unshift({
            id: `aud_tx_${Date.now()}_${auditSeq}`,
            branchId: shift.branchId || "br_vi",
            auditRef: `AUD-2611-${String(auditSeq).padStart(2, "0")}`,
            shiftDate: shift.shiftDate,
            category: "Shift Variance",
            severity: "High",
            targetRef: txRef,
            department: shift.department,
            title: `Suspicious Shift Transaction Flagged (${txRef})`,
            notes: `${req.staffUser.name} flagged receipt ${txRef} on shift ${shift.shiftRef}: ${cleanComment}`,
            status: "Open",
            auditorStaffId: req.staffUser.id,
            auditorName: req.staffUser.name,
            resolvedByName: null,
            createdAt: (/* @__PURE__ */ new Date()).toISOString(),
            resolvedAt: null
          });
          return shift;
        });
        res.json({ shift: result });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to flag transaction." });
      }
    }
  );
  router.post(
    "/staff/shifts/:id/adjust",
    requireStaff(["Auditor", "Supervisor", "Super Administrator"]),
    async (req, res) => {
      const { field, newValueNgn, reason } = req.body ?? {};
      const cleanReason = sanitizePlainText(reason, 260);
      if (!["declaredCashNgn", "declaredPosNgn", "declaredTransferNgn", "declaredOtherNgn"].includes(field) || cleanReason.length < 4) {
        res.status(400).json({ error: "Valid collection field and adjustment reason are required." });
        return;
      }
      try {
        const shift = await withTransaction((db) => {
          const target = db.shiftReports.find((s) => s.id === req.params.id);
          if (!target) throw new Error("Shift record not found.");
          const prevVal = Number(target[field] || 0);
          const nextVal = Math.max(0, Math.round(Number(newValueNgn || 0)));
          target[field] = nextVal;
          const expectedCollections = target.expectedCashNgn + target.expectedPosNgn + target.expectedTransferNgn + (target.expectedOtherNgn || 0);
          const declaredCollections = target.declaredCashNgn + target.declaredPosNgn + target.declaredTransferNgn + (target.declaredOtherNgn || 0);
          target.varianceNgn = declaredCollections - expectedCollections;
          if (!Array.isArray(target.adjustments)) target.adjustments = [];
          const adjRef = `SADJ-${Date.now().toString().slice(-5)}`;
          target.adjustments.unshift({
            id: `sadj_${Date.now()}`,
            adjustmentRef: adjRef,
            field,
            previousValueNgn: prevVal,
            newValueNgn: nextVal,
            reason: cleanReason,
            adjustedByStaffId: req.staffUser.id,
            adjustedByName: req.staffUser.name,
            adjustedByRole: req.staffUser.role,
            createdAt: (/* @__PURE__ */ new Date()).toISOString()
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: target.branchId || "br_vi",
            action: "Authorized Shift Adjustment Applied",
            resourceType: "ShiftReport",
            resourceId: target.shiftRef,
            summary: `Adjusted ${field} on ${target.shiftRef} from \u20A6${prevVal.toLocaleString("en-NG")} to \u20A6${nextVal.toLocaleString("en-NG")}. Reason: ${cleanReason}`,
            ipAddress: req.ip
          });
          return target;
        });
        res.json({ shift });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to apply shift adjustment." });
      }
    }
  );
  router.post(
    "/staff/inventory/purchase-requests",
    requireStaff(["Super Administrator", "Administrator", "Supervisor", "Inventory", "Cost Control"]),
    async (req, res) => {
      const { itemId, itemName, unit, department, quantity, estimatedUnitCostNgn, supplierName, reason, dateNeeded } = req.body ?? {};
      const qty = Math.max(0, Math.round(Number(quantity || 0)));
      const unitCost = Math.max(0, Math.round(Number(estimatedUnitCostNgn || 0)));
      const cleanReason = sanitizePlainText(reason, 320);
      if (!itemId && !sanitizePlainText(itemName, 120) || qty <= 0 || unitCost <= 0 || cleanReason.length < 4) {
        res.status(400).json({
          error: "Item, positive quantity, estimated unit cost, and detailed justification reason are required."
        });
        return;
      }
      try {
        const purchaseRequest = await withTransaction((db) => {
          if (!Array.isArray(db.purchaseRequests)) db.purchaseRequests = [];
          if (typeof db.counters.purchaseReq !== "number") {
            db.counters.purchaseReq = db.purchaseRequests.length + 1;
          }
          const linkedItem = itemId ? db.inventoryItems.find((i) => i.id === itemId) : void 0;
          const resolvedName = linkedItem ? linkedItem.name : sanitizePlainText(itemName, 120);
          const resolvedUnit = linkedItem ? linkedItem.unit : sanitizePlainText(unit || "units", 30) || "units";
          const resolvedDept = linkedItem ? linkedItem.department : department || "Inventory";
          const seq = db.counters.purchaseReq++;
          const prRef = `PR-2611-${String(seq).padStart(2, "0")}`;
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const estimatedTotalNgn = Math.round(qty * unitCost);
          const branchId = linkedItem?.branchId || req.staffUser.branchId || "br_vi";
          const created = {
            id: `pr_${Date.now()}_${seq}`,
            prRef,
            branchId,
            itemId: linkedItem ? linkedItem.id : null,
            itemName: resolvedName,
            sku: linkedItem?.sku,
            unit: resolvedUnit,
            department: resolvedDept,
            quantity: qty,
            estimatedUnitCostNgn: unitCost,
            estimatedTotalNgn,
            supplierName: sanitizePlainText(supplierName || "", 120),
            reason: cleanReason,
            dateNeeded: dateNeeded || getLagosDateString(),
            requestedByStaffId: req.staffUser.id,
            requestedByName: req.staffUser.name,
            status: "Pending",
            currentStage: "Auditor",
            auditTrail: [
              {
                id: `prat_${Date.now()}`,
                stage: "Auditor",
                action: "Submitted",
                actorStaffId: req.staffUser.id,
                actorName: req.staffUser.name,
                actorRole: req.staffUser.role,
                comment: cleanReason,
                createdAt: nowIso
              }
            ],
            createdAt: nowIso,
            updatedAt: nowIso
          };
          db.purchaseRequests.unshift(created);
          pushStaffNotification(db, {
            branchId,
            category: "Purchase Request",
            title: `Purchase Request ${prRef} Awaiting Auditor Review`,
            message: `${req.staffUser.name} requested ${qty} ${resolvedUnit} of ${resolvedName} (\u20A6${estimatedTotalNgn.toLocaleString("en-NG")}).`,
            targetRoles: ["Auditor"],
            targetDepartment: "Inventory",
            targetTab: "inventory",
            resourceType: "PurchaseRequest",
            resourceId: created.id
          });
          db.activityLogs.unshift({
            id: `act_pr_${Date.now()}`,
            branchId,
            action: "Purchase Request Created",
            department: resolvedDept,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `${prRef}: ${qty} ${resolvedUnit} ${resolvedName} (\u20A6${estimatedTotalNgn.toLocaleString("en-NG")}) queued for Auditor approval.`,
            createdAt: nowIso
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId,
            action: "Inventory Purchase Request Submitted",
            resourceType: "PurchaseRequest",
            resourceId: prRef,
            summary: `Submitted ${prRef} (${qty} ${resolvedUnit} ${resolvedName}, \u20A6${estimatedTotalNgn.toLocaleString("en-NG")}) to sequential chain.`,
            ipAddress: req.ip
          });
          return created;
        });
        res.status(201).json({ purchaseRequest });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to create purchase request." });
      }
    }
  );
  router.post(
    "/staff/inventory/purchase-requests/:id/review",
    requireStaff(["Auditor", "Cost Control", "Administrator", "Supervisor", "General Manager", "Super Administrator"]),
    async (req, res) => {
      const { decision, comment } = req.body ?? {};
      if (decision !== "Approve" && decision !== "Reject") {
        res.status(400).json({ error: "Decision must be Approve or Reject." });
        return;
      }
      const cleanComment = sanitizePlainText(comment || "", 300);
      if (decision === "Reject" && cleanComment.length < 4) {
        res.status(400).json({ error: "A mandatory comment (at least 4 characters) is required when rejecting a purchase request." });
        return;
      }
      try {
        const purchaseRequest = await withTransaction((db) => {
          const target = (db.purchaseRequests || []).find((p) => p.id === req.params.id);
          if (!target) throw new Error("Purchase request not found.");
          if (target.status === "Approved" || target.status === "Rejected") {
            throw new Error(`Purchase request ${target.prRef} is already ${target.status}.`);
          }
          const actor = req.staffUser;
          const stage = target.currentStage;
          let authorized = false;
          if (stage === "Auditor") {
            authorized = actor.role === "Auditor";
          } else if (stage === "Cost Control") {
            authorized = actor.role === "Cost Control";
          } else if (stage === "Admin-Finance") {
            authorized = actor.role === "Administrator" || actor.role === "Supervisor" && actor.supervisorUnit === "Finance & Accounts";
          } else if (stage === "General Manager") {
            authorized = actor.role === "General Manager";
          }
          if (!authorized) {
            throw new Error(
              `Stage "${stage}" requires ${stage} authorization. Current role (${actor.role}) cannot sign off on this stage.`
            );
          }
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          target.auditTrail.push({
            id: `prat_${Date.now()}_${target.auditTrail.length + 1}`,
            stage,
            action: decision === "Approve" ? "Approved" : "Rejected",
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            comment: cleanComment || `Approved at ${stage} stage.`,
            createdAt: nowIso
          });
          target.updatedAt = nowIso;
          if (decision === "Reject") {
            target.status = "Rejected";
            pushStaffNotification(db, {
              branchId: target.branchId,
              category: "Purchase Request",
              title: `${target.prRef} Rejected at ${stage}`,
              message: `${actor.name} (${stage}) rejected ${target.itemName}: ${cleanComment}`,
              targetRoles: ["Inventory", "Supervisor", "Administrator"],
              targetDepartment: target.department,
              targetTab: "inventory",
              resourceType: "PurchaseRequest",
              resourceId: target.id
            });
          } else {
            const stageOrder = [
              "Auditor",
              "Cost Control",
              "Admin-Finance",
              "General Manager",
              "Completed"
            ];
            const idx = stageOrder.indexOf(stage);
            const nextStage = stageOrder[idx + 1] || "Completed";
            target.currentStage = nextStage;
            if (nextStage === "Completed") {
              target.status = "Approved";
              pushStaffNotification(db, {
                branchId: target.branchId,
                category: "Purchase Request",
                title: `${target.prRef} Fully Approved \u2014 Ready for PO / Store Receipt`,
                message: `General Manager gave final approval for ${target.quantity} ${target.unit} ${target.itemName}.`,
                targetRoles: ["Inventory", "Supervisor", "Administrator", "Super Administrator"],
                targetDepartment: "Inventory",
                targetTab: "inventory",
                resourceType: "PurchaseRequest",
                resourceId: target.id
              });
            } else {
              target.status = "Partially Approved";
              const nextRoles = nextStage === "Cost Control" ? ["Cost Control"] : nextStage === "Admin-Finance" ? ["Administrator", "Supervisor"] : ["General Manager"];
              pushStaffNotification(db, {
                branchId: target.branchId,
                category: "Purchase Request",
                title: `${target.prRef} Cleared ${stage} \u2192 Awaiting ${nextStage}`,
                message: `${target.quantity} ${target.unit} ${target.itemName} (\u20A6${target.estimatedTotalNgn.toLocaleString("en-NG")}) requires ${nextStage} approval.`,
                targetRoles: nextRoles,
                targetDepartment: "Inventory",
                targetTab: "inventory",
                resourceType: "PurchaseRequest",
                resourceId: target.id
              });
            }
          }
          db.activityLogs.unshift({
            id: `act_prr_${Date.now()}`,
            branchId: target.branchId,
            action: `Purchase Request ${decision === "Approve" ? "Stage Approved" : "Rejected"}`,
            department: target.department,
            actorName: actor.name,
            actorRole: actor.role,
            details: `${target.prRef} (${stage}): ${decision}${cleanComment ? ` \u2014 ${cleanComment}` : ""}`,
            createdAt: nowIso
          });
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: target.branchId,
            action: `Purchase Request ${decision} (${stage})`,
            resourceType: "PurchaseRequest",
            resourceId: target.prRef,
            summary: `${actor.name} (${actor.role}) recorded ${decision} at ${stage} on ${target.prRef}. Status: ${target.status}.`,
            ipAddress: req.ip
          });
          return target;
        });
        res.json({ purchaseRequest });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unable to review purchase request.";
        const statusCode = msg.includes("requires ") || msg.includes("cannot sign off") ? 403 : 400;
        res.status(statusCode).json({ error: msg });
      }
    }
  );
  router.post(
    "/staff/inventory/purchase-requests/:id/convert-to-po",
    requireStaff(["Super Administrator", "Administrator", "Supervisor", "Inventory"]),
    async (req, res) => {
      try {
        const result = await withTransaction((db) => {
          const pr = (db.purchaseRequests || []).find((p) => p.id === req.params.id);
          if (!pr) throw new Error("Purchase request not found.");
          if (pr.status !== "Approved") {
            throw new Error(
              `Purchase request ${pr.prRef} is ${pr.status} (Stage: ${pr.currentStage}). Final General Manager approval is required before PO conversion.`
            );
          }
          if (pr.convertedPoId) {
            throw new Error(`Purchase request ${pr.prRef} has already been converted to ${pr.convertedPoRef}.`);
          }
          const poSeq = db.counters.po++;
          const poRef = `PO-2611-${String(poSeq).padStart(2, "0")}`;
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const po = {
            id: `po_${Date.now()}_${poSeq}`,
            branchId: pr.branchId,
            poRef,
            supplierName: pr.supplierName || "Approved Hotel Vendor",
            department: pr.department,
            description: `From ${pr.prRef}: ${pr.quantity} ${pr.unit} ${pr.itemName} \u2014 ${pr.reason}`,
            amountNgn: pr.estimatedTotalNgn,
            status: "Approved",
            createdByName: req.staffUser.name,
            approvedByName: "General Manager (4-Stage PR)",
            createdAt: nowIso
          };
          db.purchaseCommitments.unshift(po);
          pr.convertedPoId = po.id;
          pr.convertedPoRef = poRef;
          pr.updatedAt = nowIso;
          pr.auditTrail.push({
            id: `prat_${Date.now()}`,
            stage: "Completed",
            action: "Converted to PO",
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            comment: `Converted approved request to Purchase Commitment ${poRef} (\u20A6${pr.estimatedTotalNgn.toLocaleString("en-NG")}).`,
            createdAt: nowIso
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: pr.branchId,
            action: "Purchase Request Converted to PO",
            resourceType: "PurchaseRequest",
            resourceId: pr.prRef,
            summary: `Converted approved ${pr.prRef} to ${poRef} (\u20A6${pr.estimatedTotalNgn.toLocaleString("en-NG")}).`,
            ipAddress: req.ip
          });
          return { purchaseRequest: pr, purchaseCommitment: po };
        });
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to convert purchase request." });
      }
    }
  );
  router.post(
    "/staff/inventory/purchase-requests/:id/receive",
    requireStaff(["Super Administrator", "Administrator", "Supervisor", "Inventory"]),
    async (req, res) => {
      if (req.staffUser.role === "Supervisor" && req.staffUser.supervisorUnit !== "Inventory & Store") {
        res.status(403).json({ error: "Only Central Store & Inventory staff can receive purchase requests into store." });
        return;
      }
      const { actualUnitCostNgn, supplierName, notes } = req.body ?? {};
      try {
        const result = await withTransaction((db) => {
          const pr = (db.purchaseRequests || []).find((p) => p.id === req.params.id);
          if (!pr) throw new Error("Purchase request not found.");
          if (pr.status !== "Approved") {
            throw new Error(
              `Purchase request ${pr.prRef} is ${pr.status} (Stage: ${pr.currentStage}). Only fully approved requests can be received into Central Store stock.`
            );
          }
          if (pr.receivedGrnRef) {
            throw new Error(`Purchase request ${pr.prRef} was already received under ${pr.receivedGrnRef}.`);
          }
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const grnRef = generateNextGrnNumber(db);
          const finalCost = actualUnitCostNgn ? Math.max(1, Math.round(Number(actualUnitCostNgn))) : pr.estimatedUnitCostNgn;
          const vendor = sanitizePlainText(supplierName || pr.supplierName || "Approved Vendor", 120);
          const cleanNotes = sanitizePlainText(notes || `Received from approved ${pr.prRef}`, 200);
          let inv = pr.itemId ? db.inventoryItems.find((i) => i.id === pr.itemId) : void 0;
          if (!inv) {
            inv = {
              id: `inv_${Date.now()}`,
              branchId: pr.branchId,
              sku: pr.sku || `SKU-${Date.now().toString().slice(-5)}`,
              name: pr.itemName,
              department: pr.department,
              unit: pr.unit,
              storeStock: 0,
              departmentStock: 0,
              currentStock: 0,
              reorderLevel: Math.max(5, Math.floor(pr.quantity / 2)),
              departmentReorderLevel: 3,
              unitCostNgn: finalCost
            };
            db.inventoryItems.push(inv);
            pr.itemId = inv.id;
          }
          const prevStore = inv.storeStock ?? 0;
          inv.storeStock = prevStore + pr.quantity;
          inv.currentStock = inv.storeStock;
          inv.unitCostNgn = finalCost;
          const prShiftDate = getLagosShiftDateFromIso(nowIso);
          const prOpenShift = db.shiftReports.find(
            (s) => s.staffId === req.staffUser.id && s.shiftDate === prShiftDate && s.status === "Open"
          );
          const mvId = `imv_pr_${Date.now()}`;
          db.inventoryMovements.unshift({
            id: mvId,
            branchId: pr.branchId,
            itemId: inv.id,
            itemName: inv.name,
            department: inv.department,
            location: "Central Store",
            movementType: "Restock",
            quantityDelta: pr.quantity,
            previousStock: prevStore,
            newStock: inv.storeStock,
            reference: grnRef,
            supplierName: vendor,
            unitCostNgn: finalCost,
            notes: cleanNotes,
            staffId: req.staffUser.id,
            staffName: req.staffUser.name,
            shiftDate: prShiftDate,
            shiftRef: prOpenShift?.shiftRef || `24H-${prShiftDate}`,
            issuedTo: "Central Store",
            createdAt: nowIso
          });
          const totalValueNgn = pr.quantity * finalCost;
          const grn = {
            id: `grn_${Date.now()}_${Math.floor(Math.random() * 1e3)}`,
            grnNumber: grnRef,
            branchId: pr.branchId,
            supplierName: vendor,
            source: "Purchase Request",
            purchaseRequestId: pr.id,
            purchaseRequestRef: pr.prRef,
            receivedDate: getLagosDateString(),
            items: [
              {
                itemId: inv.id,
                sku: inv.sku,
                itemName: inv.name,
                department: inv.department,
                unit: inv.unit,
                quantity: pr.quantity,
                unitCostNgn: finalCost,
                lineTotalNgn: totalValueNgn,
                previousStoreStock: prevStore,
                newStoreStock: inv.storeStock
              }
            ],
            totalUnits: pr.quantity,
            totalValueNgn,
            notes: cleanNotes,
            status: "Issued",
            createdByStaffId: req.staffUser.id,
            createdByName: req.staffUser.name,
            createdAt: nowIso,
            voidRequest: null,
            voidResolution: null,
            auditTrail: [
              {
                id: `grna_${Date.now()}`,
                action: "Issued",
                actorStaffId: req.staffUser.id,
                actorName: req.staffUser.name,
                actorRole: req.staffUser.role,
                note: `Received ${pr.quantity} ${inv.unit} ${inv.name} from ${vendor} via ${pr.prRef}.`,
                createdAt: nowIso
              }
            ]
          };
          if (!Array.isArray(db.goodsReceivedNotes)) db.goodsReceivedNotes = [];
          db.goodsReceivedNotes.unshift(grn);
          pr.receivedGrnRef = grnRef;
          pr.updatedAt = nowIso;
          pr.auditTrail.push({
            id: `prat_${Date.now()}`,
            stage: "Completed",
            action: "Received to Store",
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            comment: `Received ${pr.quantity} ${pr.unit} into Central Store via ${grnRef} from ${vendor}.`,
            createdAt: nowIso
          });
          db.activityLogs.unshift({
            id: `act_prrcv_${Date.now()}`,
            branchId: pr.branchId,
            action: "Approved Purchase Request Received to Store",
            department: "Inventory",
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `${pr.prRef} \u2192 ${grnRef}: +${pr.quantity} ${pr.unit} ${inv.name} added to Central Store`,
            createdAt: nowIso
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: pr.branchId,
            action: "GRN Issued from Purchase Request",
            resourceType: "GoodsReceivedNote",
            resourceId: grnRef,
            summary: `Generated ${grnRef} from ${pr.prRef} (${pr.quantity} ${inv.unit} ${inv.name}, \u20A6${totalValueNgn.toLocaleString("en-NG")}).`,
            ipAddress: req.ip
          });
          return { purchaseRequest: pr, grnRef, grn, item: inv };
        });
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to receive purchase request." });
      }
    }
  );
  router.post(
    "/staff/inventory/grn/:id/request-void",
    requireStaff(["Super Administrator", "Administrator", "Supervisor", "Inventory"]),
    async (req, res) => {
      if (req.staffUser.role === "Supervisor" && req.staffUser.supervisorUnit !== "Inventory & Store") {
        res.status(403).json({ error: "Only Central Store & Inventory staff can request a GRN void." });
        return;
      }
      const cleanReason = sanitizePlainText(req.body?.reason || "", 260);
      if (cleanReason.length < 5) {
        res.status(400).json({ error: "Provide a clear void request reason (minimum 5 characters) for Auditor review." });
        return;
      }
      try {
        const grn = await withTransaction((db) => {
          const target = (db.goodsReceivedNotes || []).find((g) => g.id === req.params.id);
          if (!target) throw new Error("Goods Received Note not found.");
          if (target.status === "Voided") {
            throw new Error(`${target.grnNumber} has already been permanently voided.`);
          }
          if (target.status === "Void Requested") {
            throw new Error(`${target.grnNumber} already has a pending void request awaiting Auditor review.`);
          }
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          target.status = "Void Requested";
          target.voidRequest = {
            reason: cleanReason,
            requestedByStaffId: req.staffUser.id,
            requestedByName: req.staffUser.name,
            requestedByRole: req.staffUser.role,
            requestedAt: nowIso
          };
          target.auditTrail.push({
            id: `grna_${Date.now()}`,
            action: "Void Requested",
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            note: cleanReason,
            createdAt: nowIso
          });
          pushStaffNotification(db, {
            branchId: target.branchId || "br_vi",
            category: "Inventory",
            title: `GRN Void Authorization Needed (${target.grnNumber})`,
            message: `${req.staffUser.name} (${req.staffUser.role}) requested to void ${target.grnNumber} (${target.supplierName}, \u20A6${target.totalValueNgn.toLocaleString("en-NG")}): "${cleanReason}".`,
            targetRoles: ["Auditor"],
            targetTab: "audit",
            resourceType: "GoodsReceivedNote",
            resourceId: target.grnNumber
          });
          db.activityLogs.unshift({
            id: `act_grnvr_${Date.now()}`,
            branchId: target.branchId || "br_vi",
            action: "GRN Void Requested",
            department: "Inventory",
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `${target.grnNumber} flagged for Auditor void review: ${cleanReason}`,
            createdAt: nowIso
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: target.branchId || "br_vi",
            action: "GRN Void Requested",
            resourceType: "GoodsReceivedNote",
            resourceId: target.grnNumber,
            summary: `Requested Auditor authorization to void ${target.grnNumber} (\u20A6${target.totalValueNgn.toLocaleString("en-NG")}): ${cleanReason}`,
            ipAddress: req.ip
          });
          return target;
        });
        res.json({ grn });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to submit GRN void request." });
      }
    }
  );
  router.post(
    "/staff/inventory/grn/:id/resolve-void",
    requireStaff(["Auditor"]),
    async (req, res) => {
      const { decision, comment } = req.body ?? {};
      if (!["Approve", "Reject"].includes(decision)) {
        res.status(400).json({ error: "Decision must be Approve or Reject." });
        return;
      }
      const cleanComment = sanitizePlainText(comment || "", 260);
      if (decision === "Reject" && cleanComment.length < 4) {
        res.status(400).json({ error: "Auditor rejection requires a clear comment (minimum 4 characters)." });
        return;
      }
      try {
        const result = await withTransaction((db) => {
          const target = (db.goodsReceivedNotes || []).find((g) => g.id === req.params.id);
          if (!target) throw new Error("Goods Received Note not found.");
          if (target.status !== "Void Requested") {
            throw new Error(`${target.grnNumber} is currently ${target.status} and has no pending void request.`);
          }
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const reversalMovementIds = [];
          if (decision === "Approve") {
            for (const line of target.items) {
              const inv = db.inventoryItems.find((i) => i.id === line.itemId);
              if (!inv) {
                throw new Error(`Cannot reverse ${target.grnNumber}: inventory item ${line.itemName} no longer exists.`);
              }
              const currentStore = inv.storeStock ?? 0;
              if (currentStore < line.quantity) {
                throw new Error(
                  `Cannot void ${target.grnNumber}: ${line.itemName} only has ${currentStore} ${inv.unit} remaining in Central Store, which is less than the ${line.quantity} ${inv.unit} received on this GRN.`
                );
              }
            }
            const shiftDate = getLagosShiftDateFromIso(nowIso);
            const openShift = db.shiftReports.find(
              (s) => s.staffId === req.staffUser.id && s.shiftDate === shiftDate && s.status === "Open"
            );
            target.items.forEach((line, idx) => {
              const inv = db.inventoryItems.find((i) => i.id === line.itemId);
              const prevStore = inv.storeStock ?? 0;
              inv.storeStock = prevStore - line.quantity;
              inv.currentStock = inv.storeStock;
              const revId = `imv_void_${Date.now()}_${idx}`;
              reversalMovementIds.push(revId);
              db.inventoryMovements.unshift({
                id: revId,
                branchId: target.branchId || "br_vi",
                itemId: inv.id,
                itemName: inv.name,
                department: inv.department,
                location: "Central Store",
                movementType: "Adjustment",
                quantityDelta: -line.quantity,
                previousStock: prevStore,
                newStock: inv.storeStock,
                reference: `VOID-${target.grnNumber}`,
                supplierName: target.supplierName,
                unitCostNgn: line.unitCostNgn,
                notes: `Auditor-approved void of ${target.grnNumber}${cleanComment ? `: ${cleanComment}` : ` (${target.voidRequest?.reason || "Voided"})`}`,
                staffId: req.staffUser.id,
                staffName: req.staffUser.name,
                shiftDate,
                shiftRef: openShift?.shiftRef || `24H-${shiftDate}`,
                issuedTo: "Central Store (GRN Void Reversal)",
                createdAt: nowIso
              });
            });
            target.status = "Voided";
          } else {
            target.status = "Issued";
          }
          target.voidResolution = {
            decision: decision === "Approve" ? "Approved" : "Rejected",
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            comment: cleanComment || (decision === "Approve" ? "Void approved and Central Store stock reversed." : "Void request rejected."),
            resolvedAt: nowIso,
            reversalMovementRefs: decision === "Approve" ? reversalMovementIds : void 0
          };
          target.auditTrail.push({
            id: `grna_${Date.now()}`,
            action: decision === "Approve" ? "Void Approved" : "Void Rejected",
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            note: cleanComment || (decision === "Approve" ? `Approved void and reversed ${target.totalUnits} units across ${target.items.length} item(s).` : "Void request rejected."),
            createdAt: nowIso
          });
          pushStaffNotification(db, {
            branchId: target.branchId || "br_vi",
            category: "Inventory",
            title: `${target.grnNumber} Void ${decision === "Approve" ? "Approved & Reversed" : "Rejected"}`,
            message: decision === "Approve" ? `Auditor ${req.staffUser.name} approved voiding ${target.grnNumber}. Central Store stock has been reversed automatically.${cleanComment ? ` Note: ${cleanComment}` : ""}` : `Auditor ${req.staffUser.name} rejected the void request for ${target.grnNumber}: "${cleanComment}".`,
            targetRoles: ["Inventory", "Administrator", "Super Administrator"],
            targetDepartment: "Inventory",
            targetTab: "inventory",
            resourceType: "GoodsReceivedNote",
            resourceId: target.grnNumber
          });
          db.activityLogs.unshift({
            id: `act_grnva_${Date.now()}`,
            branchId: target.branchId || "br_vi",
            action: decision === "Approve" ? "GRN Void Approved & Stock Reversed" : "GRN Void Rejected",
            department: "Inventory",
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: decision === "Approve" ? `${target.grnNumber} permanently marked Voided; ${target.items.length} Central Store item(s) reversed.` : `${target.grnNumber} void request rejected (${cleanComment}).`,
            createdAt: nowIso
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: target.branchId || "br_vi",
            action: decision === "Approve" ? "GRN Void Approved" : "GRN Void Rejected",
            resourceType: "GoodsReceivedNote",
            resourceId: target.grnNumber,
            summary: decision === "Approve" ? `Auditor approved void of ${target.grnNumber} and executed Central Store stock reversal (${reversalMovementIds.join(", ")}).` : `Auditor rejected void of ${target.grnNumber}: ${cleanComment}`,
            ipAddress: req.ip
          });
          return { grn: target, reversalMovementIds };
        });
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to resolve GRN void request." });
      }
    }
  );
  router.post(
    "/staff/notifications/:id/read",
    requireStaff(),
    async (req, res) => {
      try {
        const notification = await withTransaction((db) => {
          const target = (db.notifications || []).find((n) => n.id === req.params.id);
          if (!target) throw new Error("Notification not found.");
          if (!target.readByStaffIds.includes(req.staffUser.id)) {
            target.readByStaffIds.push(req.staffUser.id);
          }
          return target;
        });
        res.json({ notification });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to mark notification read." });
      }
    }
  );
  router.post(
    "/staff/city-ledger/:folioId/transaction",
    requireStaff(["Super Administrator", "Administrator", "Supervisor", "Receptionist"]),
    async (req, res) => {
      if (req.staffUser.role === "Supervisor" && req.staffUser.supervisorUnit !== "Front Desk & Rooms" && req.staffUser.supervisorUnit !== "Finance & Accounts") {
        res.status(403).json({
          error: "Only Front Desk, Finance, or Administrative staff can post City Ledger settlements or refunds."
        });
        return;
      }
      const { actionType, amountNgn, paymentMethod, description } = req.body ?? {};
      const amt = Math.round(Number(amountNgn || 0));
      if (!["Payment", "Refund"].includes(actionType) || amt <= 0) {
        res.status(400).json({ error: "Specify actionType (Payment or Refund) and a positive NGN amount." });
        return;
      }
      try {
        const result = await withTransaction((db) => {
          const folio = db.folios.find((f) => f.id === req.params.folioId);
          if (!folio) throw new Error("City Ledger folio not found.");
          const resv = db.reservations.find((r) => r.id === folio.reservationId);
          if (folio.status !== "Closed" && resv?.status !== "Checked Out") {
            throw new Error("Only checked-out guest or corporate folios belong to the City Ledger.");
          }
          if (actionType === "Payment" && folio.balanceNgn <= 0) {
            throw new Error("This account has no Debit balance to settle.");
          }
          if (actionType === "Refund" && folio.balanceNgn >= 0) {
            throw new Error("Refunds can only be issued against an unused Credit balance.");
          }
          if (actionType === "Refund" && amt > Math.abs(folio.balanceNgn)) {
            throw new Error(
              `Refund \u20A6${amt.toLocaleString("en-NG")} exceeds available Credit balance of \u20A6${Math.abs(folio.balanceNgn).toLocaleString("en-NG")}.`
            );
          }
          const validMethod = ["Cash", "POS", "Bank Transfer", "Corporate Account", "Complimentary", "Other"].includes(paymentMethod) ? paymentMethod : "Bank Transfer";
          const seq = db.counters.tx++;
          const txRef = `CL-${seq}`;
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const cleanDesc = sanitizePlainText(description || "", 200) || (actionType === "Payment" ? `City Ledger Debit Settlement (${validMethod})` : `City Ledger Credit Refund (${validMethod})`);
          const entry = {
            id: `fe_cl_${Date.now()}_${seq}`,
            branchId: folio.branchId || "br_vi",
            folioId: folio.id,
            entryType: actionType,
            department: "Finance",
            salesPoint: "Front Desk",
            description: cleanDesc,
            amountNgn: amt,
            paymentMethod: validMethod,
            transactionRef: txRef,
            staffId: req.staffUser.id,
            staffName: req.staffUser.name,
            createdAt: nowIso
          };
          db.folioEntries.push(entry);
          db.ledgerTransactions.unshift({
            id: `ltx_cl_${Date.now()}_${seq}`,
            branchId: folio.branchId || "br_vi",
            txRef,
            dateLagos: getLagosDateString(),
            department: "Finance",
            salesPoint: "Front Desk",
            txType: actionType === "Refund" ? "Refund" : "Revenue",
            paymentMethod: validMethod,
            amountNgn: amt,
            description: `City Ledger ${actionType} \u2014 ${folio.folioNumber} (${folio.corporateOrganizationName || folio.guestName}): ${cleanDesc}`,
            folioId: folio.id,
            reservationId: folio.reservationId,
            corporateAccountId: folio.corporateAccountId || null,
            staffId: req.staffUser.id,
            staffName: req.staffUser.name,
            createdAt: nowIso
          });
          const updatedFolio = recalculateFolio(db, folio.id);
          db.activityLogs.unshift({
            id: `act_cl_${Date.now()}`,
            branchId: folio.branchId || "br_vi",
            action: `City Ledger ${actionType} Posted`,
            department: "Finance",
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `${folio.folioNumber} (${folio.guestName}): ${actionType} \u20A6${amt.toLocaleString("en-NG")} via ${validMethod}. New balance: \u20A6${(updatedFolio?.balanceNgn ?? 0).toLocaleString("en-NG")}`,
            createdAt: nowIso
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: folio.branchId || "br_vi",
            action: `City Ledger ${actionType}`,
            resourceType: "CityLedger",
            resourceId: folio.folioNumber,
            summary: `Posted City Ledger ${actionType} of \u20A6${amt.toLocaleString("en-NG")} on ${folio.folioNumber} via ${validMethod}.`,
            ipAddress: req.ip
          });
          return { entry, folio: updatedFolio };
        });
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to post City Ledger transaction." });
      }
    }
  );
  router.get("/staff/security/client-ip", requireStaff(), (req, res) => {
    const meta = extractDeviceMetadata(req);
    res.json({ ipAddress: meta.ipAddress, deviceLabel: meta.deviceLabel });
  });
  router.patch(
    "/staff/security/users/:id/network-restriction",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const { networkRestrictionMode, allowedStaticIps, allowedLanCidrs } = req.body ?? {};
      const validModes = ["Unrestricted", "Static IP", "LAN", "Static IP & LAN"];
      if (!validModes.includes(networkRestrictionMode)) {
        res.status(400).json({ error: "Invalid network restriction mode." });
        return;
      }
      const cleanStaticIps = Array.isArray(allowedStaticIps) ? allowedStaticIps.map((v) => String(v || "").trim()).filter(Boolean).map((ip) => normalizeClientIp(ip)) : [];
      const cleanLanCidrs = Array.isArray(allowedLanCidrs) ? allowedLanCidrs.map((v) => String(v || "").trim()).filter(Boolean) : [];
      for (const ip of cleanStaticIps) {
        if (!isValidStaticIp(ip)) {
          res.status(400).json({ error: `Invalid static IP address: "${ip}". Use IPv4 or IPv6 format (e.g. 102.89.32.14).` });
          return;
        }
      }
      for (const cidr of cleanLanCidrs) {
        if (!isValidLanCidr(cidr)) {
          res.status(400).json({ error: `Invalid LAN subnet CIDR: "${cidr}". Use CIDR format such as 192.168.1.0/24 or 10.0.0.0/8.` });
          return;
        }
      }
      if ((networkRestrictionMode === "Static IP" || networkRestrictionMode === "Static IP & LAN") && cleanStaticIps.length === 0) {
        res.status(400).json({ error: "Provide at least one approved Static IP address for this mode." });
        return;
      }
      if ((networkRestrictionMode === "LAN" || networkRestrictionMode === "Static IP & LAN") && cleanLanCidrs.length === 0) {
        res.status(400).json({ error: "Provide at least one approved LAN CIDR range (e.g. 192.168.1.0/24)." });
        return;
      }
      const callerMeta = extractDeviceMetadata(req);
      try {
        const updatedUser = await withTransaction((db) => {
          const target = db.staff.find((s) => s.id === req.params.id);
          if (!target) throw new Error("Staff account not found.");
          if (target.id === req.staffUser.id && networkRestrictionMode !== "Unrestricted") {
            const selfCheck = evaluateStaffNetworkAccess(
              {
                name: target.name,
                networkRestrictionMode,
                allowedStaticIps: cleanStaticIps,
                allowedLanCidrs: cleanLanCidrs
              },
              callerMeta.ipAddress
            );
            if (!selfCheck.allowed) {
              throw new Error(
                `Self-lockout prevented: Your current workstation IP (${callerMeta.ipAddress}) is not included in the new restriction rules.`
              );
            }
          }
          target.networkRestrictionMode = networkRestrictionMode;
          target.allowedStaticIps = Array.from(new Set(cleanStaticIps));
          target.allowedLanCidrs = Array.from(new Set(cleanLanCidrs));
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: target.branchId || "br_vi",
            action: "Staff IP/LAN Access Policy Updated",
            resourceType: "StaffUser",
            resourceId: target.staffCode,
            summary: `Set ${target.name} (${target.email}) network policy to ${networkRestrictionMode} [Static: ${target.allowedStaticIps.join(", ") || "None"} | LAN: ${target.allowedLanCidrs.join(", ") || "None"}].`,
            ipAddress: callerMeta.ipAddress
          });
          db.activityLogs.unshift({
            id: `act_net_${Date.now()}`,
            branchId: target.branchId || "br_vi",
            action: "Network Access Policy Updated",
            department: "Finance",
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `${target.name} (${target.staffCode}) access mode: ${networkRestrictionMode}`,
            createdAt: (/* @__PURE__ */ new Date()).toISOString()
          });
          return sanitizeStaffUser(target);
        });
        res.json({ user: updatedUser });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to update network policy." });
      }
    }
  );
  router.get(
    "/staff/front-desk/returning-guests",
    requireStaff(["Super Administrator", "Administrator", "Supervisor", "Receptionist"]),
    (req, res) => {
      if (req.staffUser.role === "Supervisor" && req.staffUser.supervisorUnit !== "Front Desk & Rooms") {
        res.status(403).json({ error: "Only Front Desk & Rooms Supervisor or Desk staff may query returning guest profiles." });
        return;
      }
      const query = String(req.query.q || "").trim().toLowerCase();
      const db = getDbSnapshot();
      const allowedBranches = getAllowedBranchIdsForUser(db, req.staffUser);
      const grouped = /* @__PURE__ */ new Map();
      const ordered = [...db.reservations].filter((r) => !allowedBranches || allowedBranches.has(r.branchId || "br_vi")).sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
      for (const r of ordered) {
        const normPhone = r.guestPhone.replace(/\s+/g, "").toLowerCase();
        const normEmail = r.guestEmail.trim().toLowerCase();
        const key = normPhone || normEmail || r.guestName.trim().toLowerCase();
        if (!key) continue;
        const existing = grouped.get(key);
        const ts = new Date(r.createdAt || 0).getTime() || 0;
        const maskedId = r.idNumber || maskSensitive(decryptSensitive(r.idNumberEncrypted));
        if (!existing) {
          grouped.set(key, {
            sourceReservationId: r.id,
            bookingRef: r.bookingRef,
            guestName: r.guestName,
            guestPhone: r.guestPhone,
            guestEmail: r.guestEmail,
            idType: r.idType || "International Passport",
            idNumberMasked: maskedId || "On File",
            corporateAccountId: r.corporateAccountId || null,
            corporateOrganizationName: r.corporateOrganizationName || null,
            totalStays: 1,
            lastRoomNumber: r.roomNumber,
            lastCheckOutDate: r.checkOutDate,
            lastStatus: r.status,
            latestTs: ts
          });
        } else {
          existing.totalStays += 1;
          if (ts > existing.latestTs) {
            existing.sourceReservationId = r.id;
            existing.bookingRef = r.bookingRef;
            existing.guestName = r.guestName;
            existing.idType = r.idType || existing.idType;
            existing.idNumberMasked = maskedId || existing.idNumberMasked;
            existing.lastRoomNumber = r.roomNumber;
            existing.lastCheckOutDate = r.checkOutDate;
            existing.lastStatus = r.status;
            existing.latestTs = ts;
          }
        }
      }
      const list = Array.from(grouped.values()).filter((g) => {
        if (!query) return true;
        return g.guestName.toLowerCase().includes(query) || g.guestPhone.toLowerCase().includes(query) || g.guestEmail.toLowerCase().includes(query) || g.bookingRef.toLowerCase().includes(query) || g.lastRoomNumber.toLowerCase().includes(query) || (g.corporateOrganizationName || "").toLowerCase().includes(query);
      }).slice(0, 40).map(({ latestTs: _ts, ...rest }) => rest);
      res.json({ guests: list });
    }
  );
  router.post(
    "/staff/maintenance/utilities",
    requireStaff(["Super Administrator", "Administrator", "Supervisor"]),
    async (req, res) => {
      if (req.staffUser.role === "Supervisor" && req.staffUser.supervisorUnit !== "Maintenance & Utilities") {
        res.status(403).json({ error: "Only the Maintenance & Utilities Supervisor or Admin may log utility meter/fuel/gas records." });
        return;
      }
      const {
        category,
        entryType,
        logDate,
        meterOrTankLabel,
        openingReading,
        closingReading,
        quantityDelta,
        runtimeHours,
        unitCostNgn,
        supplierOrSource,
        invoiceOrMeterRef,
        notes
      } = req.body ?? {};
      const validCategories = ["Electricity", "Cooking Gas", "Generator Fuel"];
      if (!validCategories.includes(category)) {
        res.status(400).json({ error: "Category must be Electricity, Cooking Gas, or Generator Fuel." });
        return;
      }
      const validEntryType = ["Reading", "Receipt", "Consumption"].includes(
        entryType
      ) ? entryType : category === "Electricity" ? "Reading" : "Consumption";
      const cleanLabel = sanitizePlainText(meterOrTankLabel || `${category} Primary Meter`, 120);
      const openVal = Math.max(0, Number(openingReading || 0));
      const closeInput = closingReading !== void 0 && closingReading !== "" ? Number(closingReading) : void 0;
      const deltaInput = quantityDelta !== void 0 && quantityDelta !== "" ? Number(quantityDelta) : void 0;
      const costPerUnit = Math.max(0, Number(unitCostNgn || 0));
      const runHrs = runtimeHours !== void 0 && runtimeHours !== "" ? Math.max(0, Number(runtimeHours)) : void 0;
      let finalOpen = openVal;
      let finalClose = closeInput ?? openVal;
      let finalDelta = 0;
      if (category === "Electricity") {
        if (closeInput !== void 0 && deltaInput === void 0) {
          if (closeInput < openVal) {
            res.status(400).json({ error: "Closing kWh reading cannot be lower than opening kWh reading." });
            return;
          }
          finalClose = closeInput;
          finalDelta = Number((closeInput - openVal).toFixed(2));
        } else {
          finalDelta = Math.max(0, Number(deltaInput || 0));
          finalClose = Number((openVal + finalDelta).toFixed(2));
        }
      } else if (validEntryType === "Receipt") {
        finalDelta = Math.max(0, Number(deltaInput ?? (closeInput !== void 0 ? closeInput - openVal : 0)));
        finalClose = Number((openVal + finalDelta).toFixed(2));
      } else if (validEntryType === "Consumption") {
        finalDelta = Math.max(0, Number(deltaInput ?? (closeInput !== void 0 ? openVal - closeInput : 0)));
        finalClose = Math.max(0, Number((openVal - finalDelta).toFixed(2)));
      } else {
        finalClose = closeInput ?? openVal;
        finalDelta = Number(Math.abs(finalClose - openVal).toFixed(2));
      }
      if (finalDelta <= 0) {
        res.status(400).json({ error: "Enter a positive quantity or meter delta for this utility entry." });
        return;
      }
      const unit = category === "Electricity" ? "kWh" : category === "Cooking Gas" ? "kg" : "Liters";
      try {
        const entry = await withTransaction((db) => {
          if (!Array.isArray(db.utilityLogs)) db.utilityLogs = [];
          if (typeof db.counters.utilityLog !== "number") {
            db.counters.utilityLog = db.utilityLogs.length + 1;
          }
          const seq = db.counters.utilityLog++;
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const logRef = `UTL-2611-${String(seq).padStart(2, "0")}`;
          const branchId = req.staffUser.branchId || "br_vi";
          const parsedAttachments = sanitizeImageAttachmentsInput(
            req.body?.attachments,
            req.staffUser,
            4
          );
          const created = {
            id: `utl_${Date.now()}_${seq}`,
            logRef,
            branchId,
            category,
            entryType: validEntryType,
            logDate: /^\d{4}-\d{2}-\d{2}$/.test(String(logDate || "")) ? String(logDate) : getLagosDateString(),
            unit,
            meterOrTankLabel: cleanLabel,
            openingReading: Number(finalOpen.toFixed(2)),
            closingReading: Number(finalClose.toFixed(2)),
            quantityDelta: Number(finalDelta.toFixed(2)),
            ...runHrs !== void 0 ? { runtimeHours: Number(runHrs.toFixed(1)) } : {},
            unitCostNgn: Math.round(costPerUnit),
            totalCostNgn: Math.round(finalDelta * costPerUnit),
            supplierOrSource: sanitizePlainText(supplierOrSource || "", 120),
            invoiceOrMeterRef: sanitizePlainText(invoiceOrMeterRef || "", 80),
            notes: sanitizePlainText(notes || "", 280),
            attachments: parsedAttachments,
            recordedByStaffId: req.staffUser.id,
            recordedByName: req.staffUser.name,
            auditorVerified: false,
            createdAt: nowIso
          };
          db.utilityLogs.unshift(created);
          pushStaffNotification(db, {
            branchId,
            category: "Maintenance",
            title: `${created.category} ${created.entryType} Logged (${created.logRef})`,
            message: `${req.staffUser.name} logged ${created.quantityDelta} ${created.unit} (${created.meterOrTankLabel}) for Auditor verification.`,
            targetRoles: ["Auditor"],
            targetDepartment: "Maintenance",
            targetTab: "maintenance",
            resourceType: "UtilityLogEntry",
            resourceId: created.logRef
          });
          db.activityLogs.unshift({
            id: `act_utl_${Date.now()}`,
            branchId,
            action: `${created.category} ${created.entryType} Recorded`,
            department: "Maintenance",
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `${created.logRef}: ${created.quantityDelta} ${created.unit} on ${created.meterOrTankLabel} (Bal: ${created.closingReading} ${created.unit})`,
            createdAt: nowIso
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId,
            action: `Utility Log Created (${created.category})`,
            resourceType: "UtilityLogEntry",
            resourceId: created.logRef,
            summary: `${created.entryType}: ${created.quantityDelta} ${created.unit} (${created.meterOrTankLabel}), Cost \u20A6${created.totalCostNgn.toLocaleString("en-NG")}.`,
            ipAddress: req.ip
          });
          return created;
        });
        res.status(201).json({ entry });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to save utility log." });
      }
    }
  );
  router.post(
    "/staff/maintenance/utilities/:id/verify",
    requireStaff(["Auditor"]),
    async (req, res) => {
      const note = sanitizePlainText(req.body?.note || "Meter / stock reading audited and reconciled.", 240);
      try {
        const entry = await withTransaction((db) => {
          const target = (db.utilityLogs || []).find((u) => u.id === req.params.id);
          if (!target) throw new Error("Utility log entry not found.");
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          target.auditorVerified = true;
          target.auditorVerifiedByName = req.staffUser.name;
          target.auditorVerifiedAt = nowIso;
          target.auditorNote = note;
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: target.branchId,
            action: "Utility Log Verified by Auditor",
            resourceType: "UtilityLogEntry",
            resourceId: target.logRef,
            summary: `Auditor ${req.staffUser.name} verified ${target.logRef} (${target.category}: ${target.quantityDelta} ${target.unit}).`,
            ipAddress: req.ip
          });
          return target;
        });
        res.json({ entry });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to verify utility entry." });
      }
    }
  );
  router.post(
    "/staff/maintenance/repairs",
    requireStaff(["Super Administrator", "Administrator", "Supervisor"]),
    async (req, res) => {
      if (req.staffUser.role === "Supervisor" && req.staffUser.supervisorUnit !== "Maintenance & Utilities") {
        res.status(403).json({ error: "Only Maintenance & Utilities Supervisor or Admin may log maintenance repairs." });
        return;
      }
      const {
        assetOrLocation,
        category,
        priority,
        issueDescription,
        actionTaken,
        technicianName,
        partsCostNgn,
        laborCostNgn,
        status
      } = req.body ?? {};
      const cleanAsset = sanitizePlainText(assetOrLocation, 140);
      const cleanIssue = sanitizePlainText(issueDescription, 320);
      if (!cleanAsset || cleanIssue.length < 4) {
        res.status(400).json({ error: "Asset/location and detailed issue description are required." });
        return;
      }
      try {
        const repair = await withTransaction((db) => {
          if (!Array.isArray(db.maintenanceRepairs)) db.maintenanceRepairs = [];
          if (typeof db.counters.repair !== "number") {
            db.counters.repair = db.maintenanceRepairs.length + 1;
          }
          const seq = db.counters.repair++;
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const parts = Math.max(0, Math.round(Number(partsCostNgn || 0)));
          const labor = Math.max(0, Math.round(Number(laborCostNgn || 0)));
          const validStatus = [
            "Reported",
            "In Progress",
            "Awaiting Parts",
            "Completed"
          ].includes(status) ? status : "In Progress";
          const parsedAttachments = sanitizeImageAttachmentsInput(
            req.body?.attachments,
            req.staffUser,
            6
          );
          const created = {
            id: `rep_${Date.now()}_${seq}`,
            repairRef: `REP-2611-${String(seq).padStart(2, "0")}`,
            branchId: req.staffUser.branchId || "br_vi",
            assetOrLocation: cleanAsset,
            category: [
              "Electrical",
              "Plumbing",
              "HVAC & Cooling",
              "Generator & Power",
              "Kitchen & Gas",
              "Carpentry & Civil",
              "Other"
            ].includes(category) ? category : "Other",
            priority: ["Low", "Medium", "High", "Critical"].includes(priority) ? priority : "Medium",
            issueDescription: cleanIssue,
            actionTaken: sanitizePlainText(actionTaken || "Work order initiated.", 280),
            technicianName: sanitizePlainText(technicianName || req.staffUser.name, 120),
            partsCostNgn: parts,
            laborCostNgn: labor,
            totalCostNgn: parts + labor,
            status: validStatus,
            attachments: parsedAttachments,
            reportedByStaffId: req.staffUser.id,
            reportedByName: req.staffUser.name,
            createdAt: nowIso,
            completedAt: validStatus === "Completed" ? nowIso : null
          };
          db.maintenanceRepairs.unshift(created);
          pushStaffNotification(db, {
            branchId: created.branchId,
            category: "Maintenance",
            title: `Maintenance Repair Logged (${created.repairRef})`,
            message: `${created.assetOrLocation} [${created.priority}] \u2014 \u20A6${created.totalCostNgn.toLocaleString("en-NG")}.`,
            targetRoles: ["Auditor"],
            targetDepartment: "Maintenance",
            targetTab: "maintenance",
            resourceType: "MaintenanceRepairRecord",
            resourceId: created.repairRef
          });
          db.activityLogs.unshift({
            id: `act_rep_${Date.now()}`,
            branchId: created.branchId,
            action: "Maintenance Work Order Created",
            department: "Maintenance",
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `${created.repairRef}: ${created.assetOrLocation} (${created.category}) \u2014 \u20A6${created.totalCostNgn.toLocaleString("en-NG")}`,
            createdAt: nowIso
          });
          return created;
        });
        res.status(201).json({ repair });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to log repair work order." });
      }
    }
  );
  router.patch(
    "/staff/maintenance/repairs/:id",
    requireStaff(["Super Administrator", "Administrator", "Supervisor", "Auditor"]),
    async (req, res) => {
      if (req.staffUser.role === "Supervisor" && req.staffUser.supervisorUnit !== "Maintenance & Utilities") {
        res.status(403).json({ error: "Only Maintenance & Utilities Supervisor, Auditor, or Admin may update repairs." });
        return;
      }
      const { status, actionTaken, partsCostNgn, laborCostNgn, auditorComment } = req.body ?? {};
      try {
        const repair = await withTransaction((db) => {
          const target = (db.maintenanceRepairs || []).find((r) => r.id === req.params.id);
          if (!target) throw new Error("Repair record not found.");
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          if (status === "Verified by Audit") {
            if (req.staffUser.role !== "Auditor") {
              throw new Error("Only the Auditor may verify and close out audited maintenance repairs.");
            }
            target.status = "Verified by Audit";
            target.auditorVerifiedByName = req.staffUser.name;
            target.auditorVerifiedAt = nowIso;
            target.auditorComment = sanitizePlainText(auditorComment || "Repair work and parts verified.", 240);
            if (!target.completedAt) target.completedAt = nowIso;
          } else if (status) {
            const allowed = [
              "Reported",
              "In Progress",
              "Awaiting Parts",
              "Completed"
            ];
            if (!allowed.includes(status)) throw new Error("Invalid repair status.");
            target.status = status;
            if (status === "Completed" && !target.completedAt) {
              target.completedAt = nowIso;
            }
          }
          if (actionTaken !== void 0) {
            target.actionTaken = sanitizePlainText(actionTaken, 280);
          }
          if (partsCostNgn !== void 0) {
            target.partsCostNgn = Math.max(0, Math.round(Number(partsCostNgn || 0)));
          }
          if (laborCostNgn !== void 0) {
            target.laborCostNgn = Math.max(0, Math.round(Number(laborCostNgn || 0)));
          }
          target.totalCostNgn = target.partsCostNgn + target.laborCostNgn;
          const hasAddAtt = Array.isArray(req.body?.addAttachments) && req.body.addAttachments.length > 0;
          const removeAttId = typeof req.body?.removeAttachmentId === "string" ? req.body.removeAttachmentId.trim() : "";
          let attachmentSummary = "";
          if (hasAddAtt || removeAttId) {
            if (target.status === "Verified by Audit" && req.staffUser.role !== "Auditor" && req.staffUser.role !== "Super Administrator") {
              throw new Error("Cannot modify image attachments after Audit verification.");
            }
            const existing = Array.isArray(target.attachments) ? [...target.attachments] : [];
            if (removeAttId) {
              const next = existing.filter((a) => a.id !== removeAttId);
              if (next.length !== existing.length) {
                target.attachments = next;
                attachmentSummary += " Removed 1 photo.";
              }
            }
            if (hasAddAtt) {
              const currentCount = (target.attachments || []).length;
              const remaining = Math.max(0, 8 - currentCount);
              if (remaining <= 0) {
                throw new Error("Maximum of 8 photo attachments per repair work order reached.");
              }
              const added = sanitizeImageAttachmentsInput(req.body.addAttachments, req.staffUser, remaining);
              target.attachments = [...target.attachments || [], ...added];
              attachmentSummary += ` Added ${added.length} photo(s).`;
            }
          }
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: target.branchId,
            action: `Repair Work Order ${target.status}`,
            resourceType: "MaintenanceRepairRecord",
            resourceId: target.repairRef,
            summary: `Updated ${target.repairRef} (${target.assetOrLocation}) to ${target.status}. Total cost \u20A6${target.totalCostNgn.toLocaleString("en-NG")}.${attachmentSummary}`,
            ipAddress: req.ip
          });
          return target;
        });
        res.json({ repair });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to update repair record." });
      }
    }
  );
  router.post(
    "/staff/maintenance/purchase-requests",
    requireStaff(["Super Administrator", "Administrator", "Supervisor"]),
    async (req, res) => {
      if (req.staffUser.role === "Supervisor" && req.staffUser.supervisorUnit !== "Maintenance & Utilities") {
        res.status(403).json({
          error: "Only the Maintenance & Utilities Supervisor (or Admin) may submit maintenance purchase requests."
        });
        return;
      }
      const { category, itemName, unit, quantity, estimatedUnitCostNgn, vendorName, urgency, reason, dateNeeded } = req.body ?? {};
      const qty = Number(quantity || 0);
      const unitCost = Math.max(0, Math.round(Number(estimatedUnitCostNgn || 0)));
      const cleanItem = sanitizePlainText(itemName, 140);
      const cleanReason = sanitizePlainText(reason, 320);
      if (!cleanItem || qty <= 0 || unitCost <= 0 || cleanReason.length < 4) {
        res.status(400).json({ error: "Item name, positive quantity, unit cost, and detailed reason are required." });
        return;
      }
      try {
        const request = await withTransaction((db) => {
          if (!Array.isArray(db.maintenancePurchaseRequests)) db.maintenancePurchaseRequests = [];
          if (typeof db.counters.maintenancePr !== "number") {
            db.counters.maintenancePr = db.maintenancePurchaseRequests.length + 1;
          }
          const seq = db.counters.maintenancePr++;
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const mprRef = `MPR-2611-${String(seq).padStart(2, "0")}`;
          const branchId = req.staffUser.branchId || "br_vi";
          const estTotal = Math.round(qty * unitCost);
          const validCats = [
            "Electricity & Electrical",
            "Cooking Gas",
            "Generator Fuel",
            "Spare Parts & Tools",
            "Facility Repair Contractor"
          ];
          const created = {
            id: `mpr_${Date.now()}_${seq}`,
            mprRef,
            branchId,
            category: validCats.includes(category) ? category : "Spare Parts & Tools",
            itemName: cleanItem,
            unit: sanitizePlainText(unit || "units", 30),
            quantity: qty,
            estimatedUnitCostNgn: unitCost,
            estimatedTotalNgn: estTotal,
            vendorName: sanitizePlainText(vendorName || "", 120),
            urgency: ["Normal", "Urgent", "Emergency"].includes(urgency) ? urgency : "Normal",
            reason: cleanReason,
            dateNeeded: /^\d{4}-\d{2}-\d{2}$/.test(String(dateNeeded || "")) ? String(dateNeeded) : getLagosDateString(),
            requestedByStaffId: req.staffUser.id,
            requestedByName: req.staffUser.name,
            status: "Pending",
            currentStage: "Auditor",
            auditTrail: [
              {
                id: `mpra_${Date.now()}`,
                stage: "Auditor",
                action: "Submitted",
                actorStaffId: req.staffUser.id,
                actorName: req.staffUser.name,
                actorRole: req.staffUser.supervisorUnit ? `${req.staffUser.role} (${req.staffUser.supervisorUnit})` : req.staffUser.role,
                comment: cleanReason,
                createdAt: nowIso
              }
            ],
            createdAt: nowIso,
            updatedAt: nowIso
          };
          db.maintenancePurchaseRequests.unshift(created);
          pushStaffNotification(db, {
            branchId,
            category: "Maintenance",
            title: `Maintenance Purchase ${mprRef} Awaiting Auditor Review`,
            message: `${req.staffUser.name} requested ${qty} ${created.unit} of ${cleanItem} (\u20A6${estTotal.toLocaleString("en-NG")}).`,
            targetRoles: ["Auditor"],
            targetDepartment: "Maintenance",
            targetTab: "maintenance",
            resourceType: "MaintenancePurchaseRequest",
            resourceId: created.id
          });
          db.activityLogs.unshift({
            id: `act_mpr_${Date.now()}`,
            branchId,
            action: "Maintenance Purchase Request Submitted",
            department: "Maintenance",
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `${mprRef}: ${qty} ${created.unit} ${cleanItem} (\u20A6${estTotal.toLocaleString("en-NG")}) \u2192 Stage: Auditor`,
            createdAt: nowIso
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId,
            action: "Maintenance Purchase Request Submitted",
            resourceType: "MaintenancePurchaseRequest",
            resourceId: mprRef,
            summary: `Submitted ${mprRef} (${cleanItem}, \u20A6${estTotal.toLocaleString("en-NG")}) to Auditor for sequential approval.`,
            ipAddress: req.ip
          });
          return created;
        });
        res.status(201).json({ request });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to submit purchase request." });
      }
    }
  );
  router.post(
    "/staff/maintenance/purchase-requests/:id/review",
    requireStaff(["Auditor", "General Manager", "Administrator", "Super Administrator", "Supervisor"]),
    async (req, res) => {
      const { decision, comment } = req.body ?? {};
      if (decision !== "Approve" && decision !== "Reject") {
        res.status(400).json({ error: "Decision must be Approve or Reject." });
        return;
      }
      const cleanComment = sanitizePlainText(comment || "", 300);
      if (decision === "Reject" && cleanComment.length < 4) {
        res.status(400).json({ error: "A detailed comment is required when rejecting a maintenance purchase request." });
        return;
      }
      try {
        const request = await withTransaction((db) => {
          const target = (db.maintenancePurchaseRequests || []).find((m) => m.id === req.params.id);
          if (!target) throw new Error("Maintenance purchase request not found.");
          if (target.status === "Approved" || target.status === "Rejected" || target.currentStage === "Completed") {
            throw new Error(`${target.mprRef} is already finalized (${target.status}).`);
          }
          const user = req.staffUser;
          const stage = target.currentStage;
          const isAccountantActor = user.role === "Administrator" || user.role === "Supervisor" && user.supervisorUnit === "Finance & Accounts";
          const stageAuthorized = stage === "Auditor" && user.role === "Auditor" || stage === "General Manager" && user.role === "General Manager" || stage === "Accountant" && isAccountantActor;
          if (!stageAuthorized) {
            const expectedLabel = stage === "Auditor" ? "Auditor" : stage === "General Manager" ? "General Manager" : "Accountant (Finance & Accounts / Administrator)";
            throw new Error(
              `${target.mprRef} is currently at stage "${stage}" and requires review by ${expectedLabel}.`
            );
          }
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          target.auditTrail.push({
            id: `mpra_${Date.now()}`,
            stage,
            action: decision === "Approve" ? "Approved" : "Rejected",
            actorStaffId: user.id,
            actorName: user.name,
            actorRole: user.supervisorUnit ? `${user.role} (${user.supervisorUnit})` : user.role,
            comment: cleanComment || (decision === "Approve" ? `Approved at ${stage} stage.` : "Rejected during review."),
            createdAt: nowIso
          });
          target.updatedAt = nowIso;
          if (decision === "Reject") {
            target.status = "Rejected";
            pushStaffNotification(db, {
              branchId: target.branchId,
              category: "Maintenance",
              title: `${target.mprRef} Rejected at ${stage}`,
              message: `${user.name} (${stage}) rejected ${target.itemName}: "${cleanComment}".`,
              targetRoles: ["Supervisor", "Auditor", "General Manager"],
              targetDepartment: "Maintenance",
              targetTab: "maintenance",
              resourceType: "MaintenancePurchaseRequest",
              resourceId: target.id
            });
            recordSecurityAudit(db, {
              actorStaffId: user.id,
              actorName: user.name,
              actorRole: user.role,
              branchId: target.branchId,
              action: `Maintenance PR Rejected (${stage})`,
              resourceType: "MaintenancePurchaseRequest",
              resourceId: target.mprRef,
              summary: `Rejected ${target.mprRef} at ${stage}: ${cleanComment}`,
              ipAddress: req.ip
            });
            return target;
          }
          let nextStage = "Completed";
          if (stage === "Auditor") nextStage = "General Manager";
          else if (stage === "General Manager") nextStage = "Accountant";
          else if (stage === "Accountant") nextStage = "Completed";
          target.currentStage = nextStage;
          if (nextStage === "Completed") {
            target.status = "Approved";
            const expSeq = db.counters.expense++;
            const expRef = `EXP-2611-${String(expSeq).padStart(2, "0")}`;
            const todayLagos = getLagosDateString();
            db.expenses.unshift({
              id: `exp_mnt_${Date.now()}_${expSeq}`,
              branchId: target.branchId,
              expenseRef: expRef,
              department: "Maintenance",
              category: target.category,
              description: `${target.mprRef}: ${target.quantity} ${target.unit} ${target.itemName} (${target.vendorName || "Approved Vendor"})`,
              amountNgn: target.estimatedTotalNgn,
              paymentMethod: "Bank Transfer",
              recordedByName: user.name,
              dateLagos: todayLagos,
              createdAt: nowIso
            });
            const txSeq = db.counters.tx++;
            db.ledgerTransactions.unshift({
              id: `ltx_mnt_${Date.now()}_${txSeq}`,
              branchId: target.branchId,
              txRef: `TX-2611-${txSeq}`,
              dateLagos: todayLagos,
              department: "Maintenance",
              salesPoint: "Front Desk",
              txType: "Expense",
              paymentMethod: "Bank Transfer",
              amountNgn: target.estimatedTotalNgn,
              description: `Maintenance Approved Procurement ${target.mprRef} (${target.itemName})`,
              folioId: null,
              reservationId: null,
              staffId: user.id,
              staffName: user.name,
              createdAt: nowIso
            });
            target.expensePostedRef = expRef;
            pushStaffNotification(db, {
              branchId: target.branchId,
              category: "Maintenance",
              title: `${target.mprRef} Approved by Accountant (${expRef})`,
              message: `Accountant ${user.name} finalized ${target.mprRef} (${target.itemName}, \u20A6${target.estimatedTotalNgn.toLocaleString("en-NG")}). Expense ${expRef} posted.`,
              targetRoles: ["Supervisor", "Auditor", "General Manager"],
              targetDepartment: "Maintenance",
              targetTab: "maintenance",
              resourceType: "MaintenancePurchaseRequest",
              resourceId: target.id
            });
          } else {
            target.status = "Partially Approved";
            const nextTargets = nextStage === "General Manager" ? ["General Manager"] : ["Administrator", "Supervisor"];
            pushStaffNotification(db, {
              branchId: target.branchId,
              category: "Maintenance",
              title: `${target.mprRef} Cleared ${stage} \u2014 Forwarded to ${nextStage}`,
              message: `${user.name} approved ${target.itemName} (\u20A6${target.estimatedTotalNgn.toLocaleString("en-NG")}). Next approver: ${nextStage}.`,
              targetRoles: nextTargets,
              targetDepartment: "Maintenance",
              targetTab: nextStage === "General Manager" ? "gm_dashboard" : "finance",
              resourceType: "MaintenancePurchaseRequest",
              resourceId: target.id
            });
          }
          db.activityLogs.unshift({
            id: `act_mprrev_${Date.now()}`,
            branchId: target.branchId,
            action: `Maintenance PR Approved (${stage})`,
            department: "Maintenance",
            actorName: user.name,
            actorRole: user.role,
            details: `${target.mprRef} approved at ${stage} \u2192 ${nextStage === "Completed" ? "Final Approved & Expense Posted" : `Forwarded to ${nextStage}`}`,
            createdAt: nowIso
          });
          recordSecurityAudit(db, {
            actorStaffId: user.id,
            actorName: user.name,
            actorRole: user.role,
            branchId: target.branchId,
            action: `Maintenance PR Approved (${stage})`,
            resourceType: "MaintenancePurchaseRequest",
            resourceId: target.mprRef,
            summary: `${user.name} approved ${target.mprRef} (${target.itemName}, \u20A6${target.estimatedTotalNgn.toLocaleString("en-NG")}) at ${stage}. Next: ${nextStage}.`,
            ipAddress: req.ip
          });
          return target;
        });
        res.json({ request });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to review maintenance purchase request." });
      }
    }
  );
  const ALLOWED_IMAGE_DATA_URL_RE = /^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/;
  const MAX_IMAGE_DATA_URL_CHARS = 45e4;
  function canViewAllDepartmentAttachments(user) {
    if (user.role === "Super Administrator" || user.role === "Managing Director" || user.role === "General Manager" || user.role === "Auditor" || user.role === "Administrator") {
      return true;
    }
    if (user.role === "Supervisor" && user.supervisorUnit === "Finance & Accounts") {
      return true;
    }
    return false;
  }
  function sanitizeSingleFileName(raw) {
    const cleaned = String(raw || "attachment.jpg").replace(/[/\\:*?"<>|\u0000-\u001F]/g, "_").trim().slice(0, 120);
    return cleaned || "attachment.jpg";
  }
  function sanitizeImageAttachmentsInput(raw, actor, maxCount = 6) {
    if (raw === void 0 || raw === null) return [];
    if (!Array.isArray(raw)) {
      throw new Error("Attachments payload must be an array of images.");
    }
    if (raw.length > maxCount) {
      throw new Error(`A maximum of ${maxCount} image attachment(s) is allowed in this request.`);
    }
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const out = [];
    raw.forEach((item, idx) => {
      if (!item || typeof item !== "object") {
        throw new Error("Invalid image attachment entry.");
      }
      const dataUrl = String(item.dataUrl || "");
      if (!ALLOWED_IMAGE_DATA_URL_RE.test(dataUrl)) {
        throw new Error("Only JPEG, PNG, WebP, or GIF image uploads are permitted. SVG and non-image files are blocked.");
      }
      if (dataUrl.length > MAX_IMAGE_DATA_URL_CHARS) {
        throw new Error("One or more images exceed the maximum allowed size (~330 KB encoded). Please compress the image and try again.");
      }
      const mimeMatch = /^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,/.exec(dataUrl);
      const mimeType = mimeMatch ? mimeMatch[1] === "image/jpg" ? "image/jpeg" : mimeMatch[1] : "image/jpeg";
      out.push({
        id: `att_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 7)}`,
        fileName: sanitizeSingleFileName(item.fileName),
        mimeType,
        dataUrl,
        caption: sanitizePlainText(item.caption || "", 200) || void 0,
        uploadedByStaffId: actor.id,
        uploadedByName: actor.name,
        uploadedByRole: actor.role,
        uploadedAt: nowIso
      });
    });
    return out;
  }
  router.get(
    "/staff/attachments",
    requireStaff([
      "Super Administrator",
      "Managing Director",
      "General Manager",
      "Auditor",
      "Administrator",
      "Supervisor"
    ]),
    (req, res) => {
      const user = req.staffUser;
      if (!canViewAllDepartmentAttachments(user)) {
        res.status(403).json({
          error: "Only Auditor, Finance, General Manager, Managing Director, and Super Administrator may view cross-department image attachments."
        });
        return;
      }
      try {
        const db = getDbSnapshot();
        const allowedBranches = getAllowedBranchIdsForUser(db, user);
        const branchOk = (branchId) => !allowedBranches || allowedBranches.has(branchId || "br_vi");
        const departmentFilter = String(req.query.department || "").trim();
        const sourceTypeFilter = String(req.query.sourceType || "").trim();
        const branchFilter = String(req.query.branchId || "").trim();
        const dateFromRaw = String(req.query.dateFrom || "").trim();
        const dateToRaw = String(req.query.dateTo || "").trim();
        const qFilter = String(req.query.q || "").trim().toLowerCase();
        const fromMs = dateFromRaw ? (/* @__PURE__ */ new Date(`${dateFromRaw}T00:00:00+01:00`)).getTime() : NaN;
        const toMs = dateToRaw ? (/* @__PURE__ */ new Date(`${dateToRaw}T23:59:59.999+01:00`)).getTime() : NaN;
        const items = [];
        for (const rep of db.maintenanceRepairs || []) {
          if (!branchOk(rep.branchId)) continue;
          for (const att of rep.attachments || []) {
            if (!ALLOWED_IMAGE_DATA_URL_RE.test(att.dataUrl)) continue;
            items.push({
              id: att.id,
              sourceType: "Repair",
              sourceId: rep.id,
              sourceRef: rep.repairRef,
              department: "Maintenance",
              branchId: rep.branchId || "br_vi",
              title: `${rep.assetOrLocation} (${rep.category})`,
              caption: att.caption || rep.issueDescription,
              fileName: att.fileName,
              mimeType: att.mimeType,
              dataUrl: att.dataUrl,
              uploadedByName: att.uploadedByName || rep.reportedByName,
              uploadedByRole: att.uploadedByRole,
              uploadedAt: att.uploadedAt || rep.createdAt,
              status: rep.status
            });
          }
        }
        for (const utl of db.utilityLogs || []) {
          if (!branchOk(utl.branchId)) continue;
          for (const att of utl.attachments || []) {
            if (!ALLOWED_IMAGE_DATA_URL_RE.test(att.dataUrl)) continue;
            items.push({
              id: att.id,
              sourceType: "Utility Log",
              sourceId: utl.id,
              sourceRef: utl.logRef,
              department: "Maintenance",
              branchId: utl.branchId || "br_vi",
              title: `${utl.category} ${utl.entryType} \u2014 ${utl.meterOrTankLabel}`,
              caption: att.caption || utl.notes || `${utl.quantityDelta} ${utl.unit}`,
              fileName: att.fileName,
              mimeType: att.mimeType,
              dataUrl: att.dataUrl,
              uploadedByName: att.uploadedByName || utl.recordedByName,
              uploadedByRole: att.uploadedByRole,
              uploadedAt: att.uploadedAt || utl.createdAt,
              status: utl.auditorVerified ? "Verified by Audit" : "Pending Audit"
            });
          }
        }
        for (const dmg of db.damagedStockReports || []) {
          if (!branchOk(dmg.branchId)) continue;
          if (!dmg.evidenceDataUrl || !ALLOWED_IMAGE_DATA_URL_RE.test(dmg.evidenceDataUrl)) continue;
          const mimeMatch = /^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,/.exec(dmg.evidenceDataUrl);
          const dmgDept = dmg.department || "Inventory";
          items.push({
            id: `dmg_ev_${dmg.id}`,
            sourceType: "Damaged Stock",
            sourceId: dmg.id,
            sourceRef: dmg.reportRef,
            department: dmgDept,
            branchId: dmg.branchId || "br_vi",
            title: `${dmg.itemName} (${dmg.category})`,
            caption: dmg.reason || `Qty ${dmg.quantity} ${dmg.unit} \xB7 ${dmg.location}`,
            fileName: sanitizeSingleFileName(dmg.evidenceName || `${dmg.reportRef}.jpg`),
            mimeType: mimeMatch ? mimeMatch[1] === "image/jpg" ? "image/jpeg" : mimeMatch[1] : "image/jpeg",
            dataUrl: dmg.evidenceDataUrl,
            uploadedByName: dmg.reportedByName,
            uploadedByRole: dmg.location,
            uploadedAt: dmg.createdAt,
            status: dmg.status
          });
        }
        for (const rec of db.departmentAttachments || []) {
          if (!branchOk(rec.branchId)) continue;
          if (!ALLOWED_IMAGE_DATA_URL_RE.test(rec.dataUrl)) continue;
          items.push({
            id: rec.id,
            sourceType: "Department Record",
            sourceId: rec.id,
            sourceRef: rec.sourceRef || rec.attachmentRef,
            department: rec.department,
            branchId: rec.branchId || "br_vi",
            title: rec.title,
            caption: rec.caption,
            fileName: rec.fileName,
            mimeType: rec.mimeType,
            dataUrl: rec.dataUrl,
            uploadedByName: rec.uploadedByName,
            uploadedByRole: rec.uploadedByRole,
            uploadedAt: rec.uploadedAt,
            status: "Attached"
          });
        }
        const filtered = items.filter((item) => {
          if (departmentFilter && departmentFilter !== "All" && item.department !== departmentFilter) {
            return false;
          }
          if (sourceTypeFilter && sourceTypeFilter !== "All" && item.sourceType !== sourceTypeFilter) {
            return false;
          }
          if (branchFilter && branchFilter !== "ALL" && item.branchId !== branchFilter) {
            return false;
          }
          if (!Number.isNaN(fromMs)) {
            const ts = new Date(item.uploadedAt).getTime();
            if (Number.isNaN(ts) || ts < fromMs) return false;
          }
          if (!Number.isNaN(toMs)) {
            const ts = new Date(item.uploadedAt).getTime();
            if (Number.isNaN(ts) || ts > toMs) return false;
          }
          if (qFilter) {
            const hay = [
              item.sourceRef,
              item.title,
              item.caption || "",
              item.department,
              item.fileName,
              item.uploadedByName,
              item.sourceType,
              item.status || ""
            ].join(" ").toLowerCase();
            if (!hay.includes(qFilter)) return false;
          }
          return true;
        }).sort((a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime());
        const byDepartment = {};
        const bySource = {};
        for (const it of items) {
          byDepartment[it.department] = (byDepartment[it.department] || 0) + 1;
          bySource[it.sourceType] = (bySource[it.sourceType] || 0) + 1;
        }
        res.json({
          attachments: filtered,
          totalCount: filtered.length,
          allCount: items.length,
          summary: {
            byDepartment,
            bySource
          }
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : "Unable to load department image attachments."
        });
      }
    }
  );
  router.post(
    "/staff/attachments",
    requireStaff([
      "Super Administrator",
      "Administrator",
      "General Manager",
      "Auditor",
      "Supervisor",
      "Inventory",
      "Cost Control",
      "Receptionist",
      "Waiter"
    ]),
    async (req, res) => {
      const user = req.staffUser;
      const allowedDepts = [
        "Front Desk",
        "Accommodation",
        "Restaurant",
        "Bar",
        "Laundry",
        "Events/Hall",
        "Housekeeping",
        "Inventory",
        "Maintenance",
        "Finance"
      ];
      const requestedDept = String(req.body?.department || user.department || "Maintenance");
      const department = allowedDepts.includes(requestedDept) ? requestedDept : "Maintenance";
      const title = sanitizePlainText(req.body?.title, 140);
      const caption = sanitizePlainText(req.body?.caption || "", 260);
      const sourceRef = sanitizePlainText(req.body?.sourceRef || "", 60);
      if (!title || title.length < 3) {
        res.status(400).json({ error: "A short descriptive title is required for the attachment." });
        return;
      }
      try {
        const parsed = sanitizeImageAttachmentsInput(
          [
            {
              fileName: req.body?.fileName,
              dataUrl: req.body?.dataUrl,
              caption
            }
          ],
          user,
          1
        );
        const img = parsed[0];
        const record = await withTransaction((db) => {
          if (!Array.isArray(db.departmentAttachments)) db.departmentAttachments = [];
          if (typeof db.counters.attachment !== "number") {
            db.counters.attachment = db.departmentAttachments.length + 1;
          }
          const seq = db.counters.attachment++;
          const branchId = user.branchId || "br_vi";
          const attachmentRef = `ATT-2611-${String(seq).padStart(3, "0")}`;
          const created = {
            id: img.id,
            attachmentRef,
            branchId,
            department,
            sourceRef: sourceRef || void 0,
            title,
            caption: caption || void 0,
            fileName: img.fileName,
            mimeType: img.mimeType,
            dataUrl: img.dataUrl,
            uploadedByStaffId: user.id,
            uploadedByName: user.name,
            uploadedByRole: user.role,
            uploadedAt: img.uploadedAt
          };
          db.departmentAttachments.unshift(created);
          recordSecurityAudit(db, {
            actorStaffId: user.id,
            actorName: user.name,
            actorRole: user.role,
            branchId,
            action: "Department Image Attachment Uploaded",
            resourceType: "DepartmentAttachmentRecord",
            resourceId: attachmentRef,
            summary: `${user.name} (${department}) uploaded "${title}" (${img.fileName}).`,
            ipAddress: req.ip
          });
          return created;
        });
        res.status(201).json({ attachment: record });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to upload department attachment."
        });
      }
    }
  );
  router.delete(
    "/staff/attachments/:id",
    requireStaff(["Super Administrator", "Administrator", "Auditor", "Supervisor", "General Manager"]),
    async (req, res) => {
      const user = req.staffUser;
      try {
        await withTransaction((db) => {
          const list = db.departmentAttachments || [];
          const idx = list.findIndex((a) => a.id === req.params.id);
          if (idx === -1) throw new Error("Department attachment not found.");
          const target = list[idx];
          if (user.role !== "Super Administrator" && target.uploadedByStaffId !== user.id) {
            throw new Error("Only the uploader or Super Administrator may delete this attachment.");
          }
          list.splice(idx, 1);
          recordSecurityAudit(db, {
            actorStaffId: user.id,
            actorName: user.name,
            actorRole: user.role,
            branchId: target.branchId,
            action: "Department Image Attachment Deleted",
            resourceType: "DepartmentAttachmentRecord",
            resourceId: target.attachmentRef,
            summary: `${user.name} deleted attachment ${target.attachmentRef} (${target.title}).`,
            ipAddress: req.ip
          });
        });
        res.json({ ok: true });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to delete attachment."
        });
      }
    }
  );
  router.get(
    "/staff/supabase/status",
    requireStaff([
      "Super Administrator",
      "Administrator",
      "Managing Director",
      "General Manager",
      "Auditor",
      "Cost Control",
      "Supervisor",
      "Inventory",
      "Receptionist",
      "Waiter"
    ]),
    (_req, res) => {
      res.json(getSupabaseConfig());
    }
  );
  router.post(
    "/staff/supabase/uploads",
    requireStaff([
      "Super Administrator",
      "Administrator",
      "Managing Director",
      "General Manager",
      "Auditor",
      "Cost Control",
      "Supervisor",
      "Inventory",
      "Receptionist",
      "Waiter"
    ]),
    async (req, res) => {
      const user = req.staffUser;
      const requestedBranchId = sanitizePlainText(req.body?.branchId || user.branchId || "br_vi", 64);
      const db = getDbSnapshot();
      const allowedBranches = getAllowedBranchIdsForUser(db, user);
      if (allowedBranches && !allowedBranches.has(requestedBranchId)) {
        res.status(403).json({ error: "You are not authorized to upload files for this branch." });
        return;
      }
      try {
        const storagePolicy = ensureSystemSettings(db.systemSettings).storage;
        const effectiveUseSigned = typeof req.body?.useSignedUrl === "boolean" ? req.body.useSignedUrl : storagePolicy.useSignedUrls;
        const effectiveSignedExpiry = req.body?.signedUrlExpiresInSeconds !== void 0 ? Number(req.body.signedUrlExpiresInSeconds) : storagePolicy.signedUrlExpirySeconds;
        const record = await handleSupabaseFileUpload(
          {
            fileName: String(req.body?.fileName || "file"),
            dataUrl: typeof req.body?.dataUrl === "string" ? req.body.dataUrl : void 0,
            base64: typeof req.body?.base64 === "string" ? req.body.base64 : void 0,
            mimeType: typeof req.body?.mimeType === "string" ? req.body.mimeType : void 0,
            branchId: requestedBranchId,
            caption: typeof req.body?.caption === "string" ? req.body.caption : "",
            department: typeof req.body?.department === "string" ? req.body.department : user.department,
            uploadedByStaffId: user.id,
            uploadedByName: user.name,
            useSignedUrl: effectiveUseSigned,
            signedUrlExpiresInSeconds: effectiveSignedExpiry
          },
          {
            maxSizeBytes: storagePolicy.maxUploadSizeMb * 1024 * 1024,
            allowedMimeTypes: storagePolicy.allowedMimeTypes
          }
        );
        await withTransaction((txDb) => {
          recordSecurityAudit(txDb, {
            actorStaffId: user.id,
            actorName: user.name,
            actorRole: user.role,
            branchId: requestedBranchId,
            action: "Supabase File Uploaded",
            resourceType: "SupabaseStorageObject",
            resourceId: record.storage_path,
            summary: `${user.name} uploaded ${record.file_name} (${record.file_size_bytes} bytes) to branch ${requestedBranchId}.`,
            ipAddress: req.ip
          });
        });
        res.status(201).json({ record });
      } catch (err) {
        if (err instanceof SupabaseConfigError) {
          res.status(503).json({ error: err.message });
          return;
        }
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to upload file to Supabase Storage."
        });
      }
    }
  );
  const buildSettingsPayload = (db, req) => {
    const settings = ensureSystemSettings(db.systemSettings);
    const supabaseStatus = getSupabaseConfig();
    const envChecklist = getEnvironmentIntegrationChecklist(settings.customEnvVars);
    const resendItem = envChecklist.find((i) => i.name === "RESEND_API_KEY");
    return {
      settings,
      envChecklist,
      supabaseStatus,
      emailConfigured: resendItem?.status === "configured",
      emailSource: resendItem?.source,
      inboundCallbackBaseUrl: resolveSafeAppOrigin(req.headers.origin)
    };
  };
  router.get(
    "/staff/settings",
    requireStaff(["Super Administrator"]),
    (req, res) => {
      const db = getDbSnapshot();
      res.json(buildSettingsPayload(db, req));
    }
  );
  router.patch(
    "/staff/settings",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      const body = req.body ?? {};
      try {
        const updatedDbSettings = await withTransaction((db) => {
          const current = ensureSystemSettings(db.systemSettings);
          const next = {
            ...current,
            general: { ...current.general },
            storage: { ...current.storage },
            email: { ...current.email },
            security: { ...current.security },
            paymentGateways: current.paymentGateways.map((g) => ({ ...g })),
            externalSites: current.externalSites.map((s) => ({ ...s }))
          };
          if (body.general && typeof body.general === "object") {
            const g = body.general;
            if (g.appName !== void 0) {
              const name = sanitizePlainText(g.appName, 120);
              if (name.length < 3) throw new Error("Application name must be at least 3 characters.");
              next.general.appName = name;
            }
            if (g.primaryDomain !== void 0) {
              const domain = String(g.primaryDomain || "").trim();
              next.general.primaryDomain = domain ? validateSafeExternalUrl(domain, false) : "";
            }
            if (g.supportEmail !== void 0) {
              const email = String(g.supportEmail || "").trim().toLowerCase();
              if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                throw new Error("Enter a valid support email address.");
              }
              next.general.supportEmail = email;
            }
            if (g.supportPhone !== void 0) {
              next.general.supportPhone = sanitizePlainText(g.supportPhone, 40);
            }
            if (g.timezone !== void 0) {
              const tz = sanitizePlainText(g.timezone, 64);
              if (tz) next.general.timezone = tz;
            }
            if (g.currency !== void 0) {
              const cur = sanitizePlainText(g.currency, 8).toUpperCase();
              if (cur) next.general.currency = cur;
            }
            if (g.standardCheckOutTimeWat !== void 0) {
              const t = String(g.standardCheckOutTimeWat || "").trim();
              if (!/^\d{2}:\d{2}$/.test(t)) {
                throw new Error("Check-out time must be formatted as HH:MM (24-hour WAT).");
              }
              next.general.standardCheckOutTimeWat = t;
              db.securityPolicy.automatedCheckoutTimeWat = t;
            }
            if (typeof g.publicBookingEnabled === "boolean") {
              next.general.publicBookingEnabled = g.publicBookingEnabled;
            }
            if (typeof g.maintenanceMode === "boolean") {
              next.general.maintenanceMode = g.maintenanceMode;
            }
            if (g.maintenanceMessage !== void 0) {
              next.general.maintenanceMessage = sanitizePlainText(g.maintenanceMessage, 240);
            }
          }
          if (body.storage && typeof body.storage === "object") {
            const st = body.storage;
            if (st.provider === "Local Encrypted Store" || st.provider === "Supabase Storage" || st.provider === "Hybrid") {
              next.storage.provider = st.provider;
            }
            if (st.maxUploadSizeMb !== void 0) {
              const n = Number(st.maxUploadSizeMb);
              if (!Number.isFinite(n) || n < 1 || n > 10) {
                throw new Error("Max upload size must be between 1 and 10 MB.");
              }
              next.storage.maxUploadSizeMb = Math.round(n);
            }
            if (st.maxImageDimensionPx !== void 0) {
              const px = Number(st.maxImageDimensionPx);
              if (!Number.isFinite(px) || px < 400 || px > 4096) {
                throw new Error("Max image dimension must be between 400 and 4096 pixels.");
              }
              next.storage.maxImageDimensionPx = Math.round(px);
            }
            if (Array.isArray(st.allowedMimeTypes)) {
              const filtered = st.allowedMimeTypes.filter(
                (m) => ALLOWED_STORAGE_MIMES.includes(m)
              );
              if (filtered.length === 0) {
                throw new Error(
                  "At least one allowed file format (image or text) must remain enabled."
                );
              }
              next.storage.allowedMimeTypes = Array.from(new Set(filtered));
            }
            if (typeof st.useSignedUrls === "boolean") {
              next.storage.useSignedUrls = st.useSignedUrls;
            }
            if (st.signedUrlExpirySeconds !== void 0) {
              const exp = Number(st.signedUrlExpirySeconds);
              if (!Number.isFinite(exp) || exp < 60 || exp > 86400) {
                throw new Error("Signed URL expiry must be between 60 and 86,400 seconds.");
              }
              next.storage.signedUrlExpirySeconds = Math.round(exp);
            }
          }
          if (body.email && typeof body.email === "object") {
            const em = body.email;
            if (em.senderName !== void 0) {
              next.email.senderName = sanitizePlainText(em.senderName, 80) || "Gladmann Hotel HMS";
            }
            if (em.fromAddress !== void 0) {
              const addr = String(em.fromAddress || "").trim().toLowerCase();
              if (addr && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) {
                throw new Error("Enter a valid From email address.");
              }
              next.email.fromAddress = addr;
            }
            if (em.replyToAddress !== void 0) {
              const addr = String(em.replyToAddress || "").trim().toLowerCase();
              if (addr && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) {
                throw new Error("Enter a valid Reply-To email address.");
              }
              next.email.replyToAddress = addr;
            }
            if (typeof em.welcomeEmailEnabled === "boolean") {
              next.email.welcomeEmailEnabled = em.welcomeEmailEnabled;
            }
            if (em.deliveryMode === "Live Send" || em.deliveryMode === "Queue Only") {
              next.email.deliveryMode = em.deliveryMode;
            }
          }
          if (Array.isArray(body.paymentGateways)) {
            const incomingById = /* @__PURE__ */ new Map();
            for (const g of body.paymentGateways) {
              if (g && typeof g.id === "string") incomingById.set(g.id, g);
            }
            next.paymentGateways = next.paymentGateways.map((existing) => {
              const patch = incomingById.get(existing.id);
              if (!patch) return existing;
              return {
                ...existing,
                enabled: typeof patch.enabled === "boolean" ? patch.enabled : existing.enabled,
                mode: patch.mode === "Live" || patch.mode === "Test" ? patch.mode : existing.mode,
                settlementCurrency: patch.settlementCurrency !== void 0 ? sanitizePlainText(patch.settlementCurrency, 8).toUpperCase() || existing.settlementCurrency : existing.settlementCurrency
              };
            });
          }
          if (body.security && typeof body.security === "object") {
            const sec = body.security;
            if (typeof sec.mfaRequiredForPrivileged === "boolean") {
              next.security.mfaRequiredForPrivileged = sec.mfaRequiredForPrivileged;
              db.securityPolicy.mfaRequiredForPrivileged = sec.mfaRequiredForPrivileged;
            }
            if (sec.sessionIdleTimeoutMinutes !== void 0) {
              const mins = Number(sec.sessionIdleTimeoutMinutes);
              if (!Number.isFinite(mins) || mins < 5 || mins > 480) {
                throw new Error("Session idle timeout must be between 5 and 480 minutes.");
              }
              next.security.sessionIdleTimeoutMinutes = Math.round(mins);
              db.securityPolicy.sessionIdleTimeoutMinutes = Math.round(mins);
            }
            if (sec.maxFailedLoginAttempts !== void 0) {
              const attempts = Number(sec.maxFailedLoginAttempts);
              if (!Number.isFinite(attempts) || attempts < 3 || attempts > 15) {
                throw new Error("Max failed login attempts must be between 3 and 15.");
              }
              next.security.maxFailedLoginAttempts = Math.round(attempts);
              db.securityPolicy.maxFailedLoginAttempts = Math.round(attempts);
            }
            if (Array.isArray(sec.allowedCorsOrigins)) {
              const validated = [];
              for (const rawOrigin of sec.allowedCorsOrigins.slice(0, 20)) {
                const str = String(rawOrigin || "").trim();
                if (!str) continue;
                const cleanUrl = new URL(validateSafeExternalUrl(str, false));
                validated.push(cleanUrl.origin);
              }
              next.security.allowedCorsOrigins = Array.from(new Set(validated));
            }
          }
          if (Array.isArray(body.customWebhookEvents)) {
            const normalizedEvents = [];
            for (const rawEv of body.customWebhookEvents.slice(0, 40)) {
              const norm = normalizeWebhookEventName(rawEv);
              if (norm && !DEFAULT_WEBHOOK_EVENTS.includes(norm)) {
                normalizedEvents.push(norm);
              }
            }
            next.customWebhookEvents = Array.from(new Set(normalizedEvents));
          }
          next.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
          next.updatedByName = actor.name;
          db.systemSettings = next;
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || "br_vi",
            action: "System Settings Updated",
            resourceType: "SystemSettingsConfig",
            resourceId: "global",
            summary: `${actor.name} updated system settings sections: ${Object.keys(body).join(", ") || "none"}.`,
            ipAddress: req.ip
          });
          return next;
        });
        const payload = buildSettingsPayload(getDbSnapshot(), req);
        res.json({ ...payload, settings: updatedDbSettings });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to save system settings."
        });
      }
    }
  );
  router.post(
    "/staff/settings/external-sites",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      const body = req.body ?? {};
      const name = sanitizePlainText(body.name, 100);
      const categoryRaw = String(body.category || "Custom Integration");
      const category = ALLOWED_EXTERNAL_SITE_CATEGORIES.includes(categoryRaw) ? categoryRaw : "Custom Integration";
      if (name.length < 2) {
        res.status(400).json({ error: "Provide a name for the external site or webhook integration." });
        return;
      }
      try {
        const siteUrl = body.siteUrl ? validateSafeExternalUrl(String(body.siteUrl), false) : "";
        const webhookUrl = body.webhookUrl ? validateSafeExternalUrl(String(body.webhookUrl), true) : "";
        if (!siteUrl && !webhookUrl) {
          throw new Error("Provide at least a Site URL or an HTTPS Webhook URL.");
        }
        const eventsRaw = Array.isArray(body.events) ? body.events : [];
        const events = Array.from(
          new Set(
            eventsRaw.map((e) => normalizeWebhookEventName(e)).filter(Boolean)
          )
        );
        const notes = sanitizePlainText(body.notes || "", 260);
        const enabled = body.enabled !== false;
        const created = await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const entry = {
            id: `ext_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            name,
            category,
            siteUrl,
            webhookUrl,
            events,
            enabled,
            notes,
            lastPingStatus: null,
            lastPingCode: null,
            lastPingLatencyMs: null,
            lastPingAt: null,
            lastPingMessage: null,
            createdAt: nowIso,
            updatedAt: nowIso
          };
          settings.externalSites.unshift(entry);
          settings.updatedAt = nowIso;
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || "br_vi",
            action: "External Site Integration Added",
            resourceType: "ExternalSiteIntegration",
            resourceId: entry.id,
            summary: `${actor.name} added external site integration "${entry.name}" (${entry.category}).`,
            ipAddress: req.ip
          });
          return entry;
        });
        res.status(201).json({ site: created, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to add external site integration."
        });
      }
    }
  );
  router.patch(
    "/staff/settings/external-sites/:id",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      const body = req.body ?? {};
      try {
        const updated = await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const idx = settings.externalSites.findIndex((s) => s.id === req.params.id);
          if (idx === -1) throw new Error("External site integration not found.");
          const existing = settings.externalSites[idx];
          const nextSiteUrl = body.siteUrl !== void 0 ? String(body.siteUrl || "").trim() ? validateSafeExternalUrl(String(body.siteUrl), false) : "" : existing.siteUrl;
          const nextWebhookUrl = body.webhookUrl !== void 0 ? String(body.webhookUrl || "").trim() ? validateSafeExternalUrl(String(body.webhookUrl), true) : "" : existing.webhookUrl;
          if (!nextSiteUrl && !nextWebhookUrl) {
            throw new Error("Integration must retain either a Site URL or an HTTPS Webhook URL.");
          }
          const categoryRaw = body.category;
          const nextCategory = categoryRaw && ALLOWED_EXTERNAL_SITE_CATEGORIES.includes(categoryRaw) ? categoryRaw : existing.category;
          const nextEvents = Array.isArray(body.events) ? Array.from(
            new Set(
              body.events.map((e) => normalizeWebhookEventName(e)).filter(Boolean)
            )
          ) : existing.events;
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const next = {
            ...existing,
            name: body.name !== void 0 ? sanitizePlainText(body.name, 100) || existing.name : existing.name,
            category: nextCategory,
            siteUrl: nextSiteUrl,
            webhookUrl: nextWebhookUrl,
            events: nextEvents,
            enabled: typeof body.enabled === "boolean" ? body.enabled : existing.enabled,
            notes: body.notes !== void 0 ? sanitizePlainText(body.notes, 260) : existing.notes,
            updatedAt: nowIso
          };
          settings.externalSites[idx] = next;
          settings.updatedAt = nowIso;
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || "br_vi",
            action: "External Site Integration Updated",
            resourceType: "ExternalSiteIntegration",
            resourceId: next.id,
            summary: `${actor.name} updated external site "${next.name}" (enabled=${next.enabled}).`,
            ipAddress: req.ip
          });
          return next;
        });
        res.json({ site: updated, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to update external site integration."
        });
      }
    }
  );
  router.delete(
    "/staff/settings/external-sites/:id",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      try {
        await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const idx = settings.externalSites.findIndex((s) => s.id === req.params.id);
          if (idx === -1) throw new Error("External site integration not found.");
          const [removed] = settings.externalSites.splice(idx, 1);
          settings.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || "br_vi",
            action: "External Site Integration Removed",
            resourceType: "ExternalSiteIntegration",
            resourceId: removed.id,
            summary: `${actor.name} removed external site integration "${removed.name}".`,
            ipAddress: req.ip
          });
        });
        res.json({ ok: true, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to delete external site integration."
        });
      }
    }
  );
  router.post(
    "/staff/settings/test-supabase",
    requireStaff(["Super Administrator"]),
    async (_req, res) => {
      const cfg = getSupabaseConfig();
      const client = getSupabaseClient();
      if (!cfg.configured || !client) {
        const missing = [];
        if (!cfg.hasUrl) {
          missing.push(
            cfg.urlSource === "placeholder" ? "SUPABASE_URL (still set to a placeholder or invalid URL)" : "SUPABASE_URL (or VITE_SUPABASE_URL)"
          );
        }
        if (!cfg.hasAnonKey) {
          missing.push(
            cfg.keySource === "placeholder" ? "SUPABASE_ANON_KEY (still set to a placeholder value)" : "SUPABASE_ANON_KEY (or VITE_SUPABASE_ANON_KEY)"
          );
        }
        const detail = `Supabase is not configured on the server. Missing or invalid: ${missing.join(", ")}. Set them in Render Environment Variables or System Settings \u2192 API Keys & Env Vars.`;
        res.status(503).json({
          ok: false,
          configured: false,
          hasUrl: cfg.hasUrl,
          hasAnonKey: cfg.hasAnonKey,
          urlSource: cfg.urlSource,
          keySource: cfg.keySource,
          bucket: cfg.bucket,
          tableName: cfg.tableName,
          error: detail,
          message: detail
        });
        return;
      }
      const startMs = Date.now();
      let storageOk = false;
      let storageMessage = "";
      let tableOk = false;
      let tableMessage = "";
      try {
        const { error: storageErr } = await client.storage.from(cfg.bucket).list("", { limit: 1 });
        if (storageErr) {
          storageMessage = storageErr.message;
        } else {
          storageOk = true;
          storageMessage = `Bucket "${cfg.bucket}" reachable.`;
        }
      } catch (err) {
        storageMessage = err instanceof Error ? err.message : "Storage probe failed.";
      }
      try {
        const { error: tableErr } = await client.from(cfg.tableName).select("id").limit(1);
        if (tableErr) {
          tableMessage = tableErr.message;
        } else {
          tableOk = true;
          tableMessage = `Table "${cfg.tableName}" reachable.`;
        }
      } catch (err) {
        tableMessage = err instanceof Error ? err.message : "Database table probe failed.";
      }
      res.json({
        ok: storageOk && tableOk,
        configured: true,
        latencyMs: Date.now() - startMs,
        bucket: cfg.bucket,
        tableName: cfg.tableName,
        storageOk,
        storageMessage,
        tableOk,
        tableMessage
      });
    }
  );
  router.post(
    "/staff/settings/provision-supabase",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const rawMode = String(body.mode || "auto").trim().toLowerCase();
      const mode = rawMode === "management-api" || rawMode === "postgres" ? rawMode : "auto";
      const transientAccessToken = typeof body.accessToken === "string" && body.accessToken.trim() ? body.accessToken.trim() : void 0;
      const transientDatabaseUrl = typeof body.databaseUrl === "string" && body.databaseUrl.trim() ? body.databaseUrl.trim() : void 0;
      const projectRefOverride = typeof body.projectRef === "string" && body.projectRef.trim() ? body.projectRef.trim() : void 0;
      const saveToVault = Boolean(body.saveToVault);
      const saveStoragePolicy = body.saveStoragePolicy !== false;
      const currentDb = getDbSnapshot();
      const currentSettings = ensureSystemSettings(currentDb.systemSettings);
      const requestedMimes = Array.isArray(body.allowedMimeTypes) ? body.allowedMimeTypes.map((m) => String(m || "").trim().toLowerCase()).filter(
        (m) => ALLOWED_STORAGE_MIMES.includes(m)
      ) : currentSettings.storage.allowedMimeTypes;
      const allowedMimeTypes = requestedMimes.length > 0 ? requestedMimes : [...ALLOWED_STORAGE_MIMES];
      const maxUploadSizeMb = typeof body.maxUploadSizeMb === "number" && Number.isFinite(body.maxUploadSizeMb) ? Math.min(10, Math.max(1, Math.floor(body.maxUploadSizeMb))) : currentSettings.storage.maxUploadSizeMb;
      const useSignedUrls = typeof body.useSignedUrls === "boolean" ? body.useSignedUrls : currentSettings.storage.useSignedUrls;
      try {
        if (saveToVault && (transientAccessToken || transientDatabaseUrl || projectRefOverride)) {
          await withTransaction((db) => {
            if (projectRefOverride) {
              setEncryptedSecretOnDb(db, {
                key: "SUPABASE_PROJECT_REF",
                value: projectRefOverride,
                actorStaffId: actor.id,
                actorName: actor.name
              });
            }
            if (transientAccessToken) {
              setEncryptedSecretOnDb(db, {
                key: "SUPABASE_ACCESS_TOKEN",
                value: transientAccessToken,
                actorStaffId: actor.id,
                actorName: actor.name
              });
            }
            if (transientDatabaseUrl) {
              setEncryptedSecretOnDb(db, {
                key: "SUPABASE_DATABASE_URL",
                value: transientDatabaseUrl,
                actorStaffId: actor.id,
                actorName: actor.name
              });
            }
            syncRuntimeConfigFromDb(db);
          });
        }
        const result = await provisionSupabaseStorage({
          mode,
          projectRef: projectRefOverride,
          allowedMimeTypes,
          maxUploadSizeMb,
          useSignedUrls,
          transientAccessToken,
          transientDatabaseUrl
        });
        await withTransaction((db) => {
          if (result.ok && saveStoragePolicy) {
            const settings = ensureSystemSettings(db.systemSettings);
            settings.storage = {
              ...settings.storage,
              allowedMimeTypes: result.enabledMimeTypes,
              maxUploadSizeMb: result.maxUploadSizeMb,
              useSignedUrls: result.useSignedUrls
            };
            settings.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
            settings.updatedByName = actor.name;
            db.systemSettings = settings;
          }
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || "br_vi",
            action: result.ok ? "Supabase Storage Auto-Provisioned" : "Supabase Storage Auto-Provision Failed",
            resourceType: "SystemSettingsConfig",
            resourceId: result.bucket,
            summary: result.ok ? `${actor.name} auto-provisioned bucket "${result.bucket}" and table "public.${result.tableName}" via ${result.methodUsed} (${result.enabledMimeTypes.length} formats).` : `${actor.name} auto-provision attempt (${mode}) failed for bucket "${result.bucket}".`,
            ipAddress: req.ip
          });
        });
        const freshDb = getDbSnapshot();
        res.json({
          ...result,
          settingsPayload: buildSettingsPayload(freshDb, req)
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : "Unable to run automatic Supabase storage setup.";
        res.status(400).json({
          ok: false,
          methodUsed: null,
          message,
          steps: [],
          verification: {
            ran: false,
            ok: false,
            storageOk: false,
            storageMessage: "",
            tableOk: false,
            tableMessage: ""
          }
        });
      }
    }
  );
  router.post(
    "/staff/settings/test-webhook",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      const siteId = String(req.body?.siteId || "").trim();
      if (!siteId) {
        res.status(400).json({ error: "Select an external site integration to ping." });
        return;
      }
      const db = getDbSnapshot();
      const settings = ensureSystemSettings(db.systemSettings);
      const target = settings.externalSites.find((s) => s.id === siteId);
      if (!target) {
        res.status(404).json({ error: "External site integration not found." });
        return;
      }
      if (!target.webhookUrl) {
        res.status(400).json({ error: "This integration does not have an HTTPS webhook URL configured." });
        return;
      }
      let safeTarget;
      try {
        safeTarget = await assertSafePublicWebhookTarget(target.webhookUrl);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Blocked webhook destination." });
        return;
      }
      const startMs = Date.now();
      let pingOk = false;
      let statusCode = null;
      let message = "";
      try {
        const response = await fetch(safeTarget.toString(), {
          method: "POST",
          redirect: "manual",
          signal: AbortSignal.timeout(5e3),
          headers: {
            "Content-Type": "application/json",
            "X-Gladmann-Event": "settings.ping",
            "X-Gladmann-Integration-Id": target.id
          },
          body: JSON.stringify({
            event: "settings.ping",
            integrationId: target.id,
            integrationName: target.name,
            sentAt: (/* @__PURE__ */ new Date()).toISOString(),
            sentBy: actor.name
          })
        });
        statusCode = response.status;
        pingOk = response.status >= 200 && response.status < 300;
        message = pingOk ? `Endpoint acknowledged ping with HTTP ${response.status}.` : `Endpoint responded with HTTP ${response.status}.`;
      } catch (err) {
        message = err instanceof Error ? `Ping failed: ${err.message}` : "Webhook ping failed.";
      }
      const latencyMs = Date.now() - startMs;
      const nowIso = (/* @__PURE__ */ new Date()).toISOString();
      await withTransaction((txDb) => {
        const txSettings = ensureSystemSettings(txDb.systemSettings);
        const idx = txSettings.externalSites.findIndex((s) => s.id === siteId);
        if (idx !== -1) {
          txSettings.externalSites[idx] = {
            ...txSettings.externalSites[idx],
            lastPingStatus: pingOk ? "ok" : "failed",
            lastPingCode: statusCode,
            lastPingLatencyMs: latencyMs,
            lastPingAt: nowIso,
            lastPingMessage: message,
            updatedAt: nowIso
          };
          txDb.systemSettings = txSettings;
        }
        recordSecurityAudit(txDb, {
          actorStaffId: actor.id,
          actorName: actor.name,
          actorRole: actor.role,
          branchId: actor.branchId || "br_vi",
          action: "External Webhook Ping Tested",
          resourceType: "ExternalSiteIntegration",
          resourceId: target.id,
          summary: `${actor.name} tested webhook for "${target.name}" -> ${pingOk ? "OK" : "FAILED"} (${statusCode ?? "no status"}, ${latencyMs}ms).`,
          ipAddress: req.ip
        });
      });
      res.json({
        ok: pingOk,
        statusCode,
        latencyMs,
        message,
        ...buildSettingsPayload(getDbSnapshot(), req)
      });
    }
  );
  router.post(
    "/staff/settings/test-email",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      const resendKey = getRuntimeEnv("RESEND_API_KEY").trim();
      const configured = Boolean(resendKey) && !resendKey.includes("REPLACE_WITH_");
      if (!configured) {
        res.json({
          ok: false,
          configured: false,
          message: "RESEND_API_KEY is not configured yet. Add it under System Settings \u2192 API Keys & Env Vars (DB Override) or in your server environment variables."
        });
        return;
      }
      const recipient = String(actor.email || "").trim().toLowerCase();
      if (!recipient || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
        res.status(400).json({
          ok: false,
          configured: true,
          message: "Your Super Administrator account does not have a valid contact email configured."
        });
        return;
      }
      const settings = ensureSystemSettings(getDbSnapshot().systemSettings);
      const fromAddress = getRuntimeEnv("EMAIL_FROM").trim() || `${settings.email.senderName} <${settings.email.fromAddress || "noreply@gladmannhotel.ng"}>`;
      try {
        const response = await fetch("https://api.resend.com/emails", {
          method: "POST",
          signal: AbortSignal.timeout(7e3),
          headers: {
            Authorization: `Bearer ${resendKey}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            from: fromAddress,
            to: [recipient],
            reply_to: settings.email.replyToAddress || void 0,
            subject: "Gladmann HMS \u2014 Test Email Delivery Verification",
            html: `<p>Hello ${actor.name.replace(/[<>&]/g, "")},</p><p>This test confirms outbound email delivery is properly configured for <strong>${settings.general.appName.replace(/[<>&]/g, "")}</strong>.</p>`
          })
        });
        if (!response.ok) {
          res.status(502).json({
            ok: false,
            configured: true,
            message: `Email provider returned HTTP ${response.status}. Verify EMAIL_FROM domain verification and RESEND_API_KEY.`
          });
          return;
        }
        await withTransaction((txDb) => {
          recordSecurityAudit(txDb, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || "br_vi",
            action: "Test Email Delivery Sent",
            resourceType: "SystemSettingsConfig",
            resourceId: "email",
            summary: `${actor.name} triggered a live email delivery test to their own staff email.`,
            ipAddress: req.ip
          });
        });
        res.json({
          ok: true,
          configured: true,
          message: `Test email dispatched to ${recipient}.`
        });
      } catch (err) {
        res.status(502).json({
          ok: false,
          configured: true,
          message: err instanceof Error ? err.message : "Unable to reach email provider."
        });
      }
    }
  );
  router.post(
    "/staff/settings/payment-gateways",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      const body = req.body ?? {};
      const provider = sanitizePlainText(body.provider, 60);
      if (provider.length < 2) {
        res.status(400).json({ error: "Enter a payment provider name (at least 2 characters)." });
        return;
      }
      try {
        const envSecretName = body.envSecretName ? validateEnvVarName(body.envSecretName) : void 0;
        const created = await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const entry = {
            id: `pg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            provider,
            enabled: body.enabled !== false,
            mode: body.mode === "Live" ? "Live" : "Test",
            settlementCurrency: sanitizePlainText(body.settlementCurrency || "NGN", 8).toUpperCase() || "NGN",
            ...envSecretName ? { envSecretName } : {},
            notes: sanitizePlainText(body.notes || "", 200),
            isCustom: true
          };
          settings.paymentGateways.push(entry);
          settings.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || "br_vi",
            action: "Payment Gateway Added",
            resourceType: "PaymentGatewaySetting",
            resourceId: entry.id,
            summary: `${actor.name} added payment gateway "${entry.provider}" (${entry.mode}).`,
            ipAddress: req.ip
          });
          return entry;
        });
        res.status(201).json({ gateway: created, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to add payment gateway."
        });
      }
    }
  );
  router.patch(
    "/staff/settings/payment-gateways/:id",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      const body = req.body ?? {};
      try {
        const updated = await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const idx = settings.paymentGateways.findIndex((g) => g.id === req.params.id);
          if (idx === -1) throw new Error("Payment gateway not found.");
          const existing = settings.paymentGateways[idx];
          const envSecretName = body.envSecretName !== void 0 ? String(body.envSecretName || "").trim() ? validateEnvVarName(body.envSecretName) : void 0 : existing.envSecretName;
          const next = {
            ...existing,
            provider: body.provider !== void 0 ? sanitizePlainText(body.provider, 60) || existing.provider : existing.provider,
            enabled: typeof body.enabled === "boolean" ? body.enabled : existing.enabled,
            mode: body.mode === "Live" || body.mode === "Test" ? body.mode : existing.mode,
            settlementCurrency: body.settlementCurrency !== void 0 ? sanitizePlainText(body.settlementCurrency, 8).toUpperCase() || existing.settlementCurrency : existing.settlementCurrency,
            envSecretName,
            notes: body.notes !== void 0 ? sanitizePlainText(body.notes, 200) : existing.notes
          };
          settings.paymentGateways[idx] = next;
          settings.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || "br_vi",
            action: "Payment Gateway Updated",
            resourceType: "PaymentGatewaySetting",
            resourceId: next.id,
            summary: `${actor.name} updated payment gateway "${next.provider}" (enabled=${next.enabled}, mode=${next.mode}).`,
            ipAddress: req.ip
          });
          return next;
        });
        res.json({ gateway: updated, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to update payment gateway."
        });
      }
    }
  );
  router.delete(
    "/staff/settings/payment-gateways/:id",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      try {
        await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const idx = settings.paymentGateways.findIndex((g) => g.id === req.params.id);
          if (idx === -1) throw new Error("Payment gateway not found.");
          const [removed] = settings.paymentGateways.splice(idx, 1);
          settings.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || "br_vi",
            action: "Payment Gateway Removed",
            resourceType: "PaymentGatewaySetting",
            resourceId: removed.id,
            summary: `${actor.name} removed payment gateway "${removed.provider}".`,
            ipAddress: req.ip
          });
        });
        res.json({ ok: true, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to remove payment gateway."
        });
      }
    }
  );
  router.post(
    "/staff/settings/custom",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      const body = req.body ?? {};
      try {
        const key = validateCustomSettingKey(body.key);
        const label = sanitizePlainText(body.label || key, 100);
        const sectionRaw = String(body.section || "custom");
        const section = ALLOWED_CUSTOM_SECTIONS.includes(sectionRaw) ? sectionRaw : "custom";
        const valueTypeRaw = String(body.valueType || "text");
        const valueType = ALLOWED_CUSTOM_VALUE_TYPES.includes(valueTypeRaw) ? valueTypeRaw : "text";
        const value = coerceCustomSettingValue(valueType, body.value);
        const description = sanitizePlainText(body.description || "", 240);
        const created = await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const duplicate = settings.customSettings.find(
            (s) => s.section === section && s.key.toLowerCase() === key.toLowerCase()
          );
          if (duplicate) {
            throw new Error(`Setting key "${key}" already exists in the "${section}" section.`);
          }
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const entry = {
            id: `cs_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            section,
            key,
            label,
            valueType,
            value,
            description,
            updatedAt: nowIso,
            updatedByName: actor.name
          };
          settings.customSettings.unshift(entry);
          settings.updatedAt = nowIso;
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || "br_vi",
            action: "Custom Setting Added",
            resourceType: "CustomSettingRecord",
            resourceId: `${section}:${key}`,
            summary: `${actor.name} added custom setting "${label}" (${section}.${key}).`,
            ipAddress: req.ip
          });
          return entry;
        });
        res.status(201).json({ customSetting: created, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to add custom setting."
        });
      }
    }
  );
  router.patch(
    "/staff/settings/custom/:id",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      const body = req.body ?? {};
      try {
        const updated = await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const idx = settings.customSettings.findIndex((s) => s.id === req.params.id);
          if (idx === -1) throw new Error("Custom setting not found.");
          const existing = settings.customSettings[idx];
          const nextSectionRaw = body.section;
          const nextSection = nextSectionRaw && ALLOWED_CUSTOM_SECTIONS.includes(nextSectionRaw) ? nextSectionRaw : existing.section;
          const nextTypeRaw = body.valueType;
          const nextType = nextTypeRaw && ALLOWED_CUSTOM_VALUE_TYPES.includes(nextTypeRaw) ? nextTypeRaw : existing.valueType;
          const nextKey = body.key !== void 0 ? validateCustomSettingKey(body.key) : existing.key;
          const conflict = settings.customSettings.find(
            (s) => s.id !== existing.id && s.section === nextSection && s.key.toLowerCase() === nextKey.toLowerCase()
          );
          if (conflict) {
            throw new Error(`Setting key "${nextKey}" already exists in "${nextSection}".`);
          }
          const nextValue = body.value !== void 0 ? coerceCustomSettingValue(nextType, body.value) : coerceCustomSettingValue(nextType, existing.value);
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const next = {
            ...existing,
            section: nextSection,
            key: nextKey,
            label: body.label !== void 0 ? sanitizePlainText(body.label, 100) || existing.label : existing.label,
            valueType: nextType,
            value: nextValue,
            description: body.description !== void 0 ? sanitizePlainText(body.description, 240) : existing.description,
            updatedAt: nowIso,
            updatedByName: actor.name
          };
          settings.customSettings[idx] = next;
          settings.updatedAt = nowIso;
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || "br_vi",
            action: "Custom Setting Updated",
            resourceType: "CustomSettingRecord",
            resourceId: `${next.section}:${next.key}`,
            summary: `${actor.name} updated custom setting "${next.label}" (${next.section}.${next.key}).`,
            ipAddress: req.ip
          });
          return next;
        });
        res.json({ customSetting: updated, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to update custom setting."
        });
      }
    }
  );
  router.delete(
    "/staff/settings/custom/:id",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      try {
        await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const idx = settings.customSettings.findIndex((s) => s.id === req.params.id);
          if (idx === -1) throw new Error("Custom setting not found.");
          const [removed] = settings.customSettings.splice(idx, 1);
          settings.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || "br_vi",
            action: "Custom Setting Deleted",
            resourceType: "CustomSettingRecord",
            resourceId: `${removed.section}:${removed.key}`,
            summary: `${actor.name} removed custom setting "${removed.label}".`,
            ipAddress: req.ip
          });
        });
        res.json({ ok: true, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to delete custom setting."
        });
      }
    }
  );
  router.post(
    "/staff/settings/env-vars",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      const body = req.body ?? {};
      try {
        const name = validateEnvVarName(body.name);
        const catRaw = String(body.category || "Custom Integration");
        const category = ALLOWED_ENV_CATEGORIES.includes(catRaw) ? catRaw : "Custom Integration";
        const description = sanitizePlainText(body.description || "Server-side integration variable.", 220);
        const required = Boolean(body.required);
        const created = await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const existingList = getEnvironmentIntegrationChecklist(settings.customEnvVars);
          if (existingList.some((e) => e.name === name)) {
            throw new Error(`Environment variable "${name}" is already tracked.`);
          }
          const entry = {
            id: `env_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            name,
            category,
            description,
            required
          };
          settings.customEnvVars.push(entry);
          settings.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || "br_vi",
            action: "Tracked Env Var Added",
            resourceType: "CustomEnvVarDefinition",
            resourceId: name,
            summary: `${actor.name} registered env var "${name}" for server status tracking.`,
            ipAddress: req.ip
          });
          return entry;
        });
        res.status(201).json({ envVar: created, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to register environment variable."
        });
      }
    }
  );
  router.delete(
    "/staff/settings/env-vars/:id",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      try {
        await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const idx = settings.customEnvVars.findIndex((e) => e.id === req.params.id);
          if (idx === -1) throw new Error("Custom environment variable not found.");
          const [removed] = settings.customEnvVars.splice(idx, 1);
          settings.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || "br_vi",
            action: "Tracked Env Var Removed",
            resourceType: "CustomEnvVarDefinition",
            resourceId: removed.name,
            summary: `${actor.name} removed tracked env var "${removed.name}".`,
            ipAddress: req.ip
          });
        });
        res.json({ ok: true, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to remove environment variable."
        });
      }
    }
  );
  router.post(
    "/staff/settings/storage-profiles",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      const body = req.body ?? {};
      const label = sanitizePlainText(body.label, 80);
      const bucketName = sanitizePlainText(body.bucketName, 80);
      const tableName = sanitizePlainText(body.tableName || "", 80);
      if (label.length < 2 || bucketName.length < 2) {
        res.status(400).json({ error: "Provide a profile label and bucket name." });
        return;
      }
      const provider = body.provider === "Local Encrypted Store" || body.provider === "S3 Compatible" ? body.provider : "Supabase Storage";
      try {
        const created = await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const isDefault = Boolean(body.isDefault);
          if (isDefault) {
            settings.storageProfiles = settings.storageProfiles.map((p) => ({
              ...p,
              isDefault: false
            }));
          }
          const entry = {
            id: `stp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            label,
            bucketName,
            tableName,
            provider,
            useSignedUrls: Boolean(body.useSignedUrls),
            isDefault,
            notes: sanitizePlainText(body.notes || "", 200)
          };
          settings.storageProfiles.push(entry);
          settings.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || "br_vi",
            action: "Storage Profile Added",
            resourceType: "StorageBucketProfile",
            resourceId: entry.id,
            summary: `${actor.name} added storage profile "${entry.label}" (${entry.bucketName}).`,
            ipAddress: req.ip
          });
          return entry;
        });
        res.status(201).json({ profile: created, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to add storage profile."
        });
      }
    }
  );
  router.patch(
    "/staff/settings/storage-profiles/:id",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      const body = req.body ?? {};
      try {
        const updated = await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const idx = settings.storageProfiles.findIndex((p) => p.id === req.params.id);
          if (idx === -1) throw new Error("Storage profile not found.");
          if (body.isDefault === true) {
            settings.storageProfiles = settings.storageProfiles.map((p) => ({
              ...p,
              isDefault: false
            }));
          }
          const existing = settings.storageProfiles[idx];
          const next = {
            ...existing,
            label: body.label !== void 0 ? sanitizePlainText(body.label, 80) || existing.label : existing.label,
            bucketName: body.bucketName !== void 0 ? sanitizePlainText(body.bucketName, 80) || existing.bucketName : existing.bucketName,
            tableName: body.tableName !== void 0 ? sanitizePlainText(body.tableName, 80) : existing.tableName,
            provider: body.provider === "Local Encrypted Store" || body.provider === "S3 Compatible" || body.provider === "Supabase Storage" ? body.provider : existing.provider,
            useSignedUrls: typeof body.useSignedUrls === "boolean" ? body.useSignedUrls : existing.useSignedUrls,
            isDefault: typeof body.isDefault === "boolean" ? body.isDefault : existing.isDefault,
            notes: body.notes !== void 0 ? sanitizePlainText(body.notes, 200) : existing.notes
          };
          settings.storageProfiles[idx] = next;
          settings.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          return next;
        });
        res.json({ profile: updated, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to update storage profile."
        });
      }
    }
  );
  router.delete(
    "/staff/settings/storage-profiles/:id",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      try {
        await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const idx = settings.storageProfiles.findIndex((p) => p.id === req.params.id);
          if (idx === -1) throw new Error("Storage profile not found.");
          settings.storageProfiles.splice(idx, 1);
          settings.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
        });
        res.json({ ok: true, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to delete storage profile."
        });
      }
    }
  );
  router.post(
    "/staff/settings/email-profiles",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      const body = req.body ?? {};
      const label = sanitizePlainText(body.label, 80);
      const fromAddress = String(body.fromAddress || "").trim().toLowerCase();
      const replyToAddress = String(body.replyToAddress || "").trim().toLowerCase();
      if (label.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fromAddress)) {
        res.status(400).json({ error: "Provide a profile label and a valid From email address." });
        return;
      }
      if (replyToAddress && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyToAddress)) {
        res.status(400).json({ error: "Provide a valid Reply-To email address." });
        return;
      }
      try {
        const created = await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const isDefault = Boolean(body.isDefault);
          if (isDefault) {
            settings.emailProfiles = settings.emailProfiles.map((p) => ({
              ...p,
              isDefault: false
            }));
          }
          const entry = {
            id: `emp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            label,
            senderName: sanitizePlainText(body.senderName || label, 80),
            fromAddress,
            replyToAddress,
            purpose: sanitizePlainText(body.purpose || "", 180),
            isDefault
          };
          settings.emailProfiles.push(entry);
          settings.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          return entry;
        });
        res.status(201).json({ profile: created, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to add email sender profile."
        });
      }
    }
  );
  router.patch(
    "/staff/settings/email-profiles/:id",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      const body = req.body ?? {};
      try {
        const updated = await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const idx = settings.emailProfiles.findIndex((p) => p.id === req.params.id);
          if (idx === -1) throw new Error("Email sender profile not found.");
          if (body.isDefault === true) {
            settings.emailProfiles = settings.emailProfiles.map((p) => ({
              ...p,
              isDefault: false
            }));
          }
          const existing = settings.emailProfiles[idx];
          const fromAddress = body.fromAddress !== void 0 ? String(body.fromAddress || "").trim().toLowerCase() : existing.fromAddress;
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fromAddress)) {
            throw new Error("Provide a valid From email address.");
          }
          const replyToAddress = body.replyToAddress !== void 0 ? String(body.replyToAddress || "").trim().toLowerCase() : existing.replyToAddress;
          if (replyToAddress && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyToAddress)) {
            throw new Error("Provide a valid Reply-To email address.");
          }
          const next = {
            ...existing,
            label: body.label !== void 0 ? sanitizePlainText(body.label, 80) || existing.label : existing.label,
            senderName: body.senderName !== void 0 ? sanitizePlainText(body.senderName, 80) || existing.senderName : existing.senderName,
            fromAddress,
            replyToAddress,
            purpose: body.purpose !== void 0 ? sanitizePlainText(body.purpose, 180) : existing.purpose,
            isDefault: typeof body.isDefault === "boolean" ? body.isDefault : existing.isDefault
          };
          settings.emailProfiles[idx] = next;
          settings.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          return next;
        });
        res.json({ profile: updated, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to update email sender profile."
        });
      }
    }
  );
  router.delete(
    "/staff/settings/email-profiles/:id",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      try {
        await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const idx = settings.emailProfiles.findIndex((p) => p.id === req.params.id);
          if (idx === -1) throw new Error("Email sender profile not found.");
          settings.emailProfiles.splice(idx, 1);
          settings.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
        });
        res.json({ ok: true, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to delete email sender profile."
        });
      }
    }
  );
  router.get(
    "/staff/settings/credentials",
    requireStaff(["Super Administrator"]),
    (_req, res) => {
      res.json(buildRuntimeCredentialsPayload(getDbSnapshot()));
    }
  );
  router.put(
    "/staff/settings/credentials/:key",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      const body = req.body ?? {};
      try {
        const key = validateRuntimeCredentialKey(req.params.key);
        const catRaw = body.category;
        const category = catRaw && ALLOWED_ENV_CATEGORIES.includes(catRaw) ? catRaw : void 0;
        const saved = await withTransaction((db) => {
          const rec = setEncryptedSecretOnDb(db, {
            key,
            value: body.value,
            category,
            label: body.label !== void 0 ? sanitizePlainText(body.label, 100) : void 0,
            description: body.description !== void 0 ? sanitizePlainText(body.description, 240) : void 0,
            isSecret: typeof body.isSecret === "boolean" ? body.isSecret : void 0,
            actorStaffId: actor.id,
            actorName: actor.name
          });
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || "br_vi",
            action: "Runtime Credential Override Saved",
            resourceType: "StoredRuntimeSecretRecord",
            resourceId: rec.key,
            summary: `${actor.name} updated encrypted DB override for ${rec.key} (fp:${rec.keyFingerprint}).`,
            ipAddress: req.ip
          });
          return rec;
        });
        const latestDb = getDbSnapshot();
        syncRuntimeConfigFromDb(latestDb);
        res.json({
          savedKey: saved.key,
          keyFingerprint: saved.keyFingerprint,
          ...buildRuntimeCredentialsPayload(latestDb),
          settingsPayload: buildSettingsPayload(latestDb, req)
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to save runtime credential override."
        });
      }
    }
  );
  router.post(
    "/staff/settings/credentials/batch",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      const items = req.body?.items;
      if (!Array.isArray(items) || items.length === 0 || items.length > 30) {
        res.status(400).json({ error: "Provide between 1 and 30 credential entries to update." });
        return;
      }
      try {
        const savedKeys = await withTransaction((db) => {
          const updated = [];
          for (const raw of items) {
            if (!raw || typeof raw !== "object") continue;
            const catRaw = raw.category;
            const category = catRaw && ALLOWED_ENV_CATEGORIES.includes(catRaw) ? catRaw : void 0;
            const rec = setEncryptedSecretOnDb(db, {
              key: raw.key,
              value: raw.value,
              category,
              label: raw.label !== void 0 ? sanitizePlainText(raw.label, 100) : void 0,
              description: raw.description !== void 0 ? sanitizePlainText(raw.description, 240) : void 0,
              isSecret: typeof raw.isSecret === "boolean" ? raw.isSecret : void 0,
              actorStaffId: actor.id,
              actorName: actor.name
            });
            updated.push(rec.key);
          }
          if (updated.length === 0) {
            throw new Error("No valid credential entries provided.");
          }
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || "br_vi",
            action: "Runtime Credentials Batch Updated",
            resourceType: "StoredRuntimeSecretRecord",
            resourceId: updated.join(","),
            summary: `${actor.name} updated ${updated.length} encrypted DB credential override(s): ${updated.join(", ")}.`,
            ipAddress: req.ip
          });
          return updated;
        });
        const latestDb = getDbSnapshot();
        syncRuntimeConfigFromDb(latestDb);
        res.json({
          savedKeys,
          ...buildRuntimeCredentialsPayload(latestDb),
          settingsPayload: buildSettingsPayload(latestDb, req)
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Batch credential update failed."
        });
      }
    }
  );
  router.delete(
    "/staff/settings/credentials/:key",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      try {
        const key = validateRuntimeCredentialKey(req.params.key);
        await withTransaction((db) => {
          if (!db.systemSecrets || !db.systemSecrets[key]) {
            throw new Error(`No database override exists for "${key}".`);
          }
          delete db.systemSecrets[key];
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || "br_vi",
            action: "Runtime Credential Override Reverted",
            resourceType: "StoredRuntimeSecretRecord",
            resourceId: key,
            summary: `${actor.name} removed DB override for ${key}; reverted to server environment fallback.`,
            ipAddress: req.ip
          });
        });
        const latestDb = getDbSnapshot();
        syncRuntimeConfigFromDb(latestDb);
        res.json({
          ok: true,
          revertedKey: key,
          ...buildRuntimeCredentialsPayload(latestDb),
          settingsPayload: buildSettingsPayload(latestDb, req)
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to revert credential override."
        });
      }
    }
  );
  router.post(
    "/staff/settings/credentials/reload",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      const actor = req.staffUser;
      const payload = bootstrapRuntimeConfig(getDbSnapshot);
      await withTransaction((db) => {
        recordSecurityAudit(db, {
          actorStaffId: actor.id,
          actorName: actor.name,
          actorRole: actor.role,
          branchId: actor.branchId || "br_vi",
          action: "Runtime Credential Vault Reloaded",
          resourceType: "StoredRuntimeSecretRecord",
          resourceId: "vault",
          summary: `${actor.name} reloaded runtime credentials vault (${payload.summary.dbOverrides} DB overrides active).`,
          ipAddress: req.ip
        });
      });
      res.json({
        ok: true,
        ...payload,
        settingsPayload: buildSettingsPayload(getDbSnapshot(), req)
      });
    }
  );
  registerModuleRoutes(router, requireStaff);
}

// server/routesDataProtection.ts
import fs3 from "node:fs";
import path3 from "node:path";
var SENSITIVE_FIELD_RE = /password|secret|token|key|mfa|pin|credential|authorization|cookie|private/i;
function redactObject(raw, depth = 0) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || depth > 2) return null;
  const out = {};
  for (const [k, v] of Object.entries(raw).slice(0, 24)) {
    if (SENSITIVE_FIELD_RE.test(k)) {
      out[k] = "[REDACTED]";
      continue;
    }
    if (typeof v === "string") {
      out[k] = v.length > 180 ? `${v.slice(0, 180)}...` : v;
    } else if (typeof v === "number" || typeof v === "boolean" || v === null) {
      out[k] = v;
    } else if (Array.isArray(v)) {
      out[k] = `[${v.length} item(s)]`;
    } else if (typeof v === "object") {
      out[k] = redactObject(v, depth + 1) || "[object]";
    }
  }
  return out;
}
var AUDITED_MUTATION_PATTERNS = [
  { re: /^\/staff\/reservations$/, entityType: "Reservation", action: "Created Reservation" },
  { re: /^\/staff\/reservations\/[^/]+\/check-in$/, entityType: "Reservation", action: "Guest Check-In" },
  { re: /^\/staff\/folios\/[^/]+\/entries$/, entityType: "FolioEntry", action: "Posted Folio Entry / Payment" },
  { re: /^\/staff\/folios\/[^/]+\/checkout$/, entityType: "Folio", action: "Guest Check-Out" },
  { re: /^\/staff\/pos\/orders$/, entityType: "PosOrder", action: "Recorded POS Sale" },
  { re: /^\/staff\/laundry\/orders$/, entityType: "LaundryOrder", action: "Recorded Laundry Order" },
  { re: /^\/staff\/expenses$/, entityType: "Expense", action: "Recorded Expense" },
  { re: /^\/staff\/approvals\/[^/]+\/resolve$/, entityType: "Approval", action: "Resolved Approval" },
  { re: /^\/staff\/voids/, entityType: "VoidRequest", action: "Void Request / Resolution" },
  { re: /^\/staff\/inventory/, entityType: "Inventory", action: "Inventory Operation" },
  { re: /^\/staff\/grn/, entityType: "GRN", action: "Goods Received Note Operation" },
  { re: /^\/staff\/market-lists/, entityType: "MarketList", action: "Market List Operation" },
  { re: /^\/staff\/housekeeping-inventory/, entityType: "HousekeepingInventory", action: "Housekeeping Inventory Action" },
  { re: /^\/staff\/maintenance/, entityType: "Maintenance", action: "Maintenance Store / Asset Action" },
  { re: /^\/staff\/generators/, entityType: "Generator", action: "Generator / Fuel Action" }
];
function createMutationGuardMiddleware(req, res, next) {
  const isMutation = req.method === "POST" || req.method === "PUT" || req.method === "PATCH";
  const apiPath = req.path.startsWith("/staff/") ? req.path : `/staff${req.path}`;
  if (!isMutation || !apiPath.startsWith("/staff/")) {
    next();
    return;
  }
  if (apiPath.startsWith("/staff/data-protection/") || apiPath.startsWith("/staff/sync/replay") || apiPath.startsWith("/staff/system-settings/")) {
    next();
    return;
  }
  if (!req.staffUser) {
    next();
    return;
  }
  const headerKey = String(req.headers["x-idempotency-key"] || "").trim();
  const bodyKey = req.body && typeof req.body === "object" && typeof req.body.idempotencyKey === "string" ? req.body.idempotencyKey.trim() : "";
  const idempotencyKey = (headerKey || bodyKey).slice(0, 128);
  if (idempotencyKey) {
    const existing = checkIdempotencyKey(getDbSnapshot(), idempotencyKey);
    if (existing) {
      res.status(200).json({
        ...existing.responseSummary,
        duplicate: true,
        idempotencyKey,
        message: "Duplicate transaction prevented (already processed safely)."
      });
      return;
    }
  }
  const matchedRule = AUDITED_MUTATION_PATTERNS.find((p) => p.re.test(apiPath));
  const shouldCapture = Boolean(idempotencyKey || matchedRule);
  if (!shouldCapture) {
    next();
    return;
  }
  const origJson = res.json.bind(res);
  res.json = ((payload) => {
    const status = res.statusCode || 200;
    if (status >= 200 && status < 300) {
      const actor = req.staffUser;
      const bodySnap = redactObject(req.body);
      const resSummary = redactObject(payload) || { ok: true };
      const reason = req.body && typeof req.body.reason === "string" && req.body.reason || req.body && typeof req.body.notes === "string" && req.body.notes || `${req.method} ${req.path}`;
      const ip = String(req.headers["x-forwarded-for"] || req.ip || "127.0.0.1").split(",")[0].trim();
      void withTransaction((db) => {
        if (idempotencyKey) {
          storeIdempotencyKey(db, {
            key: idempotencyKey,
            endpoint: `${req.method} ${apiPath}`,
            actorStaffId: actor?.id,
            statusCode: status,
            responseSummary: resSummary
          });
        }
        if (matchedRule && actor) {
          recordImmutableAudit(db, {
            entityType: matchedRule.entityType,
            entityId: String(req.params?.id || apiPath.split("/").pop() || matchedRule.entityType),
            action: matchedRule.action,
            actor,
            originalValue: null,
            modifiedValue: bodySnap,
            reason: String(reason).slice(0, 300),
            ipAddress: ip
          });
          if (matchedRule.entityType === "VoidRequest") {
            const fiveMinAgo = Date.now() - 5 * 6e4;
            const recentVoids = (db.immutableAuditLogs || []).filter(
              (l) => l.entityType === "VoidRequest" && new Date(l.createdAt).getTime() >= fiveMinAgo
            );
            const alreadyAlerted = (db.healthAlerts || []).some(
              (a) => a.category === "anomaly" && a.title.includes("Elevated Void Activity") && new Date(a.createdAt).getTime() >= fiveMinAgo
            );
            if (recentVoids.length >= 3 && !alreadyAlerted) {
              pushDataHealthAlert(db, {
                severity: "warning",
                category: "anomaly",
                title: "Elevated Void Activity Detected",
                detail: `${recentVoids.length} void requests/resolutions recorded within the last 5 minutes (latest by ${actor.name}). Please review the immutable audit log.`,
                branchId: actor.branchId || "br_vi",
                notifySuperAdmin: true
              });
            }
          }
        }
      }).catch(() => void 0);
    }
    return origJson(payload);
  });
  next();
}
function registerDataProtectionRoutes(router, requireStaff) {
  router.get("/sync/realtime-config", requireStaff(), (_req, res) => {
    const cfg = getPublicRealtimeConfig();
    res.json({
      enabled: cfg.enabled,
      url: cfg.url,
      anonKey: cfg.anonKey,
      tables: cfg.tables
    });
  });
  router.get("/staff/sync/status", requireStaff(), (_req, res) => {
    const db = getDbSnapshot();
    ensureDataProtectionState(db);
    const rt = getPublicRealtimeConfig();
    res.json({
      ok: true,
      dbVersion: db.syncMeta.dbVersion || 1,
      realtimeEnabled: rt.enabled,
      lastSyncAttemptAt: db.syncMeta.lastSyncAttemptAt,
      lastSuccessfulSyncAt: db.syncMeta.lastSuccessfulSyncAt,
      pendingReplicationCount: (db.pendingSupabaseSync || []).length,
      lastBackupAt: db.backupSchedule.lastSuccessfulBackupAt,
      nextScheduledBackupAt: db.backupSchedule.nextScheduledBackupAt,
      serverTime: (/* @__PURE__ */ new Date()).toISOString()
    });
  });
  router.post("/staff/sync/replay", requireStaff(), async (req, res) => {
    try {
      const actor = req.staffUser;
      const idempotencyKey = String(
        req.headers["x-idempotency-key"] || req.body?.idempotencyKey || ""
      ).trim().slice(0, 128);
      if (!idempotencyKey) {
        res.status(400).json({ error: "idempotencyKey is required for offline queue replay." });
        return;
      }
      const actionType = String(req.body?.actionType || "").trim();
      const payload = req.body?.payload && typeof req.body.payload === "object" ? req.body.payload : {};
      const expectedDbVersion = req.body?.expectedDbVersion !== void 0 ? Number(req.body.expectedDbVersion) : null;
      const resolution = String(req.body?.resolution || "").trim();
      const queuedAt = String(req.body?.queuedAt || (/* @__PURE__ */ new Date()).toISOString());
      const existing = checkIdempotencyKey(getDbSnapshot(), idempotencyKey);
      if (existing) {
        res.status(200).json({
          ok: true,
          duplicate: true,
          idempotencyKey,
          statusCode: existing.statusCode,
          summary: existing.responseSummary,
          message: "Duplicate offline action prevented (already synced earlier)."
        });
        return;
      }
      if (actionType === "audit_ping" && actor.role !== "Super Administrator") {
        res.status(403).json({ error: "Only Super Administrator can run diagnostic sync pings." });
        return;
      }
      const outcome = await withTransaction((db) => {
        ensureDataProtectionState(db);
        const innerExisting = checkIdempotencyKey(db, idempotencyKey);
        if (innerExisting) {
          return {
            status: 200,
            body: {
              ok: true,
              duplicate: true,
              idempotencyKey,
              summary: innerExisting.responseSummary,
              message: "Duplicate offline action prevented (already synced earlier)."
            }
          };
        }
        const currentVersion = db.syncMeta.dbVersion || 1;
        if (actionType === "reservation_note" && expectedDbVersion !== null && Number.isFinite(expectedDbVersion) && expectedDbVersion < currentVersion && resolution !== "merge_note") {
          const targetId = String(payload.reservationId || "");
          const targetRes = db.reservations.find((r) => r.id === targetId);
          return {
            status: 409,
            body: {
              conflict: true,
              idempotencyKey,
              error: "Record was updated by another user while offline. Review before applying.",
              serverVersion: currentVersion,
              expectedDbVersion,
              serverSnapshot: targetRes ? {
                bookingRef: targetRes.bookingRef,
                status: targetRes.status,
                notes: targetRes.notes || ""
              } : null
            }
          };
        }
        let summary = { ok: true, actionType, queuedAt };
        if (actionType === "reservation_note") {
          const reservationId = String(payload.reservationId || "").trim();
          const noteText = String(payload.note || "").trim().slice(0, 300);
          if (!reservationId || !noteText) {
            throw new Error("reservationId and note are required.");
          }
          const target = db.reservations.find((r) => r.id === reservationId);
          if (!target) {
            throw new Error("Target reservation not found.");
          }
          const prevNote = target.notes || "";
          const stamp = `[Offline Sync ${queuedAt.slice(0, 16).replace("T", " ")}] ${actor.name}: ${noteText}`;
          target.notes = prevNote ? `${prevNote}
${stamp}` : stamp;
          recordImmutableAudit(db, {
            entityType: "Reservation",
            entityId: target.bookingRef,
            action: "Synced Offline Reservation Note",
            actor,
            originalValue: { notes: prevNote.slice(0, 200) },
            modifiedValue: { notes: target.notes.slice(0, 200) },
            reason: `Replayed queued offline action (${idempotencyKey.slice(0, 12)})`
          });
          summary = {
            ok: true,
            actionType,
            bookingRef: target.bookingRef,
            message: `Offline note merged into ${target.bookingRef}.`
          };
        } else if (actionType === "audit_ping") {
          const label = String(payload.label || "Duplicate-guard diagnostic").slice(0, 120);
          recordImmutableAudit(db, {
            entityType: "SyncDiagnostic",
            entityId: idempotencyKey.slice(0, 16),
            action: "Idempotency Diagnostic Ping",
            actor,
            originalValue: null,
            modifiedValue: { label, queuedAt },
            reason: "Super Administrator verified duplicate-prevention guard"
          });
          summary = {
            ok: true,
            actionType,
            label,
            message: "Diagnostic sync recorded safely."
          };
        } else if (actionType === "queued_operation") {
          const desc = String(payload.description || "Offline operational record").slice(0, 240);
          const dept = String(payload.department || actor.department || "Front Desk").slice(0, 60);
          db.activityLogs.unshift({
            id: `act_sync_${Date.now()}`,
            branchId: actor.branchId || "br_vi",
            action: "Offline Queued Action Synchronized",
            department: dept,
            actorName: actor.name,
            actorRole: actor.role,
            details: `${desc} (Key: ${idempotencyKey.slice(0, 12)})`,
            createdAt: (/* @__PURE__ */ new Date()).toISOString()
          });
          recordImmutableAudit(db, {
            entityType: "OfflineSync",
            entityId: idempotencyKey.slice(0, 16),
            action: "Replayed Queued Offline Operation",
            actor,
            originalValue: null,
            modifiedValue: redactObject(payload),
            reason: desc
          });
          summary = {
            ok: true,
            actionType,
            message: "Queued offline operation synchronized safely."
          };
        } else {
          throw new Error(`Unsupported offline action type "${actionType}".`);
        }
        storeIdempotencyKey(db, {
          key: idempotencyKey,
          endpoint: "POST /staff/sync/replay",
          actorStaffId: actor.id,
          statusCode: 200,
          responseSummary: summary
        });
        return {
          status: 200,
          body: { ...summary, duplicate: false, idempotencyKey }
        };
      });
      res.status(outcome.status).json(outcome.body);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Unable to replay queued offline operation."
      });
    }
  });
  router.get(
    "/staff/data-protection/overview",
    requireStaff(["Super Administrator"]),
    (_req, res) => {
      const overview = buildDataHealthOverview(getDbSnapshot());
      res.json(overview);
    }
  );
  router.get(
    "/staff/data-protection/audit-logs",
    requireStaff(["Super Administrator", "Auditor"]),
    (req, res) => {
      const db = getDbSnapshot();
      ensureDataProtectionState(db);
      const q = String(req.query.q || "").trim().toLowerCase();
      const entityType = String(req.query.entityType || "").trim();
      let logs = db.immutableAuditLogs || [];
      if (entityType && entityType !== "All") {
        logs = logs.filter((l) => l.entityType === entityType);
      }
      if (q) {
        logs = logs.filter(
          (l) => l.auditRef.toLowerCase().includes(q) || l.action.toLowerCase().includes(q) || l.actorName.toLowerCase().includes(q) || l.entityId.toLowerCase().includes(q) || l.reason.toLowerCase().includes(q)
        );
      }
      res.json({
        logs: logs.slice(0, 300),
        totalCount: (db.immutableAuditLogs || []).length,
        chain: verifyImmutableAuditChain(db.immutableAuditLogs || [])
      });
    }
  );
  router.get(
    "/staff/data-protection/verify-chain",
    requireStaff(["Super Administrator", "Auditor"]),
    (_req, res) => {
      const db = getDbSnapshot();
      ensureDataProtectionState(db);
      res.json(verifyImmutableAuditChain(db.immutableAuditLogs || []));
    }
  );
  router.post(
    "/staff/data-protection/backups",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      try {
        const backupType = req.body?.backupType === "attachments" ? "attachments" : "database";
        const notes = String(req.body?.notes || "").trim().slice(0, 240);
        const backup = await createEncryptedBackup(req.staffUser, notes, {
          backupType,
          triggerMode: "Manual"
        });
        res.status(201).json({ backup });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : "Unable to create encrypted backup."
        });
      }
    }
  );
  router.post(
    "/staff/data-protection/schedule",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      try {
        const schedule = await withTransaction((db) => {
          ensureDataProtectionState(db);
          const sched = db.backupSchedule;
          const prev = { ...sched };
          if (typeof req.body?.enabled === "boolean") sched.enabled = req.body.enabled;
          if (req.body?.intervalMinutes !== void 0) {
            const mins = Number(req.body.intervalMinutes);
            if (!Number.isFinite(mins) || mins < 15 || mins > 10080) {
              throw new Error("Database backup interval must be between 15 and 10,080 minutes.");
            }
            sched.intervalMinutes = Math.floor(mins);
            sched.nextScheduledBackupAt = new Date(Date.now() + sched.intervalMinutes * 6e4).toISOString();
          }
          if (req.body?.attachmentIntervalMinutes !== void 0) {
            const mins = Number(req.body.attachmentIntervalMinutes);
            if (!Number.isFinite(mins) || mins < 60 || mins > 20160) {
              throw new Error("Attachment backup interval must be between 60 and 20,160 minutes.");
            }
            sched.attachmentIntervalMinutes = Math.floor(mins);
            sched.nextScheduledAttachmentBackupAt = new Date(
              Date.now() + sched.attachmentIntervalMinutes * 6e4
            ).toISOString();
          }
          if (req.body?.retentionCount !== void 0) {
            const keep = Number(req.body.retentionCount);
            if (!Number.isFinite(keep) || keep < 5 || keep > 200) {
              throw new Error("Retention count must be between 5 and 200 snapshots.");
            }
            sched.retentionCount = Math.floor(keep);
          }
          if (typeof req.body?.offsiteReplicationEnabled === "boolean") {
            sched.offsiteReplicationEnabled = req.body.offsiteReplicationEnabled;
          }
          recordImmutableAudit(db, {
            entityType: "BackupSchedule",
            entityId: "global",
            action: "Updated Backup Schedule",
            actor: req.staffUser,
            originalValue: {
              enabled: prev.enabled,
              intervalMinutes: prev.intervalMinutes,
              attachmentIntervalMinutes: prev.attachmentIntervalMinutes,
              retentionCount: prev.retentionCount,
              offsiteReplicationEnabled: prev.offsiteReplicationEnabled
            },
            modifiedValue: {
              enabled: sched.enabled,
              intervalMinutes: sched.intervalMinutes,
              attachmentIntervalMinutes: sched.attachmentIntervalMinutes,
              retentionCount: sched.retentionCount,
              offsiteReplicationEnabled: sched.offsiteReplicationEnabled
            },
            reason: "Super Administrator adjusted automated backup policy."
          });
          return { ...sched };
        });
        res.json({ schedule });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to update backup schedule."
        });
      }
    }
  );
  router.post(
    "/staff/data-protection/sync-now",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      try {
        const result = await withTransaction(async (db) => {
          return syncAllDepartmentsSummaryToSupabase(db, req.staffUser);
        });
        res.json(result);
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : "Synchronization failed."
        });
      }
    }
  );
  router.post(
    "/staff/data-protection/staging-restore",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      try {
        const backupId = String(req.body?.backupId || "").trim();
        if (!backupId) {
          res.status(400).json({ error: "Select a database backup snapshot to stage." });
          return;
        }
        const pitrTargetTimestamp = req.body?.pitrTargetTimestamp ? String(req.body.pitrTargetTimestamp).trim() : null;
        const notes = String(req.body?.notes || "").trim().slice(0, 300);
        const session = await stageBackupRestore({
          backupId,
          actor: req.staffUser,
          pitrTargetTimestamp,
          notes
        });
        res.status(201).json({ session });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to stage backup for recovery review."
        });
      }
    }
  );
  router.post(
    "/staff/data-protection/staging-restore/:id/apply",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      try {
        const mode = req.body?.mode === "full" ? "full" : "selective";
        const collections = Array.isArray(req.body?.collections) ? req.body.collections.map((c) => String(c)) : [];
        const reason = String(req.body?.reason || "").trim();
        const confirmation = String(req.body?.confirmation || "").trim();
        const result = await applyStagingRestore({
          stagingId: req.params.id,
          actor: req.staffUser,
          mode,
          collections,
          reason,
          confirmation
        });
        res.json({ ok: true, ...result });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to apply staged recovery."
        });
      }
    }
  );
  router.post(
    "/staff/data-protection/staging-restore/:id/discard",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      try {
        const session = await discardStagingRestore(req.params.id, req.staffUser);
        res.json({ ok: true, session });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to discard staging session."
        });
      }
    }
  );
  router.post(
    "/staff/data-protection/alerts/:id/ack",
    requireStaff(["Super Administrator"]),
    async (req, res) => {
      try {
        const alert = await withTransaction((db) => {
          ensureDataProtectionState(db);
          const found = db.healthAlerts.find((a) => a.id === req.params.id);
          if (!found) throw new Error("Health alert not found.");
          found.acknowledged = true;
          found.acknowledgedByName = req.staffUser.name;
          found.acknowledgedAt = (/* @__PURE__ */ new Date()).toISOString();
          return found;
        });
        res.json({ alert });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to acknowledge alert."
        });
      }
    }
  );
  router.get(
    "/staff/data-protection/migration-sql",
    requireStaff(["Super Administrator"]),
    (_req, res) => {
      const sqlPath = path3.resolve(
        process.cwd(),
        "supabase",
        "migrations",
        "20270101_enterprise_sync_backup_audit.sql"
      );
      if (!fs3.existsSync(sqlPath)) {
        res.status(404).json({ error: "Enterprise SQL migration file not found." });
        return;
      }
      const sql = fs3.readFileSync(sqlPath, "utf8");
      res.json({
        filename: "20270101_enterprise_sync_backup_audit.sql",
        sql
      });
    }
  );
}

// server/routes.ts
var VALID_SUPERVISOR_UNITS = [
  "Front Desk & Rooms",
  "Restaurant & Bar POS",
  "Laundry Desk",
  "Housekeeping",
  "Inventory & Store",
  "Finance & Accounts",
  "Maintenance & Utilities"
];
var VALID_OPERATIONAL_UNITS = [
  "Front Desk",
  "Bar",
  "Main Restaurant",
  "Pool Bar",
  "Laundry Desk",
  "Housekeeping",
  "Inventory & Store",
  "Finance & Accounts",
  "Maintenance & Utilities"
];
function applyStaffUnitAssignment(target, unit, shiftAssignment) {
  target.assignedUnit = unit;
  switch (unit) {
    case "Front Desk":
      target.department = "Front Desk";
      target.salesPoint = "Front Desk";
      break;
    case "Bar":
      target.department = "Bar";
      target.salesPoint = "Sky Lounge Bar";
      break;
    case "Main Restaurant":
      target.department = "Restaurant";
      target.salesPoint = "Main Restaurant";
      break;
    case "Pool Bar":
      target.department = "Bar";
      target.salesPoint = "Pool Bar";
      break;
    case "Laundry Desk":
      target.department = "Laundry";
      target.salesPoint = "Laundry Desk";
      break;
    case "Housekeeping":
      target.department = "Housekeeping";
      break;
    case "Inventory & Store":
      target.department = "Inventory";
      break;
    case "Finance & Accounts":
      target.department = "Finance";
      break;
    case "Maintenance & Utilities":
      target.department = "Maintenance";
      break;
  }
  if (shiftAssignment && String(shiftAssignment).trim()) {
    target.shiftAssignment = String(shiftAssignment).trim();
  }
}
function assertSupervisorUnit(user, allowedUnits) {
  if (user.role === "Supervisor") {
    if (!user.supervisorUnit || !allowedUnits.includes(user.supervisorUnit)) {
      throw new Error(
        `Supervisor unit "${user.supervisorUnit || "Unassigned"}" is not authorized for ${allowedUnits.join(" or ")} actions.`
      );
    }
  }
  if (isLaundryReceptionist(user) && !allowedUnits.includes("Laundry Desk")) {
    throw new Error("Laundry Receptionist accounts are restricted to Laundry Desk operations.");
  }
}
function assertNoBlockingHandover(db, user, moduleScope, allowedUnits) {
  const blocking = getBlockingHandoverForUser(db.shiftHandovers, user, moduleScope, allowedUnits);
  if (blocking) {
    throw new Error(
      `Shift Handover ${blocking.handoverRef} (${blocking.unit}) from ${blocking.outgoingStaffName} must be acknowledged before accessing ${moduleScope} operations.`
    );
  }
}
function attachTerminalPayment(db, salesPoint, paymentMethod, terminalPayload, amountNgn, nowIso) {
  if (paymentMethod !== "POS" || amountNgn <= 0) return void 0;
  if (!Array.isArray(db.posTerminals)) db.posTerminals = [];
  const raw = terminalPayload && typeof terminalPayload === "object" ? terminalPayload : {};
  const requestedTerminal = (raw.id ? db.posTerminals.find((t) => t.id === raw.id) : void 0) || (raw.terminalId ? db.posTerminals.find((t) => t.terminalId === raw.terminalId) : void 0);
  if (requestedTerminal && requestedTerminal.status === "Maintenance") {
    throw new Error(`POS Terminal "${requestedTerminal.label}" is currently under Maintenance.`);
  }
  const terminal = requestedTerminal || db.posTerminals.find((t) => t.salesPoint === salesPoint && t.status === "Online") || db.posTerminals.find((t) => t.status === "Online");
  const cardScheme = raw.cardScheme === "Verve" || raw.cardScheme === "Visa" || raw.cardScheme === "Mastercard" ? raw.cardScheme : "Mastercard";
  const cleanRrn = typeof raw.rrn === "string" && raw.rrn.trim().length >= 6 ? raw.rrn.trim().slice(0, 20) : String(Math.floor(4e11 + Math.random() * 599999999999));
  const cleanAuth = typeof raw.authCode === "string" && raw.authCode.trim().length >= 4 ? raw.authCode.trim().slice(0, 12) : String(Math.floor(1e5 + Math.random() * 899999));
  const cleanPan = typeof raw.maskedPan === "string" && raw.maskedPan.trim().length >= 4 ? raw.maskedPan.trim().slice(0, 19) : `**** ${Math.floor(1e3 + Math.random() * 8999)}`;
  if (terminal) {
    terminal.settledCountToday = (terminal.settledCountToday || 0) + 1;
    terminal.settledVolumeTodayNgn = (terminal.settledVolumeTodayNgn || 0) + Math.round(amountNgn);
    terminal.lastBatchAt = nowIso;
  }
  return {
    terminalId: terminal?.terminalId || raw.terminalId || "TID-20410900",
    terminalLabel: terminal?.label || `${salesPoint} POS Terminal`,
    provider: raw.provider || terminal?.provider || "Paystack Terminal",
    rrn: cleanRrn,
    authCode: cleanAuth,
    cardScheme,
    maskedPan: cleanPan,
    settledAt: nowIso
  };
}
function resolveMovementShiftMeta(db, staff, isoTimestamp, issuedTo) {
  const shiftDate = getLagosShiftDateFromIso(isoTimestamp);
  const openShift = db.shiftReports.find(
    (s) => s.staffId === staff.id && s.shiftDate === shiftDate && s.status === "Open"
  );
  return {
    staffId: staff.id,
    shiftDate,
    shiftRef: openShift?.shiftRef || `24H-${shiftDate}`,
    ...issuedTo ? { issuedTo } : {}
  };
}
function createApiRouter() {
  const router = express.Router();
  const requireStaff = createAuthMiddleware(
    (id) => getDbSnapshot().staff.find((s) => s.id === id),
    (sid) => getDbSnapshot().sessions.find((s) => s.id === sid),
    (sid, idleMin) => touchActiveSession(sid, idleMin),
    () => getDbSnapshot().securityPolicy?.sessionIdleTimeoutMinutes || 30
  );
  router.get("/health", (_req, res) => {
    res.json({ ok: true, status: "healthy", timestamp: (/* @__PURE__ */ new Date()).toISOString() });
  });
  const staffAuthGate = requireStaff();
  router.use("/staff", (req, res, next) => {
    if (req.method === "POST" || req.method === "PUT" || req.method === "PATCH") {
      staffAuthGate(req, res, (err) => {
        if (err) {
          next(err);
          return;
        }
        createMutationGuardMiddleware(req, res, next);
      });
      return;
    }
    next();
  });
  router.get("/events", (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();
    res.write(`event: connected
data: ${JSON.stringify({ ok: true, ts: (/* @__PURE__ */ new Date()).toISOString() })}

`);
    const unsubscribe = subscribeSse((event, data) => {
      res.write(`event: ${event}
data: ${JSON.stringify(data)}

`);
    });
    const keepAlive = setInterval(() => {
      res.write(": ping\n\n");
    }, 25e3);
    req.on("close", () => {
      clearInterval(keepAlive);
      unsubscribe();
    });
  });
  router.get("/public/catalog", (_req, res) => {
    res.json(getPublicCatalog());
  });
  router.get("/public/availability", (req, res) => {
    const checkIn = String(req.query.checkIn || "");
    const checkOut = String(req.query.checkOut || "");
    const guests = Math.max(1, Number(req.query.guests || 1));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(checkIn) || !/^\d{4}-\d{2}-\d{2}$/.test(checkOut)) {
      res.status(400).json({ error: "Valid checkIn and checkOut dates (YYYY-MM-DD) are required." });
      return;
    }
    const nights = diffDays(checkIn, checkOut);
    if (nights < 1 || nights > 90) {
      res.status(400).json({ error: "Stay duration must be between 1 and 90 nights." });
      return;
    }
    const db = getDbSnapshot();
    const results = db.categories.filter((c) => c.capacity >= guests).map((cat) => {
      const availableRooms = db.rooms.filter((room) => {
        if (room.categoryId !== cat.id) return false;
        if (room.status === "Out of Service" || room.status === "Under Maintenance") return false;
        const conflict = db.reservations.some(
          (r) => r.roomId === room.id && (r.status === "Confirmed" || r.status === "Checked In") && datesOverlap(checkIn, checkOut, r.checkInDate, r.checkOutDate)
        );
        return !conflict;
      });
      return {
        category: cat,
        availableCount: availableRooms.length,
        nights,
        estimatedTotalNgn: cat.baseRateNgn * nights
      };
    });
    res.json({ checkIn, checkOut, nights, guests, results });
  });
  router.post("/public/reservations", async (req, res) => {
    const {
      categoryId,
      checkInDate,
      checkOutDate,
      guestName,
      guestPhone,
      guestEmail,
      guestCount,
      depositNgn,
      paymentMethod
    } = req.body ?? {};
    if (!categoryId || !checkInDate || !checkOutDate || !guestName || !guestPhone || !guestEmail) {
      res.status(400).json({ error: "All guest details, room category, and dates are required." });
      return;
    }
    const nights = diffDays(String(checkInDate), String(checkOutDate));
    if (nights < 1 || nights > 90) {
      res.status(400).json({ error: "Check-out date must be at least 1 night after check-in." });
      return;
    }
    try {
      const reservation = await withTransaction((db) => {
        const category = db.categories.find((c) => c.id === categoryId);
        if (!category) {
          throw new Error("Selected room category does not exist.");
        }
        const count = Math.max(1, Number(guestCount || 1));
        if (count > category.capacity) {
          throw new Error(`Guest count exceeds maximum capacity (${category.capacity}) for ${category.name}.`);
        }
        const room = db.rooms.find((rm) => {
          if (rm.categoryId !== category.id) return false;
          if (rm.status === "Out of Service" || rm.status === "Under Maintenance") return false;
          const hasConflict = db.reservations.some(
            (r) => r.roomId === rm.id && (r.status === "Confirmed" || r.status === "Checked In") && datesOverlap(String(checkInDate), String(checkOutDate), r.checkInDate, r.checkOutDate)
          );
          return !hasConflict;
        });
        if (!room) {
          throw new Error(`No ${category.name} rooms are available for ${checkInDate} to ${checkOutDate}.`);
        }
        const nightlyRateNgn = category.baseRateNgn;
        const roomSubtotalNgn = nightlyRateNgn * nights;
        const parsedDeposit = Math.max(0, Math.min(roomSubtotalNgn, Math.round(Number(depositNgn || 0))));
        const validPayMethod = parsedDeposit > 0 && (paymentMethod === "POS" || paymentMethod === "Bank Transfer") ? paymentMethod : parsedDeposit > 0 ? "Bank Transfer" : "N/A";
        const bookingNum = db.counters.booking++;
        const bookingRef = `GLM-2611-${String(bookingNum).padStart(4, "0")}`;
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        const todayLagos = getLagosDateString();
        const newRes = {
          id: `res_${Date.now()}_${bookingNum}`,
          bookingRef,
          source: "online",
          guestName: String(guestName).trim().slice(0, 120),
          guestPhone: String(guestPhone).trim().slice(0, 40),
          guestEmail: String(guestEmail).trim().toLowerCase().slice(0, 120),
          idType: "Pending Verification",
          idNumber: "",
          guestCount: count,
          categoryId: category.id,
          roomId: room.id,
          roomNumber: room.roomNumber,
          checkInDate: String(checkInDate),
          checkOutDate: String(checkOutDate),
          nights,
          nightlyRateNgn,
          roomSubtotalNgn,
          discountNgn: 0,
          discountReason: "",
          depositNgn: parsedDeposit,
          status: "Confirmed",
          folioId: null,
          createdAt: nowIso,
          checkedInAt: null,
          checkedOutAt: null,
          createdByStaffId: null,
          createdByName: "Online Guest Portal"
        };
        db.reservations.unshift(newRes);
        if (String(checkInDate) === todayLagos && (room.status === "Available" || room.status === "Inspected")) {
          room.status = "Reserved";
          room.activeReservationId = newRes.id;
        }
        if (parsedDeposit > 0) {
          const txNum = db.counters.tx++;
          db.ledgerTransactions.unshift({
            id: `ltx_${Date.now()}_${txNum}`,
            txRef: `TX-2611-${txNum}`,
            dateLagos: todayLagos,
            department: "Accommodation",
            salesPoint: "Online Booking",
            txType: "Revenue",
            paymentMethod: validPayMethod,
            amountNgn: parsedDeposit,
            description: `Online booking deposit (${bookingRef}, Room ${room.roomNumber})`,
            folioId: null,
            reservationId: newRes.id,
            staffId: "online_portal",
            staffName: "Online Guest Portal",
            createdAt: nowIso
          });
        }
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: "Online Reservation Created",
          department: "Front Desk",
          actorName: newRes.guestName,
          actorRole: "guest",
          details: `Booked ${category.name} Room ${room.roomNumber} (${checkInDate} \u2192 ${checkOutDate}, Ref: ${bookingRef})`,
          createdAt: nowIso
        });
        return newRes;
      });
      res.status(201).json({ reservation });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to complete booking." });
    }
  });
  router.get("/public/reservations/lookup", (req, res) => {
    const bookingRef = String(req.query.bookingRef || "").trim().toUpperCase();
    const contact = String(req.query.contact || "").trim().toLowerCase();
    if (!bookingRef || !contact) {
      res.status(400).json({ error: "Booking reference and matching email or phone are required." });
      return;
    }
    const db = getDbSnapshot();
    const match = db.reservations.find(
      (r) => r.bookingRef.toUpperCase() === bookingRef && (r.guestEmail.toLowerCase() === contact || r.guestPhone.replace(/\s+/g, "").toLowerCase() === contact.replace(/\s+/g, ""))
    );
    if (!match) {
      res.status(404).json({ error: "No matching reservation found. Verify your booking reference and contact details." });
      return;
    }
    const category = db.categories.find((c) => c.id === match.categoryId);
    res.json({
      bookingRef: match.bookingRef,
      guestName: match.guestName,
      categoryName: category?.name ?? "Suite",
      roomNumber: match.roomNumber,
      checkInDate: match.checkInDate,
      checkOutDate: match.checkOutDate,
      nights: match.nights,
      nightlyRateNgn: match.nightlyRateNgn,
      roomSubtotalNgn: match.roomSubtotalNgn,
      discountNgn: match.discountNgn,
      depositNgn: match.depositNgn,
      status: match.status
    });
  });
  router.post("/auth/login", async (req, res) => {
    const { username, email, password } = req.body ?? {};
    if (!username && email || String(username ?? "").includes("@")) {
      res.status(400).json({
        error: "Email sign-in is disabled. Please sign in with your assigned username and password."
      });
      return;
    }
    if (!username || !password) {
      res.status(400).json({ error: "Username and password are required." });
      return;
    }
    const cleanUsername = normalizeUsername(username);
    if (!cleanUsername) {
      res.status(400).json({ error: "Username and password are required." });
      return;
    }
    const { ipAddress, deviceLabel } = extractDeviceMetadata(req);
    try {
      const outcome = await withTransaction((db) => {
        if (!Array.isArray(db.loginAttempts)) db.loginAttempts = [];
        if (!Array.isArray(db.sessions)) db.sessions = [];
        const policy = db.securityPolicy || {
          mfaRequiredForPrivileged: true,
          sessionIdleTimeoutMinutes: 30,
          sessionAbsoluteHours: 8,
          maxFailedLoginAttempts: 5,
          lockoutDurationMinutes: 15,
          minPasswordLength: 10,
          automatedCheckoutTimeWat: "14:00 WAT (2:00 PM)"
        };
        const user = db.staff.find((s) => (s.username || "").toLowerCase() === cleanUsername);
        const now = Date.now();
        const nowIso = new Date(now).toISOString();
        if (!user || !user.active) {
          db.loginAttempts.unshift({
            id: `lga_${now}`,
            email: cleanUsername,
            username: cleanUsername,
            staffId: user?.id || null,
            staffName: user?.name || null,
            success: false,
            mfaStage: "Password",
            reason: !user ? "Unknown username" : "Inactive account",
            ipAddress,
            deviceLabel,
            createdAt: nowIso
          });
          return { status: 401, body: { error: "Invalid staff credentials or inactive account." } };
        }
        if (user.lockedUntil && new Date(user.lockedUntil).getTime() > now) {
          const minsLeft = Math.max(1, Math.ceil((new Date(user.lockedUntil).getTime() - now) / 6e4));
          db.loginAttempts.unshift({
            id: `lga_${now}`,
            email: cleanUsername,
            username: cleanUsername,
            staffId: user.id,
            staffName: user.name,
            success: false,
            mfaStage: "Password",
            reason: `Account locked (${minsLeft}m remaining)`,
            ipAddress,
            deviceLabel,
            createdAt: nowIso
          });
          return {
            status: 423,
            body: {
              error: `Account temporarily locked after repeated failed attempts. Try again in ${minsLeft} minute(s) or contact Super Administrator.`
            }
          };
        }
        if (!verifyPassword(String(password), user.passwordHash)) {
          user.failedLoginCount = (user.failedLoginCount || 0) + 1;
          let lockMsg = "Invalid staff credentials.";
          if (user.failedLoginCount >= policy.maxFailedLoginAttempts) {
            user.lockedUntil = new Date(now + policy.lockoutDurationMinutes * 6e4).toISOString();
            lockMsg = `Too many failed login attempts. Account locked for ${policy.lockoutDurationMinutes} minutes.`;
            recordSecurityAudit(db, {
              actorStaffId: user.id,
              actorName: user.name,
              actorRole: user.role,
              branchId: user.branchId || "br_vi",
              action: "Account Temporarily Locked",
              resourceType: "StaffUser",
              resourceId: user.staffCode,
              summary: `Locked ${user.username || user.staffCode} for ${policy.lockoutDurationMinutes}m after ${user.failedLoginCount} failed login attempts.`,
              ipAddress
            });
          }
          db.loginAttempts.unshift({
            id: `lga_${now}`,
            email: cleanUsername,
            username: cleanUsername,
            staffId: user.id,
            staffName: user.name,
            success: false,
            mfaStage: "Password",
            reason: lockMsg,
            ipAddress,
            deviceLabel,
            createdAt: nowIso
          });
          return { status: user.lockedUntil ? 423 : 401, body: { error: lockMsg } };
        }
        user.failedLoginCount = 0;
        user.lockedUntil = null;
        const netCheck = evaluateStaffNetworkAccess(user, ipAddress);
        if (!netCheck.allowed) {
          db.loginAttempts.unshift({
            id: `lga_${now}`,
            email: cleanUsername,
            username: cleanUsername,
            staffId: user.id,
            staffName: user.name,
            success: false,
            mfaStage: "Password",
            reason: `Blocked by ${netCheck.mode} policy (${ipAddress})`,
            ipAddress,
            deviceLabel,
            createdAt: nowIso
          });
          recordSecurityAudit(db, {
            actorStaffId: user.id,
            actorName: user.name,
            actorRole: user.role,
            branchId: user.branchId || "br_vi",
            action: "Sign-In Blocked by Network Policy",
            resourceType: "StaffUser",
            resourceId: user.staffCode,
            summary: `Blocked login for ${user.username || user.staffCode} from ${ipAddress}. ${netCheck.reason}`,
            ipAddress
          });
          return {
            status: 403,
            body: { error: netCheck.reason || "Access denied by IP/LAN network restriction policy." }
          };
        }
        const mfaActive = (user.mfaEnabled ?? isPrivilegedRole(user.role)) && (policy.mfaRequiredForPrivileged || user.mfaEnabled);
        if (mfaActive) {
          const challenge = createMfaChallenge(user);
          db.loginAttempts.unshift({
            id: `lga_${now}`,
            email: cleanUsername,
            username: cleanUsername,
            staffId: user.id,
            staffName: user.name,
            success: true,
            mfaStage: "MFA",
            reason: "Password verified; awaiting 6-digit MFA code",
            ipAddress,
            deviceLabel,
            createdAt: nowIso
          });
          return {
            status: 200,
            body: {
              mfaRequired: true,
              challengeToken: challenge.challengeToken,
              mfaMethod: "TOTP / One-Time Verification Code",
              staffName: user.name,
              staffRole: user.role,
              // Sandbox verification code for immediate workstation verification
              verificationCodePreview: challenge.otpCode
            }
          };
        }
        const sessionId = `sess_${now}_${Math.random().toString(36).slice(2, 8)}`;
        const csrfToken = generateCsrfToken();
        const sanitized = sanitizeStaffUser(user);
        const absMs = policy.sessionAbsoluteHours * 36e5;
        const idleMs = policy.sessionIdleTimeoutMinutes * 6e4;
        const token = signSessionToken(sanitized, sessionId, csrfToken, absMs);
        user.lastLoginAt = nowIso;
        db.sessions.unshift({
          id: sessionId,
          staffId: user.id,
          staffName: user.name,
          role: user.role,
          branchId: user.branchId || "br_vi",
          deviceLabel,
          ipAddress,
          createdAt: nowIso,
          lastActivityAt: nowIso,
          expiresAt: new Date(now + absMs).toISOString(),
          idleExpiresAt: new Date(now + idleMs).toISOString(),
          revoked: false
        });
        db.loginAttempts.unshift({
          id: `lga_${now}`,
          email: cleanUsername,
          username: cleanUsername,
          staffId: user.id,
          staffName: user.name,
          success: true,
          mfaStage: "Complete",
          reason: "Session issued",
          ipAddress,
          deviceLabel,
          createdAt: nowIso
        });
        return {
          status: 200,
          cookieToken: token,
          csrfToken,
          maxAge: absMs,
          body: { user: sanitized, token, csrfToken, sessionId }
        };
      });
      if (outcome.cookieToken) {
        res.cookie(SESSION_COOKIE_NAME, outcome.cookieToken, {
          httpOnly: true,
          sameSite: "lax",
          path: "/",
          maxAge: outcome.maxAge
        });
        res.cookie(CSRF_COOKIE_NAME, outcome.csrfToken, {
          httpOnly: false,
          sameSite: "lax",
          path: "/",
          maxAge: outcome.maxAge
        });
      }
      res.status(outcome.status).json(outcome.body);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Login error." });
    }
  });
  router.post("/auth/mfa/verify", async (req, res) => {
    const { challengeToken, code } = req.body ?? {};
    if (!challengeToken || !code) {
      res.status(400).json({ error: "Challenge token and 6-digit MFA code are required." });
      return;
    }
    const { ipAddress, deviceLabel } = extractDeviceMetadata(req);
    try {
      const outcome = await withTransaction((db) => {
        const policy = db.securityPolicy;
        const result = verifyMfaChallengeToken(
          String(challengeToken),
          String(code),
          (id) => db.staff.find((s) => s.id === id)
        );
        const now = Date.now();
        const nowIso = new Date(now).toISOString();
        if (!result.valid || !result.user) {
          if (result.user) {
            result.user.failedLoginCount = (result.user.failedLoginCount || 0) + 1;
            if (result.user.failedLoginCount >= policy.maxFailedLoginAttempts) {
              result.user.lockedUntil = new Date(now + policy.lockoutDurationMinutes * 6e4).toISOString();
            }
          }
          db.loginAttempts.unshift({
            id: `lga_mfa_${now}`,
            email: result.user?.username || result.user?.staffCode || "unknown",
            username: result.user?.username || void 0,
            staffId: result.user?.id || null,
            staffName: result.user?.name || null,
            success: false,
            mfaStage: "MFA",
            reason: result.reason || "Invalid MFA code",
            ipAddress,
            deviceLabel,
            createdAt: nowIso
          });
          return { status: 401, body: { error: result.reason || "Invalid MFA code." } };
        }
        const user = result.user;
        const netCheck = evaluateStaffNetworkAccess(user, ipAddress);
        if (!netCheck.allowed) {
          db.loginAttempts.unshift({
            id: `lga_mfa_${now}`,
            email: user.username || user.staffCode,
            username: user.username,
            staffId: user.id,
            staffName: user.name,
            success: false,
            mfaStage: "MFA",
            reason: `Blocked by ${netCheck.mode} policy (${ipAddress})`,
            ipAddress,
            deviceLabel,
            createdAt: nowIso
          });
          return {
            status: 403,
            body: { error: netCheck.reason || "Access denied by IP/LAN network restriction policy." }
          };
        }
        user.failedLoginCount = 0;
        user.lockedUntil = null;
        user.lastLoginAt = nowIso;
        const sessionId = `sess_${now}_${Math.random().toString(36).slice(2, 8)}`;
        const csrfToken = generateCsrfToken();
        const sanitized = sanitizeStaffUser(user);
        const absMs = policy.sessionAbsoluteHours * 36e5;
        const idleMs = policy.sessionIdleTimeoutMinutes * 6e4;
        const token = signSessionToken(sanitized, sessionId, csrfToken, absMs);
        db.sessions.unshift({
          id: sessionId,
          staffId: user.id,
          staffName: user.name,
          role: user.role,
          branchId: user.branchId || "br_vi",
          deviceLabel,
          ipAddress,
          createdAt: nowIso,
          lastActivityAt: nowIso,
          expiresAt: new Date(now + absMs).toISOString(),
          idleExpiresAt: new Date(now + idleMs).toISOString(),
          revoked: false
        });
        db.loginAttempts.unshift({
          id: `lga_mfa_${now}`,
          email: user.username || user.staffCode,
          username: user.username,
          staffId: user.id,
          staffName: user.name,
          success: true,
          mfaStage: "Complete",
          reason: "Password + MFA verified",
          ipAddress,
          deviceLabel,
          createdAt: nowIso
        });
        recordSecurityAudit(db, {
          actorStaffId: user.id,
          actorName: user.name,
          actorRole: user.role,
          branchId: user.branchId || "br_vi",
          action: "Privileged MFA Sign-In Verified",
          resourceType: "StaffSession",
          resourceId: sessionId,
          summary: `${user.name} (${user.role}) completed MFA sign-in from ${deviceLabel} (${ipAddress}).`,
          ipAddress
        });
        return {
          status: 200,
          cookieToken: token,
          csrfToken,
          maxAge: absMs,
          body: { user: sanitized, token, csrfToken, sessionId }
        };
      });
      if (outcome.cookieToken) {
        res.cookie(SESSION_COOKIE_NAME, outcome.cookieToken, {
          httpOnly: true,
          sameSite: "lax",
          path: "/",
          maxAge: outcome.maxAge
        });
        res.cookie(CSRF_COOKIE_NAME, outcome.csrfToken, {
          httpOnly: false,
          sameSite: "lax",
          path: "/",
          maxAge: outcome.maxAge
        });
      }
      res.status(outcome.status).json(outcome.body);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "MFA verification error." });
    }
  });
  router.post("/auth/logout", requireStaff(), async (req, res) => {
    if (req.sessionId) {
      await withTransaction((db) => {
        const s = db.sessions.find((sess) => sess.id === req.sessionId);
        if (s) {
          s.revoked = true;
          s.revokedByName = req.staffUser?.name || "Self";
        }
      });
    }
    res.clearCookie(SESSION_COOKIE_NAME, { path: "/" });
    res.clearCookie(CSRF_COOKIE_NAME, { path: "/" });
    res.json({ ok: true });
  });
  router.post("/auth/change-password", requireStaff(), async (req, res) => {
    const { currentPassword, newPassword } = req.body ?? {};
    const policyErr = validatePasswordPolicy(String(newPassword || ""));
    if (policyErr) {
      res.status(400).json({ error: policyErr });
      return;
    }
    try {
      await withTransaction((db) => {
        const record = db.staff.find((s) => s.id === req.staffUser.id);
        if (!record) throw new Error("Account not found.");
        if (!verifyPassword(String(currentPassword || ""), record.passwordHash)) {
          throw new Error("Current password is incorrect.");
        }
        record.passwordHash = hashPassword(String(newPassword));
        record.passwordUpdatedAt = (/* @__PURE__ */ new Date()).toISOString();
        recordSecurityAudit(db, {
          actorStaffId: record.id,
          actorName: record.name,
          actorRole: record.role,
          branchId: record.branchId || "br_vi",
          action: "Staff Password Changed",
          resourceType: "StaffUser",
          resourceId: record.staffCode,
          summary: `${record.name} updated their password in compliance with fintech password policy.`,
          ipAddress: req.ip
        });
      });
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to change password." });
    }
  });
  router.post("/auth/reset-password", async (req, res) => {
    const rawToken = String(req.body?.token || "").trim();
    const newPassword = String(req.body?.newPassword || "");
    if (!rawToken || rawToken.length < 20) {
      res.status(400).json({ error: "A valid password reset token is required." });
      return;
    }
    const policyErr = validatePasswordPolicy(newPassword);
    if (policyErr) {
      res.status(400).json({ error: policyErr });
      return;
    }
    try {
      await withTransaction((db) => {
        const now = Date.now();
        const nowIso = new Date(now).toISOString();
        const tokenRec = (db.passwordResetTokens || []).find(
          (t) => timingSafeTokenHashEqual(rawToken, t.tokenHash)
        );
        if (!tokenRec || tokenRec.usedAt || new Date(tokenRec.expiresAt).getTime() <= now) {
          throw new Error("This password reset link is invalid or has expired. Please request a new one.");
        }
        const staff = db.staff.find((s) => s.id === tokenRec.staffId);
        if (!staff || !staff.active) {
          throw new Error("Account is unavailable for password reset.");
        }
        staff.passwordHash = hashPassword(newPassword);
        staff.passwordUpdatedAt = nowIso;
        staff.mustChangePassword = false;
        staff.failedLoginCount = 0;
        staff.lockedUntil = null;
        tokenRec.usedAt = nowIso;
        for (const sess of db.sessions) {
          if (sess.staffId === staff.id && !sess.revoked) {
            sess.revoked = true;
            sess.revokedByName = "Password Reset";
          }
        }
        recordSecurityAudit(db, {
          actorStaffId: staff.id,
          actorName: staff.name,
          actorRole: staff.role,
          branchId: staff.branchId || "br_vi",
          action: "Staff Password Reset Completed",
          resourceType: "StaffUser",
          resourceId: staff.staffCode,
          summary: `${staff.name} completed password reset via single-use email token; existing sessions revoked.`,
          ipAddress: req.ip
        });
      });
      res.json({ ok: true, message: "Password updated successfully. You may now sign in." });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to reset password." });
    }
  });
  router.get("/auth/me", requireStaff(), (req, res) => {
    res.json({ user: req.staffUser, csrfToken: req.csrfToken, sessionId: req.sessionId });
  });
  router.get("/staff/state", requireStaff(), (req, res) => {
    res.json(getManagementSnapshot(req.staffUser));
  });
  router.post("/staff/categories", requireStaff(["Super Administrator", "Administrator"]), async (req, res) => {
    const { name, code, baseRateNgn, capacity, description, amenities } = req.body ?? {};
    if (!name || !code || !baseRateNgn || Number(baseRateNgn) <= 0) {
      res.status(400).json({ error: "Category name, code, and positive nightly rate are required." });
      return;
    }
    try {
      const created = await withTransaction((db) => {
        const cat = {
          id: `cat_${Date.now()}`,
          name: String(name).trim(),
          code: String(code).trim().toUpperCase(),
          baseRateNgn: Math.round(Number(baseRateNgn)),
          capacity: Math.max(1, Math.round(Number(capacity || 2))),
          description: String(description || "Tailored luxury accommodation at Gladmann Hotel.").trim(),
          amenities: Array.isArray(amenities) ? amenities.map(String) : ["High-Speed Wi-Fi", "RFID Keycard"],
          imageUrl: "/src/assets/images/room_deluxe_king_1794833977896.jpg"
        };
        db.categories.push(cat);
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: "Room Category Created",
          department: "Accommodation",
          actorName: req.staffUser.name,
          actorRole: req.staffUser.role,
          details: `Created category ${cat.name} (${cat.code}) at \u20A6${cat.baseRateNgn.toLocaleString("en-NG")}/night`,
          createdAt: (/* @__PURE__ */ new Date()).toISOString()
        });
        return cat;
      });
      res.status(201).json({ category: created });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to create category." });
    }
  });
  router.patch("/staff/categories/:id", requireStaff(["Super Administrator", "Administrator"]), async (req, res) => {
    const { baseRateNgn, description, capacity, syncRooms } = req.body ?? {};
    try {
      const updated = await withTransaction((db) => {
        const cat = db.categories.find((c) => c.id === req.params.id);
        if (!cat) throw new Error("Category not found.");
        if (baseRateNgn !== void 0) {
          const parsed = Math.round(Number(baseRateNgn));
          if (parsed <= 0) throw new Error("Nightly rate must be positive.");
          cat.baseRateNgn = parsed;
          if (syncRooms) {
            for (const rm of db.rooms) {
              if (rm.categoryId === cat.id) rm.rateNgn = parsed;
            }
          }
        }
        if (description !== void 0) cat.description = String(description).trim();
        if (capacity !== void 0) cat.capacity = Math.max(1, Math.round(Number(capacity)));
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: "Category Rate Updated",
          department: "Accommodation",
          actorName: req.staffUser.name,
          actorRole: req.staffUser.role,
          details: `Updated ${cat.name} rate to \u20A6${cat.baseRateNgn.toLocaleString("en-NG")}`,
          createdAt: (/* @__PURE__ */ new Date()).toISOString()
        });
        return cat;
      });
      res.json({ category: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to update category." });
    }
  });
  router.post("/staff/rooms", requireStaff(["Super Administrator", "Administrator"]), async (req, res) => {
    const { roomNumber, floor, categoryId, notes } = req.body ?? {};
    if (!roomNumber || !categoryId) {
      res.status(400).json({ error: "Room number and category are required." });
      return;
    }
    try {
      const room = await withTransaction((db) => {
        if (db.rooms.some((r) => r.roomNumber === String(roomNumber).trim())) {
          throw new Error(`Room ${roomNumber} already exists.`);
        }
        const cat = db.categories.find((c) => c.id === categoryId);
        if (!cat) throw new Error("Category not found.");
        const created = {
          id: `rm_${Date.now()}`,
          roomNumber: String(roomNumber).trim(),
          floor: Math.max(1, Number(floor || 1)),
          categoryId: cat.id,
          roomType: cat.name,
          rateNgn: cat.baseRateNgn,
          description: cat.description,
          capacity: cat.capacity,
          amenities: cat.amenities,
          photoUrl: cat.imageUrl,
          status: "Available",
          activeReservationId: null,
          activeFolioId: null,
          activeRfidCardId: null,
          notes: String(notes || "").trim()
        };
        db.rooms.push(created);
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: "Room Added",
          department: "Accommodation",
          actorName: req.staffUser.name,
          actorRole: req.staffUser.role,
          details: `Added Room ${created.roomNumber} (${cat.name})`,
          createdAt: (/* @__PURE__ */ new Date()).toISOString()
        });
        return created;
      });
      res.status(201).json({ room });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to create room." });
    }
  });
  router.patch(
    "/staff/rooms/:id/status",
    requireStaff(["Super Administrator", "Administrator", "Supervisor"]),
    async (req, res) => {
      const { status, notes } = req.body ?? {};
      const allowedStatuses = [
        "Available",
        "Reserved",
        "Occupied",
        "Awaiting Cleaning",
        "Cleaning in Progress",
        "Inspected",
        "Under Maintenance",
        "Out of Service"
      ];
      if (!allowedStatuses.includes(status)) {
        res.status(400).json({ error: "Invalid room status." });
        return;
      }
      try {
        const room = await withTransaction((db) => {
          assertSupervisorUnit(req.staffUser, ["Housekeeping", "Front Desk & Rooms"]);
          const target = db.rooms.find((r) => r.id === req.params.id);
          if (!target) throw new Error("Room not found.");
          if (target.status === "Occupied" && status !== "Occupied") {
            throw new Error("Occupied rooms cannot change status directly. Complete guest check-out first.");
          }
          if (status === "Occupied" && !target.activeReservationId) {
            throw new Error("Cannot set room to Occupied without an active check-in.");
          }
          const prev = target.status;
          target.status = status;
          if (notes !== void 0) target.notes = String(notes).trim();
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: "Room Status Updated",
            department: req.staffUser.department,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `Room ${target.roomNumber}: ${prev} \u2192 ${status}`,
            createdAt: (/* @__PURE__ */ new Date()).toISOString()
          });
          return target;
        });
        res.json({ room });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to update room status." });
      }
    }
  );
  const activateBoundRoomKeycard = (db, room, reservation, actor, nowIso, cleanTappedUid = "") => {
    const roomBranchId = room.branchId || reservation.branchId || "br_vi";
    for (const existing of db.rfidCards) {
      if ((existing.roomId === room.id || existing.boundRoomId === room.id) && (existing.status === "Active" || existing.status === "Expired") && existing.reservationId !== reservation.id) {
        if (existing.boundRoomId === room.id && existing.status === "Expired") {
          existing.status = "Standby";
          existing.lockSyncStatus = "Deactivated";
        } else {
          existing.status = "Revoked";
          existing.lockSyncStatus = "Deactivated";
        }
        existing.revokedAt = nowIso;
        existing.roomId = null;
        existing.roomNumber = null;
        existing.reservationId = null;
        existing.guestName = null;
        existing.expiresAt = null;
        db.rfidAccessLogs.unshift({
          id: `rlog_${Date.now()}_prev_${Math.random().toString(36).slice(2, 6)}`,
          branchId: roomBranchId,
          cardUid: existing.cardUid,
          roomNumber: room.roomNumber,
          guestName: reservation.guestName,
          eventType: "Keycard Revoked",
          staffId: "system_checkin_rule",
          staffName: "Automated Check-In Rule",
          staffRole: "System",
          result: "Denied",
          reason: `Prior keycard deactivated before activating Room ${room.roomNumber} for ${reservation.bookingRef}`,
          scannedAt: nowIso
        });
      }
    }
    let boundCard;
    if (cleanTappedUid && actor.role === "ICT") {
      const matched = db.rfidCards.find((c) => c.cardUid.toUpperCase() === cleanTappedUid);
      if (!matched) {
        throw new Error(
          `Card ${cleanTappedUid} is not registered in ICT inventory. Pre-encode & bind it to Room ${room.roomNumber} first.`
        );
      }
      if ((matched.branchId || "br_vi") !== roomBranchId) {
        throw new Error(`Card ${matched.cardUid} belongs to another branch.`);
      }
      if (matched.status === "Lost" || matched.status === "Revoked") {
        throw new Error(
          `Card ${matched.cardUid} is ${matched.status} and cannot be activated until explicitly cleared by ICT.`
        );
      }
      if (matched.status === "Active" && matched.reservationId !== reservation.id) {
        throw new Error(
          `Card ${matched.cardUid} is currently Active on Room ${matched.roomNumber} (${matched.guestName}).`
        );
      }
      if (matched.boundRoomId && matched.boundRoomId !== room.id) {
        throw new Error(
          `Card ${matched.cardUid} is permanently bound to Room ${matched.boundRoomNumber}. Unbind it in ICT first.`
        );
      }
      boundCard = matched;
      if (!boundCard.boundRoomId) {
        boundCard.boundRoomId = room.id;
        boundCard.boundRoomNumber = room.roomNumber;
        boundCard.boundByName = actor.name;
        boundCard.boundAt = nowIso;
      }
    } else {
      boundCard = db.rfidCards.find(
        (c) => (c.branchId || "br_vi") === roomBranchId && c.boundRoomId === room.id && c.status === "Standby"
      );
    }
    if (!boundCard) {
      room.activeRfidCardId = null;
      const pendingLog = {
        id: `rlog_${Date.now()}_pnd`,
        branchId: roomBranchId,
        cardUid: "UNBOUND",
        roomNumber: room.roomNumber,
        guestName: reservation.guestName,
        eventType: "Keycard Issued",
        staffId: "system_checkin_rule",
        staffName: "Automated Check-In Rule",
        staffRole: "System",
        result: "Denied",
        reason: `Pending ICT binding: No pre-encoded Standby card is bound to Room ${room.roomNumber} (${reservation.bookingRef})`,
        scannedAt: nowIso
      };
      db.rfidAccessLogs.unshift(pendingLog);
      return { card: null, keycardStatus: "Pending ICT Binding", rfidLog: pendingLog };
    }
    const expiresAt = reservation.scheduledCheckOutAt || buildScheduledCheckOutIso(reservation.checkOutDate);
    boundCard.branchId = roomBranchId;
    boundCard.roomId = room.id;
    boundCard.roomNumber = room.roomNumber;
    boundCard.reservationId = reservation.id;
    boundCard.guestName = reservation.guestName;
    boundCard.status = "Active";
    boundCard.autoExpired = false;
    boundCard.lockSyncStatus = "Synced";
    boundCard.expiresAt = expiresAt;
    boundCard.issuedAt = nowIso;
    boundCard.revokedAt = null;
    boundCard.issuedByName = cleanTappedUid && actor.role === "ICT" ? actor.name : "Automated Check-In Rule";
    room.activeRfidCardId = boundCard.id;
    const rfidLog = {
      id: `rlog_${Date.now()}_act`,
      branchId: roomBranchId,
      cardUid: boundCard.cardUid,
      roomNumber: room.roomNumber,
      guestName: reservation.guestName,
      eventType: "Keycard Issued",
      staffId: cleanTappedUid && actor.role === "ICT" ? actor.id : "system_checkin_rule",
      staffName: cleanTappedUid && actor.role === "ICT" ? actor.name : "Automated Check-In Rule",
      staffRole: cleanTappedUid && actor.role === "ICT" ? actor.role : "System",
      result: "Granted",
      reason: `Activated pre-bound ICT card ${boundCard.cardUid} (bound by ${boundCard.boundByName || "ICT"}) for ${reservation.bookingRef}; expires ${expiresAt}`,
      scannedAt: nowIso
    };
    db.rfidAccessLogs.unshift(rfidLog);
    return { card: boundCard, keycardStatus: "Activated", rfidLog };
  };
  router.post("/staff/reservations", requireStaff(["Super Administrator", "Administrator", "Supervisor", "Receptionist"]), async (req, res) => {
    const {
      source,
      guestName,
      guestPhone,
      guestEmail,
      idType,
      idNumber,
      returningSourceReservationId,
      guestCount,
      roomId,
      checkInDate,
      checkOutDate,
      discountNgn,
      discountReason,
      depositNgn,
      paymentMethod,
      corporateAccountId,
      terminalPayment: terminalPayload,
      immediateCheckIn,
      tappedCardUid
    } = req.body ?? {};
    if (!guestName || !guestPhone || !roomId || !checkInDate || !checkOutDate) {
      res.status(400).json({ error: "Guest name, phone, room selection, and dates are required." });
      return;
    }
    const nights = diffDays(String(checkInDate), String(checkOutDate));
    if (nights < 1 || nights > 90) {
      res.status(400).json({ error: "Check-out must be 1 to 90 nights after check-in." });
      return;
    }
    try {
      const result = await withTransaction((db) => {
        assertSupervisorUnit(req.staffUser, ["Front Desk & Rooms"]);
        const room = db.rooms.find((r) => r.id === roomId);
        if (!room) throw new Error("Selected room not found.");
        if (room.status === "Out of Service" || room.status === "Under Maintenance") {
          throw new Error(`Room ${room.roomNumber} is currently ${room.status}.`);
        }
        const conflict = db.reservations.find(
          (r) => r.roomId === room.id && (r.status === "Confirmed" || r.status === "Checked In") && datesOverlap(String(checkInDate), String(checkOutDate), r.checkInDate, r.checkOutDate)
        );
        if (conflict) {
          throw new Error(
            `Double booking prevented: Room ${room.roomNumber} is already booked (${conflict.bookingRef}: ${conflict.checkInDate} to ${conflict.checkOutDate}).`
          );
        }
        const nightlyRateNgn = room.rateNgn;
        const roomSubtotalNgn = nightlyRateNgn * nights;
        const requestedDiscount = Math.max(0, Math.round(Number(discountNgn || 0)));
        let appliedDiscount = requestedDiscount;
        let pendingApproval = false;
        if (requestedDiscount > roomSubtotalNgn * 0.1 && req.staffUser.role !== "Super Administrator" && req.staffUser.role !== "Administrator") {
          appliedDiscount = 0;
          pendingApproval = true;
        }
        const parsedDeposit = Math.max(0, Math.min(roomSubtotalNgn, Math.round(Number(depositNgn || 0))));
        const validPayMethod = parsedDeposit > 0 && (paymentMethod === "Cash" || paymentMethod === "POS" || paymentMethod === "Bank Transfer" || paymentMethod === "Corporate Account" || paymentMethod === "Complimentary") ? paymentMethod : parsedDeposit > 0 ? "POS" : "N/A";
        const bookingNum = db.counters.booking++;
        const bookingRef = `GLM-2611-${String(bookingNum).padStart(4, "0")}`;
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        const todayLagos = getLagosDateString();
        const returningPrior = returningSourceReservationId ? db.reservations.find((r) => r.id === String(returningSourceReservationId)) : void 0;
        const rawIdNum = String(idNumber || "").trim();
        const useReturningId = Boolean(returningPrior && (!rawIdNum || rawIdNum.includes("***")));
        const resolvedIdType = sanitizePlainText(idType || returningPrior?.idType || "International Passport", 60);
        const resolvedIdMasked = useReturningId ? returningPrior.idNumber || maskSensitive(decryptSensitive(returningPrior.idNumberEncrypted)) : maskSensitive(rawIdNum);
        const resolvedIdEncrypted = useReturningId ? returningPrior.idNumberEncrypted || "" : encryptSensitive(rawIdNum);
        const requestedCorpId = corporateAccountId ? String(corporateAccountId).trim() : "";
        if (paymentMethod === "Corporate Account" && !requestedCorpId && !returningPrior?.corporateAccountId) {
          throw new Error("Please select an existing Corporate Account when the deposit method is Corporate Account.");
        }
        const selectedCorp = requestedCorpId ? db.corporateAccounts.find((c) => c.id === requestedCorpId) : returningPrior?.corporateAccountId ? db.corporateAccounts.find((c) => c.id === returningPrior.corporateAccountId) : void 0;
        if (requestedCorpId && !selectedCorp) {
          throw new Error("Selected corporate account was not found.");
        }
        if (selectedCorp && selectedCorp.status === "Suspended") {
          throw new Error(`Corporate account ${selectedCorp.organizationName} is currently suspended.`);
        }
        if (selectedCorp && (selectedCorp.branchId || "br_vi") !== (room.branchId || req.staffUser.branchId || "br_vi") && req.staffUser.role !== "Super Administrator") {
          throw new Error("Selected corporate account belongs to a different branch.");
        }
        const reservation = {
          id: `res_${Date.now()}_${bookingNum}`,
          branchId: room.branchId || req.staffUser.branchId || "br_vi",
          bookingRef,
          source: source === "walk_in" ? "walk_in" : "front_desk",
          guestName: sanitizePlainText(guestName, 120),
          guestPhone: sanitizePlainText(guestPhone, 40),
          guestEmail: sanitizePlainText(guestEmail || "", 120).toLowerCase(),
          idType: resolvedIdType,
          idNumber: resolvedIdMasked,
          idNumberEncrypted: resolvedIdEncrypted,
          guestCount: Math.max(1, Number(guestCount || 1)),
          categoryId: room.categoryId,
          roomId: room.id,
          roomNumber: room.roomNumber,
          checkInDate: String(checkInDate),
          checkOutDate: String(checkOutDate),
          scheduledCheckOutAt: buildScheduledCheckOutIso(String(checkOutDate)),
          extensionStatus: "None",
          extensions: [],
          corporateAccountId: selectedCorp?.id || null,
          corporateAccountNumber: selectedCorp?.accountNumber || null,
          corporateOrganizationName: selectedCorp?.organizationName || null,
          nights,
          nightlyRateNgn,
          roomSubtotalNgn,
          discountNgn: appliedDiscount,
          discountReason: sanitizePlainText(discountReason || "", 200),
          depositNgn: parsedDeposit,
          status: "Confirmed",
          folioId: null,
          createdAt: nowIso,
          checkedInAt: null,
          checkedOutAt: null,
          createdByStaffId: req.staffUser.id,
          createdByName: req.staffUser.name
        };
        db.reservations.unshift(reservation);
        if (pendingApproval) {
          const aprNum = db.counters.approval++;
          db.approvals.unshift({
            id: `app_${Date.now()}_${aprNum}`,
            reqRef: `APR-2611-${String(aprNum).padStart(2, "0")}`,
            requestType: "Discount",
            department: "Front Desk",
            title: `Discount Approval (>10%) \u2014 ${bookingRef}`,
            description: `Requested \u20A6${requestedDiscount.toLocaleString("en-NG")} discount for ${reservation.guestName} (${discountReason || "Guest concession"})`,
            amountNgn: requestedDiscount,
            targetId: reservation.id,
            requestedByStaffId: req.staffUser.id,
            requestedByName: req.staffUser.name,
            status: "Pending",
            reviewedByName: null,
            reviewNotes: "",
            createdAt: nowIso,
            resolvedAt: null
          });
        }
        let depositTerminalPayment;
        if (parsedDeposit > 0) {
          depositTerminalPayment = attachTerminalPayment(
            db,
            "Front Desk",
            validPayMethod,
            terminalPayload,
            parsedDeposit,
            nowIso
          );
          const txNum = db.counters.tx++;
          db.ledgerTransactions.unshift({
            id: `ltx_${Date.now()}_${txNum}`,
            txRef: `TX-2611-${txNum}`,
            dateLagos: todayLagos,
            department: "Accommodation",
            salesPoint: "Front Desk",
            txType: "Revenue",
            paymentMethod: validPayMethod,
            amountNgn: parsedDeposit,
            description: `Reservation deposit (${bookingRef}, Room ${room.roomNumber})`,
            folioId: null,
            reservationId: reservation.id,
            ...selectedCorp ? { corporateAccountId: selectedCorp.id } : {},
            staffId: req.staffUser.id,
            staffName: req.staffUser.name,
            ...depositTerminalPayment ? { terminalPayment: depositTerminalPayment } : {},
            createdAt: nowIso
          });
        }
        let walkInKeycardStatus;
        let walkInIssuedCard = null;
        let walkInRfidLog = null;
        if (immediateCheckIn) {
          if (room.status !== "Available" && room.status !== "Inspected") {
            throw new Error(
              `Immediate check-in blocked: Room ${room.roomNumber} is currently "${room.status}". Room must be Available or Inspected.`
            );
          }
          if (!resolvedIdMasked) {
            throw new Error("Government ID number is required before checking in and activating a room keycard.");
          }
          const isAuthorizedComp = paymentMethod === "Complimentary" && ["Super Administrator", "Administrator", "General Manager", "Managing Director"].includes(
            req.staffUser.role
          );
          if (parsedDeposit <= 0 && !selectedCorp && !isAuthorizedComp) {
            throw new Error(
              "Payment verification required: record a deposit, select an active Corporate Account, or use an executive-authorized Complimentary stay before keycard activation."
            );
          }
          const folioNum = db.counters.folio++;
          const folioId = `fol_${Date.now()}_${folioNum}`;
          reservation.status = "Checked In";
          reservation.checkedInAt = nowIso;
          reservation.folioId = folioId;
          db.folios.unshift({
            id: folioId,
            folioNumber: `FOL-2611-${String(folioNum).padStart(4, "0")}`,
            reservationId: reservation.id,
            roomId: room.id,
            roomNumber: room.roomNumber,
            guestName: reservation.guestName,
            guestPhone: reservation.guestPhone,
            guestEmail: reservation.guestEmail,
            status: "Open",
            totalChargesNgn: 0,
            totalPaymentsNgn: 0,
            totalDiscountsNgn: 0,
            totalAdjustmentsNgn: 0,
            balanceNgn: 0,
            openedAt: nowIso,
            closedAt: null,
            ...reservation.corporateAccountId ? {
              corporateAccountId: reservation.corporateAccountId,
              corporateAccountNumber: reservation.corporateAccountNumber || null,
              corporateOrganizationName: reservation.corporateOrganizationName || null
            } : {}
          });
          const txCharge = db.counters.tx++;
          db.folioEntries.push({
            id: `fe_${Date.now()}_${txCharge}`,
            folioId,
            entryType: "Charge",
            department: "Accommodation",
            salesPoint: "Front Desk",
            description: `${room.roomType} Room ${room.roomNumber} (${nights} nights @ \u20A6${nightlyRateNgn.toLocaleString("en-NG")})`,
            amountNgn: roomSubtotalNgn,
            paymentMethod: "Room Charge",
            transactionRef: `TX-2611-${txCharge}`,
            staffId: req.staffUser.id,
            staffName: req.staffUser.name,
            createdAt: nowIso
          });
          if (appliedDiscount > 0) {
            const txDisc = db.counters.tx++;
            db.folioEntries.push({
              id: `fe_${Date.now()}_${txDisc}`,
              folioId,
              entryType: "Discount",
              department: "Accommodation",
              salesPoint: "Front Desk",
              description: discountReason || "Authorized check-in discount",
              amountNgn: appliedDiscount,
              paymentMethod: "N/A",
              transactionRef: `TX-2611-${txDisc}`,
              staffId: req.staffUser.id,
              staffName: req.staffUser.name,
              createdAt: nowIso
            });
            db.ledgerTransactions.unshift({
              id: `ltx_${Date.now()}_${txDisc}`,
              txRef: `TX-2611-${txDisc}`,
              dateLagos: todayLagos,
              department: "Accommodation",
              salesPoint: "Front Desk",
              txType: "Discount",
              paymentMethod: "N/A",
              amountNgn: appliedDiscount,
              description: `Discount on ${bookingRef} (${discountReason || "Authorized"})`,
              folioId,
              reservationId: reservation.id,
              staffId: req.staffUser.id,
              staffName: req.staffUser.name,
              createdAt: nowIso
            });
          }
          if (parsedDeposit > 0) {
            const txDep = db.counters.tx++;
            db.folioEntries.push({
              id: `fe_${Date.now()}_${txDep}`,
              folioId,
              entryType: "Payment",
              department: "Accommodation",
              salesPoint: "Front Desk",
              description: `Check-in deposit (${validPayMethod})`,
              amountNgn: parsedDeposit,
              paymentMethod: validPayMethod,
              transactionRef: `TX-2611-${txDep}`,
              staffId: req.staffUser.id,
              staffName: req.staffUser.name,
              ...depositTerminalPayment ? { terminalPayment: depositTerminalPayment } : {},
              createdAt: nowIso
            });
          }
          recalculateFolio(db, folioId);
          room.status = "Occupied";
          room.activeReservationId = reservation.id;
          room.activeFolioId = folioId;
          const cleanTappedUid = req.staffUser.role === "ICT" ? sanitizePlainText(tappedCardUid || "", 64).toUpperCase() : "";
          const activation = activateBoundRoomKeycard(
            db,
            room,
            reservation,
            req.staffUser,
            nowIso,
            cleanTappedUid
          );
          walkInIssuedCard = activation.card;
          walkInKeycardStatus = activation.keycardStatus;
          walkInRfidLog = activation.rfidLog;
        } else if (String(checkInDate) === todayLagos && (room.status === "Available" || room.status === "Inspected")) {
          room.status = "Reserved";
          room.activeReservationId = reservation.id;
        }
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: immediateCheckIn ? walkInKeycardStatus === "Activated" ? "Walk-In Check-In & Bound Keycard Activated" : "Walk-In Check-In (Keycard Pending ICT Binding)" : "Reservation Created",
          department: "Front Desk",
          actorName: req.staffUser.name,
          actorRole: req.staffUser.role,
          details: `${reservation.guestName} \xB7 Room ${room.roomNumber} (${bookingRef})${walkInKeycardStatus ? ` \xB7 Keycard: ${walkInKeycardStatus}` : ""}`,
          createdAt: nowIso
        });
        return {
          reservation,
          pendingApproval,
          issuedRfidLog: walkInRfidLog,
          keycardStatus: walkInKeycardStatus,
          rfidCard: walkInIssuedCard ? {
            id: walkInIssuedCard.id,
            cardUid: walkInIssuedCard.cardUid,
            status: walkInIssuedCard.status,
            lockSyncStatus: walkInIssuedCard.lockSyncStatus,
            roomNumber: walkInIssuedCard.roomNumber
          } : null
        };
      });
      if (result.issuedRfidLog) {
        broadcastRfidEvent(result.issuedRfidLog);
      }
      res.status(201).json({
        reservation: result.reservation,
        pendingApproval: result.pendingApproval,
        keycardStatus: result.keycardStatus,
        rfidCard: result.rfidCard
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to create reservation." });
    }
  });
  router.post("/staff/reservations/:id/check-in", requireStaff(["Super Administrator", "Administrator", "Supervisor", "Receptionist"]), async (req, res) => {
    const {
      idType,
      idNumber,
      additionalDepositNgn,
      paymentMethod,
      corporateAccountId,
      terminalPayment: terminalPayload,
      tappedCardUid
    } = req.body ?? {};
    try {
      const result = await withTransaction((db) => {
        assertSupervisorUnit(req.staffUser, ["Front Desk & Rooms"]);
        const reservation = db.reservations.find((r) => r.id === req.params.id);
        if (!reservation) throw new Error("Reservation not found.");
        if (reservation.status !== "Confirmed") {
          throw new Error(`Reservation ${reservation.bookingRef} cannot be checked in (status: ${reservation.status}).`);
        }
        const room = db.rooms.find((r) => r.id === reservation.roomId);
        if (!room) throw new Error("Assigned room not found.");
        if (room.status === "Occupied") {
          throw new Error(`Room ${room.roomNumber} is still Occupied. Complete prior checkout first.`);
        }
        if (room.status !== "Available" && room.status !== "Inspected" && room.status !== "Reserved") {
          throw new Error(
            `Check-in blocked: Room ${room.roomNumber} is "${room.status}". Room must be Available, Inspected, or Reserved.`
          );
        }
        if (room.status === "Reserved" && room.activeReservationId && room.activeReservationId !== reservation.id) {
          throw new Error(`Room ${room.roomNumber} is currently held for another reservation.`);
        }
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        const todayLagos = getLagosDateString();
        if (idType) reservation.idType = String(idType);
        if (idNumber && !String(idNumber).includes("***")) {
          reservation.idNumberEncrypted = encryptSensitive(String(idNumber).trim());
          reservation.idNumber = maskSensitive(String(idNumber).trim());
        }
        const reqCorpId = corporateAccountId ? String(corporateAccountId).trim() : "";
        if (paymentMethod === "Corporate Account" && !reqCorpId && !reservation.corporateAccountId) {
          throw new Error("Please select an existing Corporate Account for Corporate Account payment.");
        }
        const linkedCorp = reqCorpId ? db.corporateAccounts.find((c) => c.id === reqCorpId) : reservation.corporateAccountId ? db.corporateAccounts.find((c) => c.id === reservation.corporateAccountId) : void 0;
        if (reqCorpId && !linkedCorp) {
          throw new Error("Selected corporate account was not found.");
        }
        if (linkedCorp && linkedCorp.status === "Suspended" && reqCorpId) {
          throw new Error(`Corporate account ${linkedCorp.organizationName} is currently suspended.`);
        }
        if (linkedCorp) {
          reservation.corporateAccountId = linkedCorp.id;
          reservation.corporateAccountNumber = linkedCorp.accountNumber;
          reservation.corporateOrganizationName = linkedCorp.organizationName;
        }
        const folioNum = db.counters.folio++;
        const folioId = `fol_${Date.now()}_${folioNum}`;
        const folio = {
          id: folioId,
          folioNumber: `FOL-2611-${String(folioNum).padStart(4, "0")}`,
          reservationId: reservation.id,
          roomId: room.id,
          roomNumber: room.roomNumber,
          guestName: reservation.guestName,
          guestPhone: reservation.guestPhone,
          guestEmail: reservation.guestEmail,
          status: "Open",
          totalChargesNgn: 0,
          totalPaymentsNgn: 0,
          totalDiscountsNgn: 0,
          totalAdjustmentsNgn: 0,
          balanceNgn: 0,
          openedAt: nowIso,
          closedAt: null,
          ...reservation.corporateAccountId ? {
            corporateAccountId: reservation.corporateAccountId,
            corporateAccountNumber: reservation.corporateAccountNumber || null,
            corporateOrganizationName: reservation.corporateOrganizationName || null
          } : {}
        };
        db.folios.unshift(folio);
        const txCharge = db.counters.tx++;
        db.folioEntries.push({
          id: `fe_${Date.now()}_${txCharge}`,
          folioId,
          entryType: "Charge",
          department: "Accommodation",
          salesPoint: "Front Desk",
          description: `${room.roomType} Room ${room.roomNumber} (${reservation.nights} nights @ \u20A6${reservation.nightlyRateNgn.toLocaleString("en-NG")})`,
          amountNgn: reservation.roomSubtotalNgn,
          paymentMethod: "Room Charge",
          transactionRef: `TX-2611-${txCharge}`,
          staffId: req.staffUser.id,
          staffName: req.staffUser.name,
          createdAt: nowIso
        });
        if (reservation.discountNgn > 0) {
          const txDisc = db.counters.tx++;
          db.folioEntries.push({
            id: `fe_${Date.now()}_${txDisc}`,
            folioId,
            entryType: "Discount",
            department: "Accommodation",
            salesPoint: "Front Desk",
            description: reservation.discountReason || "Reservation discount",
            amountNgn: reservation.discountNgn,
            paymentMethod: "N/A",
            transactionRef: `TX-2611-${txDisc}`,
            staffId: req.staffUser.id,
            staffName: req.staffUser.name,
            createdAt: nowIso
          });
        }
        if (reservation.depositNgn > 0) {
          const txDep = db.counters.tx++;
          db.folioEntries.push({
            id: `fe_${Date.now()}_${txDep}`,
            folioId,
            entryType: "Payment",
            department: "Accommodation",
            salesPoint: "Front Desk",
            description: "Prior reservation deposit applied",
            amountNgn: reservation.depositNgn,
            paymentMethod: "Bank Transfer",
            transactionRef: `TX-2611-${txDep}`,
            staffId: req.staffUser.id,
            staffName: req.staffUser.name,
            createdAt: nowIso
          });
        }
        const extraDeposit = Math.max(0, Math.round(Number(additionalDepositNgn || 0)));
        if (extraDeposit > 0) {
          const payMethod = paymentMethod === "Cash" || paymentMethod === "POS" || paymentMethod === "Bank Transfer" || paymentMethod === "Corporate Account" || paymentMethod === "Complimentary" ? paymentMethod : "POS";
          const terminalPayment = attachTerminalPayment(
            db,
            "Front Desk",
            payMethod,
            terminalPayload,
            extraDeposit,
            nowIso
          );
          const txExtra = db.counters.tx++;
          const txRef = `TX-2611-${txExtra}`;
          db.folioEntries.push({
            id: `fe_${Date.now()}_${txExtra}`,
            folioId,
            entryType: "Payment",
            department: "Accommodation",
            salesPoint: "Front Desk",
            description: `Check-in payment (${payMethod})`,
            amountNgn: extraDeposit,
            paymentMethod: payMethod,
            transactionRef: txRef,
            staffId: req.staffUser.id,
            staffName: req.staffUser.name,
            ...terminalPayment ? { terminalPayment } : {},
            createdAt: nowIso
          });
          db.ledgerTransactions.unshift({
            id: `ltx_${Date.now()}_${txExtra}`,
            txRef,
            dateLagos: todayLagos,
            department: "Accommodation",
            salesPoint: "Front Desk",
            txType: "Revenue",
            paymentMethod: payMethod,
            amountNgn: extraDeposit,
            description: `Check-in deposit for Room ${room.roomNumber} (${reservation.guestName})`,
            folioId,
            reservationId: reservation.id,
            staffId: req.staffUser.id,
            staffName: req.staffUser.name,
            ...terminalPayment ? { terminalPayment } : {},
            createdAt: nowIso
          });
        }
        recalculateFolio(db, folioId);
        const hasVerifiedId = Boolean(
          idNumber && String(idNumber).trim().length > 0 && !String(idNumber).includes("***") || reservation.idNumberEncrypted || reservation.idNumber
        );
        if (!hasVerifiedId) {
          throw new Error("Government ID number is required before checking in and activating a room keycard.");
        }
        const isAuthorizedComp = paymentMethod === "Complimentary" && ["Super Administrator", "Administrator", "General Manager", "Managing Director"].includes(
          req.staffUser.role
        );
        if (reservation.depositNgn <= 0 && extraDeposit <= 0 && !linkedCorp && !isAuthorizedComp) {
          throw new Error(
            "Payment verification required: collect a deposit, link an active Corporate Account, or use an executive-authorized Complimentary stay before keycard activation."
          );
        }
        reservation.status = "Checked In";
        reservation.checkedInAt = nowIso;
        reservation.folioId = folioId;
        reservation.scheduledCheckOutAt = reservation.scheduledCheckOutAt || buildScheduledCheckOutIso(reservation.checkOutDate);
        room.status = "Occupied";
        room.activeReservationId = reservation.id;
        room.activeFolioId = folioId;
        const cleanTappedUid = req.staffUser.role === "ICT" ? sanitizePlainText(tappedCardUid || "", 64).toUpperCase() : "";
        const activation = activateBoundRoomKeycard(
          db,
          room,
          reservation,
          req.staffUser,
          nowIso,
          cleanTappedUid
        );
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: activation.keycardStatus === "Activated" ? "Guest Check-In & Bound Keycard Activated" : "Guest Check-In Completed (Keycard Pending ICT Binding)",
          department: "Front Desk",
          actorName: req.staffUser.name,
          actorRole: req.staffUser.role,
          details: `Checked in ${reservation.guestName} to Room ${room.roomNumber}; Folio ${folio.folioNumber} opened; Keycard: ${activation.card ? activation.card.cardUid : activation.keycardStatus}`,
          createdAt: nowIso
        });
        return {
          reservation,
          folio,
          keycardStatus: activation.keycardStatus,
          rfidCard: activation.card ? {
            id: activation.card.id,
            cardUid: activation.card.cardUid,
            status: activation.card.status,
            lockSyncStatus: activation.card.lockSyncStatus,
            roomNumber: activation.card.roomNumber
          } : null,
          rfidLog: activation.rfidLog
        };
      });
      broadcastRfidEvent(result.rfidLog);
      res.json({
        reservation: result.reservation,
        folio: result.folio,
        keycardStatus: result.keycardStatus,
        rfidCard: result.rfidCard
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Check-in failed." });
    }
  });
  router.patch("/staff/reservations/:id/cancel", requireStaff(["Super Administrator", "Administrator", "Supervisor", "Receptionist"]), async (req, res) => {
    try {
      const updated = await withTransaction((db) => {
        assertSupervisorUnit(req.staffUser, ["Front Desk & Rooms"]);
        const reservation = db.reservations.find((r) => r.id === req.params.id);
        if (!reservation) throw new Error("Reservation not found.");
        if (reservation.status !== "Confirmed") {
          throw new Error("Only Confirmed reservations can be cancelled.");
        }
        reservation.status = "Cancelled";
        const room = db.rooms.find((r) => r.id === reservation.roomId);
        if (room && room.activeReservationId === reservation.id && room.status === "Reserved") {
          room.status = "Available";
          room.activeReservationId = null;
        }
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: "Reservation Cancelled",
          department: "Front Desk",
          actorName: req.staffUser.name,
          actorRole: req.staffUser.role,
          details: `Cancelled reservation ${reservation.bookingRef} (${reservation.guestName})`,
          createdAt: (/* @__PURE__ */ new Date()).toISOString()
        });
        return reservation;
      });
      res.json({ reservation: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to cancel reservation." });
    }
  });
  router.post(
    "/staff/reservations/:id/change-room",
    requireStaff(["Super Administrator", "Administrator", "Supervisor", "Receptionist"]),
    async (req, res) => {
      const { newRoomId, reason } = req.body ?? {};
      const cleanReason = sanitizePlainText(reason, 280);
      if (!newRoomId || cleanReason.length < 4) {
        res.status(400).json({ error: "Select a target room and provide a room-change reason (min 4 characters)." });
        return;
      }
      try {
        const result = await withTransaction((db) => {
          assertSupervisorUnit(req.staffUser, ["Front Desk & Rooms"]);
          const resv = db.reservations.find((r) => r.id === req.params.id);
          if (!resv) throw new Error("Reservation not found.");
          if (resv.status !== "Confirmed" && resv.status !== "Checked In") {
            throw new Error(`Room change is only allowed for Confirmed or Checked In stays (current: ${resv.status}).`);
          }
          if (resv.roomId === newRoomId) {
            throw new Error(`Guest is already assigned to Room ${resv.roomNumber}.`);
          }
          const oldRoom = db.rooms.find((r) => r.id === resv.roomId);
          const newRoom = db.rooms.find((r) => r.id === newRoomId);
          if (!newRoom) throw new Error("Selected target room was not found.");
          if ((newRoom.branchId || "br_vi") !== (resv.branchId || "br_vi")) {
            throw new Error("Intra-hotel room change requires a room in the same branch. Use Branch Transfers for inter-branch moves.");
          }
          if (newRoom.status === "Occupied" || newRoom.status === "Reserved" || newRoom.status === "Under Maintenance" || newRoom.status === "Out of Service") {
            throw new Error(`Target Room ${newRoom.roomNumber} is currently ${newRoom.status} and unavailable for transfer.`);
          }
          const conflict = db.reservations.find(
            (other) => other.id !== resv.id && other.roomId === newRoom.id && (other.status === "Confirmed" || other.status === "Checked In") && datesOverlap(resv.checkInDate, resv.checkOutDate, other.checkInDate, other.checkOutDate)
          );
          if (conflict) {
            throw new Error(
              `Room ${newRoom.roomNumber} has an overlapping reservation (${conflict.bookingRef} \xB7 ${conflict.guestName}).`
            );
          }
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const todayLagos = getLagosDateString();
          const previousRoomId = resv.roomId;
          const previousRoomNumber = resv.roomNumber;
          const previousRateNgn = resv.nightlyRateNgn;
          if (oldRoom && oldRoom.activeReservationId === resv.id) {
            oldRoom.status = resv.status === "Checked In" ? "Awaiting Cleaning" : "Available";
            oldRoom.activeReservationId = null;
            oldRoom.activeFolioId = null;
            oldRoom.activeRfidCardId = null;
            oldRoom.notes = `Guest transferred from Rm ${previousRoomNumber} to Rm ${newRoom.roomNumber} on ${todayLagos}`;
          }
          resv.roomId = newRoom.id;
          resv.roomNumber = newRoom.roomNumber;
          resv.categoryId = newRoom.categoryId;
          const linkedFolio = resv.folioId ? db.folios.find((f) => f.id === resv.folioId) : null;
          if (linkedFolio) {
            linkedFolio.roomId = newRoom.id;
            linkedFolio.roomNumber = newRoom.roomNumber;
          }
          newRoom.status = resv.status === "Checked In" ? "Occupied" : "Reserved";
          newRoom.activeReservationId = resv.id;
          newRoom.activeFolioId = resv.folioId || null;
          newRoom.notes = `Room change from Rm ${previousRoomNumber}: ${cleanReason}`;
          let transferredCardUid = null;
          for (const card of db.rfidCards) {
            if (card.reservationId === resv.id && card.status === "Active") {
              const isBoundToOld = card.boundRoomId === oldRoom?.id;
              card.status = isBoundToOld ? "Standby" : "Revoked";
              card.lockSyncStatus = "Deactivated";
              card.revokedAt = nowIso;
              card.roomId = null;
              card.roomNumber = null;
              card.reservationId = null;
              card.guestName = null;
              card.expiresAt = null;
              db.rfidAccessLogs.unshift({
                id: `rlog_${Date.now()}_rc_out`,
                branchId: resv.branchId || "br_vi",
                cardUid: card.cardUid,
                roomNumber: previousRoomNumber,
                guestName: resv.guestName,
                eventType: "Keycard Revoked",
                staffId: "system_checkin_rule",
                staffName: "Automated Check-In Rule",
                staffRole: "System",
                result: "Denied",
                reason: `Deactivated old room keycard on transfer Rm ${previousRoomNumber} \u2192 Rm ${newRoom.roomNumber}`,
                scannedAt: nowIso
              });
            }
          }
          if (resv.status === "Checked In") {
            const nextActivation = activateBoundRoomKeycard(
              db,
              newRoom,
              resv,
              req.staffUser,
              nowIso
            );
            transferredCardUid = nextActivation.card?.cardUid || null;
          }
          if (!Array.isArray(db.roomChanges)) db.roomChanges = [];
          if (typeof db.counters.roomChange !== "number") {
            db.counters.roomChange = db.roomChanges.length + 1;
          }
          const seq = db.counters.roomChange++;
          const changeRef = `RMC-2611-${String(seq).padStart(3, "0")}`;
          const record = {
            id: `rmc_${Date.now()}_${seq}`,
            changeRef,
            branchId: resv.branchId || req.staffUser.branchId || "br_vi",
            reservationId: resv.id,
            bookingRef: resv.bookingRef,
            folioId: linkedFolio?.id || null,
            folioNumber: linkedFolio?.folioNumber || null,
            guestName: resv.guestName,
            previousRoomId,
            previousRoomNumber,
            newRoomId: newRoom.id,
            newRoomNumber: newRoom.roomNumber,
            previousRateNgn,
            newRateNgn: newRoom.rateNgn,
            reason: cleanReason,
            staffId: req.staffUser.id,
            staffName: req.staffUser.name,
            staffRole: req.staffUser.role,
            createdAt: nowIso
          };
          db.roomChanges.unshift(record);
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            branchId: record.branchId,
            action: "Guest Room Change Recorded",
            department: "Front Desk",
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `${changeRef}: ${resv.guestName} (${resv.bookingRef}${linkedFolio ? ` / ${linkedFolio.folioNumber}` : ""}) moved Rm ${previousRoomNumber} \u2192 Rm ${newRoom.roomNumber}. Reason: ${cleanReason}`,
            createdAt: nowIso
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: record.branchId,
            action: "Front Desk Room Change",
            resourceType: "RoomChangeRecord",
            resourceId: changeRef,
            summary: `${resv.guestName} moved from Room ${previousRoomNumber} to Room ${newRoom.roomNumber} (${cleanReason})${transferredCardUid ? ` \xB7 Door lock synced` : ""}`,
            ipAddress: req.ip
          });
          return {
            roomChange: record,
            reservation: { ...resv, idNumberEncrypted: void 0 },
            folio: linkedFolio,
            previousRoom: oldRoom,
            newRoom
          };
        });
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to process room change." });
      }
    }
  );
  router.get(
    "/staff/front-desk/guest-search",
    requireStaff(["Super Administrator", "Administrator", "Supervisor", "Receptionist", "Auditor"]),
    (req, res) => {
      try {
        assertSupervisorUnit(req.staffUser, ["Front Desk & Rooms", "Finance & Accounts"]);
        const db = getDbSnapshot();
        const allowedBranches = getAllowedBranchIdsForUser(db, req.staffUser);
        const qRaw = String(req.query.q || "").trim().toLowerCase();
        const scopedReservations = db.reservations.filter(
          (r) => !allowedBranches || allowedBranches.has(r.branchId || "br_vi")
        );
        const folioById = new Map(db.folios.map((f) => [f.id, f]));
        const folioByResId = new Map(db.folios.map((f) => [f.reservationId, f]));
        const roomById = new Map(db.rooms.map((rm) => [rm.id, rm]));
        const roomChangesCountByRes = /* @__PURE__ */ new Map();
        for (const rc of db.roomChanges || []) {
          roomChangesCountByRes.set(rc.reservationId, (roomChangesCountByRes.get(rc.reservationId) || 0) + 1);
        }
        const results = [];
        for (const r of scopedReservations) {
          const folio = (r.folioId ? folioById.get(r.folioId) : void 0) || folioByResId.get(r.id) || null;
          const room = roomById.get(r.roomId);
          const decryptedId = r.idNumberEncrypted ? decryptSensitive(r.idNumberEncrypted) : "";
          const maskedId = r.idNumber || maskSensitive(decryptedId);
          if (qRaw) {
            const hay = [
              r.guestName,
              r.guestPhone,
              r.guestEmail,
              r.bookingRef,
              r.roomNumber,
              folio?.folioNumber || "",
              maskedId,
              decryptedId,
              r.corporateOrganizationName || ""
            ].join(" ").toLowerCase();
            if (!hay.includes(qRaw)) continue;
          }
          results.push({
            reservationId: r.id,
            bookingRef: r.bookingRef,
            folioId: folio?.id || null,
            folioNumber: folio?.folioNumber || null,
            guestName: r.guestName,
            guestPhone: r.guestPhone,
            guestEmail: r.guestEmail,
            guestIdType: r.idType,
            guestIdMasked: maskedId || "\u2014",
            roomId: r.roomId,
            roomNumber: r.roomNumber,
            roomType: room?.roomType || "Guest Room",
            status: r.status,
            folioStatus: folio?.status || null,
            checkInDate: r.checkInDate,
            checkOutDate: r.checkOutDate,
            balanceNgn: folio?.balanceNgn ?? Math.max(0, r.roomSubtotalNgn - r.discountNgn - r.depositNgn),
            corporateOrganizationName: r.corporateOrganizationName || folio?.corporateOrganizationName || null,
            roomChangeCount: roomChangesCountByRes.get(r.id) || 0
          });
        }
        results.sort((a, b) => {
          const activeOrder = (st) => st === "Checked In" ? 0 : st === "Confirmed" ? 1 : st === "Checked Out" ? 2 : 3;
          const diff = activeOrder(a.status) - activeOrder(b.status);
          if (diff !== 0) return diff;
          return b.checkInDate.localeCompare(a.checkInDate);
        });
        res.json({ results: results.slice(0, 100), totalCount: results.length });
      } catch (err) {
        res.status(403).json({ error: err instanceof Error ? err.message : "Unable to search guest records." });
      }
    }
  );
  router.post("/staff/folios/:id/entries", requireStaff(["Super Administrator", "Administrator", "Supervisor", "Receptionist"]), async (req, res) => {
    const {
      entryType,
      department,
      description,
      amountNgn,
      paymentMethod,
      corporateAccountId,
      terminalPayment: terminalPayload
    } = req.body ?? {};
    const amount = Math.round(Number(amountNgn || 0));
    if (!amount || amount <= 0 || !description) {
      res.status(400).json({ error: "Positive amount and description are required." });
      return;
    }
    try {
      const result = await withTransaction((db) => {
        assertSupervisorUnit(req.staffUser, ["Front Desk & Rooms"]);
        const folio = db.folios.find((f) => f.id === req.params.id);
        if (!folio) throw new Error("Guest folio not found.");
        if (folio.status !== "Open") throw new Error("Cannot post entries to a closed folio.");
        const validType = entryType === "Payment" || entryType === "Discount" || entryType === "Adjustment" || entryType === "Charge" ? entryType : "Charge";
        if (validType === "Discount" && req.staffUser.role !== "Super Administrator" && req.staffUser.role !== "Administrator" && amount > folio.totalChargesNgn * 0.1) {
          throw new Error("Discounts exceeding 10% require Administrator or Super Administrator authorization.");
        }
        const txNum = db.counters.tx++;
        const txRef = `TX-2611-${txNum}`;
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        const todayLagos = getLagosDateString();
        const dept = department || "Other Services";
        const payMethod = validType === "Payment" ? paymentMethod === "Cash" || paymentMethod === "POS" || paymentMethod === "Bank Transfer" || paymentMethod === "Corporate Account" || paymentMethod === "Complimentary" ? paymentMethod : "POS" : validType === "Charge" ? "Room Charge" : "N/A";
        let entryCorpId = folio.corporateAccountId || null;
        if (validType === "Payment" && payMethod === "Corporate Account") {
          const reqCorp = corporateAccountId ? String(corporateAccountId).trim() : "";
          const corp = reqCorp ? db.corporateAccounts.find((c) => c.id === reqCorp) : entryCorpId ? db.corporateAccounts.find((c) => c.id === entryCorpId) : void 0;
          if (!corp) {
            throw new Error("Please select an existing Corporate Account for Corporate Account payments.");
          }
          if (corp.status === "Suspended" && reqCorp) {
            throw new Error(`Corporate account ${corp.organizationName} is currently suspended.`);
          }
          entryCorpId = corp.id;
          if (!folio.corporateAccountId) {
            folio.corporateAccountId = corp.id;
            folio.corporateAccountNumber = corp.accountNumber;
            folio.corporateOrganizationName = corp.organizationName;
            const resRec = db.reservations.find((r) => r.id === folio.reservationId);
            if (resRec) {
              resRec.corporateAccountId = corp.id;
              resRec.corporateAccountNumber = corp.accountNumber;
              resRec.corporateOrganizationName = corp.organizationName;
            }
          }
        }
        const terminalPayment = validType === "Payment" ? attachTerminalPayment(db, "Front Desk", payMethod, terminalPayload, amount, nowIso) : void 0;
        const entry = {
          id: `fe_${Date.now()}_${txNum}`,
          folioId: folio.id,
          entryType: validType,
          department: dept,
          salesPoint: "Front Desk",
          description: String(description).trim(),
          amountNgn: amount,
          paymentMethod: payMethod,
          transactionRef: txRef,
          staffId: req.staffUser.id,
          staffName: req.staffUser.name,
          ...terminalPayment ? { terminalPayment } : {},
          createdAt: nowIso
        };
        db.folioEntries.push(entry);
        const updatedFolio = recalculateFolio(db, folio.id);
        if (validType === "Payment" || validType === "Discount") {
          db.ledgerTransactions.unshift({
            id: `ltx_${Date.now()}_${txNum}`,
            txRef,
            dateLagos: todayLagos,
            department: dept,
            salesPoint: "Front Desk",
            txType: validType === "Payment" ? "Revenue" : "Discount",
            paymentMethod: payMethod,
            amountNgn: amount,
            description: `${folio.folioNumber} \xB7 ${entry.description}`,
            folioId: folio.id,
            reservationId: folio.reservationId,
            ...entryCorpId ? { corporateAccountId: entryCorpId } : {},
            staffId: req.staffUser.id,
            staffName: req.staffUser.name,
            ...terminalPayment ? { terminalPayment } : {},
            createdAt: nowIso
          });
        }
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: `Folio ${validType} Posted`,
          department: dept,
          actorName: req.staffUser.name,
          actorRole: req.staffUser.role,
          details: `${folio.folioNumber} (Room ${folio.roomNumber}): ${validType} \u20A6${amount.toLocaleString("en-NG")} \u2014 ${entry.description}`,
          createdAt: nowIso
        });
        return { entry, folio: updatedFolio };
      });
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to post folio entry." });
    }
  });
  router.post("/staff/folios/:id/checkout", requireStaff(["Super Administrator", "Administrator", "Supervisor", "Receptionist"]), async (req, res) => {
    const {
      paymentMethod,
      paymentAmountNgn,
      corporateAccountId,
      terminalPayment: terminalPayload,
      transferToCityLedger
    } = req.body ?? {};
    try {
      const result = await withTransaction((db) => {
        assertSupervisorUnit(req.staffUser, ["Front Desk & Rooms"]);
        const folio = db.folios.find((f) => f.id === req.params.id);
        if (!folio) throw new Error("Guest folio not found.");
        if (folio.status === "Closed") throw new Error("This guest folio is already closed.");
        const unreceivedCharges = (db.pendingFolioCharges || []).filter(
          (c) => c.folioId === folio.id && c.status === "Pending Front Desk Receipt"
        );
        if (unreceivedCharges.length > 0) {
          throw new Error(
            `${unreceivedCharges.length} departmental room charge(s) (${unreceivedCharges.map((c) => c.sourceOrderRef).join(", ")}) are still awaiting Front Desk receipt. Receive or reject them before checkout.`
          );
        }
        recalculateFolio(db, folio.id);
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        const todayLagos = getLagosDateString();
        const settleAmount = Math.max(0, Math.round(Number(paymentAmountNgn || 0)));
        if (settleAmount > 0) {
          const validMethod = paymentMethod === "Cash" || paymentMethod === "POS" || paymentMethod === "Bank Transfer" || paymentMethod === "Corporate Account" || paymentMethod === "Complimentary" ? paymentMethod : "POS";
          const terminalPayment = attachTerminalPayment(
            db,
            "Front Desk",
            validMethod,
            terminalPayload,
            settleAmount,
            nowIso
          );
          const txNum = db.counters.tx++;
          const txRef = `TX-2611-${txNum}`;
          db.folioEntries.push({
            id: `fe_${Date.now()}_${txNum}`,
            folioId: folio.id,
            entryType: "Payment",
            department: "Accommodation",
            salesPoint: "Front Desk",
            description: `Final checkout settlement (${validMethod})`,
            amountNgn: settleAmount,
            paymentMethod: validMethod,
            transactionRef: txRef,
            staffId: req.staffUser.id,
            staffName: req.staffUser.name,
            ...terminalPayment ? { terminalPayment } : {},
            createdAt: nowIso
          });
          let checkoutCorpId = folio.corporateAccountId || null;
          if (validMethod === "Corporate Account") {
            const reqCorp = corporateAccountId ? String(corporateAccountId).trim() : "";
            const corp = reqCorp ? db.corporateAccounts.find((c) => c.id === reqCorp) : checkoutCorpId ? db.corporateAccounts.find((c) => c.id === checkoutCorpId) : void 0;
            if (!corp) {
              throw new Error("Please select an existing Corporate Account for Corporate Account checkout.");
            }
            if (corp.status === "Suspended" && reqCorp) {
              throw new Error(`Corporate account ${corp.organizationName} is currently suspended.`);
            }
            checkoutCorpId = corp.id;
            folio.corporateAccountId = corp.id;
            folio.corporateAccountNumber = corp.accountNumber;
            folio.corporateOrganizationName = corp.organizationName;
            const resRec = db.reservations.find((r) => r.id === folio.reservationId);
            if (resRec) {
              resRec.corporateAccountId = corp.id;
              resRec.corporateAccountNumber = corp.accountNumber;
              resRec.corporateOrganizationName = corp.organizationName;
            }
          }
          db.ledgerTransactions.unshift({
            id: `ltx_${Date.now()}_${txNum}`,
            txRef,
            dateLagos: todayLagos,
            department: "Accommodation",
            salesPoint: "Front Desk",
            txType: "Revenue",
            paymentMethod: validMethod,
            amountNgn: settleAmount,
            description: `Checkout settlement ${folio.folioNumber} (Room ${folio.roomNumber}, ${folio.guestName})`,
            folioId: folio.id,
            reservationId: folio.reservationId,
            ...checkoutCorpId ? { corporateAccountId: checkoutCorpId } : {},
            staffId: req.staffUser.id,
            staffName: req.staffUser.name,
            ...terminalPayment ? { terminalPayment } : {},
            createdAt: nowIso
          });
          recalculateFolio(db, folio.id);
        }
        const allowCityLedgerTransfer = Boolean(transferToCityLedger) && (Boolean(folio.corporateAccountId) || req.staffUser.role === "Super Administrator" || req.staffUser.role === "Administrator" || req.staffUser.role === "Supervisor");
        if (folio.balanceNgn > 0 && !allowCityLedgerTransfer) {
          throw new Error(
            `Outstanding balance of \u20A6${folio.balanceNgn.toLocaleString("en-NG")} remains. Full settlement is required (or transfer to City Ledger for authorized corporate/credit check-out).`
          );
        }
        folio.status = "Closed";
        folio.closedAt = nowIso;
        const reservation = db.reservations.find((r) => r.id === folio.reservationId);
        if (reservation) {
          reservation.status = "Checked Out";
          reservation.checkedOutAt = nowIso;
        }
        const revokedCards = [];
        const revokedLogs = [];
        for (const card of db.rfidCards) {
          if (card.roomId === folio.roomId && (card.status === "Active" || card.status === "Expired")) {
            const isBoundToRoom = card.boundRoomId === folio.roomId;
            card.status = isBoundToRoom ? "Standby" : "Revoked";
            card.lockSyncStatus = "Deactivated";
            card.revokedAt = nowIso;
            card.roomId = null;
            card.roomNumber = null;
            card.reservationId = null;
            card.guestName = null;
            card.expiresAt = null;
            revokedCards.push(card.cardUid);
            const rLog = {
              id: `rlog_${Date.now()}_co_${revokedCards.length}`,
              branchId: folio.branchId || "br_vi",
              cardUid: card.cardUid,
              roomNumber: folio.roomNumber,
              guestName: folio.guestName,
              eventType: "Keycard Revoked",
              staffId: req.staffUser.id,
              staffName: req.staffUser.name,
              staffRole: req.staffUser.role,
              result: "Denied",
              reason: isBoundToRoom ? "Bound room keycard deactivated & returned to Standby on check-out" : "Unbound keycard revoked upon guest check-out",
              scannedAt: nowIso
            };
            db.rfidAccessLogs.unshift(rLog);
            revokedLogs.push(rLog);
          }
        }
        const room = db.rooms.find((r) => r.id === folio.roomId);
        if (room) {
          room.status = "Awaiting Cleaning";
          room.activeReservationId = null;
          room.activeFolioId = null;
          room.activeRfidCardId = null;
          room.notes = `Checked out ${todayLagos} \u2014 awaiting housekeeping`;
        }
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: "Check-Out & RFID Revocation",
          department: "Front Desk",
          actorName: req.staffUser.name,
          actorRole: req.staffUser.role,
          details: `Closed ${folio.folioNumber} (Room ${folio.roomNumber}), revoked RFID [${revokedCards.join(", ") || "None"}], room marked Awaiting Cleaning`,
          createdAt: nowIso
        });
        return { folio, revokedCards, room, revokedLogs };
      });
      for (const rl of result.revokedLogs) {
        broadcastRfidEvent(rl);
      }
      res.json({ folio: result.folio, revokedCards: result.revokedCards, room: result.room });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Checkout failed." });
    }
  });
  router.post(
    "/staff/folio-charges/:id/receive",
    requireStaff(["Super Administrator", "Administrator", "Supervisor", "Receptionist"]),
    async (req, res) => {
      try {
        const result = await withTransaction((db) => {
          assertSupervisorUnit(req.staffUser, ["Front Desk & Rooms"]);
          const pending = (db.pendingFolioCharges || []).find((c) => c.id === req.params.id);
          if (!pending) throw new Error("Pending folio charge record not found.");
          if (pending.status !== "Pending Front Desk Receipt") {
            throw new Error(`This charge has already been ${pending.status.toLowerCase()}.`);
          }
          const folio = db.folios.find((f) => f.id === pending.folioId && f.status === "Open");
          if (!folio) throw new Error("Target guest folio is closed or unavailable.");
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const txNum = db.counters.tx++;
          const txRef = `TX-2611-${txNum}`;
          const entry = {
            id: `fe_${Date.now()}_${txNum}`,
            folioId: folio.id,
            entryType: "Charge",
            department: pending.department,
            salesPoint: pending.salesPoint,
            description: pending.description,
            amountNgn: pending.amountNgn,
            paymentMethod: "Room Charge",
            transactionRef: txRef,
            staffId: pending.submittedByStaffId,
            staffName: `${pending.submittedByName} (Rec: ${req.staffUser.name})`,
            createdAt: nowIso
          };
          db.folioEntries.push(entry);
          const updatedFolio = recalculateFolio(db, folio.id);
          pending.status = "Received & Posted";
          pending.reviewedByStaffId = req.staffUser.id;
          pending.reviewedByName = req.staffUser.name;
          pending.resolvedAt = nowIso;
          if (pending.sourceType === "POS") {
            const ord = db.posOrders.find((o) => o.id === pending.sourceOrderId);
            if (ord) {
              ord.folioChargeStatus = "Posted to Folio";
              if (!ord.settledAt) ord.settledAt = nowIso;
            }
          } else {
            const lnd = db.laundryOrders.find((o) => o.id === pending.sourceOrderId);
            if (lnd) {
              lnd.folioChargeStatus = "Posted to Folio";
            }
          }
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: "Front Desk Received Room Charge",
            department: "Front Desk",
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `Received ${pending.chargeRef} (${pending.sourceOrderRef}) for Room ${pending.roomNumber} \xB7 \u20A6${pending.amountNgn.toLocaleString("en-NG")} posted to ${folio.folioNumber}`,
            createdAt: nowIso
          });
          return { charge: pending, entry, folio: updatedFolio };
        });
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to receive folio charge." });
      }
    }
  );
  router.post(
    "/staff/folio-charges/:id/reject",
    requireStaff(["Super Administrator", "Administrator", "Supervisor", "Receptionist"]),
    async (req, res) => {
      const { reason } = req.body ?? {};
      try {
        const charge = await withTransaction((db) => {
          assertSupervisorUnit(req.staffUser, ["Front Desk & Rooms"]);
          const pending = (db.pendingFolioCharges || []).find((c) => c.id === req.params.id);
          if (!pending) throw new Error("Pending folio charge record not found.");
          if (pending.status !== "Pending Front Desk Receipt") {
            throw new Error(`This charge has already been ${pending.status.toLowerCase()}.`);
          }
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          pending.status = "Rejected";
          pending.reviewedByStaffId = req.staffUser.id;
          pending.reviewedByName = req.staffUser.name;
          pending.rejectionReason = String(reason || "Rejected at Front Desk").trim();
          pending.resolvedAt = nowIso;
          if (pending.sourceType === "POS") {
            const ord = db.posOrders.find((o) => o.id === pending.sourceOrderId);
            if (ord) ord.folioChargeStatus = "Rejected";
          } else {
            const lnd = db.laundryOrders.find((o) => o.id === pending.sourceOrderId);
            if (lnd) lnd.folioChargeStatus = "Rejected";
          }
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: "Front Desk Rejected Room Charge",
            department: "Front Desk",
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `Rejected ${pending.chargeRef} (${pending.sourceOrderRef}) for Room ${pending.roomNumber}: ${pending.rejectionReason}`,
            createdAt: nowIso
          });
          return pending;
        });
        res.json({ charge });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to reject folio charge." });
      }
    }
  );
  router.post("/staff/pos/orders", requireStaff(["Super Administrator", "Administrator", "Supervisor", "Receptionist", "Waiter"]), async (req, res) => {
    const { salesPoint, items, paymentMethod, roomNumber, tableOrRoom, discountNgn, terminalPayment: terminalPayload } = req.body ?? {};
    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: "Order must contain at least one menu item." });
      return;
    }
    try {
      const order = await withTransaction((db) => {
        assertSupervisorUnit(req.staffUser, ["Restaurant & Bar POS", "Front Desk & Rooms"]);
        const sp = salesPoint === "Sky Lounge Bar" || salesPoint === "Pool Bar" ? salesPoint : "Main Restaurant";
        if (req.staffUser.role === "Waiter") {
          const allowedPoints = getWaiterAllowedSalesPoints(req.staffUser);
          if (!allowedPoints.includes(sp)) {
            throw new Error(
              `Your waiter terminal (${getWaiterDepartment(req.staffUser)} Waiter) is restricted to ${allowedPoints.join(" / ")}.`
            );
          }
        }
        const spUnit = sp === "Sky Lounge Bar" ? "Bar" : sp === "Pool Bar" ? "Pool Bar" : "Main Restaurant";
        assertNoBlockingHandover(db, req.staffUser, "POS", [spUnit]);
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        const todayLagos = getLagosDateString();
        const orderNum = db.counters.order++;
        const orderRef = `ORD-${orderNum}`;
        const orderId = `ord_${Date.now()}_${orderNum}`;
        let subtotalNgn = 0;
        const resolvedItems = items.map((reqItem) => {
          const menu = db.menuItems.find((m) => m.id === reqItem.itemId && m.active);
          if (!menu) throw new Error(`Menu item ${reqItem.itemId} is unavailable.`);
          const qty = Math.max(1, Math.round(Number(reqItem.qty || 1)));
          const lineTotalNgn = menu.priceNgn * qty;
          subtotalNgn += lineTotalNgn;
          if (menu.linkedInventoryId && menu.linkedInventoryQty > 0) {
            const inv = db.inventoryItems.find((i) => i.id === menu.linkedInventoryId);
            if (inv) {
              const deduct = menu.linkedInventoryQty * qty;
              const prevDept = inv.departmentStock ?? 0;
              inv.departmentStock = Math.max(0, prevDept - deduct);
              db.inventoryMovements.unshift({
                id: `imv_${Date.now()}_${inv.id}_${Math.random().toString(36).slice(2, 6)}`,
                branchId: inv.branchId || req.staffUser.branchId || "br_vi",
                itemId: inv.id,
                itemName: inv.name,
                department: inv.department,
                location: "Department",
                movementType: "Deduction",
                quantityDelta: -deduct,
                previousStock: prevDept,
                newStock: inv.departmentStock,
                reference: orderRef,
                staffName: req.staffUser.name,
                ...resolveMovementShiftMeta(db, req.staffUser, nowIso, sp),
                createdAt: nowIso
              });
            }
          }
          return {
            itemId: menu.id,
            name: menu.name,
            qty,
            unitPriceNgn: menu.priceNgn,
            lineTotalNgn
          };
        });
        const parsedDiscount = Math.max(0, Math.min(subtotalNgn, Math.round(Number(discountNgn || 0))));
        if (parsedDiscount > subtotalNgn * 0.15 && req.staffUser.role !== "Super Administrator" && req.staffUser.role !== "Administrator") {
          throw new Error("POS discounts over 15% require Administrator or Super Administrator authorization.");
        }
        const totalNgn = subtotalNgn - parsedDiscount;
        const validMethod = paymentMethod === "Cash" || paymentMethod === "POS" || paymentMethod === "Bank Transfer" || paymentMethod === "Room Charge" || paymentMethod === "Corporate Account" || paymentMethod === "Complimentary" ? paymentMethod : "POS";
        const dept = sp === "Sky Lounge Bar" || sp === "Pool Bar" ? "Bar" : "Restaurant";
        let folioId = null;
        let resolvedRoomNumber = null;
        let guestName = "Walk-in Guest";
        let folioChargeStatus;
        if (validMethod === "Room Charge") {
          const room = db.rooms.find((r) => r.roomNumber === String(roomNumber || "").trim());
          if (!room || room.status !== "Occupied" || !room.activeFolioId) {
            throw new Error(`Room ${roomNumber || "?"} does not have an active checked-in Guest Folio for room charges.`);
          }
          const folio = db.folios.find((f) => f.id === room.activeFolioId && f.status === "Open");
          if (!folio) throw new Error("Open Guest Folio not found for selected room.");
          folioId = folio.id;
          resolvedRoomNumber = room.roomNumber;
          guestName = folio.guestName;
          folioChargeStatus = "Pending Front Desk Receipt";
          if (!Array.isArray(db.pendingFolioCharges)) db.pendingFolioCharges = [];
          const fcNum = db.counters.folioCharge++;
          const chargeRef = `FCHG-2611-${String(fcNum).padStart(2, "0")}`;
          db.pendingFolioCharges.unshift({
            id: `fchg_${Date.now()}_${fcNum}`,
            chargeRef,
            sourceType: "POS",
            sourceOrderId: orderId,
            sourceOrderRef: orderRef,
            department: dept,
            salesPoint: sp,
            folioId: folio.id,
            roomNumber: room.roomNumber,
            guestName: folio.guestName,
            description: `POS Order ${orderRef} (${resolvedItems.map((i) => `${i.qty}x ${i.name}`).join(", ")})`,
            items: resolvedItems,
            amountNgn: totalNgn,
            submittedByStaffId: req.staffUser.id,
            submittedByName: req.staffUser.name,
            status: "Pending Front Desk Receipt",
            reviewedByStaffId: null,
            reviewedByName: null,
            rejectionReason: "",
            createdAt: nowIso,
            resolvedAt: null
          });
        }
        let orderTerminalPayment;
        if (validMethod !== "Room Charge") {
          orderTerminalPayment = attachTerminalPayment(
            db,
            sp,
            validMethod,
            terminalPayload,
            totalNgn,
            nowIso
          );
          const txNum = db.counters.tx++;
          db.ledgerTransactions.unshift({
            id: `ltx_${Date.now()}_${txNum}`,
            txRef: `TX-2611-${txNum}`,
            dateLagos: todayLagos,
            department: dept,
            salesPoint: sp,
            txType: "Revenue",
            paymentMethod: validMethod,
            amountNgn: totalNgn,
            description: `POS Order ${orderRef} at ${sp}`,
            folioId: null,
            reservationId: null,
            staffId: req.staffUser.id,
            staffName: req.staffUser.name,
            ...orderTerminalPayment ? { terminalPayment: orderTerminalPayment } : {},
            createdAt: nowIso
          });
        }
        if (parsedDiscount > 0) {
          const txDisc = db.counters.tx++;
          db.ledgerTransactions.unshift({
            id: `ltx_${Date.now()}_${txDisc}`,
            txRef: `TX-2611-${txDisc}`,
            dateLagos: todayLagos,
            department: dept,
            salesPoint: sp,
            txType: "Discount",
            paymentMethod: "N/A",
            amountNgn: parsedDiscount,
            description: `POS Discount on ${orderRef}`,
            folioId,
            reservationId: null,
            staffId: req.staffUser.id,
            staffName: req.staffUser.name,
            createdAt: nowIso
          });
        }
        const newOrder = {
          id: orderId,
          orderRef,
          department: dept,
          salesPoint: sp,
          tableOrRoom: resolvedRoomNumber ? `Room ${resolvedRoomNumber}` : String(tableOrRoom || "Counter").trim(),
          folioId,
          roomNumber: resolvedRoomNumber,
          guestName,
          items: resolvedItems,
          subtotalNgn,
          discountNgn: parsedDiscount,
          totalNgn,
          paymentMethod: validMethod,
          ...orderTerminalPayment ? { terminalPayment: orderTerminalPayment } : {},
          ...folioChargeStatus ? { folioChargeStatus } : {},
          status: "Pending",
          statusHistory: [
            {
              status: "Pending",
              actorStaffId: req.staffUser.id,
              actorName: req.staffUser.name,
              actorRole: req.staffUser.role,
              note: `Order created at ${sp} (${validMethod})`,
              changedAt: nowIso
            }
          ],
          staffId: req.staffUser.id,
          staffName: req.staffUser.name,
          createdAt: nowIso,
          settledAt: validMethod === "Room Charge" ? null : nowIso
        };
        db.posOrders.unshift(newOrder);
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: validMethod === "Room Charge" ? "POS Room Charge Queued for Front Desk" : "POS Order Placed",
          department: dept,
          actorName: req.staffUser.name,
          actorRole: req.staffUser.role,
          details: `${orderRef} at ${sp} \xB7 \u20A6${totalNgn.toLocaleString("en-NG")} (${validMethod})${validMethod === "Room Charge" ? ` \u2014 awaiting Front Desk receipt for Room ${resolvedRoomNumber}` : ""}`,
          createdAt: nowIso
        });
        return newOrder;
      });
      res.status(201).json({ order });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to place POS order." });
    }
  });
  router.patch("/staff/pos/orders/:id/status", requireStaff(["Super Administrator", "Administrator", "Supervisor", "Waiter"]), async (req, res) => {
    const { status, note } = req.body ?? {};
    if (!["Pending", "Preparing", "Served", "Settled", "Cancelled"].includes(status)) {
      res.status(400).json({ error: "Invalid POS order status." });
      return;
    }
    const cleanNote = sanitizePlainText(note || "", 200);
    if (status === "Cancelled" && req.staffUser.role === "Waiter") {
      res.status(403).json({ error: "Waiters cannot cancel orders directly. Request Supervisor or Administrator cancellation." });
      return;
    }
    if (status === "Cancelled" && cleanNote.length < 4) {
      res.status(400).json({ error: "Provide a clear reason (min 4 characters) when cancelling an order." });
      return;
    }
    try {
      const order = await withTransaction((db) => {
        assertSupervisorUnit(req.staffUser, ["Restaurant & Bar POS"]);
        const target = db.posOrders.find((o) => o.id === req.params.id);
        if (!target) throw new Error("Order not found.");
        if (req.staffUser.role === "Waiter") {
          const allowedPoints = getWaiterAllowedSalesPoints(req.staffUser);
          if (!allowedPoints.includes(target.salesPoint)) {
            throw new Error(
              `Your waiter terminal (${getWaiterDepartment(req.staffUser)} Waiter) cannot update ${target.salesPoint} orders.`
            );
          }
        }
        if (target.voidStatus === "Voided") {
          throw new Error("Voided orders cannot change fulfilment status.");
        }
        const spUnit = target.salesPoint === "Sky Lounge Bar" ? "Bar" : target.salesPoint === "Pool Bar" ? "Pool Bar" : "Main Restaurant";
        assertNoBlockingHandover(db, req.staffUser, "POS", [spUnit]);
        const prevStatus = target.status;
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        target.status = status;
        if (status === "Settled" && !target.settledAt) target.settledAt = nowIso;
        if (!Array.isArray(target.statusHistory)) {
          target.statusHistory = [
            {
              status: prevStatus,
              actorStaffId: target.staffId,
              actorName: target.staffName,
              actorRole: "Staff",
              note: "Initial order logged",
              changedAt: target.createdAt
            }
          ];
        }
        target.statusHistory.push({
          status,
          actorStaffId: req.staffUser.id,
          actorName: req.staffUser.name,
          actorRole: req.staffUser.role,
          ...cleanNote ? { note: cleanNote } : {},
          changedAt: nowIso
        });
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          branchId: target.branchId || req.staffUser.branchId || "br_vi",
          action: status === "Cancelled" ? "POS Order Cancelled" : "POS Order Status Updated",
          department: target.department,
          actorName: req.staffUser.name,
          actorRole: req.staffUser.role,
          details: `${target.orderRef} (${target.salesPoint}): ${prevStatus} \u2192 ${status}${cleanNote ? ` \xB7 ${cleanNote}` : ""}`,
          createdAt: nowIso
        });
        recordSecurityAudit(db, {
          actorStaffId: req.staffUser.id,
          actorName: req.staffUser.name,
          actorRole: req.staffUser.role,
          branchId: target.branchId || req.staffUser.branchId || "br_vi",
          action: status === "Cancelled" ? "POS Order Cancelled" : "POS Order Status Updated",
          resourceType: "PosOrder",
          resourceId: target.orderRef,
          summary: `${target.orderRef} status changed ${prevStatus} \u2192 ${status}${cleanNote ? ` (${cleanNote})` : ""}`,
          ipAddress: req.ip
        });
        return target;
      });
      res.json({ order });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to update order status." });
    }
  });
  router.post("/staff/laundry/orders", requireStaff(["Super Administrator", "Administrator", "Supervisor", "Receptionist"]), async (req, res) => {
    if (req.staffUser.role === "Receptionist" && !isLaundryReceptionist(req.staffUser)) {
      res.status(403).json({ error: "Only Laundry Receptionists, Laundry Supervisors, or Administrators may log Laundry Desk dockets." });
      return;
    }
    const {
      items,
      paymentMethod,
      roomNumber,
      guestName,
      customerPhone,
      customerType,
      garmentTagCode,
      discountNgn,
      terminalPayment: terminalPayload
    } = req.body ?? {};
    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: "Add at least one garment/service item to the laundry docket." });
      return;
    }
    try {
      const order = await withTransaction((db) => {
        assertSupervisorUnit(req.staffUser, ["Laundry Desk", "Front Desk & Rooms"]);
        assertNoBlockingHandover(db, req.staffUser, "POS", ["Laundry Desk"]);
        let subtotalNgn = 0;
        const resolvedItems = items.map((reqItem) => {
          const svc = db.laundryServices.find((s) => s.id === reqItem.itemId && s.active !== false);
          if (!svc) throw new Error("Selected laundry service item is unavailable.");
          const qty = Math.max(1, Math.round(Number(reqItem.qty || 1)));
          const lineTotalNgn = svc.priceNgn * qty;
          subtotalNgn += lineTotalNgn;
          return { itemId: svc.id, name: svc.name, qty, unitPriceNgn: svc.priceNgn, lineTotalNgn };
        });
        const parsedDiscount = Math.max(0, Math.min(subtotalNgn, Math.round(Number(discountNgn || 0))));
        if (parsedDiscount > subtotalNgn * 0.15 && req.staffUser.role !== "Super Administrator" && req.staffUser.role !== "Administrator") {
          throw new Error("Laundry discounts over 15% require Administrator or Super Administrator authorization.");
        }
        const totalNgn = subtotalNgn - parsedDiscount;
        const validMethod = paymentMethod === "Cash" || paymentMethod === "POS" || paymentMethod === "Bank Transfer" || paymentMethod === "Room Charge" || paymentMethod === "Corporate Account" || paymentMethod === "Complimentary" ? paymentMethod : "Room Charge";
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        const todayLagos = getLagosDateString();
        const lndNum = db.counters.laundry++;
        const orderRef = `LND-${lndNum}`;
        const orderId = `lnd_${Date.now()}_${lndNum}`;
        let folioId = null;
        let resolvedRoom = null;
        const typedName = String(guestName || "").trim();
        let resolvedGuest = typedName || "Walk-in Guest";
        let folioChargeStatus;
        let laundryTerminalPayment;
        if (validMethod === "Room Charge") {
          const room = db.rooms.find((r) => r.roomNumber === String(roomNumber || "").trim());
          if (!room || room.status !== "Occupied" || !room.activeFolioId) {
            throw new Error(`Room ${roomNumber || "?"} has no active checked-in Guest Folio.`);
          }
          const folio = db.folios.find((f) => f.id === room.activeFolioId && f.status === "Open");
          if (!folio) throw new Error("Open Guest Folio not found.");
          folioId = folio.id;
          resolvedRoom = room.roomNumber;
          resolvedGuest = typedName || folio.guestName;
          folioChargeStatus = "Pending Front Desk Receipt";
          if (!Array.isArray(db.pendingFolioCharges)) db.pendingFolioCharges = [];
          const fcNum = db.counters.folioCharge++;
          db.pendingFolioCharges.unshift({
            id: `fchg_${Date.now()}_${fcNum}`,
            chargeRef: `FCHG-2611-${String(fcNum).padStart(2, "0")}`,
            sourceType: "Laundry",
            sourceOrderId: orderId,
            sourceOrderRef: orderRef,
            department: "Laundry",
            salesPoint: "Laundry Desk",
            folioId: folio.id,
            roomNumber: room.roomNumber,
            guestName: resolvedGuest,
            description: `Laundry ${orderRef} for ${resolvedGuest} (${resolvedItems.map((i) => `${i.qty}x ${i.name}`).join(", ")})`,
            items: resolvedItems,
            amountNgn: totalNgn,
            submittedByStaffId: req.staffUser.id,
            submittedByName: req.staffUser.name,
            status: "Pending Front Desk Receipt",
            reviewedByStaffId: null,
            reviewedByName: null,
            rejectionReason: "",
            createdAt: nowIso,
            resolvedAt: null
          });
        } else {
          laundryTerminalPayment = attachTerminalPayment(
            db,
            "Laundry Desk",
            validMethod,
            terminalPayload,
            totalNgn,
            nowIso
          );
          const txNum = db.counters.tx++;
          db.ledgerTransactions.unshift({
            id: `ltx_${Date.now()}_${txNum}`,
            txRef: `TX-2611-${txNum}`,
            dateLagos: todayLagos,
            department: "Laundry",
            salesPoint: "Laundry Desk",
            txType: "Revenue",
            paymentMethod: validMethod,
            amountNgn: totalNgn,
            description: `Laundry ${orderRef} (${resolvedGuest})`,
            folioId: null,
            reservationId: null,
            staffId: req.staffUser.id,
            staffName: req.staffUser.name,
            ...laundryTerminalPayment ? { terminalPayment: laundryTerminalPayment } : {},
            createdAt: nowIso
          });
        }
        if (parsedDiscount > 0) {
          const txDisc = db.counters.tx++;
          db.ledgerTransactions.unshift({
            id: `ltx_${Date.now()}_${txDisc}`,
            txRef: `TX-2611-${txDisc}`,
            dateLagos: todayLagos,
            department: "Laundry",
            salesPoint: "Laundry Desk",
            txType: "Discount",
            paymentMethod: "N/A",
            amountNgn: parsedDiscount,
            description: `Laundry Discount on ${orderRef}`,
            folioId,
            reservationId: null,
            staffId: req.staffUser.id,
            staffName: req.staffUser.name,
            createdAt: nowIso
          });
        }
        const resolvedCustomerType = customerType === "Outside Customer" || !resolvedRoom && validMethod !== "Room Charge" ? "Outside Customer" : "In-House Guest";
        const created = {
          id: orderId,
          branchId: req.staffUser.branchId || "br_vi",
          orderRef,
          guestName: resolvedGuest,
          ...customerPhone ? { customerPhone: sanitizePlainText(customerPhone, 30) } : {},
          customerType: resolvedCustomerType,
          ...garmentTagCode ? { garmentTagCode: sanitizePlainText(garmentTagCode, 40) } : {},
          roomNumber: resolvedRoom,
          folioId,
          items: resolvedItems,
          subtotalNgn,
          discountNgn: parsedDiscount,
          totalNgn,
          paymentMethod: validMethod,
          ...laundryTerminalPayment ? { terminalPayment: laundryTerminalPayment } : {},
          ...folioChargeStatus ? { folioChargeStatus } : {},
          status: "Received",
          statusHistory: [
            {
              status: "Received",
              actorStaffId: req.staffUser.id,
              actorName: req.staffUser.name,
              actorRole: req.staffUser.role,
              note: `Laundry docket logged (${validMethod})`,
              changedAt: nowIso
            }
          ],
          staffId: req.staffUser.id,
          staffName: req.staffUser.name,
          createdAt: nowIso,
          updatedAt: nowIso
        };
        db.laundryOrders.unshift(created);
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: validMethod === "Room Charge" ? "Laundry Charge Queued for Front Desk" : "Laundry Order Logged",
          department: "Laundry",
          actorName: req.staffUser.name,
          actorRole: req.staffUser.role,
          details: `${orderRef} for ${resolvedGuest} \xB7 \u20A6${totalNgn.toLocaleString("en-NG")} (${validMethod})`,
          createdAt: nowIso
        });
        return created;
      });
      res.status(201).json({ order });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to create laundry order." });
    }
  });
  router.patch("/staff/laundry/orders/:id/status", requireStaff(["Super Administrator", "Administrator", "Supervisor", "Receptionist"]), async (req, res) => {
    if (req.staffUser.role === "Receptionist" && !isLaundryReceptionist(req.staffUser)) {
      res.status(403).json({ error: "Only Laundry Receptionists, Laundry Supervisors, or Administrators may update Laundry Desk dockets." });
      return;
    }
    const { status, note } = req.body ?? {};
    if (!["Received", "Washing", "Ironing", "Ready", "Delivered", "Cancelled"].includes(status)) {
      res.status(400).json({ error: "Invalid laundry status." });
      return;
    }
    if (status === "Cancelled" && req.staffUser.role === "Receptionist") {
      res.status(403).json({ error: "Laundry Receptionists cannot cancel dockets directly. Use Flag Void for Supervisor or Administrator approval." });
      return;
    }
    const cleanNote = sanitizePlainText(note || "", 200);
    if (status === "Cancelled" && cleanNote.length < 4) {
      res.status(400).json({ error: "Provide a clear reason (min 4 characters) when cancelling a laundry docket." });
      return;
    }
    try {
      const order = await withTransaction((db) => {
        assertSupervisorUnit(req.staffUser, ["Laundry Desk", "Front Desk & Rooms"]);
        assertNoBlockingHandover(db, req.staffUser, "POS", ["Laundry Desk"]);
        const target = db.laundryOrders.find((o) => o.id === req.params.id);
        if (!target) throw new Error("Laundry order not found.");
        if (target.voidStatus === "Voided") {
          throw new Error("Voided laundry orders cannot change status.");
        }
        const prevStatus = target.status;
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        target.status = status;
        target.updatedAt = nowIso;
        if (!Array.isArray(target.statusHistory)) {
          target.statusHistory = [
            {
              status: prevStatus,
              actorStaffId: target.staffId,
              actorName: target.staffName,
              actorRole: "Staff",
              note: "Initial docket received",
              changedAt: target.createdAt
            }
          ];
        }
        target.statusHistory.push({
          status,
          actorStaffId: req.staffUser.id,
          actorName: req.staffUser.name,
          actorRole: req.staffUser.role,
          ...cleanNote ? { note: cleanNote } : {},
          changedAt: nowIso
        });
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          branchId: target.branchId || req.staffUser.branchId || "br_vi",
          action: status === "Cancelled" ? "Laundry Order Cancelled" : "Laundry Order Status Updated",
          department: "Laundry",
          actorName: req.staffUser.name,
          actorRole: req.staffUser.role,
          details: `${target.orderRef} (${target.guestName}): ${prevStatus} \u2192 ${status}${cleanNote ? ` \xB7 ${cleanNote}` : ""}`,
          createdAt: nowIso
        });
        recordSecurityAudit(db, {
          actorStaffId: req.staffUser.id,
          actorName: req.staffUser.name,
          actorRole: req.staffUser.role,
          branchId: target.branchId || req.staffUser.branchId || "br_vi",
          action: status === "Cancelled" ? "Laundry Order Cancelled" : "Laundry Order Status Updated",
          resourceType: "LaundryOrder",
          resourceId: target.orderRef,
          summary: `${target.orderRef} status changed ${prevStatus} \u2192 ${status}${cleanNote ? ` (${cleanNote})` : ""}`,
          ipAddress: req.ip
        });
        return target;
      });
      res.json({ order });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to update laundry order." });
    }
  });
  router.post(
    "/staff/inventory/requisitions",
    requireStaff(["Super Administrator", "Administrator", "Supervisor", "Inventory", "Waiter"]),
    async (req, res) => {
      const { itemId, quantityRequested, items, department, notes } = req.body ?? {};
      const rawItems = Array.isArray(items) && items.length > 0 ? items : itemId && quantityRequested ? [{ itemId, quantityRequested }] : [];
      if (rawItems.length === 0) {
        res.status(400).json({ error: "Add at least one inventory item and quantity to your requisition list." });
        return;
      }
      try {
        const requisition = await withTransaction((db) => {
          const viewer = req.staffUser;
          assertNoBlockingHandover(db, viewer, "Inventory");
          const supScope = viewer.role === "Supervisor" ? getSupervisorScope(viewer.supervisorUnit) : null;
          const resolvedLines = rawItems.map((entry) => {
            const item = db.inventoryItems.find((i) => i.id === entry.itemId);
            if (!item) throw new Error(`Inventory item ${entry.itemId} not found.`);
            if (supScope && !supScope.canAccessCentralStoreAll && !supScope.inventoryDepartments.includes(item.department)) {
              throw new Error(
                `Supervisor (${supScope.unit}) cannot requisition items from ${item.department}.`
              );
            }
            const qty = Math.max(1, Math.round(Number(entry.quantityRequested || 0)));
            return {
              itemId: item.id,
              sku: item.sku,
              itemName: item.name,
              unit: item.unit,
              department: item.department,
              quantityRequested: qty,
              unitCostNgn: item.unitCostNgn
            };
          });
          const reqNum = db.counters.req++;
          const reqRef = `REQ-2611-${String(reqNum).padStart(2, "0")}`;
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const primary = resolvedLines[0];
          const reqDept = department || primary.department;
          if (supScope && !supScope.canAccessCentralStoreAll && !supScope.inventoryDepartments.includes(reqDept)) {
            throw new Error(
              `Supervisor (${supScope.unit}) can only submit requisitions for ${supScope.inventoryDepartments.join(" / ")}.`
            );
          }
          const totalQty = resolvedLines.reduce((s, l) => s + l.quantityRequested, 0);
          const estimatedCostNgn = resolvedLines.reduce((s, l) => s + l.quantityRequested * l.unitCostNgn, 0);
          const created = {
            id: `sreq_${Date.now()}_${reqNum}`,
            reqRef,
            itemId: primary.itemId,
            itemName: resolvedLines.length > 1 ? `${primary.itemName} (+${resolvedLines.length - 1} more)` : primary.itemName,
            department: reqDept,
            quantityRequested: totalQty,
            items: resolvedLines.map((l, idx) => ({
              id: `rln_${Date.now()}_${reqNum}_${idx + 1}`,
              itemId: l.itemId,
              sku: l.sku,
              itemName: l.itemName,
              unit: l.unit,
              quantityRequested: l.quantityRequested,
              quantityReleased: 0,
              unitCostNgn: l.unitCostNgn,
              status: "Pending",
              decisionByName: null,
              decisionAt: null
            })),
            estimatedCostNgn,
            requestedByStaffId: req.staffUser.id,
            requestedByName: req.staffUser.name,
            notes: String(notes || "").trim(),
            status: "Pending",
            approvedByName: null,
            createdAt: nowIso,
            resolvedAt: null
          };
          db.stockRequisitions.unshift(created);
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: "Department Requisition Submitted",
            department: reqDept,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `${reqRef} for ${reqDept}: ${resolvedLines.map((l) => `${l.quantityRequested} ${l.unit} ${l.itemName}`).join(", ")} \u2014 awaiting Store release`,
            createdAt: nowIso
          });
          return created;
        });
        res.status(201).json({ requisition });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to submit requisition." });
      }
    }
  );
  router.post(
    "/staff/inventory/requisitions/:id/release",
    requireStaff(["Super Administrator", "Administrator", "Supervisor", "Inventory"]),
    async (req, res) => {
      const { itemIds, lines: requestedReleaseLines } = req.body ?? {};
      try {
        const requisition = await withTransaction((db) => {
          assertSupervisorUnit(req.staffUser, ["Inventory & Store"]);
          assertNoBlockingHandover(db, req.staffUser, "Inventory");
          const sreq = db.stockRequisitions.find((r) => r.id === req.params.id);
          if (!sreq) throw new Error("Stock requisition not found.");
          if (sreq.status === "Released" || sreq.status === "Rejected" || sreq.status === "Fulfilled") {
            throw new Error(`Requisition ${sreq.reqRef} is already ${sreq.status}.`);
          }
          if (!Array.isArray(sreq.items) || sreq.items.length === 0) {
            const matchedInv = db.inventoryItems.find((i) => i.id === sreq.itemId);
            sreq.items = [
              {
                id: `rln_${sreq.id}_1`,
                itemId: sreq.itemId,
                sku: matchedInv?.sku,
                itemName: sreq.itemName,
                unit: matchedInv?.unit || "units",
                quantityRequested: sreq.quantityRequested,
                quantityReleased: 0,
                unitCostNgn: matchedInv?.unitCostNgn || 0,
                status: "Pending",
                decisionByName: null,
                decisionAt: null
              }
            ];
          } else {
            for (let idx = 0; idx < sreq.items.length; idx++) {
              const l = sreq.items[idx];
              if (!l.status) l.status = "Pending";
              if (!l.id) l.id = `rln_${sreq.id}_${idx + 1}`;
            }
          }
          const customQtyMap = /* @__PURE__ */ new Map();
          let targetIds = null;
          if (Array.isArray(requestedReleaseLines) && requestedReleaseLines.length > 0) {
            targetIds = [];
            for (const entry of requestedReleaseLines) {
              if (!entry.itemId) continue;
              targetIds.push(entry.itemId);
              if (entry.quantityToRelease !== void 0) {
                customQtyMap.set(entry.itemId, Math.round(Number(entry.quantityToRelease)));
              }
            }
          } else if (Array.isArray(itemIds) && itemIds.length > 0) {
            targetIds = itemIds.map((x) => String(x));
          }
          const pendingLines = sreq.items.filter((l) => (l.status || "Pending") === "Pending");
          if (pendingLines.length === 0) {
            throw new Error(`No pending items remain on ${sreq.reqRef}.`);
          }
          const linesToRelease = targetIds ? pendingLines.filter((l) => targetIds.includes(l.itemId)) : pendingLines;
          if (linesToRelease.length === 0) {
            throw new Error("Select at least one pending item on the requisition to release.");
          }
          const releasePlans = linesToRelease.map((line) => {
            const inv = db.inventoryItems.find((i) => i.id === line.itemId);
            if (!inv) throw new Error(`Inventory item ${line.itemName} not found.`);
            const qtyToRelease = customQtyMap.has(line.itemId) ? customQtyMap.get(line.itemId) : line.quantityRequested;
            if (qtyToRelease < 1 || qtyToRelease > line.quantityRequested) {
              throw new Error(
                `Release quantity for ${inv.name} must be between 1 and ${line.quantityRequested} ${inv.unit}.`
              );
            }
            if (inv.storeStock < qtyToRelease) {
              throw new Error(
                `Insufficient Central Store stock for ${inv.name}: ${inv.storeStock} ${inv.unit} available, ${qtyToRelease} requested.`
              );
            }
            return { line, inv, qtyToRelease };
          });
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          for (const { line, inv, qtyToRelease } of releasePlans) {
            const prevStore = inv.storeStock;
            const prevDept = inv.departmentStock ?? 0;
            inv.storeStock = prevStore - qtyToRelease;
            inv.currentStock = inv.storeStock;
            inv.departmentStock = prevDept + qtyToRelease;
            line.status = "Released";
            line.quantityReleased = qtyToRelease;
            line.decisionByName = req.staffUser.name;
            line.decisionAt = nowIso;
            db.inventoryMovements.unshift({
              id: `imv_${Date.now()}_rel_${inv.id}`,
              branchId: inv.branchId || sreq.branchId || req.staffUser.branchId || "br_vi",
              itemId: inv.id,
              itemName: inv.name,
              department: sreq.department,
              location: "Central Store",
              movementType: "Store Release",
              quantityDelta: -qtyToRelease,
              previousStock: prevStore,
              newStock: inv.storeStock,
              reference: sreq.reqRef,
              unitCostNgn: inv.unitCostNgn,
              notes: `Released ${qtyToRelease} of ${line.quantityRequested} ${inv.unit} to ${sreq.department}`,
              staffName: req.staffUser.name,
              ...resolveMovementShiftMeta(db, req.staffUser, nowIso, `${sreq.department} (${sreq.requestedByName})`),
              createdAt: nowIso
            });
            db.inventoryMovements.unshift({
              id: `imv_${Date.now()}_dept_${inv.id}`,
              branchId: inv.branchId || sreq.branchId || req.staffUser.branchId || "br_vi",
              itemId: inv.id,
              itemName: inv.name,
              department: sreq.department,
              location: "Department",
              movementType: "Requisition",
              quantityDelta: qtyToRelease,
              previousStock: prevDept,
              newStock: inv.departmentStock,
              reference: sreq.reqRef,
              unitCostNgn: inv.unitCostNgn,
              staffName: req.staffUser.name,
              ...resolveMovementShiftMeta(db, req.staffUser, nowIso, `${sreq.department} (${sreq.requestedByName})`),
              createdAt: nowIso
            });
          }
          const remainingPending = sreq.items.filter((l) => (l.status || "Pending") === "Pending").length;
          const anyReleased = sreq.items.some((l) => l.status === "Released");
          const anyRejected = sreq.items.some((l) => l.status === "Rejected");
          if (remainingPending > 0) {
            sreq.status = anyReleased || anyRejected ? "Partially Released" : "Pending";
            sreq.resolvedAt = null;
          } else if (anyReleased && anyRejected) {
            sreq.status = "Partially Released";
            sreq.resolvedAt = nowIso;
          } else if (anyReleased) {
            sreq.status = "Released";
            sreq.resolvedAt = nowIso;
          } else {
            sreq.status = "Rejected";
            sreq.resolvedAt = nowIso;
          }
          sreq.approvedByName = req.staffUser.name;
          if (remainingPending === 0) {
            const linkedApr = db.approvals.find((a) => a.targetId === sreq.id && a.status === "Pending");
            if (linkedApr) {
              linkedApr.status = anyReleased ? "Approved" : "Rejected";
              linkedApr.reviewedByName = req.staffUser.name;
              linkedApr.resolvedAt = nowIso;
            }
          }
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: "Store Stock Released to Department",
            department: sreq.department,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `Released ${releasePlans.map((p) => `${p.qtyToRelease} ${p.inv.unit} ${p.inv.name}`).join(", ")} (${sreq.reqRef}) from Central Store to ${sreq.department}`,
            createdAt: nowIso
          });
          return sreq;
        });
        res.json({ requisition });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to release requisition." });
      }
    }
  );
  router.post(
    "/staff/inventory/requisitions/:id/reject",
    requireStaff(["Super Administrator", "Administrator", "Supervisor", "Inventory"]),
    async (req, res) => {
      const { reason, itemIds } = req.body ?? {};
      try {
        const requisition = await withTransaction((db) => {
          assertSupervisorUnit(req.staffUser, ["Inventory & Store"]);
          assertNoBlockingHandover(db, req.staffUser, "Inventory");
          const sreq = db.stockRequisitions.find((r) => r.id === req.params.id);
          if (!sreq) throw new Error("Stock requisition not found.");
          if (sreq.status === "Released" || sreq.status === "Rejected" || sreq.status === "Fulfilled") {
            throw new Error(`Requisition ${sreq.reqRef} is already ${sreq.status}.`);
          }
          if (!Array.isArray(sreq.items) || sreq.items.length === 0) {
            const matchedInv = db.inventoryItems.find((i) => i.id === sreq.itemId);
            sreq.items = [
              {
                id: `rln_${sreq.id}_1`,
                itemId: sreq.itemId,
                sku: matchedInv?.sku,
                itemName: sreq.itemName,
                unit: matchedInv?.unit || "units",
                quantityRequested: sreq.quantityRequested,
                quantityReleased: 0,
                unitCostNgn: matchedInv?.unitCostNgn || 0,
                status: "Pending",
                decisionByName: null,
                decisionAt: null
              }
            ];
          } else {
            for (let idx = 0; idx < sreq.items.length; idx++) {
              const l = sreq.items[idx];
              if (!l.status) l.status = "Pending";
              if (!l.id) l.id = `rln_${sreq.id}_${idx + 1}`;
            }
          }
          const targetIds = Array.isArray(itemIds) && itemIds.length > 0 ? itemIds.map((x) => String(x)) : null;
          const pendingLines = sreq.items.filter((l) => (l.status || "Pending") === "Pending");
          const linesToReject = targetIds ? pendingLines.filter((l) => targetIds.includes(l.itemId)) : pendingLines;
          if (linesToReject.length === 0) {
            throw new Error("Select at least one pending item on the requisition to reject.");
          }
          const cleanReason = String(reason || "Declined by Central Store").trim();
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          for (const line of linesToReject) {
            line.status = "Rejected";
            line.quantityReleased = 0;
            line.rejectionReason = cleanReason;
            line.decisionByName = req.staffUser.name;
            line.decisionAt = nowIso;
          }
          const remainingPending = sreq.items.filter((l) => (l.status || "Pending") === "Pending").length;
          const anyReleased = sreq.items.some((l) => l.status === "Released");
          if (remainingPending > 0) {
            sreq.status = anyReleased ? "Partially Released" : "Pending";
            sreq.resolvedAt = null;
          } else if (anyReleased) {
            sreq.status = "Partially Released";
            sreq.resolvedAt = nowIso;
          } else {
            sreq.status = "Rejected";
            sreq.notes = cleanReason;
            sreq.resolvedAt = nowIso;
          }
          sreq.approvedByName = req.staffUser.name;
          if (remainingPending === 0) {
            const linkedApr = db.approvals.find((a) => a.targetId === sreq.id && a.status === "Pending");
            if (linkedApr) {
              linkedApr.status = anyReleased ? "Approved" : "Rejected";
              linkedApr.reviewedByName = req.staffUser.name;
              linkedApr.resolvedAt = nowIso;
            }
          }
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: "Store Requisition Line(s) Rejected",
            department: sreq.department,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `Rejected ${linesToReject.map((l) => l.itemName).join(", ")} on ${sreq.reqRef}: ${cleanReason}`,
            createdAt: nowIso
          });
          return sreq;
        });
        res.json({ requisition });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to reject requisition." });
      }
    }
  );
  router.post(
    "/staff/inventory/restock",
    requireStaff(["Super Administrator", "Administrator", "Supervisor", "Inventory"]),
    async (req, res) => {
      const { itemId, quantity, unitCostNgn, items, supplierName, notes } = req.body ?? {};
      const rawLines = Array.isArray(items) && items.length > 0 ? items : itemId && quantity ? [{ itemId, quantity, unitCostNgn }] : [];
      if (rawLines.length === 0) {
        res.status(400).json({ error: "Add at least one item and positive quantity to the Central Store Goods Receipt." });
        return;
      }
      try {
        const result = await withTransaction((db) => {
          assertSupervisorUnit(req.staffUser, ["Inventory & Store"]);
          assertNoBlockingHandover(db, req.staffUser, "Inventory");
          const resolvedRef = generateNextGrnNumber(db);
          const cleanSupplier = typeof supplierName === "string" && supplierName.trim() ? sanitizePlainText(supplierName, 120) : "Approved Vendor";
          const cleanNotes = typeof notes === "string" && notes.trim() ? sanitizePlainText(notes, 240) : "";
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const todayLagos = getLagosDateString();
          const mergedMap = /* @__PURE__ */ new Map();
          for (const line of rawLines) {
            const qty = Math.round(Number(line.quantity || 0));
            if (!line.itemId || qty <= 0) {
              throw new Error("Each Goods Receipt item requires a valid SKU and positive quantity.");
            }
            const parsedCost = line.unitCostNgn !== void 0 && Number(line.unitCostNgn) > 0 ? Math.round(Number(line.unitCostNgn)) : void 0;
            const existing = mergedMap.get(line.itemId);
            if (existing) {
              existing.quantity += qty;
              if (parsedCost !== void 0) existing.unitCostNgn = parsedCost;
            } else {
              mergedMap.set(line.itemId, { itemId: line.itemId, quantity: qty, unitCostNgn: parsedCost });
            }
          }
          const updatedItems = [];
          const createdMovements = [];
          const grnLines = [];
          const summaryParts = [];
          for (const entry of mergedMap.values()) {
            const target = db.inventoryItems.find((i) => i.id === entry.itemId);
            if (!target) throw new Error(`Inventory item ${entry.itemId} not found.`);
            const prev = target.storeStock ?? target.currentStock ?? 0;
            if (entry.unitCostNgn !== void 0) {
              target.unitCostNgn = entry.unitCostNgn;
            }
            target.storeStock = prev + entry.quantity;
            target.currentStock = target.storeStock;
            const movement = {
              id: `imv_${Date.now()}_${target.id}_${Math.random().toString(36).slice(2, 6)}`,
              branchId: target.branchId || req.staffUser.branchId || "br_vi",
              itemId: target.id,
              itemName: target.name,
              department: target.department,
              location: "Central Store",
              movementType: "Restock",
              quantityDelta: entry.quantity,
              previousStock: prev,
              newStock: target.storeStock,
              reference: resolvedRef,
              supplierName: cleanSupplier,
              unitCostNgn: target.unitCostNgn,
              notes: cleanNotes || void 0,
              staffName: req.staffUser.name,
              ...resolveMovementShiftMeta(db, req.staffUser, nowIso, "Central Store"),
              createdAt: nowIso
            };
            db.inventoryMovements.unshift(movement);
            createdMovements.push(movement);
            updatedItems.push(target);
            grnLines.push({
              itemId: target.id,
              sku: target.sku,
              itemName: target.name,
              department: target.department,
              unit: target.unit,
              quantity: entry.quantity,
              unitCostNgn: target.unitCostNgn,
              lineTotalNgn: entry.quantity * target.unitCostNgn,
              previousStoreStock: prev,
              newStoreStock: target.storeStock
            });
            summaryParts.push(`+${entry.quantity} ${target.unit} ${target.name}`);
          }
          const totalUnits = grnLines.reduce((s, l) => s + l.quantity, 0);
          const totalValueNgn = grnLines.reduce((s, l) => s + l.lineTotalNgn, 0);
          const branchId = updatedItems[0]?.branchId || req.staffUser.branchId || "br_vi";
          if (!Array.isArray(db.goodsReceivedNotes)) db.goodsReceivedNotes = [];
          const grnRecord = {
            id: `grn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            grnNumber: resolvedRef,
            branchId,
            source: "Direct Receipt",
            supplierName: cleanSupplier,
            receivedDate: todayLagos,
            notes: cleanNotes,
            items: grnLines,
            totalUnits,
            totalValueNgn,
            status: "Issued",
            createdByStaffId: req.staffUser.id,
            createdByName: req.staffUser.name,
            createdAt: nowIso,
            voidRequest: null,
            voidResolution: null,
            auditTrail: [
              {
                id: `grna_${Date.now()}`,
                action: "Issued",
                actorStaffId: req.staffUser.id,
                actorName: req.staffUser.name,
                actorRole: req.staffUser.role,
                note: `Issued ${resolvedRef} (${totalUnits} unit(s), \u20A6${totalValueNgn.toLocaleString("en-NG")}) from ${cleanSupplier}`,
                createdAt: nowIso
              }
            ]
          };
          db.goodsReceivedNotes.unshift(grnRecord);
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            branchId,
            action: "Central Store Goods Receipt (GRN)",
            department: "Inventory",
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `${resolvedRef} from ${cleanSupplier}: ${summaryParts.join(", ")}`,
            createdAt: nowIso
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId,
            action: "GRN Issued",
            resourceType: "GoodsReceivedNote",
            resourceId: resolvedRef,
            summary: `Issued ${resolvedRef} (${totalUnits} units, \u20A6${totalValueNgn.toLocaleString("en-NG")}) from ${cleanSupplier}`,
            ipAddress: req.ip
          });
          return {
            reference: resolvedRef,
            grn: grnRecord,
            supplierName: cleanSupplier,
            item: updatedItems[0],
            items: updatedItems,
            movements: createdMovements
          };
        });
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Restock failed." });
      }
    }
  );
  router.post("/staff/expenses", requireStaff(["Super Administrator", "Administrator"]), async (req, res) => {
    const { department, category, description, amountNgn, paymentMethod } = req.body ?? {};
    const amount = Math.round(Number(amountNgn || 0));
    if (!department || !category || !description || amount <= 0) {
      res.status(400).json({ error: "Department, category, description, and positive amount are required." });
      return;
    }
    try {
      const expense = await withTransaction((db) => {
        const expNum = db.counters.expense++;
        const expenseRef = `EXP-2611-${String(expNum).padStart(2, "0")}`;
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        const todayLagos = getLagosDateString();
        const validPay = paymentMethod === "Cash" || paymentMethod === "POS" || paymentMethod === "Bank Transfer" || paymentMethod === "Corporate Account" || paymentMethod === "Complimentary" ? paymentMethod : "Bank Transfer";
        const created = {
          id: `exp_${Date.now()}_${expNum}`,
          expenseRef,
          department,
          category: String(category).trim(),
          description: String(description).trim(),
          amountNgn: amount,
          paymentMethod: validPay,
          recordedByName: req.staffUser.name,
          dateLagos: todayLagos,
          createdAt: nowIso
        };
        db.expenses.unshift(created);
        const txNum = db.counters.tx++;
        db.ledgerTransactions.unshift({
          id: `ltx_${Date.now()}_${txNum}`,
          txRef: `TX-2611-${txNum}`,
          dateLagos: todayLagos,
          department: created.department,
          salesPoint: "Front Desk",
          txType: "Expense",
          paymentMethod: validPay,
          amountNgn: amount,
          description: `${expenseRef} \xB7 ${created.description}`,
          folioId: null,
          reservationId: null,
          staffId: req.staffUser.id,
          staffName: req.staffUser.name,
          createdAt: nowIso
        });
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: "Expense Recorded",
          department: created.department,
          actorName: req.staffUser.name,
          actorRole: req.staffUser.role,
          details: `${expenseRef}: \u20A6${amount.toLocaleString("en-NG")} \u2014 ${created.description}`,
          createdAt: nowIso
        });
        return created;
      });
      res.status(201).json({ expense });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to record expense." });
    }
  });
  router.post("/staff/approvals/:id/resolve", requireStaff(["Super Administrator", "Administrator"]), async (req, res) => {
    const { decision, reviewNotes } = req.body ?? {};
    if (decision !== "Approved" && decision !== "Rejected") {
      res.status(400).json({ error: "Decision must be Approved or Rejected." });
      return;
    }
    try {
      const approval = await withTransaction((db) => {
        const apr = db.approvals.find((a) => a.id === req.params.id);
        if (!apr) throw new Error("Approval request not found.");
        if (apr.status !== "Pending") throw new Error("This approval request has already been resolved.");
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        apr.status = decision;
        apr.reviewedByName = req.staffUser.name;
        apr.reviewNotes = String(reviewNotes || "").trim();
        apr.resolvedAt = nowIso;
        if (decision === "Approved") {
          if (apr.requestType === "Discount") {
            const reservation = db.reservations.find((r) => r.id === apr.targetId);
            if (reservation) {
              reservation.discountNgn = apr.amountNgn;
              reservation.discountReason = apr.description;
              if (reservation.folioId) {
                const txNum = db.counters.tx++;
                db.folioEntries.push({
                  id: `fe_${Date.now()}_${txNum}`,
                  folioId: reservation.folioId,
                  entryType: "Discount",
                  department: "Accommodation",
                  salesPoint: "Front Desk",
                  description: `Approved discount (${apr.reqRef})`,
                  amountNgn: apr.amountNgn,
                  paymentMethod: "N/A",
                  transactionRef: `TX-2611-${txNum}`,
                  staffId: req.staffUser.id,
                  staffName: req.staffUser.name,
                  createdAt: nowIso
                });
                recalculateFolio(db, reservation.folioId);
              }
            }
          } else if (apr.requestType === "Requisition") {
            const sreq = db.stockRequisitions.find((r) => r.id === apr.targetId);
            if (sreq) {
              const lines = Array.isArray(sreq.items) && sreq.items.length > 0 ? sreq.items : [{ itemId: sreq.itemId, itemName: sreq.itemName, unit: "units", quantityRequested: sreq.quantityRequested, unitCostNgn: 0 }];
              for (const line of lines) {
                const inv = db.inventoryItems.find((i) => i.id === line.itemId);
                if (!inv) throw new Error(`Inventory item ${line.itemName} not found.`);
                if (inv.storeStock < line.quantityRequested) {
                  throw new Error(
                    `Insufficient Central Store stock for ${inv.name}: ${inv.storeStock} ${inv.unit} available, ${line.quantityRequested} requested.`
                  );
                }
              }
              for (const line of lines) {
                const inv = db.inventoryItems.find((i) => i.id === line.itemId);
                const prevStore = inv.storeStock;
                const prevDept = inv.departmentStock ?? 0;
                inv.storeStock = prevStore - line.quantityRequested;
                inv.currentStock = inv.storeStock;
                inv.departmentStock = prevDept + line.quantityRequested;
                db.inventoryMovements.unshift({
                  id: `imv_${Date.now()}_rel_${inv.id}`,
                  branchId: inv.branchId || sreq.branchId || req.staffUser.branchId || "br_vi",
                  itemId: inv.id,
                  itemName: inv.name,
                  department: sreq.department,
                  location: "Central Store",
                  movementType: "Store Release",
                  quantityDelta: -line.quantityRequested,
                  previousStock: prevStore,
                  newStock: inv.storeStock,
                  reference: sreq.reqRef,
                  staffName: req.staffUser.name,
                  ...resolveMovementShiftMeta(db, req.staffUser, nowIso, `${sreq.department} (${sreq.requestedByName})`),
                  createdAt: nowIso
                });
                db.inventoryMovements.unshift({
                  id: `imv_${Date.now()}_dept_${inv.id}`,
                  branchId: inv.branchId || sreq.branchId || req.staffUser.branchId || "br_vi",
                  itemId: inv.id,
                  itemName: inv.name,
                  department: sreq.department,
                  location: "Department",
                  movementType: "Requisition",
                  quantityDelta: line.quantityRequested,
                  previousStock: prevDept,
                  newStock: inv.departmentStock,
                  reference: sreq.reqRef,
                  staffName: req.staffUser.name,
                  ...resolveMovementShiftMeta(db, req.staffUser, nowIso, `${sreq.department} (${sreq.requestedByName})`),
                  createdAt: nowIso
                });
              }
              sreq.status = "Released";
              sreq.approvedByName = req.staffUser.name;
              sreq.resolvedAt = nowIso;
            }
          } else if (apr.requestType === "Purchase Commitment") {
            const po = db.purchaseCommitments.find((p) => p.id === apr.targetId);
            if (po) {
              po.status = "Approved";
              po.approvedByName = req.staffUser.name;
            }
          } else if (apr.requestType === "Stay Extension") {
            const [resId, extId] = String(apr.targetId).split(":");
            const reservation = db.reservations.find((r) => r.id === resId);
            const extRec = reservation?.extensions?.find((e) => e.id === extId);
            if (reservation && extRec && extRec.status === "Pending Approval") {
              extRec.status = "Approved & Applied";
              extRec.authorizedByName = req.staffUser.name;
              extRec.resolvedAt = nowIso;
              reservation.checkOutDate = extRec.newCheckOutDate;
              reservation.scheduledCheckOutAt = extRec.newScheduledCheckOutAt;
              reservation.nights += extRec.additionalDays;
              reservation.roomSubtotalNgn += extRec.additionalChargeNgn;
              reservation.extensionStatus = "Extended";
              for (const card of db.rfidCards) {
                if (card.reservationId === reservation.id && (card.status === "Active" || card.status === "Expired")) {
                  card.status = "Active";
                  card.autoExpired = false;
                  card.revokedAt = null;
                  card.expiresAt = extRec.newScheduledCheckOutAt;
                }
              }
              if (reservation.folioId) {
                const txNum = db.counters.tx++;
                db.folioEntries.unshift({
                  id: `fe_${Date.now()}_${txNum}`,
                  branchId: reservation.branchId || "br_vi",
                  folioId: reservation.folioId,
                  entryType: "Charge",
                  department: "Accommodation",
                  salesPoint: "Front Desk",
                  description: `Approved Stay Extension (+${extRec.additionalDays} nights to ${extRec.newCheckOutDate} 2:00 PM WAT)`,
                  amountNgn: extRec.additionalChargeNgn,
                  paymentMethod: "Room Charge",
                  transactionRef: `TX-2611-${txNum}`,
                  staffId: req.staffUser.id,
                  staffName: req.staffUser.name,
                  createdAt: nowIso
                });
                recalculateFolio(db, reservation.folioId);
              }
            }
          }
        } else {
          if (apr.requestType === "Requisition") {
            const sreq = db.stockRequisitions.find((r) => r.id === apr.targetId);
            if (sreq) {
              sreq.status = "Rejected";
              sreq.approvedByName = req.staffUser.name;
              sreq.resolvedAt = nowIso;
            }
          } else if (apr.requestType === "Purchase Commitment") {
            const po = db.purchaseCommitments.find((p) => p.id === apr.targetId);
            if (po) po.status = "Cancelled";
          } else if (apr.requestType === "Stay Extension") {
            const [resId, extId] = String(apr.targetId).split(":");
            const reservation = db.reservations.find((r) => r.id === resId);
            const extRec = reservation?.extensions?.find((e) => e.id === extId);
            if (reservation && extRec) {
              extRec.status = "Rejected";
              extRec.authorizedByName = req.staffUser.name;
              extRec.resolvedAt = nowIso;
              reservation.extensionStatus = "None";
            }
          }
        }
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: `Approval ${decision}`,
          department: apr.department,
          actorName: req.staffUser.name,
          actorRole: req.staffUser.role,
          details: `${apr.reqRef} (${apr.title}) marked ${decision}`,
          createdAt: nowIso
        });
        return apr;
      });
      res.json({ approval });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to resolve approval." });
    }
  });
  router.post("/staff/shifts/open", requireStaff(), async (req, res) => {
    const { salesPoint, notes } = req.body ?? {};
    try {
      const shift = await withTransaction((db) => {
        const shiftDate = getLagosShiftDate();
        const existingOpen = db.shiftReports.find(
          (s) => s.staffId === req.staffUser.id && s.shiftDate === shiftDate && s.status === "Open"
        );
        if (existingOpen) return existingOpen;
        const shNum = db.counters.shift++;
        const sp = salesPoint || req.staffUser.salesPoint || "Front Desk";
        const dept = req.staffUser.department;
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        const matchingTx = db.ledgerTransactions.filter(
          (t) => t.staffId === req.staffUser.id && getLagosShiftDateFromIso(t.createdAt, t.dateLagos) === shiftDate && t.txType === "Revenue" && !t.voided
        );
        const expCash = matchingTx.filter((t) => t.paymentMethod === "Cash").reduce((a, b) => a + b.amountNgn, 0);
        const expPos = matchingTx.filter((t) => t.paymentMethod === "POS").reduce((a, b) => a + b.amountNgn, 0);
        const expTrf = matchingTx.filter((t) => t.paymentMethod === "Bank Transfer").reduce((a, b) => a + b.amountNgn, 0);
        const expCorporate = matchingTx.filter((t) => t.paymentMethod === "Corporate Account").reduce((a, b) => a + b.amountNgn, 0);
        const created = {
          id: `shf_${Date.now()}_${shNum}`,
          shiftRef: `SHF-2611-${String(shNum).padStart(2, "0")}`,
          staffId: req.staffUser.id,
          staffName: req.staffUser.name,
          department: dept,
          salesPoint: sp,
          shiftDate,
          status: "Open",
          expectedCashNgn: expCash,
          expectedPosNgn: expPos,
          expectedTransferNgn: expTrf,
          expectedCorporateNgn: expCorporate,
          declaredCashNgn: 0,
          declaredPosNgn: 0,
          declaredTransferNgn: 0,
          varianceNgn: 0,
          notes: String(notes || `${req.staffUser.role} ${SHIFT_WINDOW_LABEL} opened`).trim(),
          openedAt: nowIso,
          submittedAt: null
        };
        db.shiftReports.unshift(created);
        return created;
      });
      res.status(201).json({ shift });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to open shift." });
    }
  });
  router.post("/staff/shifts/:id/submit", requireStaff(), async (req, res) => {
    const { declaredCashNgn, declaredPosNgn, declaredTransferNgn, notes } = req.body ?? {};
    try {
      const shift = await withTransaction((db) => {
        const target = db.shiftReports.find((s) => s.id === req.params.id);
        if (!target) throw new Error("Shift report not found.");
        if (target.status !== "Open") throw new Error("Shift report has already been submitted.");
        if (target.staffId !== req.staffUser.id && req.staffUser.role !== "Super Administrator" && req.staffUser.role !== "Administrator" && req.staffUser.role !== "Supervisor") {
          throw new Error("You may only submit your own shift report.");
        }
        const matchingTx = db.ledgerTransactions.filter(
          (t) => t.staffId === target.staffId && getLagosShiftDateFromIso(t.createdAt, t.dateLagos) === target.shiftDate && t.txType === "Revenue" && !t.voided
        );
        const expCash = matchingTx.filter((t) => t.paymentMethod === "Cash").reduce((a, b) => a + b.amountNgn, 0);
        const expPos = matchingTx.filter((t) => t.paymentMethod === "POS").reduce((a, b) => a + b.amountNgn, 0);
        const expTrf = matchingTx.filter((t) => t.paymentMethod === "Bank Transfer").reduce((a, b) => a + b.amountNgn, 0);
        const expCorporate = matchingTx.filter((t) => t.paymentMethod === "Corporate Account").reduce((a, b) => a + b.amountNgn, 0);
        target.expectedCashNgn = expCash;
        target.expectedPosNgn = expPos;
        target.expectedTransferNgn = expTrf;
        target.expectedCorporateNgn = expCorporate;
        target.declaredCashNgn = Math.max(0, Math.round(Number(declaredCashNgn || 0)));
        target.declaredPosNgn = Math.max(0, Math.round(Number(declaredPosNgn || 0)));
        target.declaredTransferNgn = Math.max(0, Math.round(Number(declaredTransferNgn || 0)));
        const expectedTotal = expCash + expPos + expTrf;
        const declaredTotal = target.declaredCashNgn + target.declaredPosNgn + target.declaredTransferNgn;
        target.varianceNgn = declaredTotal - expectedTotal;
        target.notes = String(notes || target.notes || "").trim();
        target.status = "Submitted";
        target.submittedAt = (/* @__PURE__ */ new Date()).toISOString();
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: "Shift Report Submitted",
          department: target.department,
          actorName: req.staffUser.name,
          actorRole: req.staffUser.role,
          details: `${target.shiftRef} (${SHIFT_WINDOW_LABEL}) submitted (Declared \u20A6${declaredTotal.toLocaleString("en-NG")}, Variance \u20A6${target.varianceNgn.toLocaleString("en-NG")})`,
          createdAt: target.submittedAt
        });
        return target;
      });
      res.json({ shift });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to submit shift report." });
    }
  });
  router.post(
    "/staff/shifts/:id/reconcile",
    requireStaff(["Super Administrator", "Administrator", "Auditor"]),
    async (req, res) => {
      const { notes } = req.body ?? {};
      try {
        const shift = await withTransaction((db) => {
          const target = db.shiftReports.find((s) => s.id === req.params.id);
          if (!target) throw new Error("Shift report not found.");
          if (target.status === "Open") {
            throw new Error("Cannot audit-reconcile an Open shift before cashier submission.");
          }
          target.status = "Reconciled";
          if (notes && String(notes).trim()) {
            target.notes = `${target.notes ? `${target.notes} \xB7 ` : ""}Audit: ${String(notes).trim()}`;
          }
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: "Shift Audit Reconciled",
            department: target.department,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `${target.shiftRef} verified & marked Reconciled by ${req.staffUser.name} (${req.staffUser.role})`,
            createdAt: nowIso
          });
          return target;
        });
        res.json({ shift });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to reconcile shift." });
      }
    }
  );
  router.post(
    "/staff/shift-logs",
    requireStaff(["Super Administrator", "Administrator", "Supervisor"]),
    async (req, res) => {
      const {
        logDate,
        shiftPeriod,
        unit,
        assignedStaffIds,
        title,
        activities,
        handoverNotes,
        status,
        syncStaffUnit
      } = req.body ?? {};
      if (!VALID_OPERATIONAL_UNITS.includes(unit)) {
        res.status(400).json({ error: "Select a valid operational unit (e.g. Front Desk, Bar)." });
        return;
      }
      if (!String(title || "").trim() || !String(activities || "").trim()) {
        res.status(400).json({ error: "Shift log title and daily activities summary are required." });
        return;
      }
      const staffIds = Array.isArray(assignedStaffIds) ? Array.from(new Set(assignedStaffIds.map((x) => String(x).trim()).filter(Boolean))) : [];
      if (staffIds.length === 0) {
        res.status(400).json({ error: "Assign at least one staff member to this unit shift log." });
        return;
      }
      const resolvedDate = typeof logDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(logDate.trim()) ? logDate.trim() : getLagosShiftDate();
      const resolvedPeriod = String(shiftPeriod || SHIFT_WINDOW_LABEL).trim();
      const validStatuses = ["Active", "Handed Over", "Reviewed"];
      const resolvedStatus = validStatuses.includes(status) ? status : "Active";
      try {
        const shiftLog = await withTransaction((db) => {
          if (req.staffUser.role === "Supervisor") {
            const supScope = getSupervisorScope(req.staffUser.supervisorUnit);
            if (!supScope.operationalUnits.includes(unit)) {
              throw new Error(
                `Supervisor (${supScope.unit}) can only record shift logs for ${supScope.operationalUnits.join(" / ")}.`
              );
            }
          }
          if (!Array.isArray(db.shiftLogs)) db.shiftLogs = [];
          if (typeof db.counters.shiftLog !== "number") db.counters.shiftLog = db.shiftLogs.length + 1;
          const resolvedStaff = staffIds.map((sid) => {
            const member = db.staff.find((s) => s.id === sid);
            if (!member) throw new Error(`Selected staff member (${sid}) was not found.`);
            return member;
          });
          if (syncStaffUnit) {
            for (const member of resolvedStaff) {
              applyStaffUnitAssignment(member, unit, resolvedPeriod);
            }
          }
          const seq = db.counters.shiftLog++;
          const logRef = `SLG-2611-${String(seq).padStart(2, "0")}`;
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const recordedRoleLabel = req.staffUser.role === "Supervisor" && req.staffUser.supervisorUnit ? `Supervisor (${req.staffUser.supervisorUnit})` : req.staffUser.role;
          const created = {
            id: `slg_${Date.now()}_${seq}`,
            logRef,
            logDate: resolvedDate,
            shiftPeriod: resolvedPeriod,
            unit,
            assignedStaffIds: resolvedStaff.map((s) => s.id),
            assignedStaffNames: resolvedStaff.map((s) => s.name),
            title: String(title).trim(),
            activities: String(activities).trim(),
            handoverNotes: String(handoverNotes || "").trim(),
            status: resolvedStatus,
            recordedByStaffId: req.staffUser.id,
            recordedByName: req.staffUser.name,
            recordedByRole: recordedRoleLabel,
            reviewedByName: resolvedStatus === "Reviewed" ? req.staffUser.name : null,
            createdAt: nowIso,
            updatedAt: nowIso
          };
          db.shiftLogs.unshift(created);
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: "Shift Log Recorded",
            department: unit === "Bar" || unit === "Pool Bar" ? "Bar" : unit === "Main Restaurant" ? "Restaurant" : unit === "Laundry Desk" ? "Laundry" : unit === "Housekeeping" ? "Housekeeping" : unit === "Inventory & Store" ? "Inventory" : unit === "Finance & Accounts" ? "Finance" : "Front Desk",
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `${logRef} [${unit} \xB7 ${resolvedDate}] assigned to ${created.assignedStaffNames.join(", ")}: ${created.title}`,
            createdAt: nowIso
          });
          return created;
        });
        res.status(201).json({ shiftLog });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to record shift log." });
      }
    }
  );
  router.patch(
    "/staff/shift-logs/:id",
    requireStaff(["Super Administrator", "Administrator", "Supervisor"]),
    async (req, res) => {
      const {
        logDate,
        shiftPeriod,
        unit,
        assignedStaffIds,
        title,
        activities,
        handoverNotes,
        status,
        syncStaffUnit
      } = req.body ?? {};
      try {
        const shiftLog = await withTransaction((db) => {
          if (!Array.isArray(db.shiftLogs)) db.shiftLogs = [];
          const target = db.shiftLogs.find((l) => l.id === req.params.id);
          if (!target) throw new Error("Shift log entry not found.");
          if (req.staffUser.role === "Supervisor") {
            const supScope = getSupervisorScope(req.staffUser.supervisorUnit);
            if (!supScope.operationalUnits.includes(target.unit)) {
              throw new Error(
                `Supervisor (${supScope.unit}) cannot modify shift logs for ${target.unit}.`
              );
            }
            if (unit !== void 0 && !supScope.operationalUnits.includes(unit)) {
              throw new Error(
                `Supervisor (${supScope.unit}) cannot reassign shift logs to ${unit}.`
              );
            }
          }
          if (unit !== void 0) {
            if (!VALID_OPERATIONAL_UNITS.includes(unit)) {
              throw new Error("Invalid operational unit.");
            }
            target.unit = unit;
          }
          if (logDate !== void 0) {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(String(logDate).trim())) {
              throw new Error("Log date must be in YYYY-MM-DD format.");
            }
            target.logDate = String(logDate).trim();
          }
          if (shiftPeriod !== void 0 && String(shiftPeriod).trim()) {
            target.shiftPeriod = String(shiftPeriod).trim();
          }
          if (Array.isArray(assignedStaffIds)) {
            const ids = Array.from(new Set(assignedStaffIds.map((x) => String(x).trim()).filter(Boolean)));
            if (ids.length === 0) throw new Error("Assign at least one staff member to this shift log.");
            const members = ids.map((sid) => {
              const member = db.staff.find((s) => s.id === sid);
              if (!member) throw new Error(`Staff member (${sid}) not found.`);
              return member;
            });
            target.assignedStaffIds = members.map((m) => m.id);
            target.assignedStaffNames = members.map((m) => m.name);
            if (syncStaffUnit) {
              for (const m of members) {
                applyStaffUnitAssignment(m, target.unit, target.shiftPeriod);
              }
            }
          }
          if (title !== void 0 && String(title).trim()) {
            target.title = String(title).trim();
          }
          if (activities !== void 0 && String(activities).trim()) {
            target.activities = String(activities).trim();
          }
          if (handoverNotes !== void 0) {
            target.handoverNotes = String(handoverNotes).trim();
          }
          if (status !== void 0) {
            if (!["Active", "Handed Over", "Reviewed"].includes(status)) {
              throw new Error("Invalid shift log status.");
            }
            target.status = status;
            if (status === "Reviewed") {
              target.reviewedByName = req.staffUser.name;
            }
          }
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          target.updatedAt = nowIso;
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: "Shift Log Updated",
            department: target.unit === "Bar" || target.unit === "Pool Bar" ? "Bar" : target.unit === "Main Restaurant" ? "Restaurant" : target.unit === "Laundry Desk" ? "Laundry" : target.unit === "Housekeeping" ? "Housekeeping" : target.unit === "Inventory & Store" ? "Inventory" : target.unit === "Finance & Accounts" ? "Finance" : "Front Desk",
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `${target.logRef} (${target.unit}) updated \u2014 Status: ${target.status}, Assigned: ${target.assignedStaffNames.join(", ")}`,
            createdAt: nowIso
          });
          return target;
        });
        res.json({ shiftLog });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to update shift log." });
      }
    }
  );
  router.post(
    "/staff/shift-logs/assign-unit",
    requireStaff(["Super Administrator", "Administrator", "Supervisor"]),
    async (req, res) => {
      const { staffId, unit, shiftAssignment } = req.body ?? {};
      if (!staffId || !VALID_OPERATIONAL_UNITS.includes(unit)) {
        res.status(400).json({ error: "Staff member and a valid operational unit are required." });
        return;
      }
      try {
        const updatedUser = await withTransaction((db) => {
          if (req.staffUser.role === "Supervisor") {
            const supScope = getSupervisorScope(req.staffUser.supervisorUnit);
            if (!supScope.operationalUnits.includes(unit)) {
              throw new Error(
                `Supervisor (${supScope.unit}) can only assign staff to ${supScope.operationalUnits.join(" / ")}.`
              );
            }
          }
          const target = db.staff.find((s) => s.id === staffId);
          if (!target) throw new Error("Staff account not found.");
          if (!target.active) throw new Error("Cannot assign an inactive staff member to a shift unit.");
          applyStaffUnitAssignment(target, unit, shiftAssignment);
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: "Staff Assigned to Unit",
            department: target.department,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `Assigned ${target.name} (${target.staffCode}) to ${unit} \xB7 ${target.shiftAssignment}`,
            createdAt: nowIso
          });
          return sanitizeStaffUser(target);
        });
        res.json({ user: updatedUser });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to assign staff to unit." });
      }
    }
  );
  router.get(
    "/staff/rfid/logs",
    requireStaff(["Super Administrator", "ICT", "Auditor", "Managing Director", "General Manager"]),
    (req, res) => {
      try {
        const snapshot = getManagementSnapshot(req.staffUser);
        const allBranchLogs = snapshot.rfidAccessLogs || [];
        const staffFilter = String(req.query.staff || "").trim().toLowerCase();
        const guestFilter = String(req.query.guest || "").trim().toLowerCase();
        const resultFilter = String(req.query.result || "").trim();
        const eventTypeFilter = String(req.query.eventType || "").trim();
        const roomFilter = String(req.query.roomNumber || "").trim().toLowerCase();
        const qFilter = String(req.query.q || "").trim().toLowerCase();
        const fromRaw = String(req.query.from || "").trim();
        const toRaw = String(req.query.to || "").trim();
        const limitRaw = Number(req.query.limit || 200);
        const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 500) : 200;
        const fromMs = fromRaw ? new Date(fromRaw).getTime() : NaN;
        const toMs = toRaw ? new Date(toRaw).getTime() : NaN;
        const filtered = allBranchLogs.filter((log) => {
          if (staffFilter) {
            const idMatch = (log.staffId || "").toLowerCase() === staffFilter;
            const nameMatch = (log.staffName || "").toLowerCase().includes(staffFilter);
            if (!idMatch && !nameMatch) return false;
          }
          if (guestFilter) {
            if (!(log.guestName || "").toLowerCase().includes(guestFilter)) return false;
          }
          if (resultFilter && resultFilter !== "All" && log.result !== resultFilter) {
            return false;
          }
          if (eventTypeFilter && eventTypeFilter !== "All" && (log.eventType || "Door Scan") !== eventTypeFilter) {
            return false;
          }
          if (roomFilter && !log.roomNumber.toLowerCase().includes(roomFilter)) {
            return false;
          }
          if (qFilter) {
            const hay = [
              log.cardUid,
              log.roomNumber,
              log.guestName || "",
              log.staffName || "",
              log.staffRole || "",
              log.eventType || "Door Scan",
              log.reason || ""
            ].join(" ").toLowerCase();
            if (!hay.includes(qFilter)) return false;
          }
          if (!Number.isNaN(fromMs)) {
            const ts = new Date(log.scannedAt).getTime();
            if (Number.isNaN(ts) || ts < fromMs) return false;
          }
          if (!Number.isNaN(toMs)) {
            const ts = new Date(log.scannedAt).getTime();
            if (Number.isNaN(ts) || ts > toMs) return false;
          }
          return true;
        });
        const sorted = [...filtered].sort(
          (a, b) => new Date(b.scannedAt).getTime() - new Date(a.scannedAt).getTime()
        );
        const staffMap = /* @__PURE__ */ new Map();
        for (const s of snapshot.staffUsers || []) {
          staffMap.set(s.id, { id: s.id, name: s.name, role: s.role });
        }
        for (const log of allBranchLogs) {
          if (log.staffName) {
            const key = log.staffId || log.staffName;
            if (!staffMap.has(key)) {
              staffMap.set(key, {
                id: log.staffId || log.staffName,
                name: log.staffName,
                role: log.staffRole || "Staff"
              });
            }
          }
        }
        const guestSet = /* @__PURE__ */ new Set();
        for (const log of allBranchLogs) {
          if (log.guestName) guestSet.add(log.guestName);
        }
        for (const r of snapshot.reservations || []) {
          if (r.guestName) guestSet.add(r.guestName);
        }
        res.json({
          logs: sorted.slice(0, limit),
          totalCount: sorted.length,
          allCount: allBranchLogs.length,
          staffMembers: Array.from(staffMap.values()).sort((a, b) => a.name.localeCompare(b.name)),
          guests: Array.from(guestSet).sort((a, b) => a.localeCompare(b)),
          serverTime: (/* @__PURE__ */ new Date()).toISOString()
        });
      } catch (err) {
        res.status(403).json({ error: err instanceof Error ? err.message : "Unable to fetch RFID audit logs." });
      }
    }
  );
  router.post("/staff/rfid/bind", requireStaff(["ICT"]), async (req, res) => {
    const { roomId, cardId, cardUid, label } = req.body ?? {};
    if (!roomId) {
      res.status(400).json({ error: "Target room selection is required to bind a keycard." });
      return;
    }
    try {
      const outcome = await withTransaction((db) => {
        const room = db.rooms.find((r) => r.id === roomId);
        if (!room) throw new Error("Selected room not found.");
        const branchId = room.branchId || "br_vi";
        if (branchId !== (req.staffUser.branchId || "br_vi")) {
          throw new Error("ICT can only bind RFID keycards to rooms in their assigned branch.");
        }
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        let targetCard;
        if (cardId) {
          targetCard = db.rfidCards.find((c) => c.id === cardId);
          if (!targetCard) throw new Error("Selected RFID card not found.");
          if ((targetCard.branchId || "br_vi") !== branchId) {
            throw new Error("Selected card belongs to another branch.");
          }
          if (targetCard.status === "Active") {
            throw new Error("Cannot re-bind an Active guest card. Revoke or check out first.");
          }
          if (targetCard.status === "Revoked" || targetCard.status === "Lost") {
            throw new Error(
              `Card ${targetCard.cardUid} is ${targetCard.status}. Explicitly clear/restore it in ICT before binding.`
            );
          }
        } else {
          const cleanUid = sanitizePlainText(String(cardUid || ""), 64).toUpperCase();
          if (!cleanUid || cleanUid.length < 4) {
            throw new Error("Provide a physical Card UID (at least 4 characters) or select an Unassigned card.");
          }
          const dup = db.rfidCards.find((c) => c.cardUid.toUpperCase() === cleanUid);
          if (dup) {
            throw new Error(`Card UID ${cleanUid} is already registered (${dup.status}).`);
          }
          targetCard = {
            id: `rfid_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            branchId,
            cardUid: cleanUid,
            label: sanitizePlainText(String(label || `Room ${room.roomNumber} Primary Keycard`), 80),
            boundRoomId: null,
            boundRoomNumber: null,
            boundByName: null,
            boundAt: null,
            lockSyncStatus: "Standby",
            roomId: null,
            roomNumber: null,
            reservationId: null,
            guestName: null,
            status: "Unassigned",
            expiresAt: null,
            autoExpired: false,
            issuedAt: null,
            revokedAt: null,
            issuedByName: null
          };
          db.rfidCards.push(targetCard);
        }
        for (const c of db.rfidCards) {
          if (c.id !== targetCard.id && c.boundRoomId === room.id && c.status === "Standby") {
            c.boundRoomId = null;
            c.boundRoomNumber = null;
            c.status = "Unassigned";
            c.lockSyncStatus = "Deactivated";
          }
        }
        targetCard.boundRoomId = room.id;
        targetCard.boundRoomNumber = room.roomNumber;
        targetCard.boundByName = req.staffUser.name;
        targetCard.boundAt = nowIso;
        targetCard.label = label ? sanitizePlainText(String(label), 80) : targetCard.label || `Room ${room.roomNumber} Primary Keycard`;
        targetCard.status = "Standby";
        targetCard.lockSyncStatus = "Standby";
        targetCard.roomId = null;
        targetCard.roomNumber = null;
        targetCard.reservationId = null;
        targetCard.guestName = null;
        targetCard.expiresAt = null;
        targetCard.autoExpired = false;
        const rfidLog = {
          id: `rlog_${Date.now()}_bind`,
          branchId,
          cardUid: targetCard.cardUid,
          roomNumber: room.roomNumber,
          guestName: null,
          eventType: "Card Bound to Room",
          staffId: req.staffUser.id,
          staffName: req.staffUser.name,
          staffRole: req.staffUser.role,
          result: "Granted",
          reason: `ICT pre-encoded & permanently bound ${targetCard.cardUid} to Room ${room.roomNumber} (Standby \u2014 ready for verified check-in auto-activation)`,
          scannedAt: nowIso
        };
        db.rfidAccessLogs.unshift(rfidLog);
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: "RFID Card Bound to Room",
          department: "Front Desk",
          actorName: req.staffUser.name,
          actorRole: req.staffUser.role,
          details: `Bound ${targetCard.cardUid} to Room ${room.roomNumber} in Standby`,
          createdAt: nowIso
        });
        return { card: targetCard, rfidLog };
      });
      broadcastRfidEvent(outcome.rfidLog);
      res.status(201).json({ card: outcome.card });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to bind RFID keycard." });
    }
  });
  router.post("/staff/rfid/restore", requireStaff(["ICT"]), async (req, res) => {
    const { cardId, unbind, reason } = req.body ?? {};
    if (!cardId) {
      res.status(400).json({ error: "Card selection is required." });
      return;
    }
    try {
      const outcome = await withTransaction((db) => {
        const target = db.rfidCards.find((c) => c.id === cardId);
        if (!target) throw new Error("RFID card not found.");
        if ((target.branchId || "br_vi") !== (req.staffUser.branchId || "br_vi")) {
          throw new Error("ICT can only clear RFID cards belonging to their assigned branch.");
        }
        if (target.status === "Active") {
          throw new Error("Active cards must be revoked or checked out before clearing.");
        }
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        const prevStatus = target.status;
        if (unbind || !target.boundRoomId) {
          target.boundRoomId = null;
          target.boundRoomNumber = null;
          target.status = "Unassigned";
          target.lockSyncStatus = "Deactivated";
        } else {
          const room = db.rooms.find((r) => r.id === target.boundRoomId);
          target.status = room ? "Standby" : "Unassigned";
          target.lockSyncStatus = room ? "Standby" : "Deactivated";
        }
        target.roomId = null;
        target.roomNumber = null;
        target.reservationId = null;
        target.guestName = null;
        target.expiresAt = null;
        target.autoExpired = false;
        const cleanReason = sanitizePlainText(String(reason || "Physical card recovered & sanitized by ICT"), 160);
        const rfidLog = {
          id: `rlog_${Date.now()}_clr`,
          branchId: target.branchId || "br_vi",
          cardUid: target.cardUid,
          roomNumber: target.boundRoomNumber || "POOL",
          guestName: null,
          eventType: "Card Cleared by ICT",
          staffId: req.staffUser.id,
          staffName: req.staffUser.name,
          staffRole: req.staffUser.role,
          result: "Granted",
          reason: `Cleared from ${prevStatus} \u2192 ${target.status}: ${cleanReason}`,
          scannedAt: nowIso
        };
        db.rfidAccessLogs.unshift(rfidLog);
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: "RFID Card Cleared by ICT",
          department: "Front Desk",
          actorName: req.staffUser.name,
          actorRole: req.staffUser.role,
          details: `${target.cardUid} cleared (${prevStatus} \u2192 ${target.status}): ${cleanReason}`,
          createdAt: nowIso
        });
        return { card: target, rfidLog };
      });
      broadcastRfidEvent(outcome.rfidLog);
      res.json({ card: outcome.card });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to clear RFID keycard." });
    }
  });
  router.post("/staff/rfid/issue", requireStaff(["ICT"]), async (req, res) => {
    const { roomId, cardId } = req.body ?? {};
    if (!roomId) {
      res.status(400).json({ error: "Room selection is required to encode an RFID keycard." });
      return;
    }
    try {
      const outcome = await withTransaction((db) => {
        const room = db.rooms.find((r) => r.id === roomId);
        if (!room || room.status !== "Occupied" || !room.activeReservationId) {
          throw new Error("RFID keycards can only be issued to an Occupied room with an active guest stay.");
        }
        const roomBranch = room.branchId || "br_vi";
        if (roomBranch !== (req.staffUser.branchId || "br_vi")) {
          throw new Error("ICT can only issue RFID keycards for rooms in their assigned branch.");
        }
        const reservation = db.reservations.find((r) => r.id === room.activeReservationId);
        if (!reservation) throw new Error("Active reservation not found.");
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        let targetCard;
        if (cardId) {
          targetCard = db.rfidCards.find(
            (c) => c.id === cardId && (c.branchId || "br_vi") === roomBranch
          );
          if (!targetCard) throw new Error("Selected RFID card not found in this branch.");
          if (targetCard.status === "Revoked" || targetCard.status === "Lost") {
            throw new Error(
              `Card ${targetCard.cardUid} is ${targetCard.status}. Clear/restore it first before issuing.`
            );
          }
          if (targetCard.status === "Active" && targetCard.reservationId !== reservation.id) {
            throw new Error(`Card ${targetCard.cardUid} is Active on Room ${targetCard.roomNumber}.`);
          }
        } else {
          targetCard = db.rfidCards.find(
            (c) => (c.branchId || "br_vi") === roomBranch && c.boundRoomId === room.id && (c.status === "Standby" || c.status === "Expired")
          );
        }
        if (!targetCard) {
          throw new Error(
            `No Standby pre-bound keycard exists for Room ${room.roomNumber}. Use "Pre-Encode & Bind Card to Room" first.`
          );
        }
        for (const existingCard of db.rfidCards) {
          if (existingCard.id !== targetCard.id && existingCard.roomId === room.id && (existingCard.status === "Active" || existingCard.status === "Expired")) {
            existingCard.status = "Revoked";
            existingCard.lockSyncStatus = "Deactivated";
            existingCard.revokedAt = nowIso;
            existingCard.roomId = null;
            existingCard.roomNumber = null;
            existingCard.reservationId = null;
            existingCard.guestName = null;
          }
        }
        targetCard.boundRoomId = room.id;
        targetCard.boundRoomNumber = room.roomNumber;
        targetCard.boundByName = targetCard.boundByName || req.staffUser.name;
        targetCard.boundAt = targetCard.boundAt || nowIso;
        targetCard.roomId = room.id;
        targetCard.roomNumber = room.roomNumber;
        targetCard.reservationId = reservation.id;
        targetCard.guestName = reservation.guestName;
        targetCard.status = "Active";
        targetCard.lockSyncStatus = "Synced";
        targetCard.autoExpired = false;
        targetCard.expiresAt = reservation.scheduledCheckOutAt || buildScheduledCheckOutIso(reservation.checkOutDate);
        targetCard.issuedAt = nowIso;
        targetCard.revokedAt = null;
        targetCard.issuedByName = req.staffUser.name;
        room.activeRfidCardId = targetCard.id;
        const rfidLog = {
          id: `rlog_${Date.now()}_iss`,
          branchId: roomBranch,
          cardUid: targetCard.cardUid,
          roomNumber: room.roomNumber,
          guestName: reservation.guestName,
          eventType: "Keycard Issued",
          staffId: req.staffUser.id,
          staffName: req.staffUser.name,
          staffRole: req.staffUser.role,
          result: "Granted",
          reason: `ICT encoded & activated ${targetCard.cardUid} for Room ${room.roomNumber} (${reservation.guestName})`,
          scannedAt: nowIso
        };
        db.rfidAccessLogs.unshift(rfidLog);
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: "RFID Keycard Encoded",
          department: "Front Desk",
          actorName: req.staffUser.name,
          actorRole: req.staffUser.role,
          details: `Encoded ${targetCard.cardUid} for Room ${room.roomNumber} (${reservation.guestName})`,
          createdAt: nowIso
        });
        return { card: targetCard, rfidLog };
      });
      broadcastRfidEvent(outcome.rfidLog);
      res.json({ card: outcome.card });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to encode RFID keycard." });
    }
  });
  router.post("/staff/rfid/revoke", requireStaff(["ICT"]), async (req, res) => {
    const { cardId, markLost } = req.body ?? {};
    try {
      const outcome = await withTransaction((db) => {
        const target = db.rfidCards.find((c) => c.id === cardId);
        if (!target) throw new Error("RFID card not found.");
        if ((target.branchId || "br_vi") !== (req.staffUser.branchId || "br_vi")) {
          throw new Error("ICT can only revoke RFID keycards belonging to their assigned branch.");
        }
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        const prevRoom = target.roomNumber;
        const prevGuest = target.guestName;
        const prevBranch = target.branchId || "br_vi";
        target.status = markLost ? "Lost" : "Revoked";
        target.lockSyncStatus = "Deactivated";
        target.revokedAt = nowIso;
        if (target.roomId) {
          const room = db.rooms.find((r) => r.id === target.roomId);
          if (room && room.activeRfidCardId === target.id) {
            room.activeRfidCardId = null;
          }
        }
        target.roomId = null;
        target.roomNumber = null;
        target.reservationId = null;
        target.guestName = null;
        const rfidLog = {
          id: `rlog_${Date.now()}_rev`,
          branchId: prevBranch,
          cardUid: target.cardUid,
          roomNumber: prevRoom || "N/A",
          guestName: prevGuest,
          eventType: markLost ? "Marked Lost" : "Keycard Revoked",
          staffId: req.staffUser.id,
          staffName: req.staffUser.name,
          staffRole: req.staffUser.role,
          result: "Denied",
          reason: markLost ? `Keycard flagged lost and deactivated by ${req.staffUser.name}` : `Keycard revoked by ${req.staffUser.name}`,
          scannedAt: nowIso
        };
        db.rfidAccessLogs.unshift(rfidLog);
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: markLost ? "RFID Card Marked Lost" : "RFID Card Revoked",
          department: "Front Desk",
          actorName: req.staffUser.name,
          actorRole: req.staffUser.role,
          details: `${target.cardUid} (Room ${prevRoom || "N/A"}) deactivated`,
          createdAt: nowIso
        });
        return { card: target, rfidLog };
      });
      broadcastRfidEvent(outcome.rfidLog);
      res.json({ card: outcome.card });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to revoke RFID card." });
    }
  });
  router.post("/staff/rfid/scan", requireStaff(["ICT"]), async (req, res) => {
    const { cardUid, roomNumber } = req.body ?? {};
    if (!cardUid || !roomNumber) {
      res.status(400).json({ error: "Card UID and target room number are required." });
      return;
    }
    try {
      const logEntry = await withTransaction((db) => {
        const card = db.rfidCards.find((c) => c.cardUid.toUpperCase() === String(cardUid).trim().toUpperCase());
        const room = db.rooms.find((r) => r.roomNumber === String(roomNumber).trim());
        if (room && (room.branchId || "br_vi") !== (req.staffUser.branchId || "br_vi")) {
          throw new Error("ICT can only test door scans for rooms in their assigned branch.");
        }
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        let granted = false;
        let reason = "Unknown RFID keycard UID";
        let guestName = null;
        if (card) {
          guestName = card.guestName;
          const isExpiredNow = Boolean(card.expiresAt) && new Date(card.expiresAt).getTime() <= Date.now();
          if (card.status === "Active" && isExpiredNow) {
            card.status = "Expired";
            card.autoExpired = true;
            card.lockSyncStatus = "Deactivated";
            card.revokedAt = nowIso;
            reason = `Keycard expired at 2:00 PM checkout cutoff (${card.expiresAt})`;
          } else if (card.status !== "Active") {
            reason = `Keycard status is ${card.status}`;
          } else if (!room || card.roomNumber !== room.roomNumber || card.boundRoomId && card.boundRoomId !== room.id) {
            reason = `Keycard authorized for Room ${card.roomNumber || card.boundRoomNumber || "None"}, not Room ${roomNumber}`;
          } else if (room.status !== "Occupied") {
            reason = `Room ${room.roomNumber} is currently ${room.status}`;
          } else if (!card.reservationId || card.reservationId !== room.activeReservationId) {
            reason = `Keycard reservation mismatch \u2014 card is not bound to the current stay in Room ${room.roomNumber}`;
          } else {
            granted = true;
            reason = "Active bound keycard verified (room, reservation, and expiry valid)";
          }
        }
        const log = {
          id: `rlog_${Date.now()}`,
          branchId: room?.branchId || card?.branchId || req.staffUser.branchId || "br_vi",
          cardUid: String(cardUid).trim().toUpperCase(),
          roomNumber: String(roomNumber).trim(),
          guestName,
          eventType: "Door Scan",
          staffId: req.staffUser.id,
          staffName: req.staffUser.name,
          staffRole: req.staffUser.role,
          result: granted ? "Granted" : "Denied",
          reason,
          scannedAt: nowIso
        };
        db.rfidAccessLogs.unshift(log);
        return log;
      });
      broadcastRfidEvent(logEntry);
      res.json({ log: logEntry });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "RFID scan verification failed." });
    }
  });
  router.post(
    "/staff/audit-findings",
    requireStaff(["Super Administrator", "Administrator", "Auditor"]),
    async (req, res) => {
      const { shiftDate, category, severity, targetRef, department, title, notes, status } = req.body ?? {};
      if (!String(title || "").trim() || !String(notes || "").trim()) {
        res.status(400).json({ error: "Audit finding title and verification notes are required." });
        return;
      }
      const validCats = [
        "Shift Variance",
        "Revenue & Discount",
        "Folio Integrity",
        "Inventory Control",
        "RFID & Access",
        "General Audit"
      ];
      const validSev = ["Low", "Medium", "High"];
      const validStatus = ["Open", "Cleared", "Escalated"];
      try {
        const finding = await withTransaction((db) => {
          if (!Array.isArray(db.auditFindings)) db.auditFindings = [];
          if (typeof db.counters.audit !== "number") db.counters.audit = db.auditFindings.length + 1;
          const seq = db.counters.audit++;
          const auditRef = `AUD-2611-${String(seq).padStart(2, "0")}`;
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const resolvedShiftDate = typeof shiftDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(shiftDate.trim()) ? shiftDate.trim() : getLagosShiftDate();
          const resolvedStatus = validStatus.includes(status) ? status : "Open";
          const resolvedDept = department || "Finance";
          const created = {
            id: `aud_${Date.now()}_${seq}`,
            auditRef,
            shiftDate: resolvedShiftDate,
            category: validCats.includes(category) ? category : "General Audit",
            severity: validSev.includes(severity) ? severity : "Medium",
            targetRef: String(targetRef || "GENERAL").trim(),
            department: resolvedDept,
            title: String(title).trim(),
            notes: String(notes).trim(),
            status: resolvedStatus,
            auditorStaffId: req.staffUser.id,
            auditorName: req.staffUser.name,
            resolvedByName: resolvedStatus === "Cleared" ? req.staffUser.name : null,
            createdAt: nowIso,
            resolvedAt: resolvedStatus === "Cleared" ? nowIso : null
          };
          db.auditFindings.unshift(created);
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: "Audit Finding Logged",
            department: resolvedDept,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `${auditRef} [${created.category} \xB7 ${created.severity}] on ${created.targetRef}: ${created.title}`,
            createdAt: nowIso
          });
          return created;
        });
        res.status(201).json({ finding });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to record audit finding." });
      }
    }
  );
  router.patch(
    "/staff/audit-findings/:id",
    requireStaff(["Super Administrator", "Administrator", "Auditor"]),
    async (req, res) => {
      const { status, notes } = req.body ?? {};
      if (!["Open", "Cleared", "Escalated"].includes(status)) {
        res.status(400).json({ error: "Valid audit status (Open, Cleared, Escalated) is required." });
        return;
      }
      try {
        const finding = await withTransaction((db) => {
          if (!Array.isArray(db.auditFindings)) db.auditFindings = [];
          const target = db.auditFindings.find((f) => f.id === req.params.id);
          if (!target) throw new Error("Audit finding not found.");
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          target.status = status;
          if (notes && String(notes).trim()) {
            target.notes = `${target.notes}
[Update by ${req.staffUser.name}]: ${String(notes).trim()}`;
          }
          if (status === "Cleared") {
            target.resolvedByName = req.staffUser.name;
            target.resolvedAt = nowIso;
          } else {
            target.resolvedByName = null;
            target.resolvedAt = null;
          }
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: `Audit Finding ${status}`,
            department: target.department,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `${target.auditRef} (${target.targetRef}) marked ${status}`,
            createdAt: nowIso
          });
          return target;
        });
        res.json({ finding });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to update audit finding." });
      }
    }
  );
  router.post(
    "/staff/pos-terminals",
    requireStaff(["Super Administrator", "Administrator"]),
    async (req, res) => {
      const { terminalId, label, provider, salesPoint } = req.body ?? {};
      const validProviders = [
        "Paystack Terminal",
        "Moniepoint POS",
        "Opay Business",
        "Zenith NIBSS",
        "GTBank Terminal"
      ];
      const validSalesPoints = [
        "Front Desk",
        "Main Restaurant",
        "Sky Lounge Bar",
        "Pool Bar",
        "Laundry Desk"
      ];
      if (!String(terminalId || "").trim() || !String(label || "").trim() || !validProviders.includes(provider) || !validSalesPoints.includes(salesPoint)) {
        res.status(400).json({ error: "Terminal ID, label, valid provider, and sales point are required." });
        return;
      }
      try {
        const terminal = await withTransaction((db) => {
          if (!Array.isArray(db.posTerminals)) db.posTerminals = [];
          const cleanTid = String(terminalId).trim().toUpperCase();
          if (db.posTerminals.some((t) => t.terminalId.toUpperCase() === cleanTid)) {
            throw new Error(`POS Terminal ${cleanTid} is already registered.`);
          }
          const created = {
            id: `term_${Date.now()}`,
            terminalId: cleanTid,
            label: String(label).trim(),
            provider,
            salesPoint,
            status: "Online",
            settledCountToday: 0,
            settledVolumeTodayNgn: 0,
            lastBatchAt: null
          };
          db.posTerminals.push(created);
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: "POS Terminal Registered",
            department: "Finance",
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `Registered ${created.label} (${created.terminalId} \xB7 ${created.provider}) at ${created.salesPoint}`,
            createdAt: (/* @__PURE__ */ new Date()).toISOString()
          });
          return created;
        });
        res.status(201).json({ terminal });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to register POS terminal." });
      }
    }
  );
  router.patch(
    "/staff/pos-terminals/:id",
    requireStaff(["Super Administrator", "Administrator"]),
    async (req, res) => {
      const { status, label, provider, salesPoint, resetBatch } = req.body ?? {};
      try {
        const terminal = await withTransaction((db) => {
          if (!Array.isArray(db.posTerminals)) db.posTerminals = [];
          const target = db.posTerminals.find((t) => t.id === req.params.id);
          if (!target) throw new Error("POS terminal not found.");
          if (status === "Online" || status === "Maintenance") target.status = status;
          if (label && String(label).trim()) target.label = String(label).trim();
          if (provider) target.provider = provider;
          if (salesPoint) target.salesPoint = salesPoint;
          if (resetBatch) {
            target.settledCountToday = 0;
            target.settledVolumeTodayNgn = 0;
            target.lastBatchAt = (/* @__PURE__ */ new Date()).toISOString();
          }
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: resetBatch ? "POS Terminal Batch Settled" : "POS Terminal Updated",
            department: "Finance",
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `${target.label} (${target.terminalId}) \xB7 Status: ${target.status}${resetBatch ? " \xB7 EOD batch closed" : ""}`,
            createdAt: (/* @__PURE__ */ new Date()).toISOString()
          });
          return target;
        });
        res.json({ terminal });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to update POS terminal." });
      }
    }
  );
  router.post(
    "/staff/catalog/items",
    requireStaff(["Super Administrator", "Administrator"]),
    async (req, res) => {
      const { salesPoint, name, category, priceNgn, linkedInventoryId, linkedInventoryQty, reason } = req.body ?? {};
      const validPoints = ["Main Restaurant", "Sky Lounge Bar", "Pool Bar", "Laundry Desk"];
      if (!validPoints.includes(salesPoint)) {
        res.status(400).json({ error: "Select a valid POS outlet (Main Restaurant, Sky Lounge Bar, Pool Bar, or Laundry Desk)." });
        return;
      }
      const cleanName = String(name || "").trim();
      const parsedPrice = Math.round(Number(priceNgn || 0));
      if (!cleanName || parsedPrice <= 0) {
        res.status(400).json({ error: "Item name and a positive price (NGN) are required." });
        return;
      }
      try {
        const result = await withTransaction((db) => {
          if (!Array.isArray(db.posCatalogLogs)) db.posCatalogLogs = [];
          if (typeof db.counters.catalogLog !== "number") db.counters.catalogLog = db.posCatalogLogs.length + 1;
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const seq = db.counters.catalogLog++;
          const logRef = `CAT-2611-${String(seq).padStart(2, "0")}`;
          const cleanReason = String(reason || `Added new item to ${salesPoint}`).trim();
          if (salesPoint === "Laundry Desk") {
            const validCats = ["Wash & Fold", "Dry Clean", "Express Press"];
            const resolvedCat = validCats.includes(category) ? category : "Wash & Fold";
            const newSvc = {
              id: `lnd_svc_${Date.now()}`,
              name: cleanName,
              category: resolvedCat,
              priceNgn: parsedPrice,
              active: true
            };
            db.laundryServices.push(newSvc);
            const log = {
              id: `clog_${Date.now()}_${seq}`,
              logRef,
              action: "Added",
              salesPoint: "Laundry Desk",
              department: "Laundry",
              itemId: newSvc.id,
              itemName: newSvc.name,
              category: resolvedCat,
              priceNgn: parsedPrice,
              reason: cleanReason,
              actorStaffId: req.staffUser.id,
              actorName: req.staffUser.name,
              actorRole: req.staffUser.role,
              createdAt: nowIso
            };
            db.posCatalogLogs.unshift(log);
            db.activityLogs.unshift({
              id: `act_${Date.now()}`,
              action: "POS Catalog Item Added",
              department: "Laundry",
              actorName: req.staffUser.name,
              actorRole: req.staffUser.role,
              details: `Added "${newSvc.name}" (\u20A6${parsedPrice.toLocaleString("en-NG")}) to Laundry Desk`,
              createdAt: nowIso
            });
            return { item: newSvc, log };
          } else {
            const dept = salesPoint === "Sky Lounge Bar" || salesPoint === "Pool Bar" ? "Bar" : "Restaurant";
            const resolvedCat = String(category || (dept === "Bar" ? "Cocktails" : "Mains")).trim();
            const newMenu = {
              id: `mnu_${Date.now()}`,
              name: cleanName,
              department: dept,
              salesPoint,
              category: resolvedCat,
              priceNgn: parsedPrice,
              active: true,
              linkedInventoryId: linkedInventoryId ? String(linkedInventoryId) : null,
              linkedInventoryQty: linkedInventoryId ? Math.max(1, Number(linkedInventoryQty || 1)) : 0
            };
            db.menuItems.push(newMenu);
            const log = {
              id: `clog_${Date.now()}_${seq}`,
              logRef,
              action: "Added",
              salesPoint,
              department: dept,
              itemId: newMenu.id,
              itemName: newMenu.name,
              category: resolvedCat,
              priceNgn: parsedPrice,
              reason: cleanReason,
              actorStaffId: req.staffUser.id,
              actorName: req.staffUser.name,
              actorRole: req.staffUser.role,
              createdAt: nowIso
            };
            db.posCatalogLogs.unshift(log);
            db.activityLogs.unshift({
              id: `act_${Date.now()}`,
              action: "POS Catalog Item Added",
              department: dept,
              actorName: req.staffUser.name,
              actorRole: req.staffUser.role,
              details: `Added "${newMenu.name}" (\u20A6${parsedPrice.toLocaleString("en-NG")}) to ${salesPoint}`,
              createdAt: nowIso
            });
            return { item: newMenu, log };
          }
        });
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to add POS item." });
      }
    }
  );
  router.post(
    "/staff/catalog/items/:id/remove",
    requireStaff(["Super Administrator", "Administrator"]),
    async (req, res) => {
      const { reason } = req.body ?? {};
      const cleanReason = String(reason || "").trim();
      if (cleanReason.length < 3) {
        res.status(400).json({ error: "A clear reason is mandatory before removing an item from a Point of Sale." });
        return;
      }
      try {
        const result = await withTransaction((db) => {
          if (!Array.isArray(db.posCatalogLogs)) db.posCatalogLogs = [];
          if (typeof db.counters.catalogLog !== "number") db.counters.catalogLog = db.posCatalogLogs.length + 1;
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const seq = db.counters.catalogLog++;
          const logRef = `CAT-2611-${String(seq).padStart(2, "0")}`;
          const menu = db.menuItems.find((m) => m.id === req.params.id);
          if (menu) {
            if (!menu.active) throw new Error(`${menu.name} is already removed from ${menu.salesPoint}.`);
            menu.active = false;
            const log = {
              id: `clog_${Date.now()}_${seq}`,
              logRef,
              action: "Removed",
              salesPoint: menu.salesPoint,
              department: menu.department,
              itemId: menu.id,
              itemName: menu.name,
              category: menu.category,
              priceNgn: menu.priceNgn,
              reason: cleanReason,
              actorStaffId: req.staffUser.id,
              actorName: req.staffUser.name,
              actorRole: req.staffUser.role,
              createdAt: nowIso
            };
            db.posCatalogLogs.unshift(log);
            db.activityLogs.unshift({
              id: `act_${Date.now()}`,
              action: "POS Catalog Item Removed",
              department: menu.department,
              actorName: req.staffUser.name,
              actorRole: req.staffUser.role,
              details: `Removed "${menu.name}" from ${menu.salesPoint} \xB7 Reason: ${cleanReason}`,
              createdAt: nowIso
            });
            return { item: menu, log };
          }
          const svc = db.laundryServices.find((s) => s.id === req.params.id);
          if (svc) {
            if (svc.active === false) throw new Error(`${svc.name} is already removed from Laundry Desk.`);
            svc.active = false;
            const log = {
              id: `clog_${Date.now()}_${seq}`,
              logRef,
              action: "Removed",
              salesPoint: "Laundry Desk",
              department: "Laundry",
              itemId: svc.id,
              itemName: svc.name,
              category: svc.category,
              priceNgn: svc.priceNgn,
              reason: cleanReason,
              actorStaffId: req.staffUser.id,
              actorName: req.staffUser.name,
              actorRole: req.staffUser.role,
              createdAt: nowIso
            };
            db.posCatalogLogs.unshift(log);
            db.activityLogs.unshift({
              id: `act_${Date.now()}`,
              action: "POS Catalog Item Removed",
              department: "Laundry",
              actorName: req.staffUser.name,
              actorRole: req.staffUser.role,
              details: `Removed "${svc.name}" from Laundry Desk \xB7 Reason: ${cleanReason}`,
              createdAt: nowIso
            });
            return { item: svc, log };
          }
          throw new Error("POS catalog item not found.");
        });
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to remove POS item." });
      }
    }
  );
  router.post(
    "/staff/catalog/items/:id/restore",
    requireStaff(["Super Administrator", "Administrator"]),
    async (req, res) => {
      const { reason } = req.body ?? {};
      const cleanReason = String(reason || "Restored to active POS catalog").trim();
      try {
        const result = await withTransaction((db) => {
          if (!Array.isArray(db.posCatalogLogs)) db.posCatalogLogs = [];
          if (typeof db.counters.catalogLog !== "number") db.counters.catalogLog = db.posCatalogLogs.length + 1;
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const seq = db.counters.catalogLog++;
          const logRef = `CAT-2611-${String(seq).padStart(2, "0")}`;
          const menu = db.menuItems.find((m) => m.id === req.params.id);
          if (menu) {
            menu.active = true;
            const log = {
              id: `clog_${Date.now()}_${seq}`,
              logRef,
              action: "Restored",
              salesPoint: menu.salesPoint,
              department: menu.department,
              itemId: menu.id,
              itemName: menu.name,
              category: menu.category,
              priceNgn: menu.priceNgn,
              reason: cleanReason,
              actorStaffId: req.staffUser.id,
              actorName: req.staffUser.name,
              actorRole: req.staffUser.role,
              createdAt: nowIso
            };
            db.posCatalogLogs.unshift(log);
            return { item: menu, log };
          }
          const svc = db.laundryServices.find((s) => s.id === req.params.id);
          if (svc) {
            svc.active = true;
            const log = {
              id: `clog_${Date.now()}_${seq}`,
              logRef,
              action: "Restored",
              salesPoint: "Laundry Desk",
              department: "Laundry",
              itemId: svc.id,
              itemName: svc.name,
              category: svc.category,
              priceNgn: svc.priceNgn,
              reason: cleanReason,
              actorStaffId: req.staffUser.id,
              actorName: req.staffUser.name,
              actorRole: req.staffUser.role,
              createdAt: nowIso
            };
            db.posCatalogLogs.unshift(log);
            return { item: svc, log };
          }
          throw new Error("POS catalog item not found.");
        });
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to restore POS item." });
      }
    }
  );
  const SALE_VOID_SOURCES = /* @__PURE__ */ new Set(["POS", "Laundry", "Front Desk"]);
  const NON_SALE_VOID_SOURCES = /* @__PURE__ */ new Set([
    "Inventory",
    "Maintenance Store",
    "Housekeeping Inventory",
    "Fuel Ledger"
  ]);
  router.post(
    "/staff/void-requests",
    requireStaff([
      "Super Administrator",
      "Administrator",
      "Managing Director",
      "General Manager",
      "Operations Manager",
      "Supervisor",
      "Receptionist",
      "Waiter",
      "Inventory",
      "Cost Control",
      "Auditor",
      "ICT"
    ]),
    async (req, res) => {
      const { sourceType, sourceId, flagReason } = req.body ?? {};
      const cleanReason = String(flagReason || "").trim();
      if (cleanReason.length < 4) {
        res.status(400).json({ error: "Provide a clear reason (at least 4 characters) before flagging for void." });
        return;
      }
      const isSaleSource = SALE_VOID_SOURCES.has(sourceType);
      const isNonSaleSource = NON_SALE_VOID_SOURCES.has(sourceType);
      if (!isSaleSource && !isNonSaleSource || !sourceId) {
        res.status(400).json({
          error: "Valid sourceType (POS, Laundry, Front Desk, Inventory, Maintenance Store, Housekeeping Inventory, Fuel Ledger) and sourceId are required."
        });
        return;
      }
      if (isSaleSource && req.staffUser.role === "Receptionist") {
        if (isLaundryReceptionist(req.staffUser) && sourceType !== "Laundry") {
          res.status(403).json({ error: "Laundry Receptionist may only flag Laundry Desk dockets for voiding." });
          return;
        }
        if (!isLaundryReceptionist(req.staffUser) && sourceType !== "Front Desk") {
          res.status(403).json({ error: "Front Desk Receptionist may only flag Front Desk folio transactions for voiding." });
          return;
        }
      }
      if (isSaleSource && req.staffUser.role === "Waiter" && sourceType !== "POS") {
        res.status(403).json({ error: "Waiters may only flag POS orders from their assigned outlet for voiding." });
        return;
      }
      try {
        const voidRequest = await withTransaction((db) => {
          if (!Array.isArray(db.voidRequests)) db.voidRequests = [];
          if (typeof db.counters.voidReq !== "number") db.counters.voidReq = db.voidRequests.length + 1;
          const existing = db.voidRequests.find(
            (v) => v.sourceType === sourceType && v.sourceId === sourceId && v.status === "Pending Void"
          );
          if (existing) {
            throw new Error(`Record ${existing.sourceRef} is already flagged for void (${existing.voidRef}).`);
          }
          let sourceRef = "";
          let department = "Restaurant";
          let salesPoint = "Main Restaurant";
          let amountNgn = 0;
          let paymentMethod = "Cash";
          if (sourceType === "POS") {
            const ord = db.posOrders.find((o) => o.id === sourceId);
            if (!ord) throw new Error("POS order not found.");
            if (req.staffUser.role === "Waiter") {
              const allowedPoints = getWaiterAllowedSalesPoints(req.staffUser);
              if (!allowedPoints.includes(ord.salesPoint)) {
                throw new Error(
                  `Your waiter terminal (${getWaiterDepartment(req.staffUser)} Waiter) cannot flag ${ord.salesPoint} orders for void.`
                );
              }
            }
            if (ord.voidStatus === "Voided") throw new Error(`${ord.orderRef} has already been voided.`);
            ord.voidStatus = "Flagged for Void";
            ord.voidReason = cleanReason;
            sourceRef = ord.orderRef;
            department = ord.department;
            salesPoint = ord.salesPoint;
            amountNgn = ord.totalNgn;
            paymentMethod = ord.paymentMethod;
          } else if (sourceType === "Laundry") {
            const lnd = db.laundryOrders.find((o) => o.id === sourceId);
            if (!lnd) throw new Error("Laundry order not found.");
            if (lnd.voidStatus === "Voided") throw new Error(`${lnd.orderRef} has already been voided.`);
            lnd.voidStatus = "Flagged for Void";
            lnd.voidReason = cleanReason;
            sourceRef = lnd.orderRef;
            department = "Laundry";
            salesPoint = "Laundry Desk";
            amountNgn = lnd.totalNgn;
            paymentMethod = lnd.paymentMethod;
          } else if (sourceType === "Front Desk") {
            const fe = db.folioEntries.find((e) => e.id === sourceId);
            if (!fe) throw new Error("Front Desk folio entry not found.");
            if (fe.voidStatus === "Voided") throw new Error(`${fe.transactionRef} has already been voided.`);
            fe.voidStatus = "Flagged for Void";
            fe.voidReason = cleanReason;
            sourceRef = fe.transactionRef;
            department = fe.department;
            salesPoint = fe.salesPoint;
            amountNgn = fe.amountNgn;
            paymentMethod = fe.paymentMethod;
          } else if (sourceType === "Inventory") {
            const inv = db.inventoryItems.find((i) => i.id === sourceId);
            if (!inv) throw new Error("Inventory item not found.");
            if (inv.voidStatus === "Voided") throw new Error(`${inv.sku} (${inv.name}) has already been voided by Audit.`);
            inv.voidStatus = "Flagged for Void";
            inv.voidReason = cleanReason;
            sourceRef = `${inv.sku} \xB7 ${inv.name}`;
            department = inv.department;
            salesPoint = "Central Store";
            amountNgn = Math.round(((inv.storeStock ?? inv.currentStock ?? 0) + (inv.departmentStock ?? 0)) * (inv.unitCostNgn || 0));
            paymentMethod = "Cash";
          } else if (sourceType === "Maintenance Store") {
            const mItem = (db.maintenanceStoreItems || []).find((i) => i.id === sourceId);
            if (!mItem) throw new Error("Maintenance store item not found.");
            if (mItem.voidStatus === "Voided") throw new Error(`${mItem.sku} (${mItem.name}) has already been voided by Audit.`);
            mItem.voidStatus = "Flagged for Void";
            mItem.voidReason = cleanReason;
            sourceRef = `${mItem.sku} \xB7 ${mItem.name}`;
            department = "Maintenance";
            salesPoint = "Central Store";
            amountNgn = Math.round((mItem.currentStock || 0) * (mItem.unitCostNgn || 0));
            paymentMethod = "Cash";
          } else if (sourceType === "Housekeeping Inventory") {
            const hkItem = (db.housekeepingInventoryItems || []).find((i) => i.id === sourceId);
            if (!hkItem) throw new Error("Housekeeping inventory item not found.");
            if (hkItem.voidStatus === "Voided") throw new Error(`${hkItem.code} (${hkItem.name}) has already been voided by Audit.`);
            hkItem.voidStatus = "Flagged for Void";
            hkItem.voidReason = cleanReason;
            sourceRef = `${hkItem.code} \xB7 ${hkItem.name}`;
            department = "Housekeeping";
            salesPoint = "Central Store";
            amountNgn = Math.round((hkItem.totalStock || 0) * (hkItem.unitValueNgn || 0));
            paymentMethod = "Cash";
          } else {
            const fuel = (db.fuelLedger || []).find((f) => f.id === sourceId);
            if (!fuel) throw new Error("Fuel ledger entry not found.");
            if (fuel.voidStatus === "Voided") throw new Error(`${fuel.entryRef} has already been voided by Audit.`);
            fuel.voidStatus = "Flagged for Void";
            fuel.voidReason = cleanReason;
            sourceRef = fuel.entryRef;
            department = "Maintenance";
            salesPoint = "Central Store";
            amountNgn = Math.round(fuel.totalCostNgn || 0);
            paymentMethod = "Cash";
          }
          const seq = db.counters.voidReq++;
          const voidRef = `VOID-2611-${String(seq).padStart(2, "0")}`;
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const voidScope = isSaleSource ? "Sale" : "Non-Sale";
          const approvalAuthority = isSaleSource ? "Accountant (Finance Void)" : "Auditor (Audit Void)";
          const created = {
            id: `vrd_${Date.now()}_${seq}`,
            branchId: req.staffUser.branchId || "br_vi",
            voidRef,
            sourceType,
            voidScope,
            approvalAuthority,
            sourceId: String(sourceId),
            sourceRef,
            department,
            salesPoint,
            amountNgn,
            paymentMethod,
            flagReason: cleanReason,
            flaggedByStaffId: req.staffUser.id,
            flaggedByName: req.staffUser.name,
            flaggedByRole: req.staffUser.role,
            status: "Pending Void",
            adminNote: "",
            reviewedByStaffId: null,
            reviewedByName: null,
            reviewedByRole: null,
            createdAt: nowIso,
            resolvedAt: null
          };
          db.voidRequests.unshift(created);
          pushStaffNotification(db, {
            branchId: created.branchId || "br_vi",
            category: isSaleSource ? "Finance" : "Inventory",
            title: isSaleSource ? `Finance Void Requested (${voidRef})` : `Audit Void Requested (${voidRef})`,
            message: `${req.staffUser.name} flagged ${sourceType} ${sourceRef} for ${approvalAuthority}: "${cleanReason}".`,
            targetRoles: ["Administrator", "Auditor"],
            targetTab: isSaleSource ? "pos_governance" : "audit",
            resourceType: "VoidRequest",
            resourceId: voidRef
          });
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            branchId: created.branchId || "br_vi",
            action: isSaleSource ? "Sale Flagged for Finance Void" : "Non-Sale Flagged for Audit Void",
            department,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `${voidRef} flagged ${sourceType} ${sourceRef} (${salesPoint} \xB7 \u20A6${amountNgn.toLocaleString("en-NG")}) [${approvalAuthority}] \u2014 Reason: ${cleanReason}`,
            createdAt: nowIso
          });
          return created;
        });
        res.status(201).json({ voidRequest });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to flag record for void." });
      }
    }
  );
  router.post(
    "/staff/void-requests/:id/resolve",
    requireStaff(["Administrator", "Super Administrator", "Auditor"]),
    async (req, res) => {
      const { decision, adminNote } = req.body ?? {};
      if (decision !== "Voided" && decision !== "Rejected") {
        res.status(400).json({ error: "Decision must be Voided or Rejected." });
        return;
      }
      try {
        const actor = req.staffUser;
        const resolved = await withTransaction((db) => {
          if (!Array.isArray(db.voidRequests)) db.voidRequests = [];
          const vr = db.voidRequests.find((v) => v.id === req.params.id);
          if (!vr) throw new Error("Void request not found.");
          if (vr.status !== "Pending Void") {
            throw new Error(`Void request ${vr.voidRef} has already been ${vr.status.toLowerCase()}.`);
          }
          if (!vr.flagReason || vr.flagReason.trim().length < 3) {
            throw new Error("Cannot void a record without a mandatory flag reason.");
          }
          const isSaleSource = SALE_VOID_SOURCES.has(vr.sourceType);
          if (isSaleSource && actor.role !== "Administrator" && actor.role !== "Super Administrator") {
            const err = new Error("Sales voiding (Finance Void) is restricted to the Accountant (Administrator).");
            err.statusCode = 403;
            throw err;
          }
          if (!isSaleSource && actor.role !== "Auditor") {
            const err = new Error("Non-sale voiding (Audit Void) is restricted exclusively to the Auditor.");
            err.statusCode = 403;
            throw err;
          }
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const todayLagos = getLagosDateString();
          const cleanNote = String(adminNote || "").trim();
          if (decision === "Rejected" && cleanNote.length < 3) {
            throw new Error("Provide a brief note/reason when rejecting a void request.");
          }
          vr.status = decision;
          vr.adminNote = cleanNote;
          vr.reviewedByStaffId = actor.id;
          vr.reviewedByName = actor.name;
          vr.reviewedByRole = actor.role;
          vr.resolvedAt = nowIso;
          if (decision === "Rejected") {
            if (vr.sourceType === "POS") {
              const ord = db.posOrders.find((o) => o.id === vr.sourceId);
              if (ord) {
                ord.voidStatus = "None";
                ord.voidReason = void 0;
              }
            } else if (vr.sourceType === "Laundry") {
              const lnd = db.laundryOrders.find((o) => o.id === vr.sourceId);
              if (lnd) {
                lnd.voidStatus = "None";
                lnd.voidReason = void 0;
              }
            } else if (vr.sourceType === "Front Desk") {
              const fe = db.folioEntries.find((e) => e.id === vr.sourceId);
              if (fe) {
                fe.voidStatus = "None";
                fe.voidReason = void 0;
              }
            } else if (vr.sourceType === "Inventory") {
              const inv = db.inventoryItems.find((i) => i.id === vr.sourceId);
              if (inv) {
                inv.voidStatus = "None";
                inv.voidReason = void 0;
              }
            } else if (vr.sourceType === "Maintenance Store") {
              const mItem = (db.maintenanceStoreItems || []).find((i) => i.id === vr.sourceId);
              if (mItem) {
                mItem.voidStatus = "None";
                mItem.voidReason = void 0;
              }
            } else if (vr.sourceType === "Housekeeping Inventory") {
              const hkItem = (db.housekeepingInventoryItems || []).find((i) => i.id === vr.sourceId);
              if (hkItem) {
                hkItem.voidStatus = "None";
                hkItem.voidReason = void 0;
              }
            } else if (vr.sourceType === "Fuel Ledger") {
              const fuel = (db.fuelLedger || []).find((f) => f.id === vr.sourceId);
              if (fuel) {
                fuel.voidStatus = "None";
                fuel.voidReason = void 0;
              }
            }
            db.activityLogs.unshift({
              id: `act_${Date.now()}`,
              branchId: vr.branchId || "br_vi",
              action: isSaleSource ? "Finance Void Request Rejected" : "Audit Void Request Rejected",
              department: vr.department,
              actorName: actor.name,
              actorRole: actor.role,
              details: `Rejected void ${vr.voidRef} on ${vr.sourceType} ${vr.sourceRef}${cleanNote ? ` \xB7 Note: ${cleanNote}` : ""}`,
              createdAt: nowIso
            });
            return vr;
          }
          if (!isSaleSource) {
            if (vr.sourceType === "Inventory") {
              const inv = db.inventoryItems.find((i) => i.id === vr.sourceId);
              if (inv) {
                inv.voidStatus = "Voided";
                inv.voidReason = vr.flagReason;
                inv.voidedByName = actor.name;
                inv.voidedAt = nowIso;
                db.inventoryMovements.unshift({
                  id: `imv_${Date.now()}_avoid_${inv.id}`,
                  branchId: inv.branchId || actor.branchId || "br_vi",
                  itemId: inv.id,
                  itemName: inv.name,
                  department: inv.department,
                  location: "Central Store",
                  movementType: "Adjustment",
                  quantityDelta: 0,
                  previousStock: inv.storeStock ?? inv.currentStock ?? 0,
                  newStock: inv.storeStock ?? inv.currentStock ?? 0,
                  reference: `${vr.voidRef} (Audit Void)`,
                  notes: `${vr.flagReason}${cleanNote ? ` | Auditor Note: ${cleanNote}` : ""}`,
                  staffName: actor.name,
                  createdAt: nowIso
                });
              }
            } else if (vr.sourceType === "Maintenance Store") {
              const mItem = (db.maintenanceStoreItems || []).find((i) => i.id === vr.sourceId);
              if (mItem) {
                mItem.voidStatus = "Voided";
                mItem.voidReason = vr.flagReason;
                mItem.voidedByName = actor.name;
                mItem.voidedAt = nowIso;
                mItem.updatedAt = nowIso;
                if (!Array.isArray(db.maintenanceStoreMovements)) db.maintenanceStoreMovements = [];
                db.maintenanceStoreMovements.unshift({
                  id: `msmv_${Date.now()}_avoid`,
                  moveRef: vr.voidRef,
                  branchId: mItem.branchId || actor.branchId || "br_vi",
                  itemId: mItem.id,
                  itemName: mItem.name,
                  category: mItem.category,
                  movementType: "Adjustment",
                  quantityDelta: 0,
                  previousStock: mItem.currentStock,
                  newStock: mItem.currentStock,
                  unitCostNgn: mItem.unitCostNgn,
                  totalCostNgn: 0,
                  issuedTo: "Audit Void",
                  notes: `Audit Voided (${vr.voidRef}): ${vr.flagReason}${cleanNote ? ` | ${cleanNote}` : ""}`,
                  staffId: actor.id,
                  staffName: actor.name,
                  createdAt: nowIso
                });
              }
            } else if (vr.sourceType === "Housekeeping Inventory") {
              const hkItem = (db.housekeepingInventoryItems || []).find((i) => i.id === vr.sourceId);
              if (hkItem) {
                hkItem.voidStatus = "Voided";
                hkItem.voidReason = vr.flagReason;
                hkItem.voidedByName = actor.name;
                hkItem.voidedAt = nowIso;
                hkItem.updatedAt = nowIso;
              }
            } else if (vr.sourceType === "Fuel Ledger") {
              const fuel = (db.fuelLedger || []).find((f) => f.id === vr.sourceId);
              if (fuel) {
                fuel.voidStatus = "Voided";
                fuel.voidReason = vr.flagReason;
                fuel.voidedByName = actor.name;
                fuel.voidedAt = nowIso;
                if (fuel.entryType === "Received") {
                  db.centralFuelTankLiters = Math.max(0, Number(((db.centralFuelTankLiters || 0) - fuel.quantityLiters).toFixed(2)));
                } else if (fuel.entryType === "Discharged" && fuel.generatorId) {
                  const gen = (db.generators || []).find((g) => g.id === fuel.generatorId);
                  if (gen) {
                    const back = Math.min(gen.currentTankLiters, fuel.quantityLiters);
                    gen.currentTankLiters = Number((gen.currentTankLiters - back).toFixed(2));
                    gen.totalFuelDischargedLiters = Math.max(0, Number((gen.totalFuelDischargedLiters - fuel.quantityLiters).toFixed(2)));
                    db.centralFuelTankLiters = Number(((db.centralFuelTankLiters || 0) + back).toFixed(2));
                  }
                } else if (fuel.entryType === "Run Log" && fuel.generatorId) {
                  const gen = (db.generators || []).find((g) => g.id === fuel.generatorId);
                  if (gen) {
                    gen.currentTankLiters = Number((gen.currentTankLiters + fuel.quantityLiters).toFixed(2));
                    gen.totalRuntimeHours = Math.max(0, Number((gen.totalRuntimeHours - (fuel.runtimeHours || 0)).toFixed(2)));
                    gen.totalFuelConsumedCalculatedLiters = Math.max(
                      0,
                      Number((gen.totalFuelConsumedCalculatedLiters - fuel.quantityLiters).toFixed(2))
                    );
                  }
                }
              }
            }
            const voidTxNum2 = db.counters.tx++;
            db.ledgerTransactions.unshift({
              id: `ltx_${Date.now()}_${voidTxNum2}`,
              branchId: vr.branchId || "br_vi",
              txRef: `TX-2611-${voidTxNum2}`,
              dateLagos: todayLagos,
              department: vr.department,
              salesPoint: vr.salesPoint,
              txType: "Void",
              paymentMethod: vr.paymentMethod,
              amountNgn: vr.amountNgn,
              description: `AUDIT VOID ${vr.voidRef} [${vr.sourceType}] (${vr.sourceRef}) \u2014 Reason: ${vr.flagReason}${cleanNote ? ` | Auditor Note: ${cleanNote}` : ""}`,
              folioId: null,
              reservationId: null,
              staffId: actor.id,
              staffName: actor.name,
              voidRef: vr.voidRef,
              createdAt: nowIso
            });
            db.activityLogs.unshift({
              id: `act_${Date.now()}`,
              branchId: vr.branchId || "br_vi",
              action: "Non-Sale Audit Void Executed",
              department: vr.department,
              actorName: actor.name,
              actorRole: actor.role,
              details: `${vr.voidRef} audit-voided ${vr.sourceType} ${vr.sourceRef} (\u20A6${vr.amountNgn.toLocaleString("en-NG")}) \xB7 Reason: ${vr.flagReason}${cleanNote ? ` \xB7 Note: ${cleanNote}` : ""}`,
              createdAt: nowIso
            });
            return vr;
          }
          let origStaffId = "";
          let origCreatedAt = nowIso;
          let origTerminalId;
          if (vr.sourceType === "POS") {
            const ord = db.posOrders.find((o) => o.id === vr.sourceId);
            if (ord) {
              ord.voidStatus = "Voided";
              ord.voidReason = vr.flagReason;
              ord.voidAdminNote = cleanNote;
              ord.voidedByName = actor.name;
              ord.voidedAt = nowIso;
              origStaffId = ord.staffId;
              origCreatedAt = ord.createdAt;
              origTerminalId = ord.terminalPayment?.terminalId;
              for (const line of ord.items) {
                const menu = db.menuItems.find((m) => m.id === line.itemId);
                if (menu?.linkedInventoryId && menu.linkedInventoryQty > 0) {
                  const inv = db.inventoryItems.find((i) => i.id === menu.linkedInventoryId);
                  if (inv) {
                    const restoreQty = menu.linkedInventoryQty * line.qty;
                    const prevDept = inv.departmentStock ?? 0;
                    inv.departmentStock = prevDept + restoreQty;
                    db.inventoryMovements.unshift({
                      id: `imv_${Date.now()}_void_${inv.id}`,
                      branchId: inv.branchId || actor.branchId || "br_vi",
                      itemId: inv.id,
                      itemName: inv.name,
                      department: inv.department,
                      location: "Department",
                      movementType: "Adjustment",
                      quantityDelta: restoreQty,
                      previousStock: prevDept,
                      newStock: inv.departmentStock,
                      reference: `${vr.voidRef} (${ord.orderRef})`,
                      staffName: actor.name,
                      ...resolveMovementShiftMeta(db, actor, nowIso, ord.salesPoint),
                      createdAt: nowIso
                    });
                  }
                }
              }
            }
          } else if (vr.sourceType === "Laundry") {
            const lnd = db.laundryOrders.find((o) => o.id === vr.sourceId);
            if (lnd) {
              lnd.voidStatus = "Voided";
              lnd.voidReason = vr.flagReason;
              lnd.voidAdminNote = cleanNote;
              lnd.voidedByName = actor.name;
              lnd.voidedAt = nowIso;
              origStaffId = lnd.staffId;
              origCreatedAt = lnd.createdAt;
              origTerminalId = lnd.terminalPayment?.terminalId;
            }
          } else {
            const fe = db.folioEntries.find((e) => e.id === vr.sourceId);
            if (fe) {
              fe.voidStatus = "Voided";
              fe.voidReason = vr.flagReason;
              fe.voidAdminNote = cleanNote;
              origStaffId = fe.staffId;
              origCreatedAt = fe.createdAt;
              origTerminalId = fe.terminalPayment?.terminalId;
              recalculateFolio(db, fe.folioId);
            }
          }
          if (vr.sourceType === "POS" || vr.sourceType === "Laundry") {
            const pendingCharge = (db.pendingFolioCharges || []).find((c) => c.sourceOrderId === vr.sourceId);
            if (pendingCharge) {
              if (pendingCharge.status === "Pending Front Desk Receipt") {
                pendingCharge.status = "Rejected";
                pendingCharge.rejectionReason = `Voided (${vr.voidRef}): ${vr.flagReason}`;
                pendingCharge.reviewedByStaffId = actor.id;
                pendingCharge.reviewedByName = actor.name;
                pendingCharge.resolvedAt = nowIso;
              } else if (pendingCharge.status === "Received & Posted") {
                for (const fe of db.folioEntries) {
                  if (fe.folioId === pendingCharge.folioId && fe.description.includes(vr.sourceRef) && fe.voidStatus !== "Voided") {
                    fe.voidStatus = "Voided";
                    fe.voidReason = vr.flagReason;
                    fe.voidAdminNote = cleanNote;
                  }
                }
                recalculateFolio(db, pendingCharge.folioId);
              }
            }
          }
          for (const tx of db.ledgerTransactions) {
            const matchesFrontDesk = vr.sourceType === "Front Desk" && tx.txRef === vr.sourceRef;
            const matchesOrder = (vr.sourceType === "POS" || vr.sourceType === "Laundry") && tx.txType === "Revenue" && !tx.voided && tx.description.includes(vr.sourceRef);
            if (matchesFrontDesk || matchesOrder) {
              tx.voided = true;
              tx.voidRef = vr.voidRef;
            }
          }
          const voidTxNum = db.counters.tx++;
          db.ledgerTransactions.unshift({
            id: `ltx_${Date.now()}_${voidTxNum}`,
            branchId: vr.branchId || "br_vi",
            txRef: `TX-2611-${voidTxNum}`,
            dateLagos: todayLagos,
            department: vr.department,
            salesPoint: vr.salesPoint,
            txType: "Void",
            paymentMethod: vr.paymentMethod,
            amountNgn: vr.amountNgn,
            description: `FINANCE VOID ${vr.voidRef} (${vr.sourceRef}) \u2014 Dept: ${vr.flagReason}${cleanNote ? ` | Accountant Note: ${cleanNote}` : ""}`,
            folioId: null,
            reservationId: null,
            staffId: actor.id,
            staffName: actor.name,
            voidRef: vr.voidRef,
            createdAt: nowIso
          });
          if (origStaffId) {
            const origShiftDate = getLagosShiftDateFromIso(origCreatedAt, todayLagos);
            const openShift = db.shiftReports.find(
              (s) => s.staffId === origStaffId && s.shiftDate === origShiftDate && s.status === "Open"
            );
            if (openShift) {
              if (vr.paymentMethod === "Cash") openShift.expectedCashNgn = Math.max(0, openShift.expectedCashNgn - vr.amountNgn);
              else if (vr.paymentMethod === "POS") openShift.expectedPosNgn = Math.max(0, openShift.expectedPosNgn - vr.amountNgn);
              else if (vr.paymentMethod === "Bank Transfer") openShift.expectedTransferNgn = Math.max(0, openShift.expectedTransferNgn - vr.amountNgn);
              else if (vr.paymentMethod === "Corporate Account") openShift.expectedCorporateNgn = Math.max(0, (openShift.expectedCorporateNgn || 0) - vr.amountNgn);
            }
          }
          if (origTerminalId && getLagosShiftDateFromIso(origCreatedAt, todayLagos) === getLagosShiftDate()) {
            const term = (db.posTerminals || []).find((t) => t.terminalId === origTerminalId);
            if (term) {
              term.settledCountToday = Math.max(0, term.settledCountToday - 1);
              term.settledVolumeTodayNgn = Math.max(0, term.settledVolumeTodayNgn - vr.amountNgn);
            }
          }
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            branchId: vr.branchId || "br_vi",
            action: "Finance Void Executed",
            department: vr.department,
            actorName: actor.name,
            actorRole: actor.role,
            details: `${vr.voidRef} finance-voided ${vr.sourceRef} (\u20A6${vr.amountNgn.toLocaleString("en-NG")}) \xB7 Dept Reason: ${vr.flagReason}${cleanNote ? ` \xB7 Note: ${cleanNote}` : ""}`,
            createdAt: nowIso
          });
          return vr;
        });
        res.json({ voidRequest: resolved });
      } catch (err) {
        const statusCode = err?.statusCode || 400;
        res.status(statusCode).json({ error: err instanceof Error ? err.message : "Unable to resolve void request." });
      }
    }
  );
  router.post(
    "/staff/cost-control/recipes",
    requireStaff(["Cost Control", "Super Administrator", "Administrator"]),
    async (req, res) => {
      const {
        menuItemId,
        portionSizeLabel,
        yieldPortions,
        ingredients,
        overheadAndPrepNgn,
        proposedSellingPriceNgn,
        notes
      } = req.body ?? {};
      if (!menuItemId || !String(portionSizeLabel || "").trim() || !Array.isArray(ingredients) || ingredients.length === 0) {
        res.status(400).json({ error: "Select a Restaurant/Bar menu item, specify portion size, and add at least one ingredient measurement." });
        return;
      }
      const proposedPrice = Math.round(Number(proposedSellingPriceNgn || 0));
      if (proposedPrice <= 0) {
        res.status(400).json({ error: "Proposed selling price (NGN) must be greater than zero." });
        return;
      }
      try {
        const costing = await withTransaction((db) => {
          if (!Array.isArray(db.recipeCostings)) db.recipeCostings = [];
          if (typeof db.counters.costing !== "number") db.counters.costing = db.recipeCostings.length + 1;
          const menu = db.menuItems.find((m) => m.id === menuItemId);
          if (!menu) throw new Error("Selected menu item not found.");
          if (!["Main Restaurant", "Sky Lounge Bar", "Pool Bar"].includes(menu.salesPoint)) {
            throw new Error("Cost Control only establishes recipes and pricing for Restaurant and Bar POS items.");
          }
          const parsedYield = Math.max(1, Number(yieldPortions || 1));
          const parsedOverhead = Math.max(0, Math.round(Number(overheadAndPrepNgn || 0)));
          const resolvedIngredients = ingredients.map((ing, idx) => {
            const ingName = String(ing.ingredientName || "").trim();
            const qty = Number(ing.measurementQty || 0);
            const unit = String(ing.measurementUnit || "g").trim();
            const unitCost = Math.max(0, Number(ing.unitCostNgn || 0));
            if (!ingName || qty <= 0) {
              throw new Error(`Ingredient line #${idx + 1} requires a name and positive measurement quantity.`);
            }
            const lineCost = Math.round(qty * unitCost * 100) / 100;
            return {
              id: `ing_${Date.now()}_${idx}`,
              inventoryItemId: ing.inventoryItemId ? String(ing.inventoryItemId) : null,
              ingredientName: ingName,
              measurementQty: qty,
              measurementUnit: unit,
              unitCostNgn: unitCost,
              lineCostNgn: lineCost
            };
          });
          const totalIngredientCostNgn = Math.round(
            resolvedIngredients.reduce((sum, item) => sum + item.lineCostNgn, 0)
          );
          const totalCostPerPortionNgn = Math.round((totalIngredientCostNgn + parsedOverhead) / parsedYield);
          const foodCostPct = Math.round(totalCostPerPortionNgn / proposedPrice * 1e3) / 10;
          const grossMarginNgn = proposedPrice - totalCostPerPortionNgn;
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const blankApprovals = () => ({
            auditor: { approved: false, actorStaffId: null, actorName: null, approvedAt: null, note: "" },
            administrator: { approved: false, actorStaffId: null, actorName: null, approvedAt: null, note: "" },
            posSupervisor: { approved: false, actorStaffId: null, actorName: null, approvedAt: null, note: "" }
          });
          const existing = db.recipeCostings.find((c) => c.menuItemId === menu.id);
          if (existing) {
            existing.menuItemName = menu.name;
            existing.department = menu.department;
            existing.salesPoint = menu.salesPoint;
            existing.category = menu.category;
            existing.portionSizeLabel = String(portionSizeLabel).trim();
            existing.yieldPortions = parsedYield;
            existing.ingredients = resolvedIngredients;
            existing.totalIngredientCostNgn = totalIngredientCostNgn;
            existing.overheadAndPrepNgn = parsedOverhead;
            existing.totalCostPerPortionNgn = totalCostPerPortionNgn;
            existing.currentSellingPriceNgn = menu.priceNgn;
            existing.proposedSellingPriceNgn = proposedPrice;
            existing.foodCostPct = foodCostPct;
            existing.grossMarginNgn = grossMarginNgn;
            existing.notes = String(notes || "").trim();
            existing.approvals = blankApprovals();
            existing.status = "Pending Approvals";
            existing.rejectionReason = "";
            existing.updatedAt = nowIso;
            existing.activatedAt = null;
            db.activityLogs.unshift({
              id: `act_${Date.now()}`,
              action: "Cost Control Sheet Updated",
              department: menu.department,
              actorName: req.staffUser.name,
              actorRole: req.staffUser.role,
              details: `${existing.costRef} (${menu.name}) \xB7 Portion Cost \u20A6${totalCostPerPortionNgn.toLocaleString("en-NG")} \u2192 Proposed \u20A6${proposedPrice.toLocaleString("en-NG")} (${foodCostPct}% food cost)`,
              createdAt: nowIso
            });
            return existing;
          }
          const seq = db.counters.costing++;
          const costRef = `CST-2611-${String(seq).padStart(2, "0")}`;
          const created = {
            id: `cst_${Date.now()}_${seq}`,
            costRef,
            menuItemId: menu.id,
            menuItemName: menu.name,
            department: menu.department,
            salesPoint: menu.salesPoint,
            category: menu.category,
            portionSizeLabel: String(portionSizeLabel).trim(),
            yieldPortions: parsedYield,
            ingredients: resolvedIngredients,
            totalIngredientCostNgn,
            overheadAndPrepNgn: parsedOverhead,
            totalCostPerPortionNgn,
            currentSellingPriceNgn: menu.priceNgn,
            proposedSellingPriceNgn: proposedPrice,
            foodCostPct,
            grossMarginNgn,
            notes: String(notes || "").trim(),
            approvals: blankApprovals(),
            status: "Pending Approvals",
            rejectionReason: "",
            createdByStaffId: req.staffUser.id,
            createdByName: req.staffUser.name,
            updatedAt: nowIso,
            activatedAt: null
          };
          db.recipeCostings.unshift(created);
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: "Cost Control Sheet Submitted",
            department: menu.department,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `${costRef} (${menu.name}) \xB7 Portion Cost \u20A6${totalCostPerPortionNgn.toLocaleString("en-NG")} \u2192 Proposed \u20A6${proposedPrice.toLocaleString("en-NG")} (Awaiting Auditor, Admin & R&B POS Supervisor)`,
            createdAt: nowIso
          });
          return created;
        });
        res.status(201).json({ costing });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to save recipe costing." });
      }
    }
  );
  router.post(
    "/staff/cost-control/recipes/:id/review",
    requireStaff(["Auditor", "Administrator", "Super Administrator", "Supervisor"]),
    async (req, res) => {
      const { decision, note, roleSlot } = req.body ?? {};
      if (decision !== "Approve" && decision !== "Reject") {
        res.status(400).json({ error: "Decision must be Approve or Reject." });
        return;
      }
      try {
        const costing = await withTransaction((db) => {
          if (!Array.isArray(db.recipeCostings)) db.recipeCostings = [];
          const target = db.recipeCostings.find((c) => c.id === req.params.id);
          if (!target) throw new Error("Recipe costing sheet not found.");
          if (target.status === "Approved & Active") {
            throw new Error(`${target.costRef} has already been approved and activated.`);
          }
          let slot;
          const user = req.staffUser;
          if (user.role === "Auditor") {
            slot = "auditor";
          } else if (user.role === "Supervisor") {
            if (user.supervisorUnit !== "Restaurant & Bar POS") {
              throw new Error(
                `Only the Restaurant & Bar POS Supervisor can sign off menu pricing (your unit: ${user.supervisorUnit || "Unassigned"}).`
              );
            }
            slot = "posSupervisor";
          } else if (user.role === "Administrator") {
            slot = "administrator";
          } else {
            slot = roleSlot === "auditor" || roleSlot === "posSupervisor" || roleSlot === "administrator" ? roleSlot : "administrator";
          }
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const cleanNote = String(note || "").trim();
          const slotLabel = slot === "auditor" ? "Auditor" : slot === "posSupervisor" ? "Restaurant & Bar POS Supervisor" : "Administrator";
          if (decision === "Reject") {
            const rejectText = cleanNote || `Rejected by ${slotLabel} (${user.name})`;
            target.approvals[slot] = {
              approved: false,
              rejected: true,
              actorStaffId: user.id,
              actorName: user.name,
              approvedAt: nowIso,
              note: rejectText
            };
            target.status = "Rejected";
            target.rejectionReason = rejectText;
            target.updatedAt = nowIso;
            db.activityLogs.unshift({
              id: `act_${Date.now()}`,
              action: "Costing Proposal Rejected",
              department: target.department,
              actorName: user.name,
              actorRole: user.role,
              details: `${target.costRef} (${target.menuItemName}) rejected by ${slotLabel}: ${rejectText}`,
              createdAt: nowIso
            });
            return target;
          }
          target.approvals[slot] = {
            approved: true,
            rejected: false,
            actorStaffId: user.id,
            actorName: user.name,
            approvedAt: nowIso,
            note: cleanNote || `Approved by ${slotLabel}`
          };
          target.updatedAt = nowIso;
          const allApproved = target.approvals.auditor.approved && target.approvals.administrator.approved && target.approvals.posSupervisor.approved;
          if (allApproved) {
            target.status = "Approved & Active";
            target.activatedAt = nowIso;
            target.rejectionReason = "";
            const menu = db.menuItems.find((m) => m.id === target.menuItemId);
            if (menu) {
              menu.priceNgn = target.proposedSellingPriceNgn;
            }
            target.currentSellingPriceNgn = target.proposedSellingPriceNgn;
            db.activityLogs.unshift({
              id: `act_${Date.now()}`,
              action: "Menu Price Activated (3-Party Costing Approved)",
              department: target.department,
              actorName: user.name,
              actorRole: user.role,
              details: `${target.costRef}: "${target.menuItemName}" selling price updated to \u20A6${target.proposedSellingPriceNgn.toLocaleString("en-NG")} after Auditor, Admin & Restaurant/Bar POS Supervisor sign-off`,
              createdAt: nowIso
            });
          } else {
            target.status = "Pending Approvals";
            db.activityLogs.unshift({
              id: `act_${Date.now()}`,
              action: `Costing Sign-Off (${slotLabel})`,
              department: target.department,
              actorName: user.name,
              actorRole: user.role,
              details: `${target.costRef} (${target.menuItemName}) signed off by ${slotLabel}`,
              createdAt: nowIso
            });
          }
          return target;
        });
        res.json({ costing });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to review recipe costing." });
      }
    }
  );
  router.post(
    "/staff/users",
    requireStaff(["Super Administrator", "ICT"]),
    async (req, res) => {
      const {
        name,
        username,
        email,
        password,
        role,
        department,
        supervisorUnit,
        salesPoint,
        shiftAssignment,
        branchId,
        assignedBranchIds,
        canReviewReports,
        mfaEnabled
      } = req.body ?? {};
      const validGroups = [
        "Super Administrator",
        "Administrator",
        "Managing Director",
        "General Manager",
        "Operations Manager",
        "ICT",
        "Supervisor",
        "Auditor",
        "Cost Control",
        "Receptionist",
        "Waiter",
        "Inventory"
      ];
      if (!name || !username || !password || !validGroups.includes(role)) {
        res.status(400).json({ error: "Name, username, password, and a valid User Group are required." });
        return;
      }
      const usernameErr = validateUsername(username);
      if (usernameErr) {
        res.status(400).json({ error: usernameErr });
        return;
      }
      const normalizedEmail = email ? String(email).trim().toLowerCase() : "";
      if (normalizedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
        res.status(400).json({ error: "Please enter a valid optional contact email address or leave it blank." });
        return;
      }
      const pwdErr = validatePasswordPolicy(String(password));
      if (pwdErr) {
        res.status(400).json({ error: pwdErr });
        return;
      }
      if (role === "Supervisor" && !VALID_SUPERVISOR_UNITS.includes(supervisorUnit)) {
        res.status(400).json({ error: "Every Supervisor must be assigned to a specific operational unit." });
        return;
      }
      if (["Super Administrator", "Managing Director", "General Manager"].includes(role) && req.staffUser.role !== "Super Administrator") {
        res.status(403).json({
          error: "Only the Super Administrator can create or modify Super Administrator, Managing Director, or General Manager accounts."
        });
        return;
      }
      try {
        const created = await withTransaction((db) => {
          const normalizedUsername = normalizeUsername(username);
          if (db.staff.some((s) => (s.username || "").toLowerCase() === normalizedUsername)) {
            throw new Error(`Username "${normalizedUsername}" is already taken.`);
          }
          if (normalizedEmail && db.staff.some((s) => s.email && s.email.toLowerCase() === normalizedEmail)) {
            throw new Error(`Contact email ${normalizedEmail} is already assigned to another staff account.`);
          }
          const prefixMap = {
            "Super Administrator": "SA",
            Administrator: "AD",
            "Managing Director": "MD",
            "General Manager": "GM",
            "Operations Manager": "OM",
            ICT: "IT",
            Supervisor: "SV",
            Auditor: "AU",
            "Cost Control": "CC",
            Receptionist: "RC",
            Waiter: "WT",
            Inventory: "IN"
          };
          const countInGroup = db.staff.filter((s) => s.role === role).length + 1;
          const staffCode = `GLM-${prefixMap[role]}-${String(countInGroup).padStart(2, "0")}`;
          const actorBranch = req.staffUser.branchId || "br_vi";
          const targetBranchId = req.staffUser.role === "ICT" ? actorBranch : branchId && db.branches.some((b) => b.id === branchId) ? String(branchId) : actorBranch;
          if (req.staffUser.role === "ICT" && branchId && String(branchId) !== actorBranch) {
            throw new Error("ICT can only create login accounts for their assigned branch.");
          }
          const enableMfa = typeof mfaEnabled === "boolean" ? mfaEnabled : isPrivilegedRole(role);
          const resolvedDepartment = department || (role === "Cost Control" || role === "Managing Director" ? "Finance" : role === "General Manager" ? "Accommodation" : role === "Waiter" ? "Restaurant" : "Front Desk");
          const resolvedSalesPoint = salesPoint ? salesPoint : role === "Receptionist" && resolvedDepartment === "Laundry" ? "Laundry Desk" : role === "Receptionist" ? "Front Desk" : role === "Waiter" && resolvedDepartment === "Bar" ? "Sky Lounge Bar" : role === "Waiter" ? "Main Restaurant" : void 0;
          const resolvedAssignedUnit = resolvedSalesPoint === "Pool Bar" ? "Pool Bar" : resolvedSalesPoint === "Sky Lounge Bar" || resolvedDepartment === "Bar" ? "Bar" : resolvedSalesPoint === "Main Restaurant" || resolvedDepartment === "Restaurant" ? "Main Restaurant" : resolvedSalesPoint === "Laundry Desk" || resolvedDepartment === "Laundry" ? "Laundry Desk" : resolvedDepartment === "Housekeeping" ? "Housekeeping" : resolvedDepartment === "Inventory" ? "Inventory & Store" : resolvedDepartment === "Maintenance" ? "Maintenance & Utilities" : resolvedDepartment === "Finance" ? "Finance & Accounts" : "Front Desk";
          const newRecord = {
            id: `stf_${Date.now()}`,
            staffCode,
            username: normalizedUsername,
            name: sanitizePlainText(name, 100),
            email: normalizedEmail,
            role,
            department: resolvedDepartment,
            ...role === "Supervisor" ? { supervisorUnit } : {},
            assignedUnit: resolvedAssignedUnit,
            salesPoint: resolvedSalesPoint,
            shiftAssignment: sanitizePlainText(shiftAssignment || SHIFT_WINDOW_LABEL, 80),
            branchId: targetBranchId,
            ...role === "Managing Director" || role === "General Manager" ? {
              assignedBranchIds: Array.isArray(assignedBranchIds) && assignedBranchIds.length > 0 ? assignedBranchIds.map(String) : db.branches.map((b) => b.id),
              canReviewReports: canReviewReports !== false
            } : {},
            mfaEnabled: enableMfa,
            ...enableMfa ? { mfaSecretEncrypted: encryptSensitive(generateMfaSecretHex()) } : {},
            active: true,
            passwordHash: hashPassword(String(password)),
            passwordUpdatedAt: (/* @__PURE__ */ new Date()).toISOString(),
            mustChangePassword: true,
            onboardingEmailStatus: normalizedEmail ? "Queued" : "Skipped"
          };
          db.staff.push(newRecord);
          const emailJob = normalizedEmail ? enqueueStaffWelcomeEmail(db, {
            staffId: newRecord.id,
            staffCode: newRecord.staffCode,
            username: newRecord.username,
            name: newRecord.name,
            email: newRecord.email,
            role: newRecord.role,
            branchId: targetBranchId,
            appOrigin: resolveSafeAppOrigin(`${req.protocol}://${req.get("host")}`)
          }) : null;
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            branchId: targetBranchId,
            action: "Staff User Provisioned",
            department: "Finance",
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `Added ${newRecord.name} (${newRecord.staffCode}, username: ${newRecord.username}) to User Group "${newRecord.role}"${newRecord.supervisorUnit ? ` [${newRecord.supervisorUnit}]` : ""}.${emailJob ? " Welcome email queued." : ""}`,
            createdAt: (/* @__PURE__ */ new Date()).toISOString()
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: targetBranchId,
            action: "Staff Account Provisioned",
            resourceType: "StaffUser",
            resourceId: newRecord.staffCode,
            summary: `Created ${newRecord.name} (username: ${newRecord.username}) with role ${newRecord.role}, branch ${targetBranchId}, MFA=${enableMfa}.${emailJob ? ` Onboarding email job ${emailJob.id} queued.` : ""}`,
            ipAddress: req.ip
          });
          return { user: sanitizeStaffUser(newRecord), emailJobId: emailJob?.id || null };
        });
        if (created.emailJobId) {
          scheduleOutboxDispatch(created.emailJobId);
        }
        res.status(201).json({
          user: created.user,
          onboardingEmail: created.emailJobId ? { status: "Queued", jobId: created.emailJobId } : { status: "Skipped", jobId: null }
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to create staff account." });
      }
    }
  );
  router.post(
    "/staff/users/:id/resend-welcome-email",
    requireStaff(["Super Administrator", "ICT"]),
    async (req, res) => {
      try {
        const result = await withTransaction((db) => {
          const target = db.staff.find((s) => s.id === req.params.id);
          if (!target) throw new Error("Staff account not found.");
          if (req.staffUser.role === "ICT" && (target.branchId || "br_vi") !== (req.staffUser.branchId || "br_vi")) {
            throw new Error("ICT can only manage accounts in their assigned branch.");
          }
          if (!target.active) throw new Error("Cannot send onboarding email to an inactive account.");
          if (!target.email) throw new Error("This staff account does not have a contact email configured.");
          const requestOrigin = `${req.protocol}://${req.get("host")}`;
          const emailJob = enqueueStaffWelcomeEmail(db, {
            staffId: target.id,
            staffCode: target.staffCode,
            username: target.username,
            name: target.name,
            email: target.email,
            role: target.role,
            branchId: target.branchId || "br_vi",
            appOrigin: resolveSafeAppOrigin(requestOrigin)
          });
          target.onboardingEmailStatus = "Queued";
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: target.branchId || "br_vi",
            action: "Onboarding Email Re-Queued",
            resourceType: "StaffUser",
            resourceId: target.staffCode,
            summary: `Re-queued welcome & password-reset email for ${target.username || target.staffCode} (job ${emailJob.id}).`,
            ipAddress: req.ip
          });
          return { emailJobId: emailJob.id };
        });
        scheduleOutboxDispatch(result.emailJobId);
        res.status(202).json({ status: "Queued", jobId: result.emailJobId });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to queue welcome email."
        });
      }
    }
  );
  router.patch(
    "/staff/users/:id",
    requireStaff(["Super Administrator", "ICT"]),
    async (req, res) => {
      const {
        username,
        email,
        role,
        department,
        supervisorUnit,
        salesPoint,
        assignedUnit,
        shiftAssignment,
        active,
        branchId,
        assignedBranchIds,
        canReviewReports,
        mfaEnabled
      } = req.body ?? {};
      const validGroups = [
        "Super Administrator",
        "Administrator",
        "Managing Director",
        "General Manager",
        "Operations Manager",
        "ICT",
        "Supervisor",
        "Auditor",
        "Cost Control",
        "Receptionist",
        "Waiter",
        "Inventory"
      ];
      try {
        const updated = await withTransaction((db) => {
          const target = db.staff.find((s) => s.id === req.params.id);
          if (!target) throw new Error("Staff account not found.");
          if ((["Super Administrator", "Managing Director", "General Manager"].includes(target.role) || ["Super Administrator", "Managing Director", "General Manager"].includes(role)) && req.staffUser.role !== "Super Administrator") {
            throw new Error(
              "Only the Super Administrator can modify Super Administrator, Managing Director, or General Manager accounts."
            );
          }
          if (req.staffUser.role === "ICT" && (target.branchId || "br_vi") !== (req.staffUser.branchId || "br_vi")) {
            throw new Error("ICT can only modify accounts belonging to their assigned branch.");
          }
          if (target.id === req.staffUser.id && active === false) {
            throw new Error("You cannot deactivate your own active session account.");
          }
          if (username !== void 0) {
            const usernameErr = validateUsername(username);
            if (usernameErr) throw new Error(usernameErr);
            const normalizedUsername = normalizeUsername(username);
            if (db.staff.some(
              (s) => s.id !== target.id && (s.username || "").toLowerCase() === normalizedUsername
            )) {
              throw new Error(`Username "${normalizedUsername}" is already taken.`);
            }
            target.username = normalizedUsername;
          }
          if (email !== void 0) {
            const normalizedEmail = String(email ?? "").trim().toLowerCase();
            if (normalizedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
              throw new Error("Please enter a valid contact email address or leave it blank.");
            }
            if (normalizedEmail && db.staff.some(
              (s) => s.id !== target.id && s.email && s.email.toLowerCase() === normalizedEmail
            )) {
              throw new Error(`Contact email ${normalizedEmail} is already assigned to another staff account.`);
            }
            target.email = normalizedEmail;
          }
          if (role !== void 0) {
            if (!validGroups.includes(role)) throw new Error("Invalid User Group.");
            target.role = role;
          }
          if (department !== void 0) target.department = department;
          if (salesPoint !== void 0) target.salesPoint = salesPoint ? salesPoint : void 0;
          if (assignedUnit !== void 0 && VALID_OPERATIONAL_UNITS.includes(assignedUnit)) {
            applyStaffUnitAssignment(target, assignedUnit, shiftAssignment);
          } else if (department !== void 0 && (target.role === "Waiter" || target.role === "Receptionist")) {
            if (target.role === "Receptionist" && target.department === "Laundry") {
              applyStaffUnitAssignment(target, "Laundry Desk");
            } else if (target.role === "Receptionist") {
              applyStaffUnitAssignment(target, "Front Desk");
            } else if (target.role === "Waiter" && target.department === "Bar") {
              applyStaffUnitAssignment(
                target,
                target.salesPoint === "Pool Bar" ? "Pool Bar" : "Bar"
              );
            } else if (target.role === "Waiter") {
              applyStaffUnitAssignment(target, "Main Restaurant");
            }
          }
          if (supervisorUnit !== void 0) {
            if (supervisorUnit && !VALID_SUPERVISOR_UNITS.includes(supervisorUnit)) {
              throw new Error("Invalid Supervisor Unit.");
            }
            target.supervisorUnit = supervisorUnit || void 0;
          }
          if (target.role === "Supervisor" && !target.supervisorUnit) {
            target.supervisorUnit = "Front Desk & Rooms";
          }
          if (target.role !== "Supervisor") {
            target.supervisorUnit = void 0;
          }
          if (branchId && db.branches.some((b) => b.id === branchId)) {
            if (req.staffUser.role === "ICT" && String(branchId) !== (req.staffUser.branchId || "br_vi")) {
              throw new Error("ICT cannot reassign staff accounts to another branch.");
            }
            target.branchId = String(branchId);
          }
          if (Array.isArray(assignedBranchIds)) {
            if (req.staffUser.role === "ICT") {
              target.assignedBranchIds = [req.staffUser.branchId || "br_vi"];
            } else {
              target.assignedBranchIds = assignedBranchIds.map(String);
            }
          }
          if (typeof canReviewReports === "boolean") {
            target.canReviewReports = canReviewReports;
          }
          if (typeof mfaEnabled === "boolean") {
            target.mfaEnabled = mfaEnabled;
            if (mfaEnabled && !target.mfaSecretEncrypted) {
              target.mfaSecretEncrypted = encryptSensitive(generateMfaSecretHex());
            }
          }
          if (shiftAssignment !== void 0) target.shiftAssignment = sanitizePlainText(shiftAssignment, 80);
          if (active !== void 0) target.active = Boolean(active);
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            branchId: target.branchId || "br_vi",
            action: "Staff User Group Updated",
            department: "Finance",
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            details: `Updated ${target.name} (${target.staffCode}, username: ${target.username}): Group=${target.role}${target.supervisorUnit ? ` [${target.supervisorUnit}]` : ""}, Branch=${target.branchId}, Active=${target.active}`,
            createdAt: (/* @__PURE__ */ new Date()).toISOString()
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser.id,
            actorName: req.staffUser.name,
            actorRole: req.staffUser.role,
            branchId: target.branchId || "br_vi",
            action: "Staff Account Permissions Updated",
            resourceType: "StaffUser",
            resourceId: target.staffCode,
            summary: `Updated ${target.name}: Role=${target.role}, Branch=${target.branchId}, Active=${target.active}, MFA=${target.mfaEnabled}.`,
            ipAddress: req.ip
          });
          return sanitizeStaffUser(target);
        });
        res.json({ user: updated });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Unable to update staff account." });
      }
    }
  );
  router.post(
    "/staff/shift-handovers",
    requireStaff(["Super Administrator", "Administrator", "Supervisor", "Waiter", "Receptionist", "Inventory"]),
    async (req, res) => {
      const {
        moduleScope,
        unit,
        incomingStaffId,
        summaryReport,
        cashFloatNgn,
        stockAndEquipmentStatus,
        pendingTasks
      } = req.body ?? {};
      const resolvedScope = moduleScope === "Inventory" ? "Inventory" : "POS";
      const validUnits = resolvedScope === "Inventory" ? HANDOVER_INVENTORY_UNITS : HANDOVER_POS_UNITS;
      if (!validUnits.includes(unit)) {
        res.status(400).json({
          error: `Select a valid operational unit for ${resolvedScope} handover (${validUnits.join(", ")}).`
        });
        return;
      }
      const cleanSummary = String(summaryReport || "").trim();
      if (cleanSummary.length < 8) {
        res.status(400).json({
          error: "Enter a clear outgoing shift summary report (at least 8 characters)."
        });
        return;
      }
      try {
        const handover = await withTransaction((db) => {
          const viewer = req.staffUser;
          if (viewer.role === "Supervisor") {
            const supScope = getSupervisorScope(viewer.supervisorUnit);
            if (!supScope.operationalUnits.includes(unit)) {
              throw new Error(
                `Supervisor (${supScope.unit}) can only submit handovers for ${supScope.operationalUnits.join(" / ")}.`
              );
            }
          }
          if (viewer.role === "Receptionist") {
            if (!isLaundryReceptionist(viewer) || resolvedScope !== "POS" || unit !== "Laundry Desk") {
              throw new Error("Only Laundry Receptionists may submit Laundry Desk shift handovers.");
            }
          }
          if (viewer.role === "Waiter") {
            const allowedWaiterUnits = getWaiterAllowedUnits(viewer);
            if (resolvedScope !== "POS" || !allowedWaiterUnits.includes(unit)) {
              throw new Error(
                `Your waiter account may only submit shift handovers for ${allowedWaiterUnits.join(" / ")}.`
              );
            }
          }
          if (viewer.role === "Inventory" && resolvedScope !== "Inventory") {
            throw new Error("Inventory staff may only submit Inventory & Store shift handovers.");
          }
          let targetIncomingId = null;
          let targetIncomingName = null;
          if (incomingStaffId && String(incomingStaffId).trim()) {
            const incomingMember = db.staff.find(
              (s) => s.id === String(incomingStaffId).trim() && s.active
            );
            if (!incomingMember) {
              throw new Error("Selected incoming staff member was not found or is inactive.");
            }
            if (incomingMember.id === viewer.id) {
              throw new Error("Incoming staff member must be different from the outgoing submitter.");
            }
            targetIncomingId = incomingMember.id;
            targetIncomingName = incomingMember.name;
          }
          if (!Array.isArray(db.shiftHandovers)) db.shiftHandovers = [];
          if (typeof db.counters.handover !== "number") {
            db.counters.handover = db.shiftHandovers.length + 1;
          }
          const seq = db.counters.handover++;
          const handoverRef = `HOV-2611-${String(seq).padStart(2, "0")}`;
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const department = getDepartmentForHandoverUnit(unit);
          const cleanFloat = Math.max(0, Math.round(Number(cashFloatNgn || 0)));
          const created = {
            id: `hov_${Date.now()}_${seq}`,
            handoverRef,
            shiftDate: getLagosShiftDate(),
            shiftPeriod: SHIFT_WINDOW_LABEL,
            moduleScope: resolvedScope,
            department,
            unit,
            outgoingStaffId: viewer.id,
            outgoingStaffName: viewer.name,
            outgoingStaffRole: viewer.role,
            incomingStaffId: targetIncomingId,
            incomingStaffName: targetIncomingName,
            summaryReport: cleanSummary,
            cashFloatNgn: cleanFloat,
            stockAndEquipmentStatus: String(stockAndEquipmentStatus || "").trim(),
            pendingTasks: String(pendingTasks || "").trim(),
            status: "Pending Acknowledgment",
            acknowledgedByStaffId: null,
            acknowledgedByName: null,
            acknowledgmentNote: "",
            discrepancyFlagged: false,
            submittedAt: nowIso,
            acknowledgedAt: null
          };
          db.shiftHandovers.unshift(created);
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: "Digital Shift Handover Submitted",
            department,
            actorName: viewer.name,
            actorRole: viewer.role,
            details: `${handoverRef} (${resolvedScope} \xB7 ${unit}) handed over to ${targetIncomingName || "Next Incoming Shift Staff"} with \u20A6${cleanFloat.toLocaleString("en-NG")} float`,
            createdAt: nowIso
          });
          return created;
        });
        res.status(201).json({ handover });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to submit shift handover."
        });
      }
    }
  );
  router.post(
    "/staff/shift-handovers/:id/acknowledge",
    requireStaff(["Super Administrator", "Administrator", "Supervisor", "Waiter", "Receptionist", "Inventory"]),
    async (req, res) => {
      const { acknowledgmentNote, discrepancyFlagged } = req.body ?? {};
      const flagged = Boolean(discrepancyFlagged);
      const cleanNote = String(acknowledgmentNote || "").trim();
      if (flagged && cleanNote.length < 4) {
        res.status(400).json({
          error: "Describe the discrepancy in the acknowledgment note before flagging for audit."
        });
        return;
      }
      try {
        const handover = await withTransaction((db) => {
          if (!Array.isArray(db.shiftHandovers)) db.shiftHandovers = [];
          const target = db.shiftHandovers.find((h) => h.id === req.params.id);
          if (!target) throw new Error("Shift handover record not found.");
          if (target.status === "Acknowledged") {
            throw new Error(`Shift handover ${target.handoverRef} has already been acknowledged.`);
          }
          const viewer = req.staffUser;
          if (viewer.role === "Receptionist" && (!isLaundryReceptionist(viewer) || target.unit !== "Laundry Desk")) {
            throw new Error("Only Laundry Receptionists may acknowledge Laundry Desk handovers.");
          }
          if (viewer.role === "Waiter" && !getWaiterAllowedUnits(viewer).includes(target.unit)) {
            throw new Error(`You are not authorized to acknowledge ${target.unit} shift handovers.`);
          }
          if (target.outgoingStaffId === viewer.id) {
            throw new Error("Outgoing staff cannot acknowledge their own submitted shift handover.");
          }
          if (target.incomingStaffId && target.incomingStaffId !== viewer.id && viewer.role !== "Super Administrator" && viewer.role !== "Administrator") {
            throw new Error(
              `This handover is designated for ${target.incomingStaffName || "the assigned incoming staff member"}.`
            );
          }
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          target.status = "Acknowledged";
          target.acknowledgedByStaffId = viewer.id;
          target.acknowledgedByName = viewer.name;
          target.acknowledgmentNote = cleanNote || "Handover float, keys, and shift status verified.";
          target.discrepancyFlagged = flagged;
          target.acknowledgedAt = nowIso;
          if (flagged) {
            const auditSeq = db.counters.audit++;
            db.auditFindings.unshift({
              id: `aud_${Date.now()}_${auditSeq}`,
              auditRef: `AUD-2611-${String(auditSeq).padStart(2, "0")}`,
              shiftDate: target.shiftDate,
              category: "Shift Variance",
              severity: "Medium",
              targetRef: target.handoverRef,
              department: target.department,
              title: `Handover Discrepancy Flagged (${target.unit})`,
              notes: `${viewer.name} flagged discrepancy acknowledging ${target.handoverRef} from ${target.outgoingStaffName}: ${target.acknowledgmentNote}`,
              status: "Open",
              auditorStaffId: viewer.id,
              auditorName: viewer.name,
              resolvedByName: null,
              createdAt: nowIso,
              resolvedAt: null
            });
          }
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: flagged ? "Shift Handover Acknowledged (Discrepancy Flagged)" : "Shift Handover Acknowledged",
            department: target.department,
            actorName: viewer.name,
            actorRole: viewer.role,
            details: `${target.handoverRef} (${target.moduleScope} \xB7 ${target.unit}) receipt acknowledged by ${viewer.name}${flagged ? ` \u2014 Discrepancy: ${target.acknowledgmentNote}` : ""}`,
            createdAt: nowIso
          });
          return target;
        });
        res.json({ handover });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Unable to acknowledge shift handover."
        });
      }
    }
  );
  registerExtendedRoutes(router, requireStaff);
  registerDataProtectionRoutes(router, requireStaff);
  return router;
}

// server.ts
dotenv.config();
var PORT = Number(process.env.PORT || 3e3);
var HOST = process.env.HOST || "0.0.0.0";
var isProd = process.env.NODE_ENV === "production";
var currentDir = path4.dirname(fileURLToPath(import.meta.url));
function resolveDistDir() {
  if (process.env.GLADMANN_DIST_DIR) {
    return path4.resolve(process.env.GLADMANN_DIST_DIR);
  }
  const sameDirDist = path4.resolve(currentDir, "dist");
  if (fs4.existsSync(path4.join(sameDirDist, "index.html"))) {
    return sameDirDist;
  }
  const parentDirDist = path4.resolve(currentDir, "..", "dist");
  if (fs4.existsSync(path4.join(parentDirDist, "index.html"))) {
    return parentDirDist;
  }
  return path4.resolve(process.cwd(), "dist");
}
async function startServer() {
  getDbSnapshot();
  const vault = bootstrapRuntimeConfig(getDbSnapshot);
  console.log(
    `Runtime config vault ready (${vault.summary.dbOverrides} DB override(s), ${vault.summary.envFallbacks} env fallback(s)).`
  );
  runAutomatedCheckoutSweep().catch((err) => {
    console.error("Initial auto-checkout sweep warning:", err);
  });
  const checkoutInterval = setInterval(() => {
    runAutomatedCheckoutSweep().catch((err) => {
      console.error("Scheduled auto-checkout sweep error:", err);
    });
  }, 6e4);
  checkoutInterval.unref?.();
  startEmailOutboxWorker();
  startBackupScheduler();
  const app = express2();
  app.set("trust proxy", true);
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    if (req.path.startsWith("/api") && req.path !== "/api/events") {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
    }
    next();
  });
  app.use(express2.json({ limit: "5mb" }));
  app.use("/api", createApiRouter());
  if (!isProd && fs4.existsSync(path4.resolve(process.cwd(), "index.html"))) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== "true"
      },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distDir = resolveDistDir();
    app.use(express2.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path4.join(distDir, "index.html"));
    });
  }
  app.listen(PORT, HOST, () => {
    console.log(`Gladmann Hotel platform listening on http://${HOST}:${PORT}`);
  });
}
startServer().catch((err) => {
  console.error("Failed to start Gladmann Hotel server:", err);
  process.exit(1);
});
