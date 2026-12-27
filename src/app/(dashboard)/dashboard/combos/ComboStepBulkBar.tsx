"use client";

import { useCallback, useMemo, useState } from "react";
import Button from "@/shared/components/Button";
import Select from "@/shared/components/Select";
import {
  duplicateStepsForAccount,
  isBulkModelStep,
  moveSelectedSteps,
  removeSelectedSteps,
  replaceStepsAccount,
  selectStepCluster,
  selectStepRange,
  type BulkResult,
  type BulkStep,
  type MoveTarget,
  type StepClusterKey,
} from "@/lib/combos/comboStepBulkOps";
import { pickDisplayValue } from "@/shared/utils/maskEmail";
import { hideExposedEmailLabel } from "./comboAccountLabel";
import { getI18nOrFallback } from "./comboPageHelpers";

interface SelectionState {
  steps: readonly unknown[];
  selected: number[];
  anchor: number | null;
}

const NO_SELECTION: number[] = [];

export interface ComboStepSelection {
  /** Selected indexes, ascending. */
  selected: number[];
  /** Last clicked step; the reference for "same provider/model/account". */
  anchor: number | null;
  /** `forSteps` is the array the indexes refer to (defaults to the current one). */
  set: (next: number[], nextAnchor: number | null, forSteps?: readonly unknown[]) => void;
  clear: () => void;
  toggle: (index: number, extendRange: boolean) => void;
}

/**
 * Step selection for the combo editor. The selection is bound to the identity of the step
 * array it was made on: any other edit (add, sort, weight, load of another combo) produces a
 * new array and so drops it, which keeps indexes from pointing at the wrong step.
 */
export function useComboStepSelection(steps: readonly unknown[]): ComboStepSelection {
  const [state, setState] = useState<SelectionState | null>(null);
  const live = state && state.steps === steps ? state : null;
  const selected = live?.selected ?? NO_SELECTION;
  const anchor = live?.anchor ?? null;

  const set = useCallback(
    (next: number[], nextAnchor: number | null, forSteps: readonly unknown[] = steps) =>
      setState({ steps: forSteps, selected: next, anchor: nextAnchor }),
    [steps]
  );
  const clear = useCallback(() => setState(null), []);
  const toggle = useCallback(
    (index: number, extendRange: boolean) => {
      if (extendRange && anchor !== null) {
        const merged = new Set([...selected, ...selectStepRange(anchor, index)]);
        set(
          [...merged].sort((a, b) => a - b),
          index
        );
      } else {
        set(
          selected.includes(index)
            ? selected.filter((i) => i !== index)
            : [...selected, index].sort((a, b) => a - b),
          index
        );
      }
    },
    [anchor, selected, set]
  );

  return { selected, anchor, set, clear, toggle };
}

type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string;

/** Per-row checkbox; `onClick` carries `shiftKey` for range selection (mouse and keyboard). */
export function ComboStepSelectBox({
  checked,
  label,
  onToggle,
}: {
  checked: boolean;
  label: string;
  onToggle: (extendRange: boolean) => void;
}) {
  return (
    <input
      type="checkbox"
      className="size-3.5 shrink-0 cursor-pointer accent-primary"
      checked={checked}
      readOnly
      aria-label={label}
      title={label}
      onClick={(e) => onToggle(e.shiftKey)}
    />
  );
}

interface ProviderOption {
  providerId: string;
  alias?: string;
  prefix?: string | null;
  connections?: Array<{ id: string; label?: string }>;
}

type AccountMode = "duplicate" | "replace";

interface Props {
  steps: BulkStep[];
  selection: ComboStepSelection;
  providers: ProviderOption[];
  emailsVisible: boolean;
  /** Receives the edited step array (the editor's `setModels`). */
  onChange: (steps: BulkStep[]) => void;
  /** The combos-namespace translator; keys fall back to English when missing. */
  t: unknown;
}

