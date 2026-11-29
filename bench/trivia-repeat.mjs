// How often does a trivia game repeat itself? Three people take turns asking
// for the next question, as in a call. Run from a tree: in a tree before the
// trivia engine the model runs the game (the old `game` tool); in one with it,
// the questions come from the engine's writer, told what was asked.
//   node bench/trivia-repeat.mjs <bot.json> [questions]
import { AnthropicLlm } from '../dist/brain/anthropic.js';
import { ConversationOrchestrator } from '../dist/brain/orchestrator.js';
import { SessionMemory } from '../dist/brain/sessions.js';
import { loadConfig, readSecrets } from '../dist/config.js';
import { fold } from '../dist/features/music.js';
import { prodKit } from './prod-kit.mjs';

const c = loadConfig(process.argv[2]);
const N = Number(process.argv[3] ?? 15);
const s = readSecrets(c.secretsFile);
const llm = new AnthropicLlm({ model: 'claude-haiku-5-5', apiKey: s.get('ANTHROPIC_API_KEY'), effort: 'low' });
const people = [
  ['u1', 'Sam'],
  ['u2', 'Alex'],
  ['u3', 'Jo'],
];

let engine;
try {
  engine = await import('../dist/features/trivia.js');
} catch {
  engine = undefined;
}

const asked = [];
if (!engine) {
  // Before: the model runs the game with the game tool, one person at a time.
  const { PartyGames } = await import('../dist/features/games.js');
  const games = new PartyGames();
  const gameTool = games.tools().find((t) => t.spec.name === 'game');
  const kit = prodKit(c);
  // As production: one game for the call, its lines in every prompt.
  const tools = kit.tools.map((t) =>
    t.spec.name === 'game'
      ? { ...gameTool, run: async (a, sig, ctx) => (a.question && (a.action === 'ask' || a.action === 'start') && asked.push({ q: a.question, a: a.answer ?? '' }), gameTool.run(a, sig, ctx)) }
      : t,
  );
  const options = { ...kit.options, context: (x) => [...kit.options.context(x), ...games.context(x)] };
  const o = new ConversationOrchestrator(llm, new SessionMemory(16, 3_600_000), tools, options);
  let turn = 0;
  const say = async (who, text) => {
    for await (const _ of o.ask(who[0], who[1], text, AbortSignal.timeout(40_000), undefined, { channelId: 'call' })) void _;
  };
  await say(people[0], "let's play trivia, general knowledge");
  while (asked.length < N && turn < N * 2) {
    const who = people[turn++ % people.length];
    await say(who, "I don't know, skip it. Next question.");
  }
  console.log('model-run game (before)');
} else {
  // After: the engine's writer for a topic Open Trivia DB lacks, batches of ten, told what was asked.
  const write = engine.modelQuestions(llm, () => {});
  while (asked.length < N) {
    const got = await write({ kind: 'trivia', rounds: N, choices: true }, 10, asked.map((x) => x.q), AbortSignal.timeout(60_000));
    if (!got.length) break;
    asked.push(...got.map((q) => ({ q: q.text, a: q.answer })));
  }
  asked.length = Math.min(asked.length, N);
  console.log('engine writer (after); Open Trivia DB questions are never repeated by its session token and the seen list');
}
const qs = asked.map((x) => fold(x.q));
const as = asked.map((x) => fold(x.a)).filter(Boolean);
for (const x of asked) console.log(`  ${x.q} = ${x.a}`);
console.log(`${asked.length} questions, repeated questions ${qs.length - new Set(qs).size}, repeated answers ${as.length - new Set(as).size}`);
