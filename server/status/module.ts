import { type AgentToolContext, defineAgentTool } from "@getpaseo/plugin/server";
import { statusInputSchema } from "../../shared/status";
import type { ServerModule } from "../runner";
import type { StatusService } from "./service";

const OFF = { text: "Status is off in Plaza settings, so nothing was shown.", isError: true };

export function chatOf(context: AgentToolContext, part: string) {
  if (!context.agent.workspaceId) throw new Error(`${part} needs a Paseo workspace.`);
  return { id: context.agent.id, workspaceId: context.agent.workspaceId, title: context.agent.title };
}

export function statusModule(deps: { service: StatusService; isOn: () => boolean; onApi: (context: AgentToolContext) => void }): ServerModule {
  return {
    id: "status",
    guideLine: "- Status: in every turn, also on a reply after done, set a one-line status with status_set before your first other tool call, and a new one when you start something new. End it with status_set done:true and a new one-line summary. If status_set is listed as deferred, load it first.",
    tools: [
      defineAgentTool({
        name: "status_set",
        description:
          "Show the user what you are doing now, in a few words, beside this chat in Paseo. Call it when you start something new, also on a reply after done, and once at the end with done:true and a new one-line summary. The user sees only the newest status; don't repeat the same one.",
        input: statusInputSchema,
        async execute(input, context) {
          if (!deps.isOn()) return OFF;
          deps.onApi(context);
          const entry = await deps.service.set(chatOf(context, "Status"), input);
          return { text: entry.state === "done" ? "Done. The summary is shown." : "Status shown." };
        },
      }),
    ],
    start() {
      void deps.service.load().catch((error) => console.error("plaza status: loading failed", error));
      return () => deps.service.clearMetadata();
    },
  };
}
