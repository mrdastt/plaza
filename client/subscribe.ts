// A plugin subscription that outlives the daemon closing it. Paseo re-subscribes after a lost
// connection, but when the plugin stops (a reload, a daemon restart, a subscribe that reached
// the daemon before Plaza was ready) it closes the subscription for good. Without this, the
// panel's status, task and pin counts froze at the last event until the app restarted.
import type { PluginSubscriptionContract, SubscriptionEvent } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";

type Subscribe = PluginClientContext["subscribe"];

const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;

/** Subscribes, and again after every close (1 s, doubling to 30 s; back to 1 s once an event
 * arrives) until the returned cleanup runs. Null when the app has no subscriptions. */
export function keepSubscribed<Contract extends PluginSubscriptionContract>(
  client: { subscribe?: Subscribe },
  contract: Contract,
  onEvent: (event: SubscriptionEvent<Contract>) => void,
  what: string,
): (() => void) | null {
  if (typeof client.subscribe !== "function") return null;
  let release: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let delay = FIRST_RETRY_MS;
  let stopped = false;
  const open = () => {
    timer = null;
    if (stopped) return;
    release = client.subscribe!(
      contract,
      {} as never,
      (event) => {
        delay = FIRST_RETRY_MS;
        onEvent(event as SubscriptionEvent<Contract>);
      },
      {
        onClosed: ({ error }) => {
          release = null;
          if (stopped) return;
          if (error) console.error(`plaza: ${what} stopped, subscribing again`, error);
          timer = setTimeout(open, delay);
          delay = Math.min(delay * 2, MAX_RETRY_MS);
        },
      },
    );
  };
  open();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    release?.();
    release = null;
  };
}
