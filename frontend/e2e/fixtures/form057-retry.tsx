import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import axios, { AxiosError } from "axios";
import { apiClient } from "../../src/api/client";
import { Form057Preview } from "../../src/features/medical/documents/Form057Preview";
import { AuthProvider } from "../../src/features/auth/AuthProvider";
import { I18nProvider } from "../../src/lib/i18n";
import "../../src/styles.css";

let count = 0;
let finish: ((fail: boolean) => void) | undefined;
axios.defaults.adapter = config => {
  if (!config.url?.endsWith("/form-057-preview/")) {
    return Promise.reject(new AxiosError("Fixture endpoint disabled", "ERR_BAD_REQUEST", config, undefined, { data: {}, status: 401, statusText: "Unauthorized", headers: {}, config }));
  }
  document.querySelector("output")!.textContent = String(++count);
  return new Promise((resolve, reject) => {
    finish = fail => {
      finish = undefined;
      const response = { data: fail ? { retryable: true } : { rows: [{ date: "2026-11-20", visits: 3 }] },
        status: fail ? 503 : 200, statusText: "", headers: {}, config };
      if (fail) reject(new AxiosError("Fixture unavailable", "ERR_BAD_RESPONSE", config, undefined, response));
      else resolve(response);
    };
  });
};

apiClient.defaults.adapter = axios.defaults.adapter;
createRoot(document.getElementById("root")!).render(
  <I18nProvider><QueryClientProvider client={new QueryClient()}><AuthProvider>
    <main className="mx-auto max-w-xl p-4">
      <p>Requests: <output>0</output></p>
      <button type="button" onClick={() => finish?.(true)}>Respond 503</button>{" · "}
      <button type="button" onClick={() => finish?.(false)}>Respond 200</button>
      <Form057Preview businessId={1} />
    </main>
  </AuthProvider></QueryClientProvider></I18nProvider>,
);
