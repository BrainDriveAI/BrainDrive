import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrowserRouter } from "react-router-dom";

import { __resetAuthAdapterForTests } from "@/api/auth-adapter";
import { setGatewayBaseUrlForTests } from "@/api/runtime-api-base";

import App from "./App";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

let accountInitialized = true;
let installMode: "dev" | "local" | "prod" = "local";

function renderApp() {
  return render(
    <BrowserRouter>
      <App />
    </BrowserRouter>
  );
}

describe("App", () => {
  beforeEach(() => {
    __resetAuthAdapterForTests();
    invokeMock.mockReset();
    setGatewayBaseUrlForTests(null);
    accountInitialized = true;
    installMode = "local";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const requestUrl = typeof input === "string" ? input : input.toString();
        if (requestUrl.endsWith("/config")) {
          return new Response(
            JSON.stringify({
              mode: "local",
              install_mode: installMode,
              install_location: "local",
              app_version: "test",
            }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            }
          );
        }

        if (requestUrl.endsWith("/auth/bootstrap-status")) {
          return new Response(
            JSON.stringify({
              account_initialized: accountInitialized,
              mode: "local",
            }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            }
          );
        }

        if (requestUrl.includes("/api/auth/refresh")) {
          return new Response(JSON.stringify({ error: "invalid_refresh_token" }), {
            status: 401,
            headers: { "content-type": "application/json" },
          });
        }

        if (requestUrl.includes("/api/auth/login")) {
          return new Response(
            JSON.stringify({
              access_token: "test-access-token",
              token_type: "Bearer",
              expires_at: "2099-01-01T00:00:00.000Z",
            }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            }
          );
        }

        if (requestUrl.includes("/api/session")) {
          return new Response(
            JSON.stringify({
              mode: "local",
              user: {
                id: "owner",
                name: "Owner",
                initials: "OW",
                email: "owner@local.paa",
                role: "owner",
              },
            }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            }
          );
        }

        return new Response(
          JSON.stringify({
            onboarding_required: false,
            active_provider_profile: null,
            default_provider_profile: null,
            providers: [],
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          }
        );
      })
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete window.__TAURI_INTERNALS__;
    setGatewayBaseUrlForTests(null);
  });

  it("recovers a failed desktop startup before loading config and account setup", async () => {
    const user = userEvent.setup();
    const startupError = "BrainDrive's bundled Git could not start.";
    window.__TAURI_INTERNALS__ = {};
    accountInitialized = false;
    let ready = false;
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "restart_runtime") ready = true;
      return ready
        ? { state: "ready", gatewayBaseUrl: "http://127.0.0.1:42351", desktopApiToken: "synthetic-token" }
        : { state: "failed", startupError };
    });
    renderApp();

    expect(await screen.findByRole("alert")).toHaveTextContent(startupError);
    expect(fetch).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Set up your login")).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("restart_runtime");
    expect(fetch).toHaveBeenCalledWith("http://127.0.0.1:42351/config", expect.any(Object));
    expect(fetch).toHaveBeenCalledWith("http://127.0.0.1:42351/auth/bootstrap-status", expect.any(Object));
  });

  it("shows login screen on first load", async () => {
    renderApp();

    expect(await screen.findByText("Welcome back to your BrainDrive.")).toBeInTheDocument();
    expect(screen.getByLabelText("Username")).toBeInTheDocument();
    expect(screen.getByLabelText("Password")).toBeInTheDocument();
  });

  it("navigates to main interface after login", async () => {
    const user = userEvent.setup();

    renderApp();

    await user.type(await screen.findByLabelText("Username"), "testuser");
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(
      (await screen.findAllByPlaceholderText("Message your BrainDrive...")).length
    ).toBeGreaterThan(0);
  });

  it("requires the installer bootstrap token for production first signup", async () => {
    accountInitialized = false;
    installMode = "prod";

    renderApp();

    expect(await screen.findByLabelText("Bootstrap token")).toBeRequired();
    expect(screen.getByRole("button", { name: "Create account" })).toBeDisabled();
  });
});
