import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  KEYPOINT_MAP,
  getShoulderWidth,
  isLandmarkVisible,
  validateRule,
} from '../src/utils/geometry.js';
import {
  evaluateStepValidation,
  shouldAdvanceHoldTimer,
  getInitialPoseState,
} from '../src/utils/poseValidation.js';

const ROOT = process.cwd();
const ASANAS_DIR = path.join(ROOT, 'public', 'asanas');

function makeLandmarks(entries) {
  const arr = [];
  for (const [idx, pt] of Object.entries(entries)) {
    arr[Number(idx)] = pt;
  }
  return arr;
}

// ---------------------------------------------------------------------------
// 1. Empty & missing validation arrays
// ---------------------------------------------------------------------------
test('empty validation array returns unvalidated, never correct', () => {
  const res = evaluateStepValidation({ validation: [] }, [], validateRule);
  assert.equal(res.hasRules, false);
  assert.equal(res.poseState, 'unvalidated');
  assert.notEqual(res.poseState, 'correct');
  assert.equal(res.activeError, '');
});

test('missing validation property returns unvalidated, never correct', () => {
  const res = evaluateStepValidation({ instruction: 'Breathe steadily.' }, [], validateRule);
  assert.equal(res.hasRules, false);
  assert.equal(res.poseState, 'unvalidated');
});

test('getInitialPoseState distinguishes unvalidated vs validated steps', () => {
  assert.equal(getInitialPoseState({ validation: [] }), 'unvalidated');
  assert.equal(getInitialPoseState({}), 'unvalidated');
  assert.equal(getInitialPoseState({ validation: [{ id: 'r1' }] }), 'incorrect');
});

// ---------------------------------------------------------------------------
// 2. Timer progression: validated vs unvalidated
// ---------------------------------------------------------------------------
test('unvalidated steps advance timer only when calibrated, unpaused, and incomplete', () => {
  assert.equal(shouldAdvanceHoldTimer({ isCalibrated: true, isPaused: false, isCompleted: false, poseState: 'unvalidated' }), true);
  assert.equal(shouldAdvanceHoldTimer({ isCalibrated: false, isPaused: false, isCompleted: false, poseState: 'unvalidated' }), false);
  assert.equal(shouldAdvanceHoldTimer({ isCalibrated: true, isPaused: true, isCompleted: false, poseState: 'unvalidated' }), false);
  assert.equal(shouldAdvanceHoldTimer({ isCalibrated: true, isPaused: false, isCompleted: true, poseState: 'unvalidated' }), false);
});

test('validated steps strictly require poseState === correct to advance timer', () => {
  assert.equal(shouldAdvanceHoldTimer({ isCalibrated: true, isPaused: false, isCompleted: false, poseState: 'correct' }), true);
  assert.equal(shouldAdvanceHoldTimer({ isCalibrated: true, isPaused: false, isCompleted: false, poseState: 'partially-correct' }), false);
  assert.equal(shouldAdvanceHoldTimer({ isCalibrated: true, isPaused: false, isCompleted: false, poseState: 'incorrect' }), false);
});

// ---------------------------------------------------------------------------
// 3. Invalid landmark coordinates & visibility checks
// ---------------------------------------------------------------------------
test('isLandmarkVisible rejects NaN, Infinity, and -Infinity coordinates', () => {
  assert.equal(isLandmarkVisible({ x: NaN, y: 0.5, visibility: 0.9 }), false);
  assert.equal(isLandmarkVisible({ x: 0.5, y: NaN, visibility: 0.9 }), false);
  assert.equal(isLandmarkVisible({ x: Infinity, y: 0.5, visibility: 0.9 }), false);
  assert.equal(isLandmarkVisible({ x: 0.5, y: -Infinity, visibility: 0.9 }), false);
  assert.equal(isLandmarkVisible({ x: '0.5', y: 0.5, visibility: 0.9 }), false);
  assert.equal(isLandmarkVisible(null), false);
});

test('isLandmarkVisible rejects non-finite visibility and enforces > 0.4 threshold', () => {
  assert.equal(isLandmarkVisible({ x: 0.5, y: 0.5, visibility: NaN }), false);
  assert.equal(isLandmarkVisible({ x: 0.5, y: 0.5, visibility: Infinity }), false);
  assert.equal(isLandmarkVisible({ x: 0.5, y: 0.5, visibility: -Infinity }), false);
  assert.equal(isLandmarkVisible({ x: 0.5, y: 0.5, visibility: 0.4 }), false);
  assert.equal(isLandmarkVisible({ x: 0.5, y: 0.5, visibility: 0.39 }), false);
  assert.equal(isLandmarkVisible({ x: 0.5, y: 0.5, visibility: 0.41 }), true);
  // Missing visibility preserves existing compatible behavior
  assert.equal(isLandmarkVisible({ x: 0.5, y: 0.5 }), true);
});

