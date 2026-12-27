import { BookOpen, ChefHat, CodeXml, Mail, Palette, Rocket, Star, type LucideIcon } from "lucide-react";
import { Popover } from "radix-ui";
import { getProjectIcon } from "@/components/layout/project-icons";

export const expertIcons = {
  Sparkles: getProjectIcon("sparkles"),
  Cooking: ChefHat,
  Work: getProjectIcon("briefcase"),
  Fitness: getProjectIcon("dumbbell"),
  Finance: getProjectIcon("dollar-sign"),
  Heart: getProjectIcon("heart"),
  People: getProjectIcon("users"),
  Learning: BookOpen,
  Launch: Rocket,
  Email: Mail,
  Code: CodeXml,
  Star,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof expertIcons;

export function ExpertIconPicker({ label, choice, onChoose }: {
  label: string;
  choice?: IconName;
  onChoose: (name?: IconName) => void;
}) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button type="button" title="Choose icon" aria-label={`Choose icon for ${label}`}
          className="grid size-9 shrink-0 place-items-center rounded-lg text-bd-text-secondary hover:bg-bd-bg-hover focus-visible:outline-2 focus-visible:outline-bd-amber max-md:size-11">
          <Palette size={17} strokeWidth={1.5} aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content aria-label="Choose an Expert icon" align="end" sideOffset={6} collisionPadding={10}
          className="z-[60] w-60 rounded-xl border border-bd-border bg-bd-bg-tertiary p-3 text-sm text-bd-text-primary shadow-xl">
          <p className="mb-2 font-medium text-bd-text-heading">Choose an icon</p>
          <div className="grid grid-cols-4 gap-1">
            {(Object.keys(expertIcons) as IconName[]).map((name) => {
              const Icon = expertIcons[name];
              return (
                <Popover.Close asChild key={name}>
                  <button type="button" aria-pressed={choice === name} title={name} aria-label={name} onClick={() => onChoose(name)}
                    className="grid h-11 place-items-center rounded-lg hover:bg-bd-bg-hover focus-visible:outline-2 focus-visible:outline-bd-amber aria-pressed:bg-bd-amber aria-pressed:text-bd-bg-primary">
                    <Icon size={18} strokeWidth={1.6} aria-hidden />
                  </button>
                </Popover.Close>
              );
            })}
          </div>
          <p className="mt-2 text-xs leading-relaxed text-bd-text-nav">This preview keeps your icon until you reload the page.</p>
          {choice && (
            <Popover.Close className="mt-1 min-h-9 text-xs underline underline-offset-4" onClick={() => onChoose()}>
              Use default icon
            </Popover.Close>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
