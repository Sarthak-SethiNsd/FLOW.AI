'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Activity, LogIn, LogOut } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import { useAuth } from '@/context/AuthContext';
import { isNavPathActive } from '@/utils/uxHelpers';

export default function Header({ cameraConnected = false, cameraActive = false }) {
  const pathname = usePathname();
  const { language, setLanguage, t } = useLanguage();
  const { user, loading, isAuthenticated, signIn, signOut } = useAuth();
  const [signingIn, setSigningIn] = useState(false);
  const isMyPracticeActive = isNavPathActive(pathname, '/');

  const handleSignIn = async () => {
    setSigningIn(true);
    await signIn();
    setSigningIn(false);
  };

  return (
    <header className="flex items-center justify-between px-4 md:px-8 py-3.5 bg-[#161b22] border-b border-[#30363d] select-none">
      <div className="flex items-center space-x-6 md:space-x-10">
        <Link href="/" className="flex items-center space-x-2 hover:opacity-90 transition">
          <Activity className="w-5 h-5 text-flow-green animate-pulse" />
          <span className="font-bold text-white tracking-wide text-lg">{t('brandName')}</span>
        </Link>
        <nav className="hidden sm:flex items-center space-x-6 text-sm font-medium text-gray-400">
          <Link
            href="/"
            aria-current={isMyPracticeActive ? 'page' : undefined}
            className={`pb-0.5 transition-colors ${
              isMyPracticeActive
                ? 'text-white border-b-2 border-flow-green'
                : 'text-gray-400 hover:text-white border-b-2 border-transparent'
            }`}
          >
            {t('myPractice')}
          </Link>
        </nav>
      </div>

      <div className="flex items-center space-x-3">
        {/* Language Selector: English | हिन्दी */}
        <div className="flex items-center space-x-1 bg-[#21262d] px-2.5 py-1 rounded-full border border-[#30363d] text-xs font-semibold select-none">
          <button
            onClick={() => setLanguage('en')}
            className={`px-2 py-0.5 rounded-full transition-all ${
              language === 'en'
                ? 'text-white font-bold bg-[#30363d] shadow-sm'
                : 'text-gray-400 hover:text-gray-200'
            }`}
            aria-label="Switch to English"
          >
            English
          </button>
          <span className="text-gray-500 font-normal">|</span>
          <button
            onClick={() => setLanguage('hi')}
            className={`px-2 py-0.5 rounded-full transition-all ${
              language === 'hi'
                ? 'text-flow-green font-bold bg-[#30363d] shadow-sm'
                : 'text-gray-400 hover:text-gray-200'
            }`}
            aria-label="हिंदी में बदलें"
          >
            हिन्दी
          </button>
        </div>

        {/* Auth Button — only renders after Firebase has resolved auth state */}
        {!loading && (
          isAuthenticated ? (
            /* Signed-in: avatar initial + email + sign-out */
            <div className="flex items-center space-x-2">
              {/* User avatar chip */}
              <div
                className="w-7 h-7 rounded-full bg-flow-green/20 border border-flow-green/40 flex items-center justify-center text-xs font-bold text-flow-green uppercase flex-shrink-0"
                title={`${t('authUserLabel')}: ${user?.displayName || user?.email || ''}`}
              >
                {(user?.displayName || user?.email || '?').charAt(0)}
              </div>
              {/* Signed-in email — visible on sm+ screens, sourced from Firebase user object */}
              {user?.email && (
                <span className="hidden sm:inline text-xs text-gray-300 max-w-[140px] truncate" title={user.email}>
                  {user.email}
                </span>
              )}
              {/* Sign-out button */}
              <button
                onClick={signOut}
                className="flex items-center space-x-1 bg-[#21262d] px-2.5 py-1 rounded-full border border-[#30363d] text-xs text-gray-400 hover:text-white hover:border-gray-500 transition-all"
                aria-label={t('signOut')}
                title={t('signOut')}
              >
                <LogOut className="w-3 h-3" />
                <span className="hidden sm:inline">{t('signOut')}</span>
              </button>
            </div>
          ) : (
            /* Signed-out: sign-in button */
            <button
              onClick={handleSignIn}
              disabled={signingIn}
              className="flex items-center space-x-1.5 bg-[#21262d] px-2.5 py-1 rounded-full border border-[#30363d] text-xs text-gray-400 hover:text-white hover:border-gray-500 transition-all disabled:opacity-50 disabled:pointer-events-none"
              aria-label={t('signIn')}
              title={t('signIn')}
            >
              <LogIn className="w-3 h-3" />
              <span className="hidden sm:inline">
                {signingIn ? t('signingIn') : t('signIn')}
              </span>
            </button>
          )
        )}

        {/* Camera Status Indicator */}
        {cameraActive ? (
          <div className="flex items-center space-x-2 bg-[#21262d] px-3 py-1.5 rounded-full border border-[#30363d]">
            <span className="relative flex h-2 w-2">
              <span className={`animate-ping absolute inline-flex h-full w-full rounded-full ${cameraConnected ? 'bg-flow-green' : 'bg-red-500'} opacity-75`}></span>
              <span className={`relative inline-flex rounded-full h-2 w-2 ${cameraConnected ? 'bg-flow-green' : 'bg-red-500'}`}></span>
            </span>
            <span className="text-xs font-medium text-gray-300 hidden sm:inline">
              {cameraConnected ? t('cameraConnected') : t('cameraDenied')}
            </span>
          </div>
        ) : (
          <span className="text-xs bg-[#21262d] px-3 py-1.5 rounded-full border border-[#30363d] text-gray-400 hidden sm:inline">
            {t('cameraOff')}
          </span>
        )}
      </div>
    </header>
  );
}
