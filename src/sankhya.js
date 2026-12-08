const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const tls = require('tls');
const { redisGetKey, redisSetKey } = require('./user-store');

const EXTRA_CA_PATH = path.join(__dirname, '..', 'certs', 'extra-ca.pem');
const HTTPS_AGENT = new https.Agent({
  keepAlive: true,
  ...(fs.existsSync(EXTRA_CA_PATH)
    ? { ca: [...tls.rootCertificates, fs.readFileSync(EXTRA_CA_PATH, 'utf8')] }
    : {}),
});

function loadEnv(envPath) {
  if (!fs.existsSync(envPath)) return {};
  const content = fs.readFileSync(envPath, 'utf8');
  const env = {};
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim().replace(/^['"]|['"]$/g, '');
    env[key] = value;
  }
  return env;
}

const RAW_ENV = {
  ...loadEnv(path.join(__dirname, '..', '.env')),
  ...process.env,
};

function cleanEnvVal(v) {
  return String(v || '').trim().replace(/^['"]|['"]$/g, '').trim();
}

function getCredentials() {
  return {
    clientId: cleanEnvVal(process.env.CLIENT_ID || RAW_ENV.CLIENT_ID),
    clientSecret: cleanEnvVal(process.env.CLIENT_SECRET || RAW_ENV.CLIENT_SECRET),
    apiToken: cleanEnvVal(process.env.API_TOKEN || RAW_ENV.API_TOKEN),
  };
}

const BASE_URL = cleanEnvVal(RAW_ENV.SANKHYA_BASE_URL) || 'https://api.sankhya.com.br';

// Locais padrão por unidade UP MAIS
const DEFAULT_LOCAL_BY_EMP = {
  2: 101000, // CD Up +
  4: 120000, // LOJA PALHOÇA
  5: 130000, // LOJA COQUEIROS
  6: 140000, // LOJA SANTO AMARO
};

const SANKHYA_TOKEN_REDIS_KEY = 'upmais:sankhya:oauth_token:v1';

let tokenCache = {
  accessToken: null,
  expiresAt: 0,
};

let tokenRefreshPromise = null;

let metadataCache = {
  data: null,
  expiresAt: 0,
};

function httpRequest(urlString, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    const options = {
      hostname: url.hostname,
      port: url.port || 443,
      path: url.pathname + url.search,
      method,
      headers: { ...headers },
      agent: HTTPS_AGENT,
    };

    if (body) {
      options.headers['Content-Length'] = Buffer.byteLength(body);
    }

    const req = https.request(options, (res) => {
      let raw = '';
      res.on('data', (chunk) => (raw += chunk));
      res.on('end', () => {
        let data = null;
        try {
          data = JSON.parse(raw);
        } catch (_) {
          // resposta não JSON
        }
        resolve({ status: res.statusCode, headers: res.headers, raw, data });
      });
    });

    req.setTimeout(30000, () => {
      req.destroy(new Error('Tempo limite (30s) excedido aguardando resposta do Sankhya ERP.'));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function httpRequestBuffer(urlString, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    const options = {
      hostname: url.hostname,
      port: url.port || 443,
      path: url.pathname + url.search,
      method,
      headers: { ...headers },
      agent: HTTPS_AGENT,
    };

    const req = https.request(options, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          buffer: Buffer.concat(chunks),
        });
      });
    });

    req.setTimeout(30000, () => {
      req.destroy(new Error('Tempo limite (30s) excedido ao baixar PDF do DANFE no Sankhya.'));
    });
    req.on('error', reject);
    req.end();
  });
}

async function lerTokenCompartilhadoRedis() {
  try {
    const raw = await redisGetKey(SANKHYA_TOKEN_REDIS_KEY);
    if (!raw) return null;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (parsed && parsed.accessToken && Number(parsed.expiresAt) > Date.now() + 5000) {
      return {
        accessToken: String(parsed.accessToken),
        expiresAt: Number(parsed.expiresAt),
      };
    }
  } catch (_) {}
  return null;
}

async function salvarTokenCompartilhadoRedis(accessToken, expiresAt) {
  try {
    await redisSetKey(
      SANKHYA_TOKEN_REDIS_KEY,
      JSON.stringify({ accessToken, expiresAt })
    );
  } catch (_) {}
}

function isSankhyaAuthError(res) {
  if (res.status === 401 || res.status === 403) return true;
  if (res.data && String(res.data.status) !== '1') {
    const msg = String(res.data.statusMessage || res.data.error || res.data.message || '');
    if (/n[aã]o autorizado|unauthoriz|token expir|token inv[aá]lido|sess[aã]o expir/i.test(msg)) {
      return true;
    }
  }
  return false;
}

