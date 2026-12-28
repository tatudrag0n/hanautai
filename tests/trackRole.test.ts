import { describe, expect, it } from "vitest";
import { guessTrackRole } from "../src/dsp/trackRole";

describe("guessTrackRole", () => {
  it("classifies separation stems", () => {
    expect(guessTrackRole("song_(Vocals)_htdemucs_6s.wav")).toBe("vocal");
    expect(guessTrackRole("song_(Drums)_htdemucs_6s.wav")).toBe("drums");
    expect(guessTrackRole("song_(Bass)_htdemucs_6s.wav")).toBe("bass");
    expect(guessTrackRole("song_(Guitar)_htdemucs_6s.wav")).toBe("instrument");
    expect(guessTrackRole("song_(Piano)_htdemucs_6s.wav")).toBe("instrument");
    expect(guessTrackRole("song_(Other)_htdemucs_6s.wav")).toBe("instrument");
  });
  it("classifies backing / inst as instrument, not vocal", () => {
    expect(guessTrackRole("backing.wav")).toBe("instrument");
    expect(guessTrackRole("kaiju_inst.mp3")).toBe("instrument");
    expect(guessTrackRole("off vocal.wav")).toBe("instrument");
    expect(guessTrackRole("伴奏.wav")).toBe("instrument");
    expect(guessTrackRole("カラオケ.wav")).toBe("instrument");
  });
  it("backing vocals are harmony", () => {
    expect(guessTrackRole("backing vocals.wav")).toBe("harmony");
    expect(guessTrackRole("ハモリ.wav")).toBe("harmony");
  });
  it("unknown names stay vocal", () => {
    expect(guessTrackRole("take3.wav")).toBe("vocal");
    expect(guessTrackRole("vocal.wav")).toBe("vocal");
  });
});
