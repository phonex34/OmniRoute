"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import Button from "@/shared/components/Button";
import Checkbox from "@/shared/components/Checkbox";
import Modal from "@/shared/components/Modal";
import Select from "@/shared/components/Select";
import { Spinner } from "@/shared/components/Loading";
import {
  countPinnedSteps,
  placementAfterStep,
  planAccountPlacement,
  type ComboPlacementPlan,
  type PlannableCombo,
} from "@/lib/combos/addAccountToCombos";
import {
  duplicateStepsForAccount,
  isBulkModelStep,
  type BulkStep,
} from "@/lib/combos/comboStepBulkOps";
import { resolveServerErrorMessage } from "@/lib/api/serverErrorMessage";
import { QUOTA_MODEL_PREFIX } from "@/lib/quota/quotaModelNaming";
import useEmailPrivacyStore from "@/store/emailPrivacyStore";
import { pickDisplayValue } from "@/shared/utils/maskEmail";
import { hideExposedEmailLabel } from "./comboAccountLabel";
import { getI18nOrFallback } from "./comboPageHelpers";

interface ConnectionOption {
  id: string;
  label?: string;
}

interface ProviderOption {
  providerId: string;
  displayName?: string;
  connections?: ConnectionOption[];
}

interface ComboRecord extends PlannableCombo {
  isHidden?: boolean;
  strategy?: string;
}

interface SavedCombo {
  name: string;
  added: number;
}

interface FailedCombo {
  name: string;
  message: string;
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
  /** Preselects (and locks) the account to add. */
  initialConnectionId?: string;
  /** Called once the combo list changed, so the host can re-read it. */
  onApplied?: () => void;
}

/** A failed request whose message is safe to show to the user. */
class RequestError extends Error {}

/**
 * Combos the combos page lists and lets the user edit: it drops `isHidden` ones, which includes
 * the quota-pool (`qtSd/`) combos that the update route refuses with 409.
 */
function isUserEditable(combo: ComboRecord): boolean {
  return (
    combo.isHidden !== true &&
    !combo.name.startsWith(QUOTA_MODEL_PREFIX) &&
    combo.strategy !== "quota-share"
  );
}

async function readError(res: Response, fallback: string): Promise<string> {
  const body: unknown = await res.json().catch(() => null);
  const direct =
    body && typeof body === "object" && "error" in body && typeof body.error === "string"
      ? body.error
      : fallback;
  return resolveServerErrorMessage(body, direct);
}

