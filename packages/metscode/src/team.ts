// Team mode: models and agents talking to each other.
//   debate    two or more models argue it out, then a judge (or the first model) gives the verdict
//   review    a writer does the work (it may edit files), a reviewer critiques, the writer revises
//   delegate  a lead splits the job, workers each take a part, the lead merges the results
//   chat      a round-robin group chat between models on a topic
// Every turn goes through Metscode itself, so any provider, pool, agent or route works as a member.
import { ask, type Answer } from "./runner.ts"

export type Mode = "debate" | "review" | "delegate" | "chat"
export interface TeamOptions {
  mode: Mode
  task: string
  models: string[]
  rounds?: number
  judge?: string
  cwd?: string
  /** Called for every message, as it happens. */
  onMessage?: (m: Message) => void
  /** Swap in a different asker (tests, or the web page). */
  asker?: typeof ask
}
export interface Message {
  from: string
  role: string
  text: string
  ms: number
  error?: string
}

const short = (model: string) => model.split("/").pop()!.split("#")[0]

export async function runTeam(o: TeamOptions): Promise<Message[]> {
  const asker = o.asker ?? ask
  const log: Message[] = []
  const say = async (model: string, role: string, prompt: string, extra: { session?: string; agent?: string } = {}): Promise<Answer> => {
    const answer = await asker(prompt, { model, cwd: o.cwd, agent: extra.agent ?? "plan", session: extra.session, title: `team ${o.mode}: ${role}` })
    const message = { from: model, role, text: answer.text.trim() || `(no answer${answer.error ? `: ${answer.error}` : ""})`, ms: answer.ms, error: answer.error }
    log.push(message)
    o.onMessage?.(message)
    return answer
  }
  const transcript = () => log.map((m) => `[${short(m.from)} · ${m.role}]\n${m.text}`).join("\n\n")
  const rounds = Math.max(1, o.rounds ?? 2)
  if (o.models.length === 0) throw new Error("Pick at least one model with --models")

  if (o.mode === "debate") {
    if (o.models.length < 2) throw new Error("A debate needs two or more models")
    for (let r = 1; r <= rounds; r++)
      for (const model of o.models)
        await say(model, `round ${r}`, r === 1 && log.length === 0
          ? `You are in a debate with other AI models. Question:\n${o.task}\n\nGive your answer and your strongest reasons, briefly.`
          : `Debate so far:\n\n${transcript()}\n\nQuestion: ${o.task}\nRespond to the others: say where they are right or wrong, then give your updated answer, briefly.`)
    await say(o.judge ?? o.models[0], "verdict", `You are the judge. Debate:\n\n${transcript()}\n\nQuestion: ${o.task}\nGive the final answer in a few sentences, and say which arguments decided it.`)
  }

  if (o.mode === "review") {
    const [writer, reviewer = writer] = o.models
    let session: string | undefined
    const first = await say(writer, "writer", `${o.task}\n\nDo the work. When done, summarize what you did.`, { agent: "build" })
    session = first.session
    for (let r = 1; r <= rounds; r++) {
      const review = await say(reviewer, `review ${r}`, `You are reviewing another AI's work in this folder. The task was:\n${o.task}\n\nTheir summary:\n${log.at(-1)!.text}\n\nRead the changed files if you can. List concrete problems, most important first. If it is good, reply exactly: APPROVED`)
      if (/^\s*APPROVED\b/i.test(review.text)) break
      await say(writer, `revision ${r}`, `A reviewer said:\n${review.text}\n\nFix what is right in it, then summarize what you changed.`, { agent: "build", session })
    }
  }

  if (o.mode === "delegate") {
    const [lead, ...workers] = o.models
    const plan = await say(lead, "lead plan", `You lead a team of ${Math.max(1, workers.length)} AI workers. Split this job into at most ${Math.max(1, workers.length)} independent parts.\nJob: ${o.task}\n\nReply with only a JSON array of strings, one instruction per part.`)
    let parts: string[] = []
    try {
      parts = JSON.parse(plan.text.slice(plan.text.indexOf("["), plan.text.lastIndexOf("]") + 1))
    } catch {
      parts = [o.task]
    }
    const crew = workers.length ? workers : [lead]
    const results = await Promise.all(parts.map((part, i) => say(crew[i % crew.length], `worker ${i + 1}`, `${part}\n\n(This is one part of a bigger job: ${o.task})`, { agent: "build" })))
    await say(lead, "lead merge", `Your workers reported:\n\n${results.map((r, i) => `Part ${i + 1}: ${parts[i]}\n${r.text}`).join("\n\n")}\n\nCheck their work fits together and give the final result for: ${o.task}`)
  }

  if (o.mode === "chat") {
    const turns = rounds * o.models.length
    for (let t = 0; t < turns; t++) {
      const model = o.models[t % o.models.length]
      await say(model, `turn ${t + 1}`, `You are ${short(model)} in a group chat with other AI models (${o.models.map(short).join(", ")}). Topic: ${o.task}\n\n${log.length ? `Chat so far:\n\n${transcript()}\n\n` : ""}Add your next message: short, and reply to the others by name.`)
    }
  }
  return log
}
