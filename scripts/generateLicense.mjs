#!/usr/bin/env node
/**
 * INTENZA Color — Local Ed25519 Keygen & License Code Generator CLI
 *
 * SECURITY:
 *  - Private signing keys are stored in `.intenza-secrets/intenza-ed25519-private.pem` (gitignored).
 *  - Only the public SPKI PEM is written into `electron/licensing/publicKey.ts`.
 *  - NEVER commit `.intenza-secrets/` or any `*.intenza-priv.pem` file to version control.
 *
 * Usage:
 *   npm run license:keygen [-- --force] [-- --kid k1] [-- --out-private <path>]
 *   npm run license:sign -- --plan founder --holder "David Studio" [--email d@studio.com] [--seats 1] [--days 365 | --perpetual]
 *   npm run license:verify -- --code "INTZ-1-FND-..."
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const DEFAULT_PRIVATE_KEY_PATH = path.join(ROOT, '.intenza-secrets', 'intenza-ed25519-private.pem');
const DEFAULT_PUBLIC_KEY_TS_PATH = path.join(ROOT, 'electron', 'licensing', 'publicKey.ts');

const PLAN_CODES = {
  personal: { code: 'PER', defaultPerpetual: false, defaultDays: 365 },
  studio: { code: 'STU', defaultPerpetual: false, defaultDays: 365 },
  perpetual: { code: 'PRP', defaultPerpetual: true, defaultDays: null },
  founder: { code: 'FND', defaultPerpetual: true, defaultDays: null },
};

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

function readPublicKeyMeta(pubTsPath) {
  const src = fs.readFileSync(pubTsPath, 'utf8');
  const kidMatch = /INTENZA_LICENSE_KEY_ID\s*=\s*['"]([^'"]+)['"]/.exec(src);
  const pemMatch = /(-----BEGIN PUBLIC KEY-----[\s\S]+?-----END PUBLIC KEY-----)/.exec(src);
  if (!pemMatch) {
    throw new Error(`No public key PEM found in ${pubTsPath}`);
  }
  return {
    kid: kidMatch ? kidMatch[1] : 'k1',
    publicKeyPem: `${pemMatch[1].trim()}\n`,
  };
}

function cmdKeygen(args) {
  const privPath = path.resolve(String(args['out-private'] || process.env.INTENZA_LICENSE_PRIVATE_KEY_PATH || DEFAULT_PRIVATE_KEY_PATH));
  const pubTsPath = path.resolve(String(args['out-public-ts'] || DEFAULT_PUBLIC_KEY_TS_PATH));
  const kid = String(args.kid || 'k1');
  const force = Boolean(args.force);

  if (fs.existsSync(privPath) && !force) {
    console.error(`[ERROR] Ya existe una clave privada en: ${privPath}`);
    console.error('        Usa --force solo si deseas rotar claves (invalidará códigos emitidos con la clave anterior).');
    process.exit(1);
  }

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  fs.mkdirSync(path.dirname(privPath), { recursive: true });
  fs.writeFileSync(privPath, privateKey, { encoding: 'utf8', mode: 0o600 });

  const tsContent = `/**
 * INTENZA Color — Ed25519 Public Verification Key
 *
 * SECURITY:
 *  - This file contains ONLY the public SPKI verification key (safe to distribute inside the app).
 *  - The corresponding private signing key MUST remain outside version control
 *    (\`.intenza-secrets/intenza-ed25519-private.pem\`, ignored by \`.gitignore\`).
 *  - Rotate or regenerate using: \`npm run license:keygen -- --force\`
 */

export const INTENZA_LICENSE_KEY_ID = '${kid}';

export const INTENZA_LICENSE_PUBLIC_KEY_PEM = \`${publicKey.trim()}
\`;
`;

  fs.mkdirSync(path.dirname(pubTsPath), { recursive: true });
  fs.writeFileSync(pubTsPath, tsContent, 'utf8');

  console.log('=== INTENZA Ed25519 Keypair Generated ===');
  console.log(`  Key ID:      ${kid}`);
  console.log(`  Private key: ${privPath}  (KEEP SECRET — gitignored)`);
  console.log(`  Public key:  ${pubTsPath} (safe to commit)`);
}

