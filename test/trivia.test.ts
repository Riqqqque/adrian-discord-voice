import { describe, expect, it } from 'vitest';
import type { LlmEvent, LlmProvider } from '../src/core/interfaces.js';
import { freeAnswer, pickChoice, spokenNumbers } from '../src/features/trivia-match.js';
import {
  modelQuestions,
  OpenTdb,
  parseTriviaCommand,
  readChoices,
  SeenQuestions,
  spread,
  TriviaGame,
  TriviaGames,
  type TriviaOptions,
  type TriviaQuestion,
} from '../src/features/trivia.js';

const log = { info() {}, warn() {} };
const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 6; i++) await tick();
};

describe('hearing an answer', () => {
  it('reads number words as digits, years and decimals too', () => {
    expect(spokenNumbers('nineteen sixty nine')).toBe('1969');
    expect(spokenNumbers('two thousand and one')).toBe('2001');
    expect(spokenNumbers('ninety nine point nine four')).toBe('99.94');
    expect(spokenNumbers('twenty twenty four')).toBe('2024');
    expect(spokenNumbers('nineteen oh five')).toBe('1905');
    expect(spokenNumbers('forty two')).toBe('42');
    expect(spokenNumbers('two three one')).toBe('231');
    expect(spokenNumbers('fifteen years')).toBe('15 years');
    expect(spokenNumbers('oh wow')).toBe('oh wow');
  });

  const capitals = ['Paris', 'London', 'Rome', 'Berlin'];
  it('picks the choice they said, however they said it', () => {
    for (const said of ['Paris', 'is it Paris?', "I think it's Paris", 'um, Paris', "I'll go with Paris", "it's gotta be Paris right", 'Hey Adrian, Paris.']) expect(pickChoice(said, capitals), said).toEqual({ index: 0 });
    expect(pickChoice('the second one', capitals)).toEqual({ index: 1 });
    expect(pickChoice('The first one.', capitals)).toEqual({ index: 0 });
    expect(pickChoice('number three', capitals)).toEqual({ index: 2 });
    expect(pickChoice('the last one', capitals)).toEqual({ index: 3 });
    expect(pickChoice('B', capitals)).toEqual({ index: 1 });
    expect(pickChoice('option C', capitals)).toEqual({ index: 2 });
  });

  it('two choices at once, talk, or her own reading are no answer', () => {
    expect(pickChoice('Paris or London', capitals)).toEqual({ several: true });
    expect(pickChoice('Is it Paris, London, Rome, or Berlin?', capitals)).not.toHaveProperty('index');
    expect(pickChoice('dude I was in Paris last summer and the food there was honestly amazing', capitals)).toBeUndefined();
    expect(pickChoice('no idea', capitals)).toBeUndefined();
    expect(pickChoice('', capitals)).toBeUndefined();
  });

  it('finds a choice by the words only it has, and misheard names by sound', () => {
    expect(pickChoice('fifteen years', ['10 years', '15 years', '20 years', '25 years'])).toEqual({ index: 1 });
    expect(pickChoice('Merlin sixty six', ['Merlin 55', 'Merlin 66', 'Merlin 77', 'Merlin 88'])).toEqual({ index: 1 });
    expect(pickChoice('Nasferado', ['Nosferatu', 'Dracula', 'Frankenstein', 'The Mummy'])).toEqual({ index: 0 });
    expect(pickChoice('De Lorian', ['Ferrari', 'DeLorean', 'Mustang', 'Corvette'])).toEqual({ index: 1 });
    expect(pickChoice('is it Magret?', ['Dali', 'Magritte', 'Monet', 'Picasso'])).toEqual({ index: 1 });
    expect(pickChoice('nineteen sixty nine', ['1965', '1969', '1972', '1959'])).toEqual({ index: 1 });
    expect(pickChoice('nineteen sixty eight', ['1965', '1969', '1972', '1959'])).toBeUndefined();
    expect(pickChoice('Grand Theft Auto three', ['Grand Theft Auto', 'Grand Theft Auto III', 'Grand Theft Auto IV', 'Grand Theft Auto V'])).toEqual({ index: 1 });
    expect(pickChoice('december twentieth nineteen ninety', ['December 20, 1990', 'December 17, 1996', 'March 3, 1991', 'June 1, 1989'])).toEqual({ index: 0 });
    expect(pickChoice('december seventeenth, nineteen hundred ninety six', ['December 20, 1990', 'December 17, 1996', 'March 3, 1991', 'June 1, 1989'])).toEqual({ index: 1 });
    expect(pickChoice('Is it too?', ['9', '2', '4', '7'])).toEqual({ index: 1 });
    expect(pickChoice('Nein.', ['9', '2', '4', '7'])).toEqual({ index: 0 });
    expect(pickChoice('the second world war', ['World War I', 'World War II', 'The Cold War', 'The Korean War'])).toEqual({ index: 1 });
    expect(pickChoice('Mario Kart, Super Circuit', ['Mario Kart 64', 'Mario Kart: Super Circuit', 'Mario Kart DS', 'Mario Kart Wii'])).toEqual({ index: 1 });
  });

  it('true or false, as people say it and as it gets heard', () => {
    const tf = ['True', 'False'];
    for (const s of ['true', "that's true", 'yeah true', 'Yeah, true.', 'yes', 'true!']) expect(pickChoice(s, tf), s).toEqual({ index: 0 });
    for (const s of ['false', "no that's false", 'No, that\'s false.', 'nope', 'Falls.', 'Vals.', 'Volse.', 'fake']) expect(pickChoice(s, tf), s).toEqual({ index: 1 });
    expect(pickChoice('true or false', tf)).toBeUndefined();
    expect(pickChoice('no, true', tf)).toEqual({ index: 0 });
  });

  it('free answers: right, close for the model, or wrong', () => {
    expect(freeAnswer('a piano', 'Piano')).toBe('right');
    expect(freeAnswer("I think it's a towel", 'A towel')).toBe('right');
    expect(freeAnswer('the letter e', 'The letter E', ['e'])).toBe('right');
    expect(freeAnswer('e', 'The letter E', ['e'])).toBe('right');
    expect(freeAnswer('Nasferado', 'Nosferatu')).toBe('close');
    expect(freeAnswer('a clock', 'Piano')).toBe('wrong');
    expect(freeAnswer('nineteen sixty nine', '1969')).toBe('right');
    expect(freeAnswer('december seventeenth nineteen ninety six', 'December 20, 1990')).not.toBe('right');
    expect(freeAnswer('grand theft auto', 'Grand Theft Auto III')).not.toBe('right');
    expect(freeAnswer('world war two', 'World War II')).toBe('right');
  });
});

