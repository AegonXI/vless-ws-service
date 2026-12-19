'use strict';

const http = require('http');
const { spawn } = require('child_process');
const assert = require('assert');
const WebSocket = require('ws');

const UUID = process.env.TEST_UUID || '11111111-2222-4333-8444-555555555555';
const SVC_PORT = 18080;

function get(path) {
  return new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${SVC_PORT}${path}`, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
  });
}

async function main() {
  // Local target the proxy should reach.
  const target = http.createServer((req, res) => res.end('target-ok'));
  await new Promise((r) => target.listen(0, '127.0.0.1', r));
  const targetPort = target.address().port;

  const svc = spawn(process.execPath, ['index.js'], {
    cwd: require('path').join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(SVC_PORT),
      UUID,
      NODE_US_HOST: 'us.example.com',
      NODE_SG_HOST: 'sg.example.com',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await new Promise((resolve, reject) => {
      svc.stdout.on('data', (d) => { if (String(d).includes('listening')) resolve(); });
      svc.on('exit', (c) => reject(new Error(`service exited ${c}`)));
      setTimeout(() => reject(new Error('service start timeout')), 5000);
    });

    const root = await get('/');
    assert.strictEqual(root.status, 200);
    assert.strictEqual(root.body, 'ok');
    console.log('GET / ->', root.status, JSON.stringify(root.body));

    const sub = await get('/sub');
    assert.strictEqual(sub.status, 200);
    const decoded = Buffer.from(sub.body, 'base64').toString('utf8');
    console.log('GET /sub decoded:\n' + decoded);
    const lines = decoded.split('\n');
    assert.strictEqual(lines.length, 2);
    assert.ok(lines[0].startsWith(`vless://${UUID}@us.example.com:443?`));
    assert.ok(lines[1].startsWith(`vless://${UUID}@sg.example.com:443?`));
    assert.ok(decodeURIComponent(lines[0].split('#')[1]) === '美国加利福尼亚机房');
    assert.ok(decodeURIComponent(lines[1].split('#')[1]) === '新加坡机房');
    for (const line of lines) {
      const u = new URL(line);
      assert.strictEqual(u.searchParams.get('security'), 'tls');
      assert.strictEqual(u.searchParams.get('type'), 'ws');
      assert.strictEqual(u.searchParams.get('path'), '/ws');
      assert.strictEqual(u.searchParams.get('host'), u.hostname);
      assert.strictEqual(u.searchParams.get('sni'), u.hostname);
    }

    // Real VLESS-over-WS request to the local target.
    const response = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${SVC_PORT}/ws`);
      const chunks = [];
      ws.on('open', () => {
        const uuidBytes = Buffer.from(UUID.replace(/-/g, ''), 'hex');
        const host = Buffer.from('127.0.0.1', 'utf8');
        const header = Buffer.concat([
          Buffer.from([0, ...uuidBytes, 0, 1]), // version, uuid, addonsLen, cmd=TCP
          Buffer.from([(targetPort >> 8) & 0xff, targetPort & 0xff, 2, host.length]),
          host,
          Buffer.from('GET / HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n'),
        ]);
        ws.send(header);
      });
      ws.on('message', (d) => chunks.push(Buffer.from(d)));
      ws.on('close', () => resolve(Buffer.concat(chunks)));
      ws.on('error', reject);
      setTimeout(() => { ws.close(); }, 3000);
    });
    // First 2 bytes are the VLESS response header.
    assert.strictEqual(response[0], 0);
    assert.strictEqual(response[1], 0);
    const httpBody = response.subarray(2).toString('utf8');
    console.log('proxied response:\n' + httpBody);
    assert.ok(httpBody.includes('target-ok'));

    console.log('ALL LOCAL TESTS PASSED');
  } finally {
    svc.kill();
    target.close();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
