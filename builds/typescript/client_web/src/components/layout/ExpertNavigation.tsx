import { FolderOpen, Puzzle, Sparkles } from "lucide-react";

import type { ExpertPageView } from "@/components/experts/ExpertPage";

const destinations = [
  { view: "chat", label: "Your Expert", Icon: Sparkles },
  { view: "files", label: "Your Files", Icon: FolderOpen },
  { view: "settings", label: "Settings", Icon: Puzzle },
] as const;

export function ExpertNavigation({
  view, onNavigate, compact = false,
}: { view?: ExpertPageView; onNavigate: (view: ExpertPageView) => void; compact?: boolean }) {
  const size = compact ? "grid h-11 w-11 place-items-center" : "flex min-h-9 w-full items-center gap-3 px-3 py-2";
  return (
    <nav aria-label="Page navigation" className={compact ? "space-y-1" : "space-y-1 px-4"}>
      {destinations.map(({ view: destination, label, Icon }) => (
        <button key={destination} type="button" aria-current={view === destination ? "page" : undefined}
          aria-label={label} title={compact ? label : undefined}
          className={`${size} text-left text-[14px] transition-colors hover:bg-bd-bg-hover aria-[current=page]:bg-bd-bg-tertiary focus-visible:outline focus-visible:outline-2 focus-visible:outline-bd-amber ${destination === "chat" && view === "chat" ? "rounded-xl border-l-2 border-bd-amber text-bd-text-heading" : "rounded-md text-bd-text-nav"}`}
          onClick={() => onNavigate(destination)}>
          <Icon size={17} strokeWidth={1.5} aria-hidden="true"
            className={destination === "chat" && view === "chat" ? "shrink-0 text-bd-amber" : "shrink-0 text-bd-text-nav"} />
          {compact ? null : label}
        </button>
      ))}
    </nav>
  );
}
