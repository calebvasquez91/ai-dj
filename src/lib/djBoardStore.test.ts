import { beforeEach, describe, expect, it } from "vitest";
import { emptyPads } from "./djBoardPads";
import { useDjBoard } from "./djBoardStore";

describe("the DJ board's Reset all", () => {
  beforeEach(() => {
    useDjBoard.setState({ pads: emptyPads(), record: null });
  });

  it("empties every pad, puts the built-in record back and cuts off what is sounding", () => {
    const board = useDjBoard.getState();
    board.assign(0, "siren");
    board.assign(2, "horn");
    board.setRecord("crackle");
    const stopSeq = useDjBoard.getState().stop.seq;

    useDjBoard.getState().reset();

    const after = useDjBoard.getState();
    expect(after.pads).toEqual(emptyPads());
    expect(after.record).toBeNull();
    expect(after.stop.seq).toBe(stopSeq + 1);
    expect(after.stop.pad).toBeNull(); // every pad, not one
  });

  it("is harmless on a board that is already empty", () => {
    useDjBoard.getState().reset();
    expect(useDjBoard.getState().pads).toEqual(emptyPads());
    expect(useDjBoard.getState().record).toBeNull();
  });

  it("picking a sound for a pad puts it there and leaves the others alone", () => {
    const board = useDjBoard.getState();
    board.assign(1, "siren");
    board.assign(3, "horn");
    board.assign(1, "riser"); // choosing another sound for pad 2 replaces the one it had
    expect(useDjBoard.getState().pads).toEqual([null, "riser", null, "horn"]);
  });

  it("a sound chosen for a second pad moves there, so one sound is never on two pads", () => {
    const board = useDjBoard.getState();
    board.assign(0, "siren");
    board.assign(2, "siren");
    expect(useDjBoard.getState().pads).toEqual([null, null, "siren", null]);
  });
});