async function getAccessToken(forceRefresh = false) {
  if (!forceRefresh && tokenCache.accessToken && Date.now() < tokenCache.expiresAt) {
    return tokenCache.accessToken;
  }

  if (!forceRefresh) {
    const compartilhado = await lerTokenCompartilhadoRedis();
    if (compartilhado) {
      tokenCache = compartilhado;
      return compartilhado.accessToken;
    }
  }

  if (tokenRefreshPromise) {
    return tokenRefreshPromise;
  }

  tokenRefreshPromise = (async () => {
    const { clientId, clientSecret, apiToken } = getCredentials();
    const faltando = [
      !clientId && 'CLIENT_ID',
      !clientSecret && 'CLIENT_SECRET',
      !apiToken && 'API_TOKEN',
    ].filter(Boolean);

    if (faltando.length > 0) {
      throw new Error(
        `Variáveis não configuradas no servidor (${faltando.join(', ')}). Na Vercel, vá em Settings > Environment Variables, salve-as e faça um Redeploy.`
      );
    }

    const formBody = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret,
    }).toString();

    const res = await httpRequest(`${BASE_URL}/authenticate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'X-Token': apiToken,
      },
      body: formBody,
    });

    const token = res.data?.access_token || res.data?.bearerToken;
    if (res.status !== 200 || !token) {
      const msg = res.data?.error_description || res.data?.statusMessage || res.raw || `HTTP ${res.status}`;
      throw new Error(`Falha na autenticação Sankhya: ${msg}`);
    }

    const expiresIn = Number(res.data?.expires_in || 300);
    const expiresAt = Date.now() + Math.max(expiresIn - 30, 30) * 1000;
    tokenCache = {
      accessToken: token,
      expiresAt,
    };

    await salvarTokenCompartilhadoRedis(token, expiresAt);
    return token;
  })();

  try {
    return await tokenRefreshPromise;
  } finally {
    tokenRefreshPromise = null;
  }
}

async function callService(moduleName, serviceName, requestBody, retryCount = 2) {
  const token = await getAccessToken(false);
  const url = `${BASE_URL}/gateway/v1/${moduleName}/service.sbr?serviceName=${encodeURIComponent(serviceName)}&outputType=json`;
  const payload = JSON.stringify({
    serviceName,
    requestBody,
  });

  const res = await httpRequest(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: payload,
  });

  if (isSankhyaAuthError(res) && retryCount > 0) {
    tokenCache = { accessToken: null, expiresAt: 0 };

    // Se outra instância na Vercel já renovou o token no Redis, adota o token mais recente sem invalidá-lo
    if (retryCount === 2) {
      const compartilhado = await lerTokenCompartilhadoRedis();
      if (compartilhado && compartilhado.accessToken !== token) {
        tokenCache = compartilhado;
        return callService(moduleName, serviceName, requestBody, retryCount - 1);
      }
    }

    await getAccessToken(true);
    return callService(moduleName, serviceName, requestBody, retryCount - 1);
  }

  if (!res.data) {
    throw new Error(`Resposta inválida do Sankhya (${serviceName}, HTTP ${res.status}): ${res.raw?.slice(0, 300)}`);
  }

  if (String(res.data.status) !== '1') {
    const errMsg = res.data.statusMessage || JSON.stringify(res.data);
    const error = new Error(errMsg);
    error.sankhyaResponse = res.data;
    throw error;
  }

  return res.data.responseBody;
}

/**
 * Consulta registros usando exclusivamente CRUDServiceProvider.loadRecords
 * (não depende de DbExplorerSP.executeQuery).
 */
async function loadRecords(rootEntity, fieldsList, expression = '', offsetPage = 0) {
  const fieldNames = Array.isArray(fieldsList)
    ? fieldsList
    : String(fieldsList)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

  const dataSet = {
    rootEntity,
    includePresentationFields: 'N',
    offsetPage: String(offsetPage),
    entity: {
      fieldset: {
        list: fieldNames.join(','),
      },
    },
  };

  if (expression && expression.trim()) {
    dataSet.criteria = {
      expression: { $: expression.trim() },
    };
  }

  const body = await callService('mge', 'CRUDServiceProvider.loadRecords', { dataSet });
  const entitiesObj = body?.entities;
  if (!entitiesObj || !entitiesObj.entity) {
    return [];
  }

  const rawEntities = Array.isArray(entitiesObj.entity) ? entitiesObj.entity : [entitiesObj.entity];
  const rawMetaFields = entitiesObj.metadata?.fields?.field;
  const metaFields = rawMetaFields
    ? (Array.isArray(rawMetaFields) ? rawMetaFields : [rawMetaFields]).map((f) => f.name)
    : fieldNames;

  const rows = rawEntities.map((ent) => {
    const obj = {};
    metaFields.forEach((fieldName, idx) => {
      const cell = ent[`f${idx}`];
      obj[fieldName] = cell && typeof cell === 'object' ? (cell.$ ?? null) : (cell ?? null);
    });
    return obj;
  });

  rows.hasMoreResult = String(entitiesObj.hasMoreResult) === 'true';
  return rows;
}

async function loadAllRecords(rootEntity, fieldsList, expression = '', maxPages = 200) {
  const all = [];
  for (let page = 0; page < maxPages; page++) {
    const pageRows = await loadRecords(rootEntity, fieldsList, expression, page);
    all.push(...pageRows);
    if (!pageRows.hasMoreResult || pageRows.length === 0) break;
  }
  return all;
}

function escapeExpr(str) {
  return String(str ?? '').replace(/'/g, "''").trim();
}

function formatDateBR(date = new Date()) {
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const yyyy = date.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

function parseSankhyaDateSortable(val) {
  const s = String(val || '').trim();
  // Formatos possíveis: "DD/MM/YYYY..." ou "DDMMYYYY..." ou "YYYY-MM-DD..."
  const m1 = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (m1) return Number(`${m1[3]}${m1[2]}${m1[1]}`);
  const m2 = s.match(/^(\d{2})(\d{2})(\d{4})/);
  if (m2) return Number(`${m2[3]}${m2[2]}${m2[1]}`);
  const m3 = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m3) return Number(`${m3[1]}${m3[2]}${m3[3]}`);
  return 0;
}

function cleanDateDisplay(val) {
  const s = String(val || '').trim();
  const m1 = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (m1) return `${m1[1]}/${m1[2]}/${m1[3]}`;
  const m2 = s.match(/^(\d{2})(\d{2})(\d{4})/);
  if (m2) return `${m2[1]}/${m2[2]}/${m2[3]}`;
  return s.split(' ')[0] || '';
}

async function getMetadata(forceRefresh = false) {
  if (!forceRefresh && metadataCache.data && Date.now() < metadataCache.expiresAt) {
    return metadataCache.data;
  }

  const [empresasRaw, locaisRaw] = await Promise.all([
    loadRecords('Empresa', ['CODEMP', 'NOMEFANTASIA', 'RAZAOSOCIAL', 'CGC', 'CODPARC'], 'this.CODEMP > 0'),
    loadRecords('LocalFinanceiro', ['CODLOCAL', 'DESCRLOCAL', 'ATIVO'], "this.ATIVO = 'S' AND this.CODLOCAL > 0"),
  ]);

  const empresas = empresasRaw
    .map((e) => ({
      codEmp: Number(e.CODEMP),
      nomeFantasia: e.NOMEFANTASIA || `Empresa ${e.CODEMP}`,
      razaoSocial: e.RAZAOSOCIAL || '',
      cnpj: e.CGC || '',
      codParc: Number(e.CODPARC || 0),
      codLocalPadrao: DEFAULT_LOCAL_BY_EMP[Number(e.CODEMP)] || 101000,
      habilitadaTransferencia: Number(e.CODPARC || 0) > 0,
    }))
    .sort((a, b) => a.codEmp - b.codEmp);

  const locais = locaisRaw
    .map((l) => ({
      codLocal: Number(l.CODLOCAL),
      descrLocal: l.DESCRLOCAL || `Local ${l.CODLOCAL}`,
    }))
    .sort((a, b) => a.codLocal - b.codLocal);

  const data = { empresas, locais };
  metadataCache = {
    data,
    expiresAt: Date.now() + 5 * 60 * 1000,
  };
  return data;
}

async function obterEstoqueDisponivel(codProd, codEmp, codLocal) {
  const rows = await loadRecords(
    'Estoque',
    ['ESTOQUE', 'RESERVADO'],
    `this.CODPROD = ${Number(codProd)} AND this.CODEMP = ${Number(codEmp)} AND this.CODLOCAL = ${Number(codLocal)}`
  );
  return rows.reduce(
    (acc, r) => acc + (Number(r.ESTOQUE || 0) - Number(r.RESERVADO || 0)),
    0
  );
}

/**
 * Verifica se o produto possui preço ativo (> 0) cadastrado na Tabela 500 (Empresa 2).
 * Ordena pelo maior NUTAB vigente para refletir sempre o preço mais recente.
 */
async function obterPrecoTabela500(codProd) {
  const rows = await loadRecords(
    'Excecao',
    ['NUTAB', 'CODPROD', 'VLRVENDA'],
    `this.CODPROD = ${Number(codProd)} AND this.NUTAB IN (SELECT T.NUTAB FROM TGFTAB T WHERE T.CODTAB = 500 AND T.DTVIGOR <= SYSDATE)`
  );

  if (!rows.length) return 0;

  rows.sort((a, b) => Number(b.NUTAB || 0) - Number(a.NUTAB || 0));
  const vlrRecente = Number(rows[0].VLRVENDA || 0);
  if (vlrRecente > 0) return Number(vlrRecente.toFixed(4));
  return 0;
}

async function obterCustoProduto(codProd, codEmp) {
  // 1. Tenta custo na própria empresa
  let custos = await loadRecords(
    'Custo',
    ['CODEMP', 'DTATUAL', 'CUSREP', 'CUSSEMICM'],
    `this.CODPROD = ${Number(codProd)} AND this.CODEMP = ${Number(codEmp)}`
  );

  // 2. Fallback para custo em qualquer empresa da rede
  if (!custos.length) {
    custos = await loadRecords(
      'Custo',
      ['CODEMP', 'DTATUAL', 'CUSREP', 'CUSSEMICM'],
      `this.CODPROD = ${Number(codProd)}`
    );
  }

  if (custos.length) {
    custos.sort((a, b) => parseSankhyaDateSortable(b.DTATUAL) - parseSankhyaDateSortable(a.DTATUAL));
    for (const c of custos) {
      const vlr = Number(c.CUSREP || 0) > 0 ? Number(c.CUSREP) : Number(c.CUSSEMICM || 0);
      if (vlr > 0) return Number(vlr.toFixed(4));
    }
  }

  // 3. Fallback último item movimentado em ItemNota
  const ultimosItens = await loadRecords(
    'ItemNota',
    ['NUNOTA', 'VLRUNIT'],
    `this.CODPROD = ${Number(codProd)} AND this.VLRUNIT > 0`
  );
  if (ultimosItens.length) {
    ultimosItens.sort((a, b) => Number(b.NUNOTA) - Number(a.NUNOTA));
    return Number(Number(ultimosItens[0].VLRUNIT).toFixed(4));
  }

  return 0.01;
}

async function buscarProduto({ codigo, termo, codEmp = 2, codLocal = 101000 }) {
  const empNum = Number(codEmp) || 2;
  const localNum = Number(codLocal) || DEFAULT_LOCAL_BY_EMP[empNum] || 101000;

  if (codigo) {
    const clean = escapeExpr(codigo);
    const cleanNoZeros = clean.replace(/^0+/, '') || '0';
    const isNumeric = /^\d+$/.test(clean) && clean.length <= 10;

    // Busca em CodigoBarras (exato ou com zeros à esquerda, ex: 00 + código)
    const possiveisBarras = [
      `'${clean}'`,
      `'${cleanNoZeros}'`,
      `'0${cleanNoZeros}'`,
      `'00${cleanNoZeros}'`,
    ];
    const barrasUnicas = [...new Set(possiveisBarras)].join(',');

    const [barrasRows, prodDiretoRows] = await Promise.all([
      loadRecords(
        'CodigoBarras',
        ['CODBARRA', 'CODPROD', 'CODVOL'],
        `this.CODBARRA IN (${barrasUnicas})`
      ),
      loadRecords(
        'Produto',
        ['CODPROD', 'DESCRPROD', 'REFERENCIA', 'CODVOL', 'ATIVO'],
        `this.ATIVO = 'S' AND (this.REFERENCIA = '${clean}'${isNumeric ? ` OR this.CODPROD = ${Number(clean)}` : ''})`
      ),
    ]);

    const codProdsEncontrados = new Set();
    const mapaBarraPorProd = new Map();
    const mapaVolPorProd = new Map();

    for (const b of barrasRows) {
      const cp = Number(b.CODPROD);
      codProdsEncontrados.add(cp);
      if (!mapaBarraPorProd.has(cp)) mapaBarraPorProd.set(cp, b.CODBARRA);
      if (b.CODVOL && !mapaVolPorProd.has(cp)) mapaVolPorProd.set(cp, b.CODVOL);
    }

    let produtosAtivos = [...prodDiretoRows];
    const faltamCarregar = [...codProdsEncontrados].filter(
      (cp) => !produtosAtivos.some((p) => Number(p.CODPROD) === cp)
    );

    if (faltamCarregar.length > 0) {
      const extras = await loadRecords(
        'Produto',
        ['CODPROD', 'DESCRPROD', 'REFERENCIA', 'CODVOL', 'ATIVO'],
        `this.ATIVO = 'S' AND this.CODPROD IN (${faltamCarregar.join(',')})`
      );
      produtosAtivos = [...extras, ...produtosAtivos];
    }

    if (!produtosAtivos.length) {
      return { encontrado: false, itens: [] };
    }

    const itens = await Promise.all(
      produtosAtivos.slice(0, 5).map(async (p) => {
        const cp = Number(p.CODPROD);
        const [estoqueDisponivel, vlrUnit, precoTabela500] = await Promise.all([
          obterEstoqueDisponivel(cp, empNum, localNum),
          obterCustoProduto(cp, empNum),
          obterPrecoTabela500(cp),
        ]);
        return {
          codProd: cp,
          descrProd: p.DESCRPROD,
          referencia: p.REFERENCIA || '',
          codVol: mapaVolPorProd.get(cp) || p.CODVOL || 'UN',
          codBarra: mapaBarraPorProd.get(cp) || p.REFERENCIA || String(cp),
          estoqueDisponivel: Number(estoqueDisponivel.toFixed(4)),
          vlrUnit,
          precoTabela500,
          temPrecoTabela500: precoTabela500 > 0,
        };
      })
    );

    return { encontrado: true, item: itens[0], itens };
  }

  if (termo) {
    const cleanTerm = escapeExpr(termo).toUpperCase();
    const isNum = /^\d+$/.test(cleanTerm) && cleanTerm.length <= 10;

    const prods = await loadRecords(
      'Produto',
      ['CODPROD', 'DESCRPROD', 'REFERENCIA', 'CODVOL', 'ATIVO'],
      `this.ATIVO = 'S' AND (UPPER(this.DESCRPROD) LIKE '%${cleanTerm}%' OR UPPER(this.REFERENCIA) LIKE '%${cleanTerm}%'${
        isNum ? ` OR this.CODPROD = ${Number(cleanTerm)}` : ''
      })`
    );

    const topProds = prods.slice(0, 15);
    if (!topProds.length) {
      return { encontrado: false, itens: [] };
    }

    const codList = topProds.map((p) => Number(p.CODPROD)).join(',');
    const barrasAll = await loadRecords(
      'CodigoBarras',
      ['CODPROD', 'CODBARRA'],
      `this.CODPROD IN (${codList})`
    );
    const barraMap = new Map();
    for (const b of barrasAll) {
      const cp = Number(b.CODPROD);
      if (!barraMap.has(cp) && b.CODBARRA) barraMap.set(cp, b.CODBARRA);
    }

    const itens = await Promise.all(
      topProds.map(async (p) => {
        const cp = Number(p.CODPROD);
        const [estoqueDisponivel, vlrUnit, precoTabela500] = await Promise.all([
          obterEstoqueDisponivel(cp, empNum, localNum),
          obterCustoProduto(cp, empNum),
          obterPrecoTabela500(cp),
        ]);
        return {
          codProd: cp,
          descrProd: p.DESCRPROD,
          referencia: p.REFERENCIA || '',
          codVol: p.CODVOL || 'UN',
          codBarra: barraMap.get(cp) || p.REFERENCIA || String(cp),
          estoqueDisponivel: Number(estoqueDisponivel.toFixed(4)),
          vlrUnit,
          precoTabela500,
          temPrecoTabela500: precoTabela500 > 0,
        };
      })
    );

    return { encontrado: itens.length > 0, itens };
  }

  return { encontrado: false, itens: [] };
}

async function confirmarNota(nunota) {
  return callService('mgecom', 'CACSP.confirmarNota', {
    nota: {
      compensarNotaAutomaticamente: 'false',
      NUNOTA: { $: String(nunota) },
    },
    clientEventList: {
      clientEvent: [
        { $: 'br.com.sankhya.actionbutton.clientconfirm' },
        { $: 'br.com.sankhya.mgecom.centralnotas.NotaFiscalEletronica.aguardandoAutorizacao' },
      ],
    },
  });
}

async function obterResumoNota(nunota) {
  const rows = await loadRecords(
    'CabecalhoNota',
    [
      'NUNOTA',
      'NUMNOTA',
      'SERIENOTA',
      'CODEMP',
      'CODPARC',
      'CODTIPOPER',
      'STATUSNOTA',
      'STATUSNFE',
      'CHAVENFE',
      'VLRNOTA',
      'DTNEG',
    ],
    `this.NUNOTA = ${Number(nunota)}`
  );
  return rows[0] || null;
}

async function emitirNotaSaida({
  codEmpOrig,
  codLocalOrig,
  codEmpDest,
  responsavel = '',
  observacao = '',
  qtdVolumes,
  itens = [],
}) {
  const empOrig = Number(codEmpOrig);
  const empDest = Number(codEmpDest);
  const localOrig = Number(codLocalOrig) || DEFAULT_LOCAL_BY_EMP[empOrig] || 101000;
  const qtdVolInformada = Number(qtdVolumes);

  if (qtdVolumes !== undefined && qtdVolumes !== null && (!Number.isInteger(qtdVolInformada) || qtdVolInformada < 1)) {
    throw new Error('Informe uma quantidade válida de volumes (número inteiro maior ou igual a 1).');
  }

  if (!empOrig || !empDest) {
    throw new Error('Selecione a loja de origem e a loja de destino.');
  }
  if (empOrig === empDest) {
    throw new Error('A loja de origem e a loja de destino devem ser diferentes para emissão de NF de transferência (TOP 5001).');
  }
  if (!Array.isArray(itens) || itens.length === 0) {
    throw new Error('Adicione ao menos um item bipado antes de emitir a nota.');
  }

  const { empresas } = await getMetadata();
  const destInfo = empresas.find((e) => e.codEmp === empDest);
  const origInfo = empresas.find((e) => e.codEmp === empOrig);

  if (!origInfo) throw new Error(`Empresa de origem (${empOrig}) não encontrada.`);
  if (!destInfo || !destInfo.codParc) {
    throw new Error(`A empresa de destino (${empDest}) não possui parceiro (CODPARC) vinculado no Sankhya.`);
  }

  const agrupados = new Map();
  for (const rawItem of itens) {
    const codProd = Number(rawItem.codProd);
    const qtd = Number(rawItem.qtd);
    if (!codProd || !(qtd > 0)) {
      throw new Error(`Quantidade inválida para o produto ${codProd || ''}.`);
    }
    if (agrupados.has(codProd)) {
      agrupados.get(codProd).qtd += qtd;
    } else {
      agrupados.set(codProd, {
        codProd,
        qtd,
        codVol: rawItem.codVol || 'UN',
        vlrUnit: Number(rawItem.vlrUnit || 0),
      });
    }
  }

  const itensPayload = [];
  let totalVolumes = 0;
  for (const item of agrupados.values()) {
    const [estoqueAtual, precoTab500] = await Promise.all([
      obterEstoqueDisponivel(item.codProd, empOrig, localOrig),
      obterPrecoTabela500(item.codProd),
    ]);

    if (!(precoTab500 > 0)) {
      throw new Error(
        `O item ${item.codProd} não pode ser transferido pois está sem preço cadastrado na tabela 500 (Empresa 2).`
      );
    }

    if (estoqueAtual <= 0 || item.qtd > estoqueAtual) {
      throw new Error(
        `Estoque insuficiente na loja de origem para o produto ${item.codProd} (disponível: ${estoqueAtual}, solicitado: ${item.qtd}). O estoque precisa ser ajustado antes de transferir.`
      );
    }

    const vlrUnit = item.vlrUnit > 0 ? item.vlrUnit : await obterCustoProduto(item.codProd, empOrig);
    const vlrTot = Number((item.qtd * vlrUnit).toFixed(2));
    totalVolumes += item.qtd;

    itensPayload.push({
      NUNOTA: {},
      CODPROD: { $: String(item.codProd) },
      QTDNEG: { $: String(item.qtd) },
      CODLOCALORIG: { $: String(localOrig) },
      CODVOL: { $: String(item.codVol || 'UN') },
      CONTROLE: { $: ' ' },
      PERCDESC: { $: '0' },
      VLRUNIT: { $: String(Number(vlrUnit.toFixed(4))) },
      VLRTOT: { $: String(vlrTot) },
    });
  }

  const obsFinal = [
    responsavel ? `Transferência de estoque conferida por ${responsavel}` : 'Transferência de estoque via Sistema de Transferência',
    observacao ? String(observacao).trim() : '',
  ]
    .filter(Boolean)
    .join(' - ');

  const qtdVolFinal =
    Number.isInteger(qtdVolInformada) && qtdVolInformada >= 1
      ? qtdVolInformada
      : Math.max(1, Math.round(totalVolumes));

  const cabecalho = {
    NUNOTA: {},
    CODEMP: { $: String(empOrig) },
    CODEMPNEGOC: { $: String(empOrig) },
    CODPARC: { $: String(destInfo.codParc) },
    DTNEG: { $: formatDateBR(new Date()) },
    CODTIPOPER: { $: '5001' },
    TIPMOV: { $: 'V' },
    SERIENOTA: { $: '1' },
    CODTIPVENDA: { $: '155' },
    CODNAT: { $: '1010104' },
    CODCENCUS: { $: '40200' },
    CODVEND: { $: '0' },
    CIF_FOB: { $: 'C' },
    TIPFRETE: { $: 'N' },
    QTDVOL: { $: String(qtdVolFinal) },
    AD_CDCENTROCUSTO: { $: '1' },
    AD_FLPEDIDOEXTRA: { $: 'N' },
    AD_FLENTREGAPROPRIA: { $: 'N' },
    OBSERVACAO: { $: obsFinal },
  };

  const incRes = await callService('mgecom', 'CACSP.incluirNota', {
    nota: {
      cabecalho,
      itens: {
        INFORMARPRECO: 'True',
        item: itensPayload,
      },
    },
  });

  const nunota = incRes?.pk?.NUNOTA?.$ || incRes?.pk?.NUNOTA;
  if (!nunota) {
    throw new Error(`Nota incluída, mas o Sankhya não retornou o NUNOTA: ${JSON.stringify(incRes)}`);
  }

  let confirmada = false;
  let avisoConfirmacao = null;
  try {
    await confirmarNota(nunota);
    confirmada = true;
  } catch (err) {
    avisoConfirmacao = err.message;
  }

  const resumo = await obterResumoNota(nunota);
  return {
    nunota: Number(nunota),
    numnota: Number(resumo?.NUMNOTA || 0),
    serienota: resumo?.SERIENOTA || '1',
    statusNota: resumo?.STATUSNOTA || 'A',
    statusNfe: resumo?.STATUSNFE || null,
    chaveNfe: resumo?.CHAVENFE || null,
    vlrNota: Number(resumo?.VLRNOTA || 0),
    qtdVolumes: qtdVolFinal,
    confirmada: confirmada || resumo?.STATUSNOTA === 'L',
    avisoConfirmacao,
    origem: origInfo.nomeFantasia,
    destino: destInfo.nomeFantasia,
  };
}

async function buscarNotaParaRecebimento({ numero, codEmpDestino }) {
  const numLimpo = String(numero ?? '').replace(/\D/g, '');
  if (!numLimpo) {
    throw new Error('Informe um número de nota válido (NUMNOTA ou NUNOTA).');
  }

  const { empresas } = await getMetadata();
  const empByParc = new Map(empresas.filter((e) => e.codParc > 0).map((e) => [e.codParc, e]));
  const empByCod = new Map(empresas.map((e) => [e.codEmp, e]));

  const cabecalhos = await loadRecords(
    'CabecalhoNota',
    [
      'NUNOTA',
      'NUMNOTA',
      'SERIENOTA',
      'CODEMP',
      'CODPARC',
      'CODTIPOPER',
      'TIPMOV',
      'STATUSNOTA',
      'STATUSNFE',
      'CHAVENFE',
      'VLRNOTA',
      'QTDVOL',
      'OBSERVACAO',
      'DTNEG',
    ],
    `(this.NUMNOTA = ${Number(numLimpo)} OR this.NUNOTA = ${Number(numLimpo)}) AND this.CODTIPOPER IN (5001, 5000, 1401)`
  );

  if (!cabecalhos.length) {
    throw new Error(`Nenhuma nota de transferência de saída encontrada com o número ${numLimpo}.`);
  }

  // Ordena priorizando TOP 5001, STATUSNOTA = 'L', maior NUNOTA
  cabecalhos.sort((a, b) => {
    const pTopA = Number(a.CODTIPOPER) === 5001 ? 0 : 1;
    const pTopB = Number(b.CODTIPOPER) === 5001 ? 0 : 1;
    if (pTopA !== pTopB) return pTopA - pTopB;
    const pStA = a.STATUSNOTA === 'L' ? 0 : 1;
    const pStB = b.STATUSNOTA === 'L' ? 0 : 1;
    if (pStA !== pStB) return pStA - pStB;
    return Number(b.NUNOTA) - Number(a.NUNOTA);
  });

  let notaEscolhida = cabecalhos[0];
  if (codEmpDestino) {
    const destInfo = empByCod.get(Number(codEmpDestino));
    if (destInfo?.codParc) {
      const matchDest = cabecalhos.find((c) => Number(c.CODPARC) === destInfo.codParc);
      if (matchDest) notaEscolhida = matchDest;
    }
  }

  const empOrigem = empByCod.get(Number(notaEscolhida.CODEMP));
  const empDestinoNota = empByParc.get(Number(notaEscolhida.CODPARC));

  const condChave = notaEscolhida.CHAVENFE
    ? `this.CHAVENFE = '${escapeExpr(notaEscolhida.CHAVENFE)}'`
    : `(this.NUMNOTA = ${Number(notaEscolhida.NUMNOTA)} AND this.CODPARC = ${Number(empOrigem?.codParc || -1)} AND this.CODEMP = ${Number(empDestinoNota?.codEmp || codEmpDestino || -1)})`;

  const entradasExistentes = await loadRecords(
    'CabecalhoNota',
    ['NUNOTA', 'NUMNOTA', 'CODEMP', 'CODTIPOPER', 'STATUSNOTA', 'DTNEG'],
    `this.CODTIPOPER IN (5005, 5003) AND (${condChave})`
  );

  const entradaConfirmada = entradasExistentes.find((e) => e.STATUSNOTA === 'L');
  const entradaPendente = entradasExistentes.find((e) => e.STATUSNOTA !== 'L');

  const itensRaw = await loadAllRecords(
    'ItemNota',
    ['SEQUENCIA', 'CODPROD', 'CODVOL', 'QTDNEG', 'VLRUNIT', 'VLRTOT', 'CODLOCALORIG'],
    `this.NUNOTA = ${Number(notaEscolhida.NUNOTA)}`,
    200
  );
  itensRaw.sort((a, b) => Number(a.SEQUENCIA) - Number(b.SEQUENCIA));

  const codProds = [...new Set(itensRaw.map((i) => Number(i.CODPROD)))];
  const prodsMap = new Map();
  const barrasMap = new Map();

  // Carrega Produtos e Códigos de Barras em lotes paginados de 40 CODPRODs (evita limite de 50 registros por página do Sankhya)
  if (codProds.length > 0) {
    const lotes = [];
    for (let i = 0; i < codProds.length; i += 40) {
      lotes.push(codProds.slice(i, i + 40));
    }

    // Processa até 4 lotes por vez para manter velocidade alta sem sobrecarregar o Gateway
    for (let i = 0; i < lotes.length; i += 4) {
      const grupoLotes = lotes.slice(i, i + 4);
      const resultadosGrupo = await Promise.all(
        grupoLotes.map(async (lote) => {
          const inClause = lote.join(',');
          const [prodsRows, barrasRows] = await Promise.all([
            loadAllRecords(
              'Produto',
              ['CODPROD', 'DESCRPROD', 'REFERENCIA', 'CODVOL'],
              `this.CODPROD IN (${inClause})`,
              10
            ),
            loadAllRecords(
              'CodigoBarras',
              ['CODPROD', 'CODBARRA'],
              `this.CODPROD IN (${inClause})`,
              20
            ),
          ]);
          return { prodsRows, barrasRows };
        })
      );

      for (const { prodsRows, barrasRows } of resultadosGrupo) {
        for (const p of prodsRows) {
          prodsMap.set(Number(p.CODPROD), p);
        }
        for (const b of barrasRows) {
          const cp = Number(b.CODPROD);
          if (b.CODBARRA) {
            if (!barrasMap.has(cp)) barrasMap.set(cp, []);
            const barraStr = String(b.CODBARRA).trim();
            if (!barrasMap.get(cp).includes(barraStr)) {
              barrasMap.get(cp).push(barraStr);
            }
          }
        }
      }
    }
  }

  const itensConsolidadosMap = new Map();
  for (const row of itensRaw) {
    const cp = Number(row.CODPROD);
    const prodInfo = prodsMap.get(cp) || {};
    const barras = barrasMap.get(cp) || [];
    const todosCodigos = new Set([
      String(cp),
      ...(prodInfo.REFERENCIA ? [String(prodInfo.REFERENCIA).trim()] : []),
      ...barras,
    ]);

    if (itensConsolidadosMap.has(cp)) {
      const atual = itensConsolidadosMap.get(cp);
      atual.qtdEsperada = Number((atual.qtdEsperada + Number(row.QTDNEG)).toFixed(4));
      atual.vlrTot = Number((atual.vlrTot + Number(row.VLRTOT)).toFixed(2));
    } else {
      itensConsolidadosMap.set(cp, {
        codProd: cp,
        descrProd: prodInfo.DESCRPROD || `Produto ${cp}`,
        referencia: prodInfo.REFERENCIA || '',
        codVol: row.CODVOL || prodInfo.CODVOL || 'UN',
        codBarraPrincipal: barras[0] || prodInfo.REFERENCIA || String(cp),
        codigosAceitos: [...todosCodigos],
        qtdEsperada: Number(row.QTDNEG),
        vlrUnit: Number(row.VLRUNIT),
        vlrTot: Number(row.VLRTOT),
      });
    }
  }

  return {
    nota: {
      nunota: Number(notaEscolhida.NUNOTA),
      numnota: Number(notaEscolhida.NUMNOTA),
      serienota: notaEscolhida.SERIENOTA || '1',
      codTipOper: Number(notaEscolhida.CODTIPOPER),
      statusNota: notaEscolhida.STATUSNOTA,
      statusNfe: notaEscolhida.STATUSNFE,
      chaveNfe: notaEscolhida.CHAVENFE || null,
      vlrNota: Number(notaEscolhida.VLRNOTA || 0),
      qtdVol: Number(notaEscolhida.QTDVOL || 1),
      dtNeg: cleanDateDisplay(notaEscolhida.DTNEG),
      observacao: notaEscolhida.OBSERVACAO || '',
      codEmpOrigem: Number(notaEscolhida.CODEMP),
      nomeEmpOrigem: empOrigem?.nomeFantasia || `Empresa ${notaEscolhida.CODEMP}`,
      codParcOrigem: empOrigem?.codParc || 0,
      codEmpDestinoEsperado: empDestinoNota?.codEmp || null,
      nomeEmpDestinoEsperado: empDestinoNota?.nomeFantasia || null,
      codLocalDestinoPadrao:
        empDestinoNota?.codLocalPadrao || DEFAULT_LOCAL_BY_EMP[Number(codEmpDestino)] || 101000,
    },
    recebimentoStatus: {
      jaRecebida: Boolean(entradaConfirmada),
      nunotaEntradaConfirmada: entradaConfirmada ? Number(entradaConfirmada.NUNOTA) : null,
      dtEntradaConfirmada: entradaConfirmada ? cleanDateDisplay(entradaConfirmada.DTNEG) : null,
      nunotaEntradaPendente: entradaPendente ? Number(entradaPendente.NUNOTA) : null,
    },
    itens: [...itensConsolidadosMap.values()],
    linhasOriginais: itensRaw.map((r) => ({
      sequencia: Number(r.SEQUENCIA),
      codProd: Number(r.CODPROD),
      codVol: r.CODVOL || 'UN',
      qtdNeg: Number(r.QTDNEG),
      vlrUnit: Number(r.VLRUNIT),
      vlrTot: Number(r.VLRTOT),
    })),
  };
}

function verificarConferencia(itensEsperados, itensConferidos = [], itensExtras = []) {
  const mapaConferido = new Map();
  for (const c of itensConferidos) {
    const cp = Number(c.codProd);
    const qtd = Number(c.qtdConferida || 0);
    mapaConferido.set(cp, Number(((mapaConferido.get(cp) || 0) + qtd).toFixed(4)));
  }

  const resultadoItens = [];
  const divergencias = [];

  for (const esp of itensEsperados) {
    const qtdConf = Number((mapaConferido.get(esp.codProd) || 0).toFixed(4));
    const diff = Number((qtdConf - esp.qtdEsperada).toFixed(4));

    let status = 'OK';
    if (qtdConf === 0 && esp.qtdEsperada > 0) status = 'NAO_BIPADO';
    else if (diff < 0) status = 'FALTA';
    else if (diff > 0) status = 'SOBRA';

    const itemResult = {
      codProd: esp.codProd,
      descrProd: esp.descrProd,
      codVol: esp.codVol,
      qtdEsperada: esp.qtdEsperada,
      qtdConferida: qtdConf,
      diferenca: diff,
      status,
    };

    resultadoItens.push(itemResult);
    if (status !== 'OK') {
      divergencias.push(itemResult);
    }
  }

  for (const extra of itensExtras) {
    if (Number(extra.qtdConferida || 0) > 0) {
      const extraItem = {
        codProd: Number(extra.codProd),
        descrProd: extra.descrProd || `Produto ${extra.codProd}`,
        codVol: extra.codVol || 'UN',
        qtdEsperada: 0,
        qtdConferida: Number(extra.qtdConferida),
        diferenca: Number(extra.qtdConferida),
        status: 'FORA_DA_NOTA',
      };
      resultadoItens.push(extraItem);
      divergencias.push(extraItem);
    }
  }

  return {
    recebido100: divergencias.length === 0 && itensEsperados.length > 0,
    totalItensEsperados: itensEsperados.length,
    totalItensOk: resultadoItens.filter((i) => i.status === 'OK').length,
    divergencias,
    itens: resultadoItens,
  };
}

async function lancarNotaEntrada({
  nunotaSaida,
  codEmpDestino,
  codLocalDestino,
  responsavel = '',
  itensConferidos = [],
  itensExtras = [],
  etapa = 'CONTAGEM',
  primeiraContagem = null,
}) {
  const dadosSaida = await buscarNotaParaRecebimento({
    numero: nunotaSaida,
    codEmpDestino,
  });

  if (dadosSaida.recebimentoStatus.jaRecebida) {
    throw new Error(
      `Esta nota já foi recebida e lançada no Sankhya (NUNOTA Entrada: ${dadosSaida.recebimentoStatus.nunotaEntradaConfirmada}).`
    );
  }

  if (dadosSaida.nota.statusNota !== 'L') {
    throw new Error(
      `A nota de saída ${dadosSaida.nota.numnota} (NUNOTA ${dadosSaida.nota.nunota}) ainda não está confirmada na origem.`
    );
  }

  const empDestFinal = Number(codEmpDestino || dadosSaida.nota.codEmpDestinoEsperado);
  if (!empDestFinal) {
    throw new Error('Informe a loja recebedora (destino).');
  }

  if (
    dadosSaida.nota.codEmpDestinoEsperado &&
    empDestFinal !== Number(dadosSaida.nota.codEmpDestinoEsperado)
  ) {
    throw new Error(
      `A nota ${dadosSaida.nota.numnota} foi emitida para "${dadosSaida.nota.nomeEmpDestinoEsperado}" (Empresa ${dadosSaida.nota.codEmpDestinoEsperado}), diferente da loja selecionada.`
    );
  }

  if (!dadosSaida.nota.codParcOrigem) {
    throw new Error(
      `A empresa emitente (${dadosSaida.nota.nomeEmpOrigem}) não possui CODPARC vinculado em TSIEMP.`
    );
  }

  const verificacao = verificarConferencia(dadosSaida.itens, itensConferidos, itensExtras);
  let divergenciaConfirmada = false;

  if (!verificacao.recebido100) {
    if (etapa !== 'RECONTAGEM' || !primeiraContagem) {
      return {
        sucesso: false,
        recebido100: false,
        requerRecontagem: true,
        mensagem:
          'Foram encontradas divergências na conferência. Realize a recontagem física apenas dos itens divergentes.',
        verificacao,
      };
    }

    const mapaPrimeira = new Map();
    for (const c of primeiraContagem.itensConferidos || []) {
      const cp = Number(c.codProd);
      const q = Number(c.qtdConferida || 0);
      if (cp > 0) mapaPrimeira.set(cp, Number(((mapaPrimeira.get(cp) || 0) + q).toFixed(4)));
    }
    for (const ex of primeiraContagem.itensExtras || []) {
      const cp = Number(ex.codProd);
      const q = Number(ex.qtdConferida || 0);
      if (cp > 0) mapaPrimeira.set(cp, Number(((mapaPrimeira.get(cp) || 0) + q).toFixed(4)));
    }

    const todosConfirmadosNaRecontagem =
      verificacao.divergencias.length > 0 &&
      verificacao.divergencias.every((d) => {
        const qtdPrimeira = Number((mapaPrimeira.get(Number(d.codProd)) || 0).toFixed(4));
        const qtdRecontada = Number((d.qtdConferida || 0).toFixed(4));
        return Math.abs(qtdPrimeira - qtdRecontada) < 0.0001;
      });

    if (!todosConfirmadosNaRecontagem) {
      return {
        sucesso: false,
        recebido100: false,
        requerRecontagem: true,
        recontagemDivergiuDaPrimeira: true,
        mensagem:
          'A recontagem de um ou mais itens ficou diferente da 1ª contagem e ainda diverge da nota. Reconte novamente os itens divergentes para confirmar a quantidade física real.',
        verificacao,
      };
    }

    // Recontagem bateu 100% com a 1ª contagem -> divergência física confirmada!
    divergenciaConfirmada = true;
  }

  const localDestFinal =
    Number(codLocalDestino) ||
    dadosSaida.nota.codLocalDestinoPadrao ||
    DEFAULT_LOCAL_BY_EMP[empDestFinal] ||
    101000;

  let nunotaEntradaFinal = null;
  let numnotaEntradaFinal = dadosSaida.nota.numnota;
  let statusNotaEntradaFinal = 'A';
  let confirmadaEntrada = false;
  let avisoConfirmacao = null;

  if (dadosSaida.recebimentoStatus.nunotaEntradaPendente) {
    const nunotaPend = dadosSaida.recebimentoStatus.nunotaEntradaPendente;
    const itensPend = await loadRecords(
      'ItemNota',
      ['SEQUENCIA'],
      `this.NUNOTA = ${Number(nunotaPend)}`
    );

    if (itensPend.length > 0) {
      await confirmarNota(nunotaPend);
      const resumo = await obterResumoNota(nunotaPend);
      nunotaEntradaFinal = Number(nunotaPend);
      numnotaEntradaFinal = Number(resumo?.NUMNOTA || dadosSaida.nota.numnota);
      statusNotaEntradaFinal = resumo?.STATUSNOTA || 'L';
      confirmadaEntrada = true;
    } else {
      // Pré-nota pendente está vazia (sem produtos): remove o rascunho vazio e cria a nota completa abaixo
      try {
        await callService('mge', 'CRUDServiceProvider.removeRecord', {
          entity: {
            rootEntity: 'CabecalhoNota',
            pk: { NUNOTA: { $: String(nunotaPend) } },
          },
        });
      } catch (_) {
        // Caso não seja possível remover o rascunho vazio, segue com a inclusão da entrada completa
      }
    }
  }

  if (!nunotaEntradaFinal) {
    const totalVol = dadosSaida.linhasOriginais.reduce((acc, i) => acc + Number(i.qtdNeg || 0), 0);
    const hoje = formatDateBR(new Date());

    const textoObs = divergenciaConfirmada
      ? responsavel
        ? `Entrada de transferência autorizada com divergência confirmada em recontagem por ${responsavel} (Ref. NUNOTA Saída ${dadosSaida.nota.nunota})`
        : `Entrada de transferência autorizada com divergência confirmada em recontagem (Ref. NUNOTA Saída ${dadosSaida.nota.nunota})`
      : responsavel
        ? `Entrada de transferência 100% conferida por ${responsavel} (Ref. NUNOTA Saída ${dadosSaida.nota.nunota})`
        : `Entrada de transferência 100% conferida via Sistema (Ref. NUNOTA Saída ${dadosSaida.nota.nunota})`;

    const cabecalhoEntrada = {
      NUNOTA: {},
      CODEMP: { $: String(empDestFinal) },
      CODEMPNEGOC: { $: String(empDestFinal) },
      CODPARC: { $: String(dadosSaida.nota.codParcOrigem) },
      NUMNOTA: { $: String(dadosSaida.nota.numnota) },
      SERIENOTA: { $: String(dadosSaida.nota.serienota || '1') },
      DTNEG: { $: hoje },
      DTENTSAI: { $: hoje },
      DTFATUR: { $: hoje },
      CODTIPOPER: { $: '5005' },
      TIPMOV: { $: 'C' },
      CODTIPVENDA: { $: '1' },
      CODNAT: { $: '3010101' },
      CODCENCUS: { $: '10100' },
      CODVEND: { $: '0' },
      CIF_FOB: { $: 'C' },
      TIPFRETE: { $: 'N' },
      QTDVOL: { $: String(Math.round(totalVol)) },
      AD_FLPEDIDOEXTRA: { $: 'N' },
      AD_FLENTREGAPROPRIA: { $: 'N' },
      OBSERVACAO: { $: textoObs },
    };

    if (dadosSaida.nota.chaveNfe) {
      cabecalhoEntrada.CHAVENFE = { $: String(dadosSaida.nota.chaveNfe) };
    }

    const itensEntrada = dadosSaida.linhasOriginais.map((linha) => ({
      NUNOTA: {},
      CODPROD: { $: String(linha.codProd) },
      QTDNEG: { $: String(linha.qtdNeg) },
      CODLOCALORIG: { $: String(localDestFinal) },
      CODVOL: { $: String(linha.codVol || 'UN') },
      CONTROLE: { $: ' ' },
      PERCDESC: { $: '0' },
      VLRUNIT: { $: String(Number(linha.vlrUnit.toFixed(4))) },
      VLRTOT: { $: String(Number(linha.vlrTot.toFixed(2))) },
    }));

    const incRes = await callService('mgecom', 'CACSP.incluirNota', {
      nota: {
        cabecalho: cabecalhoEntrada,
        itens: {
          INFORMARPRECO: 'True',
          item: itensEntrada,
        },
      },
    });

    const nunotaCriada = incRes?.pk?.NUNOTA?.$ || incRes?.pk?.NUNOTA;
    if (!nunotaCriada) {
      throw new Error(`Entrada criada, mas NUNOTA não retornado pelo Sankhya: ${JSON.stringify(incRes)}`);
    }

    try {
      await confirmarNota(nunotaCriada);
      confirmadaEntrada = true;
    } catch (err) {
      avisoConfirmacao = err.message;
    }

    const resumo = await obterResumoNota(nunotaCriada);
    nunotaEntradaFinal = Number(nunotaCriada);
    numnotaEntradaFinal = Number(resumo?.NUMNOTA || dadosSaida.nota.numnota);
    statusNotaEntradaFinal = resumo?.STATUSNOTA || 'A';
    confirmadaEntrada = confirmadaEntrada || resumo?.STATUSNOTA === 'L';
  }

  // Emissão automática das notas de ajuste (TOP 5001) quando houve divergência confirmada na recontagem
  const notasAjusteEmitidas = [];
  const errosNotasAjuste = [];

  if (divergenciaConfirmada) {
    const vlrUnitMap = new Map(
      (dadosSaida.itens || []).map((it) => [Number(it.codProd), Number(it.vlrUnit || 0)])
    );

    const itensFalta = [];
    const itensSobra = [];

    for (const d of verificacao.divergencias) {
      const cp = Number(d.codProd);
      const diff = Number(d.diferenca || 0);
      if (diff < 0) {
        itensFalta.push({
          codProd: cp,
          descrProd: d.descrProd,
          codVol: d.codVol || 'UN',
          qtd: Number(Math.abs(diff).toFixed(4)),
          vlrUnit: vlrUnitMap.get(cp) || 0,
        });
      } else if (diff > 0) {
        itensSobra.push({
          codProd: cp,
          descrProd: d.descrProd,
          codVol: d.codVol || 'UN',
          qtd: Number(diff.toFixed(4)),
          vlrUnit: vlrUnitMap.get(cp) || 0,
        });
      }
    }

    // 1) Itens que vieram A MENOS: emite TOP 5001 da Loja Destino -> Loja Origem para devolver o estoque que não chegou
    if (itensFalta.length > 0) {
      try {
        const notaFalta = await emitirNotaSaida({
          codEmpOrig: empDestFinal,
          codLocalOrig: localDestFinal,
          codEmpDest: dadosSaida.nota.codEmpOrigem,
          responsavel,
          observacao: `Devolução de erro de transferência - Ajuste automático de divergência (itens recebidos a menos na NF ${dadosSaida.nota.numnota} / NUNOTA ${dadosSaida.nota.nunota})`,
          qtdVolumes: 1,
          itens: itensFalta,
        });
        notasAjusteEmitidas.push({
          tipoAjuste: 'FALTA_RETORNO_ORIGEM',
          titulo: 'Ajuste de Falta (Destino ➔ Origem)',
          ...notaFalta,
          itens: itensFalta.map((i) => ({
            codProd: i.codProd,
            descrProd: i.descrProd,
            codVol: i.codVol,
            qtd: i.qtd,
          })),
        });
      } catch (err) {
        errosNotasAjuste.push({
          tipoAjuste: 'FALTA_RETORNO_ORIGEM',
          titulo: 'Ajuste de Falta (Destino ➔ Origem)',
          erro: err.message,
          itens: itensFalta.map((i) => ({
            codProd: i.codProd,
            descrProd: i.descrProd,
            codVol: i.codVol,
            qtd: i.qtd,
          })),
        });
      }
    }

    // 2) Itens que vieram A MAIS: emite TOP 5001 da Loja Origem -> Loja Destino para regularizar o excedente recebido
    if (itensSobra.length > 0) {
      try {
        const localOrigemPadrao = DEFAULT_LOCAL_BY_EMP[dadosSaida.nota.codEmpOrigem] || 101000;
        const notaSobra = await emitirNotaSaida({
          codEmpOrig: dadosSaida.nota.codEmpOrigem,
          codLocalOrig: localOrigemPadrao,
          codEmpDest: empDestFinal,
          responsavel,
          observacao: `Devolução de erro de transferência - Ajuste automático de divergência (itens recebidos a mais na NF ${dadosSaida.nota.numnota} / NUNOTA ${dadosSaida.nota.nunota})`,
          qtdVolumes: 1,
          itens: itensSobra,
        });
        notasAjusteEmitidas.push({
          tipoAjuste: 'SOBRA_COMPLEMENTO_DESTINO',
          titulo: 'Ajuste de Sobra (Origem ➔ Destino)',
          ...notaSobra,
          itens: itensSobra.map((i) => ({
            codProd: i.codProd,
            descrProd: i.descrProd,
            codVol: i.codVol,
            qtd: i.qtd,
          })),
        });
      } catch (err) {
        errosNotasAjuste.push({
          tipoAjuste: 'SOBRA_COMPLEMENTO_DESTINO',
          titulo: 'Ajuste de Sobra (Origem ➔ Destino)',
          erro: err.message,
          itens: itensSobra.map((i) => ({
            codProd: i.codProd,
            descrProd: i.descrProd,
            codVol: i.codVol,
            qtd: i.qtd,
          })),
        });
      }
    }
  }

  return {
    sucesso: true,
    recebido100: !divergenciaConfirmada,
    divergenciaConfirmada,
    nunotaEntrada: nunotaEntradaFinal,
    numnota: numnotaEntradaFinal,
    statusNota: statusNotaEntradaFinal,
    confirmada: confirmadaEntrada,
    avisoConfirmacao,
    notasAjusteEmitidas,
    errosNotasAjuste,
    verificacao,
  };
}

function parseSankhyaDateToObj(val) {
  const s = String(val || '').trim();
  const m1 = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (m1) return new Date(Number(m1[3]), Number(m1[2]) - 1, Number(m1[1]));
  const m2 = s.match(/^(\d{2})(\d{2})(\d{4})/);
  if (m2) return new Date(Number(m2[3]), Number(m2[2]) - 1, Number(m2[1]));
  const m3 = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m3) return new Date(Number(m3[1]), Number(m3[2]) - 1, Number(m3[3]));
  return null;
}

function isoToBR(isoDate) {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  return null;
}

async function obterDashboardTransferencias({
  dtInicio,
  dtFim,
  codEmpOrigem,
  codEmpDestino,
  statusFiltro = 'TODAS',
  busca = '',
} = {}) {
  const { empresas } = await getMetadata();
  const empByParc = new Map(empresas.filter((e) => e.codParc > 0).map((e) => [e.codParc, e]));
  const empByCod = new Map(empresas.map((e) => [e.codEmp, e]));

  const hoje = new Date();
  hoje.setHours(0, 0, 0, 0);

  const padraoIni = new Date(hoje);
  padraoIni.setDate(padraoIni.getDate() - 15);

  const dtIniBR = isoToBR(dtInicio) || formatDateBR(padraoIni);
  const dtFimBR = isoToBR(dtFim) || formatDateBR(hoje);

  const filtros = [
    'this.CODTIPOPER = 5001',
    "this.STATUSNOTA = 'L'",
    `this.DTNEG >= TO_DATE('${dtIniBR}', 'DD/MM/YYYY')`,
    `this.DTNEG <= TO_DATE('${dtFimBR}', 'DD/MM/YYYY')`,
  ];

  if (codEmpOrigem) {
    filtros.push(`this.CODEMP = ${Number(codEmpOrigem)}`);
  }
  if (codEmpDestino) {
    const dest = empByCod.get(Number(codEmpDestino));
    if (dest?.codParc) {
      filtros.push(`this.CODPARC = ${dest.codParc}`);
    }
  }

  const saidas = await loadAllRecords(
    'CabecalhoNota',
    [
      'NUNOTA',
      'NUMNOTA',
      'SERIENOTA',
      'CODEMP',
      'CODPARC',
      'STATUSNOTA',
      'STATUSNFE',
      'CHAVENFE',
      'VLRNOTA',
      'QTDVOL',
      'DTNEG',
      'OBSERVACAO',
    ],
    filtros.join(' AND '),
    12
  );

  saidas.sort((a, b) => Number(b.NUNOTA) - Number(a.NUNOTA));

  // Busca notas de entrada (TOP 5005 / 5003) em lotes de 50 NUMNOTAs para cruzar 100%
  const numNotasUnicos = [...new Set(saidas.map((s) => Number(s.NUMNOTA)).filter((n) => n > 0))];
  const entradasPorChave = new Map();
  const entradasPorComp = new Map();

  for (let i = 0; i < numNotasUnicos.length; i += 50) {
    const lote = numNotasUnicos.slice(i, i + 50);
    const entradasLote = await loadAllRecords(
      'CabecalhoNota',
      ['NUNOTA', 'NUMNOTA', 'CODEMP', 'CODPARC', 'CHAVENFE', 'STATUSNOTA', 'DTNEG', 'OBSERVACAO'],
      `this.CODTIPOPER IN (5005, 5003) AND this.NUMNOTA IN (${lote.join(',')})`,
      5
    );

    for (const ent of entradasLote) {
      // Prioriza entrada confirmada ('L') sobre pendente
      if (ent.CHAVENFE) {
        const atual = entradasPorChave.get(String(ent.CHAVENFE));
        if (!atual || (atual.STATUSNOTA !== 'L' && ent.STATUSNOTA === 'L')) {
          entradasPorChave.set(String(ent.CHAVENFE), ent);
        }
      }
      const compKey = `${Number(ent.NUMNOTA)}|${Number(ent.CODEMP)}|${Number(ent.CODPARC)}`;
      const atualComp = entradasPorComp.get(compKey);
      if (!atualComp || (atualComp.STATUSNOTA !== 'L' && ent.STATUSNOTA === 'L')) {
        entradasPorComp.set(compKey, ent);
      }
    }
  }

  const todasNotas = saidas.map((r) => {
    const orig = empByCod.get(Number(r.CODEMP));
    const dest = empByParc.get(Number(r.CODPARC));
    const compKey = `${Number(r.NUMNOTA)}|${Number(dest?.codEmp || 0)}|${Number(orig?.codParc || 0)}`;

    const entMatch =
      (r.CHAVENFE && entradasPorChave.get(String(r.CHAVENFE))) ||
      entradasPorComp.get(compKey) ||
      null;

    const conferida = Boolean(entMatch && entMatch.STATUSNOTA === 'L');
    const preNotaPendente = Boolean(entMatch && entMatch.STATUSNOTA !== 'L');

    const dtEmissaoObj = parseSankhyaDateToObj(r.DTNEG);
    const diasEmAberto =
      !conferida && dtEmissaoObj
        ? Math.max(0, Math.floor((hoje.getTime() - dtEmissaoObj.getTime()) / (1000 * 60 * 60 * 24)))
        : 0;

    const obsSaida = String(r.OBSERVACAO || '');
    const ehDevolucaoErroTransferencia =
      /ajuste autom[aá]tico de diverg[eê]ncia|devolu[cç][aã]o de erro de transfer[eê]ncia/i.test(
        obsSaida
      );

    return {
      nunota: Number(r.NUNOTA),
      numnota: Number(r.NUMNOTA),
      serienota: r.SERIENOTA || '1',
      dtNeg: cleanDateDisplay(r.DTNEG),
      diasEmAberto,
      codEmpOrigem: Number(r.CODEMP),
      origem: orig?.nomeFantasia || `Empresa ${r.CODEMP}`,
      codEmpDestino: dest?.codEmp || null,
      destino: dest?.nomeFantasia || `Parceiro ${r.CODPARC}`,
      vlrNota: Number(r.VLRNOTA || 0),
      qtdVol: Number(r.QTDVOL || 0),
      statusNfe: r.STATUSNFE || null,
      observacaoSaida: obsSaida,
      ehDevolucaoErroTransferencia,
      conferida,
      preNotaPendente,
      situacao: conferida ? 'CONFERIDA' : 'NAO_CONFERIDA',
      nunotaEntrada: entMatch ? Number(entMatch.NUNOTA) : null,
      dtEntrada: entMatch ? cleanDateDisplay(entMatch.DTNEG) : null,
      observacaoEntrada: entMatch?.OBSERVACAO || '',
    };
  });

  // Resumo por loja destino (antes do filtro de status para visão gerencial completa do período)
  const porLojaMap = new Map();
  for (const n of todasNotas) {
    const chaveLoja = n.destino;
    if (!porLojaMap.has(chaveLoja)) {
      porLojaMap.set(chaveLoja, {
        codEmpDestino: n.codEmpDestino,
        loja: chaveLoja,
        emitidas: 0,
        conferidas: 0,
        naoConferidas: 0,
        valorPendente: 0,
      });
    }
    const st = porLojaMap.get(chaveLoja);
    st.emitidas += 1;
    if (n.conferida) {
      st.conferidas += 1;
    } else {
      st.naoConferidas += 1;
      st.valorPendente = Number((st.valorPendente + n.vlrNota).toFixed(2));
    }
  }

  const totalEmitidas = todasNotas.length;
  const totalConferidas = todasNotas.filter((n) => n.conferida).length;
  const totalNaoConferidas = totalEmitidas - totalConferidas;
  const valorTotalEmitido = Number(todasNotas.reduce((a, n) => a + n.vlrNota, 0).toFixed(2));
  const valorConferido = Number(
    todasNotas.filter((n) => n.conferida).reduce((a, n) => a + n.vlrNota, 0).toFixed(2)
  );
  const valorNaoConferido = Number((valorTotalEmitido - valorConferido).toFixed(2));
  const atrasadasMais2Dias = todasNotas.filter((n) => !n.conferida && n.diasEmAberto >= 2).length;

  // Aplica filtro de status e busca textual na listagem exibida
  const termoBusca = String(busca || '').trim().toLowerCase();
  const notasFiltradas = todasNotas.filter((n) => {
    if (statusFiltro === 'CONFERIDAS' && !n.conferida) return false;
    if (statusFiltro === 'NAO_CONFERIDAS' && n.conferida) return false;
    if (termoBusca) {
      const alvo = `${n.numnota} ${n.nunota} ${n.nunotaEntrada || ''} ${n.origem} ${n.destino}`.toLowerCase();
      if (!alvo.includes(termoBusca)) return false;
    }
    return true;
  });

  return {
    periodo: { dtInicio: dtIniBR, dtFim: dtFimBR },
    kpis: {
      totalEmitidas,
      totalConferidas,
      totalNaoConferidas,
      percentualConferido: totalEmitidas > 0 ? Math.round((totalConferidas / totalEmitidas) * 100) : 0,
      valorTotalEmitido,
      valorConferido,
      valorNaoConferido,
      atrasadasMais2Dias,
    },
    porLojaDestino: [...porLojaMap.values()].sort((a, b) => b.naoConferidas - a.naoConferidas),
    notas: notasFiltradas,
  };
}

async function listarTransferenciasRecentes({ codEmpDestino } = {}) {
  const dash = await obterDashboardTransferencias({ codEmpDestino });
  return dash.notas.slice(0, 15).map((n) => ({
    ...n,
    recebida: n.conferida,
  }));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Obtém o arquivo binário PDF do DANFE oficial direto do Sankhya (/v1/vendas/nfe/{nunota}/danfe).
 * Faz até 3 tentativas curtas caso a nota tenha acabado de ser confirmada e a SEFAZ esteja finalizando autorização.
 */
async function obterDanfePdf(nunota) {
  const nu = Number(nunota);
  if (!nu) {
    throw new Error('NUNOTA inválido para geração do DANFE.');
  }

  const cacheDir = process.env.VERCEL
    ? path.join(os.tmpdir(), 'upmais-danfes')
    : path.join(__dirname, '..', 'data', 'danfes');
  const cacheFile = path.join(cacheDir, `DANFE_${nu}.pdf`);
  if (fs.existsSync(cacheFile)) {
    const cached = fs.readFileSync(cacheFile);
    if (cached.length > 100 && cached.subarray(0, 4).toString('ascii') === '%PDF') {
      return cached;
    }
  }

  let ultimoErro = 'DANFE ainda não disponível para esta nota.';
  let forcarNovoToken = false;
  for (let tentativa = 1; tentativa <= 3; tentativa++) {
    const token = await getAccessToken(forcarNovoToken);
    forcarNovoToken = false;
    const res = await httpRequestBuffer(`${BASE_URL}/v1/vendas/nfe/${nu}/danfe`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    const isPdf =
      res.status === 200 &&
      res.buffer &&
      res.buffer.length > 100 &&
      res.buffer.subarray(0, 4).toString('ascii') === '%PDF';

    if (isPdf) {
      try {
        if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir, { recursive: true });
        fs.writeFileSync(cacheFile, res.buffer);
      } catch (_) {}
      return res.buffer;
    }

    const bodyText = res.buffer ? res.buffer.toString('utf8').slice(0, 300) : '';
    try {
      const parsed = JSON.parse(bodyText);
      const rawMsg =
        parsed.statusMessage ||
        parsed.message ||
        parsed.error?.descricao ||
        parsed.error?.message ||
        parsed.erro ||
        `HTTP ${res.status}`;
      ultimoErro = typeof rawMsg === 'string' ? rawMsg : JSON.stringify(rawMsg);
    } catch (_) {
      ultimoErro = bodyText || `HTTP ${res.status}`;
    }

    if (res.status === 401 || res.status === 403 || /n[aã]o autorizado|unauthoriz/i.test(ultimoErro)) {
      tokenCache = { accessToken: null, expiresAt: 0 };
      forcarNovoToken = true;
    }

    if (tentativa < 3) {
      await sleep(forcarNovoToken ? 300 : 2000);
    }
  }

  throw new Error(
    `Não foi possível obter o DANFE oficial da nota NUNOTA ${nu} no Sankhya (${ultimoErro}). Verifique se a NF-e já foi autorizada pela SEFAZ ou utilize a impressão do Romaneio.`
  );
}

/**
 * Valida usuário e senha diretamente no Sankhya via MobileLoginSP.login
 * usando um token OAuth isolado para não interferir no cache principal.
 */
async function autenticarUsuarioSankhya({ usuario, senha }) {
  const nomeLimpo = String(usuario || '').trim();
  const senhaStr = String(senha || '');

  if (!nomeLimpo || !senhaStr) {
    throw new Error('Informe seu usuário e senha do Sankhya.');
  }

  const { clientId, clientSecret, apiToken } = getCredentials();
  const faltando = [
    !clientId && 'CLIENT_ID',
    !clientSecret && 'CLIENT_SECRET',
    !apiToken && 'API_TOKEN',
  ].filter(Boolean);

  if (faltando.length > 0) {
    throw new Error(
      `Variáveis ausentes na Vercel: ${faltando.join(', ')}. Cadastre em Settings > Environment Variables e clique em Redeploy.`
    );
  }

  // Gera token OAuth isolado apenas para validar a credencial do usuário no MobileLoginSP
  const formBody = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: clientSecret,
  }).toString();

  const authOAuth = await httpRequest(`${BASE_URL}/authenticate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
      'X-Token': apiToken,
    },
    body: formBody,
  });

  const oauthToken = authOAuth.data?.access_token || authOAuth.data?.bearerToken;
  if (authOAuth.status !== 200 || !oauthToken) {
    const det =
      authOAuth.data?.error_description ||
      authOAuth.data?.message ||
      authOAuth.raw?.slice(0, 140) ||
      `HTTP ${authOAuth.status}`;
    throw new Error(
      `Falha ao autenticar no Gateway Sankhya (${det}). Confira os valores de CLIENT_ID, CLIENT_SECRET e API_TOKEN na Vercel.`
    );
  }

  const loginPayload = JSON.stringify({
    serviceName: 'MobileLoginSP.login',
    requestBody: {
      NOMUSU: { $: nomeLimpo },
      INTERNO: { $: senhaStr },
      KEEPCONNECTED: { $: 'N' },
    },
  });

  const loginRes = await httpRequest(
    `${BASE_URL}/gateway/v1/mge/service.sbr?serviceName=MobileLoginSP.login&outputType=json`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${oauthToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: loginPayload,
    }
  );

  if (!loginRes.data || String(loginRes.data.status) !== '1') {
    const msg = loginRes.data?.statusMessage || 'Usuário ou senha do Sankhya inválidos.';
    throw new Error(msg);
  }

  // Encerra a sessão temporária aberta pelo MobileLoginSP nesse token isolado
  httpRequest(`${BASE_URL}/gateway/v1/mge/service.sbr?serviceName=MobileLoginSP.logout&outputType=json`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${oauthToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ serviceName: 'MobileLoginSP.logout', requestBody: {} }),
  }).catch(() => {});

  // Busca dados cadastrais do colaborador em Usuario (TSIUSU)
  let perfil = {
    codUsu: Number(loginRes.data.responseBody?.idusu?.$ ? Buffer.from(loginRes.data.responseBody.idusu.$, 'base64').toString('utf8') : 0) || 0,
    nomeUsu: nomeLimpo.toUpperCase(),
    nomeCompleto: nomeLimpo.toUpperCase(),
    codEmp: null,
  };

  try {
    const rows = await loadRecords(
      'Usuario',
      ['CODUSU', 'NOMEUSU', 'NOMEUSUCPLT', 'CODEMP'],
      `UPPER(this.NOMEUSU) = UPPER('${escapeExpr(nomeLimpo)}')`
    );
    if (rows.length > 0) {
      const u = rows[0];
      perfil = {
        codUsu: Number(u.CODUSU || perfil.codUsu),
        nomeUsu: u.NOMEUSU || nomeLimpo.toUpperCase(),
        nomeCompleto: u.NOMEUSUCPLT || u.NOMEUSU || nomeLimpo.toUpperCase(),
        codEmp: u.CODEMP ? Number(u.CODEMP) : null,
      };
    }
  } catch (_) {
    // Mantém perfil básico caso a consulta complementar falhe
  }

  return perfil;
}

module.exports = {
  getMetadata,
  buscarProduto,
  emitirNotaSaida,
  buscarNotaParaRecebimento,
  verificarConferencia,
  lancarNotaEntrada,
  listarTransferenciasRecentes,
  obterDashboardTransferencias,
  obterDanfePdf,
  autenticarUsuarioSankhya,
};
