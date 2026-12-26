import angular from '@analogjs/vite-plugin-angular';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/apps/web',
  plugins: [angular({ tsconfig: `${import.meta.dirname}/tsconfig.spec.json` })],
  test: {
    watch: false,
    coverage: {
      provider: 'v8',
      reportsDirectory: '../../coverage/apps/web',
      reporter: ['text', 'json', 'json-summary', 'lcov']
    },
    projects: [
      {
        extends: true,
        test: {
          name: 'aiao-media-ui',
          globals: true,
          environment: 'jsdom',
          setupFiles: ['src/test-setup.ts'],
          include: ['src/app/**/*.spec.ts']
        }
      },
      {
        extends: true,
        test: {
          name: 'aiao-media-data',
          globals: true,
          environment: 'happy-dom',
          include: ['src/local-data/**/*.spec.ts']
        }
      },
      {
        extends: true,
        // 只有后台线程和测试用到它，跑到一半才发现会让页面重新加载
        optimizeDeps: { include: ['mediabunny'] },
        test: {
          name: 'aiao-media-browser',
          // 只有 CI 的 film-export 任务设它：那台机器必须能编码，不能悄悄跳过导出用例
          provide: { filmExportRequired: !!process.env['AIAO_FILM_EXPORT_REQUIRED'] },
          include: ['src/**/*.browser.test.ts'],
          testTimeout: 30000,
          hookTimeout: 30000,
          maxWorkers: 1,
          browser: {
            enabled: true,
            provider: playwright({ launchOptions: { channel: process.env['AIAO_PLAYWRIGHT_CHANNEL'] || 'chrome' } }),
            headless: true,
            screenshotFailures: false,
            instances: [{ browser: 'chromium' }]
          }
        }
      }
    ]
  }
});
