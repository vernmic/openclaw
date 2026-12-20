import { afterEach, describe, expect, it } from "vitest";
import { clearFollowupQueue, getFollowupQueue } from "./state.js";
import type { FollowupRun } from "./types.js";
import {
  classifyWrapperGateFollowupSource,
  noteFollowupEnqueuedForWrapperGate,
  resolveWrapperGateDrainBoundary,
  waitForWrapperGateDrainBoundary,
} from "./wrapper-gate.js";

const KEY = "agent:test:wrapper-gate-queue";

function makeQueue(params?: {
  mode?: string;
  enabled?: boolean;
  collectMs?: number;
  warnMs?: number;
}) {
  return getFollowupQueue(KEY, {
    mode: (params?.mode ?? "collect") as "collect",
    wrapperGate: {
      enabled: params?.enabled ?? true,
      ...(params?.collectMs === undefined ? {} : { collectMs: params.collectMs }),
      ...(params?.warnMs === undefined ? {} : { warnMs: params.warnMs }),
    },
  });
}

function subagentRun(marker?: "handoff" | "provenance"): Pick<FollowupRun, "run"> {
  if (marker === "provenance") {
    return {
      run: {
        inputProvenance: { kind: "inter_session", sourceTool: "subagent_announce" },
      } as FollowupRun["run"],
    };
  }
  return {
    run: {
      trustedInternalHandoff: { kind: "subagent-completion" },
    } as FollowupRun["run"],
  };
}

function userRun(): Pick<FollowupRun, "run"> {
  return { run: { inputProvenance: { kind: "external_user" } } as FollowupRun["run"] };
}

afterEach(() => {
  clearFollowupQueue(KEY, "reset");
});

describe("classifyWrapperGateFollowupSource", () => {
  it("classifies trusted handoff and provenance markers as subagent sources", () => {
    expect(classifyWrapperGateFollowupSource(subagentRun("handoff"))).toBe("subagent");
    expect(classifyWrapperGateFollowupSource(subagentRun("provenance"))).toBe("subagent");
  });

  it("SETTLED (s1c4): qualifier whitelist - U-qualifiers open the backstop, S-qualifiers the collection window, no qualifier no window", () => {
    const telegramRun = {
      run: {},
      currentInboundEventKind: "user_request",
    } as Pick<FollowupRun, "run" | "currentInboundEventKind" | "gatewayLocalUserIngress">;
    expect(classifyWrapperGateFollowupSource(telegramRun)).toBe("user");

    const webchatRun = {
      run: {},
      gatewayLocalUserIngress: { kind: "gateway-local-user-ingress" },
    } as Pick<FollowupRun, "run" | "currentInboundEventKind" | "gatewayLocalUserIngress">;
    expect(classifyWrapperGateFollowupSource(webchatRun)).toBe("user");

    const adminSystemSendOnIngress = {
      run: { inputProvenance: { kind: "internal_system", sourceTool: "exec" } },
      gatewayLocalUserIngress: { kind: "gateway-local-user-ingress" },
    } as Pick<FollowupRun, "run" | "currentInboundEventKind" | "gatewayLocalUserIngress">;
    expect(classifyWrapperGateFollowupSource(adminSystemSendOnIngress)).toBe("internal");

    const sessionsSendRun = {
      run: { inputProvenance: { kind: "inter_session", sourceTool: "sessions_send" } },
    } as Pick<FollowupRun, "run">;
    expect(classifyWrapperGateFollowupSource(sessionsSendRun)).toBe("user");

    const mediatedCompletionRun = {
      run: { inputProvenance: { kind: "inter_session", sourceTool: "image_generate" } },
    } as Pick<FollowupRun, "run">;
    expect(classifyWrapperGateFollowupSource(mediatedCompletionRun)).toBe("subagent");

    const heartbeatRun = {
      run: { inputProvenance: { kind: "internal_system", sourceTool: "heartbeat" } },
    } as Pick<FollowupRun, "run">;
    expect(classifyWrapperGateFollowupSource(heartbeatRun)).toBe("internal");
    const cronRun = {
      run: { inputProvenance: { kind: "internal_system", sourceTool: "cron-event" } },
    } as Pick<FollowupRun, "run">;
    expect(classifyWrapperGateFollowupSource(cronRun)).toBe("internal");

    const unmarkedRun = { run: {} } as Pick<FollowupRun, "run">;
    expect(classifyWrapperGateFollowupSource(unmarkedRun)).toBe("internal");

    const groupTopicRoomEventRun = {
      run: {},
      currentInboundEventKind: "room_event",
    } as Pick<FollowupRun, "run" | "currentInboundEventKind" | "gatewayLocalUserIngress">;
    expect(classifyWrapperGateFollowupSource(groupTopicRoomEventRun)).toBe("user");
  });

  it("classifies external users, waiting inter-session parties, and unmarked runs", () => {
    expect(classifyWrapperGateFollowupSource(userRun())).toBe("user");
    expect(
      classifyWrapperGateFollowupSource({
        run: {
          inputProvenance: { kind: "inter_session", sourceTool: "other" },
        } as FollowupRun["run"],
      }),
    ).toBe("user");
    expect(classifyWrapperGateFollowupSource({ run: {} as FollowupRun["run"] })).toBe("internal");
  });
});

