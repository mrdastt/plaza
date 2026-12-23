// Questions: a decision a chat asks the user without waiting for it.
import { z } from "zod";

export const questionInputSchema = z
  .object({
    question: z.string().trim().min(1).max(300).describe("The decision, as one plain question."),
    options: z.array(z.string().trim().min(1).max(80)).min(2).max(4).describe("2 to 4 short answers."),
    recommended: z.number().int().min(0).max(3).describe("Index of the option you would pick and will go on with."),
  })
  .strict()
  .refine((input) => input.recommended < input.options.length, { message: "`recommended` must point at one of the options.", path: ["recommended"] });
export type QuestionInput = z.infer<typeof questionInputSchema>;

export const questionSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  agentId: z.string(),
  chat: z.string().nullable(),
  question: z.string(),
  options: z.array(z.string()),
  recommended: z.number().int(),
  askedAt: z.string(),
  answer: z.number().int().nullable(),
  /** The user's own words instead of an option ("Something else…"). */
  custom: z.string().nullable().default(null),
  /** The user skipped it: closed, not answered. */
  skipped: z.boolean().default(false),
  /** Nobody answered and its chat went quiet: closed as "went on with its pick". */
  expired: z.boolean().default(false),
  /** The last turn of its chat that started or ended while the question waited. */
  activeAt: z.string().nullable().default(null),
  /** Its chat was archived before it was answered. */
  parked: z.boolean().default(false),
  /** When it closed: answered, answered in the user's words, skipped or expired. */
  answeredAt: z.string().nullable(),
});
export type Question = z.infer<typeof questionSchema>;

/** A question closes by itself once its chat did nothing for this long: the chat went on with its pick. */
export const QUESTION_QUIET_MS = 24 * 60 * 60 * 1000;

/** The user's reply: one of the options, or their own words. */
export const replySchema = z.union([
  z.object({ choice: z.number().int().min(0).max(3) }).strict(),
  z.object({ text: z.string().trim().min(1).max(500) }).strict(),
]);
export type Reply = z.infer<typeof replySchema>;

export const answerMessage = (question: Question, reply: Reply): string =>
  "choice" in reply
    ? `Answer to your question "${question.question}": ${question.options[reply.choice]}`
    : `Answer to your question "${question.question}", in the user's own words (none of your options): ${reply.text}`;

export const skipMessage = (question: Question): string =>
  `The user skipped your question "${question.question}" without answering. Don't wait for an answer and don't take this as a choice: go on with the option you said you'd pick ("${question.options[question.recommended]}").`;
