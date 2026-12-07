// Can Arda Yetiş
import { assert, assertEquals } from "jsr:@std/assert@1";
import { parseRules } from "../proxy/chaos.ts";
import { BASE_RATE, isScenario, ratesFor, SCENARIOS } from "./scenario.ts";

Deno.test("every scenario's fault rules are valid proxy chaos rules with a TTL", () => {
  for (const [name, s] of Object.entries(SCENARIOS)) {
    const rules = parseRules({ rules: s.rules.map((r) => ({ ...r, ttlSec: 150 })) }, 0);
    assertEquals(rules.length, s.rules.length, name);
    assert(rules.every((r) => r.expiresAt === 150_000), name);
  }
});

Deno.test("each incident injects something on a known endpoint; normal injects nothing", () => {
  for (const [name, s] of Object.entries(SCENARIOS)) {
    if (name === "normal") {
      assertEquals([s.rules, s.surge, s.injected, s.symptom], [[], {}, [], null]);
      continue;
    }
    assert(s.injected.length > 0 && s.symptom !== null, name);
    assert(s.injected.every((e) => e in BASE_RATE), name);
  }
});

Deno.test("traffic surge multiplies only its endpoint, and only in the fault phase", () => {
  const s = SCENARIOS["traffic-surge"];
  assertEquals(ratesFor(s, false), BASE_RATE);
  assertEquals(ratesFor(s, true)["GET /api/tasks"], 12);
  assertEquals(ratesFor(s, true)["POST /api/tasks"], 2);
});

Deno.test("the db slowdown delays above the 500 ms p95 threshold", () => {
  assert(SCENARIOS["db-slowdown"].rules.every((r) => (r.delayMs ?? 0) > 500));
  assert(isScenario("db-slowdown") && !isScenario("db"));
});
