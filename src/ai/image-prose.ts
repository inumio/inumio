/**
 * A small, deterministic bridge from conversational picture requests to the existing
 * image pipeline. This is deliberately not an engine tool: the common request
 * ("Inumio, make a picture of ...", "draw me ...") is recognised locally, so it costs
 * no completion and no extra tool round trip. `AI_Image_Prose_Enabled` controls it.
 */

const MAX_PROMPT_CHARS = 2000;

const IMAGE_NOUNS =
  '(?:pictures?|images?|photos?|photographs?|drawings?|paintings?|illustrations?|sketches?|artworks?|renders?|portraits?|wallpapers?|posters?|diagrams?|art)';

const PRODUCTION_VERBS =
  '(?:make|create|generate|produce|design|craft|draw|paint|sketch|render|illustrate|show|send|give|take)';

const VISUAL_VERBS = '(?:draw|paint|sketch|render|illustrate)';

const DESCRIPTION_LEAD =
  '(?:of|showing|with|depicting|featuring|that\\s+shows|that\\s+depicts|about|where)';

/** "me a ..." is a request for the bot, not part of the picture subject. */
const ACTOR =
  '(?:(?:me|us)\\s+(?=(?:a|an|the|some|one|another|my|our|this|that|two|three|four|five|\\d)\\b)|for\\s+(?:me|us)\\s+)?';

const NOUN_REQUEST = new RegExp(
  `^${PRODUCTION_VERBS}\\s+${ACTOR}(?:(?:a|an|the|some|one|another)\\s+)?${IMAGE_NOUNS}\\s+${DESCRIPTION_LEAD}\\s+(.+)$`,
  'i',
);

const VISUAL_REQUEST = new RegExp(`^${VISUAL_VERBS}\\s+${ACTOR}(.+)$`, 'i');

const WANT_REQUEST = new RegExp(
  `^(?:i\\s+(?:want|need|would\\s+like|would\\s+love)|i\\s*['’]d\\s+(?:like|love)|(?:can|could)\\s+(?:i|we)\\s+get)\\s+(?:(?:a|an|the|some|one|another)\\s+)?${IMAGE_NOUNS}\\s+${DESCRIPTION_LEAD}\\s+(.+)$`,
  'i',
);

const ONLY_AN_IMAGE = new RegExp(
  `^(?:(?:a|an|the|some|one|another)\\s+)?${IMAGE_NOUNS}\\s*$`,
  'i',
);

/** "draw a picture of" has an image noun but no subject after it. */
const DANGLING_REQUEST = new RegExp(
  `^(?:(?:a|an|the|some|one|another)\\s+)?${IMAGE_NOUNS}\\s+${DESCRIPTION_LEAD}$`,
  'i',
);

/** A request that asks for instructions or description is not a generation request. */
const QUESTION_OR_INSTRUCTION =
  /^(?:how|what|why|when|where|who|whom|whose|which|explain|describe|tell\s+me|teach\s+me|show\s+me\s+how|help\s+me\s+(?:understand|learn|write|make)|do\s+you\s+know)\b/i;

const TOO_VAGUE = /^(?:it|this|that|them|these|those|something|anything|stuff|one)$/i;

/** Idiomatic "draw conclusions", "render assistance" and the like are not pictures. */
const NOT_A_PICTURE = /^(?:conclusions?|attention|comparisons?|parallels?|assistance|support|inspiration|blood|aid|a\s+blank|near)\b/i;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normaliseNames(names: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of names) {
    const name = raw.trim().replace(/^@/, '');
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out.sort((a, b) => b.length - a.length || a.localeCompare(b));
}

