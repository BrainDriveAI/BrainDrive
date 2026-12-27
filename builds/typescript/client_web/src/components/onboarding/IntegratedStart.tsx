import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import SettingsModal from "@/components/settings/SettingsModal";
import { Button } from "@/components/ui/button";
import CloudSetup, { type CloudScenario } from "./CloudSetup";
import FirstConversation from "./FirstConversation";
import { connectTestModel, localReviewEnabled, verifyConnection, type Connection } from "./providerReadiness";

type Props = {
  page: "expert" | "agent";
  draft: string;
  setDraft: (text: string) => void;
  setupRequired: boolean;
  opening: boolean;
  onStart: (request: string) => void;
};

type Stage = "compose" | "connect" | "cloud" | "advanced";

export default function IntegratedStart({ page, draft, setDraft, setupRequired, opening, onStart }: Props) {
  const [stage, setStage] = useState<Stage>("compose");
  const [scenario, setScenario] = useState<CloudScenario>("new");
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const pending = useRef<AbortController | null>(null);
  const current = useRef<object | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const isolated = localReviewEnabled();
  const setup = stage === "cloud" || stage === "advanced";

  // Each explicit Send owns its own short-lived intent. Editing, leaving the
  // conversation or going back invalidates even an already-running callback.
  const intent = useMemo(() => ({ stage, page, draft, attempt }), [stage, page, draft, attempt]);
  useLayoutEffect(() => {
    current.current = intent;
    if (container.current) container.current.scrollTop = 0;
    return () => {
      current.current = null;
      pending.current?.abort();
      pending.current = null;
    };
  }, [intent]);

  function navigate(destination: Stage) {
    current.current = null;
    pending.current?.abort();
    pending.current = null;
    setChecking(false);
    setFailed(false);
    setStage(destination);
  }

  async function resume(connection?: Connection) {
    if (current.current !== intent || pending.current || !setup || !draft.trim()) return;
    const controller = new AbortController();
    pending.current = controller;
    setChecking(true);
    try {
      // The gateway only needs the confirmed outcome, never a pending
      // payment or a service outage. CloudSetup handles the retry first.
      const outcome = scenario === "delayed" ? "new" : scenario === "outage" ? "return" : scenario;
      const target = connection ?? await connectTestModel(outcome, controller.signal);
      if (isolated !== !!target.fixture || !await verifyConnection(target, controller.signal)) {
        throw Error("Provider is not ready");
      }
      if (controller.signal.aborted || current.current !== intent) return;
      current.current = null;
      setStage("compose");
      onStart(draft.trim());
    } catch {
      if (controller.signal.aborted || current.current !== intent) return;
      // Invalidate the old controls so repeated callbacks cannot retry a Send.
      current.current = null;
      setFailed(true);
    } finally {
      if (!controller.signal.aborted) setChecking(false);
    }
  }

  return (
    <div ref={container} className="h-full overflow-y-auto pb-[var(--keyboard-inset)]">
      <div className="mx-auto w-full max-w-[594px] px-5 py-6 text-[17px] leading-[1.43] text-bd-text-primary sm:py-12">
        {setup ? (
          <>
            {(!isolated || stage !== "cloud" || failed || checking) && (
              <Button variant="ghost" className="mb-4 min-h-11 px-0" onClick={() => navigate("connect")}>
                <ArrowLeft /> Back to your message
              </Button>
            )}
            {failed ? (
              <div className="space-y-4">
                <p role="alert">We couldn’t confirm your connection. Your message hasn’t been sent.</p>
                <Button variant="outline" onClick={() => { setFailed(false); setAttempt(attempt + 1); }}>Try again</Button>
              </div>
            ) : (
              <>
                {checking && <p role="status">Checking your connection…</p>}
                <fieldset disabled={checking} className="min-w-0">
                  {isolated ? (
                    <>
                      <p className="mb-4 text-sm text-bd-text-nav">Local test · No real email, charges or external AI. A scripted local model will answer.</p>
                      {stage === "cloud" ? (
                        <>
                          <label className="mx-auto mb-4 flex max-w-md items-center justify-between gap-2 text-sm">
                            Test scenario
                            <select className="min-h-11 rounded-lg border border-bd-steel bg-bd-bg-primary p-2"
                              value={scenario} onChange={(event) => {
                                navigate("cloud");
                                setAttempt(attempt + 1);
                                setScenario(event.target.value as CloudScenario);
                              }}>
                              <option value="new">First purchase</option>
                              <option value="invite">$1 invitation</option>
                              <option value="return">Existing credits</option>
                              <option value="delayed">Delayed payment</option>
                              <option value="outage">Balance unavailable</option>
                            </select>
                          </label>
                          <CloudSetup key={scenario} scenario={scenario} onBack={() => navigate("connect")}
                            onCancel={() => navigate("compose")} onReady={() => void resume()} />
                        </>
                      ) : (
                        <div className="space-y-4">
                          <h1 className="font-heading text-2xl font-bold">Bring your own AI provider</h1>
                          <p>OpenRouter and Ollama setup is available in your own BrainDrive. This test account uses an isolated local model.</p>
                          <Button onClick={() => void resume()}>Connect local test model</Button>
                        </div>
                      )}
                    </>
                  ) : (
                    <SettingsModal mode="local" setup={stage} onConnected={(provider) => void resume(provider)}
                      onClose={() => navigate("connect")} />
                  )}
                </fieldset>
              </>
            )}
          </>
        ) : (
          <fieldset disabled={opening} className="min-w-0">
            {opening ? <p role="status">Getting ready…</p> : (
              <FirstConversation page={page} draft={draft} onDraftChange={setDraft} stage={stage}
                onSend={(text) => {
                  if (setupRequired) navigate("connect");
                  else onStart(text.trim());
                }} onEdit={() => navigate("compose")} onCloud={() => navigate("cloud")} onAdvanced={() => navigate("advanced")} />
            )}
          </fieldset>
        )}
      </div>
    </div>
  );
}
