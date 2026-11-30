import type { FailoverSignal } from "./signal.js";

/** One row of the plan-quota discriminator table: exact provider codes, never message prose. */
export type QuotaExhaustionCase = {
  id: string;
  signal: Pick<FailoverSignal, "status" | "code" | "errorType" | "message" | "details">;
  expected: "quota" | "rate_limit" | "other";
};

export const quotaExhaustionCases: readonly QuotaExhaustionCase[] = [
  {
    id: "quota-code-insufficient-quota",
    signal: { status: 429, code: "insufficient_quota" },
    expected: "quota",
  },
  {
    id: "quota-detail-insufficient-quota",
    signal: { status: 429, details: ["insufficient_quota"] },
    expected: "quota",
  },
  {
    id: "quota-body-zai-1308",
    signal: {
      status: 429,
      message: '{"code":1308,"msg":"The current subscription plan does not support this model"}',
    },
    expected: "quota",
  },
  {
    id: "quota-body-zai-1113",
    // Same shape the original carry matched: a string code nested under error. A bare
    // numeric 1113 is upstream's auth classification, which already advances the fallback.
    signal: {
      status: 429,
      message: '{"error":{"code":"1113","message":"Insufficient balance or no resource package"}}',
    },
    expected: "quota",
  },
  {
    id: "rate-limit-zai-1302-short-window",
    signal: { status: 429, message: '{"code":1302,"msg":"The current request is rate limited"}' },
    expected: "rate_limit",
  },
  {
    id: "rate-limit-zai-1313-fair-use",
    signal: { status: 429, message: '{"code":1313,"msg":"The request is too frequent"}' },
    expected: "rate_limit",
  },
  {
    id: "rate-limit-ordinary-429",
    signal: { status: 429, message: "429 Too Many Requests" },
    expected: "rate_limit",
  },
  {
    id: "other-plain-failure",
    signal: { message: "the request failed" },
    expected: "other",
  },
];
