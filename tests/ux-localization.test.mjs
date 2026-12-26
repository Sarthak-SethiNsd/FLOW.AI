import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { UI_TRANSLATIONS } from '../src/locales/translations.js';
import {
  isNavPathActive,
  getPoseSubtitle,
  createWelcomeMessage,
  resolveMessageContent,
  isQuotaWindowExpired,
  getQuotaRefreshDelayMs,
  getMediaErrorTranslationKey,
} from '../src/utils/uxHelpers.js';

const ROOT = process.cwd();

// ---------------------------------------------------------------------------
// 1. Translation parity (EN & HI) for all keys
// ---------------------------------------------------------------------------
test('English and Hindi translation dictionaries have identical key sets', () => {
  const enKeys = Object.keys(UI_TRANSLATIONS.en).sort();
  const hiKeys = Object.keys(UI_TRANSLATIONS.hi).sort();
  assert.deepEqual(hiKeys, enKeys);
});

test('all camera and MediaPipe error codes map to defined EN and HI translation keys', () => {
  const codes = [
    'permission_denied',
    'device_unavailable',
    'device_in_use',
    'constraints_error',
    'unsupported',
    'script_load',
    'init_failed',
    'detection_failed',
    'unknown_code',
  ];
  for (const code of codes) {
    const key = getMediaErrorTranslationKey(code);
    assert.ok(UI_TRANSLATIONS.en[key], `Missing EN key for ${code}: ${key}`);
    assert.ok(UI_TRANSLATIONS.hi[key], `Missing HI key for ${code}: ${key}`);
  }
});

// ---------------------------------------------------------------------------
// 2. Navigation active state
// ---------------------------------------------------------------------------
test('isNavPathActive highlights My Practice on / and /pose/* but not /about', () => {
  assert.equal(isNavPathActive('/', '/'), true);
  assert.equal(isNavPathActive('/pose/tadasana', '/'), true);
  assert.equal(isNavPathActive('/pose/tadasana/practice', '/'), true);
  assert.equal(isNavPathActive('/pose/tadasana/watch', '/'), true);
  assert.equal(isNavPathActive('/about', '/'), false);
  assert.equal(isNavPathActive('/unknown-page', '/'), false);
  assert.equal(isNavPathActive(null, '/'), false);
  assert.equal(isNavPathActive('/about', '/about'), true);
});

// ---------------------------------------------------------------------------
// 3. Pose title deduplication
// ---------------------------------------------------------------------------
test('getPoseSubtitle never duplicates the main pose heading', () => {
  const pose = { name: 'Tadasana', english: 'Mountain Pose', sanskrit: 'ताड़ासन' };
  assert.equal(getPoseSubtitle(pose, 'en'), 'Mountain Pose');
  assert.equal(getPoseSubtitle(pose, 'hi'), 'ताड़ासन');

  const sameEn = { name: 'Mountain Pose', english: 'Mountain Pose', sanskrit: 'Tadasana' };
  assert.equal(getPoseSubtitle(sameEn, 'en'), 'Tadasana');

  const onlyName = { name: 'Tadasana', english: 'Tadasana', sanskrit: 'Tadasana' };
  assert.equal(getPoseSubtitle(onlyName, 'en'), '');
});

// ---------------------------------------------------------------------------
// 4. Chatbot welcome message localization & Clear Chat behavior
// ---------------------------------------------------------------------------
test('welcome message updates dynamically with language while preserving user messages', () => {
  const welcome = createWelcomeMessage(UI_TRANSLATIONS.en.chatbotWelcome);
  const conversation = [
    welcome,
    { role: 'user', content: 'How do I do Tadasana?' },
    { role: 'assistant', content: 'Stand tall with feet together.' },
  ];

  // English
  assert.equal(
    resolveMessageContent(conversation[0], UI_TRANSLATIONS.en.chatbotWelcome),
    UI_TRANSLATIONS.en.chatbotWelcome
  );
  // Switched to Hindi — welcome updates, conversation stays untouched
  assert.equal(
    resolveMessageContent(conversation[0], UI_TRANSLATIONS.hi.chatbotWelcome),
    UI_TRANSLATIONS.hi.chatbotWelcome
  );
  assert.equal(
    resolveMessageContent(conversation[1], UI_TRANSLATIONS.hi.chatbotWelcome),
    'How do I do Tadasana?'
  );
  assert.equal(
    resolveMessageContent(conversation[2], UI_TRANSLATIONS.hi.chatbotWelcome),
    'Stand tall with feet together.'
  );
});

