import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import SetupNeeded from './components/SetupNeeded'
import DemoBanner from './components/DemoBanner'
import LoadBoundary, { AppFailed } from './components/LoadBoundary'
import { AuthProvider } from './auth/AuthProvider'
import { watchForUpdates } from './lib/appUpdate'
import { envProblems, isConfigured } from './lib/supabase'
import './index.css'

// The installed app follows its own updates (dev has no service worker).
if (import.meta.env.PROD) watchForUpdates()

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    {/* A build-time constant: outside `npm run demo` the banner is not in the bundle. */}
    {import.meta.env.MODE === 'demo' && <DemoBanner />}
    {isConfigured ? (
      <LoadBoundary failed={<AppFailed />}>
        <AuthProvider>
          <App />
        </AuthProvider>
      </LoadBoundary>
    ) : (
      <SetupNeeded problems={envProblems} />
    )}
  </StrictMode>
)