export default function AddAccountToCombosModal({
  isOpen,
  onClose,
  initialConnectionId,
  onApplied,
}: Props) {
  const t = useTranslations("combos");
  const tr = (key: string, fallback: string, values?: Record<string, unknown>) =>
    getI18nOrFallback(t, key, fallback, values);
  const emailsVisible = useEmailPrivacyStore((s) => s.emailsVisible);

  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [combos, setCombos] = useState<ComboRecord[]>([]);
  const [providers, setProviders] = useState<ProviderOption[]>([]);
  const [providerChoice, setProviderChoice] = useState("");
  const [connectionChoice, setConnectionChoice] = useState("");
  const [templateChoice, setTemplateChoice] = useState("");
  const [unchecked, setUnchecked] = useState<ReadonlySet<string>>(new Set());
  const [applying, setApplying] = useState(false);
  const [saved, setSaved] = useState<SavedCombo[]>([]);
  const [failed, setFailed] = useState<FailedCombo | null>(null);

  const load = useCallback(async (resetChoices: boolean) => {
    setLoading(true);
    setLoadError(false);
    if (resetChoices) {
      setProviderChoice("");
      setConnectionChoice("");
      setTemplateChoice("");
      setSaved([]);
      setFailed(null);
    }
    setUnchecked(new Set());
    try {
      const [combosRes, optionsRes] = await Promise.all([
        fetch("/api/combos"),
        fetch("/api/combos/builder/options"),
      ]);
      if (!combosRes.ok || !optionsRes.ok) throw new RequestError("load");
      const combosData = await combosRes.json();
      const optionsData = await optionsRes.json();
      setCombos(Array.isArray(combosData.combos) ? combosData.combos : []);
      setProviders(Array.isArray(optionsData.providers) ? optionsData.providers : []);
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    // Async continuation — see react-hooks/set-state-in-effect.
    void (async () => {
      await load(true);
    })();
  }, [isOpen, load]);

  const editableCombos = useMemo(() => combos.filter(isUserEditable), [combos]);
  const providersWithAccounts = useMemo(
    () => providers.filter((entry) => (entry.connections?.length ?? 0) > 0),
    [providers]
  );

  const lockedProvider = initialConnectionId
    ? providersWithAccounts.find((entry) =>
        entry.connections?.some((connection) => connection.id === initialConnectionId)
      )
    : undefined;
  const provider = initialConnectionId
    ? lockedProvider
    : providersWithAccounts.find((entry) => entry.providerId === providerChoice);
  const connectionId = initialConnectionId ?? connectionChoice;
  const targetConnection = provider?.connections?.find((c) => c.id === connectionId);
  const accountNotFound = !loading && !loadError && !!initialConnectionId && !lockedProvider;

  const accountOptions = useMemo(
    () =>
      (provider?.connections ?? []).map((connection) => {
        const raw = connection.label?.trim() ?? "";
        const shown = raw ? pickDisplayValue([raw], emailsVisible, connection.id) : null;
        return {
          value: connection.id,
          label: hideExposedEmailLabel(raw, shown, emailsVisible) || connection.id,
        };
      }),
    [emailsVisible, provider]
  );

  // Accounts of the same provider that are pinned somewhere, most used first.
  const pinCounts = useMemo(() => countPinnedSteps(editableCombos), [editableCombos]);
  const templateOptions = useMemo(
    () =>
      (provider?.connections ?? [])
        .filter((connection) => connection.id !== connectionId)
        .map((connection) => ({ id: connection.id, count: pinCounts.get(connection.id) ?? 0 }))
        .filter((entry) => entry.count > 0)
        .sort((a, b) => b.count - a.count),
    [connectionId, pinCounts, provider]
  );
  const templateId = templateOptions.some((entry) => entry.id === templateChoice)
    ? templateChoice
    : (templateOptions[0]?.id ?? "");

  const plan = useMemo(
    () =>
      templateId && connectionId
        ? planAccountPlacement(editableCombos, templateId, connectionId)
        : [],
    [connectionId, editableCombos, templateId]
  );
  const comboById = useMemo(
    () => new Map(editableCombos.map((combo) => [combo.id, combo])),
    [editableCombos]
  );

  const lineKey = (comboId: string, stepIndex: number) => `${comboId}:${stepIndex}`;
  const checkedIndexes = (entry: ComboPlacementPlan) =>
    entry.candidates
      .filter((c) => !c.covered && !unchecked.has(lineKey(entry.comboId, c.stepIndex)))
      .map((c) => c.stepIndex);

  const selectedSteps = plan.reduce((sum, entry) => sum + checkedIndexes(entry).length, 0);
  const selectedCombos = plan.filter((entry) => checkedIndexes(entry).length > 0).length;

  const resetPreview = () => setUnchecked(new Set());
  const toggleLines = (keys: string[], checked: boolean) =>
    setUnchecked((prev) => {
      const next = new Set(prev);
      for (const key of keys) {
        if (checked) next.delete(key);
        else next.add(key);
      }
      return next;
    });

  const apply = async () => {
    if (!targetConnection || !templateId || selectedSteps === 0) return;
    const rawLabel = targetConnection.label?.trim() ?? "";
    const account = { connectionId, ...(rawLabel ? { label: rawLabel } : {}) };
    setApplying(true);
    setSaved([]);
    setFailed(null);
    const done: SavedCombo[] = [];
    let failure: FailedCombo | null = null;

    for (const entry of plan) {
      const picked = checkedIndexes(entry);
      if (picked.length === 0) continue;
      const models = new Set(
        entry.candidates.filter((c) => picked.includes(c.stepIndex)).map((c) => c.model)
      );
      try {
        // Start from the combo as it is stored now, not as it was when the dialog opened.
        const readRes = await fetch(`/api/combos/${entry.comboId}`);
        if (!readRes.ok) {
          throw new RequestError(await readError(readRes, "Could not read the combo."));
        }
        const fresh: { models?: unknown } | null = await readRes.json().catch(() => null);
        const steps = Array.isArray(fresh?.models) ? (fresh.models as BulkStep[]) : [];
        const sourceIndexes: number[] = [];
        const seen = new Set<string>();
        steps.forEach((step, index) => {
          if (!isBulkModelStep(step) || step.connectionId !== templateId) return;
          const model = String(step.model);
          if (!models.has(model) || seen.has(model)) return;
          seen.add(model);
          sourceIndexes.push(index);
        });
        const result = duplicateStepsForAccount(steps, sourceIndexes, account, () =>
          globalThis.crypto.randomUUID()
        );
        if (result.added > 0) {
          const saveRes = await fetch(`/api/combos/${entry.comboId}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ models: result.steps }),
          });
          if (!saveRes.ok) {
            throw new RequestError(await readError(saveRes, "Could not save the combo."));
          }
        }
        done.push({ name: entry.comboName, added: result.added });
      } catch (error) {
        failure = {
          name: entry.comboName,
          message: error instanceof RequestError ? error.message : "Network error.",
        };
        break;
      }
    }

    setSaved(done);
    setFailed(failure);
    setApplying(false);
    if (done.some((entry) => entry.added > 0)) onApplied?.();
    if (!failure) {
      onClose();
    } else {
      // The stored combos changed: refresh the preview so "already there" is right.
      await load(false);
    }
  };

  const small = { size: "sm" } as const;
  const summary = tr(
    "addAccountSummary",
    `${selectedSteps} ${selectedSteps === 1 ? "step" : "steps"} in ${selectedCombos} ${
      selectedCombos === 1 ? "combo" : "combos"
    }`,
    { steps: selectedSteps, combos: selectedCombos }
  );
  const accountLabel = (id: string) => accountOptions.find((o) => o.value === id)?.label ?? id;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={tr("addAccountTitle", "Add account to combos")}
      size="lg"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span role="status" className="text-xs text-text-muted">
            {!loading && !loadError && plan.length > 0 ? summary : ""}
          </span>
          <div className="flex gap-2">
            <Button {...small} variant="ghost" onClick={onClose} disabled={applying}>
              {tr("addAccountCancel", "Cancel")}
            </Button>
            <Button
              {...small}
              loading={applying}
              disabled={selectedSteps === 0 || loading || applying}
              onClick={() => void apply()}
            >
              {tr("addAccountApply", "Add to combos")}
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-4 text-sm">
        {loading ? (
          <div className="flex items-center gap-2 text-text-muted" role="status">
            <Spinner size="sm" decorative />
            {tr("addAccountLoading", "Loading combos and accounts…")}
          </div>
        ) : loadError ? (
          <div className="flex flex-col items-start gap-2" role="alert">
            <p className="text-error">
              {tr("addAccountLoadError", "Could not load combos and accounts.")}
            </p>
            <Button {...small} variant="outline" onClick={() => void load(false)}>
              {tr("addAccountRetry", "Retry")}
            </Button>
          </div>
        ) : accountNotFound ? (
          <p className="text-error" role="alert">
            {tr("addAccountAccountNotFound", "This account was not found.")}
          </p>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <Select
                label={tr("addAccountProviderLabel", "Provider")}
                placeholder={tr("addAccountProviderPlaceholder", "Select a provider")}
                options={providersWithAccounts.map((entry) => ({
                  value: entry.providerId,
                  label: entry.displayName || entry.providerId,
                }))}
                value={provider?.providerId ?? ""}
                disabled={!!initialConnectionId || applying}
                onChange={(e) => {
                  setProviderChoice(e.target.value);
                  setConnectionChoice("");
                  setTemplateChoice("");
                  resetPreview();
                }}
              />
              <Select
                label={tr("addAccountAccountLabel", "Account to add")}
                placeholder={tr("addAccountAccountPlaceholder", "Select an account")}
                options={accountOptions}
                value={connectionId}
                disabled={!!initialConnectionId || !provider || applying}
                onChange={(e) => {
                  setConnectionChoice(e.target.value);
                  setTemplateChoice("");
                  resetPreview();
                }}
              />
            </div>

            {connectionId && templateOptions.length === 0 && (
              <p className="text-text-muted" role="status">
                {tr(
                  "addAccountNoTemplate",
                  "No other account of this provider is pinned in a combo, so there is nothing to copy from."
                )}
              </p>
            )}

            {connectionId && templateOptions.length > 0 && (
              <Select
                label={tr("addAccountTemplateLabel", "Copy placement from")}
                options={templateOptions.map((entry) => ({
                  value: entry.id,
                  label: tr(
                    "addAccountTemplateOption",
                    `${accountLabel(entry.id)} (${entry.count} ${entry.count === 1 ? "step" : "steps"})`,
                    { account: accountLabel(entry.id), count: entry.count }
                  ),
                }))}
                value={templateId}
                disabled={applying}
                onChange={(e) => {
                  setTemplateChoice(e.target.value);
                  resetPreview();
                }}
              />
            )}

            {plan.length > 0 && (
              <div className="flex flex-col gap-2">
                <h3 className="ci-heading" data-size="xs">
                  {tr("addAccountPreviewHeading", "Steps to add")}
                </h3>
                <div className="flex max-h-[40vh] flex-col gap-2 overflow-y-auto pr-1">
                  {plan.map((entry) => {
                    const open = entry.candidates.filter((c) => !c.covered);
                    const checked = checkedIndexes(entry).length;
                    const steps = (comboById.get(entry.comboId)?.models ?? []) as BulkStep[];
                    return (
                      <div
                        key={entry.comboId}
                        role="group"
                        aria-label={entry.comboName}
                        className="rounded-md border border-border px-3 py-2"
                      >
                        <Checkbox
                          label={<span className="font-medium">{entry.comboName}</span>}
                          checked={open.length > 0 && checked === open.length}
                          indeterminate={checked > 0 && checked < open.length}
                          disabled={open.length === 0 || applying}
                          aria-label={tr(
                            "addAccountComboToggle",
                            `Select all steps of ${entry.comboName}`,
                            { name: entry.comboName }
                          )}
                          onChange={(e) =>
                            toggleLines(
                              open.map((c) => lineKey(entry.comboId, c.stepIndex)),
                              e.target.checked
                            )
                          }
                        />
                        <div className="mt-1 flex flex-col gap-1 ps-6">
                          {entry.candidates.map((candidate) => {
                            const key = lineKey(entry.comboId, candidate.stepIndex);
                            const after = placementAfterStep(steps, candidate.stepIndex);
                            const landing = candidate.covered
                              ? tr("addAccountCovered", "Already there")
                              : tr("addAccountLanding", `After step ${after}`, { step: after });
                            return (
                              <Checkbox
                                key={key}
                                checked={!candidate.covered && !unchecked.has(key)}
                                disabled={candidate.covered || applying}
                                label={
                                  <span className="flex flex-wrap items-baseline gap-x-2">
                                    <span className="font-mono text-xs">{candidate.model}</span>
                                    <span className="text-3xs text-text-muted">{landing}</span>
                                  </span>
                                }
                                onChange={(e) => toggleLines([key], e.target.checked)}
                              />
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        )}

        {(saved.length > 0 || failed) && (
          <div className="flex flex-col gap-1" role={failed ? "alert" : "status"}>
            {saved.length > 0 && (
              <>
                <p className="font-medium text-text-main">
                  {tr("addAccountSavedHeading", "Saved:")}
                </p>
                <ul className="list-disc ps-5 text-text-muted">
                  {saved.map((entry) => (
                    <li key={entry.name}>
                      {tr("addAccountSavedLine", `${entry.name}: ${entry.added} added`, {
                        name: entry.name,
                        added: entry.added,
                      })}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {failed && (
              <p className="text-error">
                {tr("addAccountFailedLine", `Failed: ${failed.name}. ${failed.message}`, {
                  name: failed.name,
                  message: failed.message,
                })}
              </p>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
