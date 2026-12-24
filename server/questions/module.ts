import type { PaseoApi } from "@getpaseo/client";
import { type AgentToolContext, type AgentToolDefinition, defineAgentTool } from "@getpaseo/plugin/server";
import { questionInputSchema } from "../../shared/questions";
import type { ServerModule } from "../runner";
import { chatOf } from "../status/module";
import type { QuestionService } from "./service";

const OFF = { text: "Questions is off in Plaza settings, so nothing was asked. Go on with your own pick.", isError: true };

/** Any Plaza tool, with the chat's news of discarded questions as a last line of its result. A call that
 * failed or was cancelled leaves the news for the next one. Some chats read only the text and some only the
 * structured part, so it goes in both; a result without text gets its data as text, which the line would hide. */
export const withNews = (service: QuestionService, tool: AgentToolDefinition): AgentToolDefinition => ({
  ...tool,
  async execute(input, context) {
    const result = await tool.execute(input, context);
    if (context.signal.aborted) return result;
    const news = await service.news(context.agent.id).catch((error) => {
      console.error("plaza questions: reading discarded ones failed", error);
      return null;
    });
    if (!news) return result;
    const { text, structuredContent: data } = result;
    return {
      ...result,
      text: `${text ?? JSON.stringify(data)}\n${news}`,
      ...(data ? { structuredContent: { ...data, note: news } } : {}),
    };
  },
});

export function questionsModule(deps: { service: QuestionService; isOn: () => boolean; api: () => PaseoApi | undefined; onApi: (context: AgentToolContext) => void }): ServerModule {
  return {
    id: "questions",
    guideLine: "- Questions: for a decision the user should make, ask with 2 to 4 options and your pick (question_ask) and keep working on your pick. The user may answer in their own words, skip or discard it; skipped or discarded, go on with your pick.",
    tools: [
      defineAgentTool({
        name: "question_ask",
        description:
          "Ask the user a decision without stopping: a question, 2 to 4 short options and the index of the one you recommend. It shows as a card in this chat (and a notification). Do not wait: carry on with your pick; the user's answer arrives later as a message starting 'Answer to your question' (one of your options, or their own words). The user may also skip it (a message says so) or discard it (a later tool result says so): go on with your pick; neither is an answer or a choice. Use it for real choices only, one at a time.",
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