describe('starting a game by voice', () => {
  it('reads kind, topic, difficulty and length', () => {
    expect(parseTriviaCommand("let's play trivia")).toEqual({ kind: 'start', options: { kind: 'trivia' } });
    expect(parseTriviaCommand('hey adrian, start some movie trivia')).toEqual({ kind: 'start', options: { kind: 'trivia', topic: 'movie' } });
    expect(parseTriviaCommand('can you quiz us on the roman empire')).toEqual({ kind: 'start', options: { kind: 'trivia', topic: 'roman empire' } });
    expect(parseTriviaCommand('give us ten hard science questions')).toEqual({ kind: 'start', options: { kind: 'trivia', difficulty: 'hard', rounds: 10, topic: 'science' } });
    expect(parseTriviaCommand('play true or false')).toEqual({ kind: 'start', options: { kind: 'trivia', trueFalse: true } });
    expect(parseTriviaCommand('let us play trivia')).toEqual({ kind: 'start', options: { kind: 'trivia' } });
    expect(parseTriviaCommand('five easy questions about space')).toEqual({ kind: 'start', options: { kind: 'trivia', difficulty: 'easy', rounds: 5, topic: 'space' } });
    expect(parseTriviaCommand('give us some riddles')).toEqual({ kind: 'start', options: { kind: 'riddles' } });
    expect(parseTriviaCommand("let's play would you rather")).toEqual({ kind: 'start', options: { kind: 'would you rather' } });
    expect(parseTriviaCommand('trivia about Minecraft with no choices')?.kind).toBe('start');
    expect(parseTriviaCommand('trivia about Minecraft without choices')).toMatchObject({ options: { choices: false } });
  });

  it('leaves the music quiz and plain talk alone', () => {
    expect(parseTriviaCommand('start a music quiz')).toBeUndefined();
    expect(parseTriviaCommand("let's play guess the song")).toBeUndefined();
    expect(parseTriviaCommand('what is the capital of France')).toBeUndefined();
    expect(parseTriviaCommand('I love trivia nights')).toBeUndefined();
    expect(parseTriviaCommand("let's play twenty questions")).toBeUndefined();
    expect(parseTriviaCommand('play 20 questions')).toBeUndefined();
  });

  it('without her name, only game orders, never a start', () => {
    expect(parseTriviaCommand("let's play trivia", false)).toBeUndefined();
    expect(parseTriviaCommand('skip', false)).toEqual({ kind: 'skip' });
    expect(parseTriviaCommand('repeat the question', false)).toEqual({ kind: 'repeat' });
    expect(parseTriviaCommand('what was the question', false)).toEqual({ kind: 'repeat' });
    expect(parseTriviaCommand('hint', false)).toEqual({ kind: 'hint' });
    expect(parseTriviaCommand("what's the score", false)).toEqual({ kind: 'score' });
    expect(parseTriviaCommand('stop the trivia', false)).toEqual({ kind: 'stop' });
    expect(parseTriviaCommand('game over', false)).toBeUndefined();
  });

  it('reads choices the way people say lists', () => {
    expect(readChoices(['a', 'b', 'c', 'd'])).toBe('a, b, c, or d');
    expect(readChoices(['a', 'b'])).toBe('a or b');
  });
});

