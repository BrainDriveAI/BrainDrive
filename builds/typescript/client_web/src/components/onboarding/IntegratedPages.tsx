import { useEffect, useRef, useState } from "react";
import { Boxes, ChevronRight, FilePenLine, Home, Rocket, Sparkles, type LucideIcon } from "lucide-react";
import { getExpertSettings } from "@/api/expert-adapter";
import { ExpertNavigation } from "@/components/layout/ExpertNavigation";
import { getProjectIcon } from "@/components/layout/project-icons";
import type { ExpertPageView } from "@/components/experts/ExpertPage";
import type { Project } from "@/types/ui";
import { ExpertIconPicker, expertIcons, type IconName } from "./ExpertIconPicker";
import { NavigationItem } from "./NavigationItem";

export type IntegratedPagesProps = {
  projects: Project[];
  selectedId: string | null;
  onSelect: (pageId: string) => void;
  view: ExpertPageView;
  onView: (view: ExpertPageView) => void;
};

const includedIcons = new Map<string, LucideIcon>([
  ["finance", getProjectIcon("dollar-sign")], ["fitness", getProjectIcon("dumbbell")],
  ["career", getProjectIcon("briefcase")], ["relationships", getProjectIcon("heart")],
  ["start-a-business", Rocket],
]);

export function ExpertWorkspace({ label, icon: Icon, compact, view, onView, onHome, children }: {
  label: string;
  icon: LucideIcon;
  compact: boolean;
  view: ExpertPageView;
  onView: (view: ExpertPageView) => void;
  onHome: () => void;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-3">
      <div className={compact ? "pt-1" : "px-4"}>
        <NavigationItem compact={compact} label="Home" icon={Home} onClick={onHome} />
      </div>
      <div className={"mt-3 flex items-center border-t border-bd-border " +
        (compact ? "mx-1 justify-center py-3" : "mx-4 gap-3 py-3 pl-3")}>
        <Icon aria-hidden size={18} strokeWidth={1.6} className="shrink-0 text-bd-text-secondary" />
        <h2 className={compact ? "sr-only" : "min-w-0 flex-1 break-words font-heading text-sm font-semibold text-bd-text-heading"}>
          {label}
        </h2>
        {!compact && children}
      </div>
      <div className={compact ? "flex justify-center" : undefined}>
        <ExpertNavigation compact={compact} view={view} onNavigate={onView} />
      </div>
    </div>
  );
}

export function IntegratedPages({
  projects, selectedId, onSelect, view, onView, compact, choices, onChoose, onHome, children,
}: IntegratedPagesProps & {
  compact: boolean;
  onHome: () => void;
  children: React.ReactNode;
  choices: Map<string, IconName>;
  onChoose: (id: string, name?: IconName) => void;
}) {
  // Retain only included package names for grouping and icons. Never cache instructions or files.
  const sources = useRef(new Map<string, Promise<string | null>>());
  const [included, setIncluded] = useState<Map<string, string>>();
  useEffect(() => {
    let active = true;
    const known = sources.current;
    void Promise.all(projects.map(async (project) => {
      const id = project.expertInstanceId;
      if (!id) return null;
      if (!known.has(id)) {
        known.set(id, getExpertSettings(project.id).then(({ record }) =>
          record.acquisition_source === "included" ? record.package_name ?? "" : null)
          .catch(() => { known.delete(id); return null; }));
      }
      const name = await known.get(id);
      return name == null ? null : [id, name] as const;
    })).then((entries) => {
      if (active) setIncluded(new Map(entries.filter((entry) => entry !== null)));
    });
    return () => { active = false; };
  }, [projects]);

  const pages = projects.filter((project) => project.expertInstanceId !== undefined);
  const bundled = pages.filter((project) => project.expertInstanceId && included?.has(project.expertInstanceId));
  const personal = pages.filter((project) => !bundled.includes(project));

  function display(project: Project) {
    const choice = choices.get(project.id);
    const icon = choice ? expertIcons[choice]
      : project.icon && project.icon !== "folder" ? getProjectIcon(project.icon)
      : project.expertInstanceId === null ? FilePenLine
      : includedIcons.get(included?.get(project.expertInstanceId ?? "") ?? "") ?? Sparkles;
    return { label: project.expertInstanceId === null ? "Draft Expert" : project.name, icon };
  }

  function row(project: Project) {
    return <NavigationItem key={project.id} {...display(project)} compact={compact} onClick={() => onSelect(project.id)} />;
  }

  if (selectedId) {
    const selected = pages.find((project) => project.id === selectedId);
    if (!selected) return <p role="status" className="sr-only">Loading Expert…</p>;
    const identity = display(selected);
    return (
      <ExpertWorkspace {...identity} compact={compact} view={view} onView={onView} onHome={onHome}>
        {(selected.expertInstanceId === null || (included && !bundled.includes(selected))) && (
          <ExpertIconPicker label={identity.label} choice={choices.get(selected.id)} onChoose={(name) => onChoose(selected.id, name)} />
        )}
      </ExpertWorkspace>
    );
  }

  return (
    <HomeNavigation compact={compact} actions={children}>
      {!included ? <p className={compact ? "sr-only" : "pl-4 text-sm"} role="status">Loading Experts…</p> : (
        <>
          {personal.length ? personal.map(row)
            : !compact && <p className="px-4 py-1 text-[13px] leading-relaxed text-bd-text-nav">Experts you create or install will appear here.</p>}
          {bundled.length > 0 && (
            <details className="group mt-2">
              <summary title={compact ? "Included Experts" : undefined}
                className={"flex cursor-pointer list-none items-center rounded-xl text-sm text-bd-text-nav hover:bg-bd-bg-hover focus-visible:outline-2 focus-visible:outline-bd-amber [&::-webkit-details-marker]:hidden " +
                  (compact ? "mx-auto mb-2 size-8 justify-center" : "min-h-11 gap-3 px-4")}>
                <Boxes size={17} strokeWidth={1.5} aria-hidden />
                <span className={compact ? "sr-only" : undefined}>Included Experts</span>
                {!compact && <ChevronRight size={15} className="ml-auto group-open:rotate-90" aria-hidden />}
              </summary>
              <div className={compact ? "space-y-2" : "space-y-1"}>{bundled.map(row)}</div>
            </details>
          )}
        </>
      )}
    </HomeNavigation>
  );
}

export function HomeNavigation({ compact, actions, children }: {
  compact: boolean;
  actions: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <nav aria-label="BrainDrive" className={"flex min-h-0 flex-1 flex-col overflow-y-auto " + (compact ? "px-1 py-1" : "px-4 pb-3")}>
      <div className={compact ? "space-y-2" : "space-y-1"}>{actions}</div>
      <div className="mt-3 mb-auto border-t border-bd-border py-3">
        <h2 className={compact ? "sr-only" : "mb-1 px-4 text-xs font-medium text-bd-text-secondary"}>Your Experts</h2>
        <div className={compact ? "space-y-2" : "space-y-1"}>{children}</div>
      </div>
    </nav>
  );
}
