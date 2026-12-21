import { useState } from "react";
import { LicenseText } from "./SoftwareLicense";

type SignupPageProps = {
  mode: "local" | "managed";
  onSignup: (credentials: {
    username?: string;
    email?: string;
    password: string;
    bootstrapToken?: string;
  }) => Promise<void> | void;
  onNavigateToLogin: () => void;
  requiresBootstrapToken?: boolean;
  isSubmitting?: boolean;
  error?: string | null;
};

export default function SignupPage({
  mode,
  onSignup,
  onNavigateToLogin,
  requiresBootstrapToken = false,
  isSubmitting = false,
  error
}: SignupPageProps) {
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [bootstrapToken, setBootstrapToken] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [acknowledgedOwnership, setAcknowledgedOwnership] = useState(false);
  const [showLicense, setShowLicense] = useState(false);
  const passwordMismatch =
    confirmPassword.length > 0 && password !== confirmPassword;

  const isValid =
    (mode === "local" ? acknowledgedOwnership : acceptedTerms) &&
    (mode === "local"
      ? username.trim().length > 0 &&
        (!requiresBootstrapToken || bootstrapToken.trim().length > 0) &&
        password.length >= 8 &&
        password === confirmPassword
      : email.trim().length > 0 &&
        password.length >= 8 &&
        password === confirmPassword);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();

    if (!isValid) return;

    if (mode === "local") {
      onSignup({
        username: username.trim(),
        password,
        ...(requiresBootstrapToken ? { bootstrapToken: bootstrapToken.trim() } : {}),
      });
    } else {
      onSignup({ email: email.trim(), password });
    }
  }

  return (
    <div className="flex h-dvh flex-col overflow-y-auto bg-bd-bg-primary px-5 py-6">
      <div className="m-auto w-full max-w-[448px] shrink-0">
        <div className="mb-6 flex flex-col items-center gap-4">
          <img src="/braindrive-logo.svg" alt="BrainDrive" className="h-10 w-auto" />
          <h1 className="text-center font-heading text-xl font-semibold text-bd-text-heading">
            Set up your login
          </h1>
        </div>

        <form onSubmit={handleSubmit} autoComplete="off" className="space-y-4">
          {error && (
            <div className="rounded-lg border border-bd-danger-border bg-bd-danger-bg px-4 py-3 text-sm text-bd-danger">
              {error}
            </div>
          )}

          {mode === "local" ? (
            <div>
              <label
                htmlFor="username"
                className="mb-1.5 block text-sm font-medium text-bd-text-secondary"
              >
                Username
              </label>
              <input
                id="username"
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Choose a username"
                autoComplete="off"
                required
                className="h-11 w-full rounded-lg border border-bd-border bg-bd-bg-tertiary px-4 text-sm text-bd-text-primary outline-none placeholder:text-bd-text-muted focus:border-bd-amber"
              />
            </div>
          ) : (
            <div>
              <label
                htmlFor="email"
                className="mb-1.5 block text-sm font-medium text-bd-text-secondary"
              >
                Email
              </label>
              <input
                id="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                autoComplete="off"
                required
                className="h-11 w-full rounded-lg border border-bd-border bg-bd-bg-tertiary px-4 text-sm text-bd-text-primary outline-none placeholder:text-bd-text-muted focus:border-bd-amber"
              />
            </div>
          )}

          {mode === "local" && requiresBootstrapToken && (
            <div>
              <label
                htmlFor="bootstrap-token"
                className="mb-1.5 block text-sm font-medium text-bd-text-secondary"
              >
                Bootstrap token
              </label>
              <input
                id="bootstrap-token"
                type="password"
                value={bootstrapToken}
                onChange={(e) => setBootstrapToken(e.target.value)}
                placeholder="Paste the production bootstrap token"
                autoComplete="off"
                aria-describedby="bootstrap-token-help"
                required
                className="h-11 w-full rounded-lg border border-bd-border bg-bd-bg-tertiary px-4 text-sm text-bd-text-primary outline-none placeholder:text-bd-text-muted focus:border-bd-amber"
              />
              <p id="bootstrap-token-help" className="mt-1.5 text-xs text-bd-text-muted">
                Copy PAA_AUTH_BOOTSTRAP_TOKEN from the production installer .env file.
              </p>
            </div>
          )}

          <div>
            <label
              htmlFor="new-password"
              className="mb-1.5 block text-sm font-medium text-bd-text-secondary"
            >
              Password
            </label>
            <input
              id="new-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 8 characters"
              autoComplete="off"
              required
              minLength={8}
              className="h-11 w-full rounded-lg border border-bd-border bg-bd-bg-tertiary px-4 text-sm text-bd-text-primary outline-none placeholder:text-bd-text-muted focus:border-bd-amber"
            />
          </div>

          <div>
            <label
              htmlFor="confirm-password"
              className="mb-1.5 block text-sm font-medium text-bd-text-secondary"
            >
              Confirm password
            </label>
            <input
              id="confirm-password"
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Re-enter your password"
              autoComplete="off"
              required
              className={[
                "h-11 w-full rounded-lg border bg-bd-bg-tertiary px-4 text-sm text-bd-text-primary outline-none placeholder:text-bd-text-muted focus:border-bd-amber",
                passwordMismatch ? "border-bd-danger" : "border-bd-border"
              ].join(" ")}
            />
            {passwordMismatch && (
              <p className="mt-1.5 text-xs text-bd-danger">
                Passwords don't match
              </p>
            )}
          </div>

          {mode === "local" ? (
            <section
              aria-labelledby="ownership-title"
              className="space-y-2.5 rounded-xl border border-bd-border bg-bd-bg-secondary px-4 py-4 text-[15px] leading-[1.4] text-bd-text-primary"
            >
              <h2 id="ownership-title" className="font-heading text-base font-semibold text-bd-text-heading">
                Your BrainDrive is yours.
              </h2>
              <p>
                BrainDrive is free,{" "}
                <button
                  type="button"
                  aria-label="Read the MIT License"
                  aria-expanded={showLicense}
                  aria-controls="local-license"
                  onClick={() => setShowLicense(!showLicense)}
                  className="cursor-pointer text-bd-amber underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-bd-amber"
                >
                  MIT-licensed
                </button>
                , open-source software that you own and control.
              </p>
              <LicenseText id="local-license" hidden={!showLicense} />
              <p>
                Our goal is to make it as easy as possible to use your BrainDrive successfully and securely.
                Ultimately, you are responsible for what happens with your BrainDrive.
              </p>
              <p>
                If you’re new to open-source software, welcome!{" "}
                <a
                  href="https://community.braindrive.ai/t/what-it-means-to-own-your-braindrive/391"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-block text-bd-amber underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-bd-amber"
                >
                  Start here
                </a>.
              </p>
              <label className="flex cursor-pointer items-start gap-3 border-t border-bd-border pt-3 text-bd-text-heading">
                <input
                  type="checkbox"
                  checked={acknowledgedOwnership}
                  onChange={(event) => setAcknowledgedOwnership(event.target.checked)}
                  required
                  className="mt-0.5 size-4 shrink-0 cursor-pointer accent-bd-amber focus-visible:outline-2 focus-visible:outline-bd-amber"
                />
                <span className="text-balance">I understand that I own and am responsible for my BrainDrive.</span>
              </label>
            </section>
          ) : (
            <div className="flex items-start gap-2 text-sm text-bd-text-secondary">
              <input
                id="signup-terms"
                type="checkbox"
                checked={acceptedTerms}
                onChange={(event) => setAcceptedTerms(event.target.checked)}
                aria-labelledby="signup-terms-label"
                required
                className="mt-0.5 size-4 shrink-0 accent-bd-amber focus-visible:outline-2 focus-visible:outline-bd-amber"
              />
              <span id="signup-terms-label">
                <label htmlFor="signup-terms" className="cursor-pointer">I agree to the</label>{" "}
                <a
                  href="https://www.braindrive.ai/terms-of-service"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-bd-amber underline underline-offset-2"
                >
                  BrainDrive Terms
                </a>.
              </span>
            </div>
          )}

          <button
            type="submit"
            disabled={!isValid || isSubmitting}
            className="h-11 w-full rounded-xl bg-bd-amber text-sm font-medium text-bd-bg-primary transition-colors duration-200 hover:bg-bd-amber-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isSubmitting ? "Creating account..." : "Create account"}
          </button>
        </form>

        <p className="mt-4 text-center text-sm text-bd-text-secondary">
          Already have an account?{" "}
          <button
            type="button"
            onClick={onNavigateToLogin}
            className="text-bd-amber transition-colors hover:text-bd-amber-hover"
          >
            Sign in
          </button>
        </p>
      </div>
    </div>
  );
}
