import { splitMentionSegments, type CollabRoom, type RoomMember, type RoomMessage } from './model'
import { extractMessageArtifacts, extractMessageDecisions, stripRoomProtocolLines } from './roomMemory'
import { isToolRequest } from './toolRequests'

export const DEFAULT_STALL_REMIND_AFTER = 4
export const MIN_STALL_REMIND_AFTER = 2
export const MAX_STALL_REMIND_AFTER = 12

export const DEFAULT_STALL_ESCALATE_AFTER = 4
export const MIN_STALL_ESCALATE_AFTER = 1
export const MAX_STALL_ESCALATE_AFTER = 12

/**
 * Minimum visible characters (after stripping protocol markers and member
 * @mentions) for a reply to count as substantive new content on its own.
 */
export const MIN_SUBSTANTIVE_REPLY_CHARS = 80

const MAX_TRACKED_STALL_TURNS = MAX_STALL_REMIND_AFTER + MAX_STALL_ESCALATE_AFTER

export interface RoomStallConfig {
  /** Consecutive non-progress autonomous turns before the Stage 1 reminder; `0` disables stall detection. */
  remindAfter: number
  /** Additional consecutive non-progress turns after the reminder before the Stage 2 escalation pause. */
  escalateAfter: number
}

/**
 * Per-room autonomous stall counters.
 *
 * Reset whenever a human message steers the room, a member turn shows observable
 * progress, or the user clicks Continue on a pause. Never injected into provider
 * prompts or mirrored to mobile snapshots.
 */
export interface RoomStallState {
  /** Consecutive completed autonomous member turns without observable progress. */
  turns: number
  /** True once the Stage 1 reminder has been posted for the current stall episode. */
  reminded: boolean
}

export type RoomStallPauseReason = 'stall-escalated'

export type RoomStallAction = 'none' | 'remind' | 'escalate'

/**
 * Counter-free nudge appended to the transcript once per stall episode. It is
 * visible in the room and reaches the next speaker through the normal recent
 * discussion window, without injecting any stall counter or threshold.
 */
export const STALL_REMINDER_NOTICE =
  '讨论已持续数轮但尚无新进展。请汇总已达成的共识，并推进下一步或给出最终结论。'

/** Clamp persisted/user `stallRemindAfter`: `<= 0` disables, otherwise [2, 12], default 4. */
export function clampStallRemindAfter(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_STALL_REMIND_AFTER
  const rounded = Math.round(raw)
  if (rounded <= 0) return 0
  return Math.max(MIN_STALL_REMIND_AFTER, Math.min(MAX_STALL_REMIND_AFTER, rounded))
}

/** Clamp persisted/user `stallEscalateAfter` into [1, 12], falling back to 4 for non-finite or non-numeric input. */
export function clampStallEscalateAfter(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_STALL_ESCALATE_AFTER
  return Math.max(MIN_STALL_ESCALATE_AFTER, Math.min(MAX_STALL_ESCALATE_AFTER, Math.round(raw)))
}

/** Resolve effective per-room stall thresholds, applying safe defaults and clamping out-of-range values. */
export function resolveRoomStallConfig(
  room: Pick<CollabRoom, 'stallRemindAfter' | 'stallEscalateAfter'>
): RoomStallConfig & { enabled: boolean } {
  const remindAfter = clampStallRemindAfter(room.stallRemindAfter)
  return {
    remindAfter,
    escalateAfter: clampStallEscalateAfter(room.stallEscalateAfter),
    enabled: remindAfter > 0
  }
}

/** Total consecutive non-progress turns at which Stage 2 escalation pauses the room. */
export function stallEscalationTurns(config: Pick<RoomStallConfig, 'remindAfter' | 'escalateAfter'>): number {
  return config.remindAfter + config.escalateAfter
}

/** Normalize a persisted `stallState` object; zeroed or malformed counters normalize to `undefined`. */
export function normalizeRoomStallState(raw: unknown): RoomStallState | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  const rawTurns = record['turns']
  const turns =
    typeof rawTurns === 'number' && Number.isFinite(rawTurns) && rawTurns > 0
      ? Math.min(MAX_TRACKED_STALL_TURNS, Math.floor(rawTurns))
      : 0
  const reminded = record['reminded'] === true && turns > 0
  if (turns === 0) return undefined
  return { turns, reminded }
}

/** Reply body without room protocol lines or member @mentions, with whitespace collapsed. */
export function visibleReplyBody(text: string, members: readonly RoomMember[]): string {
  const stripped = stripRoomProtocolLines(text)
  if (!stripped) return ''
  const withoutMentions = splitMentionSegments(stripped, members)
    .filter((segment) => !segment.member)
    .map((segment) => segment.text)
    .join('')
  return withoutMentions.replace(/\s+/gu, ' ').trim()
}

/**
 * Conservative, deterministic progress check for a completed member turn.
 *
 * A turn counts as progress when it produces any observable state change the
 * room store can verify without an LLM:
 * - a `[FINAL]` consensus deliverable;
 * - a workspace `[TOOL]` request;
 * - attached media;
 * - a recorded decision or constraint (room memory's decision extractor);
 * - a new file/URL/reference artifact (room memory's artifact extractor);
 * - substantive new prose (`>= MIN_SUBSTANTIVE_REPLY_CHARS` visible chars after
 *   stripping protocol markers and @mentions) that does not merely repeat the
 *   speaker's own previous reply.
 */
export function hasObservableProgress(
  post: RoomMessage,
  context: {
    isFinalDeliverable: boolean
    isToolAction: boolean
    members: readonly RoomMember[]
    priorMessages: readonly RoomMessage[]
  }
): boolean {
  if (context.isFinalDeliverable || context.isToolAction) return true
  if (post.media?.length) return true
  if (extractMessageDecisions(post).length > 0) return true
  if (extractMessageArtifacts(post).length > 0) return true
  const body = visibleReplyBody(post.text, context.members)
  if (body.length < MIN_SUBSTANTIVE_REPLY_CHARS) return false
  const previous = context.priorMessages.findLast(
    (message) =>
      message.authorBotId === post.authorBotId &&
      !message.notice &&
      !message.stallReminder &&
      !isToolRequest(message.text)
  )
  if (previous && visibleReplyBody(previous.text, context.members) === body) return false
  return true
}

/**
 * Advance stall counters after a completed autonomous member turn.
 * Progress zeroes the episode (`undefined`); otherwise the counter increments
 * while preserving whether the Stage 1 reminder already fired.
 */
export function recordStallTurn(
  state: RoomStallState | undefined,
  progressed: boolean
): RoomStallState | undefined {
  if (progressed) return undefined
  return {
    turns: Math.min(MAX_TRACKED_STALL_TURNS, (state?.turns ?? 0) + 1),
    reminded: state?.reminded ?? false
  }
}

/**
 * Decide the stall action after a non-progress turn.
 *
 * Both stages only fire when the room is about to continue (`hasQueuedTurns`);
 * a run that drains its queue simply ends instead of being nudged or paused.
 * The reminder always precedes escalation: if an episode resumes already past
 * the escalation threshold without a reminder, this turn reminds and a later
 * non-progress turn escalates.
 */
export function evaluateRoomStall(
  state: RoomStallState | undefined,
  config: RoomStallConfig & { enabled: boolean },
  hasQueuedTurns: boolean
): RoomStallAction {
  if (!config.enabled || !hasQueuedTurns || !state) return 'none'
  if (!state.reminded) {
    return state.turns >= config.remindAfter ? 'remind' : 'none'
  }
  return state.turns >= stallEscalationTurns(config) ? 'escalate' : 'none'
}
