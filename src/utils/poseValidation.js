/**
 * Pure step-level posture evaluation helpers for Practice Mode.
 *
 * Ensures that steps without validation rules (transitions, breathing cues,
 * or unvalidated guided-timer steps) NEVER report "correct" / "Form Aligned".
 */

/**
 * Evaluates all posture validation rules for a step.
 *
 * @param {object} step - Step object from asana config.json
 * @param {Array<object>} landmarks - MediaPipe pose landmarks
 * @param {Function} validateRuleFn - Rule evaluator (e.g. validateRule from geometry.js)
 * @returns {{ hasRules: boolean, poseState: 'unvalidated'|'correct'|'partially-correct'|'incorrect', activeError: string }}
 */
export function evaluateStepValidation(step, landmarks, validateRuleFn) {
  const rules = Array.isArray(step?.validation) ? step.validation : [];

  if (rules.length === 0) {
    return {
      hasRules: false,
      poseState: 'unvalidated',
      activeError: '',
    };
  }

  const results = rules.map((rule) => ({
    ruleId: rule.id,
    ...validateRuleFn(rule, landmarks),
  }));

  const allValid = results.every((r) => r.isValid);
  const anyPartiallyValid = results.some((r) => r.isPartiallyValid);

  if (allValid) {
    return {
      hasRules: true,
      poseState: 'correct',
      activeError: '',
    };
  }

  if (anyPartiallyValid) {
    const failPart = results.find((r) => !r.isValid && r.isPartiallyValid);
    return {
      hasRules: true,
      poseState: 'partially-correct',
      activeError: failPart ? failPart.message : '',
    };
  }

  const failFull = results.find((r) => !r.isValid && !r.isPartiallyValid);
  return {
    hasRules: true,
    poseState: 'incorrect',
    activeError: failFull ? failFull.message : '',
  };
}

/**
 * Determines whether the hold countdown timer should advance for the current state.
 * - Validated steps strictly require poseState === 'correct'.
 * - Unvalidated/guided-timer steps advance automatically once calibrated and unpaused.
 */
export function shouldAdvanceHoldTimer({ isCalibrated, isPaused, isCompleted, poseState }) {
  if (!isCalibrated || isPaused || isCompleted) return false;
  return poseState === 'correct' || poseState === 'unvalidated';
}

/**
 * Returns the initial pose state when entering a step.
 */
export function getInitialPoseState(step) {
  const rules = Array.isArray(step?.validation) ? step.validation : [];
  return rules.length === 0 ? 'unvalidated' : 'incorrect';
}
