import { RefreshCw, ShieldAlert } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { normalizeAppError, type AppError } from "../../api/appError";
import { useI18n } from "../../lib/i18n";
import { canOfferActionRecovery } from "../actions/actionFeedbackPolicy";
import { useRecoveryDelay } from "../actions/useRecoveryDelay";
import { Button } from "./Button";
import { appErrorNoticeTone, statusNoticeTones, StatusNotice, type StatusNoticeTone } from "./StatusNotice";
import { PageErrorIllustration, type PageErrorScene } from "./PageErrorIllustration";
import { RecoveryNotice } from "./RecoveryNotice";

type FallbackActionProps = {
  error: AppError;
  onRetry?: () => Promise<unknown> | void;
  retrying?: boolean;
  primary?: boolean;
};

function FallbackAction({ error, onRetry, retrying, primary }: FallbackActionProps) {
  const { t } = useI18n();
  const [isRetrying, setIsRetrying] = useState(false);
  const [retryError, setRetryError] = useState<AppError>();
  const pending = useRef(false);
  useEffect(() => setRetryError(undefined), [error]);
  const currentError = retryError || error;
  const delay = useRecoveryDelay(currentError);

  if (!canOfferActionRecovery(error, Boolean(onRetry)) || !onRetry) return null;

  return (
    <div className="flex flex-col items-center gap-2">
    <Button
      type="button"
      size={primary ? "lg" : "sm"}
      variant={primary ? "primary" : "secondary"}
      isLoading={isRetrying || retrying}
      disabled={delay > 0 || !canOfferActionRecovery(currentError, true)}
      onClick={async () => {
        if (pending.current || retrying || delay > 0) return;
        pending.current = true;
        setIsRetrying(true);
        try {
          await onRetry();
        } catch (cause) {
          setRetryError(normalizeAppError(cause));
        } finally {
          pending.current = false;
          setIsRetrying(false);
        }
      }}
    >
      <RefreshCw aria-hidden="true" size={16} />
      {delay > 0 ? t("fallback.retryAfter", { seconds: delay }) : t("common.retry")}
    </Button>
    {retryError ? <p role="alert" className="platforma-retry-error max-w-sm text-sm text-platforma-subtle">{t(retryError.messageKey)}</p> : null}
    </div>
  );
}

type SharedFallbackProps = {
  error: AppError;
  onRetry?: () => Promise<unknown> | void;
  retrying?: boolean;
  title?: string;
  message?: string;
  action?: ReactNode;
  testId?: string;
};

const errorTitles: Record<AppError["category"], string> = {
  validation: "fallback.fields.title",
  authentication: "fallback.title.authentication",
  permission: "fallback.permission.title",
  not_found: "fallback.title.notFound",
  conflict: "fallback.title.conflict",
  rate_limit: "fallback.title.rateLimit",
  offline: "fallback.connectivity.offlineTitle",
  temporary: "fallback.title.temporary",
  provider: "fallback.title.provider",
  internal: "fallback.inline.title",
};

export function InlineFallback({ error, onRetry, retrying, title, message, action, testId = "inline-fallback", inFlow }: SharedFallbackProps & { inFlow?: boolean }) {
  const { t } = useI18n();
  const notice = (
    <StatusNotice
      data-testid={testId}
      className="w-full max-w-[380px]"
      tone={appErrorNoticeTone(error)}
      title={title || t(errorTitles[error.category])}
      description={message || t(error.messageKey)}
      action={action || <FallbackAction error={error} onRetry={onRetry} retrying={retrying} />}
    />
  );
  return inFlow || ["validation", "permission", "not_found"].includes(error.category)
    ? notice : <RecoveryNotice>{notice}</RecoveryNotice>;
}

type PageFallbackProps = SharedFallbackProps & {
  secondaryAction?: ReactNode;
  scene?: PageErrorScene;
};

type PageFallbackLayoutProps = {
  actions?: ReactNode;
  details?: ReactNode;
  message: string;
  testId?: string;
  title: string;
  tone?: StatusNoticeTone;
  scene?: PageErrorScene;
};

export function PageFallbackLayout({
  actions,
  details,
  message,
  testId = "page-fallback",
  title,
  tone = "danger",
  scene,
}: PageFallbackLayoutProps) {
  if (scene) return (
    <section data-testid={testId} className="error-preview mx-auto w-full max-w-5xl px-4">
      <div className="error-preview-copy">
        <span className="error-preview-code" aria-hidden="true">{scene}</span>
        <h1>{title}</h1>
        <p role="status">{message}</p>
        {actions ? <div className="error-preview-actions">{actions}</div> : null}
        {details}
      </div>
      <PageErrorIllustration scenario={scene} />
    </section>
  );
  const toneDefinition = statusNoticeTones[tone];
  const Icon = toneDefinition.Icon;
  return (
    <section
      data-testid={testId}
      role="alert"
      className="grid min-h-[280px] place-items-center rounded-card border border-platforma-border bg-surface-card p-6 shadow-card"
    >
      <div className="w-full max-w-xl text-center">
        <div className={`mx-auto grid h-12 w-12 place-items-center rounded-control border ${toneDefinition.container} ${toneDefinition.icon}`}>
          <Icon aria-hidden="true" size={24} />
        </div>
        <h2 className="mt-4 text-xl font-semibold text-platforma-ink">{title}</h2>
        <p className="mx-auto mt-2 max-w-lg text-sm leading-6 text-platforma-subtle">{message}</p>
        {actions ? <div className="mt-5 flex flex-wrap justify-center gap-2">{actions}</div> : null}
        {details}
      </div>
    </section>
  );
}

export function PageFallback({ error, onRetry, secondaryAction, title, message, retrying, scene, testId }: PageFallbackProps) {
  const { t } = useI18n();
  return (
    <PageFallbackLayout
      scene={scene}
      testId={testId}
      title={title || t("fallback.page.title")}
      message={message || t(error.messageKey)}
      tone={appErrorNoticeTone(error)}
      actions={(
        <>
          <FallbackAction error={error} onRetry={onRetry} retrying={retrying} primary={Boolean(scene)} />
          {secondaryAction}
        </>
      )}
    />
  );
}

export function PermissionFallback({ error, title, message, guidance, testId = "permission-fallback" }: Pick<SharedFallbackProps, "error" | "title" | "message"> & { guidance?: string; testId?: string }) {
  const { t } = useI18n();
  return (
    <StatusNotice
      data-testid={testId}
      className="w-full max-w-[380px]"
      tone="warning"
      icon={ShieldAlert}
      title={title || t("fallback.permission.title")}
      description={message || t(error.messageKey)}
      details={(
        <>
          <p className="platforma-notice-guidance rounded-control px-3 py-2 text-xs font-semibold">
            {guidance || t("fallback.permission.guidance")}
          </p>
        </>
      )}
    />
  );
}
