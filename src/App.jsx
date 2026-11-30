import { lazy, Suspense } from "react";
import { createBrowserRouter, Navigate, RouterProvider, useLocation } from "react-router-dom";
import { SessionProvider } from "./context/SessionContext";
import { useSession } from "./context/useSession";
import AppShell from "./components/AppShell";
import PublicSiteLayout from "./components/PublicSiteLayout";
const Home = lazy(() => import("./pages/Home.jsx"));
const Paste = lazy(() => import("./pages/Paste.jsx"));
const ViewPaste = lazy(() => import("./pages/ViewPaste.jsx"));
const SharedPaste = lazy(() => import("./pages/SharedPaste.jsx"));
const Profile = lazy(() => import("./pages/Profile.jsx"));
const Settings = lazy(() => import("./pages/Settings.jsx"));
const Landing = lazy(() => import("./pages/Landing.jsx"));
const About = lazy(() => import("./pages/About.jsx"));
const Help = lazy(() => import("./pages/Help.jsx"));
const Privacy = lazy(() => import("./pages/Privacy.jsx"));
const Terms = lazy(() => import("./pages/Terms.jsx"));
const Login = lazy(() => import("./pages/Login.jsx"));
const Signup = lazy(() => import("./pages/Signup.jsx"));
const VerifyEmail = lazy(() => import("./pages/VerifyEmail.jsx"));
const ForgotPassword = lazy(() => import("./pages/ForgotPassword.jsx"));
const ResetPassword = lazy(() => import("./pages/ResetPassword.jsx"));
const NotFound = lazy(() => import("./pages/NotFound.jsx"));
const Analytics = lazy(() => import("./pages/Analytics.jsx"));
const Review = lazy(() => import("./pages/Review.jsx"));
const Compare = lazy(() => import("./pages/Compare.jsx"));

function LoadingScreen() {
  return (
    <div className="launch-screen">
      <div className="launch-card">
        <div className="launch-logo">PV</div>
        <p className="eyebrow">SECURE DEVELOPER WORKSPACE</p>
        <h1>Preparing your vault…</h1>
        <div className="loading-bar" />
      </div>
    </div>
  );
}

function RootRoute() {
  const { user, loading } = useSession();
  if (loading) return <LoadingScreen />;
  if (user) return <Navigate to="/dashboard" replace />;
  return <PublicSiteLayout><Landing /></PublicSiteLayout>;
}

function GuestRoute({ children }) {
  const { user, loading } = useSession();
  if (loading) return <LoadingScreen />;
  if (user) return <Navigate to="/dashboard" replace />;
  return children;
}

function ProtectedRoute() {
  const { user, loading } = useSession();
  const location = useLocation();
  if (loading) return <LoadingScreen />;
  if (!user) {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  }
  return <AppShell />;
}

const router = createBrowserRouter([
  { path: "/", element: <RootRoute /> },
  { path: "/about", element: <PublicSiteLayout><About /></PublicSiteLayout> },
  { path: "/help", element: <PublicSiteLayout><Help /></PublicSiteLayout> },
  { path: "/privacy", element: <PublicSiteLayout><Privacy /></PublicSiteLayout> },
  { path: "/terms", element: <PublicSiteLayout><Terms /></PublicSiteLayout> },
  { path: "/login", element: <GuestRoute><Login /></GuestRoute> },
  { path: "/signup", element: <GuestRoute><Signup /></GuestRoute> },
  { path: "/verify-email", element: <VerifyEmail /> },
  { path: "/forgot-password", element: <GuestRoute><ForgotPassword /></GuestRoute> },
  { path: "/reset-password", element: <ResetPassword /> },
  {
    element: <ProtectedRoute />,
    children: [
      { path: "/dashboard", element: <Home /> },
      { path: "/pastes", element: <Paste /> },
      { path: "/analytics", element: <Analytics /> },
      { path: "/review", element: <Review /> },
      { path: "/compare", element: <Compare /> },
      { path: "/pastes/:id", element: <ViewPaste /> },
      { path: "/profile", element: <Profile /> },
      { path: "/settings", element: <Settings /> }
    ]
  },
  { path: "/share/:shareId", element: <main className="page-container"><SharedPaste /></main> },
  { path: "*", element: <NotFound /> }
]);

export default function App() {
  return (
    <SessionProvider>
      <Suspense fallback={<LoadingScreen />}>
        <RouterProvider router={router} />
      </Suspense>
    </SessionProvider>
  );
}
