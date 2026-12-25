import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// La compilación `e2e` es la única que incluye el transporte local y el proveedor
// de IA simulado. En producción la constante es `false` y ese código se elimina.
export default defineConfig(({ mode }) => {
  const e2e = mode === 'e2e'
  const out = e2e ? 'out-e2e' : 'out'
  const { version } = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { version: string }
  const define = { __TRAMA_E2E__: JSON.stringify(e2e), __TRAMA_VERSION__: JSON.stringify(version) }
  return {
    main: {
      define,
      build: {
        externalizeDeps: false,
        outDir: `${out}/main`,
        minify: false,
        rollupOptions: { input: { index: resolve('src/main/index.ts') }, output: { format: 'cjs', entryFileNames: '[name].cjs', chunkFileNames: 'chunks/[name]-[hash].cjs' } }
      }
    },
    preload: {
      define,
      build: {
        externalizeDeps: false,
        outDir: `${out}/preload`,
        minify: false,
        rollupOptions: { input: { index: resolve('src/preload/index.ts') }, output: { format: 'cjs', entryFileNames: '[name].cjs', chunkFileNames: 'chunks/[name]-[hash].cjs' } }
      }
    },
    renderer: {
      root: resolve('src/renderer'),
      resolve: { alias: { '@': resolve('src/renderer/src') } },
      plugins: [react(), tailwindcss()],
      worker: { format: 'es' },
      server: { host: '127.0.0.1', port: 5193, strictPort: true },
      build: {
        outDir: `${out}/renderer`,
        target: 'chrome140',
        chunkSizeWarningLimit: 4000,
        rollupOptions: { input: { index: resolve('src/renderer/index.html') } }
      }
    }
  }
})
