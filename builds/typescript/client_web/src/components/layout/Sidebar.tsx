import { Bot, ChevronLeft, FileText, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { getSession } from "@/api/auth-adapter";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ROOT_AGENT_PROJECT_ID, isRootAgentProjectId } from "@/lib/rootAgent";
import type { Project, ProjectFile, UserProfile } from "@/types/ui";

import ProfileMenu from "./ProfileMenu";
import {
  projectDisplayLabel,
  projectRelativePath,
  rootProjectDisplayLabel,
  sidebarFileLabel,
} from "./sidebar-labels";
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
  projectFiles: ProjectFile[];
  isLoadingProjects: boolean;
  isLoadingFiles: boolean;
  onSelectProject: (projectId: string) => void;
  onDeselectProject: () => void;
  onReturnToChat: () => void;
  onFileClick: (file: ProjectFile) => void;
  onOpenSettings: () => void;
  onLogout: () => void;
  tier?: "local" | "concierge";
  onClose?: () => void;
};

export default function Sidebar({
  isCollapsed,
  onToggle,
  projects,
  selectedProjectId,
  selectedProject,
  projectFiles,
  isLoadingProjects,
  isLoadingFiles,
  onSelectProject,
  onDeselectProject,
  onReturnToChat,
  onFileClick,
  onOpenSettings,
  onLogout,
  tier = "local",
  onClose
}: SidebarProps) {
  const [user, setUser] = useState<UserProfile>(DEFAULT_USER);
  const [isProfileMenuOpen, setIsProfileMenuOpen] = useState(false);
  const profileMenuRef = useRef<HTMLDivElement | null>(null);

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

    document.addEventListener("mousedown", handlePointerDown);

    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
    };
  }, [isProfileMenuOpen]);

  if (isCollapsed) {
    return (
      <SidebarCollapsed
        onToggle={onToggle}
        projects={projects}
        selectedProjectId={selectedProjectId}
        onSelectProject={(projectId) => {
          onSelectProject(projectId);
        }}
        onOpenSettings={onOpenSettings}
      />
    );
  }

  const isRootAgentSelected = isRootAgentProjectId(selectedProjectId);
  const isProjectView = selectedProject !== null && !isRootAgentSelected;
  const selectedProjectLabel = selectedProject
    ? projectDisplayLabel(selectedProject.id, selectedProject.name)
    : "";

  return (
    <aside className="flex h-dvh w-[300px] flex-col border-r border-bd-border bg-bd-bg-secondary transition-all duration-200 md:w-sidebar">
      <div className="flex items-center justify-between gap-3 px-4 py-4">
        <button
          type="button"
          aria-label="Go to BrainDrive home"
          onClick={() => onSelectProject(ROOT_AGENT_PROJECT_ID)}
          className="cursor-pointer bg-transparent p-0 hover:opacity-80"
        >
          <img src="/braindrive-logo.svg" alt="BrainDrive" className="h-7 w-auto" />
        </button>
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-label="Collapse sidebar"
            onClick={onToggle}
            className="hidden text-bd-text-muted transition-colors duration-200 hover:text-bd-text-secondary md:inline-flex"
          >
            <ChevronLeft size={18} strokeWidth={1.5} />
          </button>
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
        {isProjectView ? (
          <div className="flex items-center gap-2 px-4 pb-3 pt-2">
            <button
              type="button"
              aria-label="Back to project list"
              onClick={() => {
                onDeselectProject();
              }}
              className="flex h-7 w-7 items-center justify-center rounded-md text-bd-text-secondary transition-colors duration-200 hover:bg-bd-bg-hover hover:text-bd-text-primary"
            >
              <ChevronLeft size={16} strokeWidth={1.5} />
            </button>
            <button
              type="button"
              onClick={() => {
                onReturnToChat();
                onClose?.();
              }}
              className="min-w-0 truncate text-left text-sm text-bd-text-secondary transition-colors duration-200 hover:text-bd-text-primary"
            >
              {selectedProjectLabel}
            </button>
          </div>
        ) : null}

        <ScrollArea className="min-h-0 flex-1 px-2 pb-4">
          {isProjectView ? (
            <div className="space-y-1 px-2">
              {isLoadingFiles ? (
                <div className="px-3 py-4 text-sm text-bd-text-muted">Loading files...</div>
              ) : projectFiles.length === 0 ? (
                <div className="px-3 py-4 text-sm text-bd-text-muted">No files yet</div>
              ) : (
                <div className="pb-2">
                  <div className="px-3 pb-1 pt-2 text-[11px] font-medium uppercase tracking-normal text-bd-text-muted">
                    Your Files
                  </div>
                  <div className="space-y-1">
                    {[...projectFiles].sort((left, right) => left.path.localeCompare(right.path)).map((file) => (
                      <button
                        key={file.path}
                        type="button"
                        onClick={() => {
                          onFileClick(file);
                          onClose?.();
                        }}
                        className="flex w-full min-w-0 items-center gap-3 rounded-md px-3 py-2 text-left text-[14px] text-bd-text-primary transition-colors duration-200 hover:bg-bd-bg-hover"
                        title={projectRelativePath(file.path, selectedProject.id)}
                      >
                        <FileText size={16} strokeWidth={1.5} className="shrink-0 text-bd-text-muted" />
                        <span className="truncate">{sidebarFileLabel(file, selectedProject.id)}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : isLoadingProjects ? (
            <div className="flex min-h-full items-center justify-center px-6 text-center text-sm text-bd-text-muted">
              Loading projects...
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

              {projects.filter((project) => !isRootAgentProjectId(project.id)).map((project) => {
                const Icon = getProjectIcon(project.icon);
                const isActive = project.id === selectedProjectId;

                return (
                  <div
                    key={project.id}
                    className={[
                      "flex w-full items-center gap-3 rounded-xl py-2 pl-4 pr-3 text-left transition-all duration-200 hover:bg-bd-bg-hover",
                      isActive &&
                        "border-l-2 border-bd-amber bg-bd-bg-tertiary pl-[14px]"
                    ]
                      .filter(Boolean)
                      .join(" ")}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onSelectProject(project.id);
                        onClose?.();
                      }}
                      className="flex min-w-0 flex-1 items-center gap-3"
                    >
                      <Icon size={17} strokeWidth={1.5} className="shrink-0 text-bd-text-secondary" />
                      <span className="truncate text-[14px] text-bd-text-primary">
                        {rootProjectDisplayLabel(project.id, project.name)}
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </ScrollArea>
      </div>

      <div className="mt-auto">
        <div ref={profileMenuRef} className="relative px-2 pb-2 pt-2">
          {isProfileMenuOpen ? (
            <ProfileMenu
              onClose={() => {
                setIsProfileMenuOpen(false);
              }}
              onOpenSettings={() => {
                setIsProfileMenuOpen(false);
                onOpenSettings();
              }}
              onLogout={onLogout}
            />
          ) : null}
          <button
            type="button"
            aria-label="Open profile menu"
            onClick={() => {
              setIsProfileMenuOpen((current) => !current);
            }}
            className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left transition-all duration-200 hover:bg-bd-bg-hover"
          >
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-bd-amber text-xs font-bold text-bd-bg-primary">
              {user.initials}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] text-bd-text-primary">
                {user.name}
              </div>
              <div className="truncate text-[11px] text-bd-text-muted">
                {tier === "concierge" ? "BrainDrive Concierge" : "BrainDrive Local"}
              </div>
            </div>
            <div className="shrink-0 text-base leading-none text-bd-text-muted">
              ...
            </div>
          </button>
        </div>
      </div>
    </aside>
  );
}
