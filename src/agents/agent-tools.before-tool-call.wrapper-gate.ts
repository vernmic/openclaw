import { copyInternalToolResultState } from "../../packages/agent-core/src/internal-hooks.js";
import { completionRequiresMessageToolDelivery } from "../auto-reply/reply/completion-delivery-policy.js";
import {
  resolveWrapperGateWarnMs,
  type WrapperGateWindow,
} from "../auto-reply/reply/queue/wrapper-gate.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { getExistingSessionControllerMailbox } from "../sessions/session-controller.mailbox.js";
import type { AgentToolResult } from "./runtime/index.js";

type WrapperGateQueueSnapshot = {
  wrapperGateWindow?: WrapperGateWindow;
  items?: Array<{ prompt?: string }>;
};

const readQueueSnapshot = (sessionKey: string): WrapperGateQueueSnapshot | undefined =>
  getExistingSessionControllerMailbox(sessionKey);

export type WrapperGateToolDecision =
  | { action: "pass"; note?: string }
  | { action: "warn"; note: string; commit: (deliveredAt: number) => boolean }
  | { action: "refuse"; reason: string };

export function isWrapperGateEnabled(config: OpenClawConfig | undefined): boolean {
  return config?.messages?.queue?.wrapperGate?.enabled === true;
}

const WRAPPER_GATE_WARNING_BASE =
  "Wrapper gate: new input is queued for this session and its collection window has closed. " +
  "Finish the current step and wrap up this turn; do not start new multi-step work. " +
  "The queued bundle will be admitted when this turn ends.";

function wrapperGateWaitingNote(queue: WrapperGateQueueSnapshot | undefined): string {
  const prompts = (queue?.items ?? [])
    .map((item) => (typeof item.prompt === "string" ? item.prompt.trim() : ""))
    .filter((prompt) => prompt.length > 0);
  const oldest = prompts[0];
  if (oldest === undefined) {
    return WRAPPER_GATE_WARNING_BASE;
  }
  const preview = oldest.replace(/\s+/g, " ").slice(0, 140);
  const ellipsis = oldest.length > 140 ? "..." : "";
  const count = prompts.length > 1 ? " (" + prompts.length + " messages waiting; first shown)" : "";
  return WRAPPER_GATE_WARNING_BASE + " Waiting" + count + ': "' + preview + ellipsis + '"';
}

const WRAPPER_GATE_REFUSAL_REASON =
  "Wrapper gate: the queued-input handoff deadline has been reached. " +
  "This tool dispatch is refused; end this turn now so the queued messages can be admitted.";

function isWrapperGateVisibleReplyTool(params: {
  config?: OpenClawConfig;
  sessionKey?: string;
  toolName?: string;
}): boolean {
  if (params.toolName !== "message" || !params.config || !params.sessionKey?.trim()) {
    return false;
  }
  return completionRequiresMessageToolDelivery({
    cfg: params.config,
    requesterSessionKey: params.sessionKey,
  });
}

export function resolveWrapperGateToolDecision(params: {
  config?: OpenClawConfig;
  sessionKey?: string;
  now: number;
  toolName?: string;
}): WrapperGateToolDecision {
  if (!isWrapperGateEnabled(params.config) || !params.sessionKey?.trim()) {
    return { action: "pass" };
  }
  const queue = readQueueSnapshot(params.sessionKey.trim());
  const window = queue?.wrapperGateWindow;
  if (!window) {
    return { action: "pass" };
  }
  const warnMs = resolveWrapperGateWarnMs(params.config?.messages?.queue?.wrapperGate ?? {});
  const refusalDeadline =
    window.warnedAt !== undefined
      ? Math.max(window.forceHandoffAt, window.warnedAt + warnMs)
      : window.forceHandoffAt;
  const secondsLeft = Math.max(0, Math.ceil((refusalDeadline - params.now) / 1000));
  const countdownNote =
    "[tool_denial countdown " + secondsLeft + "s - end turn and ingest queued traffic]";
  const warningDecision = (): WrapperGateToolDecision => ({
    action: "warn",
    note: wrapperGateWaitingNote(queue),
    commit: (deliveredAt: number) => {
      if (window.warned) {
        return false;
      }
      window.warned = true;
      window.warnedAt = deliveredAt;
      return true;
    },
  });
  if (params.now >= window.forceHandoffAt) {
    if (isWrapperGateVisibleReplyTool(params)) {
      return { action: "pass" };
    }
    if (params.toolName === "sessions_yield") {
      return { action: "pass" };
    }
    if (window.warnedAt !== undefined && params.now < window.warnedAt + warnMs) {
      return { action: "pass", note: countdownNote };
    }
    if (window.warned) {
      return { action: "refuse", reason: WRAPPER_GATE_REFUSAL_REASON };
    }
    return warningDecision();
  }
  if (params.now >= window.collectUntil) {
    if (window.warned) {
      return { action: "pass", note: countdownNote };
    }
    return warningDecision();
  }
  return { action: "pass" };
}

export function appendWrapperGateWarning<T extends AgentToolResult<unknown>>(
  result: T,
  note: string,
): T {
  return copyInternalToolResultState(result, {
    ...result,
    content: [...(result.content ?? []), { type: "text" as const, text: note }],
  });
}

export function resolveWrapperGateCodeModeBoundary(params: {
  config?: OpenClawConfig;
  sessionKey?: string;
  now: number;
}): { action: "pass" } | { action: "refuse"; reason: string } {
  const decision = resolveWrapperGateToolDecision({
    ...params,
    toolName: CODE_MODE_BOUNDARY_TOOL_NAME,
  });
  if (decision.action === "refuse") {
    return { action: "refuse", reason: decision.reason };
  }
  return { action: "pass" };
}

const CODE_MODE_BOUNDARY_TOOL_NAME = "exec";

export function wrapperGatePostExecNote(params: {
  config?: OpenClawConfig;
  sessionKey?: string;
  execStartedAt: number;
  now: number;
}): string | undefined {
  if (!isWrapperGateEnabled(params.config) || !params.sessionKey?.trim()) {
    return undefined;
  }
  const queue = readQueueSnapshot(params.sessionKey.trim());
  const window = queue?.wrapperGateWindow;
  if (!window?.warned || window.warnedAt === undefined) {
    return undefined;
  }
  if (window.warnedAt < params.execStartedAt) {
    return undefined;
  }
  const warnMs = resolveWrapperGateWarnMs(params.config?.messages?.queue?.wrapperGate ?? {});
  const deadline = Math.max(window.forceHandoffAt, window.warnedAt + warnMs);
  const secondsLeft = Math.max(0, Math.ceil((deadline - params.now) / 1000));
  return (
    wrapperGateWaitingNote(queue) +
    " [tool_denial countdown " +
    secondsLeft +
    "s - end turn and ingest queued traffic]"
  );
}
