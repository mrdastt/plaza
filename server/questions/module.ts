import type { PaseoApi } from "@getpaseo/client";
import { type AgentToolContext, defineAgentTool } from "@getpaseo/plugin/server";
import { questionInputSchema } from "../../shared/questions";
import type { ServerModule } from "../runner";
import { chatOf } from "../status/module";
import type { QuestionService } from "./service";

const OFF = { text: "Questions is off in Plaza settings, so nothing was asked. Go on with your own pick.", isError: true };

export function questionsModule(deps: { service: QuestionService; isOn: () => boolean; api: () => PaseoApi | undefined; onApi: (context: AgentToolContext) => void }): ServerModule {
  return {
    id: "questions",
    guideLine: "- Questions: for a decision the user should make, ask with 2 to 4 options and your pick (question_ask) and keep working on your pick. The user may answer in their own words or skip it; skipped, go on with your pick.",
    tools: [
      defineAgentTool({
        name: "question_ask",
        description:
          "Ask the user a decision without stopping: a question, 2 to 4 short options and the index of the one you recommend. It shows as a card in this chat (and a notification). Do not wait: carry on with your pick; the user's answer arrives later as a message starting 'Answer to your question' (one of your options, or their own words). The user may also skip it: then a message says so, and you go on with your pick; a skip is not an answer. Use it for real choices only, one at a time.",
        input: questionInputSchema,
        async execute(input, context) {
          if (!deps.isOn()) return OFF;
          deps.onApi(context);
          const chat = chatOf(context, "Questions");
          const question = await deps.service.ask(chat, input);
          if (typeof context.notifications?.send === "function") {
            void context.notifications
              .send({
                title: chat.title ? `Question from ${chat.title}` : "A chat has a question",
                body: input.question,
                key: `question-${question.id}`,
                open: { type: "agent", agentId: chat.id },
              })
              .catch((error) => console.error("plaza questions: notification failed", error));
          }
          return { text: `Asked. Go on with "${input.options[input.recommended]}" for now; the answer comes as a message.` };
        },
      }),
    ],
    start: () => deps.service.start(deps.api),
  };
}
