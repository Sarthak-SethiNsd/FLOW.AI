'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import Header from '@/components/Header';
import Chatbot from '@/components/Chatbot';
import YogaSVG, { ASANA_GUIDE_DATA } from '@/components/YogaSVG';
import { validateRule } from '@/utils/geometry';
import {
  evaluateStepValidation,
  shouldAdvanceHoldTimer,
  getInitialPoseState,
} from '@/utils/poseValidation';
import {
  classifyCameraError,
  classifyMediaPipeError,
  stopMediaStream,
  safeStopCamera,
  safeClosePose,
  createMediaSessionGuard,
} from '@/utils/mediaLifecycle';
import { Play, Pause, RotateCcw, ChevronRight, ArrowLeft, Volume2, ShieldAlert, CheckCircle, Activity, Square } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import { getMediaErrorTranslationKey } from '@/utils/uxHelpers';

const MEDIAPIPE_POSE_SCRIPT_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/pose/pose.js';
const MEDIAPIPE_CAMERA_SCRIPT_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/camera_utils/camera_utils.js';
const MAX_CONSECUTIVE_DETECTION_ERRORS = 5;

const scriptLoadPromises = new Map();

function loadExternalScript(src) {
  if (typeof document === 'undefined') {
    return Promise.reject(new Error('Document unavailable'));
  }

  const existingPromise = scriptLoadPromises.get(src);
  if (existingPromise) {
    return existingPromise;
  }

  const existingScript = document.querySelector(`script[src="${src}"]`);
  if (existingScript && existingScript.dataset.loaded === 'true') {
    return Promise.resolve();
  }

  const promise = new Promise((resolve, reject) => {
    const script = existingScript || document.createElement('script');
    const handleLoad = () => {
      script.dataset.loaded = 'true';
      cleanup();
      resolve();
    };
    const handleError = () => {
      cleanup();
      scriptLoadPromises.delete(src);
      if (!existingScript && script.parentNode) {
        script.parentNode.removeChild(script);
      }
      reject(new Error('Failed to load script'));
    };
    const cleanup = () => {
      script.removeEventListener('load', handleLoad);
      script.removeEventListener('error', handleError);
    };

    script.addEventListener('load', handleLoad);
    script.addEventListener('error', handleError);

    if (!existingScript) {
      script.src = src;
      script.crossOrigin = 'anonymous';
      document.head.appendChild(script);
    }
  });

  scriptLoadPromises.set(src, promise);
  return promise;
}

// Pure canvas skeleton drawing helper
function drawSkeleton(ctx, landmarks, color) {
  const connections = [
    [11, 12], [11, 13], [13, 15],
    [12, 14], [14, 16],
    [11, 23], [12, 24], [23, 24],
    [23, 25], [25, 27],
    [24, 26], [26, 28]
  ];

  ctx.lineWidth = 4;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;

  connections.forEach(([i, j]) => {
    const p1 = landmarks[i];
    const p2 = landmarks[j];
    if (p1 && p2 && p1.visibility > 0.4 && p2.visibility > 0.4) {
      ctx.beginPath();
      ctx.moveTo(p1.x * ctx.canvas.width, p1.y * ctx.canvas.height);
      ctx.lineTo(p2.x * ctx.canvas.width, p2.y * ctx.canvas.height);
      ctx.stroke();
    }
  });

  [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28].forEach((i) => {
    const p = landmarks[i];
    if (p && p.visibility > 0.4) {
      ctx.beginPath();
      ctx.arc(p.x * ctx.canvas.width, p.y * ctx.canvas.height, 6, 0, 2 * Math.PI);
      ctx.fill();
    }
  });
}

