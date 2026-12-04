const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function loadEnvSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  if (process.env.CLIENT_SECRET) return process.env.CLIENT_SECRET;
  try {
    const envPath = path.join(__dirname, '..', '.env');
    if (fs.existsSync(envPath)) {
      const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
      for (const l of lines) {
        if (l.startsWith('SESSION_SECRET=')) return l.slice('SESSION_SECRET='.length).trim();
        if (l.startsWith('CLIENT_SECRET=')) return l.slice('CLIENT_SECRET='.length).trim();
      }
    }
  } catch (_) {}
  return 'upmais-sankhya-fallback-secret';
}

const SECRET = loadEnvSecret();
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 horas

function criarTokenSessao(usuario) {
  const payload = {
    id: usuario.id,
    usuario: usuario.usuario,
    nomeCompleto: usuario.nomeCompleto,
    perfil: usuario.perfil || 'OPERADOR',
    codEmpPadrao: usuario.codEmpPadrao || 2,
    precisaTrocarSenha: Boolean(usuario.precisaTrocarSenha),
    exp: Date.now() + SESSION_TTL_MS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const assinatura = crypto
    .createHmac('sha256', SECRET)
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${assinatura}`;
}

function verificarTokenSessao(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [payloadB64, assinaturaRecebida] = token.split('.');
  if (!payloadB64 || !assinaturaRecebida) return null;

  const assinaturaEsperada = crypto
    .createHmac('sha256', SECRET)
    .update(payloadB64)
    .digest('base64url');

  const bufA = Buffer.from(assinaturaRecebida);
  const bufB = Buffer.from(assinaturaEsperada);
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!payload.exp || Date.now() > payload.exp || !payload.id) return null;
    return payload;
  } catch (_) {
    return null;
  }
}

module.exports = {
  criarTokenSessao,
  verificarTokenSessao,
};
