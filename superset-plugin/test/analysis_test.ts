// deno test superset-plugin/test/analysis_test.ts
import { assertEquals } from "jsr:@std/assert@1";
import { addMonthsUtc, analyze, BucketRow, grainToMonths, grainToMs, inferStepMs } from "../src/analysis.ts";

const M = 60_000;
const T0 = Date.UTC(2026, 11, 18, 10, 0, 0);
const row = (min: number, endpoint: string, requests: number, errors: number): BucketRow => ({
  time: T0 + min * M,
  endpoint,
  requests,
  errors,
});

Deno.test("grainToMs reads Superset time grains", () => {
  assertEquals(grainToMs("PT1S"), 1000);
  assertEquals(grainToMs("PT15S"), 15_000);
  assertEquals(grainToMs("PT1M"), M);
  assertEquals(grainToMs("PT5M"), 5 * M);
  assertEquals(grainToMs("PT1H"), 60 * M);
  assertEquals(grainToMs("P1D"), 24 * 60 * M);
  assertEquals(grainToMs("P1M"), undefined); // month: not a fixed length
  assertEquals(grainToMs("P1W"), 7 * 24 * 60 * M); // fixed in UTC; months use grainToMonths
  assertEquals(grainToMs("P"), undefined);
  assertEquals(grainToMs("PT"), undefined);
  assertEquals(grainToMs(undefined), undefined);
});

Deno.test("inferStepMs takes the smallest gap and falls back to one minute", () => {
  assertEquals(inferStepMs([T0, T0 + 3 * M, T0 + M, T0 + M]), M);
  assertEquals(inferStepMs([T0]), M);
  assertEquals(inferStepMs([]), M);
});

Deno.test("adjacent breaching buckets form one incident with totals and the peak", () => {
  const rows = [
    row(0, "POST /api/tasks", 60, 0),
    row(1, "POST /api/tasks", 60, 30),
    row(2, "POST /api/tasks", 60, 60),
    row(3, "POST /api/tasks", 60, 1), // 1.7%, below 5%
    row(0, "GET /api/tasks", 120, 0),
    row(1, "GET /api/tasks", 120, 0),
  ];
  const a = analyze(rows, { threshold: 0.05, minRequests: 5, stepMs: M });
  assertEquals(a.incidents.length, 1);
  const i = a.incidents[0];
  assertEquals([i.endpoint, i.start, i.end, i.buckets], ["POST /api/tasks", T0 + M, T0 + 3 * M, 2]);
  assertEquals([i.requests, i.errors, i.ratio, i.peak, i.peakTime], [120, 90, 0.75, 1, T0 + 2 * M]);
  assertEquals(a.endpoints.map((e) => [e.endpoint, e.status]), [
    ["POST /api/tasks", "breach"],
    ["GET /api/tasks", "ok"],
  ]);
  assertEquals([a.from, a.to], [T0, T0 + 4 * M]);
});

Deno.test("a missing bucket splits incidents", () => {
  const rows = [row(0, "e", 10, 5), row(2, "e", 10, 5)];
  const a = analyze(rows, { threshold: 0.05, minRequests: 1, stepMs: M });
  assertEquals(a.incidents.map((i) => [i.start, i.end]), [[T0, T0 + M], [T0 + 2 * M, T0 + 3 * M]]);
});

Deno.test("sparse buckets are not judged and break a run", () => {
  const rows = [row(0, "e", 10, 5), row(1, "e", 2, 2), row(2, "e", 10, 5)];
  const a = analyze(rows, { threshold: 0.05, minRequests: 5, stepMs: M });
  assertEquals(a.incidents.length, 2);
  assertEquals(a.endpoints[0].buckets.map((b) => b.sparse), [false, true, false]);

  const onlySparse = analyze([row(0, "f", 2, 2)], { threshold: 0.05, minRequests: 5 });
  assertEquals(onlySparse.endpoints[0].status, "sparse");
  assertEquals(onlySparse.incidents, []);
});

Deno.test("the threshold is exclusive and errors never exceed requests", () => {
  const atThreshold = analyze([row(0, "e", 100, 5)], { threshold: 0.05, minRequests: 1 });
  assertEquals(atThreshold.incidents, []);
  const capped = analyze([row(0, "e", 4, 9)], { threshold: 0.05, minRequests: 1 });
  assertEquals([capped.endpoints[0].errors, capped.incidents[0].ratio], [4, 1]);
});

