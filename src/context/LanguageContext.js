'use client';

import React, { createContext, useContext, useSyncExternalStore } from 'react';
import { UI_TRANSLATIONS } from '@/locales/translations';
import { POSE_TRANSLATIONS } from '@/locales/poseTranslations';

const LanguageContext = createContext({
  language: 'en',
  setLanguage: () => {},
  t: (key, params = {}) => key,
  getLocalizedAsana: (asana) => asana,
  isMounted: false,
});

// External store backing language persistence in localStorage.
// Server snapshot is always 'en' so SSR and initial hydration always match.
let fallbackLanguage = 'en';
const languageListeners = new Set();

function notifyLanguageListeners() {
  for (const listener of languageListeners) {
    listener();
  }
}

function subscribeLanguage(listener) {
  languageListeners.add(listener);
  const handleStorage = (event) => {
    if (event.key === 'lang' || event.key === null) {
      listener();
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', handleStorage);
  }
  return () => {
    languageListeners.delete(listener);
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', handleStorage);
    }
  };
}

function getLanguageSnapshot() {
  try {
    const saved = localStorage.getItem('lang');
    if (saved === 'hi' || saved === 'en') {
      fallbackLanguage = saved;
      return saved;
    }
  } catch (e) {
    console.warn('localStorage read error:', e);
  }
  return fallbackLanguage;
}

function getServerLanguageSnapshot() {
  return 'en';
}

const emptySubscribe = () => () => {};
const getClientMounted = () => true;
const getServerMounted = () => false;

export function LanguageProvider({ children }) {
  const language = useSyncExternalStore(
    subscribeLanguage,
    getLanguageSnapshot,
    getServerLanguageSnapshot
  );
  const isMounted = useSyncExternalStore(
    emptySubscribe,
    getClientMounted,
    getServerMounted
  );

  const setLanguage = (newLang) => {
    if (newLang !== 'en' && newLang !== 'hi') return;
    fallbackLanguage = newLang;
    try {
      localStorage.setItem('lang', newLang);
    } catch (e) {
      console.warn('localStorage write error:', e);
    }
    notifyLanguageListeners();
  };

  /**
   * Helper function to look up translated UI string by key.
   * Supports placeholder interpolation, e.g., t('stepCount', { step: 1, total: 6 })
   */
  const t = (key, params = {}) => {
    const dict = UI_TRANSLATIONS[language] || UI_TRANSLATIONS.en;
    let val = dict[key] ?? UI_TRANSLATIONS.en[key] ?? key;
    if (typeof val === 'string') {
      Object.keys(params).forEach((pKey) => {
        val = val.replace(new RegExp(`\\{${pKey}\\}`, 'g'), params[pKey]);
      });
    }
    return val;
  };

  /**
   * Translates a pose configuration object into the current active language.
   * If language is 'en', returns original asana object unmodified.
   */
  const getLocalizedAsana = (asana) => {
    if (!asana) return asana;
    if (language === 'en') return asana;

    const poseTrans = POSE_TRANSLATIONS[asana.id];
    if (!poseTrans) return asana;

    const steps = (asana.steps || []).map((step, idx) => {
      const stepTrans = poseTrans.steps?.[idx];
      if (!stepTrans) return step;
      return {
        ...step,
        instruction: stepTrans.instruction || step.instruction,
        voice_prompt: stepTrans.voice_prompt || step.voice_prompt,
      };
    });

    return {
      ...asana,
      name: poseTrans.name || asana.name,
      sanskrit: poseTrans.sanskrit || asana.sanskrit,
      english: poseTrans.english || asana.english,
      difficulty: poseTrans.difficulty || asana.difficulty,
      description: poseTrans.description || asana.description,
      benefits: poseTrans.benefits || asana.benefits,
      steps,
    };
  };

  return (
    <LanguageContext.Provider value={{ language, setLanguage, t, getLocalizedAsana, isMounted }}>
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage() {
  return useContext(LanguageContext);
}
