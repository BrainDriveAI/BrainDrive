import { useEffect, useRef, useState } from "react";
import { getExpertSettings } from "@/api/expert-adapter";
import { ExpertNavigation } from "@/components/layout/ExpertNavigation";
import type { ExpertPageView } from "@/components/experts/ExpertPage";
import type { Project } from "@/types/ui";

export type IntegratedPagesProps = {
  projects: Project[];
  selectedId: string | null;
  onSelect: (pageId: string) => void;
  view: ExpertPageView;
  onView: (view: ExpertPageView) => void;
};

export function IntegratedPages({ projects, selectedId, onSelect, view, onView }: IntegratedPagesProps) {
  // The project list does not distinguish bundled and owner-installed Experts.
  // Retain only this flag for each instance, never the instructions or file list.
  const sources = useRef(new Map<string, Promise<boolean>>());
  const [included, setIncluded] = useState<Set<string>>();
  useEffect(() => {
    let active = true;
    const known = sources.current;
    void Promise.all(projects.map(async (project) => {
      const id = project.expertInstanceId;
      if (!id) return null;
      if (!known.has(id)) {
        known.set(id, getExpertSettings(project.id).then(({ record }) => record.acquisition_source === "included")
          .catch(() => { known.delete(id); return false; }));
      }
      return (await known.get(id)) ? id : null;
    })).then((ids) => {
      if (active) setIncluded(new Set(ids.filter((id) => id !== null)));
    });
    return () => { active = false; };
  }, [projects]);

  const pages = projects.filter((project) => project.expertInstanceId !== undefined);
  const bundled = pages.filter((project) => project.expertInstanceId && included?.has(project.expertInstanceId));
  const personal = pages.filter((project) => !bundled.includes(project));

  function row(project: Project) {
    const selected = selectedId === project.id;
    return (
      <div key={project.id}>
        <button className="min-h-11 w-full rounded-lg px-2 text-left wrap-anywhere hover:bg-bd-bg-hover aria-[current=page]:bg-bd-steel/40"
          aria-current={selected ? "page" : undefined} onClick={() => onSelect(project.id)}>
          {project.expertInstanceId === null ? "Draft Expert" : project.name}
        </button>
        {selected && <ExpertNavigation view={view} onNavigate={onView} />}
      </div>
    );
  }

  return (
    <div className="mt-2">
      {!included ? <p role="status">Loading Experts…</p> : (
        <>
          {personal.length ? personal.map(row)
            : <p className="text-[15px] leading-snug text-bd-text-nav">Experts you create or install will appear here.</p>}
          {bundled.length > 0 && (
            <details className="mt-3" open={bundled.some(({ id }) => id === selectedId) || undefined}>
              <summary className="cursor-pointer py-3 text-sm text-bd-text-nav">Included Experts</summary>
              {bundled.map(row)}
            </details>
          )}
        </>
      )}
    </div>
  );
}
