function passesLuhn(digits: string) {
  let sum = 0;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = Number(digits[i]);
    if ((digits.length - i) % 2 === 0) digit *= 2;
    sum += digit > 9 ? digit - 9 : digit;
  }
  return sum % 10 === 0;
}

function hasPaymentCard(text: string) {
  // A booking URL can include a 13-digit Unix timestamp in milliseconds.
  const timestamps = /[?&](?:start|end|time|timestamp|ts)=1\d{12}\b/gi;
  // Match a whole number or card-style groups. Joining arbitrary digits can
  // turn nearby dates, phone numbers or pieces of a UUID into a valid checksum.
  const candidates =
    /(?<![\w+]|\d-)(?:\d{13,19}|\d{4}(?:[ \u00a0-]\d{4,6}){1,3}[ \u00a0-]\d{1,7})(?!\w|-\d)/g;
  for (const [candidate] of text
    .replace(timestamps, " ")
    .matchAll(candidates)) {
    // A separate expiry or security code can immediately follow the card.
    let digits = "";
    for (const group of candidate.split(/\D/)) {
      digits += group;
      if (digits.length > 19) break;
      if (digits.length >= 13 && passesLuhn(digits)) return true;
    }
  }
  return false;
}

function hasCredential(text: string) {
  const assignments =
    /(?:\b|_)(password|passcode|api[ _-]?key|secret|recovery[ _-]?code)["']?\s*([:=])\s*("[^"\r\n]+"|'[^'\r\n]+'|[^\s"',;]+)/gi;
  for (const [, name, separator, value] of text.matchAll(assignments)) {
    const quoted = /^["']/.test(value);
    const raw = quoted ? value.slice(1, -1) : value;
    if (raw.length < 4 || /^(?:[\s*•.?]+|\[redacted\]|<redacted>)$/i.test(raw))
      continue;
    // "A secret: dinner is on me" is ordinary prose.
    if (
      name.toLowerCase() === "secret" &&
      separator === ":" &&
      !quoted &&
      /^\p{L}\p{Ll}*[.!?]*$/u.test(raw)
    )
      continue;
    return true;
  }
  return false;
}

const checks: Record<string, (text: string) => boolean> = {
  bearer_token: (text) =>
    /\bsb_live_[\w-]{12,}/.test(text) ||
    /\bauthorization["']?\s*:\s*["']?bearer\s+[a-z\d._~+/-]{16,}/i.test(text),
  api_key: (text) =>
    /\b(?:sk-(?:ant|proj|svcacct)-|ghp_|github_pat_|[sr]k_live_|xox[bp]-)[\w-]{12,}/.test(
      text,
    ) ||
    /\bsk-\w{16,}/.test(text) ||
    /\bAKIA[A-Z0-9]{16}\b/.test(text),
  private_key: (text) =>
    /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/.test(text),
  payment_card: hasPaymentCard,
  government_id: (text) =>
    /(?<![\w+]|\d-)\d{3}-\d{2}-\d{4}(?!\w|-\d)/.test(text) ||
    /\b(?:ssn|sin|social (?:security|insurance))(?: number)?\b["']?(?:\s*(?:is\b|[:=#-]))?\s*["']?\d{3}[ -]?(?:\d{2}[ -]?\d{4}|\d{3}[ -]?\d{3})\b/i.test(
      text,
    ),
  credential: hasCredential,
};

export function scanMessage(body: string, topic?: string) {
  // Check the fields separately and expose only fixed category names.
  const categories: string[] = [];
  for (const [category, matches] of Object.entries(checks))
    if (matches(body) || (topic && matches(topic))) categories.push(category);
  return { blocked: categories.length > 0, categories };
}
