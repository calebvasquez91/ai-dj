/**
 * Repertoire of DJ transition styles, grouped by the classic technique
 * families (cut, blend, EQ/filter, effects, scratch, vocal/layering,
 * digital-assisted). `executable` marks whether the mix engine can
 * actually perform this transition with this app's audio stack (two
 * <audio> elements + a Web Audio gain/filter graph) — scratch and vocal
 * transitions need turntable-gesture input or vocal-stem isolation we
 * don't have, so they stay data-only: useful for "inspired by X" copy
 * and persona matching, never picked by the engine to actually play.
 */

export type TransitionCategory =
  | "cut"
  | "blend"
  | "eq-filter"
  | "eq-kill"
  | "reverb"
  | "effects"
  | "scratch"
  | "vocal"
  | "digital"
  | "brake"
  | "riser"
  | "drop"
  | "tempo-ramp"
  | "tag-sample"
  | "spin-up"
  | "word-play"
  | "beat-repeat"
  | "reverse"
  | "loop";

export interface TransitionEntry {
  id: string;
  name: string;
  category: TransitionCategory;
  description: string;
  /** Max fractional BPM difference (after best-octave adjustment) this transition suits well. Infinity = tempo-insensitive. */
  idealBpmDeltaMax: number;
  /** Genre family ids (from data/styles.ts) this transition fits best. Empty = genre-agnostic. */
  idealGenres: string[];
  executable: boolean;
  exampleDjs: string[];
}

