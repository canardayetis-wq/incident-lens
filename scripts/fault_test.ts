// Can Arda Yetiş
import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { withFault } from "./fault.ts";

Deno.test("withFault clears the fault when the traffic call fails", async () => {
  const calls: string[] = [];
  await assertRejects(() =>
    withFault(
      () => Promise.resolve(void calls.push("enable")),
      () => Promise.resolve(void calls.push("disable")),
      () => Promise.reject(new TypeError("fetch failed")),
    ), TypeError);
  assertEquals(calls, ["enable", "disable"]);
});

Deno.test("withFault returns onset before resolution on success", async () => {
  const { onset, resolved } = await withFault(
    () => Promise.resolve(),
    () => Promise.resolve(),
    () => new Promise((r) => setTimeout(r, 5)),
  );
  assertEquals(onset <= resolved, true);
});
