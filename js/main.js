// Registra o plugin de rótulos de valor uma vez só — cada gráfico liga/desliga
// os labels no próprio dataset (ver dashboard.js), então não precisa de default global.
Chart.register(ChartDataLabels);

/* ================= Tema claro/escuro =================
   Preferência do APARELHO, não da conta: fica numa chave global do localStorage,
   não em localKey(), porque o mesmo login no PC e no celular pode querer temas
   diferentes — e porque o tema precisa ser aplicado antes de existir sessão
   (o <script> inline no <head> do index.html faz isso pra evitar flash branco). */
const THEME_KEY = 'financeiro_theme';
const THEME_COLORS = { light:'#0E7A5F', dark:'#0E1512' };
function currentTheme(){
  // Padrão claro (pedido do usuário); 'auto' só se ele escolher "Sistema".
  try{ return localStorage.getItem(THEME_KEY) || 'light'; }catch(e){ return 'light'; }
}
// 'auto' segue o sistema, então pra saber a cor da barra do navegador precisamos
// resolver pro valor efetivo.
function effectiveTheme(){
  const t = currentTheme();
  if(t !== 'auto') return t;
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
// Barra do navegador/PWA acompanha o tema. Separado de applyTheme porque o boot
// precisa dela sem disparar um re-render dos gráficos.
function syncThemeColor(){
  const meta = document.querySelector('meta[name="theme-color"]');
  if(meta) meta.setAttribute('content', THEME_COLORS[effectiveTheme()]);
}
function applyTheme(){
  document.documentElement.dataset.theme = currentTheme();
  syncThemeColor();
  renderThemeControls();
  // Chart.js grava as cores na instância, então não basta trocar o CSS:
  // os gráficos precisam ser recriados com a paleta nova.
  if(state) renderDashboard();
}
function setTheme(v){
  try{ localStorage.setItem(THEME_KEY, v); }catch(e){}
  applyTheme();
}
function renderThemeControls(){
  const atual = currentTheme();
  document.querySelectorAll('#theme-toggle button').forEach(b=>b.classList.toggle('active', b.dataset.themeOpt===atual));
}
// Em "Sistema", acompanha o aparelho trocando de tema sem precisar recarregar.
if(window.matchMedia){
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const onChange = ()=>{ if(currentTheme()==='auto') applyTheme(); };
  if(mq.addEventListener) mq.addEventListener('change', onChange);
  else if(mq.addListener) mq.addListener(onChange);
}

/* ================= Navegação de abas ================= */
// Cobre tanto os botões da sidebar (desktop) quanto a barra inferior (mobile) —
// os dois conjuntos de botões ficam sincronizados, já que ambos existem no DOM
// o tempo todo (só a visibilidade muda por CSS conforme o tamanho da tela).
// Guarda a última aba visitada por conta, pra um F5 não jogar o usuário de
// volta pra "Visão geral" no meio do que ele estava fazendo.
function lastViewKey(){
  return currentSession ? 'financeiro_lastView_' + currentSession.user.id : 'financeiro_lastView';
}
function switchView(view){
  // Trava enquanto o estado ainda não chegou da nuvem — sem isso um clique de menu
  // durante o login derrubava o app inteiro com TypeError.
  if(!state) return;
  const alvo = document.getElementById('view-'+view);
  if(!alvo) return;
  document.querySelectorAll('[data-view]').forEach(b=>b.classList.toggle('active', b.dataset.view===view));
  const moreBtn = document.getElementById('mobile-more-btn');
  if(moreBtn) moreBtn.classList.toggle('active', MOBILE_OVERFLOW_ITEMS.some(it=>it.view===view));
  document.querySelectorAll('.view').forEach(v=>v.classList.remove('active'));
  alvo.classList.add('active');
  localStorage.setItem(lastViewKey(), view);
  renderAll();
}
document.querySelectorAll('[data-view]').forEach(btn=>{
  btn.addEventListener('click', ()=> switchView(btn.dataset.view));
});

// No celular a barra inferior só cabe 4 abas + "Mais" — os itens que não couberam
// (Auditoria, Configurações) ficam num modal reaproveitando .modal-overlay/.modal-box.
// No desktop isso não muda nada: a sidebar sempre mostrou todos os itens.
const MOBILE_OVERFLOW_ITEMS = [
  { view:'auditoria', label:'Auditoria', icon: ICON.audit },
  { view:'backup', label:'Configurações', icon: ICON.settings },
];
function showMoreMenu(){
  const html = `
    <div class="modal-overlay">
      <div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="more-title">
        <h3 id="more-title">Mais opções</h3>
        <div class="more-menu-list">
          ${MOBILE_OVERFLOW_ITEMS.map(it=>`<button class="more-menu-item" onclick="closeModal(); switchView('${esc(it.view)}');">${it.icon}<span>${esc(it.label)}</span></button>`).join('')}
        </div>
        <div class="modal-close-row"><button class="btn secondary" onclick="closeModal()">Fechar</button></div>
      </div>
    </div>`;
  document.getElementById('modal-root').innerHTML = html;
  focusModal();
}

/* ================= Modais: teclado e foco =================
   Regra pedida pelo usuário: clicar fora NÃO fecha (evita perder o que foi
   digitado por um clique torto) — só Esc ou os botões Cancelar/Fechar. */
function focusModal(){
  const box = document.querySelector('.modal-box');
  if(!box) return;
  const alvo = box.querySelector('input:not([type=hidden]), select, textarea, button');
  if(alvo) alvo.focus();
}
document.addEventListener('keydown', (ev)=>{
  const box = document.querySelector('.modal-box[role="dialog"]');
  if(!box) return;
  if(ev.key === 'Escape'){ ev.preventDefault(); closeModal(); return; }
  if(ev.key !== 'Tab') return;
  // Prende o Tab dentro do modal.
  const focaveis = [...box.querySelectorAll('a[href], button:not([disabled]), input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled])')]
    .filter(el=>el.offsetParent !== null);
  if(!focaveis.length) return;
  const primeiro = focaveis[0], ultimo = focaveis[focaveis.length-1];
  if(ev.shiftKey && document.activeElement === primeiro){ ev.preventDefault(); ultimo.focus(); }
  else if(!ev.shiftKey && document.activeElement === ultimo){ ev.preventDefault(); primeiro.focus(); }
});

/* ================= Inicialização ================= */
function populateStaticSelects(){
  ['fix-method','var-method','biz-method','cm-method'].forEach(id=>{
    document.getElementById(id).innerHTML = methodOptionsHTML('Pix');
  });
}
/* ===== Barra lateral recolhida =====
   Chave GLOBAL, nao localKey(): e preferencia do aparelho, igual ao tema - o
   mesmo login no PC e no celular pode querer larguras diferentes, e o estado
   precisa ser aplicado antes de existir sessao. */
const SIDEBAR_KEY = 'financeiro_sidebar_collapsed';
function sidebarCollapsed(){ try{ return localStorage.getItem(SIDEBAR_KEY) === '1'; }catch(e){ return false; } }
function applySidebar(){
  const app = document.querySelector('.app');
  if(app) app.classList.toggle('sidebar-collapsed', sidebarCollapsed());
  const btn = document.getElementById('sidebar-toggle');
  if(btn){
    const rot = sidebarCollapsed() ? 'Abrir menu' : 'Recolher menu';
    btn.setAttribute('aria-label', rot); btn.title = rot;
  }
}
function toggleSidebar(){
  try{ localStorage.setItem(SIDEBAR_KEY, sidebarCollapsed() ? '0' : '1'); }catch(e){}
  applySidebar();
}

function renderAll(){
  renderDashboard();
  renderMes();
  renderCompromissos();
  renderCartoes();
  renderAuditoria();
  renderBackupInfo();
  renderConflitoPanel();
  renderDupPanel();
  renderThemeControls();
  refreshCardSelects();
  const emailLbl = document.getElementById('auth-email-label');
  if(emailLbl && currentSession) emailLbl.textContent = currentSession.user.email;
  const nameLbl = document.getElementById('auth-name-label');
  if(nameLbl && currentSession) nameLbl.textContent = userDisplayName();
}
function bootUI(){
  populateStaticSelects();
  document.getElementById('cm-start').value = currentMonth;
  document.getElementById('cm-start-monthly').value = currentMonth;
  toggleCommitFields();
  onCommitCategoryChange();
  syncThemeColor();
  restoreAnaliseOpen();
  applySidebar();
  // Avisa na abertura: duplicata e erro de dado, o usuario precisa saber que existe
  // sem ter que ir procurar o painel em Configuracoes.
  if(typeof duplicatasDeCompromisso === 'function'){
    const d = duplicatasDeCompromisso();
    if(d.length) setTimeout(()=> showToast(d.reduce((n,x)=>n+x.saem.length,0) + ' lançamento(s) duplicado(s) encontrado(s). Veja em Configurações.', 'error'), 1200);
  }
  const lastView = localStorage.getItem(lastViewKey());
  if(lastView && lastView!=='dashboard' && document.getElementById('view-'+lastView)){
    switchView(lastView); // já chama renderAll()
  } else {
    renderAll();
  }
  checkAutoBackup();
}

supa.auth.onAuthStateChange((event, session) => {
  if(event === 'SIGNED_OUT'){ location.reload(); return; }
  if(event === 'PASSWORD_RECOVERY'){ showResetPasswordModal(); return; }
  handleAuthEvent(session);
});
(async function boot(){
  const { data:{ session } } = await supa.auth.getSession();
  await handleAuthEvent(session);
})();

if('serviceWorker' in navigator){
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => { /* funciona normal mesmo sem SW */ });
  });
}
