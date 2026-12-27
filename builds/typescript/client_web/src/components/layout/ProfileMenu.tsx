import { CircleHelp, LayoutGrid, LogOut, Users } from "lucide-react";

import { openExternalUrl } from "@/utils/external-url";

type ProfileMenuProps = {
  onClose: () => void;
  onOpenSettings: () => void;
  helpUrl?: string;
  onLogout?: () => void;
  side?: "top" | "right";
};

export default function ProfileMenu({
  onClose,
  onOpenSettings,
  helpUrl,
  onLogout,
  side = "top",
}: ProfileMenuProps) {
  return (
    <div className={`absolute z-40 rounded-xl border border-bd-border bg-bd-bg-tertiary p-1 shadow-lg ${side === "right" ? "bottom-2 left-full ml-2 w-60" : "inset-x-2 bottom-full mb-2"}`}>
      <button
        type="button"
        onClick={onOpenSettings}
        className="flex w-full items-center gap-2.5 rounded-lg px-3.5 py-2.5 text-left text-sm text-bd-text-primary transition-all duration-200 hover:bg-bd-bg-hover"
      >
        <LayoutGrid size={16} strokeWidth={1.5} className="shrink-0 text-bd-text-secondary" />
        <span>BrainDrive Settings</span>
      </button>

      <button
        type="button"
        onClick={() => {
          void openExternalUrl("https://community.braindrive.ai");
          onClose();
        }}
        className="flex w-full items-center gap-2.5 rounded-lg px-3.5 py-2.5 text-left text-sm text-bd-text-primary transition-all duration-200 hover:bg-bd-bg-hover"
      >
        <Users size={16} strokeWidth={1.5} className="shrink-0 text-bd-text-secondary" />
        <span>BrainDrive Community</span>
      </button>

      {helpUrl && (
        <a href={helpUrl} target="_blank" rel="noopener noreferrer" onClick={onClose}
          className="flex w-full items-center gap-2.5 rounded-lg px-3.5 py-2.5 text-left text-sm text-bd-text-primary transition-all duration-200 hover:bg-bd-bg-hover">
          <CircleHelp size={16} strokeWidth={1.5} className="shrink-0 text-bd-text-secondary" />
          <span>Help</span>
        </a>
      )}

      {onLogout && (
        <>
          <div className="mx-2 my-1 h-px bg-bd-border" />

          <button
            type="button"
            onClick={onLogout}
            className="flex w-full items-center gap-2.5 rounded-lg px-3.5 py-2.5 text-left text-sm text-bd-danger transition-all duration-200 hover:bg-bd-bg-hover"
          >
            <LogOut size={16} strokeWidth={1.5} className="shrink-0 text-bd-danger" />
            <span>Log Out</span>
          </button>
        </>
      )}
    </div>
  );
}
