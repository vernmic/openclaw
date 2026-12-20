import { isCompletionReportInputProvenance } from "../../../sessions/input-provenance.js";
import type { FollowupRun } from "./types.js";

export type WrapperGateQueueView = {
  mode?: string;
  wrapperGateSettings?: WrapperGateSettings;
  wrapperGateWindow?: WrapperGateWindow;
};

export type WrapperGateWindow = {
  firstQueuedAt: number;
  collectUntil: number;
  forceHandoffAt: number;
  drainAt: number;
  warned?: boolean;
  warnedAt?: number;
};

export type WrapperGateSettings = {
  enabled?: boolean;
  collectMs?: number;
  warnMs?: number;
};

export const DEFAULT_WRAPPER_GATE_COLLECT_MS = 300_000;
export const DEFAULT_WRAPPER_GATE_WARN_MS = 120_000;

export type WrapperGateFollowupSource = "subagent" | "user" | "internal";

export function classifyWrapperGateFollowupSource(
  run: Pick<FollowupRun, "run" | "currentInboundEventKind" | "gatewayLocalUserIngress">,
): WrapperGateFollowupSource {
  const provenance = run.run.inputProvenance;
  if (run.run.trustedInternalHandoff?.kind === "subagent-completion") {
    return "subagent";
  }
  if (provenance !== undefined && isCompletionReportInputProvenance(provenance)) {
    return "subagent";
  }
  if (provenance?.kind === "external_user") {
    return "user";
  }
  if (
    run.currentInboundEventKind === "user_request" ||
    run.currentInboundEventKind === "room_event"
  ) {
    return "user";
  }
  if (run.gatewayLocalUserIngress !== undefined && provenance === undefined) {
    return "user";
  }
  if (provenance?.kind === "inter_session") {
    return "user";
  }
  return "internal";
}

export function resolveWrapperGateCollectMs(settings: WrapperGateSettings): number {
  const raw = settings.collectMs;
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0
    ? Math.floor(raw)
    : DEFAULT_WRAPPER_GATE_COLLECT_MS;
}

export function resolveWrapperGateWarnMs(settings: WrapperGateSettings): number {
  const raw = settings.warnMs;
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0
    ? Math.floor(raw)
    : DEFAULT_WRAPPER_GATE_WARN_MS;
}

export function isWrapperGateEnabledForQueue(params: {
  mode: unknown;
  settings?: WrapperGateSettings;
}): boolean {
  if (params.settings?.enabled !== true) {
    return false;
  }
  return params.mode === "collect";
}

export function noteFollowupEnqueuedForWrapperGate(
  queue: WrapperGateQueueView,
  run: Pick<FollowupRun, "run">,
  now: number,
): void {
  if (!isWrapperGateEnabledForQueue({ mode: queue.mode, settings: queue.wrapperGateSettings })) {
    return;
  }
  const source = classifyWrapperGateFollowupSource(run);
  if (source === "internal") {
    return;
  }
  const settings = queue.wrapperGateSettings ?? {};
  const warnMs = resolveWrapperGateWarnMs(settings);
  if (source === "user") {
    const backstopAt = now + warnMs;
    const window = queue.wrapperGateWindow;
    if (window) {
      window.collectUntil = Math.min(window.collectUntil, now);
      window.drainAt = Math.min(window.drainAt, now);
      window.forceHandoffAt = Math.min(window.forceHandoffAt, backstopAt);
    } else {
      queue.wrapperGateWindow = {
        firstQueuedAt: now,
        collectUntil: now,
        forceHandoffAt: backstopAt,
        drainAt: now,
      };
    }
    return;
  }
  const existing = queue.wrapperGateWindow;
  if (existing) {
    return;
  }
  const collectMs = resolveWrapperGateCollectMs(settings);
  const collectUntil = now + collectMs;
  const forceHandoffAt = collectUntil + warnMs;
  queue.wrapperGateWindow = {
    firstQueuedAt: now,
    collectUntil,
    forceHandoffAt,
    drainAt: collectUntil,
  };
}

export function resolveWrapperGateDrainBoundary(
  queue: WrapperGateQueueView,
  now: number,
): { drainAt: number } | undefined {
  if (!isWrapperGateEnabledForQueue({ mode: queue.mode, settings: queue.wrapperGateSettings })) {
    return undefined;
  }
  const window = queue.wrapperGateWindow;
  if (!window) {
    return undefined;
  }
  return { drainAt: Math.max(window.drainAt, now) };
}

const WRAPPER_GATE_HOLD_POLL_MS = 250;

export function waitForWrapperGateDrainBoundary(
  queue: WrapperGateQueueView,
  abortSignal?: AbortSignal,
): Promise<boolean> {
  const signal = abortSignal;
  const initial = resolveWrapperGateDrainBoundary(queue, Date.now());
  if (!initial || initial.drainAt <= Date.now() || signal?.aborted) {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let held = false;
    const finish = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      signal?.removeEventListener("abort", finish);
      resolve(held);
    };
    const check = () => {
      if (signal?.aborted) {
        finish();
        return;
      }
      const boundary = resolveWrapperGateDrainBoundary(queue, Date.now());
      if (!boundary) {
        finish();
        return;
      }
      const remaining = boundary.drainAt - Date.now();
      if (remaining <= 0) {
        finish();
        return;
      }
      held = true;
      timer = setTimeout(check, Math.min(remaining, WRAPPER_GATE_HOLD_POLL_MS));
      if (typeof timer === "object" && timer && "unref" in timer) {
        (timer as { unref: () => void }).unref();
      }
    };
    signal?.addEventListener("abort", finish, { once: true });
    check();
  });
}
