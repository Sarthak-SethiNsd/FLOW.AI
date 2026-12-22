import { NextResponse } from 'next/server';
import { verifyBearerToken } from '@/lib/firebaseAdmin';
import { getUserQuotaStatus } from '@/lib/quota';

export async function GET(request) {
  try {
    const authResult = await verifyBearerToken(request);
    if (!authResult.ok) {
      return NextResponse.json({ error: authResult.error }, { status: authResult.status });
    }

    const quotaStatus = await getUserQuotaStatus(authResult.uid);

    // Ensure ONLY public fields are sent (never raw tokens)
    return NextResponse.json({
      quota: {
        remainingPercentage: quotaStatus.remainingPercentage,
        windowExpiresAt: quotaStatus.windowExpiresAt,
        hasActiveWindow: quotaStatus.hasActiveWindow,
        isLowQuota: quotaStatus.isLowQuota
      }
    });
  } catch (err) {
    console.error('[quota-route] Server error:', err);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
