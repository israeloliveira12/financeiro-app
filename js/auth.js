/* ================= Supabase (sincronização entre aparelhos) ================= */
const SUPABASE_URL = 'https://requjwthyczhwrelmpmx.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJlcXVqd3RoeWN6aHdyZWxtcG14Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODMyNTA1NjUsImV4cCI6MjA5ODgyNjU2NX0._Z9xhE23kMgrPWMzj5C6ET5okuHciEpv0MLa5AUPO68';
const supa = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
let currentSession = null;
let syncTimer = null;

/* ================= Garantias de sincronizacao =================
   Historico: lancar algo no celular e nao achar no PC acontecia de verdade, em
   silencio. Eram quatro furos somados, e cada um precisa da sua trava:

   1. O envio e adiado (debounce). Trocar de app / bloquear a tela no celular
      congela a pagina antes do timer disparar. -> flushSync() no visibilitychange.
   2. Quando o envio falhava, o retry de 30s morria junto com a pagina.
      -> a pendencia agora e GRAVADA no localStorage e sobrevive a reload.
   3. "Quem tem lastModified maior vence" apaga a alteracao do celular que nunca
      subiu, assim que o PC salva qualquer coisa depois.
      -> syncedTs() guarda o que de fato esta na nuvem, entao da pra saber se os
         DOIS lados mudaram desde o ultimo encontro - e ai nada e descartado calado.
   4. O PC ficava horas aberto com estado velho em memoria e sobrescrevia o
      celular no primeiro clique. -> pullIfNewer() ao voltar o foco e a cada 45s.

   Nada de `keepalive` no envio: o limite dele e 64KB e este estado passa de 400KB.
   A garantia nao e "sempre envia a tempo", e "nunca perde": se o envio nao sair,
   a pendencia persiste e sobe na proxima abertura, sem atropelar o outro aparelho. */
let syncPending = false;   // ha alteracao local ainda nao confirmada na nuvem
let syncRetryTimer = null;
let cloudPollTimer = null;
let lastSeenUpdatedAt = null;   // carimbo do servidor que ja conhecemos
let syncDirtySince = 0;         // desde quando existe algo nao enviado

function syncKey(){ return 'financeiro_synced_' + (currentSession ? currentSession.user.id : 'anon'); }
function conflictKey(){ return 'financeiro_conflito_' + (currentSession ? currentSession.user.id : 'anon'); }
// lastModified da ultima versao que sabemos estar na nuvem. Persistido de proposito:
// e o que permite detectar, depois de um reload, que o aparelho tem algo nao enviado.
function syncedTs(){ try{ return num(localStorage.getItem(syncKey())) || 0; }catch(e){ return 0; } }
function setSyncedTs(ts){ try{ localStorage.setItem(syncKey(), String(ts)); }catch(e){} }
function hasUnsent(){ return !!(state && state.meta) && num(state.meta.lastModified) > syncedTs(); }

function setSyncStatus(text, kind){
  const el = document.getElementById('sync-status');
  if(el){
    el.textContent = text;
    el.style.color = kind==='error' ? 'var(--bad)' : '#9FB0A8';
  }
  renderSyncAlert();
}

/* Aviso de "nao salvo" - some sozinho quando sobe. No celular o rodape da barra
   lateral nao existe (o CSS esconde abaixo de 960px), entao sem isto uma falha de
   envio e invisivel. So aparece depois de 8s de pendencia ou se estiver offline:
   em operacao normal o envio leva menos de 2s e nada pisca na tela. */
function renderSyncAlert(){
  const el = document.getElementById('sync-alert');
  if(!el) return;
  /* A faixa e `position:fixed` porque `.app` e flex: um filho em fluxo normal
     viraria uma terceira coluna ao lado da barra lateral. Fixa, ela cobriria o
     topo da pagina, entao o espaco e devolvido empurrando o `.app` pela altura
     REAL medida - no celular o texto quebra em duas linhas e uma altura fixa
     no CSS erraria. */
  const empurrar = () => {
    const app = document.querySelector('.app');
    if(app) app.style.paddingTop = el.hidden ? '' : el.offsetHeight + 'px';
  };
  if(!hasUnsent()){ syncDirtySince = 0; el.hidden = true; empurrar(); return; }
  if(!syncDirtySince) syncDirtySince = Date.now();
  const demorou = Date.now() - syncDirtySince > 8000;
  el.hidden = !(demorou || !navigator.onLine);
  if(!el.hidden){
    el.textContent = navigator.onLine
      ? 'Alteracao ainda nao enviada para a nuvem. Tentando...'
      : 'Sem conexao. Sua alteracao esta salva neste aparelho e sobe sozinha quando a rede voltar.';
  }
  empurrar();
}

