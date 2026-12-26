import { lazy } from "react";

// The service simulation has no gateway session. The integrated path lives
// inside the authenticated local client and never mounts that simulation.
export const ReviewOnboarding = import.meta.env.DEV
  ? lazy(() => import("./OnboardingPreview"))
  : null;

export const ReviewNavigation = import.meta.env.DEV
  ? lazy(() => import("./PreviewNavigation"))
  : null;

export const ReviewStart = import.meta.env.DEV
  ? lazy(() => import("./IntegratedStart"))
  : null;
