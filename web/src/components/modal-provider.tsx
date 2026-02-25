import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
} from "react";

import { Modal } from "@/components/ui/modal";
import { Input } from "@/components/ui/input";

/* -------------------------------------------------------------------------- */
/*  Public API types                                                          */
/* -------------------------------------------------------------------------- */

export interface ConfirmOptions {
  title?: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  icon?: ReactNode;
}

export interface PromptOptions {
  title?: string;
  description?: string;
  defaultValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

export interface FormField {
  key: string;
  label: string;
  defaultValue?: string;
  placeholder?: string;
}

export interface FormPromptOptions {
  title?: string;
  description?: string;
  fields: FormField[];
  confirmLabel?: string;
  cancelLabel?: string;
}

export interface ChecklistItem {
  key: string;
  label: string;
  description?: string;
}

export interface ChecklistOptions {
  title?: string;
  description?: string;
  items: ChecklistItem[];
  /** Keys that should be checked initially. Defaults to all items. */
  defaultChecked?: string[];
  confirmLabel?: string;
  cancelLabel?: string;
}

export interface ModalApi {
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  prompt: (options: PromptOptions) => Promise<string | null>;
  formPrompt: (options: FormPromptOptions) => Promise<Record<string, string> | null>;
  /** Show a checklist dialog. Returns selected keys, or null if cancelled. */
  checklist: (options: ChecklistOptions) => Promise<string[] | null>;
}

/* -------------------------------------------------------------------------- */
/*  Context                                                                   */
/* -------------------------------------------------------------------------- */

const ModalContext = createContext<ModalApi | null>(null);

export function useModal(): ModalApi {
  const ctx = useContext(ModalContext);
  if (!ctx) throw new Error("useModal must be used inside <ModalProvider>");
  return ctx;
}

/* -------------------------------------------------------------------------- */
/*  Internal state                                                            */
/* -------------------------------------------------------------------------- */

type ModalState =
  | { kind: "closed" }
  | { kind: "confirm"; options: ConfirmOptions }
  | { kind: "prompt"; options: PromptOptions; value: string }
  | { kind: "form"; options: FormPromptOptions; values: Record<string, string> }
  | { kind: "checklist"; options: ChecklistOptions; checked: Set<string> };

/* -------------------------------------------------------------------------- */
/*  Provider                                                                  */
/* -------------------------------------------------------------------------- */

export function ModalProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<ModalState>({ kind: "closed" });

  // We keep the resolve callback in a ref so we can call it from event handlers
  const resolveRef = useRef<((result: unknown) => void) | null>(null);

  const close = useCallback((result: unknown) => {
    resolveRef.current?.(result);
    resolveRef.current = null;
    setState({ kind: "closed" });
  }, []);

  /* ---- imperative API ---- */

  const confirm = useCallback(
    (options: ConfirmOptions): Promise<boolean> =>
      new Promise((resolve) => {
        resolveRef.current = resolve as (r: unknown) => void;
        setState({ kind: "confirm", options });
      }),
    [],
  );

  const prompt = useCallback(
    (options: PromptOptions): Promise<string | null> =>
      new Promise((resolve) => {
        resolveRef.current = resolve as (r: unknown) => void;
        setState({
          kind: "prompt",
          options,
          value: options.defaultValue ?? "",
        });
      }),
    [],
  );

  const formPrompt = useCallback(
    (options: FormPromptOptions): Promise<Record<string, string> | null> =>
      new Promise((resolve) => {
        resolveRef.current = resolve as (r: unknown) => void;
        const initial: Record<string, string> = {};
        for (const f of options.fields) {
          initial[f.key] = f.defaultValue ?? "";
        }
        setState({ kind: "form", options, values: initial });
      }),
    [],
  );

  const checklist = useCallback(
    (options: ChecklistOptions): Promise<string[] | null> =>
      new Promise((resolve) => {
        resolveRef.current = resolve as (r: unknown) => void;
        const initial = new Set(
          options.defaultChecked ?? options.items.map((i) => i.key),
        );
        setState({ kind: "checklist", options, checked: initial });
      }),
    [],
  );

  const api: ModalApi = { confirm, prompt, formPrompt, checklist };

  /* ---- render helpers ---- */

  const isOpen = state.kind !== "closed";

