/**
 * What the admin may type in the review screen (an edit of a proposed value, or a manual entry for a song nothing matched), checked before it is
 * kept: text trimmed and bounded, a track number an integer, years in the display format ("1986", "1986 / 2014 remaster"), tags as single lowercase
 * words. A typed value is the admin's own decision, so it is stored with source "manual", which locks it against every later run. Pure.
 */
import { cleanText } from "@/lib/apiValidation";
import { isTagWord, toTagWord } from "@/lib/enrich/tags";
import { YEAR_KINDS, type EnrichField, type ProposedValue, type YearEntry, type YearKind, type YearValue } from "@/lib/enrich/types";

export const EDITABLE_FIELDS: readonly EnrichField[] = ["title", "artist", "artistCredit", "albumArtist", "album", "trackNumber", "year", "tags"];

const validYear = (n: number) => Number.isInteger(n) && n >= 1900 && n <= 2100;

/** "1986" or "1986 / 2014 remaster / 2019 re-release" (the format formatYears writes). Null when it is not that. */
export function parseYearText(text: string): YearValue | null {
  const parts = text.split("/").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  const first = /^(\d{4})$/.exec(parts[0]);
  if (!first || !validYear(Number(first[1]))) return null;
  const extra: YearEntry[] = [];
  for (const part of parts.slice(1)) {
    const m = /^(\d{4})\s+(remaster|remix|re-release|compilation)$/i.exec(part);
    if (!m || !validYear(Number(m[1]))) return null;
    extra.push({ year: Number(m[1]), kind: m[2].toLowerCase() as YearKind });
  }
  if (extra.some((e) => !YEAR_KINDS.includes(e.kind))) return null;
  return { originalYear: Number(first[1]), extra };
}

export type EditResult = { ok: true; value: ProposedValue } | { ok: false; error: string };

export function parseEditedValue(field: string, raw: unknown): EditResult {
  if (!(EDITABLE_FIELDS as readonly string[]).includes(field)) return { ok: false, error: "That field cannot be edited here." };
  switch (field as EnrichField) {
    case "title":
    case "artist":
    case "artistCredit":
    case "albumArtist":
    case "album": {
      const text = cleanText(raw, 200);
      return text ? { ok: true, value: text } : { ok: false, error: "Type a value." };
    }
    case "trackNumber": {
      const n = typeof raw === "number" ? raw : Number(typeof raw === "string" ? raw.trim() : NaN);
      return Number.isInteger(n) && n >= 1 && n <= 999 ? { ok: true, value: n } : { ok: false, error: "The track number must be a whole number from 1 to 999." };
    }
    case "year": {
      const v = parseYearText(typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw : "");
      return v ? { ok: true, value: v } : { ok: false, error: 'Write the year like "1986" or "1986 / 2014 remaster" (kinds: remaster, remix, re-release, compilation).' };
    }
    case "tags": {
      const items = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[\s,;]+/) : [];
      const words = [...new Set(items.map((i) => (typeof i === "string" ? toTagWord(i) : null)).filter((w): w is string => w != null && isTagWord(w)))];
      return words.length > 0 ? { ok: true, value: words } : { ok: false, error: "Type tags as single lowercase words, separated by spaces or commas." };
    }
    default:
      return { ok: false, error: "That field cannot be edited here." };
  }
}
