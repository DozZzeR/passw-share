// Invoked inside the API container by the local operator tool. Credentials arrive on stdin.
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const { email, password, code, action } = JSON.parse(Buffer.concat(chunks).toString());
const base = 'http://127.0.0.1:' + (process.env.PORT || 3000);
async function post(path, body, token) {
  return fetch(base + path, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json',
    ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) });
}
const login = await post('/auth/login', { email, password, clientType: 'extension', ...(code ? { code } : {}) });
if (!login.ok) throw new Error('Operator login denied');
const { accessToken } = await login.json();
try {
  const grant = await post('/admin/server-backups/authorize', { action }, accessToken);
  if (grant.status !== 204) throw new Error('Server backup permission denied');
} finally {
  await post('/auth/logout', {}, accessToken);
}