export default function ComboStepBulkBar({
  steps,
  selection,
  providers,
  emailsVisible,
  onChange,
  t,
}: Props) {
  const tr: Translate = (key, fallback, values) => getI18nOrFallback(t, key, fallback, values);
  const [mode, setMode] = useState<AccountMode | null>(null);
  const [accountId, setAccountId] = useState("");
  const [notice, setNotice] = useState("");
  const { selected } = selection;

  // The account actions need every selected step to be a model step of one provider.
  const provider = useMemo(() => {
    let found: ProviderOption | null = null;
    for (const index of selected) {
      const step = steps[index];
      if (!step || !isBulkModelStep(step)) return null;
      const identifier = step.providerId || String(step.model ?? "").split("/")[0];
      const match = providers.find(
        (p) => p.providerId === identifier || p.alias === identifier || p.prefix === identifier
      );
      if (!match || (found && found.providerId !== match.providerId)) return null;
      found = match;
    }
    return found;
  }, [providers, selected, steps]);

  const accountOptions = useMemo(
    () =>
      (provider?.connections ?? []).map((connection) => {
        const raw = connection.label?.trim() ?? "";
        const shown = raw ? pickDisplayValue([raw], emailsVisible, connection.id) : null;
        return {
          value: connection.id,
          label: hideExposedEmailLabel(raw, shown, emailsVisible) || connection.id,
          raw,
        };
      }),
    [emailsVisible, provider]
  );

  const finish = (result: BulkResult<BulkStep>, message = "") => {
    onChange(result.steps);
    selection.set(result.selected, result.selected[0] ?? null, result.steps);
    setNotice(message);
  };
  const move = (target: MoveTarget) => finish(moveSelectedSteps(steps, selected, target));
  const selectCluster = (by: StepClusterKey) => {
    const anchor = selection.anchor ?? selected[0];
    if (anchor === undefined) return;
    selection.set(selectStepCluster(steps, anchor, by), anchor);
    setNotice("");
  };
  const applyAccount = () => {
    const account = accountOptions.find((option) => option.value === accountId);
    if (!account || !mode) return;
    const target = { connectionId: account.value, ...(account.raw ? { label: account.raw } : {}) };
    if (mode === "duplicate") {
      const result = duplicateStepsForAccount(steps, selected, target, () =>
        globalThis.crypto.randomUUID()
      );
      finish(
        result,
        tr(
          "bulkDuplicateResult",
          `Added ${result.added}, skipped ${result.skipped} already covered.`,
          {
            added: result.added,
            skipped: result.skipped,
          }
        )
      );
    } else {
      const result = replaceStepsAccount(steps, selected, target);
      finish(
        result,
        result.removedDuplicates > 0
          ? tr("bulkReplaceResult", `Removed ${result.removedDuplicates} duplicate step(s).`, {
              count: result.removedDuplicates,
            })
          : ""
      );
    }
    setMode(null);
    setAccountId("");
  };

  if (selected.length === 0) return null;

  const accountsEnabled = provider !== null;
  const small = { size: "2xs", variant: "outline" } as const;

  return (
    <div
      role="toolbar"
      aria-label={tr("bulkToolbar", "Bulk actions for selected steps")}
      className="mb-2 flex flex-col gap-1.5 rounded-md border border-primary/30 bg-primary/5 px-2 py-1.5"
      data-testid="combo-step-bulk-bar"
    >
      <div className="flex flex-wrap items-center gap-1">
        <span className="mr-1 text-xs font-medium text-text-main">
          {tr("bulkSelectedCount", `${selected.length} selected`, { count: selected.length })}
        </span>
        <Button {...small} onClick={() => selectCluster("provider")}>
          {tr("bulkSameProvider", "Same provider")}
        </Button>
        <Button {...small} onClick={() => selectCluster("model")}>
          {tr("bulkSameModel", "Same model")}
        </Button>
        <Button {...small} onClick={() => selectCluster("account")}>
          {tr("bulkSameAccount", "Same account")}
        </Button>
        <Button {...small} variant="ghost" onClick={selection.clear}>
          {tr("bulkClear", "Clear selection")}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <Button {...small} onClick={() => move("top")}>
          {tr("bulkMoveTop", "Move to top")}
        </Button>
        <Button {...small} onClick={() => move("bottom")}>
          {tr("bulkMoveBottom", "Move to bottom")}
        </Button>
        <Button {...small} onClick={() => move("up")}>
          {tr("bulkMoveUp", "Move up")}
        </Button>
        <Button {...small} onClick={() => move("down")}>
          {tr("bulkMoveDown", "Move down")}
        </Button>
        <Button
          {...small}
          disabled={!accountsEnabled}
          aria-expanded={mode === "duplicate"}
          onClick={() => setMode(mode === "duplicate" ? null : "duplicate")}
        >
          {tr("bulkDuplicateForAccount", "Duplicate for account…")}
        </Button>
        <Button
          {...small}
          disabled={!accountsEnabled}
          aria-expanded={mode === "replace"}
          onClick={() => setMode(mode === "replace" ? null : "replace")}
        >
          {tr("bulkChangeAccount", "Change account…")}
        </Button>
        <Button
          {...small}
          variant="danger"
          onClick={() => finish(removeSelectedSteps(steps, selected))}
        >
          {tr("bulkRemove", "Remove")}
        </Button>
      </div>
      {!accountsEnabled && (
        <p className="text-3xs text-text-muted">
          {tr("bulkAccountsDisabledHint", "Account actions need model steps of a single provider.")}
        </p>
      )}
      {accountsEnabled && mode && (
        <div className="flex flex-wrap items-end gap-1.5">
          <Select
            className="min-w-[14rem]"
            label={tr("bulkAccountLabel", "Account")}
            placeholder={
              accountOptions.length > 0
                ? tr("bulkSelectAccount", "Select an account")
                : tr("bulkNoAccounts", "This provider has no accounts")
            }
            options={accountOptions.map(({ value, label }) => ({ value, label }))}
            value={accountId}
            onChange={(e) => setAccountId(e.target.value)}
          />
          <Button size="sm" disabled={!accountId} onClick={applyAccount}>
            {tr("bulkApply", "Apply")}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setMode(null)}>
            {tr("bulkCancel", "Cancel")}
          </Button>
        </div>
      )}
      {notice && (
        <p role="status" className="text-3xs text-text-muted">
          {notice}
        </p>
      )}
    </div>
  );
}
