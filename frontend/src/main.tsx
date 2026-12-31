import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from './contexts/AuthContext';
import { SocketProvider } from './hooks/useSocket';
import { ToastProvider } from './components/ui';
import { FileViewerProvider } from './components/files/FileViewer';
import App from './App';
import { handleSignupReturn } from './utils/embeddedSignup';
import './theme/index.css';

document.documentElement.classList.remove('dark');
localStorage.removeItem('tb-theme');

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 20_000,
      refetchOnWindowFocus: false,
      retry: (count, err) => {
        const status = (err as unknown as { status?: number }).status;
        return count < 1 && !(status && status < 500);
      },
    },
  },
});

// The WhatsApp connect popup only passes its code back; it must not start the app.
if (!handleSignupReturn()) {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <AuthProvider>
            <ToastProvider>
              <SocketProvider>
                <FileViewerProvider>
                  <App />
                </FileViewerProvider>
              </SocketProvider>
            </ToastProvider>
          </AuthProvider>
        </BrowserRouter>
      </QueryClientProvider>
    </React.StrictMode>,
  );
}
