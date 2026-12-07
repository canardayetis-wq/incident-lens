import type { ArmSummary, ReplayOutcome } from "../bench/runner.ts";

type ExpectedFinding = {
  endpoint: string;
  metric: string;
  from: string;
  to: string;
};
type Fixture = {
  incident: string;
  snapshotSha256: string;
  verdict: "incident" | "no_incident";
  expected: ExpectedFinding[];
};
type Answer = Pick<ReplayOutcome, "verdictState" | "accepted" | "rejected"> & {
  findings: Array<
    ExpectedFinding & { status: string; unsupportedNumbers: string[] }
  >;
};

const fixtures = JSON.parse(
  await Deno.readTextFile(
    new URL("../fixtures/scenarios.json", import.meta.url),
  ),
) as Fixture[];
const onsetToleranceMs = 30_000;

export function scoreAnswer(fixture: Fixture, answer: Answer) {
  const accepted = answer.findings.filter((finding) =>
    finding.status === "accepted"
  );
  const expected = fixture.expected.map((target) => {
    const start = Date.parse(target.from);
    const end = Date.parse(target.to);
    const candidates = accepted
      .filter((finding) =>
        finding.endpoint === target.endpoint && finding.metric === target.metric
      )
      .map((finding) => {
        const from = Date.parse(finding.from);
        const to = Date.parse(finding.to);
        const overlap = Math.max(0, Math.min(to, end) - Math.max(from, start));
        return {
          onsetErrorSeconds: Number.isFinite(from)
            ? (from - start) / 1000
            : null,
          overlapRatio: overlap > 0
            ? overlap / (Math.max(to, end) - Math.min(from, start))
            : 0,
          timeMatch: overlap > 0 && Math.abs(from - start) <= onsetToleranceMs,
        };
      })
      .sort((a, b) =>
        Number(b.timeMatch) - Number(a.timeMatch) ||
        b.overlapRatio - a.overlapRatio
      );
    return {
      ...target,
      endpointMetricMatch: candidates.length > 0,
      bestTime: candidates[0] ?? null,
    };
  });
  const unexpectedAccepted =
    accepted.filter((finding) =>
      !fixture.expected.some((target) =>
        finding.endpoint === target.endpoint && finding.metric === target.metric
      )
    ).length;
  const verdictCorrect = answer.verdictState === fixture.verdict;
  const timedMatches =
    expected.filter((target) => target.bestTime?.timeMatch).length;
  return {
    verdictCorrect,
    expectedFindings: expected.length,
    endpointMetricMatches:
      expected.filter((target) => target.endpointMetricMatch).length,
    timedMatches,
    unexpectedAccepted,
    rejectedFindings: answer.rejected,
    unsupportedNumbers: answer.findings.reduce(
      (total, finding) => total + finding.unsupportedNumbers.length,
      0,
    ),
    qualityPass: verdictCorrect && timedMatches === expected.length &&
      unexpectedAccepted === 0 && answer.rejected === 0,
    expected,
  };
}

const readJson = async (path: string): Promise<unknown> =>
  JSON.parse(await Deno.readTextFile(path));

async function readAnswer(
  dir: string,
  arm: ArmSummary["arm"],
): Promise<Answer | null> {
  for (const file of [`arm-${arm}.json`, `${arm}.json`]) {
    try {
      const record = await readJson(`${dir}/${file}`) as {
        final: Answer | null;
      } | ArmSummary[];
      return Array.isArray(record) ? null : record.final;
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) {
        throw error;
      }
    }
  }
  return null;
}

async function scoreRun(dir: string) {
  const config = await readJson(`${dir}/config.json`) as {
    incident: string;
    snapshotSha256: string;
  };
  const fixture = fixtures.find((entry) =>
    entry.incident === config.incident &&
    entry.snapshotSha256 === config.snapshotSha256
  );
  if (!fixture) {
    throw new Error(
      `No fixture matches the incident and snapshot fingerprint: ${config.incident}`,
    );
  }
  const rows = await readJson(`${dir}/summary.json`) as ArmSummary[];
  const arms = await Promise.all(rows.map(async (row) => {
    const answer = await readAnswer(dir, row.arm);
    const exclusions: string[] = [];
    if (!answer) exclusions.push("missing detailed answer");
    if (row.status !== "complete" || !row.complete || row.unresolvedCalls > 0) {
      exclusions.push("incomplete investigation");
    }
    if (row.modelMatches !== true) {
      exclusions.push("requested model unverified");
    }
    return {
      arm: row.arm,
      calls: row.calls,
      tokens: {
        input: row.inputTokens,
        cacheWrite: row.cacheCreationTokens,
        cacheRead: row.cacheReadTokens,
        output: row.outputTokens,
        total: row.totalTokens,
      },
      wallMs: row.wallMs,
      exclusions,
      quality: answer && exclusions.length === 0
        ? scoreAnswer(fixture, answer)
        : null,
    };
  }));
  return {
    incident: fixture.incident,
    expectedVerdict: fixture.verdict,
    onsetToleranceSeconds: onsetToleranceMs / 1000,
    arms,
  };
}

if (import.meta.main) {
  if (Deno.args.length !== 1) {
    console.error(
      "Usage: deno run --allow-read eval/score.ts <benchmark run directory>",
    );
    Deno.exit(2);
  }
  console.log(JSON.stringify(await scoreRun(Deno.args[0]), null, 2));
}
