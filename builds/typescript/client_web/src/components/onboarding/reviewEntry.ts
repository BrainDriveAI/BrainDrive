import { lazy } from "react";

// The standalone simulation has no gateway session. First run lives inside
// the authenticated client, with test billing restricted to isolated fixtures.
export const ReviewOnboarding = import.meta.env.DEV
  ? lazy(() => import("./OnboardingPreview"))
  : null;

export const ReviewNavigation = import.meta.env.DEV
  ? lazy(() => import("./PreviewNavigation"))
  : null;

export const ReviewStart = import.meta.env.DEV
  ? lazy(() => import("./IntegratedStart"))
  : null;
