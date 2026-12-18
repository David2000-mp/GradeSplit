/**
 * INTENZA Color — Offline Ed25519 Licensing Architecture (Open Access Ready)
 *
 * Design guarantees:
 *  - LICENSING_ENFORCEMENT = false: INTENZA Color stays 100% unlocked in Open Access mode today.
 *  - Real asymmetric Ed25519 cryptographic verification via Node.js `node:crypto` (works 100% offline).
 *  - Only the public key lives inside the application (`electron/licensing/publicKey.ts`).
 *  - Supports plans: Personal (`personal`), Studio (`studio`), Perpetua (`perpetual`), Fundador (`founder`).
 *  - Atomic persistence to `userData/license.intenza` (write temp + rename).
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { INTENZA_LICENSE_KEY_ID, INTENZA_LICENSE_PUBLIC_KEY_PEM } from './publicKey';

/**
 * Commercial feature gate flag.
 * Keep `false` while INTENZA Color is distributed in Open Access mode so all features remain unlocked.
 */
export const LICENSING_ENFORCEMENT = false;

export type LicensePlanId = 'personal' | 'studio' | 'perpetual' | 'founder';

export const LICENSE_PLAN_META: Record<
  LicensePlanId,
  { code: string; label: string; description: string; defaultPerpetual: boolean }
> = {
  personal: {
    code: 'PER',
    label: 'Personal',
    description: 'Uso individual para coloristas y fotógrafos independientes (1 equipo).',
    defaultPerpetual: false,
  },
  studio: {
    code: 'STU',
    label: 'Studio',
    description: 'Estudios, productoras y salas de color multi-estación.',
    defaultPerpetual: false,
  },
  perpetual: {
    code: 'PRP',
    label: 'Perpetua',
    description: 'Licencia permanente de pago único sin suscripción recurrente.',
    defaultPerpetual: true,
  },
  founder: {
    code: 'FND',
    label: 'Fundador',
    description: 'Edición especial Fundador con acceso perpetuo y reconocimiento temprano.',
    defaultPerpetual: true,
  },
};

export interface LicensePayload {
  v: 1;
  kid: string;
  id: string;
  plan: LicensePlanId;
  holder: string;
  email?: string;
  seats: number;
  issuedAt: string;
  expiresAt: string | null;
}

export interface LicenseVerificationResult {
  valid: boolean;
  expired: boolean;
  payload: LicensePayload | null;
  normalizedCode: string;
  error?: string;
}

export interface LicenseStatusSnapshot {
  mode: 'open_access' | 'licensed';
  enforcementEnabled: boolean;
  allFeaturesUnlocked: boolean;
  active: boolean;
  expired: boolean;
  keyId: string;
  plan: LicensePlanId | null;
  planLabel: string;
  license: LicensePayload | null;
  codePreview: string | null;
  activatedAt: string | null;
  error?: string;
}

const PLAN_CODE_TO_ID: Record<string, LicensePlanId> = {
  PER: 'personal',
  STU: 'studio',
  PRP: 'perpetual',
  FND: 'founder',
};

const VALID_PLANS = new Set<LicensePlanId>(['personal', 'studio', 'perpetual', 'founder']);
const MAX_CODE_LEN = 2048;

export function normalizeLicenseCode(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/\s+/g, '');
}

export function maskLicenseCode(code: string): string {
  const clean = normalizeLicenseCode(code);
  if (clean.length <= 18) return clean;
  return `${clean.slice(0, 14)}…${clean.slice(-6)}`;
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 10) return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms);
}

/**
 * Verifies an INTENZA Ed25519-signed license code completely offline.
 * Token format: `INTZ-1-<PLAN_CODE>-<BASE64URL_PAYLOAD>.<BASE64URL_ED25519_SIG>`
 */
