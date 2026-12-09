import { useMutation } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router";

import { updateCurrentUser } from "../../api/auth";
import { getApiErrorMessage } from "../../api/client";
import { assertCurrentSession } from "../../api/token";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { prepareLanguage, useI18n, type Language } from "../../lib/i18n";
import { useAuth } from "../auth/AuthProvider";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { availableStartPages } from "../../lib/startPage";
import { getFinanceTheme, setFinanceTheme, type FinanceTheme } from "../../lib/financeTheme";
import { tokenStorage } from "../../lib/storage";
import { canOpenFormy } from "../../lib/permissions";
import type { Business, UserPreference } from "../../types";
import { NotificationSoundControl } from "./NotificationSoundControl";
import "../voice/formy.css";

const VoiceSettings = lazy(() => import("../voice/VoiceSettings"));

export function InterfaceSettingsCard({ platform = false }: { platform?: boolean }) {
  return platform ? <PersonalInterfaceSettings /> : <MerchantInterfaceSettings />;
}

function MerchantInterfaceSettings() {
  const { business } = useActiveBusiness();
  const { user } = useAuth();
  const { t } = useI18n();
  const location = useLocation();
  const navigate = useNavigate();
  const [theme, setTheme] = useState(getFinanceTheme);
  const formySettingsOpen = ["#formy-settings", "#microphone-settings"].includes(location.hash);
  return <PersonalInterfaceSettings business={business} merchant>
    <div className="mt-4 max-w-[560px] border-t border-platforma-border pt-4">
      <Select label={t("account.financeTheme")} value={theme} onChange={(event) => {
        const next = event.target.value as FinanceTheme;
        setFinanceTheme(next);
        setTheme(next);
      }} options={[
        { value: "light", label: t("account.financeThemeLight") },
        { value: "dark", label: t("account.financeThemeDark") },
      ]} />
    </div>
    {user && business && canOpenFormy(user, business) && <>
      <div className="mt-4 border-t border-platforma-border pt-4">
        <Button id="account-formy-settings" size="sm" variant="secondary" type="button" aria-haspopup="dialog"
          onClick={() => navigate({ ...location, hash: "#formy-settings" }, { preventScrollReset: true })}>
          <span className="formy-launcher-mark -mx-1 scale-75" aria-hidden="true" />{t("voice.formySettings")}
        </Button>
      </div>
      <Modal title={t("voice.formySettings")} open={formySettingsOpen} focusReturnId="account-formy-settings"
        onClose={() => navigate({ ...location, hash: "" }, { replace: true, preventScrollReset: true })}>
        {formySettingsOpen && <Suspense fallback={<LoadingState />}>
          <VoiceSettings key={`${user.id}:${business.id}`} userId={user.id} />
        </Suspense>}
      </Modal>
    </>}
  </PersonalInterfaceSettings>;
}

function PersonalInterfaceSettings({ business, merchant = false, children }: { business?: Business | null; merchant?: boolean; children?: React.ReactNode }) {
  const businessId = business?.id;
  const { user, refreshUser } = useAuth();
  const { t, language, setLanguage } = useI18n();
  const pages = availableStartPages(user, businessId);
  const savedStartPage = pages.find(({ value }) => value === user?.preferences?.start_page)?.value || "dashboard";
  const [selectedStartPage, setSelectedStartPage] = useState<UserPreference["start_page"]>(savedStartPage);
  useEffect(() => setSelectedStartPage(savedStartPage), [user?.id, businessId, savedStartPage]);
  const savedLanguage = user?.preferences?.language || language;
  const [selectedLanguage, setSelectedLanguage] = useState<Language>(savedLanguage);
  const dirty = selectedLanguage !== savedLanguage || (merchant && selectedStartPage !== savedStartPage);
  useEffect(() => setSelectedLanguage(savedLanguage), [user?.id, savedLanguage]);
  useEffect(() => {
    if (user?.preferences?.language) setLanguage(user.preferences.language);
  }, [user?.preferences?.language, setLanguage]);
  const mutation = useMutation({
    mutationFn: async (value: Pick<UserPreference, "language"> & Partial<Pick<UserPreference, "start_page">>) => {
      const generation = tokenStorage.getGeneration();
      await prepareLanguage(value.language);
      assertCurrentSession(generation);
      const updated = await updateCurrentUser({ preferences: value });
      return { updated, generation };
    },
    onSuccess: async ({ updated, generation }, value) => {
      assertCurrentSession(generation);
      await refreshUser();
      assertCurrentSession(generation);
      setLanguage(updated.preferences?.language || value.language);
    },
  });

  return (
    <Card id="interface" padding="md" className="scroll-mt-36 lg:scroll-mt-24">
      <h2 className="mb-3 text-base font-bold">{t("account.interfaceTitle")}</h2>
      {mutation.error ? <ErrorState inFlow error={mutation.error} message={getApiErrorMessage(mutation.error)} /> : null}
      {mutation.isSuccess ? <p role="status" className="mb-3 text-sm text-platforma-success">{t("account.interfaceSaved")}</p> : null}
      <form className="grid max-w-[560px] gap-3 sm:grid-cols-2" onSubmit={(event) => {
        event.preventDefault();
        if (dirty && !mutation.isPending) mutation.mutate({ language: selectedLanguage, ...(merchant ? { start_page: selectedStartPage } : {}) });
      }}>
        <div className="min-w-0 flex-1">
          <Select label={t("common.language")} value={selectedLanguage} disabled={mutation.isPending}
            onChange={(event) => { mutation.reset(); setSelectedLanguage(event.target.value as Language); }}
            options={[{ value: "ru", label: "Русский" }, { value: "kk", label: "Қазақша" }, { value: "en", label: "English" }]} />
        </div>
        {merchant && <Select label={t("account.startPage")} value={selectedStartPage} disabled={mutation.isPending}
          onChange={(event) => { mutation.reset(); setSelectedStartPage(event.target.value as UserPreference["start_page"]); }}
          options={pages.map(({ value, label }) => ({ value, label: t(label) }))} />}
        {(dirty || mutation.isPending) && <div className="flex sm:col-span-2 sm:justify-end">
          <Button size="sm" type="submit" isLoading={mutation.isPending}>{t("common.save")}</Button>
        </div>}
      </form>
      {merchant && <NotificationSoundControl />}
      {children}
    </Card>
  );
}
