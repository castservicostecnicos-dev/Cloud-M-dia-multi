import 'dotenv/config';
import express from 'express';
import path from 'path';
import fs from 'fs';
import cors from 'cors';
import { apiRouter } from './server/routes.js';
import { db, uploadsDir } from './server/db.js';
import { loadMediaBinaryFromFirestore } from './server/firestore.js';
import { getObjectFromR2 } from './server/r2.js';

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  // Respect X-Forwarded-* headers behind Render, Cloudflare, Railway, Cloud Run, or Nginx
  app.set('trust proxy', 1);

  // Start Firestore restoration immediately in background, and let API routes await it (max 2.5s)
  const firestoreReadyPromise = Promise.race([
    db.initFromFirestore().catch((err) => {
      console.error('[Startup] Failed to restore from Firestore:', err);
    }),
    new Promise((resolve) => setTimeout(resolve, 2500)),
  ]);

  // Enable CORS so frontend can run on any static host (Cloudflare Pages, Render Static Site, Vercel, etc.)
  app.use(
    cors({
      origin: '*',
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'X-Drive-Access-Token',
        'X-Session-User-Id',
        'X-Session-User-Email',
        'X-Requested-With',
        'Cache-Control',
        'Pragma',
        'Expires',
      ],
      exposedHeaders: ['Content-Disposition'],
    })
  );

  // Serve persistent uploads folder with automatic cloud recovery on cache miss
  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }

  const recoverUploadIfMissing: express.RequestHandler = async (req, res, next) => {
    try {
      const requestedFile = path.basename(req.path || '');
      if (!requestedFile || requestedFile.includes('..')) {
        return next();
      }
      const localFilePath = path.join(uploadsDir, requestedFile);
      if (fs.existsSync(localFilePath)) {
        return next();
      }

      const ext = path.extname(requestedFile).toLowerCase();
      const mimeTypes: Record<string, string> = {
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.png': 'image/png',
        '.webp': 'image/webp',
        '.gif': 'image/gif',
        '.mp4': 'video/mp4',
        '.webm': 'video/webm',
      };
      const contentType = mimeTypes[ext] || 'application/octet-stream';

      // 1. Try restoring from Firestore binary chunks
      const cloudBuffer = await loadMediaBinaryFromFirestore(requestedFile);
      if (cloudBuffer && cloudBuffer.length > 0) {
        fs.writeFileSync(localFilePath, cloudBuffer);
        console.log(`[Media Recovery] Restored ${requestedFile} (${cloudBuffer.length} bytes) from Firestore.`);
        return res.type(contentType).sendFile(localFilePath);
      }

      // 2. Try restoring from Google Drive if media has drive_file_id
      let data = db.getData();
      let hasMatch = data.media.some(
        (m) =>
          (m.local_url && m.local_url.endsWith(`/${requestedFile}`)) ||
          (m.file_url && m.file_url.endsWith(`/${requestedFile}`)) ||
          m.id === requestedFile ||
          (m as any).unique_name === requestedFile
      );
      if (!hasMatch) {
        await db.syncFromFirestore(true);
        data = db.getData();
      }

      const matchedMedia = data.media.find(
        (m) => m.file_url?.endsWith(`/${requestedFile}`) && m.drive_file_id
      );
      const matchedDoc = data.drive_documents?.find(
        (d) => d.local_url?.endsWith(`/${requestedFile}`) && d.drive_file_id
      );
      const driveFileId = matchedMedia?.drive_file_id || matchedDoc?.drive_file_id;
      if (driveFileId) {
        const token = db.getDriveSettings()?.access_token || process.env.GOOGLE_DRIVE_ACCESS_TOKEN;
        const headers: Record<string, string> = {};
        if (token) headers['Authorization'] = `Bearer ${token}`;
        const driveRes = await fetch(
          token
            ? `https://www.googleapis.com/drive/v3/files/${driveFileId}?alt=media`
            : `https://drive.google.com/uc?export=download&id=${driveFileId}`,
          { headers }
        ).catch(() => null);

        if (driveRes && driveRes.ok) {
          const arrBuf = await driveRes.arrayBuffer();
          const buf = Buffer.from(arrBuf);
          if (buf.length > 0) {
            fs.writeFileSync(localFilePath, buf);
            console.log(`[Media Recovery] Restored ${requestedFile} (${buf.length} bytes) from Google Drive.`);
            return res.type(contentType).sendFile(localFilePath);
          }
        }
      }

      // 3. Try restoring from Cloudflare R2
      try {
        let r2Key = requestedFile;
        const matched = data.media.find(
          (m) =>
            (m.local_url && m.local_url.endsWith(`/${requestedFile}`)) ||
            (m.file_url && m.file_url.endsWith(`/${requestedFile}`)) ||
            m.id === requestedFile ||
            (m as any).unique_name === requestedFile
        );
        if (matched) {
          r2Key = (matched as any).r2_url || matched.file_url || requestedFile;
        }

        const r2Obj = await getObjectFromR2(r2Key);
        if (r2Obj && r2Obj.body) {
          const fileWriteStream = fs.createWriteStream(localFilePath);
          if (typeof (r2Obj.body as any).pipe === 'function') {
            await new Promise<void>((resolve, reject) => {
              (r2Obj.body as any).pipe(fileWriteStream);
              fileWriteStream.on('finish', () => resolve());
              fileWriteStream.on('error', reject);
            });
          } else {
            const { Readable } = await import('stream');
            const nodeStream = Readable.fromWeb(r2Obj.body as any);
            await new Promise<void>((resolve, reject) => {
              nodeStream.pipe(fileWriteStream);
              fileWriteStream.on('finish', () => resolve());
              fileWriteStream.on('error', reject);
            });
          }
          if (fs.existsSync(localFilePath) && fs.statSync(localFilePath).size > 0) {
            console.log(`[Media Recovery] Restored ${requestedFile} (${fs.statSync(localFilePath).size} bytes) from Cloudflare R2.`);
            return res.type(contentType).sendFile(localFilePath);
          }
        }
      } catch (r2Err) {
        console.warn(`[Media Recovery] Warning restoring ${requestedFile} from R2:`, r2Err);
      }
    } catch (err) {
      console.warn('[Media Recovery] Warning while recovering upload:', err);
    }
    return next();
  };

  app.use('/uploads', recoverUploadIfMissing, express.static(uploadsDir));
  app.use('/api/uploads', recoverUploadIfMissing, express.static(uploadsDir));

  // Middleware for body parsing
  app.use(express.json({ limit: '100mb' }));
  app.use(express.urlencoded({ extended: true, limit: '100mb' }));

  // Platform health checks (Render, Railway, Fly.io, Cloud Run, Docker)
  const healthHandler = (_req: express.Request, res: express.Response) => {
    res.json({ status: 'ok', service: 'Indoor Media Server', timestamp: Date.now() });
  };
  app.get('/api/health', healthHandler);
  app.get('/health', healthHandler);
  app.get('/healthz', healthHandler);

  // Ensure Firestore data is loaded before processing API requests
  app.use('/api', async (_req, _res, next) => {
    await firestoreReadyPromise;
    next();
  });

  // Mount API router
  app.use('/api', apiRouter);

  // Prevent unhandled /api/* routes from falling through to Vite SPA index.html
  app.use('/api/*', (req, res) => {
    res.status(404).json({ error: `Endpoint de API não encontrado: ${req.method} ${req.originalUrl}` });
  });

  // Vite middleware for development (dynamically imported so production saves memory and startup time)
  if (process.env.NODE_ENV !== 'production') {
    app.use(express.static(path.join(process.cwd(), 'public')));

    const vitePromise = import('vite').then(({ createServer: createViteServer }) =>
      createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      })
    );
    vitePromise.catch((err) => {
      console.error('Failed to initialize Vite dev middleware:', err);
    });
    app.use(async (req, res, next) => {
      try {
        const vite = await vitePromise;
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(
      express.static(distPath, {
        maxAge: '1y',
        setHeaders: (res, filePath) => {
          const base = path.basename(filePath);
          if (base === 'index.html' || base === 'sw.js' || base === 'registerSW.js' || base === 'manifest.webmanifest') {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          }
        },
      })
    );
    app.use(express.static(path.join(process.cwd(), 'public')));
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Periodic background synchronization across environments (e.g. Render, Cloud Run, Docker)
  const syncInterval = setInterval(() => {
    db.syncFromFirestore().catch((err) => {
      console.warn('[Sync] Periodic sync warning:', err?.message || err);
    });
  }, 15000);

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Indoor Media Server running on port ${PORT}`);
  });

  // Graceful shutdown for Render / Docker / Railway / Cloud Run deploys
  const shutdown = async (signal: string) => {
    console.log(`[Server] Received ${signal}, flushing pending data and shutting down...`);
    clearInterval(syncInterval);
    try {
      await Promise.race([
        db.flushPendingFirestoreSync(),
        new Promise((resolve) => setTimeout(resolve, 2500)),
      ]);
    } catch {}
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 4000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
