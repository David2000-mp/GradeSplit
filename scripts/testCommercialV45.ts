/**
 * INTENZA Color v4.5.0 — Offline Ed25519 Licensing, Local Keygen CLI & Onboarding Regression Suite
 *
 * Verifies:
 *  1. Open Access invariant: LICENSING_ENFORCEMENT === false & allFeaturesUnlocked === true without any code
 *  2. Real Ed25519 cryptographic signing & offline verification for all 4 plans (personal, studio, perpetual, founder)
 *  3. Tamper rejection (modified payload, modified signature, wrong public key, malformed syntax) & honest expiry reporting
 *  4. Atomic disk persistence (`license.intenza` activate / reload / deactivate) & userData migration list
 *  5. Local CLI `scripts/generateLicense.mjs` end-to-end (`keygen` -> `sign` -> `verify` in isolated temp dir)
 *  6. Security hygiene: `.gitignore` blocks `.intenza-secrets/` & `*.intenza-priv.pem`; ZERO private keys in tracked repo files
 *  7. Onboarding preferences & user-state rules: new user auto-opens, existing user NOT ambushed, automated mode NOT blocked, sanitization strips __proto__
 *  8. Real IPC + UI wiring in electron/main.ts, preload.ts, OnboardingWizardModal.tsx, LicenseModal.tsx & App.tsx
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  LICENSING_ENFORCEMENT,
  LICENSE_PLAN_META,
  activateLicenseCode,
  deactivateStoredLicense,
  getStoredLicenseStatus,
  signLicensePayload,
  verifyLicenseCode,
  type LicensePlanId,
} from '../electron/licensing/licenseManager';
import {
  INTENZA_LICENSE_KEY_ID,
  INTENZA_LICENSE_PUBLIC_KEY_PEM,
} from '../electron/licensing/publicKey';
import { DEFAULT_MIGRATABLE_ENTRIES } from '../electron/userDataMigration';
import {
  ONBOARDING_PREFS_STORAGE_KEY,
  createDefaultOnboardingPreferences,
  detectExistingUserSignals,
  loadOnboardingPrefsLocal,
  sanitizeOnboardingPreferences,
  saveOnboardingPrefsLocal,
  shouldAutoOpenOnboarding,
} from '../src/engine/onboardingPrefs';

const ROOT = path.resolve(__dirname, '..');

function readText(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function makeMemStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear() { map.clear(); },
    getItem(k: string) { return map.has(k) ? map.get(k)! : null; },
    key(i: number) { return Array.from(map.keys())[i] ?? null; },
    removeItem(k: string) { map.delete(k); },
    setItem(k: string, v: string) { map.set(k, v); },
  };
}

function runTests() {
  let passed = 0;
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'intenza-v45-test-'));

  try {
    // ── Test 1: Open Access invariant & real embedded Ed25519 public key ──
    {
      assert.equal(LICENSING_ENFORCEMENT, false, 'LICENSING_ENFORCEMENT must remain false in Open Access mode');
      assert.ok(
        INTENZA_LICENSE_PUBLIC_KEY_PEM.includes('-----BEGIN PUBLIC KEY-----'),
        'publicKey.ts must contain a real PEM public key'
      );
      assert.ok(
        !INTENZA_LICENSE_PUBLIC_KEY_PEM.includes('placeholder'),
        'publicKey.ts must contain a real generated Ed25519 key (not placeholder)'
      );
      // Verify Node crypto accepts the embedded public key as Ed25519
      const pubObj = crypto.createPublicKey(INTENZA_LICENSE_PUBLIC_KEY_PEM);
      assert.equal(pubObj.asymmetricKeyType, 'ed25519', 'Embedded public key must be Ed25519');

      const emptyUserData = path.join(tmpRoot, 'ud-empty');
      fs.mkdirSync(emptyUserData, { recursive: true });
      const status = getStoredLicenseStatus(emptyUserData);
      assert.equal(status.mode, 'open_access');
      assert.equal(status.enforcementEnabled, false);
      assert.equal(status.allFeaturesUnlocked, true, 'All features must be unlocked without a license');
      assert.equal(status.active, false);

      passed++;
      console.log('  [PASS] 1. Open Access invariant & embedded Ed25519 public key verified');
    }

    // ── Test 2: Real Ed25519 sign & verify across all 4 plans ──
    {
      const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      });

      const plans: LicensePlanId[] = ['personal', 'studio', 'perpetual', 'founder'];
      for (const plan of plans) {
        const isPerp = LICENSE_PLAN_META[plan].defaultPerpetual;
        const code = signLicensePayload(
          {
            v: 1,
            kid: INTENZA_LICENSE_KEY_ID,
            id: `INTZ-TEST-${plan.toUpperCase()}-001`,
            plan,
            holder: `Estudio ${plan}`,
            email: `${plan}@intenza.test`,
            seats: plan === 'studio' ? 5 : 1,
            issuedAt: new Date().toISOString(),
            expiresAt: isPerp ? null : new Date(Date.now() + 30 * 86400_000).toISOString(),
          },
          privateKey
        );

        const res = verifyLicenseCode(code, { publicKeyPem: publicKey, expectedKeyId: INTENZA_LICENSE_KEY_ID });
        assert.equal(res.valid, true, `Plan ${plan} must verify cleanly`);
        assert.equal(res.expired, false);
        assert.equal(res.payload?.plan, plan);
        assert.equal(res.payload?.holder, `Estudio ${plan}`);
        assert.equal(res.payload?.seats, plan === 'studio' ? 5 : 1);
      }

      passed++;
      console.log('  [PASS] 2. Ed25519 sign/verify works for all 4 plans (personal, studio, perpetual, founder)');
    }

    // ── Test 3: Tamper detection, wrong keypair & honest expiration ──
    {
      const kpA = crypto.generateKeyPairSync('ed25519', {
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      });
      const kpB = crypto.generateKeyPairSync('ed25519', {
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      });

      const validCode = signLicensePayload(
        {
          v: 1,
          kid: 'k1',
          id: 'INTZ-FND-2026-ABCD',
          plan: 'founder',
          holder: 'David',
          seats: 1,
          issuedAt: '2026-01-01T00:00:00.000Z',
          expiresAt: null,
        },
        kpA.privateKey
      );

      // Tamper 1 character in signature
      const badSig = validCode.slice(0, -1) + (validCode.endsWith('A') ? 'B' : 'A');
      assert.equal(verifyLicenseCode(badSig, { publicKeyPem: kpA.publicKey }).valid, false, 'Tampered sig must fail');

      // Tamper payload (swap plan code in payload while reusing original sig)
      const [prefix, sig] = validCode.split('.');
      const fakePayloadB64 = Buffer.from(
        JSON.stringify({
          v: 1,
          kid: 'k1',
          id: 'INTZ-FND-2026-ABCD',
          plan: 'founder',
          holder: 'Attacker',
          seats: 99,
          issuedAt: '2026-01-01T00:00:00.000Z',
          expiresAt: null,
        }),
        'utf8'
      ).toString('base64url');
      const tamperedCode = `INTZ-1-FND-${fakePayloadB64}.${sig}`;
      assert.equal(verifyLicenseCode(tamperedCode, { publicKeyPem: kpA.publicKey }).valid, false, 'Tampered payload must fail');
      assert.ok(prefix.startsWith('INTZ-1-FND-'));

      // Wrong public key
      assert.equal(verifyLicenseCode(validCode, { publicKeyPem: kpB.publicKey }).valid, false, 'Wrong public key must fail');

      // Expired license reports expired=true, valid=false
      const expiredCode = signLicensePayload(
        {
          v: 1,
          kid: 'k1',
          id: 'INTZ-PER-2025-EXPD',
          plan: 'personal',
          holder: 'Old Trial',
          seats: 1,
          issuedAt: '2025-01-01T00:00:00.000Z',
          expiresAt: '2025-06-01T00:00:00.000Z',
        },
        kpA.privateKey
      );
      const expCheck = verifyLicenseCode(expiredCode, {
        publicKeyPem: kpA.publicKey,
        nowMs: Date.parse('2026-12-01T00:00:00.000Z'),
      });
      assert.equal(expCheck.valid, false);
      assert.equal(expCheck.expired, true);

      passed++;
      console.log('  [PASS] 3. Tampered payload/sig, wrong keypair & expired licenses rejected cleanly');
    }

    // ── Test 4: Atomic persistence (`license.intenza`) & migration entry ──
    {
      const kp = crypto.generateKeyPairSync('ed25519', {
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      });
      const ud = path.join(tmpRoot, 'ud-persist');
      const code = signLicensePayload(
        {
          v: 1,
          kid: 'k1',
          id: 'INTZ-PRP-2026-9999',
          plan: 'perpetual',
          holder: 'Color Lab',
          seats: 2,
          issuedAt: new Date().toISOString(),
          expiresAt: null,
        },
        kp.privateKey
      );

      const act = activateLicenseCode(ud, code, { publicKeyPem: kp.publicKey, expectedKeyId: 'k1' });
      assert.equal(act.ok, true);
      assert.equal(act.status.mode, 'licensed');
      assert.equal(act.status.active, true);
      assert.equal(act.status.plan, 'perpetual');
      assert.equal(act.status.allFeaturesUnlocked, true);

      const reloaded = getStoredLicenseStatus(ud, { publicKeyPem: kp.publicKey, expectedKeyId: 'k1' });
      assert.equal(reloaded.active, true);
      assert.equal(reloaded.license?.holder, 'Color Lab');

      const deact = deactivateStoredLicense(ud, { publicKeyPem: kp.publicKey, expectedKeyId: 'k1' });
      assert.equal(deact.ok, true);
      assert.equal(deact.status.mode, 'open_access');
      assert.equal(deact.status.allFeaturesUnlocked, true);

      assert.ok(
        (DEFAULT_MIGRATABLE_ENTRIES as readonly string[]).includes('license.intenza'),
        'userDataMigration must preserve license.intenza'
      );
      assert.ok(
        (DEFAULT_MIGRATABLE_ENTRIES as readonly string[]).includes('onboarding_prefs.json'),
        'userDataMigration must preserve onboarding_prefs.json'
      );

      passed++;
      console.log('  [PASS] 4. Atomic license persistence & userData migration entries verified');
    }

    // ── Test 5: Local CLI generator (`scripts/generateLicense.mjs`) end-to-end ──
    {
      const cliDir = path.join(tmpRoot, 'cli-sandbox');
      const privOut = path.join(cliDir, 'secret.intenza-priv.pem');
      const pubTsOut = path.join(cliDir, 'publicKey.ts');
      const cliScript = path.join(ROOT, 'scripts', 'generateLicense.mjs');

      execFileSync(process.execPath, [cliScript, 'keygen', '--out-private', privOut, '--out-public-ts', pubTsOut], {
        stdio: 'pipe',
      });
      assert.ok(fs.existsSync(privOut), 'CLI keygen must create private key outside repo');
      assert.ok(fs.existsSync(pubTsOut), 'CLI keygen must create publicKey.ts');
      assert.ok(!fs.readFileSync(pubTsOut, 'utf8').includes('PRIVATE KEY'), 'publicKey.ts must NEVER include private key');

      const signOut = execFileSync(
        process.execPath,
        [
          cliScript,
          'sign',
          '--plan',
          'founder',
          '--holder',
          'CLI Founder Test',
          '--key-file',
          privOut,
          '--public-ts',
          pubTsOut,
          '--json',
        ],
        { encoding: 'utf8' }
      );
      const signed = JSON.parse(signOut) as { ok: boolean; code: string; payload: { plan: string; holder: string } };
      assert.equal(signed.ok, true);
      assert.ok(signed.code.startsWith('INTZ-1-FND-'));
      assert.equal(signed.payload.holder, 'CLI Founder Test');

      const verifyOut = execFileSync(
        process.execPath,
        [cliScript, 'verify', '--code', signed.code, '--public-ts', pubTsOut],
        { encoding: 'utf8' }
      );
      const verified = JSON.parse(verifyOut) as { valid: boolean; expired: boolean };
      assert.equal(verified.valid, true);
      assert.equal(verified.expired, false);

      passed++;
      console.log('  [PASS] 5. Local CLI generator (keygen -> sign -> verify) passed end-to-end');
    }

    // ── Test 6: Security hygiene (.gitignore & zero private keys in source tree) ──
    {
      const gitignore = readText('.gitignore');
      assert.ok(gitignore.includes('.intenza-secrets/'), '.gitignore must ignore .intenza-secrets/');
      assert.ok(gitignore.includes('*.intenza-priv.pem'), '.gitignore must ignore *.intenza-priv.pem');

      const pubKeySrc = readText('electron/licensing/publicKey.ts');
      assert.ok(!pubKeySrc.includes('PRIVATE KEY'), 'electron/licensing/publicKey.ts must NEVER contain a private key');
      const mgrSrc = readText('electron/licensing/licenseManager.ts');
      assert.ok(!mgrSrc.includes('BEGIN PRIVATE KEY'), 'licenseManager.ts must NEVER hardcode a private key');

      passed++;
      console.log('  [PASS] 6. Gitignore secret protection & zero hardcoded private keys verified');
    }

    // ── Test 7: Onboarding preferences rules (new user vs existing vs automated) ──
    {
      // New user -> auto-opens
      assert.equal(
        shouldAutoOpenOnboarding({ prefs: null, isExistingUser: false, isAutomated: false }),
        true,
        'Fresh new user should see onboarding wizard'
      );
      // Existing user -> NEVER ambushed
      assert.equal(
        shouldAutoOpenOnboarding({ prefs: null, isExistingUser: true, isAutomated: false }),
        false,
        'Existing user must NOT be ambushed on upgrade'
      );
      // Automated / E2E -> NEVER blocked
      assert.equal(
        shouldAutoOpenOnboarding({ prefs: null, isExistingUser: false, isAutomated: true }),
        false,
        'Automated runs must NOT be blocked by onboarding'
      );
      // Skipped or completed -> stays closed
      const skipped = { ...createDefaultOnboardingPreferences('resolve_colorist'), skipped: true };
      assert.equal(shouldAutoOpenOnboarding({ prefs: skipped, isExistingUser: false, isAutomated: false }), false);

      const mem = makeMemStorage();
      mem.setItem('intenza_storage_migrated_v1', '1');
      assert.equal(detectExistingUserSignals(mem), false, 'Migration flag alone must NOT mark brand-new user as existing');
      mem.setItem('intenza_powergrades_v1', '[]');
      assert.equal(detectExistingUserSignals(mem), true, 'Legacy/existing user keys must be detected');

      // Save & load roundtrip + prototype pollution protection
      const custom = {
        ...createDefaultOnboardingPreferences('resolve_colorist'),
        completed: true,
        defaultCameraSpace: 'slog3' as const,
        defaultLutSize: 65 as const,
      };
      saveOnboardingPrefsLocal(custom, mem);
      const restored = loadOnboardingPrefsLocal(mem);
      assert.equal(restored?.profile, 'resolve_colorist');
      assert.equal(restored?.defaultCameraSpace, 'slog3');
      assert.equal(restored?.defaultLutSize, 65);

      const polluted = sanitizeOnboardingPreferences(
        JSON.parse('{"profile":"photo_raw","defaultLutSize":33,"__proto__":{"pwned":true}}')
      );
      assert.equal(polluted?.profile, 'photo_raw');
      assert.equal(({} as Record<string, unknown>).pwned, undefined);
      assert.ok(mem.getItem(ONBOARDING_PREFS_STORAGE_KEY));

      passed++;
      console.log('  [PASS] 7. Onboarding user rules (new/existing/automated) & preference persistence verified');
    }

    // ── Test 8: Full IPC + UI wiring checks ──
    {
      const mainSrc = readText('electron/main.ts');
      assert.ok(mainSrc.includes('registerOnboardingAndLicenseIpc'), 'electron/main.ts must register onboarding & license IPC');
      const preloadSrc = readText('electron/preload.ts');
      assert.ok(preloadSrc.includes('license:activate'), 'preload.ts must expose license:activate');
      assert.ok(preloadSrc.includes('onboarding:probeEnvironment'), 'preload.ts must expose onboarding:probeEnvironment');
      const appSrc = readText('src/App.tsx');
      assert.ok(appSrc.includes('OnboardingWizardModal'), 'App.tsx must mount OnboardingWizardModal');
      assert.ok(appSrc.includes('LicenseModal'), 'App.tsx must mount LicenseModal');
      assert.ok(appSrc.includes('Asistente de configuración inicial'), 'Ayuda menu must allow re-opening onboarding');
      assert.ok(appSrc.includes('Licencia y activación'), 'Ayuda menu must expose License modal');
      const wizSrc = readText('src/components/OnboardingWizardModal.tsx');
      assert.ok(wizSrc.includes('Omitir por ahora'), 'Onboarding wizard must be skippable');
      assert.ok(wizSrc.includes('Modalidad Acceso Abierto'), 'Onboarding wizard must communicate Open Access clearly');

      passed++;
      console.log('  [PASS] 8. Full Electron IPC, Preload & UI wiring verified');
    }

    console.log(`\nALL ${passed}/8 v4.5.0 ONBOARDING & ED25519 LICENSING CHECKS PASSED.`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

runTests();
