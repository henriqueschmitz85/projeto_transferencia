const fs = require('fs');
const os = require('os');
const net = require('net');
const tls = require('tls');
const path = require('path');
const https = require('https');
const crypto = require('crypto');

const REDIS_KEY = 'upmais:transferencia:usuarios:v1';
const SENHA_PADRAO_NOVOS_USUARIOS = (process.env.DEFAULT_USER_PASSWORD || 'Mudar@123').trim();
const GERENTE_LOGIN_INICIAL = (process.env.ADMIN_USER || 'gerente.regional').toLowerCase().trim();
const GERENTE_SENHA_INICIAL = (process.env.ADMIN_INITIAL_PASSWORD || 'Gerente@2026').trim();

const LOCAL_FILE = process.env.VERCEL
  ? path.join(os.tmpdir(), 'upmais-usuarios.json')
  : path.join(__dirname, '..', 'data', 'usuarios.json');

/**
 * Detecta automaticamente credenciais REST do Upstash / Vercel KV
 * mesmo quando a Vercel adiciona prefixo customizado (ex: STORAGE_KV_REST_API_URL).
 */
function getRestRedisConfig() {
  const directUrl = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '').trim();
  const directToken = (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  if (directUrl && directToken) {
    return { url: directUrl.replace(/\/+$/, ''), token: directToken };
  }

  for (const [key, val] of Object.entries(process.env)) {
    if (!val) continue;
    if (key.endsWith('_KV_REST_API_URL')) {
      const prefix = key.slice(0, -'_KV_REST_API_URL'.length);
      const tok = process.env[`${prefix}_KV_REST_API_TOKEN`];
      if (tok) return { url: val.trim().replace(/\/+$/, ''), token: tok.trim() };
    }
    if (key.endsWith('_REDIS_REST_URL')) {
      const prefix = key.slice(0, -'_REDIS_REST_URL'.length);
      const tok = process.env[`${prefix}_REDIS_REST_TOKEN`];
      if (tok) return { url: val.trim().replace(/\/+$/, ''), token: tok.trim() };
    }
  }
  return null;
}

/**
 * Detecta automaticamente URL TCP/TLS de Redis (ex: REDIS_URL, KV_URL, STORAGE_REDIS_URL)
 * usado pelo Redis Cloud / Vercel Marketplace Redis.
 */
