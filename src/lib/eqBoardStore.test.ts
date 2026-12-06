import { beforeEach, describe, expect, it } from "vitest";
import { useEqBoard } from "./eqBoardStore";
import { useDjActivity } from "./djActivityStore";
import { EQ_BOARD_MIN_DB, EQ_KILL_DB, bandTarget } from "./eqBoard";

const board = () => useEqBoard.getState();
const youLines = () => useDjActivity.getState().entries.filter((e) => e.kind === "you").map((e) => e.text);

beforeEach(() => {
  board().handBack();
  useDjActivity.getState().clear();
  useEqBoard.setState({ live: { low: 0, mid: 0, high: 0 }, userSeq: 0 });
});

describe("the EQ board store", () => {
  it("clamps a band, un-kills it, marks it held and starts the hand-off", () => {
    board().toggleKill("low");
    board().setBand("low", -99);
    expect(board().values.low).toBe(EQ_BOARD_MIN_DB);
    expect(board().kills.low).toBe(false);
    expect(board().held.low).toBe(true);
    expect(board().touchedAtMs).not.toBeNull();
    expect(bandTarget(board(), "low")).toBe(EQ_BOARD_MIN_DB);
  });

  it("a kill is the kill level, and bumps the user sequence so the engine writes it", () => {
    const seq = board().userSeq;
    board().toggleKill("mid");
    expect(bandTarget(board(), "mid")).toBe(EQ_KILL_DB);
    expect(board().userSeq).toBe(seq + 1);
    board().toggleKill("mid");
    expect(bandTarget(board(), "mid")).toBe(0);
  });

  it("handBack puts everything flat, ends the hand-off and tells the engine", () => {
    board().setBand("high", -6);
    const seq = board().userSeq;
    board().handBack();
    expect(board().values).toEqual({ low: 0, mid: 0, high: 0 });
    expect(board().held).toEqual({ low: false, mid: false, high: false });
    expect(board().touchedAtMs).toBeNull();
    expect(board().userSeq).toBe(seq + 1);
    expect(youLines().pop()).toMatch(/gave it back/);
  });

  it("resetForNewSong goes flat without telling the engine, and does nothing when already flat", () => {
    board().setBand("low", -10);
    const seq = board().userSeq;
    board().resetForNewSong();
    expect(board().values.low).toBe(0);
    expect(board().touchedAtMs).toBeNull();
    expect(board().userSeq).toBe(seq); // nothing for the engine to write
    const state = board();
    board().resetForNewSong();
    expect(board()).toBe(state);
  });

  it("releaseBands frees only the bands the DJ moved, and the hand-off ends only when none is held", () => {
    board().setBand("low", -10);
    board().setBand("mid", -5);
    const seq = board().userSeq;
    board().releaseBands(["low"]);
    expect(board().values).toEqual({ low: 0, mid: -5, high: 0 });
    expect(board().held).toEqual({ low: false, mid: true, high: false });
    expect(board().touchedAtMs).not.toBeNull(); // mid is still the listener's
    expect(board().userSeq).toBe(seq);
    board().releaseBands(["mid"]);
    expect(board().touchedAtMs).toBeNull();
  });

  it("releaseBands on bands nobody held changes nothing, even during a hand-off", () => {
    board().setBand("mid", -5);
    const state = board();
    board().releaseBands(["low"]);
    expect(board()).toBe(state);
  });

  it("logs one line per drag, and none when a click moved nothing", () => {
    board().logBand("mid"); // never moved
    expect(youLines()).toHaveLength(0);
    board().setBand("mid", -8);
    board().setBand("mid", -9);
    board().logBand("mid");
    expect(youLines()).toEqual(["You moved the mid to -9 dB"]);
    board().logBand("mid"); // a second click that moved nothing
    expect(youLines()).toHaveLength(1);
  });

  it("setLive ignores changes under 0.05 dB so the board does not redraw for nothing", () => {
    board().setLive({ low: -3, mid: 0, high: 0 });
    const live = board().live;
    board().setLive({ low: -3.02, mid: 0, high: 0 });
    expect(board().live).toBe(live);
    board().setLive({ low: -4, mid: 0, high: 0 });
    expect(board().live.low).toBe(-4);
  });
});
