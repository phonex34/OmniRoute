import { appendBoundedText } from "../../../utils/streamHelpers.ts";
import { normalizeOutputIndex } from "./pureHelpers.ts";

type TextKind = "content" | "refusal";
interface Fragment {
  text: string;
  order: number;
}
interface TextPart {
  fragments: Fragment[];
  length: number;
  /** Its own output_text.done was seen. */
  closed?: boolean;
  // Leading whitespace-only refusal text waits here until meaningful text arrives,
  // so a whitespace-only refusal never surfaces as a fabricated refusal.
  pendingRefusal?: string;
}
type Chunk = Record<string, unknown>;
interface HeldText {
  text: string;
  field: TextKind;
}
interface TextItem {
  id?: string;
  /** Output position; items with one are emitted in this order. */
  index?: number;
  /** First-seen order, for items without an output position. */
  created: number;
  parts: Map<number | null, TextPart>;
  /** Its own output_item.done was seen. */
  closed?: boolean;
  /** Text kept back while an earlier item can still owe text. */
  held?: HeldText[];
  commentary: boolean;
  refusals: Map<number | null, TextPart>;
}
interface TextTracker {
  closed: boolean;
  sequence: number;
  created: number;
  heldChars: number;
  /** Set once the hold passed its cap: the rest of the stream is released without it. */
  forceRelease?: boolean;
  /** Held text released when tracking closed; the caller takes it once (takeReleasedText). */
  released?: Chunk[];
  items: Set<TextItem>;
  byId: Map<string, TextItem>;
  byIndex: Map<number, TextItem>;
  anonymous?: TextItem;
}
interface TextState {
  responsesTextSnapshots?: TextTracker;
  responsesRefusalObserved?: boolean;
  dropResponsesCommentary?: boolean;
  accumulatedContent?: string;
  chatId?: string;
  created?: number;
  model?: string;
}
interface Identity {
  item_id?: unknown;
  output_index?: unknown;
  content_index?: unknown;
  phase?: unknown;
  part?: unknown;
}
type Snapshot = Record<string, unknown>;
type SnapshotTexts = Map<number | null, string>;
/**
 * Upper bound for text held back to keep a later item behind an earlier one. The hold drains as
 * soon as that earlier item is done; past the cap a malformed stream gets no ordering guarantee.
 */
const MAX_HELD_TEXT_CHARS = 256 * 1024;

/**
 * What an event says about its text, used to decide whether an unseen item_id on an
 * already-tracked output_index is the same item under a rotated id (GitHub Copilot
 * rotates item_id on every event) or a genuinely new item reusing the index.
 */
type RotationEvidence = { deltaContentIndex: unknown } | { snapshot: SnapshotTexts };

