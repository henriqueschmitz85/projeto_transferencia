const fs = require('fs');
const os = require('os');
const path = require('path');
const { redisGetKey, redisSetKey, getStorageDriverInfo } = require('./user-store');

const REDIS_CONF_KEY = 'upmais:conferencias:andamento:v1';
const LOCAL_CONF_FILE = process.env.VERCEL
  ? path.join(os.tmpdir(), 'upmais-data', 'conferencias-andamento.json')
  : path.join(__dirname, '..', 'data', 'conferencias-andamento.json');

const MAX_CONFERENCIAS_SALVAS = 100;

async function lerMapaBruto() {
  const info = getStorageDriverInfo();
  if (info.driver === 'upstash-rest' || info.driver === 'redis-tcp') {
    const raw = await redisGetKey(REDIS_CONF_KEY);
    if (raw) {
      try {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed;
        }
      } catch (_) {}
    }
    return {};
  }

  try {
    if (fs.existsSync(LOCAL_CONF_FILE)) {
      const raw = fs.readFileSync(LOCAL_CONF_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    }
  } catch (_) {}

  return {};
}

async function salvarMapaBruto(mapa) {
  // Limita para no máximo MAX_CONFERENCIAS_SALVAS mantendo as mais recentes
  const entradas = Object.entries(mapa || {});
  if (entradas.length > MAX_CONFERENCIAS_SALVAS) {
    entradas.sort((a, b) => {
      const da = new Date(a[1]?.atualizadoEm || 0).getTime();
      const db = new Date(b[1]?.atualizadoEm || 0).getTime();
      return db - da;
    });
    mapa = Object.fromEntries(entradas.slice(0, MAX_CONFERENCIAS_SALVAS));
  }

  const jsonStr = JSON.stringify(mapa);
  const info = getStorageDriverInfo();
  if (info.driver === 'upstash-rest' || info.driver === 'redis-tcp') {
    const ok = await redisSetKey(REDIS_CONF_KEY, jsonStr);
    if (ok) return;
  }

  try {
    const dir = path.dirname(LOCAL_CONF_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(LOCAL_CONF_FILE, JSON.stringify(mapa, null, 2), 'utf8');
  } catch (_) {}
}

function normalizarMapaQtd(obj) {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  for (const [k, v] of Object.entries(obj)) {
    const cp = Number(k);
    const qtd = Number(v || 0);
    if (cp > 0 && qtd > 0) {
      out[String(cp)] = Number(qtd.toFixed(4));
    }
  }
  return out;
}

function normalizarMapaExtras(obj) {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  for (const [k, v] of Object.entries(obj)) {
    if (!v || typeof v !== 'object') continue;
    const cp = Number(v.codProd || k);
    const qtd = Number(v.qtdConferida || 0);
    if (cp > 0 && qtd > 0) {
      out[String(cp)] = {
        codProd: cp,
        descrProd: String(v.descrProd || `Produto ${cp}`),
        codVol: String(v.codVol || 'UN'),
        qtdConferida: Number(qtd.toFixed(4)),
      };
    }
  }
  return out;
}

async function obterConferencia(nunotaSaida) {
  const chave = String(Number(nunotaSaida || 0));
  if (!chave || chave === '0') return null;
  const mapa = await lerMapaBruto();
  return mapa[chave] || null;
}

async function salvarConferencia(nunotaSaida, dados = {}) {
  const nu = Number(nunotaSaida || 0);
  if (!nu) {
    throw new Error('NUNOTA da nota é obrigatório para salvar a conferência.');
  }

  const mapa = await lerMapaBruto();
  const existente = mapa[String(nu)] || {};

  const conferidos = normalizarMapaQtd(dados.conferidos);
  const extras = normalizarMapaExtras(dados.extras);
  const etapa = dados.etapa === 'RECONTAGEM' ? 'RECONTAGEM' : 'CONTAGEM';

  let primeiraContagem = null;
  if (etapa === 'RECONTAGEM' && dados.primeiraContagem) {
    primeiraContagem = {
      conferidos: normalizarMapaQtd(dados.primeiraContagem.conferidos),
      extras: normalizarMapaExtras(dados.primeiraContagem.extras),
    };
  }

  const codProdsDivergentes = Array.isArray(dados.codProdsDivergentes)
    ? [...new Set(dados.codProdsDivergentes.map((c) => Number(c)).filter((c) => c > 0))]
    : [];

  const registro = {
    nunotaSaida: nu,
    numnota: Number(dados.numnota || existente.numnota || 0),
    codEmpOrigem: Number(dados.codEmpOrigem || existente.codEmpOrigem || 0),
    nomeEmpOrigem: String(dados.nomeEmpOrigem || existente.nomeEmpOrigem || ''),
    codEmpDestino: Number(dados.codEmpDestino || existente.codEmpDestino || 0),
    nomeEmpDestino: String(dados.nomeEmpDestino || existente.nomeEmpDestino || ''),
    codLocalDestino: Number(dados.codLocalDestino || existente.codLocalDestino || 0),
    conferidos,
    extras,
    etapa,
    primeiraContagem,
    codProdsDivergentes,
    totalItensBipados: Object.keys(conferidos).length + Object.keys(extras).length,
    atualizadoPor: String(dados.atualizadoPor || existente.atualizadoPor || ''),
    atualizadoEm: new Date().toISOString(),
  };

  mapa[String(nu)] = registro;
  await salvarMapaBruto(mapa);
  return registro;
}

async function removerConferencia(nunotaSaida) {
  const chave = String(Number(nunotaSaida || 0));
  if (!chave || chave === '0') return false;
  const mapa = await lerMapaBruto();
  if (!mapa[chave]) return false;
  delete mapa[chave];
  await salvarMapaBruto(mapa);
  return true;
}

async function listarConferencias({ codEmpDestino = null } = {}) {
  const mapa = await lerMapaBruto();
  const empFiltro = Number(codEmpDestino || 0);
  const lista = Object.values(mapa).filter((c) => {
    if (!c || !c.nunotaSaida) return false;
    if (empFiltro && c.codEmpDestino && Number(c.codEmpDestino) !== empFiltro) return false;
    return true;
  });
  lista.sort((a, b) => new Date(b.atualizadoEm || 0).getTime() - new Date(a.atualizadoEm || 0).getTime());
  return lista;
}

module.exports = {
  obterConferencia,
  salvarConferencia,
  removerConferencia,
  listarConferencias,
};
