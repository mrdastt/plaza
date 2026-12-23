/** Broadcast to every open subscriber; a subscriber that fails is dropped. */
export function channel<Event>() {
  const pushes = new Set<(event: Event) => Promise<void>>();
  return {
    add(push: (event: Event) => Promise<void>, signal: AbortSignal) {
      pushes.add(push);
      signal.addEventListener("abort", () => pushes.delete(push), { once: true });
    },
    send(event: Event) {
      for (const push of pushes) void push(event).catch(() => pushes.delete(push));
    },
  };
}
