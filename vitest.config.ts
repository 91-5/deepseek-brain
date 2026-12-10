import { defineConfig } from 'vitest/config'
// tests/.freeze-snap 是 deepfreeze 快照（DSB-20261210-001 起对 tests 目录保护），
// 内含旧测试副本且相对导入断裂，绝不可当测试跑。
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    exclude: ['tests/.freeze-snap/**', '**/node_modules/**'],
  },
})
