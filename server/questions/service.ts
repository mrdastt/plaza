// Questions per chat. Asking never blocks the chat; the user's answer goes to the chat as a
// queued message (it arrives after the turn it is in), then the question counts as answered.
import type { PaseoApi } from "@getpaseo/client";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ALREADY_CLOSED, answerMessage, discardLine, QUESTION_QUIET_MS, type Question, type QuestionInput, questionSchema, type Reply, skipMessage } from "../../shared/questions";
import { DocStore } from "../doc-store";

const docSchema = z.object({ agentId: z.string(), questions: z.array(questionSchema) });
type QuestionDoc = z.infer<typeof docSchema>;
/** Answered questions kept per chat, for the record. */
const KEEP_ANSWERED = 20;
/** How often waiting questions are checked for a chat that is gone or went quiet. */
const SWEEP_MS = 60 * 60 * 1000;

const isWaiting = (q: Question) => q.answeredAt === null && !q.parked;
/** Discarded, and its chat hasn't heard so yet. */
const isUntold = (q: Question) => q.discarded && !q.told;

/** Drops the oldest closed questions past the record's size, but none its chat still has to hear of. */
function trim(doc: QuestionDoc) {
  const closed = doc.questions.filter((q) => q.answeredAt !== null && !isUntold(q));
  const drop = new Set(closed.slice(0, Math.max(0, closed.length - KEEP_ANSWERED)));
  doc.questions = doc.questions.filter((q) => !drop.has(q));
}

export class QuestionService {
  private readonly store: DocStore<"agentId", QuestionDoc>;
  private open = new Map<string, Question[]>();
  /** Questions whose answer is on its way: a second device's tap waits for the first. */
  private readonly settling = new Map<string, Promise<void>>();
  private readonly now: () => string;

  constructor(directory: string, private readonly onChange: () => void, now?: () => string) {
    this.now = now ?? (() => new Date().toISOString());
    this.store = new DocStore("agentId", directory, docSchema, (agentId) => ({ agentId, questions: [] }), (doc) => {
      this.open.set(doc.agentId, doc.questions.filter(isWaiting));
      this.onChange();
    });
  }

  waiting(): Question[] {
    return [...this.open.values()].flat().sort((a, b) => a.askedAt.localeCompare(b.askedAt));
  }

  async load(): Promise<void> {
    const docs = await this.store.all();
    // A chat that saved something meanwhile is newer than what was read here.
    for (const doc of docs) if (!this.open.has(doc.agentId)) this.open.set(doc.agentId, doc.questions.filter(isWaiting));
    this.onChange();
  }

  ask(agent: { id: string; workspaceId: string; title: string | null }, input: QuestionInput): Promise<Question> {
    return this.store.update(agent.id, (doc) => {
      const question: Question = {
        id: randomUUID().slice(0, 8),
        workspaceId: agent.workspaceId,
        agentId: agent.id,
        chat: agent.title,
        question: input.question,
        options: input.options,
        recommended: input.recommended,
        askedAt: this.now(),
        answer: null,
        custom: null,
        skipped: false,
        discarded: false,
        told: false,
        expired: false,
        activeAt: null,
        parked: false,
        answeredAt: null,
      };
      doc.questions.push(question);
      return { save: true, result: question };
    });
  }

  /** Sends the answer (an option or the user's own words) to the chat, then marks the question
   * answered. The same answer twice is a no-op. */
  answer(api: PaseoApi, agentId: string, id: string, reply: Reply): Promise<void> {
    return this.settle(agentId, id, "choice" in reply ? { answer: reply.choice } : { custom: reply.text }, async (question) => {
      if ("choice" in reply && reply.choice >= question.options.length) throw new Error("Pick one of the answers.");
      await this.send(api, agentId, answerMessage(question, reply));
    });
  }

  /** The user skipped it: the chat hears so (and goes on with its pick); it counts as skipped. */
  skip(api: PaseoApi, agentId: string, id: string): Promise<void> {
    return this.settle(agentId, id, { skipped: true }, (question) => this.send(api, agentId, skipMessage(question)));
  }

  /** The user discarded it: it closes and nothing is sent. The chat hears so from `news`. */
  discard(agentId: string, id: string): Promise<void> {
    return this.settle(agentId, id, { discarded: true });
  }

  /** The line on discards the chat hasn't heard of, once; null when there are none. */
  news(agentId: string): Promise<string | null> {
    return this.store.update(agentId, (doc) => {
      const untold = doc.questions.filter(isUntold);
      if (!untold.length) return { save: false, result: null };
      for (const q of untold) q.told = true;
      trim(doc);
      return { save: true, result: discardLine(untold) };
    });
  }

  /** One at a time per question, so two devices never send two answers. */
  private async settle(agentId: string, id: string, outcome: Partial<Question>, send?: (question: Question) => Promise<void>): Promise<void> {
    const key = `${agentId}\n${id}`;
    const run = (this.settling.get(key) ?? Promise.resolve()).catch(() => undefined).then(() => this.settleNow(agentId, id, outcome, send));
    this.settling.set(key, run);
    try {
      await run;
    } finally {
      if (this.settling.get(key) === run) this.settling.delete(key);
    }
  }

  private async settleNow(agentId: string, id: string, outcome: Partial<Question>, send?: (question: Question) => Promise<void>): Promise<void> {
    const doc = await this.store.read(agentId);
    const question = doc.questions.find((q) => q.id === id);
    if (!question) throw new Error("That question is gone.");
    if (question.parked) throw new Error("That question is gone.");
    if (question.answeredAt !== null) {
      if (Object.entries(outcome).every(([key, value]) => question[key as keyof Question] === value)) return;
      throw new Error(ALREADY_CLOSED);
    }
    await send?.(question);
    await this.store.update(agentId, (current) => {
      const target = current.questions.find((q) => q.id === id);
      if (!target || target.answeredAt !== null) return { save: false, result: undefined };
      Object.assign(target, outcome, { answeredAt: this.now() });
      trim(current);
      return { save: true, result: undefined };
    });
  }

