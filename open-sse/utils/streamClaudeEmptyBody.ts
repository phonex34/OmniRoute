/**
 * #12398 — decides whether a Claude-format stream must be aborted with an
 * upstream error at flush time because the client got no usable content.
 *
 * Covers three shapes:
 *  - "clean empty turn": a real message_stop after end_turn or stop_sequence
 *    is valid for native Claude, but never for Codex without usable content.
 *  - "partial lifecycle": lifecycle events arrived but no content block or
 *    clean completion did.
 *  - "truly empty": the upstream connection closed having sent literally
 *    zero bytes (HTTP 200, not even a message_start). The lifecycle flags
 *    above can never catch this shape since none of them are ever set — the
 *    caller must additionally know whether ANY upstream chunk ever arrived.
 *
 * Callers must additionally require a Claude-format client (this function
 * does not take that flag — both call sites in stream.ts only ever reach
 * here already scoped to a Claude-format response).
 */

import { isEstimatedUsage } from "./usageTracking.ts";
import { isTrustedEmptyStop } from "../services/errorClassifier.ts";

type ClaudeEmptyLifecycleLike = {
  hasError: boolean;
  hasContentBlock: boolean;
  hasMessageStart: boolean;
  hasMessageDelta: boolean;
  hasMessageStop: boolean;
  stopReason?: string | null;
  usage?: unknown;
};

// `max_tokens` with no content block is a real answer too: a tiny budget spent on thinking
// (Claude Code's `max_tokens: 1` probe) ends that way, and the non-streaming path already
// returns it as a 200 Message.
const CLEAN_EMPTY_STOP_REASONS: Record<string, true> = {
  end_turn: true,
  stop_sequence: true,
  refusal: true,
  max_tokens: true,
};

/** Provider-agnostic: is this stop_reason a legitimate way to end a turn with no content? */
export function isCleanEmptyStopReason(stopReason: unknown): boolean {
  return typeof stopReason === "string" && CLEAN_EMPTY_STOP_REASONS[stopReason] === true;
}

/**
 * Claude SSE clean-stop policy, not a non-streaming or OpenAI exemption.
 * Codex empty stops need authenticated native execution (`nativeTrusted`) or
 * the shared trusted-stop policy: an ordinary empty end_turn from a proven
 * Codex execution is a successful turn (Anthropic stop-reason semantics), and
 * the client decides whether to continue.
 * Estimated Antigravity usage is never trusted.
 */
export function isCleanEmptyClaudeStop(
  stopReason: unknown,
  provider?: string | null,
  usage?: unknown,
  nativeTrusted = false
): boolean {
  if (provider === "antigravity" && isEstimatedUsage(usage)) return false;
  if (provider === "codex" && !nativeTrusted && !isTrustedEmptyStop(provider, stopReason, usage))
    return false;
  return isCleanEmptyStopReason(stopReason);
}

export function shouldAbortEmptyClaudeStream(
  lifecycle: ClaudeEmptyLifecycleLike,
  sawAnyUpstreamPayload: boolean,
  provider?: string | null
): boolean {
  if (lifecycle.hasError || lifecycle.hasContentBlock) return false;
  if (
    sawAnyUpstreamPayload &&
    lifecycle.hasMessageStop &&
    isCleanEmptyClaudeStop(lifecycle.stopReason, provider, lifecycle.usage)
  ) {
    return false;
  }
  const hasPartialLifecycle =
    lifecycle.hasMessageStart || lifecycle.hasMessageDelta || lifecycle.hasMessageStop;
  return hasPartialLifecycle || !sawAnyUpstreamPayload;
}
