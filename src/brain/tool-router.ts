// Pick the tools a request plausibly needs, so each model call carries only
// a few tool descriptions instead of all of them (each one costs tokens on
// every call, and free tiers limit tokens per minute). Generous on purpose:
// a false match only costs a little; a miss means the model can't help.

import type { Tool } from '../core/interfaces.js';

export interface RouteHints {
  /** A party game is running in the caller's channel. */
  gameRunning?: boolean;
  /** The caller has timers or reminders set. */
  hasTimers?: boolean;
  /** Music is playing in the call. */
  musicPlaying?: boolean;
}

const GROUPS: { tools: string[]; words: RegExp; when?: (h: RouteHints) => boolean }[] = [
  {
    tools: ['set_timer', 'set_reminder', 'list_timers', 'cancel_timer', 'set_alarm', 'edit_alarm', 'alarm_control', 'alarm_options'],
    words: /\b(timers?|remind(er|ers|me)?|alarms?|wake (me|up)|get (me )?up|snooze|ring(ing|tone)?s?|sounds?|in \d+ ?(sec|second|min|minute|hour)s?|minutes?|hours?|countdown|tomorrow at|tonight at|at \d|o'?clock|how long|time left|[ap]\.? ?m\b|morning|weekdays?|weekends?|daily)\b/i,
    when: (h) => !!h.hasTimers,
  },
  {
    tools: ['remember', 'forget'],
    words: /\b(remember|forget|note (that|down)|don'?t forget|keep in mind|save (that|this))\b/i,
  },
  {
    tools: ['roll_dice', 'flip_coin', 'game', 'trivia'],
    words: /\b(roll|dice|die|d\d+|coin|flip|heads|tails|trivia|quiz|riddles?|game|play|score|points?|would you rather|guess|random|pick (one|a number)|answer|winner|round)\b/i,
    when: (h) => !!h.gameRunning,
  },
  {
    tools: ['game_server_status', 'game_server_control', 'game_server_whitelist', 'game_server_say'],
    words: /\b(servers?|minecraft|mc|smp|online|on now|playing|players?|who'?s on|up\b|down\b|start|stop|restart|reboot|boot|shut|white ?list(ed)?|bedrock|gamertag|in-?game|game chat|tell (them|everyone)|announce|broadcast)\b/i,
  },
  {
    tools: ['plex_recently_added', 'plex_search', 'downloads', 'upcoming_episodes'],
    words: /\b(plex|movies?|shows?|episodes?|series|download(ing|s|ed)?|added|watch|library|airing|comes? out|new on|anime|film)\b/i,
  },
  {
    tools: ['steam_friends', 'steam_wishlist_sales', 'steam_price'],
    words: /\b(steam|wish ?list|on sale|sales?|discount(ed|s)?|deals?|price[ds]?|cost(s|ing)?|how much|cheap|friends?|online|playing|anyone|anybody|who'?s on)\b/i,
  },
  {
    tools: ['whats_new', 'digest_prefs', 'post_recap'],
    words: /\b(miss(ed)?|catch (me|us) up|what'?s new|anything new|while i was (gone|away|out)|heads?.?ups?|stop telling|don'?t tell me|recap|name me)\b/i,
  },
];

/** Tools for this request: the always-on ones plus any matching group. */
export function routeTools(all: Tool[], text: string, hints: RouteHints = {}): Tool[] {
  const grouped = new Set(GROUPS.flatMap((g) => g.tools));
  const want = new Set(all.map((t) => t.spec.name).filter((n) => !grouped.has(n))); // get_time, web_search
  for (const g of GROUPS) if (g.words.test(text) || g.when?.(hints)) for (const n of g.tools) want.add(n);
  return all.filter((t) => (t.route ? t.route.test(text) : want.has(t.spec.name)));
}
