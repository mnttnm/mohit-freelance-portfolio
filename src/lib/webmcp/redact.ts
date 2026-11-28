/**
 * Contact-detail redaction for public-by-link takeaways.
 *
 * Shared by the browser tool (before anything leaves the tab) and the server
 * (before anything is stored), so a takeaway never publishes an email
 * address, a phone number, or a name/email the visitor gave the site.
 * Found by tests/webmcp/fake-visitor-agent.test.ts.
 */
import type { SaveTakeawayInput } from './contracts';

export const REDACTED = '[hidden]';

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
// A run of digits and phone punctuation holding at least 10 digits.
const PHONE = /\+?\(?\d[\d\s().-]{8,}\d/g;

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** NFKC folds look-alikes such as a fullwidth @; format characters hide nothing. */
function canonicalize(value: string) {
  return value.normalize('NFKC').replace(/\p{Cf}/gu, '');
}

/** Full name, email, and each name part of 3+ letters. */
export function identityTerms(identity: { name?: string; email?: string }) {
  const name = canonicalize(identity.name ?? '').trim();
  const email = canonicalize(identity.email ?? '').trim();
  return [...new Set([email, name, ...name.split(/\s+/).filter((part) => part.length >= 3)])]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
}

export function redactContactDetails(value: string, knownTerms: string[] = []) {
  let text = canonicalize(value);
  for (const term of knownTerms) {
    text = text.replace(
      new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(term)}(?![\\p{L}\\p{N}])`, 'giu'),
      REDACTED,
    );
  }
  return text
    .replace(EMAIL, REDACTED)
    .replace(PHONE, (match) => ((match.match(/\d/g)?.length ?? 0) >= 10 ? REDACTED : match));
}

function redactField(value: string, knownTerms: string[], max: number) {
  return redactContactDetails(value, knownTerms).slice(0, max);
}

/** Redacts every visitor-written field and keeps each within its contract limit. */
export function redactTakeawayInput<T extends SaveTakeawayInput>(input: T, knownTerms: string[] = []): T {
  return {
    ...input,
    focus: redactField(input.focus, knownTerms, 500),
    audience: input.audience === undefined ? undefined : redactField(input.audience, knownTerms, 80),
    notes: input.notes === undefined ? undefined : redactField(input.notes, knownTerms, 800),
    questions: input.questions.map((question) => redactField(question, knownTerms, 160)),
  };
}