// ---------------------------------------------------------------------------
// 5. Quota window expiration & refresh delay
// ---------------------------------------------------------------------------
test('isQuotaWindowExpired detects expired active windows accurately', () => {
  const now = Date.parse('2026-12-25T10:00:00.000Z');
  assert.equal(isQuotaWindowExpired({ hasActiveWindow: false, windowExpiresAt: '2026-12-25T09:00:00.000Z' }, now), false);
  assert.equal(isQuotaWindowExpired({ hasActiveWindow: true, windowExpiresAt: null }, now), false);
  assert.equal(isQuotaWindowExpired({ hasActiveWindow: true, windowExpiresAt: 'invalid-date' }, now), false);
  assert.equal(isQuotaWindowExpired({ hasActiveWindow: true, windowExpiresAt: '2026-12-25T11:00:00.000Z' }, now), false);
  assert.equal(isQuotaWindowExpired({ hasActiveWindow: true, windowExpiresAt: '2026-12-25T10:00:00.000Z' }, now), true);
  assert.equal(isQuotaWindowExpired({ hasActiveWindow: true, windowExpiresAt: '2026-12-25T09:59:59.000Z' }, now), true);
});

test('getQuotaRefreshDelayMs schedules future refresh and caps at 24h', () => {
  const now = Date.parse('2026-12-25T10:00:00.000Z');
  assert.equal(getQuotaRefreshDelayMs({ hasActiveWindow: false, windowExpiresAt: '2026-12-25T11:00:00.000Z' }, now), null);
  assert.equal(getQuotaRefreshDelayMs({ hasActiveWindow: true, windowExpiresAt: '2026-12-25T09:00:00.000Z' }, now), null);
  assert.equal(getQuotaRefreshDelayMs({ hasActiveWindow: true, windowExpiresAt: '2026-12-25T10:05:00.000Z' }, now), 5 * 60 * 1000 + 1000);
  assert.equal(getQuotaRefreshDelayMs({ hasActiveWindow: true, windowExpiresAt: '2027-01-01T10:00:00.000Z' }, now), 24 * 60 * 60 * 1000);
});

// ---------------------------------------------------------------------------
// 6. Structural checks: select-text, Clear Chat, error & not-found pages
// ---------------------------------------------------------------------------
test('instructions and workspace chatbot are selectable and Clear Chat is wired', () => {
  const chatbotSrc = fs.readFileSync(path.join(ROOT, 'src/components/Chatbot.js'), 'utf8');
  assert.match(chatbotSrc, /variant === 'workspace'[\s\S]*select-text/);
  assert.match(chatbotSrc, /handleClearChat/);
  assert.match(chatbotSrc, /t\('chatbotClear'\)/);

  const practiceSrc = fs.readFileSync(path.join(ROOT, 'src/app/pose/[id]/practice/PracticeClient.js'), 'utf8');
  assert.match(practiceSrc, /select-text/);
  assert.match(practiceSrc, /t\('guidedTimerTitle'\)/);
  assert.match(practiceSrc, /t\('retry'\)/);

  const watchSrc = fs.readFileSync(path.join(ROOT, 'src/app/pose/[id]/watch/WatchClient.js'), 'utf8');
  assert.match(watchSrc, /select-text/);
  assert.match(watchSrc, /t\('voiceSpeaking'\)/);
  assert.match(watchSrc, /t\('voiceText'\)/);

  assert.equal(fs.existsSync(path.join(ROOT, 'src/app/not-found.js')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'src/app/error.js')), true);
  const errSrc = fs.readFileSync(path.join(ROOT, 'src/app/error.js'), 'utf8');
  assert.match(errSrc, /^'use client';/);
  assert.doesNotMatch(errSrc, /error\.stack|error\.message/);
});
