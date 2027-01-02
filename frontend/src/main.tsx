import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { i18nReady } from './i18n/config'
import App from './App.tsx'
import LocalizedThemeProvider from './i18n/LocalizedThemeProvider'
import { CssBaseline } from '@mui/material'
import { CommandProvider } from './commands/CommandProvider'
import { AuthProvider } from './auth/AuthContext'
import { FocusManagerProvider } from './focus/FocusManager'
import LanguageSynchronizer from './i18n/LanguageSynchronizer'
import PrerenderLanguageVisibilityGate from './startup/PrerenderLanguageVisibilityGate'
import { registerServiceWorker } from './pwa/registerServiceWorker'
import { startInstallPromptCapture } from './pwa/installPromptStore'
import { redirectToPreferredLanguageVersion } from './i18n/publicPageLanguageRedirect'
import { rememberEarlySearchField } from './startup/earlySearchField'
import { handleTranslationLoadFailure } from './startup/translationLoadFailure'
import { installOverlayHistoryPopstateGuard } from './hooks/overlayHistoryPopstate'

// A visitor landing on a public page in the other language is sent to their
// language version before anything renders (see publicPageLanguageRedirect).
if (!redirectToPreferredLanguageVersion()) {
  startInstallPromptCapture()
  registerServiceWorker()
  // Only the visitor's language is downloaded (i18n/config.ts); render once it
  // is there, so the first render never shows raw translation keys. A
  // prerendered public page stays visible meanwhile.
  i18nReady.then(renderApp, handleTranslationLoadFailure)
}

function renderApp() {
  // Must run before BrowserRouter registers its window popstate listener.
  installOverlayHistoryPopstateGuard()
  const root = document.getElementById('root')!
  rememberEarlySearchField(root)
  createRoot(root).render(
    <StrictMode>
      <PrerenderLanguageVisibilityGate>
        <LocalizedThemeProvider>
          <CssBaseline />
          <AuthProvider>
            <LanguageSynchronizer />
            <FocusManagerProvider>
              <CommandProvider>
                <App />
              </CommandProvider>
            </FocusManagerProvider>
          </AuthProvider>
        </LocalizedThemeProvider>
      </PrerenderLanguageVisibilityGate>
    </StrictMode>,
  )
}
