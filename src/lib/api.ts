import { Role, User, Company, CompanyStore, Plan, Player, Operator, Playlist, Media, RssFeed, RssPreset, RssArticle, CallPhrase, PlayerCall, AdminStats, CompanyStats, WeatherData, MediaIntegrityAuditReport, TransitionEffect, ProofOfPlaySummary, ProofOfPlayLog, R2Settings } from '../types';
import { handleClientFallbackRequest } from './clientFirestoreFallback';
import { getCachedToken as getInMemoryDriveToken, isRealOAuthToken } from './googleDrive';

const TOKEN_KEY = 'indoor_media_token';

// Support decoupled Static Site deployment pointing to a remote backend service
// Support decoupled Static Site deployment pointing to a remote backend service
export const API_BASE_URL: string = (
  (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, '') || '/api'
);

// Detect purely static JAMstack deployments (e.g. Cloudflare Pages *.pages.dev, Firebase Hosting, Netlify without backend)
const isExplicitStaticHost =
  typeof window !== 'undefined' &&
  !import.meta.env.VITE_API_BASE_URL &&
  (window.location.hostname.endsWith('.pages.dev') ||
   window.location.hostname.endsWith('.web.app') ||
   window.location.hostname.endsWith('.firebaseapp.com') ||
   window.location.hostname.endsWith('.netlify.app'));

let decoupledStaticUntil = 0;

function isUsingDecoupledFallback(): boolean {
  if (isExplicitStaticHost) return true;
  return Date.now() < decoupledStaticUntil;
}

function activateTemporaryFallback(durationMs = 15000) {
  if (!isExplicitStaticHost) {
    decoupledStaticUntil = Date.now() + durationMs;
  }
}

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token: string | null) {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

export async function clearAppCachesAndReload(): Promise<void> {
  try {
    if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations().catch(() => []);
      await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
    }
  } catch {}
  try {
    if (typeof window !== 'undefined' && 'caches' in window) {
      const keys = await caches.keys().catch(() => []);
      await Promise.all(keys.map((k) => caches.delete(k).catch(() => false)));
    }
  } catch {}
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (
        k &&
        (k.startsWith('indoor_player_offline_data_') ||
          k === 'indoor_media_cloudflare_cache' ||
          k === 'indoor_cached_rss_headlines' ||
          k.startsWith('indoor_rss_articles_'))
      ) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => localStorage.removeItem(k));
  } catch {}
  if (typeof window !== 'undefined') {
    window.location.reload();
  }
}