function getTcpRedisUrl() {
  const direct = (process.env.REDIS_URL || process.env.KV_URL || '').trim();
  if (direct && /^rediss?:\/\//i.test(direct)) return direct;

  for (const [key, val] of Object.entries(process.env)) {
    if (!val) continue;
    if ((key.endsWith('_REDIS_URL') || key.endsWith('_KV_URL')) && /^rediss?:\/\//i.test(val.trim())) {
      return val.trim();
    }
  }
  return null;
}

function getStorageDriverInfo() {
  if (getRestRedisConfig()) return { driver: 'upstash-rest', persistent: true };
  if (getTcpRedisUrl()) return { driver: 'redis-tcp', persistent: true };
  if (!process.env.VERCEL) return { driver: 'local-file', persistent: true };
  return { driver: 'vercel-tmp-ephemeral', persistent: false };
}

function isPersistentCloudConfigured() {
  return getStorageDriverInfo().persistent;
}

function restRedisCommand(cmdArray) {
  const cfg = getRestRedisConfig();
  if (!cfg) return Promise.reject(new Error('REST Redis não configurado.'));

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
              return reject(new Error(data.error || `Erro Redis REST HTTP ${res.statusCode}`));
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

// Codifica comando no protocolo RESP2 binário (seguro para acentos UTF-8)
function encodeRespCommand(args) {
  const parts = [Buffer.from(`*${args.length}\r\n`, 'utf8')];
  for (const arg of args) {
    const buf = Buffer.from(String(arg), 'utf8');
    parts.push(Buffer.from(`$${buf.length}\r\n`, 'utf8'));
    parts.push(buf);
    parts.push(Buffer.from('\r\n', 'utf8'));
  }
  return Buffer.concat(parts);
}

// Tenta ler 1 resposta completa RESP2 do buffer acumulado
function tryParseRespReply(buf) {
  if (buf.length < 3) return null;
  const prefix = String.fromCharCode(buf[0]);
  const lineEnd = buf.indexOf('\r\n');
  if (lineEnd === -1) return null;

  const headerLine = buf.subarray(1, lineEnd).toString('utf8');

  if (prefix === '+') {
    return { value: headerLine, bytesConsumed: lineEnd + 2 };
  }
  if (prefix === '-') {
    return { error: new Error(headerLine), bytesConsumed: lineEnd + 2 };
  }
  if (prefix === ':') {
    return { value: Number(headerLine), bytesConsumed: lineEnd + 2 };
  }
  if (prefix === '$') {
    const byteLen = Number(headerLine);
    if (byteLen === -1) {
      return { value: null, bytesConsumed: lineEnd + 2 };
    }
    const totalNeeded = lineEnd + 2 + byteLen + 2;
    if (buf.length < totalNeeded) return null;
    const payload = buf.subarray(lineEnd + 2, lineEnd + 2 + byteLen).toString('utf8');
    return { value: payload, bytesConsumed: totalNeeded };
  }
  return { error: new Error(`Resposta Redis inesperada: ${prefix}`), bytesConsumed: buf.length };
}

function tcpRedisCommand(redisUrlString, cmdArgs) {
  return new Promise((resolve, reject) => {
    const u = new URL(redisUrlString);
    const isTls = u.protocol === 'rediss:';
    const port = Number(u.port || (isTls ? 6380 : 6379));
    const host = u.hostname;
    const username = decodeURIComponent(u.username || '');
    const password = decodeURIComponent(u.password || '');
    const dbMatch = (u.pathname || '').match(/^\/(\d+)/);
    const dbNum = dbMatch ? Number(dbMatch[1]) : 0;

    const commandsQueue = [];
    if (password) {
      if (username && username !== 'default') {
        commandsQueue.push(['AUTH', username, password]);
      } else if (username === 'default') {
        commandsQueue.push(['AUTH', 'default', password]);
      } else {
        commandsQueue.push(['AUTH', password]);
      }
    }
    if (dbNum > 0) {
      commandsQueue.push(['SELECT', String(dbNum)]);
    }
    commandsQueue.push(cmdArgs);

    let buffer = Buffer.alloc(0);
    let currentIdx = 0;
    let settled = false;

    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      try {
        socket.end();
      } catch (_) {}
      if (err) reject(err);
      else resolve(val);
    };

    const socket = isTls
      ? tls.connect({ host, port, servername: host })
      : net.createConnection({ host, port });

    socket.setTimeout(10000, () => finish(new Error('Timeout ao conectar no Redis.')));
    socket.on('error', (err) => finish(err));

    const sendNext = () => {
      socket.write(encodeRespCommand(commandsQueue[currentIdx]));
    };

    socket.on(isTls ? 'secureConnect' : 'connect', () => {
      sendNext();
    });

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length > 0 && !settled) {
        const parsed = tryParseRespReply(buffer);
        if (!parsed) break;
        buffer = buffer.subarray(parsed.bytesConsumed);

        if (parsed.error) {
          // Fallback caso Redis antigo não aceite AUTH com username 'default'
          if (
            currentIdx === 0 &&
            commandsQueue[0][0] === 'AUTH' &&
            commandsQueue[0].length === 3
          ) {
            commandsQueue[0] = ['AUTH', password];
            sendNext();
            return;
          }
          return finish(parsed.error);
        }

        currentIdx += 1;
        if (currentIdx >= commandsQueue.length) {
          return finish(null, parsed.value);
        }
        sendNext();
      }
    });
  });
}

async function redisGetKey(key) {
  try {
    if (getRestRedisConfig()) {
      return await restRedisCommand(['GET', key]);
    }
    const tcpUrl = getTcpRedisUrl();
    if (tcpUrl) {
      return await tcpRedisCommand(tcpUrl, ['GET', key]);
    }
  } catch (_) {}
  return undefined;
}

async function redisSetKey(key, value) {
  try {
    if (getRestRedisConfig()) {
      await restRedisCommand(['SET', key, value]);
      return true;
    }
    const tcpUrl = getTcpRedisUrl();
    if (tcpUrl) {
      await tcpRedisCommand(tcpUrl, ['SET', key, value]);
      return true;
    }
  } catch (_) {}
  return false;
}

async function lerDoRedis() {
  if (getRestRedisConfig()) {
    return restRedisCommand(['GET', REDIS_KEY]);
  }
  const tcpUrl = getTcpRedisUrl();
  if (tcpUrl) {
    return tcpRedisCommand(tcpUrl, ['GET', REDIS_KEY]);
  }
  return undefined;
}

async function gravarNoRedis(jsonStr) {
  if (getRestRedisConfig()) {
    await restRedisCommand(['SET', REDIS_KEY, jsonStr]);
    return true;
  }
  const tcpUrl = getTcpRedisUrl();
  if (tcpUrl) {
    await tcpRedisCommand(tcpUrl, ['SET', REDIS_KEY, jsonStr]);
    return true;
  }
  return false;
}

