/**
 * The songs and effects the deck stage holds decoded, so a transition can use one without waiting. Decoded audio is large (a four-minute stereo song is
 * about 85 MB), and a phone's browser reloads the page when it holds too much, so only the most recently used are kept, up to a total size.
 */
const MB = 1024 * 1024;

/** Room for two ordinary songs and some effects. */
export const PHONE_AUDIO_BUDGET_BYTES = 200 * MB;
export const COMPUTER_AUDIO_BUDGET_BYTES = 500 * MB;

type Decoded = Pick<AudioBuffer, "length" | "numberOfChannels">;

/** What a decoded buffer takes up: one 32-bit number for each sample of each channel. */
export const audioBytes = (buffer: Decoded) => buffer.length * buffer.numberOfChannels * 4;

/** A phone or tablet (a finger for a pointer) gets the smaller allowance. */
export function audioBudgetBytes(): number {
  const touch = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;
  return touch ? PHONE_AUDIO_BUDGET_BYTES : COMPUTER_AUDIO_BUDGET_BYTES;
}

export class AudioBufferCache<B extends Decoded> {
  private readonly entries = new Map<string, B>();

  constructor(private readonly budget: () => number = audioBudgetBytes) {}

  /** The buffer, counted as just used; undefined when it was never kept or has made room for a newer one. */
  get(key: string): B | undefined {
    const value = this.entries.get(key);
    if (value === undefined) return undefined;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  /** Keeps the buffer, dropping those used longest ago until the total fits. The newest is kept even if it is over the budget on its own. */
  set(key: string, value: B): void {
    this.entries.delete(key);
    this.entries.set(key, value);
    const budget = this.budget();
    let total = this.bytes;
    for (const [oldKey, old] of this.entries) {
      if (total <= budget || oldKey === key) break;
      this.entries.delete(oldKey);
      total -= audioBytes(old);
    }
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  get bytes(): number {
    let total = 0;
    for (const buffer of this.entries.values()) total += audioBytes(buffer);
    return total;
  }
}
