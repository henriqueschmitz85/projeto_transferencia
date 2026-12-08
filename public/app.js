const state = {
  empresas: [],
  locais: [],
  saida: {
    produtoAtual: null,
    itens: [],
  },
  entrada: {
    nota: null,
    recebimentoStatus: null,
    itensEsperados: [],
    conferidos: {}, // { [codProd]: number }
    extras: {}, // { [codProd]: { codProd, descrProd, codVol, codBarra, qtdConferida } }
    produtoAtual: null,
    mostrarQtdNota: false,
    ultimoResultadoVerificacao: null,
    etapa: 'CONTAGEM', // 'CONTAGEM' | 'RECONTAGEM'
    primeiraContagem: null, // { conferidos: {}, extras: {} }
    codProdsDivergentes: [],
    mostrarTodosNaRecontagem: false,
    salvandoTimer: null,
  },
};

const STORAGE_SAIDA = 'upmais_transf_saida_v1';
const STORAGE_OPERADOR = 'upmais_transf_operador_v1';
const STORAGE_AUTH_TOKEN = 'upmais_auth_token_v1';
const STORAGE_AUTH_USER = 'upmais_auth_user_v1';

state.usuarioLogado = null;

// Feedback sonoro curto via Web Audio API (ótimo para operador com leitor de código de barras)
function playSound(type = 'ok') {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    if (type === 'ok') {
      osc.frequency.value = 880;
      gain.gain.value = 0.08;
      osc.start();
      osc.stop(ctx.currentTime + 0.09);
    } else if (type === 'complete') {
      osc.frequency.setValueAtTime(660, ctx.currentTime);
      osc.frequency.setValueAtTime(990, ctx.currentTime + 0.1);
      gain.gain.value = 0.1;
      osc.start();
      osc.stop(ctx.currentTime + 0.24);
    } else {
      osc.type = 'sawtooth';
      osc.frequency.value = 220;
      gain.gain.value = 0.12;
      osc.start();
      osc.stop(ctx.currentTime + 0.28);
    }
  } catch (_) {
    // ignora caso navegador bloqueie áudio
  }
}

