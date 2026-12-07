import { initializeApp, getApps, getApp, setLogLevel as setAppLogLevel } from 'firebase/app';
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  setLogLevel as setFirestoreLogLevel,
  Firestore,
} from 'firebase/firestore/lite';
import fs from 'fs';
import path from 'path';

// Silence internal Firebase SDK warnings (such as idle gRPC stream disconnects)
try {
  setAppLogLevel('silent');
  setFirestoreLogLevel('silent');
} catch {
  // Ignore if log level setting fails
}

let firestoreInstance: Firestore | null = null;
let lastSyncTimestamp: string | null = null;
let lastSyncError: string | null = null;
let isSyncing = false;
let isSyncEnabled = false;
let pendingDataToSync: any = null;
let syncDebounceTimer: NodeJS.Timeout | null = null;

export interface FirebaseConfigShape {
  projectId: string;
  apiKey: string;
  appId?: string;
  authDomain?: string;
  firestoreDatabaseId?: string;
}

export type FirestoreLoadResult =
  | { status: 'found'; data: any }
  | { status: 'not_found' }
  | { status: 'error'; error: string }
  | { status: 'unconfigured' }
  | { status: 'quota_exceeded'; error: string };

let quotaExceeded = false;
let quotaExceededCooldownUntil = 0;
const QUOTA_COOLDOWN_MS = 60 * 60 * 1000; // 60-minute backoff before rechecking cloud
let lastSyncedPayloadHash = '';

export function isQuotaExceededError(err: any): boolean {
  const msg = String(err?.message || err || '').toLowerCase();
  return (
    msg.includes('quota exceeded') ||
    msg.includes('quota limit exceeded') ||
    msg.includes('free daily') ||
    msg.includes('free daily read units') ||
    msg.includes('free daily write units') ||
    msg.includes('resource_exhausted')
  );
}

export function markQuotaExceeded(reason: string) {
  const wasExceeded = quotaExceeded;
  quotaExceeded = true;
  quotaExceededCooldownUntil = Date.now() + QUOTA_COOLDOWN_MS;
  lastSyncError = reason;
  if (!wasExceeded) {
    console.log(
      `[Firebase Firestore] Quota limit reached for free tier database. Pausing cloud calls; local persistence is 100% active.`
    );
  }
}

export function isQuotaBlocked(): boolean {
  if (!quotaExceeded) return false;
  if (Date.now() > quotaExceededCooldownUntil) {
    quotaExceeded = false;
    return false;
  }
  return true;
}

const PRIMARY_FIRESTORE_CONFIG: FirebaseConfigShape = {
  projectId: 'deep-freedom-8szp9',
  apiKey: 'AIzaSyCzP6rv9WIneoF9OUDTRppATOsCLOS-vvQ',
  appId: '1:676316244483:web:bc8f3491e953b884c9fc36',
  authDomain: 'deep-freedom-8szp9.firebaseapp.com',
  firestoreDatabaseId: 'ai-studio-remixmdiaindoor2-b21786e5-9cc2-4541-8854-9ca7fb6c84ba',
};

/**
 * Retrieve Firebase credentials from environment variables or primary Firestore configuration
 */
export function getFirebaseConfig(): FirebaseConfigShape | null {
  // 1. Try individual env variables if explicitly set to a custom Firestore project
  if (process.env.FIREBASE_PROJECT_ID && process.env.FIREBASE_API_KEY) {
    return {
      projectId: process.env.FIREBASE_PROJECT_ID,
      apiKey: process.env.FIREBASE_API_KEY,
      appId: process.env.FIREBASE_APP_ID || PRIMARY_FIRESTORE_CONFIG.appId,
      authDomain: process.env.FIREBASE_AUTH_DOMAIN || `${process.env.FIREBASE_PROJECT_ID}.firebaseapp.com`,
      firestoreDatabaseId:
        process.env.FIRESTORE_DATABASE_ID || PRIMARY_FIRESTORE_CONFIG.firestoreDatabaseId,
    };
  }

  // 2. Always return the persistent Firestore database configuration (deep-freedom-8szp9)
  return PRIMARY_FIRESTORE_CONFIG;
}