test('all three rule types reject NaN/Infinity coordinates and visibility', () => {
  const angleRule = {
    type: 'angle',
    keypoints: ['left_shoulder', 'left_elbow', 'left_wrist'],
    target_angle: 180,
    tolerance_deg: 20,
    fail_straight_msg: 'Straighten arm',
    fail_overbend_msg: 'Bend arm',
  };
  const heightRule = {
    type: 'height_compare',
    source_keypoint: 'left_wrist',
    reference_keypoint: 'left_shoulder',
    relation: 'above',
    fail_msg: 'Lift wrist',
  };
  const distRule = {
    type: 'distance_compare',
    keypoints: ['left_wrist', 'right_wrist'],
    relation: 'close',
    max_distance_factor: 0.5,
    fail_msg: 'Bring hands closer',
  };

  const badCoord = makeLandmarks({
    11: { x: NaN, y: 0.5, visibility: 0.9 },
    12: { x: 0.7, y: 0.5, visibility: 0.9 },
    13: { x: 0.5, y: 0.6, visibility: 0.9 },
    15: { x: 0.5, y: 0.7, visibility: 0.9 },
    16: { x: 0.5, y: 0.7, visibility: 0.9 },
  });
  assert.equal(validateRule(angleRule, badCoord).isValid, false);
  assert.equal(validateRule(heightRule, badCoord).isValid, false);

  const badVis = makeLandmarks({
    11: { x: 0.5, y: 0.5, visibility: Infinity },
    12: { x: 0.7, y: 0.5, visibility: 0.9 },
    13: { x: 0.5, y: 0.6, visibility: 0.9 },
    15: { x: 0.5, y: 0.4, visibility: Infinity },
    16: { x: 0.5, y: 0.4, visibility: 0.9 },
  });
  assert.equal(validateRule(angleRule, badVis).isValid, false);
  assert.equal(validateRule(heightRule, badVis).isValid, false);
  assert.equal(validateRule(distRule, badVis).isValid, false);
});

// ---------------------------------------------------------------------------
// 4. Unknown rule types & invalid relations fail closed
// ---------------------------------------------------------------------------
test('unknown rule types and unsupported relations fail safely', () => {
  const landmarks = makeLandmarks({
    11: { x: 0.4, y: 0.5, visibility: 0.9 },
    12: { x: 0.6, y: 0.5, visibility: 0.9 },
    15: { x: 0.4, y: 0.3, visibility: 0.9 },
    16: { x: 0.6, y: 0.3, visibility: 0.9 },
  });

  const unknownType = validateRule({ type: 'magic_pose' }, landmarks);
  assert.equal(unknownType.isValid, false);
  assert.equal(unknownType.isPartiallyValid, false);
  assert.match(unknownType.message, /unsupported/i);

  const unknownHeightRel = validateRule({
    type: 'height_compare',
    source_keypoint: 'left_wrist',
    reference_keypoint: 'left_shoulder',
    relation: 'diagonal',
    fail_msg: 'bad',
  }, landmarks);
  assert.equal(unknownHeightRel.isValid, false);
  assert.equal(unknownHeightRel.isPartiallyValid, false);

  const unknownDistRel = validateRule({
    type: 'distance_compare',
    keypoints: ['left_wrist', 'right_wrist'],
    relation: 'far',
    max_distance_factor: 1.0,
    fail_msg: 'bad',
  }, landmarks);
  assert.equal(unknownDistRel.isValid, false);
  assert.equal(unknownDistRel.isPartiallyValid, false);

  const badAngleRule = validateRule({ type: 'angle', keypoints: ['left_shoulder'] }, landmarks);
  assert.equal(badAngleRule.isValid, false);
  assert.equal(badAngleRule.isPartiallyValid, false);
});

// ---------------------------------------------------------------------------
// 5. Matsyasana step 4 (left_ear) fixtures
// ---------------------------------------------------------------------------
test('KEYPOINT_MAP maps left_ear (7) and right_ear (8)', () => {
  assert.equal(KEYPOINT_MAP.left_ear, 7);
  assert.equal(KEYPOINT_MAP.right_ear, 8);
});

