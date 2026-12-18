import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: './',
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const norm = id.replace(/\\/g, '/');
          if (norm.includes('/node_modules/')) {
            if (norm.includes('lucide-react')) return 'vendor-icons';
            if (norm.includes('react-dom') || norm.includes('/react/')) return 'vendor-react';
            return 'vendor';
          }
          if (norm.includes('/src/engine/')) {
            // Strictly acyclic leaf chunks (only depend downward on engine-color, never vice versa)
            if (
              norm.includes('/webgl') ||
              norm.includes('/opticalGpuBenchmark') ||
              norm.includes('/shaders/')
            ) {
              return 'engine-webgl';
            }
            if (
              norm.includes('/photoWebgl') ||
              norm.includes('/photoExporter') ||
              norm.includes('/photoMetadataIcc') ||
              norm.includes('/photoPresets') ||
              norm.includes('/photoWorkerPool') ||
              norm.includes('/photoAutoTone')
            ) {
              return 'engine-photo-io';
            }
            if (
              norm.includes('/reportExporter') ||
              norm.includes('/videoExporter') ||
              norm.includes('/premiereBridgeEngine') ||
              norm.includes('/diagnosticsBundle')
            ) {
              return 'engine-reports-export';
            }
            return 'engine-color';
          }
          return undefined;
        },
      },
    },
  },
});
