import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

import AuthFlow from "./AuthFlow";

const fetchBootstrapStatusMock = vi.fn();
const restoreSessionMock = vi.fn();
const loginMock = vi.fn();
const signupMock = vi.fn();
const resetPasswordMock = vi.fn();
const invokeMock = vi.fn();

vi.mock("@/api/auth-adapter", () => ({
  fetchBootstrapStatus: () => fetchBootstrapStatusMock(),
  restoreSession: () => restoreSessionMock(),
  login: (payload: { identifier: string; password: string }) => loginMock(payload),
  resetPassword: (password: string) => resetPasswordMock(password),
  signup: (payload: { identifier: string; password: string; bootstrapToken?: string }) =>
    signupMock(payload),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

describe("AuthFlow", () => {
  beforeEach(() => {
    fetchBootstrapStatusMock.mockReset();
    restoreSessionMock.mockReset();
    loginMock.mockReset();
    signupMock.mockReset();
    resetPasswordMock.mockReset();
    invokeMock.mockReset();

    restoreSessionMock.mockResolvedValue(false);
    loginMock.mockResolvedValue(undefined);
    signupMock.mockResolvedValue(undefined);
    resetPasswordMock.mockResolvedValue(undefined);
  });

  it("hides create-account CTA when account is initialized", async () => {
    fetchBootstrapStatusMock.mockResolvedValue({
      account_initialized: true,
      mode: "local",
    });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AuthFlow mode="local" onAuthenticated={() => {}} />
      </MemoryRouter>
    );

    expect(await screen.findByText("Welcome back to your BrainDrive.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create account" })).not.toBeInTheDocument();
  });

  it("defaults to signup on first load before account initialization", async () => {
    fetchBootstrapStatusMock.mockResolvedValue({
      account_initialized: false,
      mode: "local",
    });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AuthFlow mode="local" onAuthenticated={() => {}} />
      </MemoryRouter>
    );

    expect(await screen.findByText("Setup Your Login")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create account" })).toBeInTheDocument();
  });

  it("shows a desktop startup error and restarts before checking for a new account", async () => {
    const user = userEvent.setup();
    const startupError = "BrainDrive's bundled Git could not start. Reinstall BrainDrive, then try again.";
    window.__TAURI_INTERNALS__ = {};
    try {
      fetchBootstrapStatusMock.mockRejectedValueOnce(new Error("runtime failed"));
      fetchBootstrapStatusMock.mockResolvedValueOnce({ account_initialized: false, mode: "local" });
      invokeMock.mockResolvedValueOnce({ state: "failed", startupError });
      invokeMock.mockResolvedValueOnce({ state: "failed" });
      invokeMock.mockResolvedValueOnce({ state: "ready" });
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AuthFlow mode="local" onAuthenticated={() => {}} />
        </MemoryRouter>
      );

      expect(await screen.findByRole("alert")).toHaveTextContent(startupError);
      expect(screen.queryByText("Welcome back to your BrainDrive.")).not.toBeInTheDocument();
      expect(screen.queryByText("Setup Your Login")).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Retry" }));
      expect(await screen.findByText("Setup Your Login")).toBeInTheDocument();
      expect(invokeMock).toHaveBeenNthCalledWith(3, "restart_runtime");
      expect(fetchBootstrapStatusMock).toHaveBeenCalledTimes(2);
    } finally {
      delete window.__TAURI_INTERNALS__;
    }
  });

  it("redirects /signup to login when account is initialized", async () => {
    fetchBootstrapStatusMock.mockResolvedValue({
      account_initialized: true,
      mode: "local",
    });

    render(
      <MemoryRouter initialEntries={["/signup"]}>
        <AuthFlow mode="local" onAuthenticated={() => {}} />
      </MemoryRouter>
    );

    expect(await screen.findByText("Welcome back to your BrainDrive.")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText("Account already initialized. Please sign in.")).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "Create account" })).not.toBeInTheDocument();
  });

  it("completes local password recovery without changing the account data path", async () => {
    const user = userEvent.setup();
    fetchBootstrapStatusMock.mockResolvedValue({
      account_initialized: true,
      mode: "local",
    });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AuthFlow mode="local" onAuthenticated={() => {}} />
      </MemoryRouter>
    );

    await user.click(await screen.findByRole("button", { name: "Forgot password?" }));
    await user.type(screen.getByLabelText("New password"), "new-password123");
    await user.type(screen.getByLabelText("Confirm new password"), "new-password123");
    await user.click(screen.getByRole("button", { name: "Reset password" }));

    await waitFor(() => {
      expect(resetPasswordMock).toHaveBeenCalledWith("new-password123");
    });
    expect(await screen.findByText("Password reset")).toBeInTheDocument();
    expect(screen.getByText(/Memory and saved data were not changed/)).toBeInTheDocument();
  });

  it("allows signup route before account initialization", async () => {
    fetchBootstrapStatusMock.mockResolvedValue({
      account_initialized: false,
      mode: "local",
    });

    render(
      <MemoryRouter initialEntries={["/signup"]}>
        <AuthFlow mode="local" onAuthenticated={() => {}} />
      </MemoryRouter>
    );

    expect(await screen.findByText("Setup Your Login")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create account" })).toBeInTheDocument();
  });

  it("requires Terms acceptance and the production bootstrap token, and submits only credentials", async () => {
    const user = userEvent.setup();
    fetchBootstrapStatusMock.mockResolvedValue({
      account_initialized: false,
      mode: "local",
    });

    render(
      <MemoryRouter initialEntries={["/signup"]}>
        <AuthFlow mode="local" requiresBootstrapToken onAuthenticated={() => {}} />
      </MemoryRouter>
    );

    await user.type(await screen.findByLabelText("Username"), "owner");
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.type(screen.getByLabelText("Confirm password"), "password123");
    const terms = screen.getByRole("checkbox", { name: /I agree to the BrainDrive Terms/i });
    const createAccount = screen.getByRole("button", { name: "Create account" });
    expect(screen.getByRole("link", { name: "BrainDrive Terms" })).toHaveAttribute(
      "href", "https://www.braindrive.ai/terms-of-service"
    );
    expect(terms).not.toBeChecked();
    await user.click(terms);
    expect(createAccount).toBeDisabled();

    const bootstrapToken = screen.getByLabelText("Bootstrap token");
    await user.click(terms);
    await user.type(bootstrapToken, "test-bootstrap-token");
    expect(createAccount).toBeDisabled();
    await user.keyboard("{Enter}");
    expect(signupMock).not.toHaveBeenCalled();

    await user.click(terms);
    expect(createAccount).toBeEnabled();
    await user.click(createAccount);

    expect(signupMock).toHaveBeenCalledWith({
      identifier: "owner",
      password: "password123",
      bootstrapToken: "test-bootstrap-token",
    });
  });
});
