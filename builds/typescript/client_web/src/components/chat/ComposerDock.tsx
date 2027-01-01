import { createContext, useContext, useState, type ComponentProps, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Composer from "./Composer";

// The active step owns the draft. Its input belongs below the scrollable
// conversation, even when the step is nested inside the Expert interview.
const Dock = createContext<HTMLDivElement | null | undefined>(undefined);

export function ComposerDock({ children, className, enabled = true }: { children: ReactNode; className: string; enabled?: boolean }) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  if (!enabled) return <div className={className}>{children}</div>;
  return (
    <Dock.Provider value={target}>
      <div className={className}>{children}</div>
      <div ref={setTarget} className="shrink-0 pb-[var(--keyboard-inset)] empty:hidden md:pb-0" />
    </Dock.Provider>
  );
}

export function DraftComposer(props: ComponentProps<typeof Composer>) {
  const target = useContext(Dock);
  if (target === undefined) return <Composer {...props} />;
  return target && createPortal(<Composer {...props} />, target);
}
