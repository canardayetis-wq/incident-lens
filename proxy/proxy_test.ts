// Can Arda Yetiş
import { assertEquals, assertMatch, assertThrows } from "jsr:@std/assert@1";
import { Metrics, routeOf } from "./metrics.ts";
import { matchRule, parseRules } from "./chaos.ts";

Deno.test("routeOf normalises ids and unknown paths", () => {
  assertEquals(routeOf("/api/tasks"), "/api/tasks");
  assertEquals(routeOf("/api/tasks/42"), "/api/tasks/{id}");
  assertEquals(
    routeOf("/api/tasks/42/attachment"),
    "/api/tasks/{id}/attachment",
  );
  assertEquals(routeOf("/auth/login"), "/auth/login");
  assertEquals(routeOf("/secret/123"), "other");
});

Deno.test("Metrics renders counters and cumulative buckets", () => {
  const m = new Metrics();
  m.observe("POST", "/api/tasks", 500, 0.02);
  m.observe("POST", "/api/tasks", 201, 0.3);
  const text = m.render();
  assertMatch(
    text,
    /tasks_http_requests_total\{method="POST",route="\/api\/tasks",status="500"\} 1/,
  );
  assertMatch(
    text,
    /_bucket\{method="POST",route="\/api\/tasks",le="0.025"\} 1/,
  );
  assertMatch(text, /_bucket\{method="POST",route="\/api\/tasks",le="0.5"\} 2/);
  assertMatch(
    text,
    /_bucket\{method="POST",route="\/api\/tasks",le="\+Inf"\} 2/,
  );
  assertMatch(text, /_count\{method="POST",route="\/api\/tasks"\} 2/);
});

Deno.test("error series start at 0, so rate() counts the first failure in both counters", () => {
  const m = new Metrics();
  m.observe("POST", "/api/tasks", 201, 0.01);
  const text = m.render();
  assertMatch(text, /requests_total\{[^}]*status="500"\} 0/);
  assertMatch(text, /errors_total\{[^}]*\} 0/);
});

Deno.test("chaos rules validate and match by method, route and probability", () => {
  const rules = parseRules({
    rules: [{ method: "post", route: "/api/tasks", status: 500 }],
  });
  assertEquals(rules[0].method, "POST");
  assertEquals(matchRule(rules, "POST", "/api/tasks")?.status, 500);
  assertEquals(matchRule(rules, "GET", "/api/tasks"), undefined);
  const half = parseRules({
    rules: [{ method: "GET", route: "/health", probability: 0.5 }],
  });
  assertEquals(matchRule(half, "GET", "/health", () => 0.7), undefined);
  assertEquals(matchRule(half, "GET", "/health", () => 0.2)?.route, "/health");
  assertThrows(() =>
    parseRules({ rules: [{ method: "GET", route: "/x", status: 42 }] })
  );
  assertThrows(() => parseRules({}));
});

Deno.test("a rule with ttlSec stops applying after it expires", () => {
  const rules = parseRules({
    rules: [{ method: "POST", route: "/api/tasks", status: 500, ttlSec: 10 }],
  }, 1_000);
  assertEquals(rules[0].expiresAt, 11_000);
  assertEquals(
    matchRule(rules, "POST", "/api/tasks", () => 0, 10_999)?.status,
    500,
  );
  assertEquals(
    matchRule(rules, "POST", "/api/tasks", () => 0, 11_000),
    undefined,
  );
  assertThrows(() =>
    parseRules({ rules: [{ method: "GET", route: "/x", ttlSec: 0 }] })
  );
});

Deno.test("errors counter starts at zero on a route and counts only 5xx", () => {
  const m = new Metrics();
  m.observe("POST", "/api/tasks", 201, 0.01);
  assertMatch(
    m.render(),
    /tasks_http_errors_total\{method="POST",route="\/api\/tasks"\} 0\n/,
  );
  m.observe("POST", "/api/tasks", 400, 0.01);
  m.observe("POST", "/api/tasks", 503, 0.01);
  assertMatch(
    m.render(),
    /tasks_http_errors_total\{method="POST",route="\/api\/tasks"\} 1\n/,
  );
});
