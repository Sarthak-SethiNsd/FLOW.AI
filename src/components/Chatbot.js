'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { MessageSquare, X, Send, Loader2, LogIn, Sparkles, Trash2 } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import ChatbotMarkdown from '@/components/ChatbotMarkdown';
import {
  createWelcomeMessage,
  resolveMessageContent,
  isQuotaWindowExpired,
  getQuotaRefreshDelayMs,
} from '@/utils/uxHelpers';

// ---------------------------------------------------------------------------
// Recommendation Note Component
// Compact, clearly styled informational note (guidance only, no form/buttons)
// Declared outside parent component so it is not re-created during render.
// ---------------------------------------------------------------------------
function RecommendationNote({ t, compact = false }) {
  return (
    <div className={`rounded-lg bg-[#0d1117]/90 border border-[#30363d] text-gray-300 ${compact ? 'p-3 text-[11px] space-y-1.5' : 'p-4 text-xs space-y-2'}`}>
      <div className="flex items-center space-x-2 text-flow-green">
        <Sparkles className={`${compact ? 'w-3.5 h-3.5' : 'w-4 h-4'} flex-shrink-0`} />
        <span className="text-xs font-bold tracking-wide text-white">
          {t('recNoteTitle') || 'Want a personalized yoga asana recommendation?'}
        </span>
      </div>
      <p className="text-gray-400">
        {t('recNotePrompt') || 'For a better response, tell me:'}
      </p>
      <ul className="text-gray-400 space-y-1 pl-1">
        <li className="flex items-start space-x-1.5">
          <span className="text-flow-green font-bold select-none">•</span>
          <span>{t('recNoteLevel') || 'Your experience level'}</span>
        </li>
        <li className="flex items-start space-x-1.5">
          <span className="text-flow-green font-bold select-none">•</span>
          <span>{t('recNoteLimitation') || 'Any injury or physical limitation'}</span>
        </li>
        <li className="flex items-start space-x-1.5">
          <span className="text-flow-green font-bold select-none">•</span>
          <span>{t('recNoteGoal') || 'Your goal (flexibility, strength, relaxation, posture, etc.)'}</span>
        </li>
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Helper: Format remaining time until reset
// Human-readable format: "Resets in X days, Y hours", "Resets in X hours", etc.
// No seconds displayed.
// ---------------------------------------------------------------------------
function formatResetCountdown(windowExpiresAt, t) {
  if (!windowExpiresAt) return '';

  const expiresMs = new Date(windowExpiresAt).getTime();
  const nowMs = Date.now();
  const diffMs = expiresMs - nowMs;

  if (diffMs <= 0) return '';

  const totalHours = Math.floor(diffMs / (1000 * 60 * 60));
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;

  const dayLabel = days === 1 ? (t('timeDay') || 'day') : (t('timeDays') || 'days');
  const hourLabel = hours === 1 ? (t('timeHour') || 'hour') : (t('timeHours') || 'hours');

  if (days > 0) {
    if (hours > 0) {
      return `${t('resetsIn') || 'Resets in'} ${days} ${dayLabel}, ${hours} ${hourLabel}`;
    }
    return `${t('resetsIn') || 'Resets in'} ${days} ${dayLabel}`;
  }

  const displayHours = Math.max(1, hours);
  const singleHourLabel = displayHours === 1 ? (t('timeHour') || 'hour') : (t('timeHours') || 'hours');
  return `${t('resetsIn') || 'Resets in'} ${displayHours} ${singleHourLabel}`;
}

// ---------------------------------------------------------------------------
// AI Usage Indicator Component
// Compact, displays progress bar of quota REMAINING, percentage remaining,
// and reset timing or start notice. Never shows raw token counts.
// ---------------------------------------------------------------------------
function AiUsageIndicator({ quota, t, compact = false }) {
  const remaining = typeof quota?.remainingPercentage === 'number' ? quota.remainingPercentage : 100;
  const hasActiveWindow = !!quota?.hasActiveWindow && !!quota?.windowExpiresAt;
  const isLow = !!quota?.isLowQuota || remaining < 15;

  // Bar color: green when healthy, amber/yellow when approaching 15%, red when < 15%
  let barColorClass = 'bg-flow-green';
  if (remaining < 15) {
    barColorClass = 'bg-red-500';
  } else if (remaining <= 25) {
    barColorClass = 'bg-amber-400';
  }

  const resetText = hasActiveWindow
    ? formatResetCountdown(quota.windowExpiresAt, t)
    : (t('allowanceNotice') || 'Your 7-day allowance starts with your first question.');

  return (
    <div className={`rounded-lg bg-[#0d1117]/80 border border-[#30363d] text-gray-300 ${compact ? 'p-2.5 text-[11px] space-y-1.5' : 'p-3 text-xs space-y-2'}`}>
      <div className="flex items-center justify-between">
        <span className="font-semibold text-gray-300 tracking-wide uppercase text-[10px]">
          {t('aiUsageTitle') || 'AI Usage'}
        </span>
        <span className={`font-bold ${isLow ? 'text-red-400' : 'text-gray-200'}`}>
          {remaining}% {t('remaining') || 'remaining'}
        </span>
      </div>

      {/* Progress bar representing REMAINING quota */}
      <div className="w-full bg-[#21262d] h-1.5 rounded-full overflow-hidden border border-[#30363d]">
        <div
          className={`h-full rounded-full transition-all duration-300 ${barColorClass}`}
          style={{ width: `${Math.max(0, Math.min(100, remaining))}%` }}
        />
      </div>

      {/* Reset timing or window start notice */}
      {resetText && (
        <p className={`text-[10px] ${isLow ? 'text-amber-400/90 font-medium' : 'text-gray-400'}`}>
          {resetText}
        </p>
      )}
    </div>
  );
}

export default function Chatbot({ asanaContext = null, variant = 'floating', positionClass = '', initialOpen = false }) {
  // -------------------------------------------------------------------------
  // Feature flag — existing gate, unchanged.
  // The chatbot UI only mounts at all when this env var is 'true'.
  // -------------------------------------------------------------------------
  const isEnabled = process.env.NEXT_PUBLIC_ENABLE_AI_ASSISTANT === 'true';

  // -------------------------------------------------------------------------
  // Auth gate — check authentication state before rendering chatbot UI.
  // isAuthenticated: false  → show sign-in prompt when user clicks the button
  // loading: true           → suppress the button entirely (no flicker)
  // -------------------------------------------------------------------------
  const { user, isAuthenticated, loading: authLoading, signIn } = useAuth();
  const { t } = useLanguage();

  const [isOpen, setIsOpen] = useState(initialOpen);
  const [signingIn, setSigningIn] = useState(false);
  const [messages, setMessages] = useState(() => [
    createWelcomeMessage(t('chatbotWelcome'))
  ]);
  const [inputValue, setInputValue] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [quota, setQuota] = useState({
    remainingPercentage: 100,
    windowExpiresAt: null,
    hasActiveWindow: false,
    isLowQuota: false
  });
  const [, setQuotaTick] = useState(0);
  const messagesEndRef = useRef(null);
  const quotaRef = useRef(quota);
  const refreshedExpiryRef = useRef(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    quotaRef.current = quota;
  }, [quota]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const welcomeText = t('chatbotWelcome');

  // Auto-scroll to bottom of chat
  useEffect(() => {
    if (messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isOpen]);

  const fetchQuota = useCallback(async () => {
    if (!isAuthenticated || !user) return;
    try {
      let token = '';
      if (typeof user.getIdToken === 'function') {
        token = await user.getIdToken();
      }
      if (!token || !isMountedRef.current) return;

      const res = await fetch('/api/groq-chat/quota', {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (!res.ok || !isMountedRef.current) return;

      const data = await res.json();
      if (data?.quota && isMountedRef.current) {
        if (!isQuotaWindowExpired(data.quota)) {
          refreshedExpiryRef.current = null;
        }
        setQuota(data.quota);
      }
    } catch (err) {
      console.error('[Chatbot] Failed to fetch quota:', err);
    }
  }, [isAuthenticated, user]);

  // Fetch quota when user is authenticated or when chatbot opens
  useEffect(() => {
    if (!isAuthenticated || !user) return;

    const timer = setTimeout(() => {
      fetchQuota();
    }, 0);

    // Re-render countdown every 60 seconds and refresh from server if the window expired
    const interval = setInterval(() => {
      if (!isMountedRef.current) return;
      setQuotaTick((n) => n + 1);
      const currentQuota = quotaRef.current;
      if (
        isQuotaWindowExpired(currentQuota) &&
        refreshedExpiryRef.current !== currentQuota.windowExpiresAt
      ) {
        refreshedExpiryRef.current = currentQuota.windowExpiresAt;
        fetchQuota();
      }
    }, 60000);

    return () => {
      clearTimeout(timer);
      clearInterval(interval);
    };
  }, [isAuthenticated, user, isOpen, fetchQuota]);

  // Targeted refresh right after the active quota window expires
  useEffect(() => {
    if (!isAuthenticated || !user) return;
    const delayMs = getQuotaRefreshDelayMs(quota);
    if (delayMs === null) return;

    const expiryKey = quota.windowExpiresAt;
    const expiryTimer = setTimeout(() => {
      if (isMountedRef.current && refreshedExpiryRef.current !== expiryKey) {
        refreshedExpiryRef.current = expiryKey;
        fetchQuota();
      }
    }, delayMs);

    return () => clearTimeout(expiryTimer);
  }, [isAuthenticated, user, quota, fetchQuota]);

  const handleClearChat = () => {
    setMessages([createWelcomeMessage(welcomeText)]);
    setInputValue('');
  };

  // -------------------------------------------------------------------------
  // Don't render at all if:
  //  • The AI assistant feature flag is off, OR
  //  • Firebase is still determining auth state (prevents flicker)
  // -------------------------------------------------------------------------
  if (!isEnabled || authLoading) return null;

  // -------------------------------------------------------------------------
  // Sign-in handler — used by the auth gate prompt
  // -------------------------------------------------------------------------
  const handleSignIn = async () => {
    setSigningIn(true);
    await signIn();
    setSigningIn(false);
  };

  // -------------------------------------------------------------------------
  // Chat send handler — only reachable when isAuthenticated is true
  // -------------------------------------------------------------------------
  const handleSend = async (e) => {
    e.preventDefault();
    if (!inputValue.trim() || isLoading || !isAuthenticated || !user || quota.isLowQuota) return;

    const userMessage = { role: 'user', content: inputValue };
    setMessages(prev => [...prev, userMessage]);
    setInputValue('');
    setIsLoading(true);

    try {
      let token = '';
      try {
        if (user && typeof user.getIdToken === 'function') {
          token = await user.getIdToken();
        }
      } catch (tokenErr) {
        console.error('Failed to retrieve Firebase auth token:', tokenErr);
      }

      if (!token) {
        setMessages(prev => [...prev, { role: 'assistant', content: t('authRequiredDesc') || 'Please sign in with Google to continue.' }]);
        setIsLoading(false);
        return;
      }

      const history = messages.map(msg => ({
        role: msg.role,
        content: resolveMessageContent(msg, welcomeText),
      }));
      
      const response = await fetch('/api/groq-chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          message: userMessage.content,
          history,
          asanaContext
        })
      });

      const data = await response.json();
      
      if (data?.quota) {
        if (!isQuotaWindowExpired(data.quota)) {
          refreshedExpiryRef.current = null;
        }
        setQuota(data.quota);
      }

      if (response.ok) {
        setMessages(prev => [...prev, { role: 'assistant', content: data.reply }]);
      } else if (response.status === 429) {
        setMessages(prev => [...prev, {
          role: 'assistant',
          content: t('lowQuotaWarning') || 'Your AI allowance is currently too low for another question.'
        }]);
      } else {
        setMessages(prev => [...prev, {
          role: 'assistant',
          content: t('chatbotErrorPrefix', { error: data.error || t('chatbotGenericError') })
        }]);
      }
    } catch (err) {
      console.error('Chat error:', err);
      setMessages(prev => [...prev, { role: 'assistant', content: t('chatbotConnectionError') }]);
    } finally {
      setIsLoading(false);
    }
  };

  // -------------------------------------------------------------------------
  // Variant: 'pill' — labeled trigger + wider comfortable panel
  // Used on: Home (/), About (/about), Asana Selection (/pose/[id])
  // -------------------------------------------------------------------------
  if (variant === 'pill') {
    return (
      <div className="fixed bottom-6 right-4 sm:right-6 z-40 select-text flex flex-col items-end">

        {/* Pill Trigger — visible when panel is closed */}
        {!isOpen && (
          <button
            onClick={() => setIsOpen(true)}
            className="inline-flex items-center space-x-2.5 px-4 py-2.5 rounded-full bg-[#161b22] border border-flow-green/40 text-flow-green text-sm font-semibold shadow-lg hover:bg-[#21262d] hover:border-flow-green hover:shadow-[0_0_12px_rgba(46,164,79,0.25)] transition duration-200"
            title={t('chatbotPillTooltip')}
            aria-label={t('chatbotPillLabel')}
          >
            <span className="w-2 h-2 rounded-full bg-flow-green animate-pulse flex-shrink-0" />
            <span>{t('chatbotPillLabel')}</span>
            <MessageSquare className="w-4 h-4 flex-shrink-0" />
          </button>
        )}

        {/* Open panel — wider and taller than floating variant */}
        {isOpen && (
          <div className="w-96 max-w-[calc(100vw-2rem)] bg-[#161b22] border border-[#30363d] rounded-xl flex flex-col shadow-2xl overflow-hidden animate-in fade-in slide-in-from-bottom-5 duration-200">

            {/* Panel header */}
            <div className="bg-[#21262d] border-b border-[#30363d] px-4 py-3 flex items-center justify-between flex-shrink-0">
              <div className="flex items-center space-x-2">
                <span className="w-1.5 h-1.5 rounded-full bg-flow-green animate-pulse" />
                <span className="text-xs font-bold text-white tracking-wide uppercase">
                  {t('chatbotHeaderTitle')}
                </span>
              </div>
              <div className="flex items-center space-x-1.5">
                {isAuthenticated && (
                  <button
                    onClick={handleClearChat}
                    className="text-gray-400 hover:text-white transition p-1 rounded hover:bg-[#30363d]"
                    title={t('chatbotClear')}
                    aria-label={t('chatbotClear')}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  onClick={() => setIsOpen(false)}
                  className="text-gray-400 hover:text-white transition p-1 rounded hover:bg-[#30363d]"
                  aria-label={t('closeLabel')}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Auth gate — unauthenticated users see sign-in prompt */}
            {!isAuthenticated ? (
              <div className="p-6 flex flex-col items-center space-y-4 text-center">
                <div className="w-10 h-10 rounded-full bg-flow-green/10 border border-flow-green/30 flex items-center justify-center">
                  <LogIn className="w-5 h-5 text-flow-green" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-white mb-1">
                    {t('authRequiredTitle')}
                  </p>
                  <p className="text-xs text-gray-400 leading-relaxed">
                    {t('authRequiredDesc')}
                  </p>
                </div>
                <button
                  onClick={handleSignIn}
                  disabled={signingIn}
                  className="w-full py-2.5 rounded-lg text-xs font-semibold bg-flow-green text-white hover:bg-flow-green-hover transition disabled:opacity-50 disabled:pointer-events-none flex items-center justify-center space-x-2"
                >
                  {signingIn ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>{t('signingIn')}</span>
                    </>
                  ) : (
                    <>
                      <LogIn className="w-3.5 h-3.5" />
                      <span>{t('signIn')}</span>
                    </>
                  )}
                </button>
              </div>

            ) : (
              /* Authenticated — full chat interface */
              <>
                {/* Message list — taller than floating variant */}
                <div className="h-80 p-4 overflow-y-auto space-y-3 text-xs flex flex-col scrollbar-thin">
                  {/* Recommendation Guidance Note */}
                  <RecommendationNote t={t} compact />

                  {/* AI Usage Indicator directly below Recommendation Note */}
                  <AiUsageIndicator quota={quota} t={t} compact />

                  {messages.map((msg, index) => {
                    const content = resolveMessageContent(msg, welcomeText);
                    return (
                      <div
                        key={index}
                        className={`max-w-[80%] min-w-0 px-3 py-2.5 rounded-lg leading-relaxed ${
                          msg.role === 'user'
                            ? 'bg-flow-green/20 text-white border border-flow-green/25 self-end rounded-br-none'
                            : 'bg-[#21262d] text-gray-300 border border-[#30363d] self-start rounded-bl-none'
                        }`}
                      >
                        {msg.role === 'assistant' ? (
                          <ChatbotMarkdown content={content} />
                        ) : (
                          content
                        )}
                      </div>
                    );
                  })}
                  {isLoading && (
                    <div className="bg-[#21262d] text-gray-400 border border-[#30363d] max-w-[80%] px-3 py-2.5 rounded-lg rounded-bl-none self-start flex items-center space-x-1">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-flow-green" />
                      <span>{t('chatbotAnalyzing')}</span>
                    </div>
                  )}
                  <div ref={messagesEndRef} />
                </div>

                {/* Low Quota Warning banner if remaining < 15% */}
                {quota.isLowQuota && (
                  <div className="px-3 py-2 bg-red-950/40 border-t border-red-800/40 text-[11px] text-red-300 flex-shrink-0">
                    <p className="font-semibold">{t('lowQuotaWarning') || 'Your AI allowance is currently too low for another question.'}</p>
                    {quota.windowExpiresAt && (
                      <p className="text-gray-400 text-[10px] mt-0.5">{formatResetCountdown(quota.windowExpiresAt, t)}</p>
                    )}
                  </div>
                )}

                {/* Input form */}
                <form onSubmit={handleSend} className="p-3 bg-[#21262d] border-t border-[#30363d] flex items-center space-x-2 flex-shrink-0">
                  <input
                    type="text"
                    value={inputValue}
                    onChange={(e) => setInputValue(e.target.value)}
                    placeholder={quota.isLowQuota ? (t('lowQuotaWarning') || 'Allowance too low for another question') : t('chatbotPlaceholder')}
                    className="flex-1 bg-[#161b22] border border-[#30363d] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-flow-green transition disabled:opacity-50 disabled:bg-[#161b22]/50"
                    disabled={isLoading || quota.isLowQuota}
                  />
                  <button
                    type="submit"
                    disabled={!inputValue.trim() || isLoading || quota.isLowQuota}
                    className="p-2 rounded-lg bg-flow-green text-white hover:bg-flow-green-hover transition disabled:opacity-40 disabled:pointer-events-none"
                  >
                    <Send className="w-3.5 h-3.5 fill-white" />
                  </button>
                </form>
              </>
            )}
          </div>
        )}
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // Variant: 'workspace' — true embedded right-side workspace
  // Used on: Watch & Learn (/pose/[id]/watch), Practice (/pose/[id]/practice)
  // Behaves like: width: 100%; height: 100%; position: relative;
  // -------------------------------------------------------------------------
  if (variant === 'workspace') {
    return (
      <div className="w-full h-full flex flex-col relative bg-panel overflow-hidden select-text">
        {/* Workspace Header */}
        <div className="bg-[#0d1117] border-b border-[#30363d] px-4 py-3 flex items-center justify-between flex-shrink-0 select-none">
          <div className="flex items-center space-x-2">
            <span className="w-1.5 h-1.5 rounded-full bg-flow-green animate-pulse flex-shrink-0" />
            <span className="text-xs font-bold text-white tracking-wide uppercase">{t('chatbotHeaderTitle')}</span>
            {asanaContext?.name && (
              <span className="text-[10px] text-gray-400 font-medium bg-[#21262d] px-2 py-0.5 rounded border border-[#30363d] truncate max-w-[130px]">
                {asanaContext.name}
              </span>
            )}
          </div>
          {isOpen && (
            <div className="flex items-center space-x-1">
              {isAuthenticated && (
                <button
                  onClick={handleClearChat}
                  className="text-gray-400 hover:text-white transition p-1 rounded hover:bg-[#21262d]"
                  title={t('chatbotClear')}
                  aria-label={t('chatbotClear')}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                onClick={() => setIsOpen(false)}
                className="text-gray-400 hover:text-white transition p-1 rounded hover:bg-[#21262d]"
                aria-label={t('closeLabel')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>

        {/* Context strip — current step info */}
        {asanaContext?.instruction && (
          <div className="px-4 py-2 bg-flow-green/5 border-b border-[#30363d] flex-shrink-0">
            <p className="text-[10px] text-gray-500 font-semibold uppercase tracking-wider mb-0.5">
              {asanaContext.currentStep && asanaContext.totalSteps
                ? t('stepCount', { step: asanaContext.currentStep, total: asanaContext.totalSteps })
                : t('currentStepLabel')}
            </p>
            <p className="text-xs text-gray-300 leading-relaxed line-clamp-2">{asanaContext.instruction}</p>
          </div>
        )}

        {/* Workspace Body */}
        {!isOpen ? (
          /* CLOSED STATE — Dedicated Assistant Workspace View */
          <div className="flex-1 p-4 sm:p-5 flex flex-col justify-between overflow-y-auto min-h-0">
            <div className="space-y-4">
              <RecommendationNote t={t} />
              {/* AI Usage Indicator directly below Recommendation Note */}
              <AiUsageIndicator quota={quota} t={t} />
            </div>

            {/* Pill trigger at bottom of workspace */}
            <div className="pt-4 border-t border-border-dark flex justify-center flex-shrink-0">
              <button
                onClick={() => setIsOpen(true)}
                className="inline-flex items-center space-x-2.5 px-4 py-2.5 rounded-full bg-[#0d1117] border border-flow-green/40 text-flow-green text-xs font-semibold shadow hover:bg-[#21262d] hover:border-flow-green hover:shadow-[0_0_12px_rgba(46,164,79,0.25)] transition duration-200"
                title={t('chatbotPillTooltip')}
                aria-label={t('chatbotPillLabel')}
              >
                <span className="w-2 h-2 rounded-full bg-flow-green animate-pulse flex-shrink-0" />
                <span>{t('chatbotPillLabel')}</span>
                <MessageSquare className="w-3.5 h-3.5 flex-shrink-0" />
              </button>
            </div>
          </div>
        ) : (
          /* OPEN STATE — Full Chat Panel Filling Right Workspace */
          <div className="flex-1 flex flex-col min-h-0">
            {!isAuthenticated ? (
              <div className="flex-1 p-6 flex flex-col items-center justify-center space-y-4 text-center">
                <div className="w-10 h-10 rounded-full bg-flow-green/10 border border-flow-green/30 flex items-center justify-center">
                  <LogIn className="w-5 h-5 text-flow-green" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-white mb-1">{t('authRequiredTitle')}</p>
                  <p className="text-xs text-gray-400 leading-relaxed">{t('authRequiredDesc')}</p>
                </div>
                <button
                  onClick={handleSignIn}
                  disabled={signingIn}
                  className="w-full max-w-xs py-2.5 rounded-lg text-xs font-semibold bg-flow-green text-white hover:bg-flow-green-hover transition disabled:opacity-50 disabled:pointer-events-none flex items-center justify-center space-x-2"
                >
                  {signingIn ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>{t('signingIn')}</span>
                    </>
                  ) : (
                    <>
                      <LogIn className="w-3.5 h-3.5" />
                      <span>{t('signIn')}</span>
                    </>
                  )}
                </button>
              </div>
            ) : (
              <>
                {/* Message list */}
                <div className="flex-1 p-4 overflow-y-auto space-y-3 text-xs flex flex-col scrollbar-thin min-h-0">
                  {/* Recommendation Guidance Note */}
                  <RecommendationNote t={t} compact />

                  {/* AI Usage Indicator directly below Recommendation Note */}
                  <AiUsageIndicator quota={quota} t={t} compact />

                  {messages.map((msg, index) => {
                    const content = resolveMessageContent(msg, welcomeText);
                    return (
                      <div
                        key={index}
                        className={`max-w-[85%] min-w-0 px-3.5 py-2.5 rounded-lg leading-relaxed ${
                          msg.role === 'user'
                            ? 'bg-flow-green/20 text-white border border-flow-green/25 self-end rounded-br-none'
                            : 'bg-[#21262d] text-gray-300 border border-[#30363d] self-start rounded-bl-none'
                        }`}
                      >
                        {msg.role === 'assistant' ? (
                          <ChatbotMarkdown content={content} />
                        ) : (
                          content
                        )}
                      </div>
                    );
                  })}
                  {isLoading && (
                    <div className="bg-[#21262d] text-gray-400 border border-[#30363d] max-w-[80%] px-3.5 py-2.5 rounded-lg rounded-bl-none self-start flex items-center space-x-1.5">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-flow-green" />
                      <span>{t('chatbotAnalyzing')}</span>
                    </div>
                  )}
                  <div ref={messagesEndRef} />
                </div>

                {/* Low Quota Warning banner if remaining < 15% */}
                {quota.isLowQuota && (
                  <div className="px-3 py-2 bg-red-950/40 border-t border-red-800/40 text-[11px] text-red-300 flex-shrink-0">
                    <p className="font-semibold">{t('lowQuotaWarning') || 'Your AI allowance is currently too low for another question.'}</p>
                    {quota.windowExpiresAt && (
                      <p className="text-gray-400 text-[10px] mt-0.5">{formatResetCountdown(quota.windowExpiresAt, t)}</p>
                    )}
                  </div>
                )}

                {/* Input form */}
                <form onSubmit={handleSend} className="p-3 bg-[#21262d] border-t border-[#30363d] flex items-center space-x-2 flex-shrink-0">
                  <input
                    type="text"
                    value={inputValue}
                    onChange={(e) => setInputValue(e.target.value)}
                    placeholder={quota.isLowQuota ? (t('lowQuotaWarning') || 'Allowance too low for another question') : t('chatbotPlaceholder')}
                    className="flex-1 bg-[#161b22] border border-[#30363d] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-flow-green transition disabled:opacity-50 disabled:bg-[#161b22]/50"
                    disabled={isLoading || quota.isLowQuota}
                  />
                  <button
                    type="submit"
                    disabled={!inputValue.trim() || isLoading || quota.isLowQuota}
                    className="p-2 rounded-lg bg-flow-green text-white hover:bg-flow-green-hover transition disabled:opacity-40 disabled:pointer-events-none"
                  >
                    <Send className="w-3.5 h-3.5 fill-white" />
                  </button>
                </form>
              </>
            )}
          </div>
        )}
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // Variant: 'floating' (default) — original behavior, legacy fallback
  // -------------------------------------------------------------------------
  return (
    <div className="fixed bottom-24 right-6 z-40 select-text">

      {/* Floating Action Button — always visible when feature is enabled */}
      {!isOpen && (
        <button
          onClick={() => setIsOpen(true)}
          className="w-12 h-12 rounded-full bg-flow-green text-white flex items-center justify-center shadow-lg hover:shadow-[0_0_15px_#2ea44f] hover:scale-105 transition duration-300"
          title={t('chatbotTooltip')}
          aria-label={t('chatbotTooltip')}
        >
          <MessageSquare className="w-5 h-5 fill-white" />
        </button>
      )}

      {/* Open panel — branches on authentication state */}
      {isOpen && (
        <div className="w-80 bg-[#161b22] border border-[#30363d] rounded-xl flex flex-col justify-between shadow-2xl overflow-hidden animate-in fade-in slide-in-from-bottom-5 duration-200">

          {/* Panel header — shared between auth prompt and chat */}
          <div className="bg-[#21262d] border-b border-[#30363d] px-4 py-3 flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <span className="w-1.5 h-1.5 rounded-full bg-flow-green animate-pulse"></span>
              <span className="text-xs font-bold text-white tracking-wide uppercase">
                {t('chatbotHeaderTitle')}
              </span>
            </div>
            <div className="flex items-center space-x-1.5">
              {isAuthenticated && (
                <button
                  onClick={handleClearChat}
                  className="text-gray-400 hover:text-white transition p-1 rounded hover:bg-[#30363d]"
                  title={t('chatbotClear')}
                  aria-label={t('chatbotClear')}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                onClick={() => setIsOpen(false)}
                className="text-gray-400 hover:text-white transition p-1 rounded hover:bg-[#30363d]"
                aria-label={t('closeLabel')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* ---------------------------------------------------------------
            AUTHENTICATION GATE
            Unauthenticated users see a sign-in prompt instead of the chat.
          --------------------------------------------------------------- */}
          {!isAuthenticated ? (
            <div className="p-6 flex flex-col items-center space-y-4 text-center">
              <div className="w-10 h-10 rounded-full bg-flow-green/10 border border-flow-green/30 flex items-center justify-center">
                <LogIn className="w-5 h-5 text-flow-green" />
              </div>
              <div>
                <p className="text-sm font-semibold text-white mb-1">
                  {t('authRequiredTitle')}
                </p>
                <p className="text-xs text-gray-400 leading-relaxed">
                  {t('authRequiredDesc')}
                </p>
              </div>
              <button
                onClick={handleSignIn}
                disabled={signingIn}
                className="w-full py-2.5 rounded-lg text-xs font-semibold bg-flow-green text-white hover:bg-flow-green-hover transition disabled:opacity-50 disabled:pointer-events-none flex items-center justify-center space-x-2"
              >
                {signingIn ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>{t('signingIn')}</span>
                  </>
                ) : (
                  <>
                    <LogIn className="w-3.5 h-3.5" />
                    <span>{t('signIn')}</span>
                  </>
                )}
              </button>
            </div>

          ) : (
            /* ---------------------------------------------------------------
              AUTHENTICATED — full chat interface (existing behavior, unchanged)
            --------------------------------------------------------------- */
            <>
              {/* Message List */}
              <div className="h-72 p-4 overflow-y-auto space-y-3 text-xs flex flex-col scrollbar-thin">
                {/* Recommendation Guidance Note */}
                <RecommendationNote t={t} compact />

                {/* AI Usage Indicator directly below Recommendation Note */}
                <AiUsageIndicator quota={quota} t={t} compact />

                {messages.map((msg, index) => {
                  const content = resolveMessageContent(msg, welcomeText);
                  return (
                    <div
                      key={index}
                      className={`max-w-[80%] min-w-0 px-3 py-2.5 rounded-lg leading-relaxed ${
                        msg.role === 'user'
                          ? 'bg-flow-green/20 text-white border border-flow-green/25 self-end rounded-br-none'
                          : 'bg-[#21262d] text-gray-300 border border-[#30363d] self-start rounded-bl-none'
                      }`}
                    >
                      {msg.role === 'assistant' ? (
                        <ChatbotMarkdown content={content} />
                      ) : (
                        content
                      )}
                    </div>
                  );
                })}
                {isLoading && (
                  <div className="bg-[#21262d] text-gray-400 border border-[#30363d] max-w-[80%] px-3 py-2.5 rounded-lg rounded-bl-none self-start flex items-center space-x-1">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-flow-green" />
                    <span>{t('chatbotAnalyzing')}</span>
                  </div>
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Low Quota Warning banner if remaining < 15% */}
              {quota.isLowQuota && (
                <div className="px-3 py-2 bg-red-950/40 border-t border-red-800/40 text-[11px] text-red-300 flex-shrink-0">
                  <p className="font-semibold">{t('lowQuotaWarning') || 'Your AI allowance is currently too low for another question.'}</p>
                  {quota.windowExpiresAt && (
                    <p className="text-gray-400 text-[10px] mt-0.5">{formatResetCountdown(quota.windowExpiresAt, t)}</p>
                  )}
                </div>
              )}

              {/* Input Form */}
              <form onSubmit={handleSend} className="p-3 bg-[#21262d] border-t border-[#30363d] flex items-center space-x-2">
                <input
                  type="text"
                  value={inputValue}
                  onChange={(e) => setInputValue(e.target.value)}
                  placeholder={quota.isLowQuota ? (t('lowQuotaWarning') || 'Allowance too low for another question') : t('chatbotPlaceholder')}
                  className="flex-1 bg-[#161b22] border border-[#30363d] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-flow-green transition disabled:opacity-50 disabled:bg-[#161b22]/50"
                  disabled={isLoading || quota.isLowQuota}
                />
                <button
                  type="submit"
                  disabled={!inputValue.trim() || isLoading || quota.isLowQuota}
                  className="p-2 rounded-lg bg-flow-green text-white hover:bg-flow-green-hover transition disabled:opacity-40 disabled:pointer-events-none"
                >
                  <Send className="w-3.5 h-3.5 fill-white" />
                </button>
              </form>
            </>
          )}
        </div>
      )}
    </div>
  );
}