export default function PracticeClient({ asana }) {
  const router = useRouter();
  const { language, t, getLocalizedAsana } = useLanguage();
  const localizedAsana = getLocalizedAsana(asana);

  const steps = localizedAsana.steps;
  const initialStep = steps[0];

  const [currentStepIndex, setCurrentStepIndex] = useState(0);
  const [isCalibrated, setIsCalibrated] = useState(false);
  const [calibrationProgress, setCalibrationProgress] = useState(0);

  // Posture & Practice States
  const [poseState, setPoseState] = useState(() => getInitialPoseState(initialStep));
  const [holdTime, setHoldTime] = useState(() => initialStep?.duration || 10);
  const [activeError, setActiveError] = useState('');
  const [cameraState, setCameraState] = useState('loading'); // 'loading' | 'active' | 'error'
  const [cameraError, setCameraError] = useState(null); // { code, message, retryable } | null
  const [cameraConnected, setCameraConnected] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [isCompleted, setIsCompleted] = useState(false);

  // Audio & Visual Controls
  const [audioState, setAudioState] = useState('idle');   // 'idle' | 'playing' | 'paused' | 'completed'
  const [visualState, setVisualState] = useState('playing');
  const [showAltView, setShowAltView] = useState(false);

  const currentStep = steps[currentStepIndex];

  // Lifecycle & Media Refs
  const isMountedRef = useRef(true);
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const poseInstanceRef = useRef(null);
  const cameraInstanceRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const sessionGuardRef = useRef(null);
  const isSendingFrameRef = useRef(false);
  const consecutiveDetectionErrorsRef = useRef(0);
  const holdTimerRef = useRef(null);
  const holdTimeRef = useRef(initialStep?.duration || 10);
  const lastSpokenErrorRef = useRef('');

  // Deduplication refs to prevent redundant React state updates on every camera frame
  const lastCalibrationProgressRef = useRef(0);
  const lastPoseStateRef = useRef(getInitialPoseState(initialStep));
  const lastActiveErrorRef = useRef('');

  // Refs that track latest state/callbacks — accessible inside closures without staleness
  const isMutedRef = useRef(isMuted);
  const isPausedRef = useRef(isPaused);
  const isCalibratedRef = useRef(isCalibrated);
  const isSpeakingRef = useRef(false);
  const currentStepRef = useRef(currentStep);
  const currentStepIndexRef = useRef(currentStepIndex);
  const stepsRef = useRef(steps);
  const tRef = useRef(t);
  const handleStepCompleteRef = useRef(() => {});

  const getSessionGuard = useCallback(() => {
    if (!sessionGuardRef.current) {
      sessionGuardRef.current = createMediaSessionGuard();
    }
    return sessionGuardRef.current;
  }, []);

  useEffect(() => { isMutedRef.current = isMuted; }, [isMuted]);
  useEffect(() => { isPausedRef.current = isPaused; }, [isPaused]);
  useEffect(() => { isCalibratedRef.current = isCalibrated; }, [isCalibrated]);
  useEffect(() => { currentStepRef.current = currentStep; }, [currentStep]);
  useEffect(() => { currentStepIndexRef.current = currentStepIndex; }, [currentStepIndex]);
  useEffect(() => { stepsRef.current = steps; }, [steps]);
  useEffect(() => { tRef.current = t; }, [t]);

  /**
   * Core speech function.
   * force=true  → cancel current speech and start immediately (for step instructions, user replay).
   * force=false → only speak if nothing is currently playing (for posture corrections).
   */
  const speakText = useCallback((text, force = false) => {
    if (!text || isMutedRef.current || typeof window === 'undefined' || !window.speechSynthesis) return;

    if (!force && isSpeakingRef.current) return;

    if (force) {
      window.speechSynthesis.cancel();
    }

    const utt = new SpeechSynthesisUtterance(text);
    utt.lang = language === 'hi' ? 'hi-IN' : 'en-US';
    utt.rate = 0.85;
    utt.onstart = () => {
      isSpeakingRef.current = true;
      if (isMountedRef.current) setAudioState('playing');
    };
    utt.onend = () => {
      isSpeakingRef.current = false;
      if (isMountedRef.current) setAudioState('completed');
    };
    utt.onerror = () => {
      isSpeakingRef.current = false;
      if (isMountedRef.current) setAudioState('completed');
    };
    isSpeakingRef.current = true;
    window.speechSynthesis.speak(utt);
  }, [language]);

  // Clear hold timer helper
  const clearHoldTimer = useCallback(() => {
    if (holdTimerRef.current) {
      clearInterval(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  }, []);

  // Reset state and deduplication refs for a given step
  const resetStepState = useCallback((step) => {
    clearHoldTimer();
    if (!step) return;
    const duration = step.duration || 10;
    const initialPose = getInitialPoseState(step);
    holdTimeRef.current = duration;
    lastPoseStateRef.current = initialPose;
    lastActiveErrorRef.current = '';
    lastSpokenErrorRef.current = '';
    setHoldTime(duration);
    setPoseState(initialPose);
    setActiveError('');
  }, [clearHoldTimer]);

  // Release all camera, stream, canvas, and MediaPipe Pose resources
  const cleanupMediaResources = useCallback(({ updateState = false } = {}) => {
    getSessionGuard().invalidate();
    isSendingFrameRef.current = false;
    consecutiveDetectionErrorsRef.current = 0;

    if (cameraInstanceRef.current) {
      safeStopCamera(cameraInstanceRef.current);
      cameraInstanceRef.current = null;
    }

    if (mediaStreamRef.current) {
      stopMediaStream(mediaStreamRef.current);
      mediaStreamRef.current = null;
    }

    if (videoRef.current) {
      const attachedStream = videoRef.current.srcObject;
      if (attachedStream) {
        stopMediaStream(attachedStream);
        videoRef.current.srcObject = null;
      }
    }

    if (poseInstanceRef.current) {
      safeClosePose(poseInstanceRef.current);
      poseInstanceRef.current = null;
    }

    if (canvasRef.current) {
      const ctx = canvasRef.current.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
      }
    }

    if (updateState && isMountedRef.current) {
      setCameraConnected(false);
    }
  }, [getSessionGuard]);

  // MediaPipe pose results handler (guarded against stale sessions / unmount)
  const onPoseResults = useCallback((results, sessionGen, poseInstance) => {
    if (
      !isMountedRef.current ||
      !getSessionGuard().isCurrent(sessionGen) ||
      poseInstanceRef.current !== poseInstance
    ) {
      return;
    }

    if (!results?.poseLandmarks || !canvasRef.current) return;

    const canvas = canvasRef.current;
    if (canvas.clientWidth && canvas.clientHeight &&
        (canvas.width !== canvas.clientWidth || canvas.height !== canvas.clientHeight)) {
      canvas.width = canvas.clientWidth;
      canvas.height = canvas.clientHeight;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const landmarks = results.poseLandmarks;

    // If paused, just draw a dim skeleton and exit
    if (isPausedRef.current) {
      drawSkeleton(ctx, landmarks, '#6b7280');
      return;
    }

    // --- Calibration Phase ---
    const keyJoints = [11, 12, 23, 24, 25, 26, 27, 28];
    const visibleCount = keyJoints.reduce((acc, idx) =>
      landmarks[idx] && landmarks[idx].visibility > 0.5 ? acc + 1 : acc, 0);
    const calibrationRatio = visibleCount / keyJoints.length;
    const nextProgress = Math.floor(calibrationRatio * 100);
    if (lastCalibrationProgressRef.current !== nextProgress) {
      lastCalibrationProgressRef.current = nextProgress;
      setCalibrationProgress(nextProgress);
    }

    if (!isCalibratedRef.current) {
      drawSkeleton(ctx, landmarks, '#ef4444');
      if (calibrationRatio >= 0.9) {
        isCalibratedRef.current = true;
        setIsCalibrated(true);
        if (lastActiveErrorRef.current !== '') {
          lastActiveErrorRef.current = '';
          setActiveError('');
        }
        speakText(tRef.current('calibSuccess'), true);
      } else {
        const calibErr = tRef.current('calibStepBack');
        if (lastActiveErrorRef.current !== calibErr) {
          lastActiveErrorRef.current = calibErr;
          setActiveError(calibErr);
        }
        if (lastSpokenErrorRef.current !== calibErr) {
          lastSpokenErrorRef.current = calibErr;
          speakText(calibErr, false);
        }
      }
      return;
    }

    // --- Active Pose Validation ---
    const step = currentStepRef.current;
    const { poseState: activeState, activeError: errorMessage } = evaluateStepValidation(
      step,
      landmarks,
      validateRule
    );

    if (lastPoseStateRef.current !== activeState) {
      lastPoseStateRef.current = activeState;
      setPoseState(activeState);
    }
    if (lastActiveErrorRef.current !== errorMessage) {
      lastActiveErrorRef.current = errorMessage;
      setActiveError(errorMessage);
    }

    // Speak correction ONCE when a NEW error appears; speak success ONCE when corrected
    // Never speak "postureCorrected" for unvalidated/guided-timer steps.
    if ((activeState === 'incorrect' || activeState === 'partially-correct') && errorMessage) {
      if (lastSpokenErrorRef.current !== errorMessage) {
        lastSpokenErrorRef.current = errorMessage;
        speakText(errorMessage, false);
      }
    } else if (activeState === 'correct') {
      if (lastSpokenErrorRef.current !== 'correct') {
        lastSpokenErrorRef.current = 'correct';
        speakText(tRef.current('postureCorrected'), false);
      }
    }

    // Draw Skeleton with appropriate color (neutral sky blue when step has no validation rules)
    const color =
      activeState === 'correct'
        ? '#2ea44f'
        : activeState === 'unvalidated'
          ? '#38bdf8'
          : activeState === 'partially-correct'
            ? '#eab308'
            : '#ef4444';
    drawSkeleton(ctx, landmarks, color);
  }, [getSessionGuard, speakText]);

  // Initialize (or safely reinitialize) MediaPipe Pose and Camera
  const initMediaPipe = useCallback(async () => {
    // Always release any existing Pose, Camera, and MediaStream before starting a new session
    cleanupMediaResources({ updateState: false });
    const sessionGen = getSessionGuard().next();

    if (isMountedRef.current) {
      setCameraState('loading');
      setCameraError(null);
      setCameraConnected(false);
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      if (isMountedRef.current && getSessionGuard().isCurrent(sessionGen)) {
        setCameraError(classifyMediaPipeError('unsupported'));
        setCameraState('error');
        setCameraConnected(false);
      }
      return;
    }

    try {
      if (!window.Pose) {
        await loadExternalScript(MEDIAPIPE_POSE_SCRIPT_URL);
      }
      if (!window.Camera) {
        await loadExternalScript(MEDIAPIPE_CAMERA_SCRIPT_URL);
      }
    } catch {
      if (isMountedRef.current && getSessionGuard().isCurrent(sessionGen)) {
        setCameraError(classifyMediaPipeError('script_load'));
        setCameraState('error');
        setCameraConnected(false);
      }
      return;
    }

    if (!isMountedRef.current || !getSessionGuard().isCurrent(sessionGen)) {
      return;
    }

    let pose;
    try {
      if (!window.Pose || !window.Camera) {
        throw new Error('MediaPipe globals missing');
      }

      pose = new window.Pose({
        locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/pose/${file}`,
      });

      pose.setOptions({
        modelComplexity: 1,
        smoothLandmarks: true,
        enableSegmentation: false,
        minDetectionConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });

      pose.onResults((results) => onPoseResults(results, sessionGen, pose));
      poseInstanceRef.current = pose;
    } catch {
      if (pose) safeClosePose(pose);
      if (poseInstanceRef.current === pose) poseInstanceRef.current = null;
      if (isMountedRef.current && getSessionGuard().isCurrent(sessionGen)) {
        setCameraError(classifyMediaPipeError('init_failed'));
        setCameraState('error');
        setCameraConnected(false);
      }
      return;
    }

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { width: 1280, height: 720 },
      });
    } catch (err) {
      safeClosePose(pose);
      if (poseInstanceRef.current === pose) poseInstanceRef.current = null;
      if (isMountedRef.current && getSessionGuard().isCurrent(sessionGen)) {
        setCameraError(classifyCameraError(err));
        setCameraState('error');
        setCameraConnected(false);
      }
      return;
    }

    // If unmounted or restarted while waiting for camera permissions, release stream immediately
    if (!isMountedRef.current || !getSessionGuard().isCurrent(sessionGen) || !videoRef.current) {
      stopMediaStream(stream);
      safeClosePose(pose);
      if (poseInstanceRef.current === pose) poseInstanceRef.current = null;
      return;
    }

    mediaStreamRef.current = stream;
    videoRef.current.srcObject = stream;

    try {
      const camera = new window.Camera(videoRef.current, {
        onFrame: async () => {
          if (
            !isMountedRef.current ||
            !getSessionGuard().isCurrent(sessionGen) ||
            !videoRef.current ||
            poseInstanceRef.current !== pose ||
            isSendingFrameRef.current
          ) {
            return;
          }

          isSendingFrameRef.current = true;
          try {
            await pose.send({ image: videoRef.current });
            consecutiveDetectionErrorsRef.current = 0;
          } catch {
            consecutiveDetectionErrorsRef.current += 1;
            if (
              consecutiveDetectionErrorsRef.current >= MAX_CONSECUTIVE_DETECTION_ERRORS &&
              isMountedRef.current &&
              getSessionGuard().isCurrent(sessionGen)
            ) {
              cleanupMediaResources({ updateState: true });
              setCameraError(classifyMediaPipeError('detection_failed'));
              setCameraState('error');
            }
          } finally {
            isSendingFrameRef.current = false;
          }
        },
        width: 640,
        height: 480,
      });

      cameraInstanceRef.current = camera;
      await camera.start();

      if (!isMountedRef.current || !getSessionGuard().isCurrent(sessionGen)) {
        safeStopCamera(camera);
        stopMediaStream(stream);
        safeClosePose(pose);
        if (cameraInstanceRef.current === camera) cameraInstanceRef.current = null;
        if (mediaStreamRef.current === stream) mediaStreamRef.current = null;
        if (poseInstanceRef.current === pose) poseInstanceRef.current = null;
        return;
      }

      setCameraState('active');
      setCameraError(null);
      setCameraConnected(true);
      speakText(tRef.current('standBackInitial'), true);
    } catch {
      cleanupMediaResources({ updateState: true });
      if (isMountedRef.current) {
        setCameraError(classifyMediaPipeError('init_failed'));
        setCameraState('error');
        setCameraConnected(false);
      }
    }
  }, [cleanupMediaResources, getSessionGuard, onPoseResults, speakText]);

  // Step Completion Handler (declared before hold timer effect)
  const handleStepComplete = useCallback(() => {
    clearHoldTimer();

    const activeSteps = stepsRef.current;
    const stepIdx = currentStepIndexRef.current;
    if (stepIdx < activeSteps.length - 1) {
      const nextIdx = stepIdx + 1;
      resetStepState(activeSteps[nextIdx]);
      setCurrentStepIndex(nextIdx);
    } else {
      setIsCompleted(true);
      cleanupMediaResources({ updateState: true });
      speakText(tRef.current('practiceCompleteTitle'), true);
    }
  }, [clearHoldTimer, cleanupMediaResources, resetStepState, speakText]);

  useEffect(() => {
    handleStepCompleteRef.current = handleStepComplete;
  }, [handleStepComplete]);

  // Audio Control Handlers (user-initiated, always force)
  const handleStopAudio = () => {
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      window.speechSynthesis.pause();
      isSpeakingRef.current = false;
      setAudioState('paused');
    }
  };

  const handleContinueAudio = () => {
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
        isSpeakingRef.current = true;
        setAudioState('playing');
      } else {
        setAudioState('playing');
        speakText(currentStepRef.current.voice_prompt, true);
      }
    }
  };

  const handleReplayAudio = () => {
    setAudioState('playing');
    speakText(currentStepRef.current.voice_prompt, true);
  };

  // Visual Control Handlers
  const handleStopVisual = () => setVisualState('paused');
  const handleContinueVisual = () => { setVisualState('playing'); setShowAltView(false); };
  const handleReplayVisual = () => { setShowAltView(false); setVisualState('playing'); };

  // Mount / unmount MediaPipe lifecycle
  useEffect(() => {
    isMountedRef.current = true;
    const startupTimer = setTimeout(() => {
      if (isMountedRef.current) {
        initMediaPipe();
      }
    }, 0);

    return () => {
      isMountedRef.current = false;
      clearTimeout(startupTimer);
      clearHoldTimer();
      cleanupMediaResources({ updateState: false });
      if (typeof window !== 'undefined' && window.speechSynthesis) {
        window.speechSynthesis.cancel();
      }
    };
  }, [cleanupMediaResources, clearHoldTimer, initMediaPipe]);

  // Speak step prompt on step/language change (external TTS synchronization only)
  useEffect(() => {
    const step = stepsRef.current[currentStepIndex];
    if (!step) return;

    speakText(step.voice_prompt, true);

    return () => {
      clearHoldTimer();
    };
  }, [currentStepIndex, language, speakText, clearHoldTimer]);

  // Hold Timer Effect
  useEffect(() => {
    if (!shouldAdvanceHoldTimer({ isCalibrated, isPaused, isCompleted, poseState })) {
      clearHoldTimer();
      return;
    }

    if (!holdTimerRef.current) {
      holdTimerRef.current = setInterval(() => {
        const next = holdTimeRef.current - 1;
        if (next <= 0) {
          clearHoldTimer();
          holdTimeRef.current = 0;
          setHoldTime(0);
          handleStepCompleteRef.current();
        } else {
          holdTimeRef.current = next;
          setHoldTime(next);
        }
      }, 1000);
    }

    return () => {
      clearHoldTimer();
    };
  }, [poseState, isCalibrated, isPaused, isCompleted, clearHoldTimer]);

  // Full Practice Session Restart (resets to Step 1 and reinitializes media lifecycle safely)
  const handleFullRestart = () => {
    clearHoldTimer();
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      window.speechSynthesis.cancel();
      isSpeakingRef.current = false;
    }
    setAudioState('idle');
    setVisualState('playing');
    setShowAltView(false);
    setIsCompleted(false);
    setIsPaused(false);
    isPausedRef.current = false;
    setIsCalibrated(false);
    isCalibratedRef.current = false;
    lastCalibrationProgressRef.current = 0;
    setCalibrationProgress(0);
    currentStepIndexRef.current = 0;
    currentStepRef.current = steps[0];
    resetStepState(steps[0]);
    setCurrentStepIndex(0);
    initMediaPipe();
  };

  const handleSelectStep = (idx) => {
    if (idx === currentStepIndex || idx < 0 || idx >= steps.length) return;
    resetStepState(steps[idx]);
    setCurrentStepIndex(idx);
  };

  const handlePause = () => {
    const nextPausedState = !isPaused;
    setIsPaused(nextPausedState);
    isPausedRef.current = nextPausedState;

    if (nextPausedState) {
      clearHoldTimer();
      if (typeof window !== 'undefined' && window.speechSynthesis) {
        window.speechSynthesis.cancel();
        isSpeakingRef.current = false;
      }
      setAudioState('idle');
    }
  };

  // Caption text for overlay
  const captionText = !isCalibrated
    ? t('calibStepBack')
    : isPaused
      ? t('correctPostureToResume')
      : activeError
        ? activeError
        : currentStep.voice_prompt;

  return (
    <div className="min-h-screen md:h-screen w-full max-w-full overflow-x-hidden flex flex-col md:overflow-hidden bg-background text-foreground select-none relative">

      <Header cameraActive={true} cameraConnected={cameraConnected} />

      {/* Completion Modal */}
      {isCompleted && (
        <div className="absolute inset-0 bg-black/85 backdrop-blur-md z-50 flex flex-col items-center justify-center space-y-6">
          <div className="w-20 h-20 rounded-full bg-flow-green/20 border-2 border-flow-green flex items-center justify-center text-flow-green animate-bounce">
            <CheckCircle className="w-10 h-10" />
          </div>
          <div className="text-center max-w-md px-4">
            <h2 className="text-3xl font-extrabold text-white mb-2">{t('practiceCompleteTitle')}</h2>
            <p className="text-gray-300 text-sm leading-relaxed mb-6">
              {t('practiceCompleteDesc')} <span className="text-flow-green font-bold">{localizedAsana.name} ({localizedAsana.english})</span>. {t('greatJob')}
            </p>
            <div className="flex flex-col sm:flex-row gap-3 justify-center">
              <button
                onClick={handleFullRestart}
                className="px-6 py-3 rounded-xl font-bold text-sm bg-flow-green hover:bg-flow-green-hover text-white shadow-lg shadow-emerald-950/40 transition"
              >
                {t('restartPractice')}
              </button>
              <button
                onClick={() => router.push(`/pose/${asana.id}`)}
                className="px-6 py-3 rounded-xl font-semibold text-sm bg-[#21262d] hover:bg-[#30363d] text-gray-200 border border-[#30363d] transition"
              >
                {t('exitPractice')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Workspace */}
      <main className="flex-1 grid grid-cols-1 md:grid-cols-[1fr_24rem] lg:grid-cols-[1fr_26rem] xl:grid-cols-[1fr_28rem] md:grid-rows-[1fr_auto] overflow-y-auto md:overflow-hidden min-h-0 w-full">

        {/* 1. ARENA: 50/50 DUAL VIEW (Desktop: Col 1, Row 1 | Mobile: Order 1) */}
        <div className="order-1 md:order-none md:col-start-1 md:row-start-1 p-3 sm:p-4 md:p-5 flex flex-col justify-center items-center relative bg-background overflow-hidden min-h-[420px] md:min-h-0 w-full min-w-0">
          <div className="relative w-full h-full min-w-0 max-w-4xl xl:max-w-5xl rounded-xl overflow-hidden bg-panel border border-[#30363d] flex flex-col shadow-2xl">

            {/* Top bar: Mode badge + Exit (non-overlapping at all viewport widths) */}
            <div className="relative z-20 flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-[#161b22] border-b border-border-dark flex-shrink-0">
              <div className="bg-red-500/20 text-red-400 text-[10px] font-bold uppercase tracking-widest px-2.5 py-1 rounded border border-red-500/30 whitespace-nowrap">
                {t('practiceModeTitle')}
              </div>
              <Link
                href={`/pose/${asana.id}`}
                className="bg-card-bg/85 hover:bg-card-bg border border-border-dark text-xs text-gray-300 font-semibold px-2.5 py-1 rounded transition flex items-center space-x-1 whitespace-nowrap"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>{t('exitPractice')}</span>
              </Link>
            </div>

            {/* Dual View Container */}
            <div className="relative flex-1 min-h-0 min-w-0 w-full flex flex-col md:flex-row">

              {/* Left 50%: Live User Camera + MediaPipe Skeleton */}
              <div className="w-full min-w-0 md:w-1/2 min-h-[220px] md:min-h-0 h-1/2 md:h-full relative bg-black border-b md:border-b-0 md:border-r border-border-dark overflow-hidden">
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className="w-full h-full object-cover transform scale-x-[-1]"
                />
                <canvas
                  ref={canvasRef}
                  className="absolute inset-0 w-full h-full pointer-events-none z-10"
                />
                <div className="absolute top-3 left-3 z-20 bg-red-500/20 text-red-400 text-[10px] font-bold uppercase tracking-widest px-2.5 py-1 rounded border border-red-500/30 backdrop-blur-md flex items-center space-x-1.5 max-w-[calc(100%-1.5rem)]">
                  <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-ping flex-shrink-0"></span>
                  <span className="truncate">{t('liveCamera')}</span>
                </div>
                {cameraState === 'loading' && (
                  <div className="absolute inset-0 z-20 bg-black/80 backdrop-blur-sm flex flex-col items-center justify-center p-6 text-center space-y-3">
                    <Activity className="w-7 h-7 text-flow-green animate-spin" />
                    <p className="text-xs text-gray-200 font-medium">{t('cameraRequesting')}</p>
                  </div>
                )}
                {cameraState === 'error' && cameraError && (
                  <div className="absolute inset-0 z-30 bg-black/85 backdrop-blur-sm flex flex-col items-center justify-center p-6 text-center space-y-4">
                    <ShieldAlert className="w-8 h-8 text-red-400" />
                    <div className="max-w-xs space-y-1.5">
                      <p className="text-xs font-bold uppercase tracking-wider text-red-300">{t('cameraOffline')}</p>
                      <p className="text-xs text-gray-200 leading-relaxed">{t(getMediaErrorTranslationKey(cameraError.code))}</p>
                    </div>
                    {cameraError.retryable && (
                      <button
                        onClick={initMediaPipe}
                        className="px-4 py-2 rounded-lg text-xs font-semibold bg-flow-green hover:bg-flow-green-hover text-white transition flex items-center gap-1.5"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>{t('retry')}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Right 50%: 2D Animated Target Pose Guide */}
              <div className="w-full min-w-0 md:w-1/2 min-h-[260px] md:min-h-0 h-1/2 md:h-full relative bg-[#0d0821] overflow-hidden flex items-center justify-center p-4 pb-36 md:pb-4">
                {ASANA_GUIDE_DATA[asana.id] ? (
                  <YogaSVG
                    asanaId={asana.id}
                    coords={ASANA_GUIDE_DATA[asana.id].steps[Math.min(currentStepIndex, ASANA_GUIDE_DATA[asana.id].steps.length - 1)]}
                    showAltView={showAltView}
                  />
                ) : (
                  <div className="text-gray-500 text-xs uppercase tracking-wider">{t('targetPoseGuide')}</div>
                )}
                <div className="absolute top-3 left-3 z-20 bg-flow-green/20 text-flow-green text-[10px] font-bold uppercase tracking-widest px-2.5 py-1 rounded border border-flow-green/30 backdrop-blur-md max-w-[calc(100%-1.5rem)] truncate">
                  ● {t('targetPoseGuide')}
                </div>
              </div>

              {/* Gradient overlay */}
              <div className="absolute inset-0 bg-gradient-to-b from-black/20 via-transparent to-black/60 z-10 pointer-events-none"></div>

              {/* Stacked Overlay HUD: Caption + Progress bar + Hold timer (prevents overlap at narrow viewports) */}
              <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 w-[calc(100%-1.5rem)] max-w-xl flex flex-col items-center gap-2.5 pointer-events-none">
                {/* Caption overlay */}
                <div className="w-full max-w-xl bg-black/75 backdrop-blur-md px-4 py-2 rounded-xl border border-border-dark flex items-center justify-center space-x-2.5 text-center shadow-xl">
                  <span className="relative flex h-2 w-2 flex-shrink-0">
                    <span className={`animate-ping absolute inline-flex h-full w-full rounded-full ${poseState === 'correct' ? 'bg-flow-green' : poseState === 'unvalidated' ? 'bg-sky-400' : 'bg-yellow-500'} opacity-75`}></span>
                    <span className={`relative inline-flex rounded-full h-2 w-2 ${poseState === 'correct' ? 'bg-flow-green' : poseState === 'unvalidated' ? 'bg-sky-400' : 'bg-yellow-500'}`}></span>
                  </span>
                  <p className="leading-relaxed font-sans text-xs text-white line-clamp-2">&quot;{captionText}&quot;</p>
                </div>

                {/* Progress bar + Hold / Calibration pill */}
                <div className="w-full max-w-md px-2 text-center flex flex-col items-center gap-1.5">
                  <p className="text-xs uppercase tracking-widest text-gray-300 font-semibold">
                    {t('stepCount', { step: currentStepIndex + 1, total: steps.length })}
                  </p>
                  <div className="w-full bg-gray-800/80 h-2 rounded-full overflow-hidden border border-gray-700 backdrop-blur-sm">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${poseState === 'correct' ? 'bg-gradient-to-r from-flow-green to-emerald-400 shadow-[0_0_12px_#2ea44f]' : poseState === 'unvalidated' ? 'bg-sky-400' : 'bg-yellow-500'}`}
                      style={{ width: `${(holdTime / (currentStep.duration || 10)) * 100}%` }}
                    ></div>
                  </div>
                  <div className="mt-0.5 inline-flex items-center justify-center space-x-2 bg-black/70 px-3.5 py-1 rounded-full backdrop-blur-md border border-white/10 whitespace-nowrap">
                    {!isCalibrated ? (
                      <span className="text-red-400 animate-pulse font-medium text-xs">
                        {t('calibrationLabel')} {calibrationProgress}%
                      </span>
                    ) : isPaused ? (
                      <span className="text-blue-400 font-medium text-xs">{t('timerPaused')}</span>
                    ) : (
                      <>
                        <Activity className={`w-3.5 h-3.5 flex-shrink-0 ${poseState === 'correct' ? 'text-flow-green animate-spin' : 'text-yellow-500 animate-pulse'}`} />
                        <span className="font-mono text-white text-xs font-medium">
                          {t('holdLabel')} <b className={poseState === 'correct' ? 'text-flow-green' : 'text-yellow-500'}>
                            00:{holdTime < 10 ? `0${holdTime}` : holdTime}
                          </b> / 00:{(currentStep.duration || 10) < 10 ? `0${currentStep.duration || 10}` : currentStep.duration || 10} {t('secondsLabel')}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </div>

            </div>

          </div>
        </div>

        {/* 2. FLOW.AI ASSISTANT WORKSPACE (Desktop: Col 2, Rows 1-2 | Mobile: Order 2) */}
        <div className="order-2 md:order-none md:col-start-2 md:row-start-1 md:row-span-2 border-t md:border-t-0 md:border-l border-border-dark overflow-hidden flex flex-col min-h-[420px] md:min-h-0 shadow-xl bg-panel">
          <Chatbot
            variant="workspace"
            asanaContext={{
              id: asana.id,
              name: localizedAsana.name,
              sanskrit: localizedAsana.sanskrit,
              currentStep: currentStepIndex + 1,
              totalSteps: steps.length,
              instruction: currentStep.instruction,
            }}
          />
        </div>

        {/* 3. PAGE CONTROLS & FOOTER (Desktop: Col 1, Row 2 | Mobile: Order 3) */}
        <div className="order-3 md:order-none md:col-start-1 md:row-start-2 border-t border-border-dark bg-panel flex flex-col flex-shrink-0">
          <div className="p-4 space-y-3 max-h-56 md:max-h-64 overflow-y-auto">
            {/* Title + Mute */}
            <div className="flex justify-between items-start">
              <div>
                <h2 className="text-lg font-bold tracking-tight text-white">{localizedAsana.name}</h2>
                <p className="text-xs font-semibold text-flow-green uppercase tracking-wider mt-0.5">{localizedAsana.english}</p>
              </div>
              <button
                onClick={() => { setIsMuted(v => !v); isMutedRef.current = !isMutedRef.current; }}
                className={`p-1.5 rounded-lg border transition ${!isMuted ? 'bg-flow-green/10 text-flow-green border-flow-green/20' : 'bg-card-bg text-gray-400 border-border-dark'}`}
                title={isMuted ? t('unmute') : t('mute')}
              >
                <Volume2 className="w-4 h-4" />
              </button>
            </div>

            {/* Step Instruction */}
            <div className="p-3.5 bg-card-bg rounded-lg border border-border-dark select-text">
              <span className="text-[10px] font-bold uppercase text-gray-500 tracking-wider block mb-1">
                {t('stepHeader', { step: currentStepIndex + 1 })}
              </span>
              <p className="text-xs text-gray-100 leading-relaxed font-medium">
                {currentStep.instruction}
              </p>
            </div>

            {/* Live Posture Feedback Box */}
            <div className="select-text">
              {!isCalibrated ? (
                <div className="p-3 bg-amber-500/10 border border-amber-500/30 rounded-lg text-xs text-amber-300 flex items-start space-x-2.5 animate-pulse">
                  <ShieldAlert className="w-4 h-4 flex-shrink-0 mt-0.5 text-amber-400" />
                  <div>
                    <span className="font-bold block mb-0.5 uppercase tracking-wider text-[10px]">{t('positioningRequired')}</span>
                    <span>{t('calibStepBack')}</span>
                  </div>
                </div>
              ) : isPaused ? (
                <div className="p-3 bg-blue-500/10 border border-blue-500/30 rounded-lg text-xs text-blue-300 flex items-start space-x-2.5">
                  <Pause className="w-4 h-4 flex-shrink-0 mt-0.5 text-blue-400" />
                  <div>
                    <span className="font-bold block mb-0.5 uppercase tracking-wider text-[10px]">{t('practicePausedTitle')}</span>
                    <span>{t('correctPostureToResume')}</span>
                  </div>
                </div>
              ) : activeError ? (
                <div className="p-3 bg-red-500/15 border border-red-500/30 rounded-lg text-xs text-red-300 flex items-start space-x-2.5 animate-pulse">
                  <ShieldAlert className="w-4 h-4 flex-shrink-0 mt-0.5 text-red-400" />
                  <div>
                    <span className="font-bold block mb-0.5 uppercase tracking-wider text-[10px]">{t('postureCorrectionNeeded')}</span>
                    <span>{activeError}</span>
                  </div>
                </div>
              ) : poseState === 'unvalidated' ? (
                <div className="p-3 bg-sky-500/10 border border-sky-500/30 rounded-lg text-xs text-sky-300 flex items-start space-x-2.5">
                  <Activity className="w-4 h-4 flex-shrink-0 mt-0.5 text-sky-400" />
                  <div>
                    <span className="font-bold block mb-0.5 uppercase tracking-wider text-[10px]">{t('guidedTimerTitle')}</span>
                    <span>{t('guidedTimerDesc')}</span>
                  </div>
                </div>
              ) : (
                <div className="p-3 bg-flow-green/15 border border-flow-green/30 rounded-lg text-xs text-emerald-300 flex items-start space-x-2.5">
                  <CheckCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-flow-green" />
                  <div>
                    <span className="font-bold block mb-0.5 uppercase tracking-wider text-[10px]">{t('formAligned')}</span>
                    <span>{t('holdSteady')}</span>
                  </div>
                </div>
              )}
            </div>

            {/* Audio & Visual Guide Controls in 2 columns */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {/* Audio Controls */}
              <div className="p-2.5 bg-card-bg/50 rounded-lg border border-border-dark">
                <p className="text-[10px] font-bold uppercase text-gray-500 mb-1.5 tracking-wider">{t('audioControlsTitle')}</p>
                <div className="flex flex-col gap-1.5">
                  <div className="flex gap-1.5">
                    <button onClick={handleStopAudio} disabled={audioState !== 'playing'}
                      className="flex-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-red-950/40 hover:bg-red-900/50 text-red-300 border border-red-800/40 disabled:opacity-25 disabled:pointer-events-none transition flex items-center justify-center gap-1">
                      <Square className="w-3 h-3" /><span>{t('stopAudio')}</span>
                    </button>
                    <button onClick={handleContinueAudio} disabled={audioState === 'playing'}
                      className="flex-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-flow-green/20 hover:bg-flow-green/30 text-flow-green border border-flow-green/30 disabled:opacity-25 disabled:pointer-events-none transition flex items-center justify-center gap-1">
                      <Play className="w-3 h-3" /><span>{t('continueAudio')}</span>
                    </button>
                  </div>
                  <button onClick={handleReplayAudio}
                    className="w-full px-2.5 py-1 rounded-lg text-[10px] font-semibold bg-violet-950/40 hover:bg-violet-900/60 text-violet-300 border border-violet-800/30 transition flex items-center justify-center gap-1">
                    <RotateCcw className="w-3 h-3" /><span>{t('replayAudio')}</span>
                  </button>
                </div>
              </div>

              {/* Visual Guide Controls */}
              <div className="p-2.5 bg-card-bg/50 rounded-lg border border-border-dark">
                <p className="text-[10px] font-bold uppercase text-gray-500 mb-1.5 tracking-wider">{t('visualControlsTitle')}</p>
                <div className="flex flex-col gap-1.5">
                  <div className="flex gap-1.5">
                    <button onClick={handleStopVisual} disabled={visualState !== 'playing'}
                      className="flex-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-red-950/40 hover:bg-red-900/50 text-red-300 border border-red-800/40 disabled:opacity-25 disabled:pointer-events-none transition flex items-center justify-center gap-1">
                      <Square className="w-3 h-3" /><span>{t('pauseGuide')}</span>
                    </button>
                    <button onClick={handleContinueVisual} disabled={visualState === 'playing'}
                      className="flex-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-flow-green/20 hover:bg-flow-green/30 text-flow-green border border-flow-green/30 disabled:opacity-25 disabled:pointer-events-none transition flex items-center justify-center gap-1">
                      <Play className="w-3 h-3" /><span>{t('resumeGuide')}</span>
                    </button>
                  </div>
                  <button onClick={handleReplayVisual}
                    className="w-full px-2.5 py-1 rounded-lg text-[10px] font-semibold bg-indigo-950/40 hover:bg-indigo-900/60 text-indigo-300 border border-indigo-800/30 transition flex items-center justify-center gap-1">
                    <RotateCcw className="w-3 h-3" /><span>{t('replayVisual')}</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Joint Numbering Legend */}
            <div className="p-2.5 bg-card-bg/40 rounded-lg border border-border-dark/60">
              <h4 className="text-[10px] font-bold uppercase text-gray-500 mb-1.5 tracking-wider">{t('jointKeyTitle')}</h4>
              <div className="grid grid-cols-3 gap-2 text-[10px] text-gray-400">
                {[{n:'1',a:t('jointWrist'),l:t('jointHip')},{n:'2',a:t('jointElbow'),l:t('jointKnee')},{n:'3',a:t('jointShoulder'),l:t('jointAnkle')}].map(({n,a,l}) => (
                  <div key={n} className="flex items-center gap-1.5">
                    <span className="w-4 h-4 rounded-full bg-purple-700 text-white text-[8px] font-bold flex items-center justify-center flex-shrink-0">{n}</span>
                    <span className="truncate">{a} / {l}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Segment Tracker */}
            <div>
              <h4 className="text-[10px] font-bold uppercase tracking-wider text-gray-500 mb-2">{t('stepCount', { step: currentStepIndex + 1, total: steps.length })}</h4>
              <div className="flex items-center space-x-1.5">
                {steps.map((step, idx) => (
                  <React.Fragment key={idx}>
                    <button
                      onClick={() => handleSelectStep(idx)}
                      className="flex flex-col items-center flex-1 focus:outline-none group"
                    >
                      <div className={`w-2.5 h-2.5 rounded-full transition-all duration-300 ${
                        idx === currentStepIndex
                          ? 'bg-flow-green ring-4 ring-flow-green/20 shadow-[0_0_8px_#2ea44f]'
                          : idx < currentStepIndex
                            ? 'bg-flow-green/60'
                            : 'bg-gray-700 group-hover:bg-gray-500'
                      }`}></div>
                      <span className={`text-[8px] font-medium mt-0.5 transition-colors ${idx === currentStepIndex ? 'text-white' : 'text-gray-500'}`}>
                        {idx + 1}
                      </span>
                    </button>
                    {idx < steps.length - 1 && (
                      <div className={`h-0.5 flex-1 -mt-3 transition-colors ${idx < currentStepIndex ? 'bg-flow-green/45' : 'bg-gray-700'}`}></div>
                    )}
                  </React.Fragment>
                ))}
              </div>
            </div>

          </div>

          {/* Footer Controls Bar */}
          <div className="border-t border-border-dark px-4 md:px-6 py-3 flex flex-wrap items-center justify-between gap-2 bg-panel flex-shrink-0">
            <div className="hidden sm:flex items-center space-x-4">
              <div className="text-xs">
                <span className="text-gray-400">{t('currentLabel')}</span>
                <span className="font-semibold text-white ml-1">{localizedAsana.name}</span>
              </div>
              <div className="w-px h-3.5 bg-gray-700"></div>
              <div className="text-xs flex items-center space-x-1.5">
                <span className="text-gray-400">{t('stepLabel')}</span>
                <span className="font-semibold text-white">{t('stepCount', { step: currentStepIndex + 1, total: steps.length })}</span>
                <div className="flex space-x-1 ml-1">
                  {steps.map((_, i) => (
                    <span key={i} className={`w-1.5 h-1.5 rounded-full transition-colors ${i === currentStepIndex ? 'bg-flow-green' : 'bg-gray-700'}`}></span>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 justify-center sm:justify-end w-full sm:w-auto">
              <button
                onClick={handlePause}
                className={`px-4 py-1.5 rounded-lg text-xs font-semibold border transition flex items-center space-x-1.5 ${
                  isPaused
                    ? 'bg-flow-green text-white border-flow-green hover:bg-flow-green-hover'
                    : 'bg-[#21262d] hover:bg-[#30363d] text-gray-200 border-[#30363d]'
                }`}
              >
                {isPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                <span>{isPaused ? t('resumePractice') : t('pausePractice')}</span>
              </button>

              <button
                onClick={handleFullRestart}
                className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-[#21262d] hover:bg-[#30363d] text-gray-200 border border-[#30363d] transition flex items-center space-x-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{t('restartPractice')}</span>
              </button>

              <button
                onClick={handleStepComplete}
                className="px-4 py-1.5 rounded-lg text-xs font-bold bg-flow-green hover:bg-flow-green-hover text-white shadow-md shadow-emerald-950 transition flex items-center space-x-1.5"
              >
                <span>{t('nextStep')}</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>

      </main>
    </div>
  );
}