// --- the game ------------------------------------------------------------------------

const Q = (n: number, over: Partial<TriviaQuestion> = {}): TriviaQuestion => ({
  id: `t:${n}`,
  text: `Question number ${n}?`,
  answer: `Right${n}`,
  accept: [],
  choices: [`Right${n}`, `Wrongish${n}a`, `Other${n}b`, `Nope${n}c`],
  category: n % 2 ? 'sports' : 'history',
  ...over,
});

function rig(o: { questions?: TriviaQuestion[]; options?: Partial<TriviaOptions>; people?: number; names?: Record<string, string>; seen?: SeenQuestions; judge?: (g: string) => boolean } = {}) {
  const said: string[] = [];
  const timers: { at: number; fn: () => void; dead: boolean }[] = [];
  let now = 0;
  let people = o.people ?? 3;
  const pool = [...(o.questions ?? Array.from({ length: 20 }, (_, i) => Q(i + 1)))];
  const asks: { n: number; avoid: Set<string> }[] = [];
  const names = o.names ?? { a: 'Sam', b: 'Alex', c: 'Jo' };
  let ended = 0;
  const seen = o.seen ?? new SeenQuestions();
  const game = new TriviaGame(
    {
      now: () => now,
      after: (ms, fn) => {
        const t = { at: now + ms, fn, dead: false };
        timers.push(t);
        return () => (t.dead = true);
      },
      questions: async (_o, n, avoid) => {
        asks.push({ n, avoid: new Set(avoid) });
        return pool.splice(0, n);
      },
      say: async (t) => void said.push(t),
      nameOf: (id) => names[id],
      people: () => people,
      ...(o.judge ? { judge: async (g: string) => o.judge!(g) } : {}),
      seen,
      place: 'guild:1',
      ended: () => void ended++,
      log,
    },
    { kind: 'trivia', rounds: 5, choices: true, ...o.options },
    { answerSeconds: 20, gapMs: 1000 },
    'a',
  );
  const advance = async (ms: number) => {
    now += ms;
    for (const t of timers.filter((t) => !t.dead && t.at <= now).sort((x, y) => x.at - y.at)) {
      t.dead = true;
      t.fn();
      await settle();
    }
    await settle();
  };
  return { game, said, advance, asks, seen, setPeople: (n: number) => (people = n), ended: () => ended, last: () => said[said.length - 1] };
}

