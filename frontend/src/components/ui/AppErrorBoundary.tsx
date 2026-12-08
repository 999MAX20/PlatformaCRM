import React from "react";
import { captureFrontendError } from "../../lib/monitoring";
import { translate, type Language } from "../../lib/i18n";
import { StatusNotice } from "./StatusNotice";
import { RecoveryNotice } from "./RecoveryNotice";

type AppErrorBoundaryState = {
  hasError: boolean;
};

type AppErrorBoundaryProps = React.PropsWithChildren<{
  onErrorCaptured?: (error: unknown, errorInfo: React.ErrorInfo) => void;
}>;

function getLanguage(): Language {
  try {
    const saved = window.localStorage.getItem("ai_smb_language");
    return saved === "kk" || saved === "en" || saved === "ru" ? saved : "ru";
  } catch {
    return "ru";
  }
}

const recoveryButtonClass = "platforma-focus-ring min-h-10 rounded-control border border-current px-4 py-2 text-sm font-semibold";

export class AppErrorBoundary extends React.Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  state: AppErrorBoundaryState = {
    hasError: false,
  };

  static getDerivedStateFromError(): AppErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: unknown, errorInfo: React.ErrorInfo) {
    this.props.onErrorCaptured?.(error, errorInfo);
    captureFrontendError(error, { componentStack: errorInfo.componentStack });
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }
    const language = getLanguage();

    return (
      <RecoveryNotice>
          <StatusNotice
            data-testid="app-error-boundary"
            tone="danger"
            title={translate(language, "errorBoundary.title")}
            description={translate(language, "errorBoundary.text")}
            action={(
              <>
                <button className={recoveryButtonClass} type="button" onClick={() => window.location.reload()}>
                  {translate(language, "errorBoundary.reload")}
                </button>
                <button className={recoveryButtonClass} type="button" onClick={() => window.location.assign(window.location.pathname.startsWith("/platform") ? "/platform" : "/app")}>
                  {translate(language, "errorBoundary.home")}
                </button>
              </>
            )}
          />
      </RecoveryNotice>
    );
  }
}
