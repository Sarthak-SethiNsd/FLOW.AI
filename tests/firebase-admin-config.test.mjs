import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  AdminConfigError,
  resolveAdminConfig,
  getAdminReadinessReport,
  getSanitizedAdminInitError,
} from '../src/lib/firebaseAdminConfig.js';

const FAKE_PEM_KEY =
  '-----BEGIN PRIVATE KEY-----\\nNOT_A_REAL_KEY_FOR_UNIT_TESTS_ONLY\\n-----END PRIVATE KEY-----\\n';

const FAKE_SERVICE_ACCOUNT = JSON.stringify({
  type: 'service_account',
  project_id: 'demo-project-id',
  client_email: 'firebase-adminsdk-test@demo-project-id.iam.gserviceaccount.com',
  private_key: FAKE_PEM_KEY,
});

// ---------------------------------------------------------------------------
// 1. Missing configuration
// ---------------------------------------------------------------------------
test('resolveAdminConfig fails closed when no Admin credentials are configured', () => {
  const result = resolveAdminConfig({});
  assert.equal(result.ok, false);
  assert.equal(result.code, 'missing_credentials');
  assert.match(result.error, /Missing server-side Firebase Admin credentials/i);

  // Presence of GOOGLE_APPLICATION_CREDENTIALS alone must NOT silently pass
  const gacOnly = resolveAdminConfig({
    GOOGLE_APPLICATION_CREDENTIALS: '/path/to/nonexistent.json',
  });
  assert.equal(gacOnly.ok, false);
  assert.equal(gacOnly.code, 'missing_credentials');
});

