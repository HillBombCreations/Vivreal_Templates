'use client';

import * as Sentry from "@sentry/nextjs";
import { useEffect } from "react";
import QuotaExceeded from '@/components/QuotaExceeded';

export default function GlobalError({
  error,
}: {
  error: Error & { status?: number; digest?: string };
}) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  const isQuota = error.message?.includes('402') || error.status === 402;

  return (
    <html lang="en">
      <body>
        {isQuota ? (
          <QuotaExceeded />
        ) : (
          <main className="min-h-[100dvh] flex items-center justify-center bg-gray-50 px-6">
            <div className="max-w-md text-center">
              <h1 className="text-2xl font-bold tracking-tight text-gray-900">
                Something went wrong
              </h1>
              <p className="mt-3 text-base text-gray-500">
                We&apos;re having trouble loading this page. Please try again in a moment.
              </p>
            </div>
          </main>
        )}
      </body>
    </html>
  );
}
