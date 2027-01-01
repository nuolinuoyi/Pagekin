// Pagekin Android 构建配置：原渲染层 + WebView 内主进程兼容层
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8'))

const runtime = (name: string): string => path.resolve(__dirname, 'mobile/runtime', name)

function aliasExact(name: string, target: string): { find: RegExp; replacement: string } {
  return { find: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}$`), replacement: target }
}

const aliases = [
  aliasExact('electron', runtime('electron-shim.ts')),
  aliasExact('better-sqlite3', runtime('sqlite.ts')),
  aliasExact('@lancedb/lancedb', runtime('lancedb.ts')),
  aliasExact('apache-arrow', runtime('apache-arrow.ts')),
  aliasExact('yauzl', runtime('yauzl.ts')),
  aliasExact('node:fs', runtime('fs.ts')),
  aliasExact('fs', runtime('fs.ts')),
  aliasExact('node:fs/promises', runtime('fs-promises.ts')),
  aliasExact('fs/promises', runtime('fs-promises.ts')),
  aliasExact('node:path', runtime('path.ts')),
  aliasExact('path', runtime('path.ts')),
  aliasExact('node:crypto', runtime('crypto.ts')),
  aliasExact('crypto', runtime('crypto.ts')),
  aliasExact('node:os', runtime('os.ts')),
  aliasExact('os', runtime('os.ts')),
  aliasExact('node:util', runtime('util.ts')),
  aliasExact('util', runtime('util.ts')),
  aliasExact('node:module', runtime('module.ts')),
  aliasExact('node:url', runtime('url.ts')),
  aliasExact('node:events', runtime('events.ts')),
  aliasExact('events', runtime('events.ts')),
  aliasExact('node:zlib', runtime('zlib.ts')),
  aliasExact('node:worker_threads', runtime('worker-threads.ts')),
  aliasExact('node:child_process', runtime('child-process.ts')),
  aliasExact('node:net', runtime('net.ts')),
  aliasExact('node:http', runtime('http.ts')),
  aliasExact('node:stream', runtime('stream.ts')),
  aliasExact('node:stream/consumers', runtime('stream.ts')),
  aliasExact('node:async_hooks', runtime('async-hooks.ts')),
  aliasExact('node:perf_hooks', runtime('perf-hooks.ts')),
  aliasExact('node:vm', runtime('vm.ts')),
  aliasExact('node:timers/promises', runtime('timers-promises.ts')),
  aliasExact('node:assert/strict', runtime('assert.ts')),
  aliasExact('node:buffer', runtime('buffer-entry.ts')),
  aliasExact('buffer', runtime('buffer-entry.ts')),
  aliasExact('child_process', runtime('child-process.ts')),
  aliasExact('worker_threads', runtime('worker-threads.ts')),
  aliasExact('net', runtime('net.ts')),
  aliasExact('http', runtime('http.ts')),
  aliasExact('stream', runtime('stream.ts')),
  aliasExact('zlib', runtime('zlib.ts')),
  aliasExact('module', runtime('module.ts')),
  aliasExact('async_hooks', runtime('async-hooks.ts')),
  aliasExact('perf_hooks', runtime('perf-hooks.ts')),
  aliasExact('vm', runtime('vm.ts')),
  aliasExact('assert', runtime('assert.ts')),
  aliasExact('timers/promises', runtime('timers-promises.ts')),
]

// 把原主进程中依赖 Node 专属能力的相对模块替换为移动端实现
function mobileModuleOverrides(): import('vite').Plugin {
  const overrides: Record<string, string> = {
    'project-sqlite-host': runtime('project-sqlite-host.ts'),
    'portable-export-host': runtime('portable-export-host.ts'),
    'vector-store': runtime('vector-store.ts'),
    'lance-database': runtime('lance-database.ts'),
  }
  return {
    name: 'pagekin-mobile-module-overrides',
    enforce: 'pre',
    resolveId(source: string, importer?: string) {
      if (!importer || !importer.includes('/electron/')) return null
      const match = source.match(/^(?:\.\.?\/)+(?:[a-z0-9-]+\/)*([a-z0-9-]+)$/)
      if (!match) return null
      const target = overrides[match[1]]
      return target ?? null
    },
  }
}

export default defineConfig({
  base: './',
  root: path.resolve(__dirname, 'mobile'),
  plugins: [mobileModuleOverrides(), tailwindcss(), react()],
  publicDir: path.resolve(__dirname, 'public'),
  resolve: { alias: aliases },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_DATE__: JSON.stringify(new Date().toISOString().slice(0, 10)),
    global: 'globalThis',
  },
  build: {
    outDir: path.resolve(__dirname, 'dist-android'),
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 8000,
    rollupOptions: {
      input: path.resolve(__dirname, 'mobile/index.html'),
      output: {
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
})
