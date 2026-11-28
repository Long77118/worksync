import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwind(), VitePWA({
    registerType: 'autoUpdate',
    includeAssets: ['icon.svg'],
    manifest: {
      name: 'WorkSync', short_name: 'WorkSync', lang: 'vi', display: 'standalone',
      start_url: '/', scope: '/', theme_color: '#F8FAFC', background_color: '#F8FAFC',
      icons: [
        { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
      ],
    },
    workbox: {
      importScripts: ['/notification-sw.js'],
      globPatterns: ['**/*.{html,js,css,png,svg,woff2}'], maximumFileSizeToCacheInBytes: 3000000,
    },
  })],
  server: { fs: { allow: ['.', '../../packages', '../../node_modules/@fontsource/be-vietnam-pro']
    .map(path => fileURLToPath(new URL(path, import.meta.url))) } },
  build: { outDir: mode === 'demo' ? 'dist/demo' : 'dist/production', target: ['chrome107','safari16'] },
}));
