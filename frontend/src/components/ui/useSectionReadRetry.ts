import { useRef, useState } from "react";

export function useSectionReadRetry() {
  const pending = useRef(false);
  const [retryError, setRetryError] = useState<unknown>(null);

  async function retry(error: unknown, load: () => Promise<unknown>) {
    if (pending.current) return;
    pending.current = true;
    setRetryError(error);
    try {
      await load();
    } finally {
      pending.current = false;
      setRetryError(null);
    }
  }

  return { retry, retryError };
}
