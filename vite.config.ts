import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const server = process.env.DEV_SERVER || 'http://localhost:3000'

export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: '../dist/web', emptyOutDir: true, sourcemap: false, chunkSizeWarningLimit: 2000 },
  server: {
    port: 5173,
    proxy: {
      '/api': server,
      '/mcp': server,
      '/oauth': server,
      '/.well-known': server,
      '/collab': { target: server.replace('http', 'ws'), ws: true },
    },
  },
})
