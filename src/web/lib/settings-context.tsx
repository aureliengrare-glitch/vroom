import { type ComponentChildren, createContext } from 'preact';
import { useCallback, useContext, useEffect, useMemo, useState } from 'preact/hooks';
import type { CreatePlaceRequest, Place, UpdatePlaceRequest } from '../../shared/places.ts';
import {
  type AppSettings,
  type ChargeCostOverride,
  type ChargeCostRequest,
  DEFAULT_SETTINGS,
  type SettingsPatch,
  type SettingsResponse,
} from '../../shared/settings.ts';
import {
  apiCreatePlace,
  apiDeletePlace,
  apiDismissPlaceSuggestion,
  apiGetSettings,
  apiSaveChargeCost,
  apiSaveSettings,
  apiUpdatePlace,
} from '../api.ts';
import { setHapticsEnabled } from './haptics.ts';
import { useI18n } from './i18n.tsx';
import { refreshPushSubscriptionLocale } from './push.ts';

export interface SettingsContextValue {
  settings: AppSettings;
  chargeCosts: ChargeCostOverride[];
  places: Place[];
  dismissedSuggestions: string[];
  loaded: boolean;
  error: string | null;
  reload: () => Promise<void>;
  saveSettings: (patch: SettingsPatch) => Promise<SettingsResponse>;
  saveChargeCost: (req: ChargeCostRequest) => Promise<void>;
  createPlace: (req: CreatePlaceRequest) => Promise<Place>;
  updatePlace: (id: number, patch: UpdatePlaceRequest) => Promise<Place>;
  deletePlace: (id: number, confirm?: boolean) => Promise<void>;
  dismissSuggestion: (key: string) => Promise<void>;
}

const SettingsContext = createContext<SettingsContextValue>({
  settings: DEFAULT_SETTINGS,
  chargeCosts: [],
  places: [],
  dismissedSuggestions: [],
  loaded: false,
  error: null,
  reload: async () => {},
  saveSettings: async () => ({
    settings: DEFAULT_SETTINGS,
    chargeCosts: [],
    places: [],
    dismissedSuggestions: [],
  }),
  saveChargeCost: async () => {},
  createPlace: async () => {
    throw new Error('SettingsProvider not mounted');
  },
  updatePlace: async () => {
    throw new Error('SettingsProvider not mounted');
  },
  deletePlace: async () => {},
  dismissSuggestion: async () => {},
});

export function SettingsProvider({ authenticated, children }: { authenticated: boolean; children: ComponentChildren }) {
  const { locale, setPref, t } = useI18n();
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [chargeCosts, setChargeCosts] = useState<ChargeCostOverride[]>([]);
  const [places, setPlaces] = useState<Place[]>([]);
  const [dismissedSuggestions, setDismissedSuggestions] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const applyResponse = useCallback(
    (res: SettingsResponse) => {
      setSettings(res.settings);
      setChargeCosts(res.chargeCosts);
      setPlaces(res.places ?? []);
      setDismissedSuggestions(res.dismissedSuggestions ?? []);
      setHapticsEnabled(res.settings.haptics);
      setPref(res.settings.language);
      setLoaded(true);
      setError(null);
    },
    [setPref],
  );

  const reload = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGetSettings();
      applyResponse(res);
    } catch {
      setError(t('common.serverUnreachable'));
    }
  }, [applyResponse, t]);

  useEffect(() => {
    if (!authenticated) {
      setSettings(DEFAULT_SETTINGS);
      setChargeCosts([]);
      setPlaces([]);
      setDismissedSuggestions([]);
      setLoaded(false);
      setHapticsEnabled(DEFAULT_SETTINGS.haptics);
      return;
    }
    const ctrl = new AbortController();
    apiGetSettings(ctrl.signal)
      .then((res) => {
        if (ctrl.signal.aborted) return;
        applyResponse(res);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setError(t('common.serverUnreachable'));
      });
    return () => ctrl.abort();
  }, [authenticated, applyResponse, t]);

  useEffect(() => {
    if (!authenticated || !loaded) return;
    void refreshPushSubscriptionLocale(locale);
  }, [authenticated, loaded, locale]);

  const saveSettings = useCallback(
    async (patch: SettingsPatch): Promise<SettingsResponse> => {
      const res = await apiSaveSettings(patch);
      applyResponse(res);
      return res;
    },
    [applyResponse],
  );

  const saveChargeCost = useCallback(
    async (req: ChargeCostRequest): Promise<void> => {
      const res = await apiSaveChargeCost(req);
      applyResponse(res);
    },
    [applyResponse],
  );

  const createPlace = useCallback(async (req: CreatePlaceRequest): Promise<Place> => {
    const res = await apiCreatePlace(req);
    setPlaces(res.places);
    setSettings(res.settings);
    return res.place;
  }, []);

  const updatePlace = useCallback(async (id: number, patch: UpdatePlaceRequest): Promise<Place> => {
    const res = await apiUpdatePlace(id, patch);
    setPlaces(res.places);
    setSettings(res.settings);
    return res.place;
  }, []);

  const deletePlace = useCallback(async (id: number, confirm = false): Promise<void> => {
    const res = await apiDeletePlace(id, confirm ? { confirm: true } : {});
    setPlaces(res.places);
    setSettings(res.settings);
  }, []);

  const dismissSuggestion = useCallback(async (key: string): Promise<void> => {
    setDismissedSuggestions((prev) => (prev.includes(key) ? prev : [...prev, key]));
    try {
      const res = await apiDismissPlaceSuggestion(key);
      setDismissedSuggestions(res.dismissedSuggestions);
    } catch {
      // Keep optimistic dismissal in session if server call fails transiently.
    }
  }, []);

  const value = useMemo<SettingsContextValue>(
    () => ({
      settings,
      chargeCosts,
      places,
      dismissedSuggestions,
      loaded,
      error,
      reload,
      saveSettings,
      saveChargeCost,
      createPlace,
      updatePlace,
      deletePlace,
      dismissSuggestion,
    }),
    [
      settings,
      chargeCosts,
      places,
      dismissedSuggestions,
      loaded,
      error,
      reload,
      saveSettings,
      saveChargeCost,
      createPlace,
      updatePlace,
      deletePlace,
      dismissSuggestion,
    ],
  );

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings(): SettingsContextValue {
  return useContext(SettingsContext);
}
