# Como Publicar o Mídia Indoor no Render e em Outras Plataformas

Este projeto **não é exclusivo da Cloudflare**. Ele está preparado para rodar como aplicativo completo (Frontend + Backend Node.js/Express + SSE em tempo real) em **múltiplas plataformas**:

- **Render** (Web Service Node.js nativo ou Docker via `render.yaml` / `Dockerfile`)
- **Cloudflare Pages** (modo estático com fallback Firestore ou frontend conectado a um backend no Render/VPS via `VITE_API_BASE_URL`)
- **Railway / Fly.io / Koyeb / Google Cloud Run** (Node.js ou Docker usando `PORT` dinâmico automático)
- **DigitalOcean / VPS Linux** (via `Dockerfile`, `docker-compose.yml` e `nginx-midia.conf`)

---

### Opção 1: Implantação Automática no Render via Blueprint (`render.yaml`)
1. Envie este repositório para o seu **GitHub** ou **GitLab**.
2. No painel do [Render](https://dashboard.render.com/):
   - Clique em **New +** e selecione **Blueprint**.
   - Conecte o repositório deste projeto.
   - O Render lerá automaticamente o arquivo `render.yaml` na raiz.
   - Clique em **Apply** e o deploy iniciará automaticamente!

---

### Opção 2: Implantação Manual no Render (Web Service)
Se preferir criar o serviço manualmente no Render:
1. No painel do Render, clique em **New +** -> **Web Service**.
2. Conecte o seu repositório Git.
3. Configure os seguintes campos:
   - **Name:** `midia-indoor` (ou o nome que preferir)
   - **Runtime:** `Node`
   - **Build Command:** `npm install && npm run build`
   - **Start Command:** `npm start`
   - **Instance Type:** `Free` (ou `Starter` se quiser manter ligado 24h sem hibernar)
4. Na seção **Environment Variables** (Variáveis de Ambiente), adicione:
   - `NODE_ENV` = `production`
   - `NODE_VERSION` = `22`
   - *(O servidor detecta automaticamente a variável `PORT` injetada pelo Render, Railway ou Cloud Run).*
5. Em **Health Check Path**:
   - `/api/health`
6. Clique em **Create Web Service**.

---

### Persistência de Dados e Mídias no Render
1. **Banco de Dados (Firebase Firestore):**
   - Todas as empresas, usuários, operadores, players, playlists e configurações sincronizam automaticamente com o **Firebase Firestore**.
   - O arquivo `firebase-applet-config.json` já está na raiz do projeto. Caso prefira usar variáveis de ambiente no painel do Render:
     - `FIREBASE_PROJECT_ID`: `deep-freedom-8szp9`
     - `FIREBASE_API_KEY`: `AIzaSyCzP6rv9WIneoF9OUDTRppATOsCLOS-vvQ`
     - `FIRESTORE_DATABASE_ID`: `ai-studio-remixmdiaindoor2-b21786e5-9cc2-4541-8854-9ca7fb6c84ba`
     - `FIREBASE_APP_ID`: `1:676316244483:web:bc8f3491e953b884c9fc36`
     - `FIREBASE_AUTH_DOMAIN`: `deep-freedom-8szp9.firebaseapp.com`
2. **Fotos e Vídeos (Importante no Plano Free do Render):**
   - No plano **Free** do Render, o disco local é reiniciado a cada novo deploy ou hibernação.
   - Por isso, recomenda-se usar o **Cloudflare R2** (armazenamento de objetos configurado no próprio painel ou via variáveis `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_PUBLIC_DOMAIN`) ou um **Persistent Disk** do Render montado em `/var/data` com:
     - `DATA_DIR` = `/var/data`
     - `UPLOAD_DIR` = `/var/data/uploads`

---

### Configuração do Google Drive (Opcional)
Se desejar usar o domínio do Render com Google OAuth / Google Drive:
1. No [Google Cloud Console](https://console.cloud.google.com/), adicione a URL do seu app no Render (ex.: `https://seu-app.onrender.com`) em **Origens JavaScript autorizadas** e **URIs de redirecionamento autorizados** do seu cliente OAuth 2.0.
2. No [Console do Firebase](https://console.firebase.google.com/) -> **Authentication** -> **Settings** -> **Authorized domains**, adicione o domínio `seu-app.onrender.com`.

---

### Arquitetura Híbrida (Frontend no Cloudflare Pages/Vercel/Static + Backend no Render)
Se desejar publicar o frontend separado em um host estático (Cloudflare Pages, Netlify, Render Static Site):
1. Suba o backend completo como **Web Service** no Render (ex.: `https://midia-indoor-api.onrender.com`).
2. No projeto de frontend estático, defina a variável de ambiente de build:
   - `VITE_API_BASE_URL=https://midia-indoor-api.onrender.com/api`
3. O backend já possui CORS configurado para aceitar requisições de qualquer domínio de frontend, incluindo chamadas em tempo real (SSE) e streaming de mídias.

