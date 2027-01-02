import path from "path";
import { defineConfig, type Plugin } from "vite";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-vite-plugin";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { readFileSync, writeFileSync } from "node:fs";

const appVersion = (JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string }).version;
const generatedBuildId = `${appVersion}-${new Date().toISOString().replace(/[-:.TZ]/g, "")}-${process.pid}`;
const buildId = (process.env.TANZIM_BUILD_ID || process.env.GITHUB_SHA || generatedBuildId).replace(/[^a-zA-Z0-9._-]/g, "-");

function stampServiceWorker(): Plugin {
  return {
    name: "stamp-service-worker",
    transformIndexHtml(html: string) {
      return html.replace("</head>", `<meta name="tanzim-build" content="${buildId}"></head>`);
    },
    writeBundle({ dir }) {
      if (!dir) throw new Error("Missing PWA output directory");
      const workerPath = path.join(dir, "sw.js");
      const source = readFileSync(workerPath, "utf8");
      const manifest = JSON.parse(readFileSync(path.join(dir, ".vite/manifest.json"), "utf8")) as Record<string, { file: string; css?: string[]; assets?: string[] }>;
      const assets = [...new Set(Object.values(manifest).flatMap(entry => [entry.file, ...entry.css ?? [], ...entry.assets ?? []]))];
      if (!assets.length) throw new Error("Missing offline assets");
      writeFileSync(workerPath, source.replaceAll("__TANZIM_BUILD_ID__", buildId)
        .replace("/* build assets */ []", JSON.stringify(assets)));
    },
  };
}

function stampAppRelease(): Plugin {
  return {
    name: "stamp-app-release",
    writeBundle({ dir }) {
      if (!dir) throw new Error("Missing PWA output directory");
      const changelog = JSON.parse(readFileSync(new URL("./public/app-release.json", import.meta.url), "utf8")) as Record<string, unknown>;
      const stamped = {
        ...changelog,
        version: appVersion,
        build_id: buildId,
        built_at: new Date().toISOString(),
      };
      writeFileSync(path.join(dir, "app-release.json"), `${JSON.stringify(stamped, null, 2)}\n`);
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  define: {
    "import.meta.env.VITE_APP_VERSION": JSON.stringify(appVersion),
    "import.meta.env.VITE_BUILD_ID": JSON.stringify(buildId),
  },
  plugins: [
    tanstackRouter({
      target: "react",
      autoCodeSplitting: true,
      routesDirectory: "./src/routes",
      generatedRouteTree: "./src/routeTree.gen.ts",
      routeFileIgnorePrefix: "-",
      quoteStyle: "single",
    }),
    tailwindcss(),
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    stampServiceWorker(),
    stampAppRelease(),
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    // Keep the browser origin stable so local auth/session storage survives restarts.
    // Do not make this configurable: launchers, QA checks, and browser profiles rely on it.
    port: 4173,
    strictPort: true,
    host: true,
    watch: {
      usePolling: true,
      interval: 100,
    },
    proxy: {
      "/api": {
        target: process.env.VITE_DEV_API_PROXY_TARGET || "http://127.0.0.1:8000",
        changeOrigin: true,
      },
    },
  },
  css: {
    devSourcemap: true,
  },
  build: {
    // The service worker reads this file during installation so every
    // code-split route is available before the connection disappears.
    manifest: true,
    sourcemap: true,
  },
});
