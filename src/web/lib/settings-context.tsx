import { type ComponentChildren, createContext } from 'preact';
import { useCallback, useContext, useEffect, useMemo, useState } from 'preact/hooks';
import {
  type AppSettings,
  type ChargeCostOverride,
  type ChargeCostRequest,
  DEFAULT_SETTINGS,
  type SettingsPatch,
} from '../../shared/settings.ts';
import { apiGetSettings, apiSaveChargeCost, apiSaveSettings } from '../api.ts';
import { setHapticsEnabled } from './haptics.ts';
import { useI18n } from './i18n.tsx';
import { refreshPushSubscriptionLocale } from './push.ts';

export interface SettingsContextValue {
  settings: AppSettings;
  chargeCosts: ChargeCostOverride[];
  loaded: boolean;
  error: string | null;
  reload: () => Promise<void>;
  saveSettings: (patch: SettingsPatch) => Promise<AppSettings>;
  saveChargeCost: (req: ChargeCostRequest) => Promise<void>;
}

const SettingsContext = createContext<SettingsContextValue>({
  settings: DEFAULT_SETTINGS,
  chargeCosts: [],
  loaded: false,
  error: null,
  reload: async () => {},
  saveSettings: async () => DEFAULT_SETTINGS,
  saveChargeCost: async () => {},
});

export function SettingsProvider({ authenticated, children }: { authenticated: boolean; children: ComponentChildren }) {
  const { locale, setPref, t } = useI18n();
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [chargeCosts, setChargeCosts] = useState<ChargeCostOverride[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGetSettings();
      setSettings(res.settings);
      setChargeCosts(res.chargeCosts);
      setHapticsEnabled(res.settings.haptics);
      setPref(res.settings.language);
      setLoaded(true);
    } catch {
      setError(t('common.serverUnreachable'));
    }
  }, [setPref, t]);

  useEffect(() => {
    if (!authenticated) {
      setSettings(DEFAULT_SETTINGS);
      setChargeCosts([]);
      setLoaded(false);
      setHapticsEnabled(DEFAULT_SETTINGS.haptics);
      return;
    }
    const ctrl = new AbortController();
    apiGetSettings(ctrl.signal)
      .then((res) => {
        if (ctrl.signal.aborted) return;
        setSettings(res.settings);
        setChargeCosts(res.chargeCosts);
        setHapticsEnabled(res.settings.haptics);
        setPref(res.settings.language);
        setLoaded(true);
        setError(null);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setError(t('common.serverUnreachable'));
      });
    return () => ctrl.abort();
  }, [authenticated, setPref, t]);

  useEffect(() => {
    if (!authenticated || !loaded) return;
    void refreshPushSubscriptionLocale(locale);
  }, [authenticated, loaded, locale]);

  const saveSettings = useCallback(
    async (patch: SettingsPatch): Promise<AppSettings> => {
      const res = await apiSaveSettings(patch);
      setSettings(res.settings);
      setChargeCosts(res.chargeCosts);
      setHapticsEnabled(res.settings.haptics);
      setPref(res.settings.language);
      setLoaded(true);
      setError(null);
      return res.settings;
    },
    [setPref, t],
  );

  const saveChargeCost = useCallback(
    async (req: ChargeCostRequest): Promise<void> => {
      const res = await apiSaveChargeCost(req);
      setSettings(res.settings);
      setChargeCosts(res.chargeCosts);
      setHapticsEnabled(res.settings.haptics);
      setPref(res.settings.language);
      setLoaded(true);
      setError(null);
    },
    [setPref, t],
  );

  const value = useMemo<SettingsContextValue>(
    () => ({ settings, chargeCosts, loaded, error, reload, saveSettings, saveChargeCost }),
    [settings, chargeCosts, loaded, error, reload, saveSettings, saveChargeCost],
  );

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings(): SettingsContextValue {
  return useContext(SettingsContext);
}