// ---------------------------------------------------------------------------
// 2. Malformed service-account configuration
// ---------------------------------------------------------------------------
test('resolveAdminConfig rejects malformed service-account JSON without leaking raw input', () => {
  const secretLike = '{"private_key":"TOP_SECRET_VALUE"';
  const result = resolveAdminConfig({
    FIREBASE_SERVICE_ACCOUNT_KEY: secretLike,
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, 'invalid_service_account_json');
  assert.doesNotMatch(result.error, /TOP_SECRET_VALUE/);

  const arrayResult = resolveAdminConfig({
    FIREBASE_SERVICE_ACCOUNT_KEY: '[]',
  });
  assert.equal(arrayResult.ok, false);
  assert.equal(arrayResult.code, 'invalid_service_account_shape');

  const missingFields = resolveAdminConfig({
    FIREBASE_SERVICE_ACCOUNT_KEY: JSON.stringify({ project_id: 'only-project' }),
  });
  assert.equal(missingFields.ok, false);
  assert.equal(missingFields.code, 'missing_service_account_fields');

  const badPem = resolveAdminConfig({
    FIREBASE_SERVICE_ACCOUNT_KEY: JSON.stringify({
      project_id: 'demo-project-id',
      client_email: 'test@demo.iam.gserviceaccount.com',
      private_key: 'SECRET_NOT_A_PEM',
    }),
  });
  assert.equal(badPem.ok, false);
  assert.equal(badPem.code, 'invalid_private_key_format');
  assert.doesNotMatch(badPem.error, /SECRET_NOT_A_PEM/);
});

// ---------------------------------------------------------------------------
// 3. Valid configuration structures (Option 1 & Option 2)
// ---------------------------------------------------------------------------
test('resolveAdminConfig accepts valid FIREBASE_SERVICE_ACCOUNT_KEY JSON', () => {
  const result = resolveAdminConfig({
    FIREBASE_SERVICE_ACCOUNT_KEY: FAKE_SERVICE_ACCOUNT,
  });

  assert.equal(result.ok, true);
  assert.equal(result.mode, 'service_account_json');
  assert.equal(result.projectId, 'demo-project-id');
  assert.equal(result.clientEmail, 'firebase-adminsdk-test@demo-project-id.iam.gserviceaccount.com');
  assert.ok(result.privateKey.includes('\n'));
  assert.ok(result.privateKey.startsWith('-----BEGIN PRIVATE KEY-----'));
});

test('resolveAdminConfig accepts valid discrete env vars and strips wrapping quotes', () => {
  const result = resolveAdminConfig({
    NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'fallback-project-id',
    FIREBASE_ADMIN_CLIENT_EMAIL: 'firebase-adminsdk-test@fallback-project-id.iam.gserviceaccount.com',
    FIREBASE_ADMIN_PRIVATE_KEY: `"${FAKE_PEM_KEY}"`,
  });

  assert.equal(result.ok, true);
  assert.equal(result.mode, 'discrete_env');
  assert.equal(result.projectId, 'fallback-project-id');
  assert.ok(result.privateKey.includes('\n'));

  // Explicit FIREBASE_ADMIN_PROJECT_ID overrides fallback
  const explicit = resolveAdminConfig({
    NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'fallback-project-id',
    FIREBASE_ADMIN_PROJECT_ID: 'explicit-admin-project',
    FIREBASE_ADMIN_CLIENT_EMAIL: 'firebase-adminsdk-test@explicit-admin-project.iam.gserviceaccount.com',
    FIREBASE_ADMIN_PRIVATE_KEY: `'${FAKE_PEM_KEY}'`,
  });
  assert.equal(explicit.ok, true);
  assert.equal(explicit.projectId, 'explicit-admin-project');

  // Invalid PEM in discrete variable fails safely
  const badDiscretePem = resolveAdminConfig({
    FIREBASE_ADMIN_PROJECT_ID: 'explicit-admin-project',
    FIREBASE_ADMIN_CLIENT_EMAIL: 'test@example.com',
    FIREBASE_ADMIN_PRIVATE_KEY: 'NOT_A_VALID_KEY_SECRET',
  });
  assert.equal(badDiscretePem.ok, false);
  assert.equal(badDiscretePem.code, 'invalid_private_key_format');
  assert.doesNotMatch(badDiscretePem.error, /NOT_A_VALID_KEY_SECRET/);
});

// ---------------------------------------------------------------------------
// 4. Sanitized readiness report & error handling
// ---------------------------------------------------------------------------
test('getAdminReadinessReport never exposes secret values, emails, or project IDs', () => {
  const report = getAdminReadinessReport({
    FIREBASE_SERVICE_ACCOUNT_KEY: FAKE_SERVICE_ACCOUNT,
    NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'demo-project-id',
  });

  const serialized = JSON.stringify(report);
  assert.equal(report.configured, true);
  assert.equal(report.mode, 'service_account_json');
  assert.equal(report.code, 'ready');
  assert.equal(report.error, null);
  assert.equal(report.supportsGoogleApplicationCredentials, false);
  assert.equal(report.supportsApplicationDefaultCredentials, false);
  assert.doesNotMatch(serialized, /NOT_A_REAL_KEY_FOR_UNIT_TESTS_ONLY/);
  assert.doesNotMatch(serialized, /firebase-adminsdk-test@/);
  assert.doesNotMatch(serialized, /demo-project-id/);
});

test('getSanitizedAdminInitError suppresses raw non-AdminConfigError messages', () => {
  const adminErr = new AdminConfigError('missing_credentials', '[firebaseAdmin] Safe message.');
  assert.equal(getSanitizedAdminInitError(adminErr), '[firebaseAdmin] Safe message.');

  const rawErr = new Error('OpenSSL error containing PRIVATE KEY material');
  const sanitized = getSanitizedAdminInitError(rawErr);
  assert.equal(sanitized, '[firebaseAdmin] Failed to initialize Firebase Admin SDK.');
  assert.doesNotMatch(sanitized, /PRIVATE KEY/);
});

// ---------------------------------------------------------------------------
// 5. Singleton / repeated initialization & auth verification guards
// ---------------------------------------------------------------------------
test('firebaseAdmin module guards against repeated initialization and fails closed on auth', () => {
  const filePath = path.join(process.cwd(), 'src', 'lib', 'firebaseAdmin.js');
  const source = fs.readFileSync(filePath, 'utf8');

  // Reuses existing Firebase Admin app instead of creating duplicates
  assert.match(source, /if\s*\(getApps\(\)\.length\s*>\s*0\)\s*\{\s*return getApps\(\)\[0\];\s*\}/);
  // Caches db and auth singletons
  assert.match(source, /if\s*\(!_adminDb\)/);
  assert.match(source, /if\s*\(!_adminAuth\)/);
  // Logs sanitized init errors
  assert.match(source, /getSanitizedAdminInitError\(/);
  // Rejects missing Authorization header / non-Bearer token before initializing Admin Auth
  assert.match(source, /if\s*\(!authHeader \|\| !authHeader\.startsWith\('Bearer '\)\)/);
  // Catches cert/initializeApp errors into AdminConfigError without raw leakage
  assert.match(source, /throw new AdminConfigError\(\s*'invalid_credential'/);
  // Never references NEXT_PUBLIC_ for private Admin credentials
  assert.doesNotMatch(source, /NEXT_PUBLIC_FIREBASE_ADMIN|NEXT_PUBLIC_FIREBASE_SERVICE_ACCOUNT/);
});
