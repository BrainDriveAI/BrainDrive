import { ArrowUpRight, type LucideIcon } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

type Props = {
  label: string;
  icon: LucideIcon;
  compact: boolean;
  active?: boolean;
  href?: string;
  onClick: (event: React.MouseEvent<HTMLElement>) => void;
};

export function NavigationItem({ label, icon: Icon, compact, active, href, onClick }: Props) {
  const styles = compact
    ? "mx-auto grid size-8 shrink-0 place-items-center rounded-full bg-bd-bg-tertiary hover:bg-bd-amber/80 hover:text-bd-bg-primary aria-[current=page]:bg-bd-amber aria-[current=page]:text-bd-bg-primary"
    : "flex w-full min-w-0 items-center gap-3 rounded-xl py-2 pl-4 pr-3 text-left text-[14px] hover:bg-bd-bg-hover max-md:min-h-11 aria-[current=page]:border-l-2 aria-[current=page]:border-bd-amber aria-[current=page]:bg-bd-bg-tertiary aria-[current=page]:pl-[14px]";
  const props = {
    onClick,
    "aria-label": label,
    className: styles + " text-bd-text-primary transition-colors focus-visible:outline-2 focus-visible:outline-bd-amber",
  };
  const content = (
    <>
      <Icon aria-hidden size={compact ? 16 : 17} strokeWidth={compact ? 1.8 : 1.5}
        className={compact ? undefined : "shrink-0 text-bd-text-secondary"} />
      {!compact && <span className="truncate">{label}</span>}
      {!compact && href && <ArrowUpRight aria-hidden className="ml-auto shrink-0 text-bd-text-secondary" size={15} />}
    </>
  );
  const action = href
    ? <a {...props} href={href} target="_blank" rel="noopener noreferrer">{content}</a>
    : <button {...props} type="button" aria-current={active ? "page" : undefined}>{content}</button>;
  if (!compact) return action;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{action}</TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>{label}</TooltipContent>
    </Tooltip>
  );
}
