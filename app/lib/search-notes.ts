import type { VoiceNote } from "./voice-data.ts";

function normalizeArabic(value: string) {
  return value
    .toLocaleLowerCase("ar")
    .normalize("NFKD")
    .replace(/[\u064b-\u065f\u0670\u06d6-\u06ed]/g, "")
    .replace(/ـ/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/[ؤ]/g, "و")
    .replace(/[ئ]/g, "ي")
    .replace(/[ى]/g, "ي")
    .replace(/[ة]/g, "ه")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

type SearchText = { source: string; text: string; tokens?: string[] };
const cache = new WeakMap<VoiceNote, SearchText>();

// For long transcripts, a spelling comparison only needs the narrow diagonal
// that can still finish within one or two edits.
function closeSpelling(a: string, b: string, limit: number) {
  if (Math.abs(a.length - b.length) > limit) return false;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  let current = new Array<number>(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    current[0] = i;
    const start = Math.max(1, i - limit), end = Math.min(b.length, i + limit);
    if (start > 1) current[start - 1] = limit + 1;
    let best = current[0];
    for (let j = start; j <= end; j++) {
      current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + Number(a[i - 1] !== b[j - 1]));
      best = Math.min(best, current[j]);
    }
    if (best > limit) return false;
    if (end < b.length) current[end + 1] = limit + 1;
    [previous, current] = [current, previous];
  }
  return previous[b.length] <= limit;
}

export function searchNotes(notes: VoiceNote[], query: string) {
  const normalized = normalizeArabic(query);
  if (!normalized) return notes;
  const terms = [...new Set(normalized.split(" "))].map(term => ({
    term, allowance: term.length > 7 ? 2 : 1, spellings: new Map<string, boolean>(),
  }));
  return notes.filter(note => {
    let item = cache.get(note);
    if (!item || item.source !== note.transcript) {
      item = { source: note.transcript, text: normalizeArabic(note.transcript) };
      cache.set(note, item);
    }
    const entry = item;
    return terms.every(({ term, allowance, spellings }) => {
      if (entry.text.includes(term)) return true;
      if (term.length < 4) return false;
      entry.tokens ??= entry.text.split(" ");
      return entry.tokens.some(token => {
        if (Math.abs(token.length - term.length) > allowance) return false;
        const known = spellings.get(token);
        if (known !== undefined) return known;
        const matches = closeSpelling(token, term, allowance);
        spellings.set(token, matches);
        return matches;
      });
    });
  });
}
