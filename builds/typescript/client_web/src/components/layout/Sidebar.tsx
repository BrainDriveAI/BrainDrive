import { Bot, Home, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { getSession } from "@/api/auth-adapter";
import type { ExpertPageView } from "@/components/experts/ExpertPage";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { ROOT_AGENT_PROJECT_ID, isRootAgentProjectId } from "@/lib/rootAgent";
import type { Project, UserProfile } from "@/types/ui";

import { ExpertNavigation } from "./ExpertNavigation";
import ExpertPageActions from "./ExpertPageActions";
import ProfileMenu from "./ProfileMenu";
import { rootProjectDisplayLabel } from "./sidebar-labels";
import { getProjectIcon } from "./project-icons";
import SidebarCollapsed from "./SidebarCollapsed";

const DEFAULT_USER: UserProfile = {
  name: "Local Owner",
  initials: "LO",
  email: "owner@local.braindrive"
};

type SidebarProps = {
  isCollapsed: boolean;
  onToggle: () => void;
  projects: Project[];
  selectedProjectId: string | null;
  selectedProject: Project | null;
  isLoadingProjects: boolean;
  onSelectProject: (projectId: string) => void;
  onOpenSettings: () => void;
  onLogout: () => void;
  tier?: "local" | "concierge";
  onClose?: () => void;
  expertView?: ExpertPageView;
  onNewPage?: () => void;
  onOpenPageSettings?: (pageId: string) => void;
  onRenamePage?: (pageId: string, name: string) => Promise<void>;
  onExpertView?: (view: ExpertPageView) => void;
};

export default function Sidebar({
  isCollapsed,
  onToggle,
  projects,
  selectedProjectId,
  selectedProject,
  isLoadingProjects,
  onSelectProject,
  onOpenSettings,
  onLogout,
  tier = "local",
  onClose,
  expertView,
  onNewPage,
  onOpenPageSettings,
  onRenamePage,
  onExpertView
}: SidebarProps) {
  const [user, setUser] = useState<UserProfile>(DEFAULT_USER);
  const [isProfileMenuOpen, setIsProfileMenuOpen] = useState(false);
  const profileMenuRef = useRef<HTMLDivElement | null>(null);
  const profileButton = useRef<HTMLButtonElement | null>(null);
  const toggleButton = useRef<HTMLButtonElement | null>(null);
  const restoreToggleFocus = useRef(false);

  useEffect(() => {
    if (restoreToggleFocus.current) {
      toggleButton.current?.focus();
      restoreToggleFocus.current = false;
    }
  }, [isCollapsed]);

  useEffect(() => {
    let cancelled = false;

    void getSession()
      .then((session) => {
        if (cancelled) {
          return;
        }

        const nextUser = {
          name: session.user.name,
          initials: session.user.initials,
          email: session.user.email
        };

        if (
          nextUser.name !== DEFAULT_USER.name ||
          nextUser.initials !== DEFAULT_USER.initials ||
          nextUser.email !== DEFAULT_USER.email
        ) {
          setUser(nextUser);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setUser(DEFAULT_USER);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    function handlePointerDown(event: MouseEvent) {
      const target = event.target as HTMLElement;

      if (
        isProfileMenuOpen &&
        profileMenuRef.current &&
        !profileMenuRef.current.contains(target)
      ) {
        setIsProfileMenuOpen(false);
      }
    }

    function handleEscape(event: KeyboardEvent) {
      if (isProfileMenuOpen && event.key === "Escape") {
        event.preventDefault();
        setIsProfileMenuOpen(false);
        profileButton.current?.focus();
      }
    }

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleEscape);

    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [isProfileMenuOpen]);

  const isRootAgentSelected = isRootAgentProjectId(selectedProjectId);
  const isExpertPage = selectedProject?.expertInstanceId !== undefined;
  const instanceLabel = tier === "concierge" ? "BrainDrive Concierge" : "BrainDrive Local";
  const toggleLabel = isCollapsed ? "Expand sidebar" : "Collapse sidebar";
  const ToggleIcon = isCollapsed ? PanelLeftOpen : PanelLeftClose;

  function goHome() {
    onSelectProject(ROOT_AGENT_PROJECT_ID);
    onClose?.();
  }

  const expertPages = projects.filter((project) => typeof project.expertInstanceId === "string");
  const draftPages = projects.filter((project) => project.expertInstanceId === null);

  function projectRow(project: Project) {
    const Icon = getProjectIcon(project.icon);
    const isActive = project.id === selectedProjectId;
    const canManageExpert = Boolean(project.expertInstanceId) && onOpenPageSettings !== undefined && onRenamePage !== undefined;
    function openPageSettings() {
      onOpenPageSettings?.(project.id);
      onClose?.();
    }

    return (
      <div key={project.id} className={[
        "flex w-full items-center gap-3 rounded-xl py-2 pl-4 pr-3 text-left transition-all duration-200 hover:bg-bd-bg-hover",
        canManageExpert && "group/expert-row relative",
        isActive && "border-l-2 border-bd-amber bg-bd-bg-tertiary pl-[14px]",
      ].filter(Boolean).join(" ")}>
        <button type="button" onClick={() => {
          onSelectProject(project.id);
          onClose?.();
        }} className={`flex min-w-0 flex-1 items-center gap-3${canManageExpert ? " pr-10" : ""}`}>
          <Icon size={17} strokeWidth={1.5} className="shrink-0 text-bd-text-secondary" />
          <span className="truncate text-[14px] text-bd-text-primary">
            {project.expertInstanceId === null ? "Draft page" : rootProjectDisplayLabel(project.id, project.name)}
          </span>
        </button>
        {project.expertInstanceId === null && onOpenPageSettings ? <button type="button" aria-label="Draft page settings" title="Draft settings"
          onClick={openPageSettings}
          className="grid min-h-9 min-w-9 shrink-0 place-items-center rounded-lg text-bd-text-secondary hover:bg-bd-bg-tertiary focus-visible:outline focus-visible:outline-2 focus-visible:outline-bd-amber">
          <MoreHorizontal size={17} aria-hidden="true" />
        </button> : null}
        {canManageExpert ? <ExpertPageActions
          pageName={project.name} onOpenSettings={openPageSettings} onRename={(name) => onRenamePage(project.id, name)} /> : null}
      </div>
    );
  }

  const home = (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" aria-label="Home" onClick={goHome}
          className="grid h-11 w-11 shrink-0 place-items-center rounded-md text-bd-text-secondary hover:bg-bd-bg-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-bd-amber">
          <Home size={18} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </TooltipTrigger>
      <TooltipContent side={isCollapsed ? "right" : "bottom"} sideOffset={6}>Home</TooltipContent>
    </Tooltip>
  );

  const accountFooter = (
    <div ref={profileMenuRef} className={isCollapsed ? "relative mt-auto w-[47px] pb-3" : "relative mt-auto border-t border-bd-border"}>
      {isProfileMenuOpen ? (
        <ProfileMenu side={isCollapsed ? "right" : "top"} onClose={() => setIsProfileMenuOpen(false)}
          onOpenSettings={() => { setIsProfileMenuOpen(false); onOpenSettings(); }} onLogout={onLogout} />
      ) : null}
      <div className={isCollapsed ? "flex flex-col gap-1" : "flex h-[76px] items-center gap-1 pr-4"}>
        <Tooltip>
          <TooltipTrigger asChild>
            <button ref={profileButton} type="button" aria-label="Open profile menu" aria-expanded={isProfileMenuOpen}
              onClick={() => setIsProfileMenuOpen((current) => !current)}
              className={`flex min-w-0 items-center rounded-md text-left hover:bg-bd-bg-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-bd-amber ${isCollapsed ? "order-2 mx-auto h-11 w-11 justify-center" : "h-full flex-1 gap-3 pl-5"}`}>
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-bd-amber text-xs font-bold text-bd-bg-primary">{user.initials}</span>
              {!isCollapsed ? (
                <>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] text-bd-text-primary">{user.name}</span>
                    <span className="block truncate text-[11px] text-bd-text-muted">{instanceLabel}</span>
                  </span>
                  <span className="grid h-11 w-11 shrink-0 place-items-center text-bd-text-secondary">
                    <MoreHorizontal size={18} strokeWidth={1.5} aria-hidden="true" />
                  </span>
                </>
              ) : null}
            </button>
          </TooltipTrigger>
          <TooltipContent side={isCollapsed ? "right" : "top"} sideOffset={8}>
            {isCollapsed ? `${user.name} · ${instanceLabel}` : "Open profile menu"}
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <button ref={toggleButton} type="button" aria-label={toggleLabel} onClick={() => {
              setIsProfileMenuOpen(false);
              restoreToggleFocus.current = true;
              onToggle();
            }} className="mx-auto hidden h-11 w-11 shrink-0 place-items-center rounded-md text-bd-text-secondary hover:bg-bd-bg-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-bd-amber md:grid">
              <ToggleIcon size={18} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={8}>{toggleLabel}</TooltipContent>
        </Tooltip>
      </div>
    </div>
  );

  if (isCollapsed) {
    return (
      <TooltipProvider>
        <SidebarCollapsed expertPages={expertPages} draftPages={draftPages} selectedProjectId={selectedProjectId}
          onSelectProject={onSelectProject} onNewPage={onNewPage} expertPage={isExpertPage}
          expertView={expertView} onExpertView={onExpertView} onGoHome={goHome}
          home={home} accountFooter={accountFooter} />
      </TooltipProvider>
    );
  }

  return (
    <TooltipProvider>
    <aside className="flex h-dvh w-[300px] flex-col border-r border-bd-border bg-bd-bg-secondary transition-all duration-200 md:w-sidebar">
      <div className="flex items-center justify-between gap-3 px-4 py-4">
        <button
          type="button"
          aria-label="Go to BrainDrive home"
          onClick={goHome}
          className="cursor-pointer bg-transparent p-0 hover:opacity-80"
        >
          <img src="/braindrive-logo.svg" alt="BrainDrive" className="h-7 w-auto" />
        </button>
        <div className="flex items-center gap-2">
          {isExpertPage ? home : null}
          {onClose ? (
            <button
              type="button"
              aria-label="Close sidebar"
              onClick={onClose}
              className="flex h-8 w-8 items-center justify-center rounded-md text-bd-text-secondary transition-all duration-200 hover:bg-bd-bg-hover md:hidden"
            >
              <X size={18} strokeWidth={1.5} />
            </button>
          ) : null}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        {isExpertPage ? (
          <div className="min-h-0 flex-1 overflow-auto pb-4">
            <ExpertNavigation view={expertView} onNavigate={(view) => {
              onExpertView?.(view);
              onClose?.();
            }} />
          </div>
        ) : <ScrollArea className="min-h-0 flex-1 px-2 pb-4">
          {isLoadingProjects ? (
            <div className="flex min-h-full items-center justify-center px-6 text-center text-sm text-bd-text-muted">
              Loading pages...
            </div>
          ) : (
            <div className="space-y-1 px-2">
              <div
                className={[
                  "flex w-full items-center gap-3 rounded-xl py-2 pl-4 pr-3 text-left transition-all duration-200 hover:bg-bd-bg-hover",
                  isRootAgentSelected &&
                    "border-l-2 border-bd-amber bg-bd-bg-tertiary pl-[14px]"
                ]
                  .filter(Boolean)
                  .join(" ")}
              >
                <button
                  type="button"
                  onClick={() => {
                    onSelectProject(ROOT_AGENT_PROJECT_ID);
                    onClose?.();
                  }}
                  className="flex min-w-0 flex-1 items-center gap-3"
                >
                  <Bot size={17} strokeWidth={1.5} className="shrink-0 text-bd-text-secondary" />
                  <span className="truncate text-[14px] text-bd-text-primary">Your Agent</span>
                </button>
              </div>

              {expertPages.map(projectRow)}
              {onNewPage ? (
                <button type="button" onClick={onNewPage}
                  className="flex min-h-11 w-full items-center gap-3 rounded-xl py-2 pl-4 pr-3 text-sm hover:bg-bd-bg-hover">
                  <Plus size={17} strokeWidth={1.5} aria-hidden="true" /> New page
                </button>
              ) : null}
              {draftPages.length > 0 ? (
                <div role="group" aria-label="Drafts" className="mt-3 space-y-1 border-t border-bd-border pt-2">
                  <p className="px-4 text-xs font-medium text-bd-text-secondary">Drafts</p>
                  {draftPages.map(projectRow)}
                </div>
              ) : null}
            </div>
          )}
        </ScrollArea>}
      </div>

      {accountFooter}
    </aside>
    </TooltipProvider>
  );
}
