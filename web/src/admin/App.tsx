import { QueryClientProvider } from '@tanstack/react-query';
import { goToSignIn } from '@admin/api/session';
import { createQueryClient } from '@admin/api/queries';
import ErrorBoundary from '@admin/ErrorBoundary';
import AppRouter from '@admin/router';
import { setSignedOutHandler } from '@shared/api/client';
import { ToastHost } from '@shared/ui';

const queryClient = createQueryClient();
// Any 401 of the API: the session is over, Sign in comes back here afterwards.
setSignedOutHandler(() => goToSignIn(queryClient));

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ErrorBoundary>
        <AppRouter />
      </ErrorBoundary>
      <ToastHost />
    </QueryClientProvider>
  );
}
