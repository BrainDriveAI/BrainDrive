import { useRef, useState } from "react";
import { Dialog } from "radix-ui";
import { openBlankExpertPage } from "@/api/expert-adapter";
import { ExpertDraftForm, ExpertInstaller } from "@/components/experts/ExpertPage";
import { Button } from "@/components/ui/button";

type Props = {
  live?: {
    onPageReserved: () => void;
    onInstalled: (id: string, manual: boolean) => void;
  };
  trigger: HTMLElement;
  onClose: () => void;
};

export default function InstallExpertDialog({ live, trigger, onClose }: Props) {
  const [writing, setWriting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const reserved = useRef<string | null>(null);

  // The review token is bound to one blank page. Never reuse the open chat
  // or create a page just because someone opened the picker.
  async function reservePage() {
    if (!reserved.current) {
      reserved.current = (await openBlankExpertPage()).id;
      live?.onPageReserved();
    }
    return reserved.current;
  }

  function complete() {
    if (reserved.current) live?.onInstalled(reserved.current, writing);
    onClose();
  }

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open && !busy && !dirty) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <Dialog.Content aria-describedby={undefined}
          onCloseAutoFocus={(event) => { event.preventDefault(); trigger.focus(); }}
          className={"fixed top-1/2 left-1/2 z-50 max-h-[92dvh] w-[calc(100%-1.5rem)] -translate-1/2 overflow-y-auto rounded-2xl border border-bd-border bg-bd-bg-primary text-bd-text-primary " +
            (live ? "max-w-3xl p-4 sm:p-6" : "max-w-md space-y-5 p-6")}>
          <Dialog.Title className={live ? "sr-only" : "font-heading text-xl font-bold text-bd-text-heading"}>
            {writing ? "Enter an Expert draft" : "Install an Expert"}
          </Dialog.Title>
          {!live ? (
            <>
              <p>This preview can’t install ZIP files. Find an Expert on the forum, then open Install an Expert in your BrainDrive to review the file.</p>
              <div className="flex flex-wrap items-center gap-5">
                <a href="https://community.braindrive.ai/c/experts/37" target="_blank" rel="noopener noreferrer"
                  className="text-bd-amber underline underline-offset-4">Browse the forum</a>
                <Dialog.Close asChild><Button variant="outline">Cancel</Button></Dialog.Close>
              </div>
            </>
          ) : writing ? (
            <ExpertDraftForm pageId={reservePage} onDirtyChange={setDirty} onSaved={complete}
              onCancel={() => { setDirty(false); setWriting(false); }} />
          ) : (
            <ExpertInstaller pageId={reservePage} onInstalled={complete} onCancelInstall={onClose}
              onBusyChange={setBusy} onWriteDraft={() => { if (!busy) setWriting(true); }} />
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