function tracker(state: TextState): TextTracker {
  return (state.responsesTextSnapshots ??= {
    closed: false,
    sequence: 0,
    created: 0,
    heldChars: 0,
    items: new Set(),
    byId: new Map(),
    byIndex: new Map(),
  });
}
function object(value: unknown): Snapshot | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Snapshot) : null;
}
function index(value: unknown): number | undefined {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? normalizeOutputIndex(value) : undefined;
}
function partsOf(item: TextItem, kind: TextKind): Map<number | null, TextPart> {
  return kind === "refusal" ? item.refusals : item.parts;
}
function dropsCommentary(state: TextState): boolean {
  return state.dropResponsesCommentary !== false;
}
/** Responses output messages are assistant-authored; some providers omit the role. */
function isAssistantMessage(snapshot: Snapshot | null): snapshot is Snapshot {
  return snapshot?.type === "message" && (snapshot.role ?? "assistant") === "assistant";
}
function mergeParts(target: TextPart, source: TextPart): void {
  // Fragments from aliases may interleave before an item event links their IDs.
  for (const fragment of source.fragments) target.fragments.push(fragment);
  target.fragments.sort((a, b) => a.order - b.order);
  target.length += source.length;
  target.closed ||= source.closed;
  if (source.pendingRefusal) {
    target.pendingRefusal = (target.pendingRefusal ?? "") + source.pendingRefusal;
  }
}
function mergeItems(t: TextTracker, target: TextItem, source: TextItem): void {
  for (const kind of ["content", "refusal"] as const) {
    const targetParts = partsOf(target, kind);
    for (const [key, part] of partsOf(source, kind)) {
      const existing = targetParts.get(key);
      if (existing) mergeParts(existing, part);
      else targetParts.set(key, part);
    }
  }
  target.commentary ||= source.commentary;
  for (const [key, item] of t.byIndex) if (item === source) t.byIndex.set(key, target);
  for (const [key, item] of t.byId) if (item === source) t.byId.set(key, target);
  if (t.anonymous === source) t.anonymous = undefined;
  target.closed ||= source.closed;
  target.index ??= source.index;
  if (source.held?.length) {
    (target.held ??= []).push(...source.held);
    source.held = [];
  }
  t.items.delete(source);
}
function trackedText(part: TextPart): string {
  return part.fragments.map((fragment) => fragment.text).join("");
}
function snapshotTextFor(
  texts: SnapshotTexts,
  key: number | null,
  partCount: number
): string | undefined {
  const exact = texts.get(key);
  if (exact !== undefined) return exact;
  // An unindexed side can only pair with the other side's sole part.
  const unindexed = key === null || texts.has(null);
  return unindexed && texts.size === 1 && partCount === 1 ? [...texts.values()][0] : undefined;
}
/** A snapshot proves continuity only when it extends text already tracked for the item. */
function continuesTrackedText(item: TextItem, texts: SnapshotTexts): boolean {
  let matched = false;
  for (const [key, part] of item.parts) {
    const text = snapshotTextFor(texts, key, item.parts.size);
    if (text === undefined) continue;
    if (!text.startsWith(trackedText(part))) return false;
    matched ||= part.length > 0;
  }
  return matched;
}
function isRotatedAlias(item: TextItem, evidence: RotationEvidence | undefined): boolean {
  if (!evidence) return false;
  if ("snapshot" in evidence) return continuesTrackedText(item, evidence.snapshot);
  // A delta continues the tracked item only while that item and part are still open.
  const part = item.parts.get(index(evidence.deltaContentIndex) ?? null);
  return !item.closed && !part?.closed;
}
function messageTexts(snapshot: Snapshot): SnapshotTexts {
  const texts: SnapshotTexts = new Map();
  if (!Array.isArray(snapshot.content)) return texts;
  snapshot.content.forEach((value, contentIndex) => {
    const part = object(value);
    const text = part?.type === "refusal" ? part.refusal : part?.text;
    if ((part?.type === "output_text" || part?.type === "refusal") && typeof text === "string") {
      texts.set(contentIndex, text);
    }
  });
  return texts;
}
function resolveItem(
  t: TextTracker,
  identity: Identity,
  allowAnonymous = false,
  evidence?: RotationEvidence
): TextItem {
  const id =
    typeof identity.item_id === "string" && identity.item_id ? identity.item_id : undefined;
  const outputIndex = index(identity.output_index);
  const commentary =
    identity.phase === "commentary" || object(identity.part)?.phase === "commentary";
  if (!id && outputIndex === undefined && t.anonymous) {
    t.anonymous.commentary ||= commentary;
    return t.anonymous;
  }
  const byId = id ? t.byId.get(id) : undefined;
  const byIndex = outputIndex !== undefined ? t.byIndex.get(outputIndex) : undefined;
  // Explicit IDs are authoritative; a malformed reused output index must not merge them.
  // An unseen id on a tracked index is adopted only when the event proves it continues
  // that item (a rotated id), never merely because the index matches (#19218, #19575).
  const sameId = byIndex && (!id || !byIndex.id || byIndex.id === id);
  const rotatedId = byIndex && !sameId && !byId && isRotatedAlias(byIndex, evidence);
  const compatibleIndex = sameId || rotatedId ? byIndex : undefined;
  let item = byId ?? compatibleIndex;
  if (byId && compatibleIndex && byId !== compatibleIndex) mergeItems(t, byId, compatibleIndex);
  // Only a complete, single-message snapshot can prove where anonymous deltas belong.
  if (allowAnonymous && t.anonymous && t.items.size === (item ? 2 : 1)) {
    if (item) mergeItems(t, item, t.anonymous);
    else {
      item = t.anonymous;
      t.anonymous = undefined;
    }
  }
  if (!item) {
    item = { created: t.created++, commentary: false, parts: new Map(), refusals: new Map() };
    t.items.add(item);
  }
  item.commentary ||= commentary;
  if (id) {
    item.id = id;
    t.byId.set(id, item);
  }
  if (outputIndex !== undefined) {
    item.index = outputIndex;
    t.byIndex.set(outputIndex, item);
  }
  if (!id && outputIndex === undefined) t.anonymous = item;
  return item;
}
function resolvePart(
  item: TextItem,
  kind: TextKind,
  contentIndex: unknown,
  allowAnonymous: boolean,
  snapshot: string
): TextPart | null {
  const parts = partsOf(item, kind);
  const key = index(contentIndex) ?? null;
  if (key === null && [...parts.keys()].some((partKey) => partKey !== null)) return null;
  const anonymous = parts.get(null);
  if (key !== null && anonymous) {
    const existing = parts.get(key);
    if (!allowAnonymous || parts.size > (existing ? 2 : 1)) return null;
    const fragments = [...(existing?.fragments ?? []), ...anonymous.fragments].sort(
      (a, b) => a.order - b.order
    );
    if (!snapshot.startsWith(fragments.map((fragment) => fragment.text).join(""))) return null;
    if (existing) mergeParts(existing, anonymous);
    parts.delete(null);
    if (!existing) parts.set(key, anonymous);
  }
  let part = parts.get(key);
  if (!part) {
    part = { fragments: [], length: 0 };
    parts.set(key, part);
  }
  return part;
}
function reconcile(t: TextTracker, part: TextPart, snapshot: string): string {
  if (snapshot.length < part.length) return "";
  let offset = 0;
  for (const fragment of part.fragments) {
    if (!snapshot.startsWith(fragment.text, offset)) return "";
    offset += fragment.text.length;
  }
  const suffix = snapshot.slice(part.length);
  // Compact only at a snapshot, never on each streamed delta (linear retained text).
  part.fragments = snapshot ? [{ text: snapshot, order: t.sequence++ }] : [];
  part.length = snapshot.length;
  // A snapshot carries the whole part, including any buffered refusal prefix.
  part.pendingRefusal = undefined;
  return suffix;
}
/** An item that has output_text.done for every part it tracks owes no more streamed text. */
function isSettled(item: TextItem): boolean {
  if (!item.parts.size && !item.refusals.size) return false;
  for (const part of item.parts.values()) if (!part.closed) return false;
  for (const part of item.refusals.values()) if (!part.closed) return false;
  return true;
}
/** The earliest earlier item (by output position) that can still owe text before this one's. */
function blockerFor(t: TextTracker, item: TextItem): TextItem | undefined {
  if (t.forceRelease || item.index === undefined) return undefined;
  for (const other of t.items) {
    if (other === item || other.index === undefined || other.index >= item.index) continue;
    if (!other.closed && !isSettled(other)) return other;
  }
  return undefined;
}
function holdText(t: TextTracker, item: TextItem, text: string, field: TextKind): void {
  if (!text) return;
  (item.held ??= []).push({ text, field });
  t.heldChars += text.length;
  if (t.heldChars > MAX_HELD_TEXT_CHARS) t.forceRelease = true;
}
function drainHeld(state: TextState, t: TextTracker, item: TextItem): Chunk[] {
  const held = item.held ?? [];
  item.held = [];
  for (const { text } of held) t.heldChars -= text.length;
  return held.map(({ text, field }) => buildTextSnapshotChunk(state, text, field));
}
/** Emit the held text of every item that no earlier open item waits on, in output order. */
function releaseHeld(state: TextState, t: TextTracker): Chunk[] {
  const ready = [...t.items].filter((item) => item.held?.length && !blockerFor(t, item));
  ready.sort((a, b) => (a.index ?? a.created) - (b.index ?? b.created));
  return ready.flatMap((item) => drainHeld(state, t, item));
}
/** A translator result: nothing, one chunk, or an array of chunks. */
export function textChunkResult(chunks: Chunk[]): Chunk | Chunk[] | null {
  return chunks.length === 0 ? null : chunks.length === 1 ? chunks[0] : chunks;
}
/** Snapshot suffixes and refusals never pass through the stream's raw output_text.delta accumulator. */
function noteEmitted(state: TextState, kind: TextKind, text: string, snapshot: boolean): void {
  if (!text) return;
  if (kind === "refusal") state.responsesRefusalObserved = true;
  if ((snapshot || kind === "refusal") && typeof state.accumulatedContent === "string") {
    state.accumulatedContent = appendBoundedText(state.accumulatedContent, text);
  }
}
export function buildTextSnapshotChunk(
  state: TextState,
  text: string,
  kind: TextKind = "content"
): Record<string, unknown> {
  return {
    id: state.chatId,
    object: "chat.completion.chunk",
    created: state.created,
    model: state.model || "gpt-4",
    choices: [{ index: 0, delta: { [kind]: text }, finish_reason: null }],
  };
}
/**
 * Record a streamed text delta; returns the chunks to emit now. A delta of a later item waits
 * behind an earlier item that can still owe text, so the client gets the text in output order.
 */
