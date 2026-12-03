import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Vite dev server rejects dynamic ES imports of `.mjs` files inside `public/`
 * (e.g. `/ort/ort-wasm-simd-threaded.mjs?import` requested by onnxruntime-web).
 * Serve `/ort/*` directly with proper MIME types in dev mode so YuNet WASM works seamlessly.
 */
function servePublicOrt(): Plugin {
  const ortDir = path.resolve(__dirname, 'public/ort');
  return {
    name: 'serve-public-ort',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const cleanUrl = (req.url || '').split('?')[0];
        if (!cleanUrl.startsWith('/ort/')) return next();
        const fileName = path.basename(cleanUrl);
        const filePath = path.join(ortDir, fileName);
        if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return next();
        res.setHeader(
          'Content-Type',
          fileName.endsWith('.wasm') ? 'application/wasm' : 'application/javascript; charset=utf-8',
        );
        fs.createReadStream(filePath).pipe(res);
      });
    },
  };
}

export default defineConfig({
  plugins: [servePublicOrt(), react()],
  optimizeDeps: {
    exclude: ['onnxruntime-web'],
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8765',
      '/media': 'http://127.0.0.1:8765',
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
