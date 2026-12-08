const fs = require('fs');
const os = require('os');
const path = require('path');
const sankhya = require('./sankhya');
const auth = require('./auth');
const userStore = require('./user-store');
const conferenciaStore = require('./conferencia-store');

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

function extrairTokenBruto(req, searchParams) {
  const authHeader = req.headers.authorization || req.headers.Authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  if (searchParams.get('auth')) {
    return searchParams.get('auth').trim();
  }
  return '';
}

async function handleApiRequest(req, res) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS_HEADERS);
    return res.end();
  }

  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const { searchParams } = url;

  const rewrittenSubpath = searchParams.get('__api_path');
  const pathname = rewrittenSubpath
    ? `/api/${rewrittenSubpath.replace(/^\/+/, '')}`
    : url.pathname;

  try {
    // 1. Rotas públicas
    if (pathname === '/api/health' && req.method === 'GET') {
      const storageInfo = userStore.getStorageDriverInfo();
      const storageKeys = Object.keys(process.env).filter((k) =>
        /(KV|REDIS|UPSTASH|STORAGE|BLOB|POSTGRES|DATABASE)/i.test(k)
      );
      return sendJson(res, 200, {
        ok: true,
        region: process.env.VERCEL_REGION || 'local',
        storageDriver: storageInfo.driver,
        persistenciaUsuariosNuvem: storageInfo.persistent,
        storageEnvKeysDetectadas: storageKeys,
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
      const usuario = await userStore.autenticarLoginLocal({
        usuario: body.usuario,
        senha: body.senha,
      });
      const token = auth.criarTokenSessao(usuario);
      return sendJson(res, 200, { token, usuario });
    }

    // 2. Validação de sessão autenticada
    const tokenPayload = auth.verificarTokenSessao(extrairTokenBruto(req, searchParams));
    if (!tokenPayload) {
      return sendJson(res, 401, {
        erro: 'Sessão expirada ou não autenticada. Faça login novamente.',
        naoAutenticado: true,
      });
    }

    const usuarioAtual = await userStore.buscarUsuarioPorId(tokenPayload.id);
    if (!usuarioAtual || !usuarioAtual.ativo) {
      return sendJson(res, 401, {
        erro: 'Usuário inativo ou não encontrado. Procure a Gerente Regional.',
        naoAutenticado: true,
      });
    }

    if (pathname === '/api/auth/me' && req.method === 'GET') {
      return sendJson(res, 200, { usuario: usuarioAtual });
    }

    if (pathname === '/api/auth/trocar-senha' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const atualizado = await userStore.trocarPropriaSenha({
        userId: usuarioAtual.id,
        senhaAtual: body.senhaAtual,
        novaSenha: body.novaSenha,
      });
      const novoToken = auth.criarTokenSessao(atualizado);
      return sendJson(res, 200, { token: novoToken, usuario: atualizado });
    }

    // 3. Bloqueia uso do sistema enquanto não concluir a troca obrigatória de senha do 1º acesso
    if (usuarioAtual.precisaTrocarSenha) {
      return sendJson(res, 403, {
        erro: 'É obrigatório definir uma nova senha pessoal no primeiro acesso antes de utilizar o sistema.',
        exigeTrocaSenha: true,
      });
    }

    // 4. Rotas exclusivas da Gerente Regional (Gestão de Usuários)
    if (pathname.startsWith('/api/usuarios')) {
      if (usuarioAtual.perfil !== 'GERENTE_REGIONAL') {
        return sendJson(res, 403, {
          erro: 'Acesso restrito à Gerente Regional.',
        });
      }

      if (pathname === '/api/usuarios' && req.method === 'GET') {
        const dados = await userStore.listarUsuarios();
        return sendJson(res, 200, dados);
      }

      if (pathname === '/api/usuarios' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const criado = await userStore.criarUsuario({
          usuario: body.usuario,
          nomeCompleto: body.nomeCompleto,
          perfil: body.perfil,
          codEmpPadrao: body.codEmpPadrao,
          senhaPadrao: body.senhaPadrao,
        });
        return sendJson(res, 201, criado);
      }

      if (pathname === '/api/usuarios/resetar-senha' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const resReset = await userStore.resetarSenhaUsuario({
          targetUserId: body.userId,
          novaSenhaPadrao: body.novaSenhaPadrao,
        });
        return sendJson(res, 200, resReset);
      }

      if (pathname === '/api/usuarios/status' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const atualizado = await userStore.alterarStatusAtivoUsuario({
          targetUserId: body.userId,
          ativo: body.ativo,
          solicitanteId: usuarioAtual.id,
        });
        return sendJson(res, 200, { usuario: atualizado });
      }

      if (pathname === '/api/usuarios/empresa' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const atualizado = await userStore.atualizarEmpresaUsuario({
          targetUserId: body.userId,
          codEmpPadrao: body.codEmpPadrao,
        });
        return sendJson(res, 200, { usuario: atualizado });
      }

      if (pathname === '/api/usuarios/excluir' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const resultado = await userStore.excluirUsuario({
          targetUserId: body.userId,
          solicitanteId: usuarioAtual.id,
        });
        return sendJson(res, 200, resultado);
      }
    }

    // 5. Rotas operacionais integradas ao Sankhya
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
      const codEmpOrig = Number(body.codEmpOrig);
      const codEmpDest = Number(body.codEmpDest);
      if (!codEmpOrig || !codEmpDest) {
        return sendJson(res, 400, {
          erro: 'Selecione a loja de origem e a loja de destino.',
        });
      }
      if (codEmpOrig === codEmpDest) {
        return sendJson(res, 400, {
          erro: 'A loja de origem e a loja de destino devem ser diferentes para emissão de NF de transferência (TOP 5001).',
        });
      }
      if (
        usuarioAtual.perfil !== 'GERENTE_REGIONAL' &&
        codEmpOrig !== Number(usuarioAtual.codEmpPadrao)
      ) {
        return sendJson(res, 403, {
          erro: 'Você só pode emitir transferências a partir da loja vinculada ao seu usuário.',
        });
      }
      const responsavelFinal =
        (body.responsavel || '').trim() || usuarioAtual.nomeCompleto || usuarioAtual.usuario;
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
        loginSistema: usuarioAtual.usuario,
        responsavel: responsavelFinal,
        qtdItens: Array.isArray(body.itens) ? body.itens.length : 0,
      });
      return sendJson(res, 200, resultado);
    }

    if (pathname === '/api/recebimento/conferencias' && req.method === 'GET') {
      const codEmpFiltro =
        usuarioAtual.perfil === 'GERENTE_REGIONAL'
          ? searchParams.get('codEmpDestino') || null
          : usuarioAtual.codEmpPadrao || searchParams.get('codEmpDestino') || null;
      const lista = await conferenciaStore.listarConferencias({ codEmpDestino: codEmpFiltro });
      return sendJson(res, 200, { conferencias: lista });
    }

    if (pathname === '/api/recebimento/conferencia/salvar' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const salvo = await conferenciaStore.salvarConferencia(body.nunotaSaida, {
        ...body,
        atualizadoPor: usuarioAtual.nomeCompleto || usuarioAtual.usuario,
      });
      return sendJson(res, 200, { salvo: true, conferencia: salvo });
    }

    if (pathname === '/api/recebimento/conferencia/limpar' && req.method === 'POST') {
      const body = await readJsonBody(req);
      await conferenciaStore.removerConferencia(body.nunotaSaida);
      return sendJson(res, 200, { removido: true });
    }

    if (pathname === '/api/recebimento/nota' && req.method === 'GET') {
      const numero = searchParams.get('numero') || '';
      const codEmpDestino = searchParams.get('codEmpDestino') || '';
      const modoDetalhe = searchParams.get('modo') === 'detalhe';
      const resultado = await sankhya.buscarNotaParaRecebimento({ numero, codEmpDestino });

      // Na tela de conferência de recebimento (conferência 100% cega),
      // nunca enviamos quantidades esperadas ou valores totais enquanto a nota não for recebida.
      if (!modoDetalhe && !resultado.recebimentoStatus?.jaRecebida) {
        const conferenciaSalva = await conferenciaStore.obterConferencia(resultado.nota.nunota);
        return sendJson(res, 200, {
          nota: {
            ...resultado.nota,
            vlrNota: null,
          },
          recebimentoStatus: resultado.recebimentoStatus,
          conferenciaSalva,
          itens: (resultado.itens || []).map((it) => ({
            codProd: it.codProd,
            descrProd: it.descrProd,
            referencia: it.referencia,
            codVol: it.codVol,
            codBarraPrincipal: it.codBarraPrincipal,
            codigosAceitos: it.codigosAceitos,
          })),
        });
      }

      return sendJson(res, 200, resultado);
    }

    const sanitizarVerificacaoCega = (verificacao) => {
      if (!verificacao) return verificacao;
      return {
        recebido100: Boolean(verificacao.recebido100),
        totalItensEsperados: verificacao.totalItensEsperados,
        totalItensOk: verificacao.totalItensOk,
        divergencias: (verificacao.divergencias || []).map((d) => ({
          codProd: d.codProd,
          descrProd: d.descrProd,
          codVol: d.codVol,
          qtdConferida: d.qtdConferida,
          status: d.status === 'FORA_DA_NOTA' ? 'FORA_DA_NOTA' : 'DIVERGENTE',
        })),
        itens: (verificacao.itens || []).map((it) => ({
          codProd: it.codProd,
          descrProd: it.descrProd,
          codVol: it.codVol,
          qtdConferida: it.qtdConferida,
          status:
            it.status === 'OK'
              ? 'OK'
              : it.status === 'FORA_DA_NOTA'
                ? 'FORA_DA_NOTA'
                : 'DIVERGENTE',
        })),
      };
    };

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
      return sendJson(res, 200, sanitizarVerificacaoCega(verificacao));
    }

    if (pathname === '/api/recebimento/lancar' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const responsavelFinal =
        (body.responsavel || '').trim() || usuarioAtual.nomeCompleto || usuarioAtual.usuario;
      const resultado = await sankhya.lancarNotaEntrada({
        ...body,
        responsavel: responsavelFinal,
      });
      if (resultado.sucesso) {
        await conferenciaStore.removerConferencia(body.nunotaSaida).catch(() => {});
        registrarLogLocal({
          tipo: 'ENTRADA',
          nunotaSaida: body.nunotaSaida,
          nunotaEntrada: resultado.nunotaEntrada,
          numnota: resultado.numnota,
          codEmpDestino: body.codEmpDestino,
          divergenciaConfirmada: Boolean(resultado.divergenciaConfirmada),
          notasAjusteEmitidas: (resultado.notasAjusteEmitidas || []).map((n) => ({
            tipoAjuste: n.tipoAjuste,
            nunota: n.nunota,
            numnota: n.numnota,
          })),
          loginSistema: usuarioAtual.usuario,
          responsavel: responsavelFinal,
        });
        return sendJson(res, 200, resultado);
      }
      return sendJson(res, 422, {
        ...resultado,
        verificacao: sanitizarVerificacaoCega(resultado.verificacao),
      });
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
