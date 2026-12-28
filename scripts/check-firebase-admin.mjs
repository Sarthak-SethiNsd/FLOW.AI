/**
 * Local Firebase Admin Configuration Readiness Check (CLI only)
 *
 * Usage:
 *   node scripts/check-firebase-admin.mjs
 *
 * Reads `.env.local` (if present) alongside `process.env`, validates Firebase
 * Admin configuration using the exact same rules as `src/lib/firebaseAdmin.js`,
 * and prints ONLY sanitized status fields (never secret values, keys, emails,
 * or raw service-account JSON).
 *
 * Exit codes:
 *   0 — configuration is present and structurally valid
 *   1 — configuration is missing or invalid
 */

import fs from 'node:fs';
import path from 'node:path';
import { getAdminReadinessReport } from '../src/lib/firebaseAdminConfig.js';

function loadEnvLocalInto(target) {
  const envPath = path.join(process.cwd(), '.env.local');
  if (!fs.existsSync(envPath)) {
    return false;
  }

  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;

    const key = line.slice(0, eqIndex).trim();
    const value = line.slice(eqIndex + 1).trim();

    if (!(key in target)) {
      target[key] = value;
    }
  }
  return true;
}

const combinedEnv = { ...process.env };
const envLocalFound = loadEnvLocalInto(combinedEnv);
const report = getAdminReadinessReport(combinedEnv);

console.log(
  JSON.stringify(
    {
      envLocalFound,
      ...report,
    },
    null,
    2
  )
);

process.exitCode = report.configured ? 0 : 1;
