'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import Link from 'next/link';
import Header from '@/components/Header';
import Chatbot from '@/components/Chatbot';
import YogaSVG, { ASANA_GUIDE_DATA, JOINT_KEYS } from '@/components/YogaSVG';
import { ArrowLeft, Square, Play, RotateCcw, ChevronLeft, ChevronRight, Volume2 } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import { createCountdownTimerController } from '@/utils/mediaLifecycle';

const ANIM_DURATION = 900; // ms for step transition
const ALT_VIEW_DURATION_MS = 2500;

// Easing function for smooth keyframe interpolation
const easeInOut = (t) => (t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t);

export default function WatchClient({ asana }) {
  const { language, t, getLocalizedAsana } = useLanguage();
  const localizedAsana = getLocalizedAsana(asana);

  const data = ASANA_GUIDE_DATA[asana.id];
  const steps = localizedAsana.steps;

  const [stepIndex, setStepIndex] = useState(0);
  const [animCoords, setAnimCoords] = useState(
    data && data.steps ? data.steps[0] : null
  );
  const [audioState, setAudioState] = useState('playing');
  const [visualState, setVisualState] = useState('playing');
  const [showAltView, setShowAltView] = useState(false);

  // Animation refs
  const isMountedRef = useRef(true);
  const rafRef = useRef(null);
  const fromCoordsRef = useRef(data && data.steps ? data.steps[0] : null);
  const toCoordsRef = useRef(data && data.steps ? data.steps[0] : null);
  const animStartRef = useRef(null);

  // Visual alt-view timer controller (guarantees single active interval & timeout)
  const timerControllerRef = useRef(null);
  const [, setVisualCountdown] = useState(ALT_VIEW_DURATION_MS / 1000);

  const getTimerController = useCallback(() => {
    if (!timerControllerRef.current) {
      timerControllerRef.current = createCountdownTimerController();
    }
    return timerControllerRef.current;
  }, []);

  // Track mount status and ensure full cleanup on unmount
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (timerControllerRef.current) {
        timerControllerRef.current.clear();
      }
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (typeof window !== 'undefined' && window.speechSynthesis) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  // Interpolation logic
  const startInterpolation = useCallback((fromStep, toStep) => {
    if (!fromStep || !toStep) return;
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    fromCoordsRef.current = fromStep;
    toCoordsRef.current = toStep;
    animStartRef.current = performance.now();

    function tick(now) {
      if (!isMountedRef.current) return;
      const elapsed = now - animStartRef.current;
      const rawT = Math.min(elapsed / ANIM_DURATION, 1);
      const t = easeInOut(rawT);

      const interpolated = { isHoldStep: toStep.isHoldStep, altShift: toStep.altShift };
      JOINT_KEYS.forEach((k) => {
        const from = fromCoordsRef.current[k];
        const to = toCoordsRef.current[k];
        if (!from || !to) return;
        interpolated[k] = {
          x: from.x + (to.x - from.x) * t,
          y: from.y + (to.y - from.y) * t,
        };
      });
      setAnimCoords(interpolated);

      if (rawT < 1) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        rafRef.current = null;
        fromCoordsRef.current = toStep;
      }
    }
    rafRef.current = requestAnimationFrame(tick);
  }, []);

  // Speech Audio
  const playFromBeginning = useCallback((text) => {
    if (typeof window === 'undefined' || !window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    const utt = new SpeechSynthesisUtterance(text);
    utt.lang = language === 'hi' ? 'hi-IN' : 'en-US';
    utt.rate = 0.85;
    utt.onstart = () => {
      if (isMountedRef.current) setAudioState('playing');
    };
    utt.onend = () => {
      if (isMountedRef.current) setAudioState('completed');
    };
    utt.onerror = () => {
      if (isMountedRef.current) setAudioState('completed');
    };
    window.speechSynthesis.speak(utt);
  }, [language]);

  const handleStopAudio = () => {
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      window.speechSynthesis.pause();
      setAudioState('paused');
    }
  };

  const handleContinueAudio = () => {
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
        setAudioState('playing');
      } else {
        setAudioState('playing');
        playFromBeginning(steps[stepIndex].voice_prompt);
      }
    }
  };

  const handleReplayAudio = () => {
    setAudioState('playing');
    playFromBeginning(steps[stepIndex].voice_prompt);
  };

  // Alt-view Timer logic
  const startAltTimer = useCallback((ms, emitInitial = true) => {
    const controller = getTimerController();
    controller.start(ms, {
      emitInitial,
      onTick: (sec) => {
        if (isMountedRef.current) {
          setVisualCountdown(sec);
        }
      },
      onComplete: () => {
        if (isMountedRef.current) {
          setShowAltView(true);
          setVisualState('completed');
        }
      },
    });
  }, [getTimerController]);

  const handleStopVisual = () => {
    getTimerController().pause();
    setVisualState('paused');
  };

  const handleContinueVisual = () => {
    const remaining = getTimerController().getRemainingMs();
    if (visualState === 'paused' && remaining > 0) {
      setVisualState('playing');
      startAltTimer(remaining, true);
    } else {
      getTimerController().clear();
      setShowAltView(true);
      setVisualState('completed');
    }
  };

  const handleReplayVisual = () => {
    setShowAltView(false);
    setVisualState('playing');
    startAltTimer(ALT_VIEW_DURATION_MS, true);
  };

  // Step change effect: synchronizes external systems (animation, TTS, alt-view timer)
  useEffect(() => {
    const toStep = data && data.steps ? data.steps[stepIndex] : null;
    if (!toStep) return;

    startInterpolation(fromCoordsRef.current || toStep, toStep);
    playFromBeginning(steps[stepIndex].voice_prompt);
    startAltTimer(ALT_VIEW_DURATION_MS, false);

    return () => {
      if (typeof window !== 'undefined' && window.speechSynthesis) {
        window.speechSynthesis.cancel();
      }
      if (timerControllerRef.current) {
        timerControllerRef.current.clear();
      }
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stepIndex, language]);

  const selectStep = (nextIndex) => {
    if (nextIndex === stepIndex || nextIndex < 0 || nextIndex >= steps.length) return;
    getTimerController().clear();
    setShowAltView(false);
    setVisualState('playing');
    setVisualCountdown(ALT_VIEW_DURATION_MS / 1000);
    setAudioState('playing');
    setStepIndex(nextIndex);
  };

  const goNext = () => selectStep(stepIndex + 1);
  const goPrev = () => selectStep(stepIndex - 1);

  const currentStep = steps[stepIndex];

  return (
    <div className="min-h-screen md:h-screen flex flex-col md:overflow-hidden bg-background text-foreground select-none">
      <Header cameraActive={false} />

      <main className="flex-1 grid grid-cols-1 md:grid-cols-[1fr_24rem] lg:grid-cols-[1fr_26rem] xl:grid-cols-[1fr_28rem] md:grid-rows-[1fr_auto] overflow-y-auto md:overflow-hidden min-h-0 w-full">

        {/* 1. POSE PREVIEW CANVAS (Desktop: Col 1, Row 1 | Mobile: Order 1) */}
        <div className="order-1 md:order-none md:col-start-1 md:row-start-1 p-3 sm:p-4 md:p-5 flex flex-col justify-center items-center relative bg-background overflow-hidden min-h-[350px] md:min-h-0">
          <div className="relative w-full h-full max-w-4xl xl:max-w-5xl rounded-xl overflow-hidden bg-panel border border-border-dark flex items-center justify-center shadow-2xl">

            {/* 2D Vector Stickman SVG */}
            <div className="absolute inset-0 z-0 flex items-center justify-center p-6">
              <YogaSVG asanaId={asana.id} coords={animCoords} showAltView={showAltView} />
            </div>

            {/* Vignette */}
            <div className="absolute inset-0 bg-gradient-to-b from-transparent via-transparent to-black/60 z-10 pointer-events-none" />

            {/* Badge */}
            <div className="absolute top-4 left-4 z-20 bg-flow-green/20 text-flow-green text-xs font-bold uppercase tracking-widest px-3 py-1 rounded border border-flow-green/30">
              {t('watchModeBadge')}
            </div>

            {/* Exit */}
            <Link
              href={`/pose/${asana.id}`}
              className="absolute top-4 right-4 z-20 bg-card-bg/80 hover:bg-card-bg border border-border-dark text-xs text-gray-300 font-semibold px-3 py-1.5 rounded transition flex items-center space-x-1.5"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>{t('exitPreview')}</span>
            </Link>

            {/* Progress HUD */}
            <div className="absolute bottom-6 left-1/2 transform -translate-x-1/2 z-20 w-2/3 text-center">
              <p className="text-xs uppercase tracking-widest text-gray-400 mb-2 font-semibold">
                {t('stepCount', { step: currentStep.step_number, total: steps.length })}
              </p>
              <div className="w-full bg-gray-800 h-1.5 rounded-full overflow-hidden border border-gray-700">
                <div
                  className="bg-gradient-to-r from-flow-green to-emerald-400 h-full rounded-full shadow-[0_0_10px_#2ea44f] transition-all duration-500"
                  style={{ width: `${((stepIndex + 1) / steps.length) * 100}%` }}
                />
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
              currentStep: stepIndex + 1,
              totalSteps: steps.length,
              instruction: currentStep.instruction,
            }}
          />
        </div>

        {/* 3. PAGE CONTROLS & NAVIGATION (Desktop: Col 1, Row 2 | Mobile: Order 3) */}
        <div className="order-3 md:order-none md:col-start-1 md:row-start-2 border-t border-border-dark bg-panel flex flex-col flex-shrink-0">
          <div className="p-4 space-y-3 max-h-56 md:max-h-64 overflow-y-auto">
            {/* Pose Title */}
            <div>
              <h2 className="text-lg font-bold tracking-tight text-white">{localizedAsana.name}</h2>
              <p className="text-xs font-semibold text-flow-green uppercase tracking-wider mt-0.5">{localizedAsana.english}</p>
            </div>

            {/* Step Instruction */}
            <div className="p-3.5 bg-card-bg rounded-lg border border-border-dark select-text">
              <p className="text-[10px] font-bold uppercase text-gray-500 mb-1 tracking-wider">
                {t('stepHeader', { step: currentStep.step_number })}
              </p>
              <p className="text-xs text-gray-100 leading-relaxed font-medium">
                {currentStep.instruction}
              </p>
            </div>

            {/* Voice Guide */}
            <div className="p-3 bg-[#0d1117] rounded-lg border border-border-dark select-text">
              <div className="flex items-center space-x-2 mb-1.5">
                <Volume2 className={`w-3.5 h-3.5 flex-shrink-0 ${audioState === 'playing' ? 'text-flow-green animate-pulse' : 'text-gray-500'}`} />
                <p className="text-[10px] font-bold uppercase text-gray-500 tracking-wider">
                  {audioState === 'playing' ? t('voiceSpeaking') : t('voiceText')}
                </p>
              </div>
              <p className="text-xs text-gray-300 leading-relaxed">{currentStep.voice_prompt}</p>
            </div>

            {/* Audio & Visual Controls */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {/* Audio Controls */}
              <div className="p-2.5 bg-card-bg/50 rounded-lg border border-border-dark">
                <p className="text-[10px] font-bold uppercase text-gray-500 mb-1.5 tracking-wider">{t('audioControlsTitle')}</p>
                <div className="flex flex-col gap-1.5">
                  <div className="flex gap-1.5">
                    <button
                      onClick={handleStopAudio}
                      disabled={audioState !== 'playing'}
                      className="flex-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-red-950/40 hover:bg-red-900/50 text-red-300 border border-red-800/40 disabled:opacity-20 disabled:pointer-events-none transition flex items-center justify-center gap-1"
                    >
                      <Square className="w-3 h-3" />
                      <span>{t('stopAudio')}</span>
                    </button>
                    <button
                      onClick={handleContinueAudio}
                      disabled={audioState === 'playing'}
                      className="flex-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-flow-green/20 hover:bg-flow-green/30 text-flow-green border border-flow-green/30 disabled:opacity-20 disabled:pointer-events-none transition flex items-center justify-center gap-1"
                    >
                      <Play className="w-3 h-3" />
                      <span>{t('continueAudio')}</span>
                    </button>
                  </div>
                  <button
                    onClick={handleReplayAudio}
                    className="w-full px-2.5 py-1 rounded-lg text-[10px] font-semibold bg-violet-950/40 hover:bg-violet-900/60 text-violet-300 border border-violet-800/30 transition flex items-center justify-center gap-1"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>{t('replayAudio')}</span>
                  </button>
                </div>
              </div>

              {/* Visual Controls */}
              <div className="p-2.5 bg-card-bg/50 rounded-lg border border-border-dark">
                <p className="text-[10px] font-bold uppercase text-gray-500 mb-1.5 tracking-wider">{t('visualControlsTitle')}</p>
                <div className="flex flex-col gap-1.5">
                  <div className="flex gap-1.5">
                    <button
                      onClick={handleStopVisual}
                      disabled={visualState !== 'playing'}
                      className="flex-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-red-950/40 hover:bg-red-900/50 text-red-300 border border-red-800/40 disabled:opacity-20 disabled:pointer-events-none transition flex items-center justify-center gap-1"
                    >
                      <Square className="w-3 h-3" />
                      <span>{t('pauseGuide')}</span>
                    </button>
                    <button
                      onClick={handleContinueVisual}
                      disabled={visualState === 'playing'}
                      className="flex-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-flow-green/20 hover:bg-flow-green/30 text-flow-green border border-flow-green/30 disabled:opacity-20 disabled:pointer-events-none transition flex items-center justify-center gap-1"
                    >
                      <Play className="w-3 h-3" />
                      <span>{t('resumeGuide')}</span>
                    </button>
                  </div>
                  <button
                    onClick={handleReplayVisual}
                    className="w-full px-2.5 py-1 rounded-lg text-[10px] font-semibold bg-indigo-950/40 hover:bg-indigo-900/60 text-indigo-300 border border-indigo-800/30 transition flex items-center justify-center gap-1"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>{t('replayVisual')}</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Joint Legend */}
            <div className="p-2.5 bg-card-bg/40 rounded-lg border border-border-dark/60">
              <h4 className="text-[10px] font-bold uppercase text-gray-500 mb-1.5 tracking-wider">{t('jointKeyTitle')}</h4>
              <div className="grid grid-cols-3 gap-2 text-[10px] text-gray-400">
                {[{ n: '1', a: t('jointWrist'), l: t('jointHip') }, { n: '2', a: t('jointElbow'), l: t('jointKnee') }, { n: '3', a: t('jointShoulder'), l: t('jointAnkle') }].map(({ n, a, l }) => (
                  <div key={n} className="flex items-center gap-1.5">
                    <span className="w-4 h-4 rounded-full bg-purple-700 text-white text-[8px] font-bold flex items-center justify-center flex-shrink-0">
                      {n}
                    </span>
                    <span className="truncate">{a} / {l}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Segment Tracker */}
            <div>
              <h4 className="text-[10px] font-bold uppercase text-gray-500 mb-2 tracking-wider">{t('stepCount', { step: stepIndex + 1, total: steps.length })}</h4>
              <div className="flex items-center space-x-1">
                {steps.map((_, idx) => (
                  <React.Fragment key={idx}>
                    <button
                      type="button"
                      onClick={() => selectStep(idx)}
                      className="flex flex-col items-center flex-1 rounded-md py-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-flow-green focus-visible:ring-offset-2 focus-visible:ring-offset-panel group"
                    >
                      <div
                        className={`w-2.5 h-2.5 rounded-full transition-all duration-300 ${
                          idx === stepIndex
                            ? 'bg-flow-green ring-4 ring-flow-green/20 shadow-[0_0_8px_#2ea44f]'
                            : idx < stepIndex
                            ? 'bg-flow-green/55'
                            : 'bg-gray-700 group-hover:bg-gray-500'
                        }`}
                      />
                      <span className={`text-[8px] font-medium mt-0.5 ${idx === stepIndex ? 'text-white' : 'text-gray-600'}`}>
                        {idx + 1}
                      </span>
                    </button>
                    {idx < steps.length - 1 && (
                      <div className={`h-0.5 flex-1 -mt-3 transition-colors ${idx < stepIndex ? 'bg-flow-green/45' : 'bg-gray-700'}`} />
                    )}
                  </React.Fragment>
                ))}
              </div>
            </div>
          </div>

          {/* Footer Navigation Bar */}
          <div className="border-t border-border-dark px-5 py-3.5 flex-shrink-0 flex items-center justify-between bg-panel">
            <div className="text-xs text-gray-500">
              {t('stepCount', { step: stepIndex + 1, total: steps.length })}
            </div>
            <div className="flex items-center space-x-2">
              <button
                onClick={goPrev}
                disabled={stepIndex === 0}
                className="px-4 py-2 rounded-lg text-sm font-medium bg-[#21262d] hover:bg-[#30363d] text-gray-300 border border-[#30363d] disabled:opacity-30 disabled:pointer-events-none transition flex items-center space-x-1"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>{t('prevStep')}</span>
              </button>
              <button
                onClick={goNext}
                disabled={stepIndex === steps.length - 1}
                className="px-4 py-2 rounded-lg text-sm font-semibold bg-flow-green hover:bg-flow-green-hover text-white disabled:opacity-30 disabled:pointer-events-none transition flex items-center space-x-1.5"
              >
                <span>{t('nextStep')}</span>
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

      </main>
    </div>
  );
}
