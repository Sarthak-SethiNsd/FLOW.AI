import React from 'react';
import { notFound, redirect } from 'next/navigation';
import {
  getAsanaById,
  getAllAsanaIdsIncludingAliases,
  resolveCanonicalAsanaId,
} from '@/utils/asanas';
import PracticeClient from './PracticeClient';

export async function generateStaticParams() {
  return getAllAsanaIdsIncludingAliases().map((id) => ({ id }));
}

export default async function PracticePage({ params }) {
  const { id } = await params;
  const canonicalId = resolveCanonicalAsanaId(id);
  const asana = getAsanaById(id);

  if (!asana) {
    notFound();
  }

  if (canonicalId !== id) {
    redirect(`/pose/${canonicalId}/practice`);
  }

  return <PracticeClient asana={asana} />;
}
