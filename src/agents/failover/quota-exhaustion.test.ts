import { describe, expect, it } from "vitest";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import {
  classifyProviderUsageLimit,
  resolveAdvanceOnQuotaExhausted,
} from "./classification-rules.js";
import { quotaExhaustionCases } from "./failover-classification.quota.cases.js";

function configWith(advance: boolean): OpenClawConfig {
  return {
    agents: { defaults: { embeddedAgent: { advanceOnQuotaExhausted: advance } } },
  } as OpenClawConfig;
}

describe("plan-quota discriminator", () => {
  it.each(quotaExhaustionCases)("$id => $expected", ({ signal, expected }) => {
    expect(classifyProviderUsageLimit(signal)).toBe(expected);
  });

  it("leaves the advance gate off unless the operator opts in", () => {
    expect(resolveAdvanceOnQuotaExhausted(undefined)).toBe(false);
    expect(resolveAdvanceOnQuotaExhausted({} as OpenClawConfig)).toBe(false);
    expect(resolveAdvanceOnQuotaExhausted(configWith(false))).toBe(false);
    expect(resolveAdvanceOnQuotaExhausted(configWith(true))).toBe(true);
  });
});
