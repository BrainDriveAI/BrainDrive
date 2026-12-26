import { useState } from "react";
import { CloudExplainerLink, Compose } from "./FirstConversation";

type Props = {
  draft: string;
  setDraft: (text: string) => void;
  setupRequired: boolean;
  opening: boolean;
  onStart: (request?: string) => void;
  onSettings: () => void;
};

export default function IntegratedStart({ draft, setDraft, setupRequired, opening, onStart, onSettings }: Props) {
  const [requestedSetup, setRequestedSetup] = useState(false);
  return (
    <div className="h-full overflow-y-auto pb-[var(--keyboard-inset)]">
      <div className="mx-auto w-full max-w-[594px] px-5 py-6 text-[17px] leading-[1.43] text-bd-text-primary sm:py-12">
        <fieldset disabled={opening}>
          <Compose page="expert" draft={draft} onDraftChange={setDraft}
            onSend={(text) => {
              if (setupRequired) setRequestedSetup(true);
              else onStart(text.trim());
            }} />
          {setupRequired && requestedSetup && (
            <div className="mt-4 space-y-2 rounded-2xl bg-bd-bg-secondary p-4" role="status">
              <p>Choose an AI model to build your Expert. You can use BrainDrive Models, OpenRouter or Ollama.</p>
              <p>Your draft will stay here. Come back and press Send when you’re ready.</p>
              <div className="flex flex-wrap items-center gap-x-5">
                <button className="min-h-11 underline" onClick={onSettings}>Open AI Models</button>
                <CloudExplainerLink />
              </div>
            </div>
          )}
          {opening && <p role="status" className="mt-4">Opening your Expert page…</p>}
          <button className="mt-3 min-h-11 text-sm underline underline-offset-4" onClick={() => onStart()}>
            Install an Expert or write your own instructions
          </button>
        </fieldset>
      </div>
    </div>
  );
}
