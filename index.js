'use strict';

const http = require('http');
const net = require('net');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT || 8080);
const UUID = (process.env.UUID || '').trim().toLowerCase();
const WS_PATH = process.env.WS_PATH || '/ws';
// Optional but strongly recommended if /sub is reachable from the internet:
// set SUB_TOKEN and fetch /sub?token=<SUB_TOKEN>. Without it, anyone who
// finds the subscription URL learns the UUID.
const SUB_TOKEN = process.env.SUB_TOKEN || '';

const NODES = [
  { name: '美国加利福尼亚机房', host: (process.env.NODE_US_HOST || '').trim() },
  { name: '新加坡机房', host: (process.env.NODE_SG_HOST || '').trim() },
];

function uuidToBytes(uuid) {
  const hex = uuid.replace(/-/g, '');
  if (!/^[0-9a-f]{32}$/i.test(hex)) return null;
  return Buffer.from(hex, 'hex');
}

const UUID_BYTES = uuidToBytes(UUID);

function vlessLink({ name, host }) {
  const q = new URLSearchParams({
    encryption: 'none',
    security: 'tls',
    type: 'ws',
    host,
    sni: host,
    path: WS_PATH,
  });
  return `vless://${UUID}@${host}:443?${q.toString()}#${encodeURIComponent(name)}`;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');

  if (url.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('ok');
    return;
  }

  if (url.pathname === '/sub') {
    if (SUB_TOKEN && url.searchParams.get('token') !== SUB_TOKEN) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('forbidden');
      return;
    }
    if (!UUID_BYTES || NODES.some((n) => !n.host)) {
      res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not configured: set UUID, NODE_US_HOST and NODE_SG_HOST');
      return;
    }
    const body = Buffer.from(NODES.map(vlessLink).join('\n'), 'utf8').toString('base64');
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(body);
    return;
  }

  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('not found');
});

const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url || '/', 'http://localhost');
  if (url.pathname !== WS_PATH) {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

// Parse a VLESS request header. Returns null if more bytes are needed,
// throws on a malformed/unauthorized header.
function parseHeader(buf) {
  // version(1) + uuid(16) + addonsLen(1)
  if (buf.length < 18) return null;
  const version = buf[0];
  if (!UUID_BYTES || !buf.subarray(1, 17).equals(UUID_BYTES)) {
    throw new Error('unauthorized');
  }
  let off = 18 + buf[17]; // skip addons
  if (buf.length < off + 4) return null; // command(1) + port(2) + addrType(1)
  const command = buf[off];
  const port = buf.readUInt16BE(off + 1);
  const addrType = buf[off + 3];
  off += 4;
  if (command !== 1) throw new Error('only TCP command is supported');

  let host;
  if (addrType === 1) {
    if (buf.length < off + 4) return null;
    host = [...buf.subarray(off, off + 4)].join('.');
    off += 4;
  } else if (addrType === 2) {
    if (buf.length < off + 1) return null;
    const len = buf[off];
    if (buf.length < off + 1 + len) return null;
    host = buf.subarray(off + 1, off + 1 + len).toString('utf8');
    off += 1 + len;
  } else if (addrType === 3) {
    if (buf.length < off + 16) return null;
    const parts = [];
    for (let i = 0; i < 16; i += 2) parts.push(buf.readUInt16BE(off + i).toString(16));
    host = parts.join(':');
    off += 16;
  } else {
    throw new Error('unknown address type');
  }
  return { version, host, port, payload: buf.subarray(off) };
}

wss.on('connection', (ws) => {
  let buffered = Buffer.alloc(0);
  let upstream = null;
  let established = false;

  const closeBoth = () => {
    try { ws.close(); } catch { /* ignore */ }
    if (upstream) upstream.destroy();
  };

  ws.on('message', (data) => {
    const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (established) {
      if (upstream && !upstream.destroyed) upstream.write(chunk);
      return;
    }
    buffered = Buffer.concat([buffered, chunk]);
    let header;
    try {
      header = parseHeader(buffered);
    } catch {
      closeBoth();
      return;
    }
    if (!header) return; // wait for the rest of the header

    established = true;
    upstream = net.connect(header.port, header.host, () => {
      // VLESS response header: version + addons length 0
      ws.send(Buffer.from([header.version, 0]));
      if (header.payload.length) upstream.write(header.payload);
    });
    upstream.on('data', (d) => {
      if (ws.readyState === ws.OPEN) ws.send(d);
    });
    upstream.on('error', closeBoth);
    upstream.on('close', () => { try { ws.close(); } catch { /* ignore */ } });
  });

  ws.on('close', () => { if (upstream) upstream.destroy(); });
  ws.on('error', closeBoth);
});

server.listen(PORT, () => {
  console.log(`listening on ${PORT}, ws path ${WS_PATH}, uuid configured: ${Boolean(UUID_BYTES)}`);
});
