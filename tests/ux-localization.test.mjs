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

// ---------------------------------------------------------------------------
// 7. Phase 9 Defect Regression Tests (DEF-001, DEF-002, DEF-003)
// ---------------------------------------------------------------------------
test('DEF-002: Hindi About page heading uses correct natural Hindi wording', () => {
  assert.equal(UI_TRANSLATIONS.en.aboutTitle, 'About FLOW.AI');
  assert.equal(UI_TRANSLATIONS.hi.aboutTitle, 'FLOW.AI के बारे में');
  assert.equal(UI_TRANSLATIONS.hi.aboutCardTitle, 'FLOW.AI के बारे में');
});

test('DEF-001: Restart Practice triggers full session reset to Step 1 and clears runtime state', () => {
  const practiceSrc = fs.readFileSync(
    path.join(ROOT, 'src/app/pose/[id]/practice/PracticeClient.js'),
    'utf8'
  );

  // Every button labeled with restartPractice must call handleFullRestart
  const restartButtonMatches = practiceSrc.match(
    /<button[\s\S]*?onClick=\{([^}]+)\}[\s\S]*?t\('restartPractice'\)[\s\S]*?<\/button>/g
  ) || [];
  assert.ok(restartButtonMatches.length >= 2, 'Expected modal and footer Restart Practice buttons');
  for (const btn of restartButtonMatches) {
    assert.match(btn, /onClick=\{handleFullRestart\}/);
  }

  // handleFullRestart must clear timers, cancel speech, reset calibration/step/pose refs, and reinit media safely
  const fnMatch = practiceSrc.match(/const handleFullRestart = \(\) => \{([\s\S]*?)\n  \};/);
  assert.ok(fnMatch, 'Expected handleFullRestart function in PracticeClient.js');
  const fnBody = fnMatch[1];
  assert.match(fnBody, /clearHoldTimer\(\)/);
  assert.match(fnBody, /window\.speechSynthesis\.cancel\(\)/);
  assert.match(fnBody, /setAudioState\('idle'\)/);
  assert.match(fnBody, /setVisualState\('playing'\)/);
  assert.match(fnBody, /setShowAltView\(false\)/);
  assert.match(fnBody, /setIsCompleted\(false\)/);
  assert.match(fnBody, /setIsPaused\(false\)/);
  assert.match(fnBody, /setIsCalibrated\(false\)/);
  assert.match(fnBody, /setCalibrationProgress\(0\)/);
  assert.match(fnBody, /currentStepIndexRef\.current = 0/);
  assert.match(fnBody, /currentStepRef\.current = steps\[0\]/);
  assert.match(fnBody, /resetStepState\(steps\[0\]\)/);
  assert.match(fnBody, /setCurrentStepIndex\(0\)/);
  assert.match(fnBody, /initMediaPipe\(\)/);
});

test('DEF-003: Practice Mode badge bar is laid out above dual view to prevent overlap', () => {
  const practiceSrc = fs.readFileSync(
    path.join(ROOT, 'src/app/pose/[id]/practice/PracticeClient.js'),
    'utf8'
  );

  // Top bar holding PRACTICE MODE and Exit Practice must be in normal flex flow, not absolute-positioned over the right pane
  assert.match(
    practiceSrc,
    /relative z-20 flex flex-wrap items-center justify-between gap-2[\s\S]*?t\('practiceModeTitle'\)[\s\S]*?t\('exitPractice'\)/
  );
  // Target Pose Guide badge stays inside the right pane below the top bar with width capping
  assert.match(
    practiceSrc,
    /max-w-\[calc\(100%-1\.5rem\)\] truncate[\s\S]*?t\('targetPoseGuide'\)/
  );
});
