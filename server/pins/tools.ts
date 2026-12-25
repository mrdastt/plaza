import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import { applyPinsSchema, pinForChat, pinKeySchema, upsertPinSchema } from "../../shared/pins";
import type { PinSnapshot } from "../../shared/rpc";
import type { PinStore } from "./store";

// Parts are older MIT code, see LICENSE. Same four tool names and input shapes as the registry's
// Pins plugin, so agents' habits keep working; `path` is the one addition (a file instead of a link).
const OWNERS = "kept:true pins belong to the user: never remove them. source:repo pins come from .paseo/pins.json: edit that file instead.";
const LINKS = "Links must be http(s), reachable from the user's device, and hold no secrets.";
export const PIN_GUIDANCE = [
  "Pins are the links and files of this chat that the user will want to open again: a running preview, a pull request to review, a report you wrote.",
  "Pin them when you hand them off; a passing mention needs no pin. Reuse the key of a pin with the same purpose instead of adding another.",
  OWNERS,
  "Use notify {id, reason} only for a real change to an existing pin. Use pins_apply for several changes and for sections.",
  LINKS,
].join(" ");

const OFF = "Pins is off in Plaza settings, so nothing was changed.";

/** A chat's list as its tools return it. */
const listForChat = ({ pins, sections, repoError }: Omit<PinSnapshot, "on">) => ({
  pins: pins.map(pinForChat),
  sections,
  ...(repoError ? { repoError } : {}),
});

export function createPinTools(store: PinStore, isOn: () => boolean) {
  const guard = <T>(run: () => Promise<T>) => (isOn() ? run() : Promise.resolve(null));
  const off = { text: OFF, isError: true };
  return [
    defineAgentTool({
      name: "pins_list",
      description: `List this chat's pins and sections. Other chats have their own. ${OWNERS}`,
      input: z.object({}).strict(),
      async execute(_input, context) {
        const result = await guard(() => store.snapshot(context.agent.id));
        return result ? { structuredContent: listForChat(result) } : off;
      },
    }),
    defineAgentTool({
      name: "pins_upsert",
      description: `Create or update one pin by a stable purpose key: a link (url) or a file (path). ${PIN_GUIDANCE}`,
      input: upsertPinSchema,
      async execute(input, context) {
        const result = await guard(() => store.upsert(context.agent.id, input));
        return result ? { text: `${result.status}: ${result.pin.title} (${result.pin.key})`, structuredContent: { status: result.status, notified: result.notified, pin: pinForChat(result.pin) } } : off;
      },
    }),
    defineAgentTool({
      name: "pins_apply",
      description: `Apply several pin, section and notify changes at once; all or nothing. sections.upsert creates or renames, sections.remove ungroups without deleting pins. Pins you don't mention stay. Returns the new list. Fields as in pins_upsert. ${LINKS.slice(0, -1)}; url or path, not both.`,
      input: applyPinsSchema,
      async execute(input, context) {
        const result = await guard(() => store.apply(context.agent.id, input));
        return result ? { structuredContent: listForChat(result) } : off;
      },
    }),
    defineAgentTool({
      name: "pins_remove",
      description: `Remove a pin that is out of date, by key. A missing key is already gone. ${OWNERS}`,
      input: z.object({ key: pinKeySchema }).strict(),
      async execute({ key }, context) {
        const result = await guard(() => store.remove(context.agent.id, key));
        return result ? { text: `${result.status}: ${key}`, structuredContent: { status: result.status, key } } : off;
      },
    }),
  ];
}
