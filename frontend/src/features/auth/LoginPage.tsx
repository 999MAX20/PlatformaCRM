import { zodResolver } from "@hookform/resolvers/zod";
import {
  ArrowRight,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { Link, useLocation, useNavigate } from "react-router";
import { z } from "zod";

import {
  clearSessionExpiredNotice,
  consumeSessionExpiredReturnTo,
  getApiErrorMessage,
  getLoginErrorMessage,
  hasSessionExpiredNotice,
} from "../../api/client";
import { isMfaPendingResponse, type SocialProvider } from "../../api/auth";
import { LanguageSelector } from "../../components/layout/LanguageSelector";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { RecoveryNotice } from "../../components/ui/RecoveryNotice";
import { useI18n } from "../../lib/i18n";
import { useAuth } from "./AuthProvider";
import { GoogleSignInButton } from "./GoogleSignInButton";
import { isGooglePending } from "../../api/token";
import { PasswordVisibilityToggle } from "./PasswordVisibilityToggle";
import { getPostAuthReturnPath } from "./authReturnPath";
import type { CurrentUser } from "../../types";
import "./authLoginSerenity.css";

type FormValues = {
  email: string;
  password: string;
};

type LoginLocationState = {
  email?: string;
  from?: {
    pathname?: string;
    search?: string;
    hash?: string;
  };
};

function loadExternalScript(id: string, src: string) {
  return new Promise<void>((resolve, reject) => {
    if (document.getElementById(id)) {
      resolve();
      return;
    }

    const script = document.createElement("script");
    script.id = id;
    script.src = src;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(script);
  });
}

export function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { login, loginWithSocial, loginWithGoogle } = useAuth();
  const { t } = useI18n();
  const googleClientId = import.meta.env.VITE_GOOGLE_CLIENT_ID;
  const appleClientId = import.meta.env.VITE_APPLE_CLIENT_ID;
  const isGoogleConfigured = Boolean(googleClientId) && (location.state as LoginLocationState | null)?.from?.pathname !== "/google/complete";
  const isAppleConfigured = Boolean(appleClientId);
  const schema = z.object({
    email: z.string().email(t("validation.email")),
    password: z.string().min(1, t("validation.passwordRequired")),
  });
  const [error, setError] = useState<string | null>(null);
  const [socialLoading, setSocialLoading] = useState<SocialProvider | null>(null);
  const [isPasswordVisible, setPasswordVisible] = useState(false);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { email: (location.state as LoginLocationState | null)?.email || "", password: "" },
  });
  const hasSocialLogin = isGoogleConfigured || isAppleConfigured;
  const [sessionExpiredNotice, setSessionExpiredNotice] = useState(() => hasSessionExpiredNotice());

  useEffect(() => {
    if (sessionExpiredNotice) clearSessionExpiredNotice();
  }, [sessionExpiredNotice]);

  function getPostLoginPath(user: CurrentUser) {
    const from = (location.state as LoginLocationState | null)?.from;
    const pathname = from?.pathname;
    const storedReturnTo = consumeSessionExpiredReturnTo();
    const intendedPath = pathname
      ? `${pathname}${from?.search ?? ""}${from?.hash ?? ""}`
      : storedReturnTo;

    return getPostAuthReturnPath(user.is_platform_user, intendedPath);
  }

  async function onSubmit(values: FormValues) {
    setError(null);
    setSessionExpiredNotice(false);
    try {
      const user = await login(values.email, values.password);
      if (isMfaPendingResponse(user)) {
        sessionStorage.setItem("zani_mfa_pending", JSON.stringify(user));
        navigate("/mfa", { replace: true, state: location.state });
        return;
      }
      navigate(getPostLoginPath(user), { replace: true });
    } catch (err) {
      setError(getLoginErrorMessage(err));
    }
  }

  async function completeSocialLogin(provider: SocialProvider, idToken?: string) {
    setError(null);
    setSessionExpiredNotice(false);
    setSocialLoading(provider);
    try {
      if (!idToken) {
        throw new Error("Missing social identity token");
      }
      const user = await loginWithSocial(provider, idToken);
      if (isMfaPendingResponse(user)) {
        sessionStorage.setItem("zani_mfa_pending", JSON.stringify(user));
        navigate("/mfa", { replace: true, state: location.state });
        return;
      }
      navigate(getPostLoginPath(user), { replace: true });
    } catch (err) {
      setError(err instanceof Error && err.message === "Missing social identity token" ? t("auth.socialFailed") : getApiErrorMessage(err));
    } finally {
      setSocialLoading(null);
    }
  }

  async function completeGoogleLogin(idToken: string) {
    setError(null);
    setSessionExpiredNotice(false);
    setSocialLoading("google");
    try {
      const result = await loginWithGoogle(idToken);
      if (isGooglePending(result)) {
        navigate("/google/complete", { state: location.state });
      } else if (isMfaPendingResponse(result)) {
        sessionStorage.setItem("zani_mfa_pending", JSON.stringify(result));
        navigate("/mfa", { replace: true, state: location.state });
      } else {
        navigate(getPostLoginPath(result), { replace: true });
      }
      return true;
    } catch (err) {
      setError(getApiErrorMessage(err));
      return false;
    } finally {
      setSocialLoading(null);
    }
  }

  async function handleAppleLogin() {
    if (!appleClientId) {
      setError(t("auth.socialNotConfigured"));
      return;
    }

    setError(null);
    setSocialLoading("apple");
    try {
      await loadExternalScript("apple-signin", "https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js");
      const appleAuth = window.AppleID?.auth;
      if (!appleAuth) {
        throw new Error("Apple Sign In unavailable");
      }
      appleAuth.init({
        clientId: appleClientId,
        scope: "name email",
        redirectURI: `${window.location.origin}/login`,
        usePopup: true,
      });
      const response = await appleAuth.signIn();
      await completeSocialLogin("apple", response?.authorization?.id_token);
    } catch {
      setError(t("auth.socialFailed"));
      setSocialLoading(null);
    }
  }

  return (
    <main className="serenity-login serenity-login--signal-field">
      <div className="serenity-login__ambient" aria-hidden="true">
        <span />
        <span />
        <span />
        <span />
        <span />
      </div>

      <header className="serenity-login__header">
        <Link className="serenity-login__brand" to="/login">
          <img className="serenity-login__brand-logo" src="/brand/platforma-crm-logo-transparent.png" alt="PlatformaCRM" width={2170} height={725} />
        </Link>

        <div className="serenity-login__header-actions">
          <LanguageSelector className="serenity-login__language" />
        </div>
      </header>

      <div className="serenity-login__layout">
        <section className="serenity-login__story" aria-label={t("auth.heroAria")}>
          <h1>{t("auth.headline")}</h1>
        </section>

        <section className="serenity-login__form-area" aria-label={t("auth.submit")}>
          <div className="serenity-login__card serenity-login__card--login">
            <h2>{t("auth.submit")}</h2>

            {sessionExpiredNotice && !error ? (
              <RecoveryNotice>
              <StatusNotice
                compact
                data-testid="session-expired-notice"
                tone="warning"
                role="status"
                ariaLive="polite"
                title={t("fallback.session.title")}
                description={t("actions.errorUnauthenticated")}
                dismiss={<button type="button" className="platforma-notice-close" aria-label={t("common.close")} onClick={() => setSessionExpiredNotice(false)}><X aria-hidden="true" size={16} /></button>}
              />
              </RecoveryNotice>
            ) : null}

            {error ? (
              <StatusNotice
                compact
                className="mb-3"
                tone="danger"
                title={t("fallback.inline.title")}
                description={error}
              />
            ) : null}

            {hasSocialLogin ? (
              <>
                <div className="serenity-login__social-row">
                  {isGoogleConfigured ? (
                    <GoogleSignInButton disabled={isSubmitting || Boolean(socialLoading)} onCredential={completeGoogleLogin} />
                  ) : null}
                  {isAppleConfigured ? (
                    <Button
                      type="button"
                      className="serenity-login__social"
                      isLoading={socialLoading === "apple"}
                      disabled={isSubmitting || Boolean(socialLoading)}
                      onClick={handleAppleLogin}
                    >
                      <span className="serenity-login__provider-mark" aria-hidden="true">A</span>
                      Apple
                    </Button>
                  ) : null}
                </div>

                <div className="serenity-login__divider">
                  <span>{t("auth.emailDivider")}</span>
                </div>
              </>
            ) : null}

            <form className="serenity-login__form" noValidate onSubmit={handleSubmit(onSubmit)}>
              <Input
                label={t("auth.email")}
                type="email"
                autoComplete="email"
                placeholder={t("auth.emailPlaceholder")}
                error={errors.email?.message}
                {...register("email")}
              />
              <Input
                label={t("auth.password")}
                type={isPasswordVisible ? "text" : "password"}
                autoComplete="current-password"
                placeholder={t("auth.passwordPlaceholder")}
                error={errors.password?.message}
                rightIcon={
                  <PasswordVisibilityToggle
                    visible={isPasswordVisible}
                    onToggle={() => setPasswordVisible((visible) => !visible)}
                  />
                }
                {...register("password")}
              />
              <div className="serenity-login__links">
                <Link to="/forgot-password">{t("auth.forgotPassword")}</Link>
                <Link to="/signup">{t("auth.registerBusiness")}</Link>
              </div>
              <Button
                className="serenity-login__primary"
                type="submit"
                isLoading={isSubmitting}
                disabled={Boolean(socialLoading)}
              >
                {t("auth.submit")}
                <ArrowRight size={18} />
              </Button>
            </form>

          </div>
        </section>
      </div>
    </main>
  );
}