export function getFirestoreDb(): Firestore | null {
  if (firestoreInstance) {
    return firestoreInstance;
  }

  try {
    const config = getFirebaseConfig();
    if (!config) {
      console.warn('[Firebase] No Firebase credentials found in file or environment variables.');
      return null;
    }

    const appName = 'indoor-media-firestore-server';
    const existingApp = getApps().find((a) => a.name === appName);
    const app = existingApp
      ? existingApp
      : initializeApp(
          {
            projectId: config.projectId,
            apiKey: config.apiKey,
            appId: config.appId,
            authDomain: config.authDomain,
          },
          appName
        );

    const dbId =
      config.firestoreDatabaseId ||
      'ai-studio-remixmdiaindoor2-b21786e5-9cc2-4541-8854-9ca7fb6c84ba';
    firestoreInstance = dbId
      ? getFirestore(app, dbId)
      : getFirestore(app);

    console.log(`[Firebase Firestore] Connected to project: ${config.projectId} (${dbId || 'default'})`);
    return firestoreInstance;
  } catch (err: any) {
    console.error('[Firebase Firestore] Failed to initialize Firestore:', err?.message || err);
    lastSyncError = err?.message || 'Initialization failed';
    return null;
  }
}

/**
 * Enable live two-way sync after server boot completes
 */
export function enableFirestoreSync() {
  isSyncEnabled = true;
  console.log('[Firebase Firestore] Live synchronization is now ACTIVE.');
}

export const FIRESTORE_DOCUMENT_ID =
  process.env.FIRESTORE_DOCUMENT_ID || 'indoor_media_cloudflare_db';

/**
 * Load database snapshot from Firebase Firestore with explicit status
 */
export async function loadDatabaseFromFirestore(): Promise<FirestoreLoadResult> {
  if (isQuotaBlocked()) {
    return {
      status: 'quota_exceeded',
      error: 'Firestore daily free tier quota reached. Seamlessly using local database.',
    };
  }

  const db = getFirestoreDb();
  if (!db) {
    return { status: 'unconfigured' };
  }

  try {
    const targetDoc = doc(db, 'app_data', FIRESTORE_DOCUMENT_ID);
    const snap = await Promise.race([
      getDoc(targetDoc),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Firestore read timeout after 5s')), 5000)
      ),
    ]);

    if (!snap.exists()) {
      console.log(`[Firebase Firestore] Document app_data/${FIRESTORE_DOCUMENT_ID} does not exist yet (first initialization).`);
      return { status: 'not_found' };
    }

    const docData = snap.data();
    if (!docData || !docData.data) {
      return { status: 'not_found' };
    }

    const parsed = JSON.parse(docData.data);
    lastSyncTimestamp = docData.updated_at || new Date().toISOString();
    console.log(`[Firebase Firestore] Successfully retrieved data snapshot! Companies: ${parsed.companies?.length || 0}, Players: ${parsed.players?.length || 0}, Users: ${parsed.users?.length || 0}`);
    return { status: 'found', data: parsed };
  } catch (err: any) {
    const msg = err?.message || String(err);
    if (isQuotaExceededError(err)) {
      markQuotaExceeded(msg);
      return { status: 'quota_exceeded', error: msg };
    }
    console.warn('[Firebase Firestore] Cloud read skipped (using local database):', msg);
    lastSyncError = msg;
    return { status: 'error', error: msg };
  }
}