test('Matsyasana step 4 passes with valid left_ear and fails with missing/invalid left_ear', () => {
  const matsyasana = JSON.parse(fs.readFileSync(path.join(ASANAS_DIR, 'matsyasana', 'config.json'), 'utf8'));
  const step4 = matsyasana.steps[3];

  const valid = makeLandmarks({
    7: { x: 0.5 - 0.383, y: 0.5 - 0.321, visibility: 0.95 }, // left_ear (~130 deg at shoulder)
    11: { x: 0.5, y: 0.5, visibility: 0.95 },                // left_shoulder
    23: { x: 0.5, y: 1.0, visibility: 0.95 },                // left_hip
  });
  const okRes = evaluateStepValidation(step4, valid, validateRule);
  assert.equal(okRes.poseState, 'correct');

  const missingEar = makeLandmarks({
    11: { x: 0.5, y: 0.5, visibility: 0.95 },
    23: { x: 0.5, y: 1.0, visibility: 0.95 },
  });
  assert.equal(evaluateStepValidation(step4, missingEar, validateRule).poseState, 'incorrect');

  const lowVisEar = makeLandmarks({
    7: { x: 0.5 - 0.383, y: 0.5 - 0.321, visibility: 0.4 }, // boundary 0.4 must fail (> 0.4 required)
    11: { x: 0.5, y: 0.5, visibility: 0.95 },
    23: { x: 0.5, y: 1.0, visibility: 0.95 },
  });
  assert.equal(evaluateStepValidation(step4, lowVisEar, validateRule).poseState, 'incorrect');

  const nanEar = makeLandmarks({
    7: { x: NaN, y: 0.2, visibility: 0.95 },
    11: { x: 0.5, y: 0.5, visibility: 0.95 },
    23: { x: 0.5, y: 1.0, visibility: 0.95 },
  });
  assert.equal(evaluateStepValidation(step4, nanEar, validateRule).poseState, 'incorrect');
});

// ---------------------------------------------------------------------------
// 6. All 26 pose configs & keypoint reference regression
// ---------------------------------------------------------------------------
test('all 26 pose configs exist and reference only valid KEYPOINT_MAP entries', () => {
  const folders = fs.readdirSync(ASANAS_DIR)
    .filter((f) => fs.statSync(path.join(ASANAS_DIR, f)).isDirectory())
    .sort();
  assert.equal(folders.length, 26);

  for (const folder of folders) {
    const cfg = JSON.parse(fs.readFileSync(path.join(ASANAS_DIR, folder, 'config.json'), 'utf8'));
    assert.ok(Array.isArray(cfg.steps) && cfg.steps.length > 0, `${folder} must have steps`);
    for (const step of cfg.steps) {
      for (const rule of (step.validation || [])) {
        assert.ok(
          ['angle', 'height_compare', 'distance_compare'].includes(rule.type),
          `Unknown rule type ${rule.type} in ${folder} step ${step.step_number}`
        );
        for (const kp of [...(rule.keypoints || []), rule.source_keypoint, rule.reference_keypoint].filter(Boolean)) {
          assert.ok(KEYPOINT_MAP[kp] !== undefined, `Unknown keypoint ${kp} in ${folder} step ${step.step_number}`);
        }
      }
    }
  }
});

test('all 10 previously-empty poses evaluate as unvalidated on every step', () => {
  const ids = [
    'adho-mukha-svanasana', 'balasana', 'bhujangasana', 'cat-cow-flow',
    'surya-namaskar', 'tadasana', 'trikonasana', 'utkatasana',
    'virabhadrasana-ii', 'vrikshasana',
  ];
  for (const id of ids) {
    const cfg = JSON.parse(fs.readFileSync(path.join(ASANAS_DIR, id, 'config.json'), 'utf8'));
    for (const step of cfg.steps) {
      const res = evaluateStepValidation(step, [], validateRule);
      assert.equal(res.poseState, 'unvalidated', `${id} step ${step.step_number} must be unvalidated`);
    }
  }
});

