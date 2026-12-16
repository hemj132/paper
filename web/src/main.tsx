import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import './styles.css';
import { Toaster } from './components/ui';
import { RequireAuth } from './auth';
import Login from './pages/Login';
import Register from './pages/Register';
import Workbench from './pages/Workbench';
import Upload from './pages/Upload';
import PaperDetail from './pages/PaperDetail';
import Review from './pages/Review';
import Errbook from './pages/Errbook';
import Account from './pages/Account';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false },
  },
});

function App(): React.ReactElement {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<Register />} />
          <Route path="/" element={<RequireAuth><Workbench /></RequireAuth>} />
          <Route path="/upload" element={<RequireAuth><Upload /></RequireAuth>} />
          <Route path="/papers/:id" element={<RequireAuth><PaperDetail /></RequireAuth>} />
          <Route path="/notes/:id" element={<RequireAuth><Review /></RequireAuth>} />
          <Route path="/errbook" element={<RequireAuth><Errbook /></RequireAuth>} />
          <Route path="/account" element={<RequireAuth><Account /></RequireAuth>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        <Toaster />
      </BrowserRouter>
    </QueryClientProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
