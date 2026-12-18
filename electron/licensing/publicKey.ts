/**
 * INTENZA Color — Ed25519 Public Verification Key
 *
 * SECURITY:
 *  - This file contains ONLY the public SPKI verification key (safe to distribute inside the app).
 *  - The corresponding private signing key MUST remain outside version control
 *    (`.intenza-secrets/intenza-ed25519-private.pem`, ignored by `.gitignore`).
 *  - Rotate or regenerate using: `npm run license:keygen -- --force`
 */

export const INTENZA_LICENSE_KEY_ID = 'k1';

export const INTENZA_LICENSE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAWVDl5+ueP9EgaOMSCtnodwOKYocIZua/4hkjEi8YUBM=
-----END PUBLIC KEY-----
`;
