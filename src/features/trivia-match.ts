// Hearing a trivia answer. Speech recognition hands over words, not the
// answer: "nineteen sixty nine", "I think it's the second one", "uh true".
// These turn them into a choice (when she read the choices out) or a score
// against the right answer (when she didn't).

import { answerScore, answerWords, editDistance, sameWord } from './quiz.js';
import { fold, soundOf } from './music.js';

const UNITS: Record<string, number> = {
  zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES: Record<string, number> = { hundred: 100, thousand: 1_000, million: 1_000_000, billion: 1_000_000_000 };
const NUMBERISH = (w: string) => w in UNITS || w in TENS || w in SCALES;
const ORDINAL_WORDS: Record<string, string> = {
  first: 'one', second: 'two', third: 'three', fourth: 'four', fifth: 'five', sixth: 'six', seventh: 'seven', eighth: 'eight', ninth: 'nine', tenth: 'ten',
  eleventh: 'eleven', twelfth: 'twelve', thirteenth: 'thirteen', fourteenth: 'fourteen', fifteenth: 'fifteen', sixteenth: 'sixteen', seventeenth: 'seventeen',
  eighteenth: 'eighteen', nineteenth: 'nineteen', twentieth: 'twenty', thirtieth: 'thirty',
};
const ROMAN: Record<string, number> = { ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10, xi: 11, xii: 12, xiii: 13, xiv: 14, xv: 15, xvi: 16 };
/** Words heard for a lone number: "too" for 2, "nein" for 9. */
const SOUNDS_LIKE_NUMBER: Record<string, string> = { to: '2', too: '2', two: '2', for: '4', fore: '4', four: '4', won: '1', one: '1', ate: '8', eight: '8', nein: '9', nine: '9', tree: '3', free: '3', sex: '6', sicks: '6', tin: '10', then: '10', zero: '0' };

/** Number words as digits: "nineteen sixty nine" → "1969", "two thousand and
 *  one" → "2001", "ninety nine point nine four" → "99.94". Other words stay. */
export function spokenNumbers(text: string): string {
  const words = text
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/-/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .flatMap((w, i) => {
      const bare = w.replace(/[^a-z0-9']/g, '');
      // "twentieth" → "twenty", "1st" → "1": dates and places said as ordinals.
      // An ordinal ends its number ("twentieth, nineteen ninety" is 20 and 1990).
      if (bare in ORDINAL_WORDS) return [w.replace(bare, ORDINAL_WORDS[bare]!), BREAK];
      if (/^\d+(?:st|nd|rd|th)$/.test(bare)) return [w.replace(bare, bare.replace(/\D/g, ''))];
      // Roman numerals: "Grand Theft Auto III" is "Grand Theft Auto 3". V and X only after a word.
      if (ROMAN[bare] && (bare.length > 1 || i > 0)) return [w.replace(bare, String(ROMAN[bare]))];
      return [w];
    });
  const out: string[] = [];
  let i = 0;
  while (i < words.length) {
    const w = words[i]!.replace(/[^a-z']/g, '');
    // "oh" and "a" alone are words, not numbers.
    if (!NUMBERISH(w) || w === 'oh') {
      out.push(words[i]!);
      i++;
      continue;
    }
    // One run of number words (with "and" inside), then maybe "point" and digits.
    const run: string[] = [];
    let j = i;
    while (j < words.length) {
      const x = words[j]!.replace(/[^a-z]/g, '');
      if (NUMBERISH(x) || (x === 'and' && run.length && j + 1 < words.length && NUMBERISH(words[j + 1]!.replace(/[^a-z]/g, '')))) {
        if (x !== 'and') run.push(x);
        j++;
      } else break;
    }
    let value = readNumber(run);
    let decimals = '';
    if (words[j]?.replace(/[^a-z]/g, '') === 'point') {
      let k = j + 1;
      while (k < words.length && (words[k]!.replace(/[^a-z]/g, '') in UNITS) && UNITS[words[k]!.replace(/[^a-z]/g, '')]! < 10) {
        decimals += String(UNITS[words[k]!.replace(/[^a-z]/g, '')]);
        k++;
      }
      if (decimals) j = k;
    }
    if (value === undefined) {
      out.push(...words.slice(i, j));
    } else out.push(decimals ? `${value}.${decimals}` : String(value));
    i = j;
  }
  return out.filter((w) => w !== BREAK).join(' ');
}
/** Ends a run of number words without being one. */
const BREAK = '¦';

/** A run of number words as one number, or a year said in two halves. */
function readNumber(run: string[]): number | undefined {
  if (!run.length) return undefined;
  // "nineteen sixty nine", "twenty twenty four", "nineteen oh five": a year.
  const pairs = splitYear(run);
  if (pairs) return pairs;
  // Single digits one after another ("two three one"): read out digit by digit.
  if (run.length > 1 && run.every((w) => w in UNITS && UNITS[w]! < 10)) return Number(run.map((w) => UNITS[w]).join(''));
  let total = 0;
  let part = 0;
  for (const w of run) {
    if (w in UNITS) part += UNITS[w]!;
    else if (w in TENS) part += TENS[w]!;
    else if (w === 'hundred') part = (part || 1) * 100;
    else if (w in SCALES) {
      total += (part || 1) * SCALES[w]!;
      part = 0;
    }
  }
  return total + part;
}

function splitYear(run: string[]): number | undefined {
  if (run.some((w) => w in SCALES)) return undefined;
  // The first half: 10-19 or twenty; the second: oh + unit, or 10-99.
  const first = run[0]!;
  const lead = first in UNITS && UNITS[first]! >= 10 ? UNITS[first]! : first === 'twenty' && run.length >= 2 && !(run[1]! in UNITS && UNITS[run[1]!]! < 10) ? 20 : undefined;
  if (lead === undefined || run.length < 2) return undefined;
  const rest = run.slice(1);
  let tail: number | undefined;
  if (rest[0] === 'oh' && rest.length === 2 && rest[1]! in UNITS && UNITS[rest[1]!]! < 10) tail = UNITS[rest[1]!]!;
  else if (rest.length === 1 && rest[0]! in UNITS && UNITS[rest[0]!]! >= 10) tail = UNITS[rest[0]!]!;
  else if (rest.length === 1 && rest[0]! in TENS) tail = TENS[rest[0]!]!;
  else if (rest.length === 2 && rest[0]! in TENS && rest[1]! in UNITS && UNITS[rest[1]!]! < 10 && UNITS[rest[1]!]! > 0) tail = TENS[rest[0]!]! + UNITS[rest[1]!]!;
  if (tail === undefined) return undefined;
  return lead * 100 + tail;
}

/** What people put around an answer. */
const FILLER = /^(?:(?:um+|uh+|hmm+|er+|oh|ok(?:ay)?|so|well|yo|bro|dude|wait|like|ah)\b[\s,.!]*)*(?:(?:i (?:think|guess|believe|say|wanna say|want to say|reckon)|i'?m (?:gonna|going to) (?:say|go with)|i'?ll (?:say|go with)|my (?:guess|answer) is|the answer is|it'?s gotta be|it has to be|it must be|has to be|gotta be|is it|was it|it'?s|its|it is|it was|that'?s|thats|maybe|probably|definitely|easy|obviously)\b[\s,.!]*)*/;

/** The answer part of what they said: no "um, I think it's", no trailing "right?". */
export function bareAnswer(text: string): string {
  return spokenNumbers(text)
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/^\W*(?:(?:hey|hi|ok(?:ay)?|yo)\W+)*(?:adri[a-zà-ÿ]*)?[\s,.!:]*/i, '')
    .replace(FILLER, '')
    .replace(/[\s,]+(?:right|i think|i guess|maybe|final answer|lock it in|for sure)\W*$/i, '')
    .replace(/[.!?,]+$/g, '')
    .trim();
}

const ORDINAL: [RegExp, (n: number) => number][] = [
  [/^(?:the )?(?:first|1st)(?: one| answer| option)?$|^(?:number|option|answer|choice) (?:one|1|a)$|^(?:letter )?a$/, () => 0],
  [/^(?:the )?(?:second|2nd)(?: one| answer| option)?$|^(?:number|option|answer|choice) (?:two|2|b|bee)$|^(?:letter )?(?:b|bee)$/, () => 1],
  [/^(?:the )?(?:third|3rd)(?: one| answer| option)?$|^(?:number|option|answer|choice) (?:three|3|c|see)$|^(?:letter )?(?:c|see)$/, () => 2],
  [/^(?:the )?(?:fourth|4th)(?: one| answer| option)?$|^(?:number|option|answer|choice) (?:four|4|d|dee)$|^(?:letter )?(?:d|dee)$/, () => 3],
  [/^(?:the )?last(?: one| answer| option)?$/, (n) => n - 1],
];

/** True and false as people say them, and as speech recognition hears them ("falls", "vals"). */
const TRUE_WORD = /^(?:true|tru|truth|yes|yeah|yep|yup|correct|real|facts?)$/;
const FALSE_WORD = /^(?:false|faults?|falls|fols|folse|volse|vols|vals|valls|fall's|no|nope|nah|wrong|fake|cap|lie)$/;

export type Pick = { index: number } | { several: true } | undefined;

/** The answer folded to letters and digits only, for spelling-blind comparison. */
const squash = (s: string) => fold(spokenNumbers(s)).replace(/^(?:the|a|an) /, '').replace(/ /g, '');
/** How alike two answers look and sound, 0-1, ignoring spaces and spelling. */
function alike(said: string, choice: string): number {
  const a = squash(said);
  const b = squash(choice);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const letters = 1 - editDistance(a, b) / Math.max(a.length, b.length);
  const sa = soundOf(a);
  const sb = soundOf(b);
  const sounds = sa.length >= 2 && sb.length >= 2 ? 1 - editDistance(sa, sb) / Math.max(sa.length, sb.length) : 0;
  return Math.max(letters, sounds * 0.9);
}

/** Which of the choices they said. Two choices at once ("London or Paris") is
 *  no answer; neither is talk that only brushes one. True/false questions take
 *  their choices as true and false. Speech recognition's misspellings of names
 *  ("Nasferado", "De Lorian") still find their choice: there are only a few. */
export function pickChoice(text: string, choices: readonly string[]): Pick {
  // Ordinals before numbers are read: "the first one" isn't "the first 1".
  const plain = text.toLowerCase().replace(/[’]/g, "'").replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(?:(?:um+|uh+|hmm+|oh|ok(?:ay)?|so|well|i (?:think|guess|say)|i'?ll (?:say|go with)|i'?m (?:gonna|going to) (?:say|go with)|it'?s|its|is it|maybe|probably|definitely) )+/, '')
    .replace(/ (?:i think|i guess|maybe|right)$/, '');
  for (const [re, at] of ORDINAL) if (re.test(plain)) {
    const i = at(choices.length);
    return i >= 0 && i < choices.length ? { index: i } : undefined;
  }
  let said = bareAnswer(text);
  if (!said) return undefined;
  // Only numbers to pick from: a lone "too" or "nein" is the number it sounds like.
  if (choices.every((c) => /^-?\d+(?:\.\d+)?$/.test(c.trim().replace(/,/g, ''))) && SOUNDS_LIKE_NUMBER[fold(said)]) said = SOUNDS_LIKE_NUMBER[fold(said)]!;
  const tf = choices.length === 2 && fold(choices[0]!) === 'true' && fold(choices[1]!) === 'false';
  if (tf) {
    const words = fold(said).split(' ');
    // An explicit true or false wins over a yes or no around it ("no, that's false").
    const tWord = words.some((w) => /^(?:true|tru|truth)$/.test(w));
    const fWord = words.some((w) => /^(?:false|faults?|falls|fols|folse|volse|vols|vals|valls)$/.test(w));
    if (tWord !== fWord) return { index: tWord ? 0 : 1 };
    if (tWord && fWord) return undefined;
    const t = words.some((w) => TRUE_WORD.test(w));
    const f = words.some((w) => FALSE_WORD.test(w));
    if (t !== f && words.length <= 4) return { index: t ? 0 : 1 };
    return undefined;
  }
  // Too much said to be one answer.
  if (said.split(' ').length > 9) return undefined;
  // Each choice by the words only it has ("15 years" against "20 years" is the 15).
  const words = choices.map((c) => answerWords(spokenNumbers(c)));
  const distinct = words.map((ws, i) => ws.filter((w) => !words.some((o, j) => j !== i && o.includes(w))));
  const shared = new Set(words.flat().filter((w) => words.filter((ws) => ws.includes(w)).length > 1));
  // What they said without the words every choice shares ("Merlin" of "Merlin 66").
  const saidOwn = answerWords(said).filter((w) => !shared.has(w)).join(' ');
  // Every word of two choices said ("Paris or London"): no single answer.
  const saidWords = answerWords(said);
  // A choice with no words of its own ("Grand Theft Auto" beside "Grand Theft
  // Auto III") is inside the others: saying a longer one isn't saying it too.
  const named = choices.filter((_, i) => {
    const need = distinct[i]!;
    return need.length > 0 && need.every((w) => saidWords.some((x) => (/\d/.test(w) ? x === w : sameWord(x, w))));
  });
  if (named.length >= 2) return { several: true };
  /** A number is right or wrong, never "sounds like": 1969 isn't near 1965. */
  const numeric = (w: string) => /^\d+(?:\.\d+)?$/.test(w);
  const scores = choices.map((c, i) => {
    // Inside the others: said with another choice's own words, it's that other choice.
    if (!distinct[i]!.length) return named.length ? 0 : Math.max(answerScore(said, c), numberMatch(said, c), alike(said, c));
    const own = distinct[i]!.join(' ');
    if (distinct[i]!.every(numeric)) return Math.max(numberMatch(saidOwn, own), answerWords(saidOwn).join(' ') === own ? 1 : 0);
    return Math.max(answerScore(said, own), numberMatch(said, own), alike(saidOwn, own) * 0.95);
  });
  const order = scores.map((s, i) => [s, i] as const).sort((a, b) => b[0] - a[0]);
  const best = order[0]!;
  const second = order[1] ?? ([0, -1] as const);
  // Said two of them.
  if (best[0] >= 0.75 && second[0] >= 0.75 && best[0] - second[0] < 0.15) return { several: true };
  if (best[0] >= 0.75 && best[0] - second[0] >= 0.15) return { index: best[1] };
  // Nearest by a clear margin: a misheard name.
  if (best[0] >= 0.6 && best[0] - second[0] >= 0.25) return { index: best[1] };
  return undefined;
}

/** A number in the answer said as a number: "1969", "99.94". */
function numberMatch(said: string, answer: string): number {
  const want = answer.replace(/,(?=\d{3}\b)/g, '').match(/^\s*-?\d+(?:\.\d+)?\s*$/)?.[0]?.trim();
  if (!want) return 0;
  const got = said.replace(/,(?=\d{3}\b)/g, '').match(/-?\d+(?:\.\d+)?/g) ?? [];
  return got.length === 1 && Number(got[0]) === Number(want) ? 1 : 0;
}

export type Heard = 'right' | 'close' | 'wrong';

/** An answer said without choices: right if it names (most of) the answer or
 *  one of the other ways to say it. */
export function freeAnswer(text: string, answer: string, accept: readonly string[] = []): Heard {
  const said = bareAnswer(text);
  if (!said) return 'wrong';
  let best = 0;
  let near = 0;
  for (const raw of [answer, ...accept]) {
    // The answer read the same way as what was said ("World War II" = "world war 2").
    const a = spokenNumbers(raw);
    best = Math.max(best, answerScore(said, a), numberMatch(said, a), answerScore(said, a.replace(/^(?:the|a|an)\s+/i, '')));
    near = Math.max(near, alike(said, a));
  }
  // An answer with a number in it needs that number: "Grand Theft Auto" isn't "Grand Theft Auto III".
  const needs = [answer, ...accept].map((a) => answerWords(spokenNumbers(a)).filter((w) => /^\d/.test(w)));
  const saidNums = new Set(answerWords(said).filter((w) => /^\d/.test(w)));
  if (needs.every((n) => n.length && !n.every((w) => saidNums.has(w)))) {
    best = Math.min(best, 0.6);
    near = Math.min(near, 0.9);
  }
  if (best >= 0.75 || near >= 0.95) return 'right';
  // Spelled differently by speech recognition ("Nasferado"): close, for the model to settle.
  return best >= 0.5 || near >= 0.7 ? 'close' : 'wrong';
}

/** Short enough, and shaped like an answer, to count as someone's try. */
export function looksLikeAnswer(text: string): boolean {
  const said = bareAnswer(text);
  const n = said.split(/\s+/).filter(Boolean).length;
  return n > 0 && n <= 6;
}
