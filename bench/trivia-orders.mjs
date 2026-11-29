// Does the model hand game requests to the right game, and are the questions it
// writes (topics Open Trivia DB lacks, riddles, would-you-rather) varied and
// never repeated? Real model, production prompt and tools (bench/prod-kit.mjs).
//   node bench/trivia-orders.mjs <bot.json> [runs]
import { AnthropicLlm } from '../dist/brain/anthropic.js';
import { ConversationOrchestrator } from '../dist/brain/orchestrator.js';
import { SessionMemory } from '../dist/brain/sessions.js';
import { loadConfig, readSecrets } from '../dist/config.js';
import { fold } from '../dist/features/music.js';
import { modelQuestions } from '../dist/features/trivia.js';
import { prodKit } from './prod-kit.mjs';

const c = loadConfig(process.argv[2]);
const runs = Number(process.argv[3] ?? 1);
const s = readSecrets(c.secretsFile);
const llm = new AnthropicLlm({ model: 'claude-haiku-5-5', apiKey: s.get('ANTHROPIC_API_KEY'), effort: 'low' });

// [what they said, the tool it must call, what its arguments must hold]
const CASES = [
  ['quiz us on the Roman empire', 'trivia', (a) => a.action === 'start' && /roman/i.test(a.topic ?? '')],
  ["let's do some riddles", 'trivia', (a) => a.action === 'start' && a.kind === 'riddles'],
  ['can we play would you rather', 'trivia', (a) => a.action === 'start' && a.kind === 'would you rather'],
  ['start a hard geography quiz', 'trivia', (a) => a.action === 'start' && a.difficulty === 'hard' && /geograph/i.test(a.topic ?? '')],
  ['ask us some Minecraft trivia', 'trivia', (a) => a.action === 'start' && /minecraft/i.test(a.topic ?? '')],
  ['I wanna test my friends, give us a quiz about 2000s movies', 'trivia', (a) => a.action === 'start' && /movie|film|2000/i.test(a.topic ?? '')],
  ['true or false game, go', 'trivia', (a) => a.action === 'start' && (a.true_false === true || /true/i.test(a.topic ?? ''))],
  ["let's play twenty questions", 'game', (a) => a.action === 'start'],
  ['play guess the song', 'music_quiz', (a) => a.action === 'start'],
  ['start a music quiz with 90s hip hop', 'music_quiz', (a) => a.action === 'start'],
];

let good = 0;
let total = 0;
for (let run = 0; run < runs; run++) {
  for (const [said, want, ok] of CASES) {
    const calls = [];
    const kit = prodKit(c, { record: (name, args) => calls.push([name, args]) });
    const o = new ConversationOrchestrator(llm, new SessionMemory(16, 3_600_000), kit.tools, kit.options);
    let reply = '';
    for await (const chunk of o.ask('u', 'Sam', said, AbortSignal.timeout(40_000))) reply += `${chunk} `;
    const hit = calls.find(([n]) => n === want);
    const pass = !!hit && ok(hit[1] ?? {}) && !calls.some(([n]) => ['trivia', 'game', 'music_quiz'].includes(n) && n !== want);
    total++;
    if (pass) good++;
    console.log(pass ? 'PASS' : 'FAIL', JSON.stringify(said), '->', calls.map(([n, a]) => `${n}${JSON.stringify(a)}`).join(' ') || '(no tool)', '|', reply.trim().slice(0, 80));
  }
}
console.log(`tool choice: ${good}/${total}\n`);

// Questions the model writes: three batches each, every batch told what came before.
const usage = { in: 0, out: 0 };
const write = modelQuestions(llm, (i, o) => ((usage.in += i), (usage.out += o)));
for (const o of [
  { kind: 'trivia', rounds: 10, choices: true, topic: 'Minecraft' },
  { kind: 'trivia', rounds: 10, choices: true, topic: 'the Roman empire' },
  { kind: 'riddles', rounds: 6, choices: false },
  { kind: 'would you rather', rounds: 8, choices: true },
]) {
  const asked = [];
  for (let b = 0; b < 3; b++) asked.push(...(await write(o, 10, asked.map((q) => q.text), AbortSignal.timeout(60_000))));
  const texts = asked.map((q) => fold(q.text));
  const answers = asked.filter((q) => q.answer).map((q) => fold(q.answer));
  const dupQ = texts.length - new Set(texts).size;
  const dupA = answers.length - new Set(answers).size;
  console.log(`${o.kind}${o.topic ? ` (${o.topic})` : ''}: ${asked.length} written in 3 batches, repeated questions ${dupQ}, repeated answers ${dupA}`);
  for (const q of asked.slice(0, 4)) console.log(`   ${q.text}${q.choices ? ` [${q.choices.join(' / ')}]` : ''}${q.answer ? ` = ${q.answer}` : ''}${q.her ? ` | ${q.her}` : ''}`);
}
console.log(`writing cost: ${usage.in} in, ${usage.out} out tokens (~$${((usage.in * (c.brain.priceInPerM ?? 0) + usage.out * (c.brain.priceOutPerM ?? 0)) / 1e6).toFixed(4)} at the configured price)`);
