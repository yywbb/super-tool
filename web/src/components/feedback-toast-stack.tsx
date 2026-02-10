import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type FeedbackToastTone = "success" | "error" | "info";

export interface FeedbackToastItem {
  id: number;
  text: string;
  tone: FeedbackToastTone;
}

interface FeedbackToastStackProps {
  items: FeedbackToastItem[];
  onClose: (id: number) => void;
}

export function FeedbackToastStack({ items, onClose }: FeedbackToastStackProps) {
  if (items.length === 0) {
    return null;
  }

  return (
    <aside className="pointer-events-none fixed right-3 top-16 z-[70] flex w-[min(360px,calc(100vw-1.5rem))] flex-col gap-2 md:right-4 md:top-20">
      {items.map((item) => (
        <article
          key={item.id}
          className={cn(
            "pointer-events-auto flex items-start gap-2 rounded-lg border bg-white/95 p-3 shadow-xl backdrop-blur animate-in fade-in-0 slide-in-from-top-1",
            item.tone === "success" && "border-emerald-200 text-emerald-900",
            item.tone === "error" && "border-red-200 text-red-900",
            item.tone === "info" && "border-cyan-200 text-cyan-900"
          )}
          role="status"
          aria-live="polite"
        >
          {item.tone === "success" ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : null}
          {item.tone === "error" ? <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> : null}
          {item.tone === "info" ? <Info className="mt-0.5 h-4 w-4 shrink-0" /> : null}
          <p className="min-w-0 flex-1 break-words text-sm">{item.text}</p>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="h-6 w-6 shrink-0 rounded-md p-0 text-current/70 hover:text-current"
            onClick={() => onClose(item.id)}
            aria-label="关闭提示"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </article>
      ))}
    </aside>
  );
}

