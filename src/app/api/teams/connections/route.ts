import { NextResponse } from "next/server";
import { requireManagementAuth } from "@/lib/api/requireManagementAuth";
import { getTeamScopeMatrix } from "@/lib/db/teamConnections";
import { buildErrorBody } from "@omniroute/open-sse/utils/error";

export const dynamic = "force-dynamic";

// GET /api/teams/connections → { teams, connections }: every active team's connection
// scope next to every connection. No credential column is read.
export async function GET(request: Request): Promise<Response> {
  const authError = await requireManagementAuth(request, { alwaysRequireAuth: true });
  if (authError) return authError;
  try {
    return NextResponse.json(getTeamScopeMatrix());
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to list team connections";
    return NextResponse.json(buildErrorBody(500, message), { status: 500 });
  }
}
