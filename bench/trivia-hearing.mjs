// Does she hear trivia answers? Real Open Trivia DB questions; Kokoro says the
// right answer (and a wrong one) the ways people do, in four voices with a
// little noise; Parakeet listens as the live bot does; then both ways of
// judging are scored: picking one of the read-out choices, and a free answer.
//   LD_LIBRARY_PATH=node_modules/sherpa-onnx-linux-x64 node bench/trivia-hearing.mjs <models dir> [questions]
import sherpa from 'sherpa-onnx-node';
import { KokoroTts } from '../dist/speech/kokoro.js';
import { ParakeetStt } from '../dist/speech/sherpa.js';
import { freeAnswer, pickChoice } from '../dist/features/trivia-match.js';

const [M, N = '60'] = process.argv.slice(2);
const kokoro = new KokoroTts({ modelDir: `${M}/kokoro-multi-lang-v1_0`, threads: 4 });
const parakeet = await ParakeetStt.load({ modelDir: `${M}/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8`, threads: 4 });
const to16k = (samples, rate) => new sherpa.LinearResampler(rate, 16000).flush(samples);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchQuestions(amount, type) {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(`https://opentdb.com/api.php?amount=${amount}&type=${type}&encode=url3986`).then((x) => x.json());
    if (r.response_code === 0) return r.results.map((q) => ({ q: decodeURIComponent(q.question), right: decodeURIComponent(q.correct_answer), wrong: q.incorrect_answers.map(decodeURIComponent), difficulty: q.difficulty }));
    await sleep(5500);
  }
  throw new Error('no questions');
}
const multi = (await fetchQuestions(Number(N), 'multiple')).filter((q) => q.difficulty !== 'hard');
await sleep(5500);
const tf = await fetchQuestions(20, 'boolean');

const VOICES = ['af_heart', 'am_michael', 'bf_emma', 'am_adam'];
const FRAMES = [(a) => a, (a) => `is it ${a}?`, (a) => `I think it's ${a}`];
let v = 0;
async function hear(text) {
  const voice = VOICES[v++ % VOICES.length];
  const s = await kokoro.synthesize(text, { voice, speed: 1 });
  const pcm = to16k(s.samples, s.sampleRate);
  // Room noise about 35 dB under the voice, and a little silence around it.
  const pad = new Float32Array(pcm.length + 16000);
  let seed = 7;
  for (let i = 0; i < pad.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    pad[i] = (i >= 8000 && i - 8000 < pcm.length ? pcm[i - 8000] : 0) + ((seed / 0x7fffffff) - 0.5) * 0.004;
  }
  return (await parakeet.transcribe(pad, 16000)).text;
}

const tally = { choiceRight: 0, choiceTotal: 0, freeRight: 0, freeTotal: 0, wrongPicked: 0, wrongTotal: 0, wrongFreeAccepted: 0, tfRight: 0, tfTotal: 0, ordRight: 0, ordTotal: 0 };
const misses = [];
for (const q of multi) {
  const choices = [q.right, ...q.wrong];
  for (const frame of FRAMES) {
    const said = frame(q.right);
    const heard = await hear(said);
    const p = pickChoice(heard, choices);
    tally.choiceTotal++;
    if (p && 'index' in p && p.index === 0) tally.choiceRight++;
    else misses.push(`choice  "${said}" → "${heard}" (${p ? ('index' in p ? choices[p.index] : 'several') : 'nothing'})`);
    tally.freeTotal++;
    if (freeAnswer(heard, q.right) === 'right') tally.freeRight++;
    else misses.push(`free    "${said}" → "${heard}"`);
  }
  const w = q.wrong[0];
  const heardWrong = await hear(`is it ${w}?`);
  const pw = pickChoice(heardWrong, choices);
  tally.wrongTotal++;
  if (pw && 'index' in pw && pw.index === 1) tally.wrongPicked++;
  if (pw && 'index' in pw && pw.index === 0) misses.push(`WRONG TAKEN AS RIGHT  "${w}" → "${heardWrong}" (right: ${q.right})`);
  if (freeAnswer(heardWrong, q.right) === 'right') {
    tally.wrongFreeAccepted++;
    misses.push(`WRONG ACCEPTED (free) "${w}" → "${heardWrong}" (right: ${q.right})`);
  }
}
for (const [said, idx] of [['the first one', 0], ['the second one', 1], ['number three', 2], ['the last one', 3], ['B', 1], ['option C', 2]]) {
  const heard = await hear(said);
  const p = pickChoice(heard, ['w', 'x', 'y', 'z']);
  tally.ordTotal++;
  if (p && 'index' in p && p.index === idx) tally.ordRight++;
  else misses.push(`ordinal "${said}" → "${heard}"`);
}
for (const q of tf) {
  const said = q.right === 'True' ? ['true', "that's true", 'yeah true'][tally.tfTotal % 3] : ['false', "no that's false", 'false'][tally.tfTotal % 3];
  const heard = await hear(said);
  const p = pickChoice(heard, ['True', 'False']);
  tally.tfTotal++;
  if (p && 'index' in p && p.index === (q.right === 'True' ? 0 : 1)) tally.tfRight++;
  else misses.push(`true/false "${said}" → "${heard}"`);
}
console.log(misses.join('\n'));
const pct = (a, b) => `${a}/${b} (${Math.round((100 * a) / b)}%)`;
console.log(`\n${multi.length} questions (easy+medium), ${tf.length} true/false`);
console.log(`right answer, choices read out: ${pct(tally.choiceRight, tally.choiceTotal)}`);
console.log(`right answer, free answer:      ${pct(tally.freeRight, tally.freeTotal)}`);
console.log(`wrong answer picked as said:    ${pct(tally.wrongPicked, tally.wrongTotal)}; wrong taken as right (free): ${tally.wrongFreeAccepted}`);
console.log(`ordinals and letters:           ${pct(tally.ordRight, tally.ordTotal)}`);
console.log(`true/false:                     ${pct(tally.tfRight, tally.tfTotal)}`);
