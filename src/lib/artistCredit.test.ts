import { describe, expect, it } from "vitest";
import { artistHref, artistKey, parseArtistCredit, splitArtists } from "./artistCredit";

/** The names of a credit's parts in brackets, the rest as it is: a readable picture of what is clickable. */
const marked = (credit: string) => parseArtistCredit(credit).map((p) => (p.artist ? `[${p.text}]` : p.text)).join("");

describe("parseArtistCredit: which stretches of a credit are names", () => {
  it("leaves the separators out of the names", () => {
    expect(marked("310babii, OhGeesy & BlueBucksClan")).toBe("[310babii], [OhGeesy] & [BlueBucksClan]");
    expect(marked("310babii & Saweetie")).toBe("[310babii] & [Saweetie]");
    expect(marked("310babii vs Sabrina Carpenter")).toBe("[310babii] vs [Sabrina Carpenter]");
    expect(marked("310babii & DJ Smallz")).toBe("[310babii] & [DJ Smallz]");
    expect(marked("Drake feat. Rihanna ft Future featuring SZA")).toBe("[Drake] feat. [Rihanna] ft [Future] featuring [SZA]");
    expect(marked("Kes x Shenseea and Akon")).toBe("[Kes] x [Shenseea] and [Akon]");
  });

  it("takes a comma or ampersand and the word after it as one separator", () => {
    expect(marked("Nightmargin (Casey Gu), ft Eliza Velasquez and Michael Shirt")).toBe("[Nightmargin (Casey Gu)], ft [Eliza Velasquez] and [Michael Shirt]");
    expect(marked("A, B, and C")).toBe("[A], [B], and [C]");
  });

  it("reads a bracketed guest, and keeps other brackets as part of the name", () => {
    expect(marked("Nicki Minaj & Ice Spice (with Aqua)")).toBe("[Nicki Minaj] & [Ice Spice] (with [Aqua])");
    expect(marked("Drake (feat. Rihanna)")).toBe("[Drake] (feat. [Rihanna])");
    expect(marked("Funkerman & Sama (US)")).toBe("[Funkerman] & [Sama (US)]");
    expect(marked("Heads (feat. Ne")).toBe("[Heads] (feat. [Ne]");
  });

  it("does not separate inside brackets that are part of a name", () => {
    expect(marked("astro.WaVE (astroleo & .WaVE)")).toBe("[astro.WaVE (astroleo & .WaVE)]");
    expect(marked("Nina [A, B] ft Akon")).toBe("[Nina [A, B]] ft [Akon]");
    expect(marked("Drake (feat. Rihanna & SZA)")).toBe("[Drake] (feat. [Rihanna] & [SZA])");
  });

  it("does not take a name that starts like a separator word as one", () => {
    expect(marked("Eminem ft X Ambassadors")).toBe("[Eminem] ft [X Ambassadors]");
    expect(marked("Bad Bunny vs L.A.X")).toBe("[Bad Bunny] vs [L.A.X]");
    expect(marked("Silkk The Shocker & Mia X")).toBe("[Silkk The Shocker] & [Mia X]");
    expect(marked("Diplo & RY X vs Nelly Furtado")).toBe("[Diplo] & [RY X] vs [Nelly Furtado]");
  });

  it("keeps the X that ends a name when another separator comes after it", () => {
    expect(marked("Lil Nas X & Billy Ray Cyrus")).toBe("[Lil Nas X] & [Billy Ray Cyrus]");
    expect(marked("Mia X ft Master P")).toBe("[Mia X] ft [Master P]");
    expect(marked("Lil Nas X x Jack Harlow")).toBe("[Lil Nas X] x [Jack Harlow]");
    expect(marked("Kes x Andy Grammer")).toBe("[Kes] x [Andy Grammer]");
  });

  it("links an act whose name is all symbols, but not a stray bracket", () => {
    expect(marked("!!! & Maurice Fulton")).toBe("[!!!] & [Maurice Fulton]");
    expect(marked("Drake, )")).toBe("[Drake], )");
  });

  it("keeps the acts whose names contain a separator whole", () => {
    expect(marked("Earth, Wind & Fire")).toBe("[Earth, Wind & Fire]");
    expect(marked("AC/DC")).toBe("[AC/DC]");
    expect(marked("Taylor Swift ft Florence + The Machine")).toBe("[Taylor Swift] ft [Florence + The Machine]");
    expect(marked("Quavo, Tyler, The Creator & A$AP Rocky")).toBe("[Quavo], [Tyler, The Creator] & [A$AP Rocky]");
    expect(marked("Karol G vs W&W, Vini Vici")).toBe("[Karol G] vs [W&W], [Vini Vici]");
    expect(marked("Kool & The Gang vs Sabrina Carpenter")).toBe("[Kool & The Gang] vs [Sabrina Carpenter]");
    expect(marked("SOB x RBE, Kendrick Lamar & Zacari")).toBe("[SOB x RBE], [Kendrick Lamar] & [Zacari]");
    expect(marked("&LEZ & Robin M")).toBe("[&LEZ] & [Robin M]");
    expect(marked("Selena Y Los Dinos")).toBe("[Selena Y Los Dinos]");
  });

  it("shows but does not link what follows a dash, and links nothing for an unknown artist", () => {
    expect(marked("Bad Bunny - Ni Bien Ni Mal (Bootleg)")).toBe("[Bad Bunny] - Ni Bien Ni Mal (Bootleg)");
    expect(marked("Unknown artist")).toBe("Unknown artist");
    expect(marked("")).toBe("");
    expect(marked("Kanobby, ")).toBe("[Kanobby], ");
  });

  it("always adds back up to the credit it was given", () => {
    for (const credit of ["  A  &  B  ", "A, , & B", "&", ",A", "A vs. B - C & D", "İlkay & Ahmet", "X (with Y) z", "  Jay Nova  X TyKing"]) {
      expect(parseArtistCredit(credit).map((p) => p.text).join("")).toBe(credit);
      for (const part of parseArtistCredit(credit)) if (part.artist) expect(part.artist).toBe(part.text.trim());
    }
  });
});

describe("splitArtists and artistKey", () => {
  it("gives each name once, whatever its case or accents", () => {
    expect(splitArtists("Tiësto & Tiesto, DIPLO & diplo")).toEqual(["Tiësto", "DIPLO"]);
  });

  it("matches spellings of one artist and keeps different names apart", () => {
    expect(artistKey("Salif Keïta")).toBe(artistKey("salif  keita"));
    expect(artistKey("Jay-Z")).toBe(artistKey("JAY Z"));
    expect(artistKey("Dr. Dre")).toBe(artistKey("Dr Dre"));
    expect(artistKey("Lil’ Kim")).toBe(artistKey("Lil Kim"));
    expect(artistKey("AC DC")).toBe(artistKey("AC/DC"));
    expect(artistKey("No/Me")).not.toBe(artistKey("NOME."));
    expect(artistKey("Omar+")).not.toBe(artistKey("Omar"));
    expect(artistKey("!!!")).not.toBe(artistKey("..."));
    expect(artistKey("が")).not.toBe(artistKey("か")); // only Latin accents are dropped
  });

  it("escapes a name in the artist page's address", () => {
    expect(artistHref("AC/DC")).toBe("/artist?name=AC%2FDC");
    expect(artistHref("Earth, Wind & Fire")).toBe("/artist?name=Earth%2C%20Wind%20%26%20Fire");
  });
});
