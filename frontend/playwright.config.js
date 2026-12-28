import process from "node:process"
import { fileURLToPath } from "node:url"
import { defineConfig, devices } from "@playwright/test"

const cwd = fileURLToPath(new URL(".", import.meta.url))
const frontendUrl = "http://127.0.0.1:4177"
const backendUrl = "http://127.0.0.1:4178"
const previewOutDir = "node_modules/.cache/watch-party-e2e"

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.js",
  workers: 1,
  timeout: 60_000,
  forbidOnly: Boolean(process.env.CI),
  use: { baseURL: frontendUrl, trace: "retain-on-failure" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } }
  ],
  webServer: [
    {
      cwd, command: "node e2e/server.cjs", url: `${backendUrl}/ready`,
      env: { PORT: "4178", STORAGE_MODE: "memory", ALLOWED_FRONTEND_ORIGINS: frontendUrl }
    },
    {
      cwd, command: `npm run build -- --outDir ${previewOutDir} && node node_modules/vite/bin/vite.js preview --outDir ${previewOutDir} --host 127.0.0.1 --port 4177 --strictPort`,
      url: frontendUrl, env: { VITE_SOCKET_URL: backendUrl }
    }
  ]
})