function cmdSign(args) {
  const plan = String(args.plan || 'founder').toLowerCase();
  const planInfo = PLAN_CODES[plan];
  if (!planInfo) {
    console.error(`[ERROR] Plan inválido "${plan}". Usa uno de: ${Object.keys(PLAN_CODES).join(', ')}`);
    process.exit(1);
  }

  const holder = String(args.holder || 'INTENZA Studio User').trim();
  if (!holder) {
    console.error('[ERROR] Debes indicar --holder "Nombre o Estudio".');
    process.exit(1);
  }

  const privPath = path.resolve(String(args['key-file'] || process.env.INTENZA_LICENSE_PRIVATE_KEY_PATH || DEFAULT_PRIVATE_KEY_PATH));
  const pubTsPath = path.resolve(String(args['public-ts'] || DEFAULT_PUBLIC_KEY_TS_PATH));

  if (!fs.existsSync(privPath)) {
    console.error(`[ERROR] No se encontró la clave privada en: ${privPath}`);
    console.error('        Genera primero un par de claves con: npm run license:keygen');
    process.exit(1);
  }

  const privateKeyPem = fs.readFileSync(privPath, 'utf8');
  const { kid, publicKeyPem } = readPublicKeyMeta(pubTsPath);

  const seats = Math.max(1, Math.min(500, Number.parseInt(String(args.seats || '1'), 10) || 1));
  const issuedAt = new Date().toISOString();

  let expiresAt = null;
  if (args.perpetual) {
    expiresAt = null;
  } else if (args.days !== undefined) {
    const days = Number.parseInt(String(args.days), 10);
    if (!Number.isFinite(days) || days <= 0) {
      console.error('[ERROR] --days debe ser un entero positivo.');
      process.exit(1);
    }
    expiresAt = new Date(Date.now() + days * 86400_000).toISOString();
  } else if (!planInfo.defaultPerpetual && planInfo.defaultDays) {
    expiresAt = new Date(Date.now() + planInfo.defaultDays * 86400_000).toISOString();
  }

  const randomSuffix = crypto.randomBytes(4).toString('hex').toUpperCase();
  const id = String(args.id || `INTZ-${planInfo.code}-${new Date().getUTCFullYear()}-${randomSuffix}`);

  const payload = {
    v: 1,
    kid,
    id,
    plan,
    holder,
    ...(args.email ? { email: String(args.email).trim() } : {}),
    seats,
    issuedAt,
    expiresAt,
  };

  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signingInput = `INTZ-1-${planInfo.code}-${payloadB64}`;
  const privKeyObj = crypto.createPrivateKey(privateKeyPem);
  const signature = crypto.sign(null, Buffer.from(signingInput, 'utf8'), privKeyObj);
  const code = `${signingInput}.${signature.toString('base64url')}`;

  // Self-verify against the app's public key before outputting
  const pubKeyObj = crypto.createPublicKey(publicKeyPem);
  const ok = crypto.verify(null, Buffer.from(signingInput, 'utf8'), pubKeyObj, signature);
  if (!ok) {
    console.error('[ERROR] La clave privada no coincide con la clave pública incrustada en electron/licensing/publicKey.ts.');
    process.exit(1);
  }

  if (args.json) {
    console.log(JSON.stringify({ ok: true, code, payload }, null, 2));
    return;
  }

  console.log('=== INTENZA Color — Licencia Firmada Ed25519 ===');
  console.log(`  ID:        ${payload.id}`);
  console.log(`  Plan:      ${payload.plan.toUpperCase()} (${planInfo.code})`);
  console.log(`  Titular:   ${payload.holder}${payload.email ? ` <${payload.email}>` : ''}`);
  console.log(`  Asientos:  ${payload.seats}`);
  console.log(`  Emisión:   ${payload.issuedAt}`);
  console.log(`  Vigencia:  ${payload.expiresAt ?? 'Perpetua (sin vencimiento)'}`);
  console.log(`  Verify:    PASS (Ed25519 contra publicKey.ts [${kid}])`);
  console.log('\nCÓDIGO DE ACTIVACIÓN:\n');
  console.log(code);
  console.log('');
}

function cmdVerify(args) {
  const code = String(args.code || args._[1] || '').trim().replace(/\s+/g, '');
  const pubTsPath = path.resolve(String(args['public-ts'] || DEFAULT_PUBLIC_KEY_TS_PATH));
  if (!code) {
    console.error('[ERROR] Indica --code "INTZ-1-..."');
    process.exit(1);
  }
  const dotIdx = code.indexOf('.');
  if (dotIdx <= 0 || dotIdx !== code.lastIndexOf('.')) {
    console.error('[FAIL] Formato inválido.');
    process.exit(1);
  }
  const signingInput = code.slice(0, dotIdx);
  const sigB64 = code.slice(dotIdx + 1);
  const match = /^INTZ-1-(PER|STU|PRP|FND)-([A-Za-z0-9_-]+)$/.exec(signingInput);
  if (!match) {
    console.error('[FAIL] Prefijo inválido.');
    process.exit(1);
  }
  const { publicKeyPem } = readPublicKeyMeta(pubTsPath);
  const sigBytes = Buffer.from(sigB64, 'base64url');
  const pubKeyObj = crypto.createPublicKey(publicKeyPem);
  const ok = crypto.verify(null, Buffer.from(signingInput, 'utf8'), pubKeyObj, sigBytes);
  if (!ok) {
    console.error('[FAIL] Firma criptográfica Ed25519 INVÁLIDA.');
    process.exit(1);
  }
  const payload = JSON.parse(Buffer.from(match[2], 'base64url').toString('utf8'));
  const expired = payload.expiresAt && Date.parse(payload.expiresAt) < Date.now();
  console.log(JSON.stringify({ valid: !expired, expired: Boolean(expired), payload }, null, 2));
  if (expired) process.exit(2);
}

const args = parseArgs(process.argv.slice(2));
const cmd = args._[0] || 'help';

if (cmd === 'keygen') {
  cmdKeygen(args);
} else if (cmd === 'sign') {
  cmdSign(args);
} else if (cmd === 'verify') {
  cmdVerify(args);
} else {
  console.log(`INTENZA Color — Generador Local de Licencias Ed25519

Comandos:
  npm run license:keygen
      Genera par de llaves Ed25519 (privada en .intenza-secrets/, pública en electron/licensing/publicKey.ts).

  npm run license:sign -- --plan <personal|studio|perpetual|founder> --holder "Nombre" [--email correo] [--seats 1] [--days 365 | --perpetual]
      Firma y valida localmente un código de licencia INTENZA.

  npm run license:verify -- --code "INTZ-1-..."
      Verifica offline la firma Ed25519 de un código contra la clave pública de la app.
`);
}
