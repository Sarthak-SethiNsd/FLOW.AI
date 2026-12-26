'use client';

import React from 'react';
import Link from 'next/link';
import Header from '@/components/Header';
import { ShieldAlert, RotateCcw, ArrowLeft } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';

export default function Error({ reset }) {
  const { t } = useLanguage();

  return (
    <div className="min-h-screen flex flex-col bg-background text-foreground">
      <Header cameraActive={false} />

      <main className="flex-1 flex items-center justify-center px-4 py-12">
        <div className="max-w-md w-full bg-[#161b22] border border-[#30363d] rounded-2xl p-8 text-center shadow-2xl space-y-5">
          <div className="w-14 h-14 mx-auto rounded-xl bg-red-500/10 border border-red-500/20 flex items-center justify-center text-red-400">
            <ShieldAlert className="w-7 h-7" />
          </div>
          <div className="space-y-2 select-text">
            <h1 className="text-2xl font-extrabold text-white tracking-tight">
              {t('errorTitle')}
            </h1>
            <p className="text-sm text-gray-400 leading-relaxed">
              {t('errorDesc')}
            </p>
          </div>
          <div className="pt-2 flex flex-col sm:flex-row gap-3 justify-center">
            <button
              onClick={() => reset()}
              className="inline-flex items-center justify-center space-x-2 px-5 py-3 rounded-xl text-sm font-semibold bg-flow-green hover:bg-flow-green-hover text-white transition"
            >
              <RotateCcw className="w-4 h-4" />
              <span>{t('tryAgain')}</span>
            </button>
            <Link
              href="/"
              className="inline-flex items-center justify-center space-x-2 px-5 py-3 rounded-xl text-sm font-semibold bg-[#21262d] hover:bg-[#30363d] text-gray-200 border border-[#30363d] transition"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>{t('returnHome')}</span>
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}
