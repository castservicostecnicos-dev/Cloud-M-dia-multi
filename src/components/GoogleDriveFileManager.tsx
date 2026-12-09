import React, { useState, useEffect } from 'react';
import {
  Folder,
  FileText,
  Camera,
  UploadCloud,
  ExternalLink,
  RefreshCw,
  Search,
  Plus,
  Edit2,
  Trash2,
  Copy,
  Check,
  Building2,
  ChevronRight,
  ChevronDown,
  Sparkles,
  Download,
  LogOut,
  X,
  AlertCircle,
  HelpCircle,
  ShieldCheck,
  Key,
} from 'lucide-react';
import { api } from '../lib/api';
import { Company, DriveDocument, DriveCategory, DriveSettings } from '../types';
import {
  initAuth,
  requestGoogleLogin,
  logoutGoogle,
  ensureClientFolders,
  uploadFileToDrive,
  deleteDriveFile,
  getCachedToken,
  setCachedAccessToken,
  hasActiveSession,
  setManualDriveToken,
  setCustomOAuthClientId,
} from '../lib/googleDrive';
import { getIndexedDbMedia } from '../lib/indexedDbMedia';

interface GoogleDriveFileManagerProps {
  companies: Company[];
  currentCompanyId?: string;
  isDevAdmin?: boolean;
  showToast: (type: 'success' | 'error' | 'info', message: string) => void;
}