export function verifyLicenseCode(
  rawCode: string,
  options?: {
    publicKeyPem?: string;
    expectedKeyId?: string;
    nowMs?: number;
  }
): LicenseVerificationResult {
  const code = normalizeLicenseCode(rawCode);
  if (!code) {
    return { valid: false, expired: false, payload: null, normalizedCode: '', error: 'Ingresa un código de licencia.' };
  }
  if (code.length > MAX_CODE_LEN) {
    return { valid: false, expired: false, payload: null, normalizedCode: '', error: 'El código de licencia excede el tamaño permitido.' };
  }

  const dotIdx = code.indexOf('.');
  if (dotIdx <= 0 || dotIdx !== code.lastIndexOf('.')) {
    return {
      valid: false,
      expired: false,
      payload: null,
      normalizedCode: code,
      error: 'Formato inválido. Debe tener la estructura INTZ-1-PLAN-CARGA.FIRMA.',
    };
  }

  const signingInput = code.slice(0, dotIdx);
  const sigB64 = code.slice(dotIdx + 1);
  const match = /^INTZ-1-(PER|STU|PRP|FND)-([A-Za-z0-9_-]+)$/.exec(signingInput);
  if (!match || !/^[A-Za-z0-9_-]+$/.test(sigB64)) {
    return {
      valid: false,
      expired: false,
      payload: null,
      normalizedCode: code,
      error: 'Prefijo o codificación de licencia no reconocidos.',
    };
  }

  const planCode = match[1];
  const payloadB64 = match[2];

  let sigBytes: Buffer;
  try {
    sigBytes = Buffer.from(sigB64, 'base64url');
  } catch {
    return { valid: false, expired: false, payload: null, normalizedCode: code, error: 'Firma digital corrupta.' };
  }
  if (sigBytes.length !== 64) {
    return { valid: false, expired: false, payload: null, normalizedCode: code, error: 'Longitud de firma Ed25519 inválida.' };
  }

  let verified = false;
  try {
    const pubKey = crypto.createPublicKey(options?.publicKeyPem ?? INTENZA_LICENSE_PUBLIC_KEY_PEM);
    verified = crypto.verify(null, Buffer.from(signingInput, 'utf8'), pubKey, sigBytes);
  } catch {
    return {
      valid: false,
      expired: false,
      payload: null,
      normalizedCode: code,
      error: 'No se pudo inicializar la clave pública Ed25519.',
    };
  }

  if (!verified) {
    return {
      valid: false,
      expired: false,
      payload: null,
      normalizedCode: code,
      error: 'Firma criptográfica Ed25519 inválida. El código fue alterado o no es auténtico.',
    };
  }

  let parsed: unknown;
  try {
    const jsonText = Buffer.from(payloadB64, 'base64url').toString('utf8');
    parsed = JSON.parse(jsonText);
  } catch {
    return { valid: false, expired: false, payload: null, normalizedCode: code, error: 'Carga de licencia ilegible.' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false, expired: false, payload: null, normalizedCode: code, error: 'Estructura de licencia inválida.' };
  }

  const obj = parsed as Record<string, unknown>;
  const expectedKid = options?.expectedKeyId ?? INTENZA_LICENSE_KEY_ID;
  const plan = obj.plan as LicensePlanId;
  if (obj.v !== 1 || obj.kid !== expectedKid) {
    return { valid: false, expired: false, payload: null, normalizedCode: code, error: 'Versión o identificador de clave no compatible.' };
  }
  if (!VALID_PLANS.has(plan) || PLAN_CODE_TO_ID[planCode] !== plan) {
    return { valid: false, expired: false, payload: null, normalizedCode: code, error: 'Plan de licencia inconsistente.' };
  }
  if (typeof obj.id !== 'string' || obj.id.trim().length < 4 || typeof obj.holder !== 'string' || !obj.holder.trim()) {
    return { valid: false, expired: false, payload: null, normalizedCode: code, error: 'Faltan datos obligatorios del titular o ID.' };
  }
  const seats = typeof obj.seats === 'number' && Number.isInteger(obj.seats) && obj.seats >= 1 && obj.seats <= 500 ? obj.seats : 1;
  if (!isIsoDate(obj.issuedAt)) {
    return { valid: false, expired: false, payload: null, normalizedCode: code, error: 'Fecha de emisión inválida.' };
  }
  if (obj.expiresAt !== null && obj.expiresAt !== undefined && !isIsoDate(obj.expiresAt)) {
    return { valid: false, expired: false, payload: null, normalizedCode: code, error: 'Fecha de vencimiento inválida.' };
  }

  const payload: LicensePayload = {
    v: 1,
    kid: String(obj.kid),
    id: obj.id.trim(),
    plan,
    holder: obj.holder.trim(),
    email: typeof obj.email === 'string' && obj.email.trim() ? obj.email.trim() : undefined,
    seats,
    issuedAt: obj.issuedAt,
    expiresAt: typeof obj.expiresAt === 'string' ? obj.expiresAt : null,
  };

  const nowMs = options?.nowMs ?? Date.now();
  const expired = payload.expiresAt !== null && Date.parse(payload.expiresAt) < nowMs;

  return {
    valid: !expired,
    expired,
    payload,
    normalizedCode: code,
    error: expired ? `La licencia expiró el ${payload.expiresAt!.slice(0, 10)}.` : undefined,
  };
}

/**
 * Signs a canonical INTENZA license payload with an Ed25519 private key PEM.
 * Used by local CLI tooling (`scripts/generateLicense.mjs`) and unit tests — NEVER called in app runtime.
 */
export function signLicensePayload(payload: LicensePayload, privateKeyPem: string): string {
  const planMeta = LICENSE_PLAN_META[payload.plan];
  if (!planMeta) {
    throw new Error(`Unsupported plan: ${String(payload.plan)}`);
  }
  const canonical: LicensePayload = {
    v: 1,
    kid: payload.kid,
    id: payload.id.trim(),
    plan: payload.plan,
    holder: payload.holder.trim(),
    ...(payload.email ? { email: payload.email.trim() } : {}),
    seats: payload.seats,
    issuedAt: payload.issuedAt,
    expiresAt: payload.expiresAt,
  };
  const payloadB64 = Buffer.from(JSON.stringify(canonical), 'utf8').toString('base64url');
  const signingInput = `INTZ-1-${planMeta.code}-${payloadB64}`;
  const privKey = crypto.createPrivateKey(privateKeyPem);
  const sig = crypto.sign(null, Buffer.from(signingInput, 'utf8'), privKey);
  return `${signingInput}.${sig.toString('base64url')}`;
}

