// Can Arda Yetiş
import type { Task } from "./schema.ts";

export type TaskEvent = {
  type: "created" | "updated" | "deleted" | "restored";
  userId: number;
  task: Task;
};
type Listener = (event: TaskEvent) => void | Promise<void>;

/**
 * The task routes announce every change here. Features that care (the WebSocket push of
 * Bonus 13, the cache invalidation of Bonus 16) listen, so the routes do not need to
 * know about them. A failing listener is logged and never breaks the request.
 */
export class TaskEvents {
  #listeners = new Set<Listener>();

  on(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async emit(event: TaskEvent) {
    for (const listener of this.#listeners) {
      try {
        await listener(event);
      } catch (err) {
        console.error("task event listener failed", err);
      }
    }
  }
}
