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

export interface ModalApi {
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  prompt: (options: PromptOptions) => Promise<string | null>;
  formPrompt: (options: FormPromptOptions) => Promise<Record<string, string> | null>;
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
  | { kind: "form"; options: FormPromptOptions; values: Record<string, string> };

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

  const api: ModalApi = { confirm, prompt, formPrompt };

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
    </ModalContext.Provider>
  );
}
