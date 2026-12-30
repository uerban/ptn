import { describe, expect, it } from "vitest";
import { stopNearTap } from "./stopTap.ts";

const stop = (id: string, lon: number, lat = 0) => ({ id, location: { lat, lon } });
const project = ({ lat, lon }: { lat: number; lon: number }) => ({ x: lon, y: lat });

describe("stopNearTap", () => {
  it("takes the closest stop under a fingertip", () => {
    const stops = [stop("far", 40), stop("near", 12), stop("nearer", -8)];
    expect(stopNearTap({ x: 0, y: 0 }, stops, project)?.id).toBe("nearer");
  });

  it("leaves a tap on the empty map alone", () => {
    expect(stopNearTap({ x: 0, y: 0 }, [stop("a", 23), stop("b", 16, 16)], project)).toBeNull();
    expect(stopNearTap({ x: 0, y: 0 }, [], project)).toBeNull();
  });
});
