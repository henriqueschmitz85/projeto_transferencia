const fs = require('fs');
const path = require('path');
const https = require('https');
const tls = require('tls');

const EXTRA_CA_PATH = path.join(__dirname, 'certs', 'extra-ca.pem');
const HTTPS_AGENT = new https.Agent({
  keepAlive: true,
  ...(fs.existsSync(EXTRA_CA_PATH)
    ? { ca: [...tls.rootCertificates, fs.readFileSync(EXTRA_CA_PATH, 'utf8')] }
    : {}),
});

// Carrega variáveis do arquivo .env sem precisar de pacotes externos
function loadEnv(envPath) {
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

// Helper HTTP compatível com qualquer versão do Node.js
function request(urlString, { method = 'GET', headers = {}, body = null } = {}) {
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
      let rawData = '';
      res.on('data', (chunk) => (rawData += chunk));
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(rawData);
        } catch (_) {
          // resposta não-JSON
        }
        resolve({
          status: res.statusCode,
          headers: res.headers,
          raw: rawData,
          data: json,
        });
      });
    });

    req.setTimeout(25000, () => {
      req.destroy(new Error('Timeout (25s) aguardando resposta do Gateway Sankhya.'));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function authenticate(baseUrl, { clientId, clientSecret, apiToken }) {
  const formBody = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: clientSecret,
  }).toString();

  return request(`${baseUrl}/authenticate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
      'X-Token': apiToken,
    },
    body: formBody,
  });
}

async function testErpService(baseUrl, accessToken) {
  const payload = JSON.stringify({
    serviceName: 'CRUDServiceProvider.loadRecords',
    requestBody: {
      dataSet: {
        rootEntity: 'Empresa',
        includePresentationFields: 'N',
        offsetPage: '0',
        entity: {
          fieldset: {
            list: 'CODEMP,NOMEFANTASIA',
          },
        },
      },
    },
  });

  return request(
    `${baseUrl}/gateway/v1/mge/service.sbr?serviceName=CRUDServiceProvider.loadRecords&outputType=json`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: payload,
    }
  );
}

async function main() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) {
    console.error('Arquivo .env não encontrado em:', envPath);
    process.exit(1);
  }

  const env = { ...loadEnv(envPath), ...process.env };
  const clientId = env.CLIENT_ID;
  const clientSecret = env.CLIENT_SECRET;
  const apiToken = env.API_TOKEN;

  if (!clientId || !clientSecret || !apiToken) {
    console.error('Credenciais incompletas no .env (esperado: CLIENT_ID, CLIENT_SECRET, API_TOKEN).');
    process.exit(1);
  }

  const environments = [
    { name: 'Produção', url: 'https://api.sankhya.com.br' },
    { name: 'Sandbox', url: 'https://api.sandbox.sankhya.com.br' },
  ];

  for (const target of environments) {
    console.log(`\n=== Testando autenticação Sankhya (${target.name}: ${target.url}) ===`);
    const authRes = await authenticate(target.url, { clientId, clientSecret, apiToken });
    console.log(`HTTP Status: ${authRes.status}`);

    const token = authRes.data?.access_token || authRes.data?.bearerToken;
    if (authRes.status === 200 && token) {
      console.log('Autenticação OAuth 2.0 realizada com sucesso!');
      console.log(`- token_type: ${authRes.data.token_type || 'Bearer'}`);
      console.log(`- expires_in: ${authRes.data.expires_in}s`);
      console.log(`- access_token (preview): ${token.slice(0, 24)}...`);

      console.log('\nTestando chamada ao Gateway ERP (consulta de Empresas)...');
      const erpRes = await testErpService(target.url, token);
      console.log(`Gateway HTTP Status: ${erpRes.status}`);
      if (erpRes.data) {
        console.log('Resposta do Gateway:', JSON.stringify(erpRes.data, null, 2));
      } else {
        console.log('Resposta bruta do Gateway:', erpRes.raw.slice(0, 500));
      }
      return;
    } else {
      console.log('Resposta:', authRes.data ? JSON.stringify(authRes.data, null, 2) : authRes.raw);
    }
  }

  console.error('\nNão foi possível autenticar em Produção nem em Sandbox. Verifique as credenciais.');
  process.exit(1);
}

main().catch((err) => {
  console.error('Erro ao testar conexão com a API Sankhya:', err);
  process.exit(1);
});