export function recordResponsesTextDelta(
  state: TextState,
  identity: Identity,
  text: string,
  kind: TextKind = "content"
): Chunk[] {
  const t = tracker(state);
  if (t.closed) return [];
  // Missing identity is provenance we do not know yet, not the sole item/part seen so far.
  const item = resolveItem(t, identity, false, { deltaContentIndex: identity.content_index });
  if (item.commentary && dropsCommentary(state)) return [];
  const parts = partsOf(item, kind);
  const key = index(identity.content_index) ?? null;
  let part = parts.get(key);
  if (!part) {
    part = { fragments: [], length: 0 };
    parts.set(key, part);
  }
  let emitted = text;
  if (kind === "refusal" && part.length === 0) {
    emitted = (part.pendingRefusal ?? "") + text;
    if (!emitted.trim()) {
      part.pendingRefusal = emitted;
      return [];
    }
    part.pendingRefusal = undefined;
  }
  part.fragments.push({ text: emitted, order: t.sequence++ });
  part.length += emitted.length;
  noteEmitted(state, kind, emitted, false);
  if (!item.held?.length && !blockerFor(t, item))
    return [buildTextSnapshotChunk(state, emitted, kind)];
  holdText(t, item, emitted, kind);
  return releaseHeld(state, t);
}
/** Reconcile a finished part; returns the chunks to emit now (the recovered suffix, in order). */
export function reconcileResponsesTextDone(
  state: TextState,
  identity: Identity,
  text: unknown,
  kind: TextKind = "content"
): Chunk[] {
  const t = tracker(state);
  if (t.closed || typeof text !== "string" || !text) return [];
  if (kind === "refusal" && !text.trim()) return [];
  const snapshot: SnapshotTexts = new Map([[index(identity.content_index) ?? null, text]]);
  const item = resolveItem(t, identity, false, { snapshot });
  if (item.commentary && dropsCommentary(state)) return [];
  if (t.anonymous && t.items.size > 1) return [];
  if (index(identity.content_index) === undefined && partsOf(item, kind).size > 1) return [];
  const part = resolvePart(item, kind, identity.content_index, false, text);
  if (!part) return [];
  part.closed = true;
  const suffix = reconcile(t, part, text);
  noteEmitted(state, kind, suffix, true);
  holdText(t, item, suffix, kind);
  return releaseHeld(state, t);
}
export function bindResponsesTextItem(
  state: TextState,
  value: unknown,
  outputIndex: unknown
): void {
  const item = object(value);
  if (isAssistantMessage(item)) {
    resolveItem(tracker(state), { item_id: item.id, output_index: outputIndex, phase: item.phase });
  }
}
function snapshotText(part: Snapshot): { kind: TextKind; text: string } | null {
  if (part.type === "output_text" && typeof part.text === "string") {
    return { kind: "content", text: part.text };
  }
  // A whitespace-only refusal is not a refusal; never fabricate one.
  if (part.type === "refusal" && typeof part.refusal === "string" && part.refusal.trim()) {
    return { kind: "refusal", text: part.refusal };
  }
  return null;
}
function recoverItem(
  state: TextState,
  t: TextTracker,
  item: TextItem,
  snapshot: Snapshot
): void {
  if (!Array.isArray(snapshot.content)) return;
  if (item.commentary && dropsCommentary(state)) return;
  const parts = snapshot.content
    .map((part, contentIndex) => {
      const value = object(part);
      return { text: value ? snapshotText(value) : null, contentIndex };
    })
    .filter(
      (entry): entry is { text: { kind: TextKind; text: string }; contentIndex: number } =>
        entry.text !== null
    );
  for (const { text, contentIndex } of parts) {
    const sameKind = parts.filter((entry) => entry.text.kind === text.kind).length;
    const tracked = resolvePart(item, text.kind, contentIndex, sameKind === 1, text.text);
    if (!tracked) continue;
    const suffix = reconcile(t, tracked, text.text);
    if (!suffix) continue;
    noteEmitted(state, text.kind, suffix, true);
    holdText(t, item, suffix, text.kind);
  }
}
export function synthesizeTextItemSnapshot(
  state: TextState,
  value: unknown,
  outputIndex: unknown
): Chunk[] {
  const t = tracker(state);
  const snapshot = object(value);
  if (t.closed || !isAssistantMessage(snapshot)) return [];
  const item = resolveItem(
    t,
    { item_id: snapshot.id, output_index: outputIndex, phase: snapshot.phase },
    t.items.size === 1 && !!t.anonymous,
    { snapshot: messageTexts(snapshot) }
  );
  item.closed = true;
  if (t.anonymous && t.items.size > 1) return releaseHeld(state, t);
  recoverItem(state, t, item, snapshot);
  return releaseHeld(state, t);
}
/** Reconcile a `response.content_part.done` snapshot for one output_text/refusal part. */
export function reconcileResponsesContentPartDone(
  state: TextState,
  identity: Identity
): Record<string, unknown>[] {
  const part = object(identity.part);
  const text = part ? snapshotText(part) : null;
  if (!text) return [];
  return reconcileResponsesTextDone(state, identity, text.text, text.kind);
}
// Key by the original output position so callers can interleave text with tool snapshots.
export function recoverTextSnapshotsByOutputIndex(
  state: TextState,
  output: unknown
): Map<number, Chunk[]> {
  const recovered = new Map<number, Chunk[]>();
  const t = tracker(state);
  if (t.closed) return recovered;
  const items = (Array.isArray(output) ? output : [])
    .map((value, position) => ({
      snapshot: object(value),
      outputIndex: position,
    }))
    .filter(({ snapshot }) => isAssistantMessage(snapshot));
  // Bind all identities before recovering anything: an anonymous prefix cannot be
  // assigned to the first of multiple messages merely because it was visited first.
  const resolved = items.map(({ snapshot, outputIndex }) => ({
    snapshot,
    outputIndex,
    item: resolveItem(
      t,
      { item_id: snapshot.id, output_index: outputIndex, phase: snapshot.phase },
      items.length === 1,
      { snapshot: messageTexts(snapshot) }
    ),
  }));
  // The stream is over: no tracked item can still contribute text, so nothing stays held.
  for (const item of t.items) item.closed = true;
  if (!(t.anonymous && t.items.size > 1)) {
    for (const { snapshot, item } of resolved) {
      recoverItem(state, t, item, snapshot);
    }
  }
  for (const { item, outputIndex } of resolved)
    recovered.set(outputIndex, drainHeld(state, t, item));
  return recovered;
}
/** Chunks released by closeResponsesTextSnapshots; the caller emits them before its own result. */
export function takeReleasedText(state: TextState): Chunk[] {
  const t = state.responsesTextSnapshots;
  const released = t?.released ?? [];
  if (t) t.released = undefined;
  return released;
}
/**
 * Stop tracking. Text still held for an item (an error, a cancel or a cut stream came first)
 * is released in output order, never dropped.
 */
export function closeResponsesTextSnapshots(state: TextState): void {
  const t = tracker(state);
  if (!t.closed) {
    for (const item of t.items) item.closed = true;
    const released = releaseHeld(state, t);
    if (released.length) t.released = [...(t.released ?? []), ...released];
  }
  t.closed = true;
  t.items.clear();
  t.byId.clear();
  t.byIndex.clear();
  t.anonymous = undefined;
}
