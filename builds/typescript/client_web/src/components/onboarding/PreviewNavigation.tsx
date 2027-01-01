import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Bot, Compass, FilePenLine, Menu, PackageOpen, Plus, SquarePlus, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { ExpertWorkspace, HomeNavigation, IntegratedPages, type IntegratedPagesProps } from "./IntegratedPages";
import useSidebarAccount from "@/components/layout/useSidebarAccount";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { IconName } from "./ExpertIconPicker";
import InstallExpertDialog from "./InstallExpertDialog";
import { NavigationItem } from "./NavigationItem";
import { Button } from "@/components/ui/button";
import type { FirstConversationProps } from "./FirstConversation";

type Page = FirstConversationProps["page"];
type Props = {
  page: Page | null;
  live?: IntegratedPagesProps & { onSettings: () => void; onLogout?: () => void;
    onInstalled: (id: string, manual: boolean) => void; onPageReserved: () => void };
  onNavigate: (page: Page) => void;
  provider?: string;
  sample?: Pick<IntegratedPagesProps, "view" | "onView"> & { open: boolean; onResume: () => void };
};

const backdrop = "fixed inset-0 z-50 bg-black/60";
const previewProfile = { name: "Preview Owner", initials: "PO" };

export default function PreviewNavigation({ page, onNavigate, provider, live, sample }: Props) {
  // The existing page API reads icons but cannot update them. Preview choices
  // follow the page from draft to save and are never written to owner data.
  const [choices, setChoices] = useState(() => new Map<string, IconName>());
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const mobileMenu = useRef<HTMLButtonElement>(null);
  const [installTrigger, setInstallTrigger] = useState<HTMLElement | null>(null);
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

  function openSettings() {
    setDrawer(false);
    if (live) live.onSettings();
    else setSettings(true);
  }

  const compact = collapsed && !drawer;
  const account = useSidebarAccount({
    isCollapsed: compact,
    onToggle: () => setCollapsed((value) => !value),
    instanceLabel: live ? "BrainDrive Local" : "BrainDrive Preview",
    initialProfile: live ? undefined : previewProfile,
    onOpenSettings: openSettings,
    onLogout: live?.onLogout,
    helpUrl: "https://community.braindrive.ai/t/391/1",
  });

  function brand(iconOnly = false) {
    return (
      <button type="button" aria-label="Go to BrainDrive home" onClick={() => navigate("agent")}
        className="rounded-sm hover:opacity-80 focus-visible:outline-2 focus-visible:outline-bd-amber">
        <img src={iconOnly ? "/braindrive-icon.svg" : "/braindrive-logo.svg"} alt="BrainDrive" className="h-7 w-auto" />
      </button>
    );
  }

  const homeActions = (
    <>
      <NavigationItem compact={compact} label="Your Agent" icon={Bot} active={page === "agent"} onClick={() => navigate("agent")} />
      <NavigationItem compact={compact} label="Add an Expert" icon={Plus} onClick={() => navigate("expert")} />
    </>
  );

  const expertActions = (
    <nav aria-label="Add an Expert" className={"min-h-0 flex-1 overflow-y-auto " +
      (compact ? "space-y-2 px-1 py-1" : "space-y-1 px-4 pb-3")}>
      <NavigationItem compact={compact} label="Home" icon={ArrowLeft} onClick={() => navigate("agent")} />
      <div className={"mt-3 border-t border-bd-border pt-3 " + (compact ? "space-y-2" : "space-y-1")}>
        <NavigationItem compact={compact} label="Create an Expert" icon={SquarePlus} active onClick={() => navigate("expert")} />
        <NavigationItem compact={compact} label="Install an Expert" icon={PackageOpen}
          onClick={(event) => {
            setInstallTrigger(drawer && mobileMenu.current ? mobileMenu.current : event.currentTarget);
            setDrawer(false);
          }} />
        <NavigationItem compact={compact} label="Find an Expert" icon={Compass}
          href="https://community.braindrive.ai/c/experts/37" onClick={() => setDrawer(false)} />
      </div>
    </nav>
  );

  const navigation = (
    <>
      {page === "expert" && !sample?.open ? expertActions : live ? (
        <IntegratedPages {...live} selectedId={page === null ? live.selectedId : null}
          compact={compact} choices={choices}
          onChoose={(id, name) => setChoices((current) => {
            const next = new Map(current);
            if (name) next.set(id, name);
            else next.delete(id);
            return next;
          })}
          onHome={() => navigate("agent")}
          onSelect={(id) => { setDrawer(false); live.onSelect(id); }}
          onView={(view) => { setDrawer(false); live.onView(view); }}>
          {homeActions}
        </IntegratedPages>
      ) : sample && page === "expert" ? (
        <ExpertWorkspace label="Sample draft" icon={FilePenLine} compact={compact} view={sample.view}
          onHome={() => navigate("agent")} onView={(view) => { setDrawer(false); sample.onView(view); }} />
      ) : (
        <HomeNavigation compact={compact} actions={homeActions}>
          {sample ? <NavigationItem label="Sample draft" icon={FilePenLine} compact={compact}
            onClick={() => { setDrawer(false); sample.onResume(); }} />
            : !compact && <p className="px-4 py-1 text-[13px] leading-relaxed text-bd-text-nav">Experts you create or install will appear here.</p>}
        </HomeNavigation>
      )}
      {account}
    </>
  );

  return (
    <TooltipProvider>
      {!drawer && (
        <aside className={"hidden shrink-0 flex-col border-r border-bd-border bg-bd-bg-secondary md:flex " +
          (compact ? "w-sidebar-collapsed" : "w-sidebar")}>
          <div className={compact ? "flex justify-center py-3" : "flex px-4 py-4"}>{brand(compact)}</div>
          {navigation}
        </aside>
      )}
      <header className="flex shrink-0 items-center gap-3 border-b border-bd-border bg-bd-bg-secondary px-3 py-1 md:hidden">
        <Dialog.Root open={drawer} onOpenChange={setDrawer}>
          <Dialog.Trigger asChild>
            <Button ref={mobileMenu} variant="ghost" className="size-11" aria-label="Open sidebar"><Menu className="size-6" /></Button>
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Overlay className={backdrop} />
            <Dialog.Content aria-describedby={undefined} className="fixed inset-y-0 left-0 z-50 flex w-sidebar max-w-[88vw] flex-col bg-bd-bg-secondary">
              <Dialog.Title className="sr-only">BrainDrive navigation</Dialog.Title>
              <div className="flex items-center justify-between gap-2 py-3 pr-3 pl-4">
                {brand()}
                <Dialog.Close asChild>
                  <Button variant="ghost" className="size-11" aria-label="Close sidebar"><X className="size-5" /></Button>
                </Dialog.Close>
              </div>
              {navigation}
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
        {brand()}
      </header>
      {installTrigger && <InstallExpertDialog live={live} trigger={installTrigger} onClose={() => setInstallTrigger(null)} />}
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
    </TooltipProvider>
  );
}
