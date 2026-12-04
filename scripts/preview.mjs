import { unstable_dev } from "wrangler";

const worker = await unstable_dev("dist/server/index.js", {
  config: "dist/server/wrangler.json",
  ip: "127.0.0.1",
  port: Number(process.env.PORT || 8787),
  local: true,
  experimental: { disableExperimentalWarning: true, disableDevRegistry: true, watch: false },
});
console.log(`VoiceFind preview: http://127.0.0.1:${worker.port}`);
process.once("SIGINT", () => worker.stop());
process.once("SIGTERM", () => worker.stop());
await worker.waitUntilExit();
