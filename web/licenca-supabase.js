/*
 * licenca-supabase.js - portão de login + licença do DICOM Studio (Supabase).
 *
 * Sem login e licença ATIVA, um overlay de tela cheia bloqueia o app e
 * window.DS_LIC não é definido. Quando a licença fica ativa, o overlay some
 * e é disparado o evento 'ds-licenca-ativa' em document.
 *
 * Ordem de carregamento no HTML:
 *   1) https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2
 *   2) config.js
 *   3) licenca-supabase.js
 */
(function () {
  'use strict';

  // Domínio sintético: o "login" vira e-mail só para o Supabase Auth.
  var DOMINIO = '@licenca.dicom-studio.app';
  // Segredo local (32 bytes, base64) usado no HMAC do paciente. Nunca é enviado.
  var CHAVE_SEGREDO = 'ds_clinic_secret';

  var overlay = null;   // div de bloqueio
  var caixa = null;     // conteúdo central do overlay
  var sairBtn = null;   // botão "Sair" no canto
  var ocupado = false;  // evita envio duplicado
  var chaveHmac = null; // CryptoKey em cache

  // ---------- estilo ----------
  function injetarEstilo() {
    var css =
      '.ds-lic-overlay{position:fixed;inset:0;z-index:2147483646;background:#07090b;color:#e6edf3;' +
      'display:flex;align-items:center;justify-content:center;font-family:system-ui,sans-serif}' +
      '.ds-lic-box{width:min(360px,90vw);display:flex;flex-direction:column;gap:12px}' +
      '.ds-lic-box h1{margin:0;font-size:22px;text-align:center}' +
      '.ds-lic-box input{padding:10px;border-radius:6px;border:1px solid #2a3340;background:#0d1117;color:#e6edf3;font-size:15px}' +
      '.ds-lic-box button{padding:10px;border-radius:6px;border:0;background:#2f81f7;color:#fff;font-size:15px;cursor:pointer}' +
      '.ds-lic-box button:disabled{opacity:.6;cursor:wait}' +
      '.ds-lic-link{background:none !important;color:#7ab8ff !important;text-decoration:underline;padding:4px !important;font-size:14px !important}' +
      '.ds-lic-msg{min-height:20px;font-size:14px;text-align:center;color:#f0b429}' +
      '.ds-lic-sair{position:fixed;top:8px;right:8px;z-index:2147483647;padding:6px 12px;border-radius:6px;' +
      'border:1px solid #2a3340;background:#0d1117;color:#e6edf3;cursor:pointer;font-size:13px}';
    var st = document.createElement('style');
    st.textContent = css;
    document.head.appendChild(st);
  }

  // ---------- helpers de tela ----------
  function montar() {
    injetarEstilo();
    overlay = document.createElement('div');
    overlay.className = 'ds-lic-overlay';
    caixa = document.createElement('div');
    caixa.className = 'ds-lic-box';
    overlay.appendChild(caixa);
    document.body.appendChild(overlay);

    // Botão Sair fica sempre visível (bloqueado ou liberado).
    sairBtn = document.createElement('button');
    sairBtn.className = 'ds-lic-sair';
    sairBtn.textContent = 'Sair';
    sairBtn.addEventListener('click', sair);
    document.body.appendChild(sairBtn);
  }

  function titulo() {
    var h = document.createElement('h1');
    h.textContent = 'DICOM Studio';
    return h;
  }

  function criarCampo(tipo, placeholder, autocomplete) {
    var i = document.createElement('input');
    i.type = tipo;
    i.placeholder = placeholder;
    i.autocomplete = autocomplete;
    return i;
  }

  function criarBotao(texto) {
    var b = document.createElement('button');
    b.type = 'button';
    b.textContent = texto;
    return b;
  }

  function criarLink(texto, acao) {
    var a = document.createElement('button');
    a.type = 'button';
    a.className = 'ds-lic-link';
    a.textContent = texto;
    a.addEventListener('click', acao);
    return a;
  }

  function criarMsg(texto) {
    var m = document.createElement('div');
    m.className = 'ds-lic-msg';
    m.textContent = texto || '';
    return m;
  }

  // Roda fn com trava anti-duplo-clique; erro de rede vira mensagem curta.
  async function ocupar(botao, msg, fn) {
    if (ocupado) return;
    ocupado = true;
    botao.disabled = true;
    try {
      await fn();
    } catch (e) {
      msg.textContent = 'Falha de conexão. Tente novamente.';
    } finally {
      ocupado = false;
      botao.disabled = false;
    }
  }

  // Tela de entrada.
  function telaEntrar() {
    caixa.innerHTML = '';
    var login = criarCampo('text', 'Login', 'username');
    var senha = criarCampo('password', 'Senha', 'current-password');
    var entrarBtn = criarBotao('Entrar');
    var criar = criarLink('Criar conta', telaCadastro);
    var msg = criarMsg('');

    var enviar = function () {
      ocupar(entrarBtn, msg, async function () {
        var nome = normalizarLogin(login.value);
        if (!nome) { msg.textContent = 'Login inválido. Use 3 ou mais letras, números, ponto, traço ou underline.'; return; }
        if (!senha.value) { msg.textContent = 'Informe a senha.'; return; }
        var r = await window.DS_SB.auth.signInWithPassword({ email: nome + DOMINIO, password: senha.value });
        if (r.error) { msg.textContent = mensagemErro(r.error); return; }
        await verificarLicenca(r.data.user);
      });
    };
    entrarBtn.addEventListener('click', enviar);
    senha.addEventListener('keydown', function (e) { if (e.key === 'Enter') enviar(); });

    caixa.append(titulo(), login, senha, entrarBtn, criar, msg);
    login.focus();
  }

  // Tela de cadastro.
  function telaCadastro() {
    caixa.innerHTML = '';
    var login = criarCampo('text', 'Login', 'username');
    var senha = criarCampo('password', 'Senha (mínimo 8 caracteres)', 'new-password');
    var clinica = criarCampo('text', 'Nome da clínica', 'organization');
    var criarBtn = criarBotao('Criar conta');
    var voltar = criarLink('Voltar para entrar', telaEntrar);
    var msg = criarMsg('');

    criarBtn.addEventListener('click', function () {
      ocupar(criarBtn, msg, async function () {
        var nome = normalizarLogin(login.value);
        if (!nome) { msg.textContent = 'Login inválido. Use 3 ou mais letras, números, ponto, traço ou underline.'; return; }
        if (senha.value.length < 8) { msg.textContent = 'A senha precisa ter no mínimo 8 caracteres.'; return; }
        if (!clinica.value.trim()) { msg.textContent = 'Informe o nome da clínica.'; return; }
        var r = await window.DS_SB.auth.signUp({
          email: nome + DOMINIO,
          password: senha.value,
          options: { data: { clinica: clinica.value.trim() } }
        });
        if (r.error) { msg.textContent = mensagemErro(r.error); return; }
        // Cria a licença "pendente" desta conta (sem gatilho em auth.users).
        if (r.data.session) {
          try { await window.DS_SB.rpc('ds_registrar_conta', { p_clinica: clinica.value.trim() }); } catch (e) {}
        }
        // Sem sessão (confirmação de e-mail ligada): aguarda o administrador.
        if (!r.data.session) { telaStatus('Conta criada. Aguarde a liberação do administrador e depois entre.'); return; }
        await verificarLicenca(r.data.user);
      });
    });

    caixa.append(titulo(), login, senha, clinica, criarBtn, voltar, msg);
    login.focus();
  }

  // Tela de bloqueio com mensagem e botão para revalidar.
  function telaStatus(texto) {
    caixa.innerHTML = '';
    var revalidar = criarBotao('Verificar novamente');
    revalidar.addEventListener('click', function () {
      ocupar(revalidar, msg, verificarSessao);
    });
    var msg = criarMsg(texto);
    caixa.append(titulo(), msg, revalidar);
  }

  // ---------- auth e licença ----------
  function normalizarLogin(valor) {
    var n = (valor || '').trim().toLowerCase();
    return /^[a-z0-9._-]{3,}$/.test(n) ? n : '';
  }

  function mensagemErro(err) {
    var m = ((err && err.message) || '').toLowerCase();
    if (m.indexOf('invalid login') !== -1) return 'Login ou senha incorretos.';
    if (m.indexOf('already') !== -1 || m.indexOf('registered') !== -1) return 'Este login já existe.';
    if (m.indexOf('password') !== -1) return 'A senha precisa ter no mínimo 8 caracteres.';
    if (m.indexOf('rate') !== -1 || m.indexOf('too many') !== -1) return 'Muitas tentativas. Aguarde um pouco.';
    return 'Não foi possível concluir. Tente novamente.';
  }

  // Se já existe sessão salva, valida a licença direto; senão mostra a tela de entrada.
  async function verificarSessao() {
    var s = await window.DS_SB.auth.getSession();
    if (s.data && s.data.session) {
      await verificarLicenca(s.data.session.user);
    } else {
      telaEntrar();
    }
  }

  async function verificarLicenca(user) {
    var r = await window.DS_SB.from('ds_licencas').select('*').eq('user_id', user.id).maybeSingle();
    if (r.error) { telaStatus('Erro ao verificar a licença. Tente novamente.'); return; }
    var lic = r.data;
    if (!lic || lic.status === 'pendente') { telaStatus('Conta aguardando liberação do administrador.'); return; }
    if (lic.status === 'suspensa') { telaStatus('Licença suspensa. Fale com o administrador.'); return; }
    if (lic.status !== 'ativa') { telaStatus('Licença inativa. Fale com o administrador.'); return; }
    liberar(user, lic);
  }

  // Licença ativa: define DS_LIC, remove o bloqueio e avisa o app.
  function liberar(user, lic) {
    var clinica = lic.clinica || (user.user_metadata && user.user_metadata.clinica) || '';
    window.DS_LIC = {
      ativa: true,
      status: lic.status,
      clinica: clinica,
      plano: lic.plano,
      export: lic.export === true,
      aes: Array.isArray(lic.aes) ? lic.aes : [],
      cota_mes: lic.cota_mes,
      // Registra um exame de uso. Não envia o paciente, só o HMAC truncado.
      registrarUso: function (potencia, patientId, studyDate, exames = 1) {
        return registrarUso(clinica, potencia, patientId, studyDate, exames);
      }
    };
    if (overlay) overlay.remove();
    overlay = null;
    document.dispatchEvent(new CustomEvent('ds-licenca-ativa'));
  }

  async function registrarUso(clinica, potencia, patientId, studyDate, exames) {
    var hash = await pacienteHash(String(patientId), String(studyDate));
    var r = await window.DS_SB.from('ds_uso').insert({
      clinica: clinica,
      potencia: potencia,
      exames: exames,
      paciente_hash: hash
    });
    return { ok: !r.error, erro: r.error ? r.error.message : null };
  }

  // ---------- paciente_hash (HMAC-SHA256, 16 hex) ----------
  function bytesParaBase64(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  }

  function base64ParaBytes(b64) {
    var s = atob(b64);
    var u = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
    return u;
  }

  // Gera o segredo da clínica uma vez, guarda em localStorage e reutiliza.
  async function obterChaveHmac() {
    if (chaveHmac) return chaveHmac;
    var b64 = localStorage.getItem(CHAVE_SEGREDO);
    var bytes;
    if (!b64) {
      bytes = crypto.getRandomValues(new Uint8Array(32));
      localStorage.setItem(CHAVE_SEGREDO, bytesParaBase64(bytes));
    } else {
      bytes = base64ParaBytes(b64);
    }
    chaveHmac = await crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return chaveHmac;
  }

  async function pacienteHash(patientId, studyDate) {
    var chave = await obterChaveHmac();
    var msg = new TextEncoder().encode(patientId + '|' + studyDate);
    var assinatura = await crypto.subtle.sign('HMAC', chave, msg);
    var hex = Array.from(new Uint8Array(assinatura))
      .map(function (b) { return b.toString(16).padStart(2, '0'); })
      .join('');
    return hex.slice(0, 16);
  }

  // ---------- sair ----------
  async function sair() {
    try {
      if (window.DS_SB) await window.DS_SB.auth.signOut();
    } finally {
      location.reload();
    }
  }

  // ---------- inicialização ----------
  function iniciar() {
    montar();

    if (!window.DS_SUPABASE || !window.supabase || !window.supabase.createClient) {
      telaStatus('Configuração do Supabase ausente. Verifique config.js e a biblioteca supabase-js.');
      return;
    }
    if (!window.crypto || !window.crypto.subtle) {
      telaStatus('Este navegador não oferece criptografia segura. Abra o app por HTTPS ou localhost.');
      return;
    }

    window.DS_SB = window.supabase.createClient(window.DS_SUPABASE.url, window.DS_SUPABASE.key);
    verificarSessao();
  }

  if (document.readyState === 'complete') {
    iniciar();
  } else {
    window.addEventListener('load', iniciar);
  }
})();
