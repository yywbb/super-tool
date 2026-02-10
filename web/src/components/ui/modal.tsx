import { type ReactNode, useCallback, useEffect, useRef } from "react";
import { AlertTriangle, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/* -------------------------------------------------------------------------- */
/*  Types                                                                     */
/* -------------------------------------------------------------------------- */

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  description?: string;
  icon?: ReactNode;
  /** "confirm" renders OK/Cancel, "prompt" adds an input, "form" renders custom children */
  variant?: "confirm" | "prompt" | "form";
  /** Use destructive-red styling for confirm button */
  destructive?: boolean;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm?: () => void;
  /** For prompt variant – controlled value */
  promptValue?: string;
  onPromptChange?: (value: string) => void;
  promptPlaceholder?: string;
  /** For form variant – arbitrary body content */
  children?: ReactNode;
}

/* -------------------------------------------------------------------------- */
/*  Component                                                                 */
/* -------------------------------------------------------------------------- */

export function Modal({
  open,
  onClose,
  title,
  description,
  icon,
  variant = "confirm",
  destructive = false,
  confirmLabel = "确认",
  cancelLabel = "取消",
  onConfirm,
  promptValue,
  onPromptChange,
  promptPlaceholder,
  children,
}: ModalProps) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const confirmBtnRef = useRef<HTMLButtonElement>(null);

  /* ---- focus management ---- */
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      if (variant === "prompt" && inputRef.current) {
        inputRef.current.focus();
        inputRef.current.select();
      } else if (confirmBtnRef.current) {
        confirmBtnRef.current.focus();
      }
    }, 80);
    return () => clearTimeout(timer);
  }, [open, variant]);

  /* ---- keyboard ---- */
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [open, onClose]);

  const handleOverlayClick = useCallback(
    (e: React.MouseEvent) => {
      if (e.target === overlayRef.current) onClose();
    },
    [onClose],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter" && variant === "prompt") {
        e.preventDefault();
        onConfirm?.();
      }
    },
    [onConfirm, variant],
  );

  if (!open) return null;

  const defaultIcon = destructive ? (
    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-red-50 text-destructive">
      <AlertTriangle className="h-5 w-5" />
    </div>
  ) : null;

  return (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-[100] flex items-center justify-center p-4"
      onClick={handleOverlayClick}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      {/* backdrop */}
      <div className="absolute inset-0 bg-black/25 backdrop-blur-sm animate-in fade-in-0 duration-200" />

      {/* card */}
      <div
        className={cn(
          "relative z-10 w-full max-w-md overflow-hidden rounded-2xl border bg-white/95 shadow-2xl backdrop-blur-md",
          "animate-in fade-in-0 zoom-in-95 slide-in-from-bottom-3 duration-200",
        )}
        onKeyDown={handleKeyDown}
      >
        {/* header */}
        <div className="flex items-start gap-3 px-6 pt-6 pb-2">
          {icon ?? defaultIcon}
          <div className="min-w-0 flex-1">
            {title && (
              <h3 className="text-base font-semibold text-foreground leading-tight">
                {title}
              </h3>
            )}
            {description && (
              <p className="mt-1 text-sm text-muted-foreground leading-relaxed whitespace-pre-line">
                {description}
              </p>
            )}
          </div>
          <button
            type="button"
            className="shrink-0 rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
            onClick={onClose}
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* body */}
        {variant === "prompt" && (
          <div className="px-6 pt-2 pb-1">
            <Input
              ref={inputRef}
              value={promptValue ?? ""}
              onChange={(e) => onPromptChange?.(e.target.value)}
              placeholder={promptPlaceholder}
              className="bg-white"
            />
          </div>
        )}

        {variant === "form" && children && (
          <div className="px-6 pt-2 pb-1">{children}</div>
        )}

        {/* footer */}
        <div className="flex justify-end gap-2 px-6 pt-4 pb-5">
          <Button variant="outline" size="sm" onClick={onClose} className="cursor-pointer">
            {cancelLabel}
          </Button>
          <Button
            ref={confirmBtnRef}
            variant={destructive ? "destructive" : "default"}
            size="sm"
            onClick={onConfirm}
            className="cursor-pointer"
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
