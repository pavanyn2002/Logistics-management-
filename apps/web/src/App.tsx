import { Component, Suspense, lazy, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './auth';
import { Login } from './pages/Login';
import { Track } from './pages/Track';
import { Loading } from './ui';

// The staff console and the driver app are separate bundles: a driver's phone never downloads the console.
const StaffApp = lazy(() => import('./staff/routes'));
const DriverApp = lazy(() => import('./driver/routes'));
// The customer booking app (task L10) is a third bundle, opened at /book.
const BookApp = lazy(() => import('./book/routes'));

/** Last line of defence: a rendering bug shows a message and a way out instead of a blank page. */
class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="fullpage">
        <h1>Something went wrong</h1>
        <p>The page could not be shown. Reload to try again.</p>
        <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
          Reload
        </button>
      </main>
    );
  }
}

function FullPageLoading() {
  return (
    <main className="fullpage">
      <Loading />
    </main>
  );
}

function SignedIn() {
  const { status, user, isStaff, retry, problem } = useAuth();
  const location = useLocation();
  if (status === 'loading') return <FullPageLoading />;
  if (status === 'offline') {
    return (
      <main className="fullpage">
        <h1>{problem ? 'Could not open your session' : 'Cannot reach the server'}</h1>
        <p>{problem ?? 'Check your internet connection.'} You are still signed in.</p>
        <button type="button" className="btn btn-primary btn-big" onClick={retry}>
          Try again
        </button>
      </main>
    );
  }
  if (!user) {
    return (
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="*" element={<Navigate to="/login" replace state={{ from: location.pathname + location.search }} />} />
      </Routes>
    );
  }
  // A customer who reaches the staff or driver pages belongs in the booking app.
  if (user.role === 'CUSTOMER') return <Navigate to="/book" replace />;
  if (location.pathname === '/login') {
    const from = (location.state as { from?: unknown } | null)?.from;
    return <Navigate to={typeof from === 'string' && from.startsWith('/') && !from.startsWith('//') ? from : '/'} replace />;
  }
  return <Suspense fallback={<FullPageLoading />}>{isStaff ? <StaffApp /> : <DriverApp />}</Suspense>;
}

export function App() {
  return (
    <ErrorBoundary>
      <Routes>
        <Route path="/track/:token" element={<Track />} />
        <Route
          path="/book/*"
          element={
            <Suspense fallback={<FullPageLoading />}>
              <BookApp />
            </Suspense>
          }
        />
        <Route path="*" element={<SignedIn />} />
      </Routes>
    </ErrorBoundary>
  );
}
