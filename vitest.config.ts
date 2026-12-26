import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // PSOLA / YIN の解析は 1 テストで数秒かかる。ファイル並列実行だと CPU 競合で
    // 既定の 5s（20sでも実測で超過）を超えて落ちるため、余裕を持たせる。
    testTimeout: 60000,
  },
});
