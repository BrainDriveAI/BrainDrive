type StartupRecoveryProps = {
  message: string;
  onRetry: () => void;
};

export default function StartupRecovery({ message, onRetry }: StartupRecoveryProps) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-bd-bg-primary px-4">
      <div className="w-full max-w-[400px] space-y-4 text-center">
        <img src="/braindrive-logo.svg" alt="BrainDrive" className="mx-auto h-10 w-auto" />
        <h1 className="text-xl font-semibold text-bd-text-primary">BrainDrive couldn't start</h1>
        <p role="alert" className="text-sm text-bd-text-secondary">{message}</p>
        <button
          type="button"
          onClick={onRetry}
          className="rounded-lg bg-bd-amber px-5 py-2.5 text-sm font-semibold text-bd-bg-primary"
        >
          Retry
        </button>
      </div>
    </main>
  );
}
