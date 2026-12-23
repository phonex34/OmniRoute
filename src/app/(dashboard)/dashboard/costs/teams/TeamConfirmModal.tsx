"use client";
import { useState } from "react";
import { useTranslations } from "next-intl";
import Checkbox from "@/shared/components/Checkbox";
import { ConfirmModal } from "@/shared/components/Modal";
import type { Confirmation, LeaveAccess } from "./useTeamMutations";

type Translate = ReturnType<typeof useTranslations>;

function titleKey(confirmation: Confirmation | null) {
  if (confirmation?.kind === "transfer") return "transferTitle";
  return confirmation?.kind === "remove" ? "removeTitle" : "archiveTitle";
}

function confirmationMessage(t: Translate, confirmation: Confirmation) {
  if (confirmation.kind === "transfer") {
    return t("transferMessage", {
      source: confirmation.key.teamName || t("unassigned"),
      destination: confirmation.team.name,
    });
  }
  return t(confirmation.kind === "remove" ? "removeMessage" : "archiveMessage", {
    team: confirmation.team.name,
  });
}

export default function TeamConfirmModal({
  confirmation,
  pending,
  mutationError,
  onClose,
  onConfirm,
}: {
  confirmation: Confirmation | null;
  pending: boolean;
  mutationError: string;
  onClose: () => void;
  onConfirm: (access: LeaveAccess) => Promise<void>;
}) {
  const t = useTranslations("teamCosts");
  const ts = useTranslations("teamConnections");
  // The choice belongs to one dialog: it is tied to the confirmation it was made for.
  const [revokeFor, setRevokeFor] = useState<Confirmation | null>(null);
  const leaving = confirmation !== null && confirmation.kind !== "transfer";
  const revoke = leaving && revokeFor === confirmation;
  return (
    <ConfirmModal
      isOpen={Boolean(confirmation)}
      loading={pending}
      title={t(titleKey(confirmation))}
      confirmText={t("confirm")}
      cancelText={t("cancel")}
      onClose={onClose}
      onConfirm={() => onConfirm(revoke ? "revoke" : "keep")}
      message={
        <>
          {confirmation && <span>{confirmationMessage(t, confirmation)}</span>}
          {leaving && (
            <span className="mt-3 block">
              <Checkbox
                checked={revoke}
                disabled={pending}
                label={ts(confirmation.kind === "archive" ? "revokeAllAccess" : "revokeAccess")}
                onChange={(event) => setRevokeFor(event.target.checked ? confirmation : null)}
              />
              <span className="mt-1 block text-xs text-text-muted">{ts("leaveAccessHint")}</span>
            </span>
          )}
          {mutationError && (
            <span role="alert" className="block mt-3 text-error">
              {t(mutationError)}
            </span>
          )}
        </>
      }
    />
  );
}
