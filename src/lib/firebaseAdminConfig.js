/**
 * Pure Firebase Admin Configuration Validator & Readiness Helper
 *
 * Zero-dependency module (no Next.js aliases or Firebase SDK imports) so both
 * `src/lib/firebaseAdmin.js`, the local CLI readiness check script, and Node
 * unit tests share the exact same validation and sanitization rules.
 *
 * Supported credential mechanisms (server-side only):
 *   1. FIREBASE_SERVICE_ACCOUNT_KEY — full service-account JSON string
 *   2. Discrete variables:
 *        - FIREBASE_ADMIN_PROJECT_ID (optional; falls back to NEXT_PUBLIC_FIREBASE_PROJECT_ID)
 *        - FIREBASE_ADMIN_CLIENT_EMAIL
 *        - FIREBASE_ADMIN_PRIVATE_KEY
 *
 * GOOGLE_APPLICATION_CREDENTIALS and Application Default Credentials (ADC) are
 * intentionally not used so deployments fail closed unless explicitly configured.
 */

export class AdminConfigError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AdminConfigError';
    this.code = code;
  }
}

function normalizeString(value) {
  if (typeof value !== 'string') return '';
  let normalized = value.trim();
  if (
    (normalized.startsWith('"') && normalized.endsWith('"')) ||
    (normalized.startsWith("'") && normalized.endsWith("'"))
  ) {
    normalized = normalized.slice(1, -1).trim();
  }
  return normalized;
}

function normalizePrivateKey(value) {
  return normalizeString(value).replace(/\\n/g, '\n');
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function looksLikePemPrivateKey(key) {
  return (
    typeof key === 'string' &&
    key.includes('-----BEGIN') &&
    key.includes('PRIVATE KEY-----') &&
    key.includes('-----END')
  );
}

/**
 * Validates and resolves Firebase Admin credentials from an environment object.
 * Never includes secret values, raw JSON, or private keys in returned errors.
 *
 * Returns:
 *   { ok: true, mode: 'service_account_json' | 'discrete_env', projectId, clientEmail, privateKey }
 *   { ok: false, code: string, error: string }
 */
export function resolveAdminConfig(env = process.env) {
  const safeEnv = env && typeof env === 'object' ? env : {};
  const rawServiceAccount = safeEnv.FIREBASE_SERVICE_ACCOUNT_KEY;

  // Option 1: Single JSON string environment variable
  if (isNonEmptyString(rawServiceAccount)) {
    let parsed;
    try {
      parsed = JSON.parse(rawServiceAccount.trim());
    } catch {
      return {
        ok: false,
        code: 'invalid_service_account_json',
        error: '[firebaseAdmin] FIREBASE_SERVICE_ACCOUNT_KEY is not valid JSON.',
      };
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        code: 'invalid_service_account_shape',
        error: '[firebaseAdmin] FIREBASE_SERVICE_ACCOUNT_KEY must be a JSON object.',
      };
    }

    const projectId = normalizeString(parsed.project_id);
    const clientEmail = normalizeString(parsed.client_email);
    const privateKey = normalizePrivateKey(parsed.private_key);

    if (!projectId || !clientEmail || !privateKey) {
      return {
        ok: false,
        code: 'missing_service_account_fields',
        error:
          '[firebaseAdmin] FIREBASE_SERVICE_ACCOUNT_KEY is missing required fields ' +
          '(project_id, client_email, private_key).',
      };
    }

    if (!looksLikePemPrivateKey(privateKey)) {
      return {
        ok: false,
        code: 'invalid_private_key_format',
        error: '[firebaseAdmin] FIREBASE_SERVICE_ACCOUNT_KEY private_key is not a valid PEM private key.',
      };
    }

    return {
      ok: true,
      mode: 'service_account_json',
      projectId,
      clientEmail,
      privateKey,
    };
  }

  // Option 2: Discrete server-side environment variables
  const projectId =
    normalizeString(safeEnv.FIREBASE_ADMIN_PROJECT_ID) ||
    normalizeString(safeEnv.NEXT_PUBLIC_FIREBASE_PROJECT_ID);
  const clientEmail = normalizeString(safeEnv.FIREBASE_ADMIN_CLIENT_EMAIL);
  const privateKey = normalizePrivateKey(safeEnv.FIREBASE_ADMIN_PRIVATE_KEY);

  if (!projectId || !clientEmail || !privateKey) {
    return {
      ok: false,
      code: 'missing_credentials',
      error:
        '[firebaseAdmin] Missing server-side Firebase Admin credentials. ' +
        'Configure either FIREBASE_SERVICE_ACCOUNT_KEY or ' +
        'FIREBASE_ADMIN_CLIENT_EMAIL and FIREBASE_ADMIN_PRIVATE_KEY ' +
        '(and optionally FIREBASE_ADMIN_PROJECT_ID).',
    };
  }

  if (!looksLikePemPrivateKey(privateKey)) {
    return {
      ok: false,
      code: 'invalid_private_key_format',
      error: '[firebaseAdmin] FIREBASE_ADMIN_PRIVATE_KEY is not a valid PEM private key.',
    };
  }

  return {
    ok: true,
    mode: 'discrete_env',
    projectId,
    clientEmail,
    privateKey,
  };
}

/**
 * Returns a sanitized readiness report containing ONLY booleans, mode, and
 * safe diagnostic messages — never credentials, emails, project IDs, or keys.
 */
export function getAdminReadinessReport(env = process.env) {
  const safeEnv = env && typeof env === 'object' ? env : {};
  const result = resolveAdminConfig(safeEnv);

  return {
    configured: result.ok,
    mode: result.ok ? result.mode : null,
    code: result.ok ? 'ready' : result.code,
    error: result.ok ? null : result.error,
    presence: {
      FIREBASE_SERVICE_ACCOUNT_KEY: isNonEmptyString(safeEnv.FIREBASE_SERVICE_ACCOUNT_KEY),
      FIREBASE_ADMIN_PROJECT_ID: isNonEmptyString(safeEnv.FIREBASE_ADMIN_PROJECT_ID),
      FIREBASE_ADMIN_CLIENT_EMAIL: isNonEmptyString(safeEnv.FIREBASE_ADMIN_CLIENT_EMAIL),
      FIREBASE_ADMIN_PRIVATE_KEY: isNonEmptyString(safeEnv.FIREBASE_ADMIN_PRIVATE_KEY),
      NEXT_PUBLIC_FIREBASE_PROJECT_ID: isNonEmptyString(safeEnv.NEXT_PUBLIC_FIREBASE_PROJECT_ID),
      GOOGLE_APPLICATION_CREDENTIALS: isNonEmptyString(safeEnv.GOOGLE_APPLICATION_CREDENTIALS),
    },
    supportsGoogleApplicationCredentials: false,
    supportsApplicationDefaultCredentials: false,
  };
}

/**
 * Maps an initialization failure to a sanitized message suitable for logs.
 */
export function getSanitizedAdminInitError(err) {
  if (err instanceof AdminConfigError) {
    return err.message;
  }
  return '[firebaseAdmin] Failed to initialize Firebase Admin SDK.';
}
