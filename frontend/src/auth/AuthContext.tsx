import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  acceptConsent as acceptConsentRequest,
  activate as activateRequest,
  getMe,
  login as loginRequest,
  startGuestDemo as startGuestDemoRequest,
  endGuestDemo as endGuestDemoRequest,
  logout as logoutRequest,
  register as registerRequest,
  resendActivation as resendActivationRequest,
  requestPasswordReset as requestPasswordResetRequest,
  confirmPasswordReset as confirmPasswordResetRequest,
  requestAccountDeletion as requestAccountDeletionRequest,
  restoreAccount as restoreAccountRequest,
  switchActiveProject as switchActiveProjectRequest,
} from "./authApi";
import {
  AUTHENTICATION_EXPIRED_EVENT,
  type AuthenticationExpiredEventDetail,
} from "./authEvents";
import type { AuthUser } from "./types";
import { AuthContext, type AuthContextValue } from "./authContextShared";
import { findPublicPageVariant } from "../seo/seoConfig";
import { toAppRelativePathname } from "../i18n/routeLanguage";
import { clearApiResponseCache } from "../api/responseCache";
import { applyAccountLanguage } from "../i18n/useLanguagePreference";
import { AccountHintsProvider } from "./AccountHintsProvider";
import { WhatsNewProvider } from "../whatsNew/WhatsNewProvider";
import { resolveUnitSystem } from "../hooks/useUnitSystem";
import { setActiveUnitSystem } from "../utils/activeUnitSystem";

const GUEST_DEMO_SESSION_KEY = 'guestDemoSessionId';
// Every language version of every registered public page (seoConfig.ts).
function shouldSkipStartupAuthProbe(): boolean {
  return findPublicPageVariant(toAppRelativePathname(window.location.pathname)) !== null;
}

function clearGuestDemoSession(): void {
  window.sessionStorage.removeItem(GUEST_DEMO_SESSION_KEY);
}

function clearStoredProjectId(): void {
  window.localStorage.removeItem("activeProjectId");
}

function applyResolvedProjectId(me: AuthUser): number | null {
  if (me.resolved_project_id) {
    window.localStorage.setItem(
      "activeProjectId",
      String(me.resolved_project_id),
    );
    return me.resolved_project_id;
  }
  clearStoredProjectId();
  return null;
}

function mergeProjectSelection(
  user: AuthUser,
  projectState: {
    resolved_project_id?: number | null;
    last_project_id?: number | null;
    default_project_id?: number | null;
  },
): AuthUser {
  return {
    ...user,
    resolved_project_id: projectState.resolved_project_id ?? null,
    last_project_id: projectState.last_project_id ?? null,
    default_project_id: projectState.default_project_id ?? null,
  };
}

/** Whether a failed auth request means the server rejected the session (see `AuthApiError.status`). */
const isSessionRejection = (error: unknown): boolean => {
  const status = (error as { status?: unknown } | null)?.status;
  return status === 401 || status === 403;
};