describe("noteFollowupEnqueuedForWrapperGate", () => {
  it("opens a fixed window at the first subagent delivery and never extends it", () => {
    const queue = makeQueue({ collectMs: 1000, warnMs: 2000 });
    noteFollowupEnqueuedForWrapperGate(queue, subagentRun(), 10_000);
    expect(queue.wrapperGateWindow).toEqual({
      firstQueuedAt: 10_000,
      collectUntil: 11_000,
      forceHandoffAt: 13_000,

      drainAt: 11_000,
    });
    noteFollowupEnqueuedForWrapperGate(queue, subagentRun("provenance"), 12_500);
    expect(queue.wrapperGateWindow?.forceHandoffAt).toBe(13_000);
    expect(queue.wrapperGateWindow?.firstQueuedAt).toBe(10_000);
  });

  it("user input bypasses remaining collection and clamps the deadline to its own backstop", () => {
    const queue = makeQueue({ collectMs: 1000, warnMs: 2000 });
    noteFollowupEnqueuedForWrapperGate(queue, subagentRun(), 10_000);
    noteFollowupEnqueuedForWrapperGate(queue, userRun(), 10_400);
    expect(queue.wrapperGateWindow?.collectUntil).toBe(10_400);
    expect(queue.wrapperGateWindow?.drainAt).toBe(10_400);
    expect(queue.wrapperGateWindow?.forceHandoffAt).toBe(12_400);
  });

  it("a user message without an open window opens only the two-minute backstop", () => {
    const queue = makeQueue({ warnMs: 3000 });
    noteFollowupEnqueuedForWrapperGate(queue, userRun(), 50_000);
    expect(queue.wrapperGateWindow).toEqual({
      firstQueuedAt: 50_000,
      collectUntil: 50_000,
      forceHandoffAt: 53_000,
      drainAt: 50_000,
    });
  });

  it("stays idle when disabled, in non-collect modes, or for internal sources", () => {
    const disabled = makeQueue({ enabled: false, collectMs: 1000 });
    noteFollowupEnqueuedForWrapperGate(disabled, subagentRun(), 1);
    expect(disabled.wrapperGateWindow).toBeUndefined();

    const followupMode = getFollowupQueue(KEY, {
      mode: "followup",
      wrapperGate: { enabled: true },
    });
    noteFollowupEnqueuedForWrapperGate(followupMode, subagentRun(), 1);
    expect(followupMode.wrapperGateWindow).toBeUndefined();

    const collect = makeQueue({ enabled: true });
    noteFollowupEnqueuedForWrapperGate(collect, { run: {} as FollowupRun["run"] }, 1);
    expect(collect.wrapperGateWindow).toBeUndefined();
  });
});

describe("drain boundary wait", () => {
  it("resolves undefined boundary without a window and reports the fixed drainAt with one", () => {
    const queue = makeQueue({ enabled: true, collectMs: 1000, warnMs: 500 });
    expect(resolveWrapperGateDrainBoundary(queue, 5)).toBeUndefined();
    noteFollowupEnqueuedForWrapperGate(queue, subagentRun(), 10_000);

    expect(resolveWrapperGateDrainBoundary(queue, 10_500)).toEqual({ drainAt: 11_000 });
  });

  it("holds until the fixed boundary and reports the hold", async () => {
    const queue = makeQueue({ enabled: true, collectMs: 60, warnMs: 30 });
    noteFollowupEnqueuedForWrapperGate(queue, subagentRun(), Date.now());
    const startedAt = Date.now();
    const held = await waitForWrapperGateDrainBoundary(queue);
    expect(held).toBe(true);

    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(50);
  });

  it("wakes early when a user bypass pulls the boundary to now", async () => {
    const queue = makeQueue({ enabled: true, collectMs: 1_000, warnMs: 30 });
    noteFollowupEnqueuedForWrapperGate(queue, subagentRun(), Date.now());
    const wait = waitForWrapperGateDrainBoundary(queue);
    await new Promise((resolve) => setTimeout(resolve, 40));
    noteFollowupEnqueuedForWrapperGate(queue, userRun(), Date.now());
    const startedAt = Date.now();
    await wait;
    expect(Date.now() - startedAt).toBeLessThan(900);
  });
});