describe('a trivia game', () => {
  it('reads the question with its choices, and takes anyone\'s answer without her name', async () => {
    const r = rig();
    await r.game.start();
    await settle();
    expect(r.said[0]).toContain('no need for my name');
    expect(r.last()).toBe('Question 1. Question number 1? Is it Right1, Wrongish1a, Other1b, or Nope1c?');
    expect(r.game.heard('b', 'is it right one', false)).toBe(true);
    await settle();
    expect(r.last()).toMatch(/Alex/);
    expect(r.last()).toContain('Right1');
    expect(r.game.scoreLine()).toBe('After 1 question: Alex 1.');
  });

  it('one guess each: a wrong pick is a no, a second try is ignored, and all wrong reveals it', async () => {
    const r = rig();
    await r.game.start();
    await settle();
    expect(r.game.heard('a', 'Wrongish1a', false)).toBe(true);
    await settle();
    expect(r.last()).toBe('Nope, Sam.');
    // Sam again, with the right one now: already had a guess.
    expect(r.game.heard('a', 'Right1', false)).toBe(true);
    await settle();
    expect(r.last()).toBe('Nope, Sam.');
    r.game.heard('b', 'Other1b', false);
    await settle();
    r.game.heard('c', 'Nope1c', false);
    await settle();
    expect(r.last()).toBe('Nobody got it! It was Right1.');
    await r.advance(1000);
    expect(r.last()).toContain('Question 2.');
  });

  it("talk, two answers, or her own reading of the choices aren't a guess", async () => {
    const r = rig();
    await r.game.start();
    await settle();
    const before = r.said.length;
    expect(r.game.heard('b', 'bro this game is kind of hard ngl', false)).toBe(false);
    expect(r.game.heard('b', 'Right1 or Wrongish1a', false)).toBe(false);
    expect(r.game.heard('b', 'Is it Right1, Wrongish1a, Other1b, or Nope1c?', false)).toBe(false);
    await settle();
    expect(r.said.length).toBe(before);
    // Alex still has a guess.
    expect(r.game.heard('b', 'Right1', false)).toBe(true);
  });

  it('hint halfway takes two wrong choices away; time up reveals and moves on', async () => {
    const r = rig();
    await r.game.start();
    await settle();
    await r.advance(10_000);
    expect(r.last()).toMatch(/^Hint: it's not .+ or .+\.$/);
    expect(r.last()).not.toContain('Right1');
    await r.advance(10_000);
    expect(r.last()).toBe("Time's up! It was Right1.");
    await r.advance(1000);
    expect(r.last()).toContain('Question 2.');
  });

  it('two questions nobody answers end it', async () => {
    const r = rig();
    await r.game.start();
    await settle();
    await r.advance(20_000);
    await r.advance(1000);
    await r.advance(20_000);
    expect(r.said.some((s) => s.includes("Nobody's answering"))).toBe(true);
    expect(r.game.on).toBe(false);
    expect(r.ended()).toBe(1);
  });

  it('repeat, skip, score and stop said plainly; a start said to her mid-game is refused', async () => {
    const r = rig();
    await r.game.start();
    await settle();
    expect(r.game.heard('c', 'say that again', false)).toBe(true);
    await settle();
    expect(r.last()).toBe('Question number 1? Is it Right1, Wrongish1a, Other1b, or Nope1c?');
    expect(r.game.heard('c', "Adrian, let's play trivia", true)).toBe(true);
    await settle();
    expect(r.last()).toContain('already playing');
    expect(r.game.heard('c', 'skip', false)).toBe(true);
    await settle();
    expect(r.last()).toBe('Skipping. It was Right1.');
    await r.advance(1000);
    r.game.heard('a', 'Right2', false);
    await settle();
    expect(r.game.heard('b', "what's the score", false)).toBe(true);
    await settle();
    expect(r.last()).toBe('After 2 questions: Sam 1.');
    expect(r.game.heard('b', 'stop the trivia', false)).toBe(true);
    await settle();
    expect(r.last()).toContain('Game over.');
    expect(r.last()).toContain('Sam');
    expect(r.game.on).toBe(false);
  });

  it('scores follow the person, not the name, and the end names the winner', async () => {
    const r = rig({ options: { rounds: 3 } });
    await r.game.start();
    await settle();
    for (let i = 1; i <= 3; i++) {
      r.game.heard(i === 2 ? 'b' : 'a', `Right${i}`, false);
      await settle();
      await r.advance(1000);
    }
    expect(r.said.some((s) => s.includes('Final score: Sam 2, Alex 1. Sam wins!'))).toBe(true);
  });

  it('three in a row gets a call-out', async () => {
    const r = rig();
    await r.game.start();
    await settle();
    for (let i = 1; i <= 3; i++) {
      r.game.heard('a', `Right${i}`, false);
      await settle();
      if (i < 3) await r.advance(1000);
    }
    expect(r.last()).toContain('three in a row');
  });

  it('never asks a question twice, in one game or the next one here', async () => {
    const dup = [Q(1), Q(1), Q(2, { text: 'question NUMBER 1' }), Q(3, { answer: 'Right1', choices: ['Right1', 'x', 'y', 'z'] }), Q(4)];
    const seen = new SeenQuestions();
    const r = rig({ questions: dup, seen, options: { rounds: 2 } });
    await r.game.start();
    await settle();
    r.game.heard('a', 'Right1', false);
    await settle();
    await r.advance(1000);
    // The copies (same id, same words, same answer) were dropped: Q4 is next.
    expect(r.last()).toContain('Question number 4?');
    const r2 = rig({ seen, options: { rounds: 2 } });
    await r2.game.start();
    expect([...r2.asks[0]!.avoid]).toEqual(expect.arrayContaining(['t:1', 't:4']));
  });

  it('solo: a wrong answer gets the right one straight away', async () => {
    const r = rig({ people: 1 });
    await r.game.start();
    await settle();
    r.game.heard('a', 'Other1b', false);
    await settle();
    expect(r.last()).toBe('Nope! It was Right1.');
  });

  it('with nobody left in the call it ends quietly', async () => {
    const r = rig();
    await r.game.start();
    await settle();
    r.setPeople(0);
    r.game.heard('a', 'Right1', false);
    await settle();
    await r.advance(1000);
    expect(r.game.on).toBe(false);
  });

  it("says so when there are no questions, and doesn't hang", async () => {
    const r = rig({ questions: [] });
    await r.game.start();
    await settle();
    expect(r.last()).toContain("couldn't get any");
    expect(r.game.on).toBe(false);
  });

  it('its prompt line has the question but never the answer', async () => {
    const r = rig();
    await r.game.start();
    await settle();
    const ctx = r.game.context().join(' ');
    expect(ctx).toContain('Question number 1?');
    expect(ctx).not.toMatch(/answer is.*Right1|Right1 is right/);
    expect(ctx).toContain('runs itself');
  });
});

describe('riddles: free answers', () => {
  const riddle = (n: number): TriviaQuestion => ({ id: `r:${n}`, text: `What has keys but can't open locks ${n}?`, answer: 'A piano', accept: ['keyboard'] });
  it('a right answer wins; near misses go to the model; wrong ones get a no and another try', async () => {
    const r = rig({ questions: [riddle(1), riddle(2)].map((q, i) => ({ ...q, answer: i ? 'A towel' : q.answer })), options: { kind: 'riddles', choices: false }, judge: (g) => /pianna/.test(g) });
    await r.game.start();
    await settle();
    expect(r.last()).toBe("Riddle 1. What has keys but can't open locks 1?");
    expect(r.game.heard('a', 'a clock', false)).toBe(true);
    await settle();
    expect(r.last()).toBe('Nope, Sam.');
    expect(r.game.heard('a', 'pianna', false)).toBe(true);
    await settle();
    expect(r.last()).toContain('A piano');
    expect(r.game.scoreLine()).toBe('After 1 question: Sam 1.');
  });

  it('the hint is the first letter and the word count', async () => {
    const r = rig({ questions: [riddle(1)], options: { kind: 'riddles', choices: false } });
    await r.game.start();
    await settle();
    await r.advance(10_000);
    expect(r.last()).toBe('Hint: it starts with P.');
  });

  it('long talk is left alone', async () => {
    const r = rig({ questions: [riddle(1)], options: { kind: 'riddles', choices: false } });
    await r.game.start();
    await settle();
    expect(r.game.heard('a', 'wait who is cooking dinner tonight because I am starving', false)).toBe(false);
  });
});

describe('would you rather', () => {
  const wyr = (n: number): TriviaQuestion => ({ id: `w:${n}`, text: 'x', answer: '', accept: [], choices: [`fly ${n}`, `be invisible ${n}`], her: "I'd fly, obviously." });
  it('counts votes, ends the round when everyone picked, and adds her pick', async () => {
    const r = rig({ questions: [wyr(1), wyr(2)], options: { kind: 'would you rather', choices: true } });
    await r.game.start();
    await settle();
    expect(r.last()).toBe('Round 1. Would you rather fly 1, or be invisible 1?');
    r.game.heard('a', 'fly', false);
    r.game.heard('b', 'the second one', false);
    r.game.heard('b', 'fly', false); // changed their mind: the last pick counts
    r.game.heard('c', 'invisible for sure', false);
    await settle();
    expect(r.said.some((s) => /^Two for fly 1, one for the other\. I'd fly, obviously\.$/.test(s))).toBe(true);
  });
});

describe('Open Trivia DB', () => {
  const enc = (s: string) => encodeURIComponent(s);
  const row = (q: string, a: string, wrong: string[], extra: object = {}) => ({ type: 'multiple', difficulty: 'easy', category: enc('Entertainment: Film'), question: enc(q), correct_answer: enc(a), incorrect_answers: wrong.map(enc), ...extra });
  function site(replies: object[]) {
    const urls: string[] = [];
    const sleeps: number[] = [];
    let t = 0;
    const db = new OpenTdb({
      fetch: (async (url: string) => {
        urls.push(String(url));
        const r = replies.shift() ?? { response_code: 0, results: [] };
        return new Response(JSON.stringify(r), { status: 200 });
      }) as typeof fetch,
      now: () => t,
      sleep: async (ms) => {
        sleeps.push(ms);
        t += ms;
      },
      random: () => 0.99,
    });
    return { db, urls, sleeps };
  }

  it('gets a token, waits 5 s between calls, decodes and drops what can\'t work by voice', async () => {
    const s = site([
      { response_code: 0, token: 'a'.repeat(64) },
      {
        response_code: 0,
        results: [
          row('Who directed "Jaws"?', 'Steven Spielberg', ['George Lucas', 'James Cameron', 'Ridley Scott']),
          row('Which actor is pictured here?', 'X', ['Y', 'Z', 'W']),
          row('Same choices twice?', 'Up', ['up', 'Down', 'Left']),
          { type: 'boolean', difficulty: 'medium', category: enc('History'), question: enc('Rome was built in a day.'), correct_answer: 'False', incorrect_answers: ['True'] },
        ],
      },
    ]);
    const qs = await s.db.questions('guild:1', { category: 11, amount: 5 }, AbortSignal.timeout(1000));
    expect(s.urls[0]).toContain('api_token.php?command=request');
    expect(s.urls[1]).toContain('category=11');
    expect(s.urls[1]).toContain(`token=${'a'.repeat(64)}`);
    expect(s.sleeps).toEqual([5200]);
    expect(qs.map((q) => q.text)).toEqual(['Who directed "Jaws"?', 'Rome was built in a day.']);
    expect(qs[0]!.choices).toHaveLength(4);
    expect(qs[0]!.choices).toContain('Steven Spielberg');
    expect(qs[0]!.category).toBe('Film');
    expect(qs[1]!.choices).toEqual(['True', 'False']);
    expect(qs[1]!.answer).toBe('False');
  });

  it('a used-up token is renewed; too few questions asks for fewer; rate limited waits and tries again', async () => {
    const s = site([
      { response_code: 0, token: 'b'.repeat(64) },
      { response_code: 4 },
      { response_code: 0, token: 'c'.repeat(64) },
      { response_code: 1 },
      { response_code: 5 },
      { response_code: 0, results: [row('Q?', 'A', ['B', 'C', 'D'])] },
    ]);
    const qs = await s.db.questions('guild:1', { amount: 20 }, AbortSignal.timeout(1000));
    expect(qs).toHaveLength(1);
    expect(s.urls.filter((u) => u.includes('api_token')).length).toBe(2);
    expect(s.urls[3]).toContain('amount=20');
    expect(s.urls[4]).toContain('amount=10');
    expect(s.urls[5]).toContain(`token=${'c'.repeat(64)}`);
  });
});

describe('questions the model writes', () => {
  const llm = (reply: string): LlmProvider => ({
    model: 'm',
    async *stream(): AsyncIterable<LlmEvent> {
      yield { type: 'text', delta: reply };
      yield { type: 'usage', inputTokens: 100, cachedTokens: 0, outputTokens: 50 };
    },
  });

  it('parses trivia with choices, riddles and would-you-rather, and skips broken rows', async () => {
    let cost = 0;
    const w = modelQuestions(llm('Here: [{"q":"What block makes portals?","a":"Obsidian","wrong":["Netherrack","Glowstone","Bedrock"]},{"q":"bad"},{"q":"Same?","a":"x","wrong":["X","y","z"]}]'), (i, o) => (cost += i + o));
    const qs = await w({ kind: 'trivia', rounds: 5, choices: true, topic: 'Minecraft' }, 5, [], AbortSignal.timeout(1000));
    expect(qs).toHaveLength(1);
    expect(qs[0]!.choices).toContain('Obsidian');
    expect(cost).toBe(150);
    const r = await modelQuestions(llm('[{"q":"What gets wetter as it dries?","a":"A towel","accept":["towel"]}]'), () => {})({ kind: 'riddles', rounds: 3, choices: false }, 3, [], AbortSignal.timeout(1000));
    expect(r[0]).toMatchObject({ answer: 'A towel', accept: ['towel'] });
    expect(r[0]!.choices).toBeUndefined();
    const v = await modelQuestions(llm('[{"a":"Fly.","b":"be invisible?","her":"Flying, duh."}]'), () => {})({ kind: 'would you rather', rounds: 3, choices: true }, 3, [], AbortSignal.timeout(1000));
    expect(v[0]).toMatchObject({ choices: ['Fly', 'be invisible'], her: 'Flying, duh.' });
    expect(await modelQuestions(llm('sorry, no'), () => {})({ kind: 'riddles', rounds: 3, choices: false }, 3, [], AbortSignal.timeout(1000))).toEqual([]);
  });

  it('is told what was asked here lately', async () => {
    let prompt = '';
    const spy: LlmProvider = {
      model: 'm',
      async *stream(messages) {
        prompt = String(messages[1]!.content);
        yield { type: 'text', delta: '[]' };
      },
    };
    await modelQuestions(spy, () => {})({ kind: 'riddles', rounds: 3, choices: false }, 3, ['What has keys but no locks?'], AbortSignal.timeout(1000));
    expect(prompt).toContain('Never repeat or reword');
    expect(prompt).toContain('What has keys but no locks?');
  });
});

describe('every room\'s game', () => {
  const room = (key = 'discord') => {
    const said: string[] = [];
    return { said, room: { key, place: 'guild:1', say: async (t: string) => void said.push(t), people: () => 2, nameOf: () => 'Sam' } };
  };
  it('one game per room, not while the music quiz runs, and the tool starts and stops it', async () => {
    let quiz = false;
    const g = new TriviaGames({ settings: { enabled: true, rounds: 5, answerSeconds: 20 }, log, seen: new SeenQuestions(), busy: () => (quiz ? 'quiz going' : undefined) });
    g.useModel(async () => [Q(1), Q(2), Q(3)], undefined);
    const { room: rm } = room();
    quiz = true;
    expect(g.start(rm, 'a', { kind: 'trivia' })).toBe('quiz going');
    quiz = false;
    const tool = g.tool(() => rm);
    expect(await tool.run({ action: 'start', kind: 'trivia', topic: 'Minecraft' }, AbortSignal.timeout(1000), { userId: 'a', speaker: 'Sam' })).toBe('');
    expect(g.of('discord')).toBeDefined();
    expect(g.start(rm, 'b', {})).toContain('already playing');
    expect(await tool.run({ action: 'stop' }, AbortSignal.timeout(1000), { userId: 'a', speaker: 'Sam' })).toBe('');
    await settle();
    expect(g.of('discord')).toBeUndefined();
  });

  it('a site category goes to Open Trivia DB; a topic it lacks goes to the model', async () => {
    const asked: string[] = [];
    const site = { questions: async () => (asked.push('site'), [Q(1), Q(2), Q(3)]) } as unknown as OpenTdb;
    const g = new TriviaGames({ settings: { enabled: true, rounds: 3, answerSeconds: 20 }, log, seen: new SeenQuestions(), openTdb: site });
    g.useModel(async () => (asked.push('model'), [Q(7), Q(8), Q(9)]), undefined);
    const a = room('r1');
    g.start(a.room, 'a', { kind: 'trivia', topic: 'films' });
    await settle();
    expect(asked).toEqual(['site']);
    expect(g.of('r1')!.options.topic).toBe('movies');
    const b = room('r2');
    g.start(b.room, 'a', { kind: 'trivia', topic: 'Minecraft' });
    await settle();
    expect(asked).toEqual(['site', 'model']);
  });

  it('spreads categories so two in a row differ', () => {
    const qs = [Q(1), Q(3), Q(5), Q(2), Q(4)];
    const out = spread(qs).map((q) => q.category);
    for (let i = 1; i < out.length - 1; i++) expect(out[i]).not.toBe(out[i - 1]);
  });
});
