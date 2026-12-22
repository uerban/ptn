import { useState } from "react";
import { SearchPickerLayoutContext, useKeyboardOpen, usePickerViewport, type SearchPickerMode } from "../Search/SearchPickerLayout.ts";
import { Outlet, NavLink } from "react-router-dom";
import { useConnectivity } from "../../hooks/useConnectivity.ts";
import { useTranslation } from "../../i18n/index.ts";
import { useSettingsStore } from "../../stores/settingsStore.ts";
import { IOSInstallPrompt } from "./IOSInstallPrompt.tsx";
import { BackendStatus } from "./BackendStatus.tsx";
import { GeocoderStatusChip } from "./GeocoderStatusChip.tsx";
import { PersonalStorageNotice } from "../Privacy/PersonalStorageNotice.tsx";
import { Icon } from "../Icon.tsx";
import { usePresentationText } from "../../i18n/presentationStrings.ts";

import ContinueJourney from "../Guidance/ContinueJourney.tsx";

export function Layout() {
  const [pickerMode, setPickerMode] = useState<SearchPickerMode>(null);
  const fitSearchPicker = pickerMode !== null;
  const pickerStyle = usePickerViewport(fitSearchPicker);
  const keyboardOpen = useKeyboardOpen(pickerMode === "text");
  // While typing, navigation returns as soon as the keyboard closes, so Map
  // and Settings stay one tap away instead of Back first.
  const hideNav = pickerMode === "map" || (pickerMode === "text" && keyboardOpen);
  const isOnline = useConnectivity();
  const { t } = useTranslation();
  const scheduleMode = useSettingsStore((s) => s.scheduleMode);
  const presentationText = usePresentationText();

  return (
    <SearchPickerLayoutContext.Provider value={setPickerMode}>
    <div className="flex flex-col h-full pt-safe" style={pickerStyle}>
      <a
        href="#main-content"
        data-testid="skip-link"
        className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:top-2 focus:left-2 focus:p-2 focus:bg-bg focus:text-fg focus:ring-2 focus:ring-accent focus:rounded"
      >
        {t("a11y.skip_to_content", "Skip to main content")}
      </a>
      {!fitSearchPicker && <IOSInstallPrompt />}
      {!isOnline && (
        <div className="bg-warning text-warning-fg text-center leading-snug py-1 px-3 text-[min(0.875rem,18px)]">
          {t("offline.banner", "Offline — showing cached data")}
        </div>
      )}
      {isOnline && <BackendStatus />}
      <GeocoderStatusChip />
      {!fitSearchPicker && <PersonalStorageNotice />}

      {import.meta.env.VITE_PTN_GUIDANCE_RECOVERY === "1" && <ContinueJourney />}
      <main id="main-content" tabIndex={-1} className="flex-1 overflow-hidden relative">
        <Outlet />
      </main>

      {!hideNav && <nav className="flex border-t border-divider bg-nav-bg shrink-0 pb-safe">
        <NavLink
          to="/"
          end
          className={({ isActive }) =>
            `flex-1 min-w-0 flex flex-col items-center px-1 py-2 text-center text-[min(0.75rem,20px)] leading-tight ${
              isActive
                ? "text-nav-fg-active"
                : "text-nav-fg"
            }`
          }
        >
          <Icon name={scheduleMode ? "clock" : "map"} size={24} />
          <span>{scheduleMode ? presentationText("presentation.navText") : t("nav.map", "Map")}</span>
        </NavLink>
        <NavLink
          to="/search"
          className={({ isActive }) =>
            `flex-1 min-w-0 flex flex-col items-center px-1 py-2 text-center text-[min(0.75rem,20px)] leading-tight ${
              isActive
                ? "text-nav-fg-active"
                : "text-nav-fg"
            }`
          }
        >
          <Icon name="search" size={24} />
          <span>{t("nav.search", "Search")}</span>
        </NavLink>
        <NavLink
          to="/settings"
          className={({ isActive }) =>
            `flex-1 min-w-0 flex flex-col items-center px-1 py-2 text-center text-[min(0.75rem,20px)] leading-tight ${
              isActive
                ? "text-nav-fg-active"
                : "text-nav-fg"
            }`
          }
        >
          <Icon name="settings" size={24} />
          <span>{t("nav.settings", "Settings")}</span>
        </NavLink>
      </nav>}
    </div>
    </SearchPickerLayoutContext.Provider>
  );
}
