import { readFileSync } from "node:fs";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

import SignupPage from "./SignupPage";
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
    expect(screen.getByText("Read the MIT License")).toBeInTheDocument();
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

    expect(await screen.findByText("Set up your login")).toBeInTheDocument();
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
      expect(screen.queryByText("Set up your login")).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Retry" }));
      expect(await screen.findByText("Set up your login")).toBeInTheDocument();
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

    expect(await screen.findByText("Set up your login")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create account" })).toBeInTheDocument();
  });

  it("requires the production bootstrap token but no service agreement for local signup", async () => {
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
    const createAccount = screen.getByRole("button", { name: "Create account" });
    const ownership = screen.getByRole("checkbox", { name: "I understand that I own and am responsible for my BrainDrive." });
    expect(ownership).toBeRequired();
    expect(ownership).not.toBeChecked();
    await user.click(ownership);
    expect(screen.queryByText(/BrainDrive Terms|No data leaves/i)).not.toBeInTheDocument();
    expect(screen.getByText("Your BrainDrive is yours.")).toBeInTheDocument();
    expect(createAccount).toBeDisabled();
    await user.keyboard("{Enter}");
    expect(signupMock).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText("Bootstrap token"), "test-bootstrap-token");
    expect(createAccount).toBeEnabled();
    await user.click(createAccount);

    expect(signupMock).toHaveBeenCalledWith({
      identifier: "owner",
      password: "password123",
      bootstrapToken: "test-bootstrap-token",
    });
  });

  it("requires only the local ownership acknowledgment, with an optional offline license and forum guide", async () => {
    const user = userEvent.setup();
    fetchBootstrapStatusMock.mockResolvedValue({ account_initialized: false, mode: "local" });
    render(<MemoryRouter><AuthFlow mode="local" onAuthenticated={() => {}} /></MemoryRouter>);
    const toggle = await screen.findByRole("button", { name: "Read the MIT License" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    const guide = screen.getByRole("link", { name: "Start here" });
    expect(guide).toHaveAttribute("href", "https://community.braindrive.ai/t/what-it-means-to-own-your-braindrive/391");
    const notice = screen.getByRole("region", { name: "Your BrainDrive is yours." });
    expect(notice).toHaveTextContent("BrainDrive is free, MIT-licensed software you own and control.");
    expect(notice).not.toContainElement(guide);
    expect(screen.getByText(/New to open source software/)).toContainElement(guide);
    expect(guide).toHaveAttribute("target", "_blank");
    expect(guide).toHaveAttribute("rel", "noopener noreferrer");
    await user.click(toggle);
    const license = document.getElementById(toggle.getAttribute("aria-controls")!);
    expect(license).toBeVisible();
    expect(license?.textContent?.replace(/\r\n/g, "\n")).toBe(
      readFileSync("../../../LICENSE", "utf8").replace(/\r\n/g, "\n")
    );
    await user.type(screen.getByLabelText("Username"), "owner");
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.type(screen.getByLabelText("Confirm password"), "password123");
    const submit = screen.getByRole("button", { name: "Create account" });
    const ownership = screen.getByRole("checkbox", { name: /I understand that I own/ });
    expect(submit).toBeDisabled();
    await user.keyboard("{Enter}");
    expect(signupMock).not.toHaveBeenCalled();
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(ownership);
    expect(submit).toBeEnabled();
    await user.click(ownership);
    expect(submit).toBeDisabled();
    await user.click(ownership);
    await user.click(submit);
    expect(signupMock).toHaveBeenCalledWith({ identifier: "owner", password: "password123" });
  });

  it("still requires agreement for managed registration", async () => {
    const user = userEvent.setup();
    render(<SignupPage mode="managed" onSignup={signupMock} onNavigateToLogin={vi.fn()} />);
    await user.type(await screen.findByLabelText("Email"), "owner@example.test");
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.type(screen.getByLabelText("Confirm password"), "password123");
    expect(screen.queryByText("Your BrainDrive is yours.")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Start here" })).not.toBeInTheDocument();
    const submit = screen.getByRole("button", { name: "Create account" });
    expect(submit).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: /I agree to the BrainDrive Terms/i }));
    await user.click(submit);
    expect(signupMock).toHaveBeenCalledWith({ email: "owner@example.test", password: "password123" });
  });
});
