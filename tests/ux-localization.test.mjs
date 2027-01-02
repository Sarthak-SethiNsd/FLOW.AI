import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { UI_TRANSLATIONS } from '../src/locales/translations.js';
import { POSE_TRANSLATIONS } from '../src/locales/poseTranslations.js';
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

// ---------------------------------------------------------------------------
// 8. Phase 11 Independent Audit Defect Regression Tests (DEF-001, DEF-002)
// ---------------------------------------------------------------------------
test('Phase 11 DEF-001: Tadasana EN and HI spoken cues are grounded and consistent with written instructions', () => {
  const tadasanaEn = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'public/asanas/tadasana/config.json'), 'utf8')
  );
  const tadasanaHi = POSE_TRANSLATIONS.tadasana;

  assert.ok(tadasanaHi, 'Expected Hindi translation entry for tadasana');
  assert.equal(tadasanaEn.steps.length, tadasanaHi.steps.length);
  assert.equal(tadasanaEn.steps.length, 6);

  // Step 2 must preserve legitimate anatomical grounding cues mentioning toes and heels
  assert.match(tadasanaEn.steps[1].voice_prompt, /big toes/i);
  assert.match(tadasanaEn.steps[1].voice_prompt, /heels/i);
  assert.match(tadasanaHi.steps[1].voice_prompt, /अंगूठे/);
  assert.match(tadasanaHi.steps[1].voice_prompt, /एड़ियों/);

  // Steps 4, 5, and 6 must not contain contradictory heel-raising or toe-balancing cues
  const forbiddenEn = [
    /rise up onto your toes/i,
    /lifting your heels/i,
    /heels lifted/i,
    /raised position/i,
    /front of both feet/i,
    /toes gripping/i,
    /lower your heels back down/i,
  ];
  const forbiddenHi = [
    /उंगलियों पर ऊपर उठें/,
    /एड़ियों को चटाई से उठाएं/,
    /उठी हुई स्थिति/,
    /एड़ियों को फर्श से ऊपर/,
    /पैरों के सामने अपने वजन/,
    /एड़ियों को वापस चटाई पर/,
  ];

  for (const idx of [3, 4, 5]) {
    const enPrompt = tadasanaEn.steps[idx].voice_prompt;
    const hiPrompt = tadasanaHi.steps[idx].voice_prompt;
    for (const pattern of forbiddenEn) {
      assert.doesNotMatch(enPrompt, pattern, `Unexpected EN cue in step ${idx + 1}: ${pattern}`);
    }
    for (const pattern of forbiddenHi) {
      assert.doesNotMatch(hiPrompt, pattern, `Unexpected HI cue in step ${idx + 1}: ${pattern}`);
    }
  }

  // Steps 4 and 5 must affirm keeping both feet flat / grounded in both EN and HI
  assert.match(tadasanaEn.steps[3].voice_prompt, /both feet flat/i);
  assert.match(tadasanaEn.steps[4].voice_prompt, /both feet flat/i);
  assert.match(tadasanaHi.steps[3].voice_prompt, /दोनों पैरों को चटाई पर समतल/);
  assert.match(tadasanaHi.steps[4].voice_prompt, /दोनों पैरों को समतल/);
});

test('Phase 11 DEF-002: Watch Mode step selector buttons expose visible focus-visible indicator', () => {
  const watchSrc = fs.readFileSync(
    path.join(ROOT, 'src/app/pose/[id]/watch/WatchClient.js'),
    'utf8'
  );

  // Every button using focus:outline-none must provide a visible focus-visible ring replacement
  const outlineNoneButtons = watchSrc.match(/<button[\s\S]*?focus:outline-none[\s\S]*?>/g) || [];
  assert.ok(outlineNoneButtons.length >= 1, 'Expected step selector button in WatchClient.js');
  for (const btn of outlineNoneButtons) {
    assert.match(btn, /focus-visible:ring-2/);
    assert.match(btn, /focus-visible:ring-flow-green/);
    assert.match(btn, /focus-visible:ring-offset-2/);
  }
});

// ---------------------------------------------------------------------------
// 9. Phase 13 Production Defect Regression Tests (DEF-001, DEF-002)
// ---------------------------------------------------------------------------
test('Phase 13 DEF-001: Homepage avoids SSR/client hydration mismatch on copyright year', () => {
  const pageSrc = fs.readFileSync(path.join(ROOT, 'src/app/page.js'), 'utf8');

  // Must not suppress hydration warnings or interpolate live Date directly in JSX
  assert.doesNotMatch(pageSrc, /suppressHydrationWarning/);
  assert.doesNotMatch(pageSrc, /<p>&copy; \{new Date\(\)\.getFullYear\(\)\}/);

  // Must use useSyncExternalStore with a deterministic server snapshot
  assert.match(pageSrc, /useSyncExternalStore\(emptySubscribe,\s*getClientYear,\s*getServerYear\)/);
  assert.match(pageSrc, /const getServerYear = \(\) => 2026;/);
  assert.match(pageSrc, /<p>&copy; \{copyrightYear\} \{t\('footerText'\)\}<\/p>/);
});

test('Phase 13 DEF-002: Header and Practice Mode prevent mobile horizontal overflow and HUD overlap', () => {
  const headerSrc = fs.readFileSync(path.join(ROOT, 'src/components/Header.js'), 'utf8');
  const practiceSrc = fs.readFileSync(
    path.join(ROOT, 'src/app/pose/[id]/practice/PracticeClient.js'),
    'utf8'
  );

  // Header wraps cleanly on narrow mobile viewports and protects camera status pill
  assert.match(headerSrc, /<header className="[^"]*flex-wrap[^"]*min-w-0/);
  assert.match(headerSrc, /title=\{cameraConnected \? t\('cameraConnected'\) : t\('cameraDenied'\)\}/);
  assert.match(headerSrc, /aria-label=\{cameraConnected \? t\('cameraConnected'\) : t\('cameraDenied'\)\}/);

  // Practice Mode prevents horizontal page overflow and keeps dual-view panes constrained
  assert.match(practiceSrc, /overflow-x-hidden flex flex-col md:overflow-hidden/);
  assert.match(practiceSrc, /relative flex-1 min-h-0 min-w-0 w-full flex flex-col md:flex-row/);

  // Caption, step progress bar, and calibration/hold pill are stacked in one flex column
  assert.match(practiceSrc, /flex flex-col items-center gap-2\.5 pointer-events-none/);
  assert.match(practiceSrc, /inline-flex items-center justify-center space-x-2 bg-black\/70/);
  assert.doesNotMatch(practiceSrc, /flex items-center justify-center space-x-2 bg-black\/60[^"]*inline-flex/);
});