async function request<T>(endpoint: string, options: RequestInit = {}, retryAttempt = 0): Promise<T> {
  const pathOnly = endpoint.split('?')[0];
  const isLoginRequest = pathOnly === '/auth/login';
  const isAuthEndpoint = pathOnly.startsWith('/auth/');
  const token = isLoginRequest ? null : getStoredToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    Pragma: 'no-cache',
    Expires: '0',
    ...(options.headers as Record<string, string>),
  };

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  if (endpoint.includes('/drive/') || endpoint.includes('/upload') || endpoint.includes('/company/media')) {
    const driveToken = getInMemoryDriveToken();
    if (driveToken && isRealOAuthToken(driveToken)) {
      headers['X-Drive-Access-Token'] = driveToken;
    }
  }

  if (!isLoginRequest) {
    try {
      const cachedRaw = localStorage.getItem('indoor_cached_session');
      if (cachedRaw) {
        const parsed = JSON.parse(cachedRaw);
        if (parsed?.user?.id) {
          headers['X-Session-User-Id'] = String(parsed.user.id);
        }
        if (parsed?.user?.email) {
          headers['X-Session-User-Email'] = String(parsed.user.email);
        }
      }
    } catch {}
  }

  // Always prefer backend server for R2 and system management routes; only route to fallback while static/cooldown is active
  if (isUsingDecoupledFallback() && !endpoint.startsWith('/r2/')) {
    return (await handleClientFallbackRequest(endpoint, options, token)) as T;
  }

  let response: Response | null = null;
  let contentType = '';
  let data: any = null;
  let parseFailed = false;

  const isUploadEndpoint = endpoint.includes('/upload') || endpoint.includes('/drive/sync') || endpoint.includes('/drive/scan');
  const isSlowEndpoint =
    isUploadEndpoint ||
    endpoint.includes('/r2/') ||
    endpoint.includes('/drive/') ||
    endpoint.includes('/sync') ||
    endpoint.includes('/integrity');
  const timeoutMs = isUploadEndpoint ? 180000 : isSlowEndpoint ? 90000 : isAuthEndpoint ? 65000 : 25000;
  const controller = new AbortController();
  const timeoutTimer = setTimeout(() => controller.abort(), timeoutMs);
  let networkError: any = null;

  try {
    response = await fetch(`${API_BASE_URL}${endpoint}`, {
      cache: 'no-store',
      ...options,
      headers,
      signal: options.signal || controller.signal,
    });
    clearTimeout(timeoutTimer);
    contentType = (response.headers.get('content-type') || '').toLowerCase();

    // Retry transient cold-start gateway responses (502/503/504) once on login before failing/falling back
    if (
      isLoginRequest &&
      !isExplicitStaticHost &&
      retryAttempt < 1 &&
      (response.status === 502 || response.status === 503 || response.status === 504)
    ) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      return await request<T>(endpoint, options, retryAttempt + 1);
    }

    // If server returned HTML (e.g. index.html SPA rewrite on static host or transient 502 proxy page)
    if (contentType.includes('text/html')) {
      if (isUploadEndpoint && !isExplicitStaticHost) {
        throw new Error('Servidor indisponível no momento para receber uploads.');
      }
      // On real server hosts, only use brief fallback cooldown for transient 5xx HTML proxy pages
      activateTemporaryFallback(response.status >= 500 ? 5000 : 15000);
      return (await handleClientFallbackRequest(endpoint, options, token)) as T;
    }

    try {
      data = await response.json();
    } catch {
      parseFailed = true;
      data = {};
    }
  } catch (err: any) {
    clearTimeout(timeoutTimer);
    networkError = err;
    parseFailed = true;
  }

  if (response && !response.ok) {
    if (response.status === 401) {
      if (!data?.driveAuthRequired && !endpoint.includes('/drive/')) {
        localStorage.removeItem(TOKEN_KEY);
      }
      const errObj: any = new Error(data?.error || 'Sua sessão expirou. Por favor, faça login novamente para continuar.');
      errObj.status = 401;
      errObj.driveAuthRequired = Boolean(data?.driveAuthRequired);
      throw errObj;
    }
    // Static hosts (e.g. Cloudflare Pages, Firebase Hosting, Nginx) return 404, 405 (Method Not Allowed on POST/PUT/DELETE) or 501 for /api/*
    if ((response.status === 404 || response.status === 405 || response.status === 501) && !isUploadEndpoint) {
      if (
        isExplicitStaticHost ||
        response.status === 405 ||
        response.status === 501 ||
        !contentType.includes('application/json')
      ) {
        activateTemporaryFallback(15000);
      }
      return (await handleClientFallbackRequest(endpoint, options, token)) as T;
    }
    throw new Error(data?.error || data?.message || `Erro no servidor (${response.status}): Falha ao processar a requisição.`);
  }

  if (!response || parseFailed) {
    // On login network hiccup (not user/timeout abort), retry once quickly if server was waking up
    if (isLoginRequest && !isExplicitStaticHost && retryAttempt < 1 && networkError?.name !== 'AbortError') {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return await request<T>(endpoint, options, retryAttempt + 1);
    }
    if (isUploadEndpoint || (!isExplicitStaticHost && !isUsingDecoupledFallback())) {
      const msg =
        networkError?.name === 'AbortError'
          ? 'Tempo limite excedido durante a operação. Tente novamente.'
          : networkError?.message || 'Erro de comunicação com o servidor.';
      throw new Error(msg);
    }
    activateTemporaryFallback(10000);
    return (await handleClientFallbackRequest(endpoint, options, token)) as T;
  }

  // Successful backend JSON response clears any temporary fallback cooldown immediately
  decoupledStaticUntil = 0;
  return data as T;
}

let lastWakeUpPingAt = 0;

function ensureArray<T>(val: any, fallbackKey?: string): T[] {
  if (Array.isArray(val)) return val;
  if (fallbackKey && val && Array.isArray(val[fallbackKey])) return val[fallbackKey];
  return [];
}