/** Remove a leading greeting and the bot's own address ("Inumio,", "@inumio"). */
function stripAddress(text: string, names: string[]): string {
  const sorted = normaliseNames(names);
  let rest = text.trim();
  for (let round = 0; round < 8; round += 1) {
    const before = rest;
    rest = rest.replace(/^(?:hey|hi|hello|hiya|yo)\b[\s,;:!?—–-]*/i, '');
    for (const name of sorted) {
      const escaped = escapeRegExp(name);
      const at = new RegExp(`^@${escaped}(?![a-z0-9._-])[\\s,;:!?—–-]*`, 'i');
      if (at.test(rest)) {
        rest = rest.replace(at, '');
        break;
      }
      // A bare name is a vocative only when punctuation separates it from the request.
      const bare = new RegExp(`^${escaped}(?=$|\\s*[,;:!?—–-])[\\s,;:!?—–-]*`, 'i');
      if (bare.test(rest)) {
        rest = rest.replace(bare, '');
        break;
      }
    }
    if (rest === before) break;
  }
  return rest.trim();
}

/** Remove "please", "can you", "I want you to" while leaving "I want a picture of". */
function stripRequestLead(text: string): string {
  let rest = text.trim();
  for (let round = 0; round < 8; round += 1) {
    const before = rest;
    rest = rest.replace(/^(?:please|pls|kindly)\b[\s,;:!?—–-]*/i, '');
    rest = rest.replace(
      /^(?:can|could|would|will)\s+you\b(?:\s+please)?[\s,;:!?—–-]*/i,
      '',
    );
    rest = rest.replace(
      /^do\s+you\s+think\s+(?:you\s+)?(?:can|could|would)\b(?:\s+please)?[\s,;:!?—–-]*/i,
      '',
    );
    rest = rest.replace(
      /^i(?:\s+would\s+(?:like|love)|['’]d\s+(?:like|love)|\s+(?:want|need))\s+you\s+to\b[\s,;:!?—–-]*/i,
      '',
    );
    if (rest === before) break;
  }
  return rest.trim();
}

function cleanPrompt(raw: string): string {
  let prompt = raw.replace(/\s+/g, ' ').trim();
  prompt = prompt.replace(/^[,;:.\-–—\s]+/, '');
  prompt = prompt.replace(/[\s,;]+(?:please|pls)\s*[.!?]*$/i, '').trim();
  prompt = prompt.replace(/[?!]+$/, '').trim();
  const quoted = /^(["'“”‘’])([\s\S]*)\1$/.exec(prompt);
  if (quoted?.[2]) prompt = quoted[2].trim();
  return prompt.slice(0, MAX_PROMPT_CHARS).trim();
}

/**
 * The picture prompt asked for in prose, or undefined when the message is not an
 * explicit image request. The caller still owns the gate, rate limit and image switch.
 */
export function imagePromptFromProse(body: string, botNames: string[] = []): string | undefined {
  let rest = stripAddress(body, botNames);
  rest = stripRequestLead(rest);
  if (!rest) return undefined;
  if (QUESTION_OR_INSTRUCTION.test(rest)) return undefined;

  // A request that names an image first is the most specific shape, so try it before
  // the draw/paint-only form (which would otherwise read "a picture of ..." as content).
  const noun = NOUN_REQUEST.exec(rest) ?? WANT_REQUEST.exec(rest);
  if (noun?.[1]) {
    const prompt = cleanPrompt(noun[1]);
    return prompt &&
      prompt.length >= 3 &&
      !ONLY_AN_IMAGE.test(prompt) &&
      !DANGLING_REQUEST.test(prompt) &&
      !TOO_VAGUE.test(prompt)
      ? prompt
      : undefined;
  }

  const visual = VISUAL_REQUEST.exec(rest);
  if (!visual?.[1]) return undefined;
  const prompt = cleanPrompt(visual[1]);
  if (
    prompt.length < 3 ||
    ONLY_AN_IMAGE.test(prompt) ||
    DANGLING_REQUEST.test(prompt) ||
    TOO_VAGUE.test(prompt) ||
    NOT_A_PICTURE.test(prompt)
  ) {
    return undefined;
  }
  return prompt;
}