function showAlert(msg, kind = 'error') {
  const el = document.getElementById('globalAlert');
  el.className = `alert alert-${kind}`;
  el.innerHTML = `
    <span>${escapeHtml(msg)}</span>
    <button type="button" class="btn btn-ghost btn-sm" onclick="hideAlert()">Fechar</button>
  `;
  el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

window.hideAlert = function hideAlert() {
  document.getElementById('globalAlert').classList.add('hidden');
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Se o usuário abrir o index.html direto pelo Explorer (file://) ou Live Server, aponta para o backend na porta 3045
const API_BASE =
  window.location.protocol === 'file:' ||
  ((window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') &&
    window.location.port !== '3045')
    ? 'http://localhost:3045'
    : '';

function obterTokenSalvo() {
  return localStorage.getItem(STORAGE_AUTH_TOKEN) || '';
}

function exibirTelaLogin(mensagemErro = '') {
  document.getElementById('trocaSenhaOverlay').classList.add('hidden');
  document.getElementById('loginOverlay').classList.remove('hidden');
  document.getElementById('userHeaderBar').classList.add('hidden');
  document.getElementById('btnTabUsuarios').classList.add('hidden');
  const errBox = document.getElementById('loginErroBox');
  if (mensagemErro) {
    errBox.textContent = mensagemErro;
    errBox.classList.remove('hidden');
  } else {
    errBox.classList.add('hidden');
  }
  setTimeout(() => document.getElementById('loginUsuario')?.focus(), 50);
}

function exibirTelaTrocaSenha(obrigatorio = true, usuario = null) {
  state.trocaSenhaObrigatoria = obrigatorio;
  document.getElementById('loginOverlay').classList.add('hidden');
  document.getElementById('trocaSenhaOverlay').classList.remove('hidden');
  document.getElementById('trocaSenhaErroBox').classList.add('hidden');

  document.getElementById('inputSenhaAtualTroca').value = '';
  document.getElementById('inputNovaSenha').value = '';
  document.getElementById('inputConfirmarNovaSenha').value = '';

  const nome = usuario?.nomeCompleto || state.usuarioLogado?.nomeCompleto || '';
  document.getElementById('trocaSenhaTitulo').textContent = obrigatorio
    ? `Primeiro Acesso${nome ? `, ${nome.split(' ')[0]}` : ''} — Troque sua Senha`
    : 'Alterar Minha Senha';
  document.getElementById('trocaSenhaSub').textContent = obrigatorio
    ? 'Você entrou com uma senha provisória. Crie agora sua senha pessoal (mínimo de 6 caracteres) para liberar o sistema.'
    : 'Informe sua senha atual e defina a nova senha desejada.';

  document.getElementById('wrapSenhaAtualTroca').classList.toggle('hidden', obrigatorio);
  document.getElementById('btnCancelarTrocaOpcional').classList.toggle('hidden', obrigatorio);
  document.getElementById('btnSairNaTroca').classList.toggle('hidden', !obrigatorio);

  setTimeout(() => {
    const campoFoco = obrigatorio ? 'inputNovaSenha' : 'inputSenhaAtualTroca';
    document.getElementById(campoFoco)?.focus();
  }, 50);
}

function aplicarUsuarioLogadoUI(usuario) {
  state.usuarioLogado = usuario;
  document.getElementById('loginOverlay').classList.add('hidden');
  document.getElementById('trocaSenhaOverlay').classList.add('hidden');

  const headerBar = document.getElementById('userHeaderBar');
  headerBar.classList.remove('hidden');
  const tagPerfil = usuario.perfil === 'GERENTE_REGIONAL' ? ' (Gerente Regional)' : '';
  document.getElementById('userNomeHeader').textContent =
    `👤 ${usuario.nomeCompleto || usuario.usuario}${tagPerfil}`;

  const isGerente = usuario.perfil === 'GERENTE_REGIONAL';
  document.getElementById('btnTabUsuarios').classList.toggle('hidden', !isGerente);

  const nomeResp = usuario.nomeCompleto || usuario.usuario || '';
  if (nomeResp) {
    document.getElementById('saidaResponsavel').value = nomeResp;
    document.getElementById('entradaResponsavel').value = nomeResp;
  }
}

async function realizarLogout() {
  localStorage.removeItem(STORAGE_AUTH_TOKEN);
  localStorage.removeItem(STORAGE_AUTH_USER);
  state.usuarioLogado = null;
  document.getElementById('loginSenha').value = '';
  if (document.querySelector('.tab-btn.active')?.dataset.tab === 'usuarios') {
    switchTab('saida');
  }
  exibirTelaLogin();
}

async function apiFetch(url, options = {}) {
  const fullUrl = url.startsWith('http') ? url : `${API_BASE}${url}`;
  const token = obterTokenSalvo();
  const headers = {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(options.headers || {}),
  };

  let res;
  try {
    res = await fetch(fullUrl, {
      ...options,
      headers,
    });
  } catch (_) {
    throw new Error(
      API_BASE
        ? 'Não foi possível conectar ao servidor local (http://localhost:3045). Verifique se o servidor está rodando.'
        : 'Não foi possível comunicar com o servidor. Verifique sua conexão e tente novamente.'
    );
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.naoAutenticado) {
    realizarLogout();
    throw new Error(data.erro || 'Sessão expirada. Entre novamente.');
  }
  if (res.status === 403 && data.exigeTrocaSenha) {
    exibirTelaTrocaSenha(true, state.usuarioLogado);
    throw new Error(data.erro);
  }
  if (!res.ok && !data.verificacao) {
    throw new Error(data.erro || data.mensagem || `Erro HTTP ${res.status}`);
  }
  return data;
}

// ============================================================================
// NAVEGAÇÃO DE ABAS
// ============================================================================
function switchTab(tabName) {
  hideAlert();
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tab-${tabName}`);
  });

  if (tabName === 'saida') {
    setTimeout(() => document.getElementById('inputBarcodeSaida').focus(), 60);
  } else if (tabName === 'entrada') {
    carregarConferenciasEmAndamento();
    if (state.entrada.nota && !state.entrada.recebimentoStatus?.jaRecebida) {
      setTimeout(() => document.getElementById('inputBarcodeEntrada').focus(), 60);
    } else {
      setTimeout(() => document.getElementById('entradaNumNota').focus(), 60);
    }
  } else if (tabName === 'recentes') {
    carregarRecentes();
  } else if (tabName === 'usuarios') {
    carregarUsuariosSistema();
  }
}

// ============================================================================
// CARREGAMENTO DE EMPRESAS E LOCAIS DO SANKHYA
// ============================================================================
async function inicializarMetadados() {
  try {
    const data = await apiFetch('/api/metadata');
    state.empresas = data.empresas || [];
    state.locais = data.locais || [];

    const empresasTransf = state.empresas.filter((e) => e.habilitadaTransferencia);
    const listaEmpresas = empresasTransf.length ? empresasTransf : state.empresas;

    const empPadraoUsu = state.usuarioLogado?.codEmpPadrao || 2;
    const destInicial = empPadraoUsu === 2 ? 5 : 2;
    const ehGerente = state.usuarioLogado?.perfil === 'GERENTE_REGIONAL';

    popularSelectEmpresas('saidaEmpOrig', listaEmpresas, empPadraoUsu);
    popularSelectEmpresas('saidaEmpDest', listaEmpresas, destInicial);
    popularSelectEmpresas('entradaEmpDest', listaEmpresas, empPadraoUsu);
    popularSelectEmpresas('novoUsuLoja', listaEmpresas);
    const selectLojaUsuario = document.getElementById('novoUsuLoja');
    selectLojaUsuario.insertAdjacentHTML(
      'afterbegin',
      '<option value="">Selecione a loja...</option>'
    );
    selectLojaUsuario.value = '';

    popularSelectFiltroDash('dashEmpOrigem', listaEmpresas, 'Todas as unidades');
    popularSelectFiltroDash('dashEmpDestino', listaEmpresas, 'Todas as lojas');

    popularSelectLocais('saidaLocalOrig', state.locais, obterLocalPadrao(empPadraoUsu));
    popularSelectLocais('entradaLocalDest', state.locais, obterLocalPadrao(empPadraoUsu));

    restaurarRascunhoSaida();
    if (!ehGerente) {
      document.getElementById('saidaEmpOrig').value = String(empPadraoUsu);
    }
    document.getElementById('saidaEmpOrig').disabled = !ehGerente;
    restaurarOperador();
    inicializarDatasDash(15);
    // Carrega em segundo plano para exibir o contador de notas pendentes no topo
    carregarRecentes(true);
  } catch (err) {
    showAlert(`Erro ao carregar empresas do Sankhya: ${err.message}`, 'error');
  }
}

function obterLocalPadrao(codEmp) {
  const emp = state.empresas.find((e) => e.codEmp === Number(codEmp));
  return emp?.codLocalPadrao || 101000;
}

function popularSelectFiltroDash(selectId, empresas, textoTodas) {
  const sel = document.getElementById(selectId);
  if (!sel) return;
  sel.innerHTML =
    `<option value="">${escapeHtml(textoTodas)}</option>` +
    empresas
      .map((e) => `<option value="${e.codEmp}">${e.codEmp} - ${escapeHtml(e.nomeFantasia)}</option>`)
      .join('');
}

function popularSelectEmpresas(selectId, empresas, valorInicial = null) {
  const sel = document.getElementById(selectId);
  sel.innerHTML = empresas
    .map(
      (e) =>
        `<option value="${e.codEmp}" ${e.codEmp === Number(valorInicial) ? 'selected' : ''}>
          ${e.codEmp} - ${escapeHtml(e.nomeFantasia)}
        </option>`
    )
    .join('');
}

function popularSelectLocais(selectId, locais, valorInicial) {
  const sel = document.getElementById(selectId);
  sel.innerHTML = locais
    .map(
      (l) =>
        `<option value="${l.codLocal}" ${l.codLocal === Number(valorInicial) ? 'selected' : ''}>
          ${l.codLocal} - ${escapeHtml(l.descrLocal)}
        </option>`
    )
    .join('');
}

function salvarRascunhoSaida() {
  try {
    localStorage.setItem(
      STORAGE_SAIDA,
      JSON.stringify({
        codEmpOrig: document.getElementById('saidaEmpOrig').value,
        codLocalOrig: document.getElementById('saidaLocalOrig').value,
        codEmpDest: document.getElementById('saidaEmpDest').value,
        itens: state.saida.itens,
      })
    );
  } catch (_) {}
}

function restaurarRascunhoSaida() {
  try {
    const raw = localStorage.getItem(STORAGE_SAIDA);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved.codEmpOrig) document.getElementById('saidaEmpOrig').value = saved.codEmpOrig;
    if (saved.codLocalOrig) document.getElementById('saidaLocalOrig').value = saved.codLocalOrig;
    if (saved.codEmpDest) document.getElementById('saidaEmpDest').value = saved.codEmpDest;
    if (Array.isArray(saved.itens)) {
      state.saida.itens = saved.itens;
      renderTabelaSaida();
    }
  } catch (_) {}
}

function restaurarOperador() {
  const op = localStorage.getItem(STORAGE_OPERADOR) || '';
  if (op) {
    document.getElementById('saidaResponsavel').value = op;
    document.getElementById('entradaResponsavel').value = op;
  }
}

// ============================================================================
// ABA 1: EXPEDIÇÃO (SAÍDA DE MERCADORIA)
// ============================================================================
async function processarBipSaida(codigo) {
  const limpo = String(codigo || '').trim();
  if (!limpo) return;
  hideAlert();

  const codEmp = document.getElementById('saidaEmpOrig').value;
  const codLocal = document.getElementById('saidaLocalOrig').value;
  const btn = document.getElementById('btnBuscarBarcodeSaida');

  try {
    btn.disabled = true;
    btn.textContent = 'Buscando...';

    const data = await apiFetch(
      `/api/produtos/busca?codigo=${encodeURIComponent(limpo)}&codEmp=${encodeURIComponent(codEmp)}&codLocal=${encodeURIComponent(codLocal)}`
    );

    if (!data.encontrado || !data.item) {
      playSound('error');
      showAlert(`Nenhum produto ativo encontrado no Sankhya para o código "${limpo}".`, 'error');
      document.getElementById('inputBarcodeSaida').select();
      return;
    }

    selecionarProdutoSaida(data.item);
  } catch (err) {
    playSound('error');
    showAlert(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Localizar Item';
  }
}

function selecionarProdutoSaida(item) {
  document.getElementById('inputBarcodeSaida').value = '';

  // 1. Validação obrigatória: preço cadastrado na Tabela 500 (Empresa 2)
  if (item.temPrecoTabela500 === false || !(Number(item.precoTabela500 || 0) > 0)) {
    playSound('error');
    state.saida.produtoAtual = null;
    document.getElementById('saidaProdutoEncontrado').classList.add('hidden');
    showAlert(
      `Transferência bloqueada: o item ${item.codProd} - ${item.descrProd} não pode ser transferido pois está sem preço cadastrado na tabela 500 (Empresa 2).`,
      'error'
    );
    document.getElementById('inputBarcodeSaida').focus();
    return;
  }

  // 2. Validação obrigatória: estoque disponível na loja de origem
  if (!(Number(item.estoqueDisponivel || 0) > 0)) {
    playSound('error');
    state.saida.produtoAtual = null;
    document.getElementById('saidaProdutoEncontrado').classList.add('hidden');
    showAlert(
      `Estoque insuficiente na loja de origem para o item ${item.codProd} - ${item.descrProd} (saldo disponível: ${item.estoqueDisponivel ?? 0} ${item.codVol || 'UN'}). O estoque precisa ser ajustado antes de transferir.`,
      'error'
    );
    document.getElementById('inputBarcodeSaida').focus();
    return;
  }

  playSound('ok');

  const modoDireto = document.getElementById('saidaModoDireto').checked;
  if (modoDireto) {
    adicionarItemListaSaida(item, 1);
    document.getElementById('inputBarcodeSaida').focus();
    return;
  }

  state.saida.produtoAtual = item;
  document.getElementById('saidaProdDescr').textContent = item.descrProd;
  document.getElementById('saidaProdCod').textContent = item.codProd;
  document.getElementById('saidaProdBarra').textContent = item.codBarra || '—';
  document.getElementById('saidaProdVol').textContent = item.codVol || 'UN';
  document.getElementById('saidaProdEstoque').textContent = `${item.estoqueDisponivel} ${item.codVol || 'UN'}`;

  const box = document.getElementById('saidaProdutoEncontrado');
  box.classList.remove('hidden');

  const inputQtd = document.getElementById('inputQtdSaida');
  inputQtd.value = '1';
  setTimeout(() => {
    inputQtd.focus();
    inputQtd.select();
  }, 30);
}

function adicionarItemListaSaida(item, qtdInformada) {
  const qtd = Number(qtdInformada);
  if (!(qtd > 0)) {
    showAlert('Informe uma quantidade maior que zero.', 'error');
    return;
  }

  if (item.temPrecoTabela500 === false || !(Number(item.precoTabela500 || 0) > 0)) {
    playSound('error');
    showAlert(
      `Transferência bloqueada: o item ${item.codProd} - ${item.descrProd} não pode ser transferido pois está sem preço cadastrado na tabela 500 (Empresa 2).`,
      'error'
    );
    return;
  }

  const existente = state.saida.itens.find((i) => i.codProd === item.codProd);
  const qtdFinal = existente ? Number((existente.qtd + qtd).toFixed(4)) : Number(qtd.toFixed(4));
  const estoqueDisp = Number(item.estoqueDisponivel || 0);

  if (estoqueDisp <= 0 || qtdFinal > estoqueDisp) {
    playSound('error');
    showAlert(
      `Estoque insuficiente na loja de origem para ${item.codProd} - ${item.descrProd} (disponível: ${estoqueDisp} ${item.codVol || 'UN'}, solicitado: ${qtdFinal}). O estoque precisa ser ajustado antes de transferir.`,
      'error'
    );
    return;
  }

  if (existente) {
    existente.qtd = qtdFinal;
    existente.estoqueDisponivel = estoqueDisp;
    existente.precoTabela500 = item.precoTabela500;
    existente.temPrecoTabela500 = true;
  } else {
    state.saida.itens.unshift({
      codProd: item.codProd,
      descrProd: item.descrProd,
      codBarra: item.codBarra,
      codVol: item.codVol || 'UN',
      estoqueDisponivel: estoqueDisp,
      vlrUnit: item.vlrUnit,
      precoTabela500: item.precoTabela500,
      temPrecoTabela500: true,
      qtd: qtdFinal,
    });
  }

  state.saida.produtoAtual = null;
  document.getElementById('saidaProdutoEncontrado').classList.add('hidden');
  document.getElementById('saidaResultadoNota').classList.add('hidden');

  salvarRascunhoSaida();
  renderTabelaSaida();
  document.getElementById('inputBarcodeSaida').focus();
}

function renderTabelaSaida() {
  const tbody = document.getElementById('tabelaItensSaida');
  const itens = state.saida.itens;

  const totalSkus = itens.length;
  const totalQtd = itens.reduce((acc, i) => acc + Number(i.qtd || 0), 0);

  document.getElementById('saidaTotalSkus').textContent = totalSkus;
  document.getElementById('saidaTotalQtd').textContent = Number(totalQtd.toFixed(4));
  document.getElementById('btnEmitirNotaSaida').disabled = totalSkus === 0;

  if (!itens.length) {
    tbody.innerHTML = `
      <tr class="empty-row">
        <td colspan="7">Nenhum produto bipado ainda. Use o leitor acima para adicionar itens.</td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = itens
    .map((item) => {
      const semEstoque = item.qtd > item.estoqueDisponivel;
      return `
        <tr>
          <td><strong>${item.codProd}</strong></td>
          <td>${escapeHtml(item.descrProd)}</td>
          <td><code>${escapeHtml(item.codBarra || '—')}</code></td>
          <td>
            <span class="badge ${semEstoque ? 'badge-amber' : 'badge-green'}">
              ${item.estoqueDisponivel} ${escapeHtml(item.codVol)}
            </span>
          </td>
          <td>
            <input
              type="number"
              class="inline-qty-input"
              min="0.001"
              step="any"
              value="${item.qtd}"
              onchange="alterarQtdSaida(${item.codProd}, this.value)"
            />
          </td>
          <td>${escapeHtml(item.codVol)}</td>
          <td>
            <button type="button" class="btn-danger-sm" onclick="removerItemSaida(${item.codProd})">
              Remover
            </button>
          </td>
        </tr>
      `;
    })
    .join('');
}

window.alterarQtdSaida = function alterarQtdSaida(codProd, novoValor) {
  const qtd = Number(novoValor);
  if (!(qtd > 0)) {
    showAlert('A quantidade deve ser maior que zero.', 'error');
    renderTabelaSaida();
    return;
  }
  const item = state.saida.itens.find((i) => i.codProd === Number(codProd));
  if (item) {
    if (qtd > Number(item.estoqueDisponivel || 0)) {
      playSound('error');
      showAlert(
        `Estoque insuficiente na loja de origem para ${item.codProd} - ${item.descrProd} (disponível: ${item.estoqueDisponivel} ${item.codVol}). O estoque precisa ser ajustado antes de transferir.`,
        'error'
      );
      renderTabelaSaida();
      return;
    }
    item.qtd = Number(qtd.toFixed(4));
    salvarRascunhoSaida();
    renderTabelaSaida();
  }
};

window.removerItemSaida = function removerItemSaida(codProd) {
  state.saida.itens = state.saida.itens.filter((i) => i.codProd !== Number(codProd));
  salvarRascunhoSaida();
  renderTabelaSaida();
};

let etiquetasPendentesAposDanfe = null;

function abrirModalVolumesAntesEmitir() {
  hideAlert();
  const codEmpOrig = Number(document.getElementById('saidaEmpOrig').value);
  const codEmpDest = Number(document.getElementById('saidaEmpDest').value);

  if (codEmpOrig === codEmpDest) {
    playSound('error');
    showAlert('Selecione lojas diferentes para Origem e Destino antes de emitir a nota.', 'error');
    return;
  }

  if (!state.saida.itens.length) {
    showAlert('Adicione pelo menos um item antes de emitir a nota.', 'error');
    return;
  }

  const origNome = document.getElementById('saidaEmpOrig').selectedOptions[0]?.textContent.trim();
  const destNome = document.getElementById('saidaEmpDest').selectedOptions[0]?.textContent.trim();
  const totalUnidades = state.saida.itens.reduce((acc, i) => acc + Number(i.qtd || 0), 0);

  document.getElementById('resumoEmissaoVolumes').innerHTML = `
    <div><strong>Saindo de:</strong> ${escapeHtml(origNome)}</div>
    <div><strong>Indo para:</strong> ${escapeHtml(destNome)}</div>
    <div><strong>Itens bipados:</strong> ${state.saida.itens.length} produto(s) (${Number(totalUnidades.toFixed(4))} un.)</div>
  `;

  const inputVol = document.getElementById('inputQtdVolumesEmissao');
  inputVol.value = '1';
  document.getElementById('modalConfirmarVolumes').classList.remove('hidden');
  setTimeout(() => {
    inputVol.focus();
    inputVol.select();
  }, 40);
}

async function emitirNotaTransferenciaSaida(qtdVolumes) {
  hideAlert();
  const codEmpOrig = Number(document.getElementById('saidaEmpOrig').value);
  const codLocalOrig = Number(document.getElementById('saidaLocalOrig').value);
  const codEmpDest = Number(document.getElementById('saidaEmpDest').value);
  const responsavel = document.getElementById('saidaResponsavel').value.trim();
  const observacao = document.getElementById('saidaObs').value.trim();
  const qtdVolInt = parseInt(qtdVolumes, 10);

  if (!Number.isInteger(qtdVolInt) || qtdVolInt < 1) {
    playSound('error');
    showAlert('Informe uma quantidade de volumes válida (mínimo 1).', 'error');
    return;
  }

  if (responsavel) localStorage.setItem(STORAGE_OPERADOR, responsavel);

  document.getElementById('modalConfirmarVolumes').classList.add('hidden');
  const btn = document.getElementById('btnEmitirNotaSaida');
  try {
    btn.disabled = true;
    btn.textContent = 'Emitindo Nota no Sankhya...';

    const res = await apiFetch('/api/expedicao/emitir', {
      method: 'POST',
      body: JSON.stringify({
        codEmpOrig,
        codLocalOrig,
        codEmpDest,
        responsavel,
        observacao,
        qtdVolumes: qtdVolInt,
        itens: state.saida.itens,
      }),
    });

    playSound('complete');
    state.saida.itens = [];
    salvarRascunhoSaida();
    renderTabelaSaida();
    document.getElementById('saidaObs').value = '';

    const numNotaFinal = res.numnota || res.nunota;
    const totalVolFinal = res.qtdVolumes || qtdVolInt;
    const dadosEtiqueta = {
      destino: res.destino,
      origem: res.origem,
      numnota: String(numNotaFinal),
      nunota: res.nunota,
      qtdVolumes: totalVolFinal,
    };

    const box = document.getElementById('saidaResultadoNota');
    box.classList.remove('hidden');
    box.innerHTML = `
      <div class="card-header">
        <h2>✅ Nota de Transferência Emitida no Sankhya!</h2>
        <span class="badge ${res.confirmada ? 'badge-green' : 'badge-amber'}">
          ${res.confirmada ? 'Confirmada (STATUS L)' : 'Pendente na Central'}
        </span>
      </div>
      <p>Informe o número abaixo para a equipe de recebimento na loja <strong>${escapeHtml(res.destino)}</strong>:</p>
      <div class="receipt-grid">
        <div class="receipt-stat">
          <small>Número da Nota (NUMNOTA)</small>
          <strong>${res.numnota || 'Gerado na SEFAZ'}</strong>
        </div>
        <div class="receipt-stat">
          <small>Nro. Único (NUNOTA)</small>
          <strong>${res.nunota}</strong>
        </div>
        <div class="receipt-stat">
          <small>Volumes</small>
          <strong>${totalVolFinal} vol.</strong>
        </div>
        <div class="receipt-stat">
          <small>Rota</small>
          <strong style="font-size:0.98rem">${escapeHtml(res.origem)} ➔ ${escapeHtml(res.destino)}</strong>
        </div>
      </div>
      ${
        res.avisoConfirmacao
          ? `<div class="alert alert-info" style="margin-top:12px">Aviso Sankhya na confirmação: ${escapeHtml(res.avisoConfirmacao)}</div>`
          : ''
      }
      <div style="margin-top:16px; display:flex; gap:10px; flex-wrap:wrap; align-items:center;">
        <button type="button" class="btn btn-success" onclick="abrirImpressaoDanfe(${res.nunota}, '${res.numnota || ''}')">
          🖨️ Imprimir Nota Fiscal (DANFE PDF)
        </button>
        <button type="button" class="btn btn-primary" onclick="abrirModalEtiquetasVolumes(${JSON.stringify(dadosEtiqueta).replace(/"/g, '&quot;')})">
          🏷️ Imprimir Etiquetas (10×8cm • ${totalVolFinal} vol.)
        </button>
        <button type="button" class="btn btn-outline" onclick="imprimirRomaneioConferencia(${res.nunota})">
          📋 Imprimir Romaneio
        </button>
        <button type="button" class="btn btn-ghost btn-sm" onclick="abrirNotaNoRecebimento(${res.numnota || res.nunota}, ${codEmpDest})">
          Abrir no Recebimento
        </button>
      </div>
    `;
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    if (document.getElementById('saidaAutoImprimir')?.checked) {
      // Guarda as etiquetas para explodir na tela automaticamente assim que fechar/terminar o DANFE
      etiquetasPendentesAposDanfe = dadosEtiqueta;
      abrirImpressaoDanfe(res.nunota, res.numnota || '', dadosEtiqueta);
    } else {
      // Explode as etiquetas 10x8cm diretamente na tela
      abrirModalEtiquetasVolumes(dadosEtiqueta);
    }
  } catch (err) {
    playSound('error');
    showAlert(`Falha ao emitir nota de transferência: ${err.message}`, 'error');
  } finally {
    btn.disabled = state.saida.itens.length === 0;
    btn.textContent = 'OK — Emitir Nota de Transferência';
  }
}

// ============================================================================
// ABA 2: RECEBIMENTO E CONFERÊNCIA DE ENTRADA
// ============================================================================
function atualizarStatusSalvamentoUI(texto) {
  const el = document.getElementById('confStatusSalvo');
  if (el) el.textContent = texto || '';
}

function clonarEstadoContagem(conferidos, extras) {
  const confClone = {};
  for (const [k, v] of Object.entries(conferidos || {})) {
    const num = Number(v || 0);
    if (num > 0) confClone[String(k)] = Number(num.toFixed(4));
  }
  const extrasClone = {};
  for (const [k, v] of Object.entries(extras || {})) {
    if (v && Number(v.qtdConferida || 0) > 0) {
      extrasClone[String(k)] = {
        codProd: Number(v.codProd || k),
        descrProd: v.descrProd || `Produto ${k}`,
        codVol: v.codVol || 'UN',
        qtdConferida: Number(Number(v.qtdConferida).toFixed(4)),
      };
    }
  }
  return { conferidos: confClone, extras: extrasClone };
}

function salvarConferenciaServidor(imediato = false) {
  if (!state.entrada.nota || state.entrada.recebimentoStatus?.jaRecebida) return;

  if (state.entrada.salvandoTimer) {
    clearTimeout(state.entrada.salvandoTimer);
    state.entrada.salvandoTimer = null;
  }

  const executar = async () => {
    if (!state.entrada.nota || state.entrada.recebimentoStatus?.jaRecebida) return;
    try {
      atualizarStatusSalvamentoUI('Salvando progresso...');
      await apiFetch('/api/recebimento/conferencia/salvar', {
        method: 'POST',
        body: JSON.stringify({
          nunotaSaida: state.entrada.nota.nunota,
          numnota: state.entrada.nota.numnota,
          codEmpOrigem: state.entrada.nota.codEmpOrigem,
          nomeEmpOrigem: state.entrada.nota.nomeEmpOrigem,
          codEmpDestino: Number(document.getElementById('entradaEmpDest').value || state.entrada.nota.codEmpDestinoEsperado || 0),
          nomeEmpDestino: state.entrada.nota.nomeEmpDestinoEsperado || '',
          codLocalDestino: Number(document.getElementById('entradaLocalDest').value || 0),
          conferidos: state.entrada.conferidos,
          extras: state.entrada.extras,
          etapa: state.entrada.etapa,
          primeiraContagem: state.entrada.primeiraContagem,
          codProdsDivergentes: state.entrada.codProdsDivergentes,
        }),
      });
      const hora = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      atualizarStatusSalvamentoUI(`💾 Progresso salvo automaticamente (${hora})`);
      carregarConferenciasEmAndamento();
    } catch (_) {
      atualizarStatusSalvamentoUI('⚠️ Não foi possível sincronizar agora (tentará novamente no próximo bip)');
    }
  };

  if (imediato) {
    executar();
  } else {
    state.entrada.salvandoTimer = setTimeout(executar, 350);
  }
}

async function carregarConferenciasEmAndamento() {
  const card = document.getElementById('cardConferenciasEmAndamento');
  const listaEl = document.getElementById('listaConferenciasSalvas');
  if (!card || !listaEl) return;

  try {
    const data = await apiFetch('/api/recebimento/conferencias');
    const lista = data.conferencias || [];
    if (lista.length === 0) {
      card.classList.add('hidden');
      listaEl.innerHTML = '';
      return;
    }

    card.classList.remove('hidden');
    listaEl.innerHTML = lista
      .map((c) => {
        const dt = c.atualizadoEm
          ? new Date(c.atualizadoEm).toLocaleString('pt-BR', {
              day: '2-digit',
              month: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
            })
          : '';
        const badgeEtapa =
          c.etapa === 'RECONTAGEM'
            ? `<span class="badge badge-red">Em Recontagem (${(c.codProdsDivergentes || []).length} diverg.)</span>`
            : `<span class="badge badge-blue">Em Contagem (${c.totalItensBipados || 0} bipados)</span>`;
        return `
          <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; padding:10px 12px; border:1px solid #e2e8f0; border-radius:10px; background:#f8fafc;">
            <div>
              <strong>NF ${c.numnota || c.nunotaSaida}</strong>
              <span style="color:#64748b; font-size:0.85rem;"> (NUNOTA ${c.nunotaSaida})</span>
              ${badgeEtapa}
              <div style="color:#475569; font-size:0.82rem; margin-top:2px;">
                ${escapeHtml(c.nomeEmpOrigem || 'Origem')} ➔ ${escapeHtml(c.nomeEmpDestino || 'Destino')}
                ${c.atualizadoPor ? ` • Último acesso: ${escapeHtml(c.atualizadoPor)}` : ''}
                ${dt ? ` em ${dt}` : ''}
              </div>
            </div>
            <button type="button" class="btn btn-primary btn-sm" onclick="abrirNotaNoRecebimento('${c.numnota || c.nunotaSaida}', ${c.codEmpDestino || 0})">
              ▶ Continuar Conferência
            </button>
          </div>
        `;
      })
      .join('');
  } catch (_) {
    // silencioso
  }
}

window.abrirNotaNoRecebimento = function abrirNotaNoRecebimento(numero, codEmpDestino) {
  switchTab('entrada');
  if (codEmpDestino) {
    document.getElementById('entradaEmpDest').value = String(codEmpDestino);
    document.getElementById('entradaLocalDest').value = String(obterLocalPadrao(codEmpDestino));
  }
  document.getElementById('entradaNumNota').value = String(numero);
  puxarNotaRecebimento();
};

async function puxarNotaRecebimento() {
  hideAlert();
  const numero = document.getElementById('entradaNumNota').value.trim();
  const codEmpDestino = document.getElementById('entradaEmpDest').value;
  if (!numero) return;

  const btn = document.getElementById('btnPuxarNota');
  try {
    btn.disabled = true;
    btn.textContent = 'Buscando Nota...';

    const data = await apiFetch(
      `/api/recebimento/nota?numero=${encodeURIComponent(numero)}&codEmpDestino=${encodeURIComponent(codEmpDestino)}`
    );

    state.entrada.nota = data.nota;
    state.entrada.recebimentoStatus = data.recebimentoStatus;
    state.entrada.itensEsperados = data.itens || [];
    state.entrada.conferidos = {};
    state.entrada.extras = {};
    state.entrada.produtoAtual = null;
    state.entrada.mostrarQtdNota = Boolean(data.recebimentoStatus?.jaRecebida);
    state.entrada.ultimoResultadoVerificacao = null;
    state.entrada.etapa = 'CONTAGEM';
    state.entrada.primeiraContagem = null;
    state.entrada.codProdsDivergentes = [];
    state.entrada.mostrarTodosNaRecontagem = false;
    atualizarStatusSalvamentoUI('');

    let retomouSalva = false;
    if (!data.recebimentoStatus?.jaRecebida && data.conferenciaSalva) {
      const salva = data.conferenciaSalva;
      state.entrada.conferidos = salva.conferidos ? { ...salva.conferidos } : {};
      state.entrada.extras = salva.extras ? { ...salva.extras } : {};
      state.entrada.etapa = salva.etapa === 'RECONTAGEM' ? 'RECONTAGEM' : 'CONTAGEM';
      state.entrada.primeiraContagem = salva.primeiraContagem || null;
      state.entrada.codProdsDivergentes = Array.isArray(salva.codProdsDivergentes)
        ? salva.codProdsDivergentes.map((c) => Number(c))
        : [];
      retomouSalva = true;
      atualizarStatusSalvamentoUI(
        `💾 Conferência retomada (${salva.atualizadoPor ? `salva por ${salva.atualizadoPor}` : 'salva anteriormente'})`
      );
    }

    // Ajusta automaticamente a loja destino caso a nota pertença a outra filial destinatária
    if (
      data.nota.codEmpDestinoEsperado &&
      Number(codEmpDestino) !== Number(data.nota.codEmpDestinoEsperado)
    ) {
      document.getElementById('entradaEmpDest').value = String(data.nota.codEmpDestinoEsperado);
      document.getElementById('entradaLocalDest').value = String(data.nota.codLocalDestinoPadrao);
      showAlert(
        `Atenção: Esta nota é destinada para "${data.nota.nomeEmpDestinoEsperado}". Ajustamos automaticamente a Loja Recebedora.`,
        'info'
      );
    } else if (retomouSalva) {
      showAlert(
        state.entrada.etapa === 'RECONTAGEM'
          ? 'Conferência anterior recuperada na etapa de RECONTAGEM dos itens divergentes.'
          : 'Conferência anterior recuperada automaticamente! Continue a bipagem de onde parou.',
        'info'
      );
    }

    document.getElementById('painelConferenciaAtiva').classList.remove('hidden');
    document.getElementById('entradaProdutoEncontrado').classList.add('hidden');
    document.getElementById('bannerVerificacao').classList.add('hidden');

    document.getElementById('confTituloNota').textContent =
      `Nota Nº ${data.nota.numnota} (NUNOTA ${data.nota.nunota}) • Emissão: ${data.nota.dtNeg}`;
    document.getElementById('confRotaNota').textContent =
      `Saindo de: ${data.nota.nomeEmpOrigem} ➔ Destino: ${data.nota.nomeEmpDestinoEsperado || 'Loja Selecionada'}`;

    const badgeContainer = document.getElementById('confBadgeStatusEntrada');
    const cardScanner = document.getElementById('cardScannerEntrada');
    const footerAcoes = document.getElementById('footerRecebimentoAcoes');

    if (data.recebimentoStatus.jaRecebida) {
      badgeContainer.innerHTML = `
        <span class="badge badge-green">
          JÁ RECEBIDA E LANÇADA (NUNOTA Entrada: ${data.recebimentoStatus.nunotaEntradaConfirmada})
        </span>
      `;
      cardScanner.classList.add('hidden');
      footerAcoes.classList.add('hidden');
    } else {
      badgeContainer.innerHTML =
        state.entrada.etapa === 'RECONTAGEM'
          ? `<span class="badge badge-red">⚠ Em Recontagem Cega (${state.entrada.codProdsDivergentes.length} divergente(s))</span>`
          : `<span class="badge badge-blue">Aguardando Conferência Física</span>`;
      cardScanner.classList.remove('hidden');
      footerAcoes.classList.remove('hidden');
      setTimeout(() => document.getElementById('inputBarcodeEntrada').focus(), 60);
    }

    renderConferenciaEntrada();
    playSound('ok');
  } catch (err) {
    playSound('error');
    showAlert(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Puxar Itens da Nota';
  }
}

async function processarBipEntrada(codigo) {
  const limpo = String(codigo || '').trim();
  if (!limpo || !state.entrada.nota) return;
  hideAlert();

  const semZeros = limpo.replace(/^0+/, '') || '0';

  // 1. Procura nos itens esperados da nota (instantâneo)
  const itemNota = state.entrada.itensEsperados.find((it) =>
    it.codigosAceitos.some((c) => {
      const cTrim = String(c).trim();
      return cTrim === limpo || (cTrim.replace(/^0+/, '') || '0') === semZeros;
    })
  );

  if (itemNota) {
    prepararItemBipadoEntrada({
      codProd: itemNota.codProd,
      descrProd: itemNota.descrProd,
      codVol: itemNota.codVol,
      foraDaNota: false,
    });
    return;
  }

  // 2. Se não está na nota, verifica no Sankhya se é um produto válido enviado por engano
  try {
    const codEmp = document.getElementById('entradaEmpDest').value;
    const data = await apiFetch(
      `/api/produtos/busca?codigo=${encodeURIComponent(limpo)}&codEmp=${encodeURIComponent(codEmp)}`
    );

    if (data.encontrado && data.item) {
      playSound('error');
      prepararItemBipadoEntrada({
        codProd: data.item.codProd,
        descrProd: data.item.descrProd,
        codVol: data.item.codVol,
        foraDaNota: true,
      });
      return;
    }

    playSound('error');
    showAlert(`Código "${limpo}" não pertence a esta nota nem foi encontrado no cadastro de produtos.`, 'error');
    document.getElementById('inputBarcodeEntrada').select();
  } catch (err) {
    playSound('error');
    showAlert(err.message, 'error');
  }
}

function prepararItemBipadoEntrada(prod) {
  document.getElementById('inputBarcodeEntrada').value = '';
  const modoDireto = document.getElementById('entradaModoDireto').checked;

  if (modoDireto && !prod.foraDaNota) {
    playSound('ok');
    registrarQtdItemEntrada(prod, 1);
    document.getElementById('inputBarcodeEntrada').focus();
    return;
  }

  if (!prod.foraDaNota) playSound('ok');

  state.entrada.produtoAtual = prod;
  const box = document.getElementById('entradaProdutoEncontrado');
  box.classList.remove('hidden');
  box.classList.toggle('extra-warning', Boolean(prod.foraDaNota));

  document.getElementById('entradaProdTag').textContent = prod.foraDaNota
    ? '⚠️ ATENÇÃO: PRODUTO NÃO CONSTA NESTA NOTA (ITEM EXTRA)'
    : 'ITEM DA NOTA LOCALIZADO';

  document.getElementById('entradaProdDescr').textContent = prod.descrProd;
  document.getElementById('entradaProdCod').textContent = prod.codProd;
  document.getElementById('entradaProdVol').textContent = prod.codVol || 'UN';

  const jaConf = prod.foraDaNota
    ? state.entrada.extras[prod.codProd]?.qtdConferida || 0
    : state.entrada.conferidos[prod.codProd] || 0;
  document.getElementById('entradaProdJaConf').textContent = `${jaConf} ${prod.codVol || 'UN'}`;

  const inputQtd = document.getElementById('inputQtdEntrada');
  inputQtd.value = '1';
  setTimeout(() => {
    inputQtd.focus();
    inputQtd.select();
  }, 30);
}

function registrarQtdItemEntrada(prod, qtdAdicional) {
  const qtd = Number(qtdAdicional);
  if (!(qtd > 0)) {
    showAlert('Informe uma quantidade válida.', 'error');
    return;
  }

  if (prod.foraDaNota) {
    const atual = state.entrada.extras[prod.codProd]?.qtdConferida || 0;
    state.entrada.extras[prod.codProd] = {
      codProd: prod.codProd,
      descrProd: prod.descrProd,
      codVol: prod.codVol || 'UN',
      qtdConferida: Number((atual + qtd).toFixed(4)),
    };
  } else {
    const atual = state.entrada.conferidos[prod.codProd] || 0;
    state.entrada.conferidos[prod.codProd] = Number((atual + qtd).toFixed(4));
  }

  state.entrada.produtoAtual = null;
  state.entrada.ultimoResultadoVerificacao = null;
  document.getElementById('entradaProdutoEncontrado').classList.add('hidden');
  document.getElementById('bannerVerificacao').classList.add('hidden');

  renderConferenciaEntrada();
  salvarConferenciaServidor(false);
  document.getElementById('inputBarcodeEntrada').focus();
}

function renderConferenciaEntrada() {
  const itens = state.entrada.itensEsperados;
  const conferidos = state.entrada.conferidos;
  const extras = Object.values(state.entrada.extras).filter((e) => e.qtdConferida > 0);
  const verif = state.entrada.ultimoResultadoVerificacao;
  const jaRecebida = state.entrada.recebimentoStatus?.jaRecebida;
  const emRecontagem = !jaRecebida && state.entrada.etapa === 'RECONTAGEM';
  const setDivergentes = new Set((state.entrada.codProdsDivergentes || []).map((c) => Number(c)));
  const filtrarSomenteDivergentes = emRecontagem && !state.entrada.mostrarTodosNaRecontagem && setDivergentes.size > 0;

  // Atualiza títulos, botões e instruções conforme etapa (Contagem x Recontagem)
  const tituloTabela = document.getElementById('tituloTabelaEntrada');
  const btnVoltarTodos = document.getElementById('btnVoltarTodosItens');
  const hintRodape = document.getElementById('textoHintRecebimento');
  const btnPrincipal = document.getElementById('btnVerificarELancar');

  if (tituloTabela) {
    tituloTabela.textContent = filtrarSomenteDivergentes
      ? `3. RECONTAGEM CEGA — Apenas Itens com Divergência (${setDivergentes.size})`
      : '3. Itens da Nota × Quantidade Conferida';
  }
  if (btnVoltarTodos) {
    btnVoltarTodos.classList.toggle('hidden', !emRecontagem);
    btnVoltarTodos.textContent = state.entrada.mostrarTodosNaRecontagem
      ? 'Mostrar Apenas Divergentes'
      : 'Ver Todos os Itens';
  }
  if (!jaRecebida && hintRodape && btnPrincipal) {
    if (emRecontagem) {
      hintRodape.innerHTML =
        'Reconte fisicamente <strong>apenas os itens divergentes</strong>. Se a recontagem confirmar a mesma quantidade da 1ª contagem, o sistema autorizará a entrada da nota e emitirá automaticamente a nota de ajuste (TOP 5001).';
      if (!btnPrincipal.disabled) {
        btnPrincipal.textContent = 'Confirmar Recontagem e Concluir';
      }
    } else {
      hintRodape.innerHTML =
        'As quantidades bipadas são <strong>salvas automaticamente</strong> para continuar depois. Ao finalizar, caso haja divergência, o sistema solicitará recontagem apenas dos itens divergentes.';
      if (!btnPrincipal.disabled) {
        btnPrincipal.textContent = 'Finalizar Conferência';
      }
    }
  }

  // Atualiza barra de progresso (quantos itens da nota já foram bipados)
  const qtdItensBipados = itens.filter((i) => (conferidos[i.codProd] || 0) > 0).length;
  const pct = itens.length ? Math.round((qtdItensBipados / itens.length) * 100) : 0;
  document.getElementById('confTextoProgresso').textContent = jaRecebida
    ? `Nota já recebida e confirmada no estoque (${itens.length} itens)`
    : emRecontagem
      ? `Etapa de Recontagem: ${setDivergentes.size} item(ns) divergente(s) para recontar`
      : `${qtdItensBipados} de ${itens.length} item(ns) da nota bipados`;
  document.getElementById('confPercentualProgresso').textContent = jaRecebida ? '100%' : `${pct}%`;
  document.getElementById('confBarraProgresso').style.width = jaRecebida ? '100%' : `${pct}%`;

  const verifMap = new Map();
  if (verif?.itens) {
    verif.itens.forEach((vi) => verifMap.set(vi.codProd, vi));
  }

  const itensExibidos = filtrarSomenteDivergentes
    ? itens.filter((it) => setDivergentes.has(Number(it.codProd)))
    : itens;

  // Conferência 100% cega: nunca exibe quantidade esperada da nota nem diferença exata
  const rowsHtml = itensExibidos.map((item) => {
    const qtdConf = jaRecebida
      ? (item.qtdEsperada ?? conferidos[item.codProd] ?? 0)
      : conferidos[item.codProd] || 0;
    const itemVerif = verifMap.get(item.codProd);
    const ehDivergente = setDivergentes.has(Number(item.codProd));

    let rowClass = '';
    let statusBadge = `<span class="badge badge-amber">Aguardando bip</span>`;

    if (jaRecebida) {
      rowClass = 'row-ok';
      statusBadge = `<span class="badge badge-green">Recebido</span>`;
    } else if (emRecontagem && ehDivergente) {
      rowClass = 'row-divergente';
      statusBadge =
        qtdConf > 0
          ? `<span class="badge badge-blue">Recontado (${qtdConf} ${escapeHtml(item.codVol)})</span>`
          : `<span class="badge badge-red">⚠ Divergente — Recontar</span>`;
    } else if (itemVerif) {
      if (itemVerif.status === 'OK') {
        rowClass = 'row-ok';
        statusBadge = `<span class="badge badge-green">✓ OK</span>`;
      } else {
        rowClass = 'row-divergente';
        statusBadge = `<span class="badge badge-red">⚠ Divergente — Recontar</span>`;
      }
    } else if (qtdConf > 0) {
      statusBadge = `<span class="badge badge-blue">Bipado (${qtdConf} ${escapeHtml(item.codVol)})</span>`;
    }

    return `
      <tr class="${rowClass}">
        <td><strong>${item.codProd}</strong></td>
        <td>${escapeHtml(item.descrProd)}</td>
        <td><code>${escapeHtml(item.codBarraPrincipal)}</code></td>
        <td>${escapeHtml(item.codVol)}</td>
        <td>
          ${
            jaRecebida
              ? `<strong>${qtdConf}</strong>`
              : `<input
                  type="number"
                  class="inline-qty-input"
                  min="0"
                  step="any"
                  value="${qtdConf}"
                  onchange="ajustarQtdConferida(${item.codProd}, this.value, false)"
                />`
          }
        </td>
        <td>${statusBadge}</td>
        <td>
          ${
            jaRecebida
              ? '—'
              : `<button type="button" class="btn btn-ghost btn-sm" onclick="ajustarQtdConferida(${item.codProd}, 0, false)">
                  Zerar item
                </button>`
          }
        </td>
      </tr>
    `;
  });

  // Renderiza eventuais itens extras (fora da nota) — na recontagem também inclui extras divergentes mesmo zerados
  const extrasMapExibir = new Map();
  for (const extra of extras) {
    extrasMapExibir.set(Number(extra.codProd), extra);
  }
  if (emRecontagem && state.entrada.primeiraContagem?.extras) {
    for (const exPrim of Object.values(state.entrada.primeiraContagem.extras)) {
      const cp = Number(exPrim.codProd);
      if (setDivergentes.has(cp) && !extrasMapExibir.has(cp)) {
        extrasMapExibir.set(cp, {
          ...exPrim,
          qtdConferida: 0,
        });
      }
    }
  }

  for (const extra of extrasMapExibir.values()) {
    rowsHtml.push(`
      <tr class="row-divergente">
        <td><strong>${extra.codProd}</strong></td>
        <td>${escapeHtml(extra.descrProd)}</td>
        <td><span class="badge badge-red">FORA DA NOTA</span></td>
        <td>${escapeHtml(extra.codVol)}</td>
        <td>
          <input
            type="number"
            class="inline-qty-input"
            min="0"
            step="any"
            value="${extra.qtdConferida}"
            onchange="ajustarQtdConferida(${extra.codProd}, this.value, true)"
          />
        </td>
        <td><span class="badge badge-red">⚠ Item fora da nota — Recontar</span></td>
        <td>
          <button type="button" class="btn-danger-sm" onclick="ajustarQtdConferida(${extra.codProd}, 0, true)">
            Zerar
          </button>
        </td>
      </tr>
    `);
  }

  document.getElementById('tabelaItensEntrada').innerHTML = rowsHtml.join('');
}

window.ajustarQtdConferida = function ajustarQtdConferida(codProd, valor, isExtra) {
  const qtd = Math.max(0, Number(valor || 0));
  if (isExtra) {
    if (qtd === 0) {
      delete state.entrada.extras[codProd];
    } else {
      const baseExtra =
        state.entrada.extras[codProd] || state.entrada.primeiraContagem?.extras?.[codProd] || {
          codProd: Number(codProd),
          descrProd: `Produto ${codProd}`,
          codVol: 'UN',
        };
      state.entrada.extras[codProd] = {
        ...baseExtra,
        qtdConferida: Number(qtd.toFixed(4)),
      };
    }
  } else {
    if (qtd === 0) delete state.entrada.conferidos[codProd];
    else state.entrada.conferidos[codProd] = Number(qtd.toFixed(4));
  }
  state.entrada.ultimoResultadoVerificacao = null;
  document.getElementById('bannerVerificacao').classList.add('hidden');
  renderConferenciaEntrada();
  salvarConferenciaServidor(false);
};

async function verificarELancarRecebimento() {
  if (!state.entrada.nota) return;
  hideAlert();

  const codEmpDestino = Number(document.getElementById('entradaEmpDest').value);
  const codLocalDestino = Number(document.getElementById('entradaLocalDest').value);
  const responsavel = document.getElementById('entradaResponsavel').value.trim();

  if (responsavel) localStorage.setItem(STORAGE_OPERADOR, responsavel);

  const itensConferidos = Object.entries(state.entrada.conferidos).map(([codProd, qtdConferida]) => ({
    codProd: Number(codProd),
    qtdConferida: Number(qtdConferida),
  }));
  const itensExtras = Object.values(state.entrada.extras).filter((e) => Number(e.qtdConferida || 0) > 0);

  const primeiraContagemPayload = state.entrada.primeiraContagem
    ? {
        itensConferidos: Object.entries(state.entrada.primeiraContagem.conferidos || {}).map(
          ([codProd, qtdConferida]) => ({
            codProd: Number(codProd),
            qtdConferida: Number(qtdConferida),
          })
        ),
        itensExtras: Object.values(state.entrada.primeiraContagem.extras || {}).filter(
          (e) => Number(e.qtdConferida || 0) > 0
        ),
      }
    : null;

  const btn = document.getElementById('btnVerificarELancar');
  const banner = document.getElementById('bannerVerificacao');

  try {
    btn.disabled = true;
    btn.textContent =
      state.entrada.etapa === 'RECONTAGEM'
        ? 'Validando Recontagem e Processando...'
        : 'Verificando Conferência...';

    const res = await apiFetch('/api/recebimento/lancar', {
      method: 'POST',
      body: JSON.stringify({
        nunotaSaida: state.entrada.nota.nunota,
        codEmpDestino,
        codLocalDestino,
        responsavel,
        itensConferidos,
        itensExtras,
        etapa: state.entrada.etapa,
        primeiraContagem: primeiraContagemPayload,
      }),
    });

    if (!res.sucesso) {
      playSound('error');
      const snapshotAtual = clonarEstadoContagem(state.entrada.conferidos, state.entrada.extras);
      const codsDivergentes = (res.verificacao?.divergencias || []).map((d) => Number(d.codProd));

      state.entrada.ultimoResultadoVerificacao = res.verificacao;
      state.entrada.etapa = 'RECONTAGEM';
      state.entrada.primeiraContagem = snapshotAtual;
      state.entrada.codProdsDivergentes = codsDivergentes;
      state.entrada.mostrarTodosNaRecontagem = false;

      // Zera apenas os itens divergentes para que o operador faça uma recontagem cega limpa
      for (const cp of codsDivergentes) {
        delete state.entrada.conferidos[cp];
        delete state.entrada.extras[cp];
      }

      document.getElementById('confBadgeStatusEntrada').innerHTML = `
        <span class="badge badge-red">⚠ Em Recontagem Cega (${codsDivergentes.length} divergente(s))</span>
      `;

      renderConferenciaEntrada();
      salvarConferenciaServidor(true);

      const tituloBanner = res.recontagemDivergiuDaPrimeira
        ? '⚠️ Recontagem diferente da 1ª contagem — Reconte novamente'
        : '⚠️ Divergência detectada — Recontagem Obrigatória';
      const textoBanner = res.recontagemDivergiuDaPrimeira
        ? 'A nova contagem ficou diferente da 1ª contagem e ainda não bate com a nota. Reconte novamente os itens listados abaixo para confirmar a quantidade física real.'
        : 'Exibimos abaixo apenas os itens que apresentaram divergência. Reconte fisicamente cada um e informe a quantidade real (conferência cega). Se a recontagem confirmar a mesma quantidade da 1ª contagem, a entrada será autorizada e o ajuste será emitido automaticamente.';

      banner.className = 'card verification-banner is-error';
      banner.innerHTML = `
        <div class="card-header" style="margin-bottom:6px">
          <h2>${tituloBanner}</h2>
          <span class="badge badge-red">Conferência Cega • ${codsDivergentes.length} item(ns)</span>
        </div>
        <p>${textoBanner}</p>
      `;
      banner.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      return;
    }

    // SUCESSO — NOTA DE ENTRADA LANÇADA NO SANKHYA (100% OU COM AJUSTE AUTOMÁTICO DE DIVERGÊNCIA)!
    playSound('complete');
    state.entrada.mostrarQtdNota = true;
    state.entrada.ultimoResultadoVerificacao = res.verificacao;
    state.entrada.etapa = 'CONTAGEM';
    state.entrada.primeiraContagem = null;
    state.entrada.codProdsDivergentes = [];
    state.entrada.recebimentoStatus = {
      jaRecebida: true,
      nunotaEntradaConfirmada: res.nunotaEntrada,
    };
    atualizarStatusSalvamentoUI('');

    document.getElementById('cardScannerEntrada').classList.add('hidden');
    document.getElementById('footerRecebimentoAcoes').classList.add('hidden');
    document.getElementById('confBadgeStatusEntrada').innerHTML = res.divergenciaConfirmada
      ? `<span class="badge badge-green">ENTRADA AUTORIZADA COM AJUSTE (NUNOTA ${res.nunotaEntrada})</span>`
      : `<span class="badge badge-green">RECEBIDO 100% • ENTRADA LANÇADA (NUNOTA ${res.nunotaEntrada})</span>`;

    renderConferenciaEntrada();
    carregarConferenciasEmAndamento();

    const notasAjusteHtml = (res.notasAjusteEmitidas || [])
      .map(
        (na) => `
          <div style="margin-top:12px; padding:12px; border-radius:10px; border:1px solid #bfdbfe; background:#eff6ff;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
              <div>
                <strong>📄 ${escapeHtml(na.titulo)} — TOP 5001</strong>
                <div style="font-size:0.86rem; color:#1e3a8a; margin-top:2px;">
                  NF Nº <strong>${na.numnota || na.nunota}</strong> (NUNOTA ${na.nunota}) • ${escapeHtml(na.origem)} ➔ ${escapeHtml(na.destino)}
                  • Status: <strong>${na.statusNota === 'L' ? 'Liberada / Confirmada' : na.statusNota}</strong>
                </div>
              </div>
              <div style="display:flex; gap:6px; flex-wrap:wrap;">
                <button type="button" class="btn btn-success btn-sm" onclick="abrirImpressaoDanfe(${na.nunota}, '${na.numnota || ''}')">
                  🖨️ DANFE PDF
                </button>
                <button type="button" class="btn btn-primary btn-sm" onclick="abrirModalEtiquetasVolumes({ destino: '${escapeHtml(na.destino)}', origem: '${escapeHtml(na.origem)}', numnota: '${na.numnota || na.nunota}', nunota: ${na.nunota}, qtdVolumes: 1 })">
                  🏷️ Etiqueta 10×8cm
                </button>
              </div>
            </div>
            <ul style="margin:8px 0 0 18px; font-size:0.85rem; color:#1e293b;">
              ${(na.itens || [])
                .map(
                  (it) =>
                    `<li><strong>${it.codProd}</strong> — ${escapeHtml(it.descrProd)}: <strong>${it.qtd} ${escapeHtml(it.codVol)}</strong></li>`
                )
                .join('')}
            </ul>
            ${
              na.avisoConfirmacao
                ? `<div class="alert alert-info" style="margin-top:8px">Aviso Sankhya: ${escapeHtml(na.avisoConfirmacao)}</div>`
                : ''
            }
          </div>
        `
      )
      .join('');

    const errosAjusteHtml = (res.errosNotasAjuste || [])
      .map(
        (ea) => `
          <div class="alert alert-error" style="margin-top:10px; display:block;">
            <strong>⚠️ Não foi possível emitir automaticamente: ${escapeHtml(ea.titulo)}</strong><br/>
            Motivo: ${escapeHtml(ea.erro)}
            <ul style="margin:6px 0 0 18px; font-size:0.85rem;">
              ${(ea.itens || [])
                .map((it) => `<li>${it.codProd} — ${escapeHtml(it.descrProd)}: ${it.qtd} ${escapeHtml(it.codVol)}</li>`)
                .join('')}
            </ul>
          </div>
        `
      )
      .join('');

    banner.className = 'card verification-banner is-ok';
    banner.innerHTML = `
      <div class="card-header">
        <h2>${
          res.divergenciaConfirmada
            ? '✅ Entrada Autorizada e Ajuste de Divergência Emitido!'
            : '✅ OK — Recebido 100%! Nota de Entrada Lançada no Sankhya!'
        }</h2>
        <span class="badge badge-green">TOP 5005 Confirmada</span>
      </div>
      <div class="receipt-grid">
        <div class="receipt-stat">
          <small>NUNOTA de Entrada (TOP 5005)</small>
          <strong>${res.nunotaEntrada}</strong>
        </div>
        <div class="receipt-stat">
          <small>Número da Nota</small>
          <strong>${res.numnota}</strong>
        </div>
        <div class="receipt-stat">
          <small>Status no Sankhya</small>
          <strong>${res.statusNota === 'L' ? 'Liberada / Estoque Atualizado' : res.statusNota}</strong>
        </div>
      </div>
      ${notasAjusteHtml}
      ${errosAjusteHtml}
      ${
        res.avisoConfirmacao
          ? `<div class="alert alert-info" style="margin-top:12px">Aviso Sankhya: ${escapeHtml(res.avisoConfirmacao)}</div>`
          : ''
      }
    `;
    banner.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (err) {
    playSound('error');
    showAlert(`Erro ao verificar/lançar recebimento: ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent =
      state.entrada.etapa === 'RECONTAGEM'
        ? 'Confirmar Recontagem e Concluir'
        : 'Finalizar Conferência';
  }
}

// ============================================================================
// ABA 3: DASHBOARD DE NOTAS EMITIDAS X CONFERIDAS
// ============================================================================
state.dashboard = {
  dados: null,
  somenteAtrasadas: false,
};

function formatMoeda(valor) {
  return Number(valor || 0).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

function toIsoInputDate(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function inicializarDatasDash(diasAtras = 15) {
  const fim = new Date();
  const ini = new Date();
  ini.setDate(fim.getDate() - diasAtras);
  document.getElementById('dashDtInicio').value = toIsoInputDate(ini);
  document.getElementById('dashDtFim').value = toIsoInputDate(fim);
}

window.atalhoPeriodoDash = function atalhoPeriodoDash(diasAtras) {
  inicializarDatasDash(diasAtras);
  state.dashboard.somenteAtrasadas = false;
  carregarRecentes();
};

window.filtrarStatusRapido = function filtrarStatusRapido(modo) {
  if (modo === 'ATRASADAS') {
    document.getElementById('dashStatus').value = 'NAO_CONFERIDAS';
    state.dashboard.somenteAtrasadas = true;
  } else {
    document.getElementById('dashStatus').value = modo;
    state.dashboard.somenteAtrasadas = false;
  }
  renderizarDashboardLocal();
};

window.filtrarLojaDestinoDash = function filtrarLojaDestinoDash(codEmpDest) {
  const sel = document.getElementById('dashEmpDestino');
  sel.value = sel.value === String(codEmpDest) ? '' : String(codEmpDest);
  carregarRecentes();
};

async function carregarRecentes(silencioso = false) {
  const tbody = document.getElementById('tabelaRecentes');
  if (!silencioso) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="9">Consultando notas emitidas e conferências no Sankhya...</td></tr>`;
  }

  try {
    const dtInicio = document.getElementById('dashDtInicio')?.value || '';
    const dtFim = document.getElementById('dashDtFim')?.value || '';
    const codEmpOrigem = document.getElementById('dashEmpOrigem')?.value || '';
    const codEmpDestino = document.getElementById('dashEmpDestino')?.value || '';

    const params = new URLSearchParams({
      dtInicio,
      dtFim,
      codEmpOrigem,
      codEmpDestino,
      status: 'TODAS',
    });

    const data = await apiFetch(`/api/dashboard/transferencias?${params.toString()}`);
    state.dashboard.dados = data;

    // Atualiza pílula de pendentes na barra superior
    const pillTopo = document.getElementById('badgePendentesTopo');
    if (pillTopo) {
      const pend = Number(data.kpis?.totalNaoConferidas || 0);
      pillTopo.textContent = pend;
      pillTopo.classList.toggle('hidden', pend === 0);
    }

    renderizarDashboardLocal();
  } catch (err) {
    if (!silencioso) {
      tbody.innerHTML = `<tr class="empty-row"><td colspan="9">Erro ao carregar dashboard: ${escapeHtml(err.message)}</td></tr>`;
    }
  }
}

function renderizarDashboardLocal() {
  const data = state.dashboard.dados;
  if (!data) return;

  const kpis = data.kpis || {};
  document.getElementById('kpiTotalEmitidas').textContent = kpis.totalEmitidas ?? 0;
  document.getElementById('kpiValorEmitido').textContent = `${formatMoeda(kpis.valorTotalEmitido)} no período`;

  document.getElementById('kpiTotalConferidas').textContent = kpis.totalConferidas ?? 0;
  document.getElementById('kpiPctConferido').textContent = `${kpis.percentualConferido ?? 0}%`;
  document.getElementById('kpiValorConferido').textContent = `${formatMoeda(kpis.valorConferido)} recebido`;

  document.getElementById('kpiTotalPendentes').textContent = kpis.totalNaoConferidas ?? 0;
  document.getElementById('kpiValorPendente').textContent = `${formatMoeda(kpis.valorNaoConferido)} em trânsito`;

  document.getElementById('kpiTotalAtrasadas').textContent = kpis.atrasadasMais2Dias ?? 0;

  // Cards por Loja Destino
  const gridLojas = document.getElementById('dashPorLojaGrid');
  const lojas = data.porLojaDestino || [];
  if (!lojas.length) {
    gridLojas.innerHTML = `<p class="sub-hint">Nenhuma nota emitida no período selecionado.</p>`;
  } else {
    gridLojas.innerHTML = lojas
      .map((l) => {
        const pct = l.emitidas > 0 ? Math.round((l.conferidas / l.emitidas) * 100) : 0;
        return `
          <div class="store-stat-card" onclick="filtrarLojaDestinoDash('${l.codEmpDestino || ''}')">
            <div class="store-stat-header">
              <strong>${escapeHtml(l.loja)}</strong>
              <span class="badge ${l.naoConferidas > 0 ? 'badge-amber' : 'badge-green'}">
                ${l.naoConferidas > 0 ? `${l.naoConferidas} pendente(s)` : '100% em dia'}
              </span>
            </div>
            <div class="store-stat-counts">
              <span>Conferidas: <strong>${l.conferidas}</strong>/${l.emitidas}</span>
              <span>Pendente: <strong>${formatMoeda(l.valorPendente)}</strong></span>
            </div>
            <div class="progress-bar">
              <div class="progress-fill" style="width: ${pct}%"></div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  // Filtra notas localmente por status / atrasadas / busca rápida
  const statusSel = document.getElementById('dashStatus').value;
  const termo = document.getElementById('dashBusca').value.trim().toLowerCase();

  const filtradas = (data.notas || []).filter((n) => {
    if (state.dashboard.somenteAtrasadas) {
      if (n.conferida || n.diasEmAberto < 2) return false;
    } else if (statusSel === 'CONFERIDAS' && !n.conferida) {
      return false;
    } else if (statusSel === 'NAO_CONFERIDAS' && n.conferida) {
      return false;
    }

    if (termo) {
      const tagDevolucao = n.ehDevolucaoErroTransferencia ? 'devolucao erro transferencia ajuste divergencia' : '';
      const texto = `${n.numnota} ${n.nunota} ${n.nunotaEntrada || ''} ${n.origem} ${n.destino} ${tagDevolucao}`.toLowerCase();
      if (!texto.includes(termo)) return false;
    }
    return true;
  });

  document.getElementById('dashContadorLinhas').textContent = filtradas.length;
  document.getElementById('dashTituloTabela').textContent = state.dashboard.somenteAtrasadas
    ? 'Notas Não Conferidas há 2 Dias ou Mais'
    : statusSel === 'CONFERIDAS'
      ? 'Notas Já Conferidas e Lançadas'
      : statusSel === 'NAO_CONFERIDAS'
        ? 'Notas Não Conferidas (Aguardando Recebimento)'
        : 'Todas as Notas Emitidas no Período';

  const tbody = document.getElementById('tabelaRecentes');
  if (!filtradas.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="9">Nenhuma nota encontrada para o filtro selecionado.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtradas
    .map((t) => {
      let badgeStatus = '';
      if (t.conferida) {
        badgeStatus = `<span class="badge badge-green">✓ Conferida</span>`;
      } else if (t.diasEmAberto >= 2) {
        badgeStatus = `<span class="badge badge-red">⚠ Não Conferida (${t.diasEmAberto} dias)</span>`;
      } else if (t.diasEmAberto === 1) {
        badgeStatus = `<span class="badge badge-amber">Não Conferida (Ontem)</span>`;
      } else {
        badgeStatus = `<span class="badge badge-amber">Não Conferida (Hoje)</span>`;
      }

      const infoEntrada = t.conferida
        ? `<strong>NUNOTA ${t.nunotaEntrada}</strong><div style="font-size:0.76rem;color:#64748b">${escapeHtml(t.dtEntrada || '')}</div>`
        : t.preNotaPendente
          ? `<span class="badge badge-blue">Pré-nota ${t.nunotaEntrada}</span>`
          : `<span style="color:#94a3b8">—</span>`;

      const ehDevolucaoErro =
        Boolean(t.ehDevolucaoErroTransferencia) ||
        /ajuste autom[aá]tico de diverg[eê]ncia|devolu[cç][aã]o de erro de transfer[eê]ncia/i.test(
          String(t.observacaoSaida || '')
        );

      const rowClass = ehDevolucaoErro
        ? 'row-devolucao-erro'
        : t.conferida
          ? 'row-ok'
          : t.diasEmAberto >= 2
            ? 'row-divergente'
            : '';

      const seloDevolucao = ehDevolucaoErro
        ? `<div style="margin-top:4px"><span class="badge badge-purple">🔁 Devolução de erro de transferência</span></div>`
        : '';

      return `
        <tr class="${rowClass}">
          <td><strong>${t.numnota}</strong></td>
          <td>${t.nunota}</td>
          <td>${escapeHtml(t.dtNeg)}</td>
          <td>
            <div style="font-size:0.84rem">${escapeHtml(t.origem)}</div>
            <div style="font-weight:700;color:#0f172a">➔ ${escapeHtml(t.destino)}</div>
            ${seloDevolucao}
          </td>
          <td>${t.qtdVol}</td>
          <td>${formatMoeda(t.vlrNota)}</td>
          <td>${badgeStatus}</td>
          <td>${infoEntrada}</td>
          <td>
            <div class="dash-actions-cell">
              <button type="button" class="btn btn-outline btn-sm" onclick="abrirImpressaoDanfe(${t.nunota}, '${t.numnota}')" title="Visualizar e imprimir DANFE oficial">
                🖨️ DANFE
              </button>
              <button type="button" class="btn btn-ghost btn-sm" onclick="verItensNotaDashboard(${t.nunota})">
                Itens
              </button>
              ${
                t.conferida
                  ? ''
                  : `<button type="button" class="btn btn-primary btn-sm" onclick="abrirNotaNoRecebimento(${t.numnota}, ${t.codEmpDestino || ''})">
                      Conferir
                    </button>`
              }
            </div>
          </td>
        </tr>
      `;
    })
    .join('');
}

window.verItensNotaDashboard = async function verItensNotaDashboard(nunota) {
  const modal = document.getElementById('modalItensNotaDash');
  const conteudo = document.getElementById('modalNotaConteudo');
  const rodape = document.getElementById('modalNotaRodape');
  modal.classList.remove('hidden');

  document.getElementById('modalNotaTitulo').textContent = `Carregando Nota NUNOTA ${nunota}...`;
  document.getElementById('modalNotaSub').textContent = '';
  conteudo.innerHTML = `<p style="padding:16px;color:#64748b">Consultando itens da nota no Sankhya...</p>`;
  rodape.innerHTML = '';

  try {
    const data = await apiFetch(`/api/recebimento/nota?numero=${encodeURIComponent(nunota)}&modo=detalhe`);
    const n = data.nota;
    const jaRec = data.recebimentoStatus?.jaRecebida;

    document.getElementById('modalNotaTitulo').textContent =
      `Nota Nº ${n.numnota} (NUNOTA ${n.nunota}) • ${formatMoeda(n.vlrNota)}`;
    document.getElementById('modalNotaSub').textContent =
      `Emissão: ${n.dtNeg} • ${n.nomeEmpOrigem} ➔ ${n.nomeEmpDestinoEsperado || 'Destino'}`;

    const rows = (data.itens || [])
      .map(
        (it) => `
        <tr>
          <td><strong>${it.codProd}</strong></td>
          <td>${escapeHtml(it.descrProd)}</td>
          <td><code>${escapeHtml(it.codBarraPrincipal)}</code></td>
          <td><strong>${it.qtdEsperada} ${escapeHtml(it.codVol)}</strong></td>
          <td>${formatMoeda(it.vlrUnit)}</td>
          <td>${formatMoeda(it.vlrTot)}</td>
        </tr>
      `
      )
      .join('');

    conteudo.innerHTML = `
      <table class="data-table">
        <thead>
          <tr>
            <th>Cód.</th>
            <th>Produto</th>
            <th>Cód. Barras</th>
            <th>Quantidade</th>
            <th>Vlr. Unit.</th>
            <th>Total</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    `;

    rodape.innerHTML = `
      <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
        <button type="button" class="btn btn-success btn-sm" onclick="document.getElementById('modalItensNotaDash').classList.add('hidden'); abrirImpressaoDanfe(${n.nunota}, '${n.numnota}')">
          🖨️ Imprimir DANFE (PDF)
        </button>
        <button type="button" class="btn btn-primary btn-sm" onclick="reimprimirEtiquetasDashboard('${escapeHtml(n.nomeEmpDestinoEsperado || 'Loja Destino')}', '${escapeHtml(n.nomeEmpOrigem || '')}', '${n.numnota || n.nunota}', ${n.nunota})">
          🏷️ Etiquetas (10×8cm)
        </button>
        <button type="button" class="btn btn-outline btn-sm" onclick="imprimirRomaneioConferencia(${n.nunota})">
          📋 Imprimir Romaneio
        </button>
      </div>
      <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
        ${
          jaRec
            ? `<span class="badge badge-green">✓ Já Conferida e Lançada (NUNOTA Entrada: ${data.recebimentoStatus.nunotaEntradaConfirmada})</span>`
            : `<span class="badge badge-amber">Pendente de Conferência</span>
               <button type="button" class="btn btn-primary btn-sm" onclick="document.getElementById('modalItensNotaDash').classList.add('hidden'); abrirNotaNoRecebimento(${n.numnota}, ${n.codEmpDestinoEsperado || ''})">
                 Conferir Nota
               </button>`
        }
      </div>
    `;
  } catch (err) {
    conteudo.innerHTML = `<p style="padding:16px;color:#dc2626">${escapeHtml(err.message)}</p>`;
  }
};

// ============================================================================
// IMPRESSÃO DO DANFE OFICIAL (PDF SANKHYA) E ROMANEIO DE CONFERÊNCIA
// ============================================================================
let nunotaDanfeAtivo = null;

window.abrirImpressaoDanfe = function abrirImpressaoDanfe(nunota, numnota = '', dadosEtiqueta = null) {
  nunotaDanfeAtivo = Number(nunota);
  const token = obterTokenSalvo();
  const urlPdf = `${API_BASE}/api/notas/${encodeURIComponent(nunota)}/danfe?auth=${encodeURIComponent(token)}`;

  document.getElementById('modalDanfeTitulo').textContent = numnota
    ? `Impressão DANFE — Nota Nº ${numnota} (NUNOTA ${nunota})`
    : `Impressão DANFE — NUNOTA ${nunota}`;
  document.getElementById('linkAbrirDanfeNovaAba').href = urlPdf;
  document.getElementById('iframeDanfePdf').src = urlPdf;

  const btnEtq = document.getElementById('btnAbrirEtiquetasAposDanfe');
  if (btnEtq) {
    if (dadosEtiqueta) {
      etiquetasPendentesAposDanfe = dadosEtiqueta;
      btnEtq.textContent = `🏷️ Etiquetas 10×8cm (${dadosEtiqueta.qtdVolumes} vol.)`;
      btnEtq.classList.remove('hidden');
    } else {
      etiquetasPendentesAposDanfe = null;
      btnEtq.classList.add('hidden');
    }
  }

  document.getElementById('modalImpressaoDanfe').classList.remove('hidden');
};

window.reimprimirEtiquetasDashboard = function reimprimirEtiquetasDashboard(destino, origem, numnota, nunota) {
  const qtdStr = window.prompt(`Quantos volumes deseja imprimir nas etiquetas da Nota ${numnota}?`, '1');
  if (!qtdStr) return;
  const qtd = parseInt(qtdStr, 10);
  if (!Number.isInteger(qtd) || qtd < 1) {
    showAlert('Informe um número inteiro válido de volumes (mínimo 1).', 'error');
    return;
  }
  document.getElementById('modalItensNotaDash').classList.add('hidden');
  abrirModalEtiquetasVolumes({ destino, origem, numnota, nunota, qtdVolumes: qtd });
};

/**
 * Gera e exibe na tela as etiquetas 10cm x 8cm (100mm x 80mm):
 * 1 página por volume: Loja de Destino, Número da Nota Fiscal, e "1 de N", "2 de N", ...
 */
window.abrirModalEtiquetasVolumes = function abrirModalEtiquetasVolumes({
  destino,
  origem = '',
  numnota,
  nunota,
  qtdVolumes,
}) {
  const total = Math.max(1, parseInt(qtdVolumes, 10) || 1);
  const nfTexto = String(numnota || nunota || '');
  const destinoTexto = String(destino || 'LOJA DESTINO').toUpperCase();
  const origemTexto = String(origem || 'UP MAIS').toUpperCase();
  const dataHoje = new Date().toLocaleDateString('pt-BR');
  const svgBarcode = gerarSvgCode128(nfTexto);

  let paginasHtml = '';
  for (let i = 1; i <= total; i++) {
    paginasHtml += `
      <div class="etiqueta">
        <div class="topo">
          <span>UP MAIS • TRANSFERÊNCIA</span>
          <span>${escapeHtml(dataHoje)}</span>
        </div>

        <div class="bloco-destino">
          <div class="rotulo">LOJA DE DESTINO</div>
          <div class="valor-destino">${escapeHtml(destinoTexto)}</div>
          <div class="origem-sub">Origem: ${escapeHtml(origemTexto)}</div>
        </div>

        <div class="bloco-meio">
          <div class="bloco-nf">
            <div class="rotulo">NOTA FISCAL</div>
            <div class="valor-nf">NF ${escapeHtml(nfTexto)}</div>
          </div>
          <div class="bloco-vol">
            <div class="rotulo">VOLUME</div>
            <div class="valor-vol">${i} de ${total}</div>
          </div>
        </div>

        <div class="bloco-barcode">
          ${svgBarcode}
        </div>
      </div>
    `;
  }

  const htmlDoc = `
    <!DOCTYPE html>
    <html lang="pt-BR">
    <head>
      <meta charset="UTF-8" />
      <title>Etiquetas Volumes NF ${escapeHtml(nfTexto)}</title>
      <style>
        @page {
          size: 100mm 80mm;
          margin: 0;
        }
        * {
          box-sizing: border-box;
          margin: 0;
          padding: 0;
        }
        body {
          font-family: 'Segoe UI', Arial, sans-serif;
          background: #cbd5e1;
          color: #000;
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 14px;
          padding: 16px;
        }
        .etiqueta {
          width: 100mm;
          height: 80mm;
          background: #fff;
          border: 1.5px solid #000;
          padding: 4mm 5mm;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          overflow: hidden;
          box-shadow: 0 4px 12px rgba(0,0,0,0.18);
          page-break-after: always;
          break-after: page;
        }
        .etiqueta:last-child {
          page-break-after: auto;
          break-after: auto;
        }
        .topo {
          display: flex;
          justify-content: space-between;
          font-size: 9pt;
          font-weight: 800;
          border-bottom: 1.5px solid #000;
          padding-bottom: 1.5mm;
          letter-spacing: 0.3px;
        }
        .rotulo {
          font-size: 7.5pt;
          font-weight: 800;
          letter-spacing: 0.6px;
          color: #222;
        }
        .bloco-destino {
          text-align: center;
          padding: 1.5mm 0;
          border-bottom: 1px dashed #000;
        }
        .valor-destino {
          font-size: 17pt;
          font-weight: 900;
          line-height: 1.1;
          margin-top: 1mm;
          word-break: break-word;
        }
        .origem-sub {
          font-size: 7.5pt;
          margin-top: 1mm;
          color: #333;
        }
        .bloco-meio {
          display: flex;
          justify-content: space-between;
          align-items: stretch;
          gap: 3mm;
          padding: 2mm 0;
        }
        .bloco-nf, .bloco-vol {
          flex: 1;
          border: 1.5px solid #000;
          border-radius: 2mm;
          padding: 2mm;
          text-align: center;
          display: flex;
          flex-direction: column;
          justify-content: center;
        }
        .bloco-vol {
          background: #000;
          color: #fff;
        }
        .bloco-vol .rotulo {
          color: #e2e8f0;
        }
        .valor-nf {
          font-size: 15pt;
          font-weight: 900;
          margin-top: 0.5mm;
        }
        .valor-vol {
          font-size: 18pt;
          font-weight: 900;
          margin-top: 0.5mm;
        }
        .bloco-barcode {
          text-align: center;
          line-height: 0;
        }
        .bloco-barcode svg {
          max-width: 86mm;
          height: 11mm;
        }
        @media print {
          body {
            background: #fff;
            padding: 0;
            gap: 0;
            display: block;
          }
          .etiqueta {
            box-shadow: none;
            border: 1px solid #000;
          }
        }
      </style>
    </head>
    <body>
      ${paginasHtml}
    </body>
    </html>
  `;

  document.getElementById('modalEtiquetasTitulo').textContent =
    `🏷️ Etiquetas de Volumes (10cm × 8cm) — NF ${nfTexto}`;
  document.getElementById('modalEtiquetasSub').textContent =
    `${destinoTexto} • ${total} etiqueta(s): 1 de ${total} até ${total} de ${total}`;

  const iframe = document.getElementById('iframeEtiquetasVolumes');
  iframe.srcdoc = htmlDoc;
  document.getElementById('modalEtiquetasVolumes').classList.remove('hidden');
};

// Gerador compacto de código de barras Code-128B em SVG puro (sem dependências externas)
const CODE128_PATTERNS = [
  '11011001100','11001101100','11001100110','10010011000','10010001100','10001001100','10011001000','10011000100',
  '10001100100','11001001000','11001000100','11000100100','10110011100','10011011100','10011001110','10111001100',
  '10011101100','10011100110','11001110010','11001011100','11001001110','11011100100','11001110100','11101101110',
  '11101001100','11100101100','11100100110','11101100100','11100110100','11100110010','11011011000','11011000110',
  '11000110110','10100011000','10001011000','10001000110','10110001000','10001101000','10001100010','11010001000',
  '11000101000','11000100010','10110111000','10110001110','10001101110','10111011000','10111000110','10001110110',
  '11101110110','11010001110','11000101110','11011101000','11011100010','11011101110','11101011000','11101000110',
  '11100010110','11101101000','11101100010','11100011010','11101111010','11001000010','11110001010','10100110000',
  '10100001100','10010110000','10010000110','10000101100','10000100110','10110010000','10110000100','10011010000',
  '10011000010','10000110100','10000110010','11000010010','11001010000','11110111010','11000010100','10001111010',
  '10100111100','10010111100','10010011110','10111100100','10011110100','10011110010','11110100100','11110010100',
  '11110010010','11011011110','11011110110','11110110110','10101111000','10100011110','10001011110','10111101000',
  '10111100010','11110101000','11110100010','10111011110','10111101110','11101011110','11110101110','11010000100',
  '11010010000','11010011100','1100011101011'
];

function gerarSvgCode128(texto) {
  const str = String(texto || '').trim();
  if (!str) return '';
  let checksum = 104; // Start Code B
  let bits = CODE128_PATTERNS[104];
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i) - 32;
    if (code < 0 || code > 94) continue;
    checksum += code * (i + 1);
    bits += CODE128_PATTERNS[code];
  }
  bits += CODE128_PATTERNS[checksum % 103] + CODE128_PATTERNS[106];

  const barW = 2;
  const height = 46;
  const totalW = (bits.length + 20) * barW;
  let rects = '';
  for (let i = 0; i < bits.length; i++) {
    if (bits[i] === '1') {
      rects += `<rect x="${(i + 10) * barW}" y="0" width="${barW}" height="${height}" fill="#000"/>`;
    }
  }
  return `<svg width="${totalW}" height="${height}" viewBox="0 0 ${totalW} ${height}" xmlns="http://www.w3.org/2000/svg">${rects}</svg>`;
}

window.imprimirRomaneioConferencia = async function imprimirRomaneioConferencia(nunota) {
  const win = window.open('', '_blank', 'width=900,height=780');
  if (!win) {
    showAlert('Permita pop-ups no navegador para abrir a folha de impressão do Romaneio.', 'error');
    return;
  }
  win.document.write('<p style="font-family:sans-serif;padding:24px">Gerando Romaneio de Conferência...</p>');

  try {
    const data = await apiFetch(`/api/recebimento/nota?numero=${encodeURIComponent(nunota)}&modo=detalhe`);
    const n = data.nota;
    const itens = data.itens || [];
    const totalVolumes = itens.reduce((a, i) => a + Number(i.qtdEsperada || 0), 0);
    const codigoPrincipal = String(n.numnota || n.nunota);
    const svgBarcode = gerarSvgCode128(codigoPrincipal);

    const linhasHtml = itens
      .map(
        (it, idx) => `
        <tr>
          <td style="text-align:center">${idx + 1}</td>
          <td><strong>${it.codProd}</strong></td>
          <td>${escapeHtml(it.descrProd)}</td>
          <td><code>${escapeHtml(it.codBarraPrincipal)}</code></td>
          <td style="text-align:center">${escapeHtml(it.codVol)}</td>
          <td style="text-align:right"><strong>${it.qtdEsperada}</strong></td>
          <td style="width:110px"></td>
        </tr>
      `
      )
      .join('');

    win.document.open();
    win.document.write(`
      <!DOCTYPE html>
      <html lang="pt-BR">
      <head>
        <meta charset="UTF-8" />
        <title>Romaneio Transferência — Nota ${codigoPrincipal}</title>
        <style>
          body { font-family: 'Segoe UI', Arial, sans-serif; color: #111; margin: 24px; font-size: 12px; }
          .header { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #000; padding-bottom: 12px; margin-bottom: 14px; }
          .header h1 { margin: 0 0 4px; font-size: 18px; }
          .barcode-box { text-align: center; }
          .barcode-box div { font-weight: 700; font-size: 13px; margin-top: 2px; letter-spacing: 2px; }
          .meta-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; background: #f8fafc; border: 1px solid #cbd5e1; padding: 12px; border-radius: 6px; margin-bottom: 16px; }
          table { width: 100%; border-collapse: collapse; margin-bottom: 24px; }
          th, td { border: 1px solid #94a3b8; padding: 7px 8px; text-align: left; }
          th { background: #e2e8f0; font-size: 11px; text-transform: uppercase; }
          .signatures { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 24px; margin-top: 44px; text-align: center; }
          .sig-line { border-top: 1px solid #000; padding-top: 6px; font-weight: 600; }
          @media print { .no-print { display: none; } body { margin: 10px; } }
        </style>
      </head>
      <body>
        <div class="no-print" style="margin-bottom:14px; display:flex; gap:8px;">
          <button onclick="window.print()" style="padding:10px 18px;background:#15803d;color:#fff;border:none;border-radius:6px;font-weight:700;cursor:pointer;">🖨️ Imprimir Agora</button>
          <button onclick="window.close()" style="padding:10px 18px;background:#e2e8f0;border:none;border-radius:6px;font-weight:700;cursor:pointer;">Fechar</button>
        </div>

        <div class="header">
          <div>
            <h1>ROMANEIO DE TRANSFERÊNCIA DE ESTOQUE</h1>
            <div><strong>Nota Nº:</strong> ${n.numnota} &nbsp;|&nbsp; <strong>NUNOTA:</strong> ${n.nunota} &nbsp;|&nbsp; <strong>Emissão:</strong> ${escapeHtml(n.dtNeg)}</div>
            ${n.chaveNfe ? `<div style="font-size:11px;margin-top:3px"><strong>Chave NF-e:</strong> ${escapeHtml(n.chaveNfe)}</div>` : ''}
          </div>
          <div class="barcode-box">
            ${svgBarcode}
            <div>NOTA ${escapeHtml(codigoPrincipal)}</div>
          </div>
        </div>

        <div class="meta-grid">
          <div>
            <div style="font-size:10px;color:#475569;font-weight:700">DE ONDE ESTÁ SAINDO (ORIGEM)</div>
            <div style="font-size:14px;font-weight:700">${escapeHtml(n.nomeEmpOrigem)}</div>
          </div>
          <div>
            <div style="font-size:10px;color:#475569;font-weight:700">PARA ONDE ESTÁ INDO (DESTINO)</div>
            <div style="font-size:14px;font-weight:700">${escapeHtml(n.nomeEmpDestinoEsperado || 'Loja Destino')}</div>
          </div>
          <div><strong>Itens Distintos:</strong> ${itens.length} &nbsp;|&nbsp; <strong>Total Volumes:</strong> ${totalVolumes}</div>
          <div><strong>Valor Total:</strong> ${formatMoeda(n.vlrNota)}</div>
        </div>

        <table>
          <thead>
            <tr>
              <th style="width:36px;text-align:center">#</th>
              <th style="width:75px">Cód.</th>
              <th>Descrição do Produto</th>
              <th style="width:130px">Cód. Barras</th>
              <th style="width:45px;text-align:center">Un.</th>
              <th style="width:80px;text-align:right">Qtd. Enviada</th>
              <th style="width:110px;text-align:center">Check Loja</th>
            </tr>
          </thead>
          <tbody>${linhasHtml}</tbody>
        </table>

        ${n.observacao ? `<p><strong>Observações:</strong> ${escapeHtml(n.observacao)}</p>` : ''}

        <div class="signatures">
          <div class="sig-line">Separação / Expedição (Origem)</div>
          <div class="sig-line">Motorista / Transporte</div>
          <div class="sig-line">Conferência / Recebimento (Loja)</div>
        </div>

        <script>setTimeout(() => window.print(), 350);</script>
      </body>
      </html>
    `);
    win.document.close();
  } catch (err) {
    win.close();
    showAlert(`Erro ao gerar romaneio: ${err.message}`, 'error');
  }
};

// ============================================================================
// MODAL DE BUSCA POR NOME (AUXILIAR)
// ============================================================================
async function pesquisarProdutoModal(termo) {
  const container = document.getElementById('listaResultadosModal');
  container.innerHTML = `<p style="color:#64748b">Pesquisando no Sankhya...</p>`;
  try {
    const codEmp = document.getElementById('saidaEmpOrig').value;
    const codLocal = document.getElementById('saidaLocalOrig').value;
    const data = await apiFetch(
      `/api/produtos/busca?termo=${encodeURIComponent(termo)}&codEmp=${encodeURIComponent(codEmp)}&codLocal=${encodeURIComponent(codLocal)}`
    );
    if (!data.itens?.length) {
      container.innerHTML = `<p style="color:#dc2626">Nenhum produto encontrado para "${escapeHtml(termo)}".</p>`;
      return;
    }
    container.innerHTML = data.itens
      .map(
        (p, idx) => `
        <div class="modal-item">
          <div>
            <strong>${p.codProd} - ${escapeHtml(p.descrProd)}</strong>
            <div style="font-size:0.8rem; color:#64748b">
              Barras: ${escapeHtml(p.codBarra || '—')} • Estoque no local: ${p.estoqueDisponivel} ${escapeHtml(p.codVol)}
            </div>
          </div>
          <button type="button" class="btn btn-primary btn-sm" data-idx="${idx}">Selecionar</button>
        </div>
      `
      )
      .join('');

    container.querySelectorAll('button[data-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = data.itens[Number(btn.dataset.idx)];
        document.getElementById('modalBuscaNome').classList.add('hidden');
        selecionarProdutoSaida(item);
      });
    });
  } catch (err) {
    container.innerHTML = `<p style="color:#dc2626">${escapeHtml(err.message)}</p>`;
  }
}

// ============================================================================
// EVENT LISTENERS
// ============================================================================
// ============================================================================
// ABA 4: GESTÃO DE USUÁRIOS (GERENTE REGIONAL)
// ============================================================================
function sugerirLoginPeloNome(nome) {
  const partes = String(nome || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .trim()
    .split(/\s+/)
    .filter((p) => p.length > 2 || !['da', 'de', 'do', 'das', 'dos'].includes(p));

  if (!partes.length) return '';
  if (partes.length === 1) return partes[0];
  return `${partes[0]}.${partes[partes.length - 1]}`;
}

async function carregarUsuariosSistema() {
  if (state.usuarioLogado?.perfil !== 'GERENTE_REGIONAL') return;
  const tbody = document.getElementById('tabelaUsuariosSistema');
  tbody.innerHTML = `<tr class="empty-row"><td colspan="7">Carregando usuários cadastrados...</td></tr>`;

  try {
    const data = await apiFetch('/api/usuarios');
    const persistente = Boolean(data.persistenciaNuvemAtiva);
    document.getElementById('avisoPersistenciaNuvem').classList.toggle('hidden', persistente);

    const badgeBanco = document.getElementById('badgeStatusBancoUsuarios');
    if (badgeBanco) {
      badgeBanco.className = `badge ${persistente ? 'badge-green' : 'badge-red'}`;
      badgeBanco.textContent = persistente
        ? `✓ Banco Conectado (${data.storageDriver})`
        : '⚠ Banco Não Conectado na Vercel';
    }

    if (data.senhaPadraoSugerida && !document.getElementById('novoUsuSenhaPadrao').value) {
      document.getElementById('novoUsuSenhaPadrao').value = data.senhaPadraoSugerida;
    }

    const empMap = new Map(state.empresas.map((e) => [e.codEmp, e.nomeFantasia]));
    const lista = data.usuarios || [];

    tbody.innerHTML = lista
      .map((u) => {
        const ehProprio = u.id === state.usuarioLogado?.id;
        const nomeLoja = empMap.get(Number(u.codEmpPadrao)) || `Empresa ${u.codEmpPadrao || 2}`;
        return `
          <tr>
            <td><strong>${escapeHtml(u.nomeCompleto)}</strong></td>
            <td><code>${escapeHtml(u.usuario)}</code></td>
            <td>
              <span class="badge ${u.perfil === 'GERENTE_REGIONAL' ? 'badge-blue' : 'badge-green'}">
                ${u.perfil === 'GERENTE_REGIONAL' ? 'Gerente Regional' : 'Operador'}
              </span>
            </td>
            <td>${escapeHtml(nomeLoja)}</td>
            <td>
              ${
                u.precisaTrocarSenha
                  ? `<span class="badge badge-amber">⏳ Aguardando 1º Acesso</span>`
                  : `<span class="badge badge-green">✓ Senha Pessoal OK</span>`
              }
            </td>
            <td>
              ${
                u.ativo
                  ? `<span class="badge badge-green">Ativo</span>`
                  : `<span class="badge badge-red">Bloqueado</span>`
              }
            </td>
            <td>
              <div class="dash-actions-cell">
                <button type="button" class="btn btn-outline btn-sm" onclick="resetarSenhaColaborador('${u.id}', '${escapeHtml(u.usuario)}')">
                  Resetar Senha
                </button>
                ${
                  ehProprio
                    ? ''
                    : `<button type="button" class="btn btn-ghost btn-sm" onclick="alternarAtivoColaborador('${u.id}', ${!u.ativo})">
                        ${u.ativo ? 'Bloquear' : 'Ativar'}
                      </button>
                      <button type="button" class="btn-danger-sm" onclick="excluirColaborador('${u.id}', '${escapeHtml(u.nomeCompleto)}')">
                        Excluir
                      </button>`
                }
              </div>
            </td>
          </tr>
        `;
      })
      .join('');
  } catch (err) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="7">Erro: ${escapeHtml(err.message)}</td></tr>`;
  }
}

function mostrarResumoCredencial(titulo, loginUsu, senhaProv) {
  const box = document.getElementById('boxCredencialCriada');
  box.classList.remove('hidden');
  const textoCopia = `Acesso Sistema de Transferências UP+\nUsuário: ${loginUsu}\nSenha provisória: ${senhaProv}\n(No primeiro acesso será solicitado criar uma senha pessoal)`;
  box.innerHTML = `
    <div class="card-header" style="margin-bottom:8px">
      <h3>✅ ${escapeHtml(titulo)}</h3>
      <button type="button" class="btn btn-primary btn-sm" id="btnCopiarCredencial">
        📋 Copiar Dados de Acesso
      </button>
    </div>
    <p>Envie os dados abaixo para o colaborador. No primeiro login, o sistema exigirá que ele crie uma nova senha:</p>
    <div class="receipt-grid">
      <div class="receipt-stat">
        <small>Usuário</small>
        <strong>${escapeHtml(loginUsu)}</strong>
      </div>
      <div class="receipt-stat">
        <small>Senha Padrão Provisória</small>
        <strong>${escapeHtml(senhaProv)}</strong>
      </div>
    </div>
  `;
  document.getElementById('btnCopiarCredencial').onclick = () => {
    navigator.clipboard?.writeText(textoCopia);
    document.getElementById('btnCopiarCredencial').textContent = '✓ Copiado!';
  };
}

window.resetarSenhaColaborador = async function resetarSenhaColaborador(userId, loginUsu) {
  const senhaPadrao = window.prompt(
    `Definir senha padrão provisória para "${loginUsu}" (ele terá que trocar no próximo login):`,
    'Mudar@123'
  );
  if (!senhaPadrao) return;

  try {
    const res = await apiFetch('/api/usuarios/resetar-senha', {
      method: 'POST',
      body: JSON.stringify({ userId, novaSenhaPadrao: senhaPadrao }),
    });
    playSound('complete');
    mostrarResumoCredencial('Senha Resetada para o Padrão!', res.usuario.usuario, res.senhaProvisoria);
    carregarUsuariosSistema();
  } catch (err) {
    showAlert(err.message, 'error');
  }
};

window.alternarAtivoColaborador = async function alternarAtivoColaborador(userId, novoAtivo) {
  try {
    await apiFetch('/api/usuarios/status', {
      method: 'POST',
      body: JSON.stringify({ userId, ativo: novoAtivo }),
    });
    carregarUsuariosSistema();
  } catch (err) {
    showAlert(err.message, 'error');
  }
};

window.excluirColaborador = async function excluirColaborador(userId, nome) {
  if (!window.confirm(`Tem certeza que deseja excluir permanentemente o usuário "${nome}"?`)) return;
  try {
    await apiFetch('/api/usuarios/excluir', {
      method: 'POST',
      body: JSON.stringify({ userId }),
    });
    carregarUsuariosSistema();
  } catch (err) {
    showAlert(err.message, 'error');
  }
};

// ============================================================================
// EVENT LISTENERS & SESSÃO INICIAL
// ============================================================================
async function processarPosAutenticacao(usuario) {
  state.usuarioLogado = usuario;
  if (usuario.precisaTrocarSenha) {
    exibirTelaTrocaSenha(true, usuario);
    return;
  }
  aplicarUsuarioLogadoUI(usuario);
  await inicializarMetadados();
}

async function inicializarSessao() {
  const token = obterTokenSalvo();
  if (!token) {
    exibirTelaLogin();
    return;
  }
  try {
    const me = await apiFetch('/api/auth/me');
    await processarPosAutenticacao(me.usuario);
  } catch (_) {
    exibirTelaLogin();
  }
}

document.addEventListener('DOMContentLoaded', () => {
  inicializarSessao();

  document.getElementById('formLoginSankhya').addEventListener('submit', async (e) => {
    e.preventDefault();
    const usuario = document.getElementById('loginUsuario').value.trim();
    const senha = document.getElementById('loginSenha').value;
    const btn = document.getElementById('btnEntrarLogin');
    const errBox = document.getElementById('loginErroBox');
    errBox.classList.add('hidden');

    try {
      btn.disabled = true;
      btn.textContent = 'Entrando...';
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ usuario, senha }),
      });
      localStorage.setItem(STORAGE_AUTH_TOKEN, res.token);
      localStorage.setItem(STORAGE_AUTH_USER, JSON.stringify(res.usuario));
      document.getElementById('loginSenha').value = '';
      playSound('complete');
      await processarPosAutenticacao(res.usuario);
    } catch (err) {
      playSound('error');
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Entrar no Sistema';
    }
  });

  // Troca de senha (1º acesso obrigatório ou voluntária)
  document.getElementById('formTrocarSenha').addEventListener('submit', async (e) => {
    e.preventDefault();
    const senhaAtual = document.getElementById('inputSenhaAtualTroca').value;
    const novaSenha = document.getElementById('inputNovaSenha').value.trim();
    const confirma = document.getElementById('inputConfirmarNovaSenha').value.trim();
    const errBox = document.getElementById('trocaSenhaErroBox');
    const btn = document.getElementById('btnSalvarNovaSenha');
    errBox.classList.add('hidden');

    if (novaSenha.length < 6) {
      errBox.textContent = 'A nova senha deve ter no mínimo 6 caracteres.';
      errBox.classList.remove('hidden');
      return;
    }
    if (novaSenha !== confirma) {
      errBox.textContent = 'A confirmação de senha não confere com a nova senha.';
      errBox.classList.remove('hidden');
      return;
    }

    try {
      btn.disabled = true;
      btn.textContent = 'Salvando nova senha...';
      const eraPrimeiroAcesso = Boolean(state.trocaSenhaObrigatoria);

      const res = await apiFetch('/api/auth/trocar-senha', {
        method: 'POST',
        body: JSON.stringify({
          ...(eraPrimeiroAcesso ? {} : { senhaAtual }),
          novaSenha,
        }),
      });

      localStorage.setItem(STORAGE_AUTH_TOKEN, res.token);
      localStorage.setItem(STORAGE_AUTH_USER, JSON.stringify(res.usuario));
      playSound('complete');

      aplicarUsuarioLogadoUI(res.usuario);
      if (eraPrimeiroAcesso) {
        await inicializarMetadados();
      } else {
        showAlert('Sua senha foi atualizada com sucesso!', 'success');
      }
    } catch (err) {
      playSound('error');
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Salvar Nova Senha e Continuar';
    }
  });

  document.getElementById('btnAbrirTrocaVoluntaria').addEventListener('click', () => {
    exibirTelaTrocaSenha(false, state.usuarioLogado);
  });

  document.getElementById('btnCancelarTrocaOpcional').addEventListener('click', () => {
    document.getElementById('trocaSenhaOverlay').classList.add('hidden');
  });

  document.getElementById('btnSairNaTroca').addEventListener('click', realizarLogout);
  document.getElementById('btnLogout').addEventListener('click', realizarLogout);

  // Gestão de Usuários (Gerente Regional)
  let loginEditadoManualmente = false;
  document.getElementById('novoUsuLogin').addEventListener('input', () => {
    loginEditadoManualmente = document.getElementById('novoUsuLogin').value.trim().length > 0;
  });

  document.getElementById('novoUsuNome').addEventListener('input', (e) => {
    if (!loginEditadoManualmente) {
      document.getElementById('novoUsuLogin').value = sugerirLoginPeloNome(e.target.value);
    }
  });

  document.getElementById('formCriarUsuario').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('btnSalvarNovoUsuario');
    try {
      btn.disabled = true;
      btn.textContent = 'Cadastrando...';

      const res = await apiFetch('/api/usuarios', {
        method: 'POST',
        body: JSON.stringify({
          nomeCompleto: document.getElementById('novoUsuNome').value.trim(),
          usuario: document.getElementById('novoUsuLogin').value.trim(),
          codEmpPadrao: document.getElementById('novoUsuLoja').value,
          perfil: document.getElementById('novoUsuPerfil').value,
          senhaPadrao: document.getElementById('novoUsuSenhaPadrao').value.trim(),
        }),
      });

      playSound('complete');
      document.getElementById('novoUsuNome').value = '';
      document.getElementById('novoUsuLogin').value = '';
      loginEditadoManualmente = false;

      mostrarResumoCredencial(
        `Usuário "${res.usuario.nomeCompleto}" cadastrado com sucesso!`,
        res.usuario.usuario,
        res.senhaInicialDefinida
      );
      carregarUsuariosSistema();
    } catch (err) {
      playSound('error');
      showAlert(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = '+ Cadastrar Usuário';
    }
  });

  document.getElementById('btnRecarregarUsuarios').addEventListener('click', carregarUsuariosSistema);

  // Abas
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Mudança de Empresa atualiza automaticamente o Local de Estoque padrão
  document.getElementById('saidaEmpOrig').addEventListener('change', (e) => {
    document.getElementById('saidaLocalOrig').value = String(obterLocalPadrao(e.target.value));
    salvarRascunhoSaida();
  });

  document.getElementById('saidaLocalOrig').addEventListener('change', salvarRascunhoSaida);
  document.getElementById('saidaEmpDest').addEventListener('change', salvarRascunhoSaida);

  document.getElementById('entradaEmpDest').addEventListener('change', (e) => {
    document.getElementById('entradaLocalDest').value = String(obterLocalPadrao(e.target.value));
  });

  // Bipagem de Saída
  document.getElementById('formScanSaida').addEventListener('submit', (e) => {
    e.preventDefault();
    processarBipSaida(document.getElementById('inputBarcodeSaida').value);
  });

  document.getElementById('formConfirmarQtdSaida').addEventListener('submit', (e) => {
    e.preventDefault();
    if (state.saida.produtoAtual) {
      adicionarItemListaSaida(state.saida.produtoAtual, document.getElementById('inputQtdSaida').value);
    }
  });

  document.getElementById('btnCancelarProdSaida').addEventListener('click', () => {
    state.saida.produtoAtual = null;
    document.getElementById('saidaProdutoEncontrado').classList.add('hidden');
    document.getElementById('inputBarcodeSaida').focus();
  });

  document.getElementById('btnLimparSaida').addEventListener('click', () => {
    if (!state.saida.itens.length) return;
    if (window.confirm('Deseja limpar todos os itens bipados na saída?')) {
      state.saida.itens = [];
      salvarRascunhoSaida();
      renderTabelaSaida();
    }
  });

  document.getElementById('btnEmitirNotaSaida').addEventListener('click', abrirModalVolumesAntesEmitir);

  document.getElementById('formConfirmarVolumesEmissao').addEventListener('submit', (e) => {
    e.preventDefault();
    emitirNotaTransferenciaSaida(document.getElementById('inputQtdVolumesEmissao').value);
  });

  document.getElementById('btnCancelarVolumesEmissao').addEventListener('click', () => {
    document.getElementById('modalConfirmarVolumes').classList.add('hidden');
  });

  // Consulta rápida na tela de Expedição para reimprimir DANFE (PDF) e Etiquetas (10x8cm)
  document.getElementById('btnAtalhoConsultaReimpressao')?.addEventListener('click', () => {
    const card = document.getElementById('cardConsultaReimpressao');
    card?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => document.getElementById('inputConsultaNotaSaida')?.focus(), 200);
  });

  document.getElementById('formConsultaReimpressaoSaida')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const num = document.getElementById('inputConsultaNotaSaida').value.trim();
    if (!num) return;

    const btn = document.getElementById('btnConsultarReimpressaoSaida');
    const box = document.getElementById('boxResultadoConsultaSaida');
    box.classList.add('hidden');

    try {
      btn.disabled = true;
      btn.textContent = 'Consultando...';

      const data = await apiFetch(`/api/recebimento/nota?numero=${encodeURIComponent(num)}&modo=detalhe`);
      const n = data.nota;
      const qtdVolNota = Math.max(1, parseInt(n.qtdVol || 1, 10) || 1);
      const destinoNome = n.nomeEmpDestinoEsperado || 'Loja Destino';
      const origemNome = n.nomeEmpOrigem || 'UP MAIS';

      box.classList.remove('hidden');
      box.innerHTML = `
        <div class="found-item-box" style="margin-top:0">
          <div class="found-item-info">
            <span class="found-kicker">NOTA LOCALIZADA NO SANKHYA</span>
            <h3>Nota Nº ${n.numnota || n.nunota} (NUNOTA ${n.nunota})</h3>
            <div class="found-meta">
              <span><strong>Emissão:</strong> ${escapeHtml(n.dtNeg || '—')}</span>
              <span><strong>Origem:</strong> ${escapeHtml(origemNome)}</span>
              <span><strong>Destino:</strong> ${escapeHtml(destinoNome)}</span>
              <span><strong>Volumes na Nota:</strong> ${qtdVolNota}</span>
            </div>
          </div>

          <div style="display:flex; flex-direction:column; gap:10px; min-width:260px;">
            <div style="display:flex; align-items:center; gap:8px;">
              <label for="inputQtdEtiquetasReimpressao" style="margin:0; white-space:nowrap;">Qtd. Etiquetas:</label>
              <input
                type="number"
                id="inputQtdEtiquetasReimpressao"
                class="inline-qty-input"
                min="1"
                max="500"
                step="1"
                value="${qtdVolNota}"
              />
            </div>
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
              <button type="button" class="btn btn-success btn-sm" onclick="abrirImpressaoDanfe(${n.nunota}, '${n.numnota || ''}')">
                🖨️ Reimprimir DANFE (PDF)
              </button>
              <button type="button" class="btn btn-primary btn-sm" id="btnReimprimirEtiquetasConsulta">
                🏷️ Reimprimir Etiquetas (10×8cm)
              </button>
              <button type="button" class="btn btn-outline btn-sm" onclick="imprimirRomaneioConferencia(${n.nunota})">
                📋 Romaneio
              </button>
            </div>
          </div>
        </div>
      `;

      document.getElementById('btnReimprimirEtiquetasConsulta').onclick = () => {
        const qtdVal = parseInt(document.getElementById('inputQtdEtiquetasReimpressao').value, 10);
        if (!Number.isInteger(qtdVal) || qtdVal < 1) {
          showAlert('Informe uma quantidade válida de etiquetas (mínimo 1).', 'error');
          return;
        }
        abrirModalEtiquetasVolumes({
          destino: destinoNome,
          origem: origemNome,
          numnota: String(n.numnota || n.nunota),
          nunota: n.nunota,
          qtdVolumes: qtdVal,
        });
      };

      playSound('ok');
    } catch (err) {
      playSound('error');
      showAlert(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = '🔍 Consultar Nota';
    }
  });

  // Recebimento / Conferência de Entrada
  document.getElementById('formBuscarNotaEntrada').addEventListener('submit', (e) => {
    e.preventDefault();
    puxarNotaRecebimento();
  });

  document.getElementById('formScanEntrada').addEventListener('submit', (e) => {
    e.preventDefault();
    processarBipEntrada(document.getElementById('inputBarcodeEntrada').value);
  });

  document.getElementById('formConfirmarQtdEntrada').addEventListener('submit', (e) => {
    e.preventDefault();
    if (state.entrada.produtoAtual) {
      registrarQtdItemEntrada(state.entrada.produtoAtual, document.getElementById('inputQtdEntrada').value);
    }
  });

  document.getElementById('btnCancelarProdEntrada').addEventListener('click', () => {
    state.entrada.produtoAtual = null;
    document.getElementById('entradaProdutoEncontrado').classList.add('hidden');
    document.getElementById('inputBarcodeEntrada').focus();
  });

  document.getElementById('btnAtualizarConferenciasSalvas')?.addEventListener('click', () => {
    carregarConferenciasEmAndamento();
  });

  document.getElementById('btnVoltarTodosItens')?.addEventListener('click', () => {
    state.entrada.mostrarTodosNaRecontagem = !state.entrada.mostrarTodosNaRecontagem;
    renderConferenciaEntrada();
  });

  document.getElementById('btnZerarConferencia').addEventListener('click', async () => {
    if (state.entrada.recebimentoStatus?.jaRecebida) return;
    if (window.confirm('Zerar toda a contagem desta nota e recomeçar a bipagem do zero?')) {
      state.entrada.conferidos = {};
      state.entrada.extras = {};
      state.entrada.ultimoResultadoVerificacao = null;
      state.entrada.etapa = 'CONTAGEM';
      state.entrada.primeiraContagem = null;
      state.entrada.codProdsDivergentes = [];
      state.entrada.mostrarTodosNaRecontagem = false;
      document.getElementById('bannerVerificacao').classList.add('hidden');
      document.getElementById('confBadgeStatusEntrada').innerHTML =
        '<span class="badge badge-blue">Aguardando Conferência Física</span>';
      atualizarStatusSalvamentoUI('');
      if (state.entrada.nota?.nunota) {
        try {
          await apiFetch('/api/recebimento/conferencia/limpar', {
            method: 'POST',
            body: JSON.stringify({ nunotaSaida: state.entrada.nota.nunota }),
          });
          carregarConferenciasEmAndamento();
        } catch (_) {}
      }
      renderConferenciaEntrada();
      document.getElementById('inputBarcodeEntrada').focus();
    }
  });

  document.getElementById('btnVerificarELancar').addEventListener('click', verificarELancarRecebimento);

  // Dashboard / Filtros
  document.getElementById('btnAtualizarRecentes').addEventListener('click', () => carregarRecentes(false));
  document.getElementById('dashDtInicio').addEventListener('change', () => carregarRecentes(false));
  document.getElementById('dashDtFim').addEventListener('change', () => carregarRecentes(false));
  document.getElementById('dashEmpOrigem').addEventListener('change', () => carregarRecentes(false));
  document.getElementById('dashEmpDestino').addEventListener('change', () => carregarRecentes(false));
  document.getElementById('dashStatus').addEventListener('change', () => {
    state.dashboard.somenteAtrasadas = false;
    renderizarDashboardLocal();
  });
  document.getElementById('dashBusca').addEventListener('input', renderizarDashboardLocal);
  document.getElementById('formFiltroDash').addEventListener('submit', (e) => {
    e.preventDefault();
    carregarRecentes(false);
  });
  document.getElementById('btnFecharModalNotaDash').addEventListener('click', () => {
    document.getElementById('modalItensNotaDash').classList.add('hidden');
  });

  // Modal de impressão do DANFE PDF
  document.getElementById('btnFecharModalDanfe').addEventListener('click', () => {
    document.getElementById('modalImpressaoDanfe').classList.add('hidden');
    document.getElementById('iframeDanfePdf').src = 'about:blank';

    // Explode automaticamente as etiquetas 10x8cm logo depois de fechar o DANFE
    if (etiquetasPendentesAposDanfe) {
      const dadosEtq = etiquetasPendentesAposDanfe;
      etiquetasPendentesAposDanfe = null;
      abrirModalEtiquetasVolumes(dadosEtq);
    }
  });

  document.getElementById('btnAbrirEtiquetasAposDanfe').addEventListener('click', () => {
    const dadosEtq = etiquetasPendentesAposDanfe;
    etiquetasPendentesAposDanfe = null;
    document.getElementById('modalImpressaoDanfe').classList.add('hidden');
    document.getElementById('iframeDanfePdf').src = 'about:blank';
    if (dadosEtq) abrirModalEtiquetasVolumes(dadosEtq);
  });

  // Modal de impressão das Etiquetas 10cm x 8cm
  document.getElementById('btnFecharModalEtiquetas').addEventListener('click', () => {
    document.getElementById('modalEtiquetasVolumes').classList.add('hidden');
    document.getElementById('iframeEtiquetasVolumes').srcdoc = '';
  });

  document.getElementById('btnImprimirIframeEtiquetas').addEventListener('click', () => {
    const iframe = document.getElementById('iframeEtiquetasVolumes');
    try {
      iframe.contentWindow.focus();
      iframe.contentWindow.print();
    } catch (_) {
      showAlert('Não foi possível abrir o diálogo de impressão. Tente novamente.', 'error');
    }
  });

  document.getElementById('btnImprimirIframeDanfe').addEventListener('click', () => {
    const iframe = document.getElementById('iframeDanfePdf');
    try {
      iframe.contentWindow.focus();
      iframe.contentWindow.print();
    } catch (_) {
      window.open(document.getElementById('linkAbrirDanfeNovaAba').href, '_blank');
    }
  });

  document.getElementById('btnRomaneioNoModalDanfe').addEventListener('click', () => {
    if (nunotaDanfeAtivo) imprimirRomaneioConferencia(nunotaDanfeAtivo);
  });

  // Modal de busca por nome
  document.getElementById('btnAbrirBuscaNomeSaida').addEventListener('click', () => {
    document.getElementById('modalBuscaNome').classList.remove('hidden');
    document.getElementById('listaResultadosModal').innerHTML = '';
    document.getElementById('inputTermoModal').value = '';
    setTimeout(() => document.getElementById('inputTermoModal').focus(), 50);
  });

  document.getElementById('btnFecharModalBusca').addEventListener('click', () => {
    document.getElementById('modalBuscaNome').classList.add('hidden');
    document.getElementById('inputBarcodeSaida').focus();
  });

  document.getElementById('formBuscaModal').addEventListener('submit', (e) => {
    e.preventDefault();
    const termo = document.getElementById('inputTermoModal').value.trim();
    if (termo.length >= 2) pesquisarProdutoModal(termo);
  });
});
