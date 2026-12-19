import QuickSetupStep from "./components/QuickSetupStep";
import ReadyStep from "./components/ReadyStep";
import type { OnboardingStepDefinition } from "./types";

export const ONBOARDING_STEPS: OnboardingStepDefinition[] = [
  {
    component: QuickSetupStep,
    icon: "i-lucide:sliders-horizontal",
    id: "quickSetup",
  },
  {
    component: ReadyStep,
    icon: "i-lucide:rocket",
    id: "ready",
  },
];
