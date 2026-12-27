import { NextResponse } from "next/server";
import { requireManagementAuth } from "@/lib/api/requireManagementAuth";
import { getTeamComboMatrix } from "@/lib/db/teamCombos";
import { buildErrorBody } from "@omniroute/open-sse/utils/error";

export const dynamic = "force-dynamic";

// GET /api/teams/combos → { teams, combos }: every active team's combo scope next to every
// combo.
export async function GET(request: Request): Promise<Response> {
  const authError = await requireManagementAuth(request, { alwaysRequireAuth: true });
  if (authError) return authError;
  try {
    return NextResponse.json(await getTeamComboMatrix());
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to list team combos";
    return NextResponse.json(buildErrorBody(500, message), { status: 500 });
  }
}
