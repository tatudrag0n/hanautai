import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // PSOLA / YIN の解析は 1 テストで数秒かかる。6 ファイル並列実行だと CPU 競合で
    // 既定の 5s を超えて落ちることがあるため、余裕を持たせる。
    testTimeout: 20000,
  },
});
