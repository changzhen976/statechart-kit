import { defineConfig } from 'vite'
import { resolve } from 'node:path'

// 构建期用 SCXMLJS_ROOT 指向要比较的 @tinyactors/scxmljs 包目录。
const pkgRoot = process.env.SCXMLJS_ROOT || resolve('node_modules/@tinyactors/scxmljs')

export default defineConfig({
  root: resolve('test/layout-app'),
  base: './',
  resolve: {
    alias: [
      { find: /^@tinyactors\/scxmljs\/view$/, replacement: resolve(pkgRoot, 'dist/view.js') },
      { find: /^@tinyactors\/scxmljs\/trusted$/, replacement: resolve(pkgRoot, 'dist/trusted.js') },
      { find: /^@tinyactors\/scxmljs$/, replacement: resolve(pkgRoot, 'dist/index.js') },
    ],
  },
  build: { outDir: resolve(process.env.LAYOUT_OUT || '.tmp/layout-app-dist'), emptyOutDir: true },
})
