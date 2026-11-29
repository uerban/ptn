import { describe, expect, it } from "vitest";
import type { TransportMode } from "@pt/shared";
import { describeCoverage, singleLine, type CoverageRoute } from "./coverage.ts";

const route = (id: string, mode: TransportMode = "BUS"): CoverageRoute => ({ id, shortName: id, mode });
const buses = (n: number) => Array.from({ length: n }, (_, i) => route(String(i + 1)));
const ids = (routes: CoverageRoute[]) => routes.map((r) => r.id);

describe("describeCoverage", () => {
  it("every line of the city is All lines", () => {
    const city = [...buses(3), route("T1", "TRAM")];
    expect(describeCoverage(ids(city), city)).toEqual({ kind: "all" });
  });

  it("every line of one mode is All buses", () => {
    const city = [...buses(3), route("T1", "TRAM")];
    expect(describeCoverage(["1", "2", "3"], city)).toEqual({ kind: "modes", modes: [{ mode: "BUS", kind: "all" }] });
  });

  it("most of a mode with a few left out is All buses except", () => {
    const city = buses(12);
    const covered = ids(city).filter((id) => id !== "10" && id !== "3");
    expect(describeCoverage(covered, city)).toEqual({
      kind: "modes",
      modes: [{ mode: "BUS", kind: "except", except: [{ id: "3", shortName: "3" }, { id: "10", shortName: "10" }] }],
    });
  });

  it("names the lines when more than five would be left out", () => {
    const city = buses(20);
    const covered = ids(city).slice(0, 14);
    const result = describeCoverage(covered, city);
    expect(result).toMatchObject({ kind: "modes", modes: [{ mode: "BUS", kind: "lines" }] });
  });

  it("names the lines when half or fewer are covered", () => {
    const city = buses(4);
    expect(describeCoverage(["1", "2"], city)).toEqual({
      kind: "modes",
      modes: [{ mode: "BUS", kind: "lines", lines: [{ id: "1", shortName: "1" }, { id: "2", shortName: "2" }] }],
    });
  });

  it("orders lines by number, then modes in a fixed order", () => {
    const city = [route("10"), route("2"), route("9"), route("11"), route("12"), route("T1", "TRAM"), route("T2", "TRAM"), route("M1", "METRO")];
    const result = describeCoverage(["T1", "10", "2"], city);
    expect(result).toEqual({
      kind: "modes",
      modes: [
        { mode: "BUS", kind: "lines", lines: [{ id: "2", shortName: "2" }, { id: "10", shortName: "10" }] },
        { mode: "TRAM", kind: "lines", lines: [{ id: "T1", shortName: "T1" }] },
      ],
    });
  });

  it("counts a route once across its stop patterns and ignores unknown ids", () => {
    const city = [route("1"), route("1"), route("2")];
    expect(describeCoverage(["1", "gone"], city)).toEqual({
      kind: "modes",
      modes: [{ mode: "BUS", kind: "lines", lines: [{ id: "1", shortName: "1" }] }],
    });
  });

  it("is null when nothing known is covered", () => {
    expect(describeCoverage(["gone"], buses(3))).toBeNull();
    expect(describeCoverage([], buses(3))).toBeNull();
  });

  it("groups modes it does not name as other", () => {
    const city = [route("F1", "FUNICULAR"), route("C1", "CABLE_TRAM"), route("1")];
    expect(describeCoverage(["F1", "C1"], city)).toEqual({ kind: "modes", modes: [{ mode: "OTHER", kind: "all" }] });
  });
});

describe("singleLine", () => {
  it("is the line when one line is all there is", () => {
    expect(singleLine(describeCoverage(["2"], buses(3)))).toEqual({ id: "2", shortName: "2" });
  });

  it("is null for more lines, words or nothing", () => {
    expect(singleLine(describeCoverage(["1", "2"], buses(5)))).toBeNull();
    expect(singleLine(describeCoverage(["1", "2", "3"], buses(3)))).toBeNull();
    expect(singleLine({ kind: "all" })).toBeNull();
    expect(singleLine(null)).toBeNull();
  });
});
