import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";

import { Button, type ButtonProps } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type FeedbackState = "idle" | "loading" | "success" | "error";

interface ActionFeedbackButtonProps extends Omit<ButtonProps, "onClick"> {
  onAction: (event: MouseEvent<HTMLButtonElement>) => Promise<unknown> | unknown;
  idleLabel?: ReactNode;
  loadingLabel?: ReactNode;
  successLabel?: ReactNode;
  errorLabel?: ReactNode;
  settleMs?: number;
}

export function ActionFeedbackButton({
  onAction,
  idleLabel,
  loadingLabel,
  successLabel,
  errorLabel,
  settleMs = 1100,
  className,
  disabled,
  children,
  ...props
}: ActionFeedbackButtonProps) {
  const [state, setState] = useState<FeedbackState>("idle");
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const scheduleReset = () => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      setState("idle");
      timerRef.current = null;
    }, settleMs);
  };

  const handleClick = async (event: MouseEvent<HTMLButtonElement>) => {
    if (disabled || state === "loading") {
      return;
    }

    setState("loading");
    let shouldReset = true;
    try {
      const result = await onAction(event);
      if (result === false) {
        shouldReset = false;
        setState("idle");
        return;
      }
      setState("success");
    } catch {
      setState("error");
    } finally {
      if (shouldReset) {
        scheduleReset();
      }
    }
  };

  const label = (() => {
    if (state === "loading") {
      return loadingLabel ?? idleLabel ?? children;
    }
    if (state === "success") {
      return successLabel ?? idleLabel ?? children;
    }
    if (state === "error") {
      return errorLabel ?? idleLabel ?? children;
    }
    return idleLabel ?? children;
  })();

  return (
    <Button
      {...props}
      disabled={disabled || state === "loading"}
      onClick={(event) => {
        void handleClick(event);
      }}
      aria-busy={state === "loading"}
      className={cn(
        "transition-all duration-200",
        state === "success" && "border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100",
        state === "error" && "border-red-300 bg-red-50 text-red-800 hover:bg-red-100",
        className
      )}
    >
      {state === "loading" ? <Loader2 className="size-4 animate-spin" /> : null}
      {state === "success" ? <CheckCircle2 className="size-4" /> : null}
      {state === "error" ? <AlertCircle className="size-4" /> : null}
      <span>{label}</span>
    </Button>
  );
}