  return (
    <ModalContext.Provider value={api}>
      {children}

      {/* confirm dialog */}
      {state.kind === "confirm" && (
        <Modal
          open={isOpen}
          onClose={() => close(false)}
          onConfirm={() => close(true)}
          title={state.options.title}
          description={state.options.description}
          confirmLabel={state.options.confirmLabel}
          cancelLabel={state.options.cancelLabel}
          destructive={state.options.destructive}
          icon={state.options.icon}
          variant="confirm"
        />
      )}

      {/* prompt dialog */}
      {state.kind === "prompt" && (
        <Modal
          open={isOpen}
          onClose={() => close(null)}
          onConfirm={() => close(state.value)}
          title={state.options.title}
          description={state.options.description}
          confirmLabel={state.options.confirmLabel}
          cancelLabel={state.options.cancelLabel}
          variant="prompt"
          promptValue={state.value}
          onPromptChange={(v) =>
            setState((prev) =>
              prev.kind === "prompt" ? { ...prev, value: v } : prev,
            )
          }
          promptPlaceholder={state.options.placeholder}
        />
      )}

      {/* form dialog */}
      {state.kind === "form" && (
        <Modal
          open={isOpen}
          onClose={() => close(null)}
          onConfirm={() => close(state.values)}
          title={state.options.title}
          description={state.options.description}
          confirmLabel={state.options.confirmLabel}
          cancelLabel={state.options.cancelLabel}
          variant="form"
        >
          <div className="flex flex-col gap-3">
            {state.options.fields.map((field, idx) => (
              <label key={field.key} className="flex flex-col gap-1.5">
                <span className="text-sm font-medium text-foreground">
                  {field.label}
                </span>
                <Input
                  autoFocus={idx === 0}
                  value={state.values[field.key] ?? ""}
                  onChange={(e) =>
                    setState((prev) =>
                      prev.kind === "form"
                        ? {
                            ...prev,
                            values: { ...prev.values, [field.key]: e.target.value },
                          }
                        : prev,
                    )
                  }
                  placeholder={field.placeholder}
                  className="bg-white"
                />
              </label>
            ))}
          </div>
        </Modal>
      )}

      {/* checklist dialog */}
      {state.kind === "checklist" && (
        <Modal
          open={isOpen}
          onClose={() => close(null)}
          onConfirm={() => close(Array.from(state.checked))}
          title={state.options.title}
          description={state.options.description}
          confirmLabel={state.options.confirmLabel}
          cancelLabel={state.options.cancelLabel}
          variant="form"
        >
          <div className="flex flex-col gap-1">
            <label className="flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground select-none cursor-pointer">
              <input
                type="checkbox"
                className="accent-primary h-3.5 w-3.5 cursor-pointer"
                checked={state.checked.size === state.options.items.length}
                ref={(el) => {
                  if (el) {
                    el.indeterminate =
                      state.checked.size > 0 &&
                      state.checked.size < state.options.items.length;
                  }
                }}
                onChange={() =>
                  setState((prev) => {
                    if (prev.kind !== "checklist") return prev;
                    const allChecked = prev.checked.size === prev.options.items.length;
                    return {
                      ...prev,
                      checked: allChecked
                        ? new Set<string>()
                        : new Set(prev.options.items.map((i) => i.key)),
                    };
                  })
                }
              />
              全选 ({state.checked.size}/{state.options.items.length})
            </label>

            <div className="max-h-72 overflow-y-auto border rounded-lg divide-y">
              {state.options.items.map((item) => (
                <label
                  key={item.key}
                  className="flex items-start gap-2.5 px-3 py-2 hover:bg-accent/50 transition-colors cursor-pointer select-none"
                >
                  <input
                    type="checkbox"
                    className="accent-primary h-4 w-4 mt-0.5 shrink-0 cursor-pointer"
                    checked={state.checked.has(item.key)}
                    onChange={() =>
                      setState((prev) => {
                        if (prev.kind !== "checklist") return prev;
                        const next = new Set(prev.checked);
                        if (next.has(item.key)) {
                          next.delete(item.key);
                        } else {
                          next.add(item.key);
                        }
                        return { ...prev, checked: next };
                      })
                    }
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-foreground leading-tight">
                      {item.label}
                    </div>
                    {item.description && (
                      <div className="text-xs text-muted-foreground mt-0.5 truncate">
                        {item.description}
                      </div>
                    )}
                  </div>
                </label>
              ))}
            </div>
          </div>
        </Modal>
      )}
    </ModalContext.Provider>
  );
}