  private async send(api: PaseoApi, agentId: string, message: string): Promise<void> {
    // Paseo drops a queued message to an archived chat without an error, so check first. A chat that is
    // only closed takes the message and wakes.
    if (isGone(await lookUp(api, agentId))) {
      await this.forget(agentId);
      throw new Error("The chat that asked is gone.");
    }
    await api.agents.ref(agentId).send(message, { activeTurnBehavior: "queue" });
  }

  /** An archived chat's open questions go; nobody can act on the answer. They stay parked in its file, for
   * the chat that continues it. */
  async forget(agentId: string): Promise<void> {
    await this.store.update(agentId, (doc) => {
      const open = doc.questions.filter(isWaiting);
      for (const q of open) q.parked = true;
      return { save: open.length > 0, result: undefined };
    });
  }

  /** The chat runs again: the questions parked when it was archived wait again, unless they are older than a
   * day without activity. */
  async reopen(agentId: string): Promise<void> {
    const quietSince = Date.parse(this.now()) - QUESTION_QUIET_MS;
    await this.store.update(agentId, (doc) => {
      const back = doc.questions.filter((q) => q.parked && q.answeredAt === null && [q.askedAt, q.activeAt].some((at) => at && Date.parse(at) > quietSince));
      for (const q of back) q.parked = false;
      return { save: back.length > 0, result: undefined };
    });
  }

  /** A turn of the chat started or ended: its waiting questions are still current. */
  async touch(agentId: string): Promise<void> {
    if (!this.open.get(agentId)?.length) return;
    await this.store.update(agentId, (doc) => {
      const mine = doc.questions.filter(isWaiting);
      for (const q of mine) q.activeAt = this.now();
      return { save: mine.length > 0, result: undefined };
    });
  }

  /**
   * Clears questions nobody needs any more, without a message (one would wake the chat): those of a chat
   * that is gone or archived, and those of a chat that did nothing for a day. The chat's own `updatedAt`
   * is no measure of that: writing its status metadata, as Plaza does at every start, moves it.
   */
  async sweep(api: PaseoApi): Promise<void> {
    const quietSince = Date.parse(this.now()) - QUESTION_QUIET_MS;
    for (const agentId of new Set(this.waiting().map((q) => q.agentId))) {
      const chat = await lookUp(api, agentId);
      if (chat === undefined) continue;
      if (isGone(chat)) {
        await this.forget(agentId);
        continue;
      }
      if (chat!.status === "running" || chat!.status === "initializing") continue;
      await this.store.update(agentId, (doc) => {
        const quiet = doc.questions.filter(
          (q) => isWaiting(q) && [q.askedAt, q.activeAt, chat!.lastUserMessageAt].every((at) => !at || Date.parse(at) <= quietSince),
        );
        for (const q of quiet) Object.assign(q, { expired: true, answeredAt: this.now() });
        if (quiet.length) trim(doc);
        return { save: quiet.length > 0, result: undefined };
      });
    }
  }

  /** Takes over questions of another chat, or ones stored before each chat had its own file. Doing it
   * again adds nothing. */
  absorb(agentId: string, questions: readonly Question[]): Promise<void> {
    return this.store.update(agentId, (doc) => {
      const fresh = questions.filter((q) => !doc.questions.some((o) => o.id === q.id));
      doc.questions = [...fresh.map((q) => ({ ...q, agentId })), ...doc.questions];
      trim(doc);
      return { save: fresh.length > 0, result: undefined };
    });
  }

  /** Gives a chat's unanswered questions to another chat, also those parked when it was archived, and the
   * discards it hasn't heard of. */
  async handOver(from: string, to: string): Promise<void> {
    const moves = (q: Question) => q.answeredAt === null || isUntold(q);
    const open = (await this.store.read(from)).questions.filter(moves);
    if (!open.length) return;
    // The chat that continues it is active now, so they count as current for another day.
    await this.absorb(to, open.map((q) => ({ ...q, parked: false, activeAt: this.now() })));
    await this.store.update(from, (doc) => {
      doc.questions = doc.questions.filter((q) => !moves(q));
      return { save: true, result: undefined };
    });
  }

  /** Loads what is stored, then sweeps now and every hour until the returned cleanup runs. */
  start(api: () => PaseoApi | undefined): () => void {
    const sweep = () => {
      const paseo = api();
      if (paseo) void this.sweep(paseo).catch((error) => console.error("plaza questions: clearing old ones failed", error));
    };
    void this.load().then(sweep, (error) => console.error("plaza questions: loading failed", error));
    const timer = setInterval(sweep, SWEEP_MS);
    return () => clearInterval(timer);
  }

  close() {
    return this.store.close();
  }
}

type Chat = NonNullable<Awaited<ReturnType<ReturnType<PaseoApi["agents"]["ref"]>["refresh"]>>>["agent"];

/** The chat as Paseo has it now: null when it doesn't exist, undefined when Paseo couldn't say. */
async function lookUp(api: PaseoApi, agentId: string): Promise<Chat | null | undefined> {
  try {
    return (await api.agents.ref(agentId).refresh())?.agent ?? null;
  } catch {
    return undefined;
  }
}

const isGone = (chat: Chat | null | undefined) => chat === null || Boolean(chat?.archivedAt);
