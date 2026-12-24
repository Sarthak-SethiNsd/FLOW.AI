import React from 'react';
import { notFound, redirect } from 'next/navigation';
import {
  getAsanaById,
  getAllAsanaIdsIncludingAliases,
  resolveCanonicalAsanaId,
} from '@/utils/asanas';
import PoseSelectionClient from './PoseSelectionClient';

export async function generateStaticParams() {
  return getAllAsanaIdsIncludingAliases().map((id) => ({ id }));
}

export default async function PoseSelectionPage({ params }) {
  const { id } = await params;
  const canonicalId = resolveCanonicalAsanaId(id);
  const asana = getAsanaById(id);

  if (!asana) {
    notFound();
  }

  if (canonicalId !== id) {
    redirect(`/pose/${canonicalId}`);
  }

  return <PoseSelectionClient rawAsana={asana} />;
}
