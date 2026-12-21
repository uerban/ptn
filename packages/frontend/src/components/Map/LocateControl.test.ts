import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type maplibregl from "../../map/maplibre.ts";
import { LocateControl } from "./LocateControl.ts";
import { liveLocation, type LiveLocation } from "../../services/liveLocation.ts";
import { useSettingsStore } from "../../stores/settingsStore.ts";

type Handler = (event: Record<string | number, unknown>) => void;

function fakeMap() {
  const handlers = new Map<string, Set<Handler>>();
  return {
    handlers,
    loaded: () => true,
    on: (type: string, fn: Handler) => { (handlers.get(type) ?? handlers.set(type, new Set()).get(type)!).add(fn); },
    off: (type: string, fn: Handler) => { handlers.get(type)?.delete(fn); },
    fire: (type: string, event: Record<string | number, unknown> = {}) => handlers.get(type)?.forEach((fn) => fn(event)),
    isZooming: vi.fn(() => false),
    isRotating: vi.fn(() => false),
    getBearing: () => 0,
    easeTo: vi.fn(),
    fitBounds: vi.fn(),
  };
}

describe("LocateControl follow mode", () => {
  let state: LiveLocation;
  let listeners: Set<() => void>;
  let map: ReturnType<typeof fakeMap>;
  let control: LocateControl;
  const now = Date.now();

  const publish = (patch: Partial<LiveLocation>) => {
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener());
  };
  const fixAt = (lat: number, timestamp = Date.now()) =>
    publish({ position: { lat, lon: 25 }, accuracy: 5, timestamp, loading: false, error: null });

  beforeEach(() => {
    useSettingsStore.getState().setGpsMode("enabled");
    useSettingsStore.setState({searchPowerMode:"balanced"});
    state = {
      position: null, speed: null, heading: null, accuracy: null, timestamp: null,
      loading: false, error: null, paused: false, requestId: 0,
    };
    listeners = new Set();
    vi.spyOn(liveLocation, "getSnapshot").mockImplementation(() => state);
    vi.spyOn(liveLocation, "subscribe").mockImplementation((listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    });
    vi.spyOn(liveLocation, "request").mockImplementation(() => {
      publish({ loading: true, requestId: state.requestId + 1 });
      return true;
    });
    map = fakeMap();
    control = new LocateControl((_key, fallback) => fallback ?? "");
    control.onAdd(map as unknown as maplibregl.Map);
  });

  afterEach(() => {
    control.onRemove();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    useSettingsStore.setState({searchPowerMode:"balanced"});
  });

  const button = () => (control as unknown as { button: HTMLButtonElement }).button;

  it("centres on the first fix after Locate me and keeps following new fixes", () => {
    control.trigger();
    fixAt(54.1, now + 1);
    expect(map.fitBounds).toHaveBeenCalledTimes(1);
    expect(button().classList.contains("maplibregl-ctrl-geolocate-active")).toBe(true);
    fixAt(54.2, now + 2);
    expect(map.easeTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ center: [25, 54.2] }), { geolocateSource: true });
    fixAt(54.2, now + 2);
    expect(map.easeTo).toHaveBeenCalledTimes(1);
  });

  it("moves each follow fix instantly in Battery saver and restores animation in Balanced", () => {
    vi.stubEnv("VITE_PTN_SEARCH_POWER_MODES","1");
    useSettingsStore.setState({searchPowerMode:"battery-saver"});
    control.trigger();
    fixAt(54.1,now+1);
    expect(map.fitBounds).toHaveBeenCalledTimes(1);
    fixAt(54.2,now+2);
    expect(map.easeTo).toHaveBeenLastCalledWith({center:[25,54.2],duration:0},{geolocateSource:true});
    useSettingsStore.setState({searchPowerMode:"balanced"});
    fixAt(54.3,now+3);
    expect(map.easeTo).toHaveBeenLastCalledWith({center:[25,54.3],duration:500},{geolocateSource:true});
  });

  it("keeps following through its own moves, zooms and resizes", () => {
    control.trigger();
    fixAt(54.1, now + 1);
    map.fire("movestart", { geolocateSource: true });
    map.isZooming.mockReturnValue(true);
    map.fire("movestart", {});
    map.isZooming.mockReturnValue(false);
    fixAt(54.3, now + 3);
    expect(map.easeTo).toHaveBeenCalledTimes(1);
  });

  it("stops following when the map is moved by hand", () => {
    control.trigger();
    fixAt(54.1, now + 1);
    map.fire("movestart", { originalEvent: new Event("touchstart") });
    expect(button().classList.contains("maplibregl-ctrl-geolocate-active")).toBe(false);
    fixAt(54.3, now + 3);
    expect(map.easeTo).not.toHaveBeenCalled();
  });

  it("stops following when GPS is paused", () => {
    control.trigger();
    fixAt(54.1, now + 1);
    publish({ paused: true });
    fixAt(54.3, now + 3);
    expect(map.easeTo).not.toHaveBeenCalled();
  });

  it("startup locate centres once without following", () => {
    control.trigger("startup");
    fixAt(54.1, now + 1);
    expect(map.fitBounds).toHaveBeenCalledTimes(1);
    fixAt(54.3, now + 3);
    expect(map.easeTo).not.toHaveBeenCalled();
  });
});
