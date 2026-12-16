import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { fetchBootstrapStatus, login, resetPassword, restoreSession, signup } from "@/api/auth-adapter";

import { getDesktopStartupError, retryDesktopRuntime } from "@/api/runtime-api-base";

import ForgotPasswordPage from "./ForgotPasswordPage";
import LoginPage from "./LoginPage";
import SignupPage from "./SignupPage";
import StartupRecovery from "./StartupRecovery";

type AuthFlowProps = {
  mode: "local" | "managed";
  requiresBootstrapToken?: boolean;
  onAuthenticated: () => void;
};

type AuthScreen = "login" | "signup" | "forgot-password";

export default function AuthFlow({
  mode,
  requiresBootstrapToken = false,
  onAuthenticated,
}: AuthFlowProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const [screen, setScreen] = useState<AuthScreen>("login");
  const [error, setError] = useState<string | null>(null);
  const [isLoadingBootstrap, setIsLoadingBootstrap] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [accountInitialized, setAccountInitialized] = useState<boolean | null>(null);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const [bootstrapAttempt, setBootstrapAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;

    setIsLoadingBootstrap(true);
    setError(null);
    setBootstrapError(null);

    void (async () => {
      try {
        if (bootstrapAttempt > 0) await retryDesktopRuntime();
        const status = await fetchBootstrapStatus();
        if (cancelled) {
          return;
        }

        setAccountInitialized(status.account_initialized);

        if (status.mode === "local" && status.account_initialized) {
          const restored = await restoreSession();
          if (!cancelled && restored) {
            onAuthenticated();
            return;
          }
        }

        applyRouteScreen(status.account_initialized);
      } catch {
        const startupError = await getDesktopStartupError();
        if (!cancelled) {
          setAccountInitialized(null);
          setBootstrapError(startupError ?? "BrainDrive couldn't check your account. Try again to reconnect.");
        }
      } finally {
        if (!cancelled) {
          setIsLoadingBootstrap(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bootstrapAttempt]);

  useEffect(() => {
    if (isLoadingBootstrap || accountInitialized === null) {
      return;
    }

    applyRouteScreen(accountInitialized);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname, isLoadingBootstrap, accountInitialized]);

  function applyRouteScreen(isInitialized: boolean): void {
    const wantsSignup = location.pathname.startsWith("/signup");

    if (!isInitialized && mode === "local") {
      setScreen("signup");
      return;
    }

    if (wantsSignup && isInitialized) {
      setError("Account already initialized. Please sign in.");
      navigate("/", { replace: true });
    }

    if (screen !== "forgot-password") {
      setScreen("login");
    }
  }

  async function handleLogin(credentials: { identifier: string; password: string }): Promise<void> {
    setIsSubmitting(true);
    setError(null);
    try {
      await login(credentials);
      onAuthenticated();
    } catch (submissionError) {
      setError(submissionError instanceof Error ? submissionError.message : "Sign-in failed.");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleSignup(credentials: {
    identifier: string;
    password: string;
    bootstrapToken?: string;
  }): Promise<void> {
    setIsSubmitting(true);
    setError(null);
    try {
      await signup(credentials);
      setAccountInitialized(true);
      onAuthenticated();
    } catch (submissionError) {
      const message = submissionError instanceof Error ? submissionError.message : "Sign-up failed.";
      setError(message);
      if (message.toLowerCase().includes("already initialized")) {
        setAccountInitialized(true);
        setScreen("login");
        navigate("/", { replace: true });
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handlePasswordReset(password: string): Promise<void> {
    setIsSubmitting(true);
    setError(null);
    try {
      await resetPassword(password);
    } catch (submissionError) {
      setError(
        submissionError instanceof Error ? submissionError.message : "Password recovery failed."
      );
      throw submissionError;
    } finally {
      setIsSubmitting(false);
    }
  }

  if (isLoadingBootstrap) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-bd-bg-primary px-4">
        <p className="text-sm text-bd-text-muted">Preparing secure sign-in...</p>
      </div>
    );
  }

  if (bootstrapError) {
    return (
      <StartupRecovery
        message={bootstrapError}
        onRetry={() => {
          setIsLoadingBootstrap(true);
          setBootstrapAttempt((attempt) => attempt + 1);
        }}
      />
    );
  }

  switch (screen) {
    case "login":
      return (
        <LoginPage
          mode={mode}
          error={error}
          isSubmitting={isSubmitting}
          showSignupAction={mode === "local" && !accountInitialized}
          onLogin={handleLogin}
          onNavigateToSignup={() => {
            if (accountInitialized || mode !== "local") {
              return;
            }
            setError(null);
            setScreen("signup");
            navigate("/signup");
          }}
          onNavigateToForgotPassword={() => {
            setError(null);
            setScreen("forgot-password");
            navigate("/");
          }}
        />
      );
    case "signup":
      return (
        <SignupPage
          mode={mode}
          requiresBootstrapToken={requiresBootstrapToken}
          error={error}
          isSubmitting={isSubmitting}
          onSignup={(credentials) => {
            const identifier = mode === "local" ? credentials.username ?? "" : credentials.email ?? "";
            return handleSignup({
              identifier,
              password: credentials.password,
              bootstrapToken: credentials.bootstrapToken,
            });
          }}
          onNavigateToLogin={() => {
            setError(null);
            setScreen("login");
            navigate("/");
          }}
        />
      );
    case "forgot-password":
      return (
        <ForgotPasswordPage
          mode={mode}
          error={error}
          isSubmitting={isSubmitting}
          onRequestReset={mode === "local" ? handlePasswordReset : undefined}
          onNavigateToLogin={() => {
            setError(null);
            setScreen("login");
            navigate("/");
          }}
        />
      );
  }
}
