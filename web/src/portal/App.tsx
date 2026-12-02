import { lazy, Suspense } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { setSignedOutHandler } from '@shared/api/client';
import { createPortalQueryClient } from './api/queryClient';
import ErrorBoundary from './ErrorBoundary';
import { goToSignIn } from './lib/session';
import AppRouter from './router';

// Lazy: the toasts bring framer-motion, and the first page does not need them.
const ToastHost = lazy(() => import('@shared/ui/Toast').then((m) => ({ default: m.ToastHost })));

const queryClient = createPortalQueryClient();
// Any 401 of the API: the session is over, Sign in says so.
setSignedOutHandler(() => goToSignIn(queryClient));

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ErrorBoundary>
        <AppRouter />
      </ErrorBoundary>
      <Suspense fallback={null}>
        <ToastHost />
      </Suspense>
    </QueryClientProvider>
  );
}