function gerarHashSenha(senha) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(senha).trim(), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verificarSenhaHash(senhaDigitada, hashSalvo) {
  if (!hashSalvo || !hashSalvo.includes(':')) return false;
  const [salt, hashHex] = hashSalvo.split(':');
  const tentativaHex = crypto.scryptSync(String(senhaDigitada).trim(), salt, 64).toString('hex');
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
    perfil: 'GERENTE_REGIONAL',
    codEmpPadrao: 2,
    ativo: true,
    precisaTrocarSenha: false,
    senhaHash: gerarHashSenha(GERENTE_SENHA_INICIAL),
    criadoEm: new Date().toISOString(),
    atualizadoEm: new Date().toISOString(),
  };
}

async function lerListaBruta() {
  const info = getStorageDriverInfo();
  if (info.driver === 'upstash-rest' || info.driver === 'redis-tcp') {
    const raw = await lerDoRedis();
    if (raw) {
      const lista = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (Array.isArray(lista) && lista.length > 0) return lista;
    }
    const inicial = [criarGerenteRegionalPadrao()];
    await gravarNoRedis(JSON.stringify(inicial));
    return inicial;
  }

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
  const jsonStr = JSON.stringify(lista, null, 2);
  const salvouNuvem = await gravarNoRedis(jsonStr);
  if (salvouNuvem) return;

  const dir = path.dirname(LOCAL_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(LOCAL_FILE, jsonStr, 'utf8');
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
  const senhaStr = String(senha || '').trim();

  if (!loginNorm || !senhaStr) {
    throw new Error('Informe o usuário e a senha.');
  }

  const lista = await lerListaBruta();
  const encontrado = lista.find((u) => u.usuario.toLowerCase() === loginNorm);

  if (!encontrado || !verificarSenhaHash(senhaStr, encontrado.senhaHash)) {
    const info = getStorageDriverInfo();
    if (!info.persistent) {
      throw new Error(
        'Usuário ou senha inválidos (Atenção: o banco de dados na aba Storage da Vercel ainda não está conectado, então novos usuários não ficam salvos entre sessões).'
      );
    }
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
  const info = getStorageDriverInfo();
  return {
    persistenciaNuvemAtiva: info.persistent,
    storageDriver: info.driver,
    senhaPadraoSugerida: SENHA_PADRAO_NOVOS_USUARIOS,
    usuarios: lista.map(sanitizarUsuario),
  };
}

async function criarUsuario({
  usuario,
  nomeCompleto,
  perfil = 'OPERADOR',
  codEmpPadrao,
  senhaPadrao,
}) {
  const loginNorm = String(usuario || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '.');
  const nomeLimpo = String(nomeCompleto || '').trim();
  const lojaPadrao = Number(codEmpPadrao);
  const senhaInicial = String(senhaPadrao || SENHA_PADRAO_NOVOS_USUARIOS).trim();

  if (!loginNorm || loginNorm.length < 3) {
    throw new Error('O login do usuário deve ter pelo menos 3 caracteres.');
  }
  if (!nomeLimpo) {
    throw new Error('Informe o nome completo do colaborador.');
  }
  if (!Number.isSafeInteger(lojaPadrao) || lojaPadrao <= 0) {
    throw new Error('Selecione a loja à qual o colaborador pertence.');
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
    codEmpPadrao: lojaPadrao,
    ativo: true,
    precisaTrocarSenha: true,
    senhaHash: gerarHashSenha(senhaInicial),
    criadoEm: new Date().toISOString(),
    atualizadoEm: new Date().toISOString(),
  };

  lista.push(novo);
  await salvarListaBruta(lista);

  return {
    usuario: sanitizarUsuario(novo),
    senhaInicialDefinida: senhaInicial,
    persistenciaNuvemAtiva: isPersistentCloudConfigured(),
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

  if (!u.precisaTrocarSenha && senhaAtual !== undefined) {
    if (!verificarSenhaHash(String(senhaAtual).trim(), u.senhaHash)) {
      throw new Error('A senha atual informada está incorreta.');
    }
  }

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

async function atualizarEmpresaUsuario({ targetUserId, codEmpPadrao }) {
  const empNum = Number(codEmpPadrao);
  if (!empNum || empNum <= 0) {
    throw new Error('Selecione uma empresa válida.');
  }

  const lista = await lerListaBruta();
  const u = lista.find((item) => item.id === targetUserId);
  if (!u) throw new Error('Usuário não encontrado.');

  u.codEmpPadrao = empNum;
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
  getStorageDriverInfo,
  isPersistentCloudConfigured,
  autenticarLoginLocal,
  buscarUsuarioPorId,
  listarUsuarios,
  criarUsuario,
  trocarPropriaSenha,
  resetarSenhaUsuario,
  alterarStatusAtivoUsuario,
  atualizarEmpresaUsuario,
  excluirUsuario,
  redisGetKey,
  redisSetKey,
};