let writeQueuePromise: Promise<boolean> = Promise.resolve(true);
let syncWriteSeq = 0;
let lastCompletedWriteSeq = 0;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timeout after ${ms}ms`)), ms)
    ),
  ]);
}

async function performFirestoreWrite(sanitized: any, seq: number): Promise<boolean> {
  if (isQuotaBlocked()) {
    return false;
  }

  // If a newer write was already completed or queued behind us, skip redundant stale write
  if (seq < syncWriteSeq || seq <= lastCompletedWriteSeq) {
    return true;
  }

  const db = getFirestoreDb();
  if (!db) return false;

  try {
    const targetDoc = doc(db, 'app_data', FIRESTORE_DOCUMENT_ID);
    const serialized = JSON.stringify(sanitized);
    if (serialized === lastSyncedPayloadHash) {
      lastCompletedWriteSeq = Math.max(lastCompletedWriteSeq, seq);
      return true;
    }
    const now = new Date().toISOString();

    await withTimeout(
      setDoc(targetDoc, {
        version: 1,
        updated_at: now,
        stats: {
          companies: sanitized.companies?.length || 0,
          company_stores: sanitized.company_stores?.length || 0,
          players: sanitized.players?.length || 0,
          users: sanitized.users?.length || 0,
          playlists: sanitized.playlists?.length || 0,
          media: sanitized.media?.length || 0,
        },
        data: serialized,
      }),
      4500,
      'Firestore write'
    );

    lastSyncedPayloadHash = serialized;
    lastCompletedWriteSeq = Math.max(lastCompletedWriteSeq, seq);
    lastSyncTimestamp = now;
    lastSyncError = null;
    console.log(`[Firebase Firestore] Database synced successfully at ${now} (Companies: ${sanitized.companies?.length || 0}, Stores: ${sanitized.company_stores?.length || 0})`);
    return true;
  } catch (err: any) {
    const errMsg = err?.message || String(err);
    if (isQuotaExceededError(err)) {
      markQuotaExceeded(errMsg);
      return false;
    }
    console.warn('[Firebase Firestore] Cloud sync skipped (local persistence remains active):', errMsg);
    lastSyncError = errMsg;
    return false;
  }
}

/**
 * Save database snapshot directly to Firebase Firestore (serialized & cancels stale queued syncs)
 */
export async function saveDatabaseToFirestoreNow(data: any): Promise<boolean> {
  if (isQuotaBlocked()) {
    return false;
  }

  const db = getFirestoreDb();
  if (!db) return false;

  // Safety validation: verify minimum database structure to prevent accidental empty overwrites
  if (
    !data ||
    !Array.isArray(data.users) ||
    !data.users.some((u: any) => u.role === 'admin') ||
    !Array.isArray(data.companies) ||
    data.companies.length === 0
  ) {
    console.error('[Firebase Firestore] ABORTED save to Firestore: data is invalid, missing admin user, or has 0 companies!');
    return false;
  }

  // Cancel any older pending debounced sync so it cannot overwrite this newer snapshot
  if (syncDebounceTimer) {
    clearTimeout(syncDebounceTimer);
    syncDebounceTimer = null;
  }
  pendingDataToSync = null;

  const sanitized = JSON.parse(JSON.stringify(data));
  const seq = ++syncWriteSeq;

  const nextWrite = writeQueuePromise
    .catch(() => false)
    .then(async () => {
      isSyncing = true;
      try {
        return await performFirestoreWrite(sanitized, seq);
      } finally {
        isSyncing = false;
      }
    });

  writeQueuePromise = nextWrite;
  return await nextWrite;
}

/**
 * Queue debounced background sync to Firestore
 */
export function queueFirestoreSync(data: any) {
  if (!isSyncEnabled) {
    console.log('[Firebase Firestore] Sync is paused during initial startup.');
    return;
  }

  pendingDataToSync = data;

  if (syncDebounceTimer) {
    clearTimeout(syncDebounceTimer);
  }

  syncDebounceTimer = setTimeout(async () => {
    syncDebounceTimer = null;
    if (!pendingDataToSync) return;

    const toSave = pendingDataToSync;
    pendingDataToSync = null;

    await saveDatabaseToFirestoreNow(toSave);

    // If new data arrived while saving, trigger another sync
    if (pendingDataToSync && isSyncEnabled) {
      queueFirestoreSync(pendingDataToSync);
    }
  }, 15000);
}

export async function flushFirestoreSyncIfPending(): Promise<boolean> {
  if (pendingDataToSync) {
    const toSave = pendingDataToSync;
    return await saveDatabaseToFirestoreNow(toSave);
  }
  if (isSyncing) {
    return await writeQueuePromise.catch(() => false);
  }
  return true;
}

export function getFirestoreSyncStatus() {
  const isConfigured = !!getFirestoreDb();
  return {
    configured: isConfigured,
    provider: 'Firebase Firestore',
    lastSyncTimestamp,
    lastSyncError,
    isSyncing,
    isSyncEnabled,
    quotaExceeded: isQuotaBlocked(),
    quotaResetNotice:
      'A quota gratuita de leituras diárias do Firestore atingiu o limite e será reiniciada no próximo ciclo diário. O sistema continua 100% ativo via banco local e cache.',
    quotaUpgradeUrl:
      'https://console.firebase.google.com/project/deep-freedom-8szp9/firestore/databases/ai-studio-remixmdiaindoor2-b21786e5-9cc2-4541-8854-9ca7fb6c84ba/data?openUpgradeDialog=true',
  };
}

function sanitizeDocKey(filename: string): string {
  return filename.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
}

/**
 * Backup uploaded media binary in Firestore chunks (up to 15 MB) so files survive container redeployments
 */
export async function saveMediaBinaryToFirestore(
  filename: string,
  mimeType: string,
  buffer: Buffer
): Promise<boolean> {
  if (isQuotaBlocked()) return false;
  const db = getFirestoreDb();
  if (!db) return false;

  // Limit Firestore binary chunking to small assets <= 2 MB when Drive/R2 are unavailable (prevents quota burn)
  if (buffer.length > 2 * 1024 * 1024) {
    return false;
  }

  try {
    const base64 = buffer.toString('base64');
    const CHUNK_LEN = 700000; // ~700 KB per Firestore doc (well under 1 MB limit)
    const totalChunks = Math.ceil(base64.length / CHUNK_LEN);
    const key = sanitizeDocKey(filename);
    const now = new Date().toISOString();

    for (let i = 0; i < totalChunks; i++) {
      const chunkStr = base64.slice(i * CHUNK_LEN, (i + 1) * CHUNK_LEN);
      await setDoc(doc(db, 'app_data', `mbin_${key}_${i}`), {
        version: 1,
        updated_at: now,
        data: chunkStr,
      });
    }

    await setDoc(doc(db, 'app_data', `mmeta_${key}`), {
      version: 1,
      updated_at: now,
      data: JSON.stringify({
        filename,
        mimeType,
        size: buffer.length,
        totalChunks,
      }),
    });

    return true;
  } catch (err: any) {
    if (isQuotaExceededError(err)) {
      markQuotaExceeded(err?.message || 'Quota exceeded');
    }
    return false;
  }
}

/**
 * Restore uploaded media binary from Firestore chunks if missing from local /uploads after a deploy
 */
export async function loadMediaBinaryFromFirestore(filename: string): Promise<Buffer | null> {
  if (isQuotaBlocked()) return null;
  const db = getFirestoreDb();
  if (!db) return null;

  try {
    const key = sanitizeDocKey(filename);
    const metaSnap = await getDoc(doc(db, 'app_data', `mmeta_${key}`));
    if (!metaSnap.exists()) return null;

    const metaRaw = metaSnap.data()?.data;
    if (!metaRaw) return null;
    const meta = JSON.parse(metaRaw);
    const totalChunks = Number(meta.totalChunks || 0);
    if (totalChunks <= 0) return null;

    const parts: string[] = [];
    for (let i = 0; i < totalChunks; i++) {
      const chunkSnap = await getDoc(doc(db, 'app_data', `mbin_${key}_${i}`));
      if (!chunkSnap.exists()) return null;
      parts.push(chunkSnap.data()?.data || '');
    }

    return Buffer.from(parts.join(''), 'base64');
  } catch (err: any) {
    if (isQuotaExceededError(err)) {
      markQuotaExceeded(err?.message || 'Quota exceeded');
    }
    return null;
  }
}

/**
 * Permanently delete media binary and metadata from Firestore cloud chunks
 */
export async function deleteMediaBinaryFromFirestore(keyOrId: string): Promise<boolean> {
  if (isQuotaBlocked()) return false;
  const db = getFirestoreDb();
  if (!db || !keyOrId) return false;

  try {
    const key = sanitizeDocKey(keyOrId.replace(/^idb:/, '').replace(/^\/uploads\//, ''));
    if (!key) return false;

    const metaRef = doc(db, 'app_data', `mmeta_${key}`);
    const metaSnap = await getDoc(metaRef);
    let totalChunks = 20;

    if (metaSnap.exists()) {
      try {
        const meta = JSON.parse(metaSnap.data()?.data || '{}');
        if (meta.totalChunks) totalChunks = Number(meta.totalChunks);
      } catch {}
      await deleteDoc(metaRef);
    }

    for (let i = 0; i < totalChunks; i++) {
      try {
        await deleteDoc(doc(db, 'app_data', `mbin_${key}_${i}`));
      } catch {}
    }

    return true;
  } catch (err: any) {
    if (isQuotaExceededError(err)) {
      markQuotaExceeded(err?.message || 'Quota exceeded');
    }
    return false;
  }
}


