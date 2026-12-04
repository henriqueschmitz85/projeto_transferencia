const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const crypto = require('crypto');

const REDIS_KEY = 'upmais:transferencia:usuarios:v1';
const SENHA_PADRAO_NOVOS_USUARIOS = process.env.DEFAULT_USER_PASSWORD || 'Mudar@123';
const GERENTE_LOGIN_INICIAL = (process.env.ADMIN_USER || 'gerente.regional').toLowerCase().trim();
const GERENTE_SENHA_INICIAL = process.env.ADMIN_INITIAL_PASSWORD || 'Gerente@2026';

const LOCAL_FILE = process.env.VERCEL
  ? path.join(os.tmpdir(), 'upmais-usuarios.json')
  : path.join(__dirname, '..', 'data', 'usuarios.json');

function getRedisConfig() {
  const url = (
    process.env.KV_REST_API_URL ||
    process.env.UPSTASH_REDIS_REST_URL ||
    ''
  ).trim();
  const token = (
    process.env.KV_REST_API_TOKEN ||
    process.env.UPSTASH_REDIS_REST_TOKEN ||
    ''
  ).trim();
  if (url && token) return { url: url.replace(/\/+$/, ''), token };
  return null;
}

function isPersistentCloudConfigured() {
  if (!process.env.VERCEL) return true;
  return Boolean(getRedisConfig());
}

