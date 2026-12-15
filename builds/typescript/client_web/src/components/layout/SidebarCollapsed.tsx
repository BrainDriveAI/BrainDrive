import { Bot, Plus } from "lucide-react";
import type { ReactNode } from "react";

import { isRootAgentProjectId } from "@/lib/rootAgent";
import type { ExpertPageView } from "@/components/experts/ExpertPage";
import type { Project } from "@/types/ui";

import { ExpertNavigation } from "./ExpertNavigation";
import { getProjectIcon } from "./project-icons";
import { rootProjectDisplayLabel } from "./sidebar-labels";

type SidebarCollapsedProps = {
  expertPages: Project[];
  draftPages: Project[];
  selectedProjectId: string | null;
  onSelectProject: (projectId: string) => void;
  onGoHome: () => void;
  home: ReactNode;
  accountFooter: ReactNode;
  onNewPage?: () => void;
  expertPage?: boolean;
  expertView?: ExpertPageView;
  onExpertView?: (view: ExpertPageView) => void;
};

export default function SidebarCollapsed({
  expertPages,
  draftPages,
  selectedProjectId,
  onSelectProject,
  onGoHome,
  home,
  accountFooter,
  onNewPage,
  expertPage,
  expertView,
  onExpertView
}: SidebarCollapsedProps) {
  function projectButton(project: Project) {
    const Icon = getProjectIcon(project.icon);
    const isActive = project.id === selectedProjectId;
    const label = project.expertInstanceId === null ? "Draft page" : rootProjectDisplayLabel(project.id, project.name);

    return (
      <button type="button" key={project.id} onClick={() => onSelectProject(project.id)}
        className={[
          "flex h-8 w-8 cursor-pointer items-center justify-center rounded-full transition-colors duration-200 hover:bg-bd-amber/80 hover:text-bd-bg-primary",
          isActive ? "bg-bd-amber text-bd-bg-primary" : "bg-bd-bg-tertiary text-bd-text-primary",
        ].join(" ")} title={label} aria-label={label}>
        <Icon size={16} strokeWidth={1.8} />
      </button>
    );
  }

  return (
    <aside className="flex h-dvh w-[48px] flex-col items-center border-r border-bd-border bg-bd-bg-secondary py-3 transition-all duration-200">
      {expertPage ? home : <button
        type="button"
        aria-label="Go to BrainDrive home"
        onClick={onGoHome}
        className="cursor-pointer bg-transparent p-0 hover:opacity-80"
      >
        <img src="/braindrive-icon.svg" alt="BrainDrive" className="h-7 w-7" />
      </button>}

      <div className="mt-4 flex min-h-0 w-full flex-1 flex-col items-center gap-2 overflow-y-auto px-1 pb-3">
        {!expertPage && onNewPage ? (
          <button type="button" aria-label="New page" title="New page" onClick={onNewPage}
            className="grid h-11 w-11 place-items-center rounded-md hover:bg-bd-bg-hover">
            <Plus size={16} />
          </button>
        ) : null}
        {expertPage && onExpertView ? (
          <ExpertNavigation view={expertView} onNavigate={onExpertView} compact />
        ) : (
          <>
            <button
              type="button"
              onClick={onGoHome}
              className={[
                "flex h-8 w-8 cursor-pointer items-center justify-center rounded-full transition-colors duration-200 hover:bg-bd-amber/80 hover:text-bd-bg-primary",
                isRootAgentProjectId(selectedProjectId)
                  ? "bg-bd-amber text-bd-bg-primary"
                  : "bg-bd-bg-tertiary text-bd-text-primary"
              ].join(" ")}
              title="Your Agent"
              aria-label="Your Agent"
            >
              <Bot size={16} strokeWidth={1.8} />
            </button>
            {expertPages.map(projectButton)}
            {draftPages.length > 0 ? (
              <div role="group" aria-label="Drafts" className="flex flex-col items-center gap-2 border-t border-bd-border pt-2">
                {draftPages.map(projectButton)}
              </div>
            ) : null}
          </>
        )}
      </div>

      {accountFooter}
    </aside>
  );
}
