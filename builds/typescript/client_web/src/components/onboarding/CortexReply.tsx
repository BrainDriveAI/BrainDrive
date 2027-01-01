import { useEffect, useState, type ReactNode } from "react";

import cortex from "./cortex.png";

export function CortexIntro() {
  return (
    <div className="mb-6 flex items-center gap-2.5 text-left">
      <img src={cortex} className="-ml-1 size-[59px]" alt="" />
      <div>
        <strong className="block font-heading text-base text-bd-text-heading">Cortex</strong>
        <span className="text-sm text-bd-text-primary">BrainDrive guide</span>
      </div>
    </div>
  );
}

type ReplyProps = {
  speaker: "intro" | "cortex" | "agent";
  children: ReactNode;
  actions?: ReactNode;
  immediate?: boolean;
};

export function CortexReply({ speaker, children, actions, immediate }: ReplyProps) {
  const [typing, setTyping] = useState(() => speaker !== "agent" && !immediate &&
    !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

  useEffect(() => {
    if (!typing) return;
    const timer = window.setTimeout(() => setTyping(false), 1050);
    return () => window.clearTimeout(timer);
  }, [typing]);

  return (
    <>
      <div className="flex items-start gap-2" aria-live="polite">
        {speaker === "cortex" && <img src={cortex} alt="Cortex" className="mt-1 -ml-0.5 size-[38px] shrink-0" />}
        {typing ? (
          <div role="status" aria-label="Cortex is typing"
            className="flex h-[46px] items-center gap-1.5 rounded-[18px] rounded-tl-sm bg-bd-bg-secondary px-5">
            {[0, 125, 250].map((delay) => (
              <span key={delay} style={{ animationDelay: delay + "ms" }}
                className="size-2 rounded-full bg-bd-text-primary motion-safe:animate-bounce" />
            ))}
          </div>
        ) : <div className="min-w-0 space-y-2">{children}</div>}
      </div>
      {!typing && actions}
    </>
  );
}
