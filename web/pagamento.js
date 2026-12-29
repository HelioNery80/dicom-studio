/*
 * pagamento.js - Módulo de pagamento do "DICOM Studio" (JS puro, sem build).
 *
 * Formato: "Web Purchase Link" do RevenueCat Web Billing + checkout do Paddle.
 * Cada plano tem um link de checkout (pay.rev.cat/...). Ao clicar em "Assinar"
 * ou "Contratar", o checkout abre em NOVA ABA.
 *
 * A liberação do acesso é MANUAL: o admin ativa a licença depois do pagamento.
 * Por isso este módulo não usa o SDK do RevenueCat nem checa entitlement.
 *
 * Expõe duas globais em window:
 *   - window.DS_PAGAMENTO_CONFIG
 *   - window.DS_PAGAMENTO
 */
(function () {
  'use strict';

  /* =====================================================================
   * CONFIG - edite aqui
   * ---------------------------------------------------------------------
   * rcKeyWeb: chave pública do RevenueCat Web (começa com "pdl_").
   *           É OPCIONAL, pois este módulo não usa o SDK. Pode ficar vazia.
   *
   * Onde colar os links de checkout (pay.rev.cat/...):
   *   no campo `link` de cada plano na lista PLANOS, logo abaixo.
   *   Enquanto `link` estiver vazio, o botão do plano fica desabilitado
   *   com o texto "Link em configuração".
   * ===================================================================== */
  window.DS_PAGAMENTO_CONFIG = {
    rcKeyWeb: '' /* chave pública pdl_ do RevenueCat Web (opcional) */
  };

  /* =====================================================================
   * PLANOS (B2B do DICOM Studio)
   * Cole cada link pay.rev.cat/... no campo `link` do plano correspondente.
   * ===================================================================== */
  var PLANOS = [
    { id: 'avulso',    nome: 'Avulso',      preco: 'R$ 6',     periodo: 'por exame', limite: 'Pague só pelo que usar', trial: '',              destaque: false, link: '' /* cole o link pay.rev.cat/... aqui */ },
    { id: 'essencial', nome: 'Essencial',   preco: 'R$ 1.200', periodo: '/mês',      limite: 'Até 400 exames/mês',     trial: '7 dias grátis', destaque: false, link: '' /* cole o link pay.rev.cat/... aqui */ },
    { id: 'plus',      nome: 'Plus',        preco: 'R$ 3.900', periodo: '/mês',      limite: 'Até 1.500 exames/mês',   trial: '7 dias grátis', destaque: true,  link: '' /* cole o link pay.rev.cat/... aqui */ },
    { id: 'rede',      nome: 'Rede',        preco: 'R$ 7.900', periodo: '/mês',      limite: 'Rede / ilimitado',       trial: '7 dias grátis', destaque: false, link: '' /* cole o link pay.rev.cat/... aqui */ },
    { id: 'setup',     nome: 'Implantação', preco: 'R$ 1.500', periodo: 'única',     limite: 'Setup inicial',          trial: '',              destaque: false, link: '' /* cole o link pay.rev.cat/... aqui */ }
  ];

  var ESTILO_ID = 'ds-pg-style';
  var TEXTO_RODAPE = 'Pagamento seguro via Paddle. Após o pagamento, seu acesso é liberado pela Nery Solution.';

  /* Injeta o <style> do módulo uma única vez. */
  function injetarEstilo() {
    if (document.getElementById(ESTILO_ID)) return;
    var css = [
      '.ds-pg-grid{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;}',
      '.ds-pg-card{position:relative;background:#0d1117;border:1px solid #2a3340;border-radius:12px;padding:20px;color:#e6edf3;display:flex;flex-direction:column;gap:8px;box-sizing:border-box;}',
      '.ds-pg-card--destaque{border-color:#2f81f7;box-shadow:0 0 0 1px #2f81f7 inset;}',
      '.ds-pg-selo{position:absolute;top:-10px;right:14px;background:#2f81f7;color:#07090b;font-size:12px;font-weight:700;padding:3px 10px;border-radius:999px;}',
      '.ds-pg-trial{align-self:flex-start;background:rgba(63,185,80,.15);color:#3fb950;border:1px solid #3fb950;font-size:12px;padding:2px 8px;border-radius:999px;}',
      '.ds-pg-nome{font-size:18px;font-weight:600;margin:0;}',
      '.ds-pg-preco{font-size:26px;font-weight:700;margin:4px 0 0 0;color:#e6edf3;}',
      '.ds-pg-periodo{font-size:14px;font-weight:400;color:#8b949e;margin-left:4px;}',
      '.ds-pg-limite{font-size:14px;color:#8b949e;margin:0;}',
      '.ds-pg-btn{margin-top:auto;background:#2f81f7;color:#ffffff;border:0;border-radius:8px;padding:10px 14px;font-size:15px;font-weight:600;cursor:pointer;}',
      '.ds-pg-btn:hover{background:#1f6feb;}',
      '.ds-pg-btn:disabled{background:#2a3340;color:#8b949e;cursor:not-allowed;}',
      '.ds-pg-rodape{margin:14px 0 0 0;font-size:13px;color:#8b949e;text-align:center;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;}',
      '.ds-pg-compact{gap:10px;}',
      '.ds-pg-compact .ds-pg-card{padding:12px;gap:6px;border-radius:10px;}',
      '.ds-pg-compact .ds-pg-nome{font-size:15px;}',
      '.ds-pg-compact .ds-pg-preco{font-size:20px;}',
      '.ds-pg-compact .ds-pg-periodo{font-size:12px;}',
      '.ds-pg-compact .ds-pg-limite{font-size:12px;}',
      '.ds-pg-compact .ds-pg-btn{padding:7px 10px;font-size:13px;}',
      '.ds-pg-compact .ds-pg-selo{font-size:11px;padding:2px 8px;}'
    ].join('');
    var style = document.createElement('style');
    style.id = ESTILO_ID;
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);
  }

  /* Procura um plano pelo id. */
  function acharPlano(planoId) {
    for (var i = 0; i < PLANOS.length; i++) {
      if (PLANOS[i].id === planoId) return PLANOS[i];
    }
    return null;
  }

  /* Abre o checkout do plano em nova aba. Retorna true se abriu, false se não. */
  function abrir(planoId) {
    var plano = acharPlano(planoId);
    if (!plano || !plano.link) return false;
    window.open(plano.link, '_blank', 'noopener');
    return true;
  }

  /* Cria um elemento com classe e texto (sem innerHTML). */
  function el(tag, classe, texto) {
    var node = document.createElement(tag);
    if (classe) node.className = classe;
    if (texto !== undefined && texto !== null) node.textContent = String(texto);
    return node;
  }

  /* Renderiza os cartões dos planos dentro de `container`. */
  function renderPlanos(container, opts) {
    if (!container || !container.appendChild) return;
    injetarEstilo();
    var compact = !!(opts && opts.compact);

    container.textContent = '';

    var grid = el('div', 'ds-pg-grid' + (compact ? ' ds-pg-compact' : ''));

    PLANOS.forEach(function (plano) {
      var card = el('div', 'ds-pg-card' + (plano.destaque ? ' ds-pg-card--destaque' : ''));

      if (plano.destaque) {
        card.appendChild(el('span', 'ds-pg-selo', 'Mais popular'));
      }

      card.appendChild(el('h3', 'ds-pg-nome', plano.nome));

      var precoP = el('p', 'ds-pg-preco', plano.preco);
      precoP.appendChild(el('span', 'ds-pg-periodo', plano.periodo));
      card.appendChild(precoP);

      card.appendChild(el('p', 'ds-pg-limite', plano.limite));

      if (plano.trial) {
        card.appendChild(el('span', 'ds-pg-trial', plano.trial));
      }

      var temLink = !!plano.link;
      var textoBotao;
      if (!temLink) {
        textoBotao = 'Link em configuração';
      } else if (plano.id === 'setup' || plano.id === 'avulso') {
        textoBotao = 'Contratar';
      } else {
        textoBotao = 'Assinar';
      }

      var btn = el('button', 'ds-pg-btn', textoBotao);
      btn.type = 'button';
      if (temLink) {
        btn.addEventListener('click', function () {
          abrir(plano.id);
        });
      } else {
        btn.disabled = true;
      }
      card.appendChild(btn);

      grid.appendChild(card);
    });

    container.appendChild(grid);
    container.appendChild(el('p', 'ds-pg-rodape', TEXTO_RODAPE));
  }

  window.DS_PAGAMENTO = {
    planos: PLANOS,
    abrir: abrir,
    renderPlanos: renderPlanos
  };
})();