Deno.test("duplicate rows for a bucket are added up; bad values count as 0", () => {
  const rows: BucketRow[] = [
    row(0, "e", 10, 1),
    row(0, "e", 10, 1),
    { time: T0 + M, endpoint: "e", requests: Number.NaN, errors: -3 },
    { time: Number.NaN, endpoint: "e", requests: 5, errors: 5 },
    { time: T0, endpoint: "", requests: 5, errors: 5 },
  ];
  const a = analyze(rows, { threshold: 0.5, minRequests: 1, stepMs: M });
  assertEquals(a.endpoints.length, 1);
  assertEquals(a.endpoints[0].buckets.map((b) => [b.requests, b.errors, b.ratio]), [[20, 2, 0.1], [0, 0, null]]);
  assertEquals(a.endpoints[0].status, "ok");
});

Deno.test("idle endpoints and empty data", () => {
  const idle = analyze([row(0, "e", 0, 0)], { threshold: 0.05, minRequests: 1 });
  assertEquals([idle.endpoints[0].status, idle.endpoints[0].ratio], ["idle", null]);
  const empty = analyze([], { threshold: 0.05, minRequests: 1 });
  assertEquals([empty.from, empty.to, empty.endpoints, empty.stepMs], [null, null, [], M]);
});

Deno.test("endpoints sort breach first, then by peak and traffic", () => {
  const rows = [
    row(0, "a", 10, 0),
    row(0, "b", 10, 2),
    row(0, "c", 10, 9),
    row(0, "d", 50, 0),
  ];
  const a = analyze(rows, { threshold: 0.05, minRequests: 1, stepMs: M });
  assertEquals(a.endpoints.map((e) => e.endpoint), ["c", "b", "d", "a"]);
});

Deno.test("the threshold is clamped to 0–1 and the step is inferred when not given", () => {
  const rows = [row(0, "e", 10, 10), row(5, "e", 10, 10), row(10, "e", 10, 10)];
  const a = analyze(rows, { threshold: 7, minRequests: 0 });
  assertEquals(a.stepMs, 5 * M);
  assertEquals(a.incidents, []); // nothing is above 100%
  const b = analyze(rows, { threshold: 0.5, minRequests: 1 });
  // With the inferred 5-minute step the three buckets are adjacent.
  assertEquals(b.incidents.map((i) => [i.buckets, i.end]), [[3, T0 + 15 * M]]);
  const c = analyze(rows, { threshold: 0.5, minRequests: 1, stepMs: M });
  assertEquals(c.incidents.length, 3); // with a 1-minute step they are not
});

Deno.test("calendar months: adjacent monthly buckets form one incident that ends on 1 April", () => {
  // Review finding 5: an inferred 28-day step ended January's bucket on 29 January.
  const rows = [0, 1, 2].map((m) => ({
    time: Date.UTC(2026, m, 1),
    endpoint: "POST /api/tasks",
    requests: 10,
    errors: 5,
  }));
  const a = analyze(rows, { threshold: 0.05, minRequests: 5, months: grainToMonths("P1M") });
  assertEquals(a.incidents.length, 1);
  assertEquals([a.incidents[0].start, a.incidents[0].end], [Date.UTC(2026, 0, 1), Date.UTC(2026, 3, 1)]);
  assertEquals(a.to, Date.UTC(2026, 3, 1));
  assertEquals([grainToMonths("P3M"), grainToMonths("P1Y"), grainToMonths("PT1M"), grainToMonths(null)], [
    3,
    12,
    undefined,
    undefined,
  ]);
  assertEquals(addMonthsUtc(Date.UTC(2026, 11, 1, 6), 1), Date.UTC(2027, 0, 1, 6));
});

Deno.test("weeks, also Superset's anchored week grains, are 7 days", () => {
  const week = 7 * 86_400_000;
  assertEquals(grainToMs("P1W"), week);
  assertEquals(grainToMs("1969-12-28T00:00:00Z/P1W"), week);
  assertEquals(grainToMs("P1W/1970-01-03T00:00:00Z"), week);
});