export const GoogleDriveFileManager: React.FC<GoogleDriveFileManagerProps> = ({
  companies,
  currentCompanyId,
  isDevAdmin = false,
  showToast,
}) => {
  // Google Drive Auth & Settings State
  const [driveSettings, setDriveSettings] = useState<DriveSettings>({
    connected: false,
    root_folder_name: 'MÍDIA INDOOR - ARQUIVOS DO SISTEMA',
  });
  const [isConnectingDrive, setIsConnectingDrive] = useState(false);
  const [hasTokenInMemory, setHasTokenInMemory] = useState(() => hasActiveSession());

  // Selected Company / Client Filter
  const [selectedCompanyId, setSelectedCompanyId] = useState<string>(
    currentCompanyId || 'all'
  );

  // Data State
  const [documents, setDocuments] = useState<DriveDocument[]>([]);
  const [loading, setLoading] = useState(true);

  // Filter & Search
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');

  // Upload Modal State
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [filePreview, setFilePreview] = useState<string | null>(null);
  const [uploadTargetCompanyId, setUploadTargetCompanyId] = useState<string>(
    currentCompanyId || companies[0]?.id || ''
  );
  const [uploadCategory, setUploadCategory] = useState<DriveCategory>('photo');
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadDescription, setUploadDescription] = useState('');
  const [isUploading, setIsUploading] = useState(false);

  // Document Edit Modal
  const [editDocModalOpen, setEditDocModalOpen] = useState(false);
  const [editingDoc, setEditingDoc] = useState<DriveDocument | null>(null);
  const [docEditForm, setDocEditForm] = useState<{
    title: string;
    description: string;
    category: DriveCategory;
    status: 'draft' | 'approved' | 'in_progress' | 'completed';
    company_id: string;
  }>({
    title: '',
    description: '',
    category: 'photo',
    status: 'completed',
    company_id: '',
  });

  // Hierarchy Sync State
  const [isSyncingHierarchy, setIsSyncingHierarchy] = useState(false);
  const [isScanningDrive, setIsScanningDrive] = useState(false);

  // Copied code feedback
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  // Confirmation Modal
  const [confirmData, setConfirmData] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    action: () => void;
  }>({
    isOpen: false,
    title: '',
    message: '',
    action: () => {},
  });

  // Tree View Expand / Collapse
  const [treeExpanded, setTreeExpanded] = useState(true);
  const [renderHelpModalOpen, setRenderHelpModalOpen] = useState(false);

  // Unauthorized Domain & Manual Token Modal States
  const [unauthorizedDomainModalOpen, setUnauthorizedDomainModalOpen] = useState(false);
  const [tokenModalOpen, setTokenModalOpen] = useState(false);
  const [manualTokenInput, setManualTokenInput] = useState('');
  const [customClientIdInput, setCustomClientIdInput] = useState('');
  const [isValidatingManualToken, setIsValidatingManualToken] = useState(false);
  const [copiedDomain, setCopiedDomain] = useState(false);

  // Load Settings & Documents
  const loadData = async () => {
    try {
      setLoading(true);
      const [settingsRes, docsRes] = await Promise.all([
        api.getDriveSettings().catch(() => ({ status: 'ok', settings: driveSettings })),
        api.getDriveDocuments({
          companyId: !isDevAdmin && currentCompanyId ? currentCompanyId : undefined,
        }).catch(() => ({ status: 'ok', documents: [] })),
      ]);

      if (settingsRes.settings) {
        const srv = settingsRes.settings;
        const cleanSettings: DriveSettings = {
          ...srv,
          connected: Boolean(srv.connected),
          root_folder_name: srv.root_folder_name || 'MÍDIA INDOOR - ARQUIVOS DO SISTEMA',
        };
        setDriveSettings(cleanSettings);
        if (cleanSettings.client_id) {
          setCustomOAuthClientId(cleanSettings.client_id);
          setCustomClientIdInput(cleanSettings.client_id);
        }

        if (
          cleanSettings.access_token &&
          (!cleanSettings.token_expiry || Date.now() < cleanSettings.token_expiry) &&
          !getCachedToken()
        ) {
          setCachedAccessToken(cleanSettings.access_token, cleanSettings.token_expiry);
        }
        setHasTokenInMemory(hasActiveSession());
      }
      if (docsRes.documents) {
        setDocuments(docsRes.documents);
      }
      setHasTokenInMemory(hasActiveSession());
    } catch (err: any) {
      console.error('Error loading Drive manager data:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();

    // Listen for Firebase Auth / OAuth callbacks
    const unsubscribe = initAuth(
      (user, token) => {
        setHasTokenInMemory(true);
        const updated = {
          connected: true,
          account_email: user.email || undefined,
          account_name: user.displayName || user.email || 'Conta Google',
          account_photo: user.photoURL || undefined,
          access_token: token,
          token_expiry: Date.now() + 3500 * 1000,
        };
        setDriveSettings((prev) => ({ ...prev, ...updated }));
        api.updateDriveSettings(updated).catch(() => {});
      },
      () => {
        setHasTokenInMemory(hasActiveSession());
        setIsConnectingDrive(false);
      }
    );
    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [currentCompanyId]);

  // Handle Google Login / Account Selection
  const handleConnectGoogleDrive = async (): Promise<string | null> => {
    try {
      setIsConnectingDrive(true);
      const res = await requestGoogleLogin();
      if (!res) {
        // User closed the popup, cancel without error
        return null;
      }
      if (res.accessToken && res.user) {
        setHasTokenInMemory(true);
        const updated = {
          connected: true,
          account_email: res.user.email || undefined,
          account_name: res.user.displayName || undefined,
          account_photo: res.user.photoURL || undefined,
          access_token: res.accessToken,
          token_expiry: Date.now() + 3500 * 1000,
        };
        setDriveSettings((prev) => ({ ...prev, ...updated }));
        await api.updateDriveSettings(updated).catch(() => {});
        showToast('success', `Conta Google vinculada com sucesso: ${res.user.email}!`);
        return res.accessToken;
      }
      return null;
    } catch (err: any) {
      if (err?.code === 'auth/unauthorized-domain' || err?.message?.includes('unauthorized-domain')) {
        setUnauthorizedDomainModalOpen(true);
        showToast('error', 'Domínio não autorizado no Firebase Auth. Adicione o domínio ou use o Token de Acesso.');
      } else if (err?.code !== 'auth/popup-closed-by-user' && !err?.message?.includes('popup-closed-by-user')) {
        showToast('error', err.message || 'Falha ao conectar conta Google.');
      }
      return null;
    } finally {
      setIsConnectingDrive(false);
    }
  };

  const [isTestingServerConn, setIsTestingServerConn] = useState(false);

  // Handle Save Manual Token (Supports Access Token, Refresh Token, or Service Account JSON)
  const handleSaveManualToken = async () => {
    const cleanInput = manualTokenInput.trim();
    if (!cleanInput) {
      showToast('error', 'Cole um token de acesso, refresh token ou JSON de Conta de Serviço.');
      return;
    }

    try {
      setIsValidatingManualToken(true);

      // 1. Check if user pasted a Service Account JSON
      if (cleanInput.startsWith('{') && (cleanInput.includes('"client_email"') || cleanInput.includes('"private_key"'))) {
        try {
          const saParsed = JSON.parse(cleanInput);
          const updated: Partial<DriveSettings> = {
            connected: true,
            account_email: saParsed.client_email || undefined,
            account_name: 'Conta de Serviço Google Cloud',
            service_account_json: cleanInput,
          };
          setDriveSettings((prev) => ({ ...prev, ...updated }));
          await api.updateDriveSettings(updated);

          // Test connection
          const testRes = await api.testDriveConnection();
          if (testRes.connected) {
            setHasTokenInMemory(true);
            showToast('success', `Conta de Serviço conectada com sucesso no servidor (${testRes.account_email})!`);
            setTokenModalOpen(false);
            setUnauthorizedDomainModalOpen(false);
            setManualTokenInput('');
            loadData();
            return;
          } else {
            showToast('error', testRes.error || 'Falha ao validar Conta de Serviço no Google Drive.');
            return;
          }
        } catch (jsonErr: any) {
          showToast('error', 'JSON de Conta de Serviço inválido.');
          return;
        }
      }

      // 2. Check if user pasted a Refresh Token (starts with 1// or similar)
      if (cleanInput.startsWith('1//')) {
        const updated: Partial<DriveSettings> = {
          connected: true,
          account_email: driveSettings.account_email || undefined,
          account_name: driveSettings.account_name || 'Conta Google Conectada',
          refresh_token: cleanInput,
        };
        setDriveSettings((prev) => ({ ...prev, ...updated }));
        await api.updateDriveSettings(updated);

        // Test connection
        const testRes = await api.testDriveConnection();
        if (testRes.connected) {
          setHasTokenInMemory(true);
          showToast('success', `Refresh Token conectado no servidor com sucesso${testRes.account_email ? ` para ${testRes.account_email}` : ''}!`);
          setTokenModalOpen(false);
          setUnauthorizedDomainModalOpen(false);
          setManualTokenInput('');
          loadData();
          return;
        } else {
          showToast('error', testRes.error || 'Falha ao renovar token com o Refresh Token fornecido.');
          return;
        }
      }

      // 3. Otherwise treat as an Access Token (OAuth Token)
      const res = await setManualDriveToken(cleanInput);
      if (res.accessToken) {
        setHasTokenInMemory(true);
        const updated: Partial<DriveSettings> = {
          connected: true,
          account_email: res.user.email || undefined,
          account_name: res.user.displayName || res.user.email || 'Conta Google',
          account_photo: res.user.photoURL || undefined,
          access_token: res.accessToken,
          token_expiry: Date.now() + 3500 * 1000,
        };
        setDriveSettings((prev) => ({ ...prev, ...updated }));
        await api.updateDriveSettings(updated);
        showToast('success', `Google Drive conectado com sucesso${res.user.email ? `: ${res.user.email}` : ''}!`);
        setTokenModalOpen(false);
        setUnauthorizedDomainModalOpen(false);
        setManualTokenInput('');

        // Automatically sync folders on drive
        await handleSyncAllClientFolders(res.accessToken);
      }
    } catch (err: any) {
      showToast('error', err.message || 'Token inválido ou expirado.');
    } finally {
      setIsValidatingManualToken(false);
    }
  };

  // Test Server Google Drive Connection
  const handleTestServerConnection = async () => {
    try {
      setIsTestingServerConn(true);
      const res = await api.testDriveConnection();
      if (res.connected) {
        showToast('success', res.message || `Conexão do servidor com Google Drive está ativa para ${res.account_email}!`);
        setDriveSettings((prev) => ({
          ...prev,
          connected: true,
          account_email: res.account_email || prev.account_email,
          account_name: res.account_name || prev.account_name,
        }));
      } else {
        showToast('error', res.error || 'Servidor não conseguiu conectar ao Google Drive.');
      }
    } catch (err: any) {
      showToast('error', err.message || 'Falha ao testar conexão do servidor.');
    } finally {
      setIsTestingServerConn(false);
    }
  };

  const handleConnectAndSync = async () => {
    const token = await handleConnectGoogleDrive();
    if (token) {
      await handleSyncAllClientFolders(token);
    }
  };

  const handleDisconnectDrive = () => {
    setConfirmData({
      isOpen: true,
      title: 'Desconectar Google Drive',
      message:
        'Deseja desconectar a conta do Google Drive atual? Você poderá reconectar ou escolher outra conta a qualquer momento.',
      action: async () => {
        logoutGoogle();
        setHasTokenInMemory(false);
        const updated: Partial<DriveSettings> = {
          connected: false,
          account_email: undefined,
          account_name: undefined,
          account_photo: undefined,
        };
        setDriveSettings((prev) => ({ ...prev, ...updated }));
        await api.updateDriveSettings(updated);
        showToast('info', 'Conta do Google Drive desconectada.');
        setConfirmData((p) => ({ ...p, isOpen: false }));
      },
    });
  };

  const ensureValidDriveSyncToken = async (explicitToken?: string): Promise<{ proceed: boolean; token?: string }> => {
    let token = explicitToken || getCachedToken();
    if (token) return { proceed: true, token };

    const connCheck = await api.testDriveConnection().catch(() => null);
    if (connCheck?.connected) {
      return { proceed: true, token: undefined };
    }

    const newToken = await handleConnectGoogleDrive();
    if (newToken) {
      return { proceed: true, token: newToken };
    }

    setHasTokenInMemory(false);
    setTokenModalOpen(true);
    showToast('error', 'Sessão do Google Drive expirada. Conecte sua conta Google ou informe um token válido para sincronizar.');
    return { proceed: false };
  };

  const pushAppAndIndexedDbMediaToDrive = async (token?: string, companyFilterId?: string) => {
    let totalPushed = 0;
    let totalDeletedFromDrive = 0;
    const syncErrors: string[] = [];
    const rescuedIds = new Set<string>();
    let batchRound = 0;
    let hasMore = true;

    while (hasMore && batchRound < 25) {
      batchRound++;
      const syncAppRes = await api.syncAppMediaToDrive(companyFilterId, token || undefined, 4);
      totalPushed += syncAppRes.syncedCount || 0;
      totalDeletedFromDrive += syncAppRes.deletedFromDriveCount || 0;
      if (Array.isArray(syncAppRes.errors) && syncAppRes.errors.length > 0) {
        syncErrors.push(...syncAppRes.errors);
      }

      if (Array.isArray(syncAppRes.pendingBrowserMedia) && syncAppRes.pendingBrowserMedia.length > 0) {
        for (const pendingItem of syncAppRes.pendingBrowserMedia) {
          if (rescuedIds.has(pendingItem.id)) continue;
          rescuedIds.add(pendingItem.id);
          try {
            const cachedDataUrl = await getIndexedDbMedia(pendingItem);
            if (cachedDataUrl && cachedDataUrl.startsWith('data:') && pendingItem.photosFolderId) {
              const upRes = await api.uploadDriveDocumentServer({
                fileData: cachedDataUrl,
                fileName: `${(pendingItem.name || 'midia').replace(/[^a-zA-Z0-9_-]/g, '_')}.${pendingItem.type === 'video' ? 'mp4' : 'jpg'}`,
                mimeType: pendingItem.mime_type || (pendingItem.type === 'video' ? 'video/mp4' : 'image/jpeg'),
                folderId: pendingItem.photosFolderId,
                companyId: pendingItem.company_id,
                title: pendingItem.name,
                category: 'photo',
                clientDriveToken: token || undefined,
              });
              if (upRes?.driveResult?.id) {
                await api.updateCompanyMedia(pendingItem.id, {
                  file_url: `/api/drive/stream/${upRes.driveResult.id}`,
                  drive_file_id: upRes.driveResult.id,
                  drive_folder_id: pendingItem.photosFolderId,
                  drive_view_url: upRes.driveResult.webViewLink || upRes.document?.drive_view_url,
                  drive_download_url: upRes.driveResult.webContentLink || upRes.document?.drive_download_url,
                  unique_code: upRes.document?.unique_code || pendingItem.unique_code,
                  source: 'drive',
                }).catch(() => {});
                totalPushed++;
              }
            }
          } catch {}
        }
      }

      hasMore = Boolean(syncAppRes.hasMore);
      if (hasMore) {
        showToast(
          'info',
          `Enviando arquivos para o Google Drive... (${totalPushed} salvo(s), restam ${syncAppRes.remainingCount || 'alguns'})`
        );
      }
    }

    return { totalPushed, totalDeletedFromDrive, syncErrors };
  };

  // Sync / Ensure folders on Google Drive for all Clients (Empresas)
  const handleSyncAllClientFolders = async (explicitToken?: string) => {
    const auth = await ensureValidDriveSyncToken(explicitToken);
    if (!auth.proceed) return;
    const token = auth.token;

    const clientsToSync = isDevAdmin
      ? companies
      : companies.filter((c) => c.id === currentCompanyId);

    if (clientsToSync.length === 0) {
      showToast('info', 'Nenhum cliente disponível para sincronizar.');
      return;
    }

    try {
      setIsSyncingHierarchy(true);
      showToast(
        'info',
        `Sincronizando pastas e arquivos no Google Drive${driveSettings.account_email ? ` (${driveSettings.account_email})` : ''}...`
      );

      let rootFolderUrl = driveSettings.root_folder_url || '';

      for (const client of clientsToSync) {
        const clientName = client.trade_name || client.legal_name || 'Cliente';
        let structure: any = null;

        if (token && !token.includes('persistent')) {
          try {
            structure = await ensureClientFolders(
              token,
              clientName,
              driveSettings.root_folder_name
            );
          } catch {
            structure = null;
          }
        }

        // Se direto falhar ou sem token direto, usar proxy do servidor
        if (!structure) {
          const serverFolderRes = await api.ensureDriveClientFoldersServer({
            clientName,
            customRootName: driveSettings.root_folder_name,
            clientDriveToken: token || undefined,
          });
          structure = serverFolderRes.structure;
        }

        if (structure?.rootFolder?.webViewLink) {
          rootFolderUrl = structure.rootFolder.webViewLink;
        }

        // Persist folder link in company record if updated
        if (structure?.clientFolder?.id && (!client.drive_folder_id || client.drive_folder_id !== structure.clientFolder.id)) {
          await api.updateCompany(client.id, {
            drive_folder_id: structure.clientFolder.id,
            drive_folder_url: structure.clientFolder.webViewLink,
          }).catch(() => {});
        }
      }

      // Update Drive Settings with root folder info
      const settingsUpdate = {
        connected: true,
        account_email: driveSettings.account_email,
        account_name: driveSettings.account_name,
        root_folder_url: rootFolderUrl,
        last_synced_at: new Date().toISOString(),
      };
      setDriveSettings((prev) => ({ ...prev, ...settingsUpdate }));
      await api.updateDriveSettings(settingsUpdate).catch(() => {});

      // Push any existing app media (disk, Firestore, R2, or browser IndexedDB) to Google Drive "📸 Fotos com Código Único"
      const { totalPushed, totalDeletedFromDrive: deletedPushCount, syncErrors } = await pushAppAndIndexedDbMediaToDrive(
        token,
        isDevAdmin ? undefined : currentCompanyId
      );

      // Automatically scan for files uploaded directly to Drive on PC
      const importRes = await api
        .scanAndImportDriveMedia(isDevAdmin ? undefined : currentCompanyId)
        .catch(() => null);

      const totalImported = importRes?.totalImported || 0;
      const totalDeletedFromDrive = deletedPushCount + (importRes?.deletedFromDriveCount || 0);
      const summaryParts: string[] = [];
      if (totalPushed > 0) summaryParts.push(`${totalPushed} enviado(s) para "📸 Fotos com Código Único"`);
      if (totalImported > 0) summaryParts.push(`${totalImported} mídia(s) importada(s) do Drive`);
      if (totalDeletedFromDrive > 0) summaryParts.push(`${totalDeletedFromDrive} excluída(s) do Google Drive para liberar espaço`);

      if (syncErrors.length > 0 && totalPushed === 0 && totalDeletedFromDrive === 0) {
        showToast('error', `Falha ao sincronizar com o Drive: ${syncErrors[0]}`);
      } else if (summaryParts.length > 0) {
        showToast('success', `${summaryParts.join(', ')}!`);
      } else {
        showToast(
          'success',
          `Pastas organizadas no Google Drive (${driveSettings.account_email || 'Conta Google'})! Todos os arquivos já estão sincronizados.`
        );
      }
      await loadData();
    } catch (err: any) {
      console.warn('Sync notice:', err);
      if (err?.driveAuthRequired || err?.status === 401 || String(err?.message || '').includes('expirada')) {
        setHasTokenInMemory(false);
        setTokenModalOpen(true);
      }
      showToast('error', err?.message || 'Erro ao sincronizar pastas no Drive.');
    } finally {
      setIsSyncingHierarchy(false);
    }
  };

  // Bidirectional Sync: Push app files to Google Drive Fotos folder + Scan and Import files from Drive
  const handleScanAndImportMedia = async () => {
    const auth = await ensureValidDriveSyncToken();
    if (!auth.proceed) return;
    const token = auth.token;

    try {
      setIsScanningDrive(true);
      showToast('info', 'Sincronizando arquivos do aplicativo com o Google Drive...');

      const { totalPushed, totalDeletedFromDrive: deletedPushCount, syncErrors } = await pushAppAndIndexedDbMediaToDrive(
        token,
        isDevAdmin ? undefined : currentCompanyId
      );

      const res = await api.scanAndImportDriveMedia(isDevAdmin ? undefined : currentCompanyId);
      const totalImported = res?.totalImported || 0;
      const totalDeletedFromDrive = deletedPushCount + (res?.deletedFromDriveCount || 0);
      const summaryParts: string[] = [];
      if (totalPushed > 0) summaryParts.push(`${totalPushed} arquivo(s) enviado(s) para o Drive`);
      if (totalImported > 0) summaryParts.push(`${totalImported} importado(s) do Drive`);
      if (totalDeletedFromDrive > 0) summaryParts.push(`${totalDeletedFromDrive} apagado(s) do Google Drive para liberar espaço`);

      if (syncErrors.length > 0 && totalPushed === 0 && totalDeletedFromDrive === 0) {
        showToast('error', `Falha ao sincronizar com o Drive: ${syncErrors[0]}`);
      } else if (summaryParts.length > 0) {
        showToast('success', `${summaryParts.join(', ')}!`);
        await loadData();
      } else if (res?.status === 'ok') {
        showToast('success', res.message);
        await loadData();
      } else {
        showToast('error', res?.error || 'Erro ao sincronizar arquivos do Google Drive.');
      }
    } catch (err: any) {
      if (err?.driveAuthRequired || err?.status === 401 || String(err?.message || '').includes('expirada')) {
        setHasTokenInMemory(false);
        setTokenModalOpen(true);
      }
      showToast('error', err?.message || 'Falha ao sincronizar mídias com o Google Drive.');
    } finally {
      setIsScanningDrive(false);
    }
  };

  // Upload File directly to Google Drive in the respective category folder (with automatic server/cloud fallback)
  const handleUploadToDrive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadFile) {
      showToast('error', 'Selecione um arquivo, foto ou vídeo para enviar.');
      return;
    }

    const targetCompany = companies.find((c) => c.id === uploadTargetCompanyId);
    if (!targetCompany) {
      showToast('error', 'Selecione um cliente válido.');
      return;
    }

    try {
      setIsUploading(true);

      const clientName = targetCompany.trade_name || targetCompany.legal_name || 'Cliente';
      let prefix = 'DOC';
      if (uploadCategory === 'photo' || uploadFile.type.startsWith('image/') || uploadFile.type.startsWith('video/')) {
        prefix = 'FOTO';
      }

      // Generate Unique Code (e.g., FOTO-DRO-3F8E)
      const randHash = Math.random().toString(36).substring(2, 6).toUpperCase();
      const cliCode = targetCompany.trade_name
        ? targetCompany.trade_name.substring(0, 3).toUpperCase().replace(/[^A-Z]/g, 'CLI')
        : 'CLI';
      const uniqueCode = `${prefix}-${cliCode}-${randHash}`;
      const sanitizedFileName = `${uniqueCode}_${uploadFile.name.replace(/\s+/g, '_')}`;

      let token = getCachedToken();
      let uploadedViaDirectDrive = false;

      if (token && !token.includes('persistent')) {
        try {
          // 1. Ensure folder structure on Drive: Root -> [Nome do Cliente] -> [Fotos / Documentos]
          const structure = await ensureClientFolders(
            token,
            clientName,
            driveSettings.root_folder_name
          );

          let targetFolder = structure.categoryFolders.documents;
          if (uploadCategory === 'photo' || uploadFile.type.startsWith('image/') || uploadFile.type.startsWith('video/')) {
            targetFolder = structure.categoryFolders.photos;
          }

          // 2. Upload file directly to Drive
          const uploadRes = await uploadFileToDrive(
            token,
            uploadFile,
            sanitizedFileName,
            targetFolder.id,
            uploadDescription || `Arquivo vinculado ao cliente ${clientName} com código único ${uniqueCode}`
          );

          // 3. Save Document in DB (also registers in company media if photo/video)
          await api.createDriveDocument({
            unique_code: uniqueCode,
            company_id: targetCompany.id,
            category: uploadCategory,
            title: uploadTitle.trim() || uploadFile.name,
            description: uploadDescription.trim(),
            file_name: uploadFile.name,
            file_size: uploadFile.size,
            mime_type: uploadFile.type || 'application/octet-stream',
            drive_file_id: uploadRes.id,
            drive_folder_id: targetFolder.id,
            drive_view_url: uploadRes.webViewLink,
            drive_download_url: uploadRes.webContentLink,
            status: 'completed',
          });

          if (!targetCompany.drive_folder_url) {
            await api.updateCompany(targetCompany.id, {
              drive_folder_id: structure.clientFolder.id,
              drive_folder_url: structure.clientFolder.webViewLink,
            }).catch(() => {});
          }

          uploadedViaDirectDrive = true;
          showToast(
            'success',
            `Arquivo salvo no Google Drive${driveSettings.account_email ? ` (${driveSettings.account_email})` : ''} com sucesso! Código único: ${uniqueCode}`
          );
        } catch (driveErr: any) {
          console.warn('Direct Drive upload skipped, using robust server upload fallback:', driveErr?.message);
        }
      }

      if (!uploadedViaDirectDrive) {
        // Fallback: Upload in chunks to server + Firestore cloud backup + register DriveDocument & Media
        const serverRes = await api.uploadCompanyMediaFileChunked({
          file: uploadFile,
          name: uploadTitle.trim() || uploadFile.name.replace(/\.[^/.]+$/, ''),
          duration: 10,
          companyId: targetCompany.id,
          clientDriveToken: token || undefined,
        });

        const mediaUrl = serverRes?.media?.file_url || '';
        const driveFileId = serverRes?.media?.drive_file_id || `local-${Date.now()}`;

        await api.createDriveDocument({
          unique_code: uniqueCode,
          company_id: targetCompany.id,
          category: uploadCategory,
          title: uploadTitle.trim() || uploadFile.name,
          description: uploadDescription.trim(),
          file_name: uploadFile.name,
          file_size: uploadFile.size,
          mime_type: uploadFile.type || 'application/octet-stream',
          drive_file_id: driveFileId,
          drive_view_url: serverRes?.media?.drive_view_url || mediaUrl,
          drive_download_url: serverRes?.media?.drive_download_url || mediaUrl,
          status: 'completed',
        });

        showToast(
          'success',
          `Arquivo carregado e salvo com sucesso${driveSettings.account_email ? ` (${driveSettings.account_email})` : ''}! Código único: ${uniqueCode}`
        );
      }

      // Reset modal
      setUploadModalOpen(false);
      setUploadFile(null);
      setFilePreview(null);
      setUploadTitle('');
      setUploadDescription('');
      loadData();
    } catch (err: any) {
      console.error('Upload error:', err);
      showToast('error', `Erro ao enviar arquivo: ${err.message}`);
    } finally {
      setIsUploading(false);
    }
  };

  // Edit Document metadata / details
  const handleOpenEditDoc = (doc: DriveDocument) => {
    setEditingDoc(doc);
    setDocEditForm({
      title: doc.title,
      description: doc.description || '',
      category: doc.category,
      status: doc.status,
      company_id: doc.company_id,
    });
    setEditDocModalOpen(true);
  };

  const handleSaveDocEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingDoc) return;

    try {
      await api.updateDriveDocument(editingDoc.id, {
        title: docEditForm.title.trim(),
        description: docEditForm.description.trim(),
        category: docEditForm.category,
        status: docEditForm.status,
        company_id: docEditForm.company_id,
      });

      showToast('success', 'Documento atualizado com sucesso!');
      setEditDocModalOpen(false);
      setEditingDoc(null);
      loadData();
    } catch (err: any) {
      showToast('error', `Erro ao atualizar documento: ${err.message}`);
    }
  };

  // Delete Document (DB + Google Drive)
  const handleDeleteDocument = (doc: DriveDocument) => {
    setConfirmData({
      isOpen: true,
      title: 'Excluir Arquivo / Foto',
      message: `Tem certeza que deseja excluir o item "${doc.title}" (${doc.unique_code})? Ele será removido do sistema e da pasta correspondente no Google Drive.`,
      action: async () => {
        try {
          // Delete from Google Drive if token available
          const token = getCachedToken();
          if (token && doc.drive_file_id) {
            await deleteDriveFile(token, doc.drive_file_id).catch((e) =>
              console.warn('Drive file deletion warning:', e)
            );
          }

          // Delete from DB
          await api.deleteDriveDocument(doc.id);
          showToast('success', `Documento ${doc.unique_code} excluído com sucesso.`);
          setConfirmData((p) => ({ ...p, isOpen: false }));
          loadData();
        } catch (err: any) {
          showToast('error', `Erro ao excluir documento: ${err.message}`);
        }
      },
    });
  };

  // Copy code helper
  const handleCopyCode = (code: string) => {
    navigator.clipboard.writeText(code);
    setCopiedCode(code);
    showToast('info', `Código único copiado: ${code}`);
    setTimeout(() => setCopiedCode(null), 2000);
  };

  // Filtered Documents
  const filteredDocuments = documents.filter((doc) => {
    // Company / Client filter
    if (selectedCompanyId !== 'all' && doc.company_id !== selectedCompanyId) {
      return false;
    }

    // Category filter
    if (selectedCategory !== 'all' && doc.category !== selectedCategory) {
      return false;
    }

    // Search query
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const comp = companies.find((c) => c.id === doc.company_id);
      const matchCode = doc.unique_code?.toLowerCase().includes(q);
      const matchTitle = doc.title?.toLowerCase().includes(q);
      const matchDesc = doc.description?.toLowerCase().includes(q);
      const matchFile = doc.file_name?.toLowerCase().includes(q);
      const matchClient =
        comp?.trade_name?.toLowerCase().includes(q) ||
        comp?.legal_name?.toLowerCase().includes(q);
      if (!matchCode && !matchTitle && !matchDesc && !matchFile && !matchClient) {
        return false;
      }
    }

    return true;
  });

  const activeCompany = companies.find((c) => c.id === selectedCompanyId);
  const totalPhotos = documents.filter((d) => d.category === 'photo').length;
  const totalDocs = documents.filter((d) => d.category === 'document').length;

  return (
    <div className="space-y-6 animate-fade-in text-slate-100">
      {/* ========================================================================= */}
      {/* 1. CABEÇALHO DO GOOGLE DRIVE: CONEXÃO, CONTA E SINCRONIZAÇÃO              */}
      {/* ========================================================================= */}
      <div className="rounded-2xl border border-slate-800 bg-gradient-to-br from-slate-900 via-slate-900/90 to-slate-800 p-6 shadow-xl relative overflow-hidden">
        <div className="absolute top-0 right-0 w-96 h-96 bg-blue-600/5 rounded-full blur-3xl pointer-events-none" />

        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6 relative z-10">
          <div className="flex items-start gap-4">
            <div className="p-3.5 rounded-2xl bg-blue-600/20 text-blue-400 border border-blue-500/30 shrink-0">
              <Folder className="w-8 h-8" />
            </div>
            <div>
              <h2 className="text-xl font-black text-white tracking-tight">
                Google Drive
              </h2>
            </div>
          </div>

          {/* Account Status and Action Buttons */}
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full lg:w-auto shrink-0">
            {driveSettings.connected && driveSettings.account_email ? (
              <div className="col-span-2 sm:col-span-auto flex items-center gap-3 bg-slate-800/80 border border-slate-700/60 p-2 pl-3 rounded-2xl w-full sm:w-auto">
                {driveSettings.account_photo ? (
                  <img
                    src={driveSettings.account_photo}
                    alt="Avatar"
                    referrerPolicy="no-referrer"
                    className="w-8 h-8 rounded-full border border-blue-400/40 object-cover shrink-0"
                  />
                ) : (
                  <div className="w-8 h-8 rounded-full bg-blue-600/30 text-blue-300 flex items-center justify-center font-bold text-xs shrink-0 uppercase">
                    {(driveSettings.account_name || driveSettings.account_email || 'G').slice(0, 2)}
                  </div>
                )}
                <div className="text-left pr-2 flex-1 min-w-0">
                  <div className="text-xs font-bold text-white flex items-center gap-1.5 flex-wrap">
                    <span className={`w-2 h-2 rounded-full shrink-0 ${hasTokenInMemory ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'}`} />
                    <span className="truncate">{driveSettings.account_name || 'Conta Google'}</span>
                    <span className={`px-1.5 py-0.2 rounded text-[9px] font-bold border ml-1 ${hasTokenInMemory ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30' : 'bg-amber-500/20 text-amber-300 border-amber-500/30'}`}>
                      {hasTokenInMemory ? 'CONECTADO' : 'RECONECTAR'}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-300 font-mono truncate">
                    {driveSettings.account_email}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleConnectAndSync}
                  disabled={isConnectingDrive}
                  title="Revalidar autorização ou trocar conta Google"
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-blue-600/20 hover:bg-blue-600/30 text-blue-300 hover:text-white border border-blue-500/30 transition-colors text-xs font-semibold cursor-pointer shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isConnectingDrive ? 'animate-spin' : ''}`} />
                  <span className="hidden sm:inline">{hasTokenInMemory ? 'Trocar' : 'Reconectar'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleDisconnectDrive}
                  title="Desconectar conta Google Drive"
                  className="flex items-center gap-1 px-2 py-1.5 rounded-xl bg-rose-600/15 hover:bg-rose-600/30 text-rose-300 hover:text-white border border-rose-500/30 transition-colors text-xs font-semibold cursor-pointer shrink-0"
                >
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={handleConnectAndSync}
                disabled={isConnectingDrive}
                className="col-span-2 sm:col-span-auto gsi-material-button flex items-center justify-center gap-2.5 px-4 py-2.5 rounded-xl bg-white hover:bg-slate-100 text-slate-800 font-semibold text-xs shadow-lg border border-slate-200 transition-all cursor-pointer disabled:opacity-60"
              >
                <div className="w-4 h-4 shrink-0">
                  <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" style={{ display: 'block' }}>
                    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                    <path fill="none" d="M0 0h48v48H0z" />
                  </svg>
                </div>
                <span className="gsi-material-button-contents">
                  {isConnectingDrive ? 'Conectando...' : 'Sign in with Google'}
                </span>
              </button>
            )}

            {/* Sync Folders on Drive Button */}
            <button
              type="button"
              onClick={() => handleSyncAllClientFolders()}
              disabled={isSyncingHierarchy}
              className="w-full sm:w-auto justify-center flex items-center gap-1.5 px-3 py-2.5 rounded-xl border border-slate-700 hover:border-slate-600 bg-slate-800/80 hover:bg-slate-800 text-slate-200 hover:text-white text-xs font-bold uppercase tracking-wider transition-all cursor-pointer text-center"
            >
              <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${isSyncingHierarchy ? 'animate-spin text-blue-400' : 'text-slate-400'}`} />
              <span className="truncate">Sinc. Pastas</span>
            </button>

            {/* Sync / Import Media files from Drive Button */}
            <button
              type="button"
              onClick={() => handleScanAndImportMedia()}
              disabled={isScanningDrive}
              className="w-full sm:w-auto justify-center flex items-center gap-1.5 px-3 py-2.5 rounded-xl border border-emerald-500/50 hover:border-emerald-500 bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-200 hover:text-white text-xs font-bold uppercase tracking-wider transition-all cursor-pointer text-center"
              title="Varre e importa mídias e fotos que você subiu diretamente no Google Drive pelo PC para ficarem disponíveis no celular e TVs"
            >
              <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${isScanningDrive ? 'animate-spin text-emerald-400' : 'text-emerald-300'}`} />
              <span className="truncate">{isScanningDrive ? 'Importando...' : 'Importar'}</span>
            </button>

            {/* Open Root Folder in Drive */}
            {driveSettings.root_folder_url && (
              <a
                href={driveSettings.root_folder_url}
                target="_blank"
                rel="noreferrer"
                className="w-full sm:w-auto justify-center flex items-center gap-1.5 px-3 py-2.5 rounded-xl border border-blue-500/40 bg-blue-600/10 hover:bg-blue-600/20 text-blue-300 text-xs font-bold uppercase tracking-wider transition-all text-center"
              >
                <span>Pasta Raiz</span>
                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
              </a>
            )}

            {/* Vincular Token Manual Button */}
            <button
              type="button"
              onClick={() => setTokenModalOpen(true)}
              className="w-full sm:w-auto justify-center flex items-center gap-1.5 px-3 py-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 text-xs font-bold uppercase tracking-wider transition-all cursor-pointer text-center"
              title="Vincular Token de Acesso, Refresh Token ou Conta de Serviço do Google Drive"
            >
              <Key className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Token Manual</span>
            </button>

            {/* Testar Conexão do Servidor */}
            <button
              type="button"
              onClick={handleTestServerConnection}
              disabled={isTestingServerConn}
              className="w-full sm:w-auto justify-center flex items-center gap-1.5 px-3 py-2.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 text-xs font-bold uppercase tracking-wider transition-all cursor-pointer text-center"
              title="Testar se o servidor consegue acessar o Google Drive"
            >
              <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${isTestingServerConn ? 'animate-spin text-emerald-400' : ''}`} />
              <span className="truncate">Testar Servidor</span>
            </button>
          </div>
        </div>

        {/* Banner de Ajuda para Erro de Autorização OAuth 2.0 / origin_mismatch / Firebase Auth */}
        {unauthorizedDomainModalOpen && (
          <div className="mt-5 p-4 rounded-2xl bg-amber-950/40 border border-amber-600/40 text-amber-200 text-xs animate-fade-in relative z-10">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <AlertCircle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-2">
                  <div className="font-bold text-amber-300 text-sm">
                    Acesso bloqueado: Erro 400 (origin_mismatch) ou Domínio não autorizado
                  </div>
                  <p className="text-slate-300 leading-relaxed">
                    O Google bloqueou a janela pop-up porque as regras do OAuth 2.0 exigem que a <strong className="text-white">Origem JavaScript</strong> deste app esteja autorizada no Google Cloud Console, <strong className="text-amber-300">OU</strong> você pode vincular sua conta diretamente pelo botão <strong className="text-amber-300">"Token Manual / Servidor"</strong> (dispensa pop-up e funciona imediatamente!).
                  </p>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <span className="text-[11px] text-slate-400 font-semibold">Origem do App (Origin):</span>
                    <code className="px-2 py-0.5 rounded-lg bg-slate-900 border border-slate-700 font-mono text-amber-300 text-[11px]">
                      {typeof window !== 'undefined' ? window.location.origin : ''}
                    </code>
                    <button
                      type="button"
                      onClick={() => {
                        if (typeof window !== 'undefined') {
                          navigator.clipboard.writeText(window.location.origin);
                          setCopiedDomain(true);
                          setTimeout(() => setCopiedDomain(false), 2500);
                        }
                      }}
                      className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      {copiedDomain ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedDomain ? 'Copiado!' : 'Copiar Origem'}</span>
                    </button>
                    <a
                      href="https://console.cloud.google.com/apis/credentials"
                      target="_blank"
                      rel="noreferrer"
                      className="px-2.5 py-1 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 text-blue-300 border border-blue-500/40 text-[11px] font-semibold flex items-center gap-1.5 transition-colors"
                    >
                      <span>Abrir Google Cloud Console (Credenciais &gt; Origens autorizadas)</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                    <button
                      type="button"
                      onClick={() => setTokenModalOpen(true)}
                      className="px-3 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-[11px] flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <Key className="w-3 h-3" />
                      <span>Conectar sem Pop-up (Token do Servidor)</span>
                    </button>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setUnauthorizedDomainModalOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white"
                title="Fechar alerta"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Status Metrics Bar */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mt-6 pt-5 border-t border-slate-800/80 text-xs">
          <div>
            <span className="text-[10px] uppercase font-bold text-slate-400 block tracking-wider">
              Meus Clientes
            </span>
            <span className="text-lg font-extrabold text-white mt-0.5 block">
              {companies.length} empresa(s)
            </span>
          </div>

          <div>
            <span className="text-[10px] uppercase font-bold text-slate-400 block tracking-wider">
              Fotos com Código
            </span>
            <span className="text-lg font-extrabold text-pink-400 mt-0.5 block">
              {totalPhotos} foto(s)
            </span>
          </div>

          <div>
            <span className="text-[10px] uppercase font-bold text-slate-400 block tracking-wider">
              Documentos & Arquivos
            </span>
            <span className="text-lg font-extrabold text-blue-400 mt-0.5 block">
              {totalDocs} arquivo(s)
            </span>
          </div>

          <div>
            <span className="text-[10px] uppercase font-bold text-slate-400 block tracking-wider">
              Status do Drive
            </span>
            <span
              className={`inline-flex items-center gap-1.5 text-xs font-bold mt-1 ${
                hasTokenInMemory
                  ? 'text-emerald-400'
                  : driveSettings.connected
                  ? 'text-amber-400'
                  : 'text-slate-500'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  hasTokenInMemory
                    ? 'bg-emerald-400 animate-pulse'
                    : driveSettings.connected
                    ? 'bg-amber-400'
                    : 'bg-slate-600'
                }`}
              />
              {hasTokenInMemory
                ? 'Sessão Ativa & Pronta'
                : driveSettings.connected
                ? 'Conectado (clique para autorizar envio)'
                : 'Aguardando Login'}
            </span>
          </div>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* 2. ÁRVORE VISUAL DO DRIVE (Root -> [Nome do Cliente] -> Pastas)           */}
      {/* ========================================================================= */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 shadow-lg space-y-3">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => setTreeExpanded(!treeExpanded)}
            className="flex items-center gap-2 text-left font-bold text-sm text-white hover:text-blue-400 transition-colors"
          >
            {treeExpanded ? <ChevronDown className="w-4 h-4 text-slate-400" /> : <ChevronRight className="w-4 h-4 text-slate-400" />}
            <Folder className="w-4 h-4 text-blue-400" />
            <span>Pastas no Google Drive</span>
          </button>
        </div>

        {treeExpanded && (
          <div className="bg-slate-950/60 rounded-xl p-4 border border-slate-800/80 font-mono text-xs text-slate-300 space-y-2">
            {/* Root */}
            <div className="flex items-center gap-2 font-bold text-blue-400">
              <Folder className="w-4 h-4 text-blue-400" />
              <span>📁 {driveSettings.root_folder_name || 'MÍDIA INDOOR - ARQUIVOS DO SISTEMA'}</span>
              <span className="text-[10px] text-slate-500 font-sans font-normal">(Pasta Raiz)</span>
            </div>

            {/* Level 1: Clientes */}
            <div className="pl-6 border-l-2 border-slate-800 ml-2 space-y-3">
              {(isDevAdmin ? companies : companies.filter((c) => c.id === currentCompanyId)).map((client) => {
                const clientDocs = documents.filter((d) => d.company_id === client.id);
                const photoCount = clientDocs.filter((d) => d.category === 'photo').length;
                const docCount = clientDocs.filter((d) => d.category === 'document').length;

                return (
                  <div key={client.id} className="space-y-1.5">
                    <div className="flex items-center justify-between bg-slate-900/80 p-2 rounded-lg border border-slate-800">
                      <div className="flex items-center gap-2 text-white font-semibold">
                        <Building2 className="w-3.5 h-3.5 text-indigo-400" />
                        <span>📁 {client.trade_name || client.legal_name}</span>
                        <span className="text-[11px] text-slate-400 font-sans">
                          ({clientDocs.length} arquivos: {photoCount} fotos, {docCount} docs)
                        </span>
                      </div>
                      {client.drive_folder_url && (
                        <a
                          href={client.drive_folder_url}
                          target="_blank"
                          rel="noreferrer"
                          className="flex items-center gap-1 text-[11px] text-blue-400 hover:text-blue-300 transition-colors font-sans"
                        >
                          <span>Abrir no Drive</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>

                    {/* Subpastas de cada cliente */}
                    <div className="pl-6 border-l-2 border-slate-800/60 ml-2 grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] font-sans">
                      <div className="flex items-center gap-2 p-2 rounded-lg bg-slate-900/40 border border-slate-800/80 text-pink-300">
                        <Camera className="w-3.5 h-3.5 text-pink-400" />
                        <span>📸 Fotos com Código Único ({photoCount})</span>
                      </div>
                      <div className="flex items-center gap-2 p-2 rounded-lg bg-slate-900/40 border border-slate-800/80 text-blue-300">
                        <FileText className="w-3.5 h-3.5 text-blue-400" />
                        <span>📄 Documentos e Arquivos ({docCount})</span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* ========================================================================= */}
      {/* 3. GERENCIADOR DE ARQUIVOS: FILTROS, UPLOAD E LISTAGEM                     */}
      {/* ========================================================================= */}
      <div className="space-y-4">
        {/* Barra de Ações e Filtros */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-slate-900 p-4 rounded-2xl border border-slate-800">
          <div className="flex flex-wrap items-center gap-3 flex-1">
            {/* Seletor de Cliente (se for DEV) */}
            {isDevAdmin && (
              <div className="min-w-[200px]">
                <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                  Filtrar por Cliente
                </label>
                <select
                  value={selectedCompanyId}
                  onChange={(e) => setSelectedCompanyId(e.target.value)}
                  className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="all">Todos os Clientes ({companies.length})</option>
                  {companies.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.trade_name || c.legal_name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Filtro por Categoria */}
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                Categoria de Arquivo
              </label>
              <div className="flex items-center gap-1 bg-slate-800 p-1 rounded-xl border border-slate-700">
                {[
                  { id: 'all', label: 'Todos' },
                  { id: 'photo', label: '📸 Fotos' },
                  { id: 'document', label: '📄 Documentos' },
                ].map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setSelectedCategory(cat.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                      selectedCategory === cat.id
                        ? 'bg-blue-600 text-white shadow-sm'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Busca Instantânea */}
            <div className="flex-1 min-w-[200px]">
              <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                Busca Rápida
              </label>
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  placeholder="Buscar por código (ex: FOTO-DRO-XXXX), título ou cliente..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full bg-slate-800 border border-slate-700 rounded-xl pl-9 pr-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            </div>
          </div>

          {/* Botão Novo Upload */}
          <div className="self-end lg:self-center">
            <button
              type="button"
              onClick={() => {
                setUploadTargetCompanyId(
                  selectedCompanyId !== 'all' ? selectedCompanyId : companies[0]?.id || ''
                );
                setUploadModalOpen(true);
              }}
              className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white text-xs font-bold uppercase tracking-wider shadow-lg shadow-blue-500/20 transition-all cursor-pointer whitespace-nowrap"
            >
              <UploadCloud className="w-4 h-4" />
              <span>Enviar Foto / Arquivo</span>
            </button>
          </div>
        </div>

        {/* Lista de Documentos & Fotos */}
        {loading ? (
          <div className="flex items-center justify-center p-12 bg-slate-900 rounded-2xl border border-slate-800">
            <RefreshCw className="w-6 h-6 text-blue-400 animate-spin mr-3" />
            <span className="text-sm text-slate-400">Carregando arquivos do Google Drive...</span>
          </div>
        ) : filteredDocuments.length === 0 ? (
          <div className="p-12 text-center bg-slate-900 rounded-2xl border border-slate-800">
            <UploadCloud className="w-12 h-12 text-slate-600 mx-auto mb-3" />
            <div className="text-slate-300 font-semibold text-sm">Nenhum arquivo encontrado</div>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredDocuments.map((doc) => {
              const comp = companies.find((c) => c.id === doc.company_id);
              const isPhoto = doc.category === 'photo';

              return (
                <div
                  key={doc.id}
                  className="rounded-2xl border border-slate-800 bg-slate-900 hover:border-slate-700 transition-all p-4 flex flex-col justify-between shadow-sm space-y-3"
                >
                  {/* Top Bar: Unique Code & Category */}
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => handleCopyCode(doc.unique_code)}
                      className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-mono font-bold text-blue-300 border border-slate-700 transition-colors"
                      title="Clique para copiar o código único"
                    >
                      <span>{doc.unique_code}</span>
                      {copiedCode === doc.unique_code ? (
                        <Check className="w-3 h-3 text-emerald-400" />
                      ) : (
                        <Copy className="w-3 h-3 text-slate-400" />
                      )}
                    </button>

                    <span
                      className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${
                        isPhoto
                          ? 'bg-pink-500/20 text-pink-300 border border-pink-500/30'
                          : 'bg-blue-500/20 text-blue-300 border border-blue-500/30'
                      }`}
                    >
                      {isPhoto ? '📸 Foto Única' : '📄 Documento'}
                    </span>
                  </div>

                  {/* Title and Client */}
                  <div>
                    <h4 className="font-bold text-white text-sm line-clamp-1" title={doc.title}>
                      {doc.title}
                    </h4>
                    <div className="text-xs text-slate-400 mt-0.5 flex items-center gap-1">
                      <Building2 className="w-3 h-3 text-slate-500 shrink-0" />
                      <span className="truncate">{comp?.trade_name || comp?.legal_name || 'Cliente'}</span>
                    </div>
                  </div>

                  {/* Description if present */}
                  {doc.description && (
                    <p className="text-xs text-slate-300 bg-slate-950/60 p-2.5 rounded-xl border border-slate-800/80 line-clamp-2">
                      {doc.description}
                    </p>
                  )}

                  {/* Metadata and Drive links */}
                  <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-xs text-slate-400">
                    <div>
                      {doc.file_size && (
                        <span>{(doc.file_size / 1024).toFixed(1)} KB • </span>
                      )}
                      <span>
                        {new Date(doc.created_at).toLocaleDateString('pt-BR', {
                          day: '2-digit',
                          month: '2-digit',
                          year: '2-digit',
                        })}
                      </span>
                    </div>

                    <div className="flex items-center gap-1">
                      {doc.drive_view_url && (
                        <a
                          href={doc.drive_view_url}
                          target="_blank"
                          rel="noreferrer"
                          title="Abrir no Google Drive"
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-blue-600/30 text-slate-300 hover:text-blue-300 border border-slate-700 transition-colors"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}

                      {doc.drive_download_url && (
                        <a
                          href={doc.drive_download_url}
                          download
                          title="Baixar arquivo"
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700 transition-colors"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </a>
                      )}

                      <button
                        type="button"
                        onClick={() => handleOpenEditDoc(doc)}
                        title="Editar detalhes"
                        className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700 transition-colors"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDeleteDocument(doc)}
                        title="Excluir"
                        className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-900/40 text-slate-300 hover:text-rose-300 border border-slate-700 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ========================================================================= */}
      {/* MODAL 1: Upload para Google Drive com Código Único                        */}
      {/* ========================================================================= */}
      {uploadModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-lg p-6 shadow-2xl space-y-5">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <h3 className="text-lg font-bold text-white flex items-center gap-2">
                <UploadCloud className="w-5 h-5 text-blue-400" />
                Upload para o Google Drive
              </h3>
              <button
                type="button"
                onClick={() => setUploadModalOpen(false)}
                className="text-slate-400 hover:text-white transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleUploadToDrive} className="space-y-4">
              {!hasTokenInMemory && (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-blue-950/40 border border-blue-500/40 text-xs text-blue-200">
                  <span>Conecte sua conta Google em 1 clique para enviar direto ao Drive:</span>
                  <button
                    type="button"
                    onClick={handleConnectGoogleDrive}
                    disabled={isConnectingDrive}
                    className="gsi-material-button inline-flex items-center justify-center gap-2 px-3 py-1.5 rounded-lg bg-white hover:bg-slate-100 text-slate-800 font-semibold text-xs shadow border border-slate-200 transition cursor-pointer shrink-0 disabled:opacity-60"
                  >
                    <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 48 48">
                      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                    </svg>
                    <span>{isConnectingDrive ? 'Conectando...' : 'Sign in with Google'}</span>
                  </button>
                </div>
              )}

              {/* Target Company / Client */}
              <div>
                <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1">
                  Cliente Vinculado *
                </label>
                <select
                  required
                  value={uploadTargetCompanyId}
                  onChange={(e) => setUploadTargetCompanyId(e.target.value)}
                  className="w-full bg-slate-800 border border-slate-700 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  {companies.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.trade_name || c.legal_name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Category */}
              <div>
                <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1">
                  Tipo de Arquivo / Pasta de Destino *
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    { id: 'photo', label: '📸 Foto com Código Único' },
                    { id: 'document', label: '📄 Documento / Arquivo Geral' },
                  ].map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setUploadCategory(cat.id as DriveCategory)}
                      className={`px-3 py-2.5 rounded-xl text-xs font-semibold text-left transition-all border ${
                        uploadCategory === cat.id
                          ? 'bg-blue-600/20 border-blue-500 text-blue-300'
                          : 'bg-slate-800/60 border-slate-700 text-slate-400 hover:text-white'
                      }`}
                    >
                      {cat.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Title */}
              <div>
                <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1">
                  Título do Arquivo / Foto *
                </label>
                <input
                  type="text"
                  required
                  placeholder="Ex: Foto do Ponto Comercial / Contrato"
                  value={uploadTitle}
                  onChange={(e) => setUploadTitle(e.target.value)}
                  className="w-full bg-slate-800 border border-slate-700 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              {/* Description */}
              <div>
                <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1">
                  Descrição / Observações (editável a qualquer momento)
                </label>
                <textarea
                  rows={2}
                  placeholder="Observações adicionais ou notas de edição..."
                  value={uploadDescription}
                  onChange={(e) => setUploadDescription(e.target.value)}
                  className="w-full bg-slate-800 border border-slate-700 rounded-xl px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              {/* File Dropzone */}
              <div>
                <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1">
                  Arquivo ou Foto *
                </label>
                <label
                  htmlFor="file-upload-input"
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const file = e.dataTransfer?.files?.[0];
                    if (file) {
                      setUploadFile(file);
                      if (!uploadTitle) {
                        setUploadTitle(file.name.replace(/\.[^/.]+$/, ''));
                      }
                      if (file.type.startsWith('image/')) {
                        setFilePreview(URL.createObjectURL(file));
                      } else {
                        setFilePreview(null);
                      }
                    }
                  }}
                  className="block border-2 border-dashed border-slate-700 hover:border-blue-500 rounded-xl p-4 text-center cursor-pointer transition-colors bg-slate-800/40"
                >
                  <input
                    type="file"
                    id="file-upload-input"
                    accept="image/*,video/*,.jpg,.jpeg,.png,.webp,.gif,.mp4,.webm,.mov,.pdf,.doc,.docx"
                    className="sr-only"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) {
                        setUploadFile(file);
                        if (!uploadTitle) {
                          setUploadTitle(file.name.replace(/\.[^/.]+$/, ''));
                        }
                        if (file.type.startsWith('image/')) {
                          setFilePreview(URL.createObjectURL(file));
                        } else {
                          setFilePreview(null);
                        }
                      }
                    }}
                  />
                  <div>
                    {filePreview ? (
                      <div className="space-y-2">
                        <img
                          src={filePreview}
                          alt="Preview"
                          className="max-h-32 mx-auto rounded-lg object-cover"
                        />
                        <div className="text-xs text-emerald-400 font-medium">
                          {uploadFile?.name} ({(uploadFile!.size / 1024).toFixed(1)} KB)
                        </div>
                      </div>
                    ) : uploadFile ? (
                      <div className="flex items-center justify-center gap-2 text-sm text-emerald-400 font-medium">
                        <FileText className="w-5 h-5" />
                        <span>
                          {uploadFile.name} ({(uploadFile.size / (1024 * 1024)).toFixed(2)} MB)
                        </span>
                      </div>
                    ) : (
                      <div className="space-y-1 text-slate-400">
                        <UploadCloud className="w-8 h-8 mx-auto text-slate-500" />
                        <div className="text-sm font-medium">Clique ou arraste a foto, vídeo ou documento aqui</div>
                        <div className="text-xs text-slate-500">Imagens (JPG, PNG, WebP), Vídeos (MP4, WebM) ou Documentos</div>
                      </div>
                    )}
                  </div>
                </label>
              </div>

              {/* Modal Buttons */}
              <div className="pt-3 flex items-center justify-end gap-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setUploadModalOpen(false)}
                  disabled={isUploading}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-sm font-medium transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isUploading || !uploadFile}
                  className="flex items-center gap-2 px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold shadow-lg shadow-blue-500/20 transition-all disabled:opacity-50"
                >
                  {isUploading ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      <span>Enviando para o Drive...</span>
                    </>
                  ) : (
                    <>
                      <UploadCloud className="w-4 h-4" />
                      <span>Enviar & Salvar</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 2: Editar Detalhes do Documento / Foto Salva                        */}
      {/* ========================================================================= */}
      {editDocModalOpen && editingDoc && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-5">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <h3 className="text-lg font-bold text-white flex items-center gap-2">
                <Edit2 className="w-5 h-5 text-blue-400" />
                Editar: <span className="font-mono text-sm text-blue-400">{editingDoc.unique_code}</span>
              </h3>
              <button
                type="button"
                onClick={() => setEditDocModalOpen(false)}
                className="text-slate-400 hover:text-white transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveDocEdit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1">
                  Título do Arquivo *
                </label>
                <input
                  type="text"
                  required
                  value={docEditForm.title}
                  onChange={(e) => setDocEditForm({ ...docEditForm, title: e.target.value })}
                  className="w-full bg-slate-800 border border-slate-700 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1">
                  Cliente Vinculado *
                </label>
                <select
                  value={docEditForm.company_id}
                  onChange={(e) => setDocEditForm({ ...docEditForm, company_id: e.target.value })}
                  className="w-full bg-slate-800 border border-slate-700 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  {companies.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.trade_name || c.legal_name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1">
                    Categoria
                  </label>
                  <select
                    value={docEditForm.category}
                    onChange={(e) =>
                      setDocEditForm({ ...docEditForm, category: e.target.value as DriveCategory })
                    }
                    className="w-full bg-slate-800 border border-slate-700 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="photo">Foto com Código</option>
                    <option value="document">Documento / Arquivo Geral</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1">
                    Status
                  </label>
                  <select
                    value={docEditForm.status}
                    onChange={(e) =>
                      setDocEditForm({
                        ...docEditForm,
                        status: e.target.value as 'draft' | 'approved' | 'in_progress' | 'completed',
                      })
                    }
                    className="w-full bg-slate-800 border border-slate-700 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="completed">Concluído</option>
                    <option value="approved">Aprovado</option>
                    <option value="in_progress">Em Andamento</option>
                    <option value="draft">Rascunho</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1">
                  Descrição / Notas
                </label>
                <textarea
                  rows={3}
                  value={docEditForm.description}
                  onChange={(e) => setDocEditForm({ ...docEditForm, description: e.target.value })}
                  className="w-full bg-slate-800 border border-slate-700 rounded-xl px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div className="pt-3 flex items-center justify-end gap-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setEditDocModalOpen(false)}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-sm font-medium transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold transition-colors"
                >
                  Salvar Alterações
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL DE CONFIRMAÇÃO DE EXCLUSÃO                                         */}
      {/* ========================================================================= */}
      {confirmData.isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-4">
            <div className="flex items-center gap-3 text-rose-400">
              <AlertCircle className="w-6 h-6 shrink-0" />
              <h3 className="text-lg font-bold text-white">{confirmData.title}</h3>
            </div>
            <p className="text-sm text-slate-300 leading-relaxed">{confirmData.message}</p>
            <div className="pt-3 flex items-center justify-end gap-3 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setConfirmData((p) => ({ ...p, isOpen: false }))}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-sm font-medium transition-colors cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={confirmData.action}
                className="px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-sm font-semibold transition-colors cursor-pointer"
              >
                Confirmar
              </button>
            </div>
          </div>
        </div>
      )}
      {/* ========================================================================= */}
      {/* MODAL: VINCULAR TOKEN DE ACESSO DO GOOGLE DRIVE NO SERVIDOR               */}
      {/* ========================================================================= */}
      {tokenModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-fade-in">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 sm:p-8 max-w-lg w-full shadow-2xl relative">
            <button
              type="button"
              onClick={() => setTokenModalOpen(false)}
              className="absolute top-5 right-5 p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-3 mb-4">
              <div className="p-3 rounded-2xl bg-amber-500/20 border border-amber-500/30 text-amber-400">
                <Key className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-white">Vincular Google Drive do Servidor</h3>
                <p className="text-xs text-emerald-400 font-semibold">
                  {driveSettings.account_email
                    ? `Conta Vinculada: ${driveSettings.account_email}`
                    : 'Conecte sua própria conta Google Drive'}
                </p>
              </div>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed mb-4">
              Com o Google Drive conectado ao servidor, <strong className="text-white">todas as mídias (fotos e vídeos) enviadas pelos clientes</strong> são salvas automaticamente na pasta correspondente da sua conta Google Drive, sem depender de pop-up ou autorização no celular do cliente!
            </p>

            <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-4 mb-4 text-xs space-y-3">
              <div className="font-semibold text-amber-300 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" />
                <span>3 Formas Práticas de Conectar:</span>
              </div>

              <div className="space-y-2 text-slate-300 text-[11px] leading-relaxed">
                <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800">
                  <span className="font-bold text-amber-400 block mb-0.5">Opção 1: Token do Google OAuth Playground (Em 1 minuto)</span>
                  <ol className="list-decimal list-inside space-y-1 text-slate-400">
                    <li>Acesse o <a href="https://developers.google.com/oauthplayground" target="_blank" rel="noreferrer" className="text-blue-400 underline font-semibold">Google OAuth Playground <ExternalLink className="w-3 h-3 inline" /></a>.</li>
                    <li>Em <strong>Step 1</strong>, selecione <strong>Drive API v3</strong> &gt; marque <code>https://www.googleapis.com/auth/drive.file</code> e <code>drive.readonly</code>.</li>
                    <li>Clique em <strong>Authorize APIs</strong> e faça login com a sua conta do Google Drive.</li>
                    <li>Em <strong>Step 2</strong>, clique em <strong>Exchange authorization code for tokens</strong>. Copie o <strong>Access Token</strong> (ou Refresh Token) e cole abaixo.</li>
                  </ol>
                </div>

                <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800">
                  <span className="font-bold text-blue-400 block mb-0.5">Opção 2: Conta de Serviço Google Cloud (Não expira)</span>
                  <p className="text-slate-400">
                    Se você possui uma Conta de Serviço no Google Cloud, basta colar o conteúdo do arquivo <code className="text-blue-300">.json</code> da chave diretamente no campo abaixo. O servidor autenticará automaticamente.
                  </p>
                </div>

                <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 space-y-2">
                  <span className="font-bold text-purple-400 block">Opção 3: Usar seu próprio Client ID do Google Cloud (sem erro de acesso/origin_mismatch)</span>
                  <p className="text-slate-400">
                    Crie um projeto seu no Google Cloud, habilite a <strong>Google Drive API</strong>, crie um <strong>ID de cliente OAuth 2.0 (Web)</strong> com a origem completa abaixo em <strong>Origens JavaScript autorizadas</strong> (use <code>https://</code>, nunca <code>http://</code> e sem barra no final) e cole seu Client ID aqui:
                  </p>
                  <code className="block p-1.5 rounded bg-slate-950 text-amber-300 font-mono text-[10px] break-all border border-slate-800">
                    {typeof window !== 'undefined' ? window.location.origin : ''}
                  </code>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={customClientIdInput}
                      onChange={(e) => setCustomClientIdInput(e.target.value)}
                      placeholder="123456-abc.apps.googleusercontent.com"
                      className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-[11px] font-mono text-white focus:border-purple-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        const cleanId = customClientIdInput.trim();
                        setCustomOAuthClientId(cleanId || null);
                        await api.updateDriveSettings({ client_id: cleanId || '' }).catch(() => {});
                        if (cleanId) {
                          setTokenModalOpen(false);
                          setUnauthorizedDomainModalOpen(false);
                          await handleConnectAndSync();
                        }
                      }}
                      className="px-3 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-[11px] font-bold shrink-0 cursor-pointer"
                    >
                      Salvar e Conectar
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div className="space-y-2 mb-6">
              <label className="text-xs font-bold text-slate-300 block">
                Cole o Access Token, Refresh Token ou JSON de Conta de Serviço:
              </label>
              <textarea
                value={manualTokenInput}
                onChange={(e) => setManualTokenInput(e.target.value)}
                placeholder="Cole o Access Token (ya29...), Refresh Token (1//...) ou JSON da Conta de Serviço..."
                rows={3}
                className="w-full px-4 py-3 rounded-xl bg-slate-950 border border-slate-700 text-xs text-slate-100 font-mono focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500 resize-none"
              />
            </div>

            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setTokenModalOpen(false)}
                className="px-4 py-2.5 rounded-xl border border-slate-700 hover:bg-slate-800 text-slate-300 text-xs font-semibold cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleSaveManualToken}
                disabled={isValidatingManualToken || !manualTokenInput.trim()}
                className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-slate-950 text-xs font-bold flex items-center gap-2 transition-all cursor-pointer shadow-lg shadow-amber-500/20"
              >
                {isValidatingManualToken ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Validando e Salvando no Servidor...</span>
                  </>
                ) : (
                  <>
                    <Check className="w-4 h-4" />
                    <span>Validar e Conectar no Servidor</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
