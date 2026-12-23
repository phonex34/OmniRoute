import { z } from "zod";

export const TeamBudgetDurationSchema = z.enum(["1d", "7d", "30d"]);

const budgetFields = {
  maxBudgetUsd: z.coerce.number().positive().nullable().optional(),
  budgetDuration: TeamBudgetDurationSchema.nullable().optional(),
};

function validateBudgetPair(
  value: { maxBudgetUsd?: number | null; budgetDuration?: string | null },
  ctx: z.RefinementCtx
) {
  const hasAmount = value.maxBudgetUsd != null;
  const hasDuration = value.budgetDuration != null;
  if (hasAmount !== hasDuration) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "maxBudgetUsd and budgetDuration must be configured or cleared together",
      path: hasAmount ? ["budgetDuration"] : ["maxBudgetUsd"],
    });
  }
}

export const TeamCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    description: z.string().trim().max(2000).optional(),
    ...budgetFields,
  })
  .superRefine(validateBudgetPair);

export const TeamUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(2000).optional(),
    ...budgetFields,
  })
  .refine((value) => Object.keys(value).length > 0, "At least one update field is required")
  .superRefine((value, ctx) => {
    const hasAmountField = Object.prototype.hasOwnProperty.call(value, "maxBudgetUsd");
    const hasDurationField = Object.prototype.hasOwnProperty.call(value, "budgetDuration");
    const clearsOnlyOne =
      (hasAmountField &&
        value.maxBudgetUsd === null &&
        (!hasDurationField || value.budgetDuration !== null)) ||
      (hasDurationField &&
        value.budgetDuration === null &&
        (!hasAmountField || value.maxBudgetUsd !== null));
    if (clearsOnlyOne) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "maxBudgetUsd and budgetDuration must be configured or cleared together",
        path: hasAmountField ? ["budgetDuration"] : ["maxBudgetUsd"],
      });
    }
  });

export const TeamMemberAssignmentSchema = z.object({
  apiKeyId: z.string().uuid(),
  expectedTeamId: z.string().uuid().nullable().optional(),
});

export const TeamConnectionScopeSchema = z
  .object({
    enabled: z.boolean().optional(),
    connectionIds: z.array(z.string().uuid()).max(100).optional(),
  })
  .refine(
    (value) => value.enabled !== undefined || value.connectionIds !== undefined,
    "enabled or connectionIds is required"
  );

export const TeamComboScopeSchema = z
  .object({
    enabled: z.boolean().optional(),
    allCombos: z.boolean().optional(),
    comboIds: z.array(z.string().trim().min(1).max(200)).max(500).optional(),
  })
  .refine(
    (value) =>
      value.enabled !== undefined || value.allCombos !== undefined || value.comboIds !== undefined,
    "enabled, allCombos or comboIds is required"
  );

/** What a key keeps when it leaves its team: its current connections, or none. */
export const TeamLeaveAccessSchema = z.enum(["keep", "revoke"]).default("keep");
