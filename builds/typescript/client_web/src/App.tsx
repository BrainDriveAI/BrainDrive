import { useEffect, useState } from "react";

import { logout } from "@/api/auth-adapter";
import { getConfig } from "@/api/config-adapter";
import { getDesktopStartupError, retryDesktopRuntime } from "@/api/runtime-api-base";
import AuthFlow from "@/components/auth/AuthFlow";
import StartupRecovery from "@/components/auth/StartupRecovery";
import AppShell from "@/components/layout/AppShell";

type AppScreen = "loading" | "recovery" | "auth" | "main";

export default function App() {
  const [screen, setScreen] = useState<AppScreen>("loading");
  const [startupAttempt, setStartupAttempt] = useState(0);
  const [startupError, setStartupError] = useState("");
  const [deploymentMode, setDeploymentMode] = useState<"local" | "managed">("local");
  const [installMode, setInstallMode] = useState<"dev" | "local" | "prod" | "unknown">(
    "unknown"
  );
  const [installLocation, setInstallLocation] = useState<"local" | "managed" | "unknown">("unknown");
  const [appVersion, setAppVersion] = useState<string>("unknown");

  useEffect(() => {
    let isCancelled = false;
    void (async () => {
      try {
        if (startupAttempt > 0) await retryDesktopRuntime();
        const config = await getConfig();
        if (isCancelled) return;

        setDeploymentMode(config.mode);
        setInstallMode(config.installMode);
        setInstallLocation(config.installLocation);
        setAppVersion(config.appVersion);
        // Managed users authenticate through the gateway proxy before reaching the client.
        setScreen(config.mode === "managed" ? "main" : "auth");
      } catch {
        const detail = await getDesktopStartupError();
        if (!isCancelled) {
          setStartupError(detail ?? "BrainDrive couldn't connect to its local services. Try again to reconnect.");
          setScreen("recovery");
        }
      }
    })();

    return () => {
      isCancelled = true;
    };
  }, [startupAttempt]);

  if (screen === "loading") {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-bd-bg-primary px-4">
        <p className="text-sm text-bd-text-muted">Loading...</p>
      </div>
    );
  }

  if (screen === "recovery") {
    return (
      <StartupRecovery
        message={startupError}
        onRetry={() => {
          setScreen("loading");
          setStartupAttempt((attempt) => attempt + 1);
        }}
      />
    );
  }

  if (screen === "auth") {
    return (
      <AuthFlow
        mode={deploymentMode}
        requiresBootstrapToken={installMode === "prod"}
        onAuthenticated={() => setScreen("main")}
      />
    );
  }

  return (
    <AppShell
      deploymentMode={deploymentMode}
      installMode={installMode}
      installLocation={installLocation}
      appVersion={appVersion}
      onLogout={() => {
        void logout().finally(() => {
          if (deploymentMode === "managed") {
            // In managed mode, hit the Gateway logout endpoint which stops the
            // container, clears the bd_session cookie, and redirects to /login.
            window.location.href = "/api/gateway/auth/logout";
          } else {
            setScreen("auth");
          }
        });
      }}
    />
  );
}