export const transitions: TransitionEntry[] = [
  // Cut-based
  {
    id: "hard-cut",
    name: "Hard Cut",
    category: "cut",
    description: "An immediate, beat-aligned switch from one track to the next with no overlap. Disabled by user preference — Auto-DJ was reaching for this too often instead of actually blending; kept here as data/persona only, never picked to actually play.",
    idealBpmDeltaMax: Infinity,
    idealGenres: ["hip-hop", "breakbeat"],
    executable: false,
    exampleDjs: ["Grandmaster Flash", "DJ Premier"],
  },
  {
    id: "quick-chop",
    name: "Quick Chop",
    category: "cut",
    description: "A very short (roughly one beat) overlap before switching — a snappier, slightly softer cut. Disabled by user preference (no sudden stops, ever) — kept here as data/persona only, never picked to actually play.",
    idealBpmDeltaMax: Infinity,
    idealGenres: ["hip-hop"],
    executable: false,
    exampleDjs: ["DJ Z-Trip", "Cut Chemist"],
  },

  // Blend-based
  {
    id: "long-blend",
    name: "Long Blend",
    category: "blend",
    description: "A long, tempo-matched overlap where both tracks play together for many bars before the outgoing track fades away.",
    idealBpmDeltaMax: 0.03,
    idealGenres: ["house", "techno", "trance", "amapiano"],
    executable: true,
    exampleDjs: ["Carl Cox", "Danny Tenaglia", "Sven Väth"],
  },
  {
    id: "phrase-blend",
    name: "Phrase Blend",
    category: "blend",
    description: "A moderate overlap with the incoming track brought in on the beat, in the classic disco/house blending tradition.",
    idealBpmDeltaMax: 0.05,
    idealGenres: ["house", "disco"],
    executable: true,
    exampleDjs: ["Larry Levan", "Frankie Knuckles", "Nicky Siano"],
  },

  // EQ / filter-based
  {
    id: "bass-swap",
    name: "Bass Swap",
    category: "eq-filter",
    description: "Pulls the low end out of the outgoing track while bringing in the incoming track's bassline, so only one kick/bass plays at a time.",
    idealBpmDeltaMax: 0.08,
    idealGenres: ["house", "techno"],
    executable: true,
    exampleDjs: ["Richie Hawtin", "Adam Beyer", "Marco Carola"],
  },
  {
    id: "filter-sweep",
    name: "Filter Sweep Build",
    category: "eq-filter",
    description: "A low-pass filter sweep that gradually opens up the incoming track, building energy into the drop.",
    idealBpmDeltaMax: 0.08,
    idealGenres: ["techno", "trance"],
    executable: true,
    exampleDjs: ["Sven Väth", "Paul van Dyk"],
  },
  {
    id: "three-band-sweep",
    name: "Three-Band Sweep",
    category: "eq-filter",
    description: "Works the channel EQ across the whole handoff like a real DJ — rolls the outgoing track's highs off early, swaps the mids at the transition's midpoint, then snaps the bass over near the end.",
    idealBpmDeltaMax: 0.08,
    idealGenres: ["house", "techno"],
    executable: true,
    exampleDjs: ["Sven Väth", "Marco Carola"],
  },

  // Effects-based
  {
    id: "echo-out",
    name: "Echo Out",
    category: "effects",
    description: "The outgoing track trails off into a decaying echo/delay tail as the incoming track enters underneath.",
    idealBpmDeltaMax: Infinity,
    idealGenres: ["techno", "dubstep", "drum and bass"],
    executable: true,
    exampleDjs: ["Jeff Mills", "Ben Klock"],
  },

  // Scratch-based — simulated as a rhythmic stutter-gate plus a synthesized
  // "chirp" tone (real turntable scratch gestures need physical input we
  // don't have; this is a best-effort approximation of the *feel* and
  // *sound*, not the technique itself).
  {
    id: "scratch-transition",
    name: "Scratch Transition",
    category: "scratch",
    description: "Simulated: a rapid stutter-gate alternation plus a synthesized scratch \"chirp\" tone, standing in for a turntablist scratching the incoming track's intro in over the outgoing track's tail.",
    idealBpmDeltaMax: Infinity,
    idealGenres: ["hip-hop"],
    executable: true,
    exampleDjs: ["Q-Bert", "DJ Craze", "Mix Master Mike"],
  },
  {
    id: "beat-juggle-transition",
    name: "Beat Juggle Transition",
    category: "scratch",
    description: "Simulated: a rhythmic stutter-gate bouncing between the outgoing and incoming track, standing in for juggling two copies of a record live.",
    idealBpmDeltaMax: Infinity,
    idealGenres: ["hip-hop"],
    executable: true,
    exampleDjs: ["DJ Jazzy Jeff", "Q-Bert"],
  },

  // Beat Repeat — unlike the stutter-gate simulations above, this one
  // actually re-triggers real audio (rewinding the outgoing deck's own
  // playback across a beat-aligned window), not just a gain toggle.
  {
    id: "beat-repeat-transition",
    name: "Beat Repeat",
    category: "beat-repeat",
    description: "Rapidly re-triggers a single beat of the outgoing track's tail — a real audio stutter, not a gain trick — building tension into the mix, classic techno/DnB/dubstep glitch technique.",
    idealBpmDeltaMax: Infinity,
    idealGenres: ["techno"],
    executable: true,
    exampleDjs: ["Skrillex", "Noisia", "Excision"],
  },

  // Reverse — genuinely reverses the outgoing track's own decoded audio
  // (not a gain trick, not playbackRate) for the last stretch before the
  // handoff, a classic "rewind" gesture into the next track's drop.
  {
    id: "reverse-tail",
    name: "Reverse Tail",
    category: "reverse",
    description: "Reverses the outgoing track's own last few bars — real, reversed audio, not an effect trick — building anticipation into the handoff, a classic jungle/dubstep rewind gesture.",
    idealBpmDeltaMax: Infinity,
    idealGenres: ["dnb", "dubstep"],
    executable: true,
    exampleDjs: ["Andy C", "Skream"],
  },

  // Loop Hold — a real, indefinite Loop In/Out (not a fixed-repeat
  // stutter) holds the outgoing track's last couple of bars while the
  // incoming track's intro plays underneath, a classic build-tension move.
  {
    id: "loop-hold-transition",
    name: "Loop Hold",
    category: "loop",
    description: "Holds the outgoing track's last couple of bars in a real, indefinite loop — not a fixed-repeat stutter — while the incoming track's intro plays underneath, building tension into the handoff.",
    idealBpmDeltaMax: Infinity,
    idealGenres: ["house", "techno"],
    executable: true,
    exampleDjs: ["Carl Cox", "Adam Beyer"],
  },

  // Brake-based
  {
    id: "spinback",
    name: "Spinback / Brake",
    category: "brake",
    description: "The outgoing track audibly slows to a stop like a record braked by hand, then the incoming track drops in at full tempo.",
    idealBpmDeltaMax: Infinity,
    idealGenres: ["reggae", "hip-hop", "breakbeat"],
    executable: true,
    exampleDjs: ["Grandmaster Flash", "Kool Herc"],
  },

  // Spin-up — the mirror of the brake above: the incoming track starts
  // slow and audibly spins up to full speed, like a DJ releasing a record
  // held at the intro rather than letting it die.
  {
    id: "spin-up",
    name: "Spin Up",
    category: "spin-up",
    description: "The incoming track starts slow and spins up to full speed, like a DJ releasing a record held at the intro — the reverse of a brake.",
    idealBpmDeltaMax: Infinity,
    idealGenres: ["hip-hop", "reggae", "breakbeat"],
    executable: true,
    exampleDjs: ["Grandmaster Flash", "Kool Herc"],
  },

  // Vocal / layering-based. vocal-layering is real and executable — it
  // plays the incoming track's actual isolated vocal stem (via Replicate,
  // see StemSeparationJob) over the outgoing track, opportunistically, only
  // when that stem has already been separated (never auto-triggered by
  // playback). acapella-mashup needs isolated stems from *two* different
  // tracks at once — out of scope for now, data/persona only.
  {
    id: "vocal-layering",
    name: "Vocal Layering",
    category: "vocal",
    description: "Layers the incoming track's real isolated vocal stem over the outgoing track before the full switch. Only available once that track's stems have been separated (via the library's Separate Stems button).",
    idealBpmDeltaMax: 0.05,
    idealGenres: ["house"],
    executable: true,
    exampleDjs: ["The Blessed Madonna", "Honey Dijon"],
  },
  {
    id: "acapella-mashup",
    name: "Acapella Mashup",
    category: "vocal",
    description: "Drops an isolated vocal from one track over the instrumental of another to bridge two otherwise unrelated records. Needs stem-separated audio, which this app can't extract on its own — data/persona only.",
    idealBpmDeltaMax: 0.1,
    idealGenres: ["breakbeat"],
    executable: false,
    exampleDjs: ["Fatboy Slim", "DJ Z-Trip"],
  },

  // Digital-assisted
  {
    id: "auto-sync-blend",
    name: "Auto Sync Blend",
    category: "digital",
    description: "A sync-button-style automated tempo-matched blend — the modern, software-assisted default for a clean, reliable mix.",
    idealBpmDeltaMax: 0.1,
    idealGenres: [],
    executable: true,
    exampleDjs: ["David Guetta", "Fisher", "John Summit"],
  },
  {
    id: "riser-uplift",
    name: "Riser / Uplifter",
    category: "riser",
    description: "A synthesized rising noise sweep builds tension under the outgoing track's tail before a hard drop into the incoming track, festival-build style.",
    idealBpmDeltaMax: Infinity,
    idealGenres: ["trance", "hardstyle"],
    executable: true,
    exampleDjs: ["Hardwell", "Martin Garrix", "Tiësto"],
  },

  // EQ-kill — manual, stepped channel-EQ cuts (abrupt, discrete jumps),
  // as distinct from the continuous sweeps above.
  {
    id: "eq-kill-mix",
    name: "EQ Kill Mix",
    category: "eq-kill",
    description: "Manually snaps the outgoing track's bass out, then its mids/highs, in abrupt discrete steps via the channel EQ rather than a smooth filter sweep — classic house/techno mixer technique.",
    idealBpmDeltaMax: 0.08,
    idealGenres: ["house", "techno"],
    executable: true,
    exampleDjs: ["Ben Klock", "Charlotte de Witte"],
  },

  // Reverb-based
  {
    id: "reverb-wash",
    name: "Reverb Wash",
    category: "reverb",
    description: "The outgoing track washes out into a dense, blurred reverb tail while the incoming track enters clean underneath. Approximated here with a short, high-feedback delay network rather than a true convolution reverb.",
    idealBpmDeltaMax: Infinity,
    idealGenres: ["downtempo", "synthwave"],
    executable: true,
    exampleDjs: ["DJ Shadow", "Jean-Michel Jarre"],
  },

  // Big-moment
  {
    id: "double-drop",
    name: "Double Drop",
    category: "drop",
    description: "Times the incoming track's drop to land at the exact moment the outgoing track hits its own drop — the two hit together, signature EDM-set move. Uses each track's single best-effort detected drop moment.",
    idealBpmDeltaMax: 0.08,
    idealGenres: ["dubstep", "hardstyle", "dnb"],
    executable: true,
    exampleDjs: ["Skrillex", "Excision"],
  },
  {
    id: "drop-swap",
    name: "Drop Swap",
    category: "drop",
    description: "The same Double Drop idea, locked to a real Hot Cue (Drop 1/Drop 2) placed — auto-detected or by hand — on both tracks, instead of one unconfirmed guess. Only ever picked when both decks actually have one.",
    idealBpmDeltaMax: 0.08,
    idealGenres: ["dubstep", "hardstyle", "dnb"],
    executable: true,
    exampleDjs: ["Skrillex", "Excision"],
  },
  {
    id: "tag-drop",
    name: "Tag / Sample Transition",
    category: "tag-sample",
    description: "A synthesized horn/siren stab hits right at the transition point to mask the seam — standing in for a vocal tag or air-horn sample, radio/dancehall/hip-hop style.",
    idealBpmDeltaMax: Infinity,
    idealGenres: ["hip-hop", "reggae"],
    executable: true,
    exampleDjs: ["DJ Premier", "Diplo"],
  },
  {
    id: "word-play-drop",
    name: "Word Play",
    category: "word-play",
    description: "A spoken hype phrase drops right at the transition point, radio/hype-man style — spoken live with the browser's text-to-speech rather than a bundled vocal sample, so voice and clarity vary by device.",
    idealBpmDeltaMax: Infinity,
    idealGenres: ["hip-hop", "reggae"],
    executable: true,
    exampleDjs: ["DJ Premier", "Diplo"],
  },

  // Tempo-based
  {
    id: "tempo-ramp-blend",
    name: "Tempo Ramp",
    category: "tempo-ramp",
    description: "Gradually shifts tempo across an extended blend instead of matching it instantly, letting the set's BPM drift over an unusually long overlap — a technique long-form techno and drum & bass sets both lean on.",
    idealBpmDeltaMax: 0.25,
    idealGenres: ["techno", "dnb"],
    executable: true,
    exampleDjs: ["Carl Cox", "Armin van Buuren"],
  },

  // Turntablism variant of the stutter-gate simulation above — faster,
  // more clipped toggling standing in for crossfader transform-switch chops.
  {
    id: "transform-chop",
    name: "Transform Chop",
    category: "scratch",
    description: "Simulated: a rapid, tightly-clipped stutter-gate plus a synthesized scratch \"chirp\" tone, standing in for a crossfader transform-switch chop between the two tracks.",
    idealBpmDeltaMax: Infinity,
    idealGenres: ["hip-hop"],
    executable: true,
    exampleDjs: ["DJ Craze", "Mix Master Mike"],
  },
];
