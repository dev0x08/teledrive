import { describe, expect, it } from "vitest";
import { normalizeLoginPhone } from "../phoneNumber";

describe("Vietnam-first phone normalization", () => {
  it.each(["0912345678", "912345678", "+84912345678", "84912345678", "0084912345678", "+84 0912 345 678", "0912-345-678"])("normalizes %s", (raw) => {
    expect(normalizeLoginPhone(raw)).toBe("+84912345678");
  });
  it.each(["", "+84", "0", "091234567", "abc0912345678", "++84912345678"])("rejects %s", (raw) => {
    expect(normalizeLoginPhone(raw)).toBe("");
  });
  it("preserves explicitly international numbers", () => {
    expect(normalizeLoginPhone("+12025550123")).toBe("+12025550123");
  });
});
