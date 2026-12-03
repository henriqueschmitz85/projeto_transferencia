const fs = require('fs');
const os = require('os');
const path = require('path');
const sankhya = require('./sankhya');
const auth = require('./auth');

const DATA_DIR = process.env.VERCEL
  ? path.join(os.tmpdir(), 'upmais-data')
  : path.join(__dirname, '..', 'data');
const LOG_FILE = path.join(DATA_DIR, 'historico-local.json');

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

function registrarLogLocal(evento) {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    let atual = [];
    if (fs.existsSync(LOG_FILE)) {
      atual = JSON.parse(fs.readFileSync(LOG_FILE, 'utf8') || '[]');
    }
    atual.unshift({
      id: Date.now(),
      criadoEm: new Date().toISOString(),
      ...evento,
    });
    fs.writeFileSync(LOG_FILE, JSON.stringify(atual.slice(0, 200), null, 2), 'utf8');
  } catch (_) {}
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    ...CORS_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  if (req.body !== undefined && req.body !== null) {
    try {
      if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
        return Promise.resolve(req.body);
      }
      const rawStr = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
      return Promise.resolve(rawStr.trim() ? JSON.parse(rawStr) : {});
    } catch (_) {
      return Promise.reject(new Error('JSON inválido no corpo da requisição.'));
    }
  }

  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 5 * 1024 * 1024) {
        reject(new Error('Payload muito grande.'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (_) {
        reject(new Error('JSON inválido no corpo da requisição.'));
      }
    });
    req.on('error', reject);
  });
}

function extrairSessao(req, searchParams) {
  const authHeader = req.headers.authorization || req.headers.Authorization || '';
  let token = '';
  if (authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
  } else if (searchParams.get('auth')) {
    token = searchParams.get('auth').trim();
  }
  return auth.verificarTokenSessao(token);
}

