import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
export default defineConfig({
  build: {
    outDir: 'dist/client',
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'react',
              test: /node_modules\/(?:react|react-dom|scheduler)\//,
              includeDependenciesRecursively: false,
            },
            {
              name: 'prosemirror',
              test: /node_modules\/prosemirror-[^/]+\//,
              includeDependenciesRecursively: true,
            },
          ],
        },
      },
    },
  },
  plugins: [react()],
  optimizeDeps: { include: ['react', 'react-dom/client'] },
  server: {
    host: '127.0.0.1',
    cors: false,
    fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.data/**', '**/.local/**', '**/server/**'] },
  },
})
