import { MoreHorizontal, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { getSession } from "@/api/auth-adapter";
import type { UserProfile } from "@/types/ui";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import ProfileMenu from "./ProfileMenu";

const DEFAULT_USER: UserProfile = {
  name: "Local Owner",
  initials: "LO",
  email: "owner@local.braindrive"
};

type Props = {
  isCollapsed: boolean;
  onToggle: () => void;
  instanceLabel: string;
  onOpenSettings: () => void;
  onLogout?: () => void;
  helpUrl?: string;
  initialProfile?: Pick<UserProfile, "name" | "initials">;
};

export default function useSidebarAccount({
  isCollapsed, onToggle, instanceLabel, onOpenSettings, onLogout, initialProfile, helpUrl,
}: Props) {
  const [user, setUser] = useState(initialProfile ?? DEFAULT_USER);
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
    if (initialProfile) return;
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
  }, [initialProfile]);

  useEffect(() => {
    if (isProfileMenuOpen) profileMenuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();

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

  const toggleLabel = isCollapsed ? "Expand sidebar" : "Collapse sidebar";
  const ToggleIcon = isCollapsed ? PanelLeftOpen : PanelLeftClose;

  return (
    <div ref={profileMenuRef} className={isCollapsed ? "relative mt-auto w-[47px] pb-3" : "relative mt-auto border-t border-bd-border"}>
      {isProfileMenuOpen ? (
        <ProfileMenu helpUrl={helpUrl} side={isCollapsed ? "right" : "top"} onClose={() => setIsProfileMenuOpen(false)}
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
}
