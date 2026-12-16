import { describe, expect, it } from "vitest";
import { photosToSave, storedPhotosRemoved } from "./photo-delete";

const a = "s/a.webp";
const b = "s/b.webp";
const c = "s/c.webp";
const d = "s/d.webp";
const placeholder = "/images/placeholder-bike.svg";

describe("storedPhotosRemoved", () => {
  it("is the stored files taken off the list, never a placeholder", () => {
    expect(storedPhotosRemoved([a, b, placeholder, c], [b])).toEqual([a, c]);
  });

  it("is nothing when nothing was taken off", () => {
    expect(storedPhotosRemoved([a, b], [b, a, c])).toEqual([]);
  });
});

describe("photosToSave", () => {
  it("is the new list when every delete worked", () => {
    expect(photosToSave([a, b], [b, c], [], 12)).toEqual([b, c]);
  });

  it("keeps a photo whose file stayed, after the new list", () => {
    expect(photosToSave([a, b, c], [c], [a], 12)).toEqual([c, a]);
  });

  it("over the limit, it is the old list without the files that did go", () => {
    // Two taken off (a, b), two added (c, d); a stayed: [c, d, a] is 3 > 2.
    expect(photosToSave([a, b], [c, d], [a], 2)).toEqual([a]);
  });
});
