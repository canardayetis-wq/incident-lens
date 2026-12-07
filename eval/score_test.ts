import { scoreAnswer } from "./score.ts";

const start = "2026-12-05T22:38:15Z";
const end = "2026-12-05T22:40:45Z";
const target = {
  endpoint: "POST /api/tasks",
  metric: "errorRatio",
  from: start,
  to: end,
};
const incident = {
  incident: "sample",
  snapshotSha256: "test",
  verdict: "incident" as const,
  expected: [target],
};
const finding = { ...target, status: "accepted", unsupportedNumbers: [] };

Deno.test("quality requires a grounded verdict, endpoint, metric and onset", () => {
  const answer = {
    verdictState: "incident",
    accepted: 1,
    rejected: 0,
    findings: [finding],
  };
  if (!scoreAnswer(incident, answer).qualityPass) {
    throw new Error("Expected the exact finding to pass");
  }

  const shifted = { ...finding, from: "2026-12-05T22:38:46Z" };
  const late = scoreAnswer(incident, { ...answer, findings: [shifted] });
  if (
    late.qualityPass || late.endpointMetricMatches !== 1 ||
    late.timedMatches !== 0
  ) {
    throw new Error(
      "A correct endpoint with an onset outside tolerance must only get endpoint credit",
    );
  }

  const rejected = {
    ...finding,
    status: "rejected",
    unsupportedNumbers: ["72.3"],
  };
  const unsupported = scoreAnswer(incident, {
    verdictState: "unsupported_verdict",
    accepted: 0,
    rejected: 1,
    findings: [rejected],
  });
  if (
    unsupported.qualityPass || unsupported.endpointMetricMatches !== 0 ||
    unsupported.unsupportedNumbers !== 1
  ) {
    throw new Error("Rejected findings must not earn accuracy credit");
  }
});

Deno.test("normal control requires a no-incident verdict and no findings", () => {
  const fixture = {
    ...incident,
    verdict: "no_incident" as const,
    expected: [],
  };
  if (
    !scoreAnswer(fixture, {
      verdictState: "no_incident",
      accepted: 0,
      rejected: 0,
      findings: [],
    }).qualityPass
  ) {
    throw new Error("A correctly silent normal control must pass");
  }
  const falsePositive = scoreAnswer(fixture, {
    verdictState: "incident",
    accepted: 1,
    rejected: 0,
    findings: [finding],
  });
  if (falsePositive.qualityPass || falsePositive.unexpectedAccepted !== 1) {
    throw new Error("Expected a false positive");
  }
});
