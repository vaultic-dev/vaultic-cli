import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // Every test here spawns real `npx tsx` subprocesses (each ~1-2s of pure process/transform
    // overhead even for a no-op command, on top of real network round-trips to the local test
    // server) rather than calling code in-process. Some tests chain several of these calls
    // (e.g. the appsettings export test: set + 3 export variants), which routinely exceeds
    // Vitest's 5s default. Mirrors the same testTimeout the server package's vitest.config.ts
    // already sets for its own (cheaper, in-process) integration tests.
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
