import { useEffect, useState } from "react";
import { ArrowUpRight, CircleHelp, Menu, MessageSquare, Plus, Search, Settings, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { IntegratedPages, type IntegratedPagesProps } from "./IntegratedPages";
import { Button } from "@/components/ui/button";
import type { FirstConversationProps } from "./FirstConversation";

type Page = FirstConversationProps["page"];
type Props = {
  page: Page | null;
  live?: IntegratedPagesProps & { onSettings: () => void; onLogout?: () => void };
  onNavigate: (page: Page) => void;
  provider?: string;
};

const item = "flex min-h-12 w-full items-center gap-3 rounded-xl px-3 text-left text-[17px] text-bd-text-primary hover:bg-bd-bg-hover focus-visible:outline-2 focus-visible:outline-bd-sky aria-[current=page]:bg-bd-steel/40 aria-[current=page]:text-bd-text-heading";
const backdrop = "fixed inset-0 z-50 bg-black/60";
const logo = <img src="/braindrive-logo.svg" alt="BrainDrive" className="h-6 w-auto" />;

export default function PreviewNavigation({ page, onNavigate, provider, live }: Props) {
  const [drawer, setDrawer] = useState(false);
  const [settings, setSettings] = useState(false);

  useEffect(() => {
    if (!drawer) return;
    const closeAtDesktopWidth = () => {
      if (window.matchMedia("(min-width: 48rem)").matches) setDrawer(false);
    };
    window.addEventListener("resize", closeAtDesktopWidth);
    return () => window.removeEventListener("resize", closeAtDesktopWidth);
  }, [drawer]);

  function navigate(destination: Page) {
    setDrawer(false);
    if (destination !== page) onNavigate(destination);
  }

  const navigation = (
    <nav aria-label="BrainDrive" className="flex flex-1 flex-col gap-1 px-3 pb-3">
      <button className={item} aria-current={page === "agent" ? "page" : undefined} onClick={() => navigate("agent")}>
        <MessageSquare aria-hidden size={20} /> Your Agent
      </button>
      <button className={item} aria-current={page === "expert" ? "page" : undefined} onClick={() => navigate("expert")}>
        <Plus aria-hidden size={20} /> Create an Expert
      </button>
      <a className={item} href="https://community.braindrive.ai/c/experts/37" target="_blank" rel="noopener noreferrer"
        onClick={() => setDrawer(false)}>
        <Search aria-hidden size={20} /> Find an Expert <ArrowUpRight aria-hidden className="ml-auto" size={16} />
      </a>
      <div className="mx-3 mt-4 mb-auto border-t border-bd-border py-6">
        <h2 className="font-heading text-sm font-semibold text-bd-text-heading">Your Experts</h2>
        {live ? <IntegratedPages {...live}
          onSelect={(id) => { setDrawer(false); live.onSelect(id); }}
          onView={(view) => { setDrawer(false); live.onView(view); }} />
          : <p className="mt-2 text-[15px] leading-snug text-bd-text-nav">Experts you create or install will appear here.</p>}
      </div>
      <button className={item} onClick={() => { setDrawer(false); if (live) live.onSettings(); else setSettings(true); }}>
        <Settings aria-hidden size={20} /> Settings
      </button>
      <a className={item} href="https://community.braindrive.ai/t/391/1" target="_blank" rel="noopener noreferrer"
        onClick={() => setDrawer(false)}>
        <CircleHelp aria-hidden size={20} /> Help <ArrowUpRight aria-hidden className="ml-auto" size={16} />
      </a>
      {live?.onLogout && <button className="min-h-11 px-3 text-left text-sm text-bd-text-nav underline" onClick={live.onLogout}>Sign out</button>}
    </nav>
  );

  return (
    <>
      <aside className="hidden w-sidebar shrink-0 flex-col overflow-y-auto border-r border-bd-border bg-bd-bg-secondary md:flex">
        <div className="px-6 py-7">{logo}</div>
        {navigation}
      </aside>
      <header className="flex shrink-0 items-center gap-3 border-b border-bd-border bg-bd-bg-secondary px-3 py-1 md:hidden">
        <Dialog.Root open={drawer} onOpenChange={setDrawer}>
          <Dialog.Trigger asChild>
            <Button variant="ghost" className="size-11" aria-label="Open sidebar"><Menu className="size-6" /></Button>
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Overlay className={backdrop} />
            <Dialog.Content aria-describedby={undefined} className="fixed inset-y-0 left-0 z-50 flex w-sidebar max-w-[88vw] flex-col overflow-y-auto bg-bd-bg-secondary">
              <Dialog.Title className="sr-only">BrainDrive navigation</Dialog.Title>
              <div className="flex items-center justify-between gap-2 py-3 pr-3 pl-6">
                {logo}
                <Dialog.Close asChild>
                  <Button variant="ghost" className="size-11" aria-label="Close sidebar"><X className="size-5" /></Button>
                </Dialog.Close>
              </div>
              {navigation}
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
        {logo}
      </header>
      <Dialog.Root open={settings} onOpenChange={setSettings}>
        <Dialog.Portal>
          <Dialog.Overlay className={backdrop} />
          <Dialog.Content className="fixed top-1/2 left-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-1/2 rounded-2xl border border-bd-steel bg-bd-bg-secondary p-6 text-bd-text-primary">
            <div className="mb-4 flex items-center justify-between">
              <Dialog.Title className="font-heading text-xl font-bold text-bd-text-heading">Settings</Dialog.Title>
              <Dialog.Close asChild>
                <Button variant="ghost" aria-label="Close settings" className="size-11"><X className="size-5" /></Button>
              </Dialog.Close>
            </div>
            <p className="mb-2 font-heading text-sm">AI provider</p>
            <p className="mb-4 text-bd-text-heading">{provider ?? "No provider connected"}</p>
            <Dialog.Description>
              {provider ? "This preview simulates your connection. Restart to try a different provider."
                : "Send your first message to choose a provider. This preview leaves your real settings unchanged."}
            </Dialog.Description>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
