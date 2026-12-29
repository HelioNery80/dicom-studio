/*
 * licenca-supabase.js - portão de login + licença do DICOM Studio (Supabase).
 *
 * Autenticação por E-MAIL REAL: cadastro com confirmação por e-mail,
 * login por e-mail + senha e recuperação de senha por e-mail.
 * Sem login e licença ATIVA, um overlay de tela cheia bloqueia o app e
 * window.DS_LIC não é definido. Com a licença ativa, o overlay some e é
 * disparado o evento 'ds-licenca-ativa' em document.
 *
 * Ordem de carregamento no HTML:
 *   1) https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2
 *   2) config.js
 *   3) licenca-supabase.js
 */
(function () {
  'use strict';

  var CHAVE_SEGREDO = 'ds_clinic_secret'; // segredo local p/ HMAC do paciente (nunca enviado)

  var overlay = null, caixa = null, sairBtn = null, ocupado = false, chaveHmac = null;

  // ---------- estilo ----------
  function injetarEstilo() {
    var css =
      '.ds-lic-overlay{position:fixed;inset:0;z-index:2147483646;background:#07090b;color:#e6edf3;' +
      'display:flex;align-items:center;justify-content:center;font-family:system-ui,sans-serif}' +
      '.ds-lic-box{width:min(380px,90vw);display:flex;flex-direction:column;gap:12px}' +
      '.ds-lic-box h1{margin:0;font-size:22px;text-align:center}' +
      '.ds-lic-box input{padding:10px;border-radius:6px;border:1px solid #2a3340;background:#0d1117;color:#e6edf3;font-size:15px}' +
      '.ds-lic-box button{padding:10px;border-radius:6px;border:0;background:#2f81f7;color:#fff;font-size:15px;cursor:pointer}' +
      '.ds-lic-box button:disabled{opacity:.6;cursor:wait}' +
      '.ds-lic-link{background:none !important;color:#7ab8ff !important;text-decoration:underline;padding:4px !important;font-size:14px !important}' +
      '.ds-lic-msg{min-height:20px;font-size:14px;text-align:center;color:#f0b429}' +
      '.ds-lic-ok{color:#3fb950 !important}' +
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
  function campo(tipo, placeholder, autocomplete) {
    var i = document.createElement('input');
    i.type = tipo; i.placeholder = placeholder; i.autocomplete = autocomplete;
    return i;
  }
  function botao(texto) {
    var b = document.createElement('button');
    b.type = 'button'; b.textContent = texto;
    return b;
  }
  function link(texto, acao) {
    var a = document.createElement('button');
    a.type = 'button'; a.className = 'ds-lic-link'; a.textContent = texto;
    a.addEventListener('click', acao);
    return a;
  }
  function criarMsg(texto) {
    var m = document.createElement('div');
    m.className = 'ds-lic-msg'; m.textContent = texto || '';
    return m;
  }

  async function ocupar(btn, msg, fn) {
    if (ocupado) return;
    ocupado = true; btn.disabled = true;
    try { await fn(); }
    catch (e) { msg.textContent = 'Falha de conexão. Tente novamente.'; }
    finally { ocupado = false; btn.disabled = false; }
  }

  function emailValido(v) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test((v || '').trim());
  }
  function redirect() { return location.href.split('#')[0].split('?')[0]; }

  // ---------- telas ----------
  function telaEntrar() {
    if (!caixa) return;
    caixa.innerHTML = '';
    var email = campo('email', 'E-mail', 'username');
    var senha = campo('password', 'Senha', 'current-password');
    var entrarBtn = botao('Entrar');
    var esqueci = link('Esqueci minha senha', telaRecuperar);
    var criar = link('Criar conta', telaCadastro);
    var msg = criarMsg('');

    var enviar = function () {
      ocupar(entrarBtn, msg, async function () {
        if (!emailValido(email.value)) { msg.textContent = 'Informe um e-mail válido.'; return; }
        if (!senha.value) { msg.textContent = 'Informe a senha.'; return; }
        var r = await window.DS_SB.auth.signInWithPassword({
          email: email.value.trim().toLowerCase(), password: senha.value
        });
        if (r.error) { msg.textContent = mensagemErro(r.error); return; }
        await verificarLicenca(r.data.user);
      });
    };
    entrarBtn.addEventListener('click', enviar);
    senha.addEventListener('keydown', function (e) { if (e.key === 'Enter') enviar(); });

    caixa.append(titulo(), email, senha, entrarBtn, esqueci, criar, msg);
    email.focus();
  }

  function telaCadastro() {
    caixa.innerHTML = '';
    var email = campo('email', 'E-mail', 'username');
    var senha = campo('password', 'Senha (mínimo 8 caracteres)', 'new-password');
    var clinica = campo('text', 'Nome da clínica', 'organization');
    var criarBtn = botao('Criar conta');
    var voltar = link('Voltar para entrar', telaEntrar);
    var msg = criarMsg('');

    criarBtn.addEventListener('click', function () {
      ocupar(criarBtn, msg, async function () {
        if (!emailValido(email.value)) { msg.textContent = 'Informe um e-mail válido.'; return; }
        if (senha.value.length < 8) { msg.textContent = 'A senha precisa ter no mínimo 8 caracteres.'; return; }
        if (!clinica.value.trim()) { msg.textContent = 'Informe o nome da clínica.'; return; }
        var r = await window.DS_SB.auth.signUp({
          email: email.value.trim().toLowerCase(),
          password: senha.value,
          options: { data: { clinica: clinica.value.trim() }, emailRedirectTo: redirect() }
        });
        if (r.error) { msg.textContent = mensagemErro(r.error); return; }
        if (r.data.session) {
          // Confirmação de e-mail desligada: já entra.
          await verificarLicenca(r.data.user);
        } else {
          telaStatus('Enviamos um e-mail de confirmação para ' + email.value.trim().toLowerCase() +
            '. Confirme o cadastro, depois entre. Sua conta fica aguardando a liberação do administrador.');
        }
      });
    });

    caixa.append(titulo(), email, senha, clinica, criarBtn, voltar, msg);
    email.focus();
  }

  function telaRecuperar() {
    caixa.innerHTML = '';
    var email = campo('email', 'Seu e-mail', 'username');
    var enviarBtn = botao('Enviar link de recuperação');
    var voltar = link('Voltar para entrar', telaEntrar);
    var msg = criarMsg('');

    enviarBtn.addEventListener('click', function () {
      ocupar(enviarBtn, msg, async function () {
        if (!emailValido(email.value)) { msg.textContent = 'Informe um e-mail válido.'; return; }
        var r = await window.DS_SB.auth.resetPasswordForEmail(
          email.value.trim().toLowerCase(), { redirectTo: redirect() });
        if (r.error) { msg.textContent = mensagemErro(r.error); return; }
        msg.className = 'ds-lic-msg ds-lic-ok';
        msg.textContent = 'Se o e-mail existir, enviamos um link para redefinir a senha.';
      });
    });

    caixa.append(titulo(), email, enviarBtn, voltar, msg);
    email.focus();
  }

  // Mostrada quando o usuário volta pelo link de recuperação de senha.
  function telaNovaSenha() {
    if (!caixa) return;
    caixa.innerHTML = '';
    var s1 = campo('password', 'Nova senha (mínimo 8)', 'new-password');
    var s2 = campo('password', 'Repita a nova senha', 'new-password');
    var salvarBtn = botao('Salvar nova senha');
    var msg = criarMsg('Defina a nova senha.');

    salvarBtn.addEventListener('click', function () {
      ocupar(salvarBtn, msg, async function () {
        if (s1.value.length < 8) { msg.textContent = 'A senha precisa ter no mínimo 8 caracteres.'; return; }
        if (s1.value !== s2.value) { msg.textContent = 'As senhas não conferem.'; return; }
        var r = await window.DS_SB.auth.updateUser({ password: s1.value });
        if (r.error) { msg.textContent = mensagemErro(r.error); return; }
        await verificarSessao();
      });
    });

    caixa.append(titulo(), s1, s2, salvarBtn, msg);
    s1.focus();
  }

  function telaStatus(texto, opts) {
    if (!caixa) return;
    caixa.innerHTML = '';
    var revalidar = botao('Verificar novamente');
    var voltar = link('Entrar com outra conta', function () { telaEntrar(); });
    revalidar.addEventListener('click', function () { ocupar(revalidar, msg, verificarSessao); });
    var msg = criarMsg(texto);
    caixa.append(titulo(), msg, revalidar, voltar);
    // Teste de 7 dias (sem exportação): inicia a licença de avaliação uma vez por conta.
    if (opts && opts.trial) {
      var trialBtn = botao('Testar 7 dias grátis (sem exportar)');
      trialBtn.addEventListener('click', function () {
        ocupar(trialBtn, msg, async function () {
          var r = await window.DS_SB.rpc('ds_iniciar_trial');
          if (r.error) { msg.textContent = 'Não foi possível iniciar o teste. Tente novamente.'; return; }
          if (r.data === 'indisponivel') { msg.textContent = 'Este teste não está disponível para esta conta.'; return; }
          await verificarSessao();
        });
      });
      caixa.append(trialBtn);
    }
    // Na conta pendente, mostra os planos para assinar (checkout abre em nova aba).
    if (opts && opts.planos && window.DS_PAGAMENTO && typeof DS_PAGAMENTO.renderPlanos === 'function') {
      var planos = document.createElement('div');
      planos.style.cssText = 'margin-top:14px;width:100%;max-height:48vh;overflow:auto';
      caixa.append(planos);
      try { DS_PAGAMENTO.renderPlanos(planos, { compact: true }); } catch (e) {}
    }
  }

  // ---------- auth e licença ----------
  function mensagemErro(err) {
    var m = ((err && err.message) || '').toLowerCase();
    if (m.indexOf('not confirmed') !== -1 || m.indexOf('confirm') !== -1) return 'Confirme seu e-mail antes de entrar (veja a caixa de entrada).';
    if (m.indexOf('invalid login') !== -1 || m.indexOf('invalid') !== -1) return 'E-mail ou senha incorretos.';
    if (m.indexOf('already') !== -1 || m.indexOf('registered') !== -1) return 'Este e-mail já tem conta. Tente entrar ou recuperar a senha.';
    if (m.indexOf('password') !== -1) return 'A senha precisa ter no mínimo 8 caracteres.';
    if (m.indexOf('rate') !== -1 || m.indexOf('too many') !== -1) return 'Muitas tentativas. Aguarde um pouco.';
    return 'Não foi possível concluir. Tente novamente.';
  }

  async function verificarSessao() {
    var s = await window.DS_SB.auth.getSession();
    if (s.data && s.data.session) await verificarLicenca(s.data.session.user);
    else telaEntrar();
  }

  async function verificarLicenca(user) {
    // Garante a linha de licença (pendente) desta conta, de forma idempotente.
    try {
      var cl = (user.user_metadata && user.user_metadata.clinica) || '';
      await window.DS_SB.rpc('ds_registrar_conta', { p_clinica: cl });
    } catch (e) {}

    var r = await window.DS_SB.from('ds_licencas').select('*').eq('user_id', user.id).maybeSingle();
    if (r.error) { telaStatus('Erro ao verificar a licença. Tente novamente.'); return; }
    var lic = r.data;
    if (!lic || lic.status === 'pendente') { telaStatus('Conta pendente. Teste grátis por 7 dias (sem exportação) ou assine um plano — após o pagamento a Nery Solution libera o seu acesso.', { trial: true, planos: true }); return; }
    if (lic.status === 'suspensa') { telaStatus('Licença suspensa. Fale com o administrador.'); return; }
    if (lic.status !== 'ativa') { telaStatus('Licença inativa. Fale com o administrador.'); return; }
    // Licença com validade vencida (ex.: fim do teste de 7 dias).
    var hoje = new Date().toISOString().slice(0, 10);
    if (lic.validade && String(lic.validade).slice(0, 10) < hoje) {
      telaStatus('Seu período de teste terminou. Assine um plano para voltar a usar e liberar a exportação.', { planos: true });
      return;
    }
    liberar(user, lic);
  }

  function liberar(user, lic) {
    var clinica = lic.clinica || (user.user_metadata && user.user_metadata.clinica) || '';
    window.DS_LIC = {
      ativa: true, status: lic.status, clinica: clinica, plano: lic.plano,
      export: lic.export === true, aes: Array.isArray(lic.aes) ? lic.aes : [], cota_mes: lic.cota_mes,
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
      clinica: clinica, potencia: potencia, exames: exames, paciente_hash: hash
    });
    return { ok: !r.error, erro: r.error ? r.error.message : null };
  }

  // ---------- paciente_hash (HMAC-SHA256, 16 hex) ----------
  function bytesParaBase64(bytes) {
    var s = ''; for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]); return btoa(s);
  }
  function base64ParaBytes(b64) {
    var s = atob(b64), u = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u;
  }
  async function obterChaveHmac() {
    if (chaveHmac) return chaveHmac;
    var b64 = localStorage.getItem(CHAVE_SEGREDO), bytes;
    if (!b64) { bytes = crypto.getRandomValues(new Uint8Array(32)); localStorage.setItem(CHAVE_SEGREDO, bytesParaBase64(bytes)); }
    else { bytes = base64ParaBytes(b64); }
    chaveHmac = await crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return chaveHmac;
  }
  async function pacienteHash(patientId, studyDate) {
    var chave = await obterChaveHmac();
    var msg = new TextEncoder().encode(patientId + '|' + studyDate);
    var sig = await crypto.subtle.sign('HMAC', chave, msg);
    return Array.from(new Uint8Array(sig)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('').slice(0, 16);
  }

  // ---------- sair ----------
  async function sair() {
    try { if (window.DS_SB) await window.DS_SB.auth.signOut(); } finally { location.reload(); }
  }

  // ---------- inicialização ----------
  function iniciar() {
    montar();
    if (!window.DS_SUPABASE || !window.supabase || !window.supabase.createClient) {
      telaStatus('Configuração do Supabase ausente. Verifique config.js e a biblioteca supabase-js.'); return;
    }
    if (!window.crypto || !window.crypto.subtle) {
      telaStatus('Este navegador não oferece criptografia segura. Abra o app por HTTPS ou localhost.'); return;
    }
    window.DS_SB = window.supabase.createClient(
      window.DS_SUPABASE.url, window.DS_SUPABASE.key,
      { auth: { detectSessionInUrl: false, flowType: 'implicit', persistSession: true } }
    );

    window.DS_SB.auth.onAuthStateChange(function (evento) {
      if (evento === 'PASSWORD_RECOVERY') telaNovaSenha();
    });

    // Links de e-mail (recuperação, confirmação, magic link) chegam com o token
    // no #hash. Tratamos aqui, sem depender do detectSessionInUrl do supabase-js.
    var hp = new URLSearchParams((location.hash || '').replace(/^#/, ''));
    var tipo = hp.get('type'), at = hp.get('access_token'), rt = hp.get('refresh_token');
    var limparHash = function () { try { history.replaceState(null, '', location.pathname + location.search); } catch (_) {} };

    if (at && rt) {
      if (tipo === 'recovery') {
        // Recuperação de senha: abre a tela de nova senha e ativa a sessão.
        telaNovaSenha();
        window.DS_SB.auth.setSession({ access_token: at, refresh_token: rt }).then(limparHash);
        return;
      }
      // Confirmação de cadastro / magic link: entra e segue para a checagem de licença.
      window.DS_SB.auth.setSession({ access_token: at, refresh_token: rt })
        .then(function () { limparHash(); verificarSessao(); });
      return;
    }

    verificarSessao();
  }

  if (document.readyState === 'complete') iniciar();
  else window.addEventListener('load', iniciar);
})();
