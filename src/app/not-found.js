'use client';

import React from 'react';
import Link from 'next/link';
import Header from '@/components/Header';
import { ArrowLeft, Compass } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';

export default function NotFound() {
  const { t } = useLanguage();

  return (
    <div className="min-h-screen flex flex-col bg-background text-foreground">
      <Header cameraActive={false} />

      <main className="flex-1 flex items-center justify-center px-4 py-12">
        <div className="max-w-md w-full bg-[#161b22] border border-[#30363d] rounded-2xl p-8 text-center shadow-2xl space-y-5">
          <div className="w-14 h-14 mx-auto rounded-xl bg-flow-green/10 border border-flow-green/20 flex items-center justify-center text-flow-green">
            <Compass className="w-7 h-7" />
          </div>
          <div className="space-y-2 select-text">
            <p className="text-xs font-mono font-bold tracking-widest uppercase text-flow-green">
              {t('notFoundCode')}
            </p>
            <h1 className="text-2xl font-extrabold text-white tracking-tight">
              {t('notFoundTitle')}
            </h1>
            <p className="text-sm text-gray-400 leading-relaxed">
              {t('notFoundDesc')}
            </p>
          </div>
          <div className="pt-2">
            <Link
              href="/"
              className="inline-flex items-center justify-center space-x-2 px-5 py-3 rounded-xl text-sm font-semibold bg-flow-green hover:bg-flow-green-hover text-white transition"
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
