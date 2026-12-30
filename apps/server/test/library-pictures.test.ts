/** The size a picture of TMDB is loaded in; pictures of other sources stay as they are. */
import { describe, expect, it } from "vitest";
import { pictureSize } from "~/lib/library-pictures";

describe("Bildgrößen", () => {
  it("lädt ein TMDB-Bild in der gewünschten Größe", () => {
    expect(pictureSize("https://image.tmdb.org/t/p/w185/a.jpg", "w342")).toBe("https://image.tmdb.org/t/p/w342/a.jpg");
    expect(pictureSize("https://image.tmdb.org/t/p/original/b.jpg", "w780")).toBe("https://image.tmdb.org/t/p/w780/b.jpg");
  });
  it("lässt Bilder anderer Quellen, wie sie sind", () => {
    expect(pictureSize("https://cdn-eu.anidb.net/images/main/1.jpg", "w342")).toBe("https://cdn-eu.anidb.net/images/main/1.jpg");
    expect(pictureSize(null, "w342")).toBeUndefined();
  });
});
