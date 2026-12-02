import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes, randomUUID } from "node:crypto";
import { crmLanding } from "./landing/plugin";

const apiProxyTarget =
  process.env.E2E_API_BASE_URL || "http://localhost:8000";

function httpOrigin(value: string | undefined) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
  } catch {
    // Relative frontend URLs already use the page's origin.
  }
}

function devDocumentSecurity(): Plugin {
  const noncePlaceholder = "__PLATFORMA_VITE_CSP_NONCE__";
  const requestNonce = new AsyncLocalStorage<string>();

  return {
    name: "platforma-dev-document-security",
    apply: (_config, { command, isPreview }) => command === "serve" && !isPreview,
    config: () => ({ html: { cspNonce: noncePlaceholder } }),
    configureServer(server) {
      const { VITE_API_URL, VITE_POSTHOG_HOST, VITE_POSTHOG_KEY, VITE_SENTRY_DSN } = server.config.env;
      const apiOrigin = httpOrigin(VITE_API_URL);
      const analyticsOrigin = VITE_POSTHOG_KEY ? httpOrigin(VITE_POSTHOG_HOST || "https://app.posthog.com") : undefined;
      const telemetryOrigin = httpOrigin(VITE_SENTRY_DSN);
      const transform = server.transformIndexHtml.bind(server);

      // Vite inserts nonce attributes after the plugin HTML hooks have run.
      server.transformIndexHtml = async (...args) => {
        const html = await transform(...args);
        const nonce = requestNonce.getStore();
        return nonce ? html.split(noncePlaceholder).join(nonce) : html;
      };

      server.middlewares.use((request, response, next) => {
        const path = (request.url ?? "").split("?", 1)[0];
        if (path.startsWith("/api") || path.startsWith("/ready/")) return next();

        const nonce = randomBytes(18).toString("base64");
        const host = request.headers.host ?? "";
        const websocket = /^(?:\[[a-f0-9:.]+\]|[a-z0-9.-]+)(?::[0-9]{1,5})?$/i.test(host)
          ? `${server.config.server.https ? "wss" : "ws"}://${host}`
          : undefined;
        const media = ["'self'", "data:", "blob:", apiOrigin].filter(Boolean).join(" ");
        const connect = ["'self'", websocket, apiOrigin, analyticsOrigin, telemetryOrigin,
          "https://accounts.google.com", "https://apis.google.com", "https://www.googleapis.com",
          "https://www.facebook.com", "https://graph.facebook.com", "https://plausible.io", "wss://api.elevenlabs.io",
        ].filter(Boolean).join(" ");

        response.setHeader("X-Frame-Options", "SAMEORIGIN");
        response.setHeader("Content-Security-Policy", [
          "default-src 'self'",
          `script-src 'self' 'nonce-${nonce}' https://accounts.google.com https://apis.google.com https://www.gstatic.com https://ssl.gstatic.com https://appleid.cdn-apple.com https://connect.facebook.net https://plausible.io`,
          `style-src 'self' 'nonce-${nonce}' https://accounts.google.com https://fonts.googleapis.com`,
          "style-src-attr 'unsafe-inline'",
          `img-src ${media} https://lh3.googleusercontent.com https://www.gstatic.com https://ssl.gstatic.com`,
          `media-src ${media}`,
          "font-src 'self' data: https://fonts.gstatic.com",
          `connect-src ${connect}`,
          "frame-src 'self' blob: https://accounts.google.com https://docs.google.com https://drive.google.com https://www.facebook.com https://web.facebook.com https://appleid.apple.com",
          "worker-src 'self' blob:",
          "object-src 'none'",
          "base-uri 'self'",
          "form-action 'self'",
          "frame-ancestors 'self'",
        ].join("; "));

        requestNonce.run(nonce, next);
      });
    },
  };
}

export default defineConfig({
  plugins: [
    crmLanding(),
    devDocumentSecurity(),
    {
      name: "app-cache-isolation",
      config(config, { command, mode }) {
        const port = config.server?.port ?? 5173;
        const scope = command === "serve" ? `serve-${port || randomUUID()}` : "build";
        // Concurrent dev/test servers must never replace each other's React optimizer files.
        return {
          cacheDir: `node_modules/.vite/app-${scope}-${encodeURIComponent(mode)}`,
          server: { strictPort: true },
        };
      },
    },
    react(),
  ],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalizedId = id.replace(/\\/g, "/");
          if (normalizedId.includes("node_modules/react") || normalizedId.includes("node_modules/react-dom") || normalizedId.includes("node_modules/react-router")) return "react";
          if (normalizedId.includes("node_modules/@tanstack/react-query") || normalizedId.includes("node_modules/axios")) return "query";
          if (normalizedId.includes("node_modules/framer-motion")) return "motion";
          if (normalizedId.includes("node_modules/@dnd-kit")) return "dnd";
          if (normalizedId.includes("node_modules/react-hook-form") || normalizedId.includes("node_modules/@hookform/resolvers") || normalizedId.includes("node_modules/zod")) return "forms";
          if (normalizedId.includes("/src/lib/i18n.tsx")) return "i18n";
          if (normalizedId.includes("/src/components/layout/GlobalSearch.tsx")) return "layout-search";
          if (normalizedId.includes("/src/components/layout/CommandPalette.tsx")) return "command-palette";
          if (normalizedId.includes("/src/components/layout/PlatformLayout.tsx")) return "platform-layout";
          if (
            normalizedId.includes("/src/components/layout/AppLayout.tsx") ||
            normalizedId.includes("/src/components/layout/Header.tsx") ||
            normalizedId.includes("/src/components/layout/MobileNav.tsx") ||
            normalizedId.includes("/src/components/layout/Sidebar.tsx") ||
            normalizedId.includes("/src/components/layout/LanguageSelector.tsx") ||
            normalizedId.includes("/src/components/layout/PageHeaderContext.tsx")
          ) return "app-shell";
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api/notifications/events/": {
        target: process.env.NOTIFICATION_EVENTS_PROXY_TARGET || "http://127.0.0.1:8001",
        changeOrigin: true,
        configure(proxy) {
          proxy.on("error", (_error, _request, response) => {
            // An upstream reset after SSE headers must close the downstream
            // stream too, so the client reconnects instead of waiting for idle.
            if ("headersSent" in response && response.headersSent) response.destroy();
          });
        },
      },
      "/ready/": {
        target: apiProxyTarget,
        changeOrigin: true,
      },
      "/api": {
        target: apiProxyTarget,
        changeOrigin: true,
      },
    },
  },
});
