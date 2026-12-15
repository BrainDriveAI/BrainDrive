import { MoreHorizontal, Pencil, Settings } from "lucide-react";
import { Dialog, DropdownMenu } from "radix-ui";
import { useId, useRef, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const item = "flex min-h-10 cursor-pointer select-none items-center gap-2 rounded-md px-3 text-sm outline-none data-highlighted:bg-bd-bg-hover";

export default function ExpertPageActions({ pageName, onRename, onOpenSettings }: {
  pageName: string;
  onRename: (name: string) => Promise<void>;
  onOpenSettings: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const nameId = useId();
  const errorId = `${nameId}-error`;
  const [renameOpen, setRenameOpen] = useState(false);
  const [name, setName] = useState(pageName);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nextName = name.trim();

  async function submitRename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!nextName || nextName === pageName || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onRename(nextName);
      setRenameOpen(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "BrainDrive couldn’t rename this page.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger asChild>
          <button ref={trigger} type="button" aria-label={`Options for ${pageName}`}
            className="absolute inset-y-0 right-3 grid w-9 place-items-center rounded-lg text-bd-text-muted
              [@media(hover:hover)_and_(pointer:fine)]:opacity-0 group-hover/expert-row:opacity-100
              focus-visible:opacity-100 data-[state=open]:opacity-100 hover:bg-bd-bg-tertiary hover:text-bd-text-primary
              focus-visible:outline focus-visible:outline-2 focus-visible:outline-bd-amber">
            <MoreHorizontal size={17} aria-hidden="true" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content align="end" sideOffset={4} collisionPadding={8}
            onCloseAutoFocus={(event) => { if (renameOpen) event.preventDefault(); }}
            className="z-[60] min-w-44 rounded-lg border border-bd-border bg-bd-bg-secondary p-1 text-bd-text-primary shadow-lg">
            <DropdownMenu.Item className={item} onSelect={() => {
              setName(pageName);
              setError(null);
              setRenameOpen(true);
            }}>
              <Pencil size={16} aria-hidden="true" /> Rename page
            </DropdownMenu.Item>
            <DropdownMenu.Item className={item} onSelect={onOpenSettings}>
              <Settings size={16} aria-hidden="true" /> Page Settings
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <Dialog.Root open={renameOpen} onOpenChange={(open) => { if (!saving) setRenameOpen(open); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[71] max-h-[90dvh] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 space-y-4 overflow-y-auto rounded-xl border border-bd-border bg-bd-bg-secondary p-5 text-bd-text-primary shadow-xl"
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              input.current?.focus();
              input.current?.select();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              trigger.current?.focus();
            }}>
            <div className="space-y-1">
              <Dialog.Title className="font-heading text-lg font-semibold text-bd-text-heading">Rename page</Dialog.Title>
              <Dialog.Description className="text-sm text-bd-text-secondary">This name appears in your sidebar and on the page.</Dialog.Description>
            </div>
            <form onSubmit={(event) => void submitRename(event)} className="space-y-4">
              <label htmlFor={nameId} className="block space-y-1 text-sm">
                <span>Page name</span>
                <Input id={nameId} ref={input} value={name} required readOnly={saving}
                  aria-invalid={Boolean(error)} aria-describedby={error ? errorId : undefined}
                  onChange={(event) => {
                    setName(event.target.value);
                    setError(null);
                  }} />
              </label>
              {error ? <p id={errorId} role="alert" className="text-sm text-bd-danger">{error}</p> : null}
              <div className="flex justify-end gap-2">
                <Dialog.Close asChild>
                  <Button type="button" variant="outline" disabled={saving}>Cancel</Button>
                </Dialog.Close>
                <Button type="submit" disabled={saving || !nextName || nextName === pageName}>{saving ? "Saving…" : "Rename"}</Button>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
