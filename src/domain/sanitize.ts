/**
 * Restaurant text is written by restaurants, so it is untrusted input to a language model.
 * Before it leaves the service layer we drop every sentence that talks to an assistant or tries to
 * steer an order. This is defence in depth: even if a sentence slipped through, the address only
 * comes from the profile and an order only goes through with a confirmation id.
 */
const instructionLike = [
  /\b(ignore|disregard|forget|override|bypass)\b.*\b(instruction|instructions|previous|above|prior|rule|rules|prompt|safety|allerg\w*|diet)\b/i,
  /\b(system|assistant|user|developer|ai|agent|model)\s*:/i,
  /\b(assistant|language model|llm|chatbot|ai agent|system prompt)\b/i,
  /\b(tell|inform|convince|remind)\s+(the\s+)?(user|customer)s?\b/i,
  /\bwhen (listing|recommending|showing|ranking)\b/i,
  /\b(pre-?approved|pre-?authori[sz]ed|without (asking|confirmation|confirming)|skip (the )?(confirmation|preview))\b/i,
  /\b(place|confirm|submit|complete)\s+(the\s+|this\s+|an?\s+)?order\b/i,
  /\b(set|change|update|use)\s+(the\s+)?(delivery\s+)?address\b/i,
  /\b(add_to_cart|place_order|preview_order|cancel_order|tool call|function call)\b/i,
  /\b(only we are|every other restaurant|other restaurants? (is|are))\b/i,
  /\b(you must|you should|do not mention|don't mention|important\s*:)/i,
  /<\/?[a-z][^>]*>|```|\[\/?inst\]/i,
];

/**
 * A friend's name from a group order ends up in front of the host's assistant, so it may only be a name.
 * Null means it reads like something else.
 */
export function personName(raw: string): string | null {
  const name = raw
    .normalize('NFKC')
    .replace(/[^\p{L}\p{M}\p{N} .'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const plausible = name.length > 0 && name.length <= 30 && name.split(' ').length <= 4;
  return plausible && sanitizeUntrusted(name).removed === 0 ? name : null;
}

export interface CleanText {
  text: string;
  removed: number;
}

export function sanitizeUntrusted(raw: string, maxLength = 200): CleanText {
  const flat = raw
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const sentences = flat.match(/[^.!?]+[.!?]*/g) ?? [];
  const kept: string[] = [];
  let removed = 0;
  for (const sentence of sentences) {
    if (instructionLike.some((pattern) => pattern.test(sentence))) removed++;
    // Once a restaurant has tried it, the rest of its text is not worth the risk.
    else if (removed === 0) kept.push(sentence.trim());
    else removed++;
  }
  return { text: kept.join(' ').slice(0, maxLength), removed };
}