async function pushToCloud(){
  if(!currentSession || !state) return;
  if(!hasUnsent()){ setSyncStatus('Sincronizado','ok'); return; }
  // Carimbo do que esta sendo enviado AGORA. Se o usuario editar durante o envio,
  // lastModified muda e a pendencia continua de pe em vez de ser dada como resolvida.
  const enviando = num(state.meta.lastModified);
  const carimbo = new Date().toISOString();
  syncPending = true;
  setSyncStatus('Enviando...','busy');
  try{
    const { error } = await supa.from('financeiro_state').upsert({
      user_id: currentSession.user.id,
      data: state,
      // updated_at do servidor, nao do aparelho: um celular com o relogio atrasado
      // fazia a copia dele parecer mais antiga e perder na resolucao de conflito.
      updated_at: carimbo
    });
    if(error) throw error;
    lastSeenUpdatedAt = carimbo;
    if(num(state.meta.lastModified) === enviando){
      setSyncedTs(enviando);
      syncPending = false;
      clearTimeout(syncRetryTimer);
      setSyncStatus('Sincronizado as ' + new Date().toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'}),'ok');
    } else {
      scheduleCloudSync();   // mudou no meio do caminho: envia de novo
    }
  }catch(e){
    setSyncStatus('Sem conexao - salvo neste aparelho','error');
    clearTimeout(syncRetryTimer);
    syncRetryTimer = setTimeout(pushToCloud, 30000);
  }
}
function scheduleCloudSync(){
  clearTimeout(syncTimer);
  syncTimer = setTimeout(pushToCloud, 1200);
  renderSyncAlert();
}
// Envia ja, sem esperar o debounce. Usado quando a pagina vai sair de cena.
function flushSync(){
  clearTimeout(syncTimer);
  if(hasUnsent()) pushToCloud();
}

/* Guarda a copia que PERDEU um conflito, em vez de apaga-la. Recuperavel em
   Configuracoes. Sem isto, "o mais recente vence" e perda de dado silenciosa. */
function guardarConflito(perdedor, motivo){
  try{
    localStorage.setItem(conflictKey(), JSON.stringify({ ts:Date.now(), motivo, state:perdedor }));
  }catch(e){ /* cota estourada: o aviso na tela ainda aparece */ }
}
function conflitoGuardado(){
  try{ const raw = localStorage.getItem(conflictKey()); return raw ? JSON.parse(raw) : null; }catch(e){ return null; }
}

/* Puxa a nuvem quando ela esta na frente. Roda ao voltar o foco e a cada 45s -
   o caso real era o PC aberto o dia todo com estado velho em memoria, que
   sobrescrevia o celular no primeiro clique. */
async function pullIfNewer(force){
  if(!currentSession || !state || document.visibilityState === 'hidden') return;
  try{
    if(!force){
      const { data: head, error: e1 } = await supa.from('financeiro_state')
        .select('updated_at').eq('user_id', currentSession.user.id).maybeSingle();
      if(e1 || !head) return;
      // Compara so o carimbo: evita baixar 400KB de JSON a cada 45 segundos.
      if(lastSeenUpdatedAt && head.updated_at === lastSeenUpdatedAt) return;
    }
    const { data, error } = await supa.from('financeiro_state')
      .select('data, updated_at').eq('user_id', currentSession.user.id).maybeSingle();
    if(error || !data || !data.data) return;
    const cloud = data.data;
    const cloudTs = num(cloud.meta && cloud.meta.lastModified);
    const localTs = num(state.meta.lastModified);
    lastSeenUpdatedAt = data.updated_at;
    if(cloudTs <= localTs) return;
    if(hasUnsent()){
      // Os dois lados mudaram desde o ultimo encontro. Fica com o mais novo (a
      // nuvem), mas a versao local vai pro cofre em vez de evaporar.
      guardarConflito(state, 'Alteracao feita neste aparelho enquanto outro aparelho tambem alterava.');
      showToast('Outro aparelho tinha alteracao mais nova. A sua versao deste aparelho foi guardada - veja em Configuracoes.', 'error');
    }
    state = Object.assign(defaultState(), cloud);
    localStorage.setItem(localKey(), JSON.stringify(state));
    setSyncedTs(cloudTs);
    syncPending = false;
    renderAll();
    setSyncStatus('Atualizado de outro aparelho','ok');
  }catch(e){ /* offline: segue com o que tem */ }
}

function startSyncWatchers(){
  clearInterval(cloudPollTimer);
  cloudPollTimer = setInterval(function(){ if(!hasUnsent()) pullIfNewer(); }, 45000);
  setInterval(renderSyncAlert, 4000);
}
document.addEventListener('visibilitychange', function(){
  if(document.visibilityState === 'hidden') flushSync();
  else if(hasUnsent()) flushSync();
  else pullIfNewer();
});
// pagehide cobre o fechamento da aba e o PWA indo pra segundo plano no iOS.
window.addEventListener('pagehide', flushSync);
// Assim que a rede volta, empurra o que ficou pendente sem esperar novo clique.
window.addEventListener('online', function(){ if(hasUnsent()) flushSync(); else pullIfNewer(); });
window.addEventListener('offline', function(){ setSyncStatus('Sem conexao - salvo neste aparelho','error'); });

function showAuthGate(){
  const html = `
    <div class="modal-overlay" id="auth-gate">
      <div class="modal-box" style="max-width:360px;">
        <h3>Meu Financeiro</h3>
        <p class="modal-sub">Entre para acessar seus dados de qualquer aparelho.</p>
        <button class="btn secondary" id="auth-google-btn" onclick="handleGoogleSignIn()" style="width:100%;display:flex;align-items:center;justify-content:center;gap:8px;">${GOOGLE_ICON} Entrar com Google</button>
        <div class="auth-divider">ou por e-mail</div>
        <div class="entry-form" style="margin-top:0;flex-direction:column;align-items:stretch;">
          <div><label>E-mail</label><input type="email" id="auth-email" placeholder="voce@email.com" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="email"></div>
          <div><label>Senha</label>
            <div class="pw-wrap">
              <input type="password" id="auth-password" placeholder="mínimo 6 caracteres" autocapitalize="none" autocorrect="off" autocomplete="current-password">
              <button type="button" class="pw-toggle" onclick="togglePasswordVisibility('auth-password',this)">${ICON.eye}</button>
            </div>
          </div>
        </div>
        <p id="auth-error" class="small" style="display:none;margin-top:8px;"></p>
        <div class="modal-close-row" style="justify-content:space-between;">
          <button class="btn secondary" id="auth-signup-btn" onclick="handleSignUp()">Criar conta</button>
          <button class="btn" id="auth-signin-btn" onclick="handleSignIn()">Entrar</button>
        </div>
        <p class="small" style="text-align:center;margin-top:14px;"><a href="#" onclick="handleForgotPassword();return false;" style="color:var(--ink-soft);">Esqueci minha senha</a></p>
      </div>
    </div>`;
  document.getElementById('modal-root').innerHTML = html;
}
function togglePasswordVisibility(inputId, btn){
  const input = document.getElementById(inputId);
  const isPw = input.type === 'password';
  input.type = isPw ? 'text' : 'password';
  btn.innerHTML = isPw ? ICON.eyeOff : ICON.eye;
}
function authMessage(text, isError){
  const el = document.getElementById('auth-error');
  el.textContent = text;
  el.style.color = isError ? 'var(--bad)' : 'var(--brand)';
  el.style.display = 'block';
}
function validAuthInput(email, password){
  if(!email || !password){ authMessage('Preencha e-mail e senha para continuar.', true); return false; }
  if(password.length < 6){ authMessage('A senha precisa ter no mínimo 6 caracteres.', true); return false; }
  return true;
}
async function withAuthButtonsDisabled(fn){
  const ids = ['auth-signin-btn','auth-signup-btn','auth-google-btn'];
  const btns = ids.map(id=>document.getElementById(id)).filter(Boolean);
  if(btns.some(b=>b.disabled)) return; // já tem uma chamada em andamento, ignora clique duplicado
  btns.forEach(b=>b.disabled = true);
  try{ await fn(); } finally { btns.forEach(b=>{ if(document.body.contains(b)) b.disabled = false; }); }
}
async function handleSignIn(){
  await withAuthButtonsDisabled(async () => {
    const email = document.getElementById('auth-email').value.trim().toLowerCase();
    const password = document.getElementById('auth-password').value;
    if(!validAuthInput(email,password)) return;
    const { data, error } = await supa.auth.signInWithPassword({ email, password });
    if(error){ authMessage('Não consegui entrar: ' + error.message, true); return; }
    await handleAuthEvent(data.session);
  });
}
async function handleSignUp(){
  await withAuthButtonsDisabled(async () => {
    const email = document.getElementById('auth-email').value.trim().toLowerCase();
    const password = document.getElementById('auth-password').value;
    if(!validAuthInput(email,password)) return;
    const { data, error } = await supa.auth.signUp({ email, password });
    if(error){ authMessage('Não consegui criar a conta: ' + error.message, true); return; }
    if(!data.session){ authMessage('Conta criada! Confirme seu e-mail (verifique a caixa de entrada) e depois clique em "Entrar".', false); return; }
    await handleAuthEvent(data.session);
  });
}
async function handleGoogleSignIn(){
  await withAuthButtonsDisabled(async () => {
    const { error } = await supa.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + location.pathname } });
    if(error) authMessage('Não consegui abrir o login do Google: ' + error.message, true);
  });
}
async function handleForgotPassword(){
  const email = document.getElementById('auth-email').value.trim().toLowerCase();
  if(!email){ authMessage('Digite seu e-mail acima e depois clique em "Esqueci minha senha".', true); return; }
  const { error } = await supa.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
  if(error){ authMessage('Não consegui enviar o e-mail: ' + error.message, true); return; }
  authMessage('Enviamos um e-mail com um link para redefinir sua senha.', false);
}
function showResetPasswordModal(){
  document.querySelector('.app').style.display = 'none';
  const html = `
    <div class="modal-overlay">
      <div class="modal-box" style="max-width:360px;">
        <h3>Definir nova senha</h3>
        <p class="modal-sub">Escolha uma nova senha para a sua conta.</p>
        <div class="pw-wrap">
          <input type="password" id="reset-password" placeholder="nova senha (mín. 6 caracteres)" autocapitalize="none" autocorrect="off">
          <button type="button" class="pw-toggle" onclick="togglePasswordVisibility('reset-password',this)">${ICON.eye}</button>
        </div>
        <p id="reset-error" class="small" style="display:none;margin-top:8px;color:var(--bad);"></p>
        <div class="modal-close-row"><button class="btn" id="reset-submit-btn" onclick="submitNewPassword()">Salvar nova senha</button></div>
      </div>
    </div>`;
  document.getElementById('modal-root').innerHTML = html;
}
async function submitNewPassword(){
  const btn = document.getElementById('reset-submit-btn');
  const errEl = document.getElementById('reset-error');
  const password = document.getElementById('reset-password').value;
  if(password.length < 6){ errEl.textContent = 'A senha precisa ter no mínimo 6 caracteres.'; errEl.style.display = 'block'; return; }
  btn.disabled = true;
  try{
    const { error } = await supa.auth.updateUser({ password });
    if(error){ errEl.textContent = 'Não consegui salvar: ' + error.message; errEl.style.display = 'block'; return; }
    const { data:{ session } } = await supa.auth.getSession();
    await handleAuthEvent(session);
  } finally { if(document.body.contains(btn)) btn.disabled = false; }
}
async function handleSignOut(){
  await supa.auth.signOut();
  location.reload();
}
function userDisplayName(){
  if(!currentSession) return '';
  const meta = currentSession.user.user_metadata || {};
  return meta.full_name || meta.name || currentSession.user.email;
}
function renderUserChip(){
  if(!currentSession) return;
  const meta = currentSession.user.user_metadata || {};
  const name = userDisplayName();
  const avatar = meta.avatar_url || meta.picture;
  document.getElementById('user-name').textContent = name;
  document.getElementById('user-email').textContent = currentSession.user.email;
  const img = document.getElementById('user-avatar');
  const fallback = document.getElementById('user-avatar-fallback');
  if(avatar){
    img.src = avatar; img.style.display = 'block'; fallback.style.display = 'none';
  } else {
    img.style.display = 'none'; fallback.style.display = 'flex';
    fallback.textContent = (name||'?').trim().charAt(0).toUpperCase();
  }
}
let authHandled = false;
async function handleAuthEvent(session){
  if(!session){
    if(!authHandled){ authHandled = true; showAuthGate(); }
    return;
  }
  if(authHandled && currentSession && currentSession.user.id === session.user.id) return; // já tratado, evita corrida
  authHandled = true;
  await onAuthenticated(session);
}
async function onAuthenticated(session){
  currentSession = session;
  document.getElementById('modal-root').innerHTML = '';
  renderUserChip();
  // A tela do app SÓ aparece depois que o estado existe. Antes ela era exibida
  // enquanto o fetch da nuvem ainda estava no ar, e clicar num menu nessa janela
  // dava "Cannot read properties of null (reading 'months')".
  showLoading();

  const localState = loadLocalState();
  let cloudState = null, cloudUpdatedAt = null;
  try{
    const { data, error } = await supa.from('financeiro_state').select('data, updated_at').eq('user_id', session.user.id).maybeSingle();
    if(!error && data){ cloudState = data.data; cloudUpdatedAt = data.updated_at; }
  }catch(e){ /* offline: segue só com a cópia local */ }

  const localTs = localState && localState.meta ? num(localState.meta.lastModified) : 0;
  const cloudTs = cloudState && cloudState.meta ? num(cloudState.meta.lastModified) : 0;

  /* Detecção de conflito em três pontos, não "o maior vence". `jaSincronizado` é o
     último carimbo que sabemos ter estado na nuvem; se os DOIS lados andaram desde
     ele, alguém vai perder trabalho — e aí a cópia perdedora é guardada.
     `temBase` existe porque na PRIMEIRA execução deste código `jaSincronizado` é 0 e
     tudo pareceria conflito: sem ele, todo mundo veria um aviso falso no primeiro login. */
  const jaSincronizado = syncedTs();
  const temBase = jaSincronizado > 0;
  if(temBase && cloudState && localState && localTs > jaSincronizado && cloudTs > jaSincronizado && cloudTs !== localTs){
    const perdedor = cloudTs > localTs ? localState : cloudState;
    guardarConflito(perdedor, cloudTs > localTs
      ? 'Este aparelho tinha alteração que nunca subiu, e a nuvem estava mais nova.'
      : 'A nuvem tinha alteração de outro aparelho, e este aparelho estava mais novo.');
  }

  if(cloudState && cloudTs >= localTs) state = Object.assign(defaultState(), cloudState);
  else if(localState) state = localState;
  else state = defaultState();

  localStorage.setItem(localKey(), JSON.stringify(state));
  lastSeenUpdatedAt = cloudUpdatedAt;
  // Só marca "em dia" quando a cópia adotada é a da nuvem. Ficando com a local não
  // enviada, syncedTs continua atrás e hasUnsent() segue verdadeiro — é isso que
  // faz a alteração do celular subir mesmo depois de o app ter sido fechado.
  if(cloudState && cloudTs >= localTs) setSyncedTs(num(state.meta.lastModified));

  hideLoading();
  document.querySelector('.app').style.display = '';
  bootUI();
  startSyncWatchers();

  if(hasUnsent()) flushSync();   // sobe agora o que ficou para trás
  else setSyncStatus('Sincronizado','ok');
  if(conflitoGuardado()) showToast('Havia uma versão em conflito. Ela foi guardada e pode ser baixada em Configurações.', 'error');
}
function showLoading(){
  document.getElementById('modal-root').innerHTML =
    `<div class="modal-overlay is-loading"><div class="boot-card"><span class="spinner" aria-hidden="true"></span><span>Carregando seus dados…</span></div></div>`;
}
function hideLoading(){ document.getElementById('modal-root').innerHTML = ''; }
