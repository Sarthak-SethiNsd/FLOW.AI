/**
 * Firebase Admin SDK Initialization — Server-Side Only
 *
 * This module initializes the Firebase Admin SDK, which runs with elevated
 * privileges on the server and is NOT subject to Firestore Security Rules.
 * It is used exclusively by server-side API routes for:
 *   - Cryptographic Firebase ID token verification (getAdminAuth / verifyBearerToken)
 *   - Authoritative Firestore quota operations (getAdminDb via quota.js)
 *
 * The client-side Firebase SDK (firebase.js) is completely separate and
 * continues to be used for browser authentication only.
 *
 * Validation and sanitization rules live in `./firebaseAdminConfig.js` so they
 * are shared verbatim with unit tests and the local readiness check script.
 *
 * Supported server-side environment variables:
 *   Option 1 (single JSON variable):
 *     FIREBASE_SERVICE_ACCOUNT_KEY   - Full service account JSON string
 *   Option 2 (discrete variables):
 *     FIREBASE_ADMIN_PROJECT_ID      - Firebase project ID (optional; falls back to NEXT_PUBLIC_FIREBASE_PROJECT_ID)
 *     FIREBASE_ADMIN_CLIENT_EMAIL    - Service account email
 *     FIREBASE_ADMIN_PRIVATE_KEY     - Service account private key (PEM format)
 *
 * GOOGLE_APPLICATION_CREDENTIALS and Application Default Credentials (ADC) are
 * not used.
 *
 * DO NOT place private credentials in NEXT_PUBLIC_* variables.
 * DO NOT hard-code any of these values in source code.
 * DO NOT commit any service account JSON file to the repository.
 */

import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import {
  AdminConfigError,
  resolveAdminConfig,
  getAdminReadinessReport,
  getSanitizedAdminInitError,
} from '@/lib/firebaseAdminConfig';

export { AdminConfigError, resolveAdminConfig, getAdminReadinessReport };

/**
 * Lazily initializes the Admin SDK singleton exactly once per Node.js process.
 */
function initAdminApp() {
  if (getApps().length > 0) {
    return getApps()[0];
  }

  const config = resolveAdminConfig(process.env);
  if (!config.ok) {
    throw new AdminConfigError(config.code, config.error);
  }

  try {
    return initializeApp({
      credential: cert({
        projectId: config.projectId,
        clientEmail: config.clientEmail,
        privateKey: config.privateKey,
      }),
    });
  } catch {
    throw new AdminConfigError(
      'invalid_credential',
      '[firebaseAdmin] Failed to initialize Firebase Admin credential.'
    );
  }
}

let _adminDb = null;
let _adminAuth = null;

export function getAdminDb() {
  if (!_adminDb) {
    initAdminApp();
    _adminDb = getFirestore();
  }
  return _adminDb;
}

export function getAdminAuth() {
  if (!_adminAuth) {
    initAdminApp();
    _adminAuth = getAuth();
  }
  return _adminAuth;
}

/**
 * Cryptographically verifies the Firebase ID token from the Authorization header.
 * Fail-closed: never decodes unverified JWT payloads and never falls back to client-supplied UIDs.
 *
 * Returns:
 *   { ok: true, uid: string }
 *   { ok: false, status: number, error: string }
 */
export async function verifyBearerToken(request) {
  const authHeader = request?.headers?.get?.('authorization') || request?.headers?.get?.('Authorization');

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return {
      ok: false,
      status: 401,
      error: 'Unauthorized: Authentication required.',
    };
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    return {
      ok: false,
      status: 401,
      error: 'Unauthorized: Invalid authentication token.',
    };
  }

  let adminAuth;
  try {
    adminAuth = getAdminAuth();
  } catch (configErr) {
    console.error('[firebaseAdmin] Admin Auth initialization error:', getSanitizedAdminInitError(configErr));
    return {
      ok: false,
      status: 500,
      error: 'Authentication service is not configured.',
    };
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    if (!decoded?.uid) {
      return {
        ok: false,
        status: 401,
        error: 'Unauthorized: Could not determine user identity.',
      };
    }
    return { ok: true, uid: decoded.uid };
  } catch {
    return {
      ok: false,
      status: 401,
      error: 'Unauthorized: Invalid or expired authentication session.',
    };
  }
}
