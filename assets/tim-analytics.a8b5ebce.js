/* Fabrício Tim — consentimento + GTM (produção preparada, NÃO publicado)
   GTM só é injetado após aceite; sem noscript; GA4 vive no contêiner.
   Consent mode básico: analytics só carrega após aceite expresso.
   Publicidade/remarketing: sempre negados. Nenhum dado pessoal em eventos. */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.TimConsent = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';
  var VERSION = '1.1';
  var STORAGE_KEY = 'tim_consentimento';
  var MAX_AGE_DAYS = 180; // 6 meses

  function createRecord(analytics, now) {
    var d = now ? new Date(now) : new Date();
    return {
      versao: VERSION,
      analytics: analytics === true,
      registradoEm: d.toISOString(),
      expiraEm: new Date(d.getTime() + MAX_AGE_DAYS * 864e5).toISOString()
    };
  }
  function parseRecord(raw, now) {
    if (!raw) return null;
    try {
      var r = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (!r || r.versao !== VERSION || typeof r.analytics !== 'boolean') return null;
      /* v1.1: datas obrigatórias, válidas e com validade máxima de 180 dias.
         Ausente/inválida/futura, expiração anterior ao registro, já expirado
         ou janela superior a 180 dias => sem consentimento (banner de novo). */
      if (typeof r.registradoEm !== 'string' || typeof r.expiraEm !== 'string') return null;
      var registrado = Date.parse(r.registradoEm);
      var expira = Date.parse(r.expiraEm);
      var agora = now ? new Date(now).getTime() : Date.now();
      if (!isFinite(registrado) || !isFinite(expira) || !isFinite(agora)) return null;
      if (registrado > agora || expira <= registrado || expira <= agora) return null;
      if (expira - registrado > MAX_AGE_DAYS * 864e5) return null;
      return r;
    } catch (e) { return null; }
  }
  /* Remove somente reset da query, preservando demais parâmetros e hash.
     Usado pela prévia após consumir ?reset=1, via replaceState (sem reload). */
  function stripResetParam(url) {
    try {
      var u = new URL(url);
      if (!u.searchParams.has('reset')) return url;
      u.searchParams.delete('reset');
      return u.pathname + u.search + u.hash;
    } catch (e) { return url; }
  }
  function consentSignals(record) {
    return {
      analytics_storage: record && record.analytics ? 'granted' : 'denied',
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied'
    };
  }
  /* Gerenciador testável: storage/loadAnalytics/deleteAnalyticsCookies injetáveis. */
  function createManager(env) {
    function nowMs() {
      var n = typeof env.now === 'function' ? env.now() : env.now;
      return n ? new Date(n).getTime() : Date.now();
    }
    var record = parseRecord(env.storage.read(), nowMs());
    var loaded = false;
    var syncing = false;
    function sameRecord(a, b) {
      if (!a || !b) return a === b;
      return a.versao === b.versao && a.analytics === b.analytics &&
        a.registradoEm === b.registradoEm && a.expiraEm === b.expiraEm;
    }
    function apply() {
      var signals = consentSignals(record);
      if (env.onSignals) env.onSignals(signals, record);
      if (record && record.analytics && !loaded) { loaded = true; env.loadAnalytics(); }
      if ((!record || !record.analytics)) { loaded = false; if (env.deleteAnalyticsCookies) env.deleteAnalyticsCookies(); }
      return signals;
    }
    function save(analytics) {
      record = createRecord(analytics, nowMs());
      env.storage.write(JSON.stringify(record));
      var signals = apply();
      if (env.onRecordChange) env.onRecordChange(record, 'local');
      return signals;
    }
    /* Sincronização entre abas: o cookie é a fonte vigente. Se outra aba
       aceitou, recusou/revogou, renovou ou limpou o registro, esta aba
       adota o estado atual antes de medir. A camada de navegador atualiza
       banner/switch a partir de onRecordChange; só move o foco se ocultar
       o banner com o foco dentro dele (vai ao skip link). */
    function syncFromStorage() {
      if (syncing) return false;
      var raw;
      try { raw = env.storage.read(); } catch (e) { return false; }
      var stored = parseRecord(raw, nowMs());
      if (sameRecord(record, stored)) return false;
      var previous = record;
      syncing = true;
      try {
        record = stored;
        if (!record) {
          loaded = false;
          if (raw && env.storage.clear) env.storage.clear();
        }
        apply();
        if (env.onRecordChange) env.onRecordChange(record, 'sync');
        if (!record && previous && env.onExpire) env.onExpire('sync');
      } finally { syncing = false; }
      return true;
    }
    /* Vencimento com a aba aberta/retomada: interrompe a medição
       (consent denied), limpa _ga* e volta a exigir escolha. Antes,
       sincroniza para não apagar um reaceite mais novo feito em outra aba. */
    function checkExpiry() {
      var previous = record;
      var changed = syncFromStorage();
      if (changed && previous && !record) return true;
      if (!record) return false;
      if (Date.parse(record.expiraEm) > nowMs()) return false;
      record = null; loaded = false;
      if (env.storage.clear) env.storage.clear();
      apply();
      if (env.onRecordChange) env.onRecordChange(record, 'expiry');
      if (env.onExpire) env.onExpire('expiry');
      return true;
    }
    return {
      init: function () { var s = apply(); return { needsChoice: !record, record: record, signals: s }; },
      accept: function () { return save(true); },
      reject: function () { return save(false); },
      savePreferences: function (analytics) { return save(analytics === true); },
      revoke: function () { return save(false); },
      getRecord: function () { return record; },
      syncFromStorage: syncFromStorage,
      checkExpiry: checkExpiry,
      analyticsAllowed: function () { return !!(record && record.analytics); },
      /* Evento categórico por allowlist fechada. Nunca lê href, Click URL,
         Click Text, telefone, mensagem, nome ou e-mail. Valores fora dos
         enums são substituídos; pagina_origem perde query/hash e PII. */
      track: function (name, params) {
        /* Fecha a janela entre abas mesmo sem focus/visibility/pageshow
           e sem BroadcastChannel: relê o cookie antes de gerar evento. */
        syncFromStorage();
        checkExpiry();
        if (!this.analyticsAllowed()) return null;
        var events = ['whatsapp_click', 'central_click', 'area_aluno_click', 'social_click'];
        if (events.indexOf(name) < 0) return null;
        params = params || {};
        var pick = function (value, allowed, fallback) {
          value = String(value || '').toLowerCase().trim();
          return allowed.indexOf(value) >= 0 ? value : fallback;
        };
        /* pagina_origem normalizada pela mesma lista de caminhos
           conhecidos de page_location: URL digitada que cai no 404
           é registrada como /404, nunca como texto digitado. */
        var bruto = String(params.pagina_origem || '/').split(/[?#]/)[0];
        var path = CAMINHOS_CONHECIDOS.indexOf(bruto) !== -1 ? bruto : '/404';
        var clean = {
          pagina_origem: path,
          local_botao: pick(params.local_botao,
            ['hero', 'secao_atendimento', 'cta_final', 'central', 'rodape', 'flutuante', 'artigo', 'conteudos', 'menu', 'geral'], 'geral')
        };
        if (name === 'whatsapp_click') {
          clean.modalidade = pick(params.modalidade,
            ['presencial', 'online', 'geral'], 'geral');
          clean.link_host = pick(params.link_host, ['wa.me', 'api.whatsapp.com'], null);
          if (!clean.link_host) return null;
        }
        if (name === 'social_click') {
          clean.rede = pick(params.rede, ['instagram', 'facebook', 'threads'], null);
          if (!clean.rede) return null;
        }
        var ev = { event: name, params: clean };
        if (env.onEvent) env.onEvent(ev);
        return ev;
      }
    };
  }


  /* ---------- Etapa 4: page_location/page_referrer sanitizados ----------
     O GA4 registra page_location a partir da URL completa. Sem tratamento,
     um parâmetro sensível numa URL compartilhada (ex.: ?email=, ?telefone=,
     token) chegaria ao GA4 após o aceite. A sanitização abaixo reconstrói
     a URL só com origem + caminho conhecido + UTMs permitidas:
     - fragmento, usuário/senha e qualquer parâmetro fora da lista são
       descartados;
     - UTMs permitidas: utm_source, utm_medium, utm_campaign, utm_term,
       utm_content, com valor restrito a [A-Za-z0-9._~%+-]{1,100} e sem
       sequência longa de dígitos (telefone/documento) nem '@';
     - caminho fora das rotas públicas conhecidas (ex.: URL digitada que
       cai na página 404) é normalizado para /404, para o texto digitado
       não virar dado de medição;
     - page_referrer é reduzido a origem + caminho, sem consulta.
     O resultado é publicado em tim_page_location/tim_page_referrer no
     dataLayer (variável do GTM) e em gtag('set', ...) como defesa em
     profundidade, sempre ANTES de o GTM ser injetado. Nenhuma coleta
     acontece aqui: sem aceite, o GTM nem é carregado. */
  var UTM_PERMITIDAS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
  var CAMINHOS_CONHECIDOS = [
    '/', '/personal-trainer-belvedere/', '/conteudos/',
    '/conteudos/six-belvedere-treinamento-personalizado/',
    '/conteudos/my-best-house-belvedere-treinamento-personalizado/',
    '/por-que-contratar-personal-trainer/', '/politica-de-privacidade/',
    '/ig/', '/fb/', '/th/', '/404.html'
  ];
  function utmSegura(valor) {
    /* Rejeita também dado pessoal formatado com separadores
       (ex.: telefone/CPF com pontos e hífens): o total de dígitos
       do valor não pode chegar a 8. */
    return typeof valor === 'string' && valor.length >= 1 && valor.length <= 100 &&
      /^[A-Za-z0-9._~%+\-]+$/.test(valor) &&
      (valor.match(/\d/g) || []).length < 8;
  }
  function sanitizarPageLocation(url) {
    try {
      var u = new URL(url);
      var caminho = CAMINHOS_CONHECIDOS.indexOf(u.pathname) !== -1 ? u.pathname : '/404';
      var params = new URLSearchParams();
      UTM_PERMITIDAS.forEach(function (chave) {
        var valor = u.searchParams.get(chave);
        if (valor !== null && utmSegura(valor)) params.set(chave, valor);
      });
      var qs = params.toString();
      return u.origin + caminho + (qs ? '?' + qs : '');
    } catch (e) { return null; }
  }
  function sanitizarPageReferrer(referrer) {
    if (!referrer) return '';
    try {
      var u = new URL(referrer);
      /* Referência de outro domínio: só a origem, sem caminho (o caminho
         externo pode conter dado pessoal). Do próprio site: origem +
         caminho conhecido, desconhecido como /404. */
      if (u.hostname !== 'fabriciotim.github.io') return u.origin + '/';
      var caminho = CAMINHOS_CONHECIDOS.indexOf(u.pathname) !== -1 ? u.pathname : '/404';
      return u.origin + caminho;
    } catch (e) { return ''; }
  }

  /* ---------- Cola de produção: consent default + GTM + cliques ---------- */
  var GTM_ID = 'GTM-N4NX7DJ3';
  var gtmInjected = false;
  function consentDefault(win) {
    win = win || (typeof window !== 'undefined' ? window : null);
    if (!win) return;
    win.dataLayer = win.dataLayer || [];
    if (typeof win.gtag !== 'function') {
      win.gtag = function () { win.dataLayer.push(arguments); };
    }
    if (!win.__timConsentDefault) {
      win.__timConsentDefault = true;
      win.gtag('consent', 'default', {
        analytics_storage: 'denied', ad_storage: 'denied',
        ad_user_data: 'denied', ad_personalization: 'denied',
        functionality_storage: 'denied', personalization_storage: 'denied',
        security_storage: 'granted', wait_for_update: 500
      });
      win.gtag('set', 'ads_data_redaction', true);
      win.gtag('set', 'url_passthrough', false);
      /* Etapa 4: page_location/page_referrer sanitizados antes do GTM.
         O GTM lê tim_page_location/tim_page_referrer (variáveis da camada
         de dados) e os aplica como parâmetros na Google Tag e nas tags de
         evento; o gtag('set', ...) é defesa em profundidade. */
      var href = win.location && win.location.href;
      var pageLocation = href ? sanitizarPageLocation(href) : null;
      var pageReferrer = sanitizarPageReferrer(
        win.document && win.document.referrer);
      if (pageLocation) {
        win.dataLayer.push({
          tim_page_location: pageLocation,
          tim_page_referrer: pageReferrer
        });
        win.gtag('set', {
          page_location: pageLocation,
          page_referrer: pageReferrer
        });
      }
    }
  }
  function loadGtmOnce(doc, win) {
    doc = doc || (typeof document !== 'undefined' ? document : null);
    win = win || (typeof window !== 'undefined' ? window : null);
    if (!doc || !win || gtmInjected || win.__timGtmCarregado) return false;
    gtmInjected = true; win.__timGtmCarregado = true;
    consentDefault(win);
    win.dataLayer.push({ 'gtm.start': new Date().getTime(), event: 'gtm.js' });
    var s = doc.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtm.js?id=' + GTM_ID;
    s.setAttribute('data-tim-gtm', GTM_ID);
    (doc.head || doc.documentElement).appendChild(s);
    return true;
  }
  var clickListenerInstalled = false;
  var handledClickEvents = typeof WeakSet !== 'undefined' ? new WeakSet() : null;
  function installClickTracking(doc, win) {
    doc = doc || document; win = win || window;
    if (clickListenerInstalled || win.__timClickTrackingInstalled) return false;
    clickListenerInstalled = true; win.__timClickTrackingInstalled = true;
    var names = { whatsapp: 'whatsapp_click', central: 'central_click',
      area_aluno: 'area_aluno_click', social: 'social_click' };
    doc.addEventListener('click', function (e) {
      if (handledClickEvents) { if (handledClickEvents.has(e)) return; handledClickEvents.add(e); }
      var a = e.target && e.target.closest ? e.target.closest('[data-track]') : null;
      if (!a || !manager) return;
      var name = names[a.getAttribute('data-track')];
      if (!name) return;
      var host = '';
      try { host = new URL(a.href).hostname; } catch (err) { host = ''; }
      manager.track(name, {
        pagina_origem: win.location ? win.location.pathname : '/',
        local_botao: a.getAttribute('data-local') || 'geral',
        modalidade: a.getAttribute('data-modalidade') || 'geral',
        rede: a.getAttribute('data-rede') || '',
        link_host: host
      });
    });
    return true;
  }

  /* ---------- Camada de navegador (banner + preferências) ---------- */
  function browserStorage() {
    return {
      read: function () {
        var m = document.cookie.match(/(?:^|;\s*)tim_consentimento=([^;]*)/);
        if (m) { try { return decodeURIComponent(m[1]); } catch (e) { return null; } }
        return null;
      },
      write: function (v) {
        var secure = location.protocol === 'https:' ? '; Secure' : '';
        document.cookie = STORAGE_KEY + '=' + encodeURIComponent(v) +
          '; Max-Age=' + (MAX_AGE_DAYS * 86400) + '; Path=/; SameSite=Lax' + secure;
      },
      clear: function () {
        document.cookie = STORAGE_KEY + '=; Max-Age=0; Path=/; SameSite=Lax';
      }
    };
  }
  function deleteGaCookies() {
    document.cookie.split(';').forEach(function (c) {
      var name = c.split('=')[0].trim();
      if (/^_ga/.test(name)) {
        var host = location.hostname;
        [host, '.' + host, ''].forEach(function (d) {
          document.cookie = name + '=; Max-Age=0; Path=/' + (d ? '; Domain=' + d : '');
        });
      }
    });
  }

  var manager = null, lastFocus = null, consentEventFired = false, expiryTimer = null;
  var consentChannel = null;
  /* Atualiza o estado visual sem roubar foco. Se as preferências
     estiverem abertas, o banner aguarda o fechamento (closePrefs o exibe
     quando não há registro), sem interromper quem usa teclado/leitor.
     Exceção: se esta sincronização ocultar o banner com o foco dentro
     dele (outra aba registrou a escolha), o foco vai ao skip link —
     nunca cai no body nem salta ao rodapé. */
  function syncConsentUi(record) {
    var sw = document.getElementById('tim-pref-analytics');
    if (sw) sw.checked = !!(record && record.analytics);
    var banner = document.getElementById('tim-banner');
    var prefs = document.getElementById('tim-prefs');
    if (!banner) return;
    if (record || (prefs && !prefs.hidden)) {
      var focoNoBanner = !banner.hidden && document.activeElement &&
        banner.contains(document.activeElement);
      banner.hidden = true;
      document.body.classList.remove('tim-banner-aberto');
      document.documentElement.style.setProperty('--tim-banner-altura', '0px');
      if (focoNoBanner && (!prefs || prefs.hidden)) {
        var topo = document.querySelector('.skip-link');
        if (topo && topo.focus) {
          try { topo.focus({ preventScroll: true }); } catch (e) { topo.focus(); }
        }
      }
    } else {
      showBanner();
    }
  }
  function broadcastConsentChange() {
    if (!consentChannel) return;
    try { consentChannel.postMessage({ tipo: 'consentimento-alterado' }); } catch (e) {}
  }
  function installConsentChannel() {
    if (consentChannel || typeof BroadcastChannel === 'undefined') return;
    try {
      consentChannel = new BroadcastChannel('tim-consentimento');
      consentChannel.onmessage = function () {
        if (!manager) return;
        manager.syncFromStorage();
        manager.checkExpiry();
        scheduleExpiryCheck();
      };
    } catch (e) { consentChannel = null; }
  }
  function scheduleExpiryCheck() {
    if (expiryTimer) { clearTimeout(expiryTimer); expiryTimer = null; }
    var rec = manager && manager.getRecord();
    if (!rec) return;
    var diff = Date.parse(rec.expiraEm) - Date.now();
    if (diff <= 0) { manager.checkExpiry(); return; }
    expiryTimer = setTimeout(function () {
      if (manager && !manager.checkExpiry()) scheduleExpiryCheck();
    }, Math.min(diff + 50, 2147483647));
  }
  function installExpiryWatchers() {
    if (window.__timExpiryWatchers) return;
    window.__timExpiryWatchers = true;
    var check = function () {
      if (!manager) return;
      manager.syncFromStorage();
      manager.checkExpiry();
      scheduleExpiryCheck();
    };
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') check();
    });
    window.addEventListener('focus', check);
    window.addEventListener('pageshow', check);
  }
  function isProductionHost() { return typeof location !== 'undefined' && location.hostname === 'fabriciotim.github.io'; }
  function initBrowser(opts) {
    opts = opts || {};
    if (manager || window.__timConsentManager) { manager = manager || window.__timConsentManager; return manager; }
    consentDefault(window);
    window.dataLayer = window.dataLayer || [];
    manager = createManager({
      storage: browserStorage(),
      loadAnalytics: opts.loadAnalytics || function () { if (isProductionHost()) loadGtmOnce(); else window.__timPreviewAnalyticsLoaded = true; },
      deleteAnalyticsCookies: deleteGaCookies,
      onRecordChange: function (record, source) {
        scheduleExpiryCheck();
        syncConsentUi(record);
        /* Avisa as outras abas sem transmitir o registro. Mudanças vindas
           de sincronização não são retransmitidas. */
        if (source !== 'sync') broadcastConsentChange();
      },
      onExpire: function (source) {
        /* consentEventFired preservado: reaceite não gera page_view duplicado.
           Vencimento detectado por sincronização não fecha preferências
           nem move foco nesta aba; syncConsentUi já atualizou switch/banner. */
        if (source === 'sync') {
          syncConsentUi(null);
          var prefsSync = document.getElementById('tim-prefs');
          var bannerSync = document.getElementById('tim-banner');
          if (prefsSync && !prefsSync.hidden && bannerSync) bannerSync.hidden = true;
          return;
        }
        var prefs = document.getElementById('tim-prefs');
        var focoNoDialogo = prefs && !prefs.hidden && document.activeElement &&
          prefs.contains(document.activeElement);
        if (prefs && !prefs.hidden) { setBackgroundInert(false); prefs.hidden = true; }
        showBanner();
        /* Vencimento com o diálogo aberto não deixa o foco cair no body. */
        if (focoNoDialogo) {
          lastFocus = null;
          var topo = document.querySelector('.skip-link');
          if (topo && topo.focus) {
            try { topo.focus({ preventScroll: true }); } catch (e) { topo.focus(); }
          }
        }
      },
      onSignals: function (signals, record) {
        window.dataLayer = window.dataLayer || [];
        if (typeof window.gtag !== 'function') {
          window.gtag = function () { window.dataLayer.push(arguments); };
        }
        /* Ordem obrigatória: o consent update entra na fila ANTES do evento,
           para a verificação analytics_storage da Google Tag já ver o novo
           estado no disparo do acionador tim_consent_update.
           O evento só é empurrado no PRIMEIRO granted do carregamento:
           eventos negados enfileirados antes do GTM carregar seriam
           reprocessados com o modelo já granted e disparariam a Google Tag
           de novo (page_view duplicado). Nos demais casos (init negado,
           recusa, revogação, reaceite), só atualização de modelo, sem nome
           de evento, para a variável de consentimento refletir o estado
           nos acionadores de clique sem gerar novo page_view. */
        if (typeof window.gtag === 'function') window.gtag('consent', 'update', signals);
        if (signals.analytics_storage === 'granted' && !consentEventFired) {
          consentEventFired = true;
          window.dataLayer.push(Object.assign({ event: 'tim_consent_update' }, signals));
        } else {
          window.dataLayer.push(Object.assign({}, signals));
        }
        document.documentElement.setAttribute('data-tim-consent',
          record ? (record.analytics ? 'aceito' : 'recusado') : 'pendente');
        if (opts.onChange) opts.onChange(record, signals);
      },
      onEvent: opts.onEvent || function (ev) { if (isProductionHost()) window.dataLayer.push(ev); else { window.__timPreviewEvents = window.__timPreviewEvents || []; window.__timPreviewEvents.push(ev); } }
    });
    window.__timConsentManager = manager;
    buildUi(opts);
    installClickTracking(document, window);
    installExpiryWatchers();
    installConsentChannel();
    var state = manager.init();
    scheduleExpiryCheck();
    if (state.needsChoice) showBanner();
    return manager;
  }
  function el(html) { var t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; }
  function buildUi(opts) {
    if (document.getElementById('tim-banner')) return;
    var policy = opts.policyUrl || '/politica-de-privacidade/';
    var banner = el(
      '<div id="tim-banner" class="tim-banner" role="region" aria-label="Consentimento de cookies" aria-live="polite" hidden>' +
      '<div class="tim-banner__texto"><p class="tim-banner__titulo"><strong>Sua privacidade</strong></p>' +
      '<p>Cookies de medição (Google Analytics) <strong>só com o seu consentimento</strong>. ' +
      'Sem publicidade. Recusar não limita a navegação.</p></div>' +
      '<div class="tim-banner__acoes">' +
      '<button type="button" class="tim-btn" data-tim="accept">Aceitar</button>' +
      '<button type="button" class="tim-btn" data-tim="reject">Recusar</button>' +
      '</div>' +
      '<div class="tim-banner__links">' +
      '<button type="button" class="tim-btn tim-btn--texto" data-tim="prefs" aria-haspopup="dialog" aria-controls="tim-prefs">Preferências</button>' +
      '<span aria-hidden="true">·</span>' +
      '<a href="' + policy + '" data-tim-policy>Política de Privacidade</a>' +
      '</div></div>');
    var dialog = el(
      '<div id="tim-prefs" class="tim-prefs" hidden><div class="tim-prefs__fundo" data-tim="close"></div>' +
      '<div class="tim-prefs__caixa" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="tim-prefs-titulo" aria-describedby="tim-prefs-descricao">' +
      '<h2 id="tim-prefs-titulo">Preferências de cookies</h2>' +
      '<p id="tim-prefs-descricao">Você pode rever ou retirar o seu consentimento a qualquer momento, sem custo e sem prejuízo da navegação.</p>' +
      '<div class="tim-pref"><div><strong>Essenciais</strong><span>Funcionamento do site e registro da sua escolha. Sempre ativos.</span></div>' +
      '<label class="tim-switch"><input type="checkbox" checked disabled aria-label="Cookies essenciais, sempre ativos"><span></span></label></div>' +
      '<div class="tim-pref"><div><strong>Medição (analytics)</strong><span>Google Analytics: visitas, páginas e cliques categóricos. Desligado por padrão.</span></div>' +
      '<label class="tim-switch"><input type="checkbox" id="tim-pref-analytics" aria-label="Cookies de medição"><span></span></label></div>' +
      '<div class="tim-prefs__acoes">' +
      '<button type="button" class="tim-btn" data-tim="save">Salvar preferências</button>' +
      '<button type="button" class="tim-btn" data-tim="accept">Aceitar</button>' +
      '<button type="button" class="tim-btn" data-tim="reject">Recusar</button>' +
      '<button type="button" class="tim-btn tim-btn--texto" data-tim="close">Fechar</button></div>' +
      '<p class="tim-prefs__link"><a href="' + policy + '" data-tim-policy>Política de Privacidade e Cookies</a></p>' +
      '</div></div>');
    /* Banner cedo no DOM (logo após o skip link): o teclado o alcança sem
       atravessar a página. Inserir não move o foco. O diálogo fica no fim. */
    var skip = document.querySelector('.skip-link');
    if (skip && skip.parentNode === document.body) skip.after(banner);
    else document.body.insertBefore(banner, document.body.firstChild);
    document.body.appendChild(dialog);
    document.addEventListener('click', function (e) {
      /* Abrir a política fecha as preferências (sem reexibir o banner). */
      if (e.target.closest('[data-tim-policy]') &&
          !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.button === 0) {
        /* Clique modificado abre a Política em outra aba e mantém o
           diálogo (e o foco) nesta página. */
        setBackgroundInert(false);
        document.getElementById('tim-prefs').hidden = true;
      }
      var b = e.target.closest('[data-tim]'); if (!b) return;
      var a = b.getAttribute('data-tim');
      if (a === 'accept') { var viaDialogo = !document.getElementById('tim-prefs').hidden; manager.accept(); hideAll(viaDialogo); }
      if (a === 'reject') { var viaDialogoR = !document.getElementById('tim-prefs').hidden; manager.reject(); hideAll(viaDialogoR); }
      if (a === 'prefs' || a === 'open-prefs') { openPrefs(b); }
      if (a === 'save') { manager.savePreferences(document.getElementById('tim-pref-analytics').checked); hideAll(true); }
      if (a === 'close') closePrefs();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !dialog.hidden) closePrefs();
      if (e.key === 'Tab' && !dialog.hidden) { /* foco contido no diálogo */
        var f = dialog.querySelectorAll('button:not([disabled]),input:not([disabled]),a[href]');
        if (!f.length) return;
        var first = f[0], last = f[f.length - 1];
        var caixa = dialog.querySelector('.tim-prefs__caixa');
        var ativo = document.activeElement;
        /* A caixa (tabindex=-1) recebe o foco inicial e faz parte do ciclo:
           Shift+Tab a partir dela vai ao último controle, sem escapar. */
        if (e.shiftKey && (ativo === first || ativo === caixa || !dialog.contains(ativo))) {
          e.preventDefault(); last.focus();
        }
        else if (!e.shiftKey && (ativo === last || !dialog.contains(ativo))) {
          e.preventDefault(); first.focus();
        }
      }
    });
  }
  function showBanner() {
    var b = document.getElementById('tim-banner'); b.hidden = false;
    document.body.classList.add('tim-banner-aberto');
    document.documentElement.style.setProperty('--tim-banner-altura', b.offsetHeight + 'px');
    if (!showBanner._resize) { showBanner._resize = true;
      window.addEventListener('resize', function () {
        if (!b.hidden) document.documentElement.style.setProperty(
          '--tim-banner-altura', b.offsetHeight + 'px'); }); }
  }
  function setBackgroundInert(on) {
    var dialog = document.getElementById('tim-prefs');
    Array.prototype.forEach.call(document.body.children, function (child) {
      if (child === dialog) return;
      if (on) { child.setAttribute('inert', ''); child.setAttribute('aria-hidden', 'true'); }
      else { child.removeAttribute('inert'); child.removeAttribute('aria-hidden'); }
    });
  }
  /* Retorno de foco estável: volta ao elemento que abriu as preferências
     somente se ele seguir visível; se ele ficou oculto (ex.: botão do banner
     após salvar) ou nunca recebeu foco (clique no Safari), vai ao botão
     "Preferências de cookies" do rodapé, sem rolar a página. */
  function restoreFocus() {
    var target = (lastFocus && lastFocus !== document.body) ? lastFocus : null;
    var usable = target && target.focus && document.contains(target) &&
      !target.closest('[hidden]') && target.getClientRects().length > 0;
    if (!usable) target = document.querySelector('footer [data-tim="open-prefs"]');
    if (target && target.focus) {
      try { target.focus({ preventScroll: true }); } catch (e) { target.focus(); }
    }
    lastFocus = null;
  }
  function hideAll(viaDialogo) {
    setBackgroundInert(false);
    document.getElementById('tim-banner').hidden = true;
    document.getElementById('tim-prefs').hidden = true;
    document.body.classList.remove('tim-banner-aberto');
    document.documentElement.style.setProperty('--tim-banner-altura', '0px');
    if (viaDialogo) { restoreFocus(); return; }
    /* Aceitar/Recusar direto no banner: foco volta ao topo lógico
       (skip link), sem saltar ao rodapé nem pular o conteúdo. */
    lastFocus = null;
    var topo = document.querySelector('.skip-link');
    if (topo && topo.focus) {
      try { topo.focus({ preventScroll: true }); } catch (e) { topo.focus(); }
    }
  }
  function openPrefs(opener) {
    lastFocus = (opener && opener !== document.body) ? opener
      : (document.activeElement !== document.body ? document.activeElement : null);
    manager.syncFromStorage();
    manager.checkExpiry();
    scheduleExpiryCheck();
    var rec = manager.getRecord();
    document.getElementById('tim-pref-analytics').checked = !!(rec && rec.analytics);
    document.getElementById('tim-prefs').hidden = false;
    setBackgroundInert(true);
    document.querySelector('.tim-prefs__caixa').focus();
  }
  function closePrefs() {
    setBackgroundInert(false);
    document.getElementById('tim-prefs').hidden = true;
    if (!manager.getRecord()) showBanner();
    restoreFocus();
  }
  return {
    VERSION: VERSION, createRecord: createRecord, parseRecord: parseRecord,
    stripResetParam: stripResetParam,
    sanitizarPageLocation: sanitizarPageLocation,
    sanitizarPageReferrer: sanitizarPageReferrer,
    consentSignals: consentSignals, createManager: createManager,
    init: initBrowser,
    getManager: function () { return manager; },
    syncFromStorage: function () { return manager ? manager.syncFromStorage() : false; },
    checkExpiry: function () { return manager ? manager.checkExpiry() : false; },
    openPreferences: function () { if (manager) openPrefs(); },
    closePreferences: function () { var d = document.getElementById('tim-prefs'); if (d && !d.hidden) closePrefs(); },
    resetForPreview: function () { browserStorage().clear(); location.reload(); },
    _test: { consentDefault: consentDefault, loadGtmOnce: loadGtmOnce,
      installClickTracking: installClickTracking, GTM_ID: GTM_ID }
  };
});

/* Auto-init no site (script defer): banner + consentimento + cliques. */
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  var timBoot = function () { window.TimConsent.init({ policyUrl: '/politica-de-privacidade/' }); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', timBoot);
  else timBoot();
}
