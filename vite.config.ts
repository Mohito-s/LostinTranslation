import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['favicon.svg', 'robots.txt'],
        manifest: {
          name: 'LostInTranslation',
          short_name: 'LIT',
          description: 'Cultural QA for AI translations',
          theme_color: '#050408',
          background_color: '#050408',
          display: 'standalone',
          icons: [
            {src: '/pwa-192.png', sizes: '192x192', type: 'image/png'},
            {src: '/pwa-512.png', sizes: '512x512', type: 'image/png'},
          ],
        },
        workbox: {
          runtimeCaching: [
            {
              urlPattern: ({url, request}) =>
                request.method === 'GET' &&
                (url.pathname === '/api/patterns' ||
                  url.pathname === '/api/health' ||
                  url.pathname.startsWith('/api/growth/')),
              handler: 'NetworkFirst',
              options: {
                cacheName: 'public-api-cache',
                expiration: {maxEntries: 50, maxAgeSeconds: 3600},
              },
            },
          ],
        },
      }),
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    build: {
      chunkSizeWarningLimit: 600,
      rollupOptions: {
        output: {
          manualChunks: {
            'vendor-react': ['react', 'react-dom'],
            'vendor-motion': ['motion'],
            'vendor-lucide': ['lucide-react'],
            'vendor-three': ['three'],
          },
        },
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