async function handleApiRequest(req, res) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS_HEADERS);
    return res.end();
  }

  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const { searchParams } = url;

  // Compatibilidade com rewrites da Vercel (?__api_path=...) e chamadas diretas (/api/...)
  const rewrittenSubpath = searchParams.get('__api_path');
  const pathname = rewrittenSubpath
    ? `/api/${rewrittenSubpath.replace(/^\/+/, '')}`
    : url.pathname;

  try {
    // Rotas públicas
    if (pathname === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        region: process.env.VERCEL_REGION || 'local',
        envCheck: {
          CLIENT_ID: Boolean(process.env.CLIENT_ID),
          CLIENT_SECRET: Boolean(process.env.CLIENT_SECRET),
          API_TOKEN: Boolean(process.env.API_TOKEN),
        },
        timestamp: new Date().toISOString(),
      });
    }

    if (pathname === '/api/auth/login' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const usuario = await sankhya.autenticarUsuarioSankhya({
        usuario: body.usuario,
        senha: body.senha,
      });
      const token = auth.criarTokenSessao(usuario);
      return sendJson(res, 200, { token, usuario });
    }

    // Todas as demais rotas /api/* exigem usuário autenticado no Sankhya
    const sessao = extrairSessao(req, searchParams);
    if (!sessao) {
      return sendJson(res, 401, {
        erro: 'Sessão expirada ou não autenticada. Faça login com seu usuário do Sankhya.',
        naoAutenticado: true,
      });
    }

    if (pathname === '/api/auth/me' && req.method === 'GET') {
      return sendJson(res, 200, { usuario: sessao });
    }

    if (pathname === '/api/metadata' && req.method === 'GET') {
      const data = await sankhya.getMetadata();
      return sendJson(res, 200, data);
    }

    if (pathname === '/api/produtos/busca' && req.method === 'GET') {
      const codigo = searchParams.get('codigo') || '';
      const termo = searchParams.get('termo') || '';
      const codEmp = searchParams.get('codEmp') || '2';
      const codLocal = searchParams.get('codLocal') || '';
      const resultado = await sankhya.buscarProduto({ codigo, termo, codEmp, codLocal });
      return sendJson(res, 200, resultado);
    }

    if (pathname === '/api/expedicao/emitir' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const responsavelFinal =
        (body.responsavel || '').trim() || sessao.nomeCompleto || sessao.nomeUsu;
      const resultado = await sankhya.emitirNotaSaida({
        ...body,
        responsavel: responsavelFinal,
      });
      registrarLogLocal({
        tipo: 'SAIDA',
        nunota: resultado.nunota,
        numnota: resultado.numnota,
        origem: resultado.origem,
        destino: resultado.destino,
        usuarioSankhya: sessao.nomeUsu,
        responsavel: responsavelFinal,
        qtdItens: Array.isArray(body.itens) ? body.itens.length : 0,
      });
      return sendJson(res, 200, resultado);
    }

    if (pathname === '/api/recebimento/nota' && req.method === 'GET') {
      const numero = searchParams.get('numero') || '';
      const codEmpDestino = searchParams.get('codEmpDestino') || '';
      const resultado = await sankhya.buscarNotaParaRecebimento({ numero, codEmpDestino });
      return sendJson(res, 200, resultado);
    }

    if (pathname === '/api/recebimento/verificar' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const dadosSaida = await sankhya.buscarNotaParaRecebimento({
        numero: body.nunotaSaida,
        codEmpDestino: body.codEmpDestino,
      });
      const verificacao = sankhya.verificarConferencia(
        dadosSaida.itens,
        body.itensConferidos || [],
        body.itensExtras || []
      );
      return sendJson(res, 200, verificacao);
    }

    if (pathname === '/api/recebimento/lancar' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const responsavelFinal =
        (body.responsavel || '').trim() || sessao.nomeCompleto || sessao.nomeUsu;
      const resultado = await sankhya.lancarNotaEntrada({
        ...body,
        responsavel: responsavelFinal,
      });
      if (resultado.sucesso) {
        registrarLogLocal({
          tipo: 'ENTRADA',
          nunotaSaida: body.nunotaSaida,
          nunotaEntrada: resultado.nunotaEntrada,
          numnota: resultado.numnota,
          codEmpDestino: body.codEmpDestino,
          usuarioSankhya: sessao.nomeUsu,
          responsavel: responsavelFinal,
        });
      }
      return sendJson(res, resultado.sucesso ? 200 : 422, resultado);
    }

    if (pathname.startsWith('/api/notas/') && pathname.endsWith('/danfe') && req.method === 'GET') {
      const partes = pathname.split('/');
      const nunota = partes[3];
      try {
        const pdfBuffer = await sankhya.obterDanfePdf(nunota);
        res.writeHead(200, {
          ...CORS_HEADERS,
          'Content-Type': 'application/pdf',
          'Content-Length': pdfBuffer.length,
          'Content-Disposition': `inline; filename="DANFE_${nunota}.pdf"`,
          'Cache-Control': 'no-store',
        });
        return res.end(pdfBuffer);
      } catch (err) {
        res.writeHead(400, {
          ...CORS_HEADERS,
          'Content-Type': 'text/html; charset=utf-8',
        });
        return res.end(`
          <!DOCTYPE html>
          <html lang="pt-BR">
          <head><meta charset="UTF-8"><title>DANFE Indisponível</title></head>
          <body style="font-family:Segoe UI,sans-serif;padding:32px;max-width:640px;margin:0 auto;color:#0f172a">
            <h2 style="color:#dc2626">Não foi possível abrir o DANFE oficial agora</h2>
            <p>${String(err.message || '').replace(/</g, '&lt;')}</p>
            <p style="color:#64748b;font-size:0.9rem">Se a nota acabou de ser emitida, aguarde alguns segundos pela autorização da SEFAZ e tente novamente.</p>
            <button onclick="location.reload()" style="padding:10px 18px;background:#1d4ed8;color:#fff;border:none;border-radius:8px;font-weight:700;cursor:pointer;margin-right:8px">Tentar Novamente</button>
            <button onclick="window.close()" style="padding:10px 18px;background:#e2e8f0;color:#0f172a;border:none;border-radius:8px;font-weight:700;cursor:pointer">Fechar Aba</button>
          </body>
          </html>
        `);
      }
    }

    if (pathname === '/api/dashboard/transferencias' && req.method === 'GET') {
      const resultado = await sankhya.obterDashboardTransferencias({
        dtInicio: searchParams.get('dtInicio') || '',
        dtFim: searchParams.get('dtFim') || '',
        codEmpOrigem: searchParams.get('codEmpOrigem') || '',
        codEmpDestino: searchParams.get('codEmpDestino') || '',
        statusFiltro: searchParams.get('status') || 'TODAS',
        busca: searchParams.get('busca') || '',
      });
      return sendJson(res, 200, resultado);
    }

    if (pathname === '/api/transferencias/recentes' && req.method === 'GET') {
      const codEmpDestino = searchParams.get('codEmpDestino') || '';
      const lista = await sankhya.listarTransferenciasRecentes({ codEmpDestino });
      return sendJson(res, 200, { transferencias: lista });
    }

    return sendJson(res, 404, { erro: 'Rota da API não encontrada.' });
  } catch (err) {
    console.error(`[API ERRO] ${req.method} ${pathname}:`, err.message);
    return sendJson(res, 400, {
      erro: err.message || 'Erro interno ao processar requisição.',
    });
  }
}

module.exports = handleApiRequest;
