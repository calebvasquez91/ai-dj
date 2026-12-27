/**
 * Claude Haiku's one job in enrichment: from the tag candidates the sources gave (never from its own memory of the song), CHOOSE and trim to the
 * controlled mood vocabulary and the subgenre words found, as a JSON-schema tool call, with the vocabulary in a prompt-cached system block. It is told
 * to answer "unknown" rather than guess, is shown the song's tempo and loudness so it does not call a slow quiet ballad hype, and its answer is checked
 * again in code (validateTagChoice: vocabulary only, audio sanity check, counts). Not called at all when there are no candidates, or no
 * ANTHROPIC_API_KEY; the local picker (tags.ts chooseLocally) then does the choosing. Answers are cached by what the model was shown.
 */
import { createHash } from "node:crypto";
import { CACHE_TTL_MS, type Fetcher, type ProviderCacheStore } from "@/lib/genre/types";
import { MOOD_VOCAB, validateTagChoice, type ScoredWord } from "@/lib/enrich/tags";
import { MOODS_MAX, MOODS_MIN, SUBGENRES_MAX } from "@/lib/enrich/types";
import type { TagChoice } from "@/lib/enrich/proposal";

/** A current, non-deprecated model id (CLAUDE.md). Overridable with ENRICH_LLM_MODEL. */
export const ENRICH_LLM_MODEL = "claude-haiku-5-5";
const TOOL_NAME = "report_tags";

const SYSTEM = `You pick descriptive tags for one song in a DJ app, from candidates that other sources (Last.fm, MusicBrainz) supplied.
Choose ONLY from the candidates and the allowed mood list. Never add a tag that no source supported, and never use your own memory of the song to invent one.
Moods: pick ${MOODS_MIN} to ${MOODS_MAX} from the allowed list that the candidates support. Subgenres: pick 1 to ${SUBGENRES_MAX} from the candidate subgenre words.
You are given the song's tempo (BPM) and loudness (0 to 1, null if unmeasured): never choose hype, energetic, aggressive, bouncy or anthemic for a slow, quiet song, or chill, mellow or dreamy for a fast, loud one.
If the candidates do not support a confident choice, answer unknown: true with empty lists. Do not guess.`;

export interface TagChoiceInput {
  title: string;
  artist: string;
  album?: string | null;
  year?: number | null;
  /** Context only. */
  genre?: string | null;
  bpm: number | null;
  energy: number | null;
  moodCandidates: ScoredWord[];
  subgenreCandidates: ScoredWord[];
}

interface ToolInput {
  moods?: unknown;
  subgenres?: unknown;
  unknown?: unknown;
}

function toolSchema(subgenreWords: string[]) {
  return {
    name: TOOL_NAME,
    description: "Report the chosen tags, or unknown: true when the candidates do not support a confident choice.",
    input_schema: {
      type: "object",
      properties: {
        moods: { type: "array", maxItems: MOODS_MAX, items: { type: "string", enum: [...MOOD_VOCAB] } },
        subgenres: { type: "array", maxItems: SUBGENRES_MAX, items: subgenreWords.length ? { type: "string", enum: subgenreWords } : { type: "string", enum: ["none"] } },
        unknown: { type: "boolean" },
      },
      required: ["moods", "subgenres", "unknown"],
    },
  };
}

export interface TagLlmDeps {
  fetcher: Fetcher;
  cache: ProviderCacheStore;
  apiKey: () => string | undefined;
  model?: () => string;
}

export function createTagLlm({ fetcher, cache, apiKey, model = () => process.env.ENRICH_LLM_MODEL || ENRICH_LLM_MODEL }: TagLlmDeps) {
  return {
    configured: () => Boolean(apiKey()),
    /** The choice, null when the model is unavailable or failed (the caller falls back to the local picker), or { unknown: true } when it declined. */
    async choose(input: TagChoiceInput): Promise<TagChoice | null> {
      const key = apiKey();
      if (!key) return null;
      if (input.moodCandidates.length === 0 && input.subgenreCandidates.length === 0) return null;
      const shown = {
        title: input.title,
        artist: input.artist,
        album: input.album ?? null,
        year: input.year ?? null,
        genre: input.genre ?? null,
        bpm: input.bpm == null ? null : Math.round(input.bpm),
        loudness: input.energy == null ? null : Math.round(input.energy * 100) / 100,
        moodCandidates: input.moodCandidates.slice(0, 12).map((c) => ({ mood: c.word, score: Math.round(c.score * 100) / 100 })),
        subgenreCandidates: input.subgenreCandidates.slice(0, 10).map((c) => ({ subgenre: c.word, score: Math.round(c.score * 100) / 100 })),
      };
      const allowedSubs = shown.subgenreCandidates.map((c) => c.subgenre);
      const modelId = model();
      const cacheKey = `enrich-llm:${modelId}:${createHash("sha1").update(JSON.stringify(shown)).digest("hex")}`;
      try {
        let answer = (await cache.get(cacheKey)) as ToolInput | undefined;
        if (answer === undefined) {
          const res = await fetcher("https://api.anthropic.com/v1/messages", {
            method: "POST",
            headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
            body: JSON.stringify({
              model: modelId,
              max_tokens: 300,
              system: [
                { type: "text", text: SYSTEM },
                { type: "text", text: `Allowed moods: ${MOOD_VOCAB.join(", ")}`, cache_control: { type: "ephemeral" } },
              ],
              tools: [toolSchema(allowedSubs)],
              tool_choice: { type: "tool", name: TOOL_NAME },
              messages: [{ role: "user", content: JSON.stringify(shown) }],
            }),
            signal: AbortSignal.timeout(20_000),
          });
          if (!res.ok) return null;
          const data = (await res.json()) as { content?: { type: string; name?: string; input?: unknown }[] };
          const block = data.content?.find((c) => c.type === "tool_use" && c.name === TOOL_NAME);
          if (!block) return null;
          answer = block.input as ToolInput;
          await cache.set(cacheKey, "llm", answer, CACHE_TTL_MS);
        }
        if (answer.unknown === true) return { moods: [], subgenres: [], source: "llm", unknown: true };
        const checked = validateTagChoice(answer, new Set(allowedSubs), { bpm: input.bpm, energy: input.energy });
        return { ...checked, source: "llm" };
      } catch {
        return null;
      }
    },
  };
}
export type TagLlm = ReturnType<typeof createTagLlm>;
