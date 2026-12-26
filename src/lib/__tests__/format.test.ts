import { describe, it, expect } from "vitest";
import { formatEventDate } from "../format";

describe("formatEventDate", () => {
  it("formats unix timestamp to readable date", () => {
    // Jan 1, 2024 00:00:00 UTC
    const result = formatEventDate(1704067200);
    expect(result).toMatch(/Jan/);
    expect(result).toMatch(/2024/);
  });
});