function redisCommand(cmdArray) {
  const cfg = getRedisConfig();
  if (!cfg) return Promise.reject(new Error('Redis não configurado.'));

  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(cfg.url);
    const body = JSON.stringify(cmdArray);
    const req = https.request(
      {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || 443,
        path: parsedUrl.pathname || '/',
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          try {
            const data = JSON.parse(raw);
            if (res.statusCode >= 400 || data.error) {
              return reject(new Error(data.error || `Erro Redis HTTP ${res.statusCode}`));
            }
            resolve(data.result);
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function gerarHashSenha(senha) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(senha), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verificarSenhaHash(senhaDigitada, hashSalvo) {
  if (!hashSalvo || !hashSalvo.includes(':')) return false;
  const [salt, hashHex] = hashSalvo.split(':');
  const tentativaHex = crypto.scryptSync(String(senhaDigitada), salt, 64).toString('hex');
  const bufA = Buffer.from(hashHex, 'hex');
  const bufB = Buffer.from(tentativaHex, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function criarGerenteRegionalPadrao() {
  return {
    id: 'usr_gerente_regional',
    usuario: GERENTE_LOGIN_INICIAL,
    nomeCompleto: 'Gerente Regional',
    perfil: 'GERENTE_REGIONAL', // 'GERENTE_REGIONAL' | 'OPERADOR'
    codEmpPadrao: 2,
    ativo: true,
    precisaTrocarSenha: false,
    senhaHash: gerarHashSenha(GERENTE_SENHA_INICIAL),
    criadoEm: new Date().toISOString(),
    atualizadoEm: new Date().toISOString(),
  };
}

async function lerListaBruta() {
  const redisCfg = getRedisConfig();
  if (redisCfg) {
    const raw = await redisCommand(['GET', REDIS_KEY]);
    if (raw) {
      const lista = JSON.parse(raw);
      if (Array.isArray(lista) && lista.length > 0) return lista;
    }
    const inicial = [criarGerenteRegionalPadrao()];
    await redisCommand(['SET', REDIS_KEY, JSON.stringify(inicial)]);
    return inicial;
  }

  // Armazenamento em arquivo (Local ou /tmp fallback)
  try {
    if (fs.existsSync(LOCAL_FILE)) {
      const raw = fs.readFileSync(LOCAL_FILE, 'utf8');
      const lista = JSON.parse(raw);
      if (Array.isArray(lista) && lista.length > 0) return lista;
    }
  } catch (_) {}

  const inicial = [criarGerenteRegionalPadrao()];
  await salvarListaBruta(inicial);
  return inicial;
}

async function salvarListaBruta(lista) {
  const redisCfg = getRedisConfig();
  if (redisCfg) {
    await redisCommand(['SET', REDIS_KEY, JSON.stringify(lista)]);
    return;
  }

  const dir = path.dirname(LOCAL_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(LOCAL_FILE, JSON.stringify(lista, null, 2), 'utf8');
}

function sanitizarUsuario(u) {
  return {
    id: u.id,
    usuario: u.usuario,
    nomeCompleto: u.nomeCompleto,
    perfil: u.perfil,
    codEmpPadrao: u.codEmpPadrao || null,
    ativo: Boolean(u.ativo),
    precisaTrocarSenha: Boolean(u.precisaTrocarSenha),
    criadoEm: u.criadoEm,
    atualizadoEm: u.atualizadoEm,
  };
}

async function autenticarLoginLocal({ usuario, senha }) {
  const loginNorm = String(usuario || '').trim().toLowerCase();
  const senhaStr = String(senha || '');

  if (!loginNorm || !senhaStr) {
    throw new Error('Informe o usuário e a senha.');
  }

  const lista = await lerListaBruta();
  const encontrado = lista.find((u) => u.usuario.toLowerCase() === loginNorm);

  if (!encontrado || !verificarSenhaHash(senhaStr, encontrado.senhaHash)) {
    throw new Error('Usuário ou senha inválidos.');
  }

  if (!encontrado.ativo) {
    throw new Error('Este usuário está desativado. Procure a Gerente Regional.');
  }

  return sanitizarUsuario(encontrado);
}

async function buscarUsuarioPorId(id) {
  const lista = await lerListaBruta();
  const u = lista.find((item) => item.id === id);
  return u ? sanitizarUsuario(u) : null;
}

async function listarUsuarios() {
  const lista = await lerListaBruta();
  return {
    persistenciaNuvemAtiva: isPersistentCloudConfigured(),
    senhaPadraoSugerida: SENHA_PADRAO_NOVOS_USUARIOS,
    usuarios: lista.map(sanitizarUsuario),
  };
}

async function criarUsuario({
  usuario,
  nomeCompleto,
  perfil = 'OPERADOR',
  codEmpPadrao = 2,
  senhaPadrao,
}) {
  const loginNorm = String(usuario || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '.');
  const nomeLimpo = String(nomeCompleto || '').trim();
  const senhaInicial = String(senhaPadrao || SENHA_PADRAO_NOVOS_USUARIOS).trim();

  if (!loginNorm || loginNorm.length < 3) {
    throw new Error('O login do usuário deve ter pelo menos 3 caracteres.');
  }
  if (!nomeLimpo) {
    throw new Error('Informe o nome completo do colaborador.');
  }
  if (senhaInicial.length < 4) {
    throw new Error('A senha padrão deve ter pelo menos 4 caracteres.');
  }

  const lista = await lerListaBruta();
  if (lista.some((u) => u.usuario.toLowerCase() === loginNorm)) {
    throw new Error(`Já existe um usuário cadastrado com o login "${loginNorm}".`);
  }

  const novo = {
    id: `usr_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    usuario: loginNorm,
    nomeCompleto: nomeLimpo,
    perfil: perfil === 'GERENTE_REGIONAL' ? 'GERENTE_REGIONAL' : 'OPERADOR',
    codEmpPadrao: codEmpPadrao ? Number(codEmpPadrao) : 2,
    ativo: true,
    precisaTrocarSenha: true, // Sempre exige troca de senha no 1º acesso!
    senhaHash: gerarHashSenha(senhaInicial),
    criadoEm: new Date().toISOString(),
    atualizadoEm: new Date().toISOString(),
  };

  lista.push(novo);
  await salvarListaBruta(lista);

  return {
    usuario: sanitizarUsuario(novo),
    senhaInicialDefinida: senhaInicial,
  };
}

async function trocarPropriaSenha({ userId, senhaAtual, novaSenha }) {
  const novaStr = String(novaSenha || '').trim();
  if (novaStr.length < 6) {
    throw new Error('A nova senha deve ter pelo menos 6 caracteres.');
  }

  const lista = await lerListaBruta();
  const idx = lista.findIndex((u) => u.id === userId);
  if (idx === -1) {
    throw new Error('Usuário não encontrado.');
  }

  const u = lista[idx];

  // Se não for primeiro acesso obrigatório, valida a senha atual se enviada
  if (!u.precisaTrocarSenha && senhaAtual !== undefined) {
    if (!verificarSenhaHash(String(senhaAtual), u.senhaHash)) {
      throw new Error('A senha atual informada está incorreta.');
    }
  }

  // Impede manter a mesma senha padrão anterior
  if (verificarSenhaHash(novaStr, u.senhaHash)) {
    throw new Error('A nova senha deve ser diferente da senha provisória/atual.');
  }

  u.senhaHash = gerarHashSenha(novaStr);
  u.precisaTrocarSenha = false;
  u.atualizadoEm = new Date().toISOString();

  await salvarListaBruta(lista);
  return sanitizarUsuario(u);
}

async function resetarSenhaUsuario({ targetUserId, novaSenhaPadrao }) {
  const senhaReset = String(novaSenhaPadrao || SENHA_PADRAO_NOVOS_USUARIOS).trim();
  if (senhaReset.length < 4) {
    throw new Error('A senha provisória deve ter pelo menos 4 caracteres.');
  }

  const lista = await lerListaBruta();
  const u = lista.find((item) => item.id === targetUserId);
  if (!u) throw new Error('Usuário não encontrado.');

  u.senhaHash = gerarHashSenha(senhaReset);
  u.precisaTrocarSenha = true;
  u.atualizadoEm = new Date().toISOString();

  await salvarListaBruta(lista);
  return {
    usuario: sanitizarUsuario(u),
    senhaProvisoria: senhaReset,
  };
}

async function alterarStatusAtivoUsuario({ targetUserId, ativo, solicitanteId }) {
  if (targetUserId === solicitanteId && !ativo) {
    throw new Error('Você não pode desativar o seu próprio usuário.');
  }

  const lista = await lerListaBruta();
  const u = lista.find((item) => item.id === targetUserId);
  if (!u) throw new Error('Usuário não encontrado.');

  u.ativo = Boolean(ativo);
  u.atualizadoEm = new Date().toISOString();

  await salvarListaBruta(lista);
  return sanitizarUsuario(u);
}

async function excluirUsuario({ targetUserId, solicitanteId }) {
  if (targetUserId === solicitanteId) {
    throw new Error('Você não pode excluir o seu próprio usuário.');
  }

  const lista = await lerListaBruta();
  const novaLista = lista.filter((item) => item.id !== targetUserId);
  if (novaLista.length === lista.length) {
    throw new Error('Usuário não encontrado.');
  }

  await salvarListaBruta(novaLista);
  return { removido: true };
}

module.exports = {
  SENHA_PADRAO_NOVOS_USUARIOS,
  GERENTE_LOGIN_INICIAL,
  GERENTE_SENHA_INICIAL,
  isPersistentCloudConfigured,
  autenticarLoginLocal,
  buscarUsuarioPorId,
  listarUsuarios,
  criarUsuario,
  trocarPropriaSenha,
  resetarSenhaUsuario,
  alterarStatusAtivoUsuario,
  excluirUsuario,
};
