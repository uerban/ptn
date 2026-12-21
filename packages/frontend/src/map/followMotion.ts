import { useSettingsStore } from "../stores/settingsStore.ts";

/** Keep automatic camera targets while removing intermediate animation frames. */
export function automaticFollowDuration(duration: number): number {
  return import.meta.env.VITE_PTN_SEARCH_POWER_MODES === "1" &&
    useSettingsStore.getState().searchPowerMode === "battery-saver" ? 0 : duration;
}
