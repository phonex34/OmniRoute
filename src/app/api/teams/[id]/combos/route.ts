import { NextResponse } from "next/server";
import { requireManagementAuth } from "@/lib/api/requireManagementAuth";
import { getTeamComboScope, setTeamComboScope, syncTeamMemberCombos } from "@/lib/db/teamCombos";
import { TeamComboScopeSchema } from "@/shared/validation/schemas";
import { buildErrorBody } from "@omniroute/open-sse/utils/error";
import { getAuditRequestContext, logAuditEvent } from "@/lib/compliance";

type RouteParams = { params: Promise<{ id: string }> };
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: RouteParams): Promise<Response> {
  const authError = await requireManagementAuth(request, { alwaysRequireAuth: true });
  if (authError) return authError;
  try {
    const { id } = await params;
    const scope = getTeamComboScope(id);
    if (!scope) return NextResponse.json(buildErrorBody(404, "Team not found"), { status: 404 });
    return NextResponse.json({ scope });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to get team combos";
    return NextResponse.json(buildErrorBody(500, message), { status: 500 });
  }
}

// PUT stores the scope, then writes it to every active member key. Sending the stored
// values again is the "sync now" action: it rewrites the keys that drifted.
export async function PUT(request: Request, { params }: RouteParams): Promise<Response> {
  const authError = await requireManagementAuth(request, { alwaysRequireAuth: true });
  if (authError) return authError;
  try {
    const { id } = await params;
    const parsed = TeamComboScopeSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(buildErrorBody(400, parsed.error.message), { status: 400 });
    }
    const scope = setTeamComboScope(id, parsed.data);
    if (!scope) return NextResponse.json(buildErrorBody(404, "Team not found"), { status: 404 });
    const sync = await syncTeamMemberCombos(id);
    const ctx = getAuditRequestContext(request);
    logAuditEvent({
      action: "team.combos.update",
      target: id,
      resourceType: "team",
      details: {
        enabled: scope.enabled,
        allCombos: scope.allCombos,
        combos: scope.comboIds.length,
        keysUpdated: sync.updated.length,
        keysFailed: sync.failed.length,
      },
      ipAddress: ctx.ipAddress ?? undefined,
      requestId: ctx.requestId,
    });
    return NextResponse.json({ scope, sync });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to update team combos";
    const status = /unknown combo/i.test(message)
      ? 400
      : /archived teams cannot be updated/i.test(message)
        ? 409
        : 500;
    return NextResponse.json(buildErrorBody(status, message), { status });
  }
}