export const LICENSE_FILE_NAME = 'license.intenza';

interface StoredLicenseFile {
  schema: 'intenza-license-store-v1';
  code: string;
  activatedAt: string;
}

export function getLicenseFilePath(userDataDir: string): string {
  return path.join(userDataDir, LICENSE_FILE_NAME);
}

export function getStoredLicenseStatus(
  userDataDir: string,
  options?: { publicKeyPem?: string; expectedKeyId?: string; nowMs?: number }
): LicenseStatusSnapshot {
  const filePath = getLicenseFilePath(userDataDir);
  const openAccessBase: LicenseStatusSnapshot = {
    mode: 'open_access',
    enforcementEnabled: LICENSING_ENFORCEMENT,
    allFeaturesUnlocked: !LICENSING_ENFORCEMENT,
    active: false,
    expired: false,
    keyId: options?.expectedKeyId ?? INTENZA_LICENSE_KEY_ID,
    plan: null,
    planLabel: 'Acceso Abierto',
    license: null,
    codePreview: null,
    activatedAt: null,
  };

  if (!fs.existsSync(filePath)) {
    return openAccessBase;
  }

  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    if (raw.length > 16 * 1024) {
      return { ...openAccessBase, error: 'Archivo de licencia corrupto (tamaño excesivo).' };
    }
    const parsed = JSON.parse(raw) as Partial<StoredLicenseFile>;
    if (!parsed || typeof parsed.code !== 'string') {
      return { ...openAccessBase, error: 'Archivo de licencia inválido.' };
    }
    const check = verifyLicenseCode(parsed.code, options);
    if (check.valid && check.payload) {
      return {
        mode: 'licensed',
        enforcementEnabled: LICENSING_ENFORCEMENT,
        allFeaturesUnlocked: true,
        active: true,
        expired: false,
        keyId: check.payload.kid,
        plan: check.payload.plan,
        planLabel: LICENSE_PLAN_META[check.payload.plan].label,
        license: check.payload,
        codePreview: maskLicenseCode(check.normalizedCode),
        activatedAt: typeof parsed.activatedAt === 'string' ? parsed.activatedAt : check.payload.issuedAt,
      };
    }
    return {
      ...openAccessBase,
      expired: check.expired,
      plan: check.payload?.plan ?? null,
      planLabel: check.expired && check.payload ? `${LICENSE_PLAN_META[check.payload.plan].label} (Expirada)` : 'Acceso Abierto',
      license: check.payload,
      codePreview: check.normalizedCode ? maskLicenseCode(check.normalizedCode) : null,
      activatedAt: typeof parsed.activatedAt === 'string' ? parsed.activatedAt : null,
      error: check.error,
    };
  } catch {
    return { ...openAccessBase, error: 'No se pudo leer el archivo local de licencia.' };
  }
}

export function activateLicenseCode(
  userDataDir: string,
  rawCode: string,
  options?: { publicKeyPem?: string; expectedKeyId?: string; nowMs?: number }
): { ok: boolean; status: LicenseStatusSnapshot; error?: string } {
  const check = verifyLicenseCode(rawCode, options);
  if (!check.valid || !check.payload) {
    return {
      ok: false,
      status: getStoredLicenseStatus(userDataDir, options),
      error: check.error || 'Código de licencia inválido.',
    };
  }

  const target = getLicenseFilePath(userDataDir);
  const tmp = `${target}.tmp`;
  const record: StoredLicenseFile = {
    schema: 'intenza-license-store-v1',
    code: check.normalizedCode,
    activatedAt: new Date(options?.nowMs ?? Date.now()).toISOString(),
  };

  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2), 'utf8');
    fs.renameSync(tmp, target);
    const status = getStoredLicenseStatus(userDataDir, options);
    return { ok: true, status };
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore cleanup error
    }
    return {
      ok: false,
      status: getStoredLicenseStatus(userDataDir, options),
      error: err instanceof Error ? err.message : 'No se pudo guardar la licencia.',
    };
  }
}

export function deactivateStoredLicense(
  userDataDir: string,
  options?: { publicKeyPem?: string; expectedKeyId?: string; nowMs?: number }
): { ok: boolean; status: LicenseStatusSnapshot } {
  const target = getLicenseFilePath(userDataDir);
  try {
    if (fs.existsSync(target)) {
      fs.unlinkSync(target);
    }
  } catch {
    // ignore
  }
  return {
    ok: true,
    status: getStoredLicenseStatus(userDataDir, options),
  };
}