export const api = {
  wakeUpServer: () => {
    if (isExplicitStaticHost) return;
    const now = Date.now();
    if (now - lastWakeUpPingAt < 20000) return;
    lastWakeUpPingAt = now;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 55000);
    fetch(`${API_BASE_URL}/health`, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    })
      .catch(() => {})
      .finally(() => clearTimeout(timer));
  },

  // Auth
  login: (credentials: { email?: string; password?: string; playerCode?: string; playerToken?: string; token?: string }) =>
    request<{ token: string; user: User; company?: { id: string; name: string }; player?: Player }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(credentials),
    }),

  getMe: () =>
    request<{ user: User; company?: { id: string; name: string }; player?: Player }>('/auth/me'),

  changePassword: (newPassword: string) =>
    request<{ message: string }>('/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ newPassword }),
    }),

  forgotPassword: (email: string) =>
    request<{ message: string }>('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),

  // Admin
  getAdminStats: () => request<AdminStats>('/admin/stats'),
  getFirestoreStatus: () =>
    request<{
      configured: boolean;
      provider: string;
      lastSyncTimestamp: string | null;
      lastSyncError: string | null;
      isSyncing: boolean;
      quotaExceeded?: boolean;
      quotaResetNotice?: string;
      quotaUpgradeUrl?: string;
    }>('/admin/firestore/status'),
  syncFirestore: () =>
    request<{
      success: boolean;
      status: {
        configured: boolean;
        provider: string;
        lastSyncTimestamp: string | null;
        lastSyncError: string | null;
        isSyncing: boolean;
      };
    }>('/admin/firestore/sync', { method: 'POST' }),
  exportBackup: async () => {
    const token = getStoredToken();
    const res = await fetch(`${API_BASE_URL}/admin/backup/export`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) {
      throw new Error('Falha ao exportar backup.');
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const dateStr = new Date().toISOString().split('T')[0];
    a.href = url;
    a.download = `indoor_media_backup_${dateStr}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  },
  importBackup: (backup: any) =>
    request<{ success: boolean; message: string }>('/admin/backup/import', {
      method: 'POST',
      body: JSON.stringify({ backup }),
    }),
  getCompanies: () =>
    request<Company[]>('/admin/companies').then((r) => ensureArray<Company>(r, 'companies')),
  impersonateCompany: (companyId: string) =>
    request<{ token: string; user: User; company: { id: string; name: string } }>(
      `/admin/companies/${companyId}/impersonate`,
      { method: 'POST' }
    ),
  createCompany: (data: Partial<Company> & { password?: string }) =>
    request<Company>('/admin/companies', { method: 'POST', body: JSON.stringify(data) }),
  updateCompany: (id: string, data: Partial<Company>) =>
    request<Company>(`/admin/companies/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  toggleCompanyStatus: (id: string) =>
    request<{ message: string; status: 'active' | 'inactive' }>(`/admin/companies/${id}/toggle-status`, {
      method: 'POST',
    }),
  resetCompanyPassword: (id: string, newPassword?: string) =>
    request<{ message: string }>(`/admin/companies/${id}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ newPassword }),
    }),
  deleteCompany: (id: string) =>
    request<{ message: string }>(`/admin/companies/${id}`, { method: 'DELETE' }),
  getAdminCompanyStores: (companyId: string) =>
    request<CompanyStore[]>(`/admin/companies/${companyId}/stores`).then((r) => ensureArray<CompanyStore>(r, 'stores')),
  createAdminCompanyStore: (companyId: string, data: Partial<CompanyStore>) =>
    request<CompanyStore>(`/admin/companies/${companyId}/stores`, { method: 'POST', body: JSON.stringify(data) }),
  updateAdminCompanyStore: (storeId: string, data: Partial<CompanyStore>) =>
    request<CompanyStore>(`/admin/stores/${storeId}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteAdminCompanyStore: (storeId: string) =>
    request<{ message: string }>(`/admin/stores/${storeId}`, { method: 'DELETE' }),

  getPlans: () =>
    request<Plan[]>('/admin/plans').then((r) => ensureArray<Plan>(r, 'plans')),
  createPlan: (data: Partial<Plan>) =>
    request<Plan>('/admin/plans', { method: 'POST', body: JSON.stringify(data) }),
  updatePlan: (id: string, data: Partial<Plan>) =>
    request<Plan>(`/admin/plans/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  togglePlanStatus: (id: string) =>
    request<{ message: string; active: boolean }>(`/admin/plans/${id}/toggle-status`, { method: 'POST' }),
  deletePlan: (id: string) =>
    request<{ message: string }>(`/admin/plans/${id}`, { method: 'DELETE' }),

  seedDemoData: () =>
    request<{
      message: string;
      companiesCount: number;
      operatorsCount: number;
      playersCount: number;
      demoClients: Array<{
        id: string;
        name: string;
        segment: string;
        companyEmail: string;
        operatorEmail: string;
        playerCode: string;
        playerCodeSecondary?: string;
      }>;
    }>('/auth/seed-demo-data', { method: 'POST' }),

  // Company
  getCompanyStats: () => request<CompanyStats>('/company/stats'),
  getCompanyStores: () =>
    request<CompanyStore[]>('/company/stores').then((r) => ensureArray<CompanyStore>(r, 'stores')),
  createCompanyStore: (data: Partial<CompanyStore>) =>
    request<CompanyStore>('/company/stores', { method: 'POST', body: JSON.stringify(data) }),
  updateCompanyStore: (id: string, data: Partial<CompanyStore>) =>
    request<CompanyStore>(`/company/stores/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteCompanyStore: (id: string) =>
    request<{ message: string }>(`/company/stores/${id}`, { method: 'DELETE' }),
  updateCompanyDriveFolder: (data: { drive_folder_id?: string; drive_folder_url?: string }) =>
    request<{ success: boolean; company: Company }>('/company/drive-folder', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  getCompanyPlayers: () =>
    request<Player[]>('/company/players').then((r) => ensureArray<Player>(r, 'players')),
  createCompanyPlayer: (data: Partial<Player> & { password?: string }) =>
    request<Player>('/company/players', { method: 'POST', body: JSON.stringify(data) }),
  updateCompanyPlayer: (id: string, data: Partial<Player>) =>
    request<Player>(`/company/players/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  togglePlayerStatus: (id: string) =>
    request<{ message: string; status: 'active' | 'inactive' }>(`/company/players/${id}/toggle-status`, {
      method: 'POST',
    }),
  resetPlayerPassword: (id: string, newPassword?: string) =>
    request<{ message: string }>(`/company/players/${id}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ newPassword }),
    }),
  deleteCompanyPlayer: (id: string) =>
    request<{ message: string }>(`/company/players/${id}`, { method: 'DELETE' }),
  regeneratePlayerToken: (id: string) =>
    request<{ message: string; access_token: string; player: Player }>(`/company/players/${id}/regenerate-token`, {
      method: 'POST',
    }),
  // Sugestão 5: Colocar player em descanso ou acordar remotamente
  togglePlayerSleep: (id: string) =>
    request<{ status: string; is_sleeping: boolean; message: string }>(`/company/players/${id}/toggle-sleep`, {
      method: 'POST',
    }),

  getCompanyOperators: () =>
    request<Operator[]>('/company/operators').then((r) => ensureArray<Operator>(r, 'operators')),
  createCompanyOperator: (data: Partial<Operator> & { password?: string }) =>
    request<Operator>('/company/operators', { method: 'POST', body: JSON.stringify(data) }),
  updateCompanyOperator: (id: string, data: Partial<Operator> & { password?: string }) =>
    request<Operator>(`/company/operators/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  toggleOperatorStatus: (id: string) =>
    request<{ message: string; active: boolean }>(`/company/operators/${id}/toggle-status`, { method: 'POST' }),
  resetOperatorPassword: (id: string, newPassword?: string) =>
    request<{ message: string }>(`/company/operators/${id}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ newPassword }),
    }),
  deleteCompanyOperator: (id: string) =>
    request<{ message: string }>(`/company/operators/${id}`, { method: 'DELETE' }),

  getCompanyPlaylists: () =>
    request<Playlist[]>('/company/playlists').then((r) => ensureArray<Playlist>(r, 'playlists')),
  createCompanyPlaylist: (data: Partial<Playlist> & { restartPlayers?: boolean }) =>
    request<Playlist>('/company/playlists', { method: 'POST', body: JSON.stringify(data) }),
  updateCompanyPlaylist: (id: string, data: Partial<Playlist> & { restartPlayers?: boolean }) =>
    request<Playlist>(`/company/playlists/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  togglePlaylistStatus: (id: string) =>
    request<{ message: string; active: boolean }>(`/company/playlists/${id}/toggle-status`, { method: 'POST' }),
  deleteCompanyPlaylist: (id: string) =>
    request<{ message: string }>(`/company/playlists/${id}`, { method: 'DELETE' }),
  addWeatherToPlaylist: (params: { playlist_id?: string; duration?: number }) =>
    request<{ message: string; playlist: Playlist; item: any }>('/company/weather/add-to-playlist', {
      method: 'POST',
      body: JSON.stringify(params),
    }),
  addRssToPlaylist: (params: { playlist_id?: string; rss_url: string; name?: string; duration?: number }) =>
    request<{ message: string; playlist: Playlist; item: any }>('/company/rss/add-to-playlist', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  getCompanyMedia: () =>
    request<Media[]>('/company/media').then((r) => ensureArray<Media>(r, 'media')),
  checkMediaIntegrity: (driveAccessToken?: string) =>
    request<MediaIntegrityAuditReport>('/company/media/check-integrity', {
      method: 'POST',
      body: JSON.stringify({ driveAccessToken }),
    }),
  getMediaIntegrityStatus: () => request<MediaIntegrityAuditReport>('/company/media/integrity-status'),
  checkAdminMediaIntegrity: (params?: { companyId?: string; driveAccessToken?: string }) =>
    request<MediaIntegrityAuditReport>('/admin/media/check-integrity', {
      method: 'POST',
      body: JSON.stringify(params || {}),
    }),
  getAdminMediaIntegrityStatus: (companyId?: string) =>
    request<MediaIntegrityAuditReport>(`/admin/media/integrity-status${companyId ? `?companyId=${companyId}` : ''}`),
  uploadFile: (fileData: string, filename: string, mimeType?: string) =>
    request<{ url: string; filename: string; originalName: string; size: number; mimeType: string }>('/upload', {
      method: 'POST',
      body: JSON.stringify({ fileData, filename, mimeType }),
    }),
  uploadCompanyMedia: (data: Partial<Media> & { addToAllPlaylists?: boolean }) =>
    request<Media & { addToAllPlaylists?: boolean; playlistsUpdatedCount?: number }>('/company/media', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateCompanyMedia: (id: string, data: Partial<Media>) =>
    request<Media>(`/company/media/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteCompanyMedia: (id: string) =>
    request<{
      message: string;
      deletedId?: string;
      deletedFromDrive?: boolean;
      queuedDriveDelete?: boolean;
      driveIds?: string[];
    }>(`/company/media/${id}`, { method: 'DELETE' }),
  addMediaToAllPlaylists: (
    mediaId: string,
    params?: { duration?: number; restartPlayers?: boolean; forceDuplicate?: boolean }
  ) =>
    request<{
      message: string;
      updatedCount: number;
      alreadyContainedCount: number;
      totalPlaylists: number;
      playlists: Playlist[];
    }>(`/company/media/${mediaId}/add-to-all-playlists`, {
      method: 'POST',
      body: JSON.stringify(params || {}),
    }),

  getCompanyRss: () =>
    request<RssFeed[]>('/company/rss').then((r) => ensureArray<RssFeed>(r, 'feeds')),
  getRssPresets: () =>
    request<RssPreset[]>('/company/rss/presets').then((r) => ensureArray<RssPreset>(r, 'presets')),
  loadDefaultRssFeeds: () =>
    request<{ message: string; feeds: RssFeed[] }>('/company/rss/load-defaults', { method: 'POST' }),
  createCompanyRss: (data: Partial<RssFeed>) =>
    request<RssFeed>('/company/rss', { method: 'POST', body: JSON.stringify(data) }),
  updateCompanyRss: (id: string, data: Partial<RssFeed>) =>
    request<RssFeed>(`/company/rss/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  toggleRssStatus: (id: string) =>
    request<{ message: string; active: boolean }>(`/company/rss/${id}/toggle-status`, { method: 'POST' }),
  deleteCompanyRss: (id: string) =>
    request<{ message: string }>(`/company/rss/${id}`, { method: 'DELETE' }),

  fetchRssHeadlines: (url: string) =>
    request<{ items: string[] }>(`/rss/proxy?url=${encodeURIComponent(url)}`),

  fetchRssArticles: (url: string) =>
    request<{ items: string[]; articles: RssArticle[]; feedTitle?: string }>(
      `/rss/proxy?url=${encodeURIComponent(url)}`
    ),

  // Operator
  getOperatorDashboard: () =>
    request<{
      players: Array<
        Pick<Player, 'id' | 'name' | 'code' | 'location' | 'orientation'> & {
          store_id?: string | null;
          store_name?: string;
          is_online: boolean;
          last_seen: string;
          expected_interval_seconds?: number;
          heartbeat_timeout_seconds?: number;
        }
      >;
      phrases: CallPhrase[];
      operator_store?: { id: string; name: string; code?: string } | null;
      expected_interval_seconds?: number;
      heartbeat_timeout_seconds?: number;
      server_time?: string;
    }>('/operator/dashboard').then((res) => ({
      ...res,
      players: ensureArray(res?.players),
      phrases: ensureArray(res?.phrases),
    })),
  getOperatorPhrases: () =>
    request<CallPhrase[]>('/operator/phrases').then((r) => ensureArray<CallPhrase>(r, 'phrases')),
  createOperatorPhrase: (phrase: string) =>
    request<CallPhrase>('/operator/phrases', { method: 'POST', body: JSON.stringify({ phrase }) }),
  updateOperatorPhrase: (id: string, data: { phrase?: string; active?: boolean }) =>
    request<CallPhrase>(`/operator/phrases/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteOperatorPhrase: (id: string) =>
    request<{ message: string }>(`/operator/phrases/${id}`, { method: 'DELETE' }),

  triggerCall: (data: {
    playerId: string;
    phrase: string;
    phraseId?: string;
    duration?: number;
    isPriority?: boolean;
    is_priority?: boolean;
  }) =>
    request<{ message: string; call: PlayerCall; delivered: boolean }>('/operator/call', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // Weather with Forecast
  getWeather: (city?: string) =>
    request<{
      status: string;
      city: string;
      temp: number;
      apparentTemp?: number;
      humidity?: number;
      windSpeed?: number;
      weatherCode: number;
      text: string;
      forecast?: Array<{
        date: string;
        dayName: string;
        max: number;
        min: number;
        weatherCode: number;
        text: string;
        rainProb?: number;
      }>;
      isFallback?: boolean;
    }>(`/weather?city=${encodeURIComponent(city || 'São Paulo')}`),

  // Player
  getCurrentPlayer: (code?: string, token?: string) => {
    const params = new URLSearchParams();
    if (code) params.append('code', code);
    if (token) params.append('token', token);
    const qs = params.toString();
    return request<{
      player: Pick<Player, 'id' | 'name' | 'code' | 'access_token' | 'location' | 'orientation'> & {
        transition_effect?: TransitionEffect;
        master_volume?: number;
        master_muted?: boolean;
        eco_mode_enabled?: boolean;
        eco_sleep_start?: string;
        eco_sleep_end?: string;
        eco_screen_type?: 'black' | 'clock' | 'dimmed';
        is_sleeping?: boolean;
      };
      company: { id: string; name: string };
      playlist: {
        id: string;
        name: string;
        weather_city?: string;
        transition_effect?: TransitionEffect;
        transition_duration?: number;
        custom_ticker_enabled?: boolean;
        custom_ticker_text?: string;
        custom_ticker_bg_color?: string;
        custom_ticker_speed?: number;
      } | null;
      weatherCity?: string;
      items: Array<{
        id: string;
        media_id: string;
        position: number;
        duration: number;
        name: string;
        type: 'image' | 'video' | 'rss' | 'weather_clock';
        file_url: string;
        schedule_enabled?: boolean;
        schedule_days?: number[];
        schedule_start_time?: string;
        schedule_end_time?: string;
        schedule_start_date?: string;
        schedule_end_date?: string;
        volume?: number;
        is_muted?: boolean;
      }>;
      rssFeeds: RssFeed[];
    }>(qs ? `/player/current?${qs}` : '/player/current');
  },

  // Sugestão 6: Prova de Exibição & Analytics
  recordProofOfPlay: (data: {
    player_id: string;
    media_id: string;
    playlist_id?: string;
    duration_seconds: number;
    media_name?: string;
    media_type?: string;
  }) =>
    request<{ status: string; logId: string }>('/player/proof-of-play', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  getProofOfPlaySummary: (params?: { playerId?: string; mediaId?: string; days?: number | string; companyId?: string }) => {
    const query = new URLSearchParams();
    if (params?.companyId) query.append('company_id', params.companyId);
    if (params?.playerId) query.append('playerId', params.playerId);
    if (params?.mediaId) query.append('mediaId', params.mediaId);
    if (params?.days !== undefined) query.append('days', String(params.days));
    const qs = query.toString();
    return request<{ summary: ProofOfPlaySummary; logsCount: number }>(
      `/company/proof-of-play${qs ? `?${qs}` : ''}`
    );
  },

  sendHeartbeat: (playerId: string, code?: string, token?: string) =>
    request<{ status: string }>('/player/heartbeat', {
      method: 'POST',
      body: JSON.stringify({ playerId, code, token }),
    }),

  sendPlayerOffline: (playerId: string, code?: string, token?: string) =>
    request<{ status: string }>('/player/offline', {
      method: 'POST',
      body: JSON.stringify({ playerId, code, token }),
    }),

  getActiveCall: (playerId?: string, code?: string, token?: string, companyId?: string) => {
    const params = new URLSearchParams();
    if (playerId) params.append('playerId', playerId);
    if (code) params.append('code', code);
    if (token) params.append('token', token);
    if (companyId) params.append('companyId', companyId);
    return request<{
      activeCall: PlayerCall | null;
      pendingRestart?: any;
      reloadPlaylist?: boolean;
    }>(`/player/active-call?${params.toString()}`);
  },

  restartPlayer: (params?: {
    playerId?: string;
    playlistId?: string;
    companyId?: string;
    fullReload?: boolean;
    reason?: string;
  }) =>
    request<{
      status: string;
      deliveredCount: number;
      targetPlayerCount: number;
      message: string;
    }>('/player/restart', {
      method: 'POST',
      body: JSON.stringify(params || {}),
    }),

  // Google Drive & SubClients
  getDriveSettings: () => request<{ status: string; settings: any }>('/drive/settings'),
  updateDriveSettings: (data: any) =>
    request<{ status: string; settings: any }>('/drive/settings', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  testDriveConnection: () =>
    request<{
      status: string;
      connected: boolean;
      account_email?: string;
      account_name?: string;
      account_photo?: string;
      storageQuota?: any;
      message?: string;
      error?: string;
    }>('/drive/test-connection', {
      method: 'POST',
    }),

  // Cloudflare R2 Object Storage
  getR2Settings: () =>
    request<{
      status: string;
      settings: R2Settings & { has_secret: boolean; is_configured: boolean };
    }>('/r2/settings'),

  updateR2Settings: (data: Partial<R2Settings>) =>
    request<{
      status: string;
      settings: R2Settings & { is_configured: boolean };
      testResult?: any;
    }>('/r2/settings', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  testR2Connection: (data?: Partial<R2Settings>) =>
    request<{
      success: boolean;
      message: string;
      details?: any;
    }>('/r2/test', {
      method: 'POST',
      body: JSON.stringify(data || {}),
    }),

  syncLocalMediaToR2: () =>
    request<{
      status: string;
      syncedCount: number;
      errorsCount: number;
      errors: string[];
    }>('/r2/sync-local-media', {
      method: 'POST',
    }),

  cleanupOrphanR2Media: () =>
    request<{
      status: string;
      message: string;
      totalInR2: number;
      orphansFound: number;
      deletedCount: number;
      freedBytes: number;
      deletedKeys: string[];
    }>('/r2/cleanup-orphans', {
      method: 'POST',
    }),
  ensureDriveClientFoldersServer: (params: { clientName: string; customRootName?: string; clientDriveToken?: string }) =>
    request<{
      status: string;
      structure: any;
    }>('/drive/ensure-folders', {
      method: 'POST',
      body: JSON.stringify(params),
    }),
  uploadDriveDocumentServer: (params: {
    fileData: string;
    fileName: string;
    mimeType: string;
    folderId: string;
    companyId?: string;
    title?: string;
    description?: string;
    category?: string;
    clientDriveToken?: string;
  }) =>
    request<{
      status: string;
      document: any;
      driveResult?: any;
      message?: string;
    }>('/drive/upload-document', {
      method: 'POST',
      body: JSON.stringify(params),
    }),
  listDriveFolderFilesServer: (folderId: string, clientDriveToken?: string) => {
    const query = clientDriveToken ? `?token=${encodeURIComponent(clientDriveToken)}` : '';
    return request<{ status: string; files: any[] }>(`/drive/folder-files/${folderId}${query}`);
  },
  deleteDriveFileServer: (fileId: string, clientDriveToken?: string) =>
    request<{ status: string; message: string }>('/drive/delete-file', {
      method: 'POST',
      body: JSON.stringify({ fileId, clientDriveToken }),
    }),
  verifyDriveFileServer: (fileId: string, clientDriveToken?: string) => {
    const query = clientDriveToken ? `?token=${encodeURIComponent(clientDriveToken)}` : '';
    return request<{
      accessible: boolean;
      status: string;
      name?: string;
      size?: number;
      message: string;
    }>(`/drive/verify-file/${fileId}${query}`);
  },
  scanAndImportDriveMedia: (companyId?: string) =>
    request<{
      status: string;
      totalImported: number;
      deletedFromDriveCount?: number;
      importedItems: any[];
      message: string;
      error?: string;
    }>('/drive/scan-and-import', {
      method: 'POST',
      body: JSON.stringify({ companyId }),
    }),
  syncAppMediaToDrive: (companyId?: string, clientDriveToken?: string, batchSize = 4) =>
    request<{
      status: string;
      syncedCount: number;
      skippedCount: number;
      deletedFromDriveCount?: number;
      remainingCount?: number;
      hasMore?: boolean;
      pendingBrowserCount: number;
      pendingBrowserMedia: Array<{
        id: string;
        company_id: string;
        name: string;
        type: string;
        file_url: string;
        local_url?: string;
        unique_code?: string;
        mime_type?: string;
        photosFolderId?: string;
        clientName?: string;
      }>;
      syncedItems: any[];
      errors: string[];
      message: string;
      error?: string;
      driveAuthRequired?: boolean;
    }>('/drive/sync-app-media', {
      method: 'POST',
      body: JSON.stringify({ companyId, clientDriveToken, batchSize }),
    }),
  uploadCompanyMediaToDriveServer: (data: {
    fileData?: string;
    uploadedFilename?: string;
    filename: string;
    mimeType: string;
    name?: string;
    duration?: number;
    companyId?: string;
    clientDriveToken?: string;
    addToAllPlaylists?: boolean;
  }) => {
    const rawToken = data.clientDriveToken || getInMemoryDriveToken() || undefined;

    const storedDriveToken =
      rawToken && isRealOAuthToken(rawToken)
        ? rawToken
        : undefined;

    return request<{
      status: string;
      media: any;
      savedToDrive: boolean;
      driveAccount?: string;
      addToAllPlaylists?: boolean;
      playlistsUpdatedCount?: number;
      message: string;
    }>('/company/media/upload-to-drive', {
      method: 'POST',
      body: JSON.stringify({ ...data, clientDriveToken: storedDriveToken }),
    });
  },

  uploadCompanyMediaFileChunked: async (params: {
    file: File;
    name?: string;
    duration?: number;
    companyId?: string;
    clientDriveToken?: string;
    addToAllPlaylists?: boolean;
    onProgress?: (percent: number) => void;
  }) => {
    const { file, name, duration, companyId, clientDriveToken, addToAllPlaylists, onProgress } = params;
    const CHUNK_SIZE = 1536 * 1024; // 1.5 MB raw (~2 MB base64) per chunk
    const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));
    const uploadId = `${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;

    const blobToBase64 = (blob: Blob): Promise<string> =>
      new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(new Error('Falha ao ler arquivo do dispositivo.'));
        reader.readAsDataURL(blob);
      });

    let uploadedFilename = '';
    let preUploadedMeta: {
      skipDuplicateProcessing: boolean;
      url?: string;
      localUrl?: string;
      r2Url?: string;
      driveFileId?: string;
      driveViewUrl?: string;
      duration?: number;
      size?: number;
      filename?: string;
    } | undefined;

    for (let i = 0; i < totalChunks; i++) {
      const start = i * CHUNK_SIZE;
      const end = Math.min(file.size, start + CHUNK_SIZE);
      const slice = file.slice(start, end);
      const chunkData = await blobToBase64(slice);

      let res: {
        status: string;
        filename: string;
        url?: string;
        localUrl?: string;
        r2Url?: string;
        driveFileId?: string;
        driveViewUrl?: string;
        duration?: number;
        size?: number;
      } | null = null;

      let lastChunkErr: any = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          res = await request<typeof res extends null ? never : any>('/upload/chunk', {
            method: 'POST',
            body: JSON.stringify({
              uploadId,
              chunkIndex: i,
              totalChunks,
              chunkData,
              filename: file.name,
              mimeType: file.type || 'application/octet-stream',
            }),
          });
          lastChunkErr = null;
          break;
        } catch (err: any) {
          lastChunkErr = err;
          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
          }
        }
      }

      if (lastChunkErr || !res) {
        throw lastChunkErr || new Error(`Falha ao enviar parte ${i + 1} de ${totalChunks} do arquivo.`);
      }

      uploadedFilename = res.filename;
      if (res.status === 'completed') {
        preUploadedMeta = {
          skipDuplicateProcessing: true,
          url: res.url,
          localUrl: res.localUrl,
          r2Url: res.r2Url,
          driveFileId: res.driveFileId,
          driveViewUrl: res.driveViewUrl,
          duration: res.duration,
          size: res.size,
          filename: res.filename,
        };
      }
      if (onProgress) {
        onProgress(Math.min(92, Math.round(((i + 1) / totalChunks) * 90)));
      }
    }

    const rawToken = clientDriveToken || getInMemoryDriveToken() || undefined;

    const storedDriveToken =
      rawToken && isRealOAuthToken(rawToken)
        ? rawToken
        : undefined;

    const finalRes = await request<{
      status: string;
      media: any;
      savedToDrive: boolean;
      driveAccount?: string;
      message: string;
    }>('/company/media/upload-to-drive', {
      method: 'POST',
      body: JSON.stringify({
        uploadedFilename,
        filename: file.name,
        mimeType: file.type || 'application/octet-stream',
        name: name || file.name,
        duration,
        companyId,
        clientDriveToken: storedDriveToken,
        addToAllPlaylists,
        preUploadedMeta,
      }),
    });

    if (onProgress) {
      onProgress(100);
    }
    return finalRes;
  },

  getSubClients: (companyId?: string) => {
    const query = companyId ? `?companyId=${encodeURIComponent(companyId)}` : '';
    return request<{ status: string; subClients: any[] }>(`/sub-clients${query}`);
  },

  getCompanySubClients: (companyId: string) =>
    request<{ status: string; subClients: any[] }>(`/companies/${companyId}/sub-clients`),

  createSubClient: (companyId: string, data: any) =>
    request<{ status: string; subClient: any }>(`/companies/${companyId}/sub-clients`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  updateSubClient: (id: string, data: any) =>
    request<{ status: string; subClient: any }>(`/sub-clients/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  deleteSubClient: (id: string) =>
    request<{ status: string; message: string }>(`/sub-clients/${id}`, {
      method: 'DELETE',
    }),

  getDriveDocuments: (params?: { companyId?: string; subClientId?: string; category?: string }) => {
    const q = new URLSearchParams();
    if (params?.companyId) q.append('companyId', params.companyId);
    if (params?.subClientId) q.append('subClientId', params.subClientId);
    if (params?.category) q.append('category', params.category);
    return request<{ status: string; documents: any[] }>(`/drive/documents?${q.toString()}`);
  },

  createDriveDocument: (data: any) =>
    request<{ status: string; document: any }>('/drive/documents', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  updateDriveDocument: (id: string, data: any) =>
    request<{ status: string; document: any }>(`/drive/documents/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  deleteDriveDocument: (id: string) =>
    request<{ status: string; message: string }>(`/drive/documents/${id}`, {
      method: 'DELETE',
    }),
};
