import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { FC, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import KlipKitLogo from "@/components/KlipKitLogo";
import LanguageSwitcher from "@/components/LanguageSwitcher";
import { cn } from "@/utils/cn";
import { isMac } from "@/utils/is";
import type { OnboardingStepDefinition } from "../types";

interface OnboardingShellProps {
  actions: ReactNode;
  activeIndex: number;
  activeStepId: string;
  children: ReactNode;
  direction: 1 | -1;
  onStepSelect?: (index: number) => void | Promise<void>;
  steps: OnboardingStepDefinition[];
}

const OnboardingShell: FC<OnboardingShellProps> = (props) => {
  const {
    actions,
    activeIndex,
    activeStepId,
    children,
    direction,
    onStepSelect,
    steps,
  } = props;
  const { t } = useTranslation("onboarding");
  const shouldReduceMotion = useReducedMotion();
  const reduceMotion = shouldReduceMotion === true;

  const contentVariants = reduceMotion
    ? {
        animate: { opacity: 1, scale: 1, x: 0 },
        exit: { opacity: 0, scale: 1, x: 0 },
        initial: { opacity: 0, scale: 1, x: 0 },
      }
    : {
        animate: { opacity: 1, scale: 1, x: 0 },
        exit: { opacity: 0, scale: 0.99, x: direction > 0 ? -24 : 24 },
        initial: { opacity: 0, scale: 0.99, x: direction > 0 ? 24 : -24 },
      };

  return (
    <main
      className={cn("h-screen overflow-hidden text-ant-text", {
        "bg-ant-container": !isMac,
        "bg-transparent": isMac,
      })}
    >
      <section
        className={cn(
          "relative flex h-full min-h-0 flex-col overflow-hidden bg-ant-layout",
          {
            "rounded-4": isMac,
          },
        )}
      >
        <header
          className="relative z-2 flex shrink-0 items-center justify-between gap-4 border-ant-border-secondary border-b bg-ant-container px-8 py-4"
          data-tauri-drag-region
        >
          <div className="flex shrink-0 items-center gap-2.5">
            <KlipKitLogo size={28} />
            <div className="flex flex-col">
              <span className="font-semibold text-ant-text text-sm leading-tight">
                KlipKit
              </span>
              <span className="text-[11px] text-ant-tertiary leading-tight">
                {t("shell.subtitle")}
              </span>
            </div>
          </div>

          <nav
            aria-label={t("shell.stepsLabel")}
            className="flex items-center gap-2"
          >
            {steps.map((step, index) => {
              const isCurrent = index === activeIndex;
              const isDone = index < activeIndex;
              return (
                <div className="flex items-center gap-2" key={step.id}>
                  {index > 0 ? (
                    <span
                      aria-hidden="true"
                      className={cn(
                        "h-px w-6 transition-colors",
                        index <= activeIndex
                          ? "bg-ant-primary"
                          : "bg-ant-border-secondary",
                      )}
                    />
                  ) : null}
                  <button
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1 font-medium text-xs transition-colors",
                      isCurrent
                        ? "border-ant-primary bg-ant-primary text-ant-light-solid shadow-xs"
                        : isDone
                          ? "border-ant-primary/30 bg-ant-primary-bg text-ant-primary hover:border-ant-primary/60"
                          : "border-ant-border-secondary bg-ant-fill-quaternary text-ant-secondary hover:border-ant-primary/40 hover:text-ant-text",
                    )}
                    onClick={() => {
                      void onStepSelect?.(index);
                    }}
                    type="button"
                  >
                    <span
                      className={cn(
                        "inline-flex size-4 items-center justify-center rounded-full font-semibold text-[11px]",
                        isCurrent
                          ? "bg-ant-light-solid/20 text-ant-light-solid"
                          : isDone
                            ? "bg-ant-primary text-ant-light-solid"
                            : "bg-ant-fill-secondary text-ant-secondary",
                      )}
                    >
                      {isDone ? (
                        <i aria-hidden="true" className="i-lucide:check" />
                      ) : (
                        index + 1
                      )}
                    </span>
                    <span>{t(`steps.${step.id}`)}</span>
                  </button>
                </div>
              );
            })}
          </nav>

          <LanguageSwitcher />
        </header>

        <div className="relative z-1 flex min-h-0 flex-1 flex-col overflow-hidden px-8 pt-6 pb-20">
          <AnimatePresence initial={false} mode="wait">
            <motion.div
              animate={contentVariants.animate}
              className="flex min-h-0 flex-1 flex-col"
              exit={contentVariants.exit}
              initial={contentVariants.initial}
              key={activeStepId}
              transition={
                reduceMotion
                  ? {
                      duration: 0.14,
                      ease: "linear",
                    }
                  : {
                      duration: 0.28,
                      ease: [0.22, 1, 0.36, 1],
                    }
              }
            >
              {children}
            </motion.div>
          </AnimatePresence>
        </div>

        {actions}
      </section>
    </main>
  );
};

export default OnboardingShell;