export function AuthProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isAuthUnavailable, setIsAuthUnavailable] = useState(false);
  const [isSessionUnchecked, setIsSessionUnchecked] = useState(false);
  const [activeProjectId, setActiveProjectId] = useState<number | null>(null);
  const authGenerationRef = useRef(0);
  const lastAuthenticatedAtRef = useRef(0);

  const currentUserId = user?.id ?? null;
  useEffect(() => {
    clearApiResponseCache();
  }, [currentUserId]);

  const beginAuthMutation = useCallback((): number => {
    authGenerationRef.current += 1;
    return authGenerationRef.current;
  }, []);

  const clearAuthenticatedUser = useCallback((options: { preserveSharedProjectId?: boolean } = {}): void => {
    lastAuthenticatedAtRef.current = 0;
    setIsAuthUnavailable(false);
    setIsSessionUnchecked(false);
    setUser(null);
    setActiveProjectId(null);
    // `activeProjectId` is shared `localStorage`, read fresh per request by
    // httpClient (see httpClient.ts) — every open tab for this origin reads
    // and writes the same key. Clearing it is correct for an actual logout
    // (ending the browser's session) or a server-rejected session, but the
    // stale-guest-session guard below only means *this* tab's own identity
    // is stale; wiping the shared key would also break any other, perfectly
    // valid tab's in-flight and future requests.
    if (!options.preserveSharedProjectId) {
      clearStoredProjectId();
    }
    clearGuestDemoSession();
  }, []);

  const applyAuthenticatedUser = useCallback((me: AuthUser): void => {
    lastAuthenticatedAtRef.current = Date.now();
    setIsAuthUnavailable(false);
    setIsSessionUnchecked(false);
    setUser(me);
    setActiveProjectId(applyResolvedProjectId(me));
  }, []);

  const applyAuthenticatedUserBeforeNavigation = useCallback((me: AuthUser): void => {
    flushSync(() => {
      applyAuthenticatedUser(me);
    });
  }, [applyAuthenticatedUser]);

  const refreshUser = useCallback(async (): Promise<AuthUser | null> => {
    const requestGeneration = authGenerationRef.current;
    try {
      const response = await getMe();
      if (requestGeneration !== authGenerationRef.current) {
        return null;
      }
      if (!response.authenticated) {
        clearAuthenticatedUser();
        return null;
      }
      const me = response;
      if (me.is_guest_demo && String(me.guest_demo_session_id) !== window.sessionStorage.getItem(GUEST_DEMO_SESSION_KEY)) {
        // The session cookie now belongs to a guest demo this tab didn't start
        // (sessionStorage, unlike the cookie, isn't shared across tabs — e.g. a
        // stale tab reloaded after another tab started a fresh demo). Only drop
        // this tab's own view of it; a real server-side logout would end the
        // *shared* session and sign the other, perfectly valid tab out too.
        // `preserveSharedProjectId` keeps that other tab's `activeProjectId`
        // intact — without it, this stale tab's own background refresh (e.g.
        // on window focus) would wipe the shared key and break that other
        // tab's requests too, even though its session is perfectly valid.
        clearAuthenticatedUser({ preserveSharedProjectId: true });
        return null;
      }
      applyAuthenticatedUser(me);
      return me;
    } catch (error) {
      // Only the server rejecting the session logs the user out. A network
      // error, a 5xx or an unreadable response says nothing about the session
      // and must not send a signed-in user to the login page.
      if (requestGeneration === authGenerationRef.current) {
        if (isSessionRejection(error)) {
          clearAuthenticatedUser();
        } else {
          setIsAuthUnavailable(true);
        }
      }
      return null;
    }
  }, [applyAuthenticatedUser, clearAuthenticatedUser]);

  const retryAuthCheck = useCallback(async (): Promise<void> => {
    setIsLoading(true);
    try {
      await refreshUser();
    } finally {
      setIsSessionUnchecked(false);
      setIsLoading(false);
    }
  }, [refreshUser]);

  useEffect(() => {
    void (async () => {
      if (shouldSkipStartupAuthProbe()) {
        setIsSessionUnchecked(true);
        setIsLoading(false);
        return;
      }
      try {
        const me = await refreshUser();
        // Before the first screen, so it never shows a remembered old language.
        if (me) {
          await applyAccountLanguage(me.ui_language);
        }
      } catch {
        clearAuthenticatedUser();
      } finally {
        setIsLoading(false);
      }
    })();
  }, [clearAuthenticatedUser, refreshUser]);

  useEffect(() => {
    function handleAuthenticationExpired(event: Event): void {
      const detail = 'detail' in event
        ? event.detail as Partial<AuthenticationExpiredEventDetail> | undefined
        : undefined;
      const requestStartedAt = typeof detail?.requestStartedAt === 'number'
        ? detail.requestStartedAt
        : null;
      if (requestStartedAt !== null && requestStartedAt <= lastAuthenticatedAtRef.current) {
        return;
      }
      clearAuthenticatedUser();
    }
    window.addEventListener(AUTHENTICATION_EXPIRED_EVENT, handleAuthenticationExpired);
    return () => window.removeEventListener(AUTHENTICATION_EXPIRED_EVENT, handleAuthenticationExpired);
  }, [clearAuthenticatedUser]);

  // localStorage is shared across tabs, but React state and the API's X-Project-Id
  // header (read fresh from localStorage per request, see httpClient.ts) are not: if
  // another tab switches the active project, this tab would keep showing stale data
  // while its own requests silently target the new project. Reload to resync.
  //
  // Guest demo sessions are excluded: the browser's session cookie is shared
  // across tabs, so two tabs each running their own demo can't stay
  // independently authenticated — starting a second demo silently replaces
  // the first tab's session. Without this guard, that project-id change
  // makes the first tab reload, which then resolves to the second tab's
  // project, which makes *that* tab reload in turn, forever.
  const isGuestDemo = Boolean(user?.is_guest_demo);
  useEffect(() => {
    if (isGuestDemo) {
      return undefined;
    }
    function handleStorageChange(event: StorageEvent): void {
      if (event.key !== "activeProjectId" || event.newValue === event.oldValue) {
        return;
      }
      window.location.reload();
    }
    window.addEventListener("storage", handleStorageChange);
    return () => window.removeEventListener("storage", handleStorageChange);
  }, [isGuestDemo]);

  const unitSystem = resolveUnitSystem(user, activeProjectId);
  useEffect(() => setActiveUnitSystem(unitSystem), [unitSystem]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      isLoading,
      isAuthUnavailable,
      isSessionUnchecked,
      retryAuthCheck,
      activeProjectId,
      startGuestDemo: async () => {
        const generation = beginAuthMutation();
        const me = await startGuestDemoRequest();
        if (generation === authGenerationRef.current) {
          window.sessionStorage.setItem(GUEST_DEMO_SESSION_KEY, String(me.guest_demo_session_id));
          applyAuthenticatedUserBeforeNavigation(me);
        }
        return me;
      },
      endGuestDemo: async () => {
        const generation = beginAuthMutation();
        await endGuestDemoRequest();
        if (generation === authGenerationRef.current) {
          clearAuthenticatedUser();
        }
      },
      login: async (email, password) => {
        const generation = beginAuthMutation();
        const me = await loginRequest(email, password);
        if (generation === authGenerationRef.current) {
          applyAuthenticatedUserBeforeNavigation(me);
        }
        return me;
      },
      logout: async () => {
        const generation = beginAuthMutation();
        await logoutRequest();
        if (generation === authGenerationRef.current) {
          clearAuthenticatedUser();
        }
      },
      register: async (email, password, passwordConfirm, displayName = "", website = "", turnstileToken = "") => {
        return registerRequest(email, password, passwordConfirm, displayName, website, turnstileToken);
      },
      acceptConsent: async (document) => {
        const generation = beginAuthMutation();
        const me = await acceptConsentRequest(document);
        if (generation === authGenerationRef.current) {
          applyAuthenticatedUserBeforeNavigation(me);
        }
        return me;
      },
      activate: async (uid, token) => {
        const generation = beginAuthMutation();
        const me = await activateRequest(uid, token);
        if (generation === authGenerationRef.current) {
          applyAuthenticatedUserBeforeNavigation(me);
        }
        return me;
      },
      resendActivation: (email) => resendActivationRequest(email),
      requestPasswordReset: async (email) => {
        await requestPasswordResetRequest(email);
      },
      confirmPasswordReset: async (uid, token, password, passwordConfirm) => {
        await confirmPasswordResetRequest(uid, token, password, passwordConfirm);
      },
      requestAccountDeletion: async (password) => {
        const generation = beginAuthMutation();
        const response = await requestAccountDeletionRequest(password);
        if (generation === authGenerationRef.current) {
          clearAuthenticatedUser();
        }
        return response;
      },
      restoreAccount: async (email, password) => {
        const generation = beginAuthMutation();
        const me = await restoreAccountRequest(email, password);
        if (generation === authGenerationRef.current) {
          applyAuthenticatedUserBeforeNavigation(me);
        }
        return me;
      },
      switchActiveProject: async (projectId: number) => {
        const switchResult = await switchActiveProjectRequest(projectId);
        const resolvedId = switchResult.resolved_project_id ?? projectId;
        window.localStorage.setItem("activeProjectId", String(resolvedId));
        setActiveProjectId(resolvedId);
        const refreshed = await refreshUser();
        if (!refreshed && user) {
          setUser(mergeProjectSelection(user, switchResult));
        }
      },
      refreshUser,
    }),
    [
      activeProjectId,
      applyAuthenticatedUserBeforeNavigation,
      beginAuthMutation,
      clearAuthenticatedUser,
      isAuthUnavailable,
      isSessionUnchecked,
      isLoading,
      refreshUser,
      retryAuthCheck,
      user,
    ],
  );

  return <AuthContext.Provider value={value}>
    <AccountHintsProvider user={user}>
      <WhatsNewProvider user={user}>{children}</WhatsNewProvider>
    </AccountHintsProvider>
  </AuthContext.Provider>;
}
