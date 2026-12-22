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
 * Required server-side environment variables (set in Vercel -> Project Settings -> Environment Variables):
 *   Option 1 (single JSON variable):
 *     FIREBASE_SERVICE_ACCOUNT_KEY   - Full service account JSON string
 *   Option 2 (discrete variables):
 *     FIREBASE_ADMIN_PROJECT_ID      - Firebase project ID (optional; falls back to NEXT_PUBLIC_FIREBASE_PROJECT_ID)
 *     FIREBASE_ADMIN_CLIENT_EMAIL    - Service account email
 *     FIREBASE_ADMIN_PRIVATE_KEY     - Service account private key (PEM format)
 *
 * DO NOT place private credentials in NEXT_PUBLIC_* variables.
 * DO NOT hard-code any of these values in source code.
 * DO NOT commit any service account JSON file to the repository.
 */

import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

class AdminConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AdminConfigError';
  }
}

/**
 * Lazily initializes the Admin SDK singleton exactly once per Node.js process.
 */
function initAdminApp() {
  if (getApps().length > 0) {
    return getApps()[0];
  }

  // Option 1: Full JSON string in a single environment variable
  if (process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
    let serviceAccount;
    try {
      serviceAccount = typeof process.env.FIREBASE_SERVICE_ACCOUNT_KEY === 'string'
        ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY)
        : process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
    } catch {
      throw new AdminConfigError(
        '[firebaseAdmin] FIREBASE_SERVICE_ACCOUNT_KEY is not valid JSON.'
      );
    }

    if (!serviceAccount?.project_id || !serviceAccount?.client_email || !serviceAccount?.private_key) {
      throw new AdminConfigError(
        '[firebaseAdmin] FIREBASE_SERVICE_ACCOUNT_KEY is missing required fields (project_id, client_email, private_key).'
      );
    }

    const normalizedKey = String(serviceAccount.private_key).replace(/\\n/g, '\n');

    return initializeApp({
      credential: cert({
        projectId: serviceAccount.project_id,
        clientEmail: serviceAccount.client_email,
        privateKey: normalizedKey,
      }),
    });
  }

  // Option 2: Individual environment variables
  const projectId =
    process.env.FIREBASE_ADMIN_PROJECT_ID ||
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;

  const clientEmail = process.env.FIREBASE_ADMIN_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_ADMIN_PRIVATE_KEY;

  if (privateKey) {
    // Strip wrapping quotes if pasted with quotes
    if (privateKey.startsWith('"') && privateKey.endsWith('"')) {
      privateKey = privateKey.slice(1, -1);
    }
    privateKey = privateKey.replace(/\\n/g, '\n');
  }

  if (!projectId || !clientEmail || !privateKey) {
    throw new AdminConfigError(
      '[firebaseAdmin] Missing server-side Firebase Admin credentials. ' +
      'Configure either FIREBASE_SERVICE_ACCOUNT_KEY or ' +
      'FIREBASE_ADMIN_CLIENT_EMAIL and FIREBASE_ADMIN_PRIVATE_KEY (and optionally FIREBASE_ADMIN_PROJECT_ID).'
    );
  }

  return initializeApp({
    credential: cert({ projectId, clientEmail, privateKey }),
  });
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
  const authHeader = request.headers.get('authorization') || request.headers.get('Authorization');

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
    console.error('[firebaseAdmin] Admin Auth initialization error:', configErr.message);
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
