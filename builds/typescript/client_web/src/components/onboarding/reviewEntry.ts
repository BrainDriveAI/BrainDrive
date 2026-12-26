import { lazy } from "react";

// Standalone review has no gateway session. The post-login path is local-only
// and uses the same isolated preview when the gateway reports setup is required.
export const ReviewOnboarding = import.meta.env.DEV
  ? lazy(() => import("./OnboardingPreview"))
  : null;