// ---------------------------------------------------------------------------
// 7. Warrior II alias resolution regression
// ---------------------------------------------------------------------------
test('registry maps virabhadrasana-ii alias to canonical virabhadrasana-2 with no duplicates', () => {
  const regSrc = fs.readFileSync(path.join(ROOT, 'src', 'data', 'asanas-registry.js'), 'utf8');
  assert.match(regSrc, /'virabhadrasana-ii'\s*:\s*'virabhadrasana-2'/);
  assert.doesNotMatch(regSrc, /^\s*virabhadrasanaII\s*,/m);
  assert.match(regSrc, /^\s*virabhadrasana2\s*,/m);

  const arrayMatch = regSrc.match(/export const ALL_ASANAS = \[([\s\S]*?)\];/);
  assert.ok(arrayMatch);
  const items = arrayMatch[1].split(',').map((s) => s.trim()).filter(Boolean);
  assert.equal(items.length, 25);

  // Confirm all three dynamic pose routes redirect legacy aliases using resolveCanonicalAsanaId
  for (const routeFile of [
    'src/app/pose/[id]/page.js',
    'src/app/pose/[id]/practice/page.js',
    'src/app/pose/[id]/watch/page.js',
  ]) {
    const src = fs.readFileSync(path.join(ROOT, routeFile), 'utf8');
    assert.match(src, /resolveCanonicalAsanaId/);
    assert.match(src, /redirect\(/);
  }
});

// ---------------------------------------------------------------------------
// 8. Phase 2.2: Exact keypoint counts, parameter validation & getShoulderWidth
// ---------------------------------------------------------------------------
test('angle rule requires exactly 3 valid keypoints (rejects too few, too many, malformed)', () => {
  const landmarks = makeLandmarks({
    11: { x: 0.5, y: 0.3, visibility: 0.9 },
    13: { x: 0.5, y: 0.5, visibility: 0.9 },
    15: { x: 0.5, y: 0.7, visibility: 0.9 },
    12: { x: 0.7, y: 0.3, visibility: 0.9 },
  });
  const base = {
    type: 'angle',
    target_angle: 180,
    tolerance_deg: 20,
    fail_straight_msg: 's',
    fail_overbend_msg: 'o',
  };

  assert.equal(validateRule({ ...base, keypoints: ['left_shoulder', 'left_elbow'] }, landmarks).isValid, false);
  assert.equal(validateRule({ ...base, keypoints: ['left_shoulder', 'left_elbow', 'left_wrist', 'right_shoulder'] }, landmarks).isValid, false);
  assert.equal(validateRule({ ...base, keypoints: ['left_shoulder', 'toString', 'left_wrist'] }, landmarks).isValid, false);
  assert.equal(validateRule({ ...base, keypoints: ['left_shoulder', 123, 'left_wrist'] }, landmarks).isValid, false);
  assert.equal(validateRule({ ...base, keypoints: ['left_shoulder', 'left_elbow', 'left_wrist'] }, landmarks).isValid, true);
});

test('distance_compare requires exactly 2 valid keypoints and positive finite max_distance_factor', () => {
  const landmarks = makeLandmarks({
    11: { x: 0.4, y: 0.5, visibility: 0.9 },
    12: { x: 0.6, y: 0.5, visibility: 0.9 },
    15: { x: 0.48, y: 0.5, visibility: 0.9 },
    16: { x: 0.52, y: 0.5, visibility: 0.9 },
  });
  const base = { type: 'distance_compare', relation: 'close', max_distance_factor: 0.5, fail_msg: 'closer' };

  assert.equal(validateRule({ ...base, keypoints: ['left_wrist'] }, landmarks).isValid, false);
  assert.equal(validateRule({ ...base, keypoints: ['left_wrist', 'right_wrist', 'left_shoulder'] }, landmarks).isValid, false);
  assert.equal(validateRule({ ...base, keypoints: ['left_wrist', 'constructor'] }, landmarks).isValid, false);
  assert.equal(validateRule({ ...base, keypoints: ['left_wrist', 'right_wrist'], max_distance_factor: 0 }, landmarks).isValid, false);
  assert.equal(validateRule({ ...base, keypoints: ['left_wrist', 'right_wrist'], max_distance_factor: -1 }, landmarks).isValid, false);
  assert.equal(validateRule({ ...base, keypoints: ['left_wrist', 'right_wrist'], max_distance_factor: NaN }, landmarks).isValid, false);
  assert.equal(validateRule({ ...base, keypoints: ['left_wrist', 'right_wrist'], max_distance_factor: Infinity }, landmarks).isValid, false);
  assert.equal(validateRule({ ...base, keypoints: ['left_wrist', 'right_wrist'], max_distance_factor: undefined }, landmarks).isValid, false);
  assert.equal(validateRule({ ...base, keypoints: ['left_wrist', 'right_wrist'] }, landmarks).isValid, true);
});

test('height_compare enforces source_keypoint + reference_keypoint only and valid relation', () => {
  const landmarks = makeLandmarks({
    11: { x: 0.4, y: 0.5, visibility: 0.9 },
    15: { x: 0.4, y: 0.3, visibility: 0.9 },
  });
  const validAbove = {
    type: 'height_compare',
    source_keypoint: 'left_wrist',
    reference_keypoint: 'left_shoulder',
    relation: 'above',
    fail_msg: 'lift',
  };

  assert.equal(validateRule(validAbove, landmarks).isValid, true);
  assert.equal(validateRule({ ...validAbove, source_keypoint: undefined }, landmarks).isValid, false);
  assert.equal(validateRule({ ...validAbove, reference_keypoint: 'unknown_joint' }, landmarks).isValid, false);
  assert.equal(validateRule({ ...validAbove, keypoints: ['left_wrist', 'left_shoulder'] }, landmarks).isValid, false);
  assert.equal(validateRule({ ...validAbove, relation: 'near' }, landmarks).isValid, false);
  assert.equal(validateRule({ ...validAbove, relation: 'below' }, landmarks).isValid, false);
});

test('angle rule rejects missing, out-of-range, NaN, and Infinity numeric parameters', () => {
  const landmarks = makeLandmarks({
    11: { x: 0.5, y: 0.3, visibility: 0.9 },
    13: { x: 0.5, y: 0.5, visibility: 0.9 },
    15: { x: 0.5, y: 0.7, visibility: 0.9 },
  });
  const base = {
    type: 'angle',
    keypoints: ['left_shoulder', 'left_elbow', 'left_wrist'],
    fail_straight_msg: 's',
    fail_overbend_msg: 'o',
  };

  for (const target_angle of [undefined, null, NaN, Infinity, -1, 181, '180']) {
    const res = validateRule({ ...base, target_angle, tolerance_deg: 20 }, landmarks);
    assert.equal(res.isValid, false);
    assert.match(res.message, /unsupported/i);
  }
  for (const tolerance_deg of [undefined, null, NaN, Infinity, -5, '20']) {
    const res = validateRule({ ...base, target_angle: 180, tolerance_deg }, landmarks);
    assert.equal(res.isValid, false);
    assert.match(res.message, /unsupported/i);
  }
});

test('getShoulderWidth falls back safely to 1.0 on missing, non-finite, or zero width', () => {
  assert.equal(getShoulderWidth(null), 1.0);
  assert.equal(getShoulderWidth([]), 1.0);
  assert.equal(getShoulderWidth(makeLandmarks({ 11: { x: NaN, y: 0.5 }, 12: { x: 0.6, y: 0.5 } })), 1.0);
  assert.equal(getShoulderWidth(makeLandmarks({ 11: { x: Infinity, y: 0.5 }, 12: { x: 0.6, y: 0.5 } })), 1.0);
  assert.equal(getShoulderWidth(makeLandmarks({ 11: { x: 0.5, y: 0.5 }, 12: { x: 0.5, y: 0.5 } })), 1.0);
  const w = getShoulderWidth(makeLandmarks({ 11: { x: 0.3, y: 0.5 }, 12: { x: 0.7, y: 0.5 } }));
  assert.ok(Math.abs(w - 0.4) < 1e-9);
});

test('all 99 existing rules across all 26 pose configs pass strict schema checks', () => {
  const folders = fs.readdirSync(ASANAS_DIR)
    .filter((f) => fs.statSync(path.join(ASANAS_DIR, f)).isDirectory())
    .sort();
  let ruleCount = 0;

  for (const folder of folders) {
    const cfg = JSON.parse(fs.readFileSync(path.join(ASANAS_DIR, folder, 'config.json'), 'utf8'));
    for (const step of cfg.steps) {
      for (const rule of (step.validation || [])) {
        ruleCount += 1;
        // Pass empty landmarks: schema failures return 'Unsupported validation rule',
        // whereas schema-valid rules proceed to landmark visibility check.
        const res = validateRule(rule, []);
        assert.equal(
          res.message,
          'Body parts not fully visible',
          `Schema incompatibility in ${folder} step ${step.step_number} (${rule.id}): ${res.message}`
        );
      }
    }
  }
  assert.ok(ruleCount >= 99);
});
